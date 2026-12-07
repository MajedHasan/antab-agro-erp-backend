// src/services/financial-note.service.ts
import { createCrudService } from "./crud.service";
import { FinancialNote } from "../models/financial-note.model";
import { FinancialAnnexure } from "../models/financial-annexure.model";
import { Account } from "../models/account.model";
import { getBalancesForPeriod } from "./ledger.service";
import { Types } from "mongoose";

const base = createCrudService(FinancialNote, {
  softDeleteField: "deletedAt",
  searchFields: ["noteNo", "title", "summary", "sections.body", "versions.content"],
});

/* ============================================================
   ROLLUP RESOLVER
   ────────────────────────────────────────────────────────────
   Given an array of selected account IDs, produce a set of
   "resolved" accounts where:
     • if a parent is selected, ALL descendants are included
     • descendants of a selected parent are removed (no double count)
     • each surviving selection carries snapshotBalance = sum of
       its own balance + all descendant balances
   ============================================================ */

type RawAccount = {
  _id: any;
  code: string;
  name: string;
  type: string;
  parent?: any;
  balance?: number;
  openingBalance?: number;
  closingBalance?: number;
};

function parseNoteDate(value: unknown, endOfDate = false) {
  if (!value) return undefined;
  const text = String(value);
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const date = dateOnly
    ? new Date(
        Date.UTC(
          Number(dateOnly[1]),
          Number(dateOnly[2]) - 1,
          Number(dateOnly[3]),
          endOfDate ? 23 : 0,
          endOfDate ? 59 : 0,
          endOfDate ? 59 : 0,
          endOfDate ? 999 : 0,
        ),
      )
    : new Date(text);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid date: ${text}`);
  if (endOfDate && !dateOnly) date.setUTCHours(23, 59, 59, 999);
  return date;
}

function getNotePeriod(note: { year: number; periodStart?: Date; periodEnd?: Date }) {
  return {
    periodStart:
      note.periodStart || new Date(Date.UTC(note.year - 1, 6, 1, 0, 0, 0, 0)),
    periodEnd:
      note.periodEnd || new Date(Date.UTC(note.year, 5, 30, 23, 59, 59, 999)),
  };
}

async function loadAllAccounts(): Promise<RawAccount[]> {
  return Account.find({ deletedAt: { $exists: false } })
    .select("_id code name type parent balance openingBalance closingBalance")
    .lean() as any;
}

function buildChildrenMap(accounts: RawAccount[]): Map<string, RawAccount[]> {
  const map = new Map<string, RawAccount[]>();
  for (const a of accounts) {
    const parentId = a.parent ? String(a.parent) : null;
    if (!parentId) continue;
    if (!map.has(parentId)) map.set(parentId, []);
    map.get(parentId)!.push(a);
  }
  return map;
}

function collectDescendants(
  accountId: string,
  childrenMap: Map<string, RawAccount[]>,
  accountsById: Map<string, RawAccount>,
): RawAccount[] {
  const out: RawAccount[] = [];
  const walk = (id: string) => {
    const children = childrenMap.get(id) || [];
    for (const c of children) {
      out.push(c);
      walk(String(c._id));
    }
  };
  walk(accountId);
  return out;
}

/** Sum of an account's own balance + every descendant's balance. */
function computeRollupBalance(
  accountId: string,
  accountsById: Map<string, RawAccount>,
  childrenMap: Map<string, RawAccount[]>,
  liveBalances: Map<string, number>,
): number {
  const self = accountsById.get(accountId);
  if (!self) return 0;
  const own = liveBalances.get(accountId) ?? 0;
  const descendants = collectDescendants(accountId, childrenMap, accountsById);
  let total = own;
  for (const d of descendants) {
    const b = liveBalances.get(String(d._id)) ?? 0;
    total += b;
  }
  return Math.round(total * 100) / 100;
}

/**
 * Given raw selected account IDs, produce the RESOLVED array used for the
 * note. Behavior:
 *   1. If both a parent and one of its children are selected → keep parent,
 *      drop child (the child is already rolled up).
 *   2. For each surviving account, compute its rolled-up balance and
 *      capture the leaf breakdown as `rolledUpLeaves` so the user can see
 *      which leaf accounts contributed.
 */
async function resolveAccountsWithRollup(
  selectedIds: string[],
  periodStart?: Date,
  periodEnd?: Date,
  comparativePeriodStart?: Date,
  comparativePeriodEnd?: Date,
  reportType?: string,
): Promise<
  Array<{
    account: Types.ObjectId;
    accountCode: string;
    accountName: string;
    isParentRollup: boolean;
    rolledUpLeaves: Array<{
      account: Types.ObjectId;
      code: string;
      name: string;
      snapshotBalance: number;
      comparativeBalance: number;
    }>;
    snapshotBalance: number;
    comparativeBalance: number;
  }>
> {
  const cleanIds = Array.from(
    new Set(selectedIds.filter((id) => Types.ObjectId.isValid(id))),
  );
  if (!cleanIds.length) return [];

  const allAccounts = await loadAllAccounts();
  const accountsById = new Map(allAccounts.map((a) => [String(a._id), a]));
  const childrenMap = buildChildrenMap(allAccounts);

  // pull live closing balances from the ledger
  const [balanceMap, comparativeBalanceMap] = await Promise.all([
    periodEnd
      ? getBalancesForPeriod(
          reportType === "PROFIT_LOSS" ? periodStart : new Date(0),
          periodEnd,
        )
      : Promise.resolve(new Map()),
    comparativePeriodEnd
      ? getBalancesForPeriod(
          reportType === "PROFIT_LOSS"
            ? comparativePeriodStart
            : new Date(0),
          comparativePeriodEnd,
        )
      : Promise.resolve(new Map()),
  ]);
  const liveBalances = new Map<string, number>();
  const comparativeBalances = new Map<string, number>();
  for (const [id, balance] of balanceMap.entries()) {
    const snapshot =
      reportType === "PROFIT_LOSS"
        ? Number((balance as any)?.periodDr || 0) -
          Number((balance as any)?.periodCr || 0)
        : Number((balance as any)?.closing ?? 0);
    liveBalances.set(String(id), snapshot);
  }
  for (const [id, balance] of comparativeBalanceMap.entries()) {
    const snapshot =
      reportType === "PROFIT_LOSS"
        ? Number((balance as any)?.periodDr || 0) -
          Number((balance as any)?.periodCr || 0)
        : Number((balance as any)?.closing ?? 0);
    comparativeBalances.set(String(id), snapshot);
  }

  // Step 1 — drop IDs that are descendants of another selected ID
  const descendantOfSelected = new Set<string>();
  for (const id of cleanIds) {
    const descendants = collectDescendants(id, childrenMap, accountsById);
    for (const d of descendants) descendantOfSelected.add(String(d._id));
  }
  const survivingIds = cleanIds.filter((id) => !descendantOfSelected.has(id));

  // Step 2 — for each survivor, compute rolled-up balance + leaf breakdown
  return survivingIds.map((id) => {
    const acc = accountsById.get(id);
    if (!acc) {
      return {
        account: new Types.ObjectId(id),
        accountCode: "",
        accountName: "(missing)",
        isParentRollup: false,
        rolledUpLeaves: [],
        snapshotBalance: 0,
        comparativeBalance: 0,
      };
    }

    const hasChildren = (childrenMap.get(id) || []).length > 0;
    const descendants = collectDescendants(id, childrenMap, accountsById);
    const rolledUpLeaves = descendants.map((d) => ({
      account: d._id as Types.ObjectId,
      code: d.code,
      name: d.name,
      snapshotBalance: round2(
        liveBalances.get(String(d._id)) ?? 0,
      ),
      comparativeBalance: round2(
        comparativeBalances.get(String(d._id)) ?? 0,
      ),
    }));

    return {
      account: acc._id as Types.ObjectId,
      accountCode: acc.code,
      accountName: acc.name,
      isParentRollup: hasChildren,
      rolledUpLeaves,
      snapshotBalance: computeRollupBalance(
        id,
        accountsById,
        childrenMap,
        liveBalances,
      ),
      comparativeBalance: computeRollupBalance(
        id,
        accountsById,
        childrenMap,
        comparativeBalances,
      ),
    };
  });
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/* ---------- note number helpers ---------- */
async function nextDisplayOrder(year: number, statement: string) {
  const last = await FinancialNote.findOne({
    year,
    statement,
    deletedAt: { $exists: false },
  })
    .sort({ displayOrder: -1 })
    .select("displayOrder")
    .lean();
  return (last?.displayOrder ?? 0) + 1;
}

async function renumberGroup(year: number, statement: string) {
  const notes = await FinancialNote.find({
    year,
    statement,
    deletedAt: { $exists: false },
  })
    .sort({ displayOrder: 1, createdAt: 1 })
    .select("_id")
    .lean();

  for (let i = 0; i < notes.length; i++) {
    const expected = i + 1;
    await FinancialNote.updateOne(
      { _id: notes[i]._id, displayOrder: { $ne: expected } },
      { $set: { displayOrder: expected, noteNo: `Note ${expected}` } },
    );
  }
}

function parseIds(input: any[]): string[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((i) => String(i?.accountId ?? i?.account ?? ""))
    .filter((id) => Types.ObjectId.isValid(id));
}

function normalizeNoteRows(value: unknown) {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  const rows = value.map((raw: any, index) => {
    const rowId = String(raw?.rowId || `row-${index + 1}`).trim();
    const label = String(raw?.label || "").trim();
    const kind = raw?.kind || "account";
    if (!rowId || ids.has(rowId)) throw new Error("Note row IDs must be unique");
    if (!label) throw new Error("Every note row needs a particulars label");
    if (!["account", "formula", "manual", "heading"].includes(kind)) {
      throw new Error(`Unsupported note row type: ${kind}`);
    }
    ids.add(rowId);
    const accountIds = kind === "account" ? parseIds(raw.accountIds || []) : [];
    if (kind === "account" && !accountIds.length) {
      throw new Error(`Choose at least one account for "${label}"`);
    }
    const balanceBasis = raw.balanceBasis || "periodMovement";
    if (!["opening", "periodMovement", "closing"].includes(balanceBasis)) {
      throw new Error(`Unsupported balance basis for "${label}"`);
    }
    if (
      kind === "manual" &&
      (!Number.isFinite(Number(raw.manualAmount)) ||
        !Number.isFinite(Number(raw.comparativeManualAmount)))
    ) {
      throw new Error(`Enter current and comparative amounts for "${label}"`);
    }
    const formulaTerms = Array.isArray(raw.formulaTerms)
      ? raw.formulaTerms.map((term: any) => ({
          rowId: String(term.rowId || ""),
          operation: term.operation === "less" ? "less" : "add",
        }))
      : [];
    if (kind === "formula" && !formulaTerms.length) {
      throw new Error(`Add at least one calculation line for "${label}"`);
    }
    return {
      rowId,
      label,
      kind,
      operation: raw.operation === "less" ? "less" : raw.operation === "add" ? "add" : "none",
      accountIds,
      balanceBasis,
      formulaTerms,
      manualAmount: kind === "manual" ? Number(raw.manualAmount) : undefined,
      comparativeManualAmount:
        kind === "manual" ? Number(raw.comparativeManualAmount) : undefined,
      reverseSign: raw.reverseSign === true,
    };
  });
  const knownIds = new Set<string>();
  for (const row of rows) {
    for (const term of row.formulaTerms) {
      if (!knownIds.has(term.rowId)) {
        throw new Error(`Calculation "${row.label}" must refer only to earlier rows`);
      }
    }
    knownIds.add(row.rowId);
  }
  return rows;
}

function normalizePpeRows(value: unknown) {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  return value.map((raw: any, index) => {
    const rowId = String(raw?.rowId || `ppe-${index + 1}`).trim();
    const label = String(raw?.label || "").trim();
    const rate = Number(raw?.rate ?? 0);
    if (!rowId || ids.has(rowId)) {
      throw new Error("PPE schedule row IDs must be unique");
    }
    ids.add(rowId);
    if (!label) throw new Error("Every PPE schedule row needs a particulars label");
    if (!Number.isFinite(rate) || rate < 0) {
      throw new Error(`Enter a valid depreciation rate for "${label}"`);
    }
    const costAccountIds = parseIds(raw.costAccountIds || []);
    if (!costAccountIds.length) {
      throw new Error(`Choose a cost account for "${label}"`);
    }
    return {
      rowId,
      label,
      rate,
      costAccountIds,
      costAdditionAccountIds: parseIds(raw.costAdditionAccountIds || []),
      disposalAccountIds: parseIds(raw.disposalAccountIds || []),
      depreciationAccountIds: parseIds(raw.depreciationAccountIds || []),
      depreciationExpenseAccountIds: parseIds(raw.depreciationExpenseAccountIds || []),
      adjustmentAccountIds: parseIds(raw.adjustmentAccountIds || []),
    };
  });
}

function normalAmount(accountType: string, debitCreditAmount: number) {
  return accountType === "Asset" || accountType === "Expense"
    ? debitCreditAmount
    : -debitCreditAmount;
}

function amountAtBasis(balance: any, basis: string) {
  if (!balance) return 0;
  if (basis === "opening") return Number(balance.opening || 0);
  if (basis === "closing") return Number(balance.closing || 0);
  return Number(balance.periodDr || 0) - Number(balance.periodCr || 0);
}

function selectedAccounts(accountIds: string[], childrenMap: Map<string, RawAccount[]>) {
  const selected = new Set(accountIds);
  const excluded = new Set<string>();
  const collect = (id: string) => {
    for (const child of childrenMap.get(id) || []) {
      const childId = String(child._id);
      if (selected.has(childId)) excluded.add(childId);
      collect(childId);
    }
  };
  accountIds.forEach(collect);
  return accountIds.filter((id) => !excluded.has(id));
}

function calculateNoteRows(
  rows: any[],
  balances: Map<string, any>,
  accountsById: Map<string, RawAccount>,
  childrenMap: Map<string, RawAccount[]>,
  manualBasis: "current" | "comparative" = "current",
) {
  const values = new Map<string, number>();
  const evaluated = rows.map((row) => {
    let amount = 0;
    let sources: any[] = [];
    if (row.kind === "account") {
      const roots = selectedAccounts(
        parseIds(row.accountIds || []),
        childrenMap,
      );
      const contributingIds: string[] = [];
      const collect = (id: string) => {
        contributingIds.push(id);
        for (const child of childrenMap.get(id) || []) collect(String(child._id));
      };
      roots.forEach(collect);
      sources = contributingIds.map((id) => {
        const account = accountsById.get(id);
        if (!account) return null;
        const value = normalAmount(
          account.type,
          amountAtBasis(balances.get(id), row.balanceBasis),
        ) * (row.reverseSign ? -1 : 1);
        amount += value;
        return {
          accountId: id,
          code: account.code,
          name: account.name,
          amount: round2(value),
        };
      }).filter(Boolean);
    } else if (row.kind === "manual") {
      amount = Number(
        manualBasis === "current"
          ? row.manualAmount || 0
          : row.comparativeManualAmount || 0,
      );
    } else if (row.kind === "formula") {
      amount = row.formulaTerms.reduce((total: number, term: any) => {
        const operand = values.get(String(term.rowId));
        if (operand === undefined) {
          throw new Error(`Invalid formula reference in "${row.label}"`);
        }
        return total + (term.operation === "less" ? -operand : operand);
      }, 0);
    }
    values.set(row.rowId, amount);
    return { ...row, amount: round2(amount), sources };
  });
  return evaluated;
}

function calculatePpeRows(
  rows: any[],
  balances: Map<string, any>,
  accountsById: Map<string, RawAccount>,
  childrenMap: Map<string, RawAccount[]>,
) {
  const sumSelected = (
    accountIds: string[],
    basis: "opening" | "periodMovement",
    reverse = false,
  ) => {
    const roots = selectedAccounts(parseIds(accountIds || []), childrenMap);
    const ids: string[] = [];
    const collect = (id: string) => {
      ids.push(id);
      for (const child of childrenMap.get(id) || []) collect(String(child._id));
    };
    roots.forEach(collect);
    return ids.reduce((total, id) => {
      const account = accountsById.get(id);
      if (!account) return total;
      const amount = normalAmount(
        account.type,
        amountAtBasis(balances.get(id), basis),
      );
      return total + amount * (reverse ? -1 : 1);
    }, 0);
  };
  return rows.map((row) => {
    const costOpening = sumSelected(row.costAccountIds, "opening");
    const costAdditions = sumSelected(
      row.costAdditionAccountIds,
      "periodMovement",
    );
    const costDisposals = Math.abs(sumSelected(row.disposalAccountIds, "periodMovement"));
    const costClosing = costOpening + costAdditions - costDisposals;
    const depreciationOpening = sumSelected(row.depreciationAccountIds, "opening", true);
    const depreciationCharged = sumSelected(
      row.depreciationExpenseAccountIds,
      "periodMovement",
    );
    const depreciationAdjustment = sumSelected(
      row.adjustmentAccountIds,
      "periodMovement",
      true,
    );
    const depreciationClosing =
      depreciationOpening + depreciationCharged + depreciationAdjustment;
    return {
      ...row,
      costOpening: round2(costOpening),
      costAdditions: round2(costAdditions),
      costDisposals: round2(costDisposals),
      costClosing: round2(costClosing),
      depreciationOpening: round2(depreciationOpening),
      depreciationCharged: round2(depreciationCharged),
      depreciationAdjustment: round2(depreciationAdjustment),
      depreciationClosing: round2(depreciationClosing),
      writtenDownValue: round2(costClosing - depreciationClosing),
    };
  });
}

/* ============================================================
   SERVICE
   ============================================================ */
export const financialNoteService = {
  ...base,

  async list(params: any = {}) {
    const {
      page = 1,
      limit = 15,
      statement,
      year,
      noteType,
      status,
      q,
      sort = "year:desc,statement:asc,displayOrder:asc",
      ...rest
    } = params;

    const filter: any = {};
    if (statement) filter.statement = statement;
    if (year) filter.year = Number(year);
    if (noteType) filter.noteType = noteType;
    if (status === "draft") filter.isDraft = true;
    if (status === "final") filter.isDraft = false;

    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      filter.$or = [
        { noteNo: rx },
        { title: rx },
        { summary: rx },
        { "sections.body": rx },
        { "versions.content": rx },
      ];
    }

    return base.list({ ...rest, page, limit, filter, sort });
  },

  async getNextNoteNumber(year: number, statement: string) {
    const order = await nextDisplayOrder(year, statement);
    return { displayOrder: order, noteNo: `Note ${order}` };
  },

  async create(payload: any) {
    if (!payload.title) throw new Error("Title is required");
    if (!payload.year) throw new Error("Year is required");
    if (!payload.statement) throw new Error("Statement is required");
    if (
      payload.annexureId &&
      !Types.ObjectId.isValid(String(payload.annexureId))
    ) {
      throw new Error("Invalid annexure");
    }
    if (
      payload.annexureId &&
      !(await FinancialAnnexure.exists({ _id: payload.annexureId }))
    ) {
      throw new Error("The selected annexure does not exist");
    }

    const year = Number(payload.year);
    const periodStart =
      parseNoteDate(payload.periodStart) ||
      new Date(Date.UTC(year - 1, 6, 1, 0, 0, 0, 0));
    const periodEnd =
      parseNoteDate(payload.periodEnd, true) ||
      new Date(Date.UTC(year, 5, 30, 23, 59, 59, 999));
    const comparativePeriodStart =
      parseNoteDate(payload.comparativePeriodStart) ||
      new Date(Date.UTC(year - 2, 6, 1, 0, 0, 0, 0));
    const comparativePeriodEnd =
      parseNoteDate(payload.comparativePeriodEnd, true) ||
      new Date(Date.UTC(year - 1, 5, 30, 23, 59, 59, 999));
    if (comparativePeriodStart > comparativePeriodEnd) {
      throw new Error("Comparative period start must be on or before its end");
    }
    if (periodStart > periodEnd) {
      throw new Error("Period start must be on or before period end");
    }

    const displayOrder =
      payload.displayOrder ??
      (await nextDisplayOrder(year, payload.statement));

    const accountIds = parseIds(payload.relatedAccounts || []);
    const resolvedAccounts = await resolveAccountsWithRollup(
      accountIds,
      periodStart,
      periodEnd,
      comparativePeriodStart,
      comparativePeriodEnd,
      payload.statementRef?.reportType,
    );

    const initialSections = Array.isArray(payload.sections)
      ? payload.sections
      : [];

    const initialContent = payload.content || "";
    const summary = payload.summary || "";

    const created = await base.create({
      noteNo: `Note ${displayOrder}`,
      displayOrder,
      title: payload.title,
      statement: payload.statement,
      noteType: payload.noteType || "TABULAR",
      year,
      summary,
      statementRef: payload.statementRef || undefined,
      periodStart,
      periodEnd,
      comparativePeriodStart,
      comparativePeriodEnd,
      annexureTitle: payload.annexureTitle || undefined,
      noteRows: normalizeNoteRows(payload.noteRows),
      annexureType: payload.annexureType || "NONE",
      annexureRows: normalizePpeRows(payload.annexureRows),
      statementTotalRowId: payload.statementTotalRowId || undefined,
      annexureId: payload.annexureId || null,
      relatedAccounts: resolvedAccounts,
      sections: initialSections,
      versions: [
        {
          versionNo: 1,
          content: initialContent,
          sections: initialSections,
          noteRows: normalizeNoteRows(payload.noteRows),
          annexureType: payload.annexureType || "NONE",
          annexureRows: normalizePpeRows(payload.annexureRows),
          statementTotalRowId: payload.statementTotalRowId || undefined,
          summary,
          author: payload.author || "System",
          createdAt: new Date(),
          kind: "CREATED",
        },
      ],
      isDraft: payload.isDraft ?? true,
      templateKey: payload.templateKey || undefined,
      parentNoteId: payload.parentNoteId || null,
    });

    await renumberGroup(year, payload.statement);
    return created;
  },

  async update(id: string, payload: any) {
    const existing = await FinancialNote.findById(id);
    if (!existing) throw new Error("Note not found");

    const mutable = [
      "title",
      "statement",
      "noteType",
      "year",
      "summary",
      "statementRef",
      "templateKey",
      "parentNoteId",
      "periodStart",
      "periodEnd",
      "comparativePeriodStart",
      "comparativePeriodEnd",
      "annexureTitle",
      "annexureType",
      "statementTotalRowId",
      "annexureId",
    ] as const;
    for (const f of mutable) {
      if (payload[f] !== undefined) {
        const dateField =
          f === "periodStart" || f === "comparativePeriodStart";
        const parsed = dateField
          ? parseNoteDate(payload[f])
          : f === "periodEnd" || f === "comparativePeriodEnd"
            ? parseNoteDate(payload[f], true)
            : payload[f];
        (existing as any)[f] = parsed;
      }
    }
    if (payload.noteRows !== undefined) {
      existing.set("noteRows", normalizeNoteRows(payload.noteRows));
    }
    if (
      payload.annexureId &&
      !Types.ObjectId.isValid(String(payload.annexureId))
    ) {
      throw new Error("Invalid annexure");
    }
    if (
      payload.annexureId &&
      !(await FinancialAnnexure.exists({ _id: payload.annexureId }))
    ) {
      throw new Error("The selected annexure does not exist");
    }
    if (payload.annexureRows !== undefined) {
      existing.set("annexureRows", normalizePpeRows(payload.annexureRows));
    }
    const period = getNotePeriod(existing);
    if (period.periodStart > period.periodEnd) {
      throw new Error("Period start must be on or before period end");
    }
    if (
      existing.comparativePeriodStart &&
      existing.comparativePeriodEnd &&
      existing.comparativePeriodStart > existing.comparativePeriodEnd
    ) {
      throw new Error("Comparative period start must be on or before its end");
    }

    let newSections = existing.sections as any[];

    if (payload.sections !== undefined) {
      newSections = payload.sections;
      existing.sections = newSections as any;
    }

    const accountIds =
      payload.relatedAccounts !== undefined
        ? parseIds(payload.relatedAccounts)
        : (existing.relatedAccounts || []).map((ra: any) => String(ra.account));
    existing.relatedAccounts = (await resolveAccountsWithRollup(
      accountIds,
      period.periodStart,
      period.periodEnd,
      existing.comparativePeriodStart,
      existing.comparativePeriodEnd,
      existing.statementRef?.reportType,
    )) as any;

    // push new version
    const nextVersionNo = (existing.versions[0]?.versionNo || 0) + 1;
    existing.versions.unshift({
      versionNo: nextVersionNo,
      content: payload.content ?? existing.versions[0]?.content ?? "",
      sections: newSections,
      noteRows: (existing as any).noteRows || [],
      annexureType: (existing as any).annexureType || "NONE",
      annexureRows: (existing as any).annexureRows || [],
      statementTotalRowId: (existing as any).statementTotalRowId,
      summary: payload.summary ?? existing.versions[0]?.summary ?? "",
      author: payload.author || "System",
      createdAt: new Date(),
      kind: "UPDATED",
    } as any);

    await existing.save();
    return existing;
  },

  async getNoteWithCurrentBalances(
    id: string,
    periodOverride?: {
      periodStart: Date;
      periodEnd: Date;
      comparativePeriodStart?: Date;
      comparativePeriodEnd?: Date;
    },
  ) {
    const note = await FinancialNote.findById(id).lean();
    if (!note) throw new Error("Note not found");

    const related = ((note as any).relatedAccounts || []) as any[];

    const period = periodOverride || getNotePeriod(note);
    const comparativePeriodStart = periodOverride
      ? periodOverride.comparativePeriodStart
      : note.comparativePeriodStart;
    const comparativePeriodEnd = periodOverride
      ? periodOverride.comparativePeriodEnd
      : note.comparativePeriodEnd;
    const accounts = await loadAllAccounts();
    const accountsById = new Map(accounts.map((account) => [String(account._id), account]));
    const childrenMap = buildChildrenMap(accounts);
    const [refreshed, currentBalances, comparativeBalances] = await Promise.all([
      resolveAccountsWithRollup(
        related.map((ra) => String(ra.account)),
        period.periodStart,
        period.periodEnd,
        comparativePeriodStart,
        comparativePeriodEnd,
        note.statementRef?.reportType,
      ),
      getBalancesForPeriod(period.periodStart, period.periodEnd),
      comparativePeriodEnd
        ? getBalancesForPeriod(
            comparativePeriodStart,
            comparativePeriodEnd,
          )
        : Promise.resolve(new Map()),
    ]);

    const enriched = refreshed.map((r) => ({
      ...r,
      currentBalance: r.snapshotBalance,
      rolledUpLeaves: r.rolledUpLeaves.map((leaf) => ({
        ...leaf,
        currentBalance: leaf.snapshotBalance,
      })),
    }));
    const noteRows = calculateNoteRows(
      ((note as any).noteRows || []) as any[],
      currentBalances,
      accountsById,
      childrenMap,
    );
    const comparativeNoteRows = calculateNoteRows(
      ((note as any).noteRows || []) as any[],
      comparativeBalances,
      accountsById,
      childrenMap,
      "comparative",
    );
    const comparativeById = new Map(
      comparativeNoteRows.map((row: any) => [row.rowId, row.amount]),
    );
    const currentPpeRows = calculatePpeRows(
      ((note as any).annexureRows || []) as any[],
      currentBalances,
      accountsById,
      childrenMap,
    );
    const comparativePpeRows = calculatePpeRows(
      ((note as any).annexureRows || []) as any[],
      comparativeBalances,
      accountsById,
      childrenMap,
    );
    const comparativePpeById = new Map(
      comparativePpeRows.map((row: any) => [row.rowId, row]),
    );

    return {
      ...(note as any),
      ...period,
      comparativePeriodStart,
      comparativePeriodEnd,
      relatedAccounts: enriched,
      noteRows: noteRows.map((row: any) => ({
        ...row,
        comparativeAmount: comparativeById.get(row.rowId) ?? 0,
      })),
      annexureRows: currentPpeRows.map((row: any) => ({
        ...row,
        comparativeCostOpening:
          (comparativePpeById.get(row.rowId) as any)?.costOpening ?? 0,
        comparativeCostAdditions:
          (comparativePpeById.get(row.rowId) as any)?.costAdditions ?? 0,
        comparativeCostClosing:
          (comparativePpeById.get(row.rowId) as any)?.costClosing ?? 0,
        comparativeDepreciationOpening:
          (comparativePpeById.get(row.rowId) as any)?.depreciationOpening ?? 0,
        comparativeDepreciationCharged:
          (comparativePpeById.get(row.rowId) as any)?.depreciationCharged ?? 0,
        comparativeDepreciationAdjustment:
          (comparativePpeById.get(row.rowId) as any)?.depreciationAdjustment ?? 0,
        comparativeDepreciationClosing:
          (comparativePpeById.get(row.rowId) as any)?.depreciationClosing ?? 0,
        comparativeWrittenDownValue:
          (comparativePpeById.get(row.rowId) as any)?.writtenDownValue ?? 0,
      })),
    };
  },

  async previewRows(payload: any) {
    const periodStart = parseNoteDate(payload.periodStart);
    const periodEnd = parseNoteDate(payload.periodEnd, true);
    const comparativePeriodStart = parseNoteDate(
      payload.comparativePeriodStart,
    );
    const comparativePeriodEnd = parseNoteDate(
      payload.comparativePeriodEnd,
      true,
    );
    if (!periodStart || !periodEnd || !comparativePeriodStart || !comparativePeriodEnd) {
      throw new Error("Current and comparative date ranges are required");
    }
    if (periodStart > periodEnd || comparativePeriodStart > comparativePeriodEnd) {
      throw new Error("Each period start must be on or before its end");
    }
    const rows = normalizeNoteRows(payload.noteRows || []);
    const [accounts, currentBalances, comparativeBalances] = await Promise.all([
      loadAllAccounts(),
      getBalancesForPeriod(periodStart, periodEnd),
      getBalancesForPeriod(comparativePeriodStart, comparativePeriodEnd),
    ]);
    const accountsById = new Map(
      accounts.map((account) => [String(account._id), account]),
    );
    const childrenMap = buildChildrenMap(accounts);
    const current = calculateNoteRows(
      rows,
      currentBalances,
      accountsById,
      childrenMap,
    );
    const comparative = calculateNoteRows(
      rows,
      comparativeBalances,
      accountsById,
      childrenMap,
      "comparative",
    );
    const comparativeById = new Map(
      comparative.map((row: any) => [row.rowId, row.amount]),
    );
    return {
      noteRows: current.map((row: any) => ({
        ...row,
        comparativeAmount: comparativeById.get(row.rowId) ?? 0,
      })),
    };
  },

  async previewRollup(
    accountIds: string[],
    periodStart?: Date,
    periodEnd?: Date,
    comparativePeriodStart?: Date,
    comparativePeriodEnd?: Date,
    reportType?: string,
  ) {
    return resolveAccountsWithRollup(
      parseIds(accountIds),
      periodStart,
      periodEnd,
      comparativePeriodStart,
      comparativePeriodEnd,
      reportType,
    );
  },

  async finalise(id: string, finalisedBy?: string) {
    const note = await FinancialNote.findById(id);
    if (!note) throw new Error("Note not found");

    const period = getNotePeriod(note);
    const accountIds = (note.relatedAccounts || []).map((ra: any) =>
      String(ra.account),
    );
    note.relatedAccounts = (await resolveAccountsWithRollup(
      accountIds,
      period.periodStart,
      period.periodEnd,
      note.comparativePeriodStart,
      note.comparativePeriodEnd,
      note.statementRef?.reportType,
    )) as any;

    note.isDraft = false;
    note.finalisedAt = new Date();
    note.finalisedBy = finalisedBy || "System";
    (note as any).versions.unshift({
      versionNo: (note.versions[0]?.versionNo || 0) + 1,
      content: note.versions[0]?.content || "",
      sections: note.versions[0]?.sections || [],
      noteRows: (note as any).noteRows || [],
      annexureType: (note as any).annexureType || "NONE",
      annexureRows: (note as any).annexureRows || [],
      statementTotalRowId: (note as any).statementTotalRowId,
      summary: "Finalised",
      author: finalisedBy || "System",
      createdAt: new Date(),
      kind: "FINALISED",
    } as any);

    await note.save();
    return note;
  },

  async reopen(id: string, reopenedBy?: string) {
    const note = await FinancialNote.findById(id);
    if (!note) throw new Error("Note not found");
    if (note.isDraft) return note;

    note.isDraft = true;
    note.finalisedAt = undefined as any;
    note.finalisedBy = undefined as any;
    (note as any).versions.unshift({
      versionNo: (note.versions[0]?.versionNo || 0) + 1,
      content: note.versions[0]?.content || "",
      sections: note.versions[0]?.sections || [],
      noteRows: (note as any).noteRows || [],
      annexureType: (note as any).annexureType || "NONE",
      annexureRows: (note as any).annexureRows || [],
      statementTotalRowId: (note as any).statementTotalRowId,
      summary: "Reopened",
      author: reopenedBy || "System",
      createdAt: new Date(),
      kind: "UPDATED",
    } as any);

    await note.save();
    return note;
  },

  async move(id: string, direction: "up" | "down") {
    const note = await FinancialNote.findById(id);
    if (!note) throw new Error("Note not found");

    const group = await FinancialNote.find({
      year: note.year,
      statement: note.statement,
      deletedAt: { $exists: false },
    })
      .sort({ displayOrder: 1, createdAt: 1 })
      .select("_id displayOrder")
      .lean();

    const idx = group.findIndex((g) => String(g._id) === String(note._id));
    if (idx === -1) throw new Error("Not in its group");

    const swapWith = direction === "up" ? idx - 1 : idx + 1;
    if (swapWith < 0 || swapWith >= group.length) return note;

    const a = group[idx];
    const b = group[swapWith];
    const aOrder = a.displayOrder;
    const bOrder = b.displayOrder;

    await FinancialNote.updateOne({ _id: a._id }, { $set: { displayOrder: -1 } });
    await FinancialNote.updateOne(
      { _id: b._id },
      { $set: { displayOrder: aOrder, noteNo: `Note ${aOrder}` } },
    );
    await FinancialNote.updateOne(
      { _id: a._id },
      { $set: { displayOrder: bOrder, noteNo: `Note ${bOrder}` } },
    );

    await renumberGroup(note.year, note.statement);
    return FinancialNote.findById(id);
  },

  async remove(id: string) {
    const note = await FinancialNote.findById(id);
    if (!note) throw new Error("Note not found");

    const { year, statement } = note;
    await base.remove(id, { hard: false });
    await renumberGroup(year, statement);
    return note;
  },
};
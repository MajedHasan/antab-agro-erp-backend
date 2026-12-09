import { Types } from "mongoose";
import { Account } from "../models/account.model";
import { FinancialAnnexure } from "../models/financial-annexure.model";
import { FinancialNote } from "../models/financial-note.model";
import { getBalancesForPeriod } from "./ledger.service";

type AccountRow = {
  _id: string;
  type: string;
  parent?: string;
};

function parseDate(value: unknown, endOfDate = false) {
  if (!value) return undefined;
  const text = String(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const date = match
    ? new Date(
        Date.UTC(
          Number(match[1]),
          Number(match[2]) - 1,
          Number(match[3]),
          endOfDate ? 23 : 0,
          endOfDate ? 59 : 0,
          endOfDate ? 59 : 0,
          endOfDate ? 999 : 0,
        ),
      )
    : new Date(text);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid date: ${text}`);
  return date;
}

function normalizeRows(input: unknown) {
  if (!Array.isArray(input)) throw new Error("Schedule rows must be an array");
  const seen = new Set<string>();
  return input.map((value: any, index) => {
    const rowId = String(value?.rowId || `asset-${index + 1}`).trim();
    const label = String(value?.label || "").trim();
    const rate = Number(value?.rate ?? 0);
    if (!rowId || seen.has(rowId)) {
      throw new Error("Schedule row IDs must be unique");
    }
    seen.add(rowId);
    if (!label) throw new Error("Every asset class needs a name");
    if (!Number.isFinite(rate) || rate < 0) {
      throw new Error(`Enter a valid depreciation rate for "${label}"`);
    }
    const accountFields = [
      "costAccountIds",
      "additionAccountIds",
      "disposalAccountIds",
      "depreciationAccountIds",
      "depreciationChargeAccountIds",
      "depreciationAdjustmentAccountIds",
    ] as const;
    const parsed = Object.fromEntries(
      accountFields.map((field) => {
        const values = Array.isArray(value[field]) ? value[field] : [];
        const ids = values.map((entry: unknown) => String(entry));
        if (ids.some((id: string) => !Types.ObjectId.isValid(id))) {
          throw new Error(`Invalid account selected for "${label}"`);
        }
        return [field, Array.from(new Set(ids))];
      }),
    );
    if (!(parsed.costAccountIds as string[]).length) {
      throw new Error(`Choose a cost account for "${label}"`);
    }
    return { rowId, label, rate, ...parsed };
  });
}

const round2 = (value: number) =>
  Math.round((value + Number.EPSILON) * 100) / 100;

function normalizeBalance(
  accountType: string,
  amount: number,
  reverse = false,
) {
  const normal = ["Asset", "Expense"].includes(accountType) ? amount : -amount;
  return reverse ? -normal : normal;
}

// 🔧 Phase 1: BFRS/IFRS disclosure helper using new account properties
function generateAccountDisclosure(account: any): string {
  const lines: string[] = [];
  
  // Currency disclosure
  if (account.bdCurrency) {
    lines.push(`All amounts in ${account.bdCurrency} unless otherwise stated.`);
  }
  
  // BFRS statement line mapping
  if (account.financialStatementLine) {
    lines.push(`Account maps to BFRS ${account.financialStatementLine} line.`);
  }
  
  // Control account disclosure
  if (account.controlAccount) {
    lines.push(`Control account: ${account.controlAccount}.`);
  }
  
  // Blocking warning
  if (account.isBlocking) {
    lines.push(`This account is blocking. No transactions may be posted without senior approval.`);
  }
  
  // Effective date disclosure
  if (account.effectiveFrom) {
    lines.push(`Effective from: ${new Date(account.effectiveFrom).toLocaleDateString()}`);
  }
  
  // Cash flow classification
  if (account.cashFlowClassification) {
    lines.push(`Cash flow classification: ${account.cashFlowClassification} activities.`);
  }
  
  return lines.length > 0 ? lines.join(' ') : '';
}

function calculateRows(
  rows: any[],
  balances: Map<string, any>,
  accounts: AccountRow[],
) {
  const accountsById = new Map(
    accounts.map((account) => [String(account._id), account]),
  );
  const children = new Map<string, string[]>();
  for (const account of accounts) {
    const parentId = account.parent ? String(account.parent) : "";
    if (!parentId) continue;
    const list = children.get(parentId) || [];
    list.push(String(account._id));
    children.set(parentId, list);
  }

  const selectedIds = (ids: string[]) => {
    const selected = new Set(ids);
    const excluded = new Set<string>();
    for (const id of selected) {
      const visit = (parent: string) => {
        for (const child of children.get(parent) || []) {
          if (selected.has(child)) excluded.add(child);
          visit(child);
        }
      };
      visit(id);
    }
    return [...selected].filter((id) => !excluded.has(id));
  };
  const sum = (ids: string[], basis: "opening" | "movement", reverse = false) => {
    const roots = selectedIds(ids || []);
    let total = 0;
    const visited = new Set<string>();
    const visit = (id: string) => {
      if (visited.has(id)) return;
      visited.add(id);
      const account = accountsById.get(id);
      if (!account) return;
      const balance = balances.get(id);
      const amount = basis === "opening"
        ? Number(balance?.opening || 0)
        : Number(balance?.periodDr || 0) - Number(balance?.periodCr || 0);
      total += normalizeBalance(account.type, amount, reverse);
      for (const child of children.get(id) || []) visit(child);
    };
    roots.forEach(visit);
    return round2(total);
  };

  return rows.map((row) => {
    const costOpening = sum(row.costAccountIds, "opening");
    const costAdditions = sum(row.additionAccountIds, "movement");
    const costDisposals = Math.abs(sum(row.disposalAccountIds, "movement"));
    const costClosing = costOpening + costAdditions - costDisposals;
    const depreciationOpening = sum(
      row.depreciationAccountIds,
      "opening",
      true,
    );
    const depreciationCharged = sum(
      row.depreciationChargeAccountIds,
      "movement",
    );
    const depreciationAdjustment = sum(
      row.depreciationAdjustmentAccountIds,
      "movement",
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

function normalizeAccounts(
  accounts: { _id: unknown; type: string; parent?: unknown }[],
): AccountRow[] {
  return accounts.map((account) => ({
    _id: String(account._id),
    type: String(account.type),
    parent: account.parent ? String(account.parent) : undefined,
  }));
}

function getPeriods(payload: any) {
  const periodStart = parseDate(payload.periodStart);
  const periodEnd = parseDate(payload.periodEnd, true);
  const comparativePeriodStart = parseDate(payload.comparativePeriodStart);
  const comparativePeriodEnd = parseDate(payload.comparativePeriodEnd, true);
  if (
    !periodStart ||
    !periodEnd ||
    !comparativePeriodStart ||
    !comparativePeriodEnd
  ) {
    throw new Error("Current and comparative date ranges are required");
  }
  if (periodStart > periodEnd || comparativePeriodStart > comparativePeriodEnd) {
    throw new Error("Each period start must be on or before its end");
  }
  return {
    periodStart,
    periodEnd,
    comparativePeriodStart,
    comparativePeriodEnd,
  };
}

export const financialAnnexureService = {
  async list() {
    return FinancialAnnexure.find({})
      .select("annexureNo title type year periodStart periodEnd updatedAt")
      .sort({ periodEnd: -1, annexureNo: 1 })
      .lean();
  },

  async create(payload: any) {
    const title = String(payload.title || "").trim();
    if (!title) throw new Error("Schedule title is required");
    const periods = getPeriods(payload);
    const rows = normalizeRows(payload.rows);
    const year = periods.periodEnd.getUTCFullYear();
    const existing = await FinancialAnnexure.find({ year })
      .select("annexureNo")
      .lean();
    const order =
      existing.reduce((highest, annexure) => {
        const match = /^A-(\d+)$/.exec(annexure.annexureNo);
        return match ? Math.max(highest, Number(match[1])) : highest;
      }, 0) + 1;
    return FinancialAnnexure.create({
      annexureNo: `A-${String(order).padStart(2, "0")}`,
      title,
      type: "PPE",
      year,
      ...periods,
      rows,
    });
  },

  async update(id: string, payload: any) {
    const annexure = await FinancialAnnexure.findById(id);
    if (!annexure) throw new Error("Annexure not found");
    const periods = getPeriods({ ...annexure.toObject(), ...payload });
    const rows =
      payload.rows === undefined
        ? annexure.rows
        : normalizeRows(payload.rows);
    if (payload.title !== undefined) {
      const title = String(payload.title).trim();
      if (!title) throw new Error("Schedule title is required");
      annexure.title = title;
    }
    Object.assign(annexure, periods, {
      year: periods.periodEnd.getUTCFullYear(),
      rows,
    });
    await annexure.save();
    return annexure;
  },

  async getWithBalances(id: string) {
    const annexure = await FinancialAnnexure.findById(id).lean();
    if (!annexure) throw new Error("Annexure not found");
    const [accounts, currentBalances, comparativeBalances] = await Promise.all([
      Account.find({ deletedAt: { $exists: false } })
        .select("_id type parent")
        .lean(),
      getBalancesForPeriod(annexure.periodStart, annexure.periodEnd),
      getBalancesForPeriod(
        annexure.comparativePeriodStart,
        annexure.comparativePeriodEnd,
      ),
    ]);
    const normalizedAccounts = normalizeAccounts(accounts);
    const currentRows = calculateRows(
      annexure.rows || [],
      currentBalances,
      normalizedAccounts,
    );
    const comparativeRows = calculateRows(
      annexure.rows || [],
      comparativeBalances,
      normalizedAccounts,
    );
    const comparativeById = new Map(
      comparativeRows.map((row) => [row.rowId, row]),
    );
    return {
      ...annexure,
      rows: currentRows.map((row) => ({
        ...row,
        comparativeCostOpening:
          (comparativeById.get(row.rowId) as any)?.costOpening ?? 0,
        comparativeCostAdditions:
          (comparativeById.get(row.rowId) as any)?.costAdditions ?? 0,
        comparativeCostDisposals:
          (comparativeById.get(row.rowId) as any)?.costDisposals ?? 0,
        comparativeCostClosing:
          (comparativeById.get(row.rowId) as any)?.costClosing ?? 0,
        comparativeDepreciationOpening:
          (comparativeById.get(row.rowId) as any)?.depreciationOpening ?? 0,
        comparativeDepreciationCharged:
          (comparativeById.get(row.rowId) as any)?.depreciationCharged ?? 0,
        comparativeDepreciationAdjustment:
          (comparativeById.get(row.rowId) as any)?.depreciationAdjustment ?? 0,
        comparativeDepreciationClosing:
          (comparativeById.get(row.rowId) as any)?.depreciationClosing ?? 0,
        comparativeWrittenDownValue:
          (comparativeById.get(row.rowId) as any)?.writtenDownValue ?? 0,
      })),
    };
  },

  async delete(id: string) {
    const linked = await FinancialNote.exists({ annexureId: id });
    if (linked) throw new Error("Unlink this schedule from its note before deleting it");
    const deleted = await FinancialAnnexure.findByIdAndDelete(id);
    if (!deleted) throw new Error("Annexure not found");
    return deleted;
  },

  async preview(payload: any) {
    const periods = getPeriods(payload);
    const rows = normalizeRows(payload.rows);
    const [accounts, currentBalances, comparativeBalances] = await Promise.all([
      Account.find({ deletedAt: { $exists: false } })
        .select("_id type parent")
        .lean(),
      getBalancesForPeriod(periods.periodStart, periods.periodEnd),
      getBalancesForPeriod(
        periods.comparativePeriodStart,
        periods.comparativePeriodEnd,
      ),
    ]);
    const normalizedAccounts = normalizeAccounts(accounts);
    return {
      current: calculateRows(rows, currentBalances, normalizedAccounts),
      comparative: calculateRows(rows, comparativeBalances, normalizedAccounts),
    };
  },
};

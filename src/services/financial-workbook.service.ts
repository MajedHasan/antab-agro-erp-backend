import { Types } from "mongoose";
import { Account } from "../models/account.model";
import { FinancialWorkbook } from "../models/financial-workbook.model";
import { getBalancesForPeriod } from "./ledger.service";

export type FinancialWorkbookType = "ANNEXURE" | "NOTE" | "REPORT";
type Period = {
  periodId: string;
  label: string;
  start: Date;
  end: Date;
  isComparative: boolean;
};
type Column = { columnId: string; label: string };
type AccountRow = {
  _id: string;
  code: string;
  name: string;
  type: string;
  parent?: string;
};
type AccountBreakdownNode = {
  accountId: string;
  code: string;
  name: string;
  type: string;
  directValues: Record<string, number>;
  values: Record<string, number>;
  children: AccountBreakdownNode[];
};
type EvaluationContext = {
  accounts?: AccountRow[];
  sourceDocuments: Map<string, any>;
  balances: Map<string, Promise<Map<string, any>>>;
  evaluated: Map<string, { rows: any[]; values: Map<string, number> }>;
};

const round2 = (value: number) =>
  Math.round((value + Number.EPSILON) * 100) / 100;

function parseDate(value: unknown, endOfDate = false): Date {
  const text = String(value || "");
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
  if (!text || Number.isNaN(date.getTime())) {
    throw new Error(`Enter a valid date: ${text || "missing"}`);
  }
  return date;
}

function normalizePeriods(input: unknown): Period[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new Error("Add at least one reporting period");
  }
  const seen = new Set<string>();
  return input.map((raw: any, index) => {
    const periodId = String(raw?.periodId || "").trim();
    if (!periodId || seen.has(periodId)) {
      throw new Error("Reporting period IDs must be unique");
    }
    seen.add(periodId);
    const start = parseDate(raw.start);
    const end = parseDate(raw.end, true);
    if (start > end) {
      throw new Error(`The start date must be before the end date for "${raw.label || periodId}"`);
    }
    return {
      periodId,
      label: String(raw.label || `Period ${index + 1}`).trim(),
      start,
      end,
      isComparative: index > 0,
    };
  });
}

function normalizeColumns(input: unknown): Column[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new Error("Add at least one amount column");
  }
  const seen = new Set<string>();
  return input.map((raw: any, index) => {
    const columnId = String(raw?.columnId || "").trim();
    const label = String(raw?.label || "").trim();
    if (!columnId || seen.has(columnId)) {
      throw new Error("Amount column IDs must be unique");
    }
    if (!label) throw new Error(`Name amount column ${index + 1}`);
    seen.add(columnId);
    return { columnId, label };
  });
}

function normalizeRows(input: unknown, columns: Column[], periods: Period[]) {
  if (!Array.isArray(input)) throw new Error("Worksheet rows must be a list");
  const seen = new Set<string>();
  const columnIds = new Set(columns.map((column) => column.columnId));
  const periodIds = new Set(periods.map((period) => period.periodId));
  const previousRows = new Set<string>();

  return input.map((raw: any, index) => {
    const rowId = String(raw?.rowId || "").trim();
    const label = String(raw?.label || "").trim();
    const kind = raw?.kind || "normal";
    if (!rowId || seen.has(rowId)) throw new Error("Worksheet row IDs must be unique");
    if (!label) throw new Error(`Add a name for row ${index + 1}`);
    if (!["heading", "normal", "subtotal", "total"].includes(kind)) {
      throw new Error(`Unsupported row style for "${label}"`);
    }
    seen.add(rowId);
    const rawCells = Array.isArray(raw.cells) ? raw.cells : [];
    const cellsByColumn = new Map<string, any>();
    for (const cell of rawCells) {
      const columnId = String(cell?.columnId || "");
      if (!columnIds.has(columnId)) throw new Error(`Unknown amount column in "${label}"`);
      if (cellsByColumn.has(columnId)) throw new Error(`Duplicate cell in "${label}"`);
      cellsByColumn.set(columnId, cell);
    }

    const cells = columns.map((column, columnIndex) => {
      const cell = cellsByColumn.get(column.columnId) || {};
      const sourceType = kind === "heading" ? "blank" : cell.sourceType || "blank";
      if (!["account", "workbook", "formula", "manual", "blank"].includes(sourceType)) {
        throw new Error(`Unsupported cell source in "${label}"`);
      }
      const accountIds =
        sourceType === "account" && Array.isArray(cell.accountIds)
          ? cell.accountIds.map((id: unknown) => String(id))
          : [];
      if (
        accountIds.some((id: string) => !Types.ObjectId.isValid(id)) ||
        (sourceType === "account" && accountIds.length === 0)
      ) {
        throw new Error(`Choose valid account heads for "${label}"`);
      }
      const basis = ["opening", "movement", "closing"].includes(cell.basis)
        ? cell.basis
        : "movement";
      const sourceWorkbookId =
        sourceType === "workbook" ? String(cell.sourceWorkbookId || "") : "";
      if (
        sourceType === "workbook" &&
        (!Types.ObjectId.isValid(sourceWorkbookId) ||
          !String(cell.sourceRowId || "") ||
          !String(cell.sourceColumnId || ""))
      ) {
        throw new Error(`Choose a note or annexure line for "${label}"`);
      }
      const formulaTerms =
        sourceType === "formula" && Array.isArray(cell.formulaTerms)
          ? cell.formulaTerms.map((term: any) => ({
              rowId: String(term.rowId || ""),
              columnId: String(term.columnId || column.columnId),
              operation: term.operation === "less" ? "less" : "add",
            }))
          : [];
      if (sourceType === "formula" && !formulaTerms.length) {
        throw new Error(`Add at least one line to calculate "${label}"`);
      }
      for (const term of formulaTerms) {
        const sameRowEarlierColumn =
          term.rowId === rowId &&
          columns
            .slice(0, columnIndex)
            .some((previousColumn) => previousColumn.columnId === term.columnId);
        if (
          (!previousRows.has(term.rowId) && !sameRowEarlierColumn) ||
          !columnIds.has(term.columnId)
        ) {
          throw new Error(`Calculation for "${label}" must use an earlier worksheet cell`);
        }
      }
      const manualValues =
        sourceType === "manual" && Array.isArray(cell.manualValues)
          ? cell.manualValues.map((entry: any) => {
              const periodId = String(entry.periodId || "");
              const amount = Number(entry.amount);
              if (!periodIds.has(periodId) || !Number.isFinite(amount)) {
                throw new Error(`Enter a valid amount for "${label}"`);
              }
              return { periodId, amount };
            })
          : [];
      const manualValuesByPeriod = new Map(
        manualValues.map((entry: any) => [entry.periodId, entry.amount]),
      );
      if (manualValuesByPeriod.size !== manualValues.length) {
        throw new Error(`Manual amounts must have one value per period in "${label}"`);
      }
      return {
        columnId: column.columnId,
        sourceType,
        accountIds,
        basis,
        sourceWorkbookId,
        sourceRowId: String(cell.sourceRowId || ""),
        sourceColumnId: String(cell.sourceColumnId || ""),
        formulaTerms,
        manualValues:
          sourceType === "manual"
            ? periods.map((period) => ({
                periodId: period.periodId,
                amount: Number(manualValuesByPeriod.get(period.periodId) || 0),
              }))
            : [],
        reverseSign: cell.reverseSign === true,
      };
    });
    const operation = ["add", "less", "custom"].includes(raw.operation)
      ? raw.operation
      : "none";
    const customPrefix =
      operation === "custom"
        ? String(raw.customPrefix || "").trim().slice(0, 40)
        : "";
    if (operation === "custom" && !customPrefix) {
      throw new Error(`Enter a prefix for "${label}"`);
    }

    previousRows.add(rowId);
    return {
      rowId,
      label,
      kind,
      operation,
      customPrefix,
      cells,
    };
  });
}

function normalizeWorkbook(input: any, workbookType: FinancialWorkbookType) {
  const title = String(input?.title || "").trim();
  if (!title) throw new Error("Enter a workbook name");
  const periods = normalizePeriods(input.periods);
  const columns = normalizeColumns(input.columns);
  const rows = normalizeRows(input.rows || [], columns, periods);
  return { workbookType, title, periods, columns, rows };
}

async function validateSources(
  workbookType: FinancialWorkbookType,
  rows: any[],
  currentId?: string,
) {
  const sourceIds = [
    ...new Set(
      rows.flatMap((row) =>
        row.cells
          .filter((cell: any) => cell.sourceType === "workbook")
          .map((cell: any) => cell.sourceWorkbookId),
      ),
    ),
  ];
  const accountIds = [
    ...new Set(
      rows.flatMap((row) =>
        row.cells
          .filter((cell: any) => cell.sourceType === "account")
          .flatMap((cell: any) => cell.accountIds),
      ),
    ),
  ];
  if (accountIds.length) {
    const activeCount = await Account.countDocuments({
      _id: { $in: accountIds },
      deletedAt: { $exists: false },
    });
    if (activeCount !== accountIds.length) {
      throw new Error("One or more selected account heads are no longer available");
    }
  }
  if (!sourceIds.length) return;
  if (sourceIds.some((id) => !Types.ObjectId.isValid(id) || id === currentId)) {
    throw new Error("A worksheet cannot refer to itself");
  }
  const sources = await FinancialWorkbook.find({ _id: { $in: sourceIds } }).lean();
  const byId = new Map(sources.map((source) => [String(source._id), source]));
  for (const id of sourceIds) {
    const source = byId.get(id);
    const allowed =
      workbookType === "NOTE"
        ? source?.workbookType === "ANNEXURE"
        : workbookType === "REPORT"
          ? source?.workbookType === "ANNEXURE" || source?.workbookType === "NOTE"
          : false;
    if (!source || !allowed) {
      throw new Error("Choose an existing annexure or note as the source");
    }
  }
  for (const row of rows) {
    for (const cell of row.cells) {
      if (cell.sourceType !== "workbook") continue;
      const source = byId.get(cell.sourceWorkbookId);
      if (
        !source?.rows?.some((sourceRow: any) => sourceRow.rowId === cell.sourceRowId) ||
        !source.columns?.some((column: any) => column.columnId === cell.sourceColumnId)
      ) {
        throw new Error(`The selected source line for "${row.label}" no longer exists`);
      }
    }
  }
}

async function getAccountData(context: EvaluationContext) {
  if (!context.accounts) {
    const accounts = await Account.find({ deletedAt: { $exists: false } })
      .select("_id code name type parent")
      .lean();
    context.accounts = accounts.map((account) => ({
      _id: String(account._id),
      code: account.code,
      name: account.name,
      type: account.type,
      parent: account.parent ? String(account.parent) : undefined,
    }));
  }
  return context.accounts;
}

async function getBalances(
  period: Period,
  context: EvaluationContext,
): Promise<Map<string, any>> {
  const key = `${period.start.toISOString()}|${period.end.toISOString()}`;
  let pending = context.balances.get(key);
  if (!pending) {
    pending = getBalancesForPeriod(period.start, period.end);
    context.balances.set(key, pending);
  }
  return pending;
}

function getAccountIds(accountIds: string[], accounts: AccountRow[]) {
  const children = new Map<string, string[]>();
  for (const account of accounts) {
    if (!account.parent) continue;
    const list = children.get(account.parent) || [];
    list.push(account._id);
    children.set(account.parent, list);
  }
  const selected = new Set(accountIds);
  const excluded = new Set<string>();
  const walked = new Set<string>();
  const walkDescendants = (parentId: string) => {
    if (walked.has(parentId)) return;
    walked.add(parentId);
    for (const childId of children.get(parentId) || []) {
      if (selected.has(childId)) excluded.add(childId);
      walkDescendants(childId);
    }
  };
  accountIds.forEach(walkDescendants);
  const result = new Set<string>();
  const visit = (id: string) => {
    if (result.has(id)) return;
    result.add(id);
    (children.get(id) || []).forEach(visit);
  };
  accountIds.filter((id) => !excluded.has(id)).forEach(visit);
  return [...result];
}

function normalizedAmount(accountType: string, amount: number) {
  return accountType === "Asset" || accountType === "Expense"
    ? amount
    : -amount;
}

function accountAmount(
  account: AccountRow,
  balance: any,
  basis: string,
  reverseSign = false,
) {
  const rawAmount =
    basis === "opening"
      ? Number(balance?.opening || 0)
      : basis === "closing"
        ? Number(balance?.closing || 0)
        : Number(balance?.periodDr || 0) - Number(balance?.periodCr || 0);
  const amount = normalizedAmount(account.type, rawAmount);
  return reverseSign ? -amount : amount;
}

function selectedAccountRoots(accountIds: string[], accounts: AccountRow[]) {
  const selected = new Set(accountIds);
  const byId = new Map(accounts.map((account) => [account._id, account]));
  return accountIds.filter((id) => {
    let parentId = byId.get(id)?.parent;
    const visited = new Set<string>();
    while (parentId && !visited.has(parentId)) {
      if (selected.has(parentId)) return false;
      visited.add(parentId);
      parentId = byId.get(parentId)?.parent;
    }
    return true;
  });
}

function buildAccountBreakdown(
  accountIds: string[],
  accounts: AccountRow[],
  periods: Period[],
  periodBalances: Map<string, any>[],
  basis: string,
  reverseSign: boolean,
): AccountBreakdownNode[] {
  const byId = new Map(accounts.map((account) => [account._id, account]));
  const children = new Map<string, string[]>();
  for (const account of accounts) {
    if (!account.parent) continue;
    const childIds = children.get(account.parent) || [];
    childIds.push(account._id);
    children.set(account.parent, childIds);
  }

  const buildNode = (
    accountId: string,
    ancestors: Set<string>,
  ): AccountBreakdownNode | undefined => {
    const account = byId.get(accountId);
    if (!account || ancestors.has(accountId)) return undefined;
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(accountId);
    const childNodes = (children.get(accountId) || [])
      .map((childId) => buildNode(childId, nextAncestors))
      .filter((child): child is AccountBreakdownNode => Boolean(child));
    const directValues: Record<string, number> = {};
    const values: Record<string, number> = {};

    periods.forEach((period, index) => {
      const periodBalance = periodBalances[index].get(accountId);
      const directAmount = round2(
        accountAmount(account, periodBalance, basis, reverseSign),
      );
      directValues[period.periodId] = directAmount;
      values[period.periodId] = round2(
        directAmount +
          childNodes.reduce(
            (total, child) => total + child.values[period.periodId],
            0,
          ),
      );
    });

    return {
      accountId,
      code: account.code,
      name: account.name,
      type: account.type,
      directValues,
      values,
      children: childNodes,
    };
  };

  return selectedAccountRoots(accountIds, accounts)
    .map((accountId) => buildNode(accountId, new Set()))
    .filter((node): node is AccountBreakdownNode => Boolean(node));
}

async function loadSourceDocument(id: string, context: EvaluationContext) {
  const cached = context.sourceDocuments.get(id);
  if (cached) return cached;
  const source = await FinancialWorkbook.findById(id).lean();
  if (!source) throw new Error("A linked note or annexure no longer exists");
  context.sourceDocuments.set(id, source);
  return source;
}

async function evaluateWorkbook(
  workbook: any,
  periods: Period[],
  context: EvaluationContext,
  stack: Set<string>,
): Promise<{ rows: any[]; values: Map<string, number> }> {
  const workbookId = String(workbook._id || "preview");
  if (stack.has(workbookId)) {
    throw new Error("This workbook contains a circular source reference");
  }
  const periodKey = periods
    .map((period) => `${period.start.toISOString()}|${period.end.toISOString()}`)
    .join(";");
  const evaluationKey = `${workbookId}|${periodKey}`;
  const cachedEvaluation = context.evaluated.get(evaluationKey);
  if (cachedEvaluation) return cachedEvaluation;
  const nextStack = new Set(stack);
  nextStack.add(workbookId);
  const [accounts, periodBalances] = await Promise.all([
    getAccountData(context),
    Promise.all(periods.map((period) => getBalances(period, context))),
  ]);
  const accountById = new Map(accounts.map((account) => [account._id, account]));
  const columns: Column[] = workbook.columns || [];
  const values = new Map<string, number>();
  const valueKey = (rowId: string, columnId: string, periodId: string) =>
    `${rowId}::${columnId}::${periodId}`;
  const evaluatedRows = [];

  for (const row of workbook.rows || []) {
    const cells = new Map(
      (row.cells || []).map((cell: any) => [cell.columnId, cell]),
    );
    const accountBreakdown: Record<string, AccountBreakdownNode[]> = {};
    for (const column of columns) {
      const cell: any = cells.get(column.columnId);
      if (cell?.sourceType === "account") {
        accountBreakdown[column.columnId] = buildAccountBreakdown(
          getAccountIds(cell.accountIds || [], accounts),
          accounts,
          periods,
          periodBalances,
          cell.basis,
          cell.reverseSign === true,
        );
      }
    }
    const valuesByPeriod: Record<string, Record<string, number>> = {};
    for (let periodIndex = 0; periodIndex < periods.length; periodIndex++) {
      const period = periods[periodIndex];
      const balances = periodBalances[periodIndex];
      const savedPeriod =
        workbook.periods?.find(
          (saved: any) =>
            new Date(saved.start).getTime() === period.start.getTime() &&
            new Date(saved.end).getTime() === period.end.getTime(),
        ) || workbook.periods?.[periodIndex];
      valuesByPeriod[period.periodId] = {};
      for (const column of columns) {
        const cell: any = cells.get(column.columnId) || { sourceType: "blank" };
        let amount = 0;
        if (row.kind !== "heading") {
          if (cell.sourceType === "account") {
            for (const id of getAccountIds(cell.accountIds || [], accounts)) {
              const account = accountById.get(id);
              const balance = balances.get(id);
              if (!account || !balance) continue;
              amount += accountAmount(
                account,
                balance,
                cell.basis,
                cell.reverseSign === true,
              );
            }
          } else if (cell.sourceType === "manual") {
            amount = Number(
              cell.manualValues?.find(
                (entry: any) => entry.periodId === (savedPeriod?.periodId || period.periodId),
              )?.amount || 0,
            );
          } else if (cell.sourceType === "formula") {
            amount = (cell.formulaTerms || []).reduce(
              (total: number, term: any) => {
                const operand = values.get(
                  valueKey(term.rowId, term.columnId, period.periodId),
                );
                if (operand === undefined) {
                  throw new Error(`A calculation reference in "${row.label}" is missing`);
                }
                return total + (term.operation === "less" ? -operand : operand);
              },
              0,
            );
          } else if (cell.sourceType === "workbook") {
            const source = await loadSourceDocument(
              cell.sourceWorkbookId,
              context,
            );
            const sourceResult = await evaluateWorkbook(
              source,
              periods,
              context,
              nextStack,
            );
            amount =
              sourceResult.values.get(
                valueKey(cell.sourceRowId, cell.sourceColumnId, period.periodId),
              ) || 0;
          }
        }
        amount = round2(amount);
        values.set(valueKey(row.rowId, column.columnId, period.periodId), amount);
        valuesByPeriod[period.periodId][column.columnId] = amount;
      }
    }
    evaluatedRows.push({ ...row, values: valuesByPeriod, accountBreakdown });
  }

  const result = { rows: evaluatedRows, values };
  context.evaluated.set(evaluationKey, result);
  return result;
}

async function getWorkbookNumber(workbookType: FinancialWorkbookType) {
  const prefix =
    workbookType === "ANNEXURE"
      ? "Annexure"
      : workbookType === "NOTE"
        ? "Note"
        : "Report";
  const workbooks = await FinancialWorkbook.find({ workbookType })
    .select("workbookNo")
    .lean();
  const highest = workbooks.reduce((max, workbook) => {
    const match = new RegExp(`^${prefix} (\\d+)$`).exec(workbook.workbookNo || "");
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `${prefix} ${String(highest + 1).padStart(2, "0")}`;
}

export const financialWorkbookService = {
  async list(workbookType?: FinancialWorkbookType) {
    const filter = workbookType ? { workbookType } : {};
    return FinancialWorkbook.find(filter)
      .select("workbookType workbookNo title periods columns updatedAt")
      .sort({ workbookType: 1, updatedAt: -1 })
      .lean();
  },

  async get(id: string) {
    const workbook = await FinancialWorkbook.findById(id).lean();
    if (!workbook) throw new Error("Workbook not found");
    const periods = normalizePeriods(workbook.periods);
    const context: EvaluationContext = {
      sourceDocuments: new Map(),
      balances: new Map(),
      evaluated: new Map(),
    };
    const evaluated = await evaluateWorkbook(
      workbook,
      periods,
      context,
      new Set(),
    );
    return { ...workbook, periods, rows: evaluated.rows };
  },

  async preview(payload: any) {
    const workbookType = payload?.workbookType as FinancialWorkbookType;
    if (!["ANNEXURE", "NOTE", "REPORT"].includes(workbookType)) {
      throw new Error("Choose a valid workbook type");
    }
    const workbook = normalizeWorkbook(payload, workbookType);
    await validateSources(workbookType, workbook.rows, payload._id);
    const context: EvaluationContext = {
      sourceDocuments: new Map(),
      balances: new Map(),
      evaluated: new Map(),
    };
    const evaluated = await evaluateWorkbook(
      { ...workbook, _id: payload._id },
      workbook.periods,
      context,
      new Set(),
    );
    return { ...workbook, rows: evaluated.rows };
  },

  async create(payload: any, userId?: string) {
    const workbookType = payload?.workbookType as FinancialWorkbookType;
    if (!["ANNEXURE", "NOTE", "REPORT"].includes(workbookType)) {
      throw new Error("Choose a valid workbook type");
    }
    const workbook = normalizeWorkbook(payload, workbookType);
    await validateSources(workbookType, workbook.rows);
    const workbookNo = await getWorkbookNumber(workbookType);
    return FinancialWorkbook.create({
      ...workbook,
      workbookNo,
      createdBy: userId,
      updatedBy: userId,
    });
  },

  async update(id: string, payload: any, userId?: string) {
    const existing = await FinancialWorkbook.findById(id);
    if (!existing) throw new Error("Workbook not found");
    const workbook = normalizeWorkbook(
      { ...payload, workbookType: existing.workbookType },
      existing.workbookType as FinancialWorkbookType,
    );
    const dependents = await FinancialWorkbook.find({
      "rows.cells.sourceWorkbookId": id,
    })
      .select("title rows")
      .lean();
    const rowIds = new Set(workbook.rows.map((row: any) => row.rowId));
    const columnIds = new Set(workbook.columns.map((column) => column.columnId));
    for (const dependent of dependents) {
      for (const row of dependent.rows || []) {
        for (const cell of (row as any).cells || []) {
          if (
            cell.sourceWorkbookId === id &&
            (!rowIds.has(cell.sourceRowId) ||
              !columnIds.has(cell.sourceColumnId))
          ) {
            throw new Error(
              `"${row.label}" in "${dependent.title}" uses a line or amount column in this worksheet`,
            );
          }
        }
      }
    }
    await validateSources(
      existing.workbookType as FinancialWorkbookType,
      workbook.rows,
      id,
    );
    Object.assign(existing, workbook, { updatedBy: userId });
    await existing.save();
    return existing;
  },

  async delete(id: string) {
    const linked = await FinancialWorkbook.exists({
      "rows.cells.sourceWorkbookId": id,
    });
    if (linked) {
      throw new Error("Remove links to this workbook before deleting it");
    }
    const deleted = await FinancialWorkbook.findByIdAndDelete(id);
    if (!deleted) throw new Error("Workbook not found");
    return deleted;
  },

  async accounts() {
    return Account.find({ deletedAt: { $exists: false } })
      .select("_id code name type parent")
      .sort({ code: 1 })
      .lean();
  },
};

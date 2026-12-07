import { Types } from "mongoose";
import { Account } from "../models/account.model";
import {
  FinancialReportMapping,
  FINANCIAL_REPORT_SECTIONS,
  FinancialReportType,
} from "../models/financial-report-mapping.model";
import { getBalancesForPeriod } from "./ledger.service";
import { financialNoteService } from "./financial-note.service";

type MappingInput = {
  accountId: string;
  section: string;
  lineCode: string;
  lineLabel: string;
  displayOrder?: number;
};

const REPORT_LABELS: Record<FinancialReportType, string> = {
  FINANCIAL_POSITION: "Balance Sheet",
  PROFIT_LOSS: "Income Statement",
  CHANGES_IN_EQUITY: "Equity Statement",
};

const roundMoney = (value: number) =>
  Math.round((value + Number.EPSILON) * 100) / 100;

function signedBalance(accountType: string, debit: number, credit: number) {
  return accountType === "Asset" || accountType === "Expense"
    ? debit - credit
    : credit - debit;
}

async function loadAccountsAndMappings(reportType: FinancialReportType) {
  const [accounts, mappings] = await Promise.all([
    Account.find({}).sort({ code: 1 }).lean(),
    FinancialReportMapping.find({ reportType }).lean(),
  ]);
  const mappingByAccount = new Map(
    mappings.map((mapping) => [String(mapping.accountId), mapping]),
  );
  return { accounts, mappingByAccount, mappings };
}

async function loadStatementNotes(
  reportType: FinancialReportType,
  lineCodes: string[],
  periodEnd: Date,
) {
  if (!lineCodes.length) return new Map<string, any[]>();
  const { FinancialNote } = await import("../models/financial-note.model");
  const notes = await FinancialNote.find({
    deletedAt: { $exists: false },
    "statementRef.reportType": reportType,
    "statementRef.lineCode": { $in: lineCodes },
    $or: [
      { periodEnd: { $lte: periodEnd } },
      { periodEnd: { $exists: false } },
    ],
  })
    .select("noteNo title summary statementRef periodStart periodEnd year noteRows statementTotalRowId")
    .sort({ periodEnd: -1, updatedAt: -1, displayOrder: 1 })
    .lean();

  const byLine = new Map<string, any[]>();
  const latestPeriodByLine = new Map<string, number>();
  for (const note of notes) {
    const lineCode = note.statementRef?.lineCode;
    if (!lineCode) continue;
    const notePeriodEnd = note.periodEnd
      ? new Date(note.periodEnd).getTime()
      : Date.UTC(note.year, 5, 30, 23, 59, 59, 999);
    if (notePeriodEnd > periodEnd.getTime()) continue;
    const latestPeriod = latestPeriodByLine.get(lineCode);
    if (latestPeriod !== undefined && notePeriodEnd < latestPeriod) continue;
    if (latestPeriod === undefined || notePeriodEnd > latestPeriod) {
      latestPeriodByLine.set(lineCode, notePeriodEnd);
      byLine.set(lineCode, []);
    }
    const rows = byLine.get(lineCode) || [];
    rows.push(note);
    byLine.set(lineCode, rows);
  }
  return byLine;
}

export function parseReportDate(value: unknown, endOfDate = false): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const text = String(value);
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const parsed = dateOnly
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
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid date: ${text}`);
  }
  if (endOfDate && !dateOnly) parsed.setUTCHours(23, 59, 59, 999);
  return parsed;
}

function validateDateRange(from?: Date, to?: Date) {
  if (from && to && from > to) {
    throw new Error("The start date must be on or before the end date");
  }
}

export const financialReportService = {
  async listMappings() {
    const accounts = await Account.find({}).sort({ code: 1 }).lean();
    const mappings = await FinancialReportMapping.find({})
      .sort({ reportType: 1, displayOrder: 1, lineLabel: 1 })
      .lean();
    const byAccount = new Map<string, any[]>();
    for (const mapping of mappings) {
      const key = String(mapping.accountId);
      const rows = byAccount.get(key) || [];
      rows.push(mapping);
      byAccount.set(key, rows);
    }

    return {
      sections: FINANCIAL_REPORT_SECTIONS,
      reports: REPORT_LABELS,
      accounts: accounts.map((account) => ({
        ...account,
        reportMappings: byAccount.get(String(account._id)) || [],
      })),
    };
  },

  async saveMappings(
    reportType: FinancialReportType,
    inputs: MappingInput[],
    updatedBy?: string,
  ) {
    const allowedSections = FINANCIAL_REPORT_SECTIONS[reportType] as readonly string[] | undefined;
    if (!allowedSections) throw new Error("Unsupported financial report type");
    if (!Array.isArray(inputs)) throw new Error("Mappings must be an array");

    const seen = new Set<string>();
    const normalized = inputs.map((input) => {
      if (!Types.ObjectId.isValid(input.accountId)) {
        throw new Error(`Invalid account ID: ${input.accountId}`);
      }
      if (
        input.section !== "unmapped" &&
        !allowedSections.includes(input.section)
      ) {
        throw new Error(`Invalid section for ${reportType}: ${input.section}`);
      }
      const lineCode = String(input.lineCode || "").trim();
      const lineLabel = String(input.lineLabel || "").trim();
      if (!lineCode || !lineLabel) {
        throw new Error("Each mapping needs a line code and line label");
      }
      const key = String(input.accountId);
      if (seen.has(key)) throw new Error(`Duplicate account mapping: ${key}`);
      seen.add(key);
      return {
        accountId: new Types.ObjectId(key),
        reportType,
        section: input.section,
        lineCode,
        lineLabel,
        displayOrder: Number(input.displayOrder) || 0,
        ...(updatedBy && Types.ObjectId.isValid(updatedBy)
          ? { updatedBy: new Types.ObjectId(updatedBy) }
          : {}),
      };
    });

    const accountIds = normalized.map((entry) => entry.accountId);
    const validAccountCount = await Account.countDocuments({
      _id: { $in: accountIds },
    });
    if (validAccountCount !== accountIds.length) {
      throw new Error("One or more mapped accounts do not exist");
    }

    const session = await FinancialReportMapping.startSession();
    try {
      await session.withTransaction(async () => {
        for (const mapping of normalized) {
          await FinancialReportMapping.updateOne(
            { accountId: mapping.accountId, reportType },
            { $set: mapping },
            { upsert: true, runValidators: true, session },
          );
        }
        await FinancialReportMapping.deleteMany({
          reportType,
          ...(accountIds.length ? { accountId: { $nin: accountIds } } : {}),
          ...(accountIds.length ? {} : {}),
        }).session(session);
      });
    } finally {
      await session.endSession();
    }
    return this.listMappings();
  },

  async generateFinancialPosition(asOfDate: Date, comparativeDate?: Date) {
    const [currentBalances, priorBalances, loaded] = await Promise.all([
      getBalancesForPeriod(undefined, asOfDate),
      comparativeDate ? getBalancesForPeriod(undefined, comparativeDate) : null,
      loadAccountsAndMappings("FINANCIAL_POSITION"),
    ]);

    const groups: Record<string, any[]> = {
      currentAssets: [],
      nonCurrentAssets: [],
      currentLiabilities: [],
      nonCurrentLiabilities: [],
      equity: [],
    };
    const unmapped: any[] = [];

    for (const account of loaded.accounts) {
      const mapping = loaded.mappingByAccount.get(String(account._id));
      const current = currentBalances.get(String(account._id));
      const prior = priorBalances?.get(String(account._id));
      const amount = signedBalance(
        account.type,
        current?.periodDr || 0,
        current?.periodCr || 0,
      );
      const priorAmount = prior
        ? signedBalance(account.type, prior.periodDr, prior.periodCr)
        : undefined;
      if (!mapping || mapping.section === "unmapped") {
        if (Math.abs(amount) > 0.005 || Math.abs(priorAmount || 0) > 0.005) {
          unmapped.push({
            id: String(account._id),
            code: account.code,
            name: account.name,
            type: account.type,
            currentBalance: roundMoney(amount),
            priorBalance: priorAmount === undefined ? undefined : roundMoney(priorAmount),
          });
        }
        continue;
      }
      const section = mapping.section as keyof typeof groups;
      groups[section].push({
        id: String(account._id),
        code: account.code,
        name: account.name,
        group: mapping.lineLabel,
        section,
        lineCode: mapping.lineCode,
        currentBalance: roundMoney(amount),
        priorBalance: priorAmount === undefined ? undefined : roundMoney(priorAmount),
      });
    }

    const sectionNames: Record<string, string> = {
      currentAssets: "Current Assets",
      nonCurrentAssets: "Non-current Assets",
      currentLiabilities: "Current Liabilities",
      nonCurrentLiabilities: "Non-current Liabilities",
      equity: "Equity",
    };
    const reportGroups = Object.entries(groups).map(([section, accounts]) => ({
      name: sectionNames[section],
      section,
      accounts: accounts.sort((a, b) => a.code.localeCompare(b.code)),
      subtotalCurrent: accounts.reduce((sum, account) => sum + account.currentBalance, 0),
      subtotalPrior: accounts.reduce((sum, account) => sum + (account.priorBalance || 0), 0),
    }));
    const total = (sections: string[], field: "currentBalance" | "priorBalance") =>
      reportGroups
        .filter((group) => sections.includes(group.section))
        .reduce(
          (sum, group) =>
            sum + group.accounts.reduce((acc, account) => acc + (account[field] || 0), 0),
          0,
        );
    const assets = total(["currentAssets", "nonCurrentAssets"], "currentBalance");
    const liabilities = total(
      ["currentLiabilities", "nonCurrentLiabilities"],
      "currentBalance",
    );
    const equity = total(["equity"], "currentBalance");
    const priorAssets = total(["currentAssets", "nonCurrentAssets"], "priorBalance");
    const priorLiabilities = total(
      ["currentLiabilities", "nonCurrentLiabilities"],
      "priorBalance",
    );
    const priorEquity = total(["equity"], "priorBalance");
    const statementNotes = await loadStatementNotes(
      "FINANCIAL_POSITION",
      loaded.mappings.map((mapping) => mapping.lineCode),
      asOfDate,
    );
    const accountsWithNotes = reportGroups.map((group) => ({
      ...group,
      accounts: group.accounts.map((account) => ({
        ...account,
        noteRefs: (statementNotes.get(account.lineCode) || []).map((note) => ({
          _id: String(note._id),
          noteNo: note.noteNo,
          title: note.title,
        })),
        noteRef: (statementNotes.get(account.lineCode) || [])
          .map((note) => note.noteNo)
          .join(", "),
      })),
    }));

    return {
      asOfDate,
      comparativeDate,
      groups: accountsWithNotes.map((group) => ({
        ...group,
        notes: Array.from(
          new Set(group.accounts.flatMap((account) => statementNotes.get(account.lineCode) || [])),
        ),
      })),
      totals: {
        assetsTotal: roundMoney(assets),
        liabilitiesTotal: roundMoney(liabilities),
        equityTotal: roundMoney(equity),
        liabilitiesPlusEquity: roundMoney(liabilities + equity),
        balanced: unmapped.length === 0 && Math.abs(assets - liabilities - equity) < 0.01,
        priorAssetsTotal: comparativeDate ? roundMoney(priorAssets) : undefined,
        priorLiabilitiesPlusEquity: comparativeDate
          ? roundMoney(priorLiabilities + priorEquity)
          : undefined,
      },
      unmapped,
      mappingComplete: unmapped.length === 0,
    };
  },

  async generateProfitLoss(from: Date, to: Date, compareFrom?: Date, compareTo?: Date) {
    validateDateRange(from, to);
    if (compareFrom || compareTo) validateDateRange(compareFrom, compareTo);
    const [periodBalances, comparisonBalances, loaded] = await Promise.all([
      getBalancesForPeriod(from, to),
      compareFrom && compareTo
        ? getBalancesForPeriod(compareFrom, compareTo)
        : null,
      loadAccountsAndMappings("PROFIT_LOSS"),
    ]);
    const buckets: Record<string, any[]> = {
      revenue: [],
      costOfSales: [],
      selling: [],
      admin: [],
      nonOperating: [],
      financeCost: [],
      tax: [],
      otherComprehensiveIncome: [],
    };
    const unmapped: any[] = [];

    for (const account of loaded.accounts) {
      const mapping = loaded.mappingByAccount.get(String(account._id));
      const isProfitLossAccount =
        account.type === "Revenue" ||
        account.type === "Expense" ||
        mapping?.section === "otherComprehensiveIncome";
      if (!isProfitLossAccount) continue;
      const section = mapping?.section || account.plGroup;
      const current = periodBalances.get(String(account._id));
      const comparison = comparisonBalances?.get(String(account._id));
      const amount = signedBalance(
        account.type,
        current?.periodDr || 0,
        current?.periodCr || 0,
      );
      const compareAmount = comparison
        ? signedBalance(account.type, comparison.periodDr, comparison.periodCr)
        : undefined;
      if (
        mapping?.section === "unmapped" ||
        !section ||
        !Object.prototype.hasOwnProperty.call(buckets, section)
      ) {
        if (Math.abs(amount) > 0.005 || Math.abs(compareAmount || 0) > 0.005) {
          unmapped.push({
            id: String(account._id),
            code: account.code,
            name: account.name,
            amount: roundMoney(amount),
          });
        }
        continue;
      }
      buckets[section].push({
        accountId: String(account._id),
        code: account.code,
        name: mapping?.lineLabel || account.name,
        amount: roundMoney(amount),
        compareAmount: compareAmount === undefined ? undefined : roundMoney(compareAmount),
        lineCode: mapping?.lineCode || section,
      });
    }

    const totals = (source: Record<string, any[]>, compare = false) => {
      const totalFor = (key: string) =>
        source[key].reduce(
          (result: number, row: any) => result + (compare ? row.compareAmount || 0 : row.amount || 0),
          0,
        );
      const revenue = totalFor("revenue");
      const cost = totalFor("costOfSales");
      const grossProfit = revenue - cost;
      const selling = totalFor("selling");
      const admin = totalFor("admin");
      const operatingProfit = grossProfit - selling - admin;
      const nonOperating = totalFor("nonOperating");
      const financeCost = totalFor("financeCost");
      const profitBeforeTax = operatingProfit + nonOperating - financeCost;
      const tax = totalFor("tax");
      const otherComprehensiveIncome = totalFor("otherComprehensiveIncome");
      return {
        totalRevenue: roundMoney(revenue),
        totalCost: roundMoney(cost),
        grossProfit: roundMoney(grossProfit),
        totalSelling: roundMoney(selling),
        totalAdmin: roundMoney(admin),
        profitOps: roundMoney(operatingProfit),
        totalNonOp: roundMoney(nonOperating),
        totalFinance: roundMoney(financeCost),
        profitBeforeTax: roundMoney(profitBeforeTax),
        totalTax: roundMoney(tax),
        netProfit: roundMoney(profitBeforeTax - tax),
        otherComprehensiveIncome: roundMoney(otherComprehensiveIncome),
        totalComprehensiveIncome: roundMoney(
          profitBeforeTax - tax + otherComprehensiveIncome,
        ),
      };
    };
    const compareBuckets = Object.fromEntries(
      Object.entries(buckets).map(([section, entries]) => [
        section,
        entries.map((entry) => ({ ...entry, amount: entry.compareAmount || 0 })),
      ]),
    ) as Record<string, any[]>;
    const statementNotes = await loadStatementNotes(
      "PROFIT_LOSS",
      loaded.mappings.map((mapping) => mapping.lineCode),
      to,
    );
    const statementTotalsByLine = new Map<string, { amount: number; compareAmount?: number }>();
    for (const [lineCode, linkedNotes] of statementNotes) {
      const note = linkedNotes.find((candidate) =>
        candidate.statementTotalRowId ||
        candidate.statementRef?.totalRowId,
      );
      if (!note) continue;
      const totalRowId = note.statementTotalRowId || note.statementRef?.totalRowId;
      const calculated = await financialNoteService.getNoteWithCurrentBalances(
        String(note._id),
        {
          periodStart: from,
          periodEnd: to,
          comparativePeriodStart: compareFrom,
          comparativePeriodEnd: compareTo,
        },
      );
      const currentTotal = calculated.noteRows?.find(
        (row: any) => row.rowId === totalRowId,
      );
      if (!currentTotal) continue;
      statementTotalsByLine.set(lineCode, {
        amount: Number(currentTotal.amount) || 0,
        compareAmount: Number(currentTotal.comparativeAmount) || 0,
      });
    }
    for (const entries of Object.values(buckets)) {
      const usedLines = new Set<string>();
      for (const entry of entries) {
        const total = statementTotalsByLine.get(entry.lineCode);
        if (!total) continue;
        const isFirst = !usedLines.has(entry.lineCode);
        usedLines.add(entry.lineCode);
        entry.amount = isFirst ? roundMoney(total.amount) : 0;
        entry.compareAmount = isFirst ? roundMoney(total.compareAmount || 0) : 0;
      }
    }
    for (const entries of Object.values(compareBuckets)) {
      for (const entry of entries) {
        const currentEntry = Object.values(buckets).reduce<any>(
          (found, sectionEntries) =>
            found || sectionEntries.find((candidate: any) => candidate.accountId === entry.accountId),
          undefined,
        );
        if (currentEntry) entry.amount = currentEntry.compareAmount || 0;
      }
    }

    return {
      from,
      to,
      compareFrom,
      compareTo,
      current: buckets,
      compare: compareFrom && compareTo ? compareBuckets : null,
      totals: totals(buckets),
      compareTotals:
        compareFrom && compareTo ? totals(compareBuckets, false) : null,
      notes: Object.fromEntries(statementNotes),
      unmapped,
      mappingComplete: unmapped.length === 0,
    };
  },

  async generateChangesInEquity(
    from: Date,
    to: Date,
    compareFrom?: Date,
    compareTo?: Date,
  ) {
    validateDateRange(from, to);
    if (Boolean(compareFrom) !== Boolean(compareTo)) {
      throw new Error("Comparative start and end dates must be provided together");
    }
    if (compareFrom && compareTo) validateDateRange(compareFrom, compareTo);
    const [
      openingBalances,
      closingBalances,
      periodBalances,
      comparativeOpeningBalances,
      comparativeClosingBalances,
      comparativePeriodBalances,
      loaded,
    ] = await Promise.all([
      getBalancesForPeriod(undefined, new Date(from.getTime() - 1)),
      getBalancesForPeriod(undefined, to),
      getBalancesForPeriod(from, to),
      compareFrom
        ? getBalancesForPeriod(undefined, new Date(compareFrom.getTime() - 1))
        : null,
      compareTo ? getBalancesForPeriod(undefined, compareTo) : null,
      compareFrom && compareTo
        ? getBalancesForPeriod(compareFrom, compareTo)
        : null,
      loadAccountsAndMappings("CHANGES_IN_EQUITY"),
    ]);
    const rowsBySection: Record<string, any[]> = {};
    const unmapped: any[] = [];
    for (const account of loaded.accounts) {
      if (account.type !== "Equity") continue;
      const mapping = loaded.mappingByAccount.get(String(account._id));
      const opening = openingBalances.get(String(account._id));
      const closing = closingBalances.get(String(account._id));
      const movement = periodBalances.get(String(account._id));
      const comparativeOpening = comparativeOpeningBalances?.get(String(account._id));
      const comparativeClosing = comparativeClosingBalances?.get(String(account._id));
      const comparativeMovement = comparativePeriodBalances?.get(String(account._id));
      const openingAmount = (opening?.periodCr || 0) - (opening?.periodDr || 0);
      const movementAmount = (movement?.periodCr || 0) - (movement?.periodDr || 0);
      const closingAmount = (closing?.periodCr || 0) - (closing?.periodDr || 0);
      const comparativeOpeningAmount = comparativeOpening
        ? comparativeOpening.periodCr - comparativeOpening.periodDr
        : undefined;
      const comparativeMovementAmount = comparativeMovement
        ? comparativeMovement.periodCr - comparativeMovement.periodDr
        : undefined;
      const comparativeClosingAmount = comparativeClosing
        ? comparativeClosing.periodCr - comparativeClosing.periodDr
        : undefined;
      if (!mapping || mapping.section === "unmapped") {
        if (
          Math.abs(openingAmount) > 0.005 ||
          Math.abs(movementAmount) > 0.005 ||
          Math.abs(comparativeOpeningAmount || 0) > 0.005 ||
          Math.abs(comparativeMovementAmount || 0) > 0.005
        ) {
          unmapped.push({
            accountId: String(account._id),
            code: account.code,
            name: account.name,
            opening: roundMoney(openingAmount),
            movement: roundMoney(movementAmount),
            closing: roundMoney(closingAmount),
            comparativeOpening:
              comparativeOpeningAmount === undefined
                ? undefined
                : roundMoney(comparativeOpeningAmount),
            comparativeMovement:
              comparativeMovementAmount === undefined
                ? undefined
                : roundMoney(comparativeMovementAmount),
            comparativeClosing:
              comparativeClosingAmount === undefined
                ? undefined
                : roundMoney(comparativeClosingAmount),
          });
        }
        continue;
      }
      const key = mapping.section;
      const rows = rowsBySection[key] || [];
      rows.push({
        accountId: String(account._id),
        code: account.code,
        name: mapping.lineLabel,
        lineCode: mapping.lineCode,
        opening: roundMoney(openingAmount),
        movement: roundMoney(movementAmount),
        closing: roundMoney(closingAmount),
        comparativeOpening:
          comparativeOpeningAmount === undefined
            ? undefined
            : roundMoney(comparativeOpeningAmount),
        comparativeMovement:
          comparativeMovementAmount === undefined
            ? undefined
            : roundMoney(comparativeMovementAmount),
        comparativeClosing:
          comparativeClosingAmount === undefined
            ? undefined
            : roundMoney(comparativeClosingAmount),
      });
      rowsBySection[key] = rows;
    }
    const rows = Object.entries(rowsBySection).map(([section, accounts]) => ({
      section,
      label: section.replace(/([A-Z])/g, " $1"),
      accounts: accounts.sort((a, b) => a.code.localeCompare(b.code)),
      opening: roundMoney(accounts.reduce((sum, account) => sum + account.opening, 0)),
      movement: roundMoney(accounts.reduce((sum, account) => sum + account.movement, 0)),
      closing: roundMoney(accounts.reduce((sum, account) => sum + account.closing, 0)),
      comparativeOpening:
        compareFrom && compareTo
          ? roundMoney(accounts.reduce((sum, account) => sum + (account.comparativeOpening || 0), 0))
          : undefined,
      comparativeMovement:
        compareFrom && compareTo
          ? roundMoney(accounts.reduce((sum, account) => sum + (account.comparativeMovement || 0), 0))
          : undefined,
      comparativeClosing:
        compareFrom && compareTo
          ? roundMoney(accounts.reduce((sum, account) => sum + (account.comparativeClosing || 0), 0))
          : undefined,
    }));
    const statementNotes = await loadStatementNotes(
      "CHANGES_IN_EQUITY",
      loaded.mappings.map((mapping) => mapping.lineCode),
      to,
    );
    return {
      from,
      to,
      compareFrom,
      compareTo,
      rows,
      totals: {
        opening: roundMoney(rows.reduce((sum, row) => sum + row.opening, 0)),
        movement: roundMoney(rows.reduce((sum, row) => sum + row.movement, 0)),
        closing: roundMoney(rows.reduce((sum, row) => sum + row.closing, 0)),
        comparativeOpening: compareFrom && compareTo
          ? roundMoney(rows.reduce((sum, row) => sum + (row.comparativeOpening || 0), 0))
          : undefined,
        comparativeMovement: compareFrom && compareTo
          ? roundMoney(rows.reduce((sum, row) => sum + (row.comparativeMovement || 0), 0))
          : undefined,
        comparativeClosing: compareFrom && compareTo
          ? roundMoney(rows.reduce((sum, row) => sum + (row.comparativeClosing || 0), 0))
          : undefined,
      },
      notes: Object.fromEntries(statementNotes),
      unmapped,
      mappingComplete: unmapped.length === 0,
    };
  },
};

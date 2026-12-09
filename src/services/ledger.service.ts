// src/services/ledger.service.ts
import { Account } from "../models/account.model";
import { VoucherLine } from "../models/voucher-line.model";
import { Types } from "mongoose";

type TxFilter = {
  from?: Date;
  to?: Date;
  type?: string;
  status?: string;
  search?: string;
  sortBy?: string;
  sortDir?: "asc" | "desc";
  limit?: number;
  skip?: number;
  /** Filter by transaction category (Purchase, Sales, Production, Journal, Contra) */
  transactionCategory?: string;
  /** If true, include transactions from child accounts */
  includeChildren?: boolean;
};

/** Format a transaction for the ledger UI */
function formatTransaction(voucher: any, line: any) {
  return {
    id: `${String(voucher._id)}::${String(line._id)}`,
    entryId: voucher._id,
    accountId: String(line.accountId),
    accountCode: "",
    accountName: "",
    date: voucher.date,
    description: line.narration || "",
    reference: voucher.reference || voucher.voucherNo || "",
    debit: line.debit || 0,
    credit: line.credit || 0,
    balance: 0,
    journalEntry: {
      id: voucher._id,
      entryNumber: voucher.voucherNo || voucher._id,
      date: voucher.date,
      description: voucher.narration || "",
      reference: voucher.reference || "",
      status: voucher.status || "Draft",
      createdBy: voucher.createdBy || "System",
      createdAt: voucher.createdAt,
    },
    type: voucher.type || "Journal",
    transactionCategory: voucher.transactionCategory || null,
  };
}

/* ==================================================================
   getBalancesForPeriod – corrected opening balance logic.
   Opening = sum of (debit - credit) from all approved vouchers
   **before** the from date. Period movements are within [from, to].
================================================================== */
export async function getBalancesForPeriod(from?: Date, to?: Date, transactionCategory?: string) {
  const pipeline: any[] = [
    // Join voucher
    {
      $lookup: {
        from: "vouchers",
        localField: "voucherId",
        foreignField: "_id",
        as: "voucher",
      },
    },
    { $unwind: "$voucher" },
    // Only approved vouchers
    { $match: { "voucher.status": "Approved" } },
    ...(transactionCategory ? [{ $match: { "voucher.transactionCategory": transactionCategory } }] : []),

    // Flags: isBeforePeriod, isInPeriod
    {
      $addFields: {
        isBeforePeriod: from
          ? { $cond: [{ $lt: ["$voucher.date", from] }, 1, 0] }
          : 0,
        isInPeriod: {
          $cond: [
            {
              $and: [
                { $gte: ["$voucher.date", from || new Date(0)] },
                { $lte: ["$voucher.date", to || new Date()] },
              ],
            },
            1,
            0,
          ],
        },
      },
    },

    // Group by accountId
    {
      $group: {
        _id: "$accountId",
        opening: {
          $sum: {
            $multiply: [
              "$isBeforePeriod",
              { $subtract: ["$debit", "$credit"] },
            ],
          },
        },
        periodDr: { $sum: { $multiply: ["$isInPeriod", "$debit"] } },
        periodCr: { $sum: { $multiply: ["$isInPeriod", "$credit"] } },
      },
    },

    // Final projection
    {
      $project: {
        accountId: "$_id",
        opening: { $ifNull: ["$opening", 0] },
        periodDr: { $ifNull: ["$periodDr", 0] },
        periodCr: { $ifNull: ["$periodCr", 0] },
        closing: {
          $add: [
            { $ifNull: ["$opening", 0] },
            {
              $subtract: [
                { $ifNull: ["$periodDr", 0] },
                { $ifNull: ["$periodCr", 0] },
              ],
            },
          ],
        },
      },
    },
  ];

  const rows = await VoucherLine.aggregate(pipeline)
    .allowDiskUse(true)
    .exec();

  const map = new Map<
    string,
    { opening: number; periodDr: number; periodCr: number; closing: number }
  >();
  for (const r of rows) {
    map.set(String(r.accountId), {
      opening: r.opening,
      periodDr: r.periodDr,
      periodCr: r.periodCr,
      closing: r.closing,
    });
  }

  return map;
}

/** Convenience wrapper for a single account */
export async function getAccountBalance(
  accountId: string,
  from?: Date,
  to?: Date,
) {
  const map = await getBalancesForPeriod(from, to);
  return (
    map.get(accountId) ?? { opening: 0, periodDr: 0, periodCr: 0, closing: 0 }
  );
}

/** Enhanced balance details with additional metadata */
export async function getBalanceDetails(
  accountId: string,
  from?: Date,
  to?: Date,
) {
  const balance = await getAccountBalance(accountId, from, to);

  // Fetch voucher statistics for this account in the period
  const voucherStats = await VoucherLine.aggregate([
    { $match: { accountId: new Types.ObjectId(accountId) } },
    {
      $lookup: {
        from: "vouchers",
        localField: "voucherId",
        foreignField: "_id",
        as: "voucher",
      },
    },
    { $unwind: "$voucher" },
    { $match: { "voucher.status": "Approved" } },
    {
      $group: {
        _id: null,
        transactionCount: { $sum: 1 },
        uniqueVouchers: { $addToSet: "$voucher._id" },
        firstTransactionDate: { $min: "$voucher.date" },
        lastTransactionDate: { $max: "$voucher.date" },
        totalDebit: { $sum: "$debit" },
        totalCredit: { $sum: "$credit" },
      },
    },
  ]);

  const stats = voucherStats.length > 0 ? voucherStats[0] : {
    transactionCount: 0,
    uniqueVouchers: [],
    firstTransactionDate: null,
    lastTransactionDate: null,
    totalDebit: 0,
    totalCredit: 0,
  };

  const uniqueVoucherCount = stats.uniqueVouchers
    ? new Set(stats.uniqueVouchers.map((v: any) => String(v))).size
    : 0;

  return {
    ...balance,
    transactionCount: stats.transactionCount || 0,
    uniqueVoucherCount,
    periodStart: from,
    periodEnd: to,
    totalDebit: stats.totalDebit || 0,
    totalCredit: stats.totalCredit || 0,
    netMovement: (stats.totalDebit || 0) - (stats.totalCredit || 0),
  };
}

/* ==================================================================
   Ledger Service Object
================================================================== */
export const ledgerService = {
  /** List all active COA accounts */
  async listAccounts() {
    return Account.find({ deletedAt: { $exists: false } })
      .sort({ code: 1 })
      .lean();
  },

  /** Get paginated & filtered transactions for a single account */
  async getTransactionsForAccount(accountId: string, filter: TxFilter = {}) {
    const accountObjectId = new Types.ObjectId(accountId);
    let accountIds: Types.ObjectId[] = [accountObjectId];
    const accountLabels = new Map<string, { code: string; name: string }>();

    // If includeChildren is true, fetch all child account IDs
    if (filter.includeChildren) {
      const accounts = await Account.find({ deletedAt: null }).select("_id parent code name").lean();
      for (const account of accounts) accountLabels.set(String(account._id), { code: account.code, name: account.name });
      const visited = new Set([String(accountObjectId)]);
      for (let index = 0; index < accountIds.length; index++) {
        const parentId = String(accountIds[index]);
        for (const account of accounts) {
          const id = String(account._id);
          if (account.parent && String(account.parent) === parentId && !visited.has(id)) {
            visited.add(id);
            accountIds.push(new Types.ObjectId(id));
          }
        }
      }
    }

    // 1️⃣ Compute opening balance (sum of all approved txs before from)
    let openingBalance = 0;
    if (filter.from) {
      const agg = await VoucherLine.aggregate([
        { $match: { accountId: { $in: accountIds } } },
        {
          $lookup: {
            from: "vouchers",
            localField: "voucherId",
            foreignField: "_id",
            as: "voucher",
          },
        },
        { $unwind: "$voucher" },
        {
          $match: {
            "voucher.status": "Approved",
            "voucher.date": { $lt: filter.from },
          },
        },
        {
          $group: {
            _id: null,
            totalDebit: { $sum: "$debit" },
            totalCredit: { $sum: "$credit" },
          },
        },
      ]);
      if (agg.length > 0)
        openingBalance = (agg[0].totalDebit || 0) - (agg[0].totalCredit || 0);
    }

    // 2️⃣ Fetch lines for the period
    const dateFilter: any = {};
    if (filter.from) dateFilter.$gte = filter.from;
    if (filter.to) dateFilter.$lte = filter.to;

    const pipeline: any[] = [
      { $match: { accountId: { $in: accountIds } } },
      {
        $lookup: {
          from: "vouchers",
          localField: "voucherId",
          foreignField: "_id",
          as: "voucher",
        },
      },
      { $unwind: "$voucher" },
      { $match: { "voucher.status": "Approved" } },
    ];

    if (filter.from || filter.to)
      pipeline.push({ $match: { "voucher.date": dateFilter } });

    pipeline.push({
      $project: {
        _id: 1,
        voucherId: 1,
        accountId: 1,
        debit: 1,
        credit: 1,
        narration: 1,
        "voucher._id": 1,
        "voucher.voucherNo": 1,
        "voucher.date": 1,
        "voucher.type": 1,
        "voucher.transactionCategory": 1,
        "voucher.status": 1,
        "voucher.reference": 1,
        "voucher.narration": 1,
        "voucher.createdBy": 1,
        "voucher.createdAt": 1,
      },
    });
    pipeline.push({ $sort: { "voucher.date": 1, _id: 1 } });

    const lines = await VoucherLine.aggregate(pipeline).exec();
    let running = openingBalance;
    let txs = lines.map((l: any) => {
      const transaction = formatTransaction(l.voucher, l);
      const account = accountLabels.get(transaction.accountId);
      if (account) {
        transaction.accountCode = account.code;
        transaction.accountName = account.name;
      }
      running += transaction.debit - transaction.credit;
      return { ...transaction, balance: running };
    });

    // 3️⃣ Filter by type/search
    if (filter.type && filter.type !== "all")
      txs = txs.filter((t) => t.type === filter.type);
    if (filter.transactionCategory)
      txs = txs.filter((t) => t.transactionCategory === filter.transactionCategory);
    if (filter.search) {
      const q = filter.search.toLowerCase();
      txs = txs.filter(
        (t) =>
          (t.description || "").toLowerCase().includes(q) ||
          (t.reference || "").toLowerCase().includes(q) ||
          String(t.journalEntry.entryNumber).toLowerCase().includes(q) ||
          (t.journalEntry.description || "").toLowerCase().includes(q),
      );
    }

    // 4️⃣ Sorting
    const dir = filter.sortDir === "asc" ? 1 : -1;
    if (filter.sortBy) {
      txs.sort((a: any, b: any) => {
        const A = a[filter.sortBy as keyof typeof a];
        const B = b[filter.sortBy as keyof typeof b];
        if (filter.sortBy === "date")
          return dir * (new Date(A).getTime() - new Date(B).getTime());
        if (typeof A === "string" && typeof B === "string")
          return dir * A.localeCompare(B);
        if (typeof A === "number" && typeof B === "number")
          return dir * (A - B);
        return 0;
      });
    }

    // 5️⃣ Pagination
    const total = txs.length;
    const skip = filter.skip || 0;
    const limit = filter.limit || total;
    const pageSlice = txs.slice(skip, skip + limit);

    const enriched = pageSlice;

    const periodDebit = txs.reduce((s, x) => s + (x.debit || 0), 0);
    const periodCredit = txs.reduce((s, x) => s + (x.credit || 0), 0);

    return {
      transactions: enriched,
      meta: { total, returned: enriched.length, skip, limit },
      totals: {
        openingBalance,
        periodDebit,
        periodCredit,
        closingBalance: openingBalance + periodDebit - periodCredit,
      },
    };
  },

  /** Quick summary stats for a single account */
  async getLedgerSummary(accountId: string, from?: Date, to?: Date, includeChildren = false) {
    const result = await this.getTransactionsForAccount(accountId, { from, to, includeChildren, limit: 1 });
    const account = await Account.findById(accountId).lean();
    const { openingBalance, periodDebit: totalDebit, periodCredit: totalCredit, closingBalance } = result.totals;
    const txCount = result.meta.total;
    const avgTransaction =
      txCount > 0 ? (totalDebit + totalCredit) / txCount : 0;

    return {
      account: account || null,
      openingBalance,
      totalDebit,
      totalCredit,
      closingBalance,
      transactionCount: txCount,
      avgTransaction,
    };
  },
};
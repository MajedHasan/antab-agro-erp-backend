jest.mock("../src/models/account.model", () => ({ Account: { find: jest.fn(), findById: jest.fn() } }));
jest.mock("../src/models/voucher-line.model", () => ({ VoucherLine: { aggregate: jest.fn() } }));
jest.mock("../src/models/voucher.model", () => ({ Voucher: { updateMany: jest.fn() } }));

const { Account } = require("../src/models/account.model");
const { VoucherLine } = require("../src/models/voucher-line.model");
const { Voucher } = require("../src/models/voucher.model");
const { ledgerService, getBalancesForPeriod } = require("../src/services/ledger.service");
const { categorizeVouchers } = require("../src/migrations/1698967500_categorize_vouchers");

const ids = ["111111111111111111111111", "222222222222222222222222", "333333333333333333333333"];

beforeEach(() => jest.clearAllMocks());

test("summary includes sub-accounts when requested and uses approved voucher totals", async () => {
  Account.find.mockReturnValue({ select: () => ({ lean: async () => [
    { _id: ids[1], parent: ids[0] },
  ] }) });
  Account.findById.mockReturnValue({ lean: async () => ({ _id: ids[0] }) });
  VoucherLine.aggregate.mockImplementation((pipeline) => pipeline.some((stage) => stage.$group)
    ? Promise.resolve([{ totalDebit: 20, totalCredit: 5 }])
    : { exec: async () => [
      { _id: "a", accountId: ids[1], debit: 10, credit: 3, voucher: { _id: "a", date: new Date("2026-01-02") } },
    ] });
  const summary = await ledgerService.getLedgerSummary(ids[0], new Date("2026-01-01"), new Date("2026-12-31"), true);
  expect(summary).toMatchObject({ openingBalance: 15, totalDebit: 10, totalCredit: 3, closingBalance: 22 });
});

test("ledger searches voucher numbers, filters category and includes all descendant levels", async () => {
  Account.find.mockReturnValue({ select: () => ({ lean: async () => [
    { _id: ids[1], parent: ids[0] }, { _id: ids[2], parent: ids[1] },
  ] }) });
  const rows = [
    { _id: "a", accountId: ids[0], debit: 10, credit: 0, voucher: { _id: "a", voucherNo: "GR-1", date: new Date("2026-01-01"), transactionCategory: "Purchase" } },
    { _id: "b", accountId: ids[2], debit: 0, credit: 3, voucher: { _id: "b", voucherNo: "USE-2", date: new Date("2026-01-02"), transactionCategory: "Production" } },
    { _id: "c", accountId: ids[2], debit: 7, credit: 0, voucher: { _id: "c", voucherNo: "GR-3", reference: "receipt", date: new Date("2026-01-03"), transactionCategory: "Purchase" } },
  ];
  VoucherLine.aggregate.mockImplementation((pipeline) => pipeline.some((stage) => stage.$group)
    ? Promise.resolve([{ totalDebit: 5, totalCredit: 0 }])
    : { exec: async () => rows });
  const result = await ledgerService.getTransactionsForAccount(ids[0], {
    from: new Date("2026-01-01"), includeChildren: true, transactionCategory: "Purchase", search: "GR-3",
  });
  const pipeline = VoucherLine.aggregate.mock.calls[1][0];
  expect(pipeline[0].$match.accountId.$in.map(String)).toEqual(ids);
  expect(pipeline.find((stage) => stage.$project).$project["voucher.transactionCategory"]).toBe(1);
  expect(result.transactions).toHaveLength(1);
  expect(result.transactions[0].transactionCategory).toBe("Purchase");
  expect(result.transactions[0].balance).toBe(19);
});

test("voucher category is applied before ledger balances are aggregated", async () => {
  VoucherLine.aggregate.mockReturnValue({ allowDiskUse: () => ({ exec: async () => [] }) });
  await getBalancesForPeriod(new Date("2026-01-01"), new Date("2026-12-31"), "Purchase");
  expect(VoucherLine.aggregate.mock.calls[0][0]).toContainEqual({ $match: { "voucher.transactionCategory": "Purchase" } });
});

test("migration only corrects identifiable GR journal vouchers, preserving other categories", async () => {
  Voucher.updateMany.mockResolvedValue({ modifiedCount: 2 });
  await categorizeVouchers();
  expect(Voucher.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({ sourceModel: "GoodsReceipt", type: "Journal", $or: expect.arrayContaining([{ transactionCategory: "Journal" }]) }),
    { $set: { transactionCategory: "Purchase" } },
  );
});

const { buildBankPaymentLines } = require("../../frontend/components/accounts/vouchers/bankPaymentLines");

const accounts = [
  { _id: "bank", accountId: { _id: "bank-ledger" } },
  { _id: "expense", accountId: "expense-ledger" },
  { _id: "supplier", accountId: { _id: "supplier-ledger" } },
];

test("bank payment entries map voucher accounts to account heads and balance", () => {
  expect(buildBankPaymentLines(accounts, "bank", [
    { voucherAccountId: "expense", amount: 10, narration: "expense" },
    { voucherAccountId: "supplier", amount: 5, narration: "" },
  ])).toEqual([
    { accountId: "expense-ledger", debit: 10, credit: 0, narration: "expense" },
    { accountId: "supplier-ledger", debit: 5, credit: 0, narration: "" },
    { accountId: "bank-ledger", debit: 0, credit: 15, narration: "Bank payment" },
  ]);
});

test("invalid or unmapped entries cannot produce a voucher", () => {
  expect(() => buildBankPaymentLines(accounts, "missing", [])).toThrow("bank");
  expect(() => buildBankPaymentLines(accounts, "bank", [{ voucherAccountId: "expense", amount: 0 }])).toThrow("positive amount");
  expect(() => buildBankPaymentLines(accounts, "bank", [{ voucherAccountId: "missing", amount: 10 }])).toThrow("not linked");
});

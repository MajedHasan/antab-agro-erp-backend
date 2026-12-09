const { buildBankPaymentLines } = require("../../frontend/components/accounts/vouchers/bankPaymentLines");
const { buildVoucherLines, supportsVoucher } = require("../../frontend/components/accounts/vouchers/voucherSubmission");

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

const entry = (accountId, values = {}) => ({
  id: accountId, accountId, toAccountId: "", debit: 0, credit: 0, amount: 0, narration: "", ...values,
});

test.each(["BankPayment", "CashPayment", "BankReceive", "CashReceive"])(
  "%s maps entry and settlement accounts and balances the voucher",
  (type) => {
    const payment = type.endsWith("Payment");
    const lines = buildVoucherLines(type, accounts, [entry("expense", { amount: 25 })], "bank");
    expect(lines).toEqual([
      { accountId: "expense-ledger", debit: payment ? 25 : 0, credit: payment ? 0 : 25, narration: "" },
      { accountId: "bank-ledger", debit: payment ? 0 : 25, credit: payment ? 25 : 0, narration: payment ? "Payment" : "Receipt" },
    ]);
  },
);

test("journal and contra lines post the selected account heads on the correct sides", () => {
  expect(buildVoucherLines("Journal", accounts, [entry("expense", { debit: 12 }), entry("bank", { credit: 12 })], "")).toEqual([
    { accountId: "expense-ledger", debit: 12, credit: 0, narration: "" },
    { accountId: "bank-ledger", debit: 0, credit: 12, narration: "" },
  ]);
  expect(buildVoucherLines("Contra", accounts, [entry("bank", { toAccountId: "expense", amount: 7 })], "")).toEqual([
    { accountId: "bank-ledger", debit: 0, credit: 7, narration: "" },
    { accountId: "expense-ledger", debit: 7, credit: 0, narration: "" },
  ]);
});

test("rejects unbalanced, invalid, unmapped, and same-account lines", () => {
  expect(() => buildVoucherLines("Journal", accounts, [entry("expense", { debit: 5 })], "")).toThrow("totals must match");
  expect(() => buildVoucherLines("Journal", accounts, [entry("expense", { debit: 5, credit: 5 })], "")).toThrow("either");
  expect(() => buildVoucherLines("Contra", accounts, [entry("bank", { toAccountId: "bank", amount: 1 })], "")).toThrow("different");
  expect(() => buildVoucherLines("BankPayment", accounts, [entry("expense", { amount: 0 })], "bank")).toThrow("positive");
  expect(() => buildVoucherLines("BankReceive", accounts, [entry("missing", { amount: 1 })], "bank")).toThrow("linked");
  expect(() => buildVoucherLines("CashPayment", accounts, [entry("bank", { amount: 1 })], "bank")).toThrow("different");
});

test("voucher setup accepts unrestricted and All types as well as an explicit match", () => {
  expect(supportsVoucher([], "Journal")).toBe(true);
  expect(supportsVoucher(["All"], "CashReceive")).toBe(true);
  expect(supportsVoucher(["BankPayment"], "BankPayment")).toBe(true);
  expect(supportsVoucher(["BankPayment"], "CashPayment")).toBe(false);
});

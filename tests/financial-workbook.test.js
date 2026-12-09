jest.mock("../src/models/account.model", () => ({
  Account: { find: jest.fn(), countDocuments: jest.fn() },
}));
jest.mock("../src/models/financial-workbook.model", () => ({
  FinancialWorkbook: { find: jest.fn(), findById: jest.fn(), exists: jest.fn(), create: jest.fn(), findByIdAndDelete: jest.fn() },
}));
jest.mock("../src/services/ledger.service", () => ({
  getBalancesForPeriod: jest.fn(),
}));

const { Account } = require("../src/models/account.model");
const { FinancialWorkbook } = require("../src/models/financial-workbook.model");
const { getBalancesForPeriod } = require("../src/services/ledger.service");
const { financialWorkbookService } = require("../src/services/financial-workbook.service");
const { replaceWorksheetCell, stripComputedRow } = require("../../frontend/components/accounts/financial/worksheetCells");
const { nextYearPeriod, prepareNextYear } = require("../../frontend/components/accounts/financial/nextYear");

const parent = "111111111111111111111111";
const child = "222222222222222222222222";
const grandchild = "333333333333333333333333";
const noteId = "aaaaaaaaaaaaaaaaaaaaaaaa";
const periods = [
  { periodId: "current", label: "Current", start: "2026-07-01", end: "2027-06-30" },
  { periodId: "prior", label: "Prior", start: "2025-07-01", end: "2026-06-30" },
];
const columns = [{ columnId: "amount", label: "Amount" }];
const row = (rowId, cell, operation = "none") => ({
  rowId, label: rowId, kind: "normal", operation, cells: [cell],
});
const manual = (current, prior) => ({
  columnId: "amount", sourceType: "manual",
  manualValues: [{ periodId: "current", amount: current }, { periodId: "prior", amount: prior }],
});
const formula = (terms) => ({ columnId: "amount", sourceType: "formula", formulaTerms: terms });
const term = (rowId, operation = "add", columnId = "amount") => ({ rowId, columnId, operation });
const workbook = (rows, workbookType = "REPORT") => ({
  workbookType, title: "Test", periods: periods.map((p) => ({ ...p })), columns, rows,
});
const value = (result, rowId, periodId = "current", columnId = "amount") =>
  result.rows.find((item) => item.rowId === rowId).values[periodId][columnId];

beforeEach(() => {
  jest.clearAllMocks();
  const accounts = [
    { _id: parent, code: "1", name: "Sales", type: "Revenue" },
    { _id: child, code: "2", name: "Child", type: "Revenue", parent },
    { _id: grandchild, code: "3", name: "Grandchild", type: "Revenue", parent: child },
  ];
  Account.find.mockReturnValue({ select: () => ({ lean: async () => accounts }) });
  Account.countDocuments.mockImplementation(async ({ _id }) => _id.$in.length);
  getBalancesForPeriod.mockImplementation(async (start) => new Map(
    start.getUTCFullYear() === 2026
      ? [[child, { opening: 0, periodDr: 0, periodCr: 150, closing: -150 }],
         [grandchild, { opening: 0, periodDr: 0, periodCr: 50, closing: -50 }]]
      : [[child, { opening: 0, periodDr: 0, periodCr: 80, closing: -80 }]],
  ));
});

test("saves a source into an empty template cell and replaces an existing cell", () => {
  const source = { columnId: "amount", sourceType: "account" };
  expect(replaceWorksheetCell([], source)).toEqual([source]);
  expect(replaceWorksheetCell([{ columnId: "amount", sourceType: "blank" }], source)).toEqual([source]);
});

test("worksheet requests exclude large calculated breakdowns but preserve source configuration", () => {
  const row = { rowId: "sales", cells: [{ columnId: "amount", sourceType: "account", accountIds: [parent] }],
    values: { current: { amount: 10 } }, accountBreakdown: { amount: "x".repeat(150000) }, adjustmentBreakdown: {} };
  expect(JSON.stringify(row).length).toBeGreaterThan(100000);
  expect(stripComputedRow(row)).toEqual({ rowId: "sales", cells: row.cells });
  expect(JSON.stringify(stripComputedRow(row)).length).toBeLessThan(100000);
});

test("percentage calculations use chosen base and rate separately for each period", async () => {
  const result = await financialWorkbookService.preview(workbook([
    row("base", manual(1000, -200)),
    row("rate", manual(10, 5)),
    row("charge", {
      columnId: "amount", sourceType: "percentage",
      percentageBase: { rowId: "base", columnId: "amount" },
      percentageRate: { rowId: "rate", columnId: "amount" },
    }),
  ], "ANNEXURE"));
  expect(value(result, "charge")).toBe(100);
  expect(value(result, "charge", "prior")).toBe(-10);
  await expect(financialWorkbookService.preview(workbook([
    row("charge", { columnId: "amount", sourceType: "percentage", percentageBase: { rowId: "charge", columnId: "amount" } }),
  ]))).rejects.toThrow("Choose earlier cells");
});

test("PPE percentage uses earlier columns on the same asset row", async () => {
  const input = {
    ...workbook([], "ANNEXURE"),
    columns: ["cost", "rate", "charge"].map((columnId) => ({ columnId, label: columnId })),
    rows: [{ rowId: "asset", label: "Asset", kind: "normal", cells: [
      { ...manual(2000, 1000), columnId: "cost" },
      { ...manual(12.5, 5), columnId: "rate" },
      { columnId: "charge", sourceType: "percentage",
        percentageBase: { rowId: "asset", columnId: "cost" },
        percentageRate: { rowId: "asset", columnId: "rate" } },
    ] }],
  };
  const result = await financialWorkbookService.preview(input);
  expect(value(result, "asset", "current", "charge")).toBe(250);
  expect(value(result, "asset", "prior", "charge")).toBe(50);
  input.rows[0].cells[0].sourceType = "blank";
  await expect(financialWorkbookService.preview(input)).rejects.toThrow("Choose cells with amounts");
});

test("next year is a separate period and overlapping comparisons are rejected", () => {
  expect(nextYearPeriod(periods, "new")).toEqual({
    periodId: "new", label: "Current period", start: "2027-07-01", end: "2028-06-30", isComparative: false,
  });
  expect(() => nextYearPeriod([periods[0], { ...periods[0], start: "2027-07-01", end: "2028-06-30" }], "new"))
    .toThrow("overlaps");
});

test("next-year copy preserves original manual comparisons and does not change the saved worksheet", () => {
  const original = { ...workbook([row("stock", manual(500, 300))], "NOTE"), _id: noteId, workbookNo: "13" };
  const copy = prepareNextYear(original, "next");
  expect(copy._id).toBeUndefined();
  expect(copy.workbookNo).toBeUndefined();
  expect(copy.periods.map((period) => period.periodId)).toEqual(["next", "current", "prior"]);
  expect(copy.rows[0].cells[0].manualValues).toEqual([
    { periodId: "current", amount: 500 }, { periodId: "prior", amount: 300 }, { periodId: "next", amount: 0 },
  ]);
  expect(original.rows[0].cells[0].manualValues).toHaveLength(2);
  expect(original._id).toBe(noteId);
});

test("sales parent includes approved child and grandchild movements once per period", async () => {
  const result = await financialWorkbookService.preview(workbook([
    row("sales", { columnId: "amount", sourceType: "account", accountIds: [parent, child], basis: "movement" }),
  ]));
  expect(value(result, "sales")).toBe(200);
  expect(value(result, "sales", "prior")).toBe(80);
  const root = result.rows[0].accountBreakdown.amount[0];
  expect(root.values.current).toBe(200);
  expect(root.children[0].values.current).toBe(200);
  expect(root.children[0].children[0].values.current).toBe(50);
});

test("category filtering applies to account activity, descendants, adjustments and each period", async () => {
  getBalancesForPeriod.mockImplementation(async (start, end, category) => new Map(
    category === "Purchase"
      ? [[child, { periodDr: 0, periodCr: start.getUTCFullYear() === 2026 ? 40 : 20 }],
         [grandchild, { periodDr: 0, periodCr: 10 }]]
      : [[child, { periodDr: 0, periodCr: 150, closing: -150 }]],
  ));
  const purchase = { columnId: "amount", sourceType: "account", accountIds: [parent, child], basis: "movement", transactionCategory: "Purchase" };
  const result = await financialWorkbookService.preview(workbook([
    row("purchase", purchase),
    row("adjusted", { ...manual(100, 100), adjustments: [
      { sourceType: "account", operation: "less", accountIds: [parent], basis: "movement", transactionCategory: "Purchase" },
    ] }),
  ], "NOTE"));
  expect(value(result, "purchase")).toBe(50);
  expect(value(result, "purchase", "prior")).toBe(30);
  expect(value(result, "adjusted")).toBe(50);
  expect(result.rows[0].accountBreakdown.amount[0].values.current).toBe(50);
  expect(getBalancesForPeriod).toHaveBeenCalledWith(expect.any(Date), expect.any(Date), "Purchase");
  await expect(financialWorkbookService.preview(workbook([row("wrong", { ...purchase, basis: "closing" })]))).rejects.toThrow("period activity");
});

test("closing calculation supports additions and deductions, including explicit signs for unmarked lines", async () => {
  const result = await financialWorkbookService.preview(workbook([
    row("opening", manual(10, 20)),
    row("addition", manual(5, 6), "add"),
    row("used", manual(8, 4), "less"),
    row("adjustment", manual(2, 1)),
    row("closing", formula([term("opening"), term("addition"), term("used"), term("adjustment", "less")])),
    row("adjusted closing", formula([{ ...term("used"), overrideOperation: true }, term("adjustment", "less")]), "less"),
  ]));
  expect(value(result, "closing")).toBe(5);
  expect(value(result, "closing", "prior")).toBe(21);
  expect(value(result, "adjusted closing")).toBe(6);
});

test("saved same-row closing calculations retain explicit column signs", async () => {
  const saved = {
    _id: noteId, workbookType: "ANNEXURE", title: "Closing",
    periods: periods.map((period) => ({
      ...period,
      start: new Date(`${period.start}T00:00:00Z`),
      end: new Date(`${period.end}T23:59:59.999Z`),
    })),
    columns: ["opening", "addition", "used", "closing"].map((columnId) => ({ columnId, label: columnId })),
    rows: [{
      rowId: "asset", label: "Asset", kind: "normal", operation: "none",
      cells: [
        { ...manual(10, 20), columnId: "opening" },
        { ...manual(5, 6), columnId: "addition" },
        { ...manual(8, 4), columnId: "used" },
        { columnId: "closing", sourceType: "formula", formulaTerms: [term("asset", "add", "opening"), term("asset", "add", "addition"), term("asset", "less", "used")] },
      ],
    }],
  };
  FinancialWorkbook.findById.mockReturnValue({ lean: async () => saved });
  const result = await financialWorkbookService.get(noteId);
  expect(value(result, "asset", "current", "closing")).toBe(7);
  expect(value(result, "asset", "prior", "closing")).toBe(22);
  expect(getBalancesForPeriod.mock.calls[0][1].toISOString()).toBe("2027-06-30T23:59:59.999Z");
});

test("linked note manual values match dates, not period order; missing dates stay unavailable", async () => {
  const note = {
    _id: noteId, workbookType: "NOTE", title: "Note",
    periods: [
      { periodId: "note-prior", start: new Date("2025-07-01T00:00:00Z"), end: new Date("2026-06-30T23:59:59.999Z") },
      { periodId: "note-current", start: new Date("2026-07-01T00:00:00Z"), end: new Date("2027-06-30T23:59:59.999Z") },
    ],
    columns,
    rows: [row("note-total", {
      columnId: "amount", sourceType: "manual",
      manualValues: [{ periodId: "note-prior", amount: 25 }, { periodId: "note-current", amount: 60 }],
    })],
  };
  FinancialWorkbook.find.mockReturnValue({ lean: async () => [note] });
  FinancialWorkbook.findById.mockReturnValue({ lean: async () => note });
  const linked = row("linked", { columnId: "amount", sourceType: "workbook", sourceWorkbookId: noteId, sourceRowId: "note-total", sourceColumnId: "amount" });
  const input = workbook([linked, row("total", formula([term("linked")]))]);
  input.periods.push({ periodId: "other", label: "Other", start: "2024-07-01", end: "2025-06-30" });
  const result = await financialWorkbookService.preview(input);
  expect(value(result, "linked")).toBe(60);
  expect(value(result, "linked", "prior")).toBe(25);
  expect(value(result, "linked", "other")).toBeNull();
  expect(value(result, "total", "other")).toBeNull();
});

test("linked account-backed note evaluates voucher movement for the report's dates", async () => {
  const note = {
    _id: noteId, workbookType: "NOTE", title: "Sales note",
    periods: [{ periodId: "old", start: new Date("2024-07-01T00:00:00Z"), end: new Date("2025-06-30T23:59:59.999Z") }],
    columns,
    rows: [row("sales", { columnId: "amount", sourceType: "account", accountIds: [parent], basis: "movement" })],
  };
  FinancialWorkbook.find.mockReturnValue({ lean: async () => [note] });
  FinancialWorkbook.findById.mockReturnValue({ lean: async () => note });
  const result = await financialWorkbookService.preview(workbook([
    row("sales note", { columnId: "amount", sourceType: "workbook", sourceWorkbookId: noteId, sourceRowId: "sales", sourceColumnId: "amount" }),
  ]));
  expect(value(result, "sales note")).toBe(200);
  expect(value(result, "sales note", "prior")).toBe(80);
});

test("a link to a blank note line reports an error instead of showing zero", async () => {
  const note = {
    _id: noteId, workbookType: "NOTE", title: "Incomplete note",
    periods, columns,
    rows: [row("blank", { columnId: "amount", sourceType: "blank" })],
  };
  FinancialWorkbook.find.mockReturnValue({ lean: async () => [note] });
  await expect(financialWorkbookService.preview(workbook([
    row("linked", { columnId: "amount", sourceType: "workbook", sourceWorkbookId: noteId, sourceRowId: "blank", sourceColumnId: "amount" }),
  ]))).rejects.toThrow("Choose a line with an amount in the linked worksheet");
});

test("closing balances accept independent period additions and deductions without double counting descendants", async () => {
  const accountAdjustment = (periodId, operation, ids, basis = "movement") => ({
    periodId, operation, sourceType: "account", accountIds: ids, basis,
  });
  const result = await financialWorkbookService.preview(workbook([
    row("closing", {
      columnId: "amount", sourceType: "account", accountIds: [parent], basis: "closing",
      adjustments: [
        accountAdjustment("current", "less", [parent, child]),
        accountAdjustment("current", "less", [child]),
        accountAdjustment("prior", "add", [grandchild]),
      ],
    }),
  ]));
  expect(value(result, "closing")).toBe(-200);
  expect(value(result, "closing", "prior")).toBe(80);
  expect(result.rows[0].adjustmentBreakdown.amount.current).toMatchObject({
    base: 200, total: -200,
    adjustments: [{ amount: 200 }, { amount: 200 }],
  });
  expect(result.rows[0].accountBreakdown.amount[0].values.current).toBe(200);
});

test("saves period-specific adjustments and rejects invalid periods", async () => {
  FinancialWorkbook.exists.mockResolvedValue(false);
  FinancialWorkbook.create.mockImplementation(async (data) => data);
  const adjustment = { periodId: "current", operation: "less", sourceType: "account", accountIds: [child], basis: "movement" };
  const input = { ...workbook([row("closing", {
    columnId: "amount", sourceType: "account", accountIds: [parent], basis: "closing", adjustments: [adjustment],
  })]), workbookNo: "Report 1" };
  const saved = await financialWorkbookService.create(input);
  expect(saved.rows[0].cells[0].adjustments[0]).toMatchObject(adjustment);
  adjustment.periodId = "missing";
  await expect(financialWorkbookService.create(input)).rejects.toThrow("valid period");
});

test("one adjustment applies to every period on the voucher-derived closing balance", async () => {
  const accounts = [
    { _id: parent, code: "1", name: "Raw materials", type: "Asset" },
    { _id: child, code: "2", name: "Other adjustment", type: "Expense" },
  ];
  Account.find.mockReturnValue({ select: () => ({ lean: async () => accounts }) });
  getBalancesForPeriod.mockImplementation(async (start) => new Map(
    start.getUTCFullYear() === 2026
      ? [[parent, { opening: 10, periodDr: 5, periodCr: 8, closing: 7 }],
         [child, { opening: 0, periodDr: 2, periodCr: 0, closing: 2 }]]
      : [[parent, { opening: 4, periodDr: 3, periodCr: 1, closing: 6 }],
         [child, { opening: 0, periodDr: 1, periodCr: 0, closing: 1 }]],
  ));
  const result = await financialWorkbookService.preview(workbook([row("closing", {
    columnId: "amount", sourceType: "account", accountIds: [parent], basis: "closing",
    adjustments: [{ operation: "less", sourceType: "account", accountIds: [child], basis: "movement" }],
  })]));
  expect(value(result, "closing")).toBe(5);
  expect(value(result, "closing", "prior")).toBe(5);
  expect(result.rows[0].adjustmentBreakdown.amount.current.base).toBe(7);
  expect(result.rows[0].adjustmentBreakdown.amount.prior.base).toBe(6);
});

test("an all-period adjustment recalculates for linked report dates absent from the source worksheet", async () => {
  const source = {
    _id: noteId, workbookType: "NOTE", title: "Adjusted note",
    periods: [{ periodId: "old", start: new Date("2024-07-01T00:00:00Z"), end: new Date("2025-06-30T23:59:59.999Z") }],
    columns,
    rows: [row("closing", {
      columnId: "amount", sourceType: "account", accountIds: [parent], basis: "closing",
      adjustments: [{ periodId: "", operation: "less", sourceType: "account", accountIds: [grandchild], basis: "movement" }],
    })],
  };
  FinancialWorkbook.find.mockReturnValue({ lean: async () => [source] });
  FinancialWorkbook.findById.mockReturnValue({ lean: async () => source });
  const result = await financialWorkbookService.preview(workbook([row("linked", {
    columnId: "amount", sourceType: "workbook", sourceWorkbookId: noteId, sourceRowId: "closing", sourceColumnId: "amount",
  })]));
  expect(value(result, "linked")).toBe(150);
  expect(value(result, "linked", "prior")).toBe(80);
});

test("an all-period note adjustment uses each period's matching figure and propagates missing figures", async () => {
  const source = {
    _id: noteId, workbookType: "NOTE", title: "Stock note",
    periods: periods.map((p) => ({
      ...p, periodId: `source-${p.periodId}`, start: new Date(`${p.start}T00:00:00Z`), end: new Date(`${p.end}T23:59:59.999Z`),
    })),
    columns,
    rows: [row("amount", { columnId: "amount", sourceType: "manual", manualValues: [
      { periodId: "source-current", amount: 25 }, { periodId: "source-prior", amount: 10 },
    ] })],
  };
  FinancialWorkbook.find.mockReturnValue({ lean: async () => [source] });
  FinancialWorkbook.findById.mockReturnValue({ lean: async () => source });
  const input = workbook([row("closing", {
    columnId: "amount", sourceType: "account", accountIds: [parent], basis: "closing",
    adjustments: [{ operation: "less", sourceType: "workbook", sourceWorkbookId: noteId, sourceRowId: "amount", sourceColumnId: "amount" }],
  })]);
  input.periods.push({ periodId: "other", label: "Other", start: "2024-07-01", end: "2025-06-30" });
  const result = await financialWorkbookService.preview(input);
  expect(value(result, "closing")).toBe(175);
  expect(value(result, "closing", "prior")).toBe(70);
  expect(value(result, "closing", "other")).toBeNull();
});

test("adjustments can use notes and annexures and retain unavailable linked amounts", async () => {
  const annexId = "bbbbbbbbbbbbbbbbbbbbbbbb";
  const linkedPeriod = periods.map((p) => ({
    ...p, periodId: `source-${p.periodId}`,
    start: new Date(`${p.start}T00:00:00Z`), end: new Date(`${p.end}T23:59:59.999Z`),
  }));
  const note = {
    _id: noteId, workbookType: "NOTE", title: "Note", periods: linkedPeriod, columns,
    rows: [row("amount", { columnId: "amount", sourceType: "manual", manualValues: [
      { periodId: "source-current", amount: 300 }, { periodId: "source-prior", amount: 40 },
    ] })],
  };
  const annex = {
    _id: annexId, workbookType: "ANNEXURE", title: "Annexure", periods: linkedPeriod, columns,
    rows: [row("amount", { columnId: "amount", sourceType: "account", accountIds: [child], basis: "movement" })],
  };
  const sources = [note, annex];
  FinancialWorkbook.find.mockReturnValue({ lean: async () => sources });
  FinancialWorkbook.findById.mockImplementation((id) => ({ lean: async () => sources.find((s) => s._id === id) }));
  const adjustment = (id, periodId, operation) => ({
    sourceType: "workbook", sourceWorkbookId: id, sourceRowId: "amount", sourceColumnId: "amount", periodId, operation,
  });
  const input = workbook([row("closing", {
    columnId: "amount", sourceType: "account", accountIds: [parent], basis: "closing",
    adjustments: [adjustment(noteId, "current", "less"), adjustment(annexId, "prior", "add")],
  })], "ANNEXURE");
  input.periods.push({ periodId: "other", label: "Other", start: "2024-07-01", end: "2025-06-30" });
  input.rows[0].cells[0].adjustments.push(adjustment(noteId, "other", "add"));
  const result = await financialWorkbookService.preview(input);
  expect(value(result, "closing")).toBe(-100);
  expect(value(result, "closing", "prior")).toBe(160);
  expect(value(result, "closing", "other")).toBeNull();
});

test("linked adjustments follow the source worksheet period dates, not the report's IDs or order", async () => {
  const source = {
    _id: noteId, workbookType: "NOTE", title: "Adjusted note",
    periods: [...periods].reverse().map((p) => ({
      ...p, periodId: `note-${p.periodId}`, start: new Date(`${p.start}T00:00:00Z`), end: new Date(`${p.end}T23:59:59.999Z`),
    })),
    columns,
    rows: [row("closing", {
      columnId: "amount", sourceType: "account", accountIds: [parent], basis: "closing",
      adjustments: [{ periodId: "note-current", operation: "less", sourceType: "account", accountIds: [child], basis: "movement" }],
    })],
  };
  FinancialWorkbook.find.mockReturnValue({ lean: async () => [source] });
  FinancialWorkbook.findById.mockReturnValue({ lean: async () => source });
  const input = workbook([row("linked", { columnId: "amount", sourceType: "workbook", sourceWorkbookId: noteId, sourceRowId: "closing", sourceColumnId: "amount" })]);
  input.periods.push({ periodId: "other", label: "Other", start: "2024-07-01", end: "2025-06-30" });
  const result = await financialWorkbookService.preview(input);
  expect(value(result, "linked")).toBe(0);
  expect(value(result, "linked", "prior")).toBe(80);
  expect(value(result, "linked", "other")).toBeNull();
});

test("rejects circular adjustment links before saving or previewing", async () => {
  const annexId = "bbbbbbbbbbbbbbbbbbbbbbbb";
  const source = {
    _id: annexId, workbookType: "ANNEXURE", title: "Annexure", periods, columns,
    rows: [row("linked", { columnId: "amount", sourceType: "account", adjustments: [
      { sourceType: "workbook", sourceWorkbookId: noteId },
    ] })],
  };
  FinancialWorkbook.find.mockReturnValue({ lean: async () => [source] });
  const input = { ...workbook([row("closing", {
    ...manual(1, 1), adjustments: [{
      periodId: "current", operation: "less", sourceType: "workbook",
      sourceWorkbookId: annexId, sourceRowId: "linked", sourceColumnId: "amount",
    }],
  })], "NOTE"), _id: noteId };
  await expect(financialWorkbookService.preview(input)).rejects.toThrow("circular");
});

test("deletion and removal of referenced rows are blocked for adjustment links", async () => {
  const dependent = { title: "Dependent", rows: [row("adjusted", { adjustments: [
    { sourceType: "workbook", sourceWorkbookId: noteId, sourceRowId: "used", sourceColumnId: "amount" },
  ] })] };
  FinancialWorkbook.exists.mockResolvedValue(dependent);
  await expect(financialWorkbookService.delete(noteId)).rejects.toThrow("Remove links");
  expect(FinancialWorkbook.exists.mock.calls[0][0].$or).toContainEqual({ "rows.cells.adjustments.sourceWorkbookId": noteId });
  FinancialWorkbook.findById.mockResolvedValue({ workbookType: "NOTE" });
  FinancialWorkbook.find.mockReturnValue({ select: () => ({ lean: async () => [dependent] }) });
  await expect(financialWorkbookService.update(noteId, workbook([row("other", manual(1, 1))], "NOTE"))).rejects.toThrow("uses a line or amount column");
});

jest.mock("../src/services/crud.service", () => ({
  createCrudService: (model) => ({ model, withTransaction: (callback) => callback({}) }),
}));

const { Voucher } = require("../src/models/voucher.model");
const { VoucherLine } = require("../src/models/voucher-line.model");
const { JournalVoucherType } = require("../src/models/journal-voucher-type.model");
const WorkOrder = require("../src/models/workorder.model").default;
const { voucherService } = require("../src/services/voucher.service");

const id = "64a000000000000000000001";
const supplier = "64a000000000000000000002";
const lines = [
  { accountId: id, debit: 10, credit: 0 },
  { accountId: supplier, debit: 0, credit: 10 },
];

afterEach(() => jest.restoreAllMocks());

test("journal type is validated and persisted on creation", async () => {
  const exists = jest.spyOn(JournalVoucherType, "exists").mockResolvedValue({ _id: id });
  const create = jest.spyOn(Voucher, "create").mockImplementation(async ([doc]) => [{ _id: id, toObject: () => doc }]);
  jest.spyOn(VoucherLine, "insertMany").mockResolvedValue([]);

  const result = await voucherService.create({ type: "Journal", journalVoucherTypeId: id, lines });
  expect(exists).toHaveBeenCalledWith({ _id: id, isActive: true });
  expect(create.mock.calls[0][0][0].journalVoucherTypeId).toBe(id);
  expect(result.journalVoucherTypeId).toBe(id);
});

test("supplier work order is validated and persisted on creation", async () => {
  const exists = jest.spyOn(WorkOrder, "exists").mockResolvedValue({ _id: id });
  const create = jest.spyOn(Voucher, "create").mockImplementation(async ([doc]) => [{ _id: id, toObject: () => doc }]);
  jest.spyOn(VoucherLine, "insertMany").mockResolvedValue([]);

  const result = await voucherService.create({ type: "BankPayment", sourceModel: "Supplier", source: supplier, workOrderId: id, lines });
  expect(exists).toHaveBeenCalledWith({ _id: id, supplier, deletedAt: null });
  expect(create.mock.calls[0][0][0].workOrderId).toBe(id);
  expect(result.workOrderId).toBe(id);
});

test("rejects mismatched work orders and journal types before saving", async () => {
  jest.spyOn(WorkOrder, "exists").mockResolvedValue(null);
  const create = jest.spyOn(Voucher, "create");
  await expect(voucherService.create({ type: "CashPayment", sourceModel: "Supplier", source: supplier, workOrderId: id, lines })).rejects.toThrow("belonging to the selected supplier");
  await expect(voucherService.create({ type: "Contra", journalVoucherTypeId: id, lines })).rejects.toThrow("journal type");
  expect(create).not.toHaveBeenCalled();
});

test("updating the supplier cannot leave a work order linked to another supplier", async () => {
  const voucher = { status: "Pending", type: "BankPayment", sourceModel: "Supplier", source: supplier, workOrderId: id, save: jest.fn() };
  jest.spyOn(Voucher, "findById").mockReturnValue({ session: async () => voucher });
  jest.spyOn(WorkOrder, "exists").mockResolvedValue(null);
  await expect(voucherService.update(id, { source: "64a000000000000000000003", sourceModel: "Supplier" })).rejects.toThrow("belonging to the selected supplier");
  expect(voucher.save).not.toHaveBeenCalled();
});

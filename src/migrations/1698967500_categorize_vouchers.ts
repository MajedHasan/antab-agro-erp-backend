import { Voucher } from "../models/voucher.model";

export async function categorizeVouchers() {
  // GR inventory vouchers are journals linked to goods receipts. Freight payments
  // use a different voucher type and must not be reclassified as inventory purchases.
  const result = await Voucher.updateMany(
    {
      sourceModel: "GoodsReceipt",
      type: "Journal",
      $or: [
        { transactionCategory: { $exists: false } },
        { transactionCategory: null },
        { transactionCategory: "Journal" },
      ],
    },
    { $set: { transactionCategory: "Purchase" } },
  );
  console.log(`Goods receipt categorization: ${result.modifiedCount} inventory vouchers corrected`);

  const generated = [
    { prefix: /^WIP-(START|RET|CONV)-\d+$/, category: "Production" },
    { prefix: /^SALE-.+-\d+$/, category: "Sales" },
    { prefix: /^SR-.+-\d+$/, category: "Sales" },
  ];
  for (const { prefix, category } of generated) {
    const updated = await Voucher.updateMany(
      {
        type: "Journal",
        voucherNo: prefix,
        $or: [
          { transactionCategory: { $exists: false } },
          { transactionCategory: null },
          { transactionCategory: "Journal" },
        ],
      },
      { $set: { transactionCategory: category } },
    );
    console.log(`Generated ${category} voucher categorization: ${updated.modifiedCount} corrected`);
  }
}

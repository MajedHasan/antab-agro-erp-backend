import { Schema, model, Types } from "mongoose";

const accountSchema = new Schema(
  {
    code: { type: String, required: true, trim: true, unique: true },
    name: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: ["Asset", "Liability", "Equity", "Revenue", "Expense"],
      required: true,
    },
    category: { type: String, trim: true },
    parent: { type: Types.ObjectId, ref: "Account", default: null },

    // NOTE: leaving balance in schema as cache only.
    // Do NOT rely on it for reports — ledger (VoucherLine) is authoritative.
    balance: { type: Number, default: 0 },

    currency: { type: String, default: "USD" },
    status: { type: String, enum: ["Active", "Inactive"], default: "Active" },
    description: { type: String, trim: true },
    taxType: { type: String }, // optional for Revenue
    deletedAt: { type: Date, default: undefined }, // soft delete

    systemKey: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
      index: true,
    },

    // Profit & Loss grouping
    plGroup: {
      type: String,
      enum: [
        "revenue",
        "costOfSales",
        "selling",
        "admin",
        "nonOperating",
        "financeCost",
        "tax",
      ],
      default: undefined,
      trim: true,
    },

    // 🔧 Control account linkage (for balance sheet control totals)
    controlAccount: {
      type: Types.ObjectId,
      ref: "Account",
      default: null,
    },

    // 💷 Cash flow classification (Operating / Investing / Financing)
    cashFlowClassification: {
      type: String,
      enum: ["Operating", "Investing", "Financing"],
      default: null,
    },

    // 📊 Financial statement line mapping (IFRS/BFRS compliance)
    financialStatementLine: {
      type: String,
      enum: [
        "Assets",
        "Liabilities",
        "Equity",
        "Income",
        "Expenses",
        "OtherIncome",
        "OtherExpenses",
      ],
      default: null,
    },

    // 💰 BDT currency enforcement (BDT vs foreign currency)
    bdCurrency: {
      type: String,
      enum: ["BDT", "USD", "EUR", "GBP", "Other"],
      default: "BDT",
    },

    // 🛡️ Blocking indicator (prevents posting if true)
    isBlocking: {
      type: Boolean,
      default: false,
    },

    // 📅 Effective date for account activation (BFRS timing)
    effectiveFrom: {
      type: Date,
      default: null,
    },

    // 📝 Opening balance handling instruction
    openingBalanceHandling: {
      type: String,
      enum: ["Keep", "Reset", "Prorate"],
      default: "Keep",
    },
  },
  { timestamps: true },
);

export const Account = model("Account", accountSchema);

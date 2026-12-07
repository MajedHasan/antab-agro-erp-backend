import { Schema, model } from "mongoose";

const financialAnnexureSchema = new Schema(
  {
    annexureNo: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    type: { type: String, enum: ["PPE"], required: true, default: "PPE" },
    year: { type: Number, required: true },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    comparativePeriodStart: { type: Date, required: true },
    comparativePeriodEnd: { type: Date, required: true },
    rows: { type: [Schema.Types.Mixed], default: [] },
  },
  { timestamps: true },
);

financialAnnexureSchema.index({ year: 1, annexureNo: 1 }, { unique: true });

export const FinancialAnnexure = model(
  "FinancialAnnexure",
  financialAnnexureSchema,
);

import { Schema, model } from "mongoose";

const financialWorkbookSchema = new Schema(
  {
    workbookType: {
      type: String,
      enum: ["ANNEXURE", "NOTE", "REPORT"],
      required: true,
      index: true,
    },
    workbookNo: { type: String, trim: true },
    title: { type: String, required: true, trim: true },
    periods: { type: [Schema.Types.Mixed], default: [] },
    columns: { type: [Schema.Types.Mixed], default: [] },
    rows: { type: [Schema.Types.Mixed], default: [] },
    createdBy: { type: String },
    updatedBy: { type: String },
  },
  { timestamps: true },
);

financialWorkbookSchema.index({ workbookType: 1, updatedAt: -1 });

export const FinancialWorkbook = model(
  "FinancialWorkbook",
  financialWorkbookSchema,
);

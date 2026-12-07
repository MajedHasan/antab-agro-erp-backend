import { Schema, model, Types } from "mongoose";

export const FINANCIAL_REPORT_SECTIONS = {
  FINANCIAL_POSITION: [
    "currentAssets",
    "nonCurrentAssets",
    "currentLiabilities",
    "nonCurrentLiabilities",
    "equity",
  ],
  PROFIT_LOSS: [
    "revenue",
    "costOfSales",
    "selling",
    "admin",
    "nonOperating",
    "financeCost",
    "tax",
    "otherComprehensiveIncome",
  ],
  CHANGES_IN_EQUITY: [
    "shareCapital",
    "retainedEarnings",
    "reserves",
    "ownerContribution",
    "dividends",
    "otherMovements",
  ],
} as const;

export type FinancialReportType = keyof typeof FINANCIAL_REPORT_SECTIONS;

const financialReportMappingSchema = new Schema(
  {
    accountId: {
      type: Types.ObjectId,
      ref: "Account",
      required: true,
      index: true,
    },
    reportType: {
      type: String,
      enum: Object.keys(FINANCIAL_REPORT_SECTIONS),
      required: true,
    },
    section: {
      type: String,
      required: true,
    },
    lineCode: {
      type: String,
      required: true,
      trim: true,
    },
    lineLabel: {
      type: String,
      required: true,
      trim: true,
    },
    displayOrder: {
      type: Number,
      default: 0,
    },
    updatedBy: {
      type: Types.ObjectId,
      ref: "User",
    },
  },
  { timestamps: true },
);

financialReportMappingSchema.index(
  { accountId: 1, reportType: 1 },
  { unique: true },
);

export const FinancialReportMapping = model(
  "FinancialReportMapping",
  financialReportMappingSchema,
);

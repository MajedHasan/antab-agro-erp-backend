import mongoose from "mongoose";
import { Account } from "../models/account.model";

/**
 * MIGRATION: Update existing accounts with Phase 1 BFRS/IFRS properties
 * 
 * Adds the following fields to existing accounts (idempotent - safe to re-run):
 * - bdCurrency: "BDT" | "USD" | "EUR" | "GBP" | "Other" (default: "BDT")
 * - cashFlowClassification: "Operating" | "Investing" | "Financing" (default: null)
 * - financialStatementLine: Assets/Liabilities/Equity/Income/Expenses/OtherIncome/OtherExpenses (default: null)
 * - isBlocking: Boolean (default: false)
 * - effectiveFrom: Date (default: null)
 * - openingBalanceHandling: "Keep" | "Reset" | "Prorate" (default: "Keep")
 * 
 * This migration uses the model defaults where possible and only updates
 * fields that are currently undefined/null on existing accounts.
 */

async function updateAccountBfrsProperties() {
  console.log("🔄 Starting account BFRS properties migration...");

  const accounts = await Account.find({ deletedAt: { $exists: false } }).lean();
  let updated = 0;
  let skipped = 0;

  for (const acc of accounts) {
    const update: any = {};

    // Set bdCurrency based on code prefix (Bangladesh pattern)
    // Codes starting with "1" = BDT, "2" = USD, "3" = EUR
    if (acc.code) {
      if (acc.code.startsWith("1") && acc.bdCurrency === undefined) update.bdCurrency = "BDT";
      if (acc.code.startsWith("2") && acc.bdCurrency === undefined) update.bdCurrency = "USD";
      if (acc.code.startsWith("3") && acc.bdCurrency === undefined) update.bdCurrency = "EUR";
    }
    // If code doesn't match pattern, keep default "BDT"
    if (!acc.code && acc.bdCurrency === undefined) update.bdCurrency = "BDT";

    // Set cashFlowClassification based on account type
    if (acc.type === "Expense" && acc.cashFlowClassification === undefined) update.cashFlowClassification = "Operating";
    if (acc.type === "Asset" && acc.cashFlowClassification === undefined) update.cashFlowClassification = "Investing";
    if (acc.type === "Liability" && acc.cashFlowClassification === undefined) update.cashFlowClassification = "Financing";
    if (acc.type === "Revenue" && acc.cashFlowClassification === undefined) update.cashFlowClassification = "Operating";
    if (acc.type === "Equity" && acc.cashFlowClassification === undefined) update.cashFlowClassification = "Financing";

    // Set financialStatementLine based on category
    if (acc.category && acc.category.includes("Inventory") && acc.financialStatementLine === undefined) update.financialStatementLine = "Assets";
    if (acc.category && acc.category.includes("Expense") && acc.financialStatementLine === undefined) update.financialStatementLine = "Expenses";
    if (acc.category && acc.category.includes("Revenue") && acc.financialStatementLine === undefined) update.financialStatementLine = "Income";

    // Set defaults for fields that might be undefined
    if (acc.isBlocking === undefined) update.isBlocking = false;
    if (acc.openingBalanceHandling === undefined) update.openingBalanceHandling = "Keep";
    // effectiveFrom defaults to null (no specific BFRS effective date set)

    // Only update if we have changes
    if (Object.keys(update).length > 0) {
      await Account.updateOne({ _id: acc._id }, { $set: update });
      updated++;
    } else {
      skipped++;
    }
  }

  console.log(`✅ Migration complete: ${updated} accounts updated, ${skipped} already up to date`);
}

export { updateAccountBfrsProperties };

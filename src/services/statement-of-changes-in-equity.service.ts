import { financialReportService } from "./financial-report.service";
import { resolvePeriod } from "../utils/resolvePeriod";

export const statementOfChangesInEquityService = {
  async generate(from?: Date, to?: Date, year?: string) {
    if (!from || !to) {
      const selectedYear = year ? Number(year) : new Date().getFullYear();
      if (!Number.isInteger(selectedYear) || selectedYear < 1900) {
        throw new Error("A valid reporting year is required");
      }
      const range = resolvePeriod("yearly", String(selectedYear));
      from = range.from;
      to = range.to;
    }
    return financialReportService.generateChangesInEquity(from, to);
  },
};

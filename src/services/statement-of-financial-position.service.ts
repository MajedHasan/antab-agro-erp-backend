import { financialReportService } from "./financial-report.service";

export const statementOfFinancialPositionService = {
  async generate({
    asOfDate,
    comparativeDate,
  }: {
    asOfDate: Date;
    comparativeDate?: Date;
  }) {
    return financialReportService.generateFinancialPosition(
      asOfDate,
      comparativeDate,
    );
  },
};

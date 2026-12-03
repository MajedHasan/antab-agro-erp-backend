import { financialReportService } from "./financial-report.service";

export const statementOfProfitLossService = {
  async generate({
    from,
    to,
    compareFrom,
    compareTo,
  }: {
    from: Date;
    to: Date;
    compareFrom?: Date;
    compareTo?: Date;
  }) {
    return financialReportService.generateProfitLoss(
      from,
      to,
      compareFrom,
      compareTo,
    );
  },
};

import { Request, Response, NextFunction } from "express";
import { statementOfProfitLossService } from "../services/statement-of-profit-loss.service";
import { parseReportDate } from "../services/financial-report.service";
import { resolvePeriod } from "../utils/resolvePeriod";

export const statementOfProfitLossController = {
  async view(req: Request, res: Response, next: NextFunction) {
    try {
      const { periodType, period, comparePeriod, from, to, compareFrom, compareTo } =
        req.query;
      let startDate = parseReportDate(from);
      let endDate = parseReportDate(to, true);
      let compareStartDate = parseReportDate(compareFrom);
      let compareEndDate = parseReportDate(compareTo, true);

      if (!startDate || !endDate) {
        const type = periodType === "monthly" ? "monthly" : "yearly";
        const range = resolvePeriod(type, String(period || new Date().getFullYear()));
        startDate = range.from;
        endDate = range.to;
      }
      if ((!compareStartDate || !compareEndDate) && comparePeriod) {
        const type = periodType === "monthly" ? "monthly" : "yearly";
        const range = resolvePeriod(type, String(comparePeriod));
        compareStartDate = range.from;
        compareEndDate = range.to;
      }

      const data = await statementOfProfitLossService.generate({
        from: startDate,
        to: endDate,
        compareFrom: compareStartDate,
        compareTo: compareEndDate,
      });

      res.json(data);
    } catch (err) {
      next(err);
    }
  },
};

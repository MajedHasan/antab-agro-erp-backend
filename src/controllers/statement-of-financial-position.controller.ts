import { Request, Response, NextFunction } from "express";
import { statementOfFinancialPositionService } from "../services/statement-of-financial-position.service";
import { parseReportDate } from "../services/financial-report.service";
import { subYears } from "date-fns";

export const statementOfFinancialPositionController = {
  async view(req: Request, res: Response, next: NextFunction) {
    try {
      const { asOfDate, comparativeDate, comparative } = req.query;
      const parsedAsOfDate = parseReportDate(asOfDate, true);
      if (!parsedAsOfDate) throw new Error("asOfDate is required");
      const parsedComparativeDate = comparativeDate
        ? parseReportDate(comparativeDate, true)
        : comparative === "true"
          ? subYears(parsedAsOfDate, 1)
          : undefined;

      const data = await statementOfFinancialPositionService.generate({
        asOfDate: parsedAsOfDate,
        comparativeDate: parsedComparativeDate,
      });

      res.json(data);
    } catch (err) {
      next(err);
    }
  },
};

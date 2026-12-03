// src/controllers/statement-of-changes-in-equity.controller.ts
import { Request, Response, NextFunction } from "express";
import { statementOfChangesInEquityService } from "../services/statement-of-changes-in-equity.service";
import { parseReportDate } from "../services/financial-report.service";

export const statementOfChangesInEquityController = {
  async view(req: Request, res: Response, next: NextFunction) {
    try {
      const { year, from, to } = req.query;
      const startDate = parseReportDate(from);
      const endDate = parseReportDate(to, true);
      if (Boolean(startDate) !== Boolean(endDate)) {
        return res.status(400).json({
          success: false,
          message: "from and to must be provided together",
        });
      }
      const data = await statementOfChangesInEquityService.generate(
        startDate,
        endDate,
        year ? String(year) : undefined,
      );
      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  },
};

import { Request, Response, NextFunction } from "express";
import {
  FINANCIAL_REPORT_SECTIONS,
  FinancialReportType,
} from "../models/financial-report-mapping.model";
import {
  financialReportService,
  parseReportDate,
} from "../services/financial-report.service";

const isReportType = (value: unknown): value is FinancialReportType =>
  typeof value === "string" &&
  Object.prototype.hasOwnProperty.call(FINANCIAL_REPORT_SECTIONS, value);

function requiredDate(value: unknown, name: string, endOfDate = false) {
  const parsed = parseReportDate(value, endOfDate);
  if (!parsed) throw new Error(`${name} is required`);
  return parsed;
}

export const financialReportController = {
  async listMappings(_req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await financialReportService.listMappings(),
      });
    } catch (error) {
      next(error);
    }
  },

  async saveMappings(req: Request, res: Response, next: NextFunction) {
    try {
      const { reportType, mappings } = req.body || {};
      if (!isReportType(reportType)) {
        return res.status(400).json({
          success: false,
          message: "A valid reportType is required",
        });
      }
      const data = await financialReportService.saveMappings(
        reportType,
        mappings,
        (req as any).user?.userId,
      );
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async financialPosition(req: Request, res: Response, next: NextFunction) {
    try {
      const asOfDate = requiredDate(req.query.asOfDate, "asOfDate", true);
      const comparativeDate = req.query.comparativeDate
        ? requiredDate(req.query.comparativeDate, "comparativeDate", true)
        : undefined;
      res.json({
        success: true,
        data: await financialReportService.generateFinancialPosition(
          asOfDate,
          comparativeDate,
        ),
      });
    } catch (error) {
      next(error);
    }
  },

  async profitLoss(req: Request, res: Response, next: NextFunction) {
    try {
      const from = requiredDate(req.query.from, "from");
      const to = requiredDate(req.query.to, "to", true);
      const compareFrom = req.query.compareFrom
        ? requiredDate(req.query.compareFrom, "compareFrom")
        : undefined;
      const compareTo = req.query.compareTo
        ? requiredDate(req.query.compareTo, "compareTo", true)
        : undefined;
      if (Boolean(compareFrom) !== Boolean(compareTo)) {
        return res.status(400).json({
          success: false,
          message: "compareFrom and compareTo must be provided together",
        });
      }
      res.json({
        success: true,
        data: await financialReportService.generateProfitLoss(
          from,
          to,
          compareFrom,
          compareTo,
        ),
      });
    } catch (error) {
      next(error);
    }
  },

  async changesInEquity(req: Request, res: Response, next: NextFunction) {
    try {
      const from = requiredDate(req.query.from, "from");
      const to = requiredDate(req.query.to, "to", true);
      const compareFrom = req.query.compareFrom
        ? requiredDate(req.query.compareFrom, "compareFrom")
        : undefined;
      const compareTo = req.query.compareTo
        ? requiredDate(req.query.compareTo, "compareTo", true)
        : undefined;
      if (Boolean(compareFrom) !== Boolean(compareTo)) {
        return res.status(400).json({
          success: false,
          message: "compareFrom and compareTo must be provided together",
        });
      }
      res.json({
        success: true,
        data: await financialReportService.generateChangesInEquity(
          from,
          to,
          compareFrom,
          compareTo,
        ),
      });
    } catch (error) {
      next(error);
    }
  },
};

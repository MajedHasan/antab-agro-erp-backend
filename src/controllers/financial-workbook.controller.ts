import { Request, Response, NextFunction } from "express";
import { financialWorkbookService } from "../services/financial-workbook.service";
import type { FinancialWorkbookType } from "../services/financial-workbook.service";

function userId(req: Request) {
  const user = (req as any).user;
  return user?.id || user?._id || user?.userId;
}

export const financialWorkbookController = {
  async list(req: Request, res: Response, next: NextFunction) {
    try {
      const workbookType = req.query.type
        ? String(req.query.type).toUpperCase()
        : undefined;
      if (
        workbookType &&
        !["ANNEXURE", "NOTE", "REPORT"].includes(workbookType)
      ) {
        return res.status(400).json({
          success: false,
          message: "Choose a valid workbook type",
        });
      }
      res.json({
        success: true,
        data: await financialWorkbookService.list(
          workbookType as FinancialWorkbookType | undefined,
        ),
      });
    } catch (error) {
      next(error);
    }
  },

  async accounts(_req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await financialWorkbookService.accounts(),
      });
    } catch (error) {
      next(error);
    }
  },

  async preview(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await financialWorkbookService.preview(req.body || {}),
      });
    } catch (error) {
      next(error);
    }
  },

  async create(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await financialWorkbookService.create(
        req.body || {},
        userId(req),
      );
      res.status(201).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async get(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await financialWorkbookService.get(req.params.id),
      });
    } catch (error) {
      next(error);
    }
  },

  async update(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await financialWorkbookService.update(
          req.params.id,
          req.body || {},
          userId(req),
        ),
      });
    } catch (error) {
      next(error);
    }
  },

  async remove(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await financialWorkbookService.delete(req.params.id),
      });
    } catch (error) {
      next(error);
    }
  },
};

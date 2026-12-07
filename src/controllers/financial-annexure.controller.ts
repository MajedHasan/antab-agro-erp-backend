import { Request, Response, NextFunction } from "express";
import { financialAnnexureService } from "../services/financial-annexure.service";

export const financialAnnexureController = {
  async list(_req: Request, res: Response, next: NextFunction) {
    try {
      res.json({ success: true, data: await financialAnnexureService.list() });
    } catch (error) {
      next(error);
    }
  },

  async get(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await financialAnnexureService.getWithBalances(req.params.id),
      });
    } catch (error) {
      next(error);
    }
  },

  async create(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await financialAnnexureService.create(req.body || {});
      res.status(201).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async update(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await financialAnnexureService.update(req.params.id, req.body || {}),
      });
    } catch (error) {
      next(error);
    }
  },

  async remove(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await financialAnnexureService.delete(req.params.id),
      });
    } catch (error) {
      next(error);
    }
  },

  async preview(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await financialAnnexureService.preview(req.body || {}),
      });
    } catch (error) {
      next(error);
    }
  },
};

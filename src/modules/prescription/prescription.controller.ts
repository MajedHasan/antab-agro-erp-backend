import { Request, Response, NextFunction } from "express";
import { createCrudController } from "../../controllers/crud.controller";
import { prescriptionService } from "./prescription.service";

const base = createCrudController(prescriptionService, {
  defaultPopulate: [
    { path: "createdBy", select: "name mobileNo role" },
    { path: "cropId", select: "name" },
    { path: "pestTypeId", select: "name" },
    { path: "solutionId", select: "name" },
    { path: "doseId", select: "amount unit frequency duration" },
    { path: "crops.cropId", select: "name" },
    { path: "crops.pests.pestTypeId", select: "name" },
    { path: "crops.pests.solutions.solutionId", select: "name" },
    {
      path: "crops.pests.solutions.doses.doseId",
      select: "amount unit frequency duration",
    },
  ],
});

function getUser(req: Request): any {
  return (req as any)?.user || null;
}

export const prescriptionController = {
  ...base,

  async preview(req: Request, res: Response, next: NextFunction) {
    try {
      const { previewMessageBn, names } = await prescriptionService.buildPreviewMessage(req.body);

      res.json({
        success: true,
        data: { previewMessageBn, ...names },
      });
    } catch (error) {
      next(error);
    }
  },

  async create(req: Request, res: Response, next: NextFunction) {
    try {
      const user = getUser(req);

      if (!user?.userId) {
        res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
        return;
      }

      const data = await prescriptionService.createPrescription(
        req.body,
        user.userId,
      );

      res.status(201).json({
        success: true,
        data,
      });
    } catch (error) {
      next(error);
    }
  },

  async update(req: Request, res: Response, next: NextFunction) {
    try {
      const updated = await prescriptionService.updatePrescription(
        req.params.id,
        req.body,
      );

      res.json({
        success: true,
        data: updated,
      });
    } catch (error) {
      next(error);
    }
  },

  async getMy(req: Request, res: Response, next: NextFunction) {
    try {
      const user = getUser(req);

      if (!user?.userId) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
      }

      const data = await prescriptionService.getMyPrescriptions(
        user.userId,
        req.query,
      );

      res.json({
        success: true,
        ...data,
      });
    } catch (error) {
      next(error);
    }
  },

  async getAll(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await prescriptionService.getAllPrescriptions(req.query);

      res.json({
        success: true,
        ...data,
      });
    } catch (error) {
      next(error);
    }
  },
};

export type PrescriptionController = typeof prescriptionController;
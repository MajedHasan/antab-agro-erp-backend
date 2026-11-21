// src/controllers/sales-order.controller.ts

import { Request, Response, NextFunction } from "express";
import { salesOrderService } from "../services/sales-order.service";
import { createCrudController } from "./crud.controller";
import { parseListQuery } from "../utils/query";

export const salesOrderController = {
  ...createCrudController(salesOrderService),

  /* ================================
     LIST (with date range support)
     GET /sales-orders?fromDate=YYYY-MM-DD&toDate=YYYY-MM-DD
  ================================= */
  list: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const pq = parseListQuery(req, { page: 1, limit: 15 });
      const filter: any = { ...pq.filter };

      const {
        status,
        paymentMethod,
        customerId,
        warehouseId,
        fromDate,
        toDate,
        q,
      } = req.query as Record<string, string | undefined>;

      if (status) filter.status = status;
      if (paymentMethod) filter.paymentMethod = paymentMethod;
      if (customerId) filter.customerId = customerId;
      if (warehouseId) filter.warehouseId = warehouseId;

      if (fromDate || toDate) {
        filter.orderDate = {};
        if (fromDate) {
          filter.orderDate.$gte = new Date(
            `${String(fromDate)}T00:00:00.000+06:00`,
          );
        }
        if (toDate) {
          filter.orderDate.$lte = new Date(
            `${String(toDate)}T23:59:59.999+06:00`,
          );
        }
      }

      const result = await salesOrderService.list({
        filter,
        page: pq.page,
        limit: pq.limit,
        sort: pq.sort || "-createdAt",
        select: pq.select,
        populate: pq.populate,
        q: pq.q ?? (typeof q === "string" ? q : undefined),
      });

      res.json({ success: true, ...result });
    } catch (err) {
      next(err);
    }
  },

  /* ================================
     CREATE
  ================================= */
  create: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as any).user;

      if (!user) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
      }

      const payload = {
        ...req.body,
        createdBy: user.userId,
        updatedBy: user.userId,
      };

      const data = await salesOrderService.create(payload);

      res.status(201).json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  /* ================================
     UPDATE
  ================================= */
  update: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as any).user;

      if (!user) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
      }

      const data = await salesOrderService.update(req.params.id, {
        ...req.body,
        updatedBy: user.userId,
      });

      res.json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  /* ================================
     APPROVE
  ================================= */
  approve: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { role, remarks } = req.body;
      const user = (req as any).user;

      if (!user) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
      }

      if (!role) {
        return res.status(400).json({
          success: false,
          message: "role is required",
        });
      }

      const data = await salesOrderService.approve(
        req.params.id,
        role,
        user.userId,
        remarks,
      );

      res.json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  /* ================================
     REJECT
  ================================= */
  reject: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { role, remarks } = req.body;
      const user = (req as any).user;

      if (!user) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
      }

      if (!role) {
        return res.status(400).json({
          success: false,
          message: "role is required",
        });
      }

      const data = await salesOrderService.reject(
        req.params.id,
        role,
        user.userId,
        remarks,
      );

      res.json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  /* ================================
     SHIP
  ================================= */
  ship: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as any).user;

      if (!user) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
      }

      const result = await salesOrderService.ship(req.params.id, user.userId);

      res.json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  },

  /* ================================
     GET PRINTABLE INVOICE
  ================================= */
  getPrintableInvoice: async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const data = await salesOrderService.getPrintableInvoiceData(
        req.params.id,
      );

      res.json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  /* ================================
     DELIVER
  ================================= */
  deliver: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as any).user;

      if (!user) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
      }

      const { uploadedDocumentFileId } = req.body;

      if (!uploadedDocumentFileId) {
        return res.status(400).json({
          success: false,
          message: "uploadedDocumentFileId is required",
        });
      }

      const data = await salesOrderService.deliver(
        req.params.id,
        user.userId,
        uploadedDocumentFileId,
      );

      res.json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  /* ================================
     CANCEL
  ================================= */
  cancel: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await salesOrderService.cancel(req.params.id);

      res.json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  /* ================================
     UPLOAD DELIVERY CHALAN (DC)
  ================================= */
  uploadDc: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = (req as any).user;

      if (!user) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
      }

      const { dcMediaId } = req.body;

      if (!dcMediaId) {
        return res.status(400).json({
          success: false,
          message: "dcMediaId is required",
        });
      }

      const data = await salesOrderService.uploadDc(
        req.params.id,
        dcMediaId,
        user.userId,
      );

      res.json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  /* ================================
     🆕 ADD ATTACHMENT
     body: { mediaId, category?, label?, notes? }
  ================================= */
  addAttachment: async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const user = (req as any).user;

      if (!user) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
      }

      const { mediaId, category, label, notes } = req.body || {};

      if (!mediaId) {
        return res.status(400).json({
          success: false,
          message: "mediaId is required",
        });
      }

      const data = await salesOrderService.addAttachment(
        req.params.id,
        mediaId,
        user.userId,
        { category, label, notes },
      );

      return res.json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  },

  /* ================================
     🆕 REMOVE ATTACHMENT
  ================================= */
  removeAttachment: async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const user = (req as any).user;

      if (!user) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized",
        });
      }

      const data = await salesOrderService.removeAttachment(
        req.params.id,
        req.params.attachmentId,
        user.userId,
      );

      return res.json({
        success: true,
        data,
      });
    } catch (err) {
      next(err);
    }
  },
};
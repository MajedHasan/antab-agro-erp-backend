// src/routes/sales-order.routes.ts

import { Router } from "express";
import { createCrudRouter } from "./crud.routes";
import { salesOrderController } from "../controllers/sales-order.controller";
import salesOrderImportRouter from "../modules/sales/sales-order-import.routes";

const router = Router();

router.use("/import", salesOrderImportRouter);

/* =====================================================
   SALES ORDER WORKFLOW ROUTES
===================================================== */

/* ---------- APPROVAL FLOW ---------- */

router.post("/:id/approve", salesOrderController.approve);
router.post("/:id/reject", salesOrderController.reject);

/* ---------- SHIPPING FLOW ---------- */
router.post("/:id/ship", salesOrderController.ship);

/* ---------- PRINT FLOW ---------- */
router.get("/:id/print", salesOrderController.getPrintableInvoice);

/* ---------- DELIVERY FLOW ---------- */
router.post("/:id/deliver", salesOrderController.deliver);

/* ---------- CANCEL ---------- */
router.post("/:id/cancel", salesOrderController.cancel);

/* ---------- DELIVERY CHALAN (DC) ---------- */
router.post("/:id/upload-dc", salesOrderController.uploadDc);

/* ---------- 🆕 ATTACHMENTS ----------
   MUST be registered BEFORE the CRUD router so that
   `POST /:id/attachments` is not shadowed by `POST /:id`. */
router.post("/:id/attachments", salesOrderController.addAttachment);
router.delete(
  "/:id/attachments/:attachmentId",
  salesOrderController.removeAttachment,
);

/* =====================================================
   STANDARD CRUD ROUTES
===================================================== */

const crudRouter = createCrudRouter(salesOrderController);
router.use("/", crudRouter);

export default router;
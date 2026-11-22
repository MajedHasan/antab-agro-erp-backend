import { Router } from "express";
import { createCrudRouter } from "./crud.routes";
import { salesInvoiceController } from "../controllers/sales-invoice.controller";

const router = Router();

/* =====================================================
   CUSTOM ROUTES — MUST come before the CRUD router
===================================================== */

// 🆕 Collection-specific invoice list (with returned amounts)
router.get(
  "/for-collection",
  salesInvoiceController.listForCollection,
);


// ✅ Get invoice by order (VERY IMPORTANT for your flow)
router.get("/order/:orderId", salesInvoiceController.getByOrderId);

// ✅ Add payment
router.post("/:id/pay", salesInvoiceController.addPayment);

// ✅ Cancel invoice
router.post("/:id/cancel", salesInvoiceController.cancel);

/* ===============================
   Attach Standard CRUD Routes
================================ */

const crudRouter = createCrudRouter(salesInvoiceController);
router.use("/", crudRouter);

export default router;

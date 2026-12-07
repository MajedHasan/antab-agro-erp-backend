import { Router } from "express";
import { financialWorkbookController } from "../controllers/financial-workbook.controller";

const router = Router();

router.get("/", financialWorkbookController.list);
router.get("/accounts", financialWorkbookController.accounts);
router.post("/preview", financialWorkbookController.preview);
router.post("/", financialWorkbookController.create);
router.get("/:id", financialWorkbookController.get);
router.put("/:id", financialWorkbookController.update);
router.delete("/:id", financialWorkbookController.remove);

export default router;

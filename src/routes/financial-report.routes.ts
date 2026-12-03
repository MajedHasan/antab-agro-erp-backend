import { Router } from "express";
import { financialReportController } from "../controllers/financial-report.controller";

const router = Router();

router.get("/mappings", financialReportController.listMappings);
router.put("/mappings", financialReportController.saveMappings);
router.get("/financial-position", financialReportController.financialPosition);
router.get("/profit-loss", financialReportController.profitLoss);
router.get("/changes-in-equity", financialReportController.changesInEquity);

export default router;

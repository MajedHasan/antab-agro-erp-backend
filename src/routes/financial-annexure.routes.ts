import { Router } from "express";
import { financialAnnexureController } from "../controllers/financial-annexure.controller";

const router = Router();

router.get("/", financialAnnexureController.list);
router.post("/preview", financialAnnexureController.preview);
router.post("/", financialAnnexureController.create);
router.get("/:id", financialAnnexureController.get);
router.put("/:id", financialAnnexureController.update);
router.delete("/:id", financialAnnexureController.remove);

export default router;

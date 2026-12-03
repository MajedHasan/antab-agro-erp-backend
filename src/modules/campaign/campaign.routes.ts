import { Router } from "express";
import { createCrudRouter } from "../../routes/crud.routes";
import { campaignController, baseCampaignController } from "./campaign.controller";

const router = Router();

/* =====================================================
   CUSTOM CAMPAIGN ROUTES
====================================================== */

router.get("/settings", campaignController.getSettings);
router.put("/settings", campaignController.updateSettings);
router.post("/reach", campaignController.getReach);
router.get("/:id/activity", campaignController.getActivity);
router.post("/:id/activity", campaignController.recordActivity);
router.get("/:id/stats", campaignController.getStats);
router.get("/:id/report", campaignController.getReport);

/* =====================================================
   MESSAGE SEQUENCE ROUTES
====================================================== */

router.post("/:id/sequences/:channel", campaignController.addSequence);
router.patch("/:id/sequences/:channel/:sequenceId", campaignController.updateSequence);
router.delete("/:id/sequences/:channel/:sequenceId", campaignController.removeSequence);
router.post("/:id/sequences/:channel/reorder", campaignController.reorderSequences);

/* =====================================================
   CAMPAIGN ACTION ROUTES
====================================================== */

router.post("/:id/start", campaignController.start);
router.post("/:id/pause", campaignController.pause);
router.post("/:id/resume", campaignController.resume);
router.post("/:id/cancel", campaignController.cancel);
router.post("/:id/complete", campaignController.complete);

/* =====================================================
   CRUD ROUTES
====================================================== */

const crudRouter = createCrudRouter(baseCampaignController);
router.post("/", campaignController.create);
router.put("/:id", campaignController.update);
router.use("/", crudRouter);

export default router;
import { Request, Response, NextFunction } from "express";
import { createCrudController } from "../../controllers/crud.controller";
import { campaignService } from "./campaign.service";

export const baseCampaignController = createCrudController(campaignService, {
  defaultPopulate: [{ path: "createdBy", select: "name mobileNo role" }],
});

function getUser(req: Request): any {
  return (req as any)?.user || null;
}

export const campaignController = {
  ...baseCampaignController,

  async create(req: Request, res: Response, next: NextFunction) {
    try {
      const user = getUser(req);
      if (!user?.userId) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const data = await campaignService.createWithReach(req.body, user.userId);
      res.status(201).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async update(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await campaignService.updateWithReach(req.params.id, req.body);
      if (!data) {
        return res.status(404).json({ success: false, message: "Campaign not found" });
      }
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async getStats(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await campaignService.getCampaignWithStats(req.params.id);
      if (!data) {
        return res.status(404).json({ success: false, message: "Campaign not found" });
      }
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async getReport(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await campaignService.getCampaignReport(req.params.id);
      if (!data) {
        return res.status(404).json({ success: false, message: "Campaign not found" });
      }
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async addSequence(req: Request, res: Response, next: NextFunction) {
    try {
      const { channel } = req.params;
      const data = await campaignService.addSequence(req.params.id, channel as any, req.body);
      res.status(201).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async updateSequence(req: Request, res: Response, next: NextFunction) {
    try {
      const { channel, sequenceId } = req.params;
      const data = await campaignService.updateSequence(req.params.id, channel as any, sequenceId, req.body);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async removeSequence(req: Request, res: Response, next: NextFunction) {
    try {
      const { channel, sequenceId } = req.params;
      await campaignService.removeSequence(req.params.id, channel as any, sequenceId);
      res.json({ success: true, message: "Sequence removed" });
    } catch (error) {
      next(error);
    }
  },

  async reorderSequences(req: Request, res: Response, next: NextFunction) {
    try {
      const { channel } = req.params;
      const { sequenceIds } = req.body;
      const data = await campaignService.reorderSequences(req.params.id, channel as any, sequenceIds);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async start(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await campaignService.startCampaign(req.params.id);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async pause(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await campaignService.pauseCampaign(req.params.id);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async resume(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await campaignService.resumeCampaign(req.params.id);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async cancel(req: Request, res: Response, next: NextFunction) {
    try {
      const { reason } = req.body;
      if (!reason) {
        return res.status(400).json({ success: false, message: "Cancel reason is required" });
      }
      const data = await campaignService.cancelCampaign(req.params.id, reason);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async complete(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await campaignService.completeCampaign(req.params.id);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async getReach(req: Request, res: Response, next: NextFunction) {
    try {
      const input = { ...req.query, ...req.body };
      const filters = input.filters || input.targetFilters || input;
      const audienceSegments = Array.isArray(input.audienceSegments)
        ? input.audienceSegments
        : [];
      const targetFarmerIds = Array.isArray(input.targetFarmerIds)
        ? input.targetFarmerIds
        : [];

      const reach = await campaignService.calculateEstimatedReach(
        filters,
        audienceSegments,
        input.targetType,
        targetFarmerIds,
      );
      res.json({ success: true, data: { estimatedReach: reach } });
    } catch (error) {
      next(error);
    }
  },
};

export type CampaignController = typeof campaignController;
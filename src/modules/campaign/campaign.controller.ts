import { Request, Response, NextFunction } from "express";
import { createCrudController } from "../../controllers/crud.controller";
import { campaignService } from "./campaign.service";
import { CAMPAIGN_ACTIVITY_TYPES } from "./campaign-activity.model";

export const baseCampaignController = createCrudController(campaignService, {
  defaultPopulate: [{ path: "createdBy", select: "name mobileNo role" }],
});

function getUser(req: Request): any {
  return (req as any)?.user || null;
}

export const campaignController = {
  ...baseCampaignController,

  async getSettings(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await campaignService.getCampaignSettings();
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async updateSettings(req: Request, res: Response, next: NextFunction) {
    try {
      const user = getUser(req);
      if (!user?.userId) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const data = await campaignService.updateCampaignSettings(req.body, user.userId);
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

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

  async getActivity(req: Request, res: Response, next: NextFunction) {
    try {
      const limit = Number.parseInt(String(req.query.limit || "100"), 10);
      const data = await campaignService.listCampaignActivity(
        req.params.id,
        Number.isFinite(limit) ? limit : 100,
      );
      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  },

  async recordActivity(req: Request, res: Response, next: NextFunction) {
    try {
      const user = getUser(req);
      if (!user?.userId) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const { farmerMobile, farmerName, channel, eventType, occurredAt, metadata } = req.body;
      const normalizedChannel = String(channel || "").toUpperCase();
      const normalizedMobile = String(farmerMobile || "").trim();
      const validChannels = ["SMS", "VOICE", "WHATSAPP", "EMAIL"];

      if (!normalizedMobile || !/^\+?[0-9\s()-]{7,20}$/.test(normalizedMobile)) {
        return res.status(400).json({ success: false, message: "A valid farmer mobile number is required" });
      }
      if (!validChannels.includes(normalizedChannel)) {
        return res.status(400).json({ success: false, message: "A valid channel is required" });
      }
      if (!CAMPAIGN_ACTIVITY_TYPES.includes(eventType)) {
        return res.status(400).json({ success: false, message: "A valid activity type is required" });
      }
      if (occurredAt && Number.isNaN(new Date(occurredAt).getTime())) {
        return res.status(400).json({ success: false, message: "Activity date is invalid" });
      }
      if (metadata && JSON.stringify(metadata).length > 8192) {
        return res.status(400).json({ success: false, message: "Activity metadata is too large" });
      }

      const data = await campaignService.recordCampaignActivity(
        req.params.id,
        {
          farmerName: String(farmerName || "").trim(),
          farmerMobile: normalizedMobile,
          channel: normalizedChannel as "SMS" | "VOICE" | "WHATSAPP" | "EMAIL",
          eventType,
          details: String(req.body.details || "").trim(),
          linkUrl: String(req.body.linkUrl || "").trim(),
          externalEventId: req.body.externalEventId
            ? String(req.body.externalEventId).trim()
            : undefined,
          occurredAt: occurredAt ? new Date(occurredAt) : undefined,
          metadata,
        },
        user.userId,
      );
      if (!data) {
        return res.status(404).json({ success: false, message: "Campaign not found" });
      }
      res.status(201).json({ success: true, data });
    } catch (error: any) {
      if (error?.code === 11000) {
        return res.status(409).json({ success: false, message: "This provider event was already recorded" });
      }
      next(error);
    }
  },
};

export type CampaignController = typeof campaignController;
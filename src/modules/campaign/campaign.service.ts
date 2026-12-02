import { createCrudService } from "../../services/crud.service";
import Campaign, { ICampaign, CampaignChannel, CampaignStatus, IMessageSequence } from "./campaign.model";
import Prescription from "../prescription/prescription.model";
import mongoose, { Types } from "mongoose";

const base = createCrudService(Campaign, {
  defaultSort: "-createdAt",
  searchFields: ["name", "description"],
  allowedFilterFields: ["status", "targetType", "triggerType", "createdBy"],
  defaultPopulate: [{ path: "createdBy", select: "name mobileNo role" }],
});

const defaultChannelSequences = {
  sms: [],
  voice: [],
  whatsapp: [],
  email: [],
} as const;

function getDefaultStats(): ICampaign["stats"] {
  return {
    totalTargets: 0,
    sms: { sent: 0, delivered: 0, failed: 0, pending: 0, opened: 0, clicked: 0, replied: 0, converted: 0 },
    voice: { initiated: 0, answered: 0, failed: 0, pending: 0, completed: 0, durationSeconds: 0 },
    whatsapp: { sent: 0, delivered: 0, read: 0, failed: 0, pending: 0, replied: 0, clicked: 0 },
    email: { sent: 0, opened: 0, clicked: 0, failed: 0, pending: 0, replied: 0, unsubscribed: 0 },
  };
}

async function calculateEstimatedReach(filters: any): Promise<number> {
  const filter: any = {};
  if (filters.cropIds?.length) filter.cropId = { $in: filters.cropIds };
  if (filters.pestTypeIds?.length) filter.pestTypeId = { $in: filters.pestTypeIds };
  if (filters.solutionIds?.length) filter.solutionId = { $in: filters.solutionIds };
  if (filters.doseIds?.length) filter.doseId = { $in: filters.doseIds };
  if (filters.dateFrom || filters.dateTo) {
    filter.createdAt = {};
    if (filters.dateFrom) filter.createdAt.$gte = new Date(filters.dateFrom);
    if (filters.dateTo) filter.createdAt.$lte = new Date(filters.dateTo);
  }
  if (filters.smsStatus?.length) filter.smsStatus = { $in: filters.smsStatus };

  // Get unique farmers from prescriptions
  const prescriptions = await Prescription.find(filter).select("farmerMobile").lean();
  const uniqueMobiles = new Set(prescriptions.map((p: any) => p.farmerMobile));
  return uniqueMobiles.size;
}

function normalizeChannels(payload: Partial<ICampaign>): ICampaign["channels"] {
  const channels = (payload.channels || {}) as ICampaign["channels"];
  return {
    sms: {
      enabled: channels.sms?.enabled || false,
      templateId: channels.sms?.templateId,
      sequences: channels.sms?.sequences || [],
    },
    voice: {
      enabled: channels.voice?.enabled || false,
      templateId: channels.voice?.templateId,
      sequences: channels.voice?.sequences || [],
    },
    whatsapp: {
      enabled: channels.whatsapp?.enabled || false,
      templateId: channels.whatsapp?.templateId,
      sequences: channels.whatsapp?.sequences || [],
    },
    email: {
      enabled: channels.email?.enabled || false,
      templateId: channels.email?.templateId,
      sequences: channels.email?.sequences || [],
    },
  };
}

export const campaignService = {
  ...base,

  calculateEstimatedReach,

  async createWithReach(payload: Partial<ICampaign>, createdBy: string) {
    const estimatedReach = await calculateEstimatedReach(payload.targetFilters || {});
    return base.create({
      ...payload,
      channels: normalizeChannels(payload),
      estimatedReach,
      createdBy,
      status: "DRAFT",
      stats: getDefaultStats(),
    });
  },

  async updateWithReach(id: string, payload: Partial<ICampaign>) {
    const update: any = { ...payload };
    if (payload.channels) {
      update.channels = normalizeChannels(payload);
    }
    if (payload.targetFilters) {
      update.estimatedReach = await calculateEstimatedReach(payload.targetFilters);
    }
    return base.update(id, update);
  },

  async getCampaignWithStats(id: string) {
    const campaign = await Campaign.findById(id)
      .populate("createdBy", "name mobileNo role")
      .lean();
    return campaign;
  },

  async addSequence(campaignId: string, channel: CampaignChannel, sequence: Partial<IMessageSequence>) {
    const campaign = await Campaign.findById(campaignId);
    if (!campaign) throw new Error("Campaign not found");

    const newSequence = {
      _id: new Types.ObjectId(),
      order: sequence.order || 1,
      channel,
      delayMinutes: sequence.delayMinutes || 0,
      content: sequence.content || {},
      isActive: true,
    };

    if (!campaign.channels[channel].sequences) {
      campaign.channels[channel].sequences = [];
    }
    campaign.channels[channel].sequences.push(newSequence);
    await campaign.save();
    return newSequence;
  },

  async updateSequence(campaignId: string, channel: CampaignChannel, sequenceId: string, updates: Partial<IMessageSequence>) {
    const campaign = await Campaign.findById(campaignId);
    if (!campaign) throw new Error("Campaign not found");

    const seqIndex = campaign.channels[channel].sequences.findIndex((s: any) => s._id.toString() === sequenceId);
    if (seqIndex === -1) throw new Error("Sequence not found");

    campaign.channels[channel].sequences[seqIndex] = { ...campaign.channels[channel].sequences[seqIndex], ...updates };
    await campaign.save();
    return campaign.channels[channel].sequences[seqIndex];
  },

  async removeSequence(campaignId: string, channel: CampaignChannel, sequenceId: string) {
    const campaign = await Campaign.findById(campaignId);
    if (!campaign) throw new Error("Campaign not found");

    campaign.channels[channel].sequences = campaign.channels[channel].sequences.filter(
      (s: any) => s._id.toString() !== sequenceId
    );
    await campaign.save();
    return true;
  },

  async reorderSequences(campaignId: string, channel: CampaignChannel, sequenceIds: string[]) {
    const campaign = await Campaign.findById(campaignId);
    if (!campaign) throw new Error("Campaign not found");

    const sequences = campaign.channels[channel].sequences;
    const reordered = sequenceIds.map((id, index) => {
      const seq = sequences.find((s: any) => s._id.toString() === id);
      if (seq) return { ...seq, order: index + 1 };
      return null;
    }).filter(Boolean);

    campaign.channels[channel].sequences = reordered;
    await campaign.save();
    return reordered;
  },

  async startCampaign(id: string) {
    const campaign = await Campaign.findById(id);
    if (!campaign) throw new Error("Campaign not found");
    if (campaign.status !== "DRAFT" && campaign.status !== "SCHEDULED") {
      throw new Error("Campaign can only be started from DRAFT or SCHEDULED status");
    }

    campaign.status = "RUNNING";
    campaign.startedAt = new Date();
    await campaign.save();

    return campaign;
  },

  async pauseCampaign(id: string) {
    const campaign = await Campaign.findById(id);
    if (!campaign) throw new Error("Campaign not found");
    if (campaign.status !== "RUNNING") {
      throw new Error("Only RUNNING campaigns can be paused");
    }
    campaign.status = "PAUSED";
    await campaign.save();
    return campaign;
  },

  async resumeCampaign(id: string) {
    const campaign = await Campaign.findById(id);
    if (!campaign) throw new Error("Campaign not found");
    if (campaign.status !== "PAUSED") {
      throw new Error("Only PAUSED campaigns can be resumed");
    }
    campaign.status = "RUNNING";
    await campaign.save();
    return campaign;
  },

  async cancelCampaign(id: string, reason: string) {
    const campaign = await Campaign.findById(id);
    if (!campaign) throw new Error("Campaign not found");
    if (campaign.status === "COMPLETED" || campaign.status === "CANCELLED") {
      throw new Error("Cannot cancel completed or already cancelled campaign");
    }
    campaign.status = "CANCELLED";
    campaign.cancelledAt = new Date();
    campaign.cancelReason = reason;
    await campaign.save();
    return campaign;
  },

  async completeCampaign(id: string) {
    const campaign = await Campaign.findById(id);
    if (!campaign) throw new Error("Campaign not found");
    campaign.status = "COMPLETED";
    campaign.completedAt = new Date();
    await campaign.save();
    return campaign;
  },

  async updateStats(id: string, channel: CampaignChannel, updates: Partial<ICampaign["stats"]["sms"]>) {
    const updateKey = `stats.${channel}`;
    const setObj: any = {};
    Object.keys(updates).forEach((key) => {
      setObj[`${updateKey}.${key}`] = updates[key as keyof typeof updates];
    });
    return Campaign.findByIdAndUpdate(id, { $inc: setObj }, { new: true }).lean();
  },

  async getCampaignReport(id: string) {
    const campaign = await Campaign.findById(id)
      .populate("createdBy", "name mobileNo role")
      .lean();

    if (!campaign) throw new Error("Campaign not found");

    // Calculate rates
    const stats = campaign.stats;
    const report = {
      campaign,
      summary: {
        totalTargets: stats.totalTargets,
        totalSent: (stats.sms.sent || 0) + (stats.voice.initiated || 0) + (stats.whatsapp.sent || 0) + (stats.email.sent || 0),
        totalDelivered: (stats.sms.delivered || 0) + (stats.voice.answered || 0) + (stats.whatsapp.delivered || 0) + (stats.email.opened || 0),
      },
      channels: {
        sms: stats.sms ? {
          sent: stats.sms.sent,
          delivered: stats.sms.delivered,
          failed: stats.sms.failed,
          pending: stats.sms.pending,
          deliveryRate: stats.sms.sent > 0 ? ((stats.sms.delivered / stats.sms.sent) * 100).toFixed(2) : "0",
          openRate: stats.sms.sent > 0 ? ((stats.sms.opened / stats.sms.sent) * 100).toFixed(2) : "0",
          clickRate: stats.sms.sent > 0 ? ((stats.sms.clicked / stats.sms.sent) * 100).toFixed(2) : "0",
          replyRate: stats.sms.sent > 0 ? ((stats.sms.replied / stats.sms.sent) * 100).toFixed(2) : "0",
          conversionRate: stats.sms.sent > 0 ? ((stats.sms.converted / stats.sms.sent) * 100).toFixed(2) : "0",
        } : null,
        voice: stats.voice ? {
          initiated: stats.voice.initiated,
          answered: stats.voice.answered,
          failed: stats.voice.failed,
          answerRate: stats.voice.initiated > 0 ? ((stats.voice.answered / stats.voice.initiated) * 100).toFixed(2) : "0",
          completionRate: stats.voice.initiated > 0 ? ((stats.voice.completed / stats.voice.initiated) * 100).toFixed(2) : "0",
          avgDuration: stats.voice.durationSeconds && stats.voice.answered > 0
            ? Math.round(stats.voice.durationSeconds / stats.voice.answered)
            : 0,
        } : null,
        whatsapp: stats.whatsapp ? {
          sent: stats.whatsapp.sent,
          delivered: stats.whatsapp.delivered,
          read: stats.whatsapp.read,
          failed: stats.whatsapp.failed,
          deliveryRate: stats.whatsapp.sent > 0 ? ((stats.whatsapp.delivered / stats.whatsapp.sent) * 100).toFixed(2) : "0",
          readRate: stats.whatsapp.delivered > 0 ? ((stats.whatsapp.read / stats.whatsapp.delivered) * 100).toFixed(2) : "0",
          replyRate: stats.whatsapp.sent > 0 ? ((stats.whatsapp.replied / stats.whatsapp.sent) * 100).toFixed(2) : "0",
          clickRate: stats.whatsapp.sent > 0 ? ((stats.whatsapp.clicked / stats.whatsapp.sent) * 100).toFixed(2) : "0",
        } : null,
        email: stats.email ? {
          sent: stats.email.sent,
          opened: stats.email.opened,
          clicked: stats.email.clicked,
          failed: stats.email.failed,
          openRate: stats.email.sent > 0 ? ((stats.email.opened / stats.email.sent) * 100).toFixed(2) : "0",
          clickRate: stats.email.sent > 0 ? ((stats.email.clicked / stats.email.sent) * 100).toFixed(2) : "0",
          replyRate: stats.email.sent > 0 ? ((stats.email.replied / stats.email.sent) * 100).toFixed(2) : "0",
          unsubscribeRate: stats.email.sent > 0 ? ((stats.email.unsubscribed / stats.email.sent) * 100).toFixed(2) : "0",
        } : null,
      },
      timeline: [], // TODO: Add timeline events
    };

    return report;
  },

  async getUpcomingScheduled() {
    const now = new Date();
    return Campaign.find({
      status: "SCHEDULED",
      scheduledAt: { $gte: now, $lte: new Date(now.getTime() + 24 * 60 * 60 * 1000) },
    })
      .populate("createdBy", "name")
      .sort({ scheduledAt: 1 })
      .lean();
  },

  async getDueRecurring() {
    const now = new Date();
    return Campaign.find({
      status: { $in: ["SCHEDULED", "RUNNING"] },
      triggerType: "RECURRING",
      recurringPattern: { $exists: true },
    })
      .lean();
  },
};

export type CampaignService = typeof campaignService;
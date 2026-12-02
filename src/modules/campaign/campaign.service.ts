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

function buildPrescriptionFilter(filters: any = {}) {
  const and: any[] = [];
  const idFilters = {
    cropIds: filters.cropIds || [],
    pestTypeIds: filters.pestTypeIds || [],
    solutionIds: filters.solutionIds || [],
    doseIds: filters.doseIds || [],
  };
  const hasIdFilters = Object.values(idFilters).some((ids: any) => ids.length > 0);

  if (hasIdFilters) {
    const flatFilter: Record<string, unknown> = {};
    if (idFilters.cropIds.length) flatFilter.cropId = { $in: idFilters.cropIds };
    if (idFilters.pestTypeIds.length) flatFilter.pestTypeId = { $in: idFilters.pestTypeIds };
    if (idFilters.solutionIds.length) flatFilter.solutionId = { $in: idFilters.solutionIds };
    if (idFilters.doseIds.length) flatFilter.doseId = { $in: idFilters.doseIds };

    const solutionMatch: Record<string, unknown> = {};
    if (idFilters.solutionIds.length) solutionMatch.solutionId = { $in: idFilters.solutionIds };
    if (idFilters.doseIds.length) {
      solutionMatch.doses = { $elemMatch: { doseId: { $in: idFilters.doseIds } } };
    }

    const pestMatch: Record<string, unknown> = {};
    if (idFilters.pestTypeIds.length) pestMatch.pestTypeId = { $in: idFilters.pestTypeIds };
    if (Object.keys(solutionMatch).length) {
      pestMatch.solutions = { $elemMatch: solutionMatch };
    }

    const cropMatch: Record<string, unknown> = {};
    if (idFilters.cropIds.length) cropMatch.cropId = { $in: idFilters.cropIds };
    if (Object.keys(pestMatch).length) {
      cropMatch.pests = { $elemMatch: pestMatch };
    }

    and.push({
      $or: [flatFilter, { crops: { $elemMatch: cropMatch } }],
    });
  }

  const createdAt: Record<string, Date> = {};
  if (filters.dateFrom) createdAt.$gte = new Date(filters.dateFrom);
  if (filters.dateTo) {
    const endExclusive = new Date(filters.dateTo);
    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
    createdAt.$lt = endExclusive;
  }
  if (Object.keys(createdAt).length) and.push({ createdAt });
  if (filters.smsStatus?.length) and.push({ smsStatus: { $in: filters.smsStatus } });
  and.push({ farmerMobile: { $nin: ["", null] } });

  return and.length ? { $and: and } : {};
}

function uniqueMobileSet(values: unknown[]): Set<string> {
  return new Set(
    values
      .filter((mobile): mobile is string => typeof mobile === "string")
      .map((mobile) => mobile.trim())
      .filter(Boolean),
  );
}

async function getUniqueFarmerMobiles(filters: any = {}) {
  const mobiles = await Prescription.distinct(
    "farmerMobile",
    buildPrescriptionFilter(filters),
  );
  return uniqueMobileSet(mobiles);
}

async function calculateEstimatedReach(
  filters: any = {},
  audienceSegments: any[] = [],
  targetType: ICampaign["targetType"] = "PRESCRIPTION_FARMERS",
  targetFarmerIds: string[] = [],
): Promise<number> {
  if (targetType === "CUSTOM_LIST") {
    if (!targetFarmerIds.length) return 0;
    const mobiles: unknown[] = await Prescription.distinct("farmerMobile", {
      _id: { $in: targetFarmerIds },
      farmerMobile: { $nin: ["", null] },
    });
    return uniqueMobileSet(mobiles).size;
  }

  if (targetType === "ALL_FARMERS") {
    return (await getUniqueFarmerMobiles()).size;
  }

  if (!audienceSegments.length) {
    return (await getUniqueFarmerMobiles(filters)).size;
  }

  let matchedMobiles = new Set<string>();
  for (const [index, segment] of audienceSegments.entries()) {
    const current = await getUniqueFarmerMobiles(segment.filters);
    if (index === 0) {
      matchedMobiles = current;
    } else if (segment.operator === "OR") {
      matchedMobiles = new Set([...matchedMobiles, ...current]);
    } else {
      matchedMobiles = new Set(
        [...matchedMobiles].filter((mobile) => current.has(mobile)),
      );
    }
  }

  return matchedMobiles.size;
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
    const targetFilters =
      payload.targetFilters || payload.audienceSegments?.[0]?.filters || {};
    const estimatedReach = await calculateEstimatedReach(
      targetFilters,
      payload.audienceSegments,
      payload.targetType,
      payload.targetFarmerIds?.map(String),
    );
    return base.create({
      ...payload,
      targetFilters,
      channels: normalizeChannels(payload),
      estimatedReach,
      createdBy,
      status: payload.triggerType === "SCHEDULED" ? "SCHEDULED" : "DRAFT",
      stats: { ...getDefaultStats(), totalTargets: estimatedReach },
    });
  },

  async updateWithReach(id: string, payload: Partial<ICampaign>) {
    const update: any = { ...payload };
    const needsCurrent =
      payload.targetFilters ||
      payload.audienceSegments ||
      payload.targetType ||
      payload.targetFarmerIds ||
      payload.triggerType;
    const current = needsCurrent
      ? await Campaign.findById(id).lean<ICampaign | null>()
      : null;
    if (needsCurrent && !current) return null;

    if (payload.channels) {
      update.channels = normalizeChannels(payload);
    }
    if (
      payload.targetFilters ||
      payload.audienceSegments ||
      payload.targetType ||
      payload.targetFarmerIds
    ) {
      const targetFilters =
        payload.targetFilters ||
        payload.audienceSegments?.[0]?.filters ||
        current?.targetFilters ||
        {};
      update.targetFilters = targetFilters;
      update.estimatedReach = await calculateEstimatedReach(
        targetFilters,
        payload.audienceSegments || current?.audienceSegments || [],
        payload.targetType || current?.targetType,
        (payload.targetFarmerIds || current?.targetFarmerIds || []).map(String),
      );
      update["stats.totalTargets"] = update.estimatedReach;
    }

    if (
      payload.triggerType &&
      current &&
      ["DRAFT", "SCHEDULED"].includes(current.status)
    ) {
      update.status = payload.triggerType === "SCHEDULED" ? "SCHEDULED" : "DRAFT";
    }
    return base.update(id, update);
  },

  async getCampaignWithStats(id: string) {
    const campaign = await Campaign.findById(id)
      .populate("createdBy", "name mobileNo role")
      .lean<ICampaign | null>();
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

    // Add provider dispatch/queue integration here when a delivery provider is configured.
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
      .lean<ICampaign | null>();

    if (!campaign || Array.isArray(campaign)) return null;

    const stats = campaign.stats || getDefaultStats();
    return {
      campaign,
      summary: {
        totalTargets: campaign.estimatedReach || stats.totalTargets || 0,
      },
      channels: {
        sms: {
          ...stats.sms,
          deliveryRate: stats.sms?.sent
            ? (stats.sms.delivered / stats.sms.sent) * 100
            : 0,
        },
        voice: {
          ...stats.voice,
          answerRate: stats.voice?.initiated
            ? (stats.voice.answered / stats.voice.initiated) * 100
            : 0,
        },
        whatsapp: {
          ...stats.whatsapp,
          deliveryRate: stats.whatsapp?.sent
            ? (stats.whatsapp.delivered / stats.whatsapp.sent) * 100
            : 0,
          readRate: stats.whatsapp?.delivered
            ? (stats.whatsapp.read / stats.whatsapp.delivered) * 100
            : 0,
        },
        email: {
          ...stats.email,
          openRate: stats.email?.sent
            ? (stats.email.opened / stats.email.sent) * 100
            : 0,
          clickRate: stats.email?.sent
            ? (stats.email.clicked / stats.email.sent) * 100
            : 0,
        },
      },
    };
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
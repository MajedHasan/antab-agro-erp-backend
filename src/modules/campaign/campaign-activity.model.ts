import mongoose, { Schema, Document, Types } from "mongoose";
import { CampaignChannel } from "./campaign.model";

export const CAMPAIGN_ACTIVITY_TYPES = [
  "MESSAGE_SENT",
  "DELIVERED",
  "FAILED",
  "OPENED",
  "CLICKED",
  "REPLIED",
  "AUTO_REPLY",
  "INTERESTED",
  "NOT_INTERESTED",
  "NEUTRAL",
  "ANSWERED",
  "CALL_COMPLETED",
  "UNSUBSCRIBED",
  "BOUNCED",
  "CUSTOM",
] as const;

export type CampaignActivityType = (typeof CAMPAIGN_ACTIVITY_TYPES)[number];

export interface ICampaignActivity extends Document {
  campaignId: Types.ObjectId;
  farmerName: string;
  farmerMobile: string;
  channel: CampaignChannel;
  eventType: CampaignActivityType;
  details?: string;
  linkUrl?: string;
  externalEventId?: string;
  metadata?: Record<string, unknown>;
  occurredAt: Date;
  createdBy: Types.ObjectId;
}

const CampaignActivitySchema = new Schema<ICampaignActivity>(
  {
    campaignId: {
      type: Schema.Types.ObjectId,
      ref: "Campaign",
      required: true,
      index: true,
    },
    farmerName: { type: String, trim: true, default: "" },
    farmerMobile: { type: String, trim: true, required: true },
    channel: {
      type: String,
      enum: ["SMS", "VOICE", "WHATSAPP", "EMAIL"],
      required: true,
    },
    eventType: {
      type: String,
      enum: CAMPAIGN_ACTIVITY_TYPES,
      required: true,
    },
    details: { type: String, trim: true, default: "" },
    linkUrl: { type: String, trim: true, default: "" },
    externalEventId: { type: String, trim: true },
    metadata: { type: Schema.Types.Mixed },
    occurredAt: { type: Date, required: true, default: Date.now },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true },
);

CampaignActivitySchema.index({ campaignId: 1, occurredAt: -1 });
CampaignActivitySchema.index({ campaignId: 1, farmerMobile: 1, occurredAt: -1 });
CampaignActivitySchema.index(
  { campaignId: 1, externalEventId: 1 },
  {
    unique: true,
    partialFilterExpression: { externalEventId: { $type: "string" } },
  },
);

export default mongoose.models.CampaignActivity ||
  mongoose.model<ICampaignActivity>("CampaignActivity", CampaignActivitySchema);

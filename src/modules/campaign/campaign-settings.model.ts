import mongoose, { Schema, Document } from "mongoose";
import { ICampaignSenderSettings } from "./campaign.model";

export interface ICampaignSettings extends Document, ICampaignSenderSettings {
  scope: string;
  updatedBy?: Schema.Types.ObjectId;
}

const CampaignSettingsSchema = new Schema<ICampaignSettings>(
  {
    scope: { type: String, required: true, unique: true, default: "default" },
    sms: {
      providerName: { type: String, trim: true, default: "" },
      senderId: { type: String, trim: true, default: "" },
      senderName: { type: String, trim: true, default: "" },
    },
    whatsapp: {
      providerName: { type: String, trim: true, default: "" },
      phoneNumber: { type: String, trim: true, default: "" },
      businessName: { type: String, trim: true, default: "" },
    },
    email: {
      providerName: { type: String, trim: true, default: "" },
      fromName: { type: String, trim: true, default: "" },
      fromEmail: { type: String, trim: true, lowercase: true, default: "" },
      replyTo: { type: String, trim: true, lowercase: true, default: "" },
    },
    voice: {
      providerName: { type: String, trim: true, default: "" },
      callerId: { type: String, trim: true, default: "" },
      displayName: { type: String, trim: true, default: "" },
    },
    timezone: { type: String, trim: true, default: "Asia/Dhaka" },
    quietHours: {
      enabled: { type: Boolean, default: false },
      start: { type: String, default: "21:00" },
      end: { type: String, default: "08:00" },
    },
    optOutMessage: { type: String, trim: true, default: "" },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

export default mongoose.models.CampaignSettings ||
  mongoose.model<ICampaignSettings>("CampaignSettings", CampaignSettingsSchema);

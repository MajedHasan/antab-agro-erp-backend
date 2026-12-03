import mongoose, { Schema, Document, Types } from "mongoose";

export type CampaignChannel = "SMS" | "VOICE" | "WHATSAPP" | "EMAIL";
export type CampaignStatus = "DRAFT" | "SCHEDULED" | "RUNNING" | "COMPLETED" | "CANCELLED" | "PAUSED";
export type CampaignTriggerType = "MANUAL" | "SCHEDULED" | "RECURRING";

export interface ICampaignAudienceSegment {
  operator: "AND" | "OR";
  filters: {
    cropIds: Types.ObjectId[];
    pestTypeIds: Types.ObjectId[];
    solutionIds: Types.ObjectId[];
    doseIds: Types.ObjectId[];
    dateFrom?: Date;
    dateTo?: Date;
    smsStatus: string[];
  };
}

export interface ICampaignSenderSettings {
  sms: { providerName: string; senderId: string; senderName: string };
  whatsapp: { providerName: string; phoneNumber: string; businessName: string };
  email: { providerName: string; fromName: string; fromEmail: string; replyTo: string };
  voice: { providerName: string; callerId: string; displayName: string };
  timezone: string;
  quietHours: { enabled: boolean; start: string; end: string };
  optOutMessage: string;
}

export interface IMessageSequence {
  _id: Types.ObjectId;
  order: number;
  channel: CampaignChannel;
  delayMinutes: number; // Delay after previous message (0 for first)
  content: {
    sms?: { message: string };
    voice?: { script: string; language: string };
    whatsapp?: { message: string; mediaUrl?: string };
    email?: { subject: string; htmlContent: string };
  };
  isActive: boolean;
}

export interface ICampaign extends Document {
  name: string;
  description?: string;

  // Targeting - based on prescriptions
  targetType: "PRESCRIPTION_FARMERS" | "ALL_FARMERS" | "CUSTOM_LIST";
  targetFilters: {
    cropIds?: Types.ObjectId[];
    pestTypeIds?: Types.ObjectId[];
    solutionIds?: Types.ObjectId[];
    doseIds?: Types.ObjectId[];
    dateFrom?: Date;
    dateTo?: Date;
    smsStatus?: string[];
  };
  audienceSegments: ICampaignAudienceSegment[];
  targetFarmerIds?: Types.ObjectId[]; // For CUSTOM_LIST
  estimatedReach: number;
  senderSettings?: ICampaignSenderSettings;

  // Channels with message sequences
  channels: {
    sms: {
      enabled: boolean;
      templateId?: string;
      sequences: IMessageSequence[];
    };
    voice: {
      enabled: boolean;
      templateId?: string;
      sequences: IMessageSequence[];
    };
    whatsapp: {
      enabled: boolean;
      templateId?: string;
      sequences: IMessageSequence[];
    };
    email: {
      enabled: boolean;
      templateId?: string;
      sequences: IMessageSequence[];
    };
  };

  // Scheduling
  triggerType: CampaignTriggerType;
  scheduledAt?: Date;
  endDate?: Date;
  recurringPattern?: {
    frequency: "DAILY" | "WEEKLY" | "MONTHLY";
    interval: number;
    daysOfWeek?: number[];
    dayOfMonth?: number;
    endDate?: Date;
  };

  // Status & Tracking
  status: CampaignStatus;
  startedAt?: Date;
  completedAt?: Date;
  cancelledAt?: Date;
  cancelReason?: string;

  // Detailed Statistics per channel
  stats: {
    totalTargets: number;
    sms: {
      sent: number;
      delivered: number;
      failed: number;
      pending: number;
      opened: number;
      clicked: number;
      replied: number;
      converted: number;
    };
    voice: {
      initiated: number;
      answered: number;
      failed: number;
      pending: number;
      completed: number;
      durationSeconds: number;
    };
    whatsapp: {
      sent: number;
      delivered: number;
      read: number;
      failed: number;
      pending: number;
      replied: number;
      clicked: number;
    };
    email: {
      sent: number;
      opened: number;
      clicked: number;
      failed: number;
      pending: number;
      replied: number;
      unsubscribed: number;
    };
  };

  // Metadata
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const MessageSequenceSchema = new Schema({
  order: { type: Number, required: true },
  channel: { type: String, enum: ["SMS", "VOICE", "WHATSAPP", "EMAIL"], required: true },
  delayMinutes: { type: Number, default: 0 },
  content: {
    sms: { message: { type: String } },
    voice: { script: { type: String }, language: { type: String, default: "bn-BD" } },
    whatsapp: { message: { type: String }, mediaUrl: { type: String } },
    email: { subject: { type: String }, htmlContent: { type: String } },
  },
  isActive: { type: Boolean, default: true },
});

const ChannelSchema = new Schema({
  enabled: { type: Boolean, default: false },
  templateId: { type: String },
  sequences: [MessageSequenceSchema],
}, { _id: false });

const EmailChannelSchema = new Schema({
  enabled: { type: Boolean, default: false },
  templateId: { type: String },
  sequences: [MessageSequenceSchema],
}, { _id: false });

const CampaignSchema = new Schema<ICampaign>(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, trim: true },

    targetType: {
      type: String,
      enum: ["PRESCRIPTION_FARMERS", "ALL_FARMERS", "CUSTOM_LIST"],
      default: "PRESCRIPTION_FARMERS",
      required: true,
    },
    targetFilters: {
      cropIds: [{ type: Schema.Types.ObjectId, ref: "Crop" }],
      pestTypeIds: [{ type: Schema.Types.ObjectId, ref: "PestType" }],
      solutionIds: [{ type: Schema.Types.ObjectId, ref: "Solution" }],
      doseIds: [{ type: Schema.Types.ObjectId, ref: "SolutionDose" }],
      dateFrom: { type: Date },
      dateTo: { type: Date },
      smsStatus: [{ type: String }],
    },
    audienceSegments: [
      {
        _id: false,
        operator: { type: String, enum: ["AND", "OR"], default: "AND" },
        filters: {
          cropIds: [{ type: Schema.Types.ObjectId, ref: "Crop" }],
          pestTypeIds: [{ type: Schema.Types.ObjectId, ref: "PestType" }],
          solutionIds: [{ type: Schema.Types.ObjectId, ref: "Solution" }],
          doseIds: [{ type: Schema.Types.ObjectId, ref: "SolutionDose" }],
          dateFrom: { type: Date },
          dateTo: { type: Date },
          smsStatus: [{ type: String }],
        },
      },
    ],
    targetFarmerIds: [{ type: Schema.Types.ObjectId, ref: "Prescription" }],
    estimatedReach: { type: Number, default: 0 },
    senderSettings: {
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
    },

    channels: {
      sms: ChannelSchema,
      voice: ChannelSchema,
      whatsapp: ChannelSchema,
      email: EmailChannelSchema,
    },

    triggerType: {
      type: String,
      enum: ["MANUAL", "SCHEDULED", "RECURRING"],
      default: "MANUAL",
    },
    scheduledAt: { type: Date },
    endDate: { type: Date },
    recurringPattern: {
      frequency: { type: String, enum: ["DAILY", "WEEKLY", "MONTHLY"] },
      interval: { type: Number, default: 1 },
      daysOfWeek: [{ type: Number, min: 0, max: 6 }],
      dayOfMonth: { type: Number, min: 1, max: 31 },
      endDate: { type: Date },
    },

    status: {
      type: String,
      enum: ["DRAFT", "SCHEDULED", "RUNNING", "COMPLETED", "CANCELLED", "PAUSED"],
      default: "DRAFT",
    },
    startedAt: { type: Date },
    completedAt: { type: Date },
    cancelledAt: { type: Date },
    cancelReason: { type: String },

    stats: {
      totalTargets: { type: Number, default: 0 },
      sms: {
        sent: { type: Number, default: 0 },
        delivered: { type: Number, default: 0 },
        failed: { type: Number, default: 0 },
        pending: { type: Number, default: 0 },
        opened: { type: Number, default: 0 },
        clicked: { type: Number, default: 0 },
        replied: { type: Number, default: 0 },
        converted: { type: Number, default: 0 },
      },
      voice: {
        initiated: { type: Number, default: 0 },
        answered: { type: Number, default: 0 },
        failed: { type: Number, default: 0 },
        pending: { type: Number, default: 0 },
        completed: { type: Number, default: 0 },
        durationSeconds: { type: Number, default: 0 },
      },
      whatsapp: {
        sent: { type: Number, default: 0 },
        delivered: { type: Number, default: 0 },
        read: { type: Number, default: 0 },
        failed: { type: Number, default: 0 },
        pending: { type: Number, default: 0 },
        replied: { type: Number, default: 0 },
        clicked: { type: Number, default: 0 },
      },
      email: {
        sent: { type: Number, default: 0 },
        opened: { type: Number, default: 0 },
        clicked: { type: Number, default: 0 },
        failed: { type: Number, default: 0 },
        pending: { type: Number, default: 0 },
        replied: { type: Number, default: 0 },
        unsubscribed: { type: Number, default: 0 },
      },
    },

    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true },
);

CampaignSchema.index({ status: 1 });
CampaignSchema.index({ createdBy: 1 });
CampaignSchema.index({ scheduledAt: 1 });
CampaignSchema.index({ targetType: 1 });

export default mongoose.models.Campaign || mongoose.model<ICampaign>("Campaign", CampaignSchema);
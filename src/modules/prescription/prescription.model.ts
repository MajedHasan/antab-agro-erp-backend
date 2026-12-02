const mongoose = require("mongoose");

const joinType = {
  type: String,
  enum: ["AND", "OR", "ANY"],
  default: "AND",
};

const doseSchema = new mongoose.Schema(
  {
    doseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SolutionDose",
      default: null,
    },
    doseName: { type: String, required: true, trim: true },
    doseOther: { type: String, default: "" },
    unit: {
      type: String,
      enum: ["ml/L", "g/L", "ml", "g"],
      default: "ml/L",
    },
    waterAmount: { type: String, default: "" },
    frequency: { type: String, required: true, trim: true },
    frequencyOther: { type: String, default: "" },
    duration: { type: String, required: true, trim: true },
    durationOther: { type: String, default: "" },
    joinWithPrevious: joinType,
  },
  { _id: false },
);

const solutionSchema = new mongoose.Schema(
  {
    solutionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Solution",
      default: null,
    },
    solutionName: { type: String, required: true, trim: true },
    solutionOther: { type: String, default: "" },
    joinWithPrevious: joinType,
    doses: { type: [doseSchema], default: [] },
  },
  { _id: false },
);

const pestSchema = new mongoose.Schema(
  {
    pestTypeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PestType",
      default: null,
    },
    pestTypeName: { type: String, required: true, trim: true },
    pestTypeOther: { type: String, default: "" },
    joinWithPrevious: joinType,
    solutions: { type: [solutionSchema], default: [] },
  },
  { _id: false },
);

const cropSchema = new mongoose.Schema(
  {
    cropId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Crop",
      default: null,
    },
    cropName: { type: String, required: true, trim: true },
    cropOther: { type: String, default: "" },
    joinWithPrevious: joinType,
    pests: { type: [pestSchema], default: [] },
  },
  { _id: false },
);

const prescriptionSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      enum: ["MR", "MS"],
      required: true,
    },
    gender: {
      type: String,
      enum: ["MALE", "FEMALE"],
    },
    farmerName: {
      type: String,
      required: true,
      trim: true,
    },
    farmerMobile: {
      type: String,
      trim: true,
      default: "",
    },
    whatsappAvailable: {
      type: Boolean,
      default: false,
    },
    territoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Territory",
      default: null,
    },
    territoryName: {
      type: String,
      default: "",
    },
    territory: {
      type: String,
      default: "",
    },
    crops: {
      type: [cropSchema],
      default: [],
    },

    // Keep the original single-crop fields for older prescriptions and clients.
    cropId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Crop",
      default: null,
    },
    cropName: { type: String, default: "" },
    cropOther: { type: String, default: "" },
    pestTypeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PestType",
      default: null,
    },
    pestTypeName: { type: String, default: "" },
    solutionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Solution",
      default: null,
    },
    solutionName: { type: String, default: "" },
    doseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SolutionDose",
      default: null,
    },
    doseName: { type: String, default: "" },

    prescriptionText: {
      type: String,
      default: "",
    },
    previewMessageBn: {
      type: String,
      default: "",
    },
    smsStatus: {
      type: String,
      enum: ["pending", "sent", "failed"],
      default: "pending",
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  },
  {
    timestamps: true,
  },
);

prescriptionSchema.index({ cropId: 1 });
prescriptionSchema.index({ pestTypeId: 1 });
prescriptionSchema.index({ solutionId: 1 });
prescriptionSchema.index({ doseId: 1 });
prescriptionSchema.index({ "crops.cropId": 1 });
prescriptionSchema.index({ "crops.pests.pestTypeId": 1 });
prescriptionSchema.index({ "crops.pests.solutions.solutionId": 1 });
prescriptionSchema.index({ "crops.pests.solutions.doses.doseId": 1 });
prescriptionSchema.index({ createdBy: 1 });
prescriptionSchema.index({ smsStatus: 1 });
prescriptionSchema.index({ createdAt: -1 });

export default mongoose.models.Prescription ||
  mongoose.model("Prescription", prescriptionSchema);

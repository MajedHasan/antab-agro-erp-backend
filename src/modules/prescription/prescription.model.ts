const mongoose = require("mongoose");

const prescriptionSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      enum: ["MR", "MS"],
      required: true,
    },

    farmerName: {
      type: String,
      required: true,
      trim: true,
    },

    farmerMobile: {
      type: String,
      required: true,
      trim: true,
    },

    cropId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Crop",
      required: true,
    },

    cropName: {
      type: String,
      required: true,
      trim: true,
    },

    pestTypeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PestType",
      required: true,
    },

    pestTypeName: {
      type: String,
      required: true,
      trim: true,
    },

    solutionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Solution",
      required: true,
    },

    solutionName: {
      type: String,
      required: true,
      trim: true,
    },

    doseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SolutionDose",
      required: true,
    },

    doseName: {
      type: String,
      required: true,
      trim: true,
    },

    previewMessageBn: {
      type: String,
      required: true,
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

    createdAt: {
      type: Date,
      default: Date.now,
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
prescriptionSchema.index({ createdBy: 1 });
prescriptionSchema.index({ smsStatus: 1 });
prescriptionSchema.index({ createdAt: -1 });

export default mongoose.model("Prescription", prescriptionSchema);
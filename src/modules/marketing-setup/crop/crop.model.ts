// models/Crop.ts

import mongoose, { Document, Schema } from "mongoose";

export interface ICrop extends Document {
  name: string;
  status: "active" | "inactive";
  deletedAt?: Date;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const cropSchema = new Schema<ICrop>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      unique: true,
    },

    status: {
      type: String,
      enum: ["active", "inactive"],
      default: "active",
      index: true,
    },
    deletedAt: { type: Date },

    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
  },
  {
    timestamps: true,
  }
);

export default mongoose.models.Crop ||
  mongoose.model<ICrop>("Crop", cropSchema);
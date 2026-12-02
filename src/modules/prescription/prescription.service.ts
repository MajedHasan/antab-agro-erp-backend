import { createCrudService } from "../../services/crud.service";
import Prescription from "./prescription.model";
import Crop from "../marketing-setup/crop/crop.model";
import PestType from "../marketing-setup/pestType/pestType.model";
import Solution from "../marketing-setup/solution/solution.model";
import SolutionDose from "../marketing-setup/solutionDose/solutionDose.model";

async function sendSms(params: { mobile: string; message: string }) {
  console.log("Sending SMS to:", params.mobile);
  console.log("Message:", params.message);

  return {
    success: true,
    messageId: `sms_${Date.now()}`,
  };
}

const base = createCrudService(Prescription, {
  defaultSort: "-createdAt",
  searchFields: [
    "farmerName",
    "farmerMobile",
    "cropName",
    "pestTypeName",
    "solutionName",
    "doseName",
  ],
  allowedFilterFields: [
    "createdBy",
    "smsStatus",
    "title",
    "farmerMobile",
    "cropId",
    "pestTypeId",
    "solutionId",
    "doseId",
  ],
  defaultPopulate: [
    { path: "createdBy", select: "name mobileNo role" },
    { path: "cropId", select: "name" },
    { path: "pestTypeId", select: "name" },
    { path: "solutionId", select: "name" },
    { path: "doseId", select: "amount unit frequency duration" },
  ],
});

type PrescriptionInput = {
  title: "MR" | "MS";
  farmerName: string;
  farmerMobile: string;
  cropId: string;
  pestTypeId: string;
  solutionId: string;
  doseId: string;
};

function cleanText(value: any) {
  return String(value ?? "").trim();
}

async function getMarketingNames(ids: { cropId: string; pestTypeId: string; solutionId: string; doseId: string }) {
  const [crop, pestType, solution, dose] = await Promise.all([
    Crop.findById(ids.cropId).select("name").lean(),
    PestType.findById(ids.pestTypeId).select("name").lean(),
    Solution.findById(ids.solutionId).select("name").lean(),
    SolutionDose.findById(ids.doseId).select("amount unit frequency duration").lean(),
  ]);

  return {
    cropName: crop?.name || "",
    pestTypeName: pestType?.name || "",
    solutionName: solution?.name || "",
    doseName: dose ? `${dose.amount} ${dose.unit} - ${dose.frequency} - ${dose.duration}` : "",
  };
}

function validatePrescriptionInput(payload: PrescriptionInput) {
  const title = cleanText(payload.title);
  const farmerName = cleanText(payload.farmerName);
  const farmerMobile = cleanText(payload.farmerMobile);
  const cropId = cleanText(payload.cropId);
  const pestTypeId = cleanText(payload.pestTypeId);
  const solutionId = cleanText(payload.solutionId);
  const doseId = cleanText(payload.doseId);

  if (!["MR", "MS"].includes(title)) {
    throw new Error("Invalid title");
  }
  if (!farmerName) throw new Error("Farmer name is required");
  if (!farmerMobile) throw new Error("Farmer mobile number is required");
  if (!cropId) throw new Error("Crop is required");
  if (!pestTypeId) throw new Error("Pest type is required");
  if (!solutionId) throw new Error("Solution is required");
  if (!doseId) throw new Error("Dose is required");

  return {
    title: title as "MR" | "MS",
    farmerName,
    farmerMobile,
    cropId,
    pestTypeId,
    solutionId,
    doseId,
  };
}

async function buildPreviewMessage(payload: PrescriptionInput) {
  const data = await validatePrescriptionInput(payload);

  const names = await getMarketingNames({
    cropId: data.cropId,
    pestTypeId: data.pestTypeId,
    solutionId: data.solutionId,
    doseId: data.doseId,
  });

  const honorific = data.title === "MR" ? "ভাই" : "বোন";

  return {
    previewMessageBn: `প্রিয় ${data.farmerName} ${honorific},
আপনার ${names.cropName} এর জমিতে ${names.pestTypeName} সমস্যার জন্য আনতাব আগ্রো এর সবচেয়ে কার্যকরী ${names.solutionName} ${names.doseName}।
পণ্যটি ব্যবহার করুন, নিজেই ফলাফল দেখুন।`,
    names,
  };
}

export const prescriptionService = {
  ...base,

  async createPrescription(payload: PrescriptionInput, createdBy: string) {
    const data = await validatePrescriptionInput(payload);
    const { previewMessageBn, names } = await buildPreviewMessage(data);

    const created = await base.create({
      ...data,
      ...names,
      previewMessageBn,
      smsStatus: "pending",
      createdBy,
    });

    try {
      const smsResult = await sendSms({
        mobile: data.farmerMobile,
        message: previewMessageBn,
      });

      await base.update(String(created._id), {
        smsStatus: "sent",
      });

      return {
        ...created,
        smsStatus: "sent",
        smsProviderMessageId: smsResult?.messageId || "",
      };
    } catch (error: any) {
      await base.update(String(created._id), {
        smsStatus: "failed",
      });

      return {
        ...created,
        smsStatus: "failed",
        smsError: error?.message || "SMS sending failed",
      };
    }
  },

  async getMyPrescriptions(userId: string, filters: any = {}) {
    return base.list({
      filter: {
        createdBy: userId,
        ...(filters.smsStatus ? { smsStatus: filters.smsStatus } : {}),
        ...(filters.title ? { title: filters.title } : {}),
      },
      page: filters.page ?? 1,
      limit: filters.limit ?? 15,
      q: filters.q,
      sort: "-createdAt",
    });
  },

  async getAllPrescriptions(filters: any = {}) {
    return base.list({
      filter: {
        ...(filters.createdBy ? { createdBy: filters.createdBy } : {}),
        ...(filters.smsStatus ? { smsStatus: filters.smsStatus } : {}),
        ...(filters.title ? { title: filters.title } : {}),
        ...(filters.cropId ? { cropId: filters.cropId } : {}),
        ...(filters.pestTypeId ? { pestTypeId: filters.pestTypeId } : {}),
        ...(filters.solutionId ? { solutionId: filters.solutionId } : {}),
      },
      page: filters.page ?? 1,
      limit: filters.limit ?? 20,
      q: filters.q,
      sort: "-createdAt",
    });
  },
};

export type PrescriptionService = typeof prescriptionService;
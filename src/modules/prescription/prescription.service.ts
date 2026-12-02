import mongoose, { Model } from "mongoose";
import { createCrudService } from "../../services/crud.service";
import Crop from "../marketing-setup/crop/crop.model";
import CropPestType from "../marketing-setup/cropPestType/cropPestType.model";
import PestType from "../marketing-setup/pestType/pestType.model";
import PestSolution from "../marketing-setup/pestSolution/pestSolution.model";
import Solution from "../marketing-setup/solution/solution.model";
import SolutionDose from "../marketing-setup/solutionDose/solutionDose.model";
import Prescription from "./prescription.model";

type JoinType = "AND" | "OR" | "ANY";

class PrescriptionInputError extends Error {
  statusCode = 400;
}

class PrescriptionNotFoundError extends Error {
  statusCode = 404;
}

const PRESCRIPTION_POPULATE = [
  { path: "createdBy", select: "name mobileNo role" },
  { path: "cropId", select: "name" },
  { path: "pestTypeId", select: "name" },
  { path: "solutionId", select: "name" },
  { path: "doseId", select: "amount unit frequency duration" },
  { path: "crops.cropId", select: "name" },
  { path: "crops.pests.pestTypeId", select: "name" },
  { path: "crops.pests.solutions.solutionId", select: "name" },
  {
    path: "crops.pests.solutions.doses.doseId",
    select: "amount unit frequency duration",
  },
];

const base = createCrudService(Prescription, {
  defaultSort: "-createdAt",
  searchFields: [
    "farmerName",
    "farmerMobile",
    "cropName",
    "crops.cropName",
    "crops.pests.pestTypeName",
    "crops.pests.solutions.solutionName",
    "prescriptionText",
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
    "crops.cropId",
    "crops.pests.pestTypeId",
    "crops.pests.solutions.solutionId",
  ],
  defaultPopulate: PRESCRIPTION_POPULATE,
});

function cleanText(value: unknown): string {
  return String(value ?? "").trim();
}

function toEnglishDigits(value: string): string {
  const digits: Record<string, string> = {
    "০": "0",
    "১": "1",
    "২": "2",
    "৩": "3",
    "৪": "4",
    "৫": "5",
    "৬": "6",
    "৭": "7",
    "৮": "8",
    "৯": "9",
  };

  return value.replace(/[০-৯]/g, (digit) => digits[digit]);
}

function toBanglaDigits(value: string | number): string {
  const digits: Record<string, string> = {
    "0": "০",
    "1": "১",
    "2": "২",
    "3": "৩",
    "4": "৪",
    "5": "৫",
    "6": "৬",
    "7": "৭",
    "8": "৮",
    "9": "৯",
  };

  return String(value).replace(/[0-9]/g, (digit) => digits[digit]);
}

function invalid(message: string): never {
  throw new PrescriptionInputError(message);
}

function optionalId(value: unknown, label: string): string | null {
  const source =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)._id ||
        (value as Record<string, unknown>).id
      : value;
  const id = cleanText(source);

  if (!id || id === "__OTHER__" || id === "OTHER") return null;
  if (!mongoose.isValidObjectId(id)) {
    return invalid(`${label} নির্বাচনটি সঠিক নয়।`);
  }

  return id;
}

function joinType(value: unknown): JoinType {
  if (value === undefined || value === null || value === "") return "AND";
  if (value === "AND" || value === "OR" || value === "ANY") return value;
  return invalid("সংযুক্ত করার ধরনটি সঠিক নয়।");
}

function selectedValue(value: unknown, otherValue: unknown): string {
  const selected = cleanText(value);
  return selected === "__OTHER__" || selected === "OTHER"
    ? cleanText(otherValue)
    : selected;
}

async function findActive(
  model: Model<any>,
  id: string,
  label: string,
): Promise<any> {
  const record: any = await model.findById(id).lean().exec();

  if (!record || record.status === "inactive" || record.deletedAt) {
    return invalid(`${label} পাওয়া যায়নি অথবা এটি আর চালু নেই।`);
  }

  return record;
}

function legacyCropInput(payload: any): any[] {
  if (Array.isArray(payload?.crops) && payload.crops.length) {
    return payload.crops;
  }

  const legacyPests = Array.isArray(payload?.pests)
    ? payload.pests
    : payload?.pestTypeId || payload?.pestTypeName
      ? [
          {
            pestTypeId: payload.pestTypeId,
            pestTypeName: payload.pestTypeName,
            pestTypeOther: payload.pestTypeOther,
            solutions:
              payload.solutionId || payload.solutionName
                ? [
                    {
                      solutionId: payload.solutionId,
                      solutionName: payload.solutionName,
                      solutionOther: payload.solutionOther,
                      doses:
                        payload.doseId || payload.doseName
                          ? [
                              {
                                doseId: payload.doseId,
                                doseName: payload.doseName,
                                doseOther: payload.doseOther,
                                unit: payload.unit,
                                waterAmount: payload.waterAmount,
                                frequency: payload.frequency,
                                frequencyOther: payload.frequencyOther,
                                duration: payload.duration,
                                durationOther: payload.durationOther,
                              },
                            ]
                          : [],
                    },
                  ]
                : [],
          },
        ]
      : [];

  if (
    payload?.cropId ||
    payload?.cropName ||
    payload?.cropOther ||
    legacyPests.length
  ) {
    return [
      {
        cropId: payload.cropId,
        cropName: payload.cropName,
        cropOther: payload.cropOther,
        joinWithPrevious: "AND",
        pests: legacyPests,
      },
    ];
  }

  return [];
}

async function normalizeDose(
  input: any,
): Promise<any> {
  const doseId = optionalId(input?.doseId, "ডোজ");
  const masterDose = doseId
    ? await findActive(SolutionDose, doseId, "ডোজ")
    : null;

  const name = doseId
    ? toBanglaDigits(masterDose.amount)
    : cleanText(input?.doseName || input?.doseOther);
  if (!name) return invalid("ডোজের পরিমাণ লিখুন বা বাছুন।");

  const unit = cleanText(input?.unit || masterDose?.unit || "ml/L");
  if (!["ml/L", "g/L", "ml", "g"].includes(unit)) {
    return invalid("ডোজের এককটি সঠিক নয়।");
  }

  const frequency =
    selectedValue(input?.frequency, input?.frequencyOther) ||
    cleanText(masterDose?.frequency);
  const duration =
    selectedValue(input?.duration, input?.durationOther) ||
    cleanText(masterDose?.duration);
  const waterAmount = cleanText(input?.waterAmount);

  if (!frequency) return invalid("ডোজটি কখন ব্যবহার করতে হবে তা দিন।");
  if (!duration) return invalid("ডোজটি কতদিন ব্যবহার করতে হবে তা দিন।");
  if (
    waterAmount &&
    (!Number.isFinite(Number(toEnglishDigits(waterAmount))) ||
      Number(toEnglishDigits(waterAmount)) <= 0)
  ) {
    return invalid("পানির পরিমাণ সঠিকভাবে লিখুন।");
  }

  return {
    doseId,
    doseName: name,
    doseOther: doseId ? cleanText(input?.doseOther) : name,
    unit,
    waterAmount,
    frequency,
    frequencyOther: cleanText(input?.frequencyOther),
    duration,
    durationOther: cleanText(input?.durationOther),
    joinWithPrevious: joinType(input?.joinWithPrevious),
  };
}

async function normalizePrescriptionCrops(inputCrops: any[]): Promise<any[]> {
  if (!inputCrops.length) return invalid("কমপক্ষে একটি ফসল যোগ করুন।");

  const crops = [];

  for (const cropInput of inputCrops) {
    const cropId = optionalId(cropInput?.cropId, "ফসল");
    const cropRecord = cropId
      ? await findActive(Crop, cropId, "ফসল")
      : null;
    const cropName = cropId
      ? cleanText(cropRecord.name)
      : cleanText(cropInput?.cropName || cropInput?.cropOther);

    if (!cropName) return invalid("ফসলের নাম লিখুন বা বাছুন।");

    const inputPests = Array.isArray(cropInput?.pests)
      ? cropInput.pests
      : [];
    if (!inputPests.length) {
      return invalid(`${cropName} ফসলের জন্য কমপক্ষে একটি সমস্যা যোগ করুন।`);
    }

    const pests = [];
    for (const pestInput of inputPests) {
      const pestTypeId = optionalId(pestInput?.pestTypeId, "সমস্যা");
      const pestRecord = pestTypeId
        ? await findActive(PestType, pestTypeId, "সমস্যা")
        : null;
      const pestTypeName = pestTypeId
        ? cleanText(pestRecord.name)
        : cleanText(pestInput?.pestTypeName || pestInput?.pestTypeOther);

      if (!pestTypeName) return invalid("সমস্যার নাম লিখুন বা বাছুন।");
      if (
        cropId &&
        pestTypeId &&
        !(await CropPestType.exists({ cropId, pestTypeId }))
      ) {
        return invalid(`${pestTypeName} সমস্যাটি ${cropName} ফসলের জন্য তালিকাভুক্ত নয়।`);
      }

      const inputSolutions = Array.isArray(pestInput?.solutions)
        ? pestInput.solutions
        : [];
      if (!inputSolutions.length) {
        return invalid(`${pestTypeName} সমস্যার জন্য কমপক্ষে একটি পণ্য যোগ করুন।`);
      }

      const solutions = [];
      for (const solutionInput of inputSolutions) {
        const solutionId = optionalId(solutionInput?.solutionId, "পণ্য");
        const solutionRecord = solutionId
          ? await findActive(Solution, solutionId, "পণ্য")
          : null;
        const solutionName = solutionId
          ? cleanText(solutionRecord.name)
          : cleanText(solutionInput?.solutionName || solutionInput?.solutionOther);

        if (!solutionName) return invalid("পণ্যের নাম লিখুন বা বাছুন।");
        if (
          pestTypeId &&
          solutionId &&
          !(await PestSolution.exists({ pestTypeId, solutionId }))
        ) {
          return invalid(`${solutionName} পণ্যটি ${pestTypeName} সমস্যার জন্য তালিকাভুক্ত নয়।`);
        }

        const inputDoses = Array.isArray(solutionInput?.doses)
          ? solutionInput.doses
          : [];
        if (!inputDoses.length) {
          return invalid(`${solutionName}-এর জন্য কমপক্ষে একটি ব্যবহারের নিয়ম যোগ করুন।`);
        }

        const doses = [];
        for (const doseInput of inputDoses) {
          doses.push(await normalizeDose(doseInput));
        }

        solutions.push({
          solutionId,
          solutionName,
          solutionOther: solutionId
            ? cleanText(solutionInput?.solutionOther)
            : solutionName,
          joinWithPrevious: joinType(solutionInput?.joinWithPrevious),
          doses,
        });
      }

      pests.push({
        pestTypeId,
        pestTypeName,
        pestTypeOther: pestTypeId
          ? cleanText(pestInput?.pestTypeOther)
          : pestTypeName,
        joinWithPrevious: joinType(pestInput?.joinWithPrevious),
        solutions,
      });
    }

    crops.push({
      cropId,
      cropName,
      cropOther: cropId ? cleanText(cropInput?.cropOther) : cropName,
      joinWithPrevious: joinType(cropInput?.joinWithPrevious),
      pests,
    });
  }

  return crops;
}

function joinTexts(texts: string[], joins: JoinType[]): string {
  const output: string[] = [];
  let index = 0;

  while (index < texts.length) {
    const current = texts[index];
    if (!current) {
      index++;
      continue;
    }

    if (index > 0 && joins[index] === "ANY") {
      const group: string[] = [output.pop() || texts[index - 1], current];
      while (index + 1 < texts.length && joins[index + 1] === "ANY") {
        index++;
        group.push(texts[index]);
      }
      output.push(`${group.join(" / ")} (এর মধ্যে যেকোনো একটি)`);
    } else if (index === 0) {
      output.push(current);
    } else {
      output.push(`${joins[index] === "AND" ? "এবং" : "অথবা"} ${current}`);
    }

    index++;
  }

  return output.join(" ");
}

function doseText(dose: any): string {
  let text = dose.doseName;
  if (dose.unit) text += ` ${dose.unit}`;
  if (dose.waterAmount) {
    text += ` ${toBanglaDigits(toEnglishDigits(dose.waterAmount))} লিটার পানিতে`;
  }
  if (dose.frequency) text += ` ${dose.frequency}`;
  if (dose.duration) text += ` ${dose.duration}`;
  return text.trim();
}

function buildPrescriptionText(data: any): string {
  const body = joinTexts(
    data.crops.map((crop: any) => {
      const pests = crop.pests.map((pest: any) => {
        const solutions = joinTexts(
          pest.solutions.map((solution: any) => {
            const doses = joinTexts(
              solution.doses.map(doseText),
              solution.doses.map(
                (dose: any) => dose.joinWithPrevious as JoinType,
              ),
            );
            return `${solution.solutionName} — ${doses}`;
          }),
          pest.solutions.map(
            (solution: any) => solution.joinWithPrevious as JoinType,
          ),
        );
        return `${pest.pestTypeName} সমস্যার জন্য ${solutions} ব্যবহার করুন`;
      });

      return `${crop.cropName} জমিতে ${joinTexts(
        pests,
        crop.pests.map((pest: any) => pest.joinWithPrevious as JoinType),
      )}`;
    }),
    data.crops.map((crop: any) => crop.joinWithPrevious as JoinType),
  );

  const salutation = data.title === "MS" ? "বোন" : "ভাই";
  return `প্রিয় ${data.farmerName} ${salutation}, আপনার ${body}।`;
}

async function preparePrescription(payload: any): Promise<any> {
  const title = cleanText(payload?.title || payload?.salutation);
  const farmerName = cleanText(payload?.farmerName);
  const farmerMobile = toEnglishDigits(cleanText(payload?.farmerMobile))
    .replace(/[\s-]/g, "");
  const whatsappAvailable = Boolean(payload?.whatsappAvailable);

  if (!["MR", "MS"].includes(title)) return invalid("সম্বোধন নির্বাচন করুন।");
  if (!farmerName) return invalid("কৃষকের নাম লিখুন।");
  if (whatsappAvailable && !farmerMobile) {
    return invalid("হোয়াটসঅ্যাপ আছে চিহ্নিত করতে মোবাইল নম্বর দিন।");
  }
  if (farmerMobile && !/^01[3-9]\d{8}$/.test(farmerMobile)) {
    return invalid("সঠিক মোবাইল নম্বর দিন।");
  }

  const territoryValue = payload?.territory;
  const territoryName = cleanText(
    payload?.territoryName ||
      (typeof territoryValue === "object"
        ? territoryValue?.territoryName || territoryValue?.name
        : territoryValue),
  );
  const territoryId = optionalId(payload?.territoryId, "এলাকা");
  const crops = await normalizePrescriptionCrops(legacyCropInput(payload));
  const data = {
    title,
    gender: title === "MS" ? "FEMALE" : "MALE",
    farmerName,
    farmerMobile,
    whatsappAvailable,
    territoryId,
    territoryName,
    territory: territoryName,
    crops,
  };
  const firstCrop = crops[0];
  const firstPest = firstCrop.pests[0];
  const firstSolution = firstPest.solutions[0];
  const firstDose = firstSolution.doses[0];
  const prescriptionText = buildPrescriptionText(data);

  return {
    ...data,
    prescriptionText,
    previewMessageBn: prescriptionText,
    cropId: firstCrop.cropId,
    cropName: firstCrop.cropName,
    cropOther: firstCrop.cropOther,
    pestTypeId: firstPest.pestTypeId,
    pestTypeName: firstPest.pestTypeName,
    solutionId: firstSolution.solutionId,
    solutionName: firstSolution.solutionName,
    doseId: firstDose.doseId,
    doseName: firstDose.doseName,
  };
}

async function buildPreviewMessage(payload: any) {
  const data = await preparePrescription(payload);
  return {
    previewMessageBn: data.previewMessageBn,
    names: {
      cropName: data.cropName,
      pestTypeName: data.pestTypeName,
      solutionName: data.solutionName,
      doseName: data.doseName,
    },
  };
}

async function sendSms(params: { mobile: string; message: string }) {
  console.log("Sending SMS to:", params.mobile);
  console.log("Message:", params.message);

  return {
    success: true,
    messageId: `sms_${Date.now()}`,
  };
}

export const prescriptionService = {
  ...base,

  buildPreviewMessage,

  async createPrescription(payload: any, createdBy: string) {
    const data = await preparePrescription(payload);
    const created = await base.create({
      ...data,
      smsStatus: "pending",
      createdBy,
    });

    if (!data.farmerMobile) return created;

    try {
      const smsResult = await sendSms({
        mobile: data.farmerMobile,
        message: data.previewMessageBn,
      });

      await base.update(String(created._id), { smsStatus: "sent" });
      return {
        ...created,
        smsStatus: "sent",
        smsProviderMessageId: smsResult.messageId,
      };
    } catch (error: any) {
      await base.update(String(created._id), { smsStatus: "failed" });
      return {
        ...created,
        smsStatus: "failed",
        smsError: error?.message || "SMS sending failed",
      };
    }
  },

  async updatePrescription(id: string, payload: any) {
    if (!mongoose.isValidObjectId(id)) {
      throw new PrescriptionNotFoundError("প্রেসক্রিপশনটি পাওয়া যায়নি।");
    }

    const data = await preparePrescription(payload);
    const updated = await Prescription.findByIdAndUpdate(id, data, {
      new: true,
      runValidators: true,
    })
      .populate(PRESCRIPTION_POPULATE)
      .lean()
      .exec();

    if (!updated) {
      throw new PrescriptionNotFoundError("প্রেসক্রিপশনটি পাওয়া যায়নি।");
    }

    return updated;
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

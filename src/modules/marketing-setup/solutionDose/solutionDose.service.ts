// src/services/solution-dose.service.ts

import SolutionDose from "./solutionDose.model";
import { createCrudService } from "../../../services/crud.service";

const base = createCrudService(SolutionDose, {
  softDeleteField: "deletedAt",

  defaultSort: "amount",

  defaultPopulate: [
    {
      path: "solutionId",
      select: "name status",
    },
  ],

  searchFields: ["unit", "frequency", "duration"],

  allowedFilterFields: [
    "solutionId",
    "amount",
    "unit",
    "status",
    "frequency",
    "duration",
    "deletedAt",
  ],
});

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export const solutionDoseService = {
  ...base,

  async list(options: any = {}) {
    const term = String(options.q ?? "").trim();
    if (!term) return base.list(options);

    const clauses: Record<string, unknown>[] = [
      { unit: new RegExp(escapeRegex(term), "i") },
      { frequency: new RegExp(escapeRegex(term), "i") },
      { duration: new RegExp(escapeRegex(term), "i") },
    ];
    const amount = Number(term);
    if (Number.isFinite(amount)) clauses.push({ amount });

    return base.list({
      ...options,
      filter: {
        ...options.filter,
        $or: clauses,
      },
      q: undefined,
    });
  },

  /* =====================================================
     GET DOSES FOR SOLUTION
  ====================================================== */

  async getBySolution(
    solutionId: string,
    {
      activeOnly = true,
    }: {
      activeOnly?: boolean;
    } = {}
  ) {
    if (!solutionId) {
      throw new Error("Solution ID is required");
    }

    const filter: any = {
      solutionId,
      deletedAt: { $exists: false },
    };

    if (activeOnly) {
      filter.status = "active";
    }

    return SolutionDose.find(filter)
      .sort({
        amount: 1,
        unit: 1,
      })
      .lean();
  },

  /* =====================================================
     CREATE DOSE
  ====================================================== */

  async createForSolution(
    solutionId: string,
    payload: {
      amount: number;
      unit: "ml/L" | "g/L";
      frequency?: string;
      duration?: string;
      createdBy?: string;
    }
  ) {
    if (!solutionId) {
      throw new Error("Solution ID is required");
    }

    if (
      payload.amount === undefined ||
      payload.amount === null
    ) {
      throw new Error("Dose amount is required");
    }

    if (!payload.unit) {
      throw new Error("Dose unit is required");
    }

    return this.create({
      solutionId,
      amount: payload.amount,
      unit: payload.unit,
      frequency: payload.frequency?.trim(),
      duration: payload.duration?.trim(),
      ...(payload.createdBy
        ? {
            createdBy: payload.createdBy,
          }
        : {}),
    });
  },

  /* =====================================================
     DUPLICATE CHECK
  ====================================================== */

  async findExistingDose(
    solutionId: string,
    amount: number,
    unit: "ml/L" | "g/L"
  ) {
    return SolutionDose.findOne({
      solutionId,
      amount,
      unit,
      deletedAt: {
        $exists: false,
      },
    }).lean();
  },

  /* =====================================================
     ACTIVATE / DEACTIVATE
  ====================================================== */

  async setStatus(
    doseId: string,
    status: "active" | "inactive"
  ) {
    if (!doseId) {
      throw new Error("Dose ID is required");
    }

    return SolutionDose.findByIdAndUpdate(
      doseId,
      {
        $set: {
          status,
        },
      },
      {
        new: true,
        runValidators: true,
      }
    ).lean();
  },
};
// src/services/voucher.service.ts
import { createCrudService } from "./crud.service";
import { Voucher } from "../models/voucher.model";
import { VoucherLine } from "../models/voucher-line.model";
import { FilterQuery } from "mongoose";
import { Types } from "mongoose";
import { salesInvoiceService } from "./sales-invoice.service";
import salesInvoiceModel from "../models/sales-invoice.model";
import { JournalVoucherType } from "../models/journal-voucher-type.model";
import WorkOrder from "../models/workorder.model";

/* ===========================
   Helpers
   =========================== */
function validateBalanced(lines: any[]) {
  const dr = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
  const cr = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
  if (Math.abs(dr - cr) > 0.005) {
    throw new Error("Voucher is not balanced");
  }
}

async function validateJournalType(type: string, journalVoucherTypeId: any) {
  if (journalVoucherTypeId &&
      (type !== "Journal" || !Types.ObjectId.isValid(journalVoucherTypeId) ||
       !await JournalVoucherType.exists({ _id: journalVoucherTypeId, isActive: true }))) {
    throw new Error("Choose an active journal type for a journal voucher");
  }
}

async function validateWorkOrder(type: string, sourceModel: string, source: any, workOrderId: any) {
  if (workOrderId &&
      (!["BankPayment", "CashPayment"].includes(type) || sourceModel !== "Supplier" ||
       !Types.ObjectId.isValid(source) || !Types.ObjectId.isValid(workOrderId) ||
       !await WorkOrder.exists({ _id: workOrderId, supplier: source, deletedAt: null }))) {
    throw new Error("Choose a work order belonging to the selected supplier");
  }
}

/**
 * Presents voucher lines in the standard accounting layout:
 * all DEBIT lines first, then all CREDIT lines.
 * Original insertion order is preserved within each group.
 */
function sortLinesForPresentation<
  T extends { debit?: number; credit?: number },
>(lines: T[]): T[] {
  return lines
    .map((ln, idx) => ({
      ln,
      idx,
      isDebit: Number(ln.debit || 0) > 0,
    }))
    .sort((a, b) => {
      if (a.isDebit !== b.isDebit) return a.isDebit ? -1 : 1;
      return a.idx - b.idx;
    })
    .map((x) => x.ln);
}

/* ===========================
   Default populate (used locally)
   - keep this list in sync with your models
   =========================== */
const DEFAULT_POPULATE = [
  { path: "createdBy", select: "name email" },
  { path: "updatedBy", select: "name email" },
  { path: "approvedBy", select: "name email" },
  { path: "rejectedBy", select: "name email" },
  { path: "submittedBy", select: "name email" },
  { path: "source", select: "name code" },
  { path: "mode" },
  { path: "journalVoucherTypeId", select: "name" },
  { path: "workOrderId", select: "workOrderNo supplier" },
  { path: "invoiceId" },
  { path: "bankVaId", populate: { path: "accountId", select: "name code" } },
];

/* ===========================
   VOUCHER DIMENSION RULES
   =========================== */
/// Mandatory dimensions per voucher type
///   - Purchase: requires department, product, warehouse
///   - Sales: requires department, product, warehouse
///   - Production: requires department, product, warehouse, batchNo
///   - Journal/Contra: department optional, other dims optional
///   - Default: all dimensions optional (backward compatible)
const DIMENSION_RULES: Record<
  string,
  {
    header: string[]; // required header fields
    lines: string[]; // required line fields
  }
> = {
  Purchase: {
    header: ["department", "branch", "documentReference"],
    lines: ["product", "warehouse", "batchNo"],
  },
  Sales: {
    header: ["department", "branch", "documentReference"],
    lines: ["product", "warehouse", "batchNo"],
  },
  Production: {
    header: ["department", "branch", "project"],
    lines: ["product", "warehouse", "batchNo"],
  },
  Journal: {
    header: [],
    lines: [],
  },
  Contra: {
    header: [],
    lines: [],
  },
};

/* ===========================
   Base CRUD
   =========================== */
const base = createCrudService(Voucher, {
  defaultSort: "-date",
});

/* ===========================
   Voucher Service
   =========================== */
export const voucherService = {
  ...base,

  /* =======================================================
     CREATE (Always Pending) — validates balanced lines
     Also populates dynamic dimension fields based on voucher type
  ======================================================= */
  async create(payload: any) {
    const lines = payload.lines || [];
    validateBalanced(lines);
    await validateJournalType(payload.type, payload.journalVoucherTypeId);
    await validateWorkOrder(payload.type, payload.sourceModel, payload.source, payload.workOrderId);

    // Determine voucher type for dimension rules
    const voucherType = payload.type || "Journal";

    // Extract dimension values from payload
    const { transactionCategory, department, branch, project, documentReference } = payload;
    const lineDims = lines.map((l: any) => ({
      product: l.product,
      productCategory: l.productCategory,
      costCenter: l.costCenter,
      warehouse: l.warehouse,
      batchNo: l.batchNo,
    }));

    // Validate dimension rules
    const rules = DIMENSION_RULES[voucherType] || DIMENSION_RULES.Journal;
    // Basic validation: if rule says header field is required, check it exists
    for (const field of rules.header) {
      const value = field === "department" ? department
        : field === "branch" ? branch
        : field === "project" ? project
        : field === "documentReference" ? documentReference
        : null;
      if (!value) {
        console.warn(`Dimension rule: ${voucherType} voucher missing required header field: ${field}`);
      }
    }
    for (const field of rules.lines) {
      for (const line of lines) {
        if (line[field] === undefined) {
          console.warn(`Dimension rule: ${voucherType} line missing required field: ${field}`);
        }
      }
    }

    return base.withTransaction(async (session) => {
      const doc: any = {
        voucherNo: payload.voucherNo,
        date: payload.date || new Date(),
        type: payload.type,
        reference: payload.reference,
        narration: payload.narration,
        status: payload.status || "Pending",
        // === HEADER DYNAMIC FIELDS ===
        transactionCategory,
        department,
        branch,
        project,
        documentReference,
        // === LINE DYNAMIC FIELDS (will be per-line) ===
        // These are stored on each line, not the voucher header
        createdBy: payload.createdBy
          ? new Types.ObjectId(payload.createdBy)
          : undefined,
        submittedBy: payload.createdBy
          ? new Types.ObjectId(payload.createdBy)
          : undefined,
        submittedAt: new Date(),
        ...(payload.source
          ? {
              source: new Types.ObjectId(payload.source),
              sourceModel: payload.sourceModel,
            }
          : {}),
        ...(payload.mode ? { mode: payload.mode } : {}),
        ...(payload.journalVoucherTypeId ? { journalVoucherTypeId: payload.journalVoucherTypeId } : {}),
        ...(payload.workOrderId ? { workOrderId: payload.workOrderId } : {}),
        ...(payload.invoiceId ? { invoiceId: payload.invoiceId } : {}),
        ...(payload.bankVaId ? { bankVaId: payload.bankVaId } : {}),
      };

      const voucherDocs = await (base.model as any).create([doc], { session });
      const voucher = voucherDocs[0];

      const now = new Date();
      const linesToInsert = lines.map((l: any) => ({
        voucherId: voucher._id,
        accountId: l.accountId,
        debit: Number(l.debit) || 0,
        credit: Number(l.credit) || 0,
        narration: l.narration || "",
        // === LINE-LEVEL DYNAMIC FIELDS ===
        product: l.product,
        productCategory: l.productCategory,
        costCenter: l.costCenter,
        warehouse: l.warehouse,
        batchNo: l.batchNo,
        createdAt: now,
        updatedAt: now,
      }));

      const insertedLines = await VoucherLine.insertMany(linesToInsert, {
        session,
      });

      const vobj: any = voucher.toObject();
      vobj.lines = sortLinesForPresentation(insertedLines);

      return vobj;
    });
  },

  /* =======================================================
     UPDATE (Allowed only if voucher is not Approved)
  ======================================================= */
  async update(id: string, payload: any) {
    return base.withTransaction(async (session) => {
      const voucher = await base.model.findById(id).session(session);
      if (!voucher) throw new Error("Voucher not found");

      if (voucher.status === "Approved") {
        throw new Error("Approved vouchers cannot be modified");
      }

      if (payload.type !== undefined || payload.journalVoucherTypeId !== undefined) {
        await validateJournalType(payload.type ?? voucher.type, payload.journalVoucherTypeId === undefined ? voucher.journalVoucherTypeId : payload.journalVoucherTypeId);
      }
      if (payload.type !== undefined || payload.source !== undefined || payload.sourceModel !== undefined || payload.workOrderId !== undefined) {
        await validateWorkOrder(
          payload.type ?? voucher.type,
          payload.sourceModel ?? voucher.sourceModel,
          payload.source ?? voucher.source,
          payload.workOrderId === undefined ? voucher.workOrderId : payload.workOrderId,
        );
      }

      voucher.date = payload.date ?? voucher.date;
      voucher.type = payload.type ?? voucher.type;
      voucher.reference = payload.reference ?? voucher.reference;
      voucher.narration = payload.narration ?? voucher.narration;
      voucher.updatedBy = payload.updatedBy
        ? new Types.ObjectId(payload.updatedBy)
        : voucher.updatedBy;

      if (payload.source !== undefined) {
        voucher.source = new Types.ObjectId(payload.source);
        voucher.sourceModel = payload.sourceModel;
      }
      if (payload.mode !== undefined) voucher.mode = payload.mode;
      if (payload.journalVoucherTypeId !== undefined) voucher.journalVoucherTypeId = payload.journalVoucherTypeId;
      if (payload.workOrderId !== undefined) voucher.workOrderId = payload.workOrderId;
      if (payload.invoiceId !== undefined)
        voucher.invoiceId = payload.invoiceId;
      if (payload.bankVaId !== undefined) voucher.bankVaId = payload.bankVaId;

      await voucher.save({ session });

      if (payload.lines) {
        validateBalanced(payload.lines);

        await VoucherLine.deleteMany({ voucherId: id }).session(session);

        const now = new Date();
        const linesToInsert = payload.lines.map((l: any) => ({
          voucherId: id,
          accountId: l.accountId,
          debit: Number(l.debit) || 0,
          credit: Number(l.credit) || 0,
          narration: l.narration || "",
          createdAt: now,
          updatedAt: now,
        }));

        await VoucherLine.insertMany(linesToInsert, { session });
      }

      return voucher;
    });
  },

  /* =======================================================
     DELETE (Only if Not Approved)
  ======================================================= */
  async remove(id: string) {
    return base.withTransaction(async (session) => {
      const voucher = await base.model.findById(id).session(session);
      if (!voucher) return null;

      if (voucher.status === "Approved") {
        throw new Error("Approved vouchers cannot be deleted");
      }

      await VoucherLine.deleteMany({ voucherId: id }).session(session);
      await voucher.deleteOne({ session });

      return voucher;
    });
  },

  /* =======================================================
     GET BY ID (with lines) — ⭐ lines sorted debit→credit
  ======================================================= */
  async getById(id: string) {
    const v = await base.model
      .findById(id)
      .populate(DEFAULT_POPULATE as any)
      .lean();
    if (!v) return null;

    const lines = await VoucherLine.find({ voucherId: id })
      .populate("accountId")
      .lean();

    return { ...v, lines: sortLinesForPresentation(lines) };
  },

  /* =======================================================
     LIST (paginated) — ⭐ lines sorted debit→credit
  ======================================================= */
  async list({
    filter = {},
    page = 1,
    limit = 15,
    sort = "-date",
    q,
  }: {
    filter?: FilterQuery<any>;
    page?: number;
    limit?: number;
    sort?: string;
    q?: string;
  } = {}) {
    const query: any = { ...filter };

    if (q?.trim()) {
      const rx = new RegExp(
        q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        "i",
      );
      query.$or = [{ voucherNo: rx }, { reference: rx }, { narration: rx }];
    }

    const skip = (page - 1) * limit;

    const [vouchers, total] = await Promise.all([
      base.model
        .find(query)
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .populate(DEFAULT_POPULATE as any)
        .lean(),
      base.model.countDocuments(query),
    ]);

    if (!vouchers.length) return { data: [], total, page, limit };

    const voucherIds = vouchers.map((v: any) => v._id);

    const lines = await VoucherLine.find({
      voucherId: { $in: voucherIds },
    })
      .populate("accountId")
      .lean();

    const grouped: Record<string, any[]> = {};
    for (const ln of lines) {
      const key = String(ln.voucherId);
      if (!grouped[key]) grouped[key] = [];
      grouped[key].push(ln);
    }

    return {
      data: vouchers.map((v: any) => ({
        ...v,
        lines: sortLinesForPresentation(grouped[String(v._id)] || []),
      })),
      total,
      page,
      limit,
    };
  },

  /* =======================================================
     WORKFLOW
     - approve: Pending → Approved (+ apply invoice payment)
     - reject: Pending → Rejected
  ======================================================= */
  async approve(id: string, userId: string) {
    return base.withTransaction(async (session) => {
      const voucher = await base.model
        .findOne({ _id: id, status: "Pending" })
        .populate("mode")
        .session(session);

      if (!voucher) {
        throw new Error("Voucher not found or not in Pending state");
      }

      const lines = await VoucherLine.find({ voucherId: id }).session(session);

      const totalCredit = lines.reduce(
        (sum, l) => sum + Number(l.credit || 0),
        0,
      );

      if (voucher.invoiceId && totalCredit > 0) {
        const invoice = await salesInvoiceModel
          .findById(voucher.invoiceId)
          .session(session);

        if (!invoice) {
          throw new Error("Linked invoice not found");
        }

        console.log("Payment Mode: ", voucher.mode);

        const modeValue =
          typeof voucher.mode === "object" && voucher.mode
            ? String((voucher.mode as any).name).toUpperCase()
            : typeof voucher.mode === "string"
              ? voucher.mode.toUpperCase()
              : "UNKNOWN";

        invoice.payments.push({
          amount: totalCredit,
          voucherId: voucher._id,
          paidAt: new Date(),
          method: modeValue,
          reference: voucher.reference || undefined,
          receivedBy: userId ? new Types.ObjectId(userId) : undefined,
        });

        invoice.paidAmount += totalCredit;
        invoice.balanceAmount = invoice.grandTotal - invoice.paidAmount;

        if (invoice.balanceAmount <= 0) {
          invoice.paymentStatus = "PAID";
          invoice.balanceAmount = 0;
        } else {
          invoice.paymentStatus = "PARTIAL";
        }

        await invoice.save({ session });
      }

      voucher.status = "Approved";
      voucher.approvedBy = userId ? new Types.ObjectId(userId) : undefined;
      voucher.approvedAt = new Date();

      await voucher.save({ session });

      return voucher;
    });
  },

  async reject(id: string, userId: string, reason: string) {
    if (!reason) {
      throw new Error("Rejection reason is required");
    }

    return (base.model as any).findOneAndUpdate(
      { _id: id, status: "Pending" },
      {
        status: "Rejected",
        rejectionReason: reason,
        rejectedBy: userId ? new Types.ObjectId(userId) : undefined,
        rejectedAt: new Date(),
      },
      { new: true },
    );
  },
};
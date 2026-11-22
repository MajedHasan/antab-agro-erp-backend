// src/services/sales-invoice.service.ts
import { createCrudService } from "./crud.service";
import SalesInvoice from "../models/sales-invoice.model";
import SalesReturn from "../models/sales-return.model";
import { Types } from "mongoose";

const base = createCrudService(SalesInvoice, {
  searchFields: ["invoiceNo"],
  allowedFilterFields: ["customerId", "paymentStatus", "status", "invoiceDate"],
  defaultPopulate: [
    { path: "customerId", select: "name phoneNumber currentDue" },
    { path: "orderId", select: "orderNo" },
    { path: "items.productId", select: "name price" },
  ],
});

/* ============================================================
   Sum COMPLETED returns per invoice id.
   Uses `finalReturnAmount` on each return item — this is what
   the dealer-ledger + return vouchers already use, so the two
   views stay in sync.
============================================================ */
async function getReturnedAmountsByInvoice(
  invoiceIds: (string | Types.ObjectId)[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (!invoiceIds.length) return map;

  const ids = invoiceIds.map((id) => new Types.ObjectId(String(id)));

  const agg = await SalesReturn.aggregate([
    { $match: { status: "COMPLETED" } },
    { $unwind: "$invoiceReturns" },
    { $match: { "invoiceReturns.invoiceId": { $in: ids } } },
    {
      $unwind: {
        path: "$invoiceReturns.items",
        preserveNullAndEmptyArrays: true,
      },
    },
    {
      $group: {
        _id: "$invoiceReturns.invoiceId",
        returnedAmount: {
          $sum: { $ifNull: ["$invoiceReturns.items.finalReturnAmount", 0] },
        },
      },
    },
  ]);

  for (const row of agg) {
    map.set(String(row._id), Number(row.returnedAmount) || 0);
  }
  return map;
}

export const salesInvoiceService = {
  ...base,

  /* =========================
     LIST (MULTI STATUS FILTER) — unchanged
  ========================== */
  async list(params: any) {
    if (params.filter?.paymentStatus?.includes(",")) {
      params.filter.paymentStatus = {
        $in: params.filter.paymentStatus
          .split(",")
          .map((v: string) => v.trim()),
      };
    }

    return base.list(params);
  },

  /* =========================
     GET BY ORDER ID — unchanged
  ========================== */
  async getByOrderId(orderId: string) {
    const invoice = await SalesInvoice.findOne({ orderId }).populate(
      base.defaultPopulate as any,
    );

    if (!invoice) throw new Error("Invoice not found for this order");

    return invoice;
  },

  /* ============================================================
     🆕 LIST FOR COLLECTION
     Returns all ACTIVE, non-PAID invoices for a customer,
     enriched with:
       - returnedAmount        (sum of COMPLETED returns for that invoice)
       - effectiveBalanceAmount (balanceAmount − returnedAmount, clamped ≥ 0)
     The collection UI uses effectiveBalanceAmount for display and
     validation so the dealer can never be asked to pay for goods
     that were already returned.
  ============================================================ */
  async listForCollection(params: {
    customerId: string;
    page?: number;
    limit?: number;
    sort?: string;
  }) {
    const page = params.page ?? 1;
    const limit = params.limit ?? 1000;
    const sort = params.sort ?? "-invoiceDate";

    const result = await base.list({
      filter: {
        customerId: params.customerId,
        status: "ACTIVE",
        paymentStatus: { $ne: "PAID" },
      },
      page,
      limit,
      sort,
    });

    const data: any[] = result.data ?? [];
    if (!data.length) return { ...result, data: [] };

    const invoiceIds = data.map((inv) => inv._id);
    const returnMap = await getReturnedAmountsByInvoice(invoiceIds);

    const enriched = data.map((inv: any) => {
      const grandTotal = Number(inv.grandTotal) || 0;
      const paidAmount = Number(inv.paidAmount) || 0;
      const rawBalance = Number(inv.balanceAmount);
      const balanceAmount = Number.isFinite(rawBalance)
        ? rawBalance
        : grandTotal - paidAmount;
      const returnedAmount = returnMap.get(String(inv._id)) || 0;
      const effectiveBalanceAmount = Math.max(
        0,
        Math.round((balanceAmount - returnedAmount) * 100) / 100,
      );

      return {
        ...inv,
        balanceAmount,
        returnedAmount,
        effectiveBalanceAmount,
      };
    });

    return { ...result, data: enriched };
  },

  /* =========================
     ADD PAYMENT (IMPORTANT) — unchanged
  ========================== */
  async addPayment(invoiceId: string, payment: any) {
    return base.withTransaction(async (session) => {
      const invoice: any =
        await SalesInvoice.findById(invoiceId).session(session);
      if (!invoice) throw new Error("Invoice not found");

      if (invoice.status === "CANCELLED") {
        throw new Error("Cannot add payment to cancelled invoice");
      }

      if (!payment?.amount || payment.amount <= 0) {
        throw new Error("Invalid payment amount");
      }

      const newPaidAmount = invoice.paidAmount + payment.amount;

      if (newPaidAmount > invoice.grandTotal) {
        throw new Error("Payment exceeds invoice total");
      }

      invoice.payments.push(payment);
      invoice.paidAmount = newPaidAmount;
      invoice.balanceAmount = invoice.grandTotal - invoice.paidAmount;

      if (invoice.balanceAmount === 0) {
        invoice.paymentStatus = "PAID";
      } else {
        invoice.paymentStatus = "PARTIAL";
      }

      await invoice.save({ session });

      const Dealer = SalesInvoice.db.model("Dealer");

      const dealer: any = await Dealer.findById(invoice.customerId).session(
        session,
      );

      if (dealer) {
        dealer.currentDue = Math.max(
          0,
          (dealer.currentDue || 0) - payment.amount,
        );

        await dealer.save({ session });
      }

      return invoice;
    });
  },

  /* =========================
     CANCEL INVOICE — unchanged
  ========================== */
  async cancel(invoiceId: string) {
    const invoice = await SalesInvoice.findById(invoiceId);
    if (!invoice) throw new Error("Invoice not found");

    if (invoice.paymentStatus === "PAID") {
      throw new Error("Cannot cancel a fully paid invoice");
    }

    return base.update(invoiceId, { status: "CANCELLED" });
  },
};
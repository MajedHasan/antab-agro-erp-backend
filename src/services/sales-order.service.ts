// src/services/sales-order.service.ts
import { createCrudService } from "./crud.service";
import SalesOrder from "../models/sales-order.model";
import SalesInvoice from "../models/sales-invoice.model";
import ProductStock from "../models/productStock.model";
import { Types, ClientSession } from "mongoose";
import QRCode from "qrcode";
import sharp from "sharp";
import jsQR from "jsqr";
import fs from "fs/promises";
import path from "path";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  createCanvas,
  Image,
  ImageData,
  Path2D,
  DOMMatrix,
} from "@napi-rs/canvas";
// ---------- NEW IMPORTS ----------
import { stockTransactionService } from "../modules/stockTransaction/stockTransaction.service";
import { inventoryCostService } from "../modules/stockTransaction/inventoryCost.service";
import { voucherService } from "./voucher.service";
import { accountService } from "./account.service";
import Product from "../models/product.model";
import WarehouseOrFactory from "../models/warehouseOrFactory.model";

(globalThis as any).Image = Image;
(globalThis as any).ImageData = ImageData;
(globalThis as any).Path2D = Path2D;
(globalThis as any).DOMMatrix = DOMMatrix;

type ApprovalRole = "A.M" | "R.M" | "N.S.M" | "FULFILLMENT" | "DELIVERY";
type OrderStatus =
  | "PENDING_AM"
  | "PENDING_RM"
  | "PENDING_NSM"
  | "PENDING_FULFILLMENT"
  | "IN_SHIPPING"
  | "DELIVERED"
  | "REJECTED"
  | "CANCELLED";

const SIGNATURE_SIMILARITY_THRESHOLD = 0.2;

const defaultPopulate = [
  {
    path: "customerId",
    select: "name phoneNumber type creditLimit currentDue attachments",
  },
  { path: "warehouseId", select: "name" },
  { path: "invoiceId" },
  { path: "items.productId", select: "name price image" },
  { path: "items.promotionId" },
  // 🆕 attachments & qty-change-log populates (additive only)
  {
    path: "attachments.mediaId",
    select: "originalName fileName url mimeType size uploadedBy createdAt",
  },
  { path: "qtyChangeLogs.productId", select: "name sku" },
  { path: "qtyChangeLogs.userId", select: "name email" },
];

const base = createCrudService(SalesOrder, {
  searchFields: ["orderNo"],
  allowedFilterFields: [
    "customerId",
    "status",
    "warehouseId",
    "paymentMethod",
    "createdBy",
    "orderDate",
  ],
  defaultPopulate,
});

/* =======================
   Helper Functions (existing + new)
========================= */
function firstLetter(s?: string) {
  if (!s || typeof s !== "string") return "X";
  const t = s.trim();
  return t.length ? t[0].toUpperCase() : "X";
}

function itemTotalQty(item: any) {
  return (item.qty || 0) + (item.bonusQty || 0);
}

function computeAvailable(stock: any) {
  const q = stock.quantity || 0;
  const incoming = stock.incomingTransfer || 0;
  const reservedSales = stock.reservedForSales || 0;
  const reservedTransfer = stock.reservedForTransfer || 0;
  return q + incoming - reservedSales - reservedTransfer;
}

function mkKey(productId: any, warehouseId: any) {
  return `${productId.toString()}|${warehouseId.toString()}`;
}

function itemsToQtyMap(items: any[]) {
  const m = new Map<string, number>();
  for (const it of items || []) {
    const key = mkKey(it.productId, it.warehouseId);
    const qty = itemTotalQty(it);
    m.set(key, (m.get(key) || 0) + qty);
  }
  return m;
}

function normalizeDhakaDateStamp(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
  })
    .format(date)
    .replace(/-/g, "");
}

function isSameObjectId(a: any, b: any) {
  if (!a || !b) return false;
  return a.toString() === b.toString();
}

function stripProtectedFields(payload: any) {
  const p = { ...payload };
  delete p.orderNo;
  delete p.status;
  delete p.approvalLogs;
  delete p.invoiceId;
  delete p.isInvoiced;
  delete p.deliveryManId;
  delete p.deliveryDate;
  delete p.createdAt;
  delete p.updatedAt;
  delete p.__v;
  // 🆕 server-managed — client cannot set these directly
  delete p.qtyChangeLogs;
  delete p.attachments;
  delete p.dcMediaId;
  delete p.dcUploadedBy;
  delete p.dcUploadedAt;
  return p;
}

function validateOrderItemsMatchWarehouse(items: any[], warehouseId: any) {
  for (const item of items || []) {
    if (!item.warehouseId) {
      throw new Error("Each item must have warehouseId");
    }
    if (!isSameObjectId(item.warehouseId, warehouseId)) {
      throw new Error("All order items must belong to the selected warehouse");
    }
  }
}

function ensureEditableOrderStatus(status: OrderStatus) {
  if (["IN_SHIPPING", "DELIVERED", "CANCELLED"].includes(status)) {
    throw new Error("Order can no longer be edited");
  }
}

/* ============================================================
   🆕 Qty change audit helpers
============================================================ */
function roleFromStatus(
  status: string,
): "A.M" | "R.M" | "N.S.M" | "FULFILLMENT" | "OTHER" {
  switch (status) {
    case "PENDING_AM":
      return "A.M";
    case "PENDING_RM":
      return "R.M";
    case "PENDING_NSM":
      return "N.S.M";
    case "PENDING_FULFILLMENT":
      return "FULFILLMENT";
    default:
      return "OTHER";
  }
}

function buildQtyChangeLogs(
  oldOrder: any,
  newItems: any[],
  allKeys: Set<string>,
  actingUserId: Types.ObjectId,
  remarks?: string,
): any[] {
  const logs: any[] = [];
  const role = roleFromStatus(String(oldOrder.status));
  const changeTime = new Date();

  for (const key of allKeys) {
    const [prodId, whId] = key.split("|");

    const oldItem = (oldOrder.items || []).find(
      (it: any) => mkKey(it.productId, it.warehouseId) === key,
    );
    const newItem = (newItems || []).find(
      (it: any) => mkKey(it.productId, it.warehouseId) === key,
    );

    const prevQty = oldItem?.qty ?? 0;
    const prevBonus = oldItem?.bonusQty ?? 0;
    const nextQty = newItem?.qty ?? 0;
    const nextBonus = newItem?.bonusQty ?? 0;

    if (prevQty === nextQty && prevBonus === nextBonus) continue;

    logs.push({
      productId: new Types.ObjectId(prodId),
      warehouseId: new Types.ObjectId(whId),
      previousQty: prevQty,
      newQty: nextQty,
      previousBonusQty: prevBonus,
      newBonusQty: nextBonus,
      deltaTotal: nextQty + nextBonus - (prevQty + prevBonus),
      role,
      stage: String(oldOrder.status),
      userId: actingUserId,
      remarks,
      actionDate: changeTime,
    });
  }

  return logs;
}

// --- PDF / Canvas helpers (unchanged) ---
function createPdfCanvasFactory() {
  return {
    create(width: number, height: number) {
      const canvas = createCanvas(width, height);
      const context = canvas.getContext("2d");
      return { canvas, context };
    },
    reset(canvasAndContext: any, width: number, height: number) {
      canvasAndContext.canvas.width = width;
      canvasAndContext.canvas.height = height;
    },
    destroy(canvasAndContext: any) {
      canvasAndContext.canvas.width = 0;
      canvasAndContext.canvas.height = 0;
      canvasAndContext.canvas = null;
      canvasAndContext.context = null;
    },
  };
}

async function getDealerById(customerId: any, session?: any) {
  const Dealer = SalesOrder.db.model("Dealer");
  let query = Dealer.findById(customerId);
  if (session) query = query.session(session);
  const dealer = await query;
  if (!dealer) throw new Error("Dealer not found");
  return dealer;
}

async function getDealerCreditInfo(customerId: any, session?: any) {
  const dealer = await getDealerById(customerId, session);
  const creditLimit = dealer.creditLimit || 0;
  const used = dealer.currentDue || 0;
  const available = creditLimit - used;
  return { dealer, creditLimit, used, available };
}

async function generateOrderNo(payload: any, session: any) {
  const Dealer = SalesOrder.db.model("Dealer");
  const Warehouse = SalesOrder.db.model("WarehouseOrFactory");
  const Territory = SalesOrder.db.model("Territory");
  const Area = SalesOrder.db.model("Area");
  const Region = SalesOrder.db.model("Region");
  const Zone = SalesOrder.db.model("Zone");

  const dealer = await Dealer.findById(payload.customerId)
    .select("territory area region zone")
    .session(session)
    .lean();

  if (!dealer) throw new Error("Dealer not found");

  const [territory, area, region, zone, warehouse] = await Promise.all([
    dealer.territory
      ? Territory.findById(dealer.territory)
          .select("name")
          .session(session)
          .lean()
      : null,
    dealer.area
      ? Area.findById(dealer.area).select("name").session(session).lean()
      : null,
    dealer.region
      ? Region.findById(dealer.region).select("name").session(session).lean()
      : null,
    dealer.zone
      ? Zone.findById(dealer.zone).select("name").session(session).lean()
      : null,
    payload.warehouseId
      ? Warehouse.findById(payload.warehouseId)
          .select("name")
          .session(session)
          .lean()
      : null,
  ]);

  const prefix =
    firstLetter(territory?.name) +
    firstLetter(area?.name) +
    firstLetter(region?.name) +
    firstLetter(zone?.name) +
    firstLetter(warehouse?.name);

  const dateStamp = normalizeDhakaDateStamp();
  const regex = new RegExp(`^SO-${prefix}-${dateStamp}-(\\d{5})$`);

  const last = await SalesOrder.find({ orderNo: regex })
    .sort({ orderNo: -1 })
    .limit(1)
    .select("orderNo")
    .session(session)
    .lean();

  let next = 1;
  if (last.length) {
    const m = last[0].orderNo.match(regex);
    if (m?.[1]) next = parseInt(m[1], 10) + 1;
  }

  return `SO-${prefix}-${dateStamp}-${String(next).padStart(5, "0")}`;
}

// --- Stock reservation helpers (unchanged) ---
async function reserveOnStockInstance(
  stockDoc: any,
  qtyToReserve: number,
  session: any,
) {
  if (qtyToReserve === 0) return;
  const available = computeAvailable(stockDoc);
  if (available < qtyToReserve) {
    throw new Error("Not enough available stock to reserve");
  }
  stockDoc.reservedForSales = (stockDoc.reservedForSales || 0) + qtyToReserve;
  stockDoc.lastUpdated = new Date();
  await stockDoc.save({ session });
}

async function changeReservationByDelta(
  stockDoc: any,
  delta: number,
  session: any,
) {
  if (delta === 0) return;
  if (delta > 0) {
    const available = computeAvailable(stockDoc);
    if (available < delta) {
      throw new Error("Not enough stock available to increase reservation");
    }
  }
  stockDoc.reservedForSales = Math.max(
    0,
    (stockDoc.reservedForSales || 0) + delta,
  );
  stockDoc.lastUpdated = new Date();
  await stockDoc.save({ session });
}

async function releaseReservationOnStockInstance(
  stockDoc: any,
  qtyToRelease: number,
  session: any,
) {
  if (qtyToRelease === 0) return;
  stockDoc.reservedForSales = Math.max(
    0,
    (stockDoc.reservedForSales || 0) - qtyToRelease,
  );
  stockDoc.lastUpdated = new Date();
  await stockDoc.save({ session });
}

async function releaseAllReservations(order: any, session: any) {
  for (const item of order.items || []) {
    const totalQty = itemTotalQty(item);
    const stock = await ProductStock.findOne({
      productId: item.productId,
      warehouseId: item.warehouseId,
    }).session(session);
    if (stock) {
      await releaseReservationOnStockInstance(stock, totalQty, session);
    }
  }
}

// --- Image / PDF processing helpers (unchanged) ---
async function normalizeToImageBuffer(
  buffer: Buffer,
  mimeType?: string,
): Promise<Buffer> {
  if (mimeType?.startsWith("image/")) {
    return buffer;
  }
  if (mimeType === "application/pdf") {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      disableFontFace: true,
    });
    const pdf = await loadingTask.promise;
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 2.5 });
    const canvasFactory = createPdfCanvasFactory();
    const { canvas, context } = canvasFactory.create(
      viewport.width,
      viewport.height,
    );
    await page.render({
      canvasContext: context,
      viewport,
      canvasFactory,
    } as any).promise;
    const imageBuffer = canvas.toBuffer("image/png");
    await page.cleanup?.();
    await pdf.cleanup?.();
    return imageBuffer;
  }
  throw new Error("Unsupported file type. Only image or PDF allowed");
}

async function normalizeSignatureBuffer(input: Buffer): Promise<Buffer> {
  return sharp(input)
    .rotate()
    .flatten({ background: "#ffffff" })
    .trim({ threshold: 10 })
    .resize(700, 300, {
      fit: "contain",
      background: "#ffffff",
    })
    .greyscale()
    .normalize()
    .sharpen()
    .png()
    .toBuffer();
}

async function readMediaBuffer(
  mediaId: string,
  session?: any,
): Promise<Buffer> {
  const Media = SalesOrder.db.model("Media");
  let query = Media.findById(mediaId);
  if (session) query = query.session(session);
  const media = await query;
  if (!media) throw new Error("Media file not found");

  let filePath: string | undefined =
    media.filePath || media.path || media.localPath || media.storagePath;

  if (!filePath && media.url) {
    filePath = path.join(process.cwd(), media.url);
  }
  if (!filePath) {
    throw new Error("Media file path is missing");
  }
  return fs.readFile(filePath);
}

async function getMediaFilePath(
  mediaId: string,
  session?: any,
): Promise<string> {
  const Media = SalesOrder.db.model("Media");
  let query = Media.findById(mediaId);
  if (session) query = query.session(session);
  const media = await query;
  if (!media) throw new Error("Media file not found");

  let filePath: string | undefined =
    media.filePath || media.path || media.localPath || media.storagePath;

  if (!filePath && media.url) {
    filePath = path.join(process.cwd(), media.url);
  }
  if (!filePath) {
    throw new Error("Media file path is missing");
  }
  return filePath;
}

async function generateQrImage(qrPayload: string): Promise<string> {
  return QRCode.toDataURL(qrPayload, {
    type: "image/png",
    margin: 2,
    width: 260,
    errorCorrectionLevel: "M",
  });
}

async function buildQrPayload(
  invoice: any,
  order: any,
  dealer: any,
  productDetails: { name: string; qty: number; unitPrice: number }[],
) {
  return JSON.stringify({
    invoiceId: String(invoice._id),
    orderId: String(order._id),
    invoiceNo: String(invoice.invoiceNo),
    grandTotal: Number(invoice.grandTotal || 0),
    dealer: {
      code: dealer.code || "",
      name: dealer.name || "",
      phone: dealer.phoneNumber || "",
      creditLimit: Number(dealer.creditLimit || 0),
      currentDue: Number(dealer.currentDue || 0),
      available: Number((dealer.creditLimit || 0) - (dealer.currentDue || 0)),
    },
    products: productDetails,
  });
}

async function buildPrintableInvoiceData(
  order: any,
  invoice: any,
  dealer: any,
) {
  const productDetails = await Promise.all(
    order.items.map(async (item: any) => {
      const prod = await Product.findById(item.productId).select("name").lean();
      return {
        name: prod?.name || "Unknown",
        qty: item.qty + (item.bonusQty || 0),
        unitPrice: item.unitPrice,
      };
    }),
  );

  const qrPayload = await buildQrPayload(invoice, order, dealer, productDetails);
  const qrCodeImage = await generateQrImage(qrPayload);

  return {
    order,
    invoice,
    dealer,
    qrCodeData: qrPayload,
    qrCodeImage,
    dealerSignatureField: {
      label: "Dealer Signature",
      required: true,
    },
    dealerSignatureTemplateId:
      dealer?.attachments?.required?.signature?.toString?.() || null,
  };
}

// --- Signature matching helpers (unchanged) ---
async function extractQrPayloadFromBuffer(fileBuffer: Buffer): Promise<string> {
  const { data, info } = await sharp(fileBuffer)
    .rotate()
    .resize({ width: 1600, fit: "inside", withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const expected = info.width * info.height * 4;
  if (data.length !== expected) {
    throw new Error(
      `Invalid QR image buffer: expected ${expected} bytes, got ${data.length}`,
    );
  }
  const rgba = Uint8ClampedArray.from(data);
  const result = jsQR(rgba, info.width, info.height);
  if (!result?.data) {
    throw new Error("QR code not found in uploaded document");
  }
  return result.data;
}

async function extractSignatureCropBuffer(fileBuffer: Buffer): Promise<Buffer> {
  const meta = await sharp(fileBuffer).metadata();
  const width = meta.width || 0;
  const height = meta.height || 0;
  if (!width || !height) {
    throw new Error("Unable to read uploaded document dimensions");
  }
  const left = Math.max(0, Math.floor(width * 0.5));
  const top = Math.max(0, Math.floor(height * 0.62));
  const cropWidth = Math.max(1, Math.floor(width * 0.45));
  const cropHeight = Math.max(1, Math.floor(height * 0.3));
  return sharp(fileBuffer)
    .rotate()
    .extract({
      left,
      top,
      width: Math.min(cropWidth, width - left),
      height: Math.min(cropHeight, height - top),
    })
    .flatten({ background: "#ffffff" })
    .resize(700, 300, {
      fit: "contain",
      background: "#ffffff",
    })
    .greyscale()
    .normalize()
    .sharpen()
    .png()
    .toBuffer();
}

async function compareImageSimilarity(
  bufferA: Buffer,
  bufferB: Buffer,
): Promise<number> {
  const width = 300;
  const height = 120;
  const a = await sharp(bufferA)
    .resize(width, height, { fit: "contain", background: "#ffffff" })
    .greyscale()
    .raw()
    .toBuffer();
  const b = await sharp(bufferB)
    .resize(width, height, { fit: "contain", background: "#ffffff" })
    .greyscale()
    .raw()
    .toBuffer();
  const len = Math.min(a.length, b.length);
  if (!len) return 0;
  let diff = 0;
  for (let i = 0; i < len; i++) {
    diff += Math.abs(a[i] - b[i]) / 255;
  }
  const avgDiff = diff / len;
  return Math.max(0, 1 - avgDiff);
}

function isInvoiceCompletedStatus(status: string) {
  return ["DELIVERED", "CANCELLED"].includes(status);
}

// --- Accounting helpers (unchanged) ---
async function getProductLocationAccount(
  productId: string,
  locationId: string,
  session?: ClientSession,
) {
  const prod = await Product.findById(productId)
    .session(session ?? null)
    .lean();
  if (!prod) throw new Error("Product not found");
  const loc = await WarehouseOrFactory.findById(locationId)
    .session(session ?? null)
    .lean();
  if (!loc) throw new Error("Location not found");
  return (accountService as any).getAccountByPath(
    ["Assets", "Current Assets", "Inventory", "Finished Goods", prod.name],
    "Asset",
    { session },
  );
}

async function getCOGSAccount(
  productName: string,
  session?: ClientSession,
) {
  return (accountService as any).getAccountByPath(
    ["Expense", "Cost of Goods Sold", "Sold Goods", productName],
    "Expense",
    { session },
  );
}

async function getSalesRevenueAccount(
  dealerName: string,
  dealerPhone: string,
  session?: ClientSession,
) {
  const name = `${dealerName} ${dealerPhone}`;
  return (accountService as any).getAccountByPath(
    ["Revenue", "Sales", name],
    "Revenue",
    { session },
  );
}

async function getDealerARAccount(
  dealerName: string,
  dealerPhone: string,
  session?: ClientSession,
) {
  const name = `${dealerName} ${dealerPhone}`;
  return (accountService as any).getAccountByPath(
    ["Assets", "Current Assets", "Accounts Receivable", name],
    "Asset",
    { session },
  );
}

async function getCashAccount(session?: ClientSession) {
  return (accountService as any).getAccountByPath(
    ["Assets", "Current Assets", "Cash & Cash Equivalents", "Cash In Hand"],
    "Asset",
    { session },
  );
}

function now() {
  return new Date();
}

// =======================
// Main Sales Order Service
// =======================
export const salesOrderService = {
  ...base,

  async getCreditInfo(customerId: string) {
    return base.withTransaction(async (session) => {
      const info = await getDealerCreditInfo(customerId, session);
      return {
        dealerId: info.dealer._id,
        creditLimit: info.creditLimit,
        used: info.used,
        due: info.used,
        available: info.available,
      };
    });
  },

  async getPrintableInvoiceData(orderId: string) {
    const order = await SalesOrder.findById(orderId).populate(
      defaultPopulate as any,
    );
    if (!order) throw new Error("Order not found");
    if (!order.invoiceId) throw new Error("Invoice not created yet");

    const Invoice = SalesOrder.db.model("SalesInvoice");
    const Dealer = SalesOrder.db.model("Dealer");

    const invoiceId = (order.invoiceId as any)?._id || order.invoiceId;
    const customerId = (order.customerId as any)?._id || order.customerId;

    const [invoice, dealer] = await Promise.all([
      Invoice.findById(invoiceId),
      Dealer.findById(customerId).select("name phoneNumber attachments"),
    ]);

    if (!invoice) throw new Error("Invoice not found");
    if (!dealer) throw new Error("Dealer not found");

    const productDetails = await Promise.all(
      order.items.map(async (item: any) => {
        const prod = await Product.findById(item.productId)
          .select("name")
          .lean();
        return {
          name: prod?.name || "Unknown",
          qty: item.qty + (item.bonusQty || 0),
          unitPrice: item.unitPrice,
        };
      }),
    );
    const qrPayload = await buildQrPayload(invoice, order, dealer, productDetails);
    invoice.qrCode = qrPayload;
    await invoice.save();

    return buildPrintableInvoiceData(order, invoice, dealer);
  },

  async create(payload: any) {
    return base.withTransaction(async (session) => {
      if (!payload.customerId) throw new Error("customerId is required");
      if (!payload.warehouseId) throw new Error("warehouseId is required");
      if (!Array.isArray(payload.items) || payload.items.length === 0) {
        throw new Error("Order items are required");
      }
      if (!payload.paymentMethod) throw new Error("paymentMethod is required");

      validateOrderItemsMatchWarehouse(payload.items, payload.warehouseId);

      const dealerInfo = await getDealerCreditInfo(payload.customerId, session);
      const dealer = dealerInfo.dealer;

      if (dealer.status === "Blocked") {
        throw new Error("Dealer is blocked");
      }

      payload.orderNo = await generateOrderNo(payload, session);
      payload.status = "PENDING_AM";
      payload.isInvoiced = false;
      payload.invoiceId = undefined;
      payload.deliveryManId = undefined;
      payload.deliveryDate = undefined;

      if (payload.paymentMethod === "CREDIT") {
        if (dealer.type !== "CREDIT") {
          throw new Error("This dealer is not allowed for credit orders");
        }
        if ((dealer.creditLimit || 0) <= 0) {
          throw new Error("Dealer credit limit is not configured");
        }
        const used = dealer.currentDue || 0;
        const available = (dealer.creditLimit || 0) - used;
        if (available < payload.grandTotal) {
          throw new Error("Credit limit exceeded");
        }
        payload.creditSnapshot = {
          creditLimit: dealer.creditLimit || 0,
          used,
          available,
        };
        dealer.currentDue = used + payload.grandTotal;
        await dealer.save({ session });
      } else {
        payload.creditSnapshot = undefined;
      }

      const order = await base.create(payload, { session });

      for (const item of order.items) {
        const totalQty = itemTotalQty(item);
        const stock = await ProductStock.findOne({
          productId: item.productId,
          warehouseId: item.warehouseId,
        }).session(session);
        if (!stock) {
          throw new Error("Stock not found for product/warehouse");
        }
        await reserveOnStockInstance(stock, totalQty, session);
      }

      return order;
    });
  },

  async update(id: string, payload: any) {
    return base.withTransaction(async (session) => {
      const oldOrder = await SalesOrder.findById(id).session(session);
      if (!oldOrder) throw new Error("Order not found");

      ensureEditableOrderStatus(oldOrder.status as OrderStatus);

      const cleanPayload = stripProtectedFields(payload);

      if (
        cleanPayload.customerId &&
        !isSameObjectId(cleanPayload.customerId, oldOrder.customerId)
      ) {
        throw new Error("customerId cannot be changed after order creation");
      }
      if (
        cleanPayload.warehouseId &&
        !isSameObjectId(cleanPayload.warehouseId, oldOrder.warehouseId)
      ) {
        throw new Error("warehouseId cannot be changed after order creation");
      }
      if (
        cleanPayload.paymentMethod &&
        cleanPayload.paymentMethod !== oldOrder.paymentMethod
      ) {
        throw new Error("paymentMethod cannot be changed after order creation");
      }

      const nextCustomerId = cleanPayload.customerId || oldOrder.customerId;
      const nextWarehouseId = cleanPayload.warehouseId || oldOrder.warehouseId;

      if (cleanPayload.items) {
        if (
          !Array.isArray(cleanPayload.items) ||
          cleanPayload.items.length === 0
        ) {
          throw new Error("Order items cannot be empty");
        }
        validateOrderItemsMatchWarehouse(cleanPayload.items, nextWarehouseId);
      }

      const oldMap = itemsToQtyMap(oldOrder.items);
      const newItems = cleanPayload.items || oldOrder.items;
      const newMap = itemsToQtyMap(newItems);

      const allKeys = new Set<string>([...oldMap.keys(), ...newMap.keys()]);

      for (const key of allKeys) {
        const oldQty = oldMap.get(key) || 0;
        const newQty = newMap.get(key) || 0;
        const delta = newQty - oldQty;

        if (delta > 0) {
          const [prodId, whId] = key.split("|");
          const stock = await ProductStock.findOne({
            productId: new Types.ObjectId(prodId),
            warehouseId: new Types.ObjectId(whId),
          }).session(session);

          if (!stock) throw new Error("Stock not found while updating order");
          const available = computeAvailable(stock);
          if (available < delta) {
            throw new Error(
              "Not enough stock available to increase reservation",
            );
          }
        }
      }

      for (const key of allKeys) {
        const oldQty = oldMap.get(key) || 0;
        const newQty = newMap.get(key) || 0;
        const delta = newQty - oldQty;
        if (delta === 0) continue;

        const [prodId, whId] = key.split("|");
        const stock = await ProductStock.findOne({
          productId: new Types.ObjectId(prodId),
          warehouseId: new Types.ObjectId(whId),
        }).session(session);

        if (!stock) {
          throw new Error("Stock not found while applying reservation delta");
        }
        await changeReservationByDelta(stock, delta, session);
      }

      if (
        oldOrder.paymentMethod === "CREDIT" &&
        cleanPayload.grandTotal !== undefined &&
        cleanPayload.grandTotal !== oldOrder.grandTotal
      ) {
        const dealer = await getDealerById(nextCustomerId, session);
        const diff = cleanPayload.grandTotal - oldOrder.grandTotal;
        dealer.currentDue = Math.max(
          0,
          (dealer.currentDue || 0) + diff,
        );
        await dealer.save({ session });
      }

      if ((oldOrder.paymentMethod as string) === "CREDIT") {
        const dealerInfo = await getDealerCreditInfo(nextCustomerId, session);
        if (
          dealerInfo.available <
          (cleanPayload.grandTotal ?? oldOrder.grandTotal)
        ) {
          throw new Error("Credit limit exceeded after update");
        }
        cleanPayload.creditSnapshot = {
          creditLimit: dealerInfo.creditLimit,
          used: dealerInfo.used,
          available: dealerInfo.available,
        };
      }

      cleanPayload.updatedBy = payload.updatedBy || oldOrder.updatedBy;

      /* =========================================================
         🆕 AUDIT — capture per-product qty changes
         Every PUT/PATCH that touches items will now record a log
         row with: productId, warehouseId, fromQty → toQty,
         bonus diff, role (from current stage), userId, timestamp,
         and optional remarks.
      ========================================================= */
      const actingUserId = new Types.ObjectId(
        String(
          cleanPayload.updatedBy ||
            oldOrder.updatedBy ||
            oldOrder.createdBy,
        ),
      );

      const qtyLogs = buildQtyChangeLogs(
        oldOrder,
        newItems,
        allKeys,
        actingUserId,
        payload?.remarks,
      );

      /* Use $set for all normal fields (identical semantics to the
         previous implicit-set behaviour) and $push for new log rows.
         This keeps the existing update contract 100% intact. */
      const finalUpdate: any = { $set: { ...cleanPayload } };
      if (qtyLogs.length) {
        finalUpdate.$push = {
          qtyChangeLogs: { $each: qtyLogs },
        };
      }

      const updatedOrder = await base.update(id, finalUpdate, { session });
      return updatedOrder;
    });
  },

  async approve(
    orderId: string,
    role: ApprovalRole,
    userId: string,
    remarks?: string,
  ) {
    const flow: Record<
      "A.M" | "R.M" | "N.S.M",
      { current: OrderStatus; next: OrderStatus }
    > = {
      "A.M": { current: "PENDING_AM", next: "PENDING_RM" },
      "R.M": { current: "PENDING_RM", next: "PENDING_NSM" },
      "N.S.M": { current: "PENDING_NSM", next: "PENDING_FULFILLMENT" },
    };

    if (role === "DELIVERY" || role === "FULFILLMENT") {
      throw new Error("Use ship() for fulfillment and deliver() for delivery");
    }

    const step = flow[role as "A.M" | "R.M" | "N.S.M"];
    if (!step) throw new Error("Invalid approval role");

    const order = await SalesOrder.findOneAndUpdate(
      {
        _id: orderId,
        status: step.current,
        isActive: true,
      },
      {
        status: step.next,
        $push: {
          approvalLogs: {
            role,
            userId: new Types.ObjectId(userId),
            status: "APPROVED",
            remarks,
            actionDate: new Date(),
          },
        },
      },
      { new: true },
    ).populate(defaultPopulate as any);

    if (!order) {
      throw new Error("Order not found or approval sequence invalid");
    }

    return order;
  },

  async reject(
    orderId: string,
    role: ApprovalRole,
    userId: string,
    remarks?: string,
  ) {
    return base.withTransaction(async (session) => {
      const order = await SalesOrder.findById(orderId).session(session);
      if (!order) throw new Error("Order not found");

      ensureEditableOrderStatus(order.status as OrderStatus);

      if (!["A.M", "R.M", "N.S.M", "FULFILLMENT"].includes(role)) {
        throw new Error("Invalid rejection role");
      }

      await releaseAllReservations(order, session);

      if (
        order.paymentMethod === "CREDIT" &&
        order.status !== "REJECTED"
      ) {
        const dealer = await getDealerById(order.customerId, session);
        dealer.currentDue = Math.max(
          0,
          (dealer.currentDue || 0) - order.grandTotal,
        );
        await dealer.save({ session });
      }

      order.status = "REJECTED";
      order.approvalLogs.push({
        role,
        userId: new Types.ObjectId(userId),
        status: "REJECTED",
        remarks,
        actionDate: new Date(),
      });

      await order.save({ session });
      return order;
    });
  },

  async ship(orderId: string, warehouseUserId: string) {
    return base.withTransaction(async (session) => {
      const order = await SalesOrder.findById(orderId).session(session);
      if (!order) throw new Error("Order not found");

      if (order.status !== "PENDING_FULFILLMENT") {
        throw new Error("Order is not ready for fulfillment");
      }

      if (order.isInvoiced || order.invoiceId) {
        throw new Error("Invoice already created for this order");
      }

      const invoiceNo = order.orderNo.replace(/^SO/, "INV");

      const [invoice] = await SalesInvoice.create(
        [
          {
            invoiceNo,
            orderId: order._id,
            customerId: order.customerId,
            warehouseId: order.warehouseId,
            items: order.items,
            subTotal: order.subTotal,
            totalDiscount: order.totalDiscount,
            totalTax: order.totalTax,
            grandTotal: order.grandTotal,
            totalBonusQty: order.totalBonusQty,
            paidAmount: 0,
            balanceAmount: order.grandTotal,
            paymentStatus: "UNPAID",
            status: "ACTIVE",
            isVerified: false,
            createdBy: warehouseUserId,
          },
        ],
        { session },
      );

      const dealer = await getDealerById(order.customerId, session);

      const productDetails = await Promise.all(
        order.items.map(async (item: any) => {
          const prod = await Product.findById(item.productId)
            .select("name")
            .lean();
          return {
            name: prod?.name || "Unknown",
            qty: item.qty + (item.bonusQty || 0),
            unitPrice: item.unitPrice,
          };
        }),
      );
      const qrPayload = await buildQrPayload(invoice, order, dealer, productDetails);
      invoice.qrCode = qrPayload;
      await invoice.save({ session });

      order.status = "IN_SHIPPING";
      order.invoiceId = invoice._id;
      order.isInvoiced = true;

      order.approvalLogs.push({
        role: "FULFILLMENT",
        userId: new Types.ObjectId(warehouseUserId),
        status: "APPROVED",
        actionDate: new Date(),
        remarks: "Invoice created and ready for print",
      });

      await order.save({ session });

      const printPayload = await buildPrintableInvoiceData(
        order,
        invoice,
        dealer,
      );

      return {
        order,
        invoice,
        printPayload,
      };
    });
  },

  async deliver(
    orderId: string,
    deliveryUserId: string,
    uploadedDocumentFileId: string,
  ) {
    return base.withTransaction(async (session) => {
      const order = await SalesOrder.findById(orderId).session(session);
      if (!order) throw new Error("Order not found");

      if (!order.invoiceId) {
        throw new Error("Invoice not created yet");
      }

      if (order.status !== "IN_SHIPPING") {
        throw new Error("Order is not in shipping state");
      }

      if (isInvoiceCompletedStatus(order.status)) {
        throw new Error("Order already completed");
      }

      const invoice: any = await SalesInvoice.findById(order.invoiceId).session(
        session,
      );
      if (!invoice) throw new Error("Invoice not found");

      if (invoice.status !== "ACTIVE") {
        throw new Error("Invoice is not active");
      }

      const Dealer = SalesOrder.db.model("Dealer");
      const dealer = await Dealer.findById(order.customerId).session(session);
      if (!dealer) throw new Error("Dealer not found");

      const dealerSignatureId = dealer.attachments?.required?.signature;
      if (!dealerSignatureId) {
        throw new Error("Dealer signature template is missing");
      }

      const Media = SalesOrder.db.model("Media");
      const mediaDoc = await Media.findById(uploadedDocumentFileId).session(
        session,
      );
      if (!mediaDoc) throw new Error("Uploaded media not found");

      let uploadedBuffer = await readMediaBuffer(
        uploadedDocumentFileId,
        session,
      );
      uploadedBuffer = await normalizeToImageBuffer(
        uploadedBuffer,
        mediaDoc.mimeType,
      );

      /* ============================================================
        Step 1 — QR verification (ALWAYS mandatory — core integrity)
      ============================================================ */
      const extractedQr = await extractQrPayloadFromBuffer(uploadedBuffer);
      let extractedQrJson: {
        invoiceId: string;
        orderId: string;
        invoiceNo?: string;
        grandTotal?: number;
      };
      try {
        extractedQrJson = JSON.parse(extractedQr);
      } catch {
        throw new Error("Invalid QR payload in uploaded document");
      }

      if (
        String(extractedQrJson.invoiceId) !== String(invoice._id) ||
        String(extractedQrJson.orderId) !== String(order._id)
      ) {
        throw new Error("QR mismatch: invoice/order does not match");
      }

      /* ============================================================
        Step 2 — Signature verification
        - If template file exists on disk → verify (mismatch = fail)
        - If Media doc missing / file missing (ENOENT) → skip gracefully
          with a warning; delivery still completes.
      ============================================================ */
      let dealerSignatureBuffer: Buffer | null = null;
      let signatureTemplateMissing = false;

      try {
        const dealerSignaturePath = await getMediaFilePath(
          dealerSignatureId.toString(),
          session,
        );
        const dealerMedia = await Media.findById(dealerSignatureId).session(
          session,
        );

        if (!dealerMedia) {
          signatureTemplateMissing = true;
          console.warn(
            `[deliver] Dealer ${dealer._id} has a dangling signature Media ref (${dealerSignatureId}). Skipping signature check.`,
          );
        } else {
          try {
            // Explicit existence check so ENOENT is caught cleanly.
            await fs.access(dealerSignaturePath);
            dealerSignatureBuffer = await fs.readFile(dealerSignaturePath);
            dealerSignatureBuffer = await normalizeToImageBuffer(
              dealerSignatureBuffer,
              dealerMedia.mimeType,
            );
          } catch (err: any) {
            if (err?.code === "ENOENT") {
              signatureTemplateMissing = true;
              console.warn(
                `[deliver] Dealer signature FILE missing on disk for dealer ${dealer._id}. ` +
                  `Path: ${dealerSignaturePath}. Skipping signature check. ` +
                  `Re-upload the dealer signature to restore verification.`,
              );
            } else {
              throw err;
            }
          }
        }
      } catch (err: any) {
        if (err?.code === "ENOENT") {
          signatureTemplateMissing = true;
          console.warn(
            `[deliver] Could not resolve dealer signature for dealer ${dealer._id}. Skipping signature check.`,
          );
        } else {
          throw err;
        }
      }

      let signatureSimilarity: number | null = null;
      let signatureVerified = false;

      if (dealerSignatureBuffer && !signatureTemplateMissing) {
        const signatureCropBuffer = await normalizeSignatureBuffer(
          await extractSignatureCropBuffer(uploadedBuffer),
        );

        const normalizedDealerSignatureBuffer = await normalizeSignatureBuffer(
          dealerSignatureBuffer,
        );

        signatureSimilarity = await compareImageSimilarity(
          signatureCropBuffer,
          normalizedDealerSignatureBuffer,
        );

        console.log("Signature similarity:", signatureSimilarity);

        if (signatureSimilarity < SIGNATURE_SIMILARITY_THRESHOLD) {
          throw new Error("Dealer signature mismatch");
        }
        signatureVerified = true;
      }

      /* ============================================================
        3. Physical stock deduction + Stock Transactions + Voucher
      ============================================================ */
      const voucherLines: any[] = [];
      const revenueAccount = await getSalesRevenueAccount(
        dealer.name,
        dealer.phoneNumber,
        session,
      );
      const debitAccount =
        order.paymentMethod === "CREDIT"
          ? await getDealerARAccount(dealer.name, dealer.phoneNumber, session)
          : await getCashAccount(session);

      for (const item of order.items) {
        const totalQty = itemTotalQty(item); // physical qty leaving inventory
        const prodId = String(item.productId);
        const warehouseId = String(item.warehouseId);
        const product = await Product.findById(prodId).session(session).lean();
        if (!product) throw new Error(`Product ${prodId} not found`);

        const stock = await ProductStock.findOne({
          productId: prodId,
          warehouseId,
        }).session(session);
        if (!stock) throw new Error(`Stock not found for ${product.name}`);

        if ((stock.reservedForSales || 0) < totalQty) {
          throw new Error("Reserved stock is less than order quantity");
        }
        if ((stock.quantity || 0) < totalQty) {
          throw new Error("Insufficient physical stock");
        }

        stock.quantity -= totalQty;
        stock.reservedForSales = Math.max(
          0,
          (stock.reservedForSales || 0) - totalQty,
        );
        stock.lastUpdated = new Date();
        await stock.save({ session });

        const { totalCost } = await inventoryCostService.consume(
          "Product",
          prodId,
          warehouseId,
          totalQty,
          "FIFO",
          session,
        );
        const unitCost = totalCost / totalQty;

        // ✅ FIXED: pass { session } as an object so the write
        //           participates in this transaction.
        await stockTransactionService.create(
          {
            itemType: "Product",
            itemId: prodId,
            locationId: warehouseId,
            transactionType: "sale",
            quantity: -totalQty,
            unitCost,
            totalCost,
            transactionDate: now(),
            createdBy: deliveryUserId,
            remainingQuantity: 0,
          },
          { session },
        );

        const inventoryAccount = await getProductLocationAccount(
          prodId,
          warehouseId,
          session,
        );
        const cogsAccount = await getCOGSAccount(product.name, session);

        voucherLines.push({
          accountId: cogsAccount._id,
          debit: totalCost,
          credit: 0,
          narration: `COGS for ${product.name} - Qty ${totalQty}`,
        });
        voucherLines.push({
          accountId: inventoryAccount._id,
          debit: 0,
          credit: totalCost,
          narration: `Inventory reduction for sale of ${product.name}`,
        });
      }

      const totalSelling = order.grandTotal;
      voucherLines.push({
        accountId: debitAccount._id,
        debit: totalSelling,
        credit: 0,
        narration: `Sale to ${dealer.name} - Order ${order.orderNo}`,
      });
      voucherLines.push({
        accountId: revenueAccount._id,
        debit: 0,
        credit: totalSelling,
        narration: `Revenue for Order ${order.orderNo}`,
      });

      await voucherService.create({
        voucherNo: `SALE-${invoice.invoiceNo}-${Date.now()}`,
        date: now(),
        type: "Journal",
        transactionCategory: "Sales",
        narration: `Sales invoice ${invoice.invoiceNo} for dealer ${dealer.name}`,
        lines: voucherLines,
        status: "Approved",
        createdBy: deliveryUserId,
      });

      /* ============================================================
        4. Finalise invoice & order
      ============================================================ */
      invoice.signedInvoice = new Types.ObjectId(uploadedDocumentFileId);
      invoice.isVerified = true;
      invoice.updatedBy = new Types.ObjectId(deliveryUserId);
      await invoice.save({ session });

      order.status = "DELIVERED";
      order.deliveryManId = new Types.ObjectId(deliveryUserId);
      order.deliveryDate = new Date();

      // Link the signed invoice into the order's attachments list.
      if (!order.attachments) order.attachments = [];
      order.attachments.push({
        mediaId: new Types.ObjectId(uploadedDocumentFileId),
        category: "SIGNED_INVOICE",
        label: `Signed Invoice — ${invoice.invoiceNo}`,
        uploadedBy: new Types.ObjectId(deliveryUserId),
        uploadedAt: new Date(),
      } as any);

      const verificationRemarks = signatureVerified
        ? `Delivered after QR verification and signature similarity ${(
            (signatureSimilarity ?? 0) * 100
          ).toFixed(1)}%`
        : `Delivered after QR verification (dealer signature template unavailable — signature check skipped)`;

      order.approvalLogs.push({
        role: "DELIVERY",
        userId: new Types.ObjectId(deliveryUserId),
        status: "APPROVED",
        actionDate: new Date(),
        remarks: verificationRemarks,
      });

      await order.save({ session });

      return {
        order,
        invoice,
        verification: {
          qrMatched: true,
          signatureVerified,
          signatureSimilarity,
          signatureThreshold: SIGNATURE_SIMILARITY_THRESHOLD,
          signatureTemplateMissing,
          uploadedDocumentFileId,
        },
      };
    });
  },

  async cancel(orderId: string) {
    return base.withTransaction(async (session) => {
      const order = await SalesOrder.findById(orderId).session(session);
      if (!order) throw new Error("Order not found");

      if (order.status === "DELIVERED") {
        throw new Error("Cannot cancel delivered order");
      }

      if (
        order.status === "IN_SHIPPING" ||
        order.isInvoiced ||
        order.invoiceId
      ) {
        throw new Error("Cannot cancel an order after invoice creation");
      }

      await releaseAllReservations(order, session);

      if (
        order.paymentMethod === "CREDIT" &&
        order.status !== "CANCELLED"
      ) {
        const dealer = await getDealerById(order.customerId, session);
        dealer.currentDue = Math.max(
          0,
          (dealer.currentDue || 0) - order.grandTotal,
        );
        await dealer.save({ session });
      }

      order.status = "CANCELLED";
      await order.save({ session });

      return order;
    });
  },

  // Upload Delivery Chalan (DC) — optional
  async uploadDc(orderId: string, dcMediaId: string, userId: string) {
    return base.withTransaction(async (session) => {
      const order = await SalesOrder.findById(orderId).session(session);
      if (!order) throw new Error("Order not found");

      if (!["IN_SHIPPING", "DELIVERED"].includes(order.status)) {
        throw new Error("DC can only be uploaded after the order has been shipped");
      }

      const Media = SalesOrder.db.model("Media");
      const media = await Media.findById(dcMediaId).session(session);
      if (!media) throw new Error("Media file not found");

      order.dcMediaId = new Types.ObjectId(dcMediaId);
      order.dcUploadedBy = new Types.ObjectId(userId);
      order.dcUploadedAt = new Date();

      /* 🆕 also track in the attachments list (supports multiple DCs) */
      if (!order.attachments) order.attachments = [];
      order.attachments.push({
        mediaId: new Types.ObjectId(dcMediaId),
        category: "DELIVERY_CHALAN",
        label: "Delivery Chalan",
        uploadedBy: new Types.ObjectId(userId),
        uploadedAt: new Date(),
      } as any);

      await order.save({ session });
      return order;
    });
  },

  /* ============================================================
     🆕 ATTACHMENTS — generic add / remove
     Used for optional / multiple arbitrary files tied to the order.
  ============================================================ */
  async addAttachment(
    orderId: string,
    mediaId: string,
    userId: string,
    payload: {
      category?: "SIGNED_INVOICE" | "DELIVERY_CHALAN" | "OTHER";
      label?: string;
      notes?: string;
    } = {},
  ) {
    const order = await SalesOrder.findById(orderId);
    if (!order) throw new Error("Order not found");

    const Media = SalesOrder.db.model("Media");
    const media = await Media.findById(mediaId).lean();
    if (!media) throw new Error("Media file not found");

    if (!order.attachments) order.attachments = [];
    order.attachments.push({
      mediaId: new Types.ObjectId(mediaId),
      category: payload.category || "OTHER",
      label: payload.label,
      notes: payload.notes,
      uploadedBy: new Types.ObjectId(userId),
      uploadedAt: new Date(),
    } as any);

    await order.save();
    return base.getById(orderId);
  },

  async removeAttachment(
    orderId: string,
    attachmentId: string,
    _userId: string,
  ) {
    const order = await SalesOrder.findById(orderId);
    if (!order) throw new Error("Order not found");

    const att: any = order.attachments?.id(attachmentId);
    if (!att) throw new Error("Attachment not found on this order");

    if (att.category === "SIGNED_INVOICE") {
      throw new Error("Signed invoice attachment cannot be removed");
    }

    order.attachments.pull(attachmentId);
    await order.save();
    return base.getById(orderId);
  },

  findOne: base.findOne,
  model: base.model,
};
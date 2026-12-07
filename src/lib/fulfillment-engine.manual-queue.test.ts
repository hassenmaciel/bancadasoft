import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const db = vi.hoisted(() => ({
  order: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  orderEvent: { create: vi.fn() },
  siteSettings: { findUnique: vi.fn() },
  fulfillment: { upsert: vi.fn(), update: vi.fn(), create: vi.fn() },
  providerOrder: { upsert: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  provider: { findUnique: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
const adapterCreateOrder = vi.hoisted(() => vi.fn());
vi.mock("@/lib/providers/registry", () => ({
  resolveProviderAdapter: () => ({ createOrder: adapterCreateOrder }),
}));
const sendDeliveryEmail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notifications/delivery-email", () => ({ sendDeliveryEmail }));

import { attemptAutomaticGuestRecovery, executeFulfillment } from "./fulfillment-engine";
import { MANUAL_QUEUE_EVENT_NOTE } from "./manual-account-field";

type Overrides = {
  deliveryType?: string;
  providerProducts?: unknown[];
  variants?: number;
  itemProviderProduct?: unknown;
  fulfillment?: unknown;
  paymentStatus?: string;
  paymentProvider?: string;
  status?: string;
};

const manualOrder = (o: Overrides = {}) => ({
  id: "order-manual-1",
  status: o.status ?? "PAID",
  payment: { status: o.paymentStatus ?? "PAID", provider: o.paymentProvider ?? "asaas" },
  fulfillment: o.fulfillment ?? null,
  items: [
    {
      unitPriceCents: 700,
      quantity: 5,
      providerFields: { username: "cliente01" },
      providerProductId: o.itemProviderProduct ? "pp-1" : null,
      productVariantId: null,
      providerProduct: o.itemProviderProduct ?? null,
      product: {
        deliveryType: o.deliveryType ?? "MANUAL",
        providerProducts: o.providerProducts ?? [],
        _count: { variants: o.variants ?? 0 },
      },
    },
  ],
});

const inactiveLink = {
  id: "pp-inactive",
  providerId: "prov-heart",
  active: false,
  mode: "REAL",
  technicalEligibility: "READY",
  provider: { id: "prov-heart", code: "heartunlocks", active: true, integrationStatus: "CONNECTED" },
};

describe("executeFulfillment — fila de entrega manual", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.siteSettings.findUnique.mockResolvedValue({ providerMode: "REAL" });
    db.$transaction.mockImplementation(async (arg) => (Array.isArray(arg) ? Promise.all(arg) : arg(db)));
    db.fulfillment.create.mockResolvedValue({ id: "f-manual" });
    db.fulfillment.upsert.mockResolvedValue({ id: "f-1" });
    db.order.updateMany.mockResolvedValue({ count: 1 });
    db.order.update.mockResolvedValue({});
    db.orderEvent.create.mockResolvedValue({});
  });

  it("manual pago vira PROCESSING + entrega QUEUED 'manual' + evento, sem FAILED, sem fornecedor e sem e-mail", async () => {
    db.order.findUnique.mockResolvedValue(manualOrder());
    await expect(executeFulfillment("order-manual-1")).resolves.toEqual({ status: "MANUAL_PENDING" });
    expect(db.fulfillment.create).toHaveBeenCalledWith({
      data: { orderId: "order-manual-1", provider: "manual", status: "QUEUED" },
    });
    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: "order-manual-1", status: "PAID" },
      data: { status: "PROCESSING" },
    });
    expect(db.orderEvent.create).toHaveBeenCalledWith({
      data: { orderId: "order-manual-1", status: "PROCESSING", note: MANUAL_QUEUE_EVENT_NOTE },
    });
    expect(JSON.stringify(db.order.update.mock.calls)).not.toContain("FAILED");
    expect(db.fulfillment.upsert).not.toHaveBeenCalled();
    expect(db.providerOrder.upsert).not.toHaveBeenCalled();
    expect(adapterCreateOrder).not.toHaveBeenCalled();
    expect(sendDeliveryEmail).not.toHaveBeenCalled();
  });

  it("ON_REQUEST sem fornecedor segue a mesma fila", async () => {
    db.order.findUnique.mockResolvedValue(manualOrder({ deliveryType: "ON_REQUEST" }));
    await expect(executeFulfillment("order-manual-1")).resolves.toEqual({ status: "MANUAL_PENDING" });
    expect(db.fulfillment.create).toHaveBeenCalledTimes(1);
  });

  it("pagamento por saldo segue o mesmo caminho", async () => {
    db.order.findUnique.mockResolvedValue(manualOrder({ paymentProvider: "balance" }));
    await expect(executeFulfillment("order-manual-1")).resolves.toEqual({ status: "MANUAL_PENDING" });
    expect(db.fulfillment.create).toHaveBeenCalledTimes(1);
    expect(db.order.updateMany).toHaveBeenCalledTimes(1);
  });

  it("segunda chamada (entrega manual já criada) não escreve nada", async () => {
    db.order.findUnique.mockResolvedValue(
      manualOrder({ status: "PROCESSING", fulfillment: { provider: "manual", status: "QUEUED", delivery: null, providerOrders: [] } }),
    );
    await expect(executeFulfillment("order-manual-1")).resolves.toEqual({ status: "MANUAL_PENDING" });
    await expect(executeFulfillment("order-manual-1", { retry: true })).resolves.toEqual({ status: "MANUAL_PENDING" });
    expect(db.fulfillment.create).not.toHaveBeenCalled();
    expect(db.order.updateMany).not.toHaveBeenCalled();
    expect(db.orderEvent.create).not.toHaveBeenCalled();
  });

  it("criação concorrente (P2002 no orderId) não falha e não marca FAILED", async () => {
    db.order.findUnique.mockResolvedValue(manualOrder());
    db.fulfillment.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" }),
    );
    await expect(executeFulfillment("order-manual-1")).resolves.toEqual({ status: "MANUAL_PENDING" });
    expect(db.order.update).not.toHaveBeenCalled();
  });

  it("pagamento não confirmado não entra na fila", async () => {
    db.order.findUnique.mockResolvedValue(manualOrder({ paymentStatus: "PENDING", status: "PENDING_PAYMENT" }));
    await expect(executeFulfillment("order-manual-1")).rejects.toMatchObject({ code: "PAYMENT_NOT_PAID" });
    expect(db.fulfillment.create).not.toHaveBeenCalled();
  });
});

describe("executeFulfillment — não-regressão: produtos fora da regra seguem o caminho atual", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.siteSettings.findUnique.mockResolvedValue({ providerMode: "REAL" });
    db.$transaction.mockImplementation(async (arg) => (Array.isArray(arg) ? Promise.all(arg) : arg(db)));
    db.fulfillment.upsert.mockResolvedValue({ id: "f-1" });
    db.order.update.mockResolvedValue({});
  });

  const expectLegacyFailure = async () => {
    await expect(executeFulfillment("order-manual-1")).rejects.toMatchObject({ code: "PROVIDER_PRODUCT_NOT_FOUND" });
    expect(db.fulfillment.create).not.toHaveBeenCalled();
    expect(db.fulfillment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ status: "FAILED" }) }),
    );
    expect(db.order.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }),
    );
  };

  it("AUTOMATIC sem vínculo: PROVIDER_PRODUCT_NOT_FOUND e FAILED, como hoje", async () => {
    db.order.findUnique.mockResolvedValue(manualOrder({ deliveryType: "AUTOMATIC" }));
    await expectLegacyFailure();
  });

  it("MANUAL com vínculo INATIVO: caminho atual (FAILED), nunca a fila manual", async () => {
    db.order.findUnique.mockResolvedValue(manualOrder({ providerProducts: [inactiveLink] }));
    await expectLegacyFailure();
  });

  it("MANUAL com variante: caminho atual", async () => {
    db.order.findUnique.mockResolvedValue(manualOrder({ variants: 1 }));
    await expectLegacyFailure();
  });

  it("MANUAL sem a contagem de variantes (dado incompleto): caminho atual", async () => {
    const order = manualOrder();
    (order.items[0].product as { _count?: unknown })._count = undefined;
    db.order.findUnique.mockResolvedValue(order);
    await expectLegacyFailure();
  });

  it("FAILED legado de entrega não manual: caminho atual, sem nova fila", async () => {
    db.order.findUnique.mockResolvedValue(
      manualOrder({ status: "FAILED", fulfillment: { provider: "unknown", status: "FAILED", delivery: null, providerOrders: [] } }),
    );
    await expect(executeFulfillment("order-manual-1")).rejects.toMatchObject({ code: "PROVIDER_PRODUCT_NOT_FOUND" });
    expect(db.fulfillment.create).not.toHaveBeenCalled();
  });

  it("AUTOMATIC com vínculo: segue para o fornecedor (reserva do slot), nunca a fila manual", async () => {
    const link = { ...inactiveLink, id: "pp-1", active: true, providerCostCents: null, currency: "BRL" };
    db.order.findUnique.mockResolvedValue(
      manualOrder({ deliveryType: "AUTOMATIC", providerProducts: [link], itemProviderProduct: link }),
    );
    db.providerOrder.upsert.mockResolvedValue({ id: "po-1" });
    db.providerOrder.updateMany.mockResolvedValue({ count: 0 });
    await expect(executeFulfillment("order-manual-1")).rejects.toMatchObject({
      code: "CONCURRENT_OR_INVALID_EXECUTION",
    });
    expect(db.fulfillment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ provider: "heartunlocks", status: "QUEUED" }) }),
    );
    expect(db.fulfillment.create).not.toHaveBeenCalled();
    expect(db.order.updateMany).not.toHaveBeenCalled();
  });
});

describe("attemptAutomaticGuestRecovery — fila manual", () => {
  beforeEach(() => vi.clearAllMocks());

  it("entrega manual pendente: nada a recuperar, nenhuma execução", async () => {
    db.order.findUnique.mockResolvedValue({
      status: "PROCESSING",
      payment: { status: "PAID" },
      fulfillment: { status: "QUEUED", provider: "manual", delivery: null, updatedAt: new Date(0), providerOrders: [] },
    });
    await expect(attemptAutomaticGuestRecovery("order-manual-1")).resolves.toBe(false);
    expect(db.order.findUnique).toHaveBeenCalledTimes(1);
  });
});

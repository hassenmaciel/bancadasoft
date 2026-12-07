import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const external = vi.hoisted(() => ({
  resolveProviderAdapter: vi.fn(),
  sendDeliveryEmail: vi.fn(),
  resendDeliveryEmail: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/providers/registry", () => ({
  resolveProviderAdapter: external.resolveProviderAdapter,
}));
vi.mock("@/lib/notifications/delivery-email", () => ({
  sendDeliveryEmail: external.sendDeliveryEmail,
  resendDeliveryEmail: external.resendDeliveryEmail,
}));

import { ManualDeliveryError, registerManualDelivery } from "./admin-manual-delivery";
import { MANUAL_DELIVERY_PAYLOAD } from "./manual-delivery-rules";
import { customerDelivery } from "./customer-delivery";
import { customerVisibleEvents } from "./dto";

type FakeOrder = {
  status: string;
  payment: { status: string } | null;
  fulfillment: { id: string; status: string; delivery: unknown; provider?: string } | null;
  providerOrders: FakeProviderOrder[];
};
// Mesmo formato do select de registerManualDelivery.
type FakeProviderOrder = {
  id: string;
  status: string;
  lastError: string | null;
  externalOrderId: string | null;
  provider: { code: string };
  _count: { callbackEvents: number };
};
type FakeState = {
  order: FakeOrder | null;
  events: Array<{ orderId: string; status: string; note: string }>;
  audits: Array<Record<string, unknown>>;
};

const REASON = "Acesso comprado no painel do fornecedor e entregue pelo WhatsApp.";
const input = { orderId: "order-1", adminId: "admin-1", reason: REASON };

const po = (status: string, extra: Partial<FakeProviderOrder> = {}): FakeProviderOrder => ({
  id: "po-1",
  status,
  lastError: null,
  externalOrderId: null,
  provider: { code: "heartunlocks" },
  _count: { callbackEvents: 0 },
  ...extra,
});

// Pedido de referência (#N1G9W9IQ): Order/Fulfillment/ProviderOrder FAILED,
// pagamento PAID, sem Delivery.
const rejectedOrder = (): FakeOrder => ({
  status: "FAILED",
  payment: { status: "PAID" },
  fulfillment: { id: "ful-1", status: "FAILED", delivery: null },
  providerOrders: [po("FAILED")],
});

// Pedido #9KJH34LN: envio ao fornecedor incerto (gateway 502), sem
// externalOrderId e sem callback — Order/Fulfillment/ProviderOrder PROCESSING.
const uncertainOrder = (): FakeOrder => ({
  status: "PROCESSING",
  payment: { status: "PAID" },
  fulfillment: { id: "ful-1", status: "PROCESSING", delivery: null },
  providerOrders: [po("PROCESSING", { lastError: "PROVIDER_RESULT_UNCERTAIN" })],
});

// Banco em memória com a semântica que importa aqui: findUnique devolve uma
// CÓPIA (snapshot do momento da leitura) e updateMany só altera quando o
// where ainda bate com o estado ATUAL — igual ao claim condicional do Postgres.
function fakeDb(order: FakeOrder | null) {
  const state: FakeState = { order, events: [], audits: [] };
  const tx = {
    order: {
      findUnique: vi.fn(async () =>
        state.order ? structuredClone(state.order) : null,
      ),
      updateMany: vi.fn(async ({ where, data }: { where: { status: string }; data: { status: string } }) => {
        if (!state.order || state.order.status !== where.status) return { count: 0 };
        state.order.status = data.status;
        return { count: 1 };
      }),
    },
    fulfillment: {
      updateMany: vi.fn(
        async ({ where, data }: { where: { id: string; status: string }; data: { status: string; delivery: unknown } }) => {
          const current = state.order?.fulfillment;
          if (!current || current.id !== where.id || current.status !== where.status || current.delivery != null)
            return { count: 0 };
          current.status = data.status;
          current.delivery = data.delivery;
          return { count: 1 };
        },
      ),
      create: vi.fn(async ({ data }: { data: { status: string; delivery: unknown; provider: string } }) => {
        state.order!.fulfillment = { id: "ful-new", ...data };
        return state.order!.fulfillment;
      }),
    },
    providerOrder: {
      update: vi.fn(),
      updateMany: vi.fn(
        async ({ where, data }: { where: { id: string; status: string }; data: { status: string; lastError: null } }) => {
          const current = state.order?.providerOrders.find((item) => item.id === where.id);
          if (!current || current.status !== where.status) return { count: 0 };
          current.status = data.status;
          current.lastError = data.lastError;
          return { count: 1 };
        },
      ),
      upsert: vi.fn(),
      create: vi.fn(),
    },
    orderEvent: {
      createMany: vi.fn(async ({ data }: { data: FakeState["events"] }) => {
        state.events.push(...data);
        return { count: data.length };
      }),
    },
    auditLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.audits.push(data);
        return data;
      }),
    },
  };
  const client = {
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  return {
    state,
    tx,
    client: client as unknown as NonNullable<Parameters<typeof registerManualDelivery>[1]>,
  };
}

const fetchSpy = vi.fn();
beforeEach(() => {
  external.resolveProviderAdapter.mockReset();
  external.sendDeliveryEmail.mockReset();
  external.resendDeliveryEmail.mockReset();
  fetchSpy.mockReset();
  vi.stubGlobal("fetch", fetchSpy);
});
afterEach(() => vi.unstubAllGlobals());

async function expectCode(promise: Promise<unknown>, code: string) {
  const error = await promise.catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(ManualDeliveryError);
  expect((error as ManualDeliveryError).code).toBe(code);
}

function expectNothingWritten(db: ReturnType<typeof fakeDb>) {
  expect(db.tx.order.updateMany).not.toHaveBeenCalled();
  expect(db.tx.fulfillment.updateMany).not.toHaveBeenCalled();
  expect(db.tx.fulfillment.create).not.toHaveBeenCalled();
  expect(db.state.events).toEqual([]);
  expect(db.state.audits).toEqual([]);
}

describe("registerManualDelivery — sucesso no pedido de referência (rejeitado pelo fornecedor)", () => {
  it("Order → DELIVERED, Fulfillment → FULFILLED com a Delivery TEXT fixa, eventos e auditoria na mesma transação", async () => {
    const db = fakeDb(rejectedOrder());
    await expect(registerManualDelivery(input, db.client)).resolves.toEqual({ status: "DELIVERED" });

    expect(db.client.$transaction).toHaveBeenCalledTimes(1);
    expect(db.state.order?.status).toBe("DELIVERED");
    expect(db.state.order?.fulfillment?.status).toBe("FULFILLED");
    expect(db.state.order?.fulfillment?.delivery).toEqual(MANUAL_DELIVERY_PAYLOAD);
    expect(db.tx.order.updateMany).toHaveBeenCalledWith({
      where: { id: "order-1", status: "FAILED" },
      data: { status: "DELIVERED" },
    });
    expect(db.tx.fulfillment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "ful-1", status: "FAILED", delivery: { equals: Prisma.DbNull } },
      }),
    );
    expect(db.state.audits).toEqual([
      {
        actorUserId: "admin-1",
        action: "ORDER_MANUAL_DELIVERY",
        entityType: "Order",
        entityId: "order-1",
        metadata: { orderId: "order-1", reason: REASON },
      },
    ]);
  });

  it("não altera o ProviderOrder, não chama fornecedor e não envia e-mail", async () => {
    const db = fakeDb(rejectedOrder());
    await registerManualDelivery(input, db.client);
    expect(db.state.order?.providerOrders).toEqual([po("FAILED")]);
    for (const fn of Object.values(db.tx.providerOrder)) expect(fn).not.toHaveBeenCalled();
    expect(external.resolveProviderAdapter).not.toHaveBeenCalled();
    expect(external.sendDeliveryEmail).not.toHaveBeenCalled();
    expect(external.resendDeliveryEmail).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("a Delivery não contém credencial e é aceita por customerDelivery como TEXT", async () => {
    const db = fakeDb(rejectedOrder());
    await registerManualDelivery(input, db.client);
    const delivery = db.state.order?.fulfillment?.delivery as Record<string, unknown>;
    expect(Object.keys(delivery).sort()).toEqual(["deliveryType", "instructions", "title"]);
    for (const key of ["username", "password", "credential", "deliveryFields", "login", "senha"])
      expect(delivery).not.toHaveProperty(key);
    expect(JSON.stringify(delivery)).not.toContain(REASON);
    expect(customerDelivery(delivery)).toEqual({
      deliveryType: "TEXT",
      title: "Entrega manual",
      instructions: "Seu acesso foi entregue pelo suporte da BancadaSoft.",
    });
  });

  it("evento interno guarda o motivo (UTF-8) e fica escondido do cliente; o evento público não expõe o motivo", async () => {
    const db = fakeDb(rejectedOrder());
    await registerManualDelivery(input, db.client);
    expect(db.state.events).toEqual([
      { orderId: "order-1", status: "DELIVERED", note: "Entrega registrada pelo suporte." },
      {
        orderId: "order-1",
        status: "DELIVERED",
        note: `REVISÃO MANUAL: entrega manual registrada pelo Admin. Motivo: ${REASON}`,
      },
    ]);
    const visible = customerVisibleEvents(
      db.state.events.map((event) => ({ ...event, createdAt: new Date() })),
    );
    expect(visible.map((event) => event.note)).toEqual(["Entrega registrada pelo suporte."]);
  });

  it("pago sem Fulfillment: cria o Fulfillment FULFILLED (provider manual) com a mesma Delivery", async () => {
    const db = fakeDb({ status: "FAILED", payment: { status: "PAID" }, fulfillment: null, providerOrders: [] });
    await registerManualDelivery(input, db.client);
    expect(db.tx.fulfillment.create).toHaveBeenCalledWith({
      data: { orderId: "order-1", provider: "manual", status: "FULFILLED", delivery: MANUAL_DELIVERY_PAYLOAD },
    });
    expect(db.state.order?.status).toBe("DELIVERED");
  });

  it("ProviderOrder QUEUED (nunca enviado) não bloqueia", async () => {
    const db = fakeDb({ ...rejectedOrder(), status: "PAID", providerOrders: [po("QUEUED")] });
    await expect(registerManualDelivery(input, db.client)).resolves.toEqual({ status: "DELIVERED" });
  });

  it("PROCESSING incerto (UNCERTAIN, sem externalOrderId): entrega registrada e ProviderOrder vira COMPLETED, sem fornecedor/e-mail", async () => {
    const db = fakeDb(uncertainOrder());
    await expect(registerManualDelivery(input, db.client)).resolves.toEqual({ status: "DELIVERED" });
    expect(db.state.order?.status).toBe("DELIVERED");
    expect(db.state.order?.fulfillment).toMatchObject({ status: "FULFILLED", delivery: MANUAL_DELIVERY_PAYLOAD });
    expect(db.state.order?.providerOrders).toEqual([po("COMPLETED", { lastError: null })]);
    expect(db.tx.providerOrder.updateMany).toHaveBeenCalledWith({
      where: { id: "po-1", status: "PROCESSING" },
      data: { status: "COMPLETED", lastError: null },
    });
    for (const fn of [db.tx.providerOrder.update, db.tx.providerOrder.upsert, db.tx.providerOrder.create])
      expect(fn).not.toHaveBeenCalled();
    expect(external.resolveProviderAdapter).not.toHaveBeenCalled();
    expect(external.sendDeliveryEmail).not.toHaveBeenCalled();
    expect(external.resendDeliveryEmail).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("PROCESSING incerto: auditoria registra o fornecedor em PROCESSING sem externalOrderId", async () => {
    const db = fakeDb(uncertainOrder());
    await registerManualDelivery(input, db.client);
    expect(db.state.audits).toEqual([
      expect.objectContaining({
        action: "ORDER_MANUAL_DELIVERY",
        metadata: {
          orderId: "order-1",
          reason: REASON,
          providerProcessing: {
            note: "entrega manual com fornecedor em PROCESSING",
            providerOrders: [{ providerCode: "heartunlocks", externalOrderId: null }],
          },
          providerFinalized: {
            note: "finalizado pela entrega manual pelo admin, após conferência prévia no painel do fornecedor; conclusão do fornecedor não verificada automaticamente pelo sistema",
            providerOrders: [
              { providerCode: "heartunlocks", externalOrderId: null, lastErrorAntes: "PROVIDER_RESULT_UNCERTAIN", statusAntes: "PROCESSING", statusDepois: "COMPLETED" },
            ],
          },
        },
      }),
    ]);
  });

  it("HeartUnlocks aceito (202) aguardando callback: ProviderOrder com externalOrderId vira COMPLETED e auditoria registra a finalização", async () => {
    const db = fakeDb({ ...uncertainOrder(), providerOrders: [po("PROCESSING", { externalOrderId: "I26101901" })] });
    await expect(registerManualDelivery(input, db.client)).resolves.toEqual({ status: "DELIVERED" });
    expect(db.state.order?.status).toBe("DELIVERED");
    expect(db.state.order?.fulfillment).toMatchObject({ status: "FULFILLED", delivery: MANUAL_DELIVERY_PAYLOAD });
    expect(db.state.order?.providerOrders).toEqual([po("COMPLETED", { externalOrderId: "I26101901" })]);
    expect(external.sendDeliveryEmail).not.toHaveBeenCalled();
    expect(db.state.audits).toEqual([
      {
        actorUserId: "admin-1",
        action: "ORDER_MANUAL_DELIVERY",
        entityType: "Order",
        entityId: "order-1",
        metadata: {
          orderId: "order-1",
          reason: REASON,
          providerProcessing: {
            note: "entrega manual com fornecedor em PROCESSING",
            providerOrders: [{ providerCode: "heartunlocks", externalOrderId: "I26101901" }],
          },
          providerFinalized: {
            note: "finalizado pela entrega manual pelo admin, após conferência prévia no painel do fornecedor; conclusão do fornecedor não verificada automaticamente pelo sistema",
            providerOrders: [
              { providerCode: "heartunlocks", externalOrderId: "I26101901", lastErrorAntes: null, statusAntes: "PROCESSING", statusDepois: "COMPLETED" },
            ],
          },
        },
      },
    ]);
    expect(JSON.stringify(db.state.audits)).not.toMatch(/replay|password|credential|username/i);
  });

  it("ProviderOrder FAILED (histórico do fornecedor) nunca é finalizado pela entrega manual", async () => {
    const db = fakeDb(rejectedOrder());
    await registerManualDelivery(input, db.client);
    expect(db.state.order?.providerOrders).toEqual([po("FAILED")]);
    expect(db.tx.providerOrder.updateMany).not.toHaveBeenCalled();
    expect(db.state.audits[0].metadata).toEqual({ orderId: "order-1", reason: REASON });
  });

  it("AdClean em PROCESSING nunca vira COMPLETED: entrega manual recusada e ProviderOrder intacto", async () => {
    const adclean = po("PROCESSING", { externalOrderId: "bancadasoft:order-1", provider: { code: "adclean" } });
    const db = fakeDb({ ...uncertainOrder(), providerOrders: [adclean] });
    await expectCode(registerManualDelivery(input, db.client), "PROVIDER_ORDER_PROCESSING");
    expect(db.state.order?.providerOrders).toEqual([adclean]);
    expect(db.tx.providerOrder.updateMany).not.toHaveBeenCalled();
    expectNothingWritten(db);
  });

  it("callback concluiu o ProviderOrder entre a leitura e o claim → CONCURRENT_MANUAL_DELIVERY, sem eventos nem auditoria", async () => {
    const db = fakeDb(uncertainOrder());
    db.tx.order.findUnique.mockImplementationOnce(async () => {
      const snapshot = structuredClone(db.state.order);
      db.state.order!.providerOrders[0].status = "COMPLETED";
      return snapshot;
    });
    await expectCode(registerManualDelivery(input, db.client), "CONCURRENT_MANUAL_DELIVERY");
    // Em produção o $transaction desfaz Order/Fulfillment; aqui conferimos que
    // o claim do ProviderOrder falhou e nada depois dele foi gravado.
    expect(db.state.order?.providerOrders[0].status).toBe("COMPLETED");
    expect(db.state.events).toEqual([]);
    expect(db.state.audits).toEqual([]);
  });
});

describe("registerManualDelivery — cada pré-condição recusa sem gravar nada", () => {
  const cases: Array<[string, FakeOrder]> = [
    ["PAYMENT_NOT_PAID", { ...rejectedOrder(), payment: { status: "PENDING" } }],
    ["PAYMENT_NOT_PAID", { ...rejectedOrder(), payment: null }],
    ["ORDER_ALREADY_DELIVERED", { ...rejectedOrder(), status: "DELIVERED" }],
    ["ORDER_CANCELLED", { ...rejectedOrder(), status: "CANCELLED" }],
    ["PROVIDER_ORDER_PROCESSING", { ...rejectedOrder(), status: "PROCESSING", providerOrders: [po("PROCESSING")] }],
    ["PROVIDER_ORDER_COMPLETED", { ...rejectedOrder(), providerOrders: [po("COMPLETED")] }],
    [
      "PROVIDER_ORDER_PROCESSING",
      { ...uncertainOrder(), providerOrders: [po("PROCESSING", { externalOrderId: "ext-1", provider: { code: "adclean" } })] },
    ],
    [
      "PROVIDER_ORDER_PROCESSING",
      { ...uncertainOrder(), providerOrders: [po("PROCESSING", { externalOrderId: "ext-1", _count: { callbackEvents: 1 } })] },
    ],
    [
      "ORDER_ALREADY_DELIVERED",
      { ...uncertainOrder(), status: "DELIVERED", providerOrders: [po("PROCESSING", { externalOrderId: "ext-1" })] },
    ],
    [
      "PROVIDER_ORDER_PROCESSING",
      { ...uncertainOrder(), providerOrders: [po("PROCESSING", { lastError: "PROVIDER_RESULT_UNCERTAIN", _count: { callbackEvents: 1 } })] },
    ],
    [
      "DELIVERY_ALREADY_EXISTS",
      { ...rejectedOrder(), fulfillment: { id: "ful-1", status: "FAILED", delivery: { deliveryType: "TEXT", instructions: "x" } } },
    ],
  ];
  it.each(cases)("%s", async (code, order) => {
    const db = fakeDb(order);
    await expectCode(registerManualDelivery(input, db.client), code);
    expectNothingWritten(db);
  });

  it("ORDER_NOT_FOUND", async () => {
    const db = fakeDb(null);
    await expectCode(registerManualDelivery(input, db.client), "ORDER_NOT_FOUND");
    expectNothingWritten(db);
  });
});

describe("registerManualDelivery — concorrência", () => {
  it("duas chamadas simultâneas geram no máximo uma entrega", async () => {
    const db = fakeDb(rejectedOrder());
    const results = await Promise.allSettled([
      registerManualDelivery(input, db.client),
      registerManualDelivery({ ...input, adminId: "admin-2" }, db.client),
    ]);
    // As duas leram o mesmo snapshot (FAILED) antes de qualquer escrita.
    expect(db.tx.order.findUnique).toHaveBeenCalledTimes(2);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((result) => result.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: "CONCURRENT_MANUAL_DELIVERY",
    });
    expect(db.tx.fulfillment.updateMany).toHaveBeenCalledTimes(1);
    expect(db.state.events).toHaveLength(2);
    expect(db.state.audits).toHaveLength(1);
  });

  it("Fulfillment mudou depois da leitura (claim do Fulfillment falha) → CONCURRENT_MANUAL_DELIVERY", async () => {
    const db = fakeDb(rejectedOrder());
    db.tx.fulfillment.updateMany.mockResolvedValueOnce({ count: 0 });
    await expectCode(registerManualDelivery(input, db.client), "CONCURRENT_MANUAL_DELIVERY");
    expect(db.state.events).toEqual([]);
    expect(db.state.audits).toEqual([]);
  });

  it("Fulfillment criado em paralelo (P2002 em orderId) → CONCURRENT_MANUAL_DELIVERY", async () => {
    const db = fakeDb({ status: "FAILED", payment: { status: "PAID" }, fulfillment: null, providerOrders: [] });
    db.tx.fulfillment.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
        meta: { target: ["orderId"] },
      }),
    );
    await expectCode(registerManualDelivery(input, db.client), "CONCURRENT_MANUAL_DELIVERY");
  });
});

describe("registerManualDelivery — pedido na fila de entrega manual (produto manual sem fornecedor)", () => {
  it("PROCESSING + entrega QUEUED 'manual' → DELIVERED + FULFILLED com a Delivery fixa", async () => {
    const db = fakeDb({
      status: "PROCESSING",
      payment: { status: "PAID" },
      fulfillment: { id: "ful-m", status: "QUEUED", delivery: null, provider: "manual" },
      providerOrders: [],
    });
    await expect(registerManualDelivery(input, db.client)).resolves.toEqual({ status: "DELIVERED" });
    expect(db.state.order?.status).toBe("DELIVERED");
    expect(db.state.order?.fulfillment).toMatchObject({ status: "FULFILLED", delivery: MANUAL_DELIVERY_PAYLOAD, provider: "manual" });
    expect(db.tx.order.updateMany).toHaveBeenCalledWith({ where: { id: "order-1", status: "PROCESSING" }, data: { status: "DELIVERED" } });
    expect(db.tx.fulfillment.create).not.toHaveBeenCalled();
    expect(external.sendDeliveryEmail).not.toHaveBeenCalled();
  });
});

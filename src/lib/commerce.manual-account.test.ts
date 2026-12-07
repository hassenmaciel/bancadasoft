import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeLedgerDb } from "./testing/fake-ledger-db";

const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  order: { findUnique: vi.fn(), create: vi.fn() },
  product: { findFirst: vi.fn() },
  siteSettings: { findUnique: vi.fn() },
  user: { findFirst: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
  accountBalance: { findUnique: vi.fn() },
  payment: { create: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
const executeFulfillment = vi.hoisted(() => vi.fn());
vi.mock("@/lib/fulfillment-engine", () => ({ executeFulfillment, safeErrorInfo: () => ({}) }));
vi.mock("@/lib/guest-delivery", () => ({
  createDeliveryAccess: () => ({ token: "t", tokenHash: "h", encryptedToken: "e", expiresAt: new Date() }),
}));
const createPixPayment = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payments/registry", () => ({
  configuredPaymentProviderCode: () => "mock",
  getPaymentProvider: (code: string) => (code === "mock" ? { code: "mock", createPixPayment } : undefined),
}));

import { createOrder } from "./commerce";
import { handleCheckoutRequest } from "./checkout-route";
import { checkoutErrorMessage } from "./checkout-response";
import { ManualAccountFieldError } from "./manual-account-field";

const LABEL = "Usuário da conta no FRP Unlock Tool";
const product = (overrides: Record<string, unknown> = {}) => ({
  id: "frp",
  type: "CREDIT",
  deliveryType: "MANUAL",
  priceCents: 700,
  normalPriceCents: 700,
  premiumPriceCents: 700,
  premiumPlusPriceCents: 650,
  priceVisibility: "LOGIN_REQUIRED",
  minQuantity: 5,
  maxQuantity: 100,
  accountFieldLabel: LABEL,
  providerProducts: [],
  variants: [],
  ...overrides,
});
const account = {
  id: "u1", name: "Cliente", email: "c@example.test", customerTier: "NORMAL",
  cpfCnpj: "52998224725", whatsapp: "5511987654321", asaasCustomerId: null, active: true,
};
const input = (providerFields: Record<string, string>, extra: Record<string, unknown> = {}) => ({
  productId: "frp",
  deliveryAccessToken: "token-with-enough-characters-000000",
  paymentMethod: "balance",
  quantity: 5,
  providerFields,
  ...extra,
});
const createdItem = () =>
  (db.order.create.mock.calls[0][0] as { data: { items: { create: Record<string, unknown> }; totalCents: number } }).data;

describe("createOrder — campo de conta do produto manual", () => {
  let ledger: ReturnType<typeof createFakeLedgerDb>;

  beforeEach(() => {
    for (const model of Object.values(db))
      if (typeof model === "function") (model as ReturnType<typeof vi.fn>).mockReset();
      else for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
    executeFulfillment.mockReset();
    ledger = createFakeLedgerDb({ balances: [{ id: "b1", userId: "u1", balanceCents: 10000, enabled: true }] });
    db.order.findUnique.mockResolvedValueOnce(null).mockResolvedValue({ id: "o1", status: "PAID" });
    db.product.findFirst.mockResolvedValue(product());
    db.siteSettings.findUnique.mockResolvedValue({ providerMode: "REAL" });
    db.user.findFirst.mockResolvedValue(account);
    db.user.findUnique.mockResolvedValue({ canUseBalanceAsPayment: true, customerTier: "NORMAL", accountBalance: { enabled: true, balanceCents: 10000 } });
    db.order.create.mockImplementation(async ({ data }: { data: { publicToken: string } }) => ({ id: "o1", publicToken: data.publicToken }));
    db.$transaction.mockImplementation((fn: (tx: unknown) => Promise<unknown>) =>
      ledger.$transaction(() => fn({ ...ledger, order: { create: db.order.create } })),
    );
  });

  it("salva providerFields = { username } aparado; quantidade, preço e total inalterados", async () => {
    await createOrder(input({ username: "  cliente01  " }), "u1");
    const data = createdItem();
    expect(data.items.create).toMatchObject({ providerFields: { username: "cliente01" }, quantity: 5, unitPriceCents: 700 });
    expect(data.totalCents).toBe(3500);
    expect(executeFulfillment).toHaveBeenCalledExactlyOnceWith("o1");
  });

  it("ignora chaves extras enviadas pelo navegador", async () => {
    await createOrder(input({ username: "cliente01", outra: "x" }), "u1");
    expect(createdItem().items.create).toMatchObject({ providerFields: { username: "cliente01" } });
  });

  it("vazio ou inválido: INVALID_ACCOUNT_FIELD antes de qualquer escrita ou débito", async () => {
    // Nenhum pedido anterior com este token em nenhuma das tentativas.
    db.order.findUnique.mockReset().mockResolvedValue(null);
    for (const value of ["", "  ", "ab", "a\nb c", "x".repeat(81)]) {
      await expect(createOrder(input({ username: value }), "u1")).rejects.toBeInstanceOf(ManualAccountFieldError);
    }
    await expect(createOrder(input({}), "u1")).rejects.toBeInstanceOf(ManualAccountFieldError);
    expect(db.order.create).not.toHaveBeenCalled();
    expect(ledger.state.entries).toEqual([]);
  });

  it("quantidade fora do intervalo continua recusada pela regra atual", async () => {
    await expect(createOrder(input({ username: "cliente01" }, { quantity: 2 }), "u1")).rejects.toThrow();
    expect(db.order.create).not.toHaveBeenCalled();
  });

  it("sem rótulo: providerFields {} como hoje, sem exigir campo", async () => {
    db.product.findFirst.mockResolvedValue(product({ accountFieldLabel: null }));
    await createOrder(input({}), "u1");
    expect(createdItem().items.create).toMatchObject({ providerFields: {} });
  });

  it("MANUAL com vínculo inativo: rótulo ignorado, providerFields {} como hoje", async () => {
    db.product.findFirst.mockResolvedValue(product({
      providerProducts: [{ id: "pp", active: false, mode: "REAL", technicalEligibility: "READY", provider: { active: true, code: "heartunlocks" } }],
    }));
    await createOrder(input({}), "u1");
    expect(createdItem().items.create).toMatchObject({ providerFields: {} });
  });

  it("AUTOMATIC com rótulo e sem vínculo: indisponível como hoje (undefined)", async () => {
    db.product.findFirst.mockResolvedValue(product({ deliveryType: "AUTOMATIC" }));
    await expect(createOrder(input({ username: "cliente01" }), "u1")).resolves.toBeUndefined();
  });
});

describe("rota do checkout — INVALID_ACCOUNT_FIELD", () => {
  it("devolve 400 com código e texto que nomeia o campo; o painel mostra esse texto", async () => {
    const request = new Request("http://localhost/api/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ productId: "frp", deliveryAccessToken: "token-with-enough-characters-000000" }),
    });
    const response = await handleCheckoutRequest(request, async () => {
      throw new ManualAccountFieldError(LABEL);
    });
    expect(response.status).toBe(400);
    const payload = await response.json();
    expect(payload).toEqual({
      ok: false,
      code: "INVALID_ACCOUNT_FIELD",
      error: `Informe o ${LABEL} (3 a 80 caracteres, sem quebra de linha).`,
    });
    expect(checkoutErrorMessage(400, payload)).toBe(payload.error);
    expect(checkoutErrorMessage(400, payload, "balance")).toBe(payload.error);
  });

  it("outros 400 continuam com a mensagem genérica", () => {
    expect(checkoutErrorMessage(400, { ok: false, code: "INVALID_CHECKOUT", error: "x" } as never)).toBe(
      "Revise os dados informados e tente novamente.",
    );
  });
});

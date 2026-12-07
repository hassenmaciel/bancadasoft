import { describe, expect, it } from "vitest";
import { DeliveryType, PriceVisibility, PricingMode, PricingStatus, ProductStatus, ProductType, type Product } from "@prisma/client";
import { orderDto, productDto } from "./dto";

const now = new Date("2026-12-07T10:00:00Z");
const product: Product = {
  id: "frp", slug: "frp-unlock-tool-creditos", name: "FRP Unlock Tool – Créditos", description: "Créditos",
  type: ProductType.CREDIT, deliveryType: DeliveryType.MANUAL, deliveryEstimate: "1 a 60 minutos após confirmação", searchTerms: "", longDescription: null, duration: null, imageUrl: null, downloadUrl: null, downloadLabel: null,
  priceCents: 700, priceVisibility: PriceVisibility.PUBLIC, normalPriceCents: 700, premiumPriceCents: 700, premiumPlusPriceCents: 650, resellerPriceCents: null, costCents: 490, pricingMode: PricingMode.MANUAL, manualPriceCents: 700, suggestedPriceCents: null, pricingStatus: PricingStatus.NO_COST, pricingComputedAt: null, featured: false, sortOrder: 0, status: ProductStatus.PUBLISHED, available: true, categoryId: "c", brandId: null,
  minQuantity: 5, maxQuantity: 100, acceptsSuccessWithoutText: false, accountFieldLabel: "Usuário da conta no FRP Unlock Tool",
  createdAt: now, updatedAt: now,
};
const noLinks = { _count: { providerProducts: 0, variants: 0 } };

const heartLink = {
  active: true, mode: "REAL", technicalEligibility: "READY",
  provider: { active: true, code: "heartunlocks" },
  fieldSchema: [
    { key: "username", label: "Usuário Fenix", type: "username", required: true, placeholder: "", validation: null, providerFieldName: "Username", position: 1, sensitive: false, customerVisible: true },
  ],
};

describe("productDto — campo de conta do produto manual", () => {
  it("manual com rótulo e sem vínculos: um campo 'username' obrigatório e a flag manualAccount", () => {
    const dto = productDto({ ...product, ...noLinks });
    expect(dto.checkoutFields).toEqual([
      expect.objectContaining({ key: "username", label: "Usuário da conta no FRP Unlock Tool", required: true, providerFieldName: "username" }),
    ]);
    expect(dto.manualAccount).toBe(true);
    // Quantidade e preço não mudam.
    expect(dto).toMatchObject({ minQuantity: 5, maxQuantity: 100, priceCents: 700 });
  });

  it("ON_REQUEST com rótulo também", () => {
    expect(productDto({ ...product, deliveryType: DeliveryType.ON_REQUEST, ...noLinks }).checkoutFields).toHaveLength(1);
  });

  it("sem rótulo: nenhum campo e sem flag", () => {
    const dto = productDto({ ...product, accountFieldLabel: null, ...noLinks });
    expect(dto.checkoutFields).toEqual([]);
    expect(dto).not.toHaveProperty("manualAccount");
  });

  it("com vínculo HeartUnlocks: o fieldSchema do fornecedor continua mandando", () => {
    const dto = productDto({ ...product, providerProducts: [heartLink], _count: { providerProducts: 1, variants: 0 } });
    expect(dto.checkoutFields).toEqual([expect.objectContaining({ key: "username", label: "Usuário Fenix", providerFieldName: "Username" })]);
    expect(dto).not.toHaveProperty("manualAccount");
  });

  it("com vínculo inativo (contagem total > 0): sem campo manual", () => {
    expect(productDto({ ...product, providerProducts: [], _count: { providerProducts: 1, variants: 0 } }).checkoutFields).toEqual([]);
  });

  it("com variante: sem campo manual", () => {
    expect(productDto({ ...product, _count: { providerProducts: 0, variants: 1 } }).checkoutFields).toEqual([]);
  });

  it("AUTOMATIC com rótulo: sem campo manual", () => {
    expect(productDto({ ...product, deliveryType: DeliveryType.AUTOMATIC, ...noLinks }).checkoutFields).toEqual([]);
  });

  it("sem a contagem total carregada: não exibe (nunca adivinha)", () => {
    expect(productDto({ ...product }).checkoutFields).toEqual([]);
  });
});

describe("productDto — flag manualDelivery (resumo do checkout)", () => {
  it("manual sem vínculos: flag ligada, com ou sem rótulo do campo de conta", () => {
    expect(productDto({ ...product, ...noLinks }).manualDelivery).toBe(true);
    expect(productDto({ ...product, accountFieldLabel: null, ...noLinks }).manualDelivery).toBe(true);
    expect(productDto({ ...product, deliveryType: DeliveryType.ON_REQUEST, ...noLinks }).manualDelivery).toBe(true);
  });

  it("com fornecedor (ativo ou inativo), com variante, automático ou sem contagem: sem flag", () => {
    expect(productDto({ ...product, providerProducts: [heartLink], _count: { providerProducts: 1, variants: 0 } })).not.toHaveProperty("manualDelivery");
    expect(productDto({ ...product, providerProducts: [], _count: { providerProducts: 1, variants: 0 } })).not.toHaveProperty("manualDelivery");
    expect(productDto({ ...product, _count: { providerProducts: 0, variants: 1 } })).not.toHaveProperty("manualDelivery");
    expect(productDto({ ...product, deliveryType: DeliveryType.AUTOMATIC, ...noLinks })).not.toHaveProperty("manualDelivery");
    expect(productDto({ ...product, deliveryType: DeliveryType.IMMEDIATE, ...noLinks })).not.toHaveProperty("manualDelivery");
    expect(productDto({ ...product })).not.toHaveProperty("manualDelivery");
  });
});

describe("orderDto — fila de entrega manual", () => {
  const order = (overrides: Record<string, unknown> = {}) => ({
    id: "o1", publicToken: "tok", status: "PROCESSING", totalCents: 3500, createdAt: now,
    items: [{ id: "i1", unitPriceCents: 700, quantity: 5, providerFields: { username: "cliente01" }, product: { ...product }, productVariant: null }],
    payment: { status: "PAID", amountCents: 3500, externalPaymentId: null, pixCode: "", qrCode: null, expiresAt: now, provider: "asaas" },
    fulfillment: { status: "QUEUED", provider: "manual", delivery: null },
    events: [],
    ...overrides,
  });

  it("pago na fila manual: awaitingManualDelivery e a conta informada", () => {
    const dto = orderDto(order());
    expect(dto.awaitingManualDelivery).toBe(true);
    expect(dto.manualAccount).toBe("cliente01");
  });

  it("entregue, cancelado ou não pago: sem a flag", () => {
    expect(orderDto(order({ status: "DELIVERED", fulfillment: { status: "FULFILLED", provider: "manual", delivery: { deliveryType: "TEXT" } } }))).not.toHaveProperty("awaitingManualDelivery");
    expect(orderDto(order({ status: "CANCELLED" }))).not.toHaveProperty("awaitingManualDelivery");
    expect(orderDto(order({ payment: { status: "PENDING", amountCents: 3500, externalPaymentId: null, pixCode: "", qrCode: null, expiresAt: now, provider: "asaas" } }))).not.toHaveProperty("awaitingManualDelivery");
  });

  it("entrega de fornecedor em andamento: sem a flag (pedidos atuais inalterados)", () => {
    const dto = orderDto(order({ fulfillment: { status: "PROCESSING", provider: "heartunlocks", delivery: null } }));
    expect(dto).not.toHaveProperty("awaitingManualDelivery");
    expect(dto).not.toHaveProperty("manualAccount");
  });
});

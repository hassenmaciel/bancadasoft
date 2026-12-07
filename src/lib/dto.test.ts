import { describe, expect, it } from "vitest";
import { DeliveryType, FulfillmentStatus, OrderStatus, PaymentStatus, PriceVisibility, PricingMode, PricingStatus, ProductStatus, ProductType, type Category, type Product } from "@prisma/client";
import { isPublicProduct, publicProductWhere } from "./catalog";
import { customerVisibleEvents, normalizeQrCodeImage, orderDto, productDto } from "./dto";

const category: Category = { id: "category-1", slug: "ferramentas", name: "Ferramentas", active: true, createdAt: new Date("2026-09-10T10:00:00Z"), updatedAt: new Date("2026-09-10T10:00:00Z") };
const categoryDto = { id: category.id, slug: category.slug, name: category.name };
const product: Product = {
  id: "product-1", slug: "unlocktool-6h", name: "UnlockTool", description: "Aluguel de teste",
  type: ProductType.RENTAL, deliveryType: DeliveryType.AUTOMATIC, deliveryEstimate: "imediato", searchTerms: "unlocktool aluguel", longDescription: null, duration: "6 horas", imageUrl: "https://cdn.example.test/unlocktool.png", downloadUrl: null, downloadLabel: null,
  priceCents: 2900, priceVisibility: PriceVisibility.PUBLIC, normalPriceCents: null, premiumPriceCents: null, premiumPlusPriceCents: null, resellerPriceCents: null, costCents: 1000, pricingMode: PricingMode.MANUAL, manualPriceCents: 2900, suggestedPriceCents: null, pricingStatus: PricingStatus.MANUAL, pricingComputedAt: null, featured: false, sortOrder: 0, status: ProductStatus.PUBLISHED, available: true, categoryId: category.id, brandId: null,
  minQuantity: 1, maxQuantity: 1, acceptsSuccessWithoutText: false, accountFieldLabel: null,
  createdAt: new Date("2026-09-10T10:00:00Z"), updatedAt: new Date("2026-09-10T10:00:00Z"),
};

describe("DTO mappers", () => {
  it("mapeia os campos públicos, a categoria e a imagem do produto", () => {
    expect(productDto({ ...product, category })).toEqual({
      id: "product-1", slug: "unlocktool-6h", name: "UnlockTool", description: "Aluguel de teste",
      type: ProductType.RENTAL, deliveryType: DeliveryType.AUTOMATIC, deliveryEstimate: "imediato", longDescription: null, duration: "6 horas", imageUrl: "https://cdn.example.test/unlocktool.png", downloadUrl: null, downloadLabel: null,
      priceCents: 2900, priceVisible: true, priceTier: null, status: ProductStatus.PUBLISHED, available: true, category: categoryDto, brand: null, checkoutFields: [], variants: [],
      // Produto sem configuração de quantidade (todo o catálogo anterior): 1/1.
      minQuantity: 1, maxQuantity: 1,
    });
    expect(productDto({ ...product, category, minQuantity: 5, maxQuantity: 100 })).toMatchObject({ minQuantity: 5, maxQuantity: 100 });
    expect(productDto({ ...product, category })).not.toHaveProperty("costCents");
    expect(productDto({ ...product, category })).not.toHaveProperty("manualPriceCents");
    expect(productDto({ ...product, category })).not.toHaveProperty("suggestedPriceCents");
    expect(productDto({ ...product, category })).not.toHaveProperty("pricingStatus");
  });

  it("expõe variantes comerciais sem provider, custo ou assinatura interna", () => {
    const dto = productDto({
      ...product,
      category,
      variants: [{
        id: "variant-1", name: "A12", active: true, sortOrder: 1,
        priceCents: 5790, publicationBlocked: false,
        providerProduct: {
          active: true, mode: "REAL", technicalEligibility: "READY",
          fieldSchema: [{ key: "ecid", label: "ECID", type: "text", required: true, customerVisible: true, sensitive: false }],
          provider: { active: true, code: "heartunlocks" },
          providerCostCents: 380, contractSignature: "internal-signature",
        },
      }],
    });
    expect(dto.variants).toEqual([{ id: "variant-1", name: "A12", priceCents: 5790, checkoutFields: [expect.objectContaining({ key: "ecid", label: "ECID" })] }]);
    expect(dto.priceCents).toBe(5790);
    expect(JSON.stringify(dto)).not.toMatch(/providerCostCents|contractSignature|heartunlocks/);
  });

  it("remove preços protegidos do DTO público e libera somente para o nível autenticado", () => {
    const protectedProduct = { ...product, category, priceVisibility: PriceVisibility.LOGIN_REQUIRED, normalPriceCents: 2000, premiumPriceCents: 1000 };
    const visitor = productDto(protectedProduct);
    expect(visitor.priceVisible).toBe(false);
    expect(visitor.priceCents).toBeNull();
    expect(JSON.stringify(visitor)).not.toContain("2000");
    expect(JSON.stringify(visitor)).not.toContain("1000");
    expect(productDto(protectedProduct, { customerTier: "NORMAL" }).priceCents).toBe(2000);
    expect(productDto(protectedProduct, { customerTier: "PREMIUM" }).priceCents).toBe(1000);
  });

  it("mantém itens, pagamento, fulfillment e entrega no OrderDTO", () => {
    const dto = orderDto({
      id: "order-1", publicToken: "public-token", status: OrderStatus.DELIVERED, totalCents: 2900,
      createdAt: new Date("2026-09-10T10:00:00Z"),
      items: [{ id: "item-1", unitPriceCents: 2900, product: { ...product, category } }],
      payment: { status: PaymentStatus.PAID, provider: "asaas", amountCents: 2900, externalPaymentId: "pay-real", pixCode: "PIX-REAL", qrCode: "encoded-image", expiresAt: new Date("2026-09-10T10:15:00Z") },
      fulfillment: { status: FulfillmentStatus.FULFILLED, provider: "mock", delivery: { credential: "MOCK-123", instructions: "Teste" } },
      events: [{ status: OrderStatus.DELIVERED, note: "Entregue", createdAt: new Date("2026-09-10T10:01:00Z") }],
    });
    expect(dto.items[0].product.category).toEqual(categoryDto);
    expect(dto.payment).toMatchObject({ status: PaymentStatus.PAID, externalPaymentId: "pay-real", pixPayload: "PIX-REAL", qrCodeImage: "data:image/png;base64,encoded-image" });
    expect(dto.payment).not.toHaveProperty("provider");
    expect(dto.fulfillment).toMatchObject({ status: FulfillmentStatus.FULFILLED, delivery: { credential: "MOCK-123" } });
    expect(dto.fulfillment).not.toHaveProperty("provider");
    expect(dto).not.toHaveProperty("product");
    expect(dto).not.toHaveProperty("pixCode");
    expect(dto).not.toHaveProperty("delivery");
  });

  it("customerVisibleEvents remove eventos internos (com/sem acento, qualquer caixa) e mantém os normais", () => {
    const createdAt = new Date("2026-09-10T10:01:00Z");
    const events = [
      { id: "e1", orderId: "o1", status: "PAID", note: "Pagamento confirmado", createdAt },
      { id: "e2", orderId: "o1", status: "PAID", note: "REVISÃO MANUAL: conferir pedido", createdAt },
      { id: "e3", orderId: "o1", status: "PAID", note: "revisao manual necessária", createdAt },
      { id: "e4", orderId: "o1", status: "PAID", note: "Em Análise Administrativa", createdAt },
      { id: "e5", orderId: "o1", status: "PAID", note: "ANALISE ADMINISTRATIVA pendente", createdAt },
      { id: "e6", orderId: "o1", status: "DELIVERED", note: "Entrega disponível", createdAt },
    ];
    const result = customerVisibleEvents(events);
    expect(result).toEqual([
      { status: "PAID", note: "Pagamento confirmado", createdAt },
      { status: "DELIVERED", note: "Entrega disponível", createdAt },
    ]);
    for (const event of result) {
      expect(event).not.toHaveProperty("id");
      expect(event).not.toHaveProperty("orderId");
    }
  });

  it("orderDto aplica o filtro de eventos internos", () => {
    const dto = orderDto({
      id: "order-1", publicToken: "t", status: OrderStatus.PAID, totalCents: 100, createdAt: new Date(),
      items: [], payment: null, fulfillment: null,
      events: [
        { id: "a", orderId: "order-1", status: "PAID", note: "REVISÃO MANUAL", createdAt: new Date() },
        { id: "b", orderId: "order-1", status: "PAID", note: "Pago", createdAt: new Date() },
      ],
    });
    expect(dto.events.map((event) => event.note)).toEqual(["Pago"]);
    expect(JSON.stringify(dto.events)).not.toMatch(/"id"|orderId/);
  });

  it("remove a entrega quando o pedido é consultado apenas por token público", () => {
    const dto = orderDto({
      id:"order-1", publicToken:"public-token", status:OrderStatus.DELIVERED, totalCents:2900, createdAt:new Date(),
      items:[{id:"item-1",unitPriceCents:2900,product:{...product,category}}], payment:null,
      fulfillment:{status:FulfillmentStatus.FULFILLED,delivery:{username:"private-user",password:"private-pass"}}, events:[],
    }, {includeDelivery:false});
    expect(dto.fulfillment?.status).toBe(FulfillmentStatus.FULFILLED);
    expect(dto.fulfillment?.delivery).toBeUndefined();
    expect(JSON.stringify(dto)).not.toContain("private-user");
    expect(JSON.stringify(dto)).not.toContain("private-pass");
  });

  it("não expõe CODE quando o pedido é consultado apenas por token público", () => {
    const dto = orderDto({
      id:"order-code", publicToken:"public-code", status:OrderStatus.DELIVERED, totalCents:9000, createdAt:new Date(),
      items:[{id:"item-code",unitPriceCents:9000,product:{...product,category}}], payment:null,
      fulfillment:{status:FulfillmentStatus.FULFILLED,delivery:{deliveryType:"CODE",credential:"PRIVATE-CODE"}}, events:[],
    }, {includeDelivery:false});
    expect(dto.fulfillment?.delivery).toBeUndefined();
    expect(JSON.stringify(dto)).not.toContain("PRIVATE-CODE");
  });

  it("normaliza a imagem real do QR Code sem alterar data URLs válidas", () => {
    expect(normalizeQrCodeImage("encoded-image")).toBe("data:image/png;base64,encoded-image");
    expect(normalizeQrCodeImage("data:image/png;base64,ready")).toBe("data:image/png;base64,ready");
    expect(normalizeQrCodeImage(null)).toBeNull();
  });
});

describe("publicação do catálogo", () => {
  it("considera público somente produto publicado e disponível", () => {
    expect(publicProductWhere).toEqual({ status: ProductStatus.PUBLISHED, available: true });
    expect(isPublicProduct(product)).toBe(true);
    expect(isPublicProduct({ ...product, status: ProductStatus.DRAFT })).toBe(false);
    expect(isPublicProduct({ ...product, status: ProductStatus.REVIEWED })).toBe(false);
    expect(isPublicProduct({ ...product, status: ProductStatus.PAUSED })).toBe(false);
    expect(isPublicProduct({ ...product, status: ProductStatus.ARCHIVED })).toBe(false);
    expect(isPublicProduct({ ...product, available: false })).toBe(false);
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DeliveryType, PriceVisibility, PricingMode, PricingStatus, ProductStatus, ProductType, type Product } from "@prisma/client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

import CheckoutPanel from "@/components/checkout-panel";
import PremiumPlusHint from "@/components/premium-plus-hint";
import {
  PREMIUM_PLUS_HINT_HREF,
  premiumPlusHint,
  premiumPlusHintPrices,
  premiumPlusHintText,
  premiumPlusHintVisible,
} from "./commercial-pricing";
import { productDto, type ProductDTO } from "./dto";

const source = (relative: string) => readFileSync(path.resolve(__dirname, relative), "utf8");
const pageSource = () => source("../app/produto/[slug]/page.tsx");
const panelSource = () => source("../components/checkout-panel.tsx");

const now = new Date("2026-12-07T10:00:00Z");
const frp: Product = {
  id: "frp", slug: "frp-unlock-tool-creditos", name: "FRP Unlock Tool – Créditos", description: "Créditos",
  type: ProductType.CREDIT, deliveryType: DeliveryType.MANUAL, deliveryEstimate: null, searchTerms: "", longDescription: null, duration: null, imageUrl: null, downloadUrl: null, downloadLabel: null,
  priceCents: 700, priceVisibility: PriceVisibility.LOGIN_REQUIRED, normalPriceCents: 700, premiumPriceCents: 700, premiumPlusPriceCents: 650, resellerPriceCents: null, costCents: 510, pricingMode: PricingMode.MANUAL, manualPriceCents: 700, suggestedPriceCents: null, pricingStatus: PricingStatus.NO_COST, pricingComputedAt: null, featured: false, sortOrder: 0, status: ProductStatus.PUBLISHED, available: true, categoryId: "c", brandId: null,
  minQuantity: 5, maxQuantity: 100, acceptsSuccessWithoutText: false, accountFieldLabel: null,
  createdAt: now, updatedAt: now,
};
const free = { balanceTopupBlocked: false };

describe("premiumPlusHint — Plus só quando menor que o preço atual", () => {
  it("menor: mostra; igual ou maior: não", () => {
    expect(premiumPlusHint(650, 700)).toBe(650);
    expect(premiumPlusHint(700, 700)).toBeNull();
    expect(premiumPlusHint(750, 700)).toBeNull();
  });

  it("Plus vazio, zero ou preço atual ausente: não", () => {
    expect(premiumPlusHint(null, 700)).toBeNull();
    expect(premiumPlusHint(undefined, 700)).toBeNull();
    expect(premiumPlusHint(0, 700)).toBeNull();
    expect(premiumPlusHint(650, null)).toBeNull();
    expect(premiumPlusHint(650, 0)).toBeNull();
  });

  it("texto exato por unidade", () => {
    expect(premiumPlusHintText(650).replace(/ /g, " ")).toBe("Preço Premium Plus: R$ 6,50");
    expect(PREMIUM_PLUS_HINT_HREF).toBe("/minha-conta/saldo");
  });
});

describe("premiumPlusHintVisible / premiumPlusHintPrices — quem recebe os dados", () => {
  it("visitante: nada", () => {
    expect(premiumPlusHintVisible(null, "CREDIT")).toBe(false);
    expect(premiumPlusHintPrices(null, frp)).toBeNull();
    expect(premiumPlusHintPrices(undefined, frp)).toBeNull();
  });

  it("recarga bloqueada: nada", () => {
    expect(premiumPlusHintPrices({ balanceTopupBlocked: true }, frp)).toBeNull();
  });

  it("produto de recarga: nada", () => {
    expect(premiumPlusHintPrices(free, { ...frp, type: ProductType.BALANCE_TOPUP })).toBeNull();
  });

  it("só o Plus explícito (sem a queda para Premium/Técnico)", () => {
    expect(premiumPlusHintPrices(free, frp)).toEqual({ productCents: 650, variants: {} });
    expect(premiumPlusHintPrices(free, { ...frp, premiumPlusPriceCents: null })).toBeNull();
  });

  it("variantes: por id, só as que têm Plus; o produto não entra", () => {
    const variants = [
      { id: "v1", priceCents: 1000, premiumPlusPriceCents: 900 },
      { id: "v2", priceCents: 2000, premiumPlusPriceCents: null },
    ];
    expect(premiumPlusHintPrices(free, frp, variants)).toEqual({ productCents: null, variants: { v1: 900 } });
    expect(premiumPlusHintPrices(free, frp, [variants[1]])).toBeNull();
  });
});

describe("composição com o productDto real (preço exibido inalterado)", () => {
  const hintFor = (dto: ProductDTO) => premiumPlusHint(premiumPlusHintPrices(free, frp)?.productCents, dto.priceCents);

  it("Normal e Premium veem a linha; o preço do DTO continua 700", () => {
    for (const customerTier of ["NORMAL", "PREMIUM"] as const) {
      const dto = productDto(frp, { customerTier });
      expect(dto.priceCents).toBe(700);
      expect(hintFor(dto)).toBe(650);
    }
  });

  it("Plus sem saldo que cubra (paga PIX a 700): vê a linha", () => {
    const dto = productDto(frp, { customerTier: "PREMIUM_PLUS" }, { enabled: true, balanceCents: 100 });
    expect(dto.priceCents).toBe(700);
    expect(hintFor(dto)).toBe(650);
  });

  it("Plus com saldo que cobre (paga 650): não vê", () => {
    const dto = productDto(frp, { customerTier: "PREMIUM_PLUS" }, { enabled: true, balanceCents: 10000 });
    expect(dto.priceCents).toBe(650);
    expect(hintFor(dto)).toBeNull();
  });

  it("o DTO público não ganhou nenhum dado da linha", () => {
    expect(JSON.stringify(productDto(frp, null))).not.toMatch(/hint/i);
    expect(JSON.stringify(productDto(frp, { customerTier: "NORMAL" }))).not.toMatch(/hint/i);
  });
});

describe("página do produto", () => {
  it("calcula só com conta logada e preço visível", () => {
    expect(pageSource()).toContain("const premiumPlusHintData = account && dto.priceVisible");
  });

  it("linha na página só sem variantes e fora da recarga, comparada ao preço exibido", () => {
    expect(pageSource()).toContain(
      "const pagePremiumPlusHint = !topup && !dto.variants.length ? premiumPlusHint(premiumPlusHintData?.productCents, displayPrice) : null;",
    );
  });

  it("só as variantes exibidas vão para o checkout", () => {
    expect(pageSource()).toContain("filter((variant) => shownVariantIds.has(variant.id))");
  });

  it("a prop só existe com dados; o preço principal continua o mesmo cálculo", () => {
    const page = pageSource();
    expect(page).toContain("{...(premiumPlusHintData ? { premiumPlusHint: premiumPlusHintData } : {})}");
    expect(page).toContain("const displayPrice = variantPrices.length ? Math.min(...variantPrices) : dto.priceCents;");
    expect(page).toContain("productDto(found, viewer, account?.accountBalance ?? null)");
  });

  it("cards da vitrine sem alteração", () => {
    expect(source("../components/product-card.tsx")).not.toMatch(/premiumPlusHint/);
  });
});

describe("checkout", () => {
  const product = (overrides: Partial<ProductDTO> = {}): ProductDTO => ({
    ...productDto(frp, { customerTier: "NORMAL" }),
    ...overrides,
  });

  it("sem a prop o painel é idêntico; com a prop o botão/preço inicial não muda", () => {
    const without = renderToStaticMarkup(<CheckoutPanel product={product()} />);
    const withHint = renderToStaticMarkup(
      <CheckoutPanel product={product()} premiumPlusHint={{ productCents: 650, variants: {} }} />,
    );
    expect(withHint).toBe(without);
    expect(without).not.toContain("Premium Plus");
  });

  it("unitPriceCents não usa a linha", () => {
    const panel = panelSource();
    const start = panel.indexOf("const unitPriceCents =");
    const unitPrice = panel.slice(start, panel.indexOf(";", start));
    expect(unitPrice).not.toMatch(/Hint/);
  });

  it("nunca para quem paga com saldo ao preço Plus; por variante selecionada", () => {
    const panel = panelSource();
    expect(panel).toContain('premiumPlusHintPricesProp && premiumPlusPlan?.method !== "balance"');
    expect(panel).toContain("premiumPlusHintPricesProp.variants[selectedVariant.id]");
    expect(panel).toContain(": product.variants.length ? null : premiumPlusHintPricesProp.productCents,");
  });

  it("a linha fica dentro do formulário, que só existe sem pedido (PIX pendente ou pago)", () => {
    const panel = panelSource();
    const formStart = panel.indexOf("{!order ? (");
    const hint = panel.indexOf("{premiumPlusHintCents !== null && (");
    expect(formStart).toBeGreaterThan(-1);
    expect(hint).toBeGreaterThan(formStart);
    expect(hint).toBeLessThan(panel.indexOf("</form>", formStart));
    expect(panel.split("<PremiumPlusHint ")).toHaveLength(2);
  });

  it("o restore do checkout não guarda a linha", () => {
    const panel = panelSource();
    for (const call of panel.match(/localStorage\.setItem\([^;]*;/g) ?? []) expect(call).not.toMatch(/Hint/);
  });
});

describe("destaque visual da linha (componente PremiumPlusHint)", () => {
  const textContent = (html: string) =>
    html.replace(/<[^>]+>/g, "").replace(/&nbsp;| /g, " ");

  it("texto completo exatamente igual ao de antes, com o valor em <strong>", () => {
    const html = renderToStaticMarkup(<PremiumPlusHint className="premium-plus-hint" cents={650} />);
    expect(textContent(html)).toBe(`${premiumPlusHintText(650).replace(/ /g, " ")} Recarregar saldo`);
    expect(textContent(html)).toBe("Preço Premium Plus: R$ 6,50 Recarregar saldo");
    expect(html).toMatch(/<strong>R\$( |&nbsp;| )6,50<\/strong>/);
    expect(html).toContain('href="/minha-conta/saldo"');
    expect(html).toContain('class="premium-plus-hint"');
  });

  it("página e checkout usam o mesmo componente, cada um com sua classe", () => {
    expect(pageSource()).toContain('<PremiumPlusHint className="premium-plus-hint" cents={pagePremiumPlusHint}/>');
    expect(panelSource()).toContain('<PremiumPlusHint className="checkout-premium-plus-hint" cents={premiumPlusHintCents} />');
  });
});

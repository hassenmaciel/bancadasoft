import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

import CheckoutPanel from "./checkout-panel";
import ManualAccountConfirmation from "./manual-account-confirmation";
import ManualPendingState from "./manual-pending-state";
import type { ProductDTO } from "@/lib/dto";
import { MANUAL_GUEST_TRACKING_TEXT, manualAccountField } from "@/lib/manual-account-field";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const LABEL = "Usuário da conta no FRP Unlock Tool";

const product = (overrides: Partial<ProductDTO> = {}): ProductDTO => ({
  id: "frp", slug: "frp", name: "FRP Unlock Tool – Créditos", description: "", longDescription: null, type: "CREDIT", deliveryType: "MANUAL",
  deliveryEstimate: "1 a 60 minutos após confirmação", duration: null, imageUrl: null, downloadUrl: null, downloadLabel: null, status: "PUBLISHED",
  available: true, category: null, brand: null, checkoutFields: [manualAccountField(LABEL)!], manualAccount: true, variants: [],
  minQuantity: 5, maxQuantity: 100, priceCents: 700, priceVisible: true, priceTier: "NORMAL",
  ...overrides,
});
const panelSource = () => readFileSync(path.join(__dirname, "checkout-panel.tsx"), "utf8");

// O formulário fica no modal (fora da renderização estática): a ligação no
// painel é conferida no código; a regra (canSubmitManualAccount) tem teste
// próprio em manual-account-field.test.ts.
describe("checkout do produto manual com campo de conta", () => {
  it("o painel continua renderizando o produto manual", () => {
    expect(text(renderToStaticMarkup(<CheckoutPanel product={product()} />))).toContain("COMPRAR COM PIX");
  });

  it("o campo só é tratado como conta manual com a flag manualAccount e sem variante", () => {
    expect(panelSource()).toContain("const manualAccountField = product.manualAccount && !selectedVariant");
  });

  it("o envio fica bloqueado até a confirmação (botão e handler)", () => {
    const source = panelSource();
    expect(source).toContain("|| !manualAccountReady ||");
    expect(source).toContain("if (!manualAccountReady) return;");
    expect(source).toContain("<ManualAccountConfirmation");
  });
});

// O resumo também fica no modal: os textos novos são conferidos no código.
describe("resumo do checkout do produto manual", () => {
  const summary = () => {
    const source = panelSource();
    return source.slice(source.indexOf('<aside className="checkout-summary">'), source.indexOf("</aside>"));
  };

  it("a flag vem só do DTO (manualDelivery)", () => {
    expect(panelSource()).toContain("const manualDelivery = product.manualDelivery === true;");
  });

  it("etiqueta: summaryBadge recebe manualDelivery", () => {
    expect(summary()).toContain("summaryBadge(licenseMode, product.type, manualDelivery)");
  });

  it("textos novos só sob manualDelivery; os de sempre no outro ramo", () => {
    const body = summary();
    expect(body).toContain('{manualDelivery && product.type === "CREDIT" ? "Modalidade" : "Acesso temporário"}');
    const prazo = body.indexOf("{manualDelivery ? (");
    expect(prazo).toBeGreaterThan(-1);
    expect(body.indexOf("<dt>Prazo</dt>")).toBeGreaterThan(prazo);
    expect(body.indexOf("<dt>Entrega automática</dt>")).toBeGreaterThan(body.indexOf("<dt>Prazo</dt>"));
    const entrega = body.indexOf(") : manualDelivery ? (");
    expect(entrega).toBeGreaterThan(-1);
    expect(body.indexOf("<dd>Manual, pela nossa equipe</dd>")).toBeGreaterThan(entrega);
    expect(body.indexOf("<dd>Na própria tela</dd>")).toBeGreaterThan(body.indexOf("<dd>Manual, pela nossa equipe</dd>"));
    expect(body).toContain('{viewerLoggedIn ? "Meus pedidos" : MANUAL_GUEST_TRACKING_TEXT}');
    for (const text of ["Modalidade", "<dt>Prazo</dt>", "Manual, pela nossa equipe", "Acompanhamento"]) {
      expect(body.split(text)).toHaveLength(2);
    }
  });

  it("visitante: não promete e-mail (nenhum e-mail sai antes da entrega)", () => {
    expect(MANUAL_GUEST_TRACKING_TEXT).not.toMatch(/e-?mail/i);
  });
});

describe("caixa de confirmação (opção b)", () => {
  const render = (value: string, checked = false) =>
    renderToStaticMarkup(<ManualAccountConfirmation value={value} label={LABEL} checked={checked} onChange={() => undefined} />);

  it("mostra o valor aparado, exatamente como será enviado", () => {
    expect(text(render("  cliente01 "))).toContain(
      `Confirmo que cliente01 é o ${LABEL}. Créditos enviados para conta errada não podem ser estornados.`,
    );
    expect(render("cliente01")).toContain("required");
  });

  it("valor inválido: a caixa não aparece", () => {
    expect(render("")).toBe("");
    expect(render("ab")).toBe("");
    expect(render("a\nbcd")).toBe("");
  });

  it("no painel, mudar o valor desmarca a caixa", () => {
    expect(panelSource()).toMatch(/setManualAccountValue\(event\.currentTarget\.value\);\s*setManualAccountConfirmed\(false\);/);
  });
});

describe("estado 'Pedido recebido'", () => {
  it("texto do plano, com conta e prazo", () => {
    const body = text(renderToStaticMarkup(<ManualPendingState account="cliente01" deliveryEstimate="1 a 60 minutos após confirmação" />));
    expect(body).toContain("Pagamento confirmado");
    expect(body).toContain("Pedido recebido");
    expect(body).toContain("Seu pedido será entregue manualmente pela nossa equipe na conta cliente01 .");
    expect(body).toContain("Prazo: 1 a 60 minutos após confirmação.");
    expect(body).toContain("Não é necessário pagar novamente nem manter esta página aberta. Acompanhe em Meus pedidos.");
    expect(body).not.toContain("Liberando");
    expect(body).not.toContain("Não foi possível");
  });

  it("sem conta e sem prazo", () => {
    const body = text(renderToStaticMarkup(<ManualPendingState />));
    expect(body).toContain("Seu pedido será entregue manualmente pela nossa equipe.");
    expect(body).toContain("Faremos a entrega o quanto antes.");
  });

  it("no painel vem antes de 'Liberando…' e da mensagem de demora", () => {
    const source = panelSource();
    const manual = source.indexOf("order.awaitingManualDelivery ?");
    expect(manual).toBeGreaterThan(-1);
    expect(manual).toBeLessThan(source.indexOf("paid && pollSlowPhase ?"));
    expect(manual).toBeLessThan(source.indexOf("Liberando seu acesso..."));
  });
});

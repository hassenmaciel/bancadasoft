import { describe, expect, it } from "vitest";
import { orderFieldEcho, orderItemEchoSelect, orderItemFieldEcho } from "./customer-field-echo";
import { adminOrderDto, type AdminOrderRecord } from "./admin-order";
import { confirmationAccount } from "./confirmation-delivery";

const LABEL = "Usuário da conta no FRP Unlock Tool";
const manualItem = (overrides: Record<string, unknown> = {}) => ({
  providerFields: { username: "cliente01" },
  providerProduct: null,
  productVariant: null,
  product: { accountFieldLabel: LABEL },
  ...overrides,
});

describe("eco do campo de conta do produto manual", () => {
  it("usa o rótulo do produto", () => {
    expect(orderItemFieldEcho(manualItem())).toEqual([{ key: "username", label: LABEL, value: "cliente01" }]);
  });

  it("rótulo apagado depois da compra: 'Conta informada'", () => {
    expect(orderItemFieldEcho(manualItem({ product: { accountFieldLabel: null } }))).toEqual([
      { key: "username", label: "Conta informada", value: "cliente01" },
    ]);
    expect(orderItemFieldEcho(manualItem({ product: undefined }))).toEqual([
      { key: "username", label: "Conta informada", value: "cliente01" },
    ]);
  });

  it("o fieldSchema do fornecedor tem prioridade (pedidos atuais inalterados)", () => {
    const schema = [
      { key: "username", label: "Usuário Fenix", type: "username", providerFieldName: "username", customerVisible: true, sensitive: false, position: 1 },
    ];
    expect(orderItemFieldEcho(manualItem({ providerProduct: { fieldSchema: schema } }))).toEqual([
      { key: "username", label: "Usuário Fenix", value: "cliente01" },
    ]);
  });

  it("sem schema e sem exatamente { username }: nada (como hoje)", () => {
    expect(orderItemFieldEcho(manualItem({ providerFields: {} }))).toEqual([]);
    expect(orderItemFieldEcho(manualItem({ providerFields: null }))).toEqual([]);
    expect(orderItemFieldEcho(manualItem({ providerFields: { username: "a", Quantity: 5 } }))).toEqual([]);
    expect(orderItemFieldEcho(manualItem({ providerFields: { Username: "a" } }))).toEqual([]);
    expect(orderItemFieldEcho(manualItem({ providerFields: { quantity: 5 } }))).toEqual([]);
  });

  it("quantity nunca entra; orderFieldEcho junta os itens", () => {
    expect(orderFieldEcho([manualItem(), manualItem({ providerFields: {} })])).toEqual([
      { key: "username", label: LABEL, value: "cliente01" },
    ]);
  });

  it("orderItemEchoSelect não ganhou 'product' (não sobrescreve o select de nome/tipo/marca das rotas)", () => {
    expect(Object.keys(orderItemEchoSelect).sort()).toEqual(["productVariant", "providerFields", "providerProduct"]);
  });

  it("confirmationAccount acha a conta do pedido manual", () => {
    expect(confirmationAccount(manualItem())).toBe("cliente01");
  });
});

describe("Admin > Pedidos > detalhe", () => {
  it("o item do pedido manual mostra o usuário informado", () => {
    const date = new Date("2026-12-07T12:00:00Z");
    const record = {
      id: "order-m", publicToken: "public", status: "PROCESSING", customerId: "u", totalCents: 3500, createdAt: date, updatedAt: date,
      customer: { id: "u", name: "Cliente", email: "c@example.test" },
      items: [{
        id: "item-1", unitPriceCents: 700, quantity: 5,
        product: { id: "frp", name: "FRP Unlock Tool – Créditos", slug: "frp-unlock-tool-creditos", accountFieldLabel: LABEL },
        productVariant: null, providerProduct: null, providerFields: { username: "cliente01" },
      }],
      payment: null,
      fulfillment: { id: "f", orderId: "order-m", provider: "manual", status: "QUEUED", delivery: null, createdAt: date, updatedAt: date, providerOrders: [] },
      events: [],
    } as unknown as AdminOrderRecord;
    expect(adminOrderDto(record).items[0].customerFields).toEqual([{ key: "username", label: LABEL, value: "cliente01" }]);
  });
});

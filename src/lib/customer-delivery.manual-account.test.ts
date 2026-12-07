import { describe, expect, it } from "vitest";
import { customerOrderState } from "./customer-delivery";

describe("customerOrderState — fila de entrega manual", () => {
  it("pedido manual pago aguardando: texto próprio, nunca falha", () => {
    expect(customerOrderState("PROCESSING", "PAID", "QUEUED", true)).toBe("Pedido recebido — entrega manual em andamento");
  });

  it("entregue continua 'Acesso liberado'; sem a flag os textos atuais não mudam", () => {
    expect(customerOrderState("DELIVERED", "PAID", "FULFILLED", true)).toBe("Acesso liberado");
    expect(customerOrderState("PROCESSING", "PAID", "PROCESSING")).toBe("Processando liberação");
    expect(customerOrderState("FAILED", "PAID", "FAILED")).toBe("Falha — requer atenção");
    expect(customerOrderState("PAID", "PAID")).toBe("Pagamento confirmado");
  });
});

import { describe, expect, it } from "vitest";
import {
  ManualAccountFieldError,
  canSubmitManualAccount,
  isAwaitingManualDelivery,
  isManualWithoutProvider,
  manualAccountConfirmationText,
  manualAccountErrorMessage,
  manualAccountField,
  manualPendingEstimateText,
  validateManualAccountValue,
} from "./manual-account-field";

const base = { deliveryType: "MANUAL", providerProductCount: 0, variantCount: 0, itemProviderProductId: null };

describe("isManualWithoutProvider — as 4 condições", () => {
  it("MANUAL e ON_REQUEST sem vínculo, sem variante e sem item do fornecedor", () => {
    expect(isManualWithoutProvider(base)).toBe(true);
    expect(isManualWithoutProvider({ ...base, deliveryType: "ON_REQUEST" })).toBe(true);
    expect(isManualWithoutProvider({ ...base, itemProviderProductId: undefined })).toBe(true);
  });

  it("cada condição sozinha desliga", () => {
    expect(isManualWithoutProvider({ ...base, deliveryType: "AUTOMATIC" })).toBe(false);
    expect(isManualWithoutProvider({ ...base, deliveryType: "IMMEDIATE" })).toBe(false);
    expect(isManualWithoutProvider({ ...base, providerProductCount: 1 })).toBe(false);
    expect(isManualWithoutProvider({ ...base, variantCount: 1 })).toBe(false);
    expect(isManualWithoutProvider({ ...base, itemProviderProductId: "pp-1" })).toBe(false);
  });

  it("contagem desconhecida nunca vale como zero", () => {
    expect(isManualWithoutProvider({ ...base, providerProductCount: undefined })).toBe(false);
    expect(isManualWithoutProvider({ ...base, variantCount: undefined })).toBe(false);
  });
});

describe("manualAccountField", () => {
  it("rótulo preenchido gera o único campo obrigatório 'username'", () => {
    expect(manualAccountField("  Usuário da conta no FRP Unlock Tool ")).toEqual({
      key: "username",
      label: "Usuário da conta no FRP Unlock Tool",
      type: "text",
      required: true,
      placeholder: "Usuário da conta no FRP Unlock Tool",
      validation: { minLength: 3, maxLength: 80 },
      providerFieldName: "username",
      position: 0,
      sensitive: false,
      customerVisible: true,
    });
  });

  it("rótulo vazio, só espaços ou null: sem campo", () => {
    expect(manualAccountField(null)).toBeNull();
    expect(manualAccountField(undefined)).toBeNull();
    expect(manualAccountField("   ")).toBeNull();
  });
});

describe("validateManualAccountValue", () => {
  const label = "Usuário da conta";

  it("apara as pontas", () => {
    expect(validateManualAccountValue("  cliente01  ", label)).toBe("cliente01");
  });

  it("3 e 80 caracteres passam; 2 e 81 não", () => {
    expect(validateManualAccountValue("abc", label)).toBe("abc");
    expect(validateManualAccountValue("a".repeat(80), label)).toBe("a".repeat(80));
    expect(() => validateManualAccountValue("ab", label)).toThrow(ManualAccountFieldError);
    expect(() => validateManualAccountValue("a".repeat(81), label)).toThrow(ManualAccountFieldError);
  });

  it("vazio, só espaços, ausente ou não-texto", () => {
    for (const raw of ["", "     ", undefined, null, 123, {}]) {
      expect(() => validateManualAccountValue(raw, label)).toThrow(ManualAccountFieldError);
    }
  });

  it("recusa quebra de linha, tab e outros caracteres de controle no meio", () => {
    for (const raw of ["abc\ndef", "abc\rdef", "abc\tdef", "abc\u0000def", "abc\u007Fdef"]) {
      expect(() => validateManualAccountValue(raw, label)).toThrow(ManualAccountFieldError);
    }
  });

  it("o erro carrega o rótulo para a mensagem 400", () => {
    try {
      validateManualAccountValue("", label);
    } catch (error) {
      expect(error).toBeInstanceOf(ManualAccountFieldError);
      expect((error as ManualAccountFieldError).message).toBe("INVALID_ACCOUNT_FIELD");
      expect(manualAccountErrorMessage((error as ManualAccountFieldError).label)).toBe(
        "Informe o Usuário da conta (3 a 80 caracteres, sem quebra de linha).",
      );
    }
  });
});

describe("confirmação no checkout", () => {
  it("texto exato da caixa", () => {
    expect(manualAccountConfirmationText("cliente01", "usuário da conta no FRP Unlock Tool")).toBe(
      "Confirmo que cliente01 é o usuário da conta no FRP Unlock Tool. Créditos enviados para conta errada não podem ser estornados.",
    );
  });

  it("envio bloqueado até valor válido E caixa marcada; sem campo não bloqueia", () => {
    expect(canSubmitManualAccount({ required: false, value: "", confirmed: false })).toBe(true);
    expect(canSubmitManualAccount({ required: true, value: "cliente01", confirmed: false })).toBe(false);
    expect(canSubmitManualAccount({ required: true, value: "ab", confirmed: true })).toBe(false);
    expect(canSubmitManualAccount({ required: true, value: " cliente01 ", confirmed: true })).toBe(true);
  });
});

describe("estado 'Pedido recebido'", () => {
  it("prazo do produto ou texto padrão", () => {
    expect(manualPendingEstimateText("1 a 60 minutos após confirmação")).toBe("Prazo: 1 a 60 minutos após confirmação.");
    expect(manualPendingEstimateText(null)).toBe("Faremos a entrega o quanto antes.");
    expect(manualPendingEstimateText("  ")).toBe("Faremos a entrega o quanto antes.");
  });

  it("isAwaitingManualDelivery: só pago, não entregue/cancelado, entrega 'manual' sem conteúdo", () => {
    const pending = { orderStatus: "PROCESSING", paymentStatus: "PAID", fulfillmentProvider: "manual", hasDelivery: false };
    expect(isAwaitingManualDelivery(pending)).toBe(true);
    expect(isAwaitingManualDelivery({ ...pending, orderStatus: "DELIVERED" })).toBe(false);
    expect(isAwaitingManualDelivery({ ...pending, orderStatus: "CANCELLED" })).toBe(false);
    expect(isAwaitingManualDelivery({ ...pending, paymentStatus: "PENDING" })).toBe(false);
    expect(isAwaitingManualDelivery({ ...pending, fulfillmentProvider: "heartunlocks" })).toBe(false);
    expect(isAwaitingManualDelivery({ ...pending, hasDelivery: true })).toBe(false);
  });
});

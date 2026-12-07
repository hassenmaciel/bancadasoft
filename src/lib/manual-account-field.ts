// Produto de entrega MANUAL/ON_REQUEST sem produto do fornecedor: campo de
// conta opcional no checkout (Product.accountFieldLabel) e fila de entrega
// manual após o pagamento (fulfillment-engine.ts). Sem Prisma aqui: o mesmo
// módulo roda no servidor (createOrder, DTO, engine) e no bundle do checkout.
import type { DynamicField } from "./providers/automation";

export const MANUAL_ACCOUNT_FIELD_KEY = "username";
export const MANUAL_ACCOUNT_MIN_LENGTH = 3;
export const MANUAL_ACCOUNT_MAX_LENGTH = 80;
export const MANUAL_ACCOUNT_LABEL_MAX_LENGTH = 80;
// Rótulo do eco quando o Admin apagou o rótulo depois da compra.
export const MANUAL_ACCOUNT_FALLBACK_LABEL = "Conta informada";
// Mesmo valor que registerManualDelivery grava ao criar a entrega.
export const MANUAL_DELIVERY_PROVIDER = "manual";

// Evento visível ao cliente quando o pedido pago entra na fila manual.
export const MANUAL_QUEUE_EVENT_NOTE = "Pagamento confirmado. Pedido aguardando entrega manual pela equipe.";
export const MANUAL_PENDING_STATE_LABEL = "Pedido recebido — entrega manual em andamento";
export const MANUAL_PENDING_GUEST_MESSAGE = "Pagamento confirmado. Seu pedido está na fila de entrega manual.";
// Acompanhamento do visitante no resumo do checkout. Nenhum e-mail sai antes
// da entrega (sendDeliveryEmail só envia o pedido DELIVERED): não prometer e-mail.
export const MANUAL_GUEST_TRACKING_TEXT = "Pela página do pedido (guarde o link)";

export type ManualRuleSubject = {
  deliveryType: string;
  // Todas as linhas de ProviderProduct do produto, inclusive inativas.
  // Contagem desconhecida (undefined) nunca vale como zero.
  providerProductCount: number | undefined;
  variantCount: number | undefined;
  // OrderItem.providerProductId; ausente/null antes do pedido existir.
  itemProviderProductId?: string | null;
};

// As 4 condições, todas obrigatórias. Qualquer vínculo (mesmo inativo) ou
// variante mantém o produto no caminho atual do fornecedor.
export function isManualWithoutProvider(subject: ManualRuleSubject) {
  return (
    (subject.deliveryType === "MANUAL" || subject.deliveryType === "ON_REQUEST") &&
    subject.providerProductCount === 0 &&
    subject.variantCount === 0 &&
    !subject.itemProviderProductId
  );
}

export const normalizeAccountFieldLabel = (label: string | null | undefined) => {
  const value = typeof label === "string" ? label.trim() : "";
  return value || null;
};

export function manualAccountField(label: string | null | undefined): DynamicField | null {
  const normalized = normalizeAccountFieldLabel(label);
  if (!normalized) return null;
  return {
    key: MANUAL_ACCOUNT_FIELD_KEY,
    label: normalized,
    type: "text",
    required: true,
    placeholder: normalized,
    validation: { minLength: MANUAL_ACCOUNT_MIN_LENGTH, maxLength: MANUAL_ACCOUNT_MAX_LENGTH },
    providerFieldName: MANUAL_ACCOUNT_FIELD_KEY,
    position: 0,
    sensitive: false,
    customerVisible: true,
  };
}

export class ManualAccountFieldError extends Error {
  constructor(public readonly label: string) {
    super("INVALID_ACCOUNT_FIELD");
    this.name = "ManualAccountFieldError";
  }
}

export const manualAccountErrorMessage = (label: string) =>
  `Informe o ${label} (${MANUAL_ACCOUNT_MIN_LENGTH} a ${MANUAL_ACCOUNT_MAX_LENGTH} caracteres, sem quebra de linha).`;

const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;

export function isValidManualAccountValue(value: string) {
  return (
    value.length >= MANUAL_ACCOUNT_MIN_LENGTH &&
    value.length <= MANUAL_ACCOUNT_MAX_LENGTH &&
    !CONTROL_CHARACTERS.test(value)
  );
}

// Apara as pontas e valida; lança ManualAccountFieldError (400 no checkout).
export function validateManualAccountValue(raw: unknown, label: string) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!isValidManualAccountValue(value)) throw new ManualAccountFieldError(label);
  return value;
}

export const manualAccountConfirmationText = (value: string, label: string) =>
  `Confirmo que ${value} é o ${label}. Créditos enviados para conta errada não podem ser estornados.`;

// Envio do checkout: sem campo de conta não bloqueia; com campo, exige valor
// válido e a caixa de confirmação marcada (o servidor revalida o valor).
export const canSubmitManualAccount = (state: { required: boolean; value: string; confirmed: boolean }) =>
  !state.required || (isValidManualAccountValue(state.value.trim()) && state.confirmed);

// Prazo exibido no estado "Pedido recebido" (Product.deliveryEstimate).
export const manualPendingEstimateText = (estimate: string | null | undefined) => {
  const value = typeof estimate === "string" ? estimate.trim() : "";
  return value ? `Prazo: ${value}.` : "Faremos a entrega o quanto antes.";
};

// Pedido pago na fila manual: entrega "manual" ainda sem conteúdo.
export function isAwaitingManualDelivery(state: {
  orderStatus: string;
  paymentStatus?: string | null;
  fulfillmentProvider?: string | null;
  hasDelivery: boolean;
}) {
  return (
    state.paymentStatus === "PAID" &&
    state.orderStatus !== "DELIVERED" &&
    state.orderStatus !== "CANCELLED" &&
    state.fulfillmentProvider === MANUAL_DELIVERY_PROVIDER &&
    !state.hasDelivery
  );
}

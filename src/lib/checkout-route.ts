import { NextResponse } from "next/server";
import { checkoutSchema } from "./checkout-schema";
import { orderDto } from "./dto";
import { AsaasClientError } from "./payments/asaas-client";
import { PixPaymentReconciliationRequiredError } from "./payments/types";
import { ASAAS_RESPONSE_HEADERS, type AsaasResponseMeta } from "./payments/asaas-response-meta";
import { IncompleteCheckoutIdentityError } from "./checkout-identity";
import { CheckoutQuantityError } from "./checkout-quantity";
import { ManualAccountFieldError, manualAccountErrorMessage } from "./manual-account-field";
import { BALANCE_TOPUP_BLOCKED_MESSAGE, INVALID_TOPUP_AMOUNT_MESSAGE, PIX_PRICE_UNAVAILABLE_MESSAGE } from "./commercial-pricing";

type CreateOrder = (
  input: ReturnType<typeof checkoutSchema.parse>,
) => Promise<
  | { order: Parameters<typeof orderDto>[0]; deliveryAccessToken: string }
  | undefined
>;
type SafeLog = (message: string, context: Record<string, unknown>) => void;

// Metadados da resposta: copia campo a campo (e só os headers da lista fixa),
// para que nada além do permitido entre no log mesmo se o objeto crescer.
function safeResponseMeta(meta: AsaasResponseMeta | null) {
  if (!meta) return null;
  const headers: AsaasResponseMeta["headers"] = {};
  for (const name of ASAAS_RESPONSE_HEADERS) if (typeof meta.headers[name] === "string") headers[name] = meta.headers[name];
  return { headers, bodyBytes: meta.bodyBytes, bodySnippet: meta.bodySnippet, durationMs: meta.durationMs, partialResponse: meta.partialResponse };
}

// Campos permitidos no log: o nome e o código do erro, o status HTTP, a etapa
// da chamada à Asaas e errors[] já sanitizado (code/description, sem dados do
// cliente) e os metadados da resposta (headers da lista fixa, tamanho, trecho
// sanitizado de corpo de erro não JSON, duração). Nunca o corpo de sucesso,
// outros headers, a chave ou o input do checkout.
function safeCheckoutError(error: unknown) {
  if (error instanceof AsaasClientError)
    return {
      type: error.name,
      code: error.message,
      status: error.status,
      asaasStage: error.stage,
      asaasErrors: error.providerErrors.map(({ code, description }) => ({ code, description })),
      asaasResponse: safeResponseMeta(error.response),
    };
  if (error instanceof PixPaymentReconciliationRequiredError)
    return {
      type: error.name,
      code: "CHECKOUT_INTERNAL_ERROR",
      status: null,
      asaasStage: error.stage,
      asaasReason: error.providerCode,
      asaasErrors: error.providerErrors.map(({ code, description }) => ({ code, description })),
      asaasResponse: safeResponseMeta(error.providerResponse),
    };
  if (error instanceof Error)
    return { type: error.name, code: "CHECKOUT_INTERNAL_ERROR", status: null };
  return { type: "UnknownError", code: "CHECKOUT_INTERNAL_ERROR", status: null };
}

export async function handleCheckoutRequest(
  request: Request,
  create: CreateOrder,
  log: SafeLog = (message, context) => console.error(message, context),
) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "Dados de checkout inválidos.",
        code: "INVALID_CHECKOUT",
      },
      { status: 400 },
    );
  }

  const parsed = checkoutSchema.safeParse(body);
  if (!parsed.success)
    return NextResponse.json(
      {
        ok: false,
        error: "Dados de checkout inválidos.",
        code: "INVALID_CHECKOUT",
      },
      { status: 400 },
    );

  try {
    const result = await create(parsed.data);
    if (!result?.order)
      return NextResponse.json(
        {
          ok: false,
          error: "Produto temporariamente indisponível.",
          code: "PRODUCT_UNAVAILABLE",
        },
        { status: 409 },
      );

    return NextResponse.json(
      {
        ok: true,
        data: orderDto(result.order, { includeDelivery: false }),
        deliveryAccessToken: result.deliveryAccessToken,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof Error && error.message === "LOGIN_REQUIRED_FOR_BALANCE")
      return NextResponse.json({ ok: false, error: "Faça login para usar saldo como pagamento.", code: "LOGIN_REQUIRED_FOR_BALANCE" }, { status: 401 });
    if (error instanceof Error && error.message === "BALANCE_PERMISSION_REQUIRED")
      return NextResponse.json({ ok: false, error: "A sua conta não tem permissão para usar saldo como pagamento.", code: "BALANCE_PERMISSION_REQUIRED" }, { status: 403 });
    if (error instanceof Error && error.message === "PIX_NOT_ALLOWED_FOR_TIER")
      return NextResponse.json({ ok: false, error: "Seu saldo cobre esta compra: conclua o pagamento com saldo.", code: "PIX_NOT_ALLOWED_FOR_TIER" }, { status: 403 });
    if (error instanceof Error && error.message === "PIX_PRICE_UNAVAILABLE_FOR_TIER")
      return NextResponse.json({ ok: false, error: PIX_PRICE_UNAVAILABLE_MESSAGE, code: "PIX_PRICE_UNAVAILABLE_FOR_TIER" }, { status: 422 });
    if (error instanceof Error && error.message === "BALANCE_PAYMENT_NOT_ALLOWED")
      return NextResponse.json({ ok: false, error: "Este produto não pode ser pago com saldo.", code: "BALANCE_PAYMENT_NOT_ALLOWED" }, { status: 422 });
    if (error instanceof Error && error.message === "INSUFFICIENT_BALANCE")
      return NextResponse.json({ ok: false, error: "Saldo insuficiente para completar a compra.", code: "INSUFFICIENT_BALANCE" }, { status: 402 });
    if (error instanceof Error && error.message === "LOGIN_REQUIRED_FOR_PRICE")
      return NextResponse.json({ ok: false, error: "Entre para consultar o preço e concluir a compra.", code: "LOGIN_REQUIRED" }, { status: 401 });
    if (error instanceof Error && error.message === "INVALID_TOPUP_AMOUNT")
      return NextResponse.json({ ok: false, error: INVALID_TOPUP_AMOUNT_MESSAGE, code: "INVALID_TOPUP_AMOUNT" }, { status: 422 });
    if (error instanceof Error && error.message === "BALANCE_TOPUP_BLOCKED")
      return NextResponse.json({ ok: false, error: BALANCE_TOPUP_BLOCKED_MESSAGE, code: "BALANCE_TOPUP_BLOCKED" }, { status: 403 });
    if (error instanceof Error && error.message === "BALANCE_NOT_ENABLED")
      return NextResponse.json({ ok: false, error: "O uso de saldo ainda não está habilitado para a sua conta. Fale com o suporte.", code: "BALANCE_NOT_ENABLED" }, { status: 403 });
    if (error instanceof IncompleteCheckoutIdentityError)
      return NextResponse.json(
        {
          ok: false,
          error: "Complete os dados faltantes do seu cadastro para continuar.",
          code: "MISSING_CUSTOMER_FIELDS",
          missing: error.missing,
        },
        { status: 422 },
      );
    if (error instanceof CheckoutQuantityError)
      return NextResponse.json(
        {
          ok: false,
          error: `Quantidade inválida: escolha de ${error.min} a ${error.max}.`,
          code: "INVALID_QUANTITY",
        },
        { status: 400 },
      );
    if (error instanceof ManualAccountFieldError)
      return NextResponse.json(
        { ok: false, error: manualAccountErrorMessage(error.label), code: "INVALID_ACCOUNT_FIELD" },
        { status: 400 },
      );
    if (error instanceof Error && error.message === "INVALID_CUSTOMER_DATA")
      return NextResponse.json(
        { ok: false, error: "Revise os dados informados e tente novamente.", code: "INVALID_CUSTOMER_DATA" },
        { status: 400 },
      );
    log("[checkout] Falha ao gerar PIX.", {
      stage: "create_order",
      ...safeCheckoutError(error),
    });
    return NextResponse.json(
      {
        ok: false,
        error: "Não foi possível gerar o PIX agora. Tente novamente em instantes.",
        code: "CHECKOUT_UNAVAILABLE",
      },
      { status: 500 },
    );
  }
}
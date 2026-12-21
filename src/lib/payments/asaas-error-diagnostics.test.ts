import { describe, expect, it, vi } from "vitest";
import { handleCheckoutRequest } from "../checkout-route";
import { AsaasClient, AsaasClientError } from "./asaas-client";
import { AsaasPaymentProvider } from "./asaas";
import { asaasErrorDetails, ASAAS_ERROR_MAX_TEXT, sanitizeAsaasErrorText } from "./asaas-error-details";
import { ASAAS_SANDBOX_URL, testAsaasConnection } from "./asaas-diagnostics";
import { PixPaymentReconciliationRequiredError } from "./types";

// Sentinelas: nada disto pode aparecer em log nem no diagnóstico.
const API_KEY = "$aact_prod_000SENTINELKEYabcdefghijklmnopqrstuvwxyz0123456789";
const CPF = "52998224725";
const CPF_FORMATTED = "529.982.247-25";
const EMAIL = "cliente.sentinela@example.test";
const PHONE = "5511987654321";
const NAME = "Fulana Sentinela";
const BALANCE = "BODY-SENTINEL-BALANCE";
const SENTINELS = [API_KEY, "SENTINELKEY", CPF, CPF_FORMATTED, EMAIL, PHONE, NAME, BALANCE];

const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const expectClean = (value: unknown) => {
  const text = JSON.stringify(value);
  for (const sentinel of SENTINELS) expect(text).not.toContain(sentinel);
};
const leakyErrors = {
  errors: [
    { code: "invalid_customer", description: `O cliente ${NAME} (CPF ${CPF_FORMATTED}, ${EMAIL}, tel ${PHONE}) é inválido.`, customer: { cpfCnpj: CPF } },
    { code: "invalid_action", description: `Chave ${API_KEY} sem permissão.` },
  ],
  customer: { email: EMAIL, cpfCnpj: CPF },
  access_token: API_KEY,
};
const input = { orderId: "order-test", amountCents: 1500, expiresAt: new Date("2026-12-22T12:00:00Z"), customer: { internalId: "user-test", name: NAME, email: EMAIL, cpfCnpj: CPF, mobilePhone: PHONE } };

describe("sanitização de errors[] da Asaas", () => {
  it("mantém só code e description e mascara dados pessoais e segredos", () => {
    const details = asaasErrorDetails(leakyErrors);
    expect(details).toHaveLength(2);
    for (const detail of details) expect(Object.keys(detail).sort()).toEqual(["code", "description"]);
    expect(details[0].code).toBe("invalid_customer");
    expect(details[0].description).toContain("[e-mail]");
    expect(details[0].description).toContain("[número]");
    expect(details[1].description).toContain("[chave]");
    expect(asaasErrorDetails(leakyErrors, [NAME])[0].description).toContain("[dado do cliente]");
    expectClean(asaasErrorDetails(leakyErrors, [NAME]));
  });

  it("limita a 5 itens e 200 caracteres por texto", () => {
    const many = { errors: Array.from({ length: 9 }, (_, index) => ({ code: `code_${index}`, description: "x".repeat(500) })) };
    const details = asaasErrorDetails(many);
    expect(details).toHaveLength(5);
    for (const detail of details) expect(detail.description!.length).toBeLessThanOrEqual(ASAAS_ERROR_MAX_TEXT);
  });

  it("descarta code fora do formato seguro e entradas que não são objeto", () => {
    expect(asaasErrorDetails({ errors: [{ code: "<script>", description: "ok" }, "texto solto", null] })).toEqual([{ code: null, description: "ok" }]);
    expect(asaasErrorDetails("<html>404</html>")).toEqual([]);
    expect(sanitizeAsaasErrorText(42)).toBeNull();
  });
});

describe("AsaasClient e etapas da chamada", () => {
  it("guarda errors[] sanitizado sem mudar status, código nem providerCodes", async () => {
    const client = new AsaasClient(API_KEY, { fetcher: vi.fn(async () => json(leakyErrors, 400)) });
    const error = await client.request("/payments", { method: "POST" }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AsaasClientError);
    const asaasError = error as AsaasClientError;
    expect(asaasError).toMatchObject({ status: 400, message: "ASAAS_HTTP_400", providerCodes: ["invalid_customer", "invalid_action"], providerReason: null, stage: null });
    expect(asaasError.providerErrors).toHaveLength(2);
    // Sem os valores do cliente (o client não os conhece), só as máscaras genéricas.
    const text = JSON.stringify(asaasError.providerErrors);
    for (const sentinel of [API_KEY, "SENTINELKEY", CPF, CPF_FORMATTED, EMAIL, PHONE]) expect(text).not.toContain(sentinel);
  });

  it.each([
    ["POST /customers", { ...input, customer: { ...input.customer } }, "/customers"],
    ["POST /payments", { ...input, customer: { ...input.customer, externalCustomerId: "cus_existing" } }, "/payments"],
  ] as const)("marca a etapa %s e mascara os dados do cliente", async (stage, pixInput, failingPath) => {
    const fetcher = vi.fn<typeof fetch>(async (url) => (String(url).endsWith(failingPath) ? json(leakyErrors, 400) : json({ id: "cus_new" }, 200)));
    const provider = new AsaasPaymentProvider(new AsaasClient(API_KEY, { fetcher }));
    const error = (await provider.createPixPayment(pixInput).catch((cause: unknown) => cause)) as AsaasClientError;
    expect(error).toBeInstanceOf(AsaasClientError);
    expect(error.stage).toBe(stage);
    expect(error.status).toBe(400);
    expect(error.providerErrors[0].description).toContain("[dado do cliente]");
    expectClean(error.providerErrors);
  });

  it("timeout no POST /payments vira o mesmo ASAAS_TIMEOUT, agora com a etapa", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => { const abort = new Error("aborted"); abort.name = "AbortError"; throw abort; });
    const provider = new AsaasPaymentProvider(new AsaasClient(API_KEY, { fetcher }));
    const error = (await provider.createPixPayment({ ...input, customer: { ...input.customer, externalCustomerId: "cus_existing" } }).catch((cause: unknown) => cause)) as AsaasClientError;
    expect(error).toMatchObject({ status: null, message: "ASAAS_TIMEOUT", stage: "POST /payments", providerErrors: [] });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("falha no QR Code mantém o retry e leva etapa e errors[] na reconciliação", async () => {
    const pixNotReady = { errors: [{ code: "pix_not_ready", description: `QR Code Pix temporariamente indisponível para ${EMAIL}` }] };
    const fetcher = vi.fn<typeof fetch>(async (url) => (String(url).endsWith("/payments") ? json({ id: "pay_test", status: "PENDING" }, 200) : json(pixNotReady, 400)));
    const wait = vi.fn(async () => undefined);
    const provider = new AsaasPaymentProvider(new AsaasClient(API_KEY, { fetcher }), { maxAttempts: 3, wait });
    const error = (await provider.createPixPayment({ ...input, customer: { ...input.customer, externalCustomerId: "cus_existing" } }).catch((cause: unknown) => cause)) as PixPaymentReconciliationRequiredError;
    expect(error).toBeInstanceOf(PixPaymentReconciliationRequiredError);
    expect(error).toMatchObject({ externalPaymentId: "pay_test", externalCustomerId: "cus_existing", providerCode: "PIX_NOT_READY", stage: "GET /payments/{id}/pixQrCode" });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(wait).toHaveBeenCalledTimes(2);
    expect(error.providerErrors[0].code).toBe("pix_not_ready");
    expectClean(error.providerErrors);
  });
});

describe("log do checkout", () => {
  const request = () => new Request("http://localhost/api/checkout", { method: "POST", body: JSON.stringify({}) });
  const validInput = { productId: "product-test", name: NAME, email: EMAIL, cpfCnpj: CPF, whatsapp: PHONE, deliveryAccessToken: "isolated-delivery-token-with-32-characters" };
  const checkoutRequest = () => new Request("http://localhost/api/checkout", { method: "POST", body: JSON.stringify(validInput) });

  it("registra etapa e errors[] da Asaas sem segredos e sem dados do cliente; a resposta não muda", async () => {
    const asaasError = new AsaasClientError(400, "ASAAS_HTTP_400", ["invalid_customer"], null, asaasErrorDetails(leakyErrors, [NAME]));
    asaasError.stage = "POST /payments";
    const log = vi.fn();
    const response = await handleCheckoutRequest(checkoutRequest(), vi.fn(async () => { throw asaasError; }), log);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "Não foi possível gerar o PIX agora. Tente novamente em instantes.", code: "CHECKOUT_UNAVAILABLE" });
    expect(log).toHaveBeenCalledOnce();
    const [message, context] = log.mock.calls[0];
    expect(message).toBe("[checkout] Falha ao gerar PIX.");
    expect(context).toMatchObject({ stage: "create_order", type: "AsaasClientError", code: "ASAAS_HTTP_400", status: 400, asaasStage: "POST /payments" });
    expect(context.asaasErrors).toHaveLength(2);
    expect(Object.keys(context).sort()).toEqual(["asaasErrors", "asaasResponse", "asaasStage", "code", "stage", "status", "type"]);
    expectClean(log.mock.calls);
  });

  it("registra a reconciliação do QR Code com etapa e motivo", async () => {
    const error = new PixPaymentReconciliationRequiredError("pay_test", "cus_test", "PIX_NOT_READY", "GET /payments/{id}/pixQrCode", [{ code: "pix_not_ready", description: "QR Code indisponível" }]);
    const log = vi.fn();
    const response = await handleCheckoutRequest(checkoutRequest(), vi.fn(async () => { throw error; }), log);
    expect(response.status).toBe(500);
    expect(log.mock.calls[0][1]).toMatchObject({ code: "CHECKOUT_INTERNAL_ERROR", asaasStage: "GET /payments/{id}/pixQrCode", asaasReason: "PIX_NOT_READY", asaasErrors: [{ code: "pix_not_ready", description: "QR Code indisponível" }] });
    expectClean(log.mock.calls);
  });

  it("erro genérico continua com o mesmo formato de log", async () => {
    const log = vi.fn();
    const response = await handleCheckoutRequest(checkoutRequest(), vi.fn(async () => { throw new Error(`falha com ${EMAIL} ${CPF}`); }), log);
    expect(log.mock.calls[0][1]).toEqual({ stage: "create_order", type: "Error", code: "CHECKOUT_INTERNAL_ERROR", status: null });
    expectClean(log.mock.calls);
  });

  it("checkout inválido não registra nada", async () => {
    const log = vi.fn();
    expect((await handleCheckoutRequest(request(), vi.fn(), log)).status).toBe(400);
    expect(log).not.toHaveBeenCalled();
  });
});

describe("diagnóstico do Admin", () => {
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PAYMENT_PROVIDER: "asaas", ASAAS_ENV: "sandbox", ASAAS_BASE_URL: ASAAS_SANDBOX_URL, ASAAS_API_KEY: API_KEY, ASAAS_WEBHOOK_TOKEN: "test-only-webhook" };
  const head = () => new Response(null, { status: 401 });

  it("mostra code e description do erro da consulta de saldo, sanitizados", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(head()).mockResolvedValueOnce(json(leakyErrors, 404));
    const result = await testAsaasConnection(env, fetcher);
    expect(result).toMatchObject({ ok: false, httpStatus: 404, reason: "HTTP_ERROR", responseFormat: "JSON" });
    expect(result.providerErrors.map((item) => item.code)).toEqual(["invalid_customer", "invalid_action"]);
    expect(JSON.stringify(result)).not.toContain(API_KEY);
    expect(JSON.stringify(result)).not.toContain(EMAIL);
    expect(JSON.stringify(result)).not.toContain(CPF_FORMATTED);
  });

  it("corpo que não é JSON: sem errors[], com o formato e só o trecho sanitizado", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(head()).mockResolvedValueOnce(new Response(`<html>The page could not be found ${EMAIL}</html>`, { status: 404, headers: { "content-type": "text/html" } }));
    const result = await testAsaasConnection(env, fetcher);
    expect(result).toMatchObject({ httpStatus: 404, responseFormat: "NOT_JSON", providerErrors: [] });
    // Desde fix/asaas-response-headers, o trecho sanitizado do corpo de erro não JSON entra no diagnóstico.
    expect(result.responseMeta?.bodySnippet).toBe("<html>The page could not be found [e-mail]</html>");
    expectClean(result);
  });

  it("com 200 o corpo (saldo) não é lido", async () => {
    const ok = new Response(JSON.stringify({ balance: BALANCE }), { status: 200 });
    const text = vi.spyOn(ok, "text");
    const fetcher = vi.fn().mockResolvedValueOnce(head()).mockResolvedValueOnce(ok);
    const result = await testAsaasConnection(env, fetcher);
    expect(result).toMatchObject({ ok: true, providerErrors: [], responseFormat: null });
    expect(text).not.toHaveBeenCalled();
    expectClean(result);
  });
});

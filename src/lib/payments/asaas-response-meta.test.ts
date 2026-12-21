import { describe, expect, it, vi } from "vitest";
import { handleCheckoutRequest } from "../checkout-route";
import { AsaasClient, AsaasClientError } from "./asaas-client";
import { AsaasPaymentProvider } from "./asaas";
import { ASAAS_BODY_SNIPPET_MAX, ASAAS_RESPONSE_HEADERS, asaasResponseMeta, pickAsaasResponseHeaders, type AsaasResponseMeta } from "./asaas-response-meta";
import { ASAAS_SANDBOX_URL, testAsaasConnection } from "./asaas-diagnostics";
import { PixPaymentReconciliationRequiredError } from "./types";

// Sentinelas: nada disto pode aparecer no log nem no diagnóstico.
const API_KEY = "$aact_prod_000SENTINELKEYabcdefghijklmnopqrstuvwxyz0123456789";
const CPF = "52998224725";
const EMAIL = "cliente.sentinela@example.test";
const PHONE = "5511987654321";
const NAME = "Fulana Sentinela";
const BALANCE = "BODY-SENTINEL-BALANCE";
const COOKIE = "session=COOKIE-SENTINEL";
const SECRET_HEADER = "HEADER-SENTINEL";
const SENTINELS = [API_KEY, "SENTINELKEY", CPF, EMAIL, PHONE, NAME, BALANCE, "COOKIE-SENTINEL", SECRET_HEADER];
const expectClean = (value: unknown) => {
  const text = JSON.stringify(value);
  for (const sentinel of SENTINELS) expect(text).not.toContain(sentinel);
};

// Headers da lista fixa + vários que NUNCA podem sair.
const responseHeaders = (contentType: string) => ({
  server: "Vercel",
  "cf-ray": "8f1a2b3c4d5e6f70-GRU",
  "cf-cache-status": "DYNAMIC",
  "content-type": contentType,
  via: "1.1 varnish",
  "x-request-id": "3f0b6c1e-1111-4222-8333-944455556666",
  "retry-after": "30",
  "set-cookie": COOKIE,
  authorization: `Bearer ${SECRET_HEADER}`,
  access_token: API_KEY,
  "x-vercel-id": `gru1::${SECRET_HEADER}`,
  "x-forwarded-for": "203.0.113.10",
});
const html = `<!doctype html><html><body>404: NOT_FOUND ${EMAIL} ${API_KEY} cpf ${CPF} tel ${PHONE} ${"x".repeat(400)}</body></html>`;
const input = { orderId: "order-test", amountCents: 1500, expiresAt: new Date("2026-12-22T12:00:00Z"), customer: { internalId: "user-test", name: NAME, email: EMAIL, cpfCnpj: CPF, mobilePhone: PHONE, externalCustomerId: "cus_existing" } };
const allowed = new Set<string>(ASAAS_RESPONSE_HEADERS);
const expectOnlyAllowedHeaders = (meta: AsaasResponseMeta | null | undefined) => {
  expect(meta).toBeTruthy();
  for (const name of Object.keys(meta!.headers)) expect(allowed.has(name)).toBe(true);
};
// Corta quando o sinal aborta, como o fetch real.
const abortable = (signal: AbortSignal | null | undefined, then?: () => Response) =>
  new Promise<Response>((resolve, reject) => {
    if (then) resolve(then());
    signal?.addEventListener("abort", () => { const error = new Error("aborted"); error.name = "AbortError"; reject(error); });
  });

describe("lista fixa de headers", () => {
  it("só copia server, cf-ray, cf-cache-status, content-type, via, x-request-id e retry-after", () => {
    const picked = pickAsaasResponseHeaders(new Headers(responseHeaders("text/html")));
    expect(Object.keys(picked).sort()).toEqual([...ASAAS_RESPONSE_HEADERS].sort());
    expect(picked).toMatchObject({ server: "Vercel", "cf-ray": "8f1a2b3c4d5e6f70-GRU", "x-request-id": "3f0b6c1e-1111-4222-8333-944455556666", "retry-after": "30" });
    expectClean(picked);
  });

  it("mascara chave e e-mail e omite valor com caracteres estranhos", () => {
    const picked = pickAsaasResponseHeaders(new Headers({ server: `proxy ${API_KEY}`, via: `1.1 ${EMAIL}`, "x-request-id": "<script>" }));
    expect(picked.server).toContain("[chave]");
    expect(picked.via).toContain("[e-mail]");
    expect(picked["x-request-id"]).toBe("[omitido]");
    expectClean(picked);
  });

  it("corpo de sucesso nunca vira trecho", () => {
    const meta = asaasResponseMeta({ response: new Response(null, { status: 200, headers: { "content-type": "text/html" } }), bodyText: `<html>${BALANCE}</html>`, durationMs: 5, timedOut: false });
    expect(meta.bodySnippet).toBeNull();
    expectClean(meta);
  });
});

describe("AsaasClient registra quem respondeu", () => {
  it("404 em HTML: headers da lista, tamanho, trecho sanitizado de até 120 caracteres e duração", async () => {
    const client = new AsaasClient(API_KEY, { fetcher: vi.fn(async () => new Response(html, { status: 404, headers: responseHeaders("text/html; charset=utf-8") })) });
    const error = (await client.request("/finance/balance").catch((cause: unknown) => cause)) as AsaasClientError;
    expect(error).toMatchObject({ status: 404, message: "ASAAS_HTTP_404" });
    expectOnlyAllowedHeaders(error.response);
    expect(error.response!.headers.server).toBe("Vercel");
    expect(error.response!.bodyBytes).toBe(Buffer.byteLength(html, "utf8"));
    expect(error.response!.bodySnippet).toContain("404: NOT_FOUND");
    expect(error.response!.bodySnippet!.length).toBeLessThanOrEqual(ASAAS_BODY_SNIPPET_MAX);
    expect(typeof error.response!.durationMs).toBe("number");
    expect(error.response!.partialResponse).toBeNull();
    expectClean(error.response);
  });

  it("404 em JSON: sem trecho do corpo, só os errors[] do PR anterior", async () => {
    const client = new AsaasClient(API_KEY, { fetcher: vi.fn(async () => new Response(JSON.stringify({ errors: [{ code: "not_found", description: "Recurso não encontrado" }] }), { status: 404, headers: responseHeaders("application/json") })) });
    const error = (await client.request("/payments").catch((cause: unknown) => cause)) as AsaasClientError;
    expect(error.response!.bodySnippet).toBeNull();
    expect(error.providerErrors).toEqual([{ code: "not_found", description: "Recurso não encontrado" }]);
    expectClean(error.response);
  });

  it("timeout antes dos headers: mesmo ASAAS_TIMEOUT, resposta parcial = false", async () => {
    const client = new AsaasClient(API_KEY, { timeoutMs: 20, fetcher: vi.fn(async (_url, init) => abortable(init?.signal)) });
    const error = (await client.request("/payments", { method: "POST" }).catch((cause: unknown) => cause)) as AsaasClientError;
    expect(error).toMatchObject({ status: null, message: "ASAAS_TIMEOUT" });
    expect(error.response).toMatchObject({ partialResponse: false, bodyBytes: null, bodySnippet: null, headers: {} });
    expect(error.response!.durationMs).toBeGreaterThanOrEqual(15);
  });

  it("timeout depois dos headers: o código continua o de antes (ASAAS_INVALID_JSON) e resposta parcial = true", async () => {
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = new ReadableStream({ start(controller) { init?.signal?.addEventListener("abort", () => controller.error(Object.assign(new Error("aborted"), { name: "AbortError" }))); } });
      return new Response(body, { status: 200, headers: responseHeaders("application/json") });
    });
    const client = new AsaasClient(API_KEY, { timeoutMs: 20, fetcher: fetcher as unknown as typeof fetch });
    const error = (await client.request("/payments").catch((cause: unknown) => cause)) as AsaasClientError;
    expect(error).toMatchObject({ status: 200, message: "ASAAS_INVALID_JSON" });
    expect(error.response).toMatchObject({ partialResponse: true, bodyBytes: null, bodySnippet: null });
    expectOnlyAllowedHeaders(error.response);
    expectClean(error.response);
  });

  it("erro de rede: ASAAS_NETWORK_ERROR com duração e sem headers", async () => {
    const client = new AsaasClient(API_KEY, { fetcher: vi.fn(async () => { throw new TypeError("fetch failed"); }) });
    const error = (await client.request("/payments").catch((cause: unknown) => cause)) as AsaasClientError;
    expect(error).toMatchObject({ status: null, message: "ASAAS_NETWORK_ERROR" });
    expect(error.response).toMatchObject({ headers: {}, bodyBytes: null, bodySnippet: null, partialResponse: null });
  });

  it("sucesso não gera metadados nem muda o retorno", async () => {
    const client = new AsaasClient(API_KEY, { fetcher: vi.fn(async () => new Response(JSON.stringify({ balance: BALANCE }), { status: 200, headers: responseHeaders("application/json") })) });
    await expect(client.request("/finance/balance")).resolves.toEqual({ balance: BALANCE });
  });

  it("QR Code: a reconciliação carrega os metadados, com os dados do cliente mascarados", async () => {
    const page = `<html>${NAME} indisponível</html>`;
    const fetcher = vi.fn<typeof fetch>(async (url) => (String(url).endsWith("/payments") ? new Response(JSON.stringify({ id: "pay_test", status: "PENDING" }), { status: 200 }) : new Response(page, { status: 502, headers: responseHeaders("text/html") })));
    const provider = new AsaasPaymentProvider(new AsaasClient(API_KEY, { fetcher }), { wait: async () => undefined });
    const error = (await provider.createPixPayment(input).catch((cause: unknown) => cause)) as PixPaymentReconciliationRequiredError;
    expect(error).toBeInstanceOf(PixPaymentReconciliationRequiredError);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(error.providerResponse!.bodySnippet).toContain("[dado do cliente]");
    expectOnlyAllowedHeaders(error.providerResponse);
    expectClean(error.providerResponse);
  });
});

describe("log do checkout", () => {
  const validInput = { productId: "product-test", name: NAME, email: EMAIL, cpfCnpj: CPF, whatsapp: PHONE, deliveryAccessToken: "isolated-delivery-token-with-32-characters" };
  const checkoutRequest = () => new Request("http://localhost/api/checkout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(validInput) });

  it("só entram os campos e headers permitidos, mesmo se o objeto trouxer mais", async () => {
    const error = new AsaasClientError(404, "ASAAS_HTTP_404");
    error.stage = "POST /payments";
    // Simula um objeto "contaminado": header e campos fora da lista não podem sair.
    error.response = {
      headers: { server: "Vercel", "content-type": "text/html", authorization: SECRET_HEADER, access_token: API_KEY } as AsaasResponseMeta["headers"],
      bodyBytes: 512, bodySnippet: "404: NOT_FOUND", durationMs: 87, partialResponse: null,
      body: BALANCE, apiKey: API_KEY,
    } as AsaasResponseMeta;
    const log = vi.fn();
    const response = await handleCheckoutRequest(checkoutRequest(), vi.fn(async () => { throw error; }), log);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "Não foi possível gerar o PIX agora. Tente novamente em instantes.", code: "CHECKOUT_UNAVAILABLE" });
    const context = log.mock.calls[0][1];
    expect(Object.keys(context.asaasResponse).sort()).toEqual(["bodyBytes", "bodySnippet", "durationMs", "headers", "partialResponse"]);
    expect(context.asaasResponse).toEqual({ headers: { server: "Vercel", "content-type": "text/html" }, bodyBytes: 512, bodySnippet: "404: NOT_FOUND", durationMs: 87, partialResponse: null });
    expectClean(log.mock.calls);
  });

  it("timeout real do POST /payments chega ao log com duração e resposta parcial", async () => {
    const provider = new AsaasPaymentProvider(new AsaasClient(API_KEY, { timeoutMs: 20, fetcher: vi.fn(async (_url, init) => abortable(init?.signal)) }));
    const log = vi.fn();
    await handleCheckoutRequest(checkoutRequest(), async () => { await provider.createPixPayment(input); return undefined; }, log);
    expect(log.mock.calls[0][1]).toMatchObject({ code: "ASAAS_TIMEOUT", status: null, asaasStage: "POST /payments", asaasResponse: { partialResponse: false, headers: {} } });
    expectClean(log.mock.calls);
  });
});

describe("diagnóstico do Admin", () => {
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PAYMENT_PROVIDER: "asaas", ASAAS_ENV: "sandbox", ASAAS_BASE_URL: ASAAS_SANDBOX_URL, ASAAS_API_KEY: API_KEY, ASAAS_WEBHOOK_TOKEN: "test-only-webhook" };
  const head = () => new Response(null, { status: 401 });

  it("404 em HTML: mostra quem respondeu, sem outros headers e sem dados", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(head()).mockResolvedValueOnce(new Response(html, { status: 404, headers: responseHeaders("text/html") }));
    const result = await testAsaasConnection(env, fetcher);
    expect(result).toMatchObject({ httpStatus: 404, responseFormat: "NOT_JSON" });
    expectOnlyAllowedHeaders(result.responseMeta);
    expect(result.responseMeta!.headers.server).toBe("Vercel");
    expect(result.responseMeta!.bodySnippet).toContain("404: NOT_FOUND");
    expectClean(result);
  });

  it("200: só headers e duração; o corpo (saldo) não é lido", async () => {
    const ok = new Response(JSON.stringify({ balance: BALANCE }), { status: 200, headers: responseHeaders("application/json") });
    const text = vi.spyOn(ok, "text");
    const result = await testAsaasConnection(env, vi.fn().mockResolvedValueOnce(head()).mockResolvedValueOnce(ok));
    expect(result.ok).toBe(true);
    expect(text).not.toHaveBeenCalled();
    expect(result.responseMeta).toMatchObject({ bodyBytes: null, bodySnippet: null, partialResponse: null });
    expectOnlyAllowedHeaders(result.responseMeta);
    expectClean(result);
  });

  it("falha de rede: metadados sem headers", async () => {
    const result = await testAsaasConnection(env, vi.fn().mockResolvedValueOnce(head()).mockRejectedValueOnce(new TypeError("fetch failed")));
    expect(result.responseMeta).toMatchObject({ headers: {}, bodyBytes: null, bodySnippet: null, partialResponse: null });
  });
});

import { sanitizeAsaasErrorText } from "./asaas-error-details";

// Metadados da resposta da Asaas para descobrir QUEM respondeu (Asaas, CDN,
// proxy) e quanto demorou. Só entram: os headers da lista fixa abaixo, o
// tamanho do corpo, a duração e, em timeout, se houve resposta parcial. O
// trecho do corpo (120 caracteres sanitizados) só existe em resposta de ERRO
// cujo corpo é HTML ou não é JSON; corpo de sucesso nunca entra.
export const ASAAS_RESPONSE_HEADERS = ["server", "cf-ray", "cf-cache-status", "content-type", "via", "x-request-id", "retry-after"] as const;
export type AsaasResponseHeaderName = (typeof ASAAS_RESPONSE_HEADERS)[number];
export const ASAAS_BODY_SNIPPET_MAX = 120;
const HEADER_VALUE_MAX = 120;

export type AsaasResponseMeta = {
  headers: Partial<Record<AsaasResponseHeaderName, string>>;
  bodyBytes: number | null;
  bodySnippet: string | null;
  durationMs: number;
  // Só em timeout: true se os headers chegaram antes do corte, false se não.
  partialResponse: boolean | null;
};

// Valor de header: sem controles, até 120 caracteres, só caracteres comuns de
// header; chave $aact_ e e-mail são mascarados. Fora disso, o valor é omitido.
function sanitizeHeaderValue(value: string): string {
  const text = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\$?aact_[^\s"',;]*/gi, "[chave]")
    .replace(/[^\s@<>()"',;:]+@[^\s@<>()"',;:]+/g, "[e-mail]")
    .trim()
    .slice(0, HEADER_VALUE_MAX);
  return /^[A-Za-z0-9 ._:/;=,()+*\-"[\]]*$/.test(text) ? text : "[omitido]";
}

export function pickAsaasResponseHeaders(headers: Headers | null | undefined): AsaasResponseMeta["headers"] {
  const picked: AsaasResponseMeta["headers"] = {};
  if (!headers) return picked;
  for (const name of ASAAS_RESPONSE_HEADERS) {
    const value = headers.get(name);
    if (value !== null) picked[name] = sanitizeHeaderValue(value);
  }
  return picked;
}

const isJson = (text: string) => {
  try { JSON.parse(text); return true; } catch { return false; }
};

export function asaasResponseMeta(input: {
  response: Pick<Response, "ok" | "headers"> | null | undefined;
  bodyText: string | null;
  durationMs: number;
  timedOut: boolean;
}): AsaasResponseMeta {
  const { response, bodyText } = input;
  const contentType = response?.headers.get("content-type")?.toLowerCase() ?? "";
  const errorBody = !!response && !response.ok && typeof bodyText === "string" && bodyText.trim() !== "";
  const snippet = errorBody && (contentType.includes("text/html") || !isJson(bodyText!))
    ? sanitizeAsaasErrorText(bodyText)?.slice(0, ASAAS_BODY_SNIPPET_MAX) ?? null
    : null;
  return {
    headers: pickAsaasResponseHeaders(response?.headers),
    bodyBytes: typeof bodyText === "string" ? Buffer.byteLength(bodyText, "utf8") : null,
    bodySnippet: snippet,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    partialResponse: input.timedOut ? !!response : null,
  };
}

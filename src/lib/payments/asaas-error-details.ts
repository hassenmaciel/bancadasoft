// Detalhes de erro devolvidos pela Asaas em errors[], reduzidos ao que é seguro
// para log e para o diagnóstico do Admin: só code e description, no máximo
// MAX_ITEMS itens e MAX_TEXT caracteres por texto. Qualquer outro campo do corpo
// é ignorado (lista de campos permitidos), e a description passa por máscaras
// de e-mail, chave de API/token e sequências numéricas (CPF, CNPJ, telefone).
export type AsaasProviderErrorDetail = { code: string | null; description: string | null };

export const ASAAS_ERROR_MAX_ITEMS = 5;
export const ASAAS_ERROR_MAX_TEXT = 200;

const EMAIL = /[^\s@<>()"',;:]+@[^\s@<>()"',;:]+/g;
const API_KEY = /\$?aact_[^\s"',;]*/gi;
const LONG_TOKEN = /[A-Za-z0-9+/=_$-]{32,}/g;
// 8 ou mais dígitos, mesmo separados por ponto, traço, barra, espaço ou parênteses.
const LONG_NUMBER = /\(?\d(?:[\s.\-/()]*\d){7,}\)?/g;

const limit = (text: string) => (text.length > ASAAS_ERROR_MAX_TEXT ? text.slice(0, ASAAS_ERROR_MAX_TEXT) : text);

export function sanitizeAsaasErrorText(value: unknown, knownValues: readonly string[] = []): string | null {
  if (typeof value !== "string") return null;
  let text = value.slice(0, 2000).normalize("NFC").replace(/[\u0000-\u001f\u007f]+/g, " ");
  for (const known of knownValues) {
    const needle = known.trim();
    if (needle.length >= 3) text = text.split(needle).join("[dado do cliente]");
  }
  text = text
    .replace(API_KEY, "[chave]")
    .replace(EMAIL, "[e-mail]")
    .replace(LONG_TOKEN, "[token]")
    .replace(LONG_NUMBER, "[número]")
    .replace(/\s+/g, " ")
    .trim();
  return text ? limit(text) : null;
}

const safeCode = (value: unknown) =>
  typeof value === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(value) ? value : null;

export function asaasErrorDetails(body: unknown, knownValues: readonly string[] = []): AsaasProviderErrorDetail[] {
  if (!body || typeof body !== "object") return [];
  const errors = (body as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return [];
  return errors.slice(0, ASAAS_ERROR_MAX_ITEMS).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const { code, description } = item as { code?: unknown; description?: unknown };
    const detail = { code: safeCode(code), description: sanitizeAsaasErrorText(description, knownValues) };
    return detail.code || detail.description ? [detail] : [];
  });
}

// Reaplica as máscaras com valores conhecidos do cliente (nome, e-mail, CPF,
// telefone) quando o chamador os tem; os detalhes já chegam sanitizados.
export const redactAsaasErrorDetails = (details: readonly AsaasProviderErrorDetail[], knownValues: readonly string[]) =>
  details.map((detail) => ({ code: detail.code, description: sanitizeAsaasErrorText(detail.description, knownValues) }));

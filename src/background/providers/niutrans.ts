import { ProviderError } from "../../shared/errors";
import { t } from "../../shared/i18n";
import { TRANSLATION_ENDPOINTS } from "../../shared/provider-endpoints";
import type { NiuTransConfig, TranslateBatchRequest, TranslatorProvider, ValidationResult } from "../../shared/types";
import { API_TRANSLATION_TIMEOUT_MS, fetchWithTimeout, httpResponseError, readJsonBody } from "../provider-transport";
import { assertTranslationResponse } from "../translation-response";

const MAX_CHARS = 5000;

function language(code: string): string {
  const normalized = code.trim().toLowerCase().replaceAll("_", "-");
  if (/^zh-(tw|hk|mo|hant)(-|$)/.test(normalized)) return "cht";
  return normalized.split("-")[0];
}

function groupTexts(texts: string[]): string[][] {
  // NiuTrans separates items with newlines. Keep multiline inputs in their own
  // requests so a line break within one translation cannot shift later items.
  const groups: string[][] = [];
  let group: string[] = [];
  let length = 0;
  for (const text of texts) {
    if (text.length > MAX_CHARS) throw new ProviderError(t("niuTransRequestLimit"), "input-too-long");
    const multiline = /[\r\n]/.test(text);
    if (group.length && (multiline || length + 1 + text.length > MAX_CHARS)) {
      groups.push(group);
      group = [];
      length = 0;
    }
    if (multiline) groups.push([text]);
    else {
      length += (group.length ? 1 : 0) + text.length;
      group.push(text);
    }
  }
  if (group.length) groups.push(group);
  return groups;
}

function apiError(code: string): ProviderError {
  switch (code) {
    case "10001": return new ProviderError(t("niuTransRateLimited"), "rate-limited", 1000);
    case "10003": return new ProviderError(t("niuTransRequestLimit"), "input-too-long");
    case "13001":
    case "13002": return new ProviderError(t("niuTransAccessDenied"), "service-rejected");
    case "13007": return new ProviderError(t("niuTransUnsupportedLanguage"), "unsupported-language");
    case "13008": return new ProviderError(t("theRequestFailedTryAgainLaterOrSwitch", t("niuTrans"), code), "service-unavailable");
    default:
      // The API can echo credentials and source text. Only display numeric codes.
      const message = /^\d{5,6}$/.test(code)
        ? t("theApiRequestFailedCheckCredentialsQuotaOr", t("niuTrans"), code)
        : t("requestFailedTryAgain");
      return new ProviderError(message, "request-rejected");
  }
}

export class NiuTransProvider implements TranslatorProvider {
  constructor(private readonly config: NiuTransConfig) {}
  get id(): string { return this.config.id; }
  get label(): string { return this.config.label; }
  readonly maxTextLength = MAX_CHARS;

  validateConfig(): ValidationResult {
    return this.config.apiKey.trim() ? { ok: true } : { ok: false, message: t("apiKeyRequired") };
  }

  async translateBatch(request: TranslateBatchRequest, signal?: AbortSignal): Promise<string[]> {
    const validation = this.validateConfig();
    if (!validation.ok) throw new Error(validation.message);
    signal?.throwIfAborted();
    const from = language(request.sourceLang ?? "") || "auto";
    const to = language(request.targetLang);
    if (from === to) return [...request.texts];

    const translations: string[] = [];
    for (const group of groupTexts(request.texts)) {
      signal?.throwIfAborted();
      const response = await fetchWithTimeout(TRANSLATION_ENDPOINTS.niutrans, {
        method: "POST", credentials: "omit", redirect: "error", signal,
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ from, to, apikey: this.config.apiKey.trim(), src_text: group.join("\n") }).toString()
      }, API_TRANSLATION_TIMEOUT_MS, true);
      if (!response.ok) {
        const message = response.status === 429 ? t("niuTransRateLimited")
          : response.status === 401 || response.status === 403 ? t("niuTransAccessDenied")
          : t("theApiRequestFailedCheckCredentialsQuotaOr", t("niuTrans"), response.status);
        throw httpResponseError(response, message);
      }
      // This endpoint labels JSON as text/html, including HTTP 200 API errors.
      const payload = await readJsonBody<{ error_code?: unknown; tgt_text?: unknown }>(response, t("niuTrans"));
      if (payload?.error_code != null) {
        const code = String(payload.error_code);
        if (code === "13005" && from === "auto") {
          // Detected source and target are identical.
          translations.push(...group);
          continue;
        }
        throw apiError(code);
      }
      const result = payload?.tgt_text;
      const items = typeof result === "string" && group.length > 1 ? result.split(/\r?\n/) : [result];
      assertTranslationResponse(items, group.length);
      translations.push(...items);
    }
    return translations;
  }
}

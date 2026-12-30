import { t, htmlMessage } from "../shared/i18n";
import { BUILT_IN_PROVIDER_IDS } from "../shared/defaults";
import { escapeHtml } from "../shared/html";
import type { DualServiceProviderConfig, ExtensionSettings, ProviderConfig, TranslationApiOptions } from "../shared/types";
import { supportsServiceMode, translationApiOptions } from "../shared/translation-service";
import { TRANSLATION_ENDPOINTS } from "../shared/provider-endpoints";
import { providerIconMarkup } from "../shared/provider-icons";
import { DOUBAO_LAUNCH_ENDPOINT, DOUBAO_TRANSLATE_ENDPOINT } from "../shared/doubao";
import { isDoubaoProviderUnavailable } from "../shared/doubao-ui";
import { uiIconMarkup } from "../shared/ui-icons";
import { type ModelProvider, modelPresets } from "./provider-draft";

export function renderProviderMenuRow(provider: ProviderConfig, editingProviderId: string): string {
  const enabled = provider.enabled !== false;
  const unavailable = isDoubaoProviderUnavailable(provider);
  const builtIn = BUILT_IN_PROVIDER_IDS.has(provider.id);
  return `
    <div class="provider-menu-row" data-built-in="${builtIn}" role="group">
      <button
        class="provider-option"
        type="button"
        role="option"
        data-action="select"
        data-provider-id="${escapeHtml(provider.id)}"
        aria-selected="${provider.id === editingProviderId}"
        data-enabled="${enabled}"
        ${unavailable ? "disabled" : ""}
        title="${unavailable ? t("doubaoTranslationIsUnavailableInThisBrowser") : `${escapeHtml(provider.label)}${enabled ? "" : t("disabledEditable")}`}"
      >
        ${providerIconMarkup(provider)}
        <span class="provider-option-label">${escapeHtml(provider.label)}</span>
      </button>
      <button
        class="provider-enable"
        type="button"
        data-action="toggle"
        data-provider-id="${escapeHtml(provider.id)}"
        aria-pressed="${enabled}"
        title="${enabled ? t("disable") : t("enable")} ${escapeHtml(provider.label)}"
        aria-label="${enabled ? t("disable") : t("enable")} ${escapeHtml(provider.label)}"
      ></button>
      ${builtIn ? "" : `
        <button
          class="provider-delete"
          type="button"
          data-action="delete"
          data-provider-id="${escapeHtml(provider.id)}"
          title="${htmlMessage("delete", provider.label)}"
          aria-label="${htmlMessage("delete", provider.label)}"
        >${uiIconMarkup("trash")}</button>
      `}
    </div>
  `;
}

const FREE_TRANSLATION_ENDPOINTS: Record<DualServiceProviderConfig["type"], readonly string[]> = {
  "microsoft-web-translate": [TRANSLATION_ENDPOINTS.microsoftWeb],
  "google-web-translate": [TRANSLATION_ENDPOINTS.googleWebHtml, TRANSLATION_ENDPOINTS.googleWebDictionary],
  "tencent-transmart": [TRANSLATION_ENDPOINTS.tencentWeb],
  "yandex-web-translate": [TRANSLATION_ENDPOINTS.yandexWeb],
  "volcengine-web-translate": [TRANSLATION_ENDPOINTS.volcengineWeb],
  mymemory: [TRANSLATION_ENDPOINTS.myMemoryWeb]
};

const FIXED_API_ENDPOINTS: Partial<Record<DualServiceProviderConfig["type"], string>> = {
  "google-web-translate": TRANSLATION_ENDPOINTS.googleCloud,
  "yandex-web-translate": TRANSLATION_ENDPOINTS.yandexCloud,
  "volcengine-web-translate": TRANSLATION_ENDPOINTS.volcengineCloud,
  mymemory: TRANSLATION_ENDPOINTS.myMemoryApi
};

function renderProviderEndpoints(...endpoints: string[]): string {
  return `<dl class="provider-endpoints" data-role="provider-endpoints">
    <dt>${htmlMessage("translationApiEndpoint")}</dt>
    ${endpoints.map(endpoint => `<dd><code>${escapeHtml(endpoint)}</code></dd>`).join("")}
  </dl>`;
}

export function renderProviderFields(provider: ProviderConfig): string {
  const displayName = `<label>${htmlMessage("displayName")} <input data-field="label" type="text" value="${escapeHtml(provider.label)}" /></label>`;
  if (provider.type === "doubao-web") {
    return `
      <div class="grid">${displayName}</div>
      <div class="doubao-setup">
        <h3>${htmlMessage("doubao")}</h3>
        <p>${htmlMessage("signInToDoubaoInThisBrowserTo")}</p>
        <p>${htmlMessage("translationSendsYourSourceTextToDoubaoThe")}</p>
        ${renderProviderEndpoints(DOUBAO_TRANSLATE_ENDPOINT, DOUBAO_LAUNCH_ENDPOINT)}
        <div class="doubao-actions">
          <button type="button" data-action="open-doubao">${htmlMessage("openDoubaoAndSignIn")}</button>
          <button id="test" type="button" data-action="check-doubao">${htmlMessage("checkAgain")}</button>
        </div>
        <p data-role="doubao-status" role="status" aria-live="polite"></p>
        <p class="hint">${htmlMessage("ifYourSessionExpiresSignInAgainAnd")}</p>
      </div>`;
  }
  if (provider.type === "firefox-local") {
    return `<div class="grid">${displayName}</div><div data-local-model-control></div>`;
  }
  if (supportsServiceMode(provider)) {
    const api = translationApiOptions(provider);
    const fixedApiEndpoint = FIXED_API_ENDPOINTS[provider.type];
    const fields = provider.type === "microsoft-web-translate"
      ? [["endpoint", "Endpoint", "url"], ["apiKey", "API Key", "password"], ["region", t("azureRegionOptional"), "text"]]
      : provider.type === "tencent-transmart"
        ? [["endpoint", "Base URL", "url"], ["apiKey", "TokenHub API Key", "password"], ["model", t("translationModel"), "text"]]
        : provider.type === "yandex-web-translate"
          ? [["apiKey", "Yandex Cloud API Key", "password"], ["folderId", t("folderIdIfRequiredByYourAccount"), "text"]]
          : provider.type === "volcengine-web-translate"
            ? [["accessKeyId", "Access Key ID", "password"], ["secretAccessKey", "Secret Access Key", "password"], ["region", t("region"), "text"]]
            : [["apiKey", provider.type === "mymemory" ? "RapidAPI Key" : "Google Cloud API Key", "password"]];
    const apiLabel = { "microsoft-web-translate": "Microsoft Translator API（Azure）", "google-web-translate": "Google Cloud Translation API",
      "tencent-transmart": t("tencentTokenhubTranslationApi"), "yandex-web-translate": "Yandex Cloud Translate API",
      "volcengine-web-translate": t("volcengineMachineTranslationApi"), "mymemory": "MyMemory（RapidAPI）" }[provider.type];
    return `
      <div class="grid">
        ${displayName}
        <label>${htmlMessage("serviceMode")} <select data-field="serviceMode" aria-controls="translationFreeEndpoints translationApiFields">
          <option value="free" ${provider.serviceMode !== "api" ? "selected" : ""}>${htmlMessage("freeServiceDefault")}</option>
          <option value="api" ${provider.serviceMode === "api" ? "selected" : ""}>${htmlMessage("apiServiceOwnCredentials")}</option>
        </select></label>
      </div>
      <div id="translationFreeEndpoints" ${provider.serviceMode === "api" ? "hidden" : ""}>
        ${renderProviderEndpoints(...FREE_TRANSLATION_ENDPOINTS[provider.type])}
      </div>
      <div id="translationApiFields" ${provider.serviceMode !== "api" ? "hidden" : ""}>
        <p class="hint">${htmlMessage("yourProviderDeterminesQuotaAndPricingSwitchingBack", apiLabel)}</p>
        <div class="grid">${fields.map(([name, label, type]) => `<label>${label}<input data-api-field="${name}" type="${type}" value="${escapeHtml(api[name as keyof TranslationApiOptions] ?? "")}" autocomplete="off" /></label>`).join("")}</div>
        ${fixedApiEndpoint ? renderProviderEndpoints(fixedApiEndpoint) : ""}
      </div>
    `;
  }

  if (provider.type === "deepl") {
    return `
      <div class="grid">
        ${displayName}
        <label>API Key <input data-field="apiKey" type="password" value="${escapeHtml(provider.apiKey)}" autocomplete="off" /></label>
        <label>${htmlMessage("deepLEndpointLabel")} <input data-field="endpoint" type="url" value="${escapeHtml(provider.endpoint)}" placeholder="${htmlMessage("deepLAutoEndpoint")}" /></label>
      </div>
      <p class="hint">${htmlMessage("deepLSetupHint")}</p>
      <p class="hint"><a href="https://www.deepl.com/your-account/keys" target="_blank" rel="noreferrer">${htmlMessage("deepLManageKeys")}</a></p>
    `;
  }

  if (provider.type === "microsoft-translator") {
    return `
      <div class="grid">
        ${displayName}
        <label>Endpoint <input data-field="endpoint" type="url" value="${escapeHtml(provider.endpoint)}" /></label>
        <label>API key <input data-field="apiKey" type="password" value="${escapeHtml(provider.apiKey)}" /></label>
        <label>${htmlMessage("region")} <input data-field="region" type="text" value="${escapeHtml(provider.region)}" placeholder="${htmlMessage("globalOrAnAzureRegion")}" /></label>
      </div>
    `;
  }

  if (provider.type === "google-cloud-translation" || provider.type === "niutrans") {
    const niuTrans = provider.type === "niutrans";
    return `
      <div class="grid">
        ${displayName}
        <label>API Key <input data-field="apiKey" type="password" value="${escapeHtml(provider.apiKey)}" autocomplete="off" /></label>
      </div>
      ${niuTrans ? `<p class="hint"><a href="https://niutrans.com/cloud/overview" target="_blank" rel="noopener noreferrer">${htmlMessage("niuTransGetApiKey")}</a></p>` : ""}
      ${renderProviderEndpoints(niuTrans ? TRANSLATION_ENDPOINTS.niutrans : TRANSLATION_ENDPOINTS.googleCloud)}
    `;
  }

  if (provider.type === "openai-compatible" || provider.type === "anthropic-compatible" || provider.type === "index-translate") {
    const isAnthropic = provider.type === "anthropic-compatible";
    return `
      <div class="grid">
        ${displayName}
        <label>Base URL <input data-field="baseURL" type="url" value="${escapeHtml(provider.baseURL)}" /></label>
        <label>${htmlMessage("apiKeyOptional")} <input data-field="apiKey" type="password" value="${escapeHtml(provider.apiKey)}" /></label>
        ${renderModelControl(provider)}
      </div>
      <label>${htmlMessage("systemPrompt")} <textarea data-field="systemPrompt">${escapeHtml(provider.systemPrompt)}</textarea></label>
      ${provider.type !== "openai-compatible" ? "" : `
        <label>${htmlMessage("ollamaCompatibility")}
          <select data-field="ollamaCompatibility">
            <option value="enabled" ${provider.type === "openai-compatible" && provider.ollamaCompatibility !== false ? "selected" : ""}>${htmlMessage("enabledDefault")}</option>
            <option value="disabled" ${provider.type === "openai-compatible" && provider.ollamaCompatibility === false ? "selected" : ""}>${htmlMessage("disabledOption")}</option>
          </select>
        </label>
        <p class="hint">${htmlMessage("enabledByDefaultSupportsIpv4Ipv6CustomPorts")}</p>
      `}
      <p class="hint">${htmlMessage("apiFormat", isAnthropic ? "Anthropic Messages" : "OpenAI Chat Completions")}</p>
      ${provider.type === "index-translate" ? `<p class="hint">${htmlMessage("indexTranslateSetupHint")}</p>
        <p class="hint"><a href="https://github.com/bilibili/Index-Translate#inference" target="_blank" rel="noreferrer">${htmlMessage("indexTranslateSetupGuide")}</a></p>` : ""}
    `;
  }

  if (provider.type === "deepseek" || provider.type === "zhipu-glm") {
    const hint = provider.type === "deepseek"
      ? htmlMessage("usesDeepseekChatCompletionsWithThinkingDisabledBy")
      : htmlMessage("usesZhipuGlmChatCompletionsDefaultApiAddress");
    return `
      <div class="grid">
        ${displayName}
        <label>Base URL <input data-field="baseURL" type="url" value="${escapeHtml(provider.baseURL)}" /></label>
        <label>API key <input data-field="apiKey" type="password" value="${escapeHtml(provider.apiKey)}" /></label>
        ${renderModelControl(provider)}
      </div>
      <label>${htmlMessage("systemPrompt")} <textarea data-field="systemPrompt">${escapeHtml(provider.systemPrompt)}</textarea></label>
      <p class="hint">${hint}</p>
    `;
  }

  if (provider.type === "gemini") {
    return `
      <div class="grid">
        ${displayName}
        <label>AI Studio API Key <input data-field="apiKey" type="password" value="${escapeHtml(provider.apiKey)}" autocomplete="off" /></label>
        ${renderModelControl(provider)}
        <label>${htmlMessage("geminiThinkingMode")}
          <select data-field="thinkingMode">
            <option value="low-latency" ${provider.thinkingMode !== "model-default" ? "selected" : ""}>${htmlMessage("geminiLowLatency")}</option>
            <option value="model-default" ${provider.thinkingMode === "model-default" ? "selected" : ""}>${htmlMessage("geminiModelDefault")}</option>
          </select>
        </label>
      </div>
      <p class="hint"><a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">${htmlMessage("geminiGetApiKey")}</a></p>
      <label>${htmlMessage("systemPrompt")} <textarea data-field="systemPrompt">${escapeHtml(provider.systemPrompt)}</textarea></label>
    `;
  }

  return `
    <div class="grid">
      ${displayName}
      <label>${htmlMessage("requestMethod")}
        <select data-field="method">
          <option value="POST" ${provider.method === "POST" ? "selected" : ""}>POST</option>
          <option value="GET" ${provider.method === "GET" ? "selected" : ""}>GET</option>
        </select>
      </label>
      <label>URL <input data-field="url" type="url" value="${escapeHtml(provider.url)}" /></label>
      <label>${htmlMessage("responsePath")} <input data-field="responsePath" type="text" value="${escapeHtml(provider.responsePath)}" /></label>
    </div>
    <label>${htmlMessage("requestHeadersJson")} <textarea data-field="headers">${escapeHtml(JSON.stringify(provider.headers, null, 2))}</textarea></label>
    <label>${htmlMessage("requestBodyTemplate")} <textarea data-field="bodyTemplate">${escapeHtml(provider.bodyTemplate)}</textarea></label>
  `;
}

export function renderTestButton(): string {
  return `<button id="test" type="button" class="secondary">${htmlMessage("testService")}</button>`;
}

function renderModelControl(provider: ModelProvider): string {
  const models = [...new Set([...modelPresets(provider), ...(provider.customModels ?? [])])];
  return `<div class="model-field">
    <label for="providerModel">${htmlMessage("model")}</label>
    <div class="model-toolbar">
      <select id="providerModel" data-field="model">${renderOptions(models, provider.model)}</select>
      <button type="button" class="icon-button add-model" data-action="manage-model" title="${htmlMessage("addOrEditModel")}" aria-label="${htmlMessage("addOrEditModel")}">${uiIconMarkup("plus")}</button>
      ${renderTestButton()}
    </div>
  </div>`;
}

export function renderProviderPerformance(provider: ProviderConfig, settings: Pick<ExtensionSettings, "chunkSize" | "concurrency">): string {
  const inherited = provider.performanceMode !== "custom";
  return `
    <fieldset class="provider-performance">
      <legend>${htmlMessage("currentServiceName", provider.label)}</legend>
      <label class="setting-toggle performance-inherit">
        <span>${htmlMessage("useGeneralPerformanceSettings")}</span>
        <input data-field="inheritPerformance" type="checkbox" role="switch" ${inherited ? "checked" : ""} />
        <span class="setting-toggle-control" aria-hidden="true"></span>
      </label>
      <div class="grid performance-overrides" data-role="performanceOverrides" ${inherited ? "hidden" : ""}>
        <label>${htmlMessage("chunkSize")}
          <input data-field="chunkSize" type="number" min="200" max="4000" value="${provider.chunkSize ?? settings.chunkSize}" />
        </label>
        <label>${htmlMessage("serviceConcurrency")}
          <input data-field="concurrency" type="number" min="1" max="${settings.concurrency}" value="${provider.concurrency ?? settings.concurrency}" />
        </label>
      </div>
      <p class="hint">${htmlMessage("serviceConcurrencyIsCappedByTheGlobalMaximum")}</p>
    </fieldset>
  `;
}

function renderOptions(values: string[], selected: string): string {
  const options = values.includes(selected) ? values : [selected, ...values];
  return options
    .map((value) =>
      `<option value="${escapeHtml(value)}" ${value === selected ? "selected" : ""}>${escapeHtml(value)}</option>`
    )
    .join("");
}

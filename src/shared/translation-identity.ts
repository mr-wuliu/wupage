import type { ExtensionSettings, ProviderConfig } from "./types";

/** Settings that can change a provider's output. Keep persisted cache keys compatible. */
export function translationProviderParameters(provider: ProviderConfig) {
  const { label, enabled, performanceMode, chunkSize, concurrency, ...parameters } = provider;
  return parameters;
}

export function activeTranslationProvider(settings: ExtensionSettings) {
  const provider = settings.providers.find(entry => entry.id === settings.activeProviderId);
  return provider && { ...translationProviderParameters(provider), ...(provider.enabled === false ? { enabled: false } : {}) };
}

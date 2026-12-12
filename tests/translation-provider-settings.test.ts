import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import { normalizeSettings } from "../src/shared/settings";
import { createSettingsBackup, parseSettingsBackup, serializeSettingsBackup } from "../src/shared/settings-backup";
import { restoreProviderParameters } from "../src/options/provider-defaults";
import { getProviderUsage } from "../src/shared/provider-usage";

describe("DeepL, NiuTrans and Index-Translate settings", () => {
  it.each([false, true])("round-trips all three services with includeSecrets=%s", includeSecrets => {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.activeProviderId = "deepl";
    Object.assign(settings.providers.find(p => p.type === "niutrans")!, { apiKey: "niutrans-secret", label: "My NiuTrans" });
    Object.assign(settings.providers.find(p => p.type === "deepl")!, { apiKey: "deepl-secret:fx", endpoint: "http://localhost:8088/v2" });
    Object.assign(settings.providers.find(p => p.type === "index-translate")!, { apiKey: "index-secret", baseURL: "http://localhost:8000/v1",
      model: "IndexTeam/Index-Translate-9B", customModels: ["IndexTeam/Index-Translate-9B"], requestTemplate: {
        enabled: true, headers: '{"Authorization":"Bearer {{apiKey}}"}', body: '{"max_tokens":4096}'
      } });
    const backup = createSettingsBackup(settings, "1.10.0", new Date("2026-11-07T00:00:00Z"), { includeKeys: includeSecrets });
    const text = serializeSettingsBackup(backup);
    if (!includeSecrets) expect(text).not.toMatch(/deepl-secret|niutrans-secret|index-secret|localhost:8088|localhost:8000|max_tokens/);
    const restored = normalizeSettings(parseSettingsBackup(text).settings);
    expect(restored.activeProviderId).toBe("deepl");
    expect(restored.providers.find(p => p.type === "niutrans")).toMatchObject({
      label: "My NiuTrans", apiKey: includeSecrets ? "niutrans-secret" : ""
    });
    expect(restored.providers.find(p => p.type === "deepl")).toMatchObject({
      endpoint: includeSecrets ? "http://localhost:8088/v2" : "", apiKey: includeSecrets ? "deepl-secret:fx" : ""
    });
    expect(restored.providers.find(p => p.type === "index-translate")).toMatchObject({ baseURL: includeSecrets ? "http://localhost:8000/v1" : "",
      apiKey: includeSecrets ? "index-secret" : "", model: "IndexTeam/Index-Translate-9B", customModels: ["IndexTeam/Index-Translate-9B"],
      requestTemplate: includeSecrets ? { enabled: true, headers: '{"Authorization":"Bearer {{apiKey}}"}', body: '{"max_tokens":4096}' } : undefined });
  });

  it("adds new providers to existing settings without changing the selected service", () => {
    const previous = structuredClone(DEFAULT_SETTINGS);
    previous.providers = previous.providers.filter(p => !["deepl", "niutrans", "index-translate"].includes(p.type));
    previous.activeProviderId = "deepseek";
    const normalized = normalizeSettings(previous);
    expect(normalized.activeProviderId).toBe("deepseek");
    expect(normalized.providers.map(p => p.id)).toEqual(expect.arrayContaining(["deepl", "niutrans", "index-translate"]));
    expect(normalized.providers.find(p => p.type === "niutrans")).toMatchObject({ label: "小牛翻译", apiKey: "", concurrency: 1 });
  });

  it("restores new service defaults while preserving keys and performance", () => {
    for (const type of ["deepl", "niutrans", "index-translate"] as const) {
      const provider = DEFAULT_SETTINGS.providers.find(p => p.type === type)!;
      if (!("apiKey" in provider)) throw new Error("Missing provider key");
      const result = restoreProviderParameters({ ...provider, apiKey: "retain-me", concurrency: 2, performanceMode: "custom" });
      expect(result).toMatchObject({ type, apiKey: "retain-me", concurrency: 2, performanceMode: "custom" });
    }
  });

  it("does not attach official DeepL quotas to a custom host or promise offline Index bridge operation", () => {
    const deepl = DEFAULT_SETTINGS.providers.find(p => p.type === "deepl")!;
    expect(getProviderUsage(deepl)).toMatchObject({ checkedAt: "2026-11-07", request: expect.stringContaining("128 KiB") });
    expect(getProviderUsage({ ...deepl, endpoint: "https://api.deepl.com.example.test" }).sources).toEqual([]);
    const index = DEFAULT_SETTINGS.providers.find(p => p.type === "index-translate")!;
    expect(getProviderUsage(index).note).toContain("并非离线推理");
  });
});

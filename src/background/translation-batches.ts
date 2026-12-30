import { isLlmProvider, type EffectiveProviderPerformance } from "../shared/performance";
import type { ProviderConfig } from "../shared/types";
import { TranslationResponseError } from "./translation-response";

const MAX_LLM_BATCH_ITEMS = 16;

export function groupTexts(
  texts: string[],
  maxChars: number,
  maxItems = Number.POSITIVE_INFINITY
): string[][] {
  const groups: string[][] = [];
  let current: string[] = [];
  let currentLength = 0;

  for (const text of texts) {
    if (current.length && (currentLength + text.length > maxChars || current.length >= maxItems)) {
      groups.push(current);
      current = [];
      currentLength = 0;
    }
    current.push(text);
    currentLength += text.length;
  }

  if (current.length) groups.push(current);
  return groups;
}

export async function runBatches(
  providerConfig: ProviderConfig,
  texts: string[],
  { chunkSize, concurrency }: EffectiveProviderPerformance,
  translate: (texts: string[]) => Promise<string[]>
): Promise<string[]> {
  const maxItems = providerConfig.type === "doubao-web" ? 10
    : isLlmProvider(providerConfig) ? MAX_LLM_BATCH_ITEMS : Number.POSITIVE_INFINITY;
  const groups = groupTexts(texts, chunkSize, maxItems);
  const results: string[][] = Array(groups.length);
  let cursor = 0;
  let failed = false;

  async function worker(): Promise<void> {
    while (!failed && cursor < groups.length) {
      const index = cursor;
      cursor += 1;
      try { results[index] = await translateProviderBatchWithRecovery(providerConfig, groups[index], translate); }
      catch (error) { failed = true; throw error; }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, groups.length) }, () => worker()));
  return results.flat();
}

async function translateProviderBatchWithRecovery(
  providerConfig: ProviderConfig,
  texts: string[],
  translate: (texts: string[]) => Promise<string[]>
): Promise<string[]> {
  try {
    return await translate(texts);
  } catch (error) {
    if (!isLlmProvider(providerConfig) || !(error instanceof TranslationResponseError)) throw error;
    if (texts.length === 1) return translate(texts);

    const midpoint = Math.ceil(texts.length / 2);
    const [left, right] = await Promise.all([
      translateProviderBatchWithRecovery(providerConfig, texts.slice(0, midpoint), translate),
      translateProviderBatchWithRecovery(providerConfig, texts.slice(midpoint), translate)
    ]);
    return [...left, ...right];
  }
}

import { t } from "../shared/i18n";
import { dictionarySourceUrl, isChineseDictionaryQuery, isDictionaryAudioUrl, dictionaryHeadwordKey, type DictionaryEntry, type DictionaryPronunciation, type YoudaoTarget } from "../shared/dictionary";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function list(value: unknown): unknown[] { return Array.isArray(value) ? value : value ? [value] : []; }

// Some Youdao dictionaries return strings, others return annotated text fragments.
function text(value: unknown, depth = 0): string {
  if (depth > 8) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(item => text(item, depth + 1)).join("");
  const item = record(value);
  return text(item["#text"] ?? item.i ?? item.l, depth + 1);
}

function matchingWord(value: unknown, query: string, allowUnnamed = true): Record<string, unknown> {
  const words = list(value).map(record);
  const key = dictionaryHeadwordKey(query);
  const exact = words.find(word => dictionaryHeadwordKey(text(word["return-phrase"])) === key);
  if (exact) return exact;
  // Multiple headwords may describe the individual words. Only accept an unnamed
  // definition as the phrase result when it is the only entry in this dictionary.
  if (key.includes(" ")) {
    return allowUnnamed && words.length === 1 && !text(words[0]["return-phrase"]).trim() ? words[0] : {};
  }
  return words[0] ?? {};
}

// multle serves several languages and sometimes lists pinyin as its own definition.
function isMultleDefinition(value: string, lang: string): boolean {
  if (/\p{Script=Han}/u.test(value)) return false;
  if (lang === "ru") return /\p{Script=Cyrillic}/u.test(value);
  if (lang === "de" && /^[\p{Script=Latin}\s]+$/u.test(value)
    && /[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]/u.test(value)) return false;
  return /\p{Script=Latin}/u.test(value);
}

export function parseYoudaoDictionary(payload: unknown, query: string, target?: YoudaoTarget): DictionaryEntry {
  const data = record(payload);
  if (!(target && data[target.field]) && !data.ec && !data.ce && !data.simple && !data.newhh && !data.input) throw new Error(t("youdaoReturnedAnUnrecognizedResponseTryAgainLater"));
  const directional = target && (!data.le || data.le === target.lang)
    ? matchingWord(record(data[target.field]).word, query) : {};
  const ec = matchingWord(record(data.ec).word, query);
  const ce = matchingWord(record(data.ce).word, query);
  const simple = matchingWord(record(data.simple).word, query, false);
  const sentenceData = record(data.blng_sents_part);
  const examples = list(sentenceData["sentence-pair"] ?? sentenceData.sentence).slice(0, 30).flatMap(raw => {
    const sentence = text(record(raw).sentence).trim();
    if (!sentence || sentence.length > 12_000) return [];
    const translation = text(record(raw)["sentence-translation"]).trim();
    return [{ sentence, ...(translation ? { translation } : {}) }];
  });
  const chinese = isChineseDictionaryQuery(query);
  if (chinese && !target) {
    const dictionary = record(data.newhh);
    const groups = list(dictionary.dataList).slice(0, 30).map(record);
    const readings = [...new Set(groups.map(group => text(group.pinyin).trim()).filter(Boolean))];
    const meanings: DictionaryEntry["meanings"] = [];
    for (const group of groups) {
      for (const sense of list(group.sense).slice(0, 30).map(record)) {
        for (const value of list(sense.def)) {
          const definition = text(value).trim();
          if (!definition || meanings.length >= 30) continue;
          meanings.push({ partOfSpeech: text(sense.cat ?? group.cat), definition,
            ...(readings.length > 1 ? { pronunciation: text(group.pinyin).trim() } : {}) });
        }
      }
    }
    if (readings.length || meanings.length) {
      const phonetics = readings.length ? readings : [text(ce.phone ?? simple.phone).trim()].filter(Boolean);
      return {
        provider: "youdao", query, word: text(dictionary.word) || query, sourceUrl: dictionarySourceUrl("youdao", query),
        pronunciations: phonetics.map(phonetic => ({ accent: "pinyin", phonetic })), meanings, examples
      };
    }
  }
  const wordData = target ? directional : Object.keys(ec).length ? ec : ce;
  const word = text(wordData["return-phrase"]) || text(simple["return-phrase"]) || query;
  const pronunciations: DictionaryPronunciation[] = [];
  for (const accent of ["uk", "us"] as const) {
    const phonetic = text(wordData[`${accent}phone`] ?? simple[`${accent}phone`]);
    const hasAudio = typeof (wordData[`${accent}speech`] ?? simple[`${accent}speech`]) === "string";
    const url = new URL("https://dict.youdao.com/dictvoice");
    url.searchParams.set("audio", word);
    url.searchParams.set("type", accent === "uk" ? "1" : "2");
    if (phonetic || hasAudio) pronunciations.push({ accent, phonetic, audioUrl: hasAudio ? url.href : undefined });
  }
  const phone = text(wordData.phone ?? simple.phone);
  if (!pronunciations.length && phone) pronunciations.push({ accent: chinese ? "pinyin" : "default", phonetic: phone });
  const meanings: DictionaryEntry["meanings"] = [];
  for (const group of list(wordData.trs).slice(0, 30)) {
    const item = record(group);
    if (typeof item.tran === "string") meanings.push({ partOfSpeech: text(item.pos), definition: item.tran });
    else for (const tr of list(item.tr)) {
      const definition = text(record(tr).l).trim();
      if (!definition) continue;
      const match = definition.match(/^([a-z]+(?:\s*&\s*[a-z]+)?\.)\s*/i);
      meanings.push({ partOfSpeech: match?.[1] ?? "", definition: match ? definition.slice(match[0].length) : definition });
    }
  }
  const definitions = target?.field === "multle"
    ? meanings.filter(item => isMultleDefinition(item.definition, target.lang)) : meanings;
  return { provider: "youdao", query, word, sourceUrl: dictionarySourceUrl("youdao", query, target?.lang),
    pronunciations, meanings: definitions, examples };
}

/** Parse inside an inert template; remote scripts and resources are never attached to a live document. */
export function parseBingDictionary(html: string, query: string, requestedAudioOrigin?: unknown, requestedSourceUrl?: unknown): DictionaryEntry {
  const audioOrigin = requestedAudioOrigin === "https://cn.bing.com" || requestedAudioOrigin === "https://www.bing.com"
    ? requestedAudioOrigin : "https://cn.bing.com";
  const sourceUrl = typeof requestedSourceUrl === "string" && (() => {
    try {
      const url = new URL(requestedSourceUrl);
      return (url.origin === "https://cn.bing.com" || url.origin === "https://www.bing.com") && url.pathname === "/dict/search";
    } catch { return false; }
  })() ? requestedSourceUrl : dictionarySourceUrl("bing", query);
  const template = document.createElement("template");
  template.innerHTML = html;
  const content = template.content;
  const root = content.querySelector(".qdef");
  if (!root && !/词典|dictionary/i.test(content.querySelector("title")?.textContent ?? "")) {
    throw new Error(t("bingDictionaryIsUnavailableOrItsLayoutHas"));
  }
  const pronunciations: DictionaryPronunciation[] = [];
  for (const accent of ["uk", "us"] as const) {
    const raw = root?.querySelector(accent === "uk" ? ".hd_pr" : ".hd_prUS")?.textContent ?? "";
    const phonetic = raw.match(/\[([^\]]+)\]/)?.[1];
    const path = root?.querySelector(`#bigaud_${accent}`)?.getAttribute("data-mp3link");
    let audioUrl: string | undefined;
    if (path) {
      try { const url = new URL(path, audioOrigin).href; if (isDictionaryAudioUrl("bing", url)) audioUrl = url; } catch { /* Missing audio is allowed. */ }
    }
    if (phonetic || audioUrl) pronunciations.push({ accent, phonetic, audioUrl });
  }
  const meanings = Array.from(root?.querySelectorAll("li") ?? []).flatMap(item => {
    const definition = item.querySelector(".def")?.textContent?.trim();
    return definition ? [{ partOfSpeech: item.querySelector(".pos")?.textContent?.trim() ?? "", definition }] : [];
  }).slice(0, 30);
  const exampleNodes = Array.from(root?.querySelectorAll(".se_li") ?? []).slice(0, 30);
  const examples = exampleNodes.flatMap(item => {
    const sentence = item.querySelector(".sen_en, .en")?.textContent?.trim();
    if (!sentence || sentence.length > 12_000) return [];
    const translation = item.querySelector(".sen_cn, .cn")?.textContent?.trim();
    return [{ sentence, ...(translation ? { translation } : {}) }];
  });
  return { provider: "bing", query, word: root?.querySelector("h1")?.textContent?.trim() || query,
    sourceUrl: sourceUrl as string, pronunciations, meanings, examples };
}

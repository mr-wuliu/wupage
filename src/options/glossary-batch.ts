import { MAX_GLOSSARY_ENTRIES, MAX_GLOSSARY_GROUPS, MAX_GLOSSARY_NAME, MAX_GLOSSARY_TEXT,
  validGlossaryText, type GlossaryEntry } from "../shared/glossary";
import { t } from "../shared/i18n";
import { normalizeRegionSitePattern } from "../shared/region-site-pattern";
import { checkSettingsSize, parseSettingsToml, SETTINGS_BACKUP_MAX_BYTES } from "../shared/settings-backup";

export type Term = Omit<GlossaryEntry, "id">;
export interface GlossaryBatch { name: string; entries: Term[] }

function table(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readTerm(value: unknown, index: number, group?: number): Term {
  const invalid = (reason: string): never => {
    throw new Error(group === undefined ? t("glossaryBatchRowError", index, reason)
      : t("glossaryBatchTermError", group, index, reason));
  };
  if (!table(value) || Object.keys(value).some(key => !["id", "site", "source", "target"].includes(key))
    || value.id !== undefined && typeof value.id !== "string") return invalid(t("glossaryBatchInvalidFields"));
  const { site = "", source, target } = value;
  if (typeof source !== "string" || !source.trim()) return invalid(t("enterGlossarySource"));
  if (typeof target !== "string" || !target.trim()) return invalid(t("enterGlossaryTarget"));
  if (!validGlossaryText(source) || !validGlossaryText(target)) return invalid(t("glossaryBatchInvalidText", MAX_GLOSSARY_TEXT));
  if (typeof site !== "string" || /[\r\n\0]/u.test(site)) return invalid(t("enterAValidSiteDomainOrUrl"));
  try { return { site: normalizeRegionSitePattern(site), source: source.trim(), target: target.trim() }; }
  catch (error) { return invalid(error instanceof Error ? error.message : t("enterAValidSiteDomainOrUrl")); }
}

function checkCount(count: number): void {
  if (count > MAX_GLOSSARY_ENTRIES) throw new Error(t("glossaryBatchLimit", MAX_GLOSSARY_ENTRIES));
}

/** Extract only glossary fields. A full backup may contain credentials and must never populate the editor. */
export function readGlossaryToml(text: string): GlossaryBatch[] {
  const document = parseSettingsToml(text);
  const data = table(document.settings) ? document.settings.glossaryGroups : document;
  // Without a parent [[settings.glossaryGroups]] header a series of
  // [[settings.glossaryGroups.entries]] tables parses as a single object.
  const groups = Array.isArray(data) ? data : [data];
  if (!groups.length || groups.length > MAX_GLOSSARY_GROUPS) throw new Error(t("glossaryBatchInvalidToml"));
  return groups.map((group, index) => {
    if (!table(group) || !Array.isArray(group.entries)
      || Object.keys(group).some(key => !["id", "name", "enabled", "entries"].includes(key))
      || group.id !== undefined && typeof group.id !== "string"
      || group.enabled !== undefined && typeof group.enabled !== "boolean"
      || group.name !== undefined && (typeof group.name !== "string" || group.name.length > MAX_GLOSSARY_NAME
        || /[\r\n\0]/u.test(group.name))) throw new Error(t("glossaryBatchInvalidToml"));
    checkCount(group.entries.length);
    return { name: group.name ?? "", entries: group.entries.map((entry, i) => readTerm(entry, i + 1, index + 1)) };
  });
}

// Glossary fields are single-line. Quoted delimiters and doubled quotes
// follow spreadsheet conventions, but a quoted line break is still invalid.
function splitRow(line: string, delimiter: string, row: number): string[] {
  const fields: string[] = [];
  let start = 0;
  const badQuotes = () => new Error(t("glossaryBatchRowError", row, t("glossaryBatchQuotes")));
  while (true) {
    if (fields.length === 3) throw new Error(t("glossaryBatchRowError", row, t("glossaryBatchColumns")));
    let end = start;
    if (line[start] === '"') {
      while (true) {
        end = line.indexOf('"', end + 1);
        if (end < 0) throw badQuotes();
        if (line[++end] !== '"') break;
      }
      if (end < line.length && line[end] !== delimiter) throw badQuotes();
      fields.push(line.slice(start + 1, end - 1).replaceAll('""', '"'));
    } else {
      end = line.indexOf(delimiter, start);
      if (end < 0) end = line.length;
      const field = line.slice(start, end);
      if (delimiter === "," && field.includes('"')) throw badQuotes();
      fields.push(field);
    }
    if (end === line.length) return fields;
    start = end + 1;
  }
}

function columnName(value: string): keyof Term | undefined {
  switch (value.trim().toLowerCase()) {
    case "site": case "website": case "网站": return "site";
    case "source": case "source text": case "原文": case "原始文本": return "source";
    case "target": case "target text": case "译文": case "目标文本": return "target";
  }
}

export function readGlossaryRows(text: string, delimiter: "," | "\t"): Term[] {
  checkSettingsSize(text);
  const entries: Term[] = [];
  let columns: string[] | undefined;
  let row = 0;
  for (const [, line] of text.replace(/^\uFEFF/u, "").matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/gu)) {
    row++;
    if (!line.trim() && !line.includes(delimiter)) continue;
    const fields = splitRow(line, delimiter, row);
    if (fields.length < 2 || columns && fields.length !== columns.length) {
      throw new Error(t("glossaryBatchRowError", row, t("glossaryBatchColumns")));
    }
    if (!columns) {
      const header = fields.map(columnName);
      if (header.every(key => key !== undefined) && header.includes("source") && header.includes("target")
        && new Set(header).size === fields.length) {
        columns = header;
        continue;
      }
      columns = fields.length === 3 ? ["site", "source", "target"] : ["source", "target"];
    }
    checkCount(entries.length + 1);
    entries.push(readTerm(Object.fromEntries(columns.map((key, i) => [key, fields[i]])), row));
  }
  return entries;
}

export async function readGlossaryFile(file: File): Promise<GlossaryBatch[]> {
  if (file.size > SETTINGS_BACKUP_MAX_BYTES) throw new Error(t("settingsBackupsMustBe5MibOrSmaller"));
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  if (extension !== "csv" && extension !== "tsv" && extension !== "toml") throw new Error(t("glossaryBatchFileHelp"));
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
  catch { throw new Error(t("glossaryBatchReadFailed")); }
  return extension === "toml" ? readGlossaryToml(text)
    : [{ name: "", entries: readGlossaryRows(text, extension === "csv" ? "," : "\t") }];
}

export function planGlossaryAppend(existing: Pick<Term, "site" | "source">[], entries: Term[]) {
  const seen = new Set<string>();
  function first({ site, source }: Pick<Term, "site" | "source">): boolean {
    const key = JSON.stringify([site, source.trim().toLowerCase().replace(/\s+/gu, " ")]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }
  // An unfinished single-row draft is allowed while adding other terms.
  for (const entry of existing) {
    try { first({ site: normalizeRegionSitePattern(entry.site), source: entry.source }); }
    catch { /* The regular save flow will highlight the invalid field. */ }
  }
  const added = entries.filter(first);
  const remaining = MAX_GLOSSARY_ENTRIES - existing.length;
  if (added.length > remaining) throw new Error(t("glossaryBatchOverflow", added.length, remaining));
  return { added, skipped: entries.length - added.length };
}

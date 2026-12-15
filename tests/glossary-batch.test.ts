import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { planGlossaryAppend, readGlossaryFile, readGlossaryRows, readGlossaryToml } from "../src/options/glossary-batch";
import { DEFAULT_SETTINGS } from "../src/shared/defaults";
import { MAX_GLOSSARY_ENTRIES, MAX_GLOSSARY_TEXT } from "../src/shared/glossary";
import { createSettingsBackup, createSettingsSyncBackup, parseSettingsBackup, serializeSettingsBackup,
  serializeSettingsSyncBackup, SETTINGS_BACKUP_MAX_BYTES } from "../src/shared/settings-backup";

const term = { site: "*", source: "server", target: "服务器" };
const settings = { ...DEFAULT_SETTINGS, glossaryGroups: [
  { id: "docs", name: "文档", enabled: false, entries: [{ ...term, id: "a" }] },
  { id: "site", name: "游戏", enabled: true, entries: [{ ...term, id: "b", site: "*.example.com", target: "区服" }] }
] };

describe("bulk glossary files", () => {
  it.each(["toml", "csv", "tsv"])("imports the documented %s example", async extension => {
    const name = "glossary." + extension;
    const file = new File([readFileSync("docs/example/" + name, "utf8")], name);
    expect(await readGlossaryFile(file)).toEqual([{ name: "", entries: [
      { site: "*", source: "client", target: "客户端" }, { ...term, site: "*.example.com" },
      { site: "*", source: "Hello, world!", target: "你好，世界！" }
    ] }]);
  });

  it("reads spreadsheet CSV with BOM, escaped quotes, commas, blanks and an optional reordered header", async () => {
    const file = new File(['\uFEFF"Source","Target","Website"\r\n\r\nserver,服务器,\r\n"one, ""two""","一, 二",EXAMPLE.com/\r\n'], "terms.CSV");
    expect(await readGlossaryFile(file)).toEqual([{ name: "", entries: [
      term, { site: "example.com", source: 'one, "two"', target: "一, 二" }
    ] }]);
    expect(readGlossaryRows('server,服务器\rclient,客户端', ",")).toEqual([term, { site: "*", source: "client", target: "客户端" }]);
    expect(readGlossaryRows('*.example.com,server,区服', ",")).toEqual([{ ...term, site: "*.example.com", target: "区服" }]);
  });

  it("accepts two or three TSV columns and optional localized headings", async () => {
    const file = new File(["网站\t原始文本\t目标文本\n\tserver\t服务器\n*://*.example.com/docs/*\tclient\t客户端"], "terms.tsv");
    expect((await readGlossaryFile(file))[0].entries).toEqual([term,
      { site: "*://*.example.com/docs/*", source: "client", target: "客户端" }]);
    expect(readGlossaryRows("\uFEFF原文\t译文\nserver\t服务器", "\t")).toEqual([term]);
    expect(readGlossaryRows('"social, media"\t"社交""媒体"""', "\t")).toEqual([
      { site: "*", source: "social, media", target: '社交"媒体"' }
    ]);
  });

  it.each(["a", "a,", ",b", "a,b,c,d", 'a,"b', 'a,"b"c', 'a,b"c', 'a,"two\nlines"',
    "a,⟪WUPAGE1⟫", "a," + "中".repeat(MAX_GLOSSARY_TEXT + 1), "https://,a,b", "a,b,c"])(
    "reports the original line for malformed input %j without returning a partial result", bad => {
      expect(() => readGlossaryRows("source,target\nserver,服务器\n\n" + bad, ",")).toThrow("第 4 行");
    }
  );

  it("rejects invalid sites, oversized inputs, unsupported file types and invalid UTF-8", async () => {
    expect(() => readGlossaryRows("https://\ta\tb", "\t")).toThrow("第 1 行");
    expect(() => readGlossaryRows("a\tb\n".repeat(MAX_GLOSSARY_ENTRIES + 1), "\t")).toThrow("100");
    const arrayBuffer = vi.fn();
    await expect(readGlossaryFile({ size: SETTINGS_BACKUP_MAX_BYTES + 1, arrayBuffer } as unknown as File)).rejects.toThrow("5 MiB");
    expect(arrayBuffer).not.toHaveBeenCalled();
    await expect(readGlossaryFile(new File(["a,b"], "terms.txt"))).rejects.toThrow("CSV");
    await expect(readGlossaryFile(new File([new Uint8Array([97, 44, 255])], "terms.csv"))).rejects.toThrow("UTF-8");
  });

  it("selects only terms from TOML backups and accepts standalone entry tables", async () => {
    const saved = structuredClone(settings);
    saved.providers.find(p => p.type === "deepseek")!.apiKey = "credential";
    const backup = serializeSettingsBackup(createSettingsBackup(saved, "1.27.1", undefined, { includeKeys: true }));
    expect(backup).toContain("credential");
    const batches = [{ name: "文档", entries: [term] },
      { name: "游戏", entries: [{ ...term, site: "*.example.com", target: "区服" }] }];
    expect(await readGlossaryFile(new File([backup], "settings.toml"))).toEqual(batches);
    expect(readGlossaryToml(serializeSettingsSyncBackup(createSettingsSyncBackup(saved, "1.27.1")))).toEqual(batches);
    for (const header of ["entries", "settings.glossaryGroups.entries"]) {
      expect(readGlossaryToml("[[" + header + ']]\nsource="server"\ntarget="服务器"')).toEqual([{ name: "", entries: [term] }]);
    }
  });

  it.each(['entries = []\n__proto__.x = 1', 'entries = [{ source = 1, target = "b" }]',
    'entries = [{ source = "a", target = "b", sites = "example.com" }]', '[[entries]]\nsite = 123\nsource="a"\ntarget="b"',
    '[[entries]]\nsource="a"\ntarget="b\\nnext"', '[[entries]]\nsource="a"\ntarget="', "[settings]"])(
    "fails safely for invalid TOML %s", text => {
      const parse = () => readGlossaryToml('# credential\n' + text);
      expect(parse).toThrow();
      expect(parse).not.toThrow(/credential/u);
    }
  );

  it("retains prior drafts and the first translation within a site, then enforces remaining capacity", () => {
    const existing = [{ site: "", source: "SERVER" }, { site: "EXAMPLE.com/", source: "foo  bar" }];
    const client = { ...term, source: "client", target: "客户端" };
    const scoped = { ...term, site: "example.com" };
    expect(planGlossaryAppend(existing, [term, client, { ...client, target: "其他" }, scoped, { ...scoped, source: "Foo bar" }]))
      .toEqual({ added: [client, scoped], skipped: 3 });
    const almostFull = Array(MAX_GLOSSARY_ENTRIES - 1).fill(term);
    expect(planGlossaryAppend(almostFull, [term, client]).added).toEqual([client]);
    expect(() => planGlossaryAppend(almostFull, [client, scoped])).toThrow("还可添加 1 条");
  });
});

it("allows adding TOML rows without internal IDs to a v1 backup, preserving existing IDs and strict validation", () => {
  const text = serializeSettingsBackup(createSettingsBackup(settings, "1.27.1"));
  const edited = text + '\n[[settings.glossaryGroups]]\nname="新增"\nenabled=true\n'
    + 'entries = [{source="server",target="服务器"}, {site="",source="client",target="客户端"}]';
  const result = parseSettingsBackup(edited);
  const groups = result.settings.glossaryGroups!;
  expect(groups.slice(0, 2)).toEqual(settings.glossaryGroups);
  expect(groups[2]).toMatchObject({ id: expect.any(String), entries: [term, { site: "*", source: "client", target: "客户端" }] });
  expect(groups[2].entries[0].id).not.toBe(groups[2].entries[1].id);
  expect(parseSettingsBackup(serializeSettingsBackup(result)).settings.glossaryGroups).toEqual(groups);
  for (const replacement of ['id="",', 'id=2,', 'site=1,', 'site="https://",', 'unexpected="field",']) {
    expect(() => parseSettingsBackup(edited.replace('{source=', '{' + replacement + 'source='))).toThrow();
  }
  expect(() => parseSettingsBackup(edited.replaceAll('{source=', '{id="dup",source=').replace('{site=', '{id="dup",site='))).toThrow();
});

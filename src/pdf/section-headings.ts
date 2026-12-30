// Letter-spaced small caps, chapter numbers and punctuation vary between
// publishers. Match only whole labels, never an occurrence in running prose.
const SECTION_NUMBER = /^(?:(?:\d+(?:\.\d+)*|[ivxlcdm]+|[a-z])(?:[.)、:]\s*|\s+)|第[零〇一二三四五六七八九十百千\d]+[章节節部篇]\s*)/iu;
const REFERENCES = new Set([
  "references", "bibliography", "works cited", "literature cited", "cited literature", "reference list",
  "selected references", "references cited", "references and notes", "notes and references",
  "references and further reading", "further reading", "参考文献", "參考文獻", "引用文献", "参考資料", "참고 문헌",
  "références", "références bibliographiques", "bibliographie", "literatur", "literaturverzeichnis",
  "referencias", "referencias bibliográficas", "referências", "referências bibliográficas",
  "bibliografia", "bibliografía", "riferimenti bibliografici", "список литературы", "литература"
].map(label => label.replaceAll(" ", "")));

function referenceLabel(text: string): boolean {
  return REFERENCES.has(text.replace(/\s+/gu, "").toLowerCase());
}

export function isReferenceHeading(text: string): boolean {
  if (text.length > 90) return false;
  const label = text.normalize("NFKC").trim().replace(/[.:：。]+$/u, "");
  return referenceLabel(label) || (SECTION_NUMBER.test(label) && referenceLabel(label.replace(SECTION_NUMBER, "")));
}

const BOOK_DIVISION = /^(?:(?:chapter|part)\s+(?:\d+|[ivxlcdm]+)\b|第[零〇一二三四五六七八九十百千\d]+[章节節部篇]|(?:about the )?(?:authors|editors)(?: and contributors)?$|about the contributors$|index$|索引$)/iu;
const APPENDIX = /^(?:appendi(?:x|ces)\b|supplement(?:ary)?\s+(?:materials?|information|data)\b|附录|附錄|付録|부록|致谢|致謝|謝辞)/iu;
const NEXT_SECTION = /^(?:acknowledg(?:e)?ments?(?: and funding)?|funding|contributors|author contributions|declaration of (?:competing )?interests?|competing interests|conflicts? of interest|data availability|author biographies|about the authors?|additional information|supporting information)$/iu;

export function endsReferenceSection(line: string): boolean {
  const label = line.normalize("NFKC").trim().replace(/[.:：。]+$/u, "");
  const title = label.replace(SECTION_NUMBER, "");
  return BOOK_DIVISION.test(label) || APPENDIX.test(title) || NEXT_SECTION.test(title);
}

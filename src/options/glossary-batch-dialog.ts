import { MAX_GLOSSARY_ENTRIES } from "../shared/glossary";
import { t } from "../shared/i18n";
import { planGlossaryAppend, readGlossaryFile, readGlossaryRows, readGlossaryToml, type GlossaryBatch, type Term } from "./glossary-batch";

interface Destination {
  name: string;
  existing: Pick<Term, "site" | "source">[];
  append: (entries: Term[]) => void;
}

export function setupGlossaryBatchDialog() {
  const query = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const dialog = query<HTMLDialogElement>("glossaryBatchDialog");
  const form = query<HTMLFormElement>("glossaryBatchForm");
  const format = query<HTMLSelectElement>("glossaryBatchFormat");
  const input = query<HTMLTextAreaElement>("glossaryBatchText");
  const file = query<HTMLInputElement>("glossaryBatchFile");
  const group = query<HTMLSelectElement>("glossaryBatchGroup");
  const preview = query<HTMLTableElement>("glossaryBatchPreview");
  const status = query("glossaryBatchStatus");
  const confirm = query<HTMLButtonElement>("confirmGlossaryBatch");
  let destination: Destination | undefined;
  let batches: GlossaryBatch[] = [];
  let pending: Term[] = [];
  let revision = 0;

  function resetPreview() {
    pending = [];
    confirm.disabled = true;
    preview.hidden = true;
    preview.tBodies[0].replaceChildren();
    status.textContent = "";
    status.removeAttribute("data-error");
  }

  function showError(error: unknown) {
    status.textContent = error instanceof Error ? error.message : t("glossaryBatchReadFailed");
    status.dataset.error = "true";
  }

  function showGroup() {
    resetPreview();
    if (!destination || group.selectedIndex < 0) return;
    try {
      const entries = batches[group.selectedIndex].entries;
      if (!entries.length) throw new Error(t("glossaryBatchEmpty"));
      const { added, skipped } = planGlossaryAppend(destination.existing, entries);
      for (const term of added.slice(0, 3)) {
        const row = preview.tBodies[0].insertRow();
        for (const value of [term.site, term.source, term.target]) row.insertCell().textContent = value;
      }
      preview.hidden = !added.length;
      status.textContent = t("glossaryBatchSummary", added.length, skipped);
      pending = added;
      confirm.disabled = !added.length;
    } catch (error) { showError(error); }
  }

  async function readInput() {
    const current = ++revision;
    resetPreview();
    batches = [];
    group.replaceChildren();
    query("glossaryBatchGroupField").hidden = true;
    try {
      if (format.value === "file") {
        const selected = file.files?.[0];
        if (!selected) return;
        const result = await readGlossaryFile(selected);
        if (current !== revision) return;
        batches = result;
      } else {
        if (!input.value.trim()) return;
        batches = format.value === "toml" ? readGlossaryToml(input.value)
          : [{ name: "", entries: readGlossaryRows(input.value, format.value === "csv" ? "," : "\t") }];
      }
      for (const [i, batch] of batches.entries()) {
        group.add(new Option(t("glossaryBatchOption", batch.name || i + 1, batch.entries.length), String(i)));
      }
      query("glossaryBatchGroupField").hidden = batches.length < 2;
      showGroup();
    } catch (error) { if (current === revision) showError(error); }
  }

  function changeFormat() {
    const mode = format.value;
    input.hidden = mode === "file";
    file.hidden = !input.hidden;
    query("glossaryBatchHelp").textContent = t(mode === "file" ? "glossaryBatchFileHelp"
      : mode === "toml" ? "glossaryBatchTomlHelp" : "glossaryBatchTableHelp");
    const separator = mode === "csv" ? "," : "\t";
    input.placeholder = mode === "toml" ? '[[entries]]\nsource = "server"\ntarget = "服务器"'
      : ["site", "source", "target"].join(separator) + "\n" + ["*.example.com", "server", "服务器"].join(separator);
    void readInput();
  }

  function close() {
    if (!dialog.open) return;
    ++revision;
    destination = undefined;
    batches = [];
    group.replaceChildren();
    resetPreview();
    form.reset();
    dialog.close();
  }

  format.addEventListener("change", changeFormat);
  input.addEventListener("input", readInput);
  file.addEventListener("change", readInput);
  group.addEventListener("change", showGroup);
  query("cancelGlossaryBatch").addEventListener("click", close);
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!destination || !pending.length) return;
    const { append } = destination, entries = pending;
    close();
    append(entries);
  });

  return {
    open(target: Destination) {
      destination = target;
      query("glossaryBatchDestination").textContent = t("glossaryBatchDestination",
        target.name || t("glossaryBatchUnnamed"), MAX_GLOSSARY_ENTRIES - target.existing.length);
      changeFormat();
      dialog.showModal();
    },
    close
  };
}

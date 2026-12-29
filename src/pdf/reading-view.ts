import { t } from "../shared/i18n";
import { uiIconUrl } from "../shared/ui-icons";
import { setupPdfToolbarMenu } from "./toolbar-menu";

export type PdfReadingView = "original" | "translation" | "both";

export function setupPdfReadingView(
  pages: HTMLElement, getReadingPage: () => HTMLElement | undefined, onChange: (view: PdfReadingView) => void
) {
  const toggle = document.querySelector<HTMLButtonElement>("#pdfViewToggle")!;
  const container = toggle.parentElement!;
  const choices = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
  container.style.setProperty("--wp-page-icon", uiIconUrl("document"));

  function select(view: PdfReadingView): void {
    pages.dataset.view = toggle.value = view;
    for (const item of choices) {
      const selected = item.value === view;
      item.setAttribute("aria-checked", String(selected));
      if (selected) {
        toggle.title = `${t("pdfReadingView")} · ${item.textContent!.trim()}`;
        toggle.setAttribute("aria-label", toggle.title);
      }
    }
  }

  select("both");
  function change(value: string) {
    if (value === toggle.value || (value !== "both" && value !== "original" && value !== "translation")) return;
    const page = getReadingPage();
    if (!page) return;
    // Preserve the point just below the toolbar as the page width changes.
    const before = page.getBoundingClientRect();
    const top = toggle.closest("header")!.getBoundingClientRect().bottom;
    const fraction = before.height ? Math.max(0, (top - before.top) / before.height) : 0;
    select(value);
    const after = page.getBoundingClientRect();
    const delta = after.top - before.top + fraction * (after.height - before.height);
    if (Math.abs(delta) >= 1) window.scrollBy({ top: delta, behavior: "instant" });
    onChange(value);
  }
  const menu = setupPdfToolbarMenu(toggle, ({ value }) => change(value));
  return {
    close: menu.close, show() { container.hidden = false; }, hide() { container.hidden = true; },
    reveal(side: Exclude<PdfReadingView, "both">) { if (toggle.value !== "both") change(side); }
  };
}

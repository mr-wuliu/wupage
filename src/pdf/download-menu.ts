import type { PdfExportLayout } from "./export";

export function setupPdfDownloadMenu(toggle: HTMLButtonElement, download: (layout: PdfExportLayout) => void) {
  const container = toggle.parentElement!;
  const menu = document.querySelector<HTMLElement>("#pdfDownloadMenu")!;
  const translated = menu.querySelector<HTMLButtonElement>("#downloadTranslated")!;
  const bilingual = menu.querySelector<HTMLButtonElement>("#downloadBilingual")!;

  function close(): void {
    menu.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", dismiss, true);
  }

  function dismiss(event: PointerEvent): void {
    if (!container.contains(event.target as Node)) close();
  }

  function open(item: HTMLButtonElement): void {
    if (toggle.disabled) return;
    menu.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", dismiss, true);
    item.focus();
  }

  function choose(layout: PdfExportLayout): void {
    if (menu.hidden || toggle.disabled) return;
    close();
    toggle.focus();
    download(layout);
  }

  toggle.addEventListener("click", () => menu.hidden ? open(translated) : close());
  translated.addEventListener("click", () => choose("translated"));
  bilingual.addEventListener("click", () => choose("bilingual"));
  container.addEventListener("focusout", event => {
    if (!container.contains(event.relatedTarget as Node | null)) close();
  });
  container.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (menu.hidden) open(event.key === "ArrowDown" ? translated : bilingual);
      else (document.activeElement === translated ? bilingual : translated).focus();
    } else if (menu.hidden) return;
    else if (event.key === "Home") translated.focus();
    else if (event.key === "End") bilingual.focus();
    else if (event.key === "Escape" || event.key === "Tab") {
      close();
      toggle.focus();
      if (event.key === "Tab") return;
    } else return;
    event.preventDefault();
  });
  window.addEventListener("pagehide", close, { once: true });
  return { close };
}

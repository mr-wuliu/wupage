export function setupPdfToolbarMenu(toggle: HTMLButtonElement, choose: (item: HTMLButtonElement) => void) {
  const container = toggle.parentElement!;
  const menu = container.querySelector<HTMLElement>('[role="menu"]')!;
  const items = [...menu.querySelectorAll("button")];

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

  toggle.addEventListener("click", () => menu.hidden
    ? open(items.find(item => item.getAttribute("aria-checked") === "true") ?? items[0])
    : close());
  for (const item of items) item.addEventListener("click", () => {
    if (menu.hidden || toggle.disabled) return;
    close();
    toggle.focus();
    choose(item);
  });
  container.addEventListener("focusout", event => {
    if (!container.contains(event.relatedTarget as Node | null)) close();
  });
  container.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const down = event.key === "ArrowDown";
      if (menu.hidden) open(down ? items[0] : items.at(-1)!);
      else {
        const index = items.findIndex(item => item === document.activeElement);
        items[(index + (down ? 1 : -1) + items.length) % items.length].focus();
      }
    } else if (menu.hidden) return;
    else if (event.key === "Home") items[0].focus();
    else if (event.key === "End") items.at(-1)!.focus();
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

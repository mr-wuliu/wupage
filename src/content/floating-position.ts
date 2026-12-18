import { visibleViewport } from "../shared/touch";
import { DEFAULT_APPEARANCE } from "../shared/appearance";

export const FLOATING_HITBOX_ID = "wupage-floating-hitbox";
export const POSITION_KEY = "wupage.floating.position";
const EDGE_MARGIN = 8;
const EDGE_VISIBLE = 22;
const SNAP_THRESHOLD = 56;
const HITBOX_PADDING = 16;
const DEFAULT_BOTTOM = 146;

export function positionMenu(menu: HTMLElement, button: HTMLElement, preserveTop = false): void {
  if (menu.dataset.touch === "true" && visibleViewport().width < 640) {
    const view = visibleViewport();
    const width = Math.max(0, view.width - EDGE_MARGIN * 2);
    const maxHeight = Math.max(0, Math.min(560, view.height * 0.8, view.height - EDGE_MARGIN * 2));
    menu.style.width = `${width}px`;
    menu.style.maxHeight = `${maxHeight}px`;
    menu.style.setProperty("left", `${view.left + EDGE_MARGIN}px`, "important");
    const bottomTop = view.bottom - Math.min(menu.offsetHeight || maxHeight, maxHeight) - EDGE_MARGIN;
    const previousTop = preserveTop ? Number.parseFloat(menu.style.top) : NaN;
    menu.style.setProperty("top", `${Number.isFinite(previousTop) ? clamp(previousTop, view.top + EDGE_MARGIN, bottomTop) : bottomTop}px`, "important");
    return;
  }
  const size = getFloatingSize(button);
  const hitbox = document.getElementById(FLOATING_HITBOX_ID);
  // Use the settled position so the edge reveal animation cannot move the menu.
  const rect = button.getBoundingClientRect();
  const ballLeft = hitbox ? Number.parseFloat(hitbox.style.left) + HITBOX_PADDING : rect.left;
  const ballTop = hitbox ? Number.parseFloat(hitbox.style.top) + HITBOX_PADDING : rect.top;
  const reveal = size - EDGE_VISIBLE + (button.dataset.touch === "true" ? EDGE_MARGIN : 0);
  const leftAnchor = ballLeft + (button.dataset.edge === "left" ? reveal : button.dataset.edge === "right" ? -reveal : 0);
  const availableLeft = leftAnchor - EDGE_MARGIN * 2;
  const availableRight = window.innerWidth - leftAnchor - size - EDGE_MARGIN * 2;
  const availableSide = Math.max(availableLeft, availableRight);
  const viewportWidth = Math.max(0, window.innerWidth - EDGE_MARGIN * 2);
  const beside = availableSide >= Math.min(240, viewportWidth);
  const width = Math.min(296, beside ? availableSide : viewportWidth);
  const availableAbove = Math.max(0, ballTop - EDGE_MARGIN * 2);
  const availableBelow = Math.max(0, window.innerHeight - ballTop - size - EDGE_MARGIN * 2);
  const maxHeight = beside ? window.innerHeight - EDGE_MARGIN * 2 : Math.max(availableAbove, availableBelow);
  menu.style.width = `${width}px`;
  menu.style.maxHeight = `${Math.max(0, maxHeight)}px`;
  const menuWidth = menu.offsetWidth || width;
  const menuHeight = menu.offsetHeight || Math.min(460, maxHeight);
  const preferredLeft = beside
    ? availableLeft >= availableRight ? leftAnchor - menuWidth - EDGE_MARGIN : leftAnchor + size + EDGE_MARGIN
    : leftAnchor + size / 2 - menuWidth / 2;
  const left = clamp(preferredLeft, EDGE_MARGIN, Math.max(EDGE_MARGIN, window.innerWidth - menuWidth - EDGE_MARGIN));
  const previousTop = preserveTop ? Number.parseFloat(menu.style.top) : NaN;
  const preferredTop = Number.isFinite(previousTop) ? previousTop : beside
    ? ballTop + size / 2 - menuHeight / 2
    : availableAbove >= availableBelow ? ballTop - menuHeight - EDGE_MARGIN : ballTop + size + EDGE_MARGIN;
  const top = clamp(preferredTop, EDGE_MARGIN, Math.max(EDGE_MARGIN, window.innerHeight - menuHeight - EDGE_MARGIN));
  menu.style.setProperty("left", `${left}px`, "important");
  menu.style.setProperty("top", `${top}px`, "important");
}

export async function restorePosition(button: HTMLElement): Promise<void> {
  if (typeof chrome !== "undefined" && chrome.runtime?.id) {
    const result = await chrome.storage.local.get(POSITION_KEY);
    const position = result[POSITION_KEY] as FloatingPosition | undefined;
    if (isFloatingPosition(position)) {
      applyFloatingPosition(button, position);
      return;
    }
  }

  const size = getFloatingSize(button);
  const position: FloatingPosition = {
    left: window.innerWidth - EDGE_VISIBLE,
    top: clamp(window.innerHeight - DEFAULT_BOTTOM, EDGE_MARGIN, window.innerHeight - size - EDGE_MARGIN),
    edge: "right"
  };
  applyFloatingPosition(button, position);
  void savePosition(position);
}

export function applyFloatingPosition(button: HTMLElement, position: FloatingPosition): void {
  const size = getFloatingSize(button);
  const maxLeft = Math.max(EDGE_MARGIN, window.innerWidth - size - EDGE_MARGIN);
  const maxTop = Math.max(EDGE_MARGIN, window.innerHeight - size - EDGE_MARGIN);
  const left = position.edge === "left"
    ? EDGE_VISIBLE - size
    : position.edge === "right"
      ? window.innerWidth - EDGE_VISIBLE
      : clamp(position.left, EDGE_MARGIN, maxLeft);
  if (position.edge) button.dataset.edge = position.edge;
  else delete button.dataset.edge;
  setButtonPosition(button, left, clamp(position.top, EDGE_MARGIN, maxTop));
}

export function keepPositionInViewport(button: HTMLElement): void {
  const hitbox = button.parentElement;
  if (!hitbox || hitbox.hidden || hitbox.dataset.positionReady !== "true") return;
  const edge = button.dataset.edge;
  applyFloatingPosition(button, {
    left: Number.parseFloat(hitbox.style.left) + HITBOX_PADDING,
    top: Number.parseFloat(hitbox.style.top) + HITBOX_PADDING,
    edge: edge === "left" || edge === "right" ? edge : null
  });
}

export function getFloatingSize(button: HTMLElement): number {
  if (button.offsetWidth) return button.offsetWidth;
  const size = Number.parseFloat(getComputedStyle(button).getPropertyValue("--wp-floating-size")) || DEFAULT_APPEARANCE.floatingSize;
  return button.dataset.touch === "true" ? Math.max(44, size) : size;
}

function snapToEdge(button: HTMLElement): void {
  const rect = button.getBoundingClientRect();
  const size = getFloatingSize(button);
  const edge = rect.left + size / 2 < window.innerWidth / 2 ? "left" : "right";
  const left = edge === "left" ? EDGE_VISIBLE - size : window.innerWidth - EDGE_VISIBLE;
  const top = clamp(rect.top, EDGE_MARGIN, window.innerHeight - size - EDGE_MARGIN);
  setButtonPosition(button, left, top);
  button.dataset.edge = edge;
  void savePosition({ left, top, edge });
}

export function settlePosition(button: HTMLElement): void {
  const rect = button.getBoundingClientRect();
  const nearLeft = rect.left <= SNAP_THRESHOLD;
  const nearRight = window.innerWidth - rect.right <= SNAP_THRESHOLD;
  if (nearLeft || nearRight) {
    snapToEdge(button);
    return;
  }

  const left = clamp(rect.left, EDGE_MARGIN, window.innerWidth - button.offsetWidth - EDGE_MARGIN);
  const top = clamp(rect.top, EDGE_MARGIN, window.innerHeight - button.offsetHeight - EDGE_MARGIN);
  setButtonPosition(button, left, top);
  delete button.dataset.edge;
  void savePosition({ left, top, edge: null });
}

function savePosition(position: FloatingPosition): Promise<void> {
  return saveLocal({ [POSITION_KEY]: position });
}

export function setButtonPosition(button: HTMLElement, left: number, top: number): void {
  const hitbox = document.getElementById(FLOATING_HITBOX_ID);
  const target = hitbox ?? button;
  const offset = hitbox ? HITBOX_PADDING : 0;
  target.style.setProperty("left", `${left - offset}px`, "important");
  target.style.setProperty("top", `${top - offset}px`, "important");
  target.style.setProperty("right", "auto", "important");
  target.style.setProperty("bottom", "auto", "important");

  const menu = document.getElementById("wupage-floating-menu");
  if (menu && isMenuOpen(menu)) positionMenu(menu, button);
}

function isMenuOpen(menu: HTMLElement): boolean {
  return !menu.hidden;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function isFloatingPosition(value: unknown): value is FloatingPosition {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as FloatingPosition).left === "number" &&
    Number.isFinite((value as FloatingPosition).left) &&
    typeof (value as FloatingPosition).top === "number" &&
    Number.isFinite((value as FloatingPosition).top) &&
    ((value as FloatingPosition).edge === "left" ||
      (value as FloatingPosition).edge === "right" ||
      (value as FloatingPosition).edge === null)
  );
}

interface FloatingPosition {
  left: number;
  top: number;
  edge: "left" | "right" | null;
}

async function saveLocal(items: Record<string, unknown>): Promise<void> {
  if (!chrome?.runtime?.id) return;
  try {
    await chrome.storage.local.set(items);
  } catch (error) {
    if (error instanceof Error && error.message.includes("Extension context invalidated")) return;
    throw error;
  }
}

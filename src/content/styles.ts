import { onTranslationRoot, translationRoots } from "./dom-roots";
import translationCss from "./translation.css?raw";
import emphasisCss from "../shared/translation-emphasis.css?raw";

const STYLE_ID = "wupage-translation-style";
const CONTENT_CSS = `${translationCss}\n${emphasisCss}`;
const styles = new WeakMap<ShadowRoot, HTMLStyleElement>();
const observers = new WeakMap<ShadowRoot, MutationObserver>();
let subscribed = false;

// The manifest supplies document styles. Only component trees need their own copy.
export function injectContentStyles(): void {
  if (!subscribed) { subscribed = true; onTranslationRoot(ensureShadowStyles); }
  for (const root of translationRoots()) if (root instanceof ShadowRoot) ensureShadowStyles(root);
}

function ensureShadowStyles(root: ShadowRoot): void {
  const owner = root.ownerDocument;
  const view = owner.defaultView;
  if (!owner.documentElement || !view || view.document !== owner) return;
  let style = styles.get(root);
  if (!style) {
    style = owner.createElement("style"); style.id = STYLE_ID;
    styles.set(root, style);
  }
  if (style.textContent !== CONTENT_CSS) style.textContent = CONTENT_CSS;
  style.disabled = false;
  style.removeAttribute("media");
  if (style.parentNode !== root) root.append(style);
  if (!observers.has(root)) {
    // Defer repairs to one task. Host code repeatedly deleting styles cannot
    // create an unbounded synchronous MutationObserver feedback loop.
    let repair: number | undefined;
    const observer = new view.MutationObserver(records => {
      if (repair !== undefined) return;
      if (style!.isConnected && !records.some(record => record.target === style || style!.contains(record.target))) return;
      if (style!.isConnected && style!.textContent === CONTENT_CSS && !style!.disabled && !style!.hasAttribute("media")) return;
      repair = view.setTimeout(() => {
        repair = undefined;
        // The task can outlive a removed frame, shadow host or test realm.
        // Use the owning document rather than ambient DOM constructors.
        if (view.document !== owner || !root.host.isConnected) {
          observer.disconnect(); observers.delete(root); return;
        }
        ensureShadowStyles(root);
      }, 100);
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["media", "disabled"] });
    observers.set(root, observer);
  }
}

/** Browser directory listings can be HTML too. Only accept local document paths. */
export function isLocalHtmlUrl(address?: string): boolean {
  if (!address?.startsWith("file:")) return false;
  try {
    const url = new URL(address);
    const path = decodeURIComponent(url.pathname);
    return !url.hostname && !path.startsWith("//") && /\.(?:html?|xhtml)$/iu.test(path);
  } catch { return false; }
}

/** The browser controls file access independently of the manifest's host permissions. */
export async function hasFileAccess(): Promise<boolean> {
  try {
    return await chrome.extension.isAllowedFileSchemeAccess();
  } catch { return false; }
}

export function getExtensionDetailsUrl(extensionId: string, userAgent: string): string {
  if (/Firefox\//.test(userAgent)) return "about:addons";
  const scheme = /Edg\//.test(userAgent) ? "edge" : "chrome";
  return `${scheme}://extensions/?id=${encodeURIComponent(extensionId)}`;
}

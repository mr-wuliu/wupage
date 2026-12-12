import { afterEach, expect, it, vi } from "vitest";
import { isLocalFileUrl, isRestrictedContentUrl, isTranslatablePageUrl } from "../src/shared/content-access";

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["Chrome/130 Edg/130", "https://microsoftedge.microsoft.com/addons/", true],
  ["Chrome/130 Edg/130", "https://chromewebstore.google.com/detail/test", true],
  ["Chrome/130", "https://chrome.google.com/webstore/detail/test", true],
  ["Chrome/130", "https://chromewebstore.google.com/", true],
  ["Chrome/130", "https://chrome.google.com/other", false],
  ["Chrome/130", "https://microsoftedge.microsoft.com/addons/", false],
  ["Firefox/154", "https://addons.mozilla.org/en-US/firefox/", true],
  ["Firefox/154", "https://accounts.firefox.com/", true],
  ["Firefox/154", "https://addons.cdn.mozilla.net/test", true],
  ["Firefox/154", "https://microsoftedge.microsoft.com/addons/", false],
  ["Firefox/154", "https://chromewebstore.google.com/", false],
  ["Chrome/130 Edg/130", "https://addons.mozilla.org/", false],
  ["Chrome/130 Edg/130", "https://microsoftedge.microsoft.com.example.com/addons/", false],
  ["Firefox/154", "https://example.com/?page=addons.mozilla.org", false],
  ["Chrome/130 Edg/130", "edge://extensions/", true],
  ["Chrome/130", "chrome://settings/", true],
  ["Firefox/154", "about:addons", true],
  ["Chrome/130", "chrome-extension://another/page.html", true],
  ["Chrome/130", "file:///C:/Documents/page.html", false],
  ["Chrome/130 Edg/130", "file:///C:/Documents/report.pdf", false],
  ["Firefox/154", "file:///home/user/page.html", false]
])("identifies restrictions for %s at %s: %s", (userAgent, address, blocked) => {
  vi.stubGlobal("navigator", { userAgent });
  expect(isRestrictedContentUrl(address)).toBe(blocked);
});

it("accepts web pages and local HTML files as translatable documents", () => {
  for (const address of ["https://example.com/article", "http://localhost:8000/page.html", "file:///C:/notes/page.html"]) {
    expect(isTranslatablePageUrl(address), address).toBe(true);
  }
  for (const address of [undefined, "", "chrome://settings/", "edge://extensions/",
    "chrome-extension://another/page.html", "about:blank", "not a url"]) {
    expect(isTranslatablePageUrl(address), String(address)).toBe(false);
  }
});

it("identifies local file documents separately from web pages", () => {
  expect(isLocalFileUrl("file:///C:/notes/page.html")).toBe(true);
  expect(isLocalFileUrl("file:///home/user/report.pdf")).toBe(true);
  for (const address of [undefined, "", "https://example.com/", "http://localhost:8000/", "chrome://settings/", "not a url"]) {
    expect(isLocalFileUrl(address), String(address)).toBe(false);
  }
});

it("keeps inherited-origin frames eligible and treats missing tab metadata as unknown", () => {
  for (const address of ["about:blank", "about:srcdoc", "blob:https://example.com/id", "data:text/html,test"]) {
    expect(isRestrictedContentUrl(address, true)).toBe(false);
    expect(isRestrictedContentUrl(address)).toBe(true);
  }
  expect(isRestrictedContentUrl(undefined)).toBe(false);
  expect(isRestrictedContentUrl("not a url")).toBe(true);
});

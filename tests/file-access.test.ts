import { describe, expect, it } from "vitest";
import manifest from "../public/manifest.json";
import { getExtensionDetailsUrl, isLocalHtmlUrl } from "../src/shared/file-access";

describe("local document access", () => {
  it("matches files in both isolated translation scripts only", () => {
    const scripts = manifest.content_scripts.filter(script => script.matches.includes("file:///*"));
    expect(scripts.map(script => script.js.at(-1)).sort()).toEqual(["content.js", "frame-bootstrap.js"]);
    expect(scripts.every(script => script.world !== "MAIN")).toBe(true);
  });

  it.each([
    "file:///C:/Documents/Annual%20report.HTML?file=test.pdf#section",
    "file:///home/user/%E7%AB%A0%E8%8A%82%2Ehtm",
    "file:///Users/reader/book.xHtMl"
  ])("recognizes HTML by the decoded pathname of %s", address => {
    expect(isLocalHtmlUrl(address)).toBe(true);
  });

  it.each([
    undefined, "invalid", "file:///", "file:///index.html/", "file:///notes.txt?name=test.html",
    "file:///book.pdf#test.html", "file:///backup.html.bak", "file:///page%FF.html",
    "file://server/share/page.html", "file:////server/share/page.html", "https://example.org/page.html"
  ])("rejects unsupported local document addresses: %s", address => {
    expect(isLocalHtmlUrl(address)).toBe(false);
  });

  it("opens extension details in the user's browser", () => {
    expect(getExtensionDetailsUrl("extension-id", "Chrome/130 Edg/130")).toBe("edge://extensions/?id=extension-id");
    expect(getExtensionDetailsUrl("extension-id", "Chrome/130")).toBe("chrome://extensions/?id=extension-id");
    expect(getExtensionDetailsUrl("wupage@example", "Firefox/158")).toBe("about:addons");
  });
});

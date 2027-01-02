// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("popup layout structure", () => {
  it("groups service and display settings above quick translate and the menu grid", () => {
    document.open();
    document.write(readFileSync(resolve(process.cwd(), "popup.html"), "utf8"));
    document.close();

    const top = document.querySelector(".popup-top")!;
    const group = top.querySelector(".settings-group")!;
    expect(group.querySelector(".provider-field #provider")).not.toBeNull();
    expect(group.querySelector(".display-mode-row #translationDisplayMode")).not.toBeNull();

    const quick = document.querySelector("#quickTranslate")!;
    expect(quick.querySelector(".quick-header")).toBeNull();
    expect(quick.querySelector("#quickInput")?.getAttribute("placeholder")).toBe("输入文字，或者粘贴图片。");
    const menu = document.querySelector("[data-popup-menu-grid]")!;
    const footer = document.querySelector("[data-popup-menu-footer]")!;
    expect(top.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(menu.contains(quick)).toBe(true);
    expect(menu.firstElementChild).toBe(quick);
    expect(quick.getAttribute("data-popup-menu-item")).toBe("quickTranslate");
    expect(quick.hasAttribute("data-popup-menu-wide")).toBe(true);
    expect(menu.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const pageAccessNotice = document.querySelector<HTMLDetailsElement>("#pageAccessNotice")!;
    expect(pageAccessNotice.open).toBe(false);
    expect(pageAccessNotice.querySelector("summary")?.textContent).toBe("无法读取当前页面地址？看这里");
    expect(pageAccessNotice.querySelector("#pageAccessWarning")).not.toBeNull();
    expect(pageAccessNotice.querySelector("#fileAccessHelp")).not.toBeNull();
    expect(pageAccessNotice.querySelector("#openFileAccessSettings")).not.toBeNull();
  });
});

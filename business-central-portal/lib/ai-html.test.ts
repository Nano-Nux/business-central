import { describe, expect, it } from "vitest";
import { AI_HTML_TAGS, escapeHtml, safeAiAttributes, sanitizeAiHtml } from "./ai-html";

describe("AI HTML allowlist", () => {
  it("keeps only known classes, valid spans and th scope", () => {
    expect(
      safeAiAttributes("td", [
        { name: "class", value: "num ai-positive evil" },
        { name: "colspan", value: "2" },
        { name: "rowspan", value: "999" },
        { name: "onclick", value: "x()" },
        { name: "style", value: "background:url(https://attacker.test)" },
        { name: "scope", value: "col" },
      ]),
    ).toEqual([
      ["class", "num ai-positive"],
      ["colspan", "2"],
    ]);
    expect(safeAiAttributes("th", [{ name: "scope", value: "row" }])).toEqual([["scope", "row"]]);
    expect(safeAiAttributes("div", [{ name: "colspan", value: "2" }])).toEqual([]);
    expect(safeAiAttributes("td", [{ name: "colspan", value: "2 onclick=x" }])).toEqual([]);
  });

  it("never allows link, media or scripting tags", () => {
    for (const tag of ["A", "IMG", "SCRIPT", "STYLE", "IFRAME", "SVG", "FORM", "INPUT", "VIDEO"]) {
      expect(AI_HTML_TAGS.has(tag)).toBe(false);
    }
  });

  it("escapes error text before it is embedded in HTML", () => {
    expect(escapeHtml(`<img src=x onerror="a('b')">&`)).toBe(
      "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;",
    );
  });

  it("renders nothing outside a browser", () => {
    expect(sanitizeAiHtml("<p>hi</p>")).toBe("");
  });
});

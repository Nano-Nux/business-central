/**
 * Client-side allowlist for AI assistant HTML.
 *
 * The backend already sanitizes every response
 * (business-central-backend/internal/ai/domain/response_html.go). This is
 * defense in depth for stored and legacy messages; keep both lists in step.
 * Only formatting tags, known presentation classes and numeric table spans
 * survive: no URLs, styles, ids or event handlers.
 */

export const AI_HTML_TAGS = new Set([
  "P", "BR", "HR", "DIV", "SPAN",
  "STRONG", "B", "EM", "I", "U", "S",
  "SMALL", "MARK", "SUB", "SUP", "CODE", "PRE",
  "H2", "H3", "H4", "BLOCKQUOTE",
  "UL", "OL", "LI", "DL", "DT", "DD",
  "TABLE", "CAPTION", "THEAD", "TBODY", "TFOOT", "TR", "TH", "TD",
]);

export const AI_HTML_CLASSES = new Set([
  "ai-stat-grid", "ai-stat-card", "stat-label", "stat-note",
  "ai-badge", "ai-positive", "ai-negative", "ai-warning", "ai-muted",
  "ai-note", "ai-restriction-box", "ai-error", "num",
]);

const DROPPED_SELECTOR = [
  "script", "style", "svg", "math", "iframe", "frame", "frameset", "object",
  "embed", "form", "template", "noscript", "textarea", "select", "title",
  "link", "meta", "base", "xmp", "plaintext", "noembed", "noframes",
].join(",");

const MAX_TABLE_SPAN = 20;
const MAX_DEPTH = 32;

/** Returns the attributes an allowed element may keep. Pure, for testing. */
export function safeAiAttributes(
  tagName: string,
  attributes: ReadonlyArray<{ name: string; value: string }>,
): Array<[string, string]> {
  const tag = tagName.toUpperCase();
  const kept: Array<[string, string]> = [];
  for (const { name, value } of attributes) {
    const key = name.toLowerCase();
    if (key === "class") {
      const safe = value.split(/\s+/).filter((c) => AI_HTML_CLASSES.has(c));
      if (safe.length) kept.push(["class", safe.join(" ")]);
    } else if ((key === "colspan" || key === "rowspan") && (tag === "TD" || tag === "TH")) {
      if (/^\s*\d+\s*$/.test(value)) {
        const span = Number(value);
        if (span >= 1 && span <= MAX_TABLE_SPAN) kept.push([key, String(span)]);
      }
    } else if (key === "scope" && tag === "TH" && (value === "col" || value === "row")) {
      kept.push(["scope", value]);
    }
  }
  return kept;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function sanitizeAiHtml(raw: string): string {
  if (!raw || typeof window === "undefined" || typeof DOMParser === "undefined") return "";
  try {
    const doc = new DOMParser().parseFromString(raw, "text/html");
    doc.querySelectorAll(DROPPED_SELECTOR).forEach((el) => el.remove());
    const out = doc.createElement("div");

    const copy = (source: Node, target: Node, depth: number) => {
      for (const child of Array.from(source.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
          target.appendChild(doc.createTextNode(child.textContent ?? ""));
          continue;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) continue;
        const el = child as Element;
        if (el.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;
        if (AI_HTML_TAGS.has(el.tagName) && depth < MAX_DEPTH) {
          const clean = doc.createElement(el.tagName.toLowerCase());
          for (const [name, value] of safeAiAttributes(el.tagName, Array.from(el.attributes))) {
            clean.setAttribute(name, value);
          }
          target.appendChild(clean);
          copy(el, clean, depth + 1);
        } else {
          copy(el, target, depth + 1);
        }
      }
    };

    copy(doc.body, out, 0);
    return out.innerHTML;
  } catch {
    return "";
  }
}

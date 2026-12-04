import sanitizeHtml from "sanitize-html";

const ALLOWED_TAGS = [
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "h2",
  "h3",
  "ul",
  "ol",
  "li",
  "a",
  "blockquote",
  "span",
  "div",
];

const options: sanitizeHtml.IOptions = {
  allowedTags: ALLOWED_TAGS,
  allowedAttributes: {
    a: ["href", "target", "rel"],
  },
  // Only web and mail links are allowed. `javascript:`, `data:` and other
  // schemes are dropped by the parser rather than matched with a regex.
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
  transformTags: {
    a: sanitizeHtml.simpleTransform(
      "a",
      { target: "_blank", rel: "noopener noreferrer" },
      true,
    ),
  },
};

/**
 * Whitelist sanitizer for vendor-authored rich text.
 *
 * This uses a real HTML parser (`sanitize-html`) instead of regular
 * expressions: malformed markup, nested tags and encoding tricks that defeat a
 * regex are normalised before the allowlist is applied.
 */
export function sanitizeRichText(input?: string | null): string | null {
  if (!input) return null;

  const cleaned = sanitizeHtml(String(input), options).trim();

  return cleaned || null;
}

/** Plain-text projection used for search, previews and table cells. */
export function stripHtml(input?: string | null): string {
  if (!input) return "";

  return sanitizeHtml(String(input), {
    allowedTags: [],
    allowedAttributes: {},
  })
    .replace(/\s+/g, " ")
    .trim();
}

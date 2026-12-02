const ALLOWED_TAGS = new Set([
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
]);

const DANGEROUS_BLOCK = /<(script|style|iframe|object|embed|form|input|textarea|select|button|svg|math)\b[^>]*>[\s\S]*?<\/\1>/gi;
const DANGEROUS_SELF = /<(script|style|iframe|object|embed|form|input|textarea|select|button|svg|math)\b[^>]*\/?>/gi;

/**
 * Whitelist sanitizer for vendor-authored rich text. It removes executable
 * markup and every attribute except a safe `href`, so a compromised client
 * cannot inject scripts into the marketplace or the admin console.
 */
export function sanitizeRichText(input?: string | null): string | null {
  if (!input) return null;

  let html = String(input);

  html = html.replace(DANGEROUS_BLOCK, "");
  html = html.replace(DANGEROUS_SELF, "");
  html = html.replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  html = html.replace(/\sstyle\s*=\s*("[^"]*"|'[^']*')/gi, "");

  html = html.replace(
    /<\/?([a-z0-9-]+)([^>]*)>/gi,
    (match: string, rawTag: string, rawAttributes: string) => {
      const tag = String(rawTag).toLowerCase();

      if (!ALLOWED_TAGS.has(tag)) return "";

      if (match.startsWith("</")) return `</${tag}>`;

      if (tag === "a") {
        const hrefMatch = /href\s*=\s*("([^"]*)"|'([^']*)')/i.exec(
          rawAttributes,
        );
        const href = (hrefMatch?.[2] ?? hrefMatch?.[3] ?? "").trim();

        if (!/^(https?:\/\/|mailto:)/i.test(href)) return "<a>";

        const safe = href.replace(/"/g, "&quot;");

        return `<a href="${safe}" target="_blank" rel="noopener noreferrer">`;
      }

      return `<${tag}>`;
    },
  );

  const trimmed = html.trim();

  return trimmed || null;
}

/** Plain-text projection used for search, previews and table cells. */
export function stripHtml(input?: string | null): string {
  if (!input) return "";

  return input
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, " ")
    .trim();
}

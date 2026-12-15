export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

const STYLE = `
:root{--bg:#f7f4ee;--fg:#22201c;--muted:#6b655a;--card:#fffdf8;--line:#e2dccf;--accent:#7a4b1d;--err:#a3271f}
@media (prefers-color-scheme: dark){:root{--bg:#1b1a17;--fg:#ece6da;--muted:#a59d8e;--card:#25231f;--line:#3a362f;--accent:#e0a96d;--err:#ff8a80}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.7 system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif}
main{max-width:720px;margin:0 auto;padding:32px 16px 64px}h1{font-size:1.6rem;margin:0 0 .5rem}h2{font-size:1.1rem;margin:1.5rem 0 .5rem}h3{font-size:1rem;margin:1.2rem 0 .3rem}
.muted{color:var(--muted)}.error{color:var(--err);font-weight:600}.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin:16px 0}
label{display:block;margin:.5rem 0}input{display:block;width:100%;padding:.6rem;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg);font:inherit}
button,.button{display:inline-block;margin-top:.75rem;padding:.6rem 1rem;border:0;border-radius:8px;background:var(--accent);color:var(--bg);font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
button.secondary{background:transparent;color:var(--muted);border:1px solid var(--line)}
.key{font:600 1.2rem ui-monospace,monospace;background:var(--card);border:1px dashed var(--accent);padding:12px;border-radius:8px;word-break:break-all}
h1.logo{margin:0 0 .5rem}h1.logo img{display:block;width:100%;max-width:560px;height:auto;margin:0 auto}
.lead{font-size:1.35rem;font-weight:700;text-align:center;margin:.25rem 0 0}.tagline{text-align:center;margin:.25rem 0 1rem}
.howto{border:2px solid var(--accent)}.howto h2{margin-top:0}.howto .key{margin:.5rem 0}.howto .key code{background:none;padding:0;overflow-wrap:anywhere}
.badge{display:inline-block;font-size:.75rem;font-weight:600;padding:0 .5rem;border:1px solid var(--accent);border-radius:999px;color:var(--accent);vertical-align:middle}
.lore{border-top:1px solid var(--line);padding-top:.25rem}.lore:first-of-type{border-top:0}.lore h3{margin-top:.6rem}.settled{border-left:3px solid var(--accent);padding-left:10px}
a{color:var(--accent)}
ul.timeline{list-style:none;padding:0}ul.timeline li{border-left:3px solid var(--line);padding:4px 12px;margin:8px 0}code{font-family:ui-monospace,monospace;background:var(--card);padding:1px 4px;border-radius:4px}
`;

/** Static files in apps/game/public, served by Workers static assets. */
const ICONS = `<link rel="icon" href="/favicon.ico" sizes="any"><link rel="icon" type="image/png" sizes="32x32" href="/icon-32.png"><link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png">`;

/** Link-preview tags (Open Graph, X card) for a public page; image URLs must be absolute. */
export interface ShareMeta {
  url: string;
  description: string;
}
function shareTags(title: string, m: ShareMeta): string {
  const origin = new URL(m.url).origin;
  const image = `${origin}/og-image.jpg`;
  const t = escapeHtml(title);
  const d = escapeHtml(m.description);
  return [
    `<meta name="description" content="${d}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="MCP Quest">`,
    `<meta property="og:title" content="${t}">`,
    `<meta property="og:description" content="${d}">`,
    `<meta property="og:url" content="${escapeHtml(m.url)}">`,
    `<meta property="og:image" content="${escapeHtml(image)}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="MCP Quest">`,
    `<meta property="og:locale" content="ja_JP">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${t}">`,
    `<meta name="twitter:description" content="${d}">`,
    `<meta name="twitter:image" content="${escapeHtml(image)}">`,
  ].join("");
}

export function page(title: string, body: string, status = 200, script?: string, share?: ShareMeta): Response {
  const nonce = script ? crypto.randomUUID() : "";
  const scriptTag = script ? `<script nonce="${nonce}">${script}</script>` : "";
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>${share ? shareTags(title, share) : ""}${ICONS}<style>${STYLE}</style></head><body><main>${body}</main>${scriptTag}</body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none';${nonce ? ` script-src 'nonce-${nonce}';` : ""} style-src 'unsafe-inline'; img-src 'self'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'`,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

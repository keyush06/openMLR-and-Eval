#!/usr/bin/env node
// Turns notes/NN-*.md into standalone, offline HTML pages next to them.
// No dependencies. Handles the markdown subset these notes use: headings,
// tables, fenced code, flat lists, blockquotes, inline code / links / bold / italic.
// Usage: node notes/build-html.mjs

import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const FILES = readdirSync(DIR).filter((f) => /^\d+-.+\.md$/.test(f)).sort();

const DOCS = FILES.map((file) => {
  const [, num, rest] = file.match(/^(\d+)-(.+)\.md$/);
  const words = rest.replace(/-/g, " ");
  return {
    file,
    html: file.replace(/\.md$/, ".html"),
    label: `${Number(num)}. ${words[0].toUpperCase()}${words.slice(1)}`,
  };
});

// Verdict / severity words rendered as colored pills.
const BADGE = {
  supported: "good", ok: "good",
  info: "info",
  partial: "warn", warning: "warn",
  unsupported: "bad", contradicted: "bad", critical: "bad",
  no_evidence: "neutral", unverified: "neutral",
};
const WORDS = Object.keys(BADGE).sort((a, b) => b.length - a.length).join("|");
// A table cell made only of verdict words, numbers, arrows and punctuation.
const BADGE_ONLY_CELL = new RegExp(`^[\\s\\d().,:/→-]*(?:\\b(?:${WORDS})\\b[\\s\\d().,:/→-]*)+$`);
const BADGE_WORD_G = new RegExp(`\\b(${WORDS})\\b`, "g");

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const badge = (w) => `<span class="badge ${BADGE[w]}">${w}</span>`;
const plain = (md) => md.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "");
const tocLabel = (md) =>
  plain(md.replace(/\s*\(\[[^\]]*\]\([^)]*\)\)\s*$/, "")).replace(/\s+\([^()]*\)$/, "");
const slugify = (md) =>
  plain(md).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60).replace(/-$/, "");

function link(text, href) {
  const h = href.replace(/^((?!https?:)[^#]*?)\.md(#|$)/, "$1.html$2");
  const ext = /^https?:/.test(h);
  const cls = ext ? "ext" : /\.html(#|$)|^#/.test(h) ? "" : "src";
  const attrs = (cls ? ` class="${cls}"` : "") + (ext ? ' target="_blank" rel="noopener"' : "");
  return `<a href="${h}"${attrs}>${text}</a>`;
}

function inline(md) {
  const slots = [];
  const hold = (html) => `${slots.push(html) - 1}`;
  let s = md.replace(/`([^`]+)`/g, (_, code) =>
    hold(BADGE[code] ? badge(code) : `<code>${esc(code)}</code>`));
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, href) => hold(link(text, href)));
  s = s.replace(/\*\*(.+?)\*\*/g, (_, t) => (BADGE[t] ? badge(t) : `<strong>${t}</strong>`));
  s = s.replace(/(^|[\s("→])\*(?=\S)(.+?)(?<=\S)\*(?=[\s).,:;!?]|$)/g, "$1<em>$2</em>");
  while (/\d+/.test(s)) s = s.replace(/(\d+)/g, (_, n) => slots[n]);
  return s;
}

function cell(raw) {
  const flat = raw.replace(/\*\*|`/g, "").trim();
  if (BADGE_ONLY_CELL.test(flat)) return esc(flat).replace(BADGE_WORD_G, (w) => badge(w));
  return inline(raw.trim());
}

function splitRow(line) {
  const body = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "\\" && body[i + 1] === "|") { cur += "|"; i++; continue; }
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) { cells.push(cur); cur = ""; continue; }
    cur += ch;
  }
  cells.push(cur);
  return cells;
}

const BLOCK = /^(```|#{1,6}\s|---\s*$|\||>|\s*(?:[-*]|\d+\.)\s)/;
const LIST_ITEM = /^\s*(?:([-*])|(\d+)\.)\s+(.*)$/;
const TABLE_SEP = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function parse(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  const toc = [];
  const used = new Set();
  let title = "";
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) { i++; continue; }

    if ((m = line.match(/^```(\w*)/))) {
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) buf.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(buf.join("\n"))}</code></pre>`);
      continue;
    }

    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      const level = m[1].length;
      const text = m[2].trim();
      i++;
      if (level === 1) {
        title = plain(text);
        out.push(`<h1>${inline(text)}</h1>`);
        continue;
      }
      let id = slugify(text) || "section";
      for (let n = 2; used.has(id); n++) id = `${slugify(text)}-${n}`;
      used.add(id);
      if (level <= 3) toc.push({ level, id, label: tocLabel(text) });
      out.push(`<h${level} id="${id}">${inline(text)}<a class="anchor" href="#${id}" aria-label="Link to this section">#</a></h${level}>`);
      continue;
    }

    if (/^---\s*$/.test(line)) { out.push("<hr>"); i++; continue; }

    if (line.trim().startsWith("|") && TABLE_SEP.test(lines[i + 1] ?? "")) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(splitRow(lines[i++]));
      const th = head.map((c) => `<th>${inline(c.trim())}</th>`).join("");
      const tb = rows.map((r) => `<tr>${r.map((c) => `<td>${cell(c)}</td>`).join("")}</tr>`).join("\n");
      out.push(`<div class="table-wrap"><table><thead><tr>${th}</tr></thead><tbody>\n${tb}\n</tbody></table></div>`);
      continue;
    }

    if (/^>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
      out.push(`<blockquote><p>${inline(buf.join(" "))}</p></blockquote>`);
      continue;
    }

    if ((m = line.match(LIST_ITEM))) {
      const ordered = Boolean(m[2]);
      const start = ordered ? Number(m[2]) : 1;
      const items = [];
      while (i < lines.length) {
        const l = lines[i];
        const mm = l.match(LIST_ITEM);
        if (mm && Boolean(mm[2]) === ordered) { items.push(mm[3]); i++; continue; }
        if (!mm && l.trim() && items.length && !BLOCK.test(l.trimStart())) {
          items[items.length - 1] += " " + l.trim();
          i++;
          continue;
        }
        break;
      }
      const tag = ordered ? "ol" : "ul";
      const startAttr = ordered && start !== 1 ? ` start="${start}"` : "";
      out.push(`<${tag}${startAttr}>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</${tag}>`);
      continue;
    }

    const buf = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !BLOCK.test(lines[i])) buf.push(lines[i++].trim());
    out.push(`<p>${inline(buf.join(" "))}</p>`);
  }
  return { title, body: out.join("\n"), toc };
}

const LIGHT = `
  --bg:#fafaf9; --surface:#ffffff; --surface-2:#f3f4f6; --fg:#1c1e21; --muted:#5f6672;
  --border:#e2e4e8; --accent:#2b59c3; --accent-soft:#ebf1fd; --row-hover:#f8f9fb;
  --code-bg:#f2f3f5; --pre-bg:#f6f7f9;
  --good-bg:#e3f4e8; --good-fg:#17663a; --info-bg:#e6eefc; --info-fg:#2350b0;
  --warn-bg:#fcf0d8; --warn-fg:#875400; --bad-bg:#fce6e4; --bad-fg:#b3261e;
  --neutral-bg:#eceef2; --neutral-fg:#4a5260; color-scheme:light;`;
const DARK = `
  --bg:#0f1115; --surface:#151820; --surface-2:#1b1f27; --fg:#e4e7ec; --muted:#98a0ad;
  --border:#2a2f39; --accent:#7ea3ff; --accent-soft:#1a2440; --row-hover:#191d25;
  --code-bg:#1d212a; --pre-bg:#141820;
  --good-bg:#12301f; --good-fg:#7dd3a0; --info-bg:#172744; --info-fg:#94b4ff;
  --warn-bg:#33270e; --warn-fg:#f2c46b; --bad-bg:#3b1715; --bad-fg:#ff958a;
  --neutral-bg:#252a33; --neutral-fg:#b3bcc9; color-scheme:dark;`;

const MONO = `ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace`;

const CSS = `
:root{${LIGHT}}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${DARK}}}
:root[data-theme="dark"]{${DARK}}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
.topbar{position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:20px;padding:0 24px;height:52px;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:saturate(1.4) blur(10px);-webkit-backdrop-filter:saturate(1.4) blur(10px);border-bottom:1px solid var(--border)}
.brand{font-weight:650;font-size:14px;white-space:nowrap}
.docs{display:flex;gap:6px;overflow-x:auto}
.docs a{font-size:13.5px;padding:5px 12px;border-radius:999px;color:var(--muted);white-space:nowrap}
.docs a:hover{background:var(--surface-2);color:var(--fg);text-decoration:none}
.docs a.current{background:var(--accent-soft);color:var(--accent);font-weight:600}
.layout{display:grid;grid-template-columns:240px minmax(0,1fr);gap:56px;max-width:1260px;margin:0 auto;padding:36px 24px 120px}
.toc{position:sticky;top:76px;max-height:calc(100vh - 96px);overflow:auto;font-size:13.5px;line-height:1.45}
.toc summary{display:none}
.toc ul{list-style:none;margin:0;padding:0;border-left:1px solid var(--border)}
.toc li{margin:0}
.toc li a{display:block;padding:4px 0 4px 14px;margin-left:-1px;border-left:2px solid transparent;color:var(--muted)}
.toc li.lvl-3 a{padding-left:26px;font-size:12.75px}
.toc li a:hover{color:var(--fg);text-decoration:none}
.toc li a.active{color:var(--accent);border-left-color:var(--accent);font-weight:600}
.content{max-width:940px;min-width:0}
h1,h2,h3,h4{line-height:1.25;letter-spacing:-.01em;scroll-margin-top:72px}
h1{font-size:2.05rem;margin:0 0 .5em;font-weight:720}
h1+p{font-size:1.06rem;color:var(--muted)}
h2{font-size:1.5rem;margin:2.2em 0 .7em;font-weight:680}
h3{font-size:1.15rem;margin:1.9em 0 .6em;font-weight:650}
hr{border:0;border-top:1px solid var(--border);margin:3em 0 0}
hr+h2{margin-top:1.3em}
.anchor{margin-left:.4em;color:var(--muted);font-weight:400;opacity:0;transition:opacity .15s}
h2:hover .anchor,h3:hover .anchor,.anchor:focus{opacity:.6}
.anchor:hover{color:var(--accent);text-decoration:none}
p,ul,ol{margin:0 0 1em}
ul,ol{padding-left:1.4em}
li{margin:.3em 0}
li::marker{color:var(--muted)}
strong{font-weight:650}
code{font-family:${MONO};font-size:.86em;background:var(--code-bg);padding:.1em .38em;border-radius:5px;border:1px solid var(--border);overflow-wrap:anywhere}
pre{background:var(--pre-bg);border:1px solid var(--border);border-radius:10px;padding:14px 18px;overflow-x:auto;margin:0 0 1.3em;line-height:1.5}
pre code{background:none;border:0;padding:0;font-size:13px;overflow-wrap:normal}
blockquote{margin:1.4em 0;padding:12px 18px;background:var(--accent-soft);border-left:4px solid var(--accent);border-radius:0 8px 8px 0}
blockquote p{margin:0}
.table-wrap{overflow-x:auto;margin:1.2em 0 1.6em;border:1px solid var(--border);border-radius:10px;background:var(--surface)}
table{border-collapse:collapse;width:100%;font-size:14.5px;line-height:1.5}
th,td{text-align:left;vertical-align:top;padding:9px 14px;border-bottom:1px solid var(--border)}
th{background:var(--surface-2);font-weight:620;font-size:13px;color:var(--muted)}
tbody tr:last-child td{border-bottom:0}
tbody tr:hover td{background:var(--row-hover)}
a.src{font-family:${MONO};font-size:.84em}
a.ext::after{content:"\\2197";font-size:.8em;margin-left:2px}
.badge{display:inline-block;font:600 12px/1.65 ${MONO};padding:0 8px;border-radius:999px;background:var(--neutral-bg);color:var(--neutral-fg);white-space:nowrap;vertical-align:1px}
.badge.good{background:var(--good-bg);color:var(--good-fg)}
.badge.info{background:var(--info-bg);color:var(--info-fg)}
.badge.warn{background:var(--warn-bg);color:var(--warn-fg)}
.badge.bad{background:var(--bad-bg);color:var(--bad-fg)}
.footer{margin-top:4em;padding-top:1.2em;border-top:1px solid var(--border);font-size:13px;color:var(--muted)}
@media (max-width:960px){
  .layout{grid-template-columns:1fr;gap:0;padding-top:20px}
  .toc{position:static;max-height:none;margin-bottom:28px;border:1px solid var(--border);border-radius:10px;padding:10px 14px;background:var(--surface)}
  .toc summary{display:list-item;cursor:pointer;font-weight:600;font-size:14px}
  .toc[open] summary{margin-bottom:8px}
}
@media (max-width:600px){
  .layout{padding:16px 16px 80px}
  .topbar{padding:0 16px;gap:12px}
  .brand{display:none}
  h1{font-size:1.6rem}
  table{min-width:560px}
}
@media print{
  .topbar,.sidebar,.anchor{display:none}
  .layout{display:block;padding:0}
  .table-wrap{overflow:visible}
  pre{white-space:pre-wrap}
}`;

const JS = `
(() => {
  const toc = document.querySelector(".toc");
  if (toc && matchMedia("(max-width: 960px)").matches) toc.removeAttribute("open");
  const links = [...document.querySelectorAll(".toc a")];
  const heads = links.map((a) => document.getElementById(a.hash.slice(1))).filter(Boolean);
  const update = () => {
    let cur = heads[0];
    for (const h of heads) { if (h.getBoundingClientRect().top < 120) cur = h; else break; }
    for (const a of links) a.classList.toggle("active", Boolean(cur) && a.hash === "#" + cur.id);
  };
  addEventListener("scroll", update, { passive: true });
  update();
})();`;

function page(doc, { title, body, toc }) {
  const nav = DOCS.map((d) =>
    `<a href="${d.html}"${d.file === doc.file ? ' class="current" aria-current="page"' : ""}>${esc(d.label)}</a>`).join("");
  const tocItems = toc.map((t) => `<li class="lvl-${t.level}"><a href="#${t.id}">${esc(t.label)}</a></li>`).join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}
</style>
</head>
<body>
<header class="topbar">
  <span class="brand">OpenMLR notes</span>
  <nav class="docs" aria-label="Notes">${nav}</nav>
</header>
<div class="layout">
  <aside class="sidebar">
    <details class="toc" open>
      <summary>On this page</summary>
      <ul>
${tocItems}
      </ul>
    </details>
  </aside>
  <main class="content">
${body}
    <p class="footer">Generated from <a href="${doc.file}">${doc.file}</a>. After editing the markdown, re-run <code>node notes/build-html.mjs</code>.</p>
  </main>
</div>
<script>${JS}
</script>
</body>
</html>
`;
}

for (const doc of DOCS) {
  const parsed = parse(readFileSync(join(DIR, doc.file), "utf8"));
  writeFileSync(join(DIR, doc.html), page(doc, parsed));
  console.log(`${doc.file} -> ${doc.html} (${parsed.toc.length} sections)`);
}

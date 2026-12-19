/* The network map as one web page that opens in any browser, without ExoIPtools and without the internet.
   Names come from devices on the network, so nothing from them may turn into markup: everything goes through
   esc(), the data block has no "<", and the page's own script only uses textContent. */

export interface PageTexts {
  title: string;
  /** "State on 19.12.2026, 10:30" */
  asOf: string;
  hint: string;
  close: string;
}
export interface PageDevice {
  id: string;
  ip: string;
  name: string;
  /** Lines of the details: [label, value]. */
  rows: [string, string][];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const data = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, " ");

const CSS = `
:root{--bg:#f4f6f9;--panel:#fff;--border:#cfd7e0;--text:#17202b;--muted:#6b7684;--accent:#0f8bff;--good:#12a150;--bad:#e5484d;color-scheme:light dark}
@media(prefers-color-scheme:dark){:root{--bg:#0f1318;--panel:#161b22;--border:#303945;--text:#e6ebf1;--muted:#8691a0;--accent:#3ea2ff;--good:#3fcf7f;--bad:#ff6369}}
*{box-sizing:border-box}
body{margin:0;padding:20px;background:var(--bg);color:var(--text);font:14px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
h1{font-size:20px;margin:0 0 4px}p{margin:0 0 14px;color:var(--muted)}
#map{background:var(--panel);border:1px solid var(--border);border-radius:10px;overflow-x:auto}
#map svg{display:block;margin:auto}
.rays line{stroke:var(--muted);stroke-opacity:.45;stroke-width:1.2}.rays line.on{stroke:var(--accent);stroke-opacity:.6}.rays line.off{stroke-dasharray:4 5}
.node{color:var(--text);cursor:pointer;outline:none}.node.net{cursor:default;color:var(--muted)}
.node>circle{fill:var(--panel);stroke:var(--border);stroke-width:1.5}.node.net>path{fill:none;stroke:currentColor;stroke-width:1.5}
.node.unknown .pic{color:var(--muted)}.node.off>.pic{opacity:.4}.node.off>text{opacity:.6}
.node[data-id]:hover>circle:first-of-type,.node:focus-visible>circle:first-of-type,.node.sel>circle:first-of-type{stroke:var(--accent);stroke-width:3}
.node>.dot{fill:var(--good);stroke:var(--panel)}.node.off>.dot{fill:var(--bad)}
.node text{fill:var(--text);font-size:12.5px;text-anchor:middle;paint-order:stroke;stroke:var(--panel);stroke-width:4px;stroke-linejoin:round}
.node text.ip{fill:var(--muted);font-size:11.5px}.node text.tag{fill:var(--good);font-size:10px;font-weight:700}
#info{position:fixed;right:20px;top:20px;width:320px;max-width:calc(100vw - 40px);max-height:calc(100vh - 40px);overflow:auto;background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:14px;box-shadow:0 10px 30px rgba(0,0,0,.3)}
#info[hidden]{display:none}#info h2{font-size:16px;margin:0 30px 10px 0;overflow-wrap:anywhere}
#close{position:absolute;right:8px;top:8px;border:0;background:none;color:var(--muted);font-size:22px;line-height:1;cursor:pointer;padding:4px 8px}
#links{display:flex;gap:6px;margin-bottom:12px}#links a{border:1px solid var(--border);border-radius:6px;padding:4px 10px;color:var(--accent);text-decoration:none}
dl{display:grid;grid-template-columns:auto 1fr;gap:5px 12px;margin:0}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere;white-space:pre-wrap}
@media print{#info{display:none}}
`;

const SCRIPT = `
var all = JSON.parse(document.getElementById("devices").textContent);
var info = document.getElementById("info"), nodes = [].slice.call(document.querySelectorAll(".node[data-id]"));
function show(node) {
  nodes.forEach(function (n) { n.classList.toggle("sel", n === node); });
  var d = node && all.filter(function (x) { return x.id === node.getAttribute("data-id"); })[0];
  info.hidden = !d;
  if (!d) return;
  document.getElementById("name").textContent = d.name;
  var links = document.getElementById("links"), rows = document.getElementById("rows");
  links.textContent = rows.textContent = "";
  [["http", "http://" + d.ip + "/"], ["https", "https://" + d.ip + "/"], ["SSH", "ssh://" + d.ip]].forEach(function (l) {
    var a = document.createElement("a");
    a.textContent = l[0]; a.href = l[1]; a.rel = "noopener noreferrer";
    if (l[0] !== "SSH") a.target = "_blank";
    links.appendChild(a);
  });
  d.rows.forEach(function (r) {
    var t = document.createElement("dt"), v = document.createElement("dd");
    t.textContent = r[0]; v.textContent = r[1];
    rows.appendChild(t); rows.appendChild(v);
  });
}
nodes.forEach(function (n) {
  n.addEventListener("click", function (e) { e.stopPropagation(); show(n); });
  n.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); show(n); } });
});
info.addEventListener("click", function (e) { e.stopPropagation(); });
document.getElementById("close").addEventListener("click", function () { show(null); });
document.addEventListener("click", function () { show(null); });
document.addEventListener("keydown", function (e) { if (e.key === "Escape") show(null); });
`;

/** `svg`: the map's own markup, already serialized. `file`: the saved map, so that ExoIPtools can open the page again. */
export function toPage(svg: string, devices: PageDevice[], file: string, x: PageTexts): string {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>${esc(x.title)}</title>
<style>${CSS}</style>
</head>
<body>
<h1>${esc(x.title)}</h1>
<p>${esc(x.asOf)} · ${esc(x.hint)}</p>
<div id="map">${svg}</div>
<aside id="info" hidden><button id="close" type="button" aria-label="${esc(x.close)}">×</button><h2 id="name"></h2><div id="links"></div><dl id="rows"></dl></aside>
<script type="application/json" id="devices">${data(devices)}</script>
<script type="application/json" id="exoiptools-map">${data(JSON.parse(file))}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

/** The saved map inside such a page, or null. */
export function mapInPage(text: string): string | null {
  return /<script type="application\/json" id="exoiptools-map">([^<]*)<\/script>/.exec(text)?.[1] ?? null;
}

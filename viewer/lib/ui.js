export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const md = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");
export const num = (n) => (n ?? 0).toLocaleString("en-US");
export const ms = (v) => (v == null ? "–" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
export const short = (id) => String(id).split("::").pop();
export const serves = (v) => (v === null || v === undefined ? "varies" : String(v).toLowerCase());
export const STATUS_LABEL = { stale: "Stale", missing: "Missing in service", recent: "Recent", active: "Active", unreferenced: "Unreferenced", unknown: "State unknown" };
export const badge = (st) => `<span class="badge b-${st}">${STATUS_LABEL[st] || st}</span>`;

export function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 1800);
}

export async function copy(text, what = "Copied") {
  await navigator.clipboard.writeText(text);
  toast(`${what} copied`);
}

/** A code block with a copy button. */
export const codeBlock = (code, label = "Command") =>
  `<div class="codeblock"><button class="btn tiny copy" data-copy="${esc(code)}" data-what="${esc(label)}">Copy</button><pre>${esc(code)}</pre></div>`;

export function bindCopies(root = document) {
  for (const b of $$("[data-copy]", root)) b.onclick = () => copy(b.dataset.copy, b.dataset.what || "Text");
}

export const icon = {
  copy: '<svg viewBox="0 0 16 16"><rect x="5" y="5" width="9" height="9" rx="1.5"/><path d="M11 5V3.5A1.5 1.5 0 009.5 2h-6A1.5 1.5 0 002 3.5v6A1.5 1.5 0 003.5 11H5"/></svg>',
  code: '<svg viewBox="0 0 16 16"><path d="M5 4L1 8l4 4M11 4l4 4-4 4"/></svg>',
  plus: '<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>',
  check: '<svg viewBox="0 0 16 16"><path d="M3 8.5l3 3 7-7"/></svg>',
};

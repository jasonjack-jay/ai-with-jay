// AI with Jay polls: the whole front end. Put <div class="aiwj-poll" data-poll="<id>" data-api="<service url>"></div>
// in a page and load this script. What it sends: the option you pick, and nothing else. No cookies, no ids.
// It remembers that you voted in this browser only (localStorage), so it can show you the totals.
// Source and the service it talks to: https://github.com/jasonjack-jay/ai-with-jay/tree/main/poll
(() => {
  const css = `
.aiwj-poll { border: 1px solid var(--line, currentColor); border-radius: 18px; padding: 1.25rem 1.5rem; margin-block: 1rem; }
.aiwj-poll h4 { margin: 0 0 .75rem; font-size: 1.15em; }
.aiwj-poll .aiwj-opts { display: flex; flex-wrap: wrap; gap: .5rem; }
.aiwj-poll button { font: inherit; cursor: pointer; padding: .5rem 1rem; border-radius: 999px; border: 1px solid var(--accent, currentColor); background: transparent; color: var(--text, inherit); }
.aiwj-poll button:hover, .aiwj-poll button:focus-visible { background: var(--accent, currentColor); color: var(--on-accent, inherit); }
.aiwj-poll .aiwj-row { display: grid; grid-template-columns: minmax(6rem, 14rem) 1fr 3rem; gap: .75rem; align-items: center; margin-block: .35rem; }
.aiwj-poll .aiwj-bar { height: .7rem; border-radius: 999px; background: color-mix(in oklab, var(--accent, currentColor) 18%, transparent); overflow: hidden; }
.aiwj-poll .aiwj-bar > span { display: block; height: 100%; background: var(--accent, currentColor); }
.aiwj-poll .aiwj-row.aiwj-mine .aiwj-label { font-weight: 700; }
.aiwj-poll .aiwj-n { text-align: right; font-variant-numeric: tabular-nums; }
.aiwj-poll .aiwj-small { color: var(--muted, inherit); font-size: .85em; margin: .75rem 0 0; }
@media print { .aiwj-poll button { display: none; } }`;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);

  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    n.append(...kids);
    return n;
  };
  const key = (id) => `aiwj-poll:${id}`;
  const note = "Anonymous: only your choice is sent. No cookies, no names, no IP addresses kept.";

  function results(box, poll, mine) {
    const total = Object.values(poll.counts).reduce((a, b) => a + b, 0);
    box.replaceChildren(el("h4", {}, poll.question));
    for (const o of poll.options) {
      const n = poll.counts[o.id] ?? 0;
      const bar = el("span");
      bar.style.width = `${total ? (100 * n) / total : 0}%`;
      box.append(el("div", { class: `aiwj-row${o.id === mine ? " aiwj-mine" : ""}` }, el("span", { class: "aiwj-label" }, o.label + (o.id === mine ? " ✓" : "")), el("div", { class: "aiwj-bar" }, bar), el("span", { class: "aiwj-n" }, String(n))));
    }
    box.append(el("p", { class: "aiwj-small" }, `${total} vote${total === 1 ? "" : "s"} so far${poll.open ? "" : " · closed"}. ${note}`));
  }

  function ballot(box, poll, api) {
    box.replaceChildren(el("h4", {}, poll.question));
    const opts = el("div", { class: "aiwj-opts" });
    for (const o of poll.options) {
      const b = el("button", { type: "button" }, o.label);
      b.addEventListener("click", async () => {
        opts.querySelectorAll("button").forEach((x) => (x.disabled = true));
        try {
          const r = await fetch(`${api}/polls/${encodeURIComponent(poll.id)}/vote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ option: o.id }), credentials: "omit" });
          const body = await r.json();
          if (!r.ok) throw new Error(body.message || r.status);
          localStorage.setItem(key(poll.id), o.id);
          results(box, body, o.id);
        } catch (e) {
          box.append(el("p", { class: "aiwj-small" }, `That didn't go through (${e.message}). Try again in a moment.`));
          opts.querySelectorAll("button").forEach((x) => (x.disabled = false));
        }
      });
      opts.append(b);
    }
    box.append(opts, el("p", { class: "aiwj-small" }, note));
  }

  async function mount(box) {
    const id = box.dataset.poll, api = box.dataset.api?.replace(/\/$/, "");
    box.replaceChildren(el("p", { class: "aiwj-small" }, "Loading the poll…"));
    try {
      const r = await fetch(`${api}/polls/${encodeURIComponent(id)}`, { credentials: "omit" });
      const poll = await r.json();
      if (!r.ok) throw new Error(poll.message || r.status);
      const mine = localStorage.getItem(key(id));
      mine || !poll.open ? results(box, poll, mine) : ballot(box, poll, api);
    } catch (e) {
      box.replaceChildren(el("p", { class: "aiwj-small" }, `The poll couldn't load (${e.message}).`));
    }
  }
  const start = () => document.querySelectorAll(".aiwj-poll[data-poll][data-api]").forEach(mount);
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", start) : start();
})();

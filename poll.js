// AI with Jay polls: the whole front end. Put <div class="aiwj-poll" data-poll="<id>" data-api="<service url>"></div>
// in a page and load this script (several questions: data-poll="<id>,<id>"). What it sends: the option you pick for each
// question, one question per request, and nothing else. No cookies, no ids.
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
.aiwj-poll .aiwj-q + .aiwj-q { margin-top: 1.25rem; padding-top: 1.25rem; border-top: 1px solid var(--line, currentColor); }
.aiwj-poll button[aria-pressed="true"] { background: var(--accent, currentColor); color: var(--on-accent, inherit); }
.aiwj-poll .aiwj-actions { margin-top: 1.25rem; }
.aiwj-poll .aiwj-thanks { margin: 0 0 1.25rem; padding: .75rem 1rem; border-radius: 12px; font-weight: 700; background: color-mix(in oklab, var(--positive, var(--accent, currentColor)) 22%, transparent); }
.aiwj-poll .aiwj-error { margin: .75rem 0 0; padding: .6rem .9rem; border-radius: 12px; font-weight: 600; background: color-mix(in oklab, var(--negative, currentColor) 22%, transparent); }
.aiwj-poll .aiwj-send { font-weight: 700; background: var(--accent, currentColor); color: var(--on-accent, inherit); }
.aiwj-poll button:disabled { opacity: .45; cursor: default; }
.aiwj-poll .aiwj-send:disabled:hover { background: var(--accent, currentColor); }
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

  // A box can hold several questions: data-poll="<id>,<id>,…". Each question is its own counter on the
  // server, so answers are never linked to each other. Results show only once every question is answered.
  function bars(poll, mine) {
    const total = Object.values(poll.counts).reduce((a, b) => a + b, 0);
    const part = el("div", { class: "aiwj-q" }, el("h4", {}, poll.question));
    for (const o of poll.options) {
      const n = poll.counts[o.id] ?? 0;
      const bar = el("span");
      bar.style.width = `${total ? (100 * n) / total : 0}%`;
      part.append(el("div", { class: `aiwj-row${o.id === mine ? " aiwj-mine" : ""}` }, el("span", { class: "aiwj-label" }, o.label + (o.id === mine ? " ✓" : "")), el("div", { class: "aiwj-bar" }, bar), el("span", { class: "aiwj-n" }, String(n))));
    }
    part.append(el("p", { class: "aiwj-small" }, `${total} vote${total === 1 ? "" : "s"} so far${poll.open ? "" : " · closed"}.`));
    return part;
  }

  function results(box, polls, thanks) {
    const banner = thanks ? [el("p", { class: "aiwj-thanks", role: "status" }, "Thank you! Your answers are in. Here's how everyone has answered so far.")] : [];
    box.replaceChildren(...banner, ...polls.map((p) => bars(p, localStorage.getItem(key(p.id)))), el("p", { class: "aiwj-small" }, note));
  }

  function ballot(box, polls, api) {
    const todo = polls.filter((p) => p.open && !localStorage.getItem(key(p.id)));
    const picks = new Map();
    const send = el("button", { type: "button", class: "aiwj-send", disabled: "" }, todo.length > 1 ? "Send my answers" : "Send");
    const status = el("p", { class: "aiwj-small" }, todo.length > 1 ? `Answer all ${todo.length} to see the results.` : note);
    const refresh = () => {
      send.disabled = picks.size < todo.length;
      if (todo.length > 1) status.textContent = picks.size < todo.length ? `${picks.size} of ${todo.length} answered. Answer all ${todo.length} to see the results.` : `All answered. ${note}`;
    };
    const parts = todo.map((p) => {
      const opts = el("div", { class: "aiwj-opts", role: "group", "aria-label": p.question });
      for (const o of p.options) {
        const b = el("button", { type: "button", "aria-pressed": "false" }, o.label);
        b.addEventListener("click", () => {
          opts.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", "false"));
          b.setAttribute("aria-pressed", "true");
          picks.set(p.id, o.id);
          refresh();
        });
        opts.append(b);
      }
      return el("div", { class: "aiwj-q" }, el("h4", {}, p.question), opts);
    });
    send.addEventListener("click", async () => {
      send.disabled = true;
      box.querySelectorAll(".aiwj-opts button").forEach((x) => (x.disabled = true));
      const failed = [];
      for (const [id, option] of picks) {
        try {
          const r = await fetch(`${api}/polls/${encodeURIComponent(id)}/vote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ option }), credentials: "omit" });
          const body = await r.json();
          if (!r.ok) throw new Error(body.message || r.status);
          localStorage.setItem(key(id), option);
          picks.delete(id);
        } catch (e) {
          failed.push(e.message);
        }
      }
      if (failed.length) {
        status.textContent = `Sorry, ${failed.length === 1 ? "one answer" : "some answers"} didn't go through (${failed[0]}). Press Send again in a moment.`;
        status.className = "aiwj-error";
        status.setAttribute("role", "alert");
        box.querySelectorAll(".aiwj-opts button").forEach((x) => (x.disabled = false));
        send.disabled = false;
        return;
      }
      mount(box, true);
    });
    box.replaceChildren(...parts, el("div", { class: "aiwj-actions" }, send), status);
  }

  async function mount(box, thanks = false) {
    const ids = box.dataset.poll.split(",").map((s) => s.trim()).filter(Boolean), api = box.dataset.api?.replace(/\/$/, "");
    if (!box.childElementCount) box.replaceChildren(el("p", { class: "aiwj-small" }, "Loading the poll…"));
    try {
      const polls = await Promise.all(
        ids.map(async (id) => {
          const r = await fetch(`${api}/polls/${encodeURIComponent(id)}`, { credentials: "omit" });
          const poll = await r.json();
          if (!r.ok) throw new Error(poll.message || r.status);
          return poll;
        }),
      );
      const done = polls.every((p) => !p.open || localStorage.getItem(key(p.id)));
      done ? results(box, polls, thanks) : ballot(box, polls, api);
    } catch (e) {
      box.replaceChildren(el("p", { class: "aiwj-small" }, `The poll couldn't load (${e.message}).`));
    }
  }
  const start = () => document.querySelectorAll(".aiwj-poll[data-poll][data-api]").forEach(mount);
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", start) : start();
})();

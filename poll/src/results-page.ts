// The results views Jay asked for (4 Dec 2026, 03:24: "the UI is rubbish … a link to something pretty html
// on the tailnet"). One slice, three outputs from the same numbers:
//   - the results page: a PageKit page (Swiss direction, opens neutral light, Colours picker) served on
//     Yummy's tailnet name and rewritten by the watcher every hour;
//   - the email: the same headline and bars as inline-styled HTML, because Gmail drops CSS variables and
//     <style> blocks;
//   - the Telegram line: a short summary and the link.
// Everything here is pure except WriteResultsPage, which writes the file and runs PageKit over it.
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { $ } from "bun";
import { Command, type Mediator } from "../vendor/mediator/src/index";
import { ListPolls, type Poll } from "./polls";

export type Totals = Record<string, Record<string, number>>;
/** The totals the "new" figures are measured from, and when they were taken. */
export interface Baseline {
  totals?: Totals;
  at?: string;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmtLondon = (d: Date, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", ...opts }).format(d);
export const londonWhen = (iso: string) => fmtLondon(new Date(iso), { weekday: "short", hour: "2-digit", minute: "2-digit" });
const londonStamp = (d: Date) => fmtLondon(d, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pct = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);

// ---------- the numbers ----------

export interface OptionView {
  label: string;
  count: number;
  delta: number;
  share: number; // 0..1 of this poll's votes
  leads: boolean;
}
export interface PollView {
  id: string;
  question: string;
  hint?: string; // a trailing "(…)" in the question, shown smaller
  open: boolean;
  total: number;
  delta: number;
  options: OptionView[];
  scale?: { min: number; max: number; mean?: number; median?: number };
}
export interface GroupView {
  title: string;
  note: string;
  polls: PollView[];
}
export interface ResultsView {
  generatedAt: string;
  since?: string;
  total: number;
  delta: number;
  open: number;
  groups: GroupView[];
  headline?: { poll: PollView; option: OptionView };
  usefulness?: PollView;
}

/** A poll whose options are the whole numbers min..max (at least five of them) is a scale. */
function scaleOf(p: Poll): { min: number; max: number } | undefined {
  const nums = p.options.map((o) => (/^\d+$/.test(o.label) ? Number(o.label) : NaN));
  if (nums.length < 5 || nums.some(Number.isNaN)) return undefined;
  return nums.every((n, i) => i === 0 || n === nums[i - 1]! + 1) ? { min: nums[0]!, max: nums.at(-1)! } : undefined;
}

export function pollView(p: Poll, since?: Totals): PollView {
  const total = p.options.reduce((n, o) => n + (p.counts[o.id] ?? 0), 0);
  const top = Math.max(0, ...p.options.map((o) => p.counts[o.id] ?? 0));
  const options = p.options.map((o) => {
    const count = p.counts[o.id] ?? 0;
    return { label: o.label, count, delta: Math.max(0, count - (since?.[p.id]?.[o.id] ?? 0)), share: total ? count / total : 0, leads: top > 0 && count === top };
  });
  const m = p.question.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
  const view: PollView = { id: p.id, question: m ? m[1]! : p.question, hint: m?.[2], open: p.open, total, delta: options.reduce((n, o) => n + o.delta, 0), options };
  const range = scaleOf(p);
  if (range) {
    // Average and median only for real rating questions; "pick a number" gets the chart, not the maths.
    const rating = /scale|rate|valuable|useful/i.test(p.question);
    const values = options.flatMap((o) => Array<number>(o.count).fill(Number(o.label)));
    const mid = values.length / 2;
    view.scale = {
      ...range,
      ...(rating && values.length
        ? {
            mean: values.reduce((a, b) => a + b, 0) / values.length,
            median: values.length % 2 ? values[Math.floor(mid)]! : (values[mid - 1]! + values[mid]!) / 2,
          }
        : {}),
    };
  }
  return view;
}

const PAGE_ID = /^aiwj-(\d{4}-\d{2}-\d{2})-/;

export function resultsView(polls: Poll[], baseline: Baseline, now: Date): ResultsView {
  const views = polls.map((p) => pollView(p, baseline.totals));
  const byGroup = new Map<string, PollView[]>();
  for (const v of views) {
    const key = v.id.match(PAGE_ID)?.[1] ?? "other";
    byGroup.set(key, [...(byGroup.get(key) ?? []), v]);
  }
  const keys = [...byGroup.keys()].sort((a, b) => (a === "other" ? 1 : b === "other" ? -1 : b.localeCompare(a)));
  const groups = keys.map((k) => {
    const ps = byGroup.get(k)!;
    const votes = ps.reduce((n, p) => n + p.total, 0);
    if (k === "other")
      return { title: "Trial polls", note: `The proof-of-concept polls from the demo page. ${plural(votes, "vote")} so far.`, polls: ps };
    const day = new Date(`${k}T12:00:00Z`);
    return {
      title: `The ${fmtLondon(day, { day: "numeric", month: "long" })} page`,
      note: `Asked at the bottom of the AI with Jay page for ${fmtLondon(day, { weekday: "long", day: "numeric", month: "long" })}. ${plural(ps.length, "question")}, ${plural(votes, "vote")} so far.`,
      polls: ps,
    };
  });
  const latest = groups[0]?.polls ?? [];
  const lead = latest.find((p) => p.total > 0 && !p.scale);
  const option = lead?.options.find((o) => o.leads);
  return {
    generatedAt: now.toISOString(),
    since: baseline.totals ? baseline.at : undefined,
    total: views.reduce((n, p) => n + p.total, 0),
    delta: views.reduce((n, p) => n + p.delta, 0),
    open: views.filter((p) => p.open).length,
    groups,
    headline: lead && option ? { poll: lead, option } : undefined,
    usefulness: latest.find((p) => p.scale?.mean !== undefined),
  };
}

// ---------- the page ----------

function optionBars(p: PollView, highlight: boolean): string {
  const rows = p.options
    .map((o) => {
      const mark = highlight && o.leads ? " data-highlight" : "";
      const delta = o.delta ? `<span class="delta">+${o.delta}</span>` : "";
      return `<div class="bar${o.leads && p.total ? " leads" : ""}" style="--value:${o.share.toFixed(3)}"${mark}><span class="bar-label">${esc(o.label)}</span><span class="bar-value">${o.count}<small>${pct(o.count, p.total)}%</small>${delta}</span></div>`;
    })
    .join("");
  return `<div class="bars" data-motion="meter">${rows}</div>`;
}

function histogram(p: PollView): string {
  const s = p.scale!;
  const top = Math.max(1, ...p.options.map((o) => o.count));
  const cols = p.options
    .map((o) => `<div class="col${o.leads && p.total ? " leads" : ""}" style="--h:${(o.count / top).toFixed(3)}"><span class="col-n">${o.count || ""}</span><span class="col-bar"></span><span class="col-x">${esc(o.label)}</span></div>`)
    .join("");
  const marker =
    s.mean !== undefined
      ? `<div class="mean" style="--at:${((s.mean - s.min) / (s.max - s.min)).toFixed(4)}"><span>average ${s.mean.toFixed(1)}</span></div>`
      : "";
  return `<div class="hist" style="--n:${p.options.length}">${cols}${marker}</div>`;
}

function pollBlock(p: PollView, highlight: boolean): string {
  const facts = [plural(p.total, "vote"), p.delta ? `+${p.delta} new` : "", p.open ? "" : "closed"].filter(Boolean).join(" · ");
  const extra =
    p.scale?.mean !== undefined
      ? `<p class="scale-read"><strong>${p.scale.mean.toFixed(1)}</strong> out of ${p.scale.max} on average, median ${p.scale.median}. ${esc(p.hint ?? "")}</p>`
      : p.hint
        ? `<p class="note">${esc(p.hint)}</p>`
        : "";
  return `<article class="poll${p.open ? "" : " closed"}">
<header class="poll-head"><h3>${esc(p.question)}</h3><p class="label">${facts}</p></header>
${extra}
${p.scale ? histogram(p) : optionBars(p, highlight)}
</article>`;
}

export function renderResultsPage(v: ResultsView, opts: { reminder?: string; backendCommand?: string } = {}): string {
  const sinceText = v.since ? `since ${londonWhen(v.since)}` : "so far";
  const h = v.headline;
  const masthead = h
    ? `<h1 class="display" data-motion="wipe">${h.option.count} of ${h.poll.total}</h1>
<p class="lede" data-motion="fade" data-motion-delay="0.15">answered <strong>“${esc(h.option.label)}”</strong> to <em class="q">${esc(h.poll.question)}</em> That is ${pct(h.option.count, h.poll.total)}% of everyone who voted on it. Across every poll there are ${plural(v.total, "vote")}, ${v.delta ? `${v.delta} of them new ${sinceText}` : `none new ${sinceText}`}.</p>`
    : `<h1 class="display" data-motion="wipe">${plural(v.total, "vote")}</h1><p class="lede">across ${plural(v.groups.reduce((n, g) => n + g.polls.length, 0), "poll")}. Nobody has voted on the newest page yet.</p>`;

  const stats = [
    `<div class="stat"><span class="stat-value" data-motion="count">${v.total}</span><span class="stat-label">votes in all, every poll</span></div>`,
    v.delta
      ? `<div class="stat"><span class="stat-value">+<span data-motion="count">${v.delta}</span></span><span class="stat-label">new ${sinceText}</span></div>`
      : `<div class="stat"><span class="stat-value">0</span><span class="stat-label">new ${sinceText}${v.since ? ", when your last update went out" : ""}</span></div>`,
    v.usefulness?.scale?.mean !== undefined
      ? `<div class="stat"><span class="stat-value">${v.usefulness.scale.mean.toFixed(1)}<small>/${v.usefulness.scale.max}</small></span><span class="stat-label">how useful the report is, average of ${plural(v.usefulness.total, "answer")}</span></div>`
      : "",
    `<div class="stat"><span class="stat-value" data-motion="count">${v.open}</span><span class="stat-label">polls taking votes</span></div>`,
  ].join("");

  const sections = v.groups
    .map(
      (g, gi) => `<section${gi % 2 ? "" : ' data-ground="alt"'}><div class="wrap split">
<div class="section-head"><p class="kicker">${gi === 0 ? "Newest" : "Earlier"}</p><h2>${esc(g.title)}</h2><p class="note">${esc(g.note)}</p></div>
<div class="polls" data-motion="cascade">${g.polls.map((p) => pollBlock(p, gi === 0 && p.id === h?.poll.id)).join("")}</div>
</div></section>`,
    )
    .join("\n");

  const waiting = opts.reminder
    ? `<section data-ground="inverse"><div class="wrap split"><div class="section-head"><p class="kicker">Waiting on you</p><h2>What the poll keeps</h2></div>
<div><p class="lede">${esc(opts.reminder)}</p><p>Look at exactly what is stored with <code>${esc(opts.backendCommand ?? "aiwj-poll backend")}</code>, then say <code>aiwj-poll reviewed</code> and this box goes away.</p></div></div></section>`
    : "";

  return `<!doctype html>
<html lang="en-GB" data-direction="swiss" data-theme="light">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI with Jay polls: results</title>
<style>
.masthead .lede strong{font-weight:700}
.masthead .q{font-style:normal;font-weight:500}
.masthead .display{font-variant-numeric:tabular-nums}
.stats .stat-value small{font-size:.45em;font-weight:400;color:var(--muted)}
.polls{display:grid;gap:var(--space-6)}
.poll{border-top:1px solid var(--line);padding-top:var(--space-4)}
.poll.closed{opacity:.72}
.poll-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:var(--space-2) var(--space-4);margin-bottom:var(--space-3)}
.poll-head h3{margin:0;font-size:var(--step-1);max-width:46ch}
.poll-head .label{margin:0;color:var(--muted);font-variant-numeric:tabular-nums}
.bar-value{font-variant-numeric:tabular-nums;white-space:nowrap}
.bar-value small{margin-left:var(--space-2);color:var(--muted);font-size:var(--step--1)}
.bar.leads .bar-label{font-weight:700}
.delta{margin-left:var(--space-2);padding:0 var(--space-1);font-size:var(--step--1);font-weight:700;color:var(--positive);border:1px solid color-mix(in oklab,var(--positive) 45%,var(--surface))}
.scale-read{margin:0 0 var(--space-3);color:var(--muted)}
.scale-read strong{font-size:var(--step-3);font-weight:700;color:var(--text);letter-spacing:-.03em;margin-right:var(--space-1)}
.hist{position:relative;display:grid;grid-template-columns:repeat(var(--n),1fr);gap:var(--space-1);align-items:end;height:calc(var(--space-6) * 4);padding-top:var(--space-5)}
.hist .col{display:grid;grid-template-rows:auto 1fr auto;height:100%;text-align:center;font-variant-numeric:tabular-nums}
.hist .col-n{font-size:var(--step--1);font-weight:700;align-self:end}
.hist .col-bar{align-self:end;height:max(2px,calc(var(--h) * 100%));background:color-mix(in oklab,var(--text) 78%,var(--surface));transform-origin:bottom;animation:grow .7s cubic-bezier(.2,.7,.2,1) both}
.hist .col.leads .col-bar{background:var(--text)}
.hist .col-x{padding-top:var(--space-1);border-top:1px solid var(--text);font-size:var(--step--1);color:var(--muted)}
.hist .mean{position:absolute;top:0;bottom:calc(var(--step--1) * 1.6 + var(--space-1));left:calc((100% / var(--n)) * .5 + (100% - 100% / var(--n)) * var(--at));border-left:2px dashed var(--text);pointer-events:none}
.hist .mean span{position:absolute;top:0;left:var(--space-1);white-space:nowrap;font-size:var(--step--1);font-weight:700;background:var(--surface);padding:0 var(--space-1)}
@keyframes grow{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@media (prefers-reduced-motion:reduce){.hist .col-bar{animation:none}}
.age{font-variant-numeric:tabular-nums;font-weight:700}
.age[data-age="fresh"]{color:var(--positive)}
.age[data-age="late"]{color:var(--negative)}
</style></head>
<body>
<header class="masthead"><div class="wrap">
<div class="masthead-top"><p class="kicker">AI with Jay · team polls · results</p><button type="button" data-theme-toggle></button></div>
${masthead}
<p class="byline">Counted <span class="age" data-generated="${v.generatedAt}">${esc(londonStamp(new Date(v.generatedAt)))}</span> · rewritten every hour by the poll watcher on Yummy · anonymous counts only</p>
</div></header>
<main>
<section><div class="wrap"><div class="stats" data-motion="cascade">${stats}</div></div></section>
${sections}
${waiting}
</main>
<footer class="colophon"><div class="wrap"><p>Made by <code>aiwj-poll page</code> from the live totals in Firestore. Bars show each option's share of that question's votes; green figures are new ${sinceText}. Tailnet only.</p></div></footer>
<script>
(() => {
  const el = document.querySelector(".age[data-generated]");
  if (!el) return;
  const at = new Date(el.dataset.generated).getTime();
  const tick = () => {
    const s = Math.max(0, Math.round((Date.now() - at) / 1000));
    const m = Math.floor(s / 60), h = Math.floor(m / 60);
    el.textContent = s < 60 ? "just now" : m < 60 ? m + " min ago" : h + " h " + (m % 60) + " min ago";
    // Rewritten hourly: under 70 minutes is on time; past 3 hours the watcher has probably stopped.
    el.dataset.age = m < 70 ? "fresh" : m < 180 ? "due" : "late";
  };
  tick();
  setInterval(tick, 15000);
  // Pick up the next hourly rewrite without a manual reload, but only while the tab is being looked at.
  setInterval(() => { if (document.visibilityState === "visible") location.reload(); }, 15 * 60000);
})();
</script>
</body></html>`;
}

// ---------- the email (inline styles only: Gmail strips <style> and CSS variables) ----------

const E = { ink: "#111111", muted: "#5f5f5b", line: "#d9d9d4", paper: "#f5f5f2", card: "#ffffff", red: "#e2231a", green: "#17723a", bar: "#2b2b2b", track: "#ecece8" };
const FONT = "-apple-system,BlinkMacSystemFont,'Helvetica Neue',Helvetica,Arial,sans-serif";

function emailPoll(p: PollView): string {
  const rows = p.options
    .map((o) => {
      const w = Math.max(o.count ? 2 : 0, Math.round(o.share * 100));
      const fill = o.leads && p.total ? E.red : E.bar;
      const delta = o.delta ? ` <span style="color:${E.green};font-weight:700">+${o.delta}</span>` : "";
      return `<tr>
<td style="padding:4px 12px 4px 0;font:${o.leads && p.total ? 700 : 400} 14px/1.3 ${FONT};color:${E.ink};width:38%;vertical-align:middle">${esc(o.label)}</td>
<td style="padding:4px 0;vertical-align:middle"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${E.track}"><tr>${w ? `<td width="${w}%" style="background:${fill};height:14px;font-size:0;line-height:0">&nbsp;</td>` : ""}<td style="height:14px;font-size:0;line-height:0">&nbsp;</td></tr></table></td>
<td style="padding:4px 0 4px 12px;font:400 14px/1.3 ${FONT};color:${E.ink};white-space:nowrap;text-align:right;vertical-align:middle;width:84px"><b>${o.count}</b> <span style="color:${E.muted}">${pct(o.count, p.total)}%</span>${delta}</td>
</tr>`;
    })
    .join("");
  const mean = p.scale?.mean !== undefined ? `<div style="font:400 14px/1.4 ${FONT};color:${E.muted};margin:0 0 8px"><b style="font-size:22px;color:${E.ink}">${p.scale.mean.toFixed(1)}</b> out of ${p.scale.max} on average · median ${p.scale.median}</div>` : "";
  return `<tr><td style="padding:20px 0 4px;border-top:1px solid ${E.line}">
<div style="font:700 16px/1.3 ${FONT};color:${E.ink};margin:0 0 4px">${esc(p.question)}</div>
<div style="font:400 13px/1.3 ${FONT};color:${E.muted};margin:0 0 10px">${plural(p.total, "vote")}${p.delta ? ` · <span style="color:${E.green};font-weight:700">+${p.delta} new</span>` : ""}${p.open ? "" : " · closed"}</div>
${mean}<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
</td></tr>`;
}

export function renderEmail(v: ResultsView, opts: { url?: string; reminder?: string } = {}): { subject: string; html: string; text: string } {
  const sinceText = v.since ? `since ${londonWhen(v.since)}` : "so far";
  const subject = `AI with Jay polls: ${plural(v.delta, "new vote")}${v.headline ? ` · ${v.headline.option.count} of ${v.headline.poll.total} “${v.headline.option.label}”` : ""}`;
  const h = v.headline;
  const button = opts.url
    ? `<tr><td style="padding:8px 0 24px"><a href="${esc(opts.url)}" style="display:inline-block;background:${E.ink};color:#ffffff;text-decoration:none;font:700 15px/1 ${FONT};padding:14px 20px">Open the full results page</a><div style="font:400 12px/1.4 ${FONT};color:${E.muted};margin-top:8px">Opens on any device signed in to your tailnet.</div></td></tr>`
    : "";
  const groups = v.groups
    .map((g) => `<tr><td style="padding:28px 0 0"><div style="font:700 12px/1 ${FONT};color:${E.red};text-transform:uppercase;letter-spacing:.06em">${esc(g.title)}</div></td></tr>${g.polls.map(emailPoll).join("")}`)
    .join("");
  const reminder = opts.reminder
    ? `<tr><td style="padding:24px 0 0"><div style="background:${E.ink};color:#ffffff;padding:16px 18px;font:400 14px/1.5 ${FONT}"><b>Waiting on you.</b> ${esc(opts.reminder.replace(/`/g, ""))}</div></td></tr>`
    : "";
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:${E.paper}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${E.paper}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:${E.card};border-top:6px solid ${E.red}"><tr><td style="padding:28px 32px 32px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td style="font:500 13px/1.4 ${FONT};color:${E.muted}">AI with Jay · team polls · ${esc(londonStamp(new Date(v.generatedAt)))}</td></tr>
<tr><td style="padding:12px 0 4px;font:700 56px/0.95 ${FONT};letter-spacing:-0.04em;color:${E.ink}">${h ? `${h.option.count} of ${h.poll.total}` : plural(v.total, "vote")}</td></tr>
<tr><td style="padding:8px 0 16px;font:400 17px/1.45 ${FONT};color:${E.ink}">${h ? `answered <b>“${esc(h.option.label)}”</b> to ${esc(h.poll.question)} ` : ""}${plural(v.total, "vote")} in all, <b>${v.delta} new</b> ${sinceText}.${v.usefulness?.scale?.mean !== undefined ? ` The report scores <b>${v.usefulness.scale.mean.toFixed(1)}/10</b> for usefulness.` : ""}</td></tr>
${button}${groups}${reminder}
<tr><td style="padding:28px 0 0;font:400 12px/1.5 ${FONT};color:${E.muted}">Sent at most once a day by the aiwj-poll watcher on Yummy. Counts only: no names, no addresses, no vote records.</td></tr>
</table></td></tr></table></td></tr></table></body></html>`;
  const text = [
    `${h ? `${h.option.count} of ${h.poll.total} answered "${h.option.label}" to ${h.poll.question} ` : ""}${plural(v.total, "vote")} in all, ${v.delta} new ${sinceText}.`,
    ...(opts.url ? ["", `Full results: ${opts.url}`] : []),
    ...v.groups.flatMap((g) => ["", g.title, ...g.polls.map((p) => `- ${p.question}: ${p.options.map((o) => `${o.label} ${o.count}${o.delta ? ` (+${o.delta})` : ""}`).join(" · ")}`)]),
    ...(opts.reminder ? ["", opts.reminder] : []),
  ].join("\n");
  return { subject, html, text };
}

// ---------- Telegram (HTML parse mode) ----------

export function renderTelegram(v: ResultsView, opts: { url?: string; reminder?: string } = {}): string {
  const sinceText = v.since ? ` since ${londonWhen(v.since)}` : "";
  const lines = [`<b>AI with Jay polls · ${plural(v.delta, "new vote")}</b>${esc(sinceText)}`];
  const h = v.headline;
  if (h) lines.push(`${h.option.count} of ${h.poll.total} said “${esc(h.option.label)}” to ${esc(h.poll.question)}`);
  if (v.usefulness?.scale?.mean !== undefined) lines.push(`Usefulness: <b>${v.usefulness.scale.mean.toFixed(1)}/10</b> from ${plural(v.usefulness.total, "answer")}`);
  lines.push(`${plural(v.total, "vote")} in all.`);
  if (opts.url) lines.push(`<a href="${esc(opts.url)}">Open the results</a>`);
  if (opts.reminder) lines.push(`<i>Waiting on you: what the poll keeps (<code>aiwj-poll backend</code>, then <code>aiwj-poll reviewed</code>).</i>`);
  return lines.join("\n");
}

// ---------- the slice: write the page ----------

export interface ResultsTarget {
  /** Folder the page goes in (index.html); served on the tailnet by Yummy's homepage server. */
  dir: string;
  /** Where the PageKit CLI lives. */
  pageKitCli: string;
}

export class WriteResultsPage extends Command<string> {
  constructor(
    readonly baseline: Baseline,
    readonly now: Date,
    readonly reminder?: string,
  ) {
    super();
  }
}

export function registerResults(m: Mediator, target: ResultsTarget): void {
  m.register(WriteResultsPage, {
    handle: async (c) => {
      const polls = await m.send(new ListPolls(false));
      const html = renderResultsPage(resultsView(polls, c.baseline, c.now), { reminder: c.reminder });
      const path = join(target.dir, "index.html");
      const tmp = `${path}.tmp.html`;
      await mkdir(dirname(path), { recursive: true });
      await Bun.write(tmp, html);
      await $`bun ${target.pageKitCli} build ${tmp}`.quiet();
      await $`mv -f ${tmp} ${path}`.quiet(); // swap in whole, so a visitor never sees half a page
      return path;
    },
  });
}

export const resultsTargetFromEnv = (home: string): ResultsTarget => ({
  dir: process.env.POLL_RESULTS_DIR || join(home, ".local/share/tailnet-pages/aiwj-polls"),
  pageKitCli: process.env.PAGEKIT_CLI || join(home, "Projects/PageKit/src/cli.ts"),
});

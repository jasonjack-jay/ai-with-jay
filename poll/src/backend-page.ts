// The back-end view: a local page showing exactly what the poll service keeps, read straight from Firestore
// with Jay's own Google sign-in. Built with PageKit (clay, opens dark).
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { $ } from "bun";
import { decodeFields, type RawDoc } from "./firestore";
import type { WatchState } from "./watch";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function writeBackendPage(docs: RawDoc[], state: WatchState, path: string): Promise<string> {
  const service = process.env.POLL_SERVICE_URL ?? "(not set)";
  const db = `${process.env.POLL_GCP_PROJECT} / ${process.env.POLL_FIRESTORE_DATABASE} (${process.env.POLL_REGION ?? "?"})`;
  const pollRows = docs
    .map((d) => {
      const f = decodeFields(d.fields) as { question: string; options: { id: string; label: string }[]; counts: Record<string, number>; open: boolean };
      const total = Object.values(f.counts ?? {}).reduce((a, b) => a + b, 0);
      const rows = (f.options ?? []).map((o) => `<tr><td>${esc(o.label)}</td><td><code>${esc(o.id)}</code></td><td class="num">${f.counts?.[o.id] ?? 0}</td></tr>`).join("");
      return `<article class="panel item"><h3>${esc(f.question)}</h3><p class="note">Document <code>${esc(d.name.split("/documents/")[1] ?? d.name)}</code> · ${f.open ? "open" : "closed"} · ${total} vote${total === 1 ? "" : "s"} · created ${esc(d.createTime)} · last changed ${esc(d.updateTime)}</p>
<div class="table-wrap"><table><thead><tr><th>Option</th><th>Stored as</th><th class="num">Votes</th></tr></thead><tbody>${rows}</tbody></table></div>
<details><summary>The document exactly as Firestore returns it</summary><pre>${esc(JSON.stringify(d, null, 2))}</pre></details></article>`;
    })
    .join("\n");

  const html = `<!doctype html>
<html lang="en-GB" data-direction="clay">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI with Jay polls: back-end view</title>
<style>.item{margin-block:var(--space-4);padding:var(--space-5)} pre{white-space:pre-wrap;font-size:var(--step--1)} .item h3{margin-top:0}</style></head>
<body>
<header class="masthead"><div class="wrap"><p class="kicker">AI with Jay · polls · back end</p><h1 class="display">What the poll service keeps</h1>
<p class="lede">Read live from Firestore with your own Google sign-in at ${esc(new Date().toLocaleString("en-GB", { timeZone: "Europe/London" }))}. This is everything there is: one document per poll, holding the question, the options, a count per option and whether it is open.</p>
<button class="button" data-theme-toggle>Light / dark</button></div></header>
<main>
<section><div class="wrap"><h2>The polls, as stored</h2>${pollRows || "<p>No polls yet.</p>"}</div></section>
<section data-ground="alt"><div class="wrap split">
<div><h2>What a vote does</h2><ol class="steps">
<li>The page sends <code>POST /polls/&lt;id&gt;/vote</code> with <code>{"option":"&lt;id&gt;"}</code>. Nothing else: no cookie, no name, no browser id.</li>
<li>The service (<code>CastVote</code> command) checks the poll is open and the option exists.</li>
<li>Firestore adds 1 to that option's count in one atomic step. No record of the vote itself is written.</li>
<li>The page remembers, in the voter's own browser only, that it has voted, and shows the totals.</li></ol></div>
<div><h2>What is not kept</h2><dl class="facts">
<dt>IP addresses</dt><dd>Not stored. Cloud Run's request log for this service, which would record them, is switched off by a logging exclusion. Google's front door still sees them in passing, as it does for every site it serves.</dd>
<dt>Who voted</dt><dd>Never sent, so it can't be kept.</dd>
<dt>When each vote came in</dt><dd>Not stored as such. But Firestore records when the poll document last changed (above), and keeps earlier versions for one hour, so someone with access to this database could tell roughly when recent votes arrived. Never who cast them.</dd>
<dt>The code</dt><dd>Public: github.com/jasonjack-jay/ai-with-jay, folder <code>poll/</code>.</dd></dl></div>
</div></section>
<section><div class="wrap split">
<div><h2>Where it runs</h2><dl class="facts"><dt>Service</dt><dd><code>${esc(service)}</code></dd><dt>Database</dt><dd><code>${esc(db)}</code></dd></dl></div>
<div><h2>The watcher on Yummy</h2><p>Hourly (launchd <code>com.garkpit.aiwj-poll-watch</code>). Telegram in bold capitals when totals change, at most hourly; email at most daily. Its memory:</p><pre>${esc(JSON.stringify(state, null, 2))}</pre></div>
</div></section>
</main>
<footer class="colophon"><div class="wrap"><p>Made by <code>aiwj-poll backend</code>. Run it again to refresh.</p></div></footer>
</body></html>`;
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, html);
  await $`bun ${join(process.env.HOME ?? "", "Projects/PageKit/src/cli.ts")} build ${path}`.quiet();
  return path;
}

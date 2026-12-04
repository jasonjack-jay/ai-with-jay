#!/usr/bin/env bun
// aiwj-poll: run the AI with Jay polls from a Mac. Every command is a thin door onto a Command or
// Query in polls.ts or watch.ts. Help comes from the one COMMANDS table below.
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { Firestore, configFromEnv } from "./firestore";
import { CreatePoll, GetBackendView, ListPolls, PollError, SetPollOpen, firestoreStore, pollMediator, type Poll } from "./polls";
import { REMINDER, MarkDesignReviewed, RunWatch, registerWatch, type WatchState } from "./watch";
import { WriteResultsPage, registerResults, resultsTargetFromEnv } from "./results-page";

const HOME = process.env.HOME ?? "";
const STATE_DIR = join(HOME, ".local/state/aiwj-poll");
const STATE = join(STATE_DIR, "watch.json");

// Configuration lives in poll/.env (gitignored); .env.example lists every key with its value.
async function loadEnv() {
  const f = Bun.file(join(import.meta.dir, "..", ".env"));
  if (!(await f.exists())) return;
  for (const line of (await f.text()).split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2]!.replace(/^"|"$/g, "");
  }
}

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const bold = (s: string) => (tty ? `\x1b[1m${s}\x1b[0m` : s);
const dim = (s: string) => (tty ? `\x1b[2m${s}\x1b[0m` : s);

interface Cmd {
  name: string;
  usage: string;
  about: string;
  flags?: [string, string][];
  example: string;
}
const COMMANDS: Cmd[] = [
  { name: "list", usage: "aiwj-poll list [--json]", about: "Every poll with its totals", flags: [["--json", "print JSON"]], example: "aiwj-poll list" },
  {
    name: "create",
    usage: "aiwj-poll create <id> <question> <option id=label>... [--json]",
    about: "Make a new open poll",
    flags: [["--json", "print the new poll as JSON"]],
    example: 'aiwj-poll create ai-code-2026-12-04 "How much of your code did AI write this week?" none=None some=Some most=Most all="Nearly all"',
  },
  { name: "close", usage: "aiwj-poll close <id>", about: "Stop taking votes on a poll", example: "aiwj-poll close ai-code-2026-12-04" },
  { name: "open", usage: "aiwj-poll open <id>", about: "Take votes on a poll again", example: "aiwj-poll open ai-code-2026-12-04" },
  { name: "backend", usage: "aiwj-poll backend [--json]", about: "Write and open the back-end view: what Firestore holds, exactly", flags: [["--json", "print the raw documents instead"]], example: "aiwj-poll backend" },
  { name: "page", usage: "aiwj-poll page", about: "Rewrite the results page now and print where it is (the watcher does this hourly)", example: "aiwj-poll page" },
  { name: "watch", usage: "aiwj-poll watch [--dry-run]", about: "Check for new votes; send Telegram (hourly at most) and email (daily at most)", flags: [["--dry-run", "print what would be sent, send nothing"]], example: "aiwj-poll watch --dry-run" },
  { name: "reviewed", usage: "aiwj-poll reviewed", about: "Say you have looked at what the poll stores; stops the reminder", example: "aiwj-poll reviewed" },
  { name: "help", usage: "aiwj-poll help [command]", about: "Show help for every command, or one", example: "aiwj-poll help create" },
];

function help(name?: string): string {
  const c = name ? COMMANDS.find((x) => x.name === name) : undefined;
  if (c) return [bold(c.usage), "", c.about, ...(c.flags ?? []).map(([f, d]) => `  ${f.padEnd(12)}${d}`), "", dim(`example: ${c.example}`)].join("\n");
  return [bold("aiwj-poll: the AI with Jay polls"), "", ...COMMANDS.map((x) => `  ${x.name.padEnd(10)}${x.about}`), "", dim("aiwj-poll help <command> for details")].join("\n");
}
function closest(word: string): string | undefined {
  const dist = (a: string, b: string) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0]![j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length]![b.length]!;
  };
  const best = COMMANDS.map((c) => [c.name, dist(word, c.name)] as const).sort((a, b) => a[1] - b[1])[0];
  return best && best[1] <= 3 ? best[0] : undefined;
}

const fmt = (p: Poll) => `${bold(p.id)}${p.open ? "" : dim(" (closed)")}\n  ${p.question}\n${p.options.map((o) => `  ${String(p.counts[o.id] ?? 0).padStart(4)}  ${o.label}`).join("\n")}`;

async function sendTelegram(html: string) {
  const tool = join(HOME, ".claude/LIFEOS/USER/SHARED/Tools/TelegramPrincipal.ts");
  const p = Bun.spawn(["bun", tool, "--type", "plain", "--html", html], { stdout: "pipe", stderr: "pipe" });
  if ((await p.exited) !== 0) throw new Error(`Telegram send failed: ${await new Response(p.stderr).text()}`);
}
async function sendEmail(subject: string, body: string, html: string) {
  const to = process.env.POLL_EMAIL_TO;
  if (!to) throw new Error("POLL_EMAIL_TO is not set in poll/.env");
  const gws = join(HOME, ".claude/skills/_GOOGLEWORKSPACE/Tools/GoogleWorkspace.sh");
  const p = Bun.spawn([gws, "gws", "gmail", "+send", "--to", to, "--subject", subject, "--body", html || body, ...(html ? ["--html"] : [])], { stdout: "pipe", stderr: "pipe" });
  if ((await p.exited) !== 0) throw new Error(`email send failed: ${await new Response(p.stderr).text()}`);
}
const ports = {
  loadState: async (): Promise<WatchState> => ((await Bun.file(STATE).exists()) ? Bun.file(STATE).json() : {}),
  saveState: async (s: WatchState) => {
    await mkdir(STATE_DIR, { recursive: true });
    await Bun.write(STATE, JSON.stringify(s, null, 2));
  },
  sendTelegram,
  sendEmail,
  get resultsUrl() {
    return process.env.POLL_RESULTS_URL || undefined;
  },
  warn: (line: string) => console.error(line),
};

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  const json = rest.includes("--json");
  const args = rest.filter((a) => !a.startsWith("--"));
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") return console.log(help(args[0])), 0;
  if (rest.includes("--help") || rest.includes("-h")) return console.log(help(cmd)), 0;
  const known = COMMANDS.find((c) => c.name === cmd);
  if (!known) {
    const guess = closest(cmd);
    console.error(`unknown command "${cmd}".${guess ? ` Did you mean \`${guess}\`?` : ""}\n\n${help()}`);
    return 2;
  }
  const flags = new Set((known.flags ?? []).map(([f]) => f));
  const badFlag = rest.find((a) => a.startsWith("--") && !flags.has(a));
  if (badFlag) return console.error(`unknown flag ${badFlag} for ${cmd}.\n\n${help(cmd)}`), 2;

  await loadEnv();
  const m = pollMediator(firestoreStore(new Firestore(configFromEnv())), (mm) => (registerWatch(mm, ports), registerResults(mm, resultsTargetFromEnv(HOME))), (line, err) => {
    if (err !== undefined || process.env.POLL_VERBOSE) console.error(line, err ?? "");
  });
  switch (cmd) {
    case "list": {
      const polls = await m.send(new ListPolls(false));
      console.log(json ? JSON.stringify(polls, null, 2) : polls.map(fmt).join("\n\n") || "no polls yet");
      return 0;
    }
    case "create": {
      const [id, question, ...opts] = args;
      if (!id || !question || opts.length < 2) return console.error(help("create")), 2;
      const options = opts.map((o) => {
        const i = o.indexOf("=");
        return i > 0 ? { id: o.slice(0, i), label: o.slice(i + 1) } : { id: o, label: o };
      });
      const p = await m.send(new CreatePoll(id, question, options));
      console.log(json ? JSON.stringify(p, null, 2) : fmt(p));
      return 0;
    }
    case "close":
    case "open": {
      if (!args[0]) return console.error(help(cmd)), 2;
      console.log(fmt(await m.send(new SetPollOpen(args[0], cmd === "open"))));
      return 0;
    }
    case "backend": {
      const docs = await m.send(new GetBackendView());
      if (json) return console.log(JSON.stringify(docs, null, 2)), 0;
      const { writeBackendPage } = await import("./backend-page");
      const path = await writeBackendPage(docs, await ports.loadState(), join(STATE_DIR, "backend.html"));
      console.log(path);
      if (process.stdout.isTTY) Bun.spawn(["open", path]);
      return 0;
    }
    case "page": {
      const state = await ports.loadState();
      const path = await m.send(new WriteResultsPage(state.pageSince ?? { totals: state.telegramTotals, at: state.lastTelegramAt }, new Date(), state.designReviewed ? undefined : REMINDER));
      console.log(path);
      if (process.env.POLL_RESULTS_URL) console.log(process.env.POLL_RESULTS_URL);
      return 0;
    }
    case "watch": {
      const r = await m.send(new RunWatch(new Date(), rest.includes("--dry-run")));
      const did = rest.includes("--dry-run") ? "would send" : "sent";
      console.log(`telegram ${r.telegram ? did : "not due"}, email ${r.email ? did : "not due"}`);
      return 0;
    }
    case "reviewed": {
      await m.send(new MarkDesignReviewed());
      console.log("noted: the daily reminder about the poll's data design stops now");
      return 0;
    }
  }
  return 0;
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof PollError ? `${e.code}: ${e.message}` : `error: ${e instanceof Error ? e.message : e}`);
      process.exit(e instanceof PollError ? 3 : 1);
    },
  );
}

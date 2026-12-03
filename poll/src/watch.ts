// The watcher Jay asked for (3 Dec 2026, 04:24): when the poll totals change, a Telegram message in bold
// capitals, no more than once an hour, and an email no more than once a day. Until Jay says he has
// looked at what the poll stores (`aiwj-poll reviewed`), every message carries that reminder, and a
// reminder goes out once a day from 07:00 even when nothing changed.
// `decide` is pure (tested); RunWatch does the reading, sending and saving.
import { Command, type Mediator } from "../vendor/mediator/src/index";
import { ListPolls, type Poll } from "./polls";

export interface WatchState {
  telegramTotals?: Record<string, Record<string, number>>;
  lastTelegramAt?: string;
  emailTotals?: Record<string, Record<string, number>>;
  lastEmailDay?: string;
  lastReminderDay?: string;
  designReviewed?: boolean;
}
export interface Outgoing {
  telegramHtml?: string;
  email?: { subject: string; body: string };
  state: WatchState;
}

const HOUR = 3600_000;
export const londonDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(d);
const londonHour = (d: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" }).format(d));
const londonTime = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", weekday: "short" }).format(new Date(iso));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// Bold capitals, as Jay asked, except `commands`, which stay as typed (in code style) so they still work.
const shout = (text: string) => `<b>${text.split("`").map((part, i) => (i % 2 ? `<code>${esc(part)}</code>` : esc(part.toUpperCase()))).join("")}</b>`;
const totalsOf = (polls: Poll[]) => Object.fromEntries(polls.map((p) => [p.id, { ...p.counts }]));
const same = (a?: object, b?: object) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
const sum = (t?: Record<string, Record<string, number>>) => Object.values(t ?? {}).reduce((n, c) => n + Object.values(c).reduce((a, b) => a + b, 0), 0);

const REMINDER = "Still waiting on you: decide what the poll keeps in Firestore, front end and back end. Back-end view: run `aiwj-poll backend`. When done: `aiwj-poll reviewed`.";

function lines(polls: Poll[], since?: Record<string, Record<string, number>>): string[] {
  return polls.map((p) => {
    const parts = p.options.map((o) => {
      const n = p.counts[o.id] ?? 0;
      const d = n - (since?.[p.id]?.[o.id] ?? 0);
      return `${o.label} ${n}${d > 0 ? ` (+${d})` : ""}`;
    });
    return `${p.question}${p.open ? "" : " [closed]"}: ${parts.join(" · ")}`;
  });
}

export function decide(state: WatchState, polls: Poll[], now: Date): Outgoing {
  const next: WatchState = { ...state };
  const totals = totalsOf(polls);
  const out: Outgoing = { state: next };
  const reminder = state.designReviewed ? [] : [REMINDER];

  const telegramDue = !state.lastTelegramAt || now.getTime() - new Date(state.lastTelegramAt).getTime() >= HOUR - 5 * 60_000;
  if (!same(totals, state.telegramTotals) && telegramDue) {
    const newVotes = sum(totals) - sum(state.telegramTotals);
    const head = `AI with Jay polls: ${newVotes} new vote${newVotes === 1 ? "" : "s"}${state.lastTelegramAt ? ` since ${londonTime(state.lastTelegramAt)}` : ""}`;
    out.telegramHtml = shout([head, ...lines(polls, state.telegramTotals), ...reminder].join("\n\n"));
    next.telegramTotals = totals;
    next.lastTelegramAt = now.toISOString();
  } else if (!state.designReviewed && state.lastReminderDay !== londonDay(now) && londonHour(now) >= 7) {
    out.telegramHtml = shout(REMINDER);
  }
  if (out.telegramHtml && !state.designReviewed) next.lastReminderDay = londonDay(now);

  if (!same(totals, state.emailTotals) && state.lastEmailDay !== londonDay(now)) {
    const newVotes = sum(totals) - sum(state.emailTotals);
    out.email = {
      subject: `AI with Jay polls: ${newVotes} new vote${newVotes === 1 ? "" : "s"}`,
      body: [
        `Totals now (new since the last email in brackets):`,
        ...lines(polls, state.emailTotals).map((l) => `- ${l}`),
        ...(reminder.length ? ["", ...reminder] : []),
        "",
        "Sent by the aiwj-poll watcher on Yummy (launchd com.garkpit.aiwj-poll-watch, hourly).",
      ].join("\n"),
    };
    next.emailTotals = totals;
    next.lastEmailDay = londonDay(now);
  }
  return out;
}

export interface WatchPorts {
  loadState(): Promise<WatchState>;
  saveState(s: WatchState): Promise<void>;
  sendTelegram(html: string): Promise<void>;
  sendEmail(subject: string, body: string): Promise<void>;
}

export class RunWatch extends Command<{ telegram: boolean; email: boolean }> {
  constructor(readonly now: Date, readonly dryRun: boolean) {
    super();
  }
}
export class MarkDesignReviewed extends Command<void> {}

export function registerWatch(m: Mediator, ports: WatchPorts): void {
  m.register(RunWatch, {
    handle: async (c) => {
      const polls = await m.send(new ListPolls(false));
      const out = decide(await ports.loadState(), polls, c.now);
      if (c.dryRun) {
        if (out.telegramHtml) console.log(`telegram (dry run):\n${out.telegramHtml}`);
        if (out.email) console.log(`email (dry run): ${out.email.subject}\n${out.email.body}`);
        return { telegram: !!out.telegramHtml, email: !!out.email };
      }
      // Save only after a send succeeds, so a failed send is retried next hour.
      const state = await ports.loadState();
      if (out.telegramHtml) {
        await ports.sendTelegram(out.telegramHtml);
        Object.assign(state, { telegramTotals: out.state.telegramTotals, lastTelegramAt: out.state.lastTelegramAt, lastReminderDay: out.state.lastReminderDay });
        await ports.saveState(state);
      }
      if (out.email) {
        await ports.sendEmail(out.email.subject, out.email.body);
        Object.assign(state, { emailTotals: out.state.emailTotals, lastEmailDay: out.state.lastEmailDay });
        await ports.saveState(state);
      }
      return { telegram: !!out.telegramHtml, email: !!out.email };
    },
  });
  m.register(MarkDesignReviewed, {
    handle: async () => {
      await ports.saveState({ ...(await ports.loadState()), designReviewed: true });
    },
  });
}

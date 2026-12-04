// The watcher Jay asked for (3 Dec 2026, 04:24): when the poll totals change, a Telegram message in bold
// capitals, no more than once an hour, and an email no more than once a day. Until Jay says he has
// looked at what the poll stores (`aiwj-poll reviewed`), every message carries that reminder, and a
// reminder goes out once a day from 07:00 even when nothing changed.
// `decide` is pure (tested); RunWatch does the reading, sending and saving.
import { Command, type Mediator } from "../vendor/mediator/src/index";
import { ListPolls, type Poll } from "./polls";
import { type Baseline, WriteResultsPage, renderEmail, renderTelegram, resultsView } from "./results-page";

export interface WatchState {
  telegramTotals?: Record<string, Record<string, number>>;
  lastTelegramAt?: string;
  emailTotals?: Record<string, Record<string, number>>;
  lastEmailDay?: string;
  lastEmailAt?: string;
  lastReminderDay?: string;
  designReviewed?: boolean;
  /** What the results page measures "new" from: the totals as of the Telegram message before the latest one. */
  pageSince?: Baseline;
}
export interface Outgoing {
  telegramHtml?: string;
  email?: { subject: string; body: string; html: string };
  /** The baseline the results page should show right now. */
  pageSince: Baseline;
  state: WatchState;
}
export interface DecideOptions {
  /** The results page on the tailnet, linked from Telegram and the email. */
  url?: string;
}

const HOUR = 3600_000;
export const londonDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(d);
const londonHour = (d: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" }).format(d));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const totalsOf = (polls: Poll[]) => Object.fromEntries(polls.map((p) => [p.id, { ...p.counts }]));
// Compared by value, not by JSON text: Firestore returns a map's keys in a different order on each read,
// so the same totals used to look "changed" and sent a "0 new votes" Telegram every hour (4 Dec).
type Totals = Record<string, Record<string, number>>;
const same = (a: Totals = {}, b: Totals = {}) => {
  const ids = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const id of ids) {
    const x = a[id] ?? {}, y = b[id] ?? {};
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if ((x[k] ?? 0) !== (y[k] ?? 0)) return false;
  }
  return true;
};

export const REMINDER = "Still to decide: what the poll keeps in Firestore, front end and back end.";

export function decide(state: WatchState, polls: Poll[], now: Date, opts: DecideOptions = {}): Outgoing {
  const next: WatchState = { ...state };
  const totals = totalsOf(polls);
  const reminder = state.designReviewed ? undefined : REMINDER;
  const out: Outgoing = { state: next, pageSince: state.pageSince ?? { totals: state.telegramTotals, at: state.lastTelegramAt } };

  const telegramDue = !state.lastTelegramAt || now.getTime() - new Date(state.lastTelegramAt).getTime() >= HOUR - 5 * 60_000;
  if (!same(totals, state.telegramTotals) && telegramDue) {
    const since: Baseline = { totals: state.telegramTotals, at: state.lastTelegramAt };
    out.telegramHtml = renderTelegram(resultsView(polls, since, now), { url: opts.url, reminder });
    out.pageSince = since;
    next.pageSince = since;
    next.telegramTotals = totals;
    next.lastTelegramAt = now.toISOString();
  } else if (reminder && state.lastReminderDay !== londonDay(now) && londonHour(now) >= 7) {
    out.telegramHtml = [
      `<b>AI with Jay polls: one thing waiting on you</b>`,
      esc(reminder),
      `Look with <code>aiwj-poll backend</code>, then <code>aiwj-poll reviewed</code>.`,
      ...(opts.url ? [`<a href="${esc(opts.url)}">Open the results</a>`] : []),
    ].join("\n");
  }
  if (out.telegramHtml && reminder) next.lastReminderDay = londonDay(now);

  if (!same(totals, state.emailTotals) && state.lastEmailDay !== londonDay(now)) {
    const mail = renderEmail(resultsView(polls, { totals: state.emailTotals, at: state.lastEmailAt }, now), { url: opts.url, reminder });
    out.email = { subject: mail.subject, body: mail.text, html: mail.html };
    next.emailTotals = totals;
    next.lastEmailDay = londonDay(now);
    next.lastEmailAt = now.toISOString();
  }
  return out;
}

export interface WatchPorts {
  loadState(): Promise<WatchState>;
  saveState(s: WatchState): Promise<void>;
  sendTelegram(html: string): Promise<void>;
  sendEmail(subject: string, body: string, html: string): Promise<void>;
  /** The results page's tailnet address, if one is set up. */
  resultsUrl?: string;
  /** Called when the results page could not be written; the sends still go ahead. */
  warn(line: string): void;
}

export class RunWatch extends Command<{ telegram: boolean; email: boolean; page?: string }> {
  constructor(readonly now: Date, readonly dryRun: boolean) {
    super();
  }
}
export class MarkDesignReviewed extends Command<void> {}

export function registerWatch(m: Mediator, ports: WatchPorts): void {
  m.register(RunWatch, {
    handle: async (c) => {
      const polls = await m.send(new ListPolls(false));
      const before = await ports.loadState();
      const out = decide(before, polls, c.now, { url: ports.resultsUrl });
      if (c.dryRun) {
        if (out.telegramHtml) console.log(`telegram (dry run):\n${out.telegramHtml}`);
        if (out.email) console.log(`email (dry run): ${out.email.subject}\n${out.email.body}`);
        return { telegram: !!out.telegramHtml, email: !!out.email };
      }
      // The page is rewritten every run (so its "counted" time stays honest) and before any message, so the
      // link in the message opens the numbers the message talks about. A failed page never stops the sends.
      let page: string | undefined;
      try {
        page = await m.send(new WriteResultsPage(out.pageSince, c.now, before.designReviewed ? undefined : REMINDER));
      } catch (e) {
        ports.warn(`results page not written: ${e instanceof Error ? e.message : e}`);
      }
      // Save only after a send succeeds, so a failed send is retried next hour.
      const state = await ports.loadState();
      if (out.telegramHtml) {
        await ports.sendTelegram(out.telegramHtml);
        Object.assign(state, { telegramTotals: out.state.telegramTotals, lastTelegramAt: out.state.lastTelegramAt, lastReminderDay: out.state.lastReminderDay, pageSince: out.state.pageSince });
        await ports.saveState(state);
      }
      if (out.email) {
        await ports.sendEmail(out.email.subject, out.email.body, out.email.html);
        Object.assign(state, { emailTotals: out.state.emailTotals, lastEmailDay: out.state.lastEmailDay, lastEmailAt: out.state.lastEmailAt });
        await ports.saveState(state);
      }
      return { telegram: !!out.telegramHtml, email: !!out.email, page };
    },
  });
  m.register(MarkDesignReviewed, {
    handle: async () => {
      await ports.saveState({ ...(await ports.loadState()), designReviewed: true });
    },
  });
}

import { describe, expect, test } from "bun:test";
import { CastVote, CreatePoll, GetPoll, ListPolls, PollError, SetPollOpen, memoryStore, pollMediator, type Poll } from "../src/polls";
import { decide } from "../src/watch";
import { pollView, renderResultsPage, resultsView } from "../src/results-page";
import { decode, encode, fieldPath } from "../src/firestore";

const quiet = () => {
  const log = console.log;
  console.log = () => {};
  return () => void (console.log = log);
};

describe("polls", () => {
  test("create, vote, close", async () => {
    const restore = quiet();
    const m = pollMediator(memoryStore());
    await m.send(new CreatePoll("p1", "Q?", [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }]));
    const after = await m.send(new CastVote("p1", "yes"));
    expect(after.counts).toEqual({ yes: 1, no: 0 });
    await expect(m.send(new CastVote("p1", "maybe"))).rejects.toMatchObject({ code: "BAD_OPTION" });
    await m.send(new SetPollOpen("p1", false));
    await expect(m.send(new CastVote("p1", "no"))).rejects.toMatchObject({ code: "CLOSED" });
    expect(await m.send(new ListPolls(true))).toEqual([]);
    expect((await m.send(new GetPoll("p1"))).counts.yes).toBe(1);
    await expect(m.send(new GetPoll("../x"))).rejects.toBeInstanceOf(PollError);
    restore();
  });
  test("rejects bad polls", async () => {
    const restore = quiet();
    const m = pollMediator(memoryStore());
    await expect(m.send(new CreatePoll("p", "Q", [{ id: "a", label: "A" }]))).rejects.toMatchObject({ code: "BAD_INPUT" });
    await expect(m.send(new CreatePoll("p", "Q", [{ id: "A B", label: "A" }, { id: "b", label: "B" }]))).rejects.toMatchObject({ code: "BAD_INPUT" });
    restore();
  });
});

describe("firestore values", () => {
  test("field paths quote segments that are not plain names", () => {
    expect(fieldPath("counts", "yes")).toBe("counts.yes");
    expect(fieldPath("counts", "7")).toBe("counts.`7`");
    expect(fieldPath("counts", "no_2")).toBe("counts.no_2");
  });
  test("round trip", () => {
    const v = { q: "x", n: 3, open: true, options: [{ id: "a", label: "A" }], counts: { a: 0 } };
    expect(decode(encode(v))).toEqual(v);
  });
});

describe("watcher", () => {
  const poll = (yes: number): Poll => ({ id: "p1", question: "Q?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], counts: { yes, no: 0 }, open: true });
  const t = (iso: string) => new Date(iso);

  test("first change sends both: a short Telegram with the link, an HTML email, the reminder", () => {
    const out = decide({}, [poll(1)], t("2026-12-03T05:00:00Z"), { url: "https://example.test/p/aiwj-polls/" });
    expect(out.telegramHtml).toStartWith("<b>AI with Jay polls · 1 new vote</b>");
    expect(out.telegramHtml).toContain('<a href="https://example.test/p/aiwj-polls/">Open the results</a>');
    expect(out.telegramHtml).toContain("Waiting on you");
    expect(out.email?.subject).toStartWith("AI with Jay polls: 1 new vote");
    expect(out.email?.html).toContain("Open the full results page");
    expect(out.email?.html).not.toContain("var(--"); // Gmail drops CSS variables
  });
  test("telegram at most hourly, email at most daily", () => {
    const first = decide({}, [poll(1)], t("2026-12-03T05:00:00Z"));
    const soon = decide(first.state, [poll(2)], t("2026-12-03T05:30:00Z"));
    expect(soon.telegramHtml).toBeUndefined();
    expect(soon.email).toBeUndefined();
    const hour = decide(first.state, [poll(2)], t("2026-12-03T06:00:00Z"));
    expect(hour.telegramHtml).toContain("1 new vote");
    expect(hour.email).toBeUndefined();
    const tomorrow = decide(hour.state, [poll(3)], t("2026-12-04T06:00:00Z"));
    expect(tomorrow.email?.body).toContain("Yes 3 (+2)");
    expect(tomorrow.email?.html).toContain("+2");
  });
  test("same totals in a different key order are not a change (Firestore map order varies per read)", () => {
    const first = decide({}, [poll(1)], t("2026-12-03T05:00:00Z"));
    const reordered: Poll = { ...poll(1), counts: { no: 0, yes: 1 } };
    const later = decide({ ...first.state, designReviewed: true }, [reordered], t("2026-12-03T09:00:00Z"));
    expect(later.telegramHtml).toBeUndefined();
    const nextDay = decide({ ...first.state, designReviewed: true }, [reordered], t("2026-12-04T09:00:00Z"));
    expect(nextDay.email).toBeUndefined();
  });
  test("no change: nothing, except one daily reminder from 07:00 until reviewed", () => {
    const first = decide({}, [poll(1)], t("2026-12-03T05:00:00Z"));
    expect(decide(first.state, [poll(1)], t("2026-12-03T09:00:00Z")).telegramHtml).toBeUndefined(); // reminded today already
    const next = decide(first.state, [poll(1)], t("2026-12-04T06:30:00Z"));
    expect(next.telegramHtml).toBeUndefined(); // before 07:00 London
    expect(decide(first.state, [poll(1)], t("2026-12-04T07:10:00Z")).telegramHtml).toContain("waiting on you");
    expect(decide({ ...first.state, designReviewed: true }, [poll(1)], t("2026-12-04T07:10:00Z")).telegramHtml).toBeUndefined();
  });
});

describe("results views", () => {
  const scale: Poll = { id: "aiwj-2026-12-04-value", question: "How useful? (1: not at all. 10: great.)", options: Array.from({ length: 10 }, (_, i) => ({ id: String(i + 1), label: String(i + 1) })), counts: { "2": 1, "5": 1, "8": 2, "9": 1 }, open: true };
  const yesno: Poll = { id: "aiwj-2026-12-04-format", question: "Do you like the new format?", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }], counts: { yes: 4, no: 1 }, open: true };
  const demo: Poll = { id: "demo-number", question: "Pick a number between 1 and 10", options: Array.from({ length: 10 }, (_, i) => ({ id: String(i + 1), label: String(i + 1) })), counts: { "5": 1, "10": 1 }, open: true };
  test("a rating scale gets its average and median, a pick-a-number does not", () => {
    expect(pollView(scale).scale).toEqual({ min: 1, max: 10, mean: 6.4, median: 8 });
    expect(pollView(scale).hint).toBe("1: not at all. 10: great.");
    expect(pollView(demo).scale?.mean).toBeUndefined();
  });
  test("newest page first, trial polls last, headline from the newest page's first answered question", () => {
    const v = resultsView([demo, scale, yesno], { totals: { "aiwj-2026-12-04-format": { yes: 1 } }, at: "2026-12-04T00:37:00Z" }, new Date("2026-12-04T04:00:00Z"));
    expect(v.groups.map((g) => g.title)).toEqual(["The 4 December page", "Trial polls"]);
    expect(v.headline?.option.label).toBe("Yes");
    expect(v.delta).toBe(3 + 1 + 5 + 2); // everything but the 1 already-seen yes
    const html = renderResultsPage(v);
    expect(html).toContain("4 of 5");
    expect(html).toContain('data-direction="swiss"');
    expect(html).not.toMatch(/#[0-9a-f]{3,6}\b/i); // page colours come only from PageKit tokens
  });
});

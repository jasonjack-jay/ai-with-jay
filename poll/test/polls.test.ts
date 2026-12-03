import { describe, expect, test } from "bun:test";
import { CastVote, CreatePoll, GetPoll, ListPolls, PollError, SetPollOpen, memoryStore, pollMediator, type Poll } from "../src/polls";
import { decide } from "../src/watch";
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

  test("first change sends both, in bold capitals, with the reminder", () => {
    const out = decide({}, [poll(1)], t("2026-12-03T05:00:00Z"));
    expect(out.telegramHtml).toStartWith("<b>AI WITH JAY POLLS: 1 NEW VOTE");
    expect(out.telegramHtml).toContain("STILL WAITING ON YOU");
    expect(out.email?.subject).toBe("AI with Jay polls: 1 new vote");
  });
  test("telegram at most hourly, email at most daily", () => {
    const first = decide({}, [poll(1)], t("2026-12-03T05:00:00Z"));
    const soon = decide(first.state, [poll(2)], t("2026-12-03T05:30:00Z"));
    expect(soon.telegramHtml).toBeUndefined();
    expect(soon.email).toBeUndefined();
    const hour = decide(first.state, [poll(2)], t("2026-12-03T06:00:00Z"));
    expect(hour.telegramHtml).toContain("1 NEW VOTE");
    expect(hour.email).toBeUndefined();
    const tomorrow = decide(hour.state, [poll(3)], t("2026-12-04T06:00:00Z"));
    expect(tomorrow.email?.body).toContain("Yes 3 (+2)");
  });
  test("no change: nothing, except one daily reminder from 07:00 until reviewed", () => {
    const first = decide({}, [poll(1)], t("2026-12-03T05:00:00Z"));
    expect(decide(first.state, [poll(1)], t("2026-12-03T09:00:00Z")).telegramHtml).toBeUndefined(); // reminded today already
    const next = decide(first.state, [poll(1)], t("2026-12-04T06:30:00Z"));
    expect(next.telegramHtml).toBeUndefined(); // before 07:00 London
    expect(decide(first.state, [poll(1)], t("2026-12-04T07:10:00Z")).telegramHtml).toContain("STILL WAITING ON YOU");
    expect(decide({ ...first.state, designReviewed: true }, [poll(1)], t("2026-12-04T07:10:00Z")).telegramHtml).toBeUndefined();
  });
});

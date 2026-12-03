// Everything the poll service and its CLI can do, as Commands (change something) and Queries (read
// something) sent through @garkpit/mediator. The web routes and CLI commands are thin doors onto these.
//
// What is stored, per poll, in one Firestore document `polls/<id>`:
//   question  the question text
//   options   [{ id, label }]
//   counts    { <option id>: number of votes }
//   open      whether votes are accepted
// Nothing else. A vote adds 1 to one count. No voter id, no IP address, no cookie, no time of vote.
import { Command, Query, createMediator, LoggingBehavior, type Mediator, type MediatorLogSink } from "../vendor/mediator/src/index";
import { Firestore, decodeFields, fieldPath, type RawDoc } from "./firestore";

export interface PollOption {
  id: string;
  label: string;
}
export interface Poll {
  id: string;
  question: string;
  options: PollOption[];
  counts: Record<string, number>;
  open: boolean;
}

export class PollError extends Error {
  constructor(readonly code: "NOT_FOUND" | "CLOSED" | "BAD_OPTION" | "BAD_INPUT" | "EXISTS", message: string) {
    super(message);
  }
}

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const OPTION_ID = /^[a-z0-9_]{1,40}$/;

/** Where polls live. Firestore in production, a Map in tests. */
export interface PollStore {
  get(id: string): Promise<Poll | undefined>;
  list(): Promise<Poll[]>;
  create(poll: Poll): Promise<void>;
  setOpen(id: string, open: boolean): Promise<void>;
  addVote(id: string, optionId: string): Promise<void>;
  /** The documents exactly as Firestore holds them, for the back-end view. */
  raw(): Promise<RawDoc[]>;
}

export function firestoreStore(fs: Firestore): PollStore {
  const toPoll = (d: RawDoc): Poll => {
    const f = decodeFields(d.fields) as Omit<Poll, "id">;
    return { id: d.name.split("/").pop()!, question: f.question, options: f.options ?? [], counts: f.counts ?? {}, open: f.open === true };
  };
  return {
    async get(id) {
      const d = await fs.get("polls", id);
      return d ? toPoll(d) : undefined;
    },
    async list() {
      return (await fs.list("polls")).map(toPoll);
    },
    async create(p) {
      await fs.create("polls", p.id, { question: p.question, options: p.options, counts: p.counts, open: p.open });
    },
    async setOpen(id, open) {
      await fs.update("polls", id, { open });
    },
    async addVote(id, optionId) {
      await fs.increment("polls", id, fieldPath("counts", optionId));
    },
    raw: () => fs.list("polls"),
  };
}

export function memoryStore(): PollStore & { polls: Map<string, Poll> } {
  const polls = new Map<string, Poll>();
  const copy = (p: Poll): Poll => structuredClone(p);
  return {
    polls,
    get: async (id) => (polls.has(id) ? copy(polls.get(id)!) : undefined),
    list: async () => [...polls.values()].map(copy),
    create: async (p) => {
      if (polls.has(p.id)) throw new PollError("EXISTS", `poll ${p.id} already exists`);
      polls.set(p.id, copy(p));
    },
    setOpen: async (id, open) => void (polls.get(id)!.open = open),
    addVote: async (id, o) => void (polls.get(id)!.counts[o] = (polls.get(id)!.counts[o] ?? 0) + 1),
    raw: async () => [],
  };
}

// ---- Queries
export class ListPolls extends Query<Poll[]> {
  constructor(readonly openOnly: boolean) {
    super();
  }
}
export class GetPoll extends Query<Poll> {
  constructor(readonly id: string) {
    super();
  }
}
export class GetBackendView extends Query<RawDoc[]> {}

// ---- Commands
export class CastVote extends Command<Poll> {
  constructor(readonly pollId: string, readonly optionId: string) {
    super();
  }
}
export class CreatePoll extends Command<Poll> {
  constructor(readonly id: string, readonly question: string, readonly options: PollOption[]) {
    super();
  }
}
export class SetPollOpen extends Command<Poll> {
  constructor(readonly id: string, readonly open: boolean) {
    super();
  }
}

export function pollMediator(store: PollStore, extra: (m: Mediator) => void = () => {}, logSink?: MediatorLogSink): Mediator {
  // LoggingBehavior writes only the request's name and duration, never its fields.
  const m = createMediator({ behaviors: [new LoggingBehavior(logSink)] });
  const must = async (id: string) => {
    if (!ID.test(id)) throw new PollError("BAD_INPUT", "bad poll id");
    const p = await store.get(id);
    if (!p) throw new PollError("NOT_FOUND", `no poll ${id}`);
    return p;
  };
  m.register(ListPolls, { handle: async (q) => (await store.list()).filter((p) => !q.openOnly || p.open) });
  m.register(GetPoll, { handle: (q) => must(q.id) });
  m.register(GetBackendView, { handle: () => store.raw() });
  m.register(CastVote, {
    handle: async (c) => {
      const p = await must(c.pollId);
      if (!p.open) throw new PollError("CLOSED", "this poll has closed");
      if (!p.options.some((o) => o.id === c.optionId)) throw new PollError("BAD_OPTION", "no such option");
      await store.addVote(p.id, c.optionId);
      return must(p.id);
    },
  });
  m.register(CreatePoll, {
    handle: async (c) => {
      if (!ID.test(c.id)) throw new PollError("BAD_INPUT", "poll id: lower-case letters, digits and hyphens");
      if (!c.question.trim()) throw new PollError("BAD_INPUT", "question is empty");
      if (c.options.length < 2) throw new PollError("BAD_INPUT", "a poll needs at least two options");
      for (const o of c.options) if (!OPTION_ID.test(o.id)) throw new PollError("BAD_INPUT", `option id ${o.id}: lower-case letters, digits and _`);
      if (new Set(c.options.map((o) => o.id)).size !== c.options.length) throw new PollError("BAD_INPUT", "option ids repeat");
      const poll: Poll = { id: c.id, question: c.question.trim(), options: c.options, counts: Object.fromEntries(c.options.map((o) => [o.id, 0])), open: true };
      await store.create(poll);
      return poll;
    },
  });
  m.register(SetPollOpen, {
    handle: async (c) => {
      await must(c.id);
      await store.setOpen(c.id, c.open);
      return must(c.id);
    },
  });
  extra(m);
  return m;
}

// The public web door. Three routes, no cookies, no sign-in, and nothing about the caller is read or kept.
//   GET  /polls                 open polls with their totals
//   GET  /polls/<id>            one poll with its totals
//   POST /polls/<id>/vote       body {"option":"<option id>"}; adds 1 to that option's count
//   GET  /version               the git commit this build came from
import { CastVote, GetPoll, ListPolls, PollError, firestoreStore, pollMediator } from "./polls";
import { Firestore, configFromEnv } from "./firestore";

const mediator = pollMediator(firestoreStore(new Firestore(configFromEnv())));
const allowed = (process.env.POLL_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const commit = process.env.POLL_COMMIT ?? "unknown";

function cors(origin: string | null): Record<string, string> {
  const ok = origin && (allowed.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));
  return ok ? { "access-control-allow-origin": origin, "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type", vary: "origin" } : { vary: "origin" };
}
const json = (body: unknown, status: number, origin: string | null) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...cors(origin) } });
const statusFor: Record<PollError["code"], number> = { NOT_FOUND: 404, CLOSED: 409, BAD_OPTION: 400, BAD_INPUT: 400, EXISTS: 409 };

export async function handle(req: Request): Promise<Response> {
  const origin = req.headers.get("origin");
  const path = new URL(req.url).pathname.replace(/\/+$/, "");
  try {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    if (req.method === "GET" && path === "/version") return json({ commit }, 200, origin);
    if (req.method === "GET" && path === "/polls") return json(await mediator.send(new ListPolls(true)), 200, origin);
    let m = path.match(/^\/polls\/([^/]+)$/);
    if (req.method === "GET" && m) return json(await mediator.send(new GetPoll(m[1]!)), 200, origin);
    m = path.match(/^\/polls\/([^/]+)\/vote$/);
    if (req.method === "POST" && m) {
      const body = (await req.json().catch(() => ({}))) as { option?: unknown };
      if (typeof body.option !== "string") return json({ error: "BAD_INPUT", message: 'send {"option":"<id>"}' }, 400, origin);
      return json(await mediator.send(new CastVote(m[1]!, body.option)), 200, origin);
    }
    return json({ error: "NOT_FOUND", message: "routes: GET /polls, GET /polls/<id>, POST /polls/<id>/vote, GET /version" }, 404, origin);
  } catch (e) {
    if (e instanceof PollError) return json({ error: e.code, message: e.message }, statusFor[e.code], origin);
    console.error("[poll] unexpected error", e instanceof Error ? e.message : e);
    return json({ error: "INTERNAL", message: "something went wrong" }, 500, origin);
  }
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8080);
  Bun.serve({ port, fetch: handle });
  console.log(`[poll] listening on ${port}, commit ${commit}`);
}

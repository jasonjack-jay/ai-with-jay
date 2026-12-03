// A small Firestore client over the REST API. No SDK: the whole storage layer is this file, so a reader
// can see every call the service makes. Configuration comes from the environment (see .env.example).

export interface FirestoreConfig {
  project: string;
  database: string;
  /** Returns an OAuth access token: the metadata server on Cloud Run, `gcloud` on a Mac. */
  token: () => Promise<string>;
  baseUrl: string;
}

export function configFromEnv(env: Record<string, string | undefined> = process.env): FirestoreConfig {
  const project = env.POLL_GCP_PROJECT;
  const database = env.POLL_FIRESTORE_DATABASE;
  if (!project || !database) throw new Error("POLL_GCP_PROJECT and POLL_FIRESTORE_DATABASE must be set (see .env.example)");
  return {
    project,
    database,
    baseUrl: env.POLL_FIRESTORE_BASE_URL ?? "https://firestore.googleapis.com/v1",
    token: env.K_SERVICE ? metadataToken : gcloudToken,
  };
}

// On Cloud Run the service account's token comes from the metadata server.
let cached: { value: string; until: number } | undefined;
async function metadataToken(): Promise<string> {
  if (cached && cached.until > Date.now()) return cached.value;
  const res = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", {
    headers: { "Metadata-Flavor": "Google" },
  });
  if (!res.ok) throw new Error(`metadata token: ${res.status}`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  cached = { value: body.access_token, until: Date.now() + (body.expires_in - 60) * 1000 };
  return body.access_token;
}

// On a Mac, Jay's own gcloud sign-in.
async function gcloudToken(): Promise<string> {
  const proc = Bun.spawn(["gcloud", "auth", "print-access-token"], { stdout: "pipe", stderr: "pipe" });
  const out = (await new Response(proc.stdout).text()).trim();
  if ((await proc.exited) !== 0 || !out) throw new Error(`gcloud auth print-access-token failed: ${await new Response(proc.stderr).text()}`);
  return out;
}

export class FirestoreError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

// ---- value encoding (Firestore's typed JSON <-> plain JSON)
type FsValue = Record<string, unknown>;
export function encode(v: unknown): FsValue {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encode) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, encode(x)])) } };
}
export function decode(v: FsValue): unknown {
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return ((v.arrayValue as { values?: FsValue[] }).values ?? []).map(decode);
  if ("mapValue" in v) return decodeFields((v.mapValue as { fields?: Record<string, FsValue> }).fields ?? {});
  throw new Error(`unknown Firestore value ${JSON.stringify(v)}`);
}
export const decodeFields = (f: Record<string, FsValue>) => Object.fromEntries(Object.entries(f).map(([k, x]) => [k, decode(x)]));

/** Firestore field paths: a segment that is not a plain identifier (for example "7") must be in backticks. */
export const fieldPath = (...segments: string[]) =>
  segments.map((seg) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(seg) ? seg : "`" + seg.replace(/\\/g, "\\\\").replace(/`/g, "\\`") + "`")).join(".");

export interface RawDoc {
  name: string;
  fields: Record<string, FsValue>;
  createTime: string;
  updateTime: string;
}

export class Firestore {
  constructor(readonly cfg: FirestoreConfig) {}

  get root() {
    return `projects/${this.cfg.project}/databases/${this.cfg.database}/documents`;
  }

  private async call(method: string, path: string, body?: unknown): Promise<any> {
    const res = await fetch(`${this.cfg.baseUrl}/${path}`, {
      method,
      headers: { authorization: `Bearer ${await this.cfg.token()}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new FirestoreError(res.status, `Firestore ${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : {};
  }

  /** One document, or undefined when it does not exist. */
  async get(collection: string, id: string): Promise<RawDoc | undefined> {
    try {
      return await this.call("GET", `${this.root}/${collection}/${id}`);
    } catch (e) {
      if (e instanceof FirestoreError && e.status === 404) return undefined;
      throw e;
    }
  }

  async list(collection: string): Promise<RawDoc[]> {
    const docs: RawDoc[] = [];
    let pageToken = "";
    do {
      const r = await this.call("GET", `${this.root}/${collection}?pageSize=300${pageToken ? `&pageToken=${pageToken}` : ""}`);
      docs.push(...(r.documents ?? []));
      pageToken = r.nextPageToken ?? "";
    } while (pageToken);
    return docs;
  }

  /** Create a document; fails if it already exists. */
  async create(collection: string, id: string, data: Record<string, unknown>): Promise<RawDoc> {
    return this.call("PATCH", `${this.root}/${collection}/${id}?currentDocument.exists=false`, { fields: (encode(data) as any).mapValue.fields });
  }

  /** Overwrite the named fields of an existing document. */
  async update(collection: string, id: string, data: Record<string, unknown>): Promise<RawDoc> {
    const mask = Object.keys(data).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join("&");
    return this.call("PATCH", `${this.root}/${collection}/${id}?currentDocument.exists=true&${mask}`, { fields: (encode(data) as any).mapValue.fields });
  }

  /** Add 1 to one numeric field, atomically, on a document that must exist. */
  async increment(collection: string, id: string, fieldPath: string): Promise<void> {
    await this.call("POST", `${this.root.replace(/\/documents$/, "")}/documents:commit`, {
      writes: [
        {
          transform: { document: `${this.root}/${collection}/${id}`, fieldTransforms: [{ fieldPath, increment: { integerValue: "1" } }] },
          currentDocument: { exists: true },
        },
      ],
    });
  }
}

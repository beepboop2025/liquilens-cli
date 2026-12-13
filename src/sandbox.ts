// Re-run a published ledger's verification inside a fresh E2B sandbox.
//
// Same pattern as the shared LiquiLens sandbox core (financial-evidence
// src/financial_evidence/e2b): a short Python program with its parameters bound
// in as JSON, a SHA-256 of the exact program, egress limited to the one host
// the program reads, no packages, one result line, and the sandbox killed on
// every path. The E2B key is read from E2B_API_KEY only and never reaches the
// program. The SDK (@e2b/code-interpreter) is an optional peer: it is loaded
// only when a sandbox run is asked for.

import { createHash } from "node:crypto";

export const RUN_SCHEMA = "financial-evidence.e2b-run.v1";
export const RESULT_MARKER = "FINEV_E2B_RESULT=";
export const KEY_ENV = "E2B_API_KEY";
export const E2B_SDK = "@e2b/code-interpreter";
export const E2B_SDK_PIN = "2.9.1";
export const JOB_NAME = "ledger_verify";
const TIMEOUT_S = 180;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export const LIMITATIONS =
  "Checks the hash chain of a published as-published ledger only: that no record was altered, " +
  "reordered or dropped since genesis. Operator signatures and OpenTimestamps anchors are not " +
  "checked, and an intact chain says nothing about whether the recorded figures are right. " +
  "Research over public records, not a credit rating or investment advice.";

// Prepended to the job body, as in the shared core: PARAMS, fetch() with a
// declared-host check and a SHA-256 receipt, emit() with the result marker.
const PRELUDE = String.raw`
import hashlib as _hashlib
import json as _json
from datetime import datetime as _dt, timezone as _tz
from urllib.parse import urlsplit as _urlsplit
from urllib.request import Request as _Request, urlopen as _urlopen

PARAMS = _json.loads(__PARAMS__)
_HOSTS = frozenset(PARAMS.get("_hosts", ()))
_MARKER = __MARKER__


def now_utc():
    return _dt.now(_tz.utc).isoformat()


def fetch(url, accept="*/*", timeout=30, max_bytes=50_000_000):
    """Read one public URL from a declared host. Returns (bytes, receipt)."""
    parts = _urlsplit(url)
    if parts.scheme != "https" or (parts.hostname or "") not in _HOSTS:
        raise PermissionError(f"host not declared by this job: {parts.hostname}")
    request = _Request(url, headers={"Accept": accept, "User-Agent": "LiquiLens-CLI-E2B/1.0"})
    with _urlopen(request, timeout=timeout) as response:
        body = response.read(max_bytes + 1)
    if len(body) > max_bytes:
        raise ValueError("response larger than the job allows")
    receipt = {"url": url, "sha256": _hashlib.sha256(body).hexdigest(), "bytes": len(body),
               "retrieved_utc": now_utc()}
    return body, receipt


def emit(result):
    print(_MARKER + _json.dumps(result, sort_keys=True, default=str), flush=True)
`;

// The publisher's verify_chain, on the bytes read from the published URL.
const LEDGER_VERIFY = String.raw`
import re as _re

_SHA256 = _re.compile(r"^[0-9a-f]{64}$")
_GENESIS = "0" * 64


def _record_hash(record):
    body = _json.dumps({"day": record["day"], "payload": record["payload"],
                        "prev_hash": record["prev_hash"]}, sort_keys=True, separators=(",", ":"))
    return _hashlib.sha256(body.encode()).hexdigest()


def _shape(record):
    return (isinstance(record, dict) and set(record) == {"day", "payload", "prev_hash", "hash"}
            and isinstance(record["day"], str) and bool(record["day"])
            and isinstance(record["payload"], dict)
            and isinstance(record["prev_hash"], str) and _SHA256.fullmatch(record["prev_hash"]) is not None
            and isinstance(record["hash"], str) and _SHA256.fullmatch(record["hash"]) is not None)


def verify(body):
    report = {"records": 0, "intact": False, "first_bad_index": 0, "problem": None,
              "first_day": None, "last_day": None, "head_hash": None}
    try:
        text = body.decode("utf-8")
    except UnicodeDecodeError:
        report["problem"] = "not UTF-8 text"
        return report
    lines = [line.strip() for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    lines = [line for line in lines if line]
    report["records"] = len(lines)
    prev, days = _GENESIS, set()
    for index, line in enumerate(lines):
        report["first_bad_index"] = index
        try:
            record = _json.loads(line)
        except ValueError:
            report["problem"] = "not valid JSON"
            return report
        if not _shape(record):
            report["problem"] = "not a ledger record {day, payload, prev_hash, hash}"
            return report
        if record["day"] in days:
            report["problem"] = f"day {record['day']} is committed twice"
            return report
        if record["prev_hash"] != prev:
            report["problem"] = "prev_hash does not link to the record before it"
            return report
        if record["hash"] != _record_hash(record):
            report["problem"] = "hash does not match the record's content"
            return report
        days.add(record["day"])
        report["first_day"] = report["first_day"] or record["day"]
        report["last_day"] = record["day"]
        prev = record["hash"]
    report.update({"intact": True, "first_bad_index": -1, "head_hash": prev if lines else None})
    return report


body, receipt = fetch(PARAMS["url"], accept="application/x-ndjson, application/json, text/plain")
result = verify(body)
result["source"] = receipt
emit(result)
`;

export interface SandboxJob {
  name: string;
  params: { url: string };
  hosts: string[];
  code: string;
  codeSha256: string;
  timeoutS: number;
}

/** Python's json.dumps(obj, sort_keys=True) for the plain values a job binds in. */
function pyDumps(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(pyDumps).join(", ")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}: ${pyDumps((value as Record<string, unknown>)[k])}`).join(", ")}}`;
  }
  return JSON.stringify(value);
}

/** Validate the URL before any code exists, then bind it into the program as JSON. */
export function buildLedgerJob(url: string): SandboxJob {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`not a URL: ${url}`);
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port)
    throw new Error("a sandbox run reads one https:// URL with no credentials or port");
  const host = parsed.hostname.toLowerCase();
  if (!HOST.test(host)) throw new Error(`not a plain host name: ${host}`);
  const params = { url: parsed.href };
  const bound = pyDumps({ ...params, _hosts: [host] });
  // repr() of the JSON text, as the shared core writes it: a single-quoted Python literal.
  const literal = `'${bound.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  const code =
    PRELUDE.replace("__PARAMS__", literal).replace("__MARKER__", `'${RESULT_MARKER}'`) +
    "\n" +
    LEDGER_VERIFY.trim() +
    "\n";
  return {
    name: JOB_NAME,
    params,
    hosts: [host],
    code,
    codeSha256: createHash("sha256").update(code, "utf8").digest("hex"),
    timeoutS: TIMEOUT_S,
  };
}

/** The job did not finish with a result. Never read as an empty answer. */
export class SandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxError";
  }
}

export function parseResult(stdout: string): Record<string, unknown> {
  const lines = stdout.split("\n");
  for (let k = lines.length - 1; k >= 0; k--) {
    const line = lines[k]!;
    if (line.startsWith(RESULT_MARKER)) {
      const value: unknown = JSON.parse(line.slice(RESULT_MARKER.length));
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new SandboxError("the job's result must be a JSON object");
      return value as Record<string, unknown>;
    }
  }
  throw new SandboxError("the job finished without a result line");
}

/** The slice of an E2B code-interpreter sandbox this module uses. */
export interface SandboxLike {
  sandboxId?: string;
  runCode(code: string): Promise<{
    logs?: { stdout?: string[] | string };
    error?: { name?: string; value?: string } | null;
  }>;
  kill(): Promise<unknown>;
}

export interface SandboxRequest {
  timeoutMs: number;
  metadata: Record<string, string>;
  network: { allowOut: string[]; denyOut: string[] };
}

export type SandboxFactory = (request: SandboxRequest) => Promise<SandboxLike>;

export function sandboxRequest(job: SandboxJob): SandboxRequest {
  return {
    timeoutMs: (job.timeoutS + 60) * 1000,
    metadata: { job: job.name, code_sha256: job.codeSha256.slice(0, 16) },
    // Allowed entries take precedence over denied ones: only the declared host is reachable.
    network: { allowOut: [...job.hosts], denyOut: ["0.0.0.0/0"] },
  };
}

// Needs the optional SDK and a live E2B account, so tests pass their own factory.
export async function defaultFactory(request: SandboxRequest): Promise<SandboxLike> {
  let sdk: { Sandbox: { create(opts: object): Promise<SandboxLike> } };
  try {
    const name = E2B_SDK; // a variable keeps the optional peer out of the type check and the bundle
    sdk = (await import(name)) as typeof sdk;
  } catch {
    throw new SandboxError(
      `install the E2B SDK next to liquilens: npm install --global ${E2B_SDK}@${E2B_SDK_PIN}`,
    );
  }
  return sdk.Sandbox.create({ ...request, apiKey: process.env[KEY_ENV] });
}

export function hasKey(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env[KEY_ENV]);
}

export interface RunEnvelope {
  schema: string;
  job: string;
  code_sha256: string;
  code_ref?: string;
  params: Record<string, unknown>;
  hosts: string[];
  packages: string[];
  executed_in: "e2b-sandbox" | "local-node";
  sandbox_id: string | null;
  started_utc: string;
  finished_utc: string;
  result: Record<string, unknown>;
  limitations: string;
}

export function envelope(
  fields: Pick<RunEnvelope, "code_sha256" | "params" | "hosts" | "executed_in" | "sandbox_id" | "started_utc" | "result"> &
    Partial<Pick<RunEnvelope, "code_ref">>,
): RunEnvelope {
  return {
    schema: RUN_SCHEMA,
    job: JOB_NAME,
    code_sha256: fields.code_sha256,
    ...(fields.code_ref ? { code_ref: fields.code_ref } : {}),
    params: fields.params,
    hosts: fields.hosts,
    packages: [],
    executed_in: fields.executed_in,
    sandbox_id: fields.sandbox_id,
    started_utc: fields.started_utc,
    finished_utc: new Date().toISOString(),
    result: fields.result,
    limitations: LIMITATIONS,
  };
}

/** Run the job in a fresh E2B sandbox. The sandbox is killed on every path. */
export async function runInSandbox(job: SandboxJob, factory?: SandboxFactory): Promise<RunEnvelope> {
  if (!factory && !hasKey()) throw new SandboxError(`set ${KEY_ENV} to your E2B API key to run in a sandbox`);
  const started = new Date().toISOString();
  const sandbox = await (factory ?? defaultFactory)(sandboxRequest(job));
  let result: Record<string, unknown>;
  try {
    const execution = await sandbox.runCode(job.code);
    if (execution.error) throw new SandboxError(`sandbox run failed: ${execution.error.name ?? "error"}`);
    const out = execution.logs?.stdout;
    result = parseResult(Array.isArray(out) ? out.join("") : (out ?? ""));
  } finally {
    await sandbox.kill();
  }
  return envelope({
    code_sha256: job.codeSha256,
    params: job.params,
    hosts: job.hosts,
    executed_in: "e2b-sandbox",
    sandbox_id: sandbox.sandboxId ?? null,
    started_utc: started,
    result,
  });
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildLedgerJob,
  KEY_ENV,
  RESULT_MARKER,
  runInSandbox,
  SandboxError,
  type SandboxLike,
  type SandboxRequest,
} from "./sandbox.js";
import { parseJson, pyCanonical, pyNumber, pyString, verifyLedgerBytes, verifyLedgerText } from "./verify.js";
import { parseSource, planVerify } from "./verifyRun.js";

const PYTHON = ["python3", "python"].find((bin) => spawnSync(bin, ["-c", "pass"]).status === 0) ?? null;
const needsPython = PYTHON ? {} : { skip: "python3 is not installed" };
const dir = mkdtempSync(join(tmpdir(), "liquilens-verify-"));

/** Write a ledger exactly as the publisher's append_record does, in Python. */
function pythonLedger(payloads: string): { text: string; head: string } {
  const program = String.raw`
import hashlib, json, sys
records, prev = [], "0" * 64
for i, payload in enumerate(eval(sys.argv[1])):
    record = {"day": "2026-11-%02d" % (i + 1), "payload": payload, "prev_hash": prev}
    body = json.dumps({"day": record["day"], "payload": payload, "prev_hash": prev}, sort_keys=True, separators=(",", ":"))
    record["hash"] = prev = hashlib.sha256(body.encode()).hexdigest()
    records.append(json.dumps(record, sort_keys=True, separators=(",", ":")))
sys.stdout.write(json.dumps({"text": "\n".join(records) + "\n", "head": prev}))
`;
  const run = spawnSync(PYTHON!, ["-I", "-c", program, payloads], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as { text: string; head: string };
}

// Values where Python's json.dumps differs from JSON.stringify(JSON.parse(...)).
const HARD = String.raw`[
  {"value": 1.0, "z": -0.0, "big": 12345678901234567890, "tiny": 1e-05, "edge": 0.0001, "huge": 1e16,
   "below": 1e15, "mid": 123456789012345.6, "neg": -2.5e-300, "nan": float("nan"), "inf": float("-inf"),
   "name": "\u015ar\u012b \u20b9 \U0001F600 \x07 \x7f \u2028 tab\there", "nested": {"b": [1, 2.50, {"\u00e9": True, "e": None}], "a": "x/y"}},
  {"value": 0.1, "list": [3.14159, 2.0e-7, -1.5e300, 100.0], "k": {"\U0001F600": 1, "\uff61": 2, "Z": 3, "a": 4}},
  {}
]`;

test("numbers and strings are written as Python's json.dumps writes them", () => {
  const cases: [string, string][] = [
    ["1.0", "1.0"], ["100.0", "100.0"], ["1e16", "1e+16"], ["1e15", "1000000000000000.0"],
    ["0.0001", "0.0001"], ["0.00001", "1e-05"], ["-0.0", "-0.0"], ["-0", "0"], ["2.50", "2.5"],
    ["1E2", "100.0"], ["123456789012345.6", "123456789012345.6"], ["1.5e300", "1.5e+300"],
    ["12345678901234567890", "12345678901234567890"], ["1e400", "Infinity"], ["-1e400", "-Infinity"],
  ];
  for (const [raw, python] of cases) assert.equal(pyNumber(raw), python, raw);
  assert.equal(pyString("\u00e9\ud83d\ude00\u0007\u007f\"\\/"), '"\\u00e9\\ud83d\\ude00\\u0007\\u007f\\"\\\\/"');
  assert.equal(pyCanonical(parseJson('{"b":1,"a":[NaN,-Infinity],"a":2}')), '{"a":2,"b":1}');
  // Python sorts keys by code point; JavaScript's default sort would put U+FF61 after the emoji.
  assert.equal(pyCanonical(parseJson('{"\\ud83d\\ude00":1,"\\uff61":2}')), '{"\\uff61":2,"\\ud83d\\ude00":1}');
});

test("a ledger written by Python verifies, and every kind of tampering is caught", needsPython, () => {
  const { text, head } = pythonLedger(HARD);
  const ok = verifyLedgerText(text);
  assert.deepEqual(ok, {
    records: 3, intact: true, first_bad_index: -1, problem: null,
    first_day: "2026-11-01", last_day: "2026-11-03", head_hash: head,
  });
  assert.equal(verifyLedgerText(text.replace(/\n/g, "\r\n")).intact, true, "CRLF line endings are read as Python reads them");

  const lines = text.trim().split("\n");
  const broken = (variant: string) => verifyLedgerText(variant);
  assert.deepEqual(
    [broken(text.replace('"value":0.1', '"value":0.2')).first_bad_index, broken(text.replace('"value":0.1', '"value":0.2')).problem],
    [1, "hash does not match the record's content"],
  );
  assert.equal(broken([lines[0], lines[2]].join("\n")).problem, "prev_hash does not link to the record before it");
  assert.equal(broken([lines[1], lines[0], lines[2]].join("\n")).first_bad_index, 0);
  assert.equal(broken(`${lines[0]}\n${lines[0]}`).problem, "day 2026-11-01 is committed twice");
  assert.equal(broken(`${text}{"day":"2026-11-04","payl`).problem, "not valid JSON");
  assert.equal(broken('{"day":"x","payload":[],"prev_hash":"0","hash":"0"}').problem, "not a ledger record {day, payload, prev_hash, hash}");
  assert.equal(broken(`\ufeff${text}`).problem, "not valid JSON", "a BOM fails as it does for the publisher");
  assert.equal(verifyLedgerBytes(Uint8Array.from([0xff, 0xfe, 0x00])).problem, "not UTF-8 text");
  assert.deepEqual(verifyLedgerText("\n\n"), {
    records: 0, intact: true, first_bad_index: -1, problem: null, first_day: null, last_day: null, head_hash: null,
  });
});

/**
 * A stand-in for an E2B sandbox: runs the exact job program with local Python,
 * with only urllib.request replaced so the program reads fixed bytes instead
 * of the network. Records what it was asked for.
 */
function pythonSandbox(body: Uint8Array, url: string) {
  const seen: { request?: SandboxRequest; code?: string; killed: number } = { killed: 0 };
  const factory = async (request: SandboxRequest): Promise<SandboxLike> => {
    seen.request = request;
    return {
      sandboxId: "fake-sandbox",
      async runCode(code: string) {
        seen.code = code;
        const job = join(dir, "job.py");
        const data = join(dir, "body.bin");
        writeFileSync(job, code);
        writeFileSync(data, body);
        const harness = String.raw`
import io, sys, types
job, data, expected = sys.argv[1:4]
fake = types.ModuleType("urllib.request")
class Request:
    def __init__(self, url, headers=None):
        self.full_url = url
class Response(io.BytesIO):
    def __enter__(self):
        return self
    def __exit__(self, *exc):
        self.close()
def urlopen(request, timeout=None):
    if request.full_url != expected:
        raise OSError("unexpected URL " + request.full_url)
    return Response(open(data, "rb").read())
fake.Request, fake.urlopen = Request, urlopen
sys.modules["urllib.request"] = fake
exec(compile(open(job, encoding="utf-8").read(), "job.py", "exec"), {"__name__": "__main__"})
`;
        const run = spawnSync(PYTHON!, ["-I", "-c", harness, job, data, url], { encoding: "utf8" });
        return run.status === 0
          ? { logs: { stdout: [run.stdout] }, error: null }
          : { logs: { stdout: [run.stdout] }, error: { name: run.stderr.trim().split("\n").pop() ?? "error" } };
      },
      async kill() {
        seen.killed++;
      },
    };
  };
  return { factory, seen };
}

test("the sandbox program reaches the same verdict as the local check, byte for byte", needsPython, async () => {
  const url = "https://ledger.example.org/streams/mfi_watchlist.jsonl";
  const { text } = pythonLedger(HARD);
  const variants = [text, text.replace('"value":0.1', '"value":0.2'), `${text}{"torn`, text.split("\n").reverse().join("\n"), ""];
  for (const variant of variants) {
    const body = new TextEncoder().encode(variant);
    const { factory, seen } = pythonSandbox(body, url);
    const job = buildLedgerJob(url);
    const run = await runInSandbox(job, factory);
    assert.equal(run.executed_in, "e2b-sandbox");
    assert.equal(run.sandbox_id, "fake-sandbox");
    assert.equal(run.code_sha256, createHash("sha256").update(seen.code!).digest("hex"));
    assert.deepEqual(run.hosts, ["ledger.example.org"]);
    const { source, ...verdict } = run.result as Record<string, unknown> & { source: Record<string, unknown> };
    assert.deepEqual(verdict, { ...verifyLedgerBytes(body) });
    assert.equal(source.sha256, createHash("sha256").update(body).digest("hex"));
    assert.equal(source.bytes, body.byteLength);
    assert.equal(source.url, url);
    assert.equal(seen.killed, 1);
  }
});

test("the sandbox is asked for one host and nothing else, and never sees the key", async () => {
  const job = buildLedgerJob("https://api.liquilens.in/ledger/mfi_watchlist.jsonl");
  let request: SandboxRequest | undefined;
  const previous = process.env[KEY_ENV];
  process.env[KEY_ENV] = "e2b_test_key_must_not_leak";
  try {
    await runInSandbox(job, async (req) => {
      request = req;
      return {
        runCode: async () => ({ logs: { stdout: [`noise\n${RESULT_MARKER}{"intact": true}\n`] } }),
        kill: async () => undefined,
      };
    });
  } finally {
    if (previous === undefined) delete process.env[KEY_ENV];
    else process.env[KEY_ENV] = previous;
  }
  assert.deepEqual(request?.network, { allowOut: ["api.liquilens.in"], denyOut: ["0.0.0.0/0"] });
  assert.equal(request?.metadata.code_sha256, job.codeSha256.slice(0, 16));
  assert.doesNotMatch(job.code, /e2b_test_key_must_not_leak|E2B_API_KEY/);
  assert.match(job.code, /PARAMS = _json\.loads\('\{"_hosts": \["api\.liquilens\.in"\], "url": "https:\/\/api\.liquilens\.in\/ledger\/mfi_watchlist\.jsonl"\}'\)/);
});

test("a sandbox run without a result is an error, and the sandbox is killed on every path", async () => {
  const job = buildLedgerJob("https://seiche.info/ledger.jsonl");
  for (const execution of [
    { logs: { stdout: ["no marker here\n"] } },
    { logs: { stdout: [] }, error: { name: "PermissionError" } },
    { logs: { stdout: [`${RESULT_MARKER}[1, 2]\n`] } },
  ]) {
    let killed = 0;
    await assert.rejects(
      runInSandbox(job, async () => ({ runCode: async () => execution, kill: async () => void killed++ })),
      SandboxError,
    );
    assert.equal(killed, 1);
  }
  const previous = process.env[KEY_ENV];
  delete process.env[KEY_ENV];
  try {
    await assert.rejects(runInSandbox(job), /set E2B_API_KEY/);
  } finally {
    if (previous !== undefined) process.env[KEY_ENV] = previous;
  }
});

test("sources are validated before any code exists", () => {
  for (const bad of ["http://ledger.example.org/x", "https://user:pw@ledger.example.org/x", "https://ledger.example.org:8443/x", "https://10.0.0.1/x", "not a url"])
    assert.throws(() => buildLedgerJob(bad), Error, bad);
  assert.throws(() => parseSource("http://example.org/ledger.jsonl"), /https:\/\//);
  assert.deepEqual(parseSource("http://127.0.0.1:8000/l.jsonl"), { kind: "url", url: "http://127.0.0.1:8000/l.jsonl" });
  assert.deepEqual(parseSource("./ledger.jsonl"), { kind: "file", path: "./ledger.jsonl" });
  const url = parseSource("https://seiche.info/l.jsonl");
  assert.deepEqual(planVerify(url, false, {}), { where: "local-node", note: null });
  assert.equal(planVerify(url, true, {}).where, "local-node");
  assert.match(planVerify(url, true, {}).note ?? "", /E2B_API_KEY is not set/);
  assert.deepEqual(planVerify(url, true, { [KEY_ENV]: "k" }), { where: "e2b-sandbox", note: null });
  assert.throws(() => planVerify(parseSource("./l.jsonl"), true, { [KEY_ENV]: "k" }), /verify a local file without --sandbox/);
});

const cli = fileURLToPath(new URL("./cli.js", import.meta.url));

function runCli(args: string[], env: NodeJS.ProcessEnv = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const clean = { ...process.env, ...env };
  for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", ...(KEY_ENV in env ? [] : [KEY_ENV])]) delete clean[name];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { env: clean });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("liquilens verify: exit 0 intact, 3 broken, 2 bad usage, and --sandbox without a key says it ran here", needsPython, async () => {
  const { text, head } = pythonLedger(HARD);
  const good = join(dir, "good.jsonl");
  const bad = join(dir, "bad.jsonl");
  writeFileSync(good, text);
  writeFileSync(bad, text.replace('"value":0.1', '"value":0.2'));

  const ok = await runCli(["verify", good]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, new RegExp(`chain: INTACT · head ${head}`));
  assert.match(ok.stdout, /ran in: this machine \(no sandbox isolation\)/);

  const broken = await runCli(["verify", bad, "--json"]);
  assert.equal(broken.status, 3);
  const run = JSON.parse(broken.stdout) as { result: { intact: boolean; first_bad_index: number }; executed_in: string };
  assert.equal(run.result.intact, false);
  assert.equal(run.result.first_bad_index, 1);
  assert.equal(run.executed_in, "local-node");

  const fallback = await runCli(["verify", good, "--sandbox"]);
  assert.equal(fallback.status, 0);
  assert.match(fallback.stderr, /E2B_API_KEY is not set: verifying locally, without sandbox isolation/);

  for (const [args, env, message] of [
    [["verify"], {}, /verify needs a published ledger URL or a file/],
    [["verify", good, "--region", "us"], {}, /verify takes --sandbox, --json or --plain/],
    [["verify", good, good], {}, /verify takes one ledger URL or file/],
    [["verify", "http://example.org/l.jsonl"], {}, /https:\/\//],
    [["verify", good, "--sandbox"], { [KEY_ENV]: "k" }, /verify a local file without --sandbox/],
  ] as const) {
    const usage = await runCli([...args], env);
    assert.equal(usage.status, 2, `${args.join(" ")}: ${usage.stderr}`);
    assert.match(usage.stderr, message);
  }
  const missing = await runCli(["verify", join(dir, "no-such-ledger.jsonl")]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /could not verify/);
});

test("liquilens verify reads a URL and records a receipt of the exact bytes", needsPython, async () => {
  const { text } = pythonLedger(HARD);
  const server = createServer((req, res) => {
    res.writeHead(req.url === "/ledger.jsonl" ? 200 : 404, { "content-type": "application/x-ndjson", connection: "close" });
    res.end(req.url === "/ledger.jsonl" ? text : "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const url = `http://127.0.0.1:${port}/ledger.jsonl`;
    const ok = await runCli(["verify", url, "--json"]);
    assert.equal(ok.status, 0, ok.stderr);
    const run = JSON.parse(ok.stdout) as { result: { source: Record<string, unknown> }; params: { url: string } };
    assert.equal(run.params.url, url);
    assert.equal(run.result.source.sha256, createHash("sha256").update(text).digest("hex"));
    const gone = await runCli(["verify", `http://127.0.0.1:${port}/missing.jsonl`]);
    assert.equal(gone.status, 1);
    assert.match(gone.stderr, /HTTP 404/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

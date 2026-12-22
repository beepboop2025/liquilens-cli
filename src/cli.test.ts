import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Response } from "undici";
import { fetchBoard, fetchRegime, fetchUSBoard, isBoard, isRegime, isSavedIndia, isUSBoard, setFetch } from "./api.js";

const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;
const BOARD = "/api/failure-radar/board";
const US_BOARD = "/api/us-radar/board";
const REGIME = "/api/public-signals/market-regime";

const published = { state: "published", since: "2026-11-03", label: "", reason: "", revalidation_condition: "" };

function board(name: string, pd: number, tiers: object = published) {
  return {
    as_of: "2026-11-03",
    tier_publication: tiers,
    rows: [
      {
        slug: "alpha", name, inst_type: "sfb", label: "healthy_control", as_of: "2026-09-30",
        quarter: "FY27Q2", age_months: 1, score: 81, grade: "A",
        hazard: { pd_12m: pd, pd_24m: pd * 2, pd_36m: pd * 3, grade: "A", drivers: {}, basis: [] },
        movement: { delta_pd_12m: 0 },
        pca: { applicable: true, status: "none", risk_level: 0, breaches: [] },
        funding: { index: 10, band: "stable", flags: [], basis: [] },
        forensics: { eligible: false, fired: false, indicators: [] },
        market: null,
      },
    ],
  };
}

const usBoard = {
  as_of: "2026-09-30",
  universe: { banks_scored: 1000, min_assets_usd_k: 1, weights: "w" },
  provenance: { source: "FDIC", engine: "undertow", score_semantics: "rank" },
  board: [
    {
      cert: 1, bank: "First Test Bank", state: "TX", assets_usd_k: 5_000_000, undertow_score_v02: 0.9,
      signals_available: 5, uninsured_ratio: 0.4, brokered_ratio: null, noncurrent_ratio: 1.2,
      cre_concentration: null, ndfi_to_tier1: null,
    },
  ],
};

interface Reply {
  status?: number;
  body: unknown;
}
interface Setup {
  /** Saved snapshots by region, and how old they are. */
  saved?: Record<string, unknown>;
  savedDaysAgo?: number;
  /** LIQUILENS_API for the run, with BASE for the stub's address; without it the run gets --api. */
  env?: string;
}

/** Run the real command against a loopback stub API with its own cache directory. */
async function run(answer: (path: string) => Reply, args: string[], setup: Setup = {}) {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(req.url ?? "");
    const { status = 200, body } = answer(req.url ?? "");
    res.writeHead(status, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "liquilens-cli-"));
  const file = (region: string) => path.join(home, "liquilens", `last-${region}.json`);
  fs.mkdirSync(path.dirname(file("in")));
  const savedAt = new Date(Date.now() - (setup.savedDaysAgo ?? 9) * DAY_MS).toISOString();
  for (const [region, data] of Object.entries(setup.saved ?? {})) {
    fs.writeFileSync(file(region), JSON.stringify({ data, savedAt }));
  }
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CACHE_HOME: home };
  for (const name of ["LIQUILENS_API", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) delete env[name];
  if (setup.env !== undefined) env.LIQUILENS_API = setup.env.replace("BASE", base);
  const argv = setup.env === undefined ? [...args, "--api", base] : args;
  try {
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [cli, ...argv], { env });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
    const read = (region: string) =>
      fs.existsSync(file(region)) ? JSON.parse(fs.readFileSync(file(region), "utf8")).data : null;
    return { ...result, asked, saved: { in: read("in"), us: read("us") } };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const down = (): Reply => ({ status: 503, body: {} });
const only = (served: Record<string, unknown>) => (path: string): Reply =>
  path in served ? { body: served[path] } : { status: 404, body: {} };
const savedIndia = (pd: number) => ({ in: { board: board("Saved Bank", pd), regime: null } });

test("--fail-on on a live board: 0 below the band, 3 at it, 4 while tiers are paused", async () => {
  const calm = await run(only({ [BOARD]: board("Live Bank", 0.001) }), ["--fail-on", "amber"]);
  assert.equal(calm.status, 0, calm.stderr);
  assert.equal(calm.stderr, "");
  const red = await run(only({ [BOARD]: board("Live Bank", 0.2) }), ["--fail-on", "red"]);
  assert.equal(red.status, 3, red.stderr);
  assert.match(red.stderr, /--fail-on red breached/);
  const paused = await run(only({ [BOARD]: board("Live Bank", 0.2, { ...published, state: "paused" }) }), ["--fail-on", "red"]);
  assert.equal(paused.status, 4);
  assert.match(paused.stderr, /not evaluated: published tiers/);
});

test("--fail-on never passes on a saved board, and a breach on one still alerts", async () => {
  const calm = await run(down, ["--fail-on", "red"], { saved: savedIndia(0.001), savedDaysAgo: 9 });
  assert.equal(calm.status, 4);
  assert.match(calm.stderr, /not evaluated: the live API gave no board; the saved one is from 9d ago/);
  assert.match(calm.stdout, /cached data from 9d ago/);
  const red = await run(down, ["--fail-on", "red", "--json"], { saved: savedIndia(0.2) });
  assert.equal(red.status, 3);
  assert.match(red.stderr, /--fail-on red breached/);
  assert.ok(JSON.parse(red.stdout).stale.cached_at);
});

test("a 200 without a board in it is not shown and does not replace the saved board", async () => {
  const saved = savedIndia(0.001);
  const bodies = [{ detail: "maintenance" }, null, [], { rows: "soon" }, { rows: [null] }];
  const [us, ...runs] = await Promise.all([
    run(only({ [US_BOARD]: { as_of: "2026-12-31" } }), ["--region", "us", "--plain"], { saved: { us: usBoard } }),
    ...bodies.map((body) => run(only({ [BOARD]: body }), ["--plain"], { saved })),
  ]);
  for (const india of runs) {
    assert.equal(india.status, 0, india.stderr);
    assert.match(india.stdout, /cached data from 9d ago[\s\S]*Saved Bank/);
    assert.deepEqual(india.saved.in, saved.in);
  }
  assert.equal(us.status, 0, us.stderr);
  assert.match(us.stdout, /cached data from 9d ago[\s\S]*First Test Bank/);
  assert.deepEqual(us.saved.us, usBoard);
});

test("with nothing saved, or a saved file no view can read, the command says there is no data", async () => {
  const none = await run(only({ [BOARD]: { detail: "maintenance" } }), ["--plain"]);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no cached data exists \(unexpected answer from \/api\/failure-radar\/board\)/);
  assert.equal(none.saved.in, null);
  const unreadable = await run(down, ["--plain"], { saved: { in: { rows: [] } } });
  assert.equal(unreadable.status, 1);
  assert.match(unreadable.stderr, /no cached data exists \(HTTP 503/);
  assert.doesNotMatch(none.stderr + unreadable.stderr, /unexpected error|undefined/);
});

test("a regime answer without its reading leaves the board standing", async () => {
  const out = await run(only({ [BOARD]: board("Live Bank", 0.001), [REGIME]: { available: true } }), ["--plain"]);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /Live Bank/);
  assert.doesNotMatch(out.stdout, /market regime|cached data/);
});

test("LIQUILENS_API is read like --api: a trailing slash is dropped, a bad value is bad usage", async () => {
  const served = only({ [BOARD]: board("Live Bank", 0.001) });
  const slash = await run(served, ["--plain"], { env: " BASE/ " });
  assert.equal(slash.status, 0, slash.stderr);
  assert.ok(slash.asked.includes(BOARD), slash.asked.join(" "));
  const bare = await run(served, ["--plain"], { env: "localhost:8000" });
  assert.equal(bare.status, 2);
  assert.match(bare.stderr, /LIQUILENS_API needs an http\(s\):\/\/ URL/);
  const help = await run(served, ["--help"], { env: "" });
  assert.equal(help.status, 0, help.stderr);
});

test("bad usage exits 2 and asks the API nothing", async () => {
  for (const [args, message] of [
    [["--region", "eu"], /--region must be "in" or "us", got "eu"/],
    [["--fail-on", "green"], /--fail-on must be "amber" or "red", got "green"/],
    [["--fail-on", "red", "--region", "us"], /--fail-on works with --region in only/],
    [["--nope"], /unknown option "--nope"/],
    [["board"], /unknown option "board"/],
  ] as const) {
    const out = await run(down, [...args]);
    assert.equal(out.status, 2, `${args.join(" ")}: ${out.stderr}`);
    assert.match(out.stderr, message);
    assert.deepEqual(out.asked, []);
  }
});

test("a board read retries an unreadable 200 and takes the good answer that follows", async () => {
  const answers = [new Response(JSON.stringify({ detail: "starting" })), new Response(JSON.stringify(board("Live Bank", 0.001)))];
  let calls = 0;
  setFetch((async () => answers[calls++]!) as never);
  try {
    assert.equal((await fetchBoard()).rows.length, 1);
    assert.equal(calls, 2);
    setFetch((async () => new Response(JSON.stringify(usBoard))) as never);
    assert.equal((await fetchUSBoard()).board.length, 1);
    setFetch((async () => new Response(JSON.stringify({ available: false }))) as never);
    assert.equal((await fetchRegime()).available, false);
  } finally {
    setFetch(null);
  }
});

test("the readable checks accept what the views need and nothing less", () => {
  assert.ok(isBoard(board("Alpha", 0.1)));
  assert.ok(isBoard({ rows: [] }), "an empty board is an answer");
  for (const bad of [undefined, null, "x", [], {}, { rows: {} }, { rows: [1] }]) assert.equal(isBoard(bad), false);
  assert.ok(isUSBoard(usBoard));
  for (const key of ["board", "universe", "provenance"]) assert.equal(isUSBoard({ ...usBoard, [key]: undefined }), false);
  assert.ok(isRegime({ available: false }));
  assert.ok(isRegime({ available: true, regime: "CALM", log_sr_now: 0.1 }));
  assert.equal(isRegime({ available: true, regime: "CALM", log_sr_now: null }), false);
  assert.ok(isSavedIndia({ board: board("Alpha", 0.1), regime: null }));
  assert.equal(isSavedIndia({ board: board("Alpha", 0.1), regime: { available: true } }), false);
  assert.equal(isSavedIndia({ rows: [] }), false);
});

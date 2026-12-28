import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { axis, block, columnsPerYear, readInstrument, renderInstrument, yearAt, type Instrument } from "./instrument.js";

const years = ["2019-20", "2020-21", "2021-22", "2022-23"];
const fixture: Instrument = {
  schema: "liquilens.instrument.v1",
  title: "From world markets to one loan book",
  about: "One bank, four years, one clock.",
  limits: "Heights are rounded to eight steps. Not a rating and not advice.",
  sources: "Every source, date and credit is at https://liquilens.in/sample/",
  page: "https://liquilens.in/sample/",
  read_on: "2026-12-23",
  years,
  opens_at: 1,
  drought: [2],
  layers: [{ id: "world", name: "World", colour: "#ea6aa8" }, { id: "bank", name: "The bank", colour: "#f2f1ec" }],
  lines: [
    { id: "stress", layer: "world", name: "Stress in markets", around_normal: false, steps: [1, 8, 3, 2], says: ["Lowest", "Highest", "Middle", "Middle"] },
    { id: "loans", layer: "bank", name: "Loans", around_normal: false, steps: [null, 4, 5, null], says: ["Not on file", "Grew", "Grew", "No accounts yet"] },
  ],
  says: [["Quiet", "Nothing stands out."], ["The most stress", "Markets seized up."], ["A drought", "Declared again."], ["This year", "No accounts yet."]],
  stories: [{ at: 1, year: "2020-21", title: "The most stress", text: "Markets seized up.", page: "https://liquilens.in/sample/2020-21/" }],
};
const cli = fileURLToPath(new URL("./cli.js", import.meta.url));

test("a height is a block and a gap stays empty", () => {
  assert.equal([1, 8, null].map(block).join(""), "▁█ ");
});

test("the plain picture draws every year, marks one and says it in words", () => {
  const out = renderInstrument(fixture, 1, 100);
  assert.match(out, /2020-21: The most stress\nMarkets seized up\./);
  assert.match(out, /Stress in markets {3}▁▁██▃▃▂▂ {2}Highest/);
  assert.match(out, /Loans {15}  ▄▄▅▅ {4}Grew/);
  assert.match(out, /\n {24}\^\^··\n/);
  assert.match(out, /Not a rating and not advice/);
  assert.match(out, /liquilens sample --year 2020-21 {3}The most stress/);
  assert.doesNotMatch(out, /\u001b/);
});

test("a narrow terminal gets one column a year and no reading", () => {
  assert.equal(columnsPerYear(fixture, 30), 1);
  assert.match(renderInstrument(fixture, 1, 30), /Stress in markets {3}▁█▃▂\n/);
});

test("years are found by either name, and the axis names every fifth one", () => {
  assert.equal(yearAt(fixture, "2020-21"), 1);
  assert.equal(yearAt(fixture, "2022"), 3);
  assert.equal(yearAt(fixture, "1999"), null);
  assert.equal(axis(fixture, 2), "  2020");
});

test("a changed file is refused, never drawn", () => {
  assert.equal(readInstrument(structuredClone(fixture)).title, fixture.title);
  for (const spoil of [
    (it: any) => { it.schema = "liquilens.instrument.v2"; },
    (it: any) => { it.lines[0].steps.pop(); },
    (it: any) => { it.lines[0].steps[0] = 9; },
    (it: any) => { it.lines[0].steps[0] = 4.39; },
    (it: any) => { it.says.pop(); },
    (it: any) => { it.opens_at = 4; },
    (it: any) => { delete it.stories; },
  ]) {
    const it = structuredClone(fixture);
    spoil(it);
    assert.throws(() => readInstrument(it), /shape this version does not know/);
  }
});

test("sample takes its own options only", () => {
  for (const args of [["sample", "--region", "us"], ["sample", "--record"], ["sample", "--view", "timeline"], ["--year", "2008-09"], ["sample", "--year", "08"]]) {
    const run = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
    assert.equal(run.status, 2, `${args.join(" ")}: ${run.stderr}`);
  }
});

test("the command reads the site, keeps a copy, and says when it shows one", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "liquilens-sample-"));
  const asked: string[] = [];
  const server = http.createServer((request, response) => { asked.push(request.url ?? ""); response.setHeader("content-type", "application/json"); response.end(JSON.stringify(fixture)); });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const site = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const run = (args: string[]) => new Promise<{ code: number | null; out: string; err: string }>((ok) => {
    const child = spawn(process.execPath, [cli, ...args], { env: { ...process.env, LIQUILENS_SITE: site, XDG_CACHE_HOME: home, HTTPS_PROXY: "", HTTP_PROXY: "" } });
    let [out, err] = ["", ""];
    child.stdout.on("data", (part) => { out += part; });
    child.stderr.on("data", (part) => { err += part; });
    child.on("close", (code) => ok({ code, out, err }));
  });
  const live = await run(["sample"]);
  assert.equal(live.code, 0, live.err);
  assert.match(live.out, /2020-21: The most stress/);
  assert.deepEqual(asked, ["/sample/instrument.json"]);
  assert.match((await run(["sample", "--year", "2021"])).out, /2021-22: A drought/);
  assert.equal((await run(["sample", "--year", "1999"])).code, 2);
  assert.deepEqual(JSON.parse((await run(["sample", "--json"])).out), fixture);
  await new Promise((ok) => server.close(ok));
  const kept = await run(["sample", "--plain"]);
  assert.equal(kept.code, 0, kept.err);
  assert.match(kept.err, /could not reach liquilens\.in; showing the copy kept/);
  assert.match(kept.out, /2020-21: The most stress/);
  fs.rmSync(home, { recursive: true, force: true });
});

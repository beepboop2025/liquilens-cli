// Verify a published as-published ledger: one JSON record per line, each
// {day, payload, prev_hash, hash}, hash-chained from a genesis of 64 zeros.
//
// The publisher hashes with Python's json.dumps(sort_keys=True,
// separators=(",", ":")), so this module re-serialises each record exactly the
// way Python would: keys sorted by code point, non-ASCII escaped as \uXXXX,
// floats written as Python's repr, NaN and Infinity kept. JavaScript's
// JSON.parse would lose "1.0" versus "1", so records are read with a small
// parser that keeps every number's text.
//
// Hash chain only: content and order since genesis. Operator signatures and
// OpenTimestamps anchors are not checked here, and an intact chain says
// nothing about whether the recorded figures are economically right.

import { createHash } from "node:crypto";

export const GENESIS = "0".repeat(64);
const SHA256 = /^[0-9a-f]{64}$/;

export type JsonNode =
  | { t: "obj"; entries: [string, JsonNode][] }
  | { t: "arr"; items: JsonNode[] }
  | { t: "str"; v: string }
  | { t: "num"; raw: string }
  | { t: "lit"; v: "true" | "false" | "null" | "NaN" | "Infinity" | "-Infinity" };

class JsonText {
  private i = 0;

  constructor(private readonly s: string) {}

  parse(): JsonNode {
    this.ws();
    const node = this.value();
    this.ws();
    if (this.i !== this.s.length) throw new SyntaxError(`extra data at ${this.i}`);
    return node;
  }

  private ws(): void {
    while (this.i < this.s.length && " \t\n\r".includes(this.s[this.i]!)) this.i++;
  }

  private take(word: string): boolean {
    if (this.s.startsWith(word, this.i)) {
      this.i += word.length;
      return true;
    }
    return false;
  }

  private value(): JsonNode {
    const c = this.s[this.i];
    if (c === "{") return this.object();
    if (c === "[") return this.array();
    if (c === '"') return { t: "str", v: this.string() };
    for (const word of ["true", "false", "null", "NaN", "Infinity", "-Infinity"] as const) {
      if (this.take(word)) return { t: "lit", v: word };
    }
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(this.s.slice(this.i, this.i + 400));
    if (!m) throw new SyntaxError(`unexpected character at ${this.i}`);
    this.i += m[0].length;
    return { t: "num", raw: m[0] };
  }

  private object(): JsonNode {
    this.i++;
    const entries: [string, JsonNode][] = [];
    this.ws();
    if (this.take("}")) return { t: "obj", entries };
    for (;;) {
      this.ws();
      if (this.s[this.i] !== '"') throw new SyntaxError(`expected a key at ${this.i}`);
      const key = this.string();
      this.ws();
      if (!this.take(":")) throw new SyntaxError(`expected ":" at ${this.i}`);
      this.ws();
      entries.push([key, this.value()]);
      this.ws();
      if (this.take("}")) return { t: "obj", entries };
      if (!this.take(",")) throw new SyntaxError(`expected "," at ${this.i}`);
    }
  }

  private array(): JsonNode {
    this.i++;
    const items: JsonNode[] = [];
    this.ws();
    if (this.take("]")) return { t: "arr", items };
    for (;;) {
      this.ws();
      items.push(this.value());
      this.ws();
      if (this.take("]")) return { t: "arr", items };
      if (!this.take(",")) throw new SyntaxError(`expected "," at ${this.i}`);
    }
  }

  private string(): string {
    this.i++;
    let out = "";
    for (;;) {
      const c = this.s[this.i++];
      if (c === undefined) throw new SyntaxError("unterminated string");
      if (c === '"') return out;
      if (c.charCodeAt(0) < 0x20) throw new SyntaxError(`control character in string at ${this.i - 1}`);
      if (c !== "\\") {
        out += c;
        continue;
      }
      const e = this.s[this.i++];
      const simple: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
      if (e !== undefined && e in simple) {
        out += simple[e];
      } else if (e === "u" && /^[0-9a-fA-F]{4}$/.test(this.s.slice(this.i, this.i + 4))) {
        out += String.fromCharCode(parseInt(this.s.slice(this.i, this.i + 4), 16));
        this.i += 4;
      } else {
        throw new SyntaxError(`invalid escape at ${this.i - 1}`);
      }
    }
  }
}

export function parseJson(text: string): JsonNode {
  return new JsonText(text).parse();
}

/** A string as Python's json.dumps writes it with ensure_ascii (the default). */
export function pyString(s: string): string {
  let out = '"';
  for (let k = 0; k < s.length; k++) {
    const code = s.charCodeAt(k);
    const c = s[k]!;
    if (c === '"') out += '\\"';
    else if (c === "\\") out += "\\\\";
    else if (c === "\n") out += "\\n";
    else if (c === "\r") out += "\\r";
    else if (c === "\t") out += "\\t";
    else if (c === "\b") out += "\\b";
    else if (c === "\f") out += "\\f";
    else if (code >= 0x20 && code <= 0x7e) out += c;
    else out += "\\u" + code.toString(16).padStart(4, "0");
  }
  return out + '"';
}

/** A number as Python's json.dumps writes it after json.loads read `raw`. */
export function pyNumber(raw: string): string {
  if (!/[.eE]/.test(raw)) return raw === "-0" ? "0" : raw; // Python int: exact, any size
  const value = Number(raw);
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "Infinity";
  if (value === -Infinity) return "-Infinity";
  if (value === 0) return Object.is(value, -0) ? "-0.0" : "0.0";
  // repr(float): the shortest round-trip digits, fixed notation when the
  // decimal exponent is in [-4, 16), otherwise d.ddde+XX.
  const sign = value < 0 ? "-" : "";
  const [mantissa, exp] = Math.abs(value).toExponential().split("e") as [string, string];
  const digits = mantissa.replace(".", "");
  const e = Number(exp);
  if (e >= -4 && e < 16) {
    if (e < 0) return `${sign}0.${"0".repeat(-e - 1)}${digits}`;
    const whole = digits.length > e + 1 ? digits.slice(0, e + 1) : digits.padEnd(e + 1, "0");
    const frac = digits.length > e + 1 ? digits.slice(e + 1) : "0";
    return `${sign}${whole}.${frac}`;
  }
  const head = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
  return `${sign}${head}e${e < 0 ? "-" : "+"}${String(Math.abs(e)).padStart(2, "0")}`;
}

function codePointCompare(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let k = 0; k < Math.min(x.length, y.length); k++) {
    const d = x[k]!.codePointAt(0)! - y[k]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/** json.dumps(json.loads(text), sort_keys=True, separators=(",", ":")) */
export function pyCanonical(node: JsonNode): string {
  switch (node.t) {
    case "str":
      return pyString(node.v);
    case "num":
      return pyNumber(node.raw);
    case "lit":
      return node.v;
    case "arr":
      return `[${node.items.map(pyCanonical).join(",")}]`;
    case "obj": {
      const last = new Map<string, JsonNode>();
      for (const [key, value] of node.entries) last.set(key, value); // json.loads keeps the last duplicate
      const keys = [...last.keys()].sort(codePointCompare);
      return `{${keys.map((key) => `${pyString(key)}:${pyCanonical(last.get(key)!)}`).join(",")}}`;
    }
  }
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** The publisher's record_hash: SHA-256 over {day, payload, prev_hash}. */
export function recordHash(day: string, payload: JsonNode, prevHash: string): string {
  return sha256Hex(`{"day":${pyString(day)},"payload":${pyCanonical(payload)},"prev_hash":${pyString(prevHash)}}`);
}

export interface ChainReport {
  records: number;
  intact: boolean;
  first_bad_index: number;
  problem: string | null;
  first_day: string | null;
  last_day: string | null;
  head_hash: string | null;
}

// Python's str.strip(): its whitespace set, which differs from String.trim().
const PY_SPACE =
  /^[\t\n\v\f\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g;

function pyStrip(line: string): string {
  return line.replace(PY_SPACE, "");
}

function field(node: JsonNode, key: string): JsonNode | undefined {
  if (node.t !== "obj") return undefined;
  let found: JsonNode | undefined;
  for (const [k, v] of node.entries) if (k === key) found = v;
  return found;
}

/**
 * Walk the chain from genesis, as the publisher's verify_chain does: stop at
 * the first record that is malformed, repeats a day, does not link to its
 * predecessor or does not hash to its own `hash`.
 */
export function verifyLedgerText(text: string): ChainReport {
  const lines = text.split(/\r\n|\r|\n/).map(pyStrip).filter(Boolean);
  let prev = GENESIS;
  const days = new Set<string>();
  let firstDay: string | null = null;
  let lastDay: string | null = null;
  const broken = (index: number, problem: string): ChainReport => ({
    records: lines.length,
    intact: false,
    first_bad_index: index,
    problem,
    first_day: firstDay,
    last_day: lastDay,
    head_hash: null,
  });
  for (let index = 0; index < lines.length; index++) {
    let record: JsonNode;
    try {
      record = parseJson(lines[index]!);
    } catch {
      return broken(index, "not valid JSON");
    }
    const keys = record.t === "obj" ? new Set(record.entries.map(([k]) => k)) : new Set<string>();
    const day = field(record, "day");
    const payload = field(record, "payload");
    const prevHash = field(record, "prev_hash");
    const hash = field(record, "hash");
    if (
      keys.size !== 4 ||
      !day || day.t !== "str" || day.v === "" ||
      !payload || payload.t !== "obj" ||
      !prevHash || prevHash.t !== "str" || !SHA256.test(prevHash.v) ||
      !hash || hash.t !== "str" || !SHA256.test(hash.v)
    ) {
      return broken(index, "not a ledger record {day, payload, prev_hash, hash}");
    }
    if (days.has(day.v)) return broken(index, `day ${day.v} is committed twice`);
    if (prevHash.v !== prev) return broken(index, "prev_hash does not link to the record before it");
    if (hash.v !== recordHash(day.v, payload, prevHash.v)) return broken(index, "hash does not match the record's content");
    days.add(day.v);
    firstDay ??= day.v;
    lastDay = day.v;
    prev = hash.v;
  }
  return {
    records: lines.length,
    intact: true,
    first_bad_index: -1,
    problem: null,
    first_day: firstDay,
    last_day: lastDay,
    head_hash: lines.length ? prev : null,
  };
}

/** Decode the published bytes as UTF-8 (strictly, as the publisher reads them) and verify. */
export function verifyLedgerBytes(bytes: Uint8Array): ChainReport {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return {
      records: 0,
      intact: false,
      first_bad_index: 0,
      problem: "not UTF-8 text",
      first_day: null,
      last_day: null,
      head_hash: null,
    };
  }
  return verifyLedgerText(text);
}

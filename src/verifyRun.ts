// `liquilens verify`: check a published ledger's hash chain, locally or, with
// --sandbox and E2B_API_KEY, by re-reading the published URL in a fresh E2B
// sandbox. Both paths return the same run envelope.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fetchBytes } from "./api.js";
import {
  buildLedgerJob,
  envelope,
  hasKey,
  runInSandbox,
  type RunEnvelope,
  type SandboxFactory,
} from "./sandbox.js";
import { sha256Hex, verifyLedgerBytes } from "./verify.js";

export type VerifySource = { kind: "url"; url: string } | { kind: "file"; path: string };

/** An https:// URL, an http:// URL on this machine (a local backend), or a file path. */
export function parseSource(text: string): VerifySource {
  if (/^https?:\/\//i.test(text)) {
    const url = new URL(text);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (url.protocol === "http:" && !loopback)
      throw new Error("verify reads https:// URLs (http:// only on this machine)");
    if (url.username || url.password) throw new Error("verify does not send credentials in a URL");
    return { kind: "url", url: url.href };
  }
  return { kind: "file", path: text };
}

const VERIFIER = new URL("./verify.js", import.meta.url);

/** Verify in this process. No sandbox isolation; labelled local-node. */
export async function verifyLocally(source: VerifySource, version: string): Promise<RunEnvelope> {
  const started = new Date().toISOString();
  const bytes = source.kind === "url" ? await fetchBytes(source.url) : new Uint8Array(readFileSync(source.path));
  const receipt = {
    ...(source.kind === "url" ? { url: source.url } : { path: source.path }),
    sha256: sha256Hex(bytes),
    bytes: bytes.byteLength,
    retrieved_utc: new Date().toISOString(),
  };
  const verifierFile = fileURLToPath(VERIFIER);
  return envelope({
    code_sha256: sha256Hex(readFileSync(verifierFile)),
    code_ref: `liquilens ${version} dist/verify.js`,
    params: source.kind === "url" ? { url: source.url } : { path: source.path },
    hosts: source.kind === "url" ? [new URL(source.url).hostname] : [],
    executed_in: "local-node",
    sandbox_id: null,
    started_utc: started,
    result: { ...verifyLedgerBytes(bytes), source: receipt },
  });
}

export interface VerifyPlan {
  where: "e2b-sandbox" | "local-node";
  /** Said on stderr when --sandbox was asked for but the run stays local. */
  note: string | null;
}

/** --sandbox runs in E2B when E2B_API_KEY is set, and locally otherwise. */
export function planVerify(source: VerifySource, sandbox: boolean, env: NodeJS.ProcessEnv = process.env): VerifyPlan {
  if (!sandbox) return { where: "local-node", note: null };
  if (!hasKey(env))
    return { where: "local-node", note: "E2B_API_KEY is not set: verifying locally, without sandbox isolation" };
  if (source.kind !== "url" || !source.url.startsWith("https://"))
    throw new Error("--sandbox re-reads a published https:// URL; verify a local file without --sandbox");
  return { where: "e2b-sandbox", note: null };
}

export async function runVerify(
  source: VerifySource,
  plan: VerifyPlan,
  version: string,
  factory?: SandboxFactory,
): Promise<RunEnvelope> {
  if (plan.where === "local-node") return verifyLocally(source, version);
  if (source.kind !== "url") throw new Error("a sandbox run needs a URL");
  return runInSandbox(buildLedgerJob(source.url), factory);
}

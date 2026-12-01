import { readFile } from "node:fs/promises";
import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { type LendEvent, ledgerOfCursor } from "./lend-events.ts";

/**
 * The `writz-lend` event archive file (`writz-lend-events` v1, NDJSON), as the
 * relayer exports it: a header line naming the network, the contract and the
 * cursor the archive had read up to, then one event per line in RPC order.
 *
 * The file is untrusted. It is accepted only when it names this network and
 * this contract and is internally consistent, and every event is taken from
 * its `rawXdr` (topics and value as the chain returned them), never from the
 * decoded columns next to it. An event the file invents is caught where it is
 * used: a deposit without a position on writz-lend is a finding. An event the
 * file leaves out cannot be seen here.
 */

export const ARCHIVE_FORMAT = "writz-lend-events";
export const ARCHIVE_VERSION = 1;

export interface LendArchive {
  /** Where the archive stopped reading; RPC continues after it. */
  cursor: string;
  cursorLedger: number;
  /** Oldest first, with `ledgerClosedAt: null`: the file records no close times. */
  events: LendEvent[];
}

export class ArchiveRejected extends Error {
  constructor(message: string) {
    super(`event archive rejected: ${message}`);
    this.name = "ArchiveRejected";
  }
}

type Json = Record<string, unknown>;

function object(line: string, n: number): Json {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new ArchiveRejected(`line ${n} is not JSON`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ArchiveRejected(`line ${n} is not a JSON object`);
  return value as Json;
}

function str(o: Json, key: string, n: number): string {
  const v = o[key];
  if (typeof v !== "string" || v === "") throw new ArchiveRejected(`line ${n}: ${key} is missing or not a string`);
  return v;
}

function cursorLedger(value: string, what: string): number {
  try {
    return ledgerOfCursor(value);
  } catch {
    throw new ArchiveRejected(`${what} is not an RPC event cursor`);
  }
}

/** Topics and value from a `rawXdr` column: `{"topic":[base64 ScVal...],"value":base64 ScVal}`. */
function decodeRaw(raw: string, n: number): { topics: unknown[]; value: unknown } {
  try {
    const parsed = JSON.parse(raw) as { topic?: unknown; value?: unknown };
    if (!Array.isArray(parsed.topic) || parsed.topic.length === 0 || typeof parsed.value !== "string") throw new TypeError("bad shape");
    return {
      topics: parsed.topic.map((t: unknown) => {
        if (typeof t !== "string") throw new TypeError("topic is not base64");
        return scValToNative(xdr.ScVal.fromXDR(t, "base64"));
      }),
      value: scValToNative(xdr.ScVal.fromXDR(parsed.value, "base64")),
    };
  } catch {
    throw new ArchiveRejected(`line ${n}: rawXdr does not decode`);
  }
}

export function parseArchive(text: string, expected: { networkPassphrase: string; contractId: string }): LendArchive {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  if (lines.length === 0) throw new ArchiveRejected("the file is empty");
  const h = object(lines[0]!, 1);
  if (h.format !== ARCHIVE_FORMAT || h.version !== ARCHIVE_VERSION) throw new ArchiveRejected(`line 1 is not a ${ARCHIVE_FORMAT} v${ARCHIVE_VERSION} header`);
  if (h.networkPassphrase !== expected.networkPassphrase) throw new ArchiveRejected("the file is for another Stellar network");
  if (h.contractId !== expected.contractId) throw new ArchiveRejected("the file is for another writz-lend contract");
  const cursor = str(h, "cursor", 1);
  const lastLedger = cursorLedger(cursor, "the header cursor");

  const events: LendEvent[] = [];
  let previous = "";
  for (let i = 1; i < lines.length; i++) {
    const n = i + 1;
    const o = object(lines[i]!, n);
    const id = str(o, "id", n);
    const ledger = cursorLedger(id, `line ${n}: id`);
    if (id <= previous) throw new ArchiveRejected(`line ${n}: event ${id} is out of order or repeated`);
    if (id > cursor) throw new ArchiveRejected(`line ${n}: event ${id} is past the header cursor`);
    if (o.ledger !== ledger) throw new ArchiveRejected(`line ${n}: ledger does not match event ${id}`);
    previous = id;
    const { topics, value } = decodeRaw(str(o, "rawXdr", n), n);
    events.push({ id, ledger, ledgerClosedAt: null, txHash: str(o, "txHash", n), topics, value, inSuccessfulContractCall: true });
  }
  if (h.events !== events.length) throw new ArchiveRejected(`the header counts ${String(h.events)} events, the file has ${events.length}`);
  return { cursor, cursorLedger: lastLedger, events };
}

/**
 * Load the archive from a file path or an http(s) URL. Errors never name the
 * URL: it can carry a token.
 */
export function archiveLoader(
  location: string,
  expected: { networkPassphrase: string; contractId: string },
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): () => Promise<LendArchive> {
  return async () => {
    let text: string;
    if (/^https?:\/\//i.test(location)) {
      let res: Response;
      try {
        res = await fetchFn(location, { signal: AbortSignal.timeout(timeoutMs) });
      } catch (err) {
        throw new Error(`event archive: ${err instanceof Error ? err.name : "request failed"}`);
      }
      if (!res.ok) throw new Error(`event archive: HTTP ${res.status}`);
      text = await res.text();
    } else {
      try {
        text = await readFile(location, "utf8");
      } catch {
        throw new Error("event archive: the file cannot be read");
      }
    }
    return parseArchive(text, expected);
  };
}

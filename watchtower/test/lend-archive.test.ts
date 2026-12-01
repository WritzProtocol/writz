import { describe, expect, test } from "bun:test";
import { nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { archiveLoader, parseArchive } from "../src/stellar/lend-archive.ts";
import { endCursor, fakeFetch, LEND_ID, rpcCursor } from "./helpers.ts";

const PASSPHRASE = "Test SDF Network ; September 2015";
const TXID = Buffer.from("dda184cca498072be86d47f44dc86df60ab17b5a12b8af6c30f02c0ca73cb842", "hex");

function rawXdr(name: string, value: xdr.ScVal): string {
  return JSON.stringify({ topic: [nativeToScVal(name, { type: "symbol" }).toXDR("base64"), xdr.ScVal.scvBytes(TXID).toXDR("base64")], value: value.toXDR("base64") });
}

const depositValue = nativeToScVal({ btc_satoshis: 20_000n, timelock_height: 386_000 }, { type: { btc_satoshis: ["symbol", "u64"], timelock_height: ["symbol", "u32"] } });

function line(ledger: number, index: number, raw = rawXdr("deposit", depositValue)) {
  return { id: rpcCursor(ledger, index), ledger, txHash: "ff".repeat(32), name: "deposit", subject: TXID.toString("hex"), data: "{}", rawXdr: raw };
}

function file(lines: object[], header: Partial<Record<string, unknown>> = {}): string {
  const h = {
    format: "writz-lend-events",
    version: 1,
    networkPassphrase: PASSPHRASE,
    contractId: LEND_ID,
    firstLedger: 6008987,
    lastLedger: 6008998,
    events: lines.length,
    cursor: endCursor(6009000),
    ...header,
  };
  return [h, ...lines].map((o) => JSON.stringify(o)).join("\n") + "\n";
}

const expected = { networkPassphrase: PASSPHRASE, contractId: LEND_ID };

describe("parseArchive", () => {
  test("decodes each event from its rawXdr, with no close time, and reads the cursor's ledger", () => {
    const archive = parseArchive(file([line(6008987, 0), line(6008998, 1)]), expected);
    expect(archive.cursorLedger).toBe(6009000);
    expect(archive.events).toHaveLength(2);
    expect(archive.events[0]).toEqual({
      id: rpcCursor(6008987, 0),
      ledger: 6008987,
      ledgerClosedAt: null,
      txHash: "ff".repeat(32),
      topics: ["deposit", TXID],
      value: { btc_satoshis: 20_000n, timelock_height: 386_000 },
      inSuccessfulContractCall: true,
    });
  });

  test("the decoded columns are ignored: only rawXdr counts", () => {
    const edited = { ...line(6008987, 0), name: "borrow", data: '{"usdc_amount":"1"}' };
    expect(parseArchive(file([edited]), expected).events[0]?.topics[0]).toBe("deposit");
  });

  const rejects: [string, string, string][] = [
    ["an empty file", "", "the file is empty"],
    ["another format", file([], { format: "other" }), "is not a writz-lend-events v1 header"],
    ["another network", file([], { networkPassphrase: "Public Global Stellar Network ; September 2015" }), "another Stellar network"],
    ["another contract", file([], { contractId: "CCCQXNWQGLAAVGOB7YCZNWNHIC456LZXML55Z65OOXRTAZ5BIPNIZ3HB" }), "another writz-lend contract"],
    ["a bad cursor", file([], { cursor: "12" }), "the header cursor is not an RPC event cursor"],
    ["events out of order", file([line(6008998, 1), line(6008987, 0)]), "out of order or repeated"],
    ["an event past the cursor", file([line(6009001, 0)]), "past the header cursor"],
    ["a ledger that does not match its id", file([{ ...line(6008987, 0), ledger: 6008986 }]), "ledger does not match event"],
    ["a rawXdr that does not decode", file([line(6008987, 0, "{}")]), "rawXdr does not decode"],
    ["a wrong count", file([line(6008987, 0)], { events: 2 }), "the header counts 2 events, the file has 1"],
    ["a line that is not JSON", file([]) + "nope\n", "line 2 is not JSON"],
  ];
  for (const [what, text, message] of rejects) {
    test(`rejects ${what}`, () => {
      expect(() => parseArchive(text, expected)).toThrow(message);
    });
  }
});

describe("archiveLoader", () => {
  test("reads a file", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "archive-"));
    const p = path.join(dir, "lend-events.ndjson");
    writeFileSync(p, file([line(6008987, 0)]));
    expect((await archiveLoader(p, expected, 1_000)()).events).toHaveLength(1);
  });

  test("reads a URL and never names it in an error", async () => {
    const ok = fakeFetch(() => new Response(file([line(6008987, 0)])));
    expect((await archiveLoader("https://token@archive.example/export", expected, 1_000, ok.fetch)()).events).toHaveLength(1);
    const down = fakeFetch(() => new Response("no", { status: 503 }));
    const err = await archiveLoader("https://token@archive.example/export", expected, 1_000, down.fetch)().catch((e: Error) => e);
    expect((err as Error).message).toBe("event archive: HTTP 503");
    expect((err as Error).message).not.toContain("archive.example");
  });

  test("a missing file fails without naming its path", async () => {
    const err = await archiveLoader("/nonexistent/lend-events.ndjson", expected, 1_000)().catch((e: Error) => e);
    expect((err as Error).message).toBe("event archive: the file cannot be read");
  });
});

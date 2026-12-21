import { workFromBits } from "../bitcoin/work.ts";
import type { ChainCheckConfig } from "../config.ts";
import type { StateStore } from "../state.ts";
import { readBestTip, readCanonicalHash, readCheckpoint, readHeader, type SpvHeader } from "../stellar/spv.ts";
import type { CheckContext, Finding, PolledCheck } from "./types.ts";

const STARTED_MARKER = "W5.started";
const RESUME_MARKER = "W5.resume";
/** Headers this far below the tip are forgotten once checked clean: a walk never reaches them again. */
const KEEP_BELOW_TIP = 4032;

/**
 * W5: the work bitcoin-spv credits each header with.
 *
 * For every header the contract's best chain gains, the chainwork it adds
 * over its parent (`get_header`) must equal the work implied by the sources'
 * `bits` for that block, `2^256 / (target + 1)`. A difference is `critical`:
 * the contract chooses its best chain by that sum.
 *
 * New headers are found by walking back from the contract's tip through each
 * header's parent until a header already checked, or the checkpoint. A reorg
 * is walked the same way, down to the fork. At most `workHeadersPerPoll`
 * headers are walked per poll: a longer backlog (after an outage) is kept as
 * a place to resume from, and the check is inconclusive until it is done. On
 * the first run the walk stops at that budget, which is where checking
 * starts.
 *
 * A header the sources agree does not exist is not judged here: W3 reports a
 * canonical block the sources do not have. A header without a quorum is
 * walked again on the next poll. A wrong header stays a finding while it is
 * still the contract's canonical block at its height.
 */
export function workCheck(config: Pick<ChainCheckConfig, "workHeadersPerPoll">, store: StateStore): PolledCheck {
  return {
    id: "W5",
    severity: "critical",
    async run(ctx: CheckContext): Promise<Finding[]> {
      const spv = ctx.contracts.bitcoinSpv;
      const [checkpoint, tip] = await Promise.all([readCheckpoint(ctx.stellar, spv), readBestTip(ctx.stellar, spv)]);
      if (checkpoint === null || tip === null) {
        ctx.inconclusive("bitcoin-spv has no checkpoint or no best tip");
        return [];
      }
      const firstRun = store.marker(STARTED_MARKER) === null;
      const resume = JSON.parse(store.textMarker(RESUME_MARKER) ?? "[]") as string[];
      const headers = new Map<string, SpvHeader | null>();
      const read = async (hash: string) => {
        if (!headers.has(hash)) headers.set(hash, await readHeader(ctx.stellar, spv, hash));
        return headers.get(hash)!;
      };

      let budget = config.workHeadersPerPoll;
      const toCheck = new Set<string>();
      /** Where a walk ran out of budget, to resume from on the next poll. */
      const backlog: string[] = [];
      /** Headers without a quorum on their bits, walked again on the next poll. */
      const unknown: string[] = [];
      /** Walk down from `start` to a header already checked or the checkpoint, while the budget lasts. */
      const walk = async (start: string, fromTip: boolean) => {
        let hash = start;
        while (hash !== checkpoint.hash && !toCheck.has(hash) && store.checkedHeader(hash) === null) {
          if (budget === 0) {
            // On the first run checking starts here; later, the rest is resumed.
            if (!(firstRun && fromTip)) backlog.push(hash);
            return;
          }
          const h = await read(hash);
          if (h === null) {
            ctx.log.warn("W5: bitcoin-spv no longer holds a header on the walk", { hash });
            return;
          }
          toCheck.add(hash);
          budget--;
          hash = h.prevHash;
        }
      };
      await walk(tip.hash, true);
      for (const hash of resume) await walk(hash, false);

      for (const hash of toCheck) {
        const h = (await read(hash))!;
        const parent = await read(h.prevHash);
        if (parent === null) {
          ctx.log.warn("W5: bitcoin-spv no longer holds a header's parent", { hash, prev: h.prevHash });
          continue;
        }
        const q = await ctx.bitcoin.quorum(`bits of block ${hash}`, async (s) => (await s.header(hash))?.bits ?? null);
        if (!q.ok) {
          unknown.push(hash);
          continue;
        }
        if (q.value === null) {
          ctx.log.warn("W5: the sources agree a contract header does not exist; W3 reports it if it is canonical", { hash, height: h.height });
          store.setCheckedHeader({ hash, height: h.height, failure: null });
          continue;
        }
        const expected = workFromBits(q.value);
        const added = h.chainwork - parent.chainwork;
        const failure: Finding | null =
          added === expected
            ? null
            : {
                key: `work:${hash}`,
                summary: `bitcoin-spv credits block ${hash} at height ${h.height} with ${added} work where its bits ${q.value.toString(16)} give ${expected}`,
                values: { hash, height: h.height, contractBits: h.bits, sourceBits: q.value, chainworkAdded: added, expectedWork: expected },
                sources: q.agreeing,
              };
        store.setCheckedHeader({ hash, height: h.height, failure: failure === null ? null : JSON.stringify(failure, bigintReplacer) });
      }

      const resumeFrom = [...new Set([...backlog, ...unknown])];
      store.setTextMarker(RESUME_MARKER, resumeFrom.length > 0 ? JSON.stringify(resumeFrom) : null);
      if (firstRun) store.setMarker(STARTED_MARKER, ctx.now.getTime());
      store.pruneCheckedHeaders(tip.height - KEEP_BELOW_TIP);
      if (unknown.length > 0) ctx.inconclusive(`no quorum on the bits of ${unknown.length} header(s)`);
      if (backlog.length > 0) ctx.inconclusive(`more than ${config.workHeadersPerPoll} new headers: the rest are checked on the next polls`);
      ctx.log.info("W5 measured", { contractTipHeight: tip.height, checked: toCheck.size, backlog: backlog.length, unknown: unknown.length });

      const findings: Finding[] = [];
      for (const f of store.failedHeaders()) {
        const canonical = await readCanonicalHash(ctx.stellar, spv, f.height);
        if (canonical !== null && canonical !== f.hash) {
          // No longer the contract's chain: what it credited there no longer counts.
          store.setCheckedHeader({ ...f, failure: null });
          continue;
        }
        findings.push(JSON.parse(f.failure!) as Finding);
      }
      return findings;
    },
  };
}

function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

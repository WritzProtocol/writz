import type { ConfigCheckConfig, PlannedChange } from "../config.ts";
import { errorMessage } from "../log.ts";
import type { StateStore } from "../state.ts";
import { type ConfigEvent, decodeConfigEvent, type WatchedContract } from "../stellar/config-events.ts";
import { LEND_CONFIG_KEY } from "../stellar/lend.ts";
import type { LendEvent } from "../stellar/lend-events.ts";
import { SPV_CONFIG_KEY } from "../stellar/spv.ts";
import type { EventCheck, EventCheckContext, Finding } from "./types.ts";

const ENTRY_MARKER = "W8.config-entry:";

interface EntrySnapshot {
  hash: string;
  lastModified: number;
}

/**
 * W8: every configuration change of writz-lend and bitcoin-spv.
 *
 * - Each configuration event (`paused_set`, `oracle_set`, `entry_ttl_set`,
 *   `guardian_set`, `guardian_paused`, `max_total_borrowed_set`,
 *   `borrow_timelock_margin_set`, `max_tip_age_set`, `relayer_set`,
 *   `spv_contract_set`; `ttls_set`, `submitter_set`, `admin_set`) is a
 *   `page` naming the event, the caller, the transaction and the new values. One that matches a planned change
 *   (`WATCHTOWER_W8_PLANNED`) is `info` instead; a planned entry matches one
 *   event at most, so a second change with the same parameters pages.
 * - An event either contract emits that this check does not know, or a known
 *   one with another shape, is a `page`: an event is never dropped unread.
 * - Some privileged calls emit no event. Each poll hashes the persistent
 *   configuration entry of both contracts (its XDR, never decoded, so a new
 *   storage layout cannot raise a false alarm) and compares the hash with
 *   the last one seen. A change with no configuration event from that
 *   contract in the ledger that wrote it is a `page`. An entry written after
 *   the last ledger the events cover is judged on the next poll, once its
 *   events are read. The first poll records the hashes and says so (`info`).
 *
 * Every finding is a notice: a change is an event, alerted once. A change
 * that leaves no event and no configuration entry cannot be seen; on
 * bitcoin-spv that is only `set_checkpoint`, which runs once, at deployment.
 */
export function configChangeCheck(config: ConfigCheckConfig, store: StateStore): EventCheck {
  return {
    id: "W8",
    severity: "page",
    readsLendEvents: true,
    async run(ctx: EventCheckContext): Promise<Finding[]> {
      const watched: [WatchedContract, string, readonly LendEvent[]][] = [
        ["writz-lend", ctx.contracts.writzLend, ctx.lendEvents],
        ["bitcoin-spv", ctx.contracts.bitcoinSpv, ctx.spvEvents],
      ];
      const findings: Finding[] = [];
      for (const [contract, contractId, events] of watched) {
        for (const e of events) {
          if (!e.inSuccessfulContractCall) continue;
          let decoded: ConfigEvent | null;
          try {
            decoded = decodeConfigEvent(contract, e);
          } catch (err) {
            store.addConfigEventLedger(contractId, e.ledger);
            findings.push({
              key: `event:${e.id}`,
              severity: "page",
              notice: true,
              summary: `${contract} emitted an event this watchtower cannot read, in transaction ${e.txHash} (ledger ${e.ledger}): ${errorMessage(err)}`,
              values: { contract, event: typeof e.topics[0] === "string" ? e.topics[0] : null, txHash: e.txHash, ledger: e.ledger, error: errorMessage(err) },
              sources: [],
            });
            continue;
          }
          if (decoded === null) continue;
          store.addConfigEventLedger(contractId, e.ledger);
          findings.push(eventFinding(decoded, e, matchPlanned(config.planned, decoded, e, store)));
        }
      }

      for (const [contract, contractId] of watched) {
        const entry = await ctx.stellar.contractDataHash(contractId, contract === "writz-lend" ? LEND_CONFIG_KEY : SPV_CONFIG_KEY);
        if (entry === null) throw new Error(`${contract} has no configuration entry`);
        const marker = ENTRY_MARKER + contractId;
        const raw = store.textMarker(marker);
        const seen = raw === null ? null : (JSON.parse(raw) as EntrySnapshot);
        if (seen === null) {
          store.setTextMarker(marker, JSON.stringify(entry));
          findings.push({
            key: `config-entry-baseline:${contract}`,
            severity: "info",
            notice: true,
            summary: `Watching the ${contract} configuration entry from ledger ${entry.lastModified} (hash ${entry.hash})`,
            values: { contract, ledger: entry.lastModified, hash: entry.hash },
            sources: [],
          });
          continue;
        }
        if (entry.hash === seen.hash) continue;
        if (entry.lastModified > ctx.eventsToLedger) {
          ctx.log.info("W8: configuration entry written after the events read; judged on the next poll", { contract, ledger: entry.lastModified, eventsToLedger: ctx.eventsToLedger });
          continue;
        }
        if (!store.hasConfigEventLedger(contractId, entry.lastModified)) {
          findings.push({
            key: `config-entry:${contract}:${entry.hash}`,
            severity: "page",
            notice: true,
            summary: `${contract} configuration entry changed without an event, in ledger ${entry.lastModified} (hash ${seen.hash} to ${entry.hash})`,
            values: { contract, ledger: entry.lastModified, oldHash: seen.hash, newHash: entry.hash },
            sources: [],
          });
        }
        store.setTextMarker(marker, JSON.stringify(entry));
        store.pruneConfigEventLedgers(contractId, entry.lastModified);
      }
      return findings;
    },
  };
}

type PlanMatch = { planned: string; alreadyUsed: string[] } | { planned: null; alreadyUsed: string[] };

/** The planned change an event matches, recording the match; entries that match but were used by another event are listed. */
function matchPlanned(planned: readonly PlannedChange[], ev: ConfigEvent, e: LendEvent, store: StateStore): PlanMatch {
  const alreadyUsed: string[] = [];
  const closedAtMs = Date.parse(e.ledgerClosedAt);
  for (const p of planned) {
    const matches =
      "txHash" in p
        ? p.txHash === e.txHash
        : p.contract === ev.contract &&
          p.event === ev.name &&
          closedAtMs < p.expiresMs &&
          Object.entries(p.fields).every(([k, v]) => (k === "caller" ? ev.caller : ev.fields[k]) === v);
    if (!matches) continue;
    const used = store.plannedMatch(p.id);
    if (used === null || used === e.id) {
      store.setPlannedMatch(p.id, e.id);
      return { planned: p.id, alreadyUsed };
    }
    alreadyUsed.push(`${p.id} (used by event ${used})`);
  }
  return { planned: null, alreadyUsed };
}

function eventFinding(ev: ConfigEvent, e: LendEvent, plan: PlanMatch): Finding {
  const fields = Object.entries(ev.fields).map(([k, v]) => `${k} ${v ?? "unset"}`);
  const planText = plan.planned !== null ? `planned change ${plan.planned}` : `not planned${plan.alreadyUsed.length > 0 ? `; planned entries already used: ${plan.alreadyUsed.join(", ")}` : ""}`;
  return {
    key: `event:${e.id}`,
    severity: plan.planned !== null ? "info" : "page",
    notice: true,
    summary: `${ev.contract} ${ev.name} by ${ev.caller} in transaction ${e.txHash} (ledger ${e.ledger})${fields.length > 0 ? `: ${fields.join(", ")}` : ""}; ${planText}`,
    values: { contract: ev.contract, event: ev.name, caller: ev.caller, txHash: e.txHash, ledger: e.ledger, fields: ev.fields, planned: plan.planned },
    sources: [],
  };
}

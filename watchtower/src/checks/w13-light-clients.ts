import type { LightClientCheckConfig, LightClientPlan } from "../config.ts";
import { errorMessage } from "../log.ts";
import { type PoolIdentity, readPoolIdentity } from "../stellar/lend.ts";
import type { CheckContext, Finding, PolledCheck } from "./types.ts";

/**
 * W13: every unpaused writz-lend on one protocol key points at the same
 * bitcoin-spv.
 *
 * Each light client keeps its own registry of the Bitcoin outputs already
 * credited. Two unpaused pools that share a protocol key accept the same
 * deposit scripts, so if they use different light clients one output could
 * be credited in each. The contract migration runbook forbids that state;
 * this check watches for it.
 *
 * Every poll, it reads the configuration entry of `WATCHTOWER_WRITZ_LEND_ID`
 * and of each deployment in `WATCHTOWER_W13_WRITZ_LEND_IDS` (the entry has no
 * getter): `protocol_pubkey`, `paused` and `spv_contract`. Paused pools take
 * no deposits and are left out. A protocol key whose unpaused pools name
 * more than one light client is `critical`, naming every pool and its light
 * client, unless an unexpired `WATCHTOWER_W13_PLANNED` entry names exactly
 * those unpaused pools with exactly those light clients: then it is `info`,
 * a deliberate migration window. It is not a pause trigger: the state comes
 * from an admin action, and the guardian pauses only its own pool.
 *
 * A pool that cannot be read makes the run inconclusive; the pools that
 * were read are still compared.
 */
export function lightClientCheck(config: LightClientCheckConfig): PolledCheck {
  return {
    id: "W13",
    severity: "critical",
    async run(ctx: CheckContext): Promise<Finding[]> {
      const pools = new Map<string, PoolIdentity>();
      const reasons: string[] = [];
      for (const id of [ctx.contracts.writzLend, ...config.otherLendIds]) {
        try {
          pools.set(id, await readPoolIdentity(ctx.stellar, id));
        } catch (err) {
          reasons.push(`${id}: ${errorMessage(err)}`);
        }
      }
      if (reasons.length > 0) ctx.inconclusive(`writz-lend configuration not read: ${reasons.join("; ")}`);

      const byKey = new Map<string, Map<string, string>>();
      for (const [id, p] of pools) {
        if (p.paused) continue;
        const group = byKey.get(p.protocolKey) ?? new Map<string, string>();
        group.set(id, p.lightClient);
        byKey.set(p.protocolKey, group);
      }

      const findings: Finding[] = [];
      for (const [protocolKey, group] of byKey) {
        if (new Set(group.values()).size < 2) continue;
        const state = Object.fromEntries([...group].sort(([a], [b]) => a.localeCompare(b)));
        const plan = config.planned.find((p) => ctx.now.getTime() < p.expiresMs && matches(p, state));
        const listed = Object.entries(state)
          .map(([lend, spv]) => `${lend} on ${spv}`)
          .join(", ");
        findings.push({
          key: `protocol-key:${protocolKey}`,
          severity: plan === undefined ? "critical" : "info",
          summary:
            plan === undefined
              ? `Unpaused writz-lend pools sharing protocol key ${protocolKey} use different light clients, so one Bitcoin output could be credited in each: ${listed}`
              : `Planned migration ${plan.id}: unpaused writz-lend pools sharing protocol key ${protocolKey} use different light clients until ${new Date(plan.expiresMs).toISOString()}: ${listed}`,
          values: { protocolKey, pools: state, planned: plan?.id ?? null },
          sources: [],
        });
      }
      ctx.log.info("W13 measured", { pools: pools.size, unread: reasons.length, protocolKeys: byKey.size });
      return findings;
    },
  };
}

/** Whether a plan names exactly these unpaused pools, each with its light client. */
function matches(plan: LightClientPlan, state: Record<string, string>): boolean {
  const planned = Object.entries(plan.pools);
  return planned.length === Object.keys(state).length && planned.every(([lend, spv]) => state[lend] === spv);
}

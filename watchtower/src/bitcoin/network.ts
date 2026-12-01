import { BitcoinCoreSource } from "./core-rpc.ts";
import { type BitcoinSource, SourceUnavailable } from "./source.ts";

export type BitcoinNetwork = "mainnet" | "signet";

/**
 * Blocks every source of a network must report. Every signet shares the
 * genesis block, so on signet the block at height 1 also pins the default
 * signet rather than a custom one.
 */
export const NETWORK_FINGERPRINTS: Record<BitcoinNetwork, { height: number; hash: string }[]> = {
  mainnet: [{ height: 0, hash: "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f" }],
  signet: [
    { height: 0, hash: "00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6" },
    { height: 1, hash: "00000086d6b2636cb2a392d45edc4ec544a10024d30141c9adf4bfd9de533b53" },
  ],
};

/** The `chain` Bitcoin Core reports for each network. */
const CORE_CHAIN: Record<BitcoinNetwork, string> = { mainnet: "main", signet: "signet" };

export type NetworkProbe =
  | { status: "verified" }
  /** The source answered, and it is on another network. */
  | { status: "mismatch"; reason: string }
  /** The source could not be asked. It may be verified later. */
  | { status: "unreachable"; reason: string };

export async function probeNetwork(source: BitcoinSource, network: BitcoinNetwork): Promise<NetworkProbe> {
  try {
    if (source instanceof BitcoinCoreSource) {
      const chain = await source.chain();
      if (chain !== CORE_CHAIN[network]) return { status: "mismatch", reason: `reports chain "${chain}", expected "${CORE_CHAIN[network]}"` };
    }
    for (const { height, hash } of NETWORK_FINGERPRINTS[network]) {
      const got = await source.blockHashAt(height);
      if (got !== hash) return { status: "mismatch", reason: `block ${height} is ${got ?? "missing"}, expected ${hash} (${network})` };
    }
    return { status: "verified" };
  } catch (err) {
    return { status: "unreachable", reason: err instanceof SourceUnavailable ? err.message : `${source.label}: probe failed` };
  }
}

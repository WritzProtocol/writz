import { AliasGuard, type HostProbe, PROBE_TIMEOUT_MS } from "./aliases.ts";
import { QuorumReads } from "./bitcoin/reads.ts";
import type { Config } from "./config.ts";
import { checkIsolation } from "./isolation.ts";
import type { Logger } from "./log.ts";
import { buildSources } from "./sources.ts";
import { type LendProbe, probeContracts } from "./stellar/contracts.ts";
import type { HorizonReader } from "./stellar/horizon.ts";
import { readLendAdmin, readLendRoles } from "./stellar/lend.ts";
import type { StellarReader } from "./stellar/rpc.ts";

export class StartupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StartupError";
  }
}

export interface StartupDeps {
  stellar: StellarReader;
  lendProbe: LendProbe;
  horizon: HorizonReader;
  /** Resolves and reads the certificate of each source's host, for the alias check. */
  probe: HostProbe;
  log: Logger;
  fetch?: typeof fetch;
}

/**
 * Everything that must hold before the watchtower watches anything. The
 * checks that need no network run first, so a misconfiguration fails fast
 * and offline.
 *
 * 1. At least three sources, unique labels, no source sharing a host with a
 *    relayer source or with another watchtower source.
 * 2. Every source that answers is on the configured Bitcoin network; one that
 *    answers with another network stops the service. A source that cannot be
 *    reached stays unverified, never votes, and is verified once it answers.
 *    A majority of the sources must be verified to start.
 *    Before it may vote, a source that answers is compared by address and
 *    certificate with the relayer sources and the other sources: one that is
 *    the same service under another name stops the service. A host that cannot
 *    be compared is logged and retried on every poll.
 * 3. The Stellar RPC serves the configured network, and both contract IDs
 *    answer as the contracts they claim to be.
 * 4. Horizon serves the same network, and the relayer account exists on it.
 * 5. In pause mode only: the guardian key's account is writz-lend's guardian
 *    (`get_guardian`), is neither the relayer account nor the writz-lend
 *    admin, and exists on the network to pay fees. Read-only mode holds no
 *    key and skips this.
 * 6. With a write-off key only: its account is a dedicated one, neither the
 *    relayer account, nor writz-lend's guardian, admin, keeper or relayer,
 *    and it exists on the network to pay fees.
 */
export async function startup(config: Config, deps: StartupDeps): Promise<QuorumReads> {
  try {
    checkIsolation(config.sources, config.relayerSources);
  } catch (err) {
    throw new StartupError(err instanceof Error ? err.message : String(err));
  }

  const sources = buildSources(config.sources, config.requestTimeoutMs, deps.fetch);
  const aliases = new AliasGuard(config.sources, config.relayerSources, deps.probe, Math.min(config.requestTimeoutMs, PROBE_TIMEOUT_MS), deps.log);
  const reads = new QuorumReads(sources, config.network, config.requestTimeoutMs, deps.log, aliases);
  const problems = await reads.verifyNetworks();
  const mismatches = problems.filter((p) => p.kind === "network");
  if (mismatches.length > 0) {
    throw new StartupError(`sources disagree on the Bitcoin network: ${mismatches.map((m) => m.reason).join("; ")}`);
  }
  const sameService = problems.filter((p) => p.kind === "alias");
  if (sameService.length > 0) {
    throw new StartupError(`each source must be a different provider, and none a provider the relayers use: ${sameService.map((p) => p.reason).join("; ")}`);
  }
  const verified = reads.verifiedCount();
  if (verified * 2 <= sources.length) {
    throw new StartupError(`only ${verified} of ${sources.length} sources confirmed the ${config.network} network; a majority is required to start`);
  }

  try {
    await probeContracts(deps.stellar, { bitcoinSpv: config.bitcoinSpvId, writzLend: config.writzLendId }, config.stellarNetworkPassphrase, deps.lendProbe);
  } catch (err) {
    throw new StartupError(err instanceof Error ? err.message : String(err));
  }

  let horizonPassphrase: string;
  try {
    horizonPassphrase = await deps.horizon.networkPassphrase();
  } catch (err) {
    throw new StartupError(`WATCHTOWER_HORIZON_URL does not answer as Horizon: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (horizonPassphrase !== config.stellarNetworkPassphrase) {
    throw new StartupError(`WATCHTOWER_HORIZON_URL serves the network "${horizonPassphrase}", expected "${config.stellarNetworkPassphrase}"`);
  }
  if ((await deps.horizon.account(config.relayer.account)) === null) {
    throw new StartupError("WATCHTOWER_RELAYER_ACCOUNT does not exist on the configured Stellar network");
  }
  if (config.guardian.pauseMode) await verifyGuardian(config, config.guardian.signer.publicKey, deps);
  if (config.writeOff.enabled) await verifyWriteOff(config, config.writeOff.signer.publicKey, deps);
  return reads;
}

/** The write-off job refuses to start unless its key is an account that holds no other role. */
async function verifyWriteOff(config: Config, account: string, deps: StartupDeps): Promise<void> {
  if (account === config.relayer.account) {
    throw new StartupError("write-off job: the write-off key is the relayer account; the write-off job needs a dedicated account");
  }
  let guardian: unknown;
  let roles: { admin: string; keeper: string; relayer: string };
  try {
    guardian = await deps.stellar.simulateRead(config.writzLendId, "get_guardian");
    roles = await readLendRoles(deps.stellar, config.writzLendId);
  } catch (err) {
    throw new StartupError(`write-off job: could not read writz-lend's roles: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const [role, holder] of [
    ["guardian", guardian],
    ["admin", roles.admin],
    ["keeper", roles.keeper],
    ["relayer", roles.relayer],
  ] as const) {
    if (holder === account) throw new StartupError(`write-off job: the write-off key is the writz-lend ${role}; the write-off job needs a dedicated account`);
  }
  if ((await deps.horizon.account(account)) === null) {
    throw new StartupError(`write-off job: the write-off account ${account} does not exist on the configured Stellar network; fund it for fees`);
  }
}

/** Pause mode refuses to start unless the key it holds is the contract's guardian and nothing else. */
async function verifyGuardian(config: Config, account: string, deps: StartupDeps): Promise<void> {
  let onChain: unknown;
  try {
    onChain = await deps.stellar.simulateRead(config.writzLendId, "get_guardian");
  } catch (err) {
    throw new StartupError(`pause mode: could not read get_guardian from writz-lend: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (onChain === null || onChain === undefined) {
    throw new StartupError(`pause mode: writz-lend has no guardian; the admin must set it to ${account} with set_guardian first`);
  }
  if (onChain !== account) {
    throw new StartupError(`pause mode: the guardian key's account ${account} is not writz-lend's guardian (${String(onChain)})`);
  }
  if (account === config.relayer.account) {
    throw new StartupError("pause mode: the guardian key is the relayer account; the guardian must be a dedicated account");
  }
  let admin: string;
  try {
    admin = await readLendAdmin(deps.stellar, config.writzLendId);
  } catch (err) {
    throw new StartupError(`pause mode: could not read the writz-lend admin: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (account === admin) {
    throw new StartupError("pause mode: the guardian key is the writz-lend admin; the guardian must be a dedicated account");
  }
  if ((await deps.horizon.account(account)) === null) {
    throw new StartupError(`pause mode: the guardian account ${account} does not exist on the configured Stellar network; fund it for fees`);
  }
}

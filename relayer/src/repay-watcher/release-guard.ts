/**
 * Checks the repay watcher runs before it co-signs a release.
 *
 * Kept free of runtime imports (the `writz-lend` import is type-only) so the
 * jest suite can load it: see test/repay-watcher.test.ts on why nothing that
 * pulls in `@stellar/stellar-sdk` at module scope can be imported there.
 */
import type { Position } from "writz-lend";

/**
 * Throws unless the position is `Closed`. A `repay_full` event is only
 * emitted when `repay` closes a position, so the watcher co-signs a release
 * for a position the contract reports as closed and nothing else: an
 * `Active`, `Liquidated` or `Defaulted` position read back at handling time is refused.
 */
export function assertPositionClosed(position: Pick<Position, "status">, txidDisplay: string): void {
  const status = position.status.tag;
  if (status !== "Closed") {
    throw new Error(
      `position ${txidDisplay} is ${status}, not Closed - refusing to co-sign a release`,
    );
  }
}

/**
 * Throws unless `vout` is the output the position records and that output of
 * the Bitcoin transaction pays the position's script. The release spends
 * exactly the outpoint the `repay_full` event named, never one found by
 * searching the transaction.
 */
export function assertReleaseOutput(
  position: Pick<Position, "collateral_vout" | "p2wsh_script_pubkey">,
  vout: number,
  outputScriptHex: string,
  txidDisplay: string,
): void {
  if (position.collateral_vout !== vout) {
    throw new Error(
      `position ${txidDisplay}:${vout} records output ${position.collateral_vout} - refusing to co-sign a release`,
    );
  }
  if (outputScriptHex.toLowerCase() !== Buffer.from(position.p2wsh_script_pubkey).toString("hex")) {
    throw new Error(
      `output ${vout} of ${txidDisplay} does not pay the position's script - refusing to co-sign a release`,
    );
  }
}

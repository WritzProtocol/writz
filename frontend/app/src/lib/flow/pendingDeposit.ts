import { createJsonStore, type JsonStore } from "./storage";

/**
 * A deposit that has sent BTC but is not yet a usable position. Written the
 * moment `sendBtc` returns, keyed by Stellar address, so a reload or a closed
 * tab never orphans locked BTC.
 */
export type DepositStep = "sent" | "confirming" | "ready" | "submitted";

export interface PendingDeposit {
  /** Bitcoin txid, display (Esplora) byte order. */
  btcTxid: string;
  /** Satoshis paid to the lock address. A hint until `vout` is set, then read from the chain. */
  sats: string;
  /** Output index paying the lock address, read from the chain. */
  vout?: number;
  /** The P2WSH lock address. */
  p2wsh: string;
  btcPubkey: string;
  timelockHeight: number;
  stellarAddress: string;
  positionIndex: number;
  step: DepositStep;
  confirmations?: number;
  required?: number;
  stellarTxHash?: string;
  stellarSubmittedAt?: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * A pending deposit the user removed because it could never become a
 * position. Kept on the device: it holds what reclaiming the BTC after its
 * timelock needs, and no position on chain has it.
 */
export interface DismissedDeposit extends PendingDeposit {
  dismissedAt: number;
}

export function createPendingDepositStore(
  store: JsonStore<PendingDeposit> = createJsonStore("writz.pendingDeposit."),
  removed: JsonStore<DismissedDeposit[]> = createJsonStore("writz.dismissedDeposits."),
) {
  return {
    load: (owner: string) => store.read(owner),
    snapshot: (owner: string) => store.snapshot(owner),
    subscribe: store.subscribe,
    save(pd: PendingDeposit, now = Date.now()): PendingDeposit {
      const next = { ...pd, updatedAt: now };
      store.write(pd.stellarAddress, next);
      return next;
    },
    update(owner: string, patch: Partial<PendingDeposit>, now = Date.now()): PendingDeposit | null {
      const current = store.read(owner);
      if (!current) return null;
      const next = { ...current, ...patch, updatedAt: now };
      store.write(owner, next);
      return next;
    },
    clear: (owner: string) => store.write(owner, null),
    /**
     * Moves the pending deposit to the removed list, written before the
     * pending record is cleared so a failed write never loses its details.
     * The position index stays reserved: BTC was sent under it.
     */
    dismiss(owner: string, now = Date.now()): DismissedDeposit | null {
      const current = store.read(owner);
      if (!current) return null;
      const entry: DismissedDeposit = { ...current, dismissedAt: now };
      const kept = (removed.read(owner) ?? []).filter((d) => d.btcTxid !== current.btcTxid);
      removed.write(owner, [...kept, entry]);
      store.write(owner, null);
      return entry;
    },
    dismissed: (owner: string): readonly DismissedDeposit[] => removed.snapshot(owner) ?? NO_DISMISSED,
    subscribeDismissed: removed.subscribe,
  };
}

const NO_DISMISSED: readonly DismissedDeposit[] = [];

export const pendingDeposits = createPendingDepositStore();

/** Signed Soroban transactions expire after the SDK's 300 s timeout; one more minute covers ledger lag. */
export const STELLAR_TX_TTL_MS = 360_000;

/** What the chain says about a pending deposit, read on load. */
export interface DepositChainView {
  /** The depositor of `get_position(txid)` on `writz-lend`, or null when the txid was never deposited. */
  depositorForTxid: string | null;
  /** `getTransaction(stellarTxHash)`, read only when a hash is stored. */
  stellarTx: "SUCCESS" | "FAILED" | "NOT_FOUND" | null;
}

/**
 * `deposit()` found a position for this txid already. Carries who holds it,
 * since positions are keyed by txid and a second depositor paid by the same
 * Bitcoin transaction can't open one.
 */
export class PositionAlreadyExistsError extends Error {
  constructor(
    /** The position's depositor on `writz-lend`. */
    readonly depositor: string,
    /** The Stellar wallet that tried to deposit. */
    readonly wallet: string,
    /** The raw failure, kept for "Technical details". */
    message = "PositionAlreadyExists",
  ) {
    super(message);
    this.name = "PositionAlreadyExistsError";
  }
}

/**
 * True when the deposit can never become a position for this wallet: its
 * Bitcoin transaction already backs another wallet's position, and positions
 * are keyed by txid. The only way out is reclaiming the BTC after its lock date.
 */
export function cannotComplete(error: unknown): boolean {
  return error instanceof PositionAlreadyExistsError && error.depositor !== error.wallet;
}

export type ResumeAction =
  | { action: "locate_output" }
  | { action: "wait_confirmations" }
  | { action: "await_stellar"; hash: string }
  | { action: "finalize" }
  | { action: "conflict"; depositor: string };

/**
 * Where a pending deposit resumes, skipping every step the chain shows as
 * done. Never plans a second `deposit()` when the txid already has a
 * position on chain.
 */
export function planResume(
  pd: PendingDeposit,
  chain: DepositChainView,
  now: number,
): ResumeAction {
  const onChain = chain.depositorForTxid;
  if (onChain) {
    return onChain === pd.stellarAddress ? { action: "finalize" } : { action: "conflict", depositor: onChain };
  }

  if (pd.stellarTxHash && chain.stellarTx !== "FAILED") {
    const young = now - (pd.stellarSubmittedAt ?? pd.updatedAt) < STELLAR_TX_TTL_MS;
    // SUCCESS with no position yet is RPC read lag, not a missing deposit.
    if (chain.stellarTx === "SUCCESS" || young) {
      return { action: "await_stellar", hash: pd.stellarTxHash };
    }
  }

  if (pd.vout === undefined) return { action: "locate_output" };
  return { action: "wait_confirmations" };
}

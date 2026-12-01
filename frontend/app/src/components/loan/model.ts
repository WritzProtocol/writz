"use client";

import { useState } from "react";
import type { FlowState } from "@/lib/flow/engine";
import type { ActivityItem, LoanTab, Read } from "@/lib/loan/model";
import type { Position } from "@/lib/position/types";
import type { DerivedStatus } from "@/lib/status/types";
import type { ReceiveChoiceDraft } from "@/lib/receive/options";
import type { TimelineApi } from "@/lib/receive/timeline";

export type LoanAccess = "disconnected" | "finding" | "ready";

export interface LoanBitcoin {
  /** "Xverse" or "Signet test key". */
  walletName: string;
  /** The browser-held Signet test key signs, with no extension prompt. */
  embedded: boolean;
  address: string | null;
  pubkey: string | null;
  connecting: boolean;
  error: string | null;
  connect(): void;
  useOther(): void;
}

/** Everything the loan page renders and every action it can take, from the live wallets or a harness scenario. */
export interface LoanModel {
  n: number;
  access: LoanAccess;
  stellar: {
    walletName: string;
    connecting: boolean;
    connect(): void;
  };
  position: Position | null;
  /** A deposit for this loan number is still on its way. */
  depositInProgress: boolean;
  status: DerivedStatus;
  price: Read<bigint>;
  pool: Read<bigint>;
  trustline: Read<boolean>;
  walletUsdc: Read<bigint>;
  bitcoin: LoanBitcoin;
  releaseFeeSats: number | null;
  /** The most fee the app lets the release take (`releaseFeeCap` of the estimate). */
  releaseFeeCapSats: number | null;
  flow: FlowState;
  action: LoanTab | null;
  /** The amount the running or last borrow or repay was for. */
  lastAmount: bigint | null;
  trust: { busy: boolean; error: unknown; add(): void };
  /** A social sign-in on the guided loop: panels start from suggested amounts. */
  guided: boolean;
  /**
   * Buys the USDC a full repayment is missing (interest since the borrow)
   * with XLM through Soroswap. Null where no router is configured.
   */
  topUp: { busy: boolean; error: unknown; done: boolean; buy(stroops: bigint): void } | null;
  otherTx: boolean;
  catchingUp: boolean;
  activity: ActivityItem[];
  requestedPanel: LoanTab | null;
  now: number;
  /** The Stellar address that signs; null while disconnected. */
  owner: string | null;
  /** The loan's full-cycle timeline from the relayer; null builds it from this device. */
  timeline: TimelineApi | null;
  /** Harness only: the "Receive as" choice the borrow panel opens with. */
  receiveDraft?: ReceiveChoiceDraft;
  borrow(stroops: bigint): void;
  repay(stroops: bigint): void;
  release(): void;
  dismiss(): void;
  recheckPrice(): void;
  checkAgain(): void;
}

/**
 * A loan whose local record changed (after a borrow or repay) starts its
 * status read from scratch, and a single read can fail on a flaky RPC; keep
 * showing the last answer for the same loan meanwhile so the page doesn't
 * flash back to "Checking..." and drop the open action panel.
 */
export function useSteadyStatus(status: DerivedStatus, loanKey: string | null): DerivedStatus {
  const [last, setLast] = useState<{ key: string | null; status: DerivedStatus } | null>(null);
  const fresh = status.status.kind !== "checking";
  if (fresh && (last?.key !== loanKey || last.status !== status)) setLast({ key: loanKey, status });
  if (fresh) return status;
  return last && last.key === loanKey ? last.status : status;
}

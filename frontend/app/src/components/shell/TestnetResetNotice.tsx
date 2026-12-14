"use client";

import { useSyncExternalStore } from "react";
import { Notice } from "@/components/ui";
import { config } from "@/config";

const RESET_AT = Date.UTC(2026, 11, 16, 17, 0);
const PRE_RESET_WRITZ_LEND = "CBI4AGULYDCCNYHKAC5HBCIF7X3YEZCYFXLYVLQWUOKPLXWO7LJCKG4Q";

// Hides itself once the build points at contracts deployed after the reset.
export function testnetResetNoticeShown(target: string, writzLendId: string, now: number): boolean {
  return target === "testnet" && writzLendId === PRE_RESET_WRITZ_LEND && now >= RESET_AT;
}

const noSubscription = () => () => {};

export function TestnetResetNotice() {
  const shown = useSyncExternalStore(
    noSubscription,
    () => testnetResetNoticeShown(config.target, config.contracts.writzLend, Date.now()),
    () => false,
  );
  if (!shown) return null;
  return (
    <Notice tone="warning" label="Testnet reset" className="mb-6">
      Stellar testnet was reset on December 16, 2026, which cleared every contract on it. Loans, Lend and Earn are paused
      while Writz is upgraded, and come back on the new testnet contracts.
    </Notice>
  );
}

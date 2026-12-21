"use client";

import { useState } from "react";
import { config } from "@/config";
import { fetchTipHeight } from "@/lib/bitcoin/timelock";
import { getSupplyBalance } from "@/lib/contracts/writzLend";
import type { Read } from "@/lib/loan/model";
import type { MockWorld, Reading } from "@/lib/mock/types";
import { defaultStatusSource } from "@/lib/status/provider";
import { useRead } from "@/components/ui/hooks";

export interface HomeData {
  now: number;
  price: Read<bigint>;
  tipHeight: number | null;
  lend: Read<bigint> | null;
  retry(): void;
}

export function useLiveHomeData(address: string | null): HomeData {
  const [now] = useState(() => Date.now());
  const [nonce, setNonce] = useState(0);
  const price = useRead(`price:${nonce}`, () => defaultStatusSource().getOraclePrice());
  const tip = useRead(`tip:${nonce}`, () => fetchTipHeight(config.bitcoin.apiUrl));
  const lend = useRead(address ? `lend:${address}:${nonce}` : null, () => getSupplyBalance(address!));
  return {
    now,
    price,
    tipHeight: tip.kind === "ok" ? tip.value : null,
    lend: address ? lend : null,
    retry: () => setNonce((n) => n + 1),
  };
}

const read = <T,>(r: Reading<T> | undefined): Read<T> =>
  !r || r.state === "loading" ? { kind: "checking" } : r.state === "failed" ? { kind: "failed" } : { kind: "ok", value: r.value };

const noop = () => {};

export function mockHomeData(world: MockWorld, now: number): HomeData {
  const sw = world.wallets.stellar;
  return {
    now,
    price: world.chain.oraclePriceStroops === undefined ? { kind: "failed" } : { kind: "ok", value: world.chain.oraclePriceStroops },
    tipHeight: world.chain.btcTipHeight ?? null,
    lend: !sw ? null : world.lend ? read(world.lend.suppliedStroops) : { kind: "ok", value: 0n },
    retry: noop,
  };
}

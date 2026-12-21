/**
 * The BTC/USD price the borrow calculator shows: Reflector's external-prices
 * oracle on Stellar mainnet, the same Reflector feed `writz-lend` prices
 * collateral with. Read on the server by simulating `lastprice(Other("BTC"))`
 * and `decimals()` over Soroban RPC; nothing is signed or submitted.
 *
 * The landing has no chain SDK, so the two read-only transactions are fixed
 * envelopes (rebuilt with the SDK in btcPrice.test.ts) and the small part of
 * the result XDR needed here is decoded by hand. Any failure returns null and
 * the calculator falls back to its labelled example price.
 */

/** Reflector's external CEX and DEX prices oracle, Stellar mainnet. */
export const REFLECTOR_MAINNET = "CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN";

/** `lastprice(Other("BTC"))` on REFLECTOR_MAINNET, from the all-zero account, no time bounds. */
export const LASTPRICE_BTC_TX =
  "AAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGQAAAAAAAAAAQAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAGAAAAAAAAAABCpzC0iD9gFs02a0ZuE17xGC3el/hXm736vKyzV5K274AAAAJbGFzdHByaWNlAAAAAAAAAQAAABAAAAABAAAAAgAAAA8AAAAFT3RoZXIAAAAAAAAPAAAAA0JUQwAAAAAAAAAAAAAAAAA=";

/** `decimals()` on REFLECTOR_MAINNET, same source and preconditions. */
export const DECIMALS_TX =
  "AAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGQAAAAAAAAAAQAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAGAAAAAAAAAABCpzC0iD9gFs02a0ZuE17xGC3el/hXm736vKyzV5K274AAAAIZGVjaW1hbHMAAAAAAAAAAAAAAAAAAAAA";

/** Older prices are not shown, the same window `writz-lend` refuses them after. */
export const MAX_PRICE_AGE_SECS = 3_600;
/** How often the page re-reads the oracle. Reflector publishes every five minutes. */
export const PRICE_REVALIDATE_SECS = 300;
const TIMEOUT_MS = 4_000;

export type BtcPrice = { usd: number; timestamp: number };

// ScVal discriminants (Stellar-contract.x).
const SCV_VOID = 1;
const SCV_U32 = 3;
const SCV_U64 = 5;
const SCV_I128 = 10;
const SCV_SYMBOL = 15;
const SCV_MAP = 17;

class Reader {
  private at = 0;
  constructor(private readonly view: DataView) {}
  u32(): number {
    const v = this.view.getUint32(this.at);
    this.at += 4;
    return v;
  }
  u64(): bigint {
    const v = this.view.getBigUint64(this.at);
    this.at += 8;
    return v;
  }
  i64(): bigint {
    const v = this.view.getBigInt64(this.at);
    this.at += 8;
    return v;
  }
  symbol(): string {
    const len = this.u32();
    const bytes = new Uint8Array(this.view.buffer, this.view.byteOffset + this.at, len);
    this.at += len + ((4 - (len % 4)) % 4);
    return new TextDecoder().decode(bytes);
  }
}

function reader(b64: string): Reader {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new Reader(new DataView(bytes.buffer));
}

/** Pure: decodes the `u32` that `decimals()` returns. */
export function decodeU32(b64: string): number {
  const r = reader(b64);
  if (r.u32() !== SCV_U32) throw new Error("decimals: expected u32");
  return r.u32();
}

/** Pure: decodes the `Option<PriceData>` that `lastprice` returns, null when the oracle has no price. */
export function decodePriceData(b64: string): { price: bigint; timestamp: bigint } | null {
  const r = reader(b64);
  const kind = r.u32();
  if (kind === SCV_VOID) return null;
  if (kind !== SCV_MAP || r.u32() !== 1) throw new Error("lastprice: expected a map");
  let price: bigint | undefined;
  let timestamp: bigint | undefined;
  for (let n = r.u32(); n > 0; n--) {
    if (r.u32() !== SCV_SYMBOL) throw new Error("lastprice: expected a symbol key");
    const key = r.symbol();
    const type = r.u32();
    if (key === "price" && type === SCV_I128) {
      const hi = r.i64();
      price = (hi << 64n) | r.u64();
    } else if (key === "timestamp" && type === SCV_U64) {
      timestamp = r.u64();
    } else {
      throw new Error(`lastprice: unexpected field ${key}`);
    }
  }
  if (price === undefined || timestamp === undefined) throw new Error("lastprice: missing field");
  return { price, timestamp };
}

/** Pure: the oracle's raw price as whole US dollars per BTC, or null when it is missing, stale or not positive. */
export function toBtcPrice(
  raw: { price: bigint; timestamp: bigint } | null,
  decimals: number,
  nowSecs: number,
): BtcPrice | null {
  if (!raw || raw.price <= 0n) return null;
  const timestamp = Number(raw.timestamp);
  if (nowSecs - timestamp > MAX_PRICE_AGE_SECS) return null;
  const usd = Math.round(Number(raw.price / 10n ** BigInt(Math.max(decimals - 2, 0))) / 100);
  return usd > 0 ? { usd, timestamp } : null;
}

async function simulate(rpcUrl: string, transaction: string): Promise<string> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "simulateTransaction", params: { transaction } }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    next: { revalidate: PRICE_REVALIDATE_SECS },
  });
  if (!res.ok) throw new Error(`rpc ${res.status}`);
  const body = (await res.json()) as { result?: { error?: string; results?: { xdr?: string }[] } };
  const xdr = body.result?.results?.[0]?.xdr;
  if (body.result?.error || !xdr) throw new Error(body.result?.error ?? "rpc returned no result");
  return xdr;
}

/** Server only. The current BTC/USD oracle price, or null on any failure. */
export async function getBtcPrice(rpcUrl: string): Promise<BtcPrice | null> {
  try {
    const [last, decimals] = await Promise.all([simulate(rpcUrl, LASTPRICE_BTC_TX), simulate(rpcUrl, DECIMALS_TX)]);
    return toBtcPrice(decodePriceData(last), decodeU32(decimals), Math.floor(Date.now() / 1000));
  } catch {
    return null;
  }
}

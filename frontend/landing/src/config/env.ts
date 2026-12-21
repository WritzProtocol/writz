/**
 * Environment access for the landing site. The landing has a single
 * deployment, so every value has a default. Its only chain access is a
 * read-only oracle price over a public Stellar mainnet RPC.
 */

export function readUrl(name: string, raw: string | undefined, fallback: string): string {
  const value = raw || fallback;
  try {
    return new URL(value).toString().replace(/\/$/, "");
  } catch {
    throw new Error(`${name} is set but is not a valid URL: "${value}"`);
  }
}

export const env = {
  siteUrl: readUrl("NEXT_PUBLIC_SITE_URL", process.env.NEXT_PUBLIC_SITE_URL, "https://writz.xyz"),
  appUrl: readUrl("NEXT_PUBLIC_APP_URL", process.env.NEXT_PUBLIC_APP_URL, "https://testnet.writz.xyz"),
  /** Server only: the Soroban RPC the borrow calculator reads the BTC price through. */
  stellarMainnetRpcUrl: readUrl("STELLAR_MAINNET_RPC_URL", process.env.STELLAR_MAINNET_RPC_URL, "https://mainnet.sorobanrpc.com"),
  umamiWebsiteId: process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID ?? "",
} as const;

import { BitcoinCoreSource } from "./bitcoin/core-rpc.ts";
import { EsploraSource } from "./bitcoin/esplora.ts";
import type { BitcoinSource } from "./bitcoin/source.ts";
import type { SourceConfig } from "./config.ts";

export function buildSources(configs: readonly SourceConfig[], timeoutMs: number, fetchFn?: typeof fetch): BitcoinSource[] {
  return configs.map((c) =>
    c.kind === "esplora"
      ? new EsploraSource({ label: c.label, url: c.url, timeoutMs, fetch: fetchFn })
      : new BitcoinCoreSource({ label: c.label, url: c.url, timeoutMs, fetch: fetchFn }),
  );
}

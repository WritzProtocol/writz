import type { Metadata } from "next";
import { getPoolState } from "@/lib/contracts/writzLend";
import { LENDING_ENABLED } from "@/config";
import type { Read } from "@/lib/loan/model";
import { ProtocolView } from "@/components/protocol/ProtocolView";
import { mockProtocolData, type ProtocolData } from "@/components/protocol/model";
import { UI_MOCK, scenarioFromSearch } from "@/lib/mock/gate";

// The pool is read live, so this always renders per request.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Protocol | Writz",
  alternates: { canonical: "/protocol" },
};

const settle = <T,>(p: Promise<T>): Promise<Read<T>> =>
  p.then(
    (value): Read<T> => ({ kind: "ok", value }),
    (): Read<T> => ({ kind: "failed" }),
  );

async function readProtocol(): Promise<ProtocolData> {
  // A deploy without lending has no pool to read.
  const pool = LENDING_ENABLED ? await settle(getPoolState()) : ({ kind: "failed" } as const);
  return { pool, at: Date.now() };
}

function harnessProtocol(id: string | string[] | undefined): ProtocolData | null {
  const scenario = typeof id === "string" ? scenarioFromSearch(`?scenario=${encodeURIComponent(id)}`, UI_MOCK) : null;
  const now = Date.now();
  return scenario ? mockProtocolData(scenario.build(now), now) : null;
}

export default async function Protocol({ searchParams }: { searchParams: Promise<{ scenario?: string | string[] }> }) {
  const harness = UI_MOCK ? harnessProtocol((await searchParams).scenario) : null;
  return <ProtocolView data={harness ?? (await readProtocol())} />;
}

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MIN_CONFIRMATIONS } from "@/lib/mock/fixtures";
import { getScenario } from "@/lib/mock/scenarios";
import { mockStatusSource } from "@/lib/mock/source";
import { StatusProvider } from "@/lib/status/provider";
import { createStatusStore } from "@/lib/status/store";
import type { JourneyModel } from "./model";
import { BitcoinStep } from "./steps";
import { useMockJourney } from "./useMockJourney";

const world = getScenario("B15")!.build(1_800_000_000_000);

/** The Bitcoin step with a connected wallet that holds enough BTC, before there is a lock address. */
function Probe({ lockFailed }: { lockFailed: boolean }) {
  const m = useMockJourney(world);
  const waiting: JourneyModel = {
    ...m,
    bitcoin: { ...m.bitcoin, ready: false },
    review: { ...m.review, lockAddress: null, timelockHeight: null, lockFailed },
  };
  return <BitcoinStep m={waiting} />;
}

function text(lockFailed: boolean): string {
  const store = createStatusStore(mockStatusSource(world), { minConfirmations: MIN_CONFIRMATIONS });
  return renderToStaticMarkup(
    <StatusProvider store={store}>
      <Probe lockFailed={lockFailed} />
    </StatusProvider>,
  )
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");
}

describe("BitcoinStep without a lock address", () => {
  test("says why it cannot go on and offers a retry", () => {
    const t = text(true);
    expect(t).toContain("Couldn't build your lock address");
    expect(t).toContain("No BTC was sent.");
    expect(t).toContain("Try again");
    expect(t).toContain("Use a different wallet");
    expect(t).not.toContain("Continue");
  });

  test("shows no error while the block height is still being read", () => {
    expect(text(false)).not.toContain("Couldn't build your lock address");
  });
});

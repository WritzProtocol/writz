import { describe, expect, test } from "bun:test";
import { buildChecks } from "../src/checks/index.ts";
import { validateChecks } from "../src/checks/types.ts";
import { W1_EVERY_MS } from "../src/checks/w1-checkpoint.ts";
import { StateStore } from "../src/state.ts";
import { baseConfig, FakeHorizon } from "./helpers.ts";

describe("buildChecks", () => {
  test("registers the checks with their cadence: W1 hourly, W11 every 10 minutes, the others every poll, W8 to W10 and W14 on contract events", () => {
    const checks = buildChecks(baseConfig(), { horizon: new FakeHorizon(), store: new StateStore(":memory:") });
    expect(() => validateChecks(checks)).not.toThrow();
    expect(checks.map((c) => [c.id, c.everyMs, c.readsLendEvents ?? false])).toEqual([
      ["W1", W1_EVERY_MS, false],
      ["W2", undefined, false],
      ["W3", undefined, false],
      ["W4", undefined, false],
      ["W5", undefined, false],
      ["W6", undefined, false],
      ["W7", undefined, false],
      ["W8", undefined, true],
      ["W9", undefined, true],
      ["W10", undefined, true],
      ["W11", 600_000, false],
      ["W12", undefined, false],
      ["W13", undefined, false],
      ["W14", undefined, true],
    ]);
  });
});

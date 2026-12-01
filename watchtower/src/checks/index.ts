import type { Check } from "./types.ts";

/**
 * The checks the service runs, in order. Each check (W1 to W11) is its own
 * module under `src/checks/` and is added here by its own change.
 */
export const checks: readonly Check[] = [];

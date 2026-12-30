import type { Inspection, LadderInput, Shape } from "./ladder";

export interface RungResult {
  index: number;
  ms: number;
  error: string | null;
  inspection: Inspection | null;
}

export interface Run {
  id: number;
  method: "signPsbt" | "signMultipleTransactions";
  shape: Shape;
  /** False when the deposit output is made up. */
  funded: boolean;
  asked: number;
  totalMs: number;
  results: RungResult[];
  /** Counted by the person signing. */
  prompts: string;
  notes: string;
}

const yes = (v: boolean | null) => (v === null ? "-" : v ? "yes" : "no");
const cell = (s: string) => s.replace(/[\\|]/g, "\\$&").replace(/\s+/g, " ");

/** `input` is the real deposit, or null when there is none. Markdown of what was observed, to paste on issue #509. */
export function reportMarkdown(runs: Run[], address: string, input: LadderInput | null): string {
  const lines = [`Xverse account: \`${address}\``];
  if (input) lines.push(`Connected \`user_pubkey\`: \`${input.userPubkey}\``, `Deposit output: \`${input.txid}:${input.vout}\`, ${input.valueSats} sats, timelock ${input.timelockHeight}`);
  for (const run of runs) {
    const good = run.results.filter((r) => r.inspection?.ok).length;
    lines.push(
      "",
      `### Run ${run.id}: \`${run.method}\`, version ${run.shape.version}, ${run.shape.anchor ? "with" : "without"} P2A anchor, ${run.funded ? "real" : "made-up"} outpoint`,
      "",
      `${good} of ${run.asked} rungs signed and valid in ${(run.totalMs / 1000).toFixed(1)} s. Prompts seen: ${run.prompts || "not recorded"}.`,
    );
    if (run.notes) lines.push("", run.notes);
    lines.push(
      "",
      "| Rung | Seconds | Same tx | Sighash | Finalized | Low S | Verifies | Recovery ids | Recovered pubkey | 65-byte signature | Result |",
      "|---|---|---|---|---|---|---|---|---|---|---|",
    );
    for (const r of run.results) {
      const i = r.inspection;
      lines.push(
        `| ${r.index} | ${(r.ms / 1000).toFixed(1)} | ${i ? yes(i.sameTx) : "-"} | ${i?.sighashByte ?? "-"} | ${i ? yes(i.finalized) : "-"} | ${yes(i?.lowS ?? null)} | ${yes(i?.verifies ?? null)} | ${i?.recoveryIds.join(", ") || "-"} | ${i?.recoveredPubkey ?? "-"} | ${i?.sig65 ?? "-"} | ${cell(r.error ?? i?.problem ?? "ok")} |`,
      );
    }
  }
  return lines.join("\n");
}

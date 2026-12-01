import type { RelayerCheckConfig } from "../config.ts";
import { errorMessage } from "../log.ts";
import type { HorizonAccount, HorizonReader } from "../stellar/horizon.ts";
import { SubmitterHistory, type SubmitterTx } from "../stellar/submitter-history.ts";
import type { CheckContext, Finding, PolledCheck } from "./types.ts";

const DAY_MS = 86_400_000;

/**
 * GET the relayer's /health. Anything but HTTP 200 with `"status": "ok"`
 * within the timeout is a failed poll. The URL is never part of the error.
 */
export function relayerHealthProbe(url: string, timeoutMs: number, fetchFn: typeof fetch = fetch): () => Promise<void> {
  return async () => {
    let res: Response;
    try {
      res = await fetchFn(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new Error(`unreachable: ${errorMessage(err)}`);
    }
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json().catch(() => null)) as { status?: unknown } | null;
    if (body?.status !== "ok") throw new Error(`status is ${JSON.stringify(body?.status ?? null)}, not "ok"`);
  };
}

function median(values: bigint[]): bigint {
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2n;
}

const xlm = (stroops: bigint) => `${stroops / 10_000_000n}.${(stroops % 10_000_000n).toString().padStart(7, "0")}`;

export interface RelayerHealthDeps {
  horizon: HorizonReader;
  /** The relayer's /health poll, when configured. */
  healthProbe?: () => Promise<void>;
  networkPassphrase: string;
}

/**
 * W7: the header relayer, watched from outside it with public reads only, so
 * a relayer that is down cannot also be what reports it. Each rule pages:
 *
 * - `runway`: the account's spendable XLM (balance less its minimum reserve
 *   and selling liabilities) lasts less than `runwayDays` at its daily spend
 *   (fees it paid plus XLM it sent) over the last `spendWindowDays`, or over
 *   its whole history when that is shorter (a new account), at least a day.
 * - `submit-failures`: the last `failedSubmits` `submit_headers` calls on the
 *   watched bitcoin-spv all failed on chain.
 * - `fee`: the last `submit_headers` call was charged more than `feeMultiple`
 *   times the median of the window's calls. Per call, as specified: a call
 *   carries up to 16 headers, so `headerCount` is part of the finding.
 * - `health`: the relayer's /health failed `healthFailures` polls in a row.
 *
 * A Horizon read that fails is not a W7 finding: the run is inconclusive, and
 * after several runs the runner pages that the watchtower itself is blind.
 * So is a poll that could not read up to the newest transaction because a
 * third party flooded the account past the page bound.
 * Transactions refused before reaching a ledger never show on chain; W2 and
 * the /health poll cover a relayer that stops that way.
 */
export function relayerHealthCheck(config: RelayerCheckConfig, deps: RelayerHealthDeps, spvId: string): PolledCheck {
  const history = new SubmitterHistory(deps.horizon, config.account, spvId, deps.networkPassphrase, config.spendWindowDays * DAY_MS);
  let failedPolls = 0;
  let lastPollError: string | null = null;

  return {
    id: "W7",
    severity: "page",
    async run(ctx: CheckContext): Promise<Finding[]> {
      const now = ctx.now.getTime();
      const findings: Finding[] = [];

      if (deps.healthProbe) {
        try {
          await deps.healthProbe();
          failedPolls = 0;
          lastPollError = null;
        } catch (err) {
          failedPolls++;
          lastPollError = errorMessage(err);
        }
        if (failedPolls >= config.healthFailures) {
          findings.push({
            key: "health",
            summary: `Relayer /health failed ${failedPolls} polls in a row (last: ${lastPollError})`,
            values: { failedPollsAtLeast: config.healthFailures },
            sources: ["relayer-health"],
          });
        }
      }

      let account: HorizonAccount | null;
      let baseReserve: bigint;
      try {
        [account, baseReserve] = await Promise.all([deps.horizon.account(config.account), deps.horizon.baseReserveStroops()]);
        await history.refresh(now);
      } catch (err) {
        ctx.inconclusive(`Horizon: ${errorMessage(err)}`);
        return findings;
      }
      if (history.behind()) {
        // The newest transactions are still unread: the last call and the failures are not known yet.
        ctx.log.warn("W7 relayer history behind the page bound", { transactionsRead: history.transactions().length });
        ctx.inconclusive("more relayer account transactions than one poll reads: catching up");
        return findings;
      }
      if (account === null) {
        findings.push({ key: "account", summary: "The relayer account does not exist on Stellar", values: { account: config.account }, sources: ["horizon"] });
        return findings;
      }

      const txs = history.transactions();
      const minimumReserve = BigInt(2 + account.subentryCount + account.numSponsoring - account.numSponsored) * baseReserve;
      const spendable = account.balanceStroops - minimumReserve - account.sellingLiabilitiesStroops;
      const available = spendable > 0n ? spendable : 0n;
      const spent = txs.reduce((sum, t) => sum + t.feeStroops + t.nativeSentStroops, 0n);
      const coverage = history.coverage(now);
      // A new account is measured over at least a day; a read cut short by the
      // page bound only over what it covered, which can only overstate the spend.
      const coveredMs = coverage.truncated ? Math.max(1_000, coverage.ms) : Math.max(DAY_MS, coverage.ms);
      if (coverage.truncated) ctx.log.warn("W7 spend measured over the transactions read, short of the window", { coveredMs, transactionsRead: history.transactions().length });
      const runwayDays = spent === 0n ? null : Number((available * BigInt(coveredMs)) / (spent * BigInt(DAY_MS)));
      const dailySpend = (spent * BigInt(DAY_MS)) / BigInt(coveredMs);

      const submits = txs.filter((t): t is SubmitterTx & { submitHeaders: { headerCount: number } } => t.submitHeaders !== null);
      let consecutiveFailed = 0;
      for (let i = submits.length - 1; i >= 0 && !submits[i]!.successful; i--) consecutiveFailed++;
      const latest = submits.at(-1);
      const feeMedian = submits.length > 0 ? median(submits.map((t) => t.feeChargedStroops)) : null;

      ctx.log.info("W7 measured", {
        balanceXlm: xlm(account.balanceStroops),
        availableXlm: xlm(available),
        spentXlm: xlm(spent),
        coveredDays: Math.round((coveredMs / DAY_MS) * 100) / 100,
        coverageTruncated: coverage.truncated,
        dailySpendXlm: xlm(dailySpend),
        runwayDays,
        transactions: txs.length,
        submitHeadersCalls: submits.length,
        consecutiveFailedSubmits: consecutiveFailed,
        latestSubmit: latest ? { tx: latest.hash, feeXlm: xlm(latest.feeChargedStroops), headerCount: latest.submitHeaders.headerCount, successful: latest.successful } : null,
        feeMedianXlm: feeMedian === null ? null : xlm(feeMedian),
        healthFailedPolls: deps.healthProbe ? failedPolls : null,
      });

      // Exact in integers: available / (spent / covered) < runwayDays days.
      if (spent > 0n && available * BigInt(coveredMs) < BigInt(config.runwayDays) * spent * BigInt(DAY_MS)) {
        findings.push({
          key: "runway",
          summary: `Relayer has ${xlm(available)} XLM to spend, ${runwayDays} day(s) at ${xlm(dailySpend)} XLM a day, under ${config.runwayDays} days`,
          values: { runwayDays, runwayDaysMin: config.runwayDays },
          sources: ["horizon"],
        });
      }
      if (consecutiveFailed >= config.failedSubmits) {
        findings.push({
          key: "submit-failures",
          summary: `The relayer's last ${consecutiveFailed} submit_headers transactions failed`,
          values: { consecutiveFailed, latestTx: latest!.hash },
          sources: ["horizon"],
        });
      }
      if (latest && feeMedian !== null && latest.feeChargedStroops > BigInt(config.feeMultiple) * feeMedian) {
        findings.push({
          key: "fee",
          summary: `submit_headers ${latest.hash} was charged ${xlm(latest.feeChargedStroops)} XLM, over ${config.feeMultiple} times the ${config.spendWindowDays}-day median of ${xlm(feeMedian)} XLM`,
          values: { tx: latest.hash, feeStroops: latest.feeChargedStroops, medianStroops: feeMedian, headerCount: latest.submitHeaders.headerCount },
          sources: ["horizon"],
        });
      }
      return findings;
    },
  };
}

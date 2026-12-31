"use client";

import Link from "next/link";
import { useEffect, useId, useState, type ReactNode } from "react";
import { BTC_NETWORK_LABEL, config } from "@/config";
import { btcTxUrl, stellarTxUrl } from "@/lib/explorer";
import { hashOf, isInFlight, type FlowState } from "@/lib/flow/engine";
import { formatBtc, formatUsd, formatUsdc, shortAddress } from "@/lib/borrow/journey";
import { isReleaseNotCosigned, releaseAddressOf, releaseBlocker } from "@/lib/flows/release";
import { AT_RISK_BP, BORROW_LIMIT_BP, LIQUIDATION_BP } from "@/lib/status/derive";
import { LIQUIDATION_DOCS_URL } from "@/lib/links";
import {
  RELEASE_STEPS,
  cosignWaitText,
  afterState,
  liquidationPriceFor,
  parseUsdcAmount,
  readValue,
  releaseStepOf,
  toExactFieldValue,
  toFieldValue,
  type ActivityItem,
  type Available,
  type Health,
} from "@/lib/loan/model";
import type { Position } from "@/lib/position/types";
import type { PositionStatus } from "@/lib/status/types";
import type { ErrorFlow } from "@/lib/errors";
import { networkName } from "@/lib/wallet/precheck";
import { POLLAR_WALLET_NAME } from "@/lib/wallet/signingReview";
import { SigningCheckSlot } from "@/components/wallet/SigningCheck";
import { useElapsed } from "@/components/ui/hooks";
import { Enter } from "@/components/ui/entrance";
import { ErrorBox, ExternalLink, Notice, SlideToConfirm, Spinner, type Tone } from "@/components/ui";
import type { LoanModel } from "./model";
import type { ReceiveIntent } from "@/lib/receive/intent";
import { ReceiveStep, type ReceivedLeg } from "./ReceiveStep";
import { ReceiveChooser } from "./ReceiveChooser";
import { intentFor, type ReceiveChoiceDraft } from "@/lib/receive/options";
import { repayShortfallStroops, suggestBorrowStroops } from "@/lib/onboarding/defaults";
import * as ui from "@/components/ui/styles";
import * as ln from "./styles";

const RECEIVE_USDC: ReceiveIntent = { kind: "usdc" };

const STELLAR = networkName(config.networkPassphrase);

export const HEALTH_LABEL: Record<Health, string> = {
  none: "No debt",
  healthy: "Healthy",
  below_limit: "Below borrow limit",
  at_risk: "Close to liquidation",
  liquidatable: "Can be liquidated now",
};

const HEALTH_TONE: Record<Health, Tone> = {
  none: "neutral",
  healthy: "positive",
  below_limit: "info",
  at_risk: "warning",
  liquidatable: "danger",
};

export const pct = (bp: bigint) => `${Math.floor(Number(bp) / 100)}%`;

// ── Header ───────────────────────────────────────────────────────────────

export function badgeOf(status: PositionStatus): { label: string; tone: Tone } {
  switch (status.kind) {
    case "checking":
      return { label: "Checking...", tone: "neutral" };
    case "active":
      return { label: HEALTH_LABEL[status.band], tone: HEALTH_TONE[status.band] };
    case "at_risk":
      return { label: "Close to liquidation", tone: "warning" };
    case "liquidatable":
      return { label: "Can be liquidated now", tone: "danger" };
    case "repaid_locked":
      return status.neverBorrowed ? { label: "Open, no debt", tone: "neutral" } : { label: "BTC still locked", tone: "info" };
    case "releasing":
      return { label: "Releasing", tone: "info" };
    case "released":
      return { label: "BTC released", tone: "positive" };
    case "liquidating":
      return { label: "Being liquidated", tone: "danger" };
    case "liquidated":
      return { label: "Liquidated", tone: "danger" };
    case "defaulted":
      return { label: "Written off", tone: "danger" };
    default:
      return { label: "Registering on Stellar", tone: "info" };
  }
}

export function StatusBadge({ status }: { status: PositionStatus }) {
  const { label, tone } = badgeOf(status);
  return (
    <span className={ui.badge(tone)} data-tone={tone}>
      <i aria-hidden="true" />
      <span className="sr-only">Status: </span>
      {label}
    </span>
  );
}

// ── Risk ─────────────────────────────────────────────────────────────────

const MIN = 100;
const MAX = 250;
const at = (p: number) => Math.max(0, Math.min(100, ((p - MIN) / (MAX - MIN)) * 100));
const pos = (p: number) => `${at(p)}%`;
const LIQ = Number(LIQUIDATION_BP) / 100;
const RISK = Number(AT_RISK_BP) / 100;
const LIMIT = Number(BORROW_LIMIT_BP) / 100;
const LIQ_AT = pos(LIQ);
const RISK_AT = pos(RISK);
const LIMIT_AT = pos(LIMIT);
const ZONES = [
  { zone: "danger", label: "Liquidation", from: 0, to: at(LIQ) },
  { zone: "warning", label: "Close to liquidation", from: at(LIQ), to: at(RISK) },
  { zone: "info", label: "Below borrow limit", from: at(RISK), to: at(LIMIT) },
  { zone: "positive", label: "Healthy", from: at(LIMIT), to: 100 },
] as const;

// Bands sit on the same coordinates as the track's ticks, leaving the 2px
// gap centred on each boundary, so the two rows cut in the same places.
const bandStyle = (from: number, to: number) => ({
  left: from === 0 ? "0" : `calc(${from}% + 1px)`,
  right: to === 100 ? "0" : `calc(${100 - to}% + 1px)`,
});

/** A ratio that stands for "nothing owed" on the meter, past its right end. */
export const NO_DEBT_BP = BigInt(MAX * 100);

function meterText(p: number | null, health: Health | null): string {
  if (health === null) return "Collateral ratio checking.";
  if (health === "none") return "No debt, nothing can be liquidated.";
  return `Collateral ratio ${Math.floor(p!)}%, ${HEALTH_LABEL[health].toLowerCase()}. Liquidation at ${LIQ}%. Close to liquidation from ${LIQ}% to ${RISK}%. Borrowing stops below ${LIMIT}%.`;
}

/**
 * Bullet meter on a 100% to 250% scale: fill to the ratio, fine ticks at the
 * liquidation, at-risk and borrow-limit lines with the four status zones
 * under the track, the
 * gold marker at the ratio and, while an amount is typed, an outlined marker
 * at the ratio it would leave.
 */
export function HealthMeter({
  ratioBp,
  health,
  preview = null,
  className,
}: {
  ratioBp: bigint | null;
  health: Health | null;
  preview?: bigint | null;
  className?: string;
}) {
  const p = health === null ? null : health === "none" || ratioBp === null ? MAX : Number(ratioBp) / 100;
  const text = meterText(p, health);
  const known = p !== null;
  const style = { ["--at" as string]: known ? pos(p) : "0%" };
  return (
    <div
      className={ui.cx(ln.meter(health ? HEALTH_TONE[health] : "neutral"), className)}
      data-tone={health ? HEALTH_TONE[health] : "neutral"}
      data-state={known ? "known" : "checking"}
    >
      <div
        className={ln.meterScale}
        style={style}
        role="meter"
        aria-label="Collateral ratio"
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        aria-valuenow={known ? Math.min(MAX, Math.floor(p)) : undefined}
        aria-valuetext={text}
      >
        <div className={ln.meterTrack}>
          {known ? <span className={ln.meterFill} /> : null}
          <span className={ln.meterTick} style={{ left: LIQ_AT }} />
          <span className={ln.meterTick} style={{ left: RISK_AT }} />
          <span className={ln.meterTick} style={{ left: LIMIT_AT }} />
        </div>
        <div className={ln.meterBands} aria-hidden="true">
          {ZONES.map((z) => (
            <span key={z.zone} className={ln.meterZone(z.zone, known)} data-zone={z.zone} style={bandStyle(z.from, z.to)} />
          ))}
        </div>
        {known ? <span className={ln.meterMarker} aria-hidden="true" /> : null}
        {known && preview !== null ? (
          <span className={ln.meterPreview} aria-hidden="true" style={{ left: pos(Number(preview) / 100) }}>
            <svg viewBox="0 0 16 28" aria-hidden="true">
              <polygon points="8.78,1 15,1 7.22,27 1.33,27" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="miter" />
            </svg>
          </span>
        ) : null}
        <div className={ln.meterTicks} aria-hidden="true">
          <span style={{ left: LIQ_AT }}>{LIQ}%</span>
          <span style={{ left: LIMIT_AT }}>{LIMIT}%</span>
        </div>
      </div>
      <ul className={ln.meterLegend} aria-hidden="true">
        {ZONES.map((z) => (
          <li key={z.zone}>
            <i className={ln.legendKey(z.zone)} data-zone={z.zone} />
            {z.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The ratio in large figures with its status in words beside it. */
export function HealthText({ ratioBp, health, compact = false }: { ratioBp: bigint | null; health: Health | null; compact?: boolean }) {
  if (health === null)
    return (
      <p className={ln.ratio("neutral", compact)} data-tone="neutral">
        <b>Checking...</b>
      </p>
    );
  if (health === "none" || ratioBp === null)
    return (
      <p className={ln.ratio("neutral", compact)} data-tone="neutral">
        <b>No debt</b>
      </p>
    );
  return (
    <p className={ln.ratio(HEALTH_TONE[health], compact)} data-tone={HEALTH_TONE[health]}>
      <b className="mono">{pct(ratioBp)}</b>
      <span>
        <i aria-hidden="true" />
        {HEALTH_LABEL[health]}
      </span>
    </p>
  );
}

// ── Way out ──────────────────────────────────────────────────────────────

function BlockRef({ height }: { height: number | null }) {
  return height === null ? <>its timelock block</> : <>block <span className="mono">{height.toLocaleString("en-US")}</span></>;
}

export function WayOut({
  n,
  height,
  date,
  reclaimable,
  progress,
  opened,
}: {
  n: number;
  height: number | null;
  date: string | null;
  reclaimable: boolean;
  progress: number | null;
  opened: string;
}) {
  return (
    <Enter as="section" name="wayout" kind="open" className={ui.cx("cut-sm", ln.out)} aria-labelledby="way-out">
      <h2 id="way-out" className={ln.h2}>
        Your way out
      </h2>
      <p className={ln.outText}>
        {reclaimable ? (
          <>
            Bitcoin passed <BlockRef height={height} />, so you can reclaim this BTC with your
            Bitcoin key alone, without Writz.{" "}
          </>
        ) : (
          <>
            If Writz stops, you can reclaim this BTC with your Bitcoin key alone after <BlockRef height={height} />
            {date ? `, about ${date}` : ""}.{" "}
          </>
        )}
        <Link href={`/help/reclaim?loan=${n}`} className={ui.btn("text", "md", { inline: true })}>
          How to reclaim
        </Link>
      </p>
      {progress !== null ? (
        <>
          <div className={ln.outTrack} aria-hidden="true" style={{ ["--at" as string]: `${Math.max(2, Math.min(100, progress * 100))}%` }}>
            <b />
            <span />
          </div>
          <div className={ln.outEnds} aria-hidden="true">
            <span>Opened {opened}</span>
            {height !== null ? (
              <span>
                Block <span className="mono">{height.toLocaleString("en-US")}</span>
              </span>
            ) : null}
          </div>
        </>
      ) : null}
    </Enter>
  );
}

// ── Transaction status ───────────────────────────────────────────────────

function TxLinkInline({ hash, chain = "stellar", inNote = false }: { hash: string; chain?: "stellar" | "bitcoin"; inNote?: boolean }) {
  return (
    <ExternalLink href={chain === "stellar" ? stellarTxUrl(hash) : btcTxUrl(hash)} className={inNote ? ui.noteMonoLink : ui.monoLink}>
      {shortAddress(hash, 6, 4)}
    </ExternalLink>
  );
}

function Status({ children }: { children: ReactNode }) {
  return (
    <div className={ui.status}>
      <Spinner />
      <span>{children}</span>
    </div>
  );
}

/** A Stellar transaction from this panel while it runs. Results are shown by `TxResult`. */
export function TxRunning({ flow, walletName }: { flow: FlowState; walletName: string }) {
  const slow = useElapsed(flow.phase === "awaiting_signature", 10_000);
  const hash = hashOf(flow);
  switch (flow.phase) {
    case "awaiting_signature":
      return (
        <SigningCheckSlot>
          {walletName === POLLAR_WALLET_NAME ? (
            <Status>Checking and signing with {walletName}.</Status>
          ) : (
            <div className={ui.stack} style={{ gap: 8 }}>
              <Status>
                Confirm in {walletName}. Fee about 0.01 XLM.
              </Status>
              {slow && <p className={ui.hint}>Didn&apos;t see it? Open {walletName} from your browser toolbar.</p>}
            </div>
          )}
        </SigningCheckSlot>
      );
    case "submitted":
      return (
        <Status>
          Sent. Waiting for {STELLAR}. {hash && <TxLinkInline hash={hash} />}
        </Status>
      );
    case "post_processing":
      return <Status>Confirmed on {STELLAR}. Updating Writz...</Status>;
    default:
      return <Status>Preparing...</Status>;
  }
}

/** The outcome of the panel's last Stellar transaction. */
export function TxResult({
  flow,
  success,
  walletName,
  context,
  onDismiss,
  onCheckAgain,
}: {
  flow: FlowState;
  success: ReactNode;
  walletName: string;
  context: ErrorFlow;
  onDismiss: () => void;
  onCheckAgain: () => void;
}) {
  const hash = hashOf(flow);
  switch (flow.phase) {
    case "settled":
      return (
        <Notice tone="positive" label="Done" className="animate-wz-enter">
          <p>
            {success} {hash && <TxLinkInline hash={hash} inNote />}
          </p>
        </Notice>
      );
    case "signature_cancelled":
      return (
        <Notice tone="neutral">
          <p>You declined in {flow.walletName ?? walletName}. Nothing was sent.</p>
        </Notice>
      );
    case "timed_out":
      return (
        <Notice
          tone="warning"
          label="Not confirmed yet"
          actions={
            <button type="button" className={ui.btn("line", "sm")} onClick={onCheckAgain}>
              Check again
            </button>
          }
        >
          <p>
            Your transaction was sent but isn&apos;t confirmed yet. It may still go through. Don&apos;t send it again.{" "}
            <TxLinkInline hash={flow.hash} inNote />
          </p>
        </Notice>
      );
    case "failed":
      return (
        <ErrorBox
          error={flow.error}
          context={{ flow: context }}
          hash={hash}
          actions={
            <button type="button" className={ui.btn("line", "sm")} onClick={onDismiss}>
              Try again
            </button>
          }
        />
      );
    default:
      return null;
  }
}

// ── Amount field ─────────────────────────────────────────────────────────

const FIELD = {
  plain: "",
  loan: "max-md:[&_input]:text-[20px] max-[761px]:[&_input]:text-[20px]",
  funds: "[&_input]:h-[60px] max-md:[&_input]:text-[22px] max-[761px]:[&_input]:text-[22px]",
};

export function AmountField({
  id,
  label,
  value,
  onChange,
  maxLabel,
  onMax,
  error,
  hint,
  disabled,
  unit = "USDC",
  variant,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  maxLabel: string;
  onMax: () => void;
  error: string | null;
  hint: ReactNode;
  disabled?: boolean;
  unit?: string;
  /** The panel it sits in: the loan's action panel drops the figure to 20px on phones; Lend uses a taller input and a larger hint. */
  variant?: "loan" | "funds";
}) {
  return (
    <div className={ui.stack} style={{ gap: 8 }}>
      <label htmlFor={id} className={ui.label}>
        {label}
      </label>
      <div className={ui.cx(ui.field(), FIELD[variant ?? "plain"])} data-invalid={Boolean(error)}>
        <input
          id={id}
          inputMode="decimal"
          enterKeyHint="done"
          autoComplete="off"
          placeholder="0.00"
          value={value}
          disabled={disabled}
          aria-invalid={Boolean(error)}
          aria-describedby={`${id}-hint`}
          onChange={(e) => onChange(e.target.value)}
        />
        <span>{unit}</span>
        <button type="button" className={variant === "loan" ? ui.cx(ui.chip, ln.max) : ui.chip} onClick={onMax} disabled={disabled}>
          {maxLabel}
        </button>
      </div>
      <p id={`${id}-hint`} className={ui.cx(error ? ui.error : ui.hint, variant === "funds" && (error ? "text-[15px]" : "text-[15px] text-body"))}>
        {error ?? hint}
      </p>
    </div>
  );
}

function After({
  collateralSats,
  debt,
  price,
  overLimit = false,
  overPool = false,
}: {
  collateralSats: bigint;
  debt: bigint | null;
  price: bigint | null;
  overLimit?: boolean;
  overPool?: boolean;
}) {
  let body: ReactNode = "Enter an amount to see your new ratio.";
  if (overLimit) body = "That is more than the safe limit for this loan.";
  else if (overPool) body = "That is more than the pool has available right now.";
  else if (debt !== null && debt <= 0n) body = "After this: loan repaid. Next, release your BTC.";
  else if (debt !== null && price) {
    const a = afterState(collateralSats, debt, price);
    if (!a.repaid)
      body = (
        <>
          After this: ratio <b className="mono">{pct(a.ratioBp)}</b>, liquidated if BTC falls below{" "}
          <b className="mono">{formatUsd(a.liquidationPrice)}</b>.
        </>
      );
  } else if (debt !== null) body = null;
  return (
    <p className={ln.after} aria-live="polite">
      {body}
    </p>
  );
}

/** The ratio a typed amount would leave, for the meter's outlined marker; null when there is nothing valid to show. */
function previewOf(collateralSats: bigint, debt: bigint | null, price: bigint | null): bigint | null {
  if (debt === null || !price) return null;
  const a = afterState(collateralSats, debt, price);
  return a.repaid ? NO_DEBT_BP : a.ratioBp;
}

function usePreview(onPreview: ((bp: bigint | null) => void) | undefined, bp: bigint | null) {
  useEffect(() => {
    onPreview?.(bp);
  }, [onPreview, bp]);
  useEffect(() => () => onPreview?.(null), [onPreview]);
}

const usdcAmount = (s: bigint) => <span className="mono">{formatUsdc(s)}</span>;

const CENT_STROOPS = 100_000n;

/** A gap under a cent reads "less than 0.01 USDC"; a larger one is rounded up so it never reads short. */
const shortfallText = (gap: bigint) =>
  gap < CENT_STROOPS ? (
    <>less than {usdcAmount(CENT_STROOPS)} USDC</>
  ) : (
    <>{usdcAmount(((gap + CENT_STROOPS - 1n) / CENT_STROOPS) * CENT_STROOPS)} USDC</>
  );

// ── Borrow ───────────────────────────────────────────────────────────────

/** The BTC price at which this debt would be liquidated, from `liquidationPriceFor`. */
function LiquidationEstimate({ collateralSats, debt }: { collateralSats: bigint; debt: bigint }) {
  const liq = liquidationPriceFor(collateralSats, debt);
  return (
    <dl className={ln.est}>
      <div className={ui.row()}>
        <dt>Liquidation price</dt>
        <dd>
          {liq !== null ? <span className="mono">{formatUsd(liq)}</span> : "No debt, nothing to liquidate"}
          <small>Estimate at the current oracle price</small>
        </dd>
      </div>
    </dl>
  );
}

export function BorrowPanel({
  m,
  position,
  available,
  price,
  onPreview,
  receiveAs = RECEIVE_USDC,
  choice,
  onReceived,
}: {
  m: LoanModel;
  position: Position;
  available: Available | null;
  price: bigint | null;
  onPreview?: (bp: bigint | null) => void;
  /** How the borrower wants the money; anything but USDC adds a second step after the borrow. */
  receiveAs?: ReceiveIntent;
  /** The "Receive as" choice before borrowing; `onBorrow` fixes the intent step 2 will run. */
  choice?: {
    draft: ReceiveChoiceDraft;
    onDraft: (d: ReceiveChoiceDraft) => void;
    onBorrow: (intent: ReceiveIntent) => void;
    onKeep: () => void;
  };
  /** A settled step 2 transaction, for the timeline. */
  onReceived?: (r: ReceivedLeg) => void;
}) {
  const [value, setValue] = useState("");
  const [keptHash, setKeptHash] = useState<string | null>(null);
  const id = useId();
  const mine = m.action === "borrow";
  const running = mine && isInFlight(m.flow);
  const collateral = BigInt(position.collateralSats);
  const debt = BigInt(position.debtStroops);
  const max = available?.stroops ?? 0n;
  // The guided loop opens on a quarter of the safe maximum, far from liquidation.
  const suggested = m.guided && debt === 0n ? suggestBorrowStroops(max) : null;
  const [prefilled, setPrefilled] = useState(false);
  if (suggested !== null && !prefilled && !value) {
    setPrefilled(true);
    setValue(toFieldValue(suggested));
  }
  const parsed = value.trim() ? parseUsdcAmount(value) : null;
  const amount = parsed?.ok ? parsed.stroops : null;
  const x = formatUsdc(max);
  const overMax = parsed?.ok === true && amount !== null && amount > max;
  const overLimit = overMax && !available?.limitedByPool;
  const overPool = overMax && Boolean(available?.limitedByPool);
  const error =
    parsed && !parsed.ok
      ? parsed.error
      : amount !== null && amount > max
        ? available?.limitedByPool
          ? `The pool has ${x} USDC available right now. Enter ${x} or less.`
          : `That would take the ratio below 150%. You can borrow up to ${x} USDC.`
        : null;
  const noTrustline = m.trustline.kind === "ok" && !m.trustline.value;
  const trustChecking = m.trustline.kind === "checking";
  const newDebt = amount !== null && !error && amount > 0n ? debt + amount : null;
  usePreview(onPreview, previewOf(collateral, newDebt, price));
  const borrowedHash = mine && m.flow.phase === "settled" ? (m.flow.hash ?? "settled") : null;
  const stepTwo = borrowedHash !== null && receiveAs.kind !== "usdc" && m.lastAmount !== null && keptHash !== borrowedHash ? receiveAs : null;
  const hint = available?.limitedByPool ? (
    <>The pool has {usdcAmount(max)} USDC available right now.</>
  ) : suggested !== null ? (
    <>Suggested: a quarter of the {usdcAmount(max)} USDC you can borrow, so a BTC price drop is unlikely to put this loan at risk.</>
  ) : (
    <>You can borrow up to {usdcAmount(max)} USDC more.</>
  );
  const chosen = choice ? intentFor(choice.draft) : null;
  const choiceBlocked = chosen !== null && !chosen.ok;
  const twoSteps = chosen?.ok === true && chosen.intent.kind !== "usdc";

  return (
    <form
      className={ui.stack}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (amount === null || error || noTrustline || trustChecking || choiceBlocked) return;
        if (choice && chosen?.ok) choice.onBorrow(chosen.intent);
        m.borrow(amount);
      }}
    >
      {noTrustline && (
        <Notice tone="info" label="Step 1 of 2">
          <p>
            Add USDC to your Stellar wallet so it can receive what you borrow. One signature. Your wallet sets aside 0.5 XLM.
          </p>
          {m.trust.error ? <ErrorBox error={m.trust.error} context={{ flow: "trustline" }} label="USDC not added" /> : null}
          <div className={ui.cx(ui.actions, "mt-1.5")}>
            {m.trust.busy ? (
              <SigningCheckSlot>
                <Status>Confirm in {m.stellar.walletName}. 0.5 XLM set aside.</Status>
              </SigningCheckSlot>
            ) : (
              <button type="button" className={ui.btn("gold")} onClick={m.trust.add} disabled={m.otherTx}>
                Add USDC
              </button>
            )}
          </div>
        </Notice>
      )}
      {choice && <ReceiveChooser draft={choice.draft} onChange={choice.onDraft} disabled={running || stepTwo !== null} />}
      <AmountField
        variant="loan"
        id={`${id}-borrow`}
        label="Borrow"
        value={value}
        onChange={setValue}
        maxLabel="Max safe"
        onMax={() => setValue(toFieldValue(max))}
        error={error}
        hint={hint}
        disabled={running}
      />
      <div className={ui.cx(ui.chips, ln.presetsInPanel)}>
        {[25n, 50n].map((p) => (
          <button key={String(p)} type="button" className={ui.chip} disabled={running} onClick={() => setValue(toFieldValue((max * p) / 100n))}>
            {String(p)}%
          </button>
        ))}
      </div>
      <After collateralSats={collateral} debt={newDebt} price={price} overLimit={overLimit} overPool={overPool} />
      <LiquidationEstimate collateralSats={collateral} debt={newDebt ?? debt} />
      {mine && (
        <TxResult
          flow={m.flow}
          context="borrow"
          walletName={m.stellar.walletName}
          onDismiss={m.dismiss}
          onCheckAgain={m.checkAgain}
          success={
            <>
              {stepTwo ? "Step 1 of 2 done. " : null}
              Borrowed{m.lastAmount !== null ? <> {usdcAmount(m.lastAmount)} USDC</> : null}. It&apos;s in your Stellar wallet.
            </>
          }
        />
      )}
      {stepTwo && m.lastAmount !== null ? (
        <ReceiveStep
          key={borrowedHash}
          intent={stepTwo}
          amount={m.lastAmount}
          walletName={m.stellar.walletName}
          onKeep={() => {
            setKeptHash(borrowedHash);
            choice?.onKeep();
          }}
          onReceived={onReceived}
        />
      ) : running ? (
        <TxRunning flow={m.flow} walletName={m.stellar.walletName} />
      ) : mine && m.flow.phase === "timed_out" ? null : (
        <div className={ui.stack} style={{ gap: 8 }}>
          <div>
            <button
              type="submit"
              className={ui.btn("gold")}
              aria-disabled={amount === null || Boolean(error) || noTrustline || trustChecking || choiceBlocked}
              aria-describedby={trustChecking || noTrustline ? `${id}-why` : undefined}
            >
              {amount !== null && !error ? `${twoSteps ? "Step 1 of 2: " : ""}Borrow ${formatUsdc(amount)} USDC` : "Borrow"}
            </button>
          </div>
          {(trustChecking || noTrustline) && (
            <p id={`${id}-why`} className={ui.hint}>
              {trustChecking ? "Checking your wallet" : "Add USDC first."}
            </p>
          )}
        </div>
      )}
    </form>
  );
}

// ── Repay ────────────────────────────────────────────────────────────────

export function RepayPanel({
  m,
  position,
  price,
  initial,
  onPreview,
}: {
  m: LoanModel;
  position: Position;
  price: bigint | null;
  initial: bigint | null;
  onPreview?: (bp: bigint | null) => void;
}) {
  const collateral = BigInt(position.collateralSats);
  const debt = BigInt(position.debtStroops);
  const wallet = readValue(m.walletUsdc);
  const all = wallet !== null && wallet < debt ? wallet : debt;
  const [typed, setValue] = useState<string | null>(() =>
    initial && initial > 0n ? (initial < all || all === 0n ? toFieldValue(initial) : toExactFieldValue(all)) : null,
  );
  // The guided loop follows "Repay all" until the user types, so a top up shows at once.
  const value = typed ?? (m.guided && all > 0n ? toExactFieldValue(all) : "");
  const id = useId();
  const mine = m.action === "repay";
  const shortfall = wallet !== null && debt > 0n ? repayShortfallStroops(debt, wallet) : 0n;
  const running = mine && isInFlight(m.flow);
  const parsed = value.trim() ? parseUsdcAmount(value) : null;
  const amount = parsed?.ok ? parsed.stroops : null;
  const error =
    parsed && !parsed.ok
      ? parsed.error
      : amount !== null && wallet !== null && amount > wallet
        ? `You have ${formatUsdc(wallet)} USDC in your wallet. Enter that or less.`
        : amount !== null && amount > debt
          ? `You owe ${formatUsdc(debt)} USDC. Enter that or less.`
          : null;
  const newDebt = amount !== null && !error && amount > 0n ? debt - amount : null;
  usePreview(onPreview, previewOf(collateral, newDebt, price));
  const walletText =
    m.walletUsdc.kind === "ok" ? (
      <>Wallet: {usdcAmount(m.walletUsdc.value)} USDC.</>
    ) : m.walletUsdc.kind === "checking" ? (
      <>Wallet: Checking...</>
    ) : (
      <>Wallet balance unavailable.</>
    );

  return (
    <form
      className={ui.stack}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (amount !== null && !error) m.repay(amount);
      }}
    >
      <AmountField
        variant="loan"
        id={`${id}-repay`}
        label="Repay"
        value={value}
        onChange={setValue}
        maxLabel={wallet !== null && wallet < debt ? "Max" : "Repay all"}
        // Every stroop: interest leaves the debt past the cents, and a repay short of it keeps the loan open.
        onMax={() => setValue(toExactFieldValue(all))}
        error={error}
        hint={
          <>
            {walletText} You owe {usdcAmount(debt)} USDC.
          </>
        }
        disabled={running}
      />
      <After collateralSats={collateral} debt={newDebt} price={price} />
      {shortfall > 0n && m.topUp && !running ? (
        <Notice
          tone="info"
          label="Interest"
          actions={
            m.topUp.busy ? (
              <SigningCheckSlot>
                <Status>Confirm in {m.stellar.walletName}</Status>
              </SigningCheckSlot>
            ) : (
              <button type="button" className={ui.btn("line")} onClick={() => m.topUp?.buy(shortfall)} disabled={m.otherTx}>
                Get {formatUsdc(shortfall)} USDC with XLM
              </button>
            )
          }
        >
          <p>
            Your debt grew with interest, so your wallet is {shortfallText(debt - (wallet ?? 0n))} short of repaying it all. Swap a little test
            XLM for it, then repay all.
          </p>
          {m.topUp.error ? <ErrorBox error={m.topUp.error} label="Swap not done" tone="warning" /> : null}
        </Notice>
      ) : null}
      {mine && (
        <TxResult
          flow={m.flow}
          context="repay"
          walletName={m.stellar.walletName}
          onDismiss={m.dismiss}
          onCheckAgain={m.checkAgain}
          success={
            debt === 0n ? (
              "Loan repaid. Your BTC is still locked. Release it below."
            ) : (
              <>Repaid{m.lastAmount !== null ? <> {usdcAmount(m.lastAmount)} USDC</> : null}.</>
            )
          }
        />
      )}
      {running ? (
        <TxRunning flow={m.flow} walletName={m.stellar.walletName} />
      ) : mine && m.flow.phase === "timed_out" ? null : (
        <div>
          <button type="submit" className={ui.btn("gold")} aria-disabled={amount === null || Boolean(error)}>
            {amount !== null && !error ? `Repay ${formatUsdc(amount)} USDC` : "Repay"}
          </button>
        </div>
      )}
    </form>
  );
}

// ── Release ──────────────────────────────────────────────────────────────

export function ReleasePanel({ m, position, neverBorrowed }: { m: LoanModel; position: Position; neverBorrowed: boolean }) {
  const reviewId = useId();
  const mine = m.action === "release";
  const step = mine ? releaseStepOf(m.flow) : null;
  const sats = BigInt(position.collateralSats);
  const btc = formatBtc(sats);
  const fee = m.releaseFeeSats;
  const feeCap = m.releaseFeeCapSats;
  const blocker = releaseBlocker(position, { address: m.bitcoin.address, pubkey: m.bitcoin.pubkey });
  // The release pays the deposit key's own address; Writz builds it from the key on chain.
  const destination = position.btcPubkey ? releaseAddressOf(position.btcPubkey) : null;
  // The loan is closed but Writz's signature isn't on chain yet: resumable, not a dead end.
  const waitingCosign = mine && m.flow.phase === "failed" && isReleaseNotCosigned(m.flow.error);

  if (step !== null)
    return (
      <>
        <ol className={ui.steps} aria-label="Release progress">
          {RELEASE_STEPS.map((s, i) => (
            <li key={s} data-state={i < step ? "done" : i === step ? "now" : "next"} aria-current={i === step ? "step" : undefined}>
              {i === step ? <Spinner /> : <i aria-hidden="true" />}
              <span>{s}</span>
              {i < step && <span className="sr-only">Done</span>}
            </li>
          ))}
        </ol>
        {step === 2 ? (
          <CosignWait />
        ) : (
          <p className="sr-only" role="status">
            {RELEASE_STEPS[step]}
          </p>
        )}
      </>
    );

  if (mine && m.flow.phase === "settled")
    return (
      <Notice tone="positive" label="Sent" className="animate-wz-enter">
        <p>Your release was sent to Bitcoin. It arrives after 1 Bitcoin confirmation.</p>
      </Notice>
    );

  return (
    <div className={ui.stack}>
      <p>
        {neverBorrowed
          ? "Nothing is owed on this loan, so you can close it and release your BTC."
          : "Your loan is repaid, but your BTC stays locked until you release it."}
      </p>
      {waitingCosign ? (
        <Notice
          tone="warning"
          label="Still waiting for Writz"
          actions={
            <button type="button" className={ui.btn("gold")} onClick={m.release} disabled={blocker !== null || m.otherTx || m.catchingUp}>
              Check again
            </button>
          }
        >
          <p>
            Your loan is closed and your BTC is still locked and safe. Writz hasn&apos;t published its signature yet. Check again in a
            minute. Nothing is repaid or closed twice.
          </p>
        </Notice>
      ) : (
        mine && m.flow.phase === "failed" && <ErrorBox error={m.flow.error} context={{ flow: "release" }} label="Not released" />
      )}
      {mine && m.flow.phase === "signature_cancelled" && (
        <Notice tone="neutral">
          <p>You declined in your wallet. Your BTC was not sent.</p>
        </Notice>
      )}
      {blocker === "no_wallet" ? (
        <Notice
          tone="info"
          actions={
            <button type="button" className={ui.btn("gold")} onClick={m.bitcoin.connect} disabled={m.bitcoin.connecting}>
              {m.bitcoin.connecting ? "Confirm in Xverse" : "Connect Xverse"}
            </button>
          }
        >
          <p>Connect the Bitcoin wallet that made this deposit to sign the release.</p>
        </Notice>
      ) : blocker === "wrong_account" ? (
        <Notice
          tone="warning"
          label="Different Bitcoin account"
          actions={
            <button type="button" className={ui.btn("line")} onClick={m.bitcoin.useOther}>
              Use a different account
            </button>
          }
        >
          <p>
            Connect the Bitcoin account that made this deposit. The BTC can only go back to it.
            {m.bitcoin.embedded ? " If it was a Signet test key from another browser, restore its backup from your account." : ""}
          </p>
        </Notice>
      ) : blocker === "wrong_network" ? (
        <Notice tone="warning" label="Wrong Bitcoin network">
          <p>
            This address isn&apos;t on {BTC_NETWORK_LABEL}. Switch Xverse to {BTC_NETWORK_LABEL} and connect again.
          </p>
        </Notice>
      ) : blocker === "missing_details" || waitingCosign ? null : (
        <>
          <dl className={ui.well} id={reviewId}>
            <div className={ui.row({ wrap: true })}>
              <dt>Send to your Bitcoin key&apos;s address</dt>
              <dd className="wrap-anywhere mono">{destination}</dd>
            </div>
            <div className={ui.row()}>
              <dt>Amount</dt>
              <dd className="mono">{btc} BTC</dd>
            </div>
            <div className={ui.row()}>
              <dt>Bitcoin network fee</dt>
              <dd className="mono">
                {fee !== null && feeCap !== null
                  ? `about ${fee.toLocaleString("en-US")} sats, at most ${feeCap.toLocaleString("en-US")}`
                  : "Checking..."}
              </dd>
            </div>
            <div className={ui.row()}>
              <dt>You receive</dt>
              <dd className="mono">{feeCap !== null ? `at least ${formatBtc(sats - BigInt(Math.min(feeCap, Number(sats))))} BTC` : "Checking..."}</dd>
            </div>
          </dl>
          <p className={ui.hint}>
            {neverBorrowed ? (
              <>
                You sign twice: in {m.stellar.walletName} to close the loan on {STELLAR}, then with {m.bitcoin.embedded ? "your test key" : "Xverse"}.
              </>
            ) : (
              <>{m.bitcoin.embedded ? "Your test key signs it here, no popup." : "You sign once, in Xverse."}</>
            )}{" "}
            Writz co-signs once the loan is closed. The Bitcoin network fee
            {fee !== null ? <>, about {fee.toLocaleString("en-US")} sats,</> : null} comes out of the released amount. The BTC goes only to
            the address of the Bitcoin key that made this deposit.
          </p>
          <SlideToConfirm
            key={m.flow.phase}
            label={`Slide to release ${btc} BTC`}
            armedLabel={`Press Enter again to release ${btc} BTC`}
            doneLabel={
              m.flow.phase === "awaiting_signature" && m.flow.wallet === "stellar"
                ? `Confirm in ${m.stellar.walletName}...`
                : m.bitcoin.embedded
                  ? "Signing with your test key..."
                  : "Confirm in Xverse..."
            }
            describedBy={reviewId}
            disabled={fee === null || destination === null || m.otherTx || m.catchingUp}
            onConfirm={m.release}
          />
          {mine && m.flow.phase === "awaiting_signature" && m.flow.wallet === "stellar" ? <SigningCheckSlot /> : null}
        </>
      )}
    </div>
  );
}

/** The time so far while the release waits for Writz's co-signature. */
function CosignWait() {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, []);
  const minutes = Math.floor((now - start) / 60_000);
  return (
    <>
      <p className={ui.hint} aria-hidden="true">
        {cosignWaitText(now - start)}
      </p>
      {/* Announced once a minute, not every second. */}
      <p className="sr-only" role="status">
        {cosignWaitText(minutes * 60_000)}
      </p>
    </>
  );
}

// ── Closed and special states ────────────────────────────────────────────

export function ClosedNotice({ status, position }: { status: PositionStatus; position: Position }) {
  const btc = formatBtc(BigInt(position.collateralSats));
  switch (status.kind) {
    case "repaid_locked":
      if (status.neverBorrowed) return null;
      return (
        <Notice tone="info" label="Loan repaid">
          <p>
            <b>Your BTC is still locked.</b> Release it to your Bitcoin wallet. Writz co-signs.
          </p>
        </Notice>
      );
    case "releasing":
      return (
        <Notice tone="info" label="Releasing">
          <p>
            Your BTC is on its way{position.releaseAddress ? <> to <span className="wrap-anywhere mono">{position.releaseAddress}</span></> : null}. It
            arrives after 1 Bitcoin confirmation.
            {status.btcTxid ? (
              <>
                {" "}
                <ExternalLink className={ui.noteLink} href={btcTxUrl(status.btcTxid)}>View on mempool</ExternalLink>
              </>
            ) : null}
          </p>
        </Notice>
      );
    case "released":
      return (
        <Notice tone="positive" label="BTC released">
          <p>
            <span className="mono">{btc}</span> BTC, less the Bitcoin network fee, sent
            {position.releaseAddress ? <> to <span className="wrap-anywhere mono">{position.releaseAddress}</span></> : null}. It arrives after 1
            Bitcoin confirmation. <ExternalLink className={ui.noteLink} href={btcTxUrl(status.btcTxid)}>View on mempool</ExternalLink>
          </p>
        </Notice>
      );
    case "liquidating":
      return (
        <Notice tone="danger" label="Liquidation in progress">
          <p>
            <b>This loan is being liquidated.</b> It cannot be repaid or borrowed against meanwhile. The liquidation is not final yet.
          </p>
          <div className={ui.cx(ui.actions, "mt-1.5")}>
            <ExternalLink href={LIQUIDATION_DOCS_URL} className={ui.cx(ui.btn("text"), ui.noteTextAlign)}>
              Read how liquidation works
            </ExternalLink>
          </div>
        </Notice>
      );
    case "liquidated":
      return (
        <Notice tone="danger" label="Liquidated">
          <p>
            <b>This loan was liquidated.</b> Its collateral ratio fell below 120%, so a liquidator repaid your USDC debt and the loan is
            closed. You owe nothing on it.
          </p>
          <div className={ui.cx(ui.actions, "mt-1.5")}>
            {status.txHash ? (
              <ExternalLink href={stellarTxUrl(status.txHash)} className={ui.cx(ui.btn("text"), ui.noteTextAlign)}>
                View the liquidation on {STELLAR}
              </ExternalLink>
            ) : null}
            <ExternalLink href={LIQUIDATION_DOCS_URL} className={ui.cx(ui.btn("text"), ui.noteTextAlign)}>
              Read how liquidation works
            </ExternalLink>
          </div>
        </Notice>
      );
    case "defaulted":
      return (
        <Notice tone="danger" label="Written off">
          <p>
            <b>This loan was not repaid in time.</b> Loans close for repayment 287 Bitcoin blocks before the timelock, so the USDC debt was written
            off and the loan is closed. Writz will not co-sign a release. Your <span className="mono">{btc}</span> BTC stays locked until{" "}
            {position.timelockHeight ? (
              <>
                block <span className="mono">{position.timelockHeight.toLocaleString("en-US")}</span>
              </>
            ) : (
              "the timelock height"
            )}
            , after which you can reclaim it with your Bitcoin key.
          </p>
        </Notice>
      );
    case "registering":
    case "ready_to_register":
      return (
        <Notice
          tone="info"
          label="Registering on Stellar"
          actions={
            <Link href="/borrow/new" className={ui.btn("line", "sm")}>
              Go to your deposit
            </Link>
          }
        >
          <p>This loan is still being registered on {STELLAR}. You can borrow once it is done.</p>
        </Notice>
      );
    default:
      return null;
  }
}

export function MissingDetails({ m, height }: { m: LoanModel; height: number | null }) {
  return (
    <Notice
      tone="warning"
      label="Bitcoin details missing"
      actions={
        <button type="button" className={ui.btn("line", "sm")} onClick={m.checkAgain}>
          Check again
        </button>
      }
    >
      <p>Writz couldn&apos;t read this deposit from Bitcoin yet, so it can&apos;t check whether your BTC is still locked.</p>
      <p>
        If it stays this way, after <BlockRef height={height} /> you can reclaim the BTC alone.{" "}
        <Link href={`/help/reclaim?loan=${m.n}`} className={ui.cx(ui.btn("text", "md", { inline: true }), ui.noteTextAlign)}>
          How to reclaim
        </Link>
      </p>
    </Notice>
  );
}

// ── On this device ───────────────────────────────────────────────────────

const when = (at: number) =>
  new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function OnThisDevice({ items }: { items: ActivityItem[] }) {
  return (
    <Enter as="section" name="device" step={4} className={ln.device} aria-labelledby="on-device">
      <h2 id="on-device" className={ln.h2}>
        On this device
      </h2>
      {items.length > 0 ? (
        <ul className={ln.txs}>
          {items.map((t) => (
            <li key={t.hash} className={ln.tx}>
              <b>{t.label}</b>
              <span className={ln.txChip} data-state={t.state}>
                {t.state === "pending" ? <Spinner /> : null}
                {t.state === "pending" ? "In progress" : "Done"}
              </span>
              <span className={ln.txEnd}>
                {t.at ? <span>{when(t.at)}</span> : null}
                <TxLinkInline hash={t.hash} chain={t.chain} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={ln.deviceText}>No transactions for this loan on this device yet.</p>
      )}
      <p className={ln.deviceNote}>Full history needs the Writz indexer and is coming later.</p>
    </Enter>
  );
}

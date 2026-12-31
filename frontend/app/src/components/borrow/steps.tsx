"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { BTC_NETWORK_LABEL, config } from "@/config";
import { btcTxUrl, stellarTxUrl } from "@/lib/explorer";
import { hashOf } from "@/lib/flow/engine";
import {
  formatBtc,
  formatUsd,
  MIN_DEPOSIT_SATS,
  formatUsdc,
  liquidationPriceStroops,
  maxBorrowStroops,
  parseBtcAmount,
  shortAddress,
  timeLeft,
} from "@/lib/borrow/journey";
import { loanHref } from "@/lib/loan/model";
import { BTC_FAUCETS } from "@/lib/links";
import { useElapsed } from "@/components/ui/hooks";
import { ConfirmationSlots, CopyButton, ErrorBox, ExternalLink, Notice, SlideToConfirm, Spinner } from "@/components/ui";
import { DepositProof } from "./DepositProof";
import { SigningCheckSlot } from "@/components/wallet/SigningCheck";
import type { JourneyModel } from "./model";
import * as ui from "@/components/ui/styles";
import * as bj from "./styles";

const ON_TESTNET = config.target !== "mainnet";

function Status({ children, spinning = true }: { children: React.ReactNode; spinning?: boolean }) {
  return (
    <p className={bj.status} aria-live="polite">
      {spinning ? <Spinner /> : null}
      <span>{children}</span>
    </p>
  );
}

function Primary({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <div>
      <button type="button" className={ui.btn("gold")} {...props}>
        {children}
      </button>
    </div>
  );
}

function WalletCard({ icon, name, detail }: { icon: string; name: string; detail: React.ReactNode }) {
  return (
    <div className={bj.wallet}>
      <span className={bj.walletIcon} aria-hidden="true">
        {icon}
      </span>
      <div>
        <b>{name}</b>
        <small>{detail}</small>
      </div>
    </div>
  );
}

function TxHash({ hash, chain, inNote = false }: { hash: string; chain: "stellar" | "bitcoin"; inNote?: boolean }) {
  return (
    <ExternalLink href={chain === "stellar" ? stellarTxUrl(hash) : btcTxUrl(hash)} className={inNote ? ui.noteMonoLink : ui.monoLink}>
      {shortAddress(hash, 6, 4)}
    </ExternalLink>
  );
}

// ── 1 Amount ─────────────────────────────────────────────────────────────

export function AmountStep({ m }: { m: JourneyModel }) {
  const { amount } = m;
  const parsed = parseBtcAmount(amount.value);
  const sats = parsed.ok ? parsed.sats : null;
  const invalid = Boolean(amount.error);
  const price = m.priceStroops;

  return (
    <form
      className={bj.panel}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        amount.submit();
      }}
    >
      <label htmlFor="amount" className={ui.label}>
        Amount in BTC
      </label>
      <div className={ui.field()} data-invalid={invalid}>
        <input
          id="amount"
          inputMode="decimal"
          enterKeyHint="next"
          autoComplete="off"
          placeholder="0.05"
          value={amount.value}
          aria-invalid={invalid}
          aria-describedby={invalid ? "amount-error" : "amount-hint"}
          onChange={(e) => amount.set(e.target.value)}
        />
        <span>BTC</span>
      </div>
      {invalid ? (
        <p id="amount-error" className={ui.error}>
          {amount.error}
        </p>
      ) : (
        <p id="amount-hint" className={bj.hint}>
          {sats ? <span className="mono">= {sats.toLocaleString("en-US")} sats. </span> : null}
          Minimum {formatBtc(MIN_DEPOSIT_SATS)} BTC.
          {amount.balanceSats !== null ? (
            <>
              {" "}
              You have <span className="mono">{formatBtc(amount.balanceSats)}</span> BTC in {m.bitcoin.embedded ? "your test key" : "Xverse"}.
            </>
          ) : null}
        </p>
      )}
      {price ? (
        <dl className={bj.kv}>
          <div>
            <dt>You can borrow up to</dt>
            <dd className="mono">{sats ? `${formatUsdc(maxBorrowStroops(sats, price))} USDC` : "-"}</dd>
          </div>
          <div>
            <dt>Liquidated if BTC falls below</dt>
            <dd className="mono">{formatUsd(liquidationPriceStroops(price))}</dd>
          </div>
          <div>
            <dt>BTC price</dt>
            <dd>
              <span className="mono">{formatUsd(price)}</span> <small className={ui.muted}>oracle price</small>
            </dd>
          </div>
        </dl>
      ) : (
        <p className={bj.hint}>BTC price unavailable.</p>
      )}
      <p className={bj.hint}>
        The liquidation price assumes you borrow the full amount.
        {m.review.exitDate ? ` If Writz stops, you can reclaim your BTC alone after about ${m.review.exitDate}.` : ""}
      </p>
      <div className={bj.submit}>
        <button type="submit" className={ui.btn("gold")}>
          Continue
        </button>
      </div>
    </form>
  );
}

// ── 2 Stellar wallet ─────────────────────────────────────────────────────

export function StellarStep({ m }: { m: JourneyModel }) {
  const s = m.stellar;
  const slow = useElapsed(s.connecting, 10_000);
  const editing = s.ready;

  return (
    <div className={ui.stack}>
      <p className={bj.lead}>Your Stellar wallet receives the USDC and signs loan actions. Writz never sees your keys.</p>

      {!s.address ? (
        <>
          {s.connectError &&
            (s.connectError.declined ? (
              <Notice tone="neutral">You declined in your wallet. Nothing was shared.</Notice>
            ) : (
              <Notice tone="warning" label="Not connected">
                Your wallet didn&apos;t connect. Try again, or open it from your browser toolbar first.
              </Notice>
            ))}
          <WalletCard icon="V" name="Varial" detail="Also works with xBull, Lobstr and others" />
          {s.connecting ? (
            <>
              <Status>Confirm in your wallet</Status>
              {slow && <p className={bj.hint}>Didn&apos;t see it? Open your wallet from your browser toolbar.</p>}
            </>
          ) : (
            <Primary onClick={s.connect}>Connect Stellar wallet</Primary>
          )}
        </>
      ) : (
        <>
          <WalletCard icon="S" name={s.walletName === "your wallet" ? "Stellar wallet" : s.walletName} detail={<span className="mono">{shortAddress(s.address, 6, 6)}</span>} />
          <StellarReadiness m={m} />
          {editing && (
            <div className={bj.actions}>
              <button type="button" className={ui.btn("gold")} onClick={m.finishEdit}>
                Continue
              </button>
              <button type="button" className={ui.btn("line")} onClick={s.useOther}>
                Use a different wallet
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Only the first failing check shows, with its one action. */
function StellarReadiness({ m }: { m: JourneyModel }) {
  const s = m.stellar;
  if (s.wrongNetwork) {
    return (
      <>
        <Notice tone="warning" label="Wrong network">
          Your wallet is on {s.wrongNetwork}. Writz runs on Stellar testnet. Switch network in {s.walletName}.
        </Notice>
        <Primary disabled aria-disabled="true">
          Continue
        </Primary>
      </>
    );
  }
  if (s.funding.kind === "checking") return <Status>Checking your Stellar account</Status>;
  const funding = s.funding.kind === "ok" ? s.funding.value : null;
  const fundButton = (gold: boolean) =>
    ON_TESTNET ? (
      <button type="button" className={ui.btn(gold ? "gold" : "line")} disabled={s.fundBusy} onClick={s.fund}>
        {s.fundBusy ? (
          <>
            <Spinner /> Funding
          </>
        ) : (
          "Fund with Friendbot"
        )}
      </button>
    ) : null;

  if (funding?.kind === "unfunded") {
    return (
      <>
        <Notice
          tone="warning"
          label="Not funded"
          actions={
            <>
              {fundButton(true)}
              <button type="button" className={ui.btn("line")} onClick={s.recheckFunding}>
                Check again
              </button>
            </>
          }
        >
          This Stellar account isn&apos;t funded yet.
        </Notice>
        {s.fundError ? <ErrorBox error={s.fundError} label="Friendbot didn't fund it" tone="warning" /> : null}
      </>
    );
  }
  if (funding?.kind === "low" && !s.lowAck) {
    return (
      <Notice
        tone="warning"
        label="Low XLM"
        actions={
          <>
            <button type="button" className={ui.btn("gold")} onClick={s.ackLow}>
              Continue
            </button>
            {fundButton(false)}
          </>
        }
      >
        You have <span className="mono">{funding.xlm}</span> XLM. Keep at least 2 XLM for fees and the USDC deposit.
      </Notice>
    );
  }

  switch (s.loans) {
    case "finding":
      return <Status>Finding your loans</Status>;
    case "failed":
      return (
        <ErrorBox
          error={s.loansError}
          context={{ flow: "recover" }}
          label="Couldn't find your loans"
          tone="warning"
          actions={
            <button type="button" className={ui.btn("gold")} onClick={s.retryFind}>
              Try again
            </button>
          }
        />
      );
    default:
      return s.loansCount > 0 ? (
        <Notice tone="info">
          You have {s.loansCount} {s.loansCount === 1 ? "loan" : "loans"}. This adds a new one.
        </Notice>
      ) : null;
  }
}

// ── 3 Bitcoin wallet ─────────────────────────────────────────────────────

export function BitcoinStep({ m }: { m: JourneyModel }) {
  const b = m.bitcoin;
  const slow = useElapsed(b.connecting, 10_000);
  const sats = m.sats;
  const short = b.balance?.kind === "ok" && sats !== null && b.balance.value < sats;

  return (
    <div className={ui.stack}>
      <p className={bj.lead}>
        {b.embedded
          ? "Your Signet test key holds the BTC you lock. It lives only in this browser. Test coins only."
          : "Xverse holds the BTC you lock. Its key builds your lock address, so only you and Writz together can move it."}
      </p>
      {m.stellar.loansCount > 0 && !b.address && (
        <Notice tone="info">
          You have {m.stellar.loansCount} {m.stellar.loansCount === 1 ? "loan" : "loans"}. This adds a new one.
        </Notice>
      )}

      {!b.address ? (
        <>
          {b.error?.kind === "declined" && <Notice tone="neutral">You declined in Xverse. Nothing was shared.</Notice>}
          {b.error?.kind === "network" && (
            <Notice tone="warning" label="Wrong network">
              Xverse is on {networkFrom(b.error.message)}. Switch it to {BTC_NETWORK_LABEL}, then connect again.
            </Notice>
          )}
          {b.error?.kind === "other" && <ErrorBox error={new Error(b.error.raw)} label="Xverse didn't connect" tone="warning" />}
          <WalletCard icon="X" name="Xverse" detail={BTC_NETWORK_LABEL} />
          {b.connecting ? (
            <>
              <Status>Confirm in Xverse</Status>
              {slow && <p className={bj.hint}>Didn&apos;t see it? Open Xverse from your browser toolbar.</p>}
            </>
          ) : (
            <Primary onClick={b.connect}>Connect Xverse</Primary>
          )}
        </>
      ) : (
        <>
          <WalletCard
            icon={b.embedded ? "T" : "X"}
            name={b.walletName}
            detail={<span className="mono">{shortAddress(b.address, 8, 6)}</span>}
          />
          {b.balance?.kind === "checking" && <Status>Checking your balance</Status>}
          {/* Shown here because the review step needs a lock address to open. */}
          {m.review.lockFailed && (
            <Notice
              tone="warning"
              label="No lock address yet"
              actions={
                <>
                  <button type="button" className={ui.btn("gold")} onClick={m.review.retryLock}>
                    Try again
                  </button>
                  <button type="button" className={ui.btn("line")} onClick={b.useOther}>
                    Use a different wallet
                  </button>
                </>
              }
            >
              Couldn&apos;t build your lock address from the Bitcoin block height and your wallet&apos;s key. No BTC was sent.
            </Notice>
          )}
          {short && b.balance?.kind === "ok" && (
            <Notice
              tone="warning"
              label="Not enough BTC"
              actions={
                <>
                  <button type="button" className={ui.btn("gold")} onClick={b.recheck}>
                    Check balance again
                  </button>
                  <button type="button" className={ui.btn("text")} onClick={() => m.newDevice.setOpen(true)}>
                    I already sent BTC
                  </button>
                </>
              }
            >
              <p>
                You have <span className="mono">{formatBtc(b.balance.value)}</span> BTC on {BTC_NETWORK_LABEL}.
                {b.embedded
                  ? " Your test BTC is on its way from the Writz faucet, or get some from a public faucet into this address. Then select Check balance again."
                  : ON_TESTNET
                    ? ` Need test BTC? Get free ${BTC_NETWORK_LABEL} BTC into your Xverse wallet, then select Check balance again.`
                    : " Add BTC to Xverse, then select Check balance again."}
              </p>
              {ON_TESTNET && (
                <p className={bj.actions} style={{ marginTop: 8 }}>
                  {BTC_FAUCETS.map((f) => (
                    <ExternalLink className={ui.noteLink} key={f.href} href={f.href}>
                      {f.label}
                    </ExternalLink>
                  ))}
                </p>
              )}
            </Notice>
          )}
          {short && m.newDevice.open && <NewDevicePanel m={m} />}
          {b.ready && (
            <div className={bj.actions}>
              <button type="button" className={ui.btn("gold")} onClick={m.finishEdit}>
                Continue
              </button>
              <button type="button" className={ui.btn("line")} onClick={b.useOther}>
                Use a different wallet
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function networkFrom(message: string): string {
  const active = /currently (\w+)/.exec(message)?.[1];
  return active ? `Bitcoin ${active.toLowerCase()}` : "another network";
}

// ── 4 Review and send ────────────────────────────────────────────────────

export function ReviewStep({ m }: { m: JourneyModel }) {
  const { review: r, deposit } = m;
  const flow = deposit.flow;
  const sats = m.sats ?? 0n;
  const btc = formatBtc(sats);
  const fee = r.feeSats ? `of about ${r.feeSats.toLocaleString("en-US")} sats` : m.bitcoin.embedded ? "set by the network" : "set in Xverse";
  const height = r.timelockHeight?.toLocaleString("en-US") ?? "Checking...";

  if (r.tooClose) {
    return (
      <Notice tone="danger" label="Deposits paused">
        Deposits are paused: the lock date is too close.
      </Notice>
    );
  }

  return (
    <div className={ui.stack}>
      <dl className={bj.rows} id="review-summary">
        <div>
          <dt>You lock</dt>
          <dd>
            <span className={ui.cx("mono", bj.big)}>{btc} BTC</span>
            <small>plus a network fee {fee}</small>
          </dd>
        </div>
        <div>
          <dt>To your lock address</dt>
          <dd>
            <span className={ui.cx("mono", bj.addr)}>
              {r.lockAddress ?? (m.bitcoin.address ? "Checking..." : `Connect ${m.bitcoin.walletName} first`)}
            </span>
            <div className={bj.tools}>
              {r.lockAddress && (
                <CopyButton value={r.lockAddress} className={ui.btn("default", "sm")} />
              )}
              <details className={bj.more}>
                <summary className={bj.moreSummary}>What is this?</summary>
                <p>
                  Only your key and Writz&apos;s together can move BTC from this address. After Bitcoin block {height}
                  {r.exitDate ? `, about ${r.exitDate},` : ""} your key alone can.
                </p>
              </details>
            </div>
          </dd>
        </div>
        <div>
          <dt>You can borrow</dt>
          <dd>
            {m.priceStroops ? (
              <>
                up to <span className="mono">{formatUsdc(maxBorrowStroops(sats, m.priceStroops))} USDC</span>
              </>
            ) : (
              "BTC price unavailable"
            )}
          </dd>
        </div>
        <div>
          <dt>Release</dt>
          <dd>Writz co-signs the release when your loan is repaid.</dd>
        </div>
        <div>
          <dt>Your way out</dt>
          <dd>
            If Writz is unavailable, you alone can reclaim after {r.exitDate ? `about ${r.exitDate} ` : ""}
            (block <span className="mono">{height}</span>).
          </dd>
        </div>
        <div>
          <dt>Network</dt>
          <dd>
            {BTC_NETWORK_LABEL}.{ON_TESTNET ? " Test funds only." : ""}
          </dd>
        </div>
      </dl>

      {m.newDevice.open ? (
        <NewDevicePanel m={m} />
      ) : flow.phase === "awaiting_signature" && flow.wallet === "bitcoin" ? (
        <Status>
          {m.bitcoin.embedded ? (
            <>
              Sending <span className="mono">{btc}</span> BTC from your test key.
            </>
          ) : (
            <>
              Confirm in Xverse. It will ask you to send <span className="mono">{btc}</span> BTC plus a network fee {fee}.
            </>
          )}
        </Status>
      ) : flow.phase === "preparing" ? (
        <Status>Getting your deposit ready</Status>
      ) : (
        <div className={bj.send}>
          {flow.phase === "signature_cancelled" && flow.wallet === "bitcoin" && (
            <Notice tone="neutral" className={bj.sendNote}>
              You declined in Xverse. No BTC was sent.
            </Notice>
          )}
          {flow.phase === "failed" && <ErrorBox error={flow.error} context={{ flow: "deposit" }} className={bj.sendNote} />}
          <p className={bj.key}>
            <i aria-hidden="true" />
            <span>
              {m.bitcoin.embedded
                ? "Your test key lives only in this browser. Back it up from your account if you might switch devices."
                : "Writz cannot recover your Bitcoin key. Keep its recovery phrase."}
            </span>
          </p>
          <label className={bj.sendCheck}>
            <input type="checkbox" checked={r.ack} onChange={(e) => r.setAck(e.target.checked)} />
            <span>I understand my BTC stays locked until I repay and release it, or until block {height}.</span>
          </label>
          <SlideToConfirm
            key={r.slideKey}
            label={`Slide to send ${btc} BTC`}
            armedLabel={`Press Enter again to send ${btc} BTC`}
            doneLabel={m.bitcoin.embedded ? "Sending…" : "Confirm in Xverse…"}
            disabled={!r.ack || !r.lockAddress}
            describedBy="review-summary"
            onConfirm={r.send}
            className={bj.slideTrack}
            labelClassName={bj.slideLabel}
          />
          {!r.ack && <p className={bj.sendHint}>Tick the box above to send.</p>}
          <button type="button" className={ui.cx(ui.btn("text"), "self-start mt-2")} onClick={() => m.newDevice.setOpen(true)}>
            I already sent BTC
          </button>
        </div>
      )}
    </div>
  );
}

function NewDevicePanel({ m }: { m: JourneyModel }) {
  const n = m.newDevice;
  const input = useRef<HTMLInputElement>(null);
  const c = n.check;
  const invalid = c.kind === "invalid";

  return (
    <form
      className={bj.panel}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        n.submit();
      }}
    >
      <label htmlFor="txid" className={ui.label}>
        Bitcoin transaction ID
      </label>
      <div className={ui.field("sm")} data-invalid={invalid || c.kind === "no_output"}>
        <input
          ref={input}
          id="txid"
          autoComplete="off"
          spellCheck={false}
          value={n.txid}
          aria-invalid={invalid}
          aria-describedby="txid-help"
          onChange={(e) => n.setTxid(e.target.value)}
        />
      </div>
      <p id="txid-help" className={invalid ? ui.error : bj.hint}>
        {invalid ? "Enter the 64-character ID from Xverse." : "Paste the ID from Xverse. The amount is read from Bitcoin."}
      </p>
      {c.kind === "checking" && <Status>Looking for it on Bitcoin</Status>}
      {c.kind === "saving" && <Status>Saving your progress</Status>}
      {c.kind === "found" && (
        <Notice
          tone="positive"
          label="Found"
          actions={
            <button type="button" className={ui.btn("gold")} onClick={n.confirm}>
              Continue
            </button>
          }
        >
          <span className="mono">{formatBtc(c.sats)}</span> BTC found, paid to your lock address.
        </Notice>
      )}
      {c.kind === "no_output" && (
        <Notice
          tone="danger"
          label="Doesn't match"
          alert
          actions={
            <button type="button" className={ui.btn("line")} onClick={() => input.current?.focus()}>
              Check the ID
            </button>
          }
        >
          This transaction doesn&apos;t pay a Writz lock address for this Bitcoin wallet.
        </Notice>
      )}
      {c.kind === "error" && <ErrorBox error={c.error} context={{ flow: "deposit" }} tone="warning" label="Not found yet" />}
      <div className={bj.actions}>
        {c.kind !== "found" && (
          <button type="submit" className={ui.btn("gold")} disabled={c.kind === "checking" || c.kind === "saving"}>
            Find my deposit
          </button>
        )}
        <button type="button" className={ui.btn("text")} onClick={() => n.setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ── 5 Wait for Bitcoin ───────────────────────────────────────────────────

/** n of m from the derived status, falling back to the relayer count the flow reports. */
export function confirmationCount(m: JourneyModel): { n: number; m: number } | null {
  const s = m.deposit.status.status;
  const flow = m.deposit.flow;
  const target = m.deposit.m;
  if (s.kind === "confirming") return { n: s.n, m: s.m };
  if ((s.kind === "btc_sent" || s.kind === "btc_unseen") && target) return { n: 0, m: target };
  if (s.kind === "ready_to_register" && target) return { n: target, m: target };
  if (flow.phase === "waiting_btc") return { n: flow.confirmations, m: flow.required };
  return null;
}

export function WaitStep({ m }: { m: JourneyModel }) {
  const d = m.deposit;
  const pd = d.pending;
  const count = confirmationCount(m);
  const s = d.status.status;
  const relayerBehind = s.kind === "confirming" && s.relayerBehind;
  const saving = d.flow.phase === "preparing" && d.flow.step === "locating_output" && s.kind !== "btc_unseen";

  return (
    <div className={ui.stack}>
      {(d.foundOnLoad || d.secondBlocked) && (
        <Notice tone="info">
          You have a deposit in progress.{d.secondBlocked ? " Finish this deposit first." : ""}
        </Notice>
      )}
      {d.drivenElsewhere && <Notice tone="info">This deposit is running in another tab.</Notice>}
      {saving && <Status>BTC sent. Saving your progress</Status>}

      {count ? (
        <div>
          <p className={ui.cx(bj.count, "mono")} aria-hidden="true">
            {count.n}
            <span>/{count.m}</span>
          </p>
          <ConfirmationSlots n={count.n} m={count.m} />
          <div className={ui.cx(ui.spread, "mt-4")}>
            <p className={ui.strong} aria-live="polite">
              {relayerBehind
                ? `${count.m} of ${count.m} confirmations. Waiting for the Writz relayer to see it.`
                : count.n === 0
                  ? "Waiting for the first confirmation."
                  : `${count.n} of ${count.m} confirmations.`}
            </p>
            {!relayerBehind && <p className={ui.muted}>{timeLeft(count.m - count.n)}</p>}
          </div>
        </div>
      ) : (
        <>
          <div className={ui.skeleton} style={{ height: 44 }} />
          <p className={ui.muted}>Checking…</p>
        </>
      )}

      {s.kind === "btc_unseen" && (
        <Notice
          tone="warning"
          label="Not seen yet"
          actions={
            <button type="button" className={ui.btn("gold")} onClick={d.recheck}>
              Check again
            </button>
          }
        >
          Bitcoin hasn&apos;t seen this transaction yet. If Xverse shows it as sent, wait a few more minutes.
        </Notice>
      )}
      {d.relayerUnreachable && (
        <p className={bj.hint} role="status">
          Can&apos;t reach the Writz relayer. Retrying on its own. Your BTC is safe on Bitcoin.
        </p>
      )}
      {d.flow.phase === "failed" && (
        <DepositFailed
          m={m}
          error={d.flow.error}
          tone="warning"
          label="Needs attention"
          retry={
            <button type="button" className={ui.btn("line")} onClick={d.recheck}>
              Check again
            </button>
          }
        />
      )}

      <p className={bj.hint}>
        You can close this page. Your progress is saved in this browser for this Stellar wallet.
        {pd ? (
          <>
            {" "}
            <ExternalLink href={btcTxUrl(pd.btcTxid)}>View on mempool</ExternalLink>
          </>
        ) : null}
      </p>
      {pd && <p className={ui.cx(bj.hint, "mono")}>{shortAddress(pd.btcTxid, 10, 8)}</p>}
    </div>
  );
}

/**
 * A failed deposit step. When the deposit can never become a loan, it also
 * offers removing it, after a confirmation that says how the BTC comes back.
 */
function DepositFailed({
  m,
  error,
  hash,
  tone,
  label,
  retry,
}: {
  m: JourneyModel;
  error: unknown;
  hash?: string;
  tone?: "warning";
  label?: string;
  retry: ReactNode;
}) {
  const d = m.deposit;
  const [confirming, setConfirming] = useState(false);
  const removable = d.cannotComplete && Boolean(d.pending);
  return (
    <>
      <ErrorBox
        error={error}
        context={{ flow: "deposit" }}
        hash={hash}
        tone={tone}
        label={label}
        actions={
          <>
            {retry}
            {removable && !confirming && (
              <button type="button" className={ui.btn("line")} onClick={() => setConfirming(true)}>
                Remove deposit
              </button>
            )}
          </>
        }
      />
      {removable && confirming && d.pending && (
        <RemoveDepositConfirm height={d.pending.timelockHeight} d={d} onKeep={() => setConfirming(false)} />
      )}
    </>
  );
}

function RemoveDepositConfirm({ height, d, onKeep }: { height: number; d: JourneyModel["deposit"]; onKeep(): void }) {
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    keep.current?.focus();
  }, []);
  return (
    <Notice
      tone="warning"
      label="Remove this deposit?"
      actions={
        <>
          <button type="button" className={ui.btn("line")} onClick={d.downloadDetails}>
            Download details
          </button>
          <button type="button" className={ui.btn("line")} onClick={d.dismiss}>
            Remove
          </button>
          <button type="button" className={ui.btn("gold")} onClick={onKeep} ref={keep}>
            Keep it
          </button>
        </>
      }
    >
      Your BTC stays in its lock, and after Bitcoin block <span className="mono">{height.toLocaleString("en-US")}</span>{" "}
      your key alone can reclaim it. Removing only clears it from this page; its details stay on this device under{" "}
      <Link href="/help/reclaim" className={ui.link}>
        How to reclaim
      </Link>
      .
    </Notice>
  );
}

// ── 6 Register on Stellar ────────────────────────────────────────────────

type RegisterView =
  | { kind: "ready" }
  | { kind: "progress"; active: 0 | 1 | 2 | 3 | 4 }
  | { kind: "cancelled" }
  | { kind: "attention"; failed: boolean }
  | { kind: "timed_out" }
  | { kind: "failed"; error: unknown };

function registerView(m: JourneyModel): RegisterView {
  const { flow, status } = m.deposit;
  const s = status.status;
  switch (flow.phase) {
    case "preparing":
      return { kind: "progress", active: flow.step === "building" ? 1 : 0 };
    case "awaiting_signature":
      return { kind: "progress", active: flow.wallet === "bitcoin" ? 0 : 2 };
    case "submitted":
      return { kind: "progress", active: 3 };
    case "post_processing":
      return { kind: "progress", active: 4 };
    case "signature_cancelled":
      return { kind: "cancelled" };
    case "needs_attention":
      return { kind: "attention", failed: Boolean(flow.error) };
    case "timed_out":
      return { kind: "timed_out" };
    case "failed":
      return { kind: "failed", error: flow.error };
  }
  if (s.kind === "registering") return { kind: "progress", active: 3 };
  return { kind: "ready" };
}

export function registerQuestion(m: JourneyModel): string {
  const v = registerView(m);
  if (v.kind === "progress") return "Registering your deposit on Stellar";
  if (v.kind === "attention") return "One more step adds your loan";
  return "One signature left";
}

export function RegisterStep({ m }: { m: JourneyModel }) {
  const d = m.deposit;
  const v = registerView(m);
  const wallet = m.stellar.walletName;
  const hash = hashOf(d.flow) ?? d.pending?.stellarTxHash;
  const slow = useElapsed(v.kind === "progress" && (v.active === 0 || v.active === 2), 10_000);
  const blocked = d.otherTx ? "Waiting for your other transaction (in another tab)." : null;

  const lines = [
    m.bitcoin.embedded
      ? "Your test key signs a free message that proves it is yours."
      : "Confirm in Xverse. It signs a free message that proves this Bitcoin key is yours.",
    "Preparing your deposit",
    `Confirm in ${wallet}. Fee about 0.01 XLM.`,
    "Recording your deposit on Stellar",
    "Saving your loan",
  ];

  return (
    <div className={ui.stack}>
      {(d.foundOnLoad || d.secondBlocked) && v.kind !== "progress" && (
        <Notice tone="info">
          You have a deposit in progress.{d.secondBlocked ? " Finish this deposit first." : ""}
        </Notice>
      )}
      {d.drivenElsewhere && <Notice tone="info">This deposit is running in another tab.</Notice>}

      {v.kind === "ready" && d.wrongBitcoinWallet && (
        <Notice
          tone="info"
          label="BTC locked"
          actions={
            m.bitcoin.connecting ? (
              <Status>Confirm in Xverse</Status>
            ) : (
              <button type="button" className={ui.btn("gold")} onClick={m.bitcoin.connect}>
                Connect Xverse
              </button>
            )
          }
        >
          Your BTC is locked. Connect the Xverse account that sent this deposit to register it on Stellar.
        </Notice>
      )}

      {v.kind === "ready" && !d.wrongBitcoinWallet && (
        <>
          <Notice tone="positive" label="BTC locked">
            {m.bitcoin.embedded
              ? "Your BTC is locked. One click registers it on Stellar. Fees are paid for you."
              : "Your BTC is locked. One signature on Stellar left, after a free message from Xverse. Writz never signs for you."}
          </Notice>
          <Primary onClick={d.register} disabled={Boolean(blocked)} aria-describedby={blocked ? "register-blocked" : undefined}>
            Register on Stellar
          </Primary>
          {blocked && (
            <p id="register-blocked" className={bj.hint}>
              {blocked}
            </p>
          )}
        </>
      )}

      {v.kind === "progress" && (
        <>
          <ol className={bj.steps} aria-live="polite">
            {lines.map((text, i) => (
              <li key={i} data-state={i < v.active ? "done" : i === v.active ? "now" : "next"}>
                {i === v.active ? <Spinner /> : <i aria-hidden="true" />}
                <span>{text}</span>
                {i === 3 && i <= v.active && hash ? <TxHash hash={hash} chain="stellar" /> : null}
              </li>
            ))}
          </ol>
          {v.active === 2 ? <SigningCheckSlot /> : null}
          {slow && <p className={bj.hint}>Didn&apos;t see it? Open {wallet} from your browser toolbar.</p>}
        </>
      )}

      {v.kind === "cancelled" && (
        <Notice
          tone="neutral"
          actions={
            <button type="button" className={ui.btn("gold")} onClick={d.register} disabled={Boolean(blocked)}>
              Sign again
            </button>
          }
        >
          You declined in {wallet}. Your BTC is still safe in the lock.
        </Notice>
      )}

      {v.kind === "attention" && (
        <Notice
          tone={v.failed ? "warning" : "info"}
          label={v.failed ? "Not saved yet" : undefined}
          actions={
            <button type="button" className={ui.btn("gold")} onClick={d.finish} disabled={Boolean(blocked)}>
              Finish deposit
            </button>
          }
        >
          {v.failed
            ? "Your deposit is recorded on Stellar, but this device couldn't read it back yet. Your BTC is still locked and safe."
            : "Your deposit is recorded on Stellar. One more read adds your loan here."}
          {hash ? (
            <>
              {" "}
              <TxHash hash={hash} chain="stellar" inNote />
            </>
          ) : null}
        </Notice>
      )}

      {v.kind === "timed_out" && (
        <Notice
          tone="warning"
          label="Not confirmed yet"
          actions={
            <button type="button" className={ui.btn("line")} onClick={d.recheck}>
              Check again
            </button>
          }
        >
          Your transaction was sent but isn&apos;t confirmed yet. It may still go through. Don&apos;t send it again.
          {hash ? (
            <>
              {" "}
              <TxHash hash={hash} chain="stellar" inNote />
            </>
          ) : null}
        </Notice>
      )}

      {v.kind === "failed" && (
        <DepositFailed
          m={m}
          error={v.error}
          hash={hash}
          retry={
            <button
              type="button"
              className={ui.btn(d.cannotComplete ? "line" : "gold")}
              onClick={d.register}
              disabled={Boolean(blocked)}
            >
              Try again
            </button>
          }
        />
      )}
    </div>
  );
}

// ── Done ─────────────────────────────────────────────────────────────────

export function DoneStep({ m, heading }: { m: JourneyModel; heading: RefObject<HTMLHeadingElement | null> }) {
  const sats = m.done.sats ?? m.sats;
  const btc = sats ? formatBtc(sats) : null;
  const max = sats && m.priceStroops ? formatUsdc(maxBorrowStroops(sats, m.priceStroops)) : null;

  useEffect(() => {
    heading.current?.focus();
  }, [heading]);

  return (
    <div className={ui.cx(bj.endStack, "items-start")}>
      <span className={ui.doneMark} aria-hidden="true" />
      <h1 className={bj.endQuestion} ref={heading} tabIndex={-1}>
        {btc ? (
          <>
            <span className="mono">{btc}</span> BTC locked
          </>
        ) : (
          "Your BTC is locked"
        )}
      </h1>
      <p>
        Your loan is ready.
        {max ? (
          <>
            {" "}
            You can borrow up to <span className="mono">{max}</span> USDC.
          </>
        ) : null}
      </p>
      {m.done.btcTxid ? (
        <DepositProof
          btcTxid={m.done.btcTxid}
          stellarTxHash={m.done.stellarTxHash}
          verified
          confirmations={m.deposit.m}
          moment
        />
      ) : null}
      <p className="sr-only" role="status">
        {`${btc ? `${btc} BTC locked. ` : ""}${m.done.index !== null ? `Loan ${m.done.index + 1} is ready.` : "Your loan is ready."}${max ? ` You can borrow up to ${max} USDC.` : ""}`}
      </p>
      <div className={bj.actions}>
        <Link href={m.done.index !== null ? loanHref(m.done.index, "borrow") : "/"} className={ui.btn("gold")}>
          Borrow now
        </Link>
        <button type="button" className={ui.btn("line")} onClick={m.done.reset}>
          Make another deposit
        </button>
      </div>
    </div>
  );
}

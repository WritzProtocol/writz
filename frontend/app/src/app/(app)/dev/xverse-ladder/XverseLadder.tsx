"use client";

import { useEffect, useMemo, useState } from "react";
import * as bitcoin from "bitcoinjs-lib";
import { config } from "@/config";
import { deriveP2WSH } from "@/lib/bitcoin/address";
import { esploraFetch } from "@/lib/bitcoin/esplora";
import { fetchTipHeight } from "@/lib/bitcoin/timelock";
import { useBitcoinWallet } from "@/lib/bitcoin/useBitcoinWallet";
import { errorMessage } from "@/lib/wallet/rejection";
import * as ui from "@/components/ui/styles";
import * as dv from "../styles";
import { buildRungs, inspectSigned, LADDER_SHAPE, type LadderInput, type Rung, type Shape } from "./ladder";
import { reportMarkdown, type RungResult, type Run } from "./report";
import { signBatch, signOne, type Answer } from "./requests";

const STORE = "writz:spike-509";
const DEPOSIT_SATS = 8_000;
/** Inside the contract's window, and about eight days until the borrower's key alone can take the BTC back. */
const TIMELOCK_MARGIN = 1_200;
/** The P2WSH keeper script of the #503 vectors: not an address Xverse knows. */
const KEEPER_SCRIPT = "00208e7188a7aea14a0b97ed4fab0392a20af6d027150d053dec9ad4920afc3fb2df";
const MADE_UP = { txid: "11".repeat(32), vout: 0, valueSats: DEPOSIT_SATS, timelockHeight: 900_000 };

interface Lock {
  pubkey: string;
  timelockHeight: number;
  txid: string | null;
  vout: number;
  valueSats: number;
}
interface Saved {
  lock: Lock | null;
  runs: Run[];
}

const SHAPES: { label: string; shape: Shape }[] = [
  { label: "Ladder as built (v3, anchor)", shape: LADDER_SHAPE },
  { label: "v2, anchor", shape: { version: 2, anchor: true } },
  { label: "v3, no anchor", shape: { version: 3, anchor: false } },
  { label: "v2, no anchor", shape: { version: 2, anchor: false } },
];

function result(rung: Rung, answer: Answer, ms: number, pubkey: string): RungResult {
  return {
    index: rung.index,
    ms,
    error: answer.error,
    inspection: answer.psbt === null ? null : inspectSigned(rung, answer.psbt, pubkey),
  };
}

export function XverseLadder() {
  const w = useBitcoinWallet();
  const [saved, setSaved] = useState<Saved | null>(null);
  const [useReal, setUseReal] = useState(false);
  const [shapeIndex, setShapeIndex] = useState(0);
  const [pastedTxid, setPastedTxid] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.resolve().then(() => {
      let stored: Saved = { lock: null, runs: [] };
      try {
        stored = (JSON.parse(localStorage.getItem(STORE) ?? "null") as Saved | null) ?? stored;
      } catch {
        // Unreadable: start empty.
      }
      setSaved(stored);
      setUseReal(Boolean(stored.lock?.txid));
    });
  }, []);
  useEffect(() => {
    if (saved) localStorage.setItem(STORE, JSON.stringify(saved));
  }, [saved]);

  const pubkey = w.kind === "xverse" ? w.btcPubkey : null;
  const address = w.kind === "xverse" ? w.btcAddress : null;
  const protocolPubkey = config.bitcoin.protocolPubkey;
  const lock = saved?.lock ?? null;
  const otherAccount = Boolean(lock && pubkey && lock.pubkey !== pubkey);
  const real = useReal && Boolean(lock?.txid) && !otherAccount;
  const lockAddress = lock ? deriveP2WSH(protocolPubkey, lock.pubkey, lock.timelockHeight).address : null;

  const input = useMemo<LadderInput | null>(() => {
    if (!pubkey || !protocolPubkey) return null;
    const payoutScript = bitcoin.payments.p2wpkh({ pubkey: Buffer.from(pubkey, "hex") }).output!.toString("hex");
    const from = real && lock?.txid ? { txid: lock.txid, vout: lock.vout, valueSats: lock.valueSats, timelockHeight: lock.timelockHeight } : MADE_UP;
    return { ...from, userPubkey: pubkey, protocolPubkey, keeperScript: KEEPER_SCRIPT, payoutScript };
  }, [pubkey, protocolPubkey, real, lock]);
  const shape = SHAPES[shapeIndex]!.shape;
  const rungs = useMemo(() => (input ? buildRungs(input, shape) : []), [input, shape]);

  const act = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const setLock = (next: Lock) => setSaved((s) => ({ runs: s?.runs ?? [], lock: next }));
  /** Adds the run, or updates it while it is still going, so a reload half way keeps the rungs already signed. */
  const record = (id: number, run: Omit<Run, "id" | "prompts" | "notes" | "shape" | "funded">) =>
    setSaved((s) => {
      const runs = s?.runs ?? [];
      const before = runs.find((r) => r.id === id);
      const next: Run = { prompts: "", notes: "", ...before, ...run, id, shape, funded: real };
      return { lock: s?.lock ?? null, runs: before ? runs.map((r) => (r.id === id ? next : r)) : [...runs, next] };
    });
  const nextId = (saved?.runs.length ?? 0) + 1;
  const edit = (id: number, patch: Partial<Run>) =>
    setSaved((s) => s && { ...s, runs: s.runs.map((r) => (r.id === id ? { ...r, ...patch } : r)) });

  const prepare = () =>
    act("Reading the Signet tip", async () => {
      const tip = await fetchTipHeight(config.bitcoin.apiUrl);
      setLock({ pubkey: pubkey!, timelockHeight: tip + TIMELOCK_MARGIN, txid: null, vout: 0, valueSats: DEPOSIT_SATS });
    });

  const locate = async (base: Lock, txid: string) => {
    const script = deriveP2WSH(protocolPubkey, base.pubkey, base.timelockHeight).scriptPubKey.toString("hex");
    for (let attempt = 0; attempt < 10; attempt++) {
      const res = await esploraFetch(`${config.bitcoin.apiUrl}/tx/${txid}`);
      if (res.ok) {
        const tx = (await res.json()) as { vout: { scriptpubkey: string; value: number }[] };
        const vout = tx.vout.findIndex((o) => o.scriptpubkey === script);
        if (vout < 0) throw new Error("That transaction does not pay the test deposit address.");
        setLock({ ...base, txid, vout, valueSats: tx.vout[vout]!.value });
        setUseReal(true);
        return;
      }
      await new Promise((r) => setTimeout(r, 3_000));
    }
    throw new Error(`Not on the explorer yet. Paste the txid again in a minute: ${txid}`);
  };

  const fund = () =>
    act("Waiting for the Xverse transfer", async () => {
      const txid = await w.sendBtc(lockAddress!, DEPOSIT_SATS);
      setPastedTxid(txid);
      await locate(lock!, txid);
    });

  /** One request per rung, stopping at the first refusal, as the deposit would. */
  const runOneByOne = (count: number) =>
    act("Signing one by one", async () => {
      const started = performance.now();
      const results: RungResult[] = [];
      for (const rung of rungs.slice(0, count)) {
        setBusy(`Rung ${rung.index + 1} of ${count}: answer in Xverse`);
        const t = performance.now();
        const answer = await signOne(rung, address!);
        results.push(result(rung, answer, performance.now() - t, pubkey!));
        record(nextId, { method: "signPsbt", asked: count, totalMs: performance.now() - started, results: [...results] });
        if (answer.error !== null) break;
      }
    });

  const runBatch = () =>
    act("Signing as one batch: answer in Xverse", async () => {
      const started = performance.now();
      const answers = await signBatch(rungs, address!);
      const totalMs = performance.now() - started;
      record(nextId, {
        method: "signMultipleTransactions",
        asked: rungs.length,
        totalMs,
        results: rungs.map((rung, i) => result(rung, answers[i]!, totalMs / rungs.length, pubkey!)),
      });
    });

  if (!saved) return null;
  const off = busy !== null;
  const btn = ui.btn("line", "sm");
  const field = "min-h-11 px-3 bg-transparent border border-line text-heading text-[15px]";

  return (
    <div className={dv.page}>
      <header className={dv.head}>
        <h1>Xverse ladder spike</h1>
        <p>Asks Xverse on Signet to sign the 10 liquidation transactions of one deposit, and checks every signature. Issue #509, not for merge.</p>
        <p role="status">{busy ?? "Ready"}</p>
        {(error ?? w.error) && <p role="alert">{error ?? w.error}</p>}
        {!protocolPubkey && <p role="alert">Set NEXT_PUBLIC_PROTOCOL_BTC_PUBKEY in .env.local.</p>}
      </header>

      <section className={dv.group}>
        <h2>1. Account</h2>
        {address ? (
          <p className="wrap-anywhere">
            <span className="mono">{address}</span> <br />
            <span className="mono">{pubkey}</span>
          </p>
        ) : (
          <p>Set Xverse to Signet, then connect.</p>
        )}
        <div className={dv.areas}>
          <button type="button" className={btn} disabled={off || w.connecting} onClick={() => void w.connect()}>
            {address ? "Connect another account" : "Connect Xverse"}
          </button>
        </div>
      </section>

      <section className={dv.group}>
        <h2>2. Deposit output</h2>
        <p>
          A made-up output is enough for a first look. The run that counts needs a real one: {DEPOSIT_SATS.toLocaleString("en-US")} Signet sats locked
          to the Writz script. This never registers a loan. You can spend them with your key alone after the timelock.
        </p>
        {lock && (
          <p className="wrap-anywhere">
            Address <span className="mono">{lockAddress}</span>, timelock {lock.timelockHeight}.{" "}
            {lock.txid ? (
              <>
                Funded: <span className="mono">{`${lock.txid}:${lock.vout}`}</span>, {lock.valueSats} sats.
              </>
            ) : (
              "Not funded yet."
            )}
          </p>
        )}
        {otherAccount && <p role="alert">This deposit belongs to another Xverse account. Connect that one to use it.</p>}
        <div className={dv.areas}>
          {!lock && (
            <button type="button" className={btn} disabled={off || !pubkey || !protocolPubkey} onClick={() => void prepare()}>
              Create the deposit address
            </button>
          )}
          {lock && !lock.txid && (
            <button type="button" className={btn} disabled={off || !pubkey || otherAccount} onClick={() => void fund()}>
              Send {DEPOSIT_SATS.toLocaleString("en-US")} sats with Xverse
            </button>
          )}
        </div>
        {lock && !lock.txid && (
          <div className="flex flex-wrap gap-2">
            <input
              className={ui.cx("mono grow", field)}
              aria-label="Funding txid"
              placeholder="Or paste the funding txid"
              value={pastedTxid}
              onChange={(e) => setPastedTxid(e.target.value.trim())}
            />
            <button
              type="button"
              className={btn}
              disabled={off || !/^[0-9a-f]{64}$/i.test(pastedTxid)}
              onClick={() => void act("Looking for the output", () => locate(lock, pastedTxid.toLowerCase()))}
            >
              Use this txid
            </button>
          </div>
        )}
        {lock?.txid && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={useReal} disabled={off} onChange={(e) => setUseReal(e.target.checked)} /> Spend the real deposit
          </label>
        )}
      </section>

      <section className={dv.group}>
        <h2>3. Sign</h2>
        <p>Signing now: {real ? "the real deposit" : "a made-up output"}. If the ladder as built is refused, the other shapes show which part Xverse refuses.</p>
        <label className="flex flex-wrap items-center gap-2">
          Shape
          <select className={field} value={shapeIndex} disabled={off} onChange={(e) => setShapeIndex(Number(e.target.value))}>
            {SHAPES.map((s, i) => (
              <option key={s.label} value={i}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <div className={dv.areas}>
          <button type="button" className={btn} disabled={off || !rungs.length} onClick={() => void runOneByOne(1)}>
            Sign rung 0 only
          </button>
          <button type="button" className={btn} disabled={off || !rungs.length} onClick={() => void runOneByOne(rungs.length)}>
            Sign all, one request each
          </button>
          <button type="button" className={btn} disabled={off || !rungs.length} onClick={() => void runBatch()}>
            Sign all as one batch
          </button>
        </div>
        {rungs.length > 0 && (
          <details>
            <summary>What each rung pays, to compare with the prompt</summary>
            <ul className="mono text-[13px] wrap-anywhere">
              {rungs.map((r) => (
                <li key={r.index}>
                  {r.index}: keeper {r.keeperSats}, back to you {r.remainderSats}, txid {r.txid}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <section className={dv.group}>
        <h2>4. Results</h2>
        {saved.runs.length === 0 && <p>No runs yet.</p>}
        {saved.runs.map((run) => (
          <article key={run.id} className="flex flex-col gap-2 py-3">
            <h3 className="font-semibold">
              Run {run.id}: {run.method}, v{run.shape.version}, {run.shape.anchor ? "anchor" : "no anchor"}, {run.funded ? "real" : "made-up"} output:{" "}
              {run.results.filter((r) => r.inspection?.ok).length} of {run.asked} valid in {(run.totalMs / 1000).toFixed(1)} s
            </h3>
            <ul className="mono text-[13px] wrap-anywhere">
              {run.results.map((r) => (
                <li key={r.index}>
                  {r.index}: {r.error ?? r.inspection?.problem ?? "ok"}
                  {r.inspection?.sig65 && (
                    <>
                      {" "}
                      {r.inspection.sig65} recovers {r.inspection.recoveredPubkey}
                    </>
                  )}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <input
                className={field}
                aria-label={`Prompts seen in run ${run.id}`}
                placeholder="Prompts seen"
                inputMode="numeric"
                value={run.prompts}
                onChange={(e) => edit(run.id, { prompts: e.target.value })}
              />
              <input
                className={ui.cx("grow", field)}
                aria-label={`Notes on run ${run.id}`}
                placeholder="Warnings, amounts and addresses Xverse showed"
                value={run.notes}
                onChange={(e) => edit(run.id, { notes: e.target.value })}
              />
            </div>
          </article>
        ))}
        {saved.runs.length > 0 && address && (
          <div className={dv.areas}>
            <button
              type="button"
              className={btn}
              onClick={() => void act("Copying", () => navigator.clipboard.writeText(reportMarkdown(saved.runs, address, real ? input : null)))}
            >
              Copy the report for #509
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

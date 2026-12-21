"use client";

import { useState, type ReactNode } from "react";
import { config, LENDING_ENABLED } from "@/config";
import { stellarContractUrl } from "@/lib/explorer";
import { formatUsdc, shortAddress } from "@/lib/borrow/journey";
import { networkName } from "@/lib/wallet/precheck";
import { ExternalLink } from "@/components/ui";
import { useMockWorld } from "@/components/ui/hooks";
import { Enter } from "@/components/ui/entrance";
import { Hero } from "@/components/funds/parts";
import { mockProtocolData, type ProtocolData } from "./model";
import * as ui from "@/components/ui/styles";
import * as fu from "@/components/funds/styles";
import * as pr from "./styles";

const STELLAR = networkName(config.networkPassphrase);
const contractUrl = stellarContractUrl;

function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
}

function Unavailable() {
  return <p className={ui.cx(ui.hint, pr.blockHint)}>Unavailable right now. Refresh in a minute.</p>;
}

function Block({ title, at, step, className, children }: { title: string; at: number; step: 2 | 3; className?: string; children: ReactNode }) {
  const id = `pr-${title.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <Enter as="section" name={id} step={step} className={ui.cx(pr.block, className)} aria-labelledby={id}>
      <div className={pr.blockHead}>
        <h2 id={id} className={pr.h2}>
          {title}
        </h2>
        <span className={pr.at}>Updated {clock(at)}</span>
      </div>
      {children}
    </Enter>
  );
}

function Figure({ label, value, unit, text }: { label: string; value: string; unit?: string; text?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={fu.tileValue}>
        <span className={text ? pr.text : ui.cx("mono", fu.tileFigure)}>{value}</span>
        {unit ? <span className={fu.tileUnit}> {unit}</span> : null}
      </dd>
    </div>
  );
}

const CONTRACTS = (
  LENDING_ENABLED
    ? [
        { label: "Writz lend", id: config.contracts.writzLend },
        { label: "Bitcoin SPV", id: config.contracts.bitcoinSpv },
        { label: "USDC token", id: config.contracts.usdcToken },
      ]
    : []
).filter((c) => c.id);

export function ProtocolView({ data: server }: { data: ProtocolData }) {
  const world = useMockWorld();
  const [now] = useState(() => Date.now());
  const d = world ? mockProtocolData(world, now) : server;
  // No borrow pool on a deploy without lending: its block is left out, not shown as failed.
  const pool = LENDING_ENABLED ? d.pool : null;
  const allFailed = pool !== null && pool.kind === "failed";

  return (
    <div className={fu.page}>
      <Enter as="header" name="head">
        <h1 className={fu.h1}>Protocol</h1>
        <p className={fu.lede}>
          {LENDING_ENABLED ? `Live reads from ${STELLAR}.` : `Lending is not yet open on ${STELLAR}.`}
        </p>
      </Enter>

      {allFailed ? (
        <div className={fu.stale}>
          <p className={ui.note("warning")} data-tone="warning">
            <span className={ui.noteLabel("warning")}>Unavailable</span>
            <span>Can&apos;t read {STELLAR} right now. Refresh in a minute.</span>
          </p>
        </div>
      ) : null}

      <div className={pr.grid}>
        {pool ? (
        <Block title="Borrow pool" at={d.at} step={2}>
          {pool.kind === "ok" ? (
            <>
              <Hero label="Available to borrow" value={{ kind: "ok", value: pool.value.available }} unit="USDC" />
              <dl className={fu.tiles}>
                <Figure label="Supplied by lenders" value={formatUsdc(pool.value.totalSupplied)} unit="USDC" />
                <Figure label="Borrowed across all open loans" value={formatUsdc(pool.value.totalBorrowed)} unit="USDC" />
              </dl>
            </>
          ) : (
            <Unavailable />
          )}
        </Block>
        ) : null}
      </div>

      {CONTRACTS.length > 0 ? (
      <Enter as="section" name="contracts" step={4} className={ui.cx(pr.block, pr.wide)} aria-labelledby="pr-contracts">
        <div className={pr.blockHead}>
          <h2 id="pr-contracts" className={pr.h2}>
            Contracts on {STELLAR}
          </h2>
        </div>
        <dl className={pr.contracts}>
          {CONTRACTS.map((c) => (
            <div key={c.label}>
              <dt>{c.label}</dt>
              <dd>
                <ExternalLink href={contractUrl(c.id)} className={ui.monoLink}>
                  {shortAddress(c.id, 8, 8)}
                </ExternalLink>
              </dd>
            </div>
          ))}
        </dl>
      </Enter>
      ) : null}
    </div>
  );
}

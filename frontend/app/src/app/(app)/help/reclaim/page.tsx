import type { Metadata } from "next";
import { RECLAIM_DOCS_URL } from "@/lib/links";
import { ExternalLink } from "@/components/ui";
import { Enter } from "@/components/ui/entrance";
import { ReclaimLoans } from "@/components/reclaim/ReclaimLoans";
import * as ui from "@/components/ui/styles";
import * as fu from "@/components/funds/styles";
import * as rc from "@/components/reclaim/styles";

export const metadata: Metadata = {
  title: "Reclaim your BTC without Writz | Writz",
  alternates: { canonical: "/help/reclaim" },
};

const STEPS = [
  ["Wait for the timelock", "Bitcoin has to reach your loan's timelock block. Before that, the network rejects the reclaim."],
  ["Gather the details", "Take the deposit's details from your loan backup and have your Bitcoin key ready."],
  ["Build and sign", "Use the reference script from the docs with your key. Don't build it by hand in a generic wallet: one wrong setting gets it rejected."],
  ["Broadcast and check", "Send the signed transaction and follow it on mempool until it confirms."],
] as const;

export default function ReclaimHelp() {
  return (
    <article className={rc.page}>
      <Enter as="header" name="head">
        <h1 className={rc.h1}>How to reclaim your BTC without Writz</h1>
        <p className={fu.lede}>
          For when Writz is gone or won&apos;t co-sign. While Writz works, repay and release from your loan page instead.
        </p>
      </Enter>

      <div className={rc.grid}>
        <Enter as="section" name="lock" step={2} className={rc.lock} aria-labelledby="rc-lock">
          <h2 id="rc-lock" className={rc.h2}>
            What the lock is
          </h2>
          <p className={rc.lead}>
            Your BTC sits in a Bitcoin address that two keys control: yours and Writz&apos;s. Together they release it when you
            repay. After your loan&apos;s timelock block, your key alone can move it.
          </p>
        </Enter>

        <Enter as="section" name="when" kind="open" className={ui.cx("cut", rc.when)} aria-labelledby="rc-when">
          <h2 id="rc-when" className={rc.h2}>
            When
          </h2>
          <p>Each loan has its own timelock block, set when you deposited. Your loans on this device:</p>
          <ReclaimLoans />
        </Enter>

        <Enter as="section" name="need" step={3} className={rc.need} aria-labelledby="rc-need">
          <h2 id="rc-need" className={rc.h2}>
            What you need
          </h2>
          <ul className={ui.cx(ui.need, rc.needList)}>
            <li>
              <b>Your Bitcoin wallet&apos;s key</b>, the one that made the deposit. Writz cannot recover it.
            </li>
            <li>
              <b>The deposit&apos;s details</b>: lock address, transaction ID and output, amount and timelock block. Your loan
              backup has them; download it from the Wallets menu. For a removed deposit, use Download details on its card.
            </li>
            <li>
              <b>A computer that can run the reference script</b> in the docs.
            </li>
          </ul>
        </Enter>
      </div>

      <Enter as="section" name="steps" step={4} className={rc.stepsWrap} aria-labelledby="rc-steps">
        <h2 id="rc-steps" className={rc.h2}>
          Steps
        </h2>
        <ol className={rc.steps}>
          {STEPS.map(([title, body], i) => (
            <li key={title}>
              <span className={ui.cx(rc.stepN, "mono")} aria-hidden="true">
                {String(i + 1).padStart(2, "0")}
              </span>
              <h3 className={rc.h3}>{title}</h3>
              <p>{body}</p>
            </li>
          ))}
        </ol>
        <p className={ui.hint}>There is no in-app reclaim yet; the script in the docs is the way to do it today.</p>
        <ExternalLink href={RECLAIM_DOCS_URL} className={fu.textLink}>
          Reference script and checks in the docs
        </ExternalLink>
      </Enter>
    </article>
  );
}

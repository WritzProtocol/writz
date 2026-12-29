import { describe, expect, it } from "bun:test";
import { WritzLendError } from "@/lib/contracts/writzLendGenerated";
import { SignatureRejectedError } from "@/lib/wallet/rejection";
import { AccountUnfundedError, LowXlmError, WrongNetworkError } from "@/lib/wallet/precheck";
import { XverseError } from "@/lib/bitcoin/xverse";
import { PositionAlreadyExistsError } from "@/lib/flow/pendingDeposit";
import { BitcoinSpvError } from "./contract";
import { describeError, humanizeError, type ErrorContext, type FriendlyError } from "./index";

const code = (n: number) => new Error(`Transaction simulation failed: "HostError: Error(Contract, #${n})"`);

function text(e: FriendlyError): string {
  return [e.headline, e.safety, e.action].filter(Boolean).join(" ");
}

const SAMPLES: [unknown, ErrorContext?][] = [
  ...Object.keys(WritzLendError).map((n) => [code(Number(n)), { flow: "borrow" }] as [unknown, ErrorContext]),
  ...Object.values(BitcoinSpvError).map(({ message }) => [new Error(message), { flow: "deposit" }] as [unknown, ErrorContext]),
  [new SignatureRejectedError("stellar", "Freighter")],
  [new WrongNetworkError("Public Global Stellar Network ; September 2015", "Freighter")],
  [new AccountUnfundedError()],
  [new LowXlmError(100n, 0n)],
  [new XverseError("Internal error"), { flow: "release" }],
  [new Error("NEXT_PUBLIC_RELAYER_URL not configured"), { flow: "release" }],
  [new Error("Relayer unreachable"), { flow: "release" }],
  [new Error("Relayer error 502")],
  [new Error("ReleaseNotCosigned"), { flow: "release" }],
  [new Error("ReleaseMismatch: recipient"), { flow: "release" }],
  [new Error("LoanNotRepaid"), { flow: "release" }],
  [new Error("PositionNotFound"), { flow: "borrow" }],
  [new PositionAlreadyExistsError("GOTHER", "GOWNER"), { flow: "deposit" }],
  [new PositionAlreadyExistsError("GOWNER", "GOWNER"), { flow: "deposit" }],
  [new Error("Broadcast failed: bad-txns")],
  [new Error("TxLockBusy")],
  [new Error("SubmissionThrottled")],
  [new Error("ConfirmationTimedOut")],
  [new Error('Transaction rejected by the network: {"result":"tx_failed"}')],
  [new Error("Transaction failed on-chain: AAAA")],
  [new Error("Request failed with status code 503")],
  [new Error("something nobody planned for")],
];

describe("every message follows the copy rules", () => {
  it("has a headline, never shows the raw text as the message, and avoids banned forms", () => {
    for (const [error, ctx] of SAMPLES) {
      const e = describeError(error, ctx);
      const shown = text(e);
      expect(e.headline.length).toBeGreaterThan(0);
      expect(shown).not.toContain("HostError");
      expect(shown).not.toContain("Error(Contract");
      expect(shown).not.toMatch(/[\u2014\u2013~]/);
      expect(shown).not.toMatch(/\b(Soroban|nullifier|commitment|Merkle|we)\b/i);
      expect(e.raw.length).toBeGreaterThan(0);
    }
  });
});

describe("contract codes route through the deployed variant", () => {
  it("reads a bare code as writz-lend on borrower flows", () => {
    const e = describeError(code(10), { flow: "borrow" });
    expect(e.contract).toEqual({ contract: "writz-lend", code: 10, variant: "ExceedsCollateralRatio" });
    expect(e.headline).toContain("150% borrow limit");
  });

  it("maps #13 to the withdraw-limit message with the caller's balance on the Lend tab", () => {
    const e = describeError(code(13), { flow: "withdraw", ownBalanceUsdc: "250" });
    expect(e.contract).toEqual({ contract: "writz-lend", code: 13, variant: "InsufficientSupply" });
    expect(text(e)).toBe("Your balance is 250 USDC. No USDC moved. Enter that or less.");
  });

  it("words InsufficientLiquidity for borrowing and for withdrawing", () => {
    expect(describeError(code(11), { flow: "borrow", availableUsdc: "40" }).headline).toBe(
      "The pool has 40 USDC available right now.",
    );
    expect(describeError(code(11), { flow: "withdraw", availableUsdc: "40" }).headline).toContain(
      "Only 40 USDC can be withdrawn now",
    );
  });

  it("tells a repay that overshot the debt to refresh, not to enter less", () => {
    const e = describeError(code(12), { flow: "repay" });
    expect(e.contract?.variant).toBe("RepayExceedsDebt");
    expect(e.action).toContain("Refresh");
  });

  it("names a stale oracle price as a price problem", () => {
    expect(describeError(code(19), { flow: "borrow" }).headline).toBe("The BTC price is unavailable right now.");
  });

  it("falls back for a code the deployed table doesn't have, keeping the code for support", () => {
    const e = describeError(code(99), { flow: "borrow" });
    expect(e.headline).toBe("Something went wrong and the action may not have gone through.");
    expect(e.contract?.code).toBe(99);
  });

  it("tells a depositor whose key proof is refused to connect the wallet that sent the deposit", () => {
    const e = describeError(code(25), { flow: "deposit" });
    expect(e.contract?.variant).toBe("InvalidKeyProof");
    expect(text(e)).toBe(
      "The Bitcoin signature doesn't match the key this deposit is locked to. Nothing changed. Your BTC is safe in its lock. Connect the Bitcoin wallet that sent this deposit, then try again.",
    );
  });

  it("names Paused on the borrower and the lender flows", () => {
    expect(describeError(code(17), { flow: "borrow" }).headline).toBe("Writz is paused for maintenance.");
    const lend = describeError(code(17), { flow: "lend" });
    expect(lend.headline).toBe("Writz is paused for maintenance.");
    expect(lend.contract?.variant).toBe("Paused");
  });
});

describe("a Bitcoin transaction that already backs a position", () => {
  const SAME = "This Bitcoin transaction is already recorded as a deposit. Your BTC is safe in its lock. Select Find my loans to load it.";
  const OTHER =
    "This Bitcoin transaction already backs another wallet's deposit. Your BTC stays in its lock, and your key alone can spend it after its lock date. Reclaim it after that date, then deposit again in a Bitcoin transaction of its own.";

  it("sends the wallet that made the deposit to Find my loans", () => {
    expect(text(describeError(new PositionAlreadyExistsError("GOWNER", "GOWNER"), { flow: "deposit" }))).toBe(SAME);
    expect(text(describeError(code(7), { flow: "deposit" }))).toBe(SAME);
  });

  it("tells another wallet its BTC stays locked until the lock date, with a support route", () => {
    const e = describeError(new PositionAlreadyExistsError("GOTHER", "GOWNER"), { flow: "deposit" });
    expect(text(e)).toBe(OTHER);
    expect(e.report).toBe("always");
    expect(humanizeError(new PositionAlreadyExistsError("GOTHER", "GOWNER"))).toContain(
      "Report it on GitHub: https://github.com/WritzProtocol/writz/issues.",
    );
  });

  it("keeps the contract failure behind a rejected deposit", () => {
    const raw = code(7).message;
    const e = describeError(new PositionAlreadyExistsError("GOTHER", "GOWNER", raw), { flow: "deposit" });
    expect(text(e)).toBe(OTHER);
    expect(e.raw).toBe(raw);
    expect(e.contract).toEqual({ contract: "writz-lend", code: 7, variant: "PositionAlreadyExists" });
  });
});

describe("wallet and account messages", () => {
  it("names the wallet that was declined", () => {
    expect(text(describeError(new SignatureRejectedError("bitcoin", "Xverse")))).toBe(
      "You declined in Xverse. Nothing was sent. Sign again when you're ready.",
    );
  });

  it("names both networks for a wallet on the wrong one", () => {
    const e = describeError(new WrongNetworkError("Public Global Stellar Network ; September 2015", "Freighter"));
    expect(e.headline).toBe("Your wallet is on Stellar mainnet. Writz runs on Stellar testnet.");
    expect(e.action).toBe("Switch network in Freighter, then try again.");
  });

  it("offers Friendbot for an unfunded account and for low XLM", () => {
    for (const error of [new AccountUnfundedError(), new Error("Account not found: GABC"), new LowXlmError(1n, 0n)]) {
      expect(describeError(error).link?.label).toBe("Fund with Friendbot");
    }
    expect(describeError(new Error("tx_insufficient_balance")).headline).toBe("Not enough XLM for this transaction.");
  });

  it("does not show raw Xverse text", () => {
    const e = describeError(new XverseError("Internal error"), { flow: "release" });
    expect(text(e)).toBe("Xverse didn't respond. Your BTC is still locked. Open Xverse and try again.");
  });
});

describe("support route", () => {
  it("adds the GitHub link to the plain-text form", () => {
    expect(humanizeError(new Error("ReleaseMismatch: recipient"), { flow: "release" })).toContain(
      "Report it on GitHub: https://github.com/WritzProtocol/writz/issues.",
    );
    expect(humanizeError(new Error("ReleaseNotCosigned"))).toContain("If it keeps happening, report it on GitHub");
  });

  it("uses read wording for failed page loads", () => {
    expect(text(describeError(new Error("socket hang up"), { flow: "read" }))).toBe(
      "Can't reach Stellar testnet right now. Your funds are not affected. Try again in a minute.",
    );
  });
});

import { describe, expect, it } from "bun:test";
import { testnetResetNoticeShown } from "./TestnetResetNotice";

const OLD = "CBI4AGULYDCCNYHKAC5HBCIF7X3YEZCYFXLYVLQWUOKPLXWO7LJCKG4Q";
const AFTER = Date.UTC(2026, 11, 16, 17, 0);

describe("testnetResetNoticeShown", () => {
  it("shows on testnet from the reset while the build still points at the old contract", () => {
    expect(testnetResetNoticeShown("testnet", OLD, AFTER)).toBe(true);
  });
  it("stays hidden before the reset", () => {
    expect(testnetResetNoticeShown("testnet", OLD, AFTER - 1)).toBe(false);
  });
  it("hides once the build points at a new contract", () => {
    expect(testnetResetNoticeShown("testnet", "CNEWCONTRACT", AFTER)).toBe(false);
  });
  it("never shows off testnet", () => {
    expect(testnetResetNoticeShown("local", OLD, AFTER)).toBe(false);
    expect(testnetResetNoticeShown("mainnet", OLD, AFTER)).toBe(false);
  });
});

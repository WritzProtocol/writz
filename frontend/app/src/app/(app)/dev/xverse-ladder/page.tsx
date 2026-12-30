import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { config } from "@/config";
import { UI_MOCK } from "@/lib/mock/gate";
import { XverseLadder } from "./XverseLadder";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Xverse ladder spike | Writz",
  robots: { index: false, follow: false },
};

export default function DevXverseLadder() {
  if (!UI_MOCK || config.bitcoin.network !== "signet") notFound();
  return <XverseLadder />;
}

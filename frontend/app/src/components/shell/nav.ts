import { LENDING_ENABLED } from "@/config";

export type NavId = "home" | "borrow" | "lend" | "protocol";

type NavItem = { id: NavId; label: string; href: string };

const PROTOCOL: NavItem[] = [
  { id: "home", label: "Home", href: "/" },
  { id: "borrow", label: "Borrow", href: "/borrow/new" },
  { id: "lend", label: "Lend", href: "/lend" },
];

/** The main nav for this deploy. Home is the loans dashboard, so a deploy
 * without lending (mainnet, until the audit) has none: its `/` redirects to
 * `/protocol`, which the rail always links. */
export function navFor(lending: boolean): NavItem[] {
  return lending ? PROTOCOL : [];
}

export const NAV_MAIN = navFor(LENDING_ENABLED);

const under = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`);

/** The nav item a route marks with aria-current. A loan belongs to Home; Borrow means starting a new one. */
export function currentNav(pathname: string): NavId | null {
  if (pathname === "/" || under(pathname, "/loans")) return "home";
  if (under(pathname, "/borrow")) return "borrow";
  if (under(pathname, "/lend")) return "lend";
  if (under(pathname, "/protocol")) return "protocol";
  return null;
}

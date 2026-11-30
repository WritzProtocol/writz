/** The Xverse account this browser last connected, kept so a reload does not ask to connect again. Public data only. */
export interface XverseSession {
  address: string;
  pubkey: string;
}

const keyFor = (network: string) => `writz:xverse:${network}`;

export function loadXverseSession(storage: Storage | null, network: string): XverseSession | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(keyFor(network));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as XverseSession).address === "string" &&
      typeof (parsed as XverseSession).pubkey === "string" &&
      /^[0-9a-f]{66}$/i.test((parsed as XverseSession).pubkey)
    ) {
      const { address, pubkey } = parsed as XverseSession;
      return { address, pubkey };
    }
  } catch {
    // A corrupt entry is dropped below.
  }
  clearXverseSession(storage, network);
  return null;
}

export function saveXverseSession(storage: Storage | null, network: string, session: XverseSession): void {
  try {
    storage?.setItem(keyFor(network), JSON.stringify({ address: session.address, pubkey: session.pubkey }));
  } catch {
    // Storage full or blocked: the connection still works for this page.
  }
}

export function clearXverseSession(storage: Storage | null, network: string): void {
  try {
    storage?.removeItem(keyFor(network));
  } catch {
    // Nothing to clear.
  }
}

use soroban_sdk::Bytes;

/// Whether `raw_tx` has the shape of a coinbase in the non-witness
/// serialization: not 64 bytes long, an input count of exactly one (byte 4,
/// where a witness serialization has its `0x00` marker), and that input's
/// previous outpoint null (32 zero bytes, then index `0xFFFFFFFF`).
///
/// Nothing after the outpoint is parsed: the txid commits to the rest.
pub fn has_coinbase_shape(raw_tx: &Bytes) -> bool {
    if raw_tx.len() == 64 || raw_tx.len() < 41 {
        return false;
    }
    if raw_tx.get_unchecked(4) != 0x01 {
        return false;
    }
    (5..37).all(|i| raw_tx.get_unchecked(i) == 0x00) && (37..41).all(|i| raw_tx.get_unchecked(i) == 0xff)
}

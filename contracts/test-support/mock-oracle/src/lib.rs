//! A BTC/USD oracle with the two calls `writz-lend` reads from Reflector, and
//! a price anyone can set. `scripts/deploy/e2e_local.mjs` deploys it on a
//! local network to borrow and liquidate. Never deploy it anywhere else.
#![no_std]

use soroban_sdk::{contract, contractimpl, contracttype, symbol_short, Address, Env, Symbol};

const PRICE: Symbol = symbol_short!("price");

/// Same shape as Reflector's `Asset`.
#[contracttype]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// Same shape as Reflector's `PriceData`.
#[contracttype]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contract]
pub struct MockOracle;

#[contractimpl]
impl MockOracle {
    /// Sets the price, in whole dollars.
    pub fn set_usd(env: Env, usd: u32) {
        env.storage().instance().set(&PRICE, &usd);
    }

    /// The price set, always fresh, or `None` before the first one.
    pub fn lastprice(env: Env, _asset: Asset) -> Option<PriceData> {
        let usd: u32 = env.storage().instance().get(&PRICE)?;
        let price = i128::from(usd) * 10i128.pow(Self::decimals());
        Some(PriceData { price, timestamp: env.ledger().timestamp() })
    }

    pub fn decimals() -> u32 {
        14
    }
}

//! Every role of the pool held by a contract account that signs with ML-DSA-65
//! (FIPS 204), a post-quantum scheme. The pool only calls `require_auth`, so
//! the account decides how it is authorized; these tests keep it that way.
//! Authorization is real here: entries are signed and the account checks them.
//!
//! Each test runs twice: the ML-DSA key alone, and together with an Ed25519
//! key that must sign too.

use ed25519_dalek::{Signer as _, SigningKey};
use ml_dsa::{ExpandedSigningKey, MlDsa65};
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contracttype,
    crypto::Hash,
    testutils::MockAuthInvoke,
    xdr::{self, Limits, WriteXdr},
    Error, IntoVal, TryIntoVal, Val,
};

use super::*;

#[contracttype]
#[derive(Clone)]
pub struct AccountKeys {
    pub ed25519: Option<BytesN<32>>,
    pub ml_dsa: BytesN<1952>,
}

#[contracttype]
#[derive(Clone)]
pub struct AccountSignature {
    pub ed25519: Option<BytesN<64>>,
    pub ml_dsa: BytesN<3309>,
}

/// The smallest account that needs every key it holds. Not a wallet: it has no
/// rotation and no recovery.
#[contract]
struct MlDsaAccount;

#[contractimpl]
impl MlDsaAccount {
    pub fn __constructor(env: Env, keys: AccountKeys) {
        env.storage().instance().set(&symbol_short!("keys"), &keys);
    }
}

#[contractimpl]
impl CustomAccountInterface for MlDsaAccount {
    type Signature = AccountSignature;
    type Error = Error;

    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: AccountSignature,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let keys: AccountKeys = env.storage().instance().get(&symbol_short!("keys")).unwrap();
        let payload: Bytes = signature_payload.into();
        if let Some(key) = keys.ed25519 {
            env.crypto().ed25519_verify(&key, &payload, &signature.ed25519.unwrap());
        }
        env.crypto().ml_dsa_65_verify(&keys.ml_dsa, &payload, &signature.ml_dsa, &Bytes::new(&env));
        Ok(())
    }
}

struct Holder {
    address: Address,
    ml_dsa: ExpandedSigningKey<MlDsa65>,
    ed25519: Option<SigningKey>,
}

impl Holder {
    /// An account whose keys come from `seed`.
    fn new(env: &Env, seed: u8, hybrid: bool) -> Self {
        let ml_dsa = ExpandedSigningKey::<MlDsa65>::from_seed(&[seed; 32].into());
        let ed25519 = hybrid.then(|| SigningKey::from_bytes(&[seed; 32]));
        let keys = AccountKeys {
            ed25519: ed25519.as_ref().map(|k| BytesN::from_array(env, &k.verifying_key().to_bytes())),
            ml_dsa: BytesN::from_array(env, &ml_dsa.verifying_key().encode().into()),
        };
        Holder { address: env.register(MlDsaAccount, (keys,)), ml_dsa, ed25519 }
    }

    fn sign(&self, env: &Env, payload: &[u8; 32]) -> AccountSignature {
        AccountSignature {
            ed25519: self.ed25519.as_ref().map(|k| BytesN::from_array(env, &k.sign(payload).to_bytes())),
            ml_dsa: BytesN::from_array(env, &self.ml_dsa.sign_deterministic(payload, b"").unwrap().encode().into()),
        }
    }

    /// Makes `call` twice through `attempt`, which says whether it went
    /// through: with one bit of the ML-DSA signature changed it must be
    /// refused, and with the right signature it must be accepted.
    fn check(&self, env: &Env, call: &MockAuthInvoke, attempt: impl Fn() -> bool) {
        self.authorize_with(env, call, |payload| altered(env, self.sign(env, payload)));
        assert!(!attempt(), "{} accepted an altered signature", call.fn_name);
        self.authorize_with(env, call, |payload| self.sign(env, payload));
        assert!(attempt(), "{} refused the account's own signature", call.fn_name);
    }

    /// Authorizes `call`, and nothing else, for this account.
    fn authorize_with(&self, env: &Env, call: &MockAuthInvoke, sign: impl Fn(&[u8; 32]) -> AccountSignature) {
        // A nonce is used once: take the next one from the test's own counter.
        let nonce_key = symbol_short!("nonce");
        let nonce: i64 = env.as_contract(&self.address, || {
            let next = env.storage().instance().get(&nonce_key).unwrap_or(0i64) + 1;
            env.storage().instance().set(&nonce_key, &next);
            next
        });
        let invocation: xdr::SorobanAuthorizedInvocation = call.into();
        let signature_expiration_ledger = env.ledger().sequence() + 100;
        let preimage = xdr::HashIdPreimage::SorobanAuthorization(xdr::HashIdPreimageSorobanAuthorization {
            network_id: xdr::Hash(env.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger,
            invocation: invocation.clone(),
        });
        let preimage = Bytes::from_slice(env, &preimage.to_xdr(Limits::none()).unwrap());
        let signature: Val = sign(&env.crypto().sha256(&preimage).to_array()).into_val(env);
        env.set_auths(&[xdr::SorobanAuthorizationEntry {
            credentials: xdr::SorobanCredentials::Address(xdr::SorobanAddressCredentials {
                address: (&self.address).into(),
                nonce,
                signature_expiration_ledger,
                signature: signature.try_into_val(env).unwrap(),
            }),
            root_invocation: invocation,
        }]);
    }
}

/// `signature` with one bit of its ML-DSA part changed.
fn altered(env: &Env, mut signature: AccountSignature) -> AccountSignature {
    let mut bytes = signature.ml_dsa.to_array();
    bytes[0] ^= 1;
    signature.ml_dsa = BytesN::from_array(env, &bytes);
    signature
}

fn call<'a>(contract: &'a Address, fn_name: &'a str, args: Vec<Val>, sub_invokes: &'a [MockAuthInvoke<'a>]) -> MockAuthInvoke<'a> {
    MockAuthInvoke { contract, fn_name, args, sub_invokes }
}

#[test]
fn an_ml_dsa_account_lends_and_withdraws() {
    for hybrid in [false, true] {
        let s = setup();
        let (env, pool) = (&s.env, &s.client.address);
        let lender = Holder::new(env, 1, hybrid);
        let amount = 5_000_000_000_i128;
        StellarAssetClient::new(env, &s.usdc).mint(&lender.address, &amount);

        let transfer = [call(&s.usdc, "transfer", (&lender.address, pool, amount).into_val(env), &[])];
        let supply = call(pool, "supply_usdc", (&lender.address, amount).into_val(env), &transfer);
        lender.check(env, &supply, || s.client.try_supply_usdc(&lender.address, &amount).is_ok());
        assert_eq!(s.client.get_supply_balance(&lender.address), amount);

        let withdraw = call(pool, "withdraw_supply", (&lender.address, amount).into_val(env), &[]);
        lender.check(env, &withdraw, || s.client.try_withdraw_supply(&lender.address, &amount).is_ok());
        assert_eq!(s.client.get_supply_balance(&lender.address), 0);
        assert_eq!(TokenClient::new(env, &s.usdc).balance(&lender.address), amount);
    }
}

#[test]
fn an_ml_dsa_account_deposits_and_borrows() {
    for hybrid in [false, true] {
        let mut s = setup();
        s.client.supply_usdc(&s.supplier, &10_000_000_000);
        let borrower = Holder::new(&s.env, 2, hybrid);
        s.depositor = borrower.address.clone();
        let (env, pool) = (&s.env, &s.client.address);

        let (key_sig, ladder) = (sign_deposit(&s), deposit_ladder(&s, &s.raw_tx));
        let args: Vec<Val> = (
            &s.depositor,
            fake_block_hash(env),
            fake_proof(env),
            0u32,
            &s.raw_tx,
            &s.spk,
            TEST_TIMELOCK,
            fake_user_pubkey(env),
            &key_sig,
            payout_spk(env),
            &ladder,
        )
            .into_val(env);
        borrower.check(env, &call(pool, "deposit", args, &[]), || {
            s.client
                .try_deposit(
                    &s.depositor,
                    &fake_block_hash(env),
                    &fake_proof(env),
                    &0u32,
                    &s.raw_tx,
                    &s.spk,
                    &TEST_TIMELOCK,
                    &fake_user_pubkey(env),
                    &key_sig,
                    &payout_spk(env),
                    &ladder,
                )
                .is_ok()
        });

        let outpoint = Outpoint { txid: BytesN::from_array(env, &[0xdeu8; 32]), vout: 0 };
        let amount = 100_000_000_i128;
        let borrow = call(pool, "borrow", (&s.depositor, &outpoint, amount).into_val(env), &[]);
        borrower.check(env, &borrow, || s.client.try_borrow(&s.depositor, &outpoint, &amount).is_ok());
        assert_eq!(TokenClient::new(env, &s.usdc).balance(&s.depositor), amount);
    }
}

#[test]
fn ml_dsa_accounts_hold_the_admin_and_guardian_roles() {
    for hybrid in [false, true] {
        let s = setup();
        let env = &s.env;
        let admin = Holder::new(env, 3, hybrid);
        let guardian = Holder::new(env, 4, hybrid);
        let pool = env.register(
            WritzLendContract,
            (
                admin.address.clone(),
                s.spv.clone(),
                s.usdc.clone(),
                s.oracle.clone(),
                s.keeper.clone(),
                fake_keeper_script(env),
                s.relayer.clone(),
                fake_protocol_pubkey(env),
                MAINNET_MIN_CONFIRMATIONS,
                MAINNET_MIN_DEPOSIT_SATS,
                MAINNET_ENTRY_TTL,
            ),
        );
        let client = WritzLendContractClient::new(env, &pool);

        let role = Some(guardian.address.clone());
        let set_guardian = call(&pool, "set_guardian", (&admin.address, role.clone()).into_val(env), &[]);
        admin.check(env, &set_guardian, || client.try_set_guardian(&admin.address, &role).is_ok());

        let pause = call(&pool, "guardian_pause", (&guardian.address,).into_val(env), &[]);
        guardian.check(env, &pause, || client.try_guardian_pause(&guardian.address).is_ok());

        // The guardian's keys do not sign for the admin.
        let unpause = call(&pool, "set_paused", (&admin.address, false).into_val(env), &[]);
        admin.authorize_with(env, &unpause, |payload| guardian.sign(env, payload));
        assert!(client.try_set_paused(&admin.address, &false).is_err(), "the guardian signed for the admin");
        admin.check(env, &unpause, || client.try_set_paused(&admin.address, &false).is_ok());
    }
}

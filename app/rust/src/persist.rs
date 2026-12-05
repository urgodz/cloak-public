//! Сериализуемые сторы libsignal для персистентности крипто-состояния.
//!
//! Вынесены из `crate::api`, чтобы flutter_rust_bridge не пытался строить мост
//! для их внутренних структур (он мостит только сканируемый `crate::api`).
//! Записи хранятся сериализованными (как в эталоне server/src/signal/refclient.ts),
//! поэтому весь стор тривиально снимается в снапшот (serde/bincode) и
//! поднимается обратно — identity-ключ, сессии и prekey'и переживают рестарт.

use std::collections::HashMap;

use async_trait::async_trait;
use libsignal_protocol::{
    CiphertextMessageType, Direction, GenericSignedPreKey, IdentityChange, IdentityKey,
    IdentityKeyPair, IdentityKeyStore, KyberPreKeyId, KyberPreKeyRecord, KyberPreKeyStore, PreKeyId,
    PreKeyRecord, PreKeyStore, ProtocolAddress, PublicKey, SessionRecord, SessionStore,
    SignalProtocolError, SignedPreKeyId, SignedPreKeyRecord, SignedPreKeyStore,
};
use serde::{Deserialize, Serialize};

/// Результат вызовов libsignal-трейтов (его собственный тип ошибки).
type Sig<T> = std::result::Result<T, SignalProtocolError>;

/// Строковый ключ адреса для map'ов (name + deviceId).
fn addr_key(a: &ProtocolAddress) -> String {
    format!("{}.{}", a.name(), u32::from(a.device_id()))
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub(crate) struct IdentityStoreImpl {
    key_pair: Vec<u8>,
    registration_id: u32,
    known_keys: HashMap<String, Vec<u8>>,
}

#[async_trait(?Send)]
impl IdentityKeyStore for IdentityStoreImpl {
    async fn get_identity_key_pair(&self) -> Sig<IdentityKeyPair> {
        IdentityKeyPair::try_from(self.key_pair.as_slice())
    }
    async fn get_local_registration_id(&self) -> Sig<u32> {
        Ok(self.registration_id)
    }
    async fn save_identity(
        &mut self,
        address: &ProtocolAddress,
        identity: &IdentityKey,
    ) -> Sig<IdentityChange> {
        let k = addr_key(address);
        let ser = identity.serialize().to_vec();
        match self.known_keys.get(&k) {
            None => {
                self.known_keys.insert(k, ser);
                Ok(IdentityChange::NewOrUnchanged)
            }
            Some(existing) if existing == &ser => Ok(IdentityChange::NewOrUnchanged),
            Some(_) => {
                self.known_keys.insert(k, ser);
                Ok(IdentityChange::ReplacedExisting)
            }
        }
    }
    async fn is_trusted_identity(
        &self,
        address: &ProtocolAddress,
        identity: &IdentityKey,
        _direction: Direction,
    ) -> Sig<bool> {
        match self.known_keys.get(&addr_key(address)) {
            None => Ok(true), // first use (TOFU)
            Some(existing) => Ok(existing == &identity.serialize().to_vec()),
        }
    }
    async fn get_identity(&self, address: &ProtocolAddress) -> Sig<Option<IdentityKey>> {
        match self.known_keys.get(&addr_key(address)) {
            None => Ok(None),
            Some(b) => Ok(Some(IdentityKey::decode(b)?)),
        }
    }
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub(crate) struct SessionStoreImpl {
    sessions: HashMap<String, Vec<u8>>,
}

#[async_trait(?Send)]
impl SessionStore for SessionStoreImpl {
    async fn load_session(&self, address: &ProtocolAddress) -> Sig<Option<SessionRecord>> {
        match self.sessions.get(&addr_key(address)) {
            None => Ok(None),
            Some(b) => Ok(Some(SessionRecord::deserialize(b)?)),
        }
    }
    async fn store_session(&mut self, address: &ProtocolAddress, record: &SessionRecord) -> Sig<()> {
        self.sessions.insert(addr_key(address), record.serialize()?);
        Ok(())
    }
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub(crate) struct PreKeyStoreImpl {
    pre_keys: HashMap<u32, Vec<u8>>,
}

#[async_trait(?Send)]
impl PreKeyStore for PreKeyStoreImpl {
    async fn get_pre_key(&self, id: PreKeyId) -> Sig<PreKeyRecord> {
        let b = self
            .pre_keys
            .get(&u32::from(id))
            .ok_or(SignalProtocolError::InvalidPreKeyId)?;
        PreKeyRecord::deserialize(b)
    }
    async fn save_pre_key(&mut self, id: PreKeyId, record: &PreKeyRecord) -> Sig<()> {
        self.pre_keys.insert(u32::from(id), record.serialize()?);
        Ok(())
    }
    async fn remove_pre_key(&mut self, id: PreKeyId) -> Sig<()> {
        self.pre_keys.remove(&u32::from(id));
        Ok(())
    }
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub(crate) struct SignedPreKeyStoreImpl {
    signed_pre_keys: HashMap<u32, Vec<u8>>,
}

#[async_trait(?Send)]
impl SignedPreKeyStore for SignedPreKeyStoreImpl {
    async fn get_signed_pre_key(&self, id: SignedPreKeyId) -> Sig<SignedPreKeyRecord> {
        let b = self
            .signed_pre_keys
            .get(&u32::from(id))
            .ok_or(SignalProtocolError::InvalidSignedPreKeyId)?;
        SignedPreKeyRecord::deserialize(b)
    }
    async fn save_signed_pre_key(
        &mut self,
        id: SignedPreKeyId,
        record: &SignedPreKeyRecord,
    ) -> Sig<()> {
        self.signed_pre_keys
            .insert(u32::from(id), record.serialize()?);
        Ok(())
    }
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub(crate) struct KyberPreKeyStoreImpl {
    kyber_pre_keys: HashMap<u32, Vec<u8>>,
    base_keys_seen: HashMap<String, Vec<Vec<u8>>>,
}

#[async_trait(?Send)]
impl KyberPreKeyStore for KyberPreKeyStoreImpl {
    async fn get_kyber_pre_key(&self, id: KyberPreKeyId) -> Sig<KyberPreKeyRecord> {
        let b = self
            .kyber_pre_keys
            .get(&u32::from(id))
            .ok_or(SignalProtocolError::InvalidKyberPreKeyId)?;
        KyberPreKeyRecord::deserialize(b)
    }
    async fn save_kyber_pre_key(&mut self, id: KyberPreKeyId, record: &KyberPreKeyRecord) -> Sig<()> {
        self.kyber_pre_keys.insert(u32::from(id), record.serialize()?);
        Ok(())
    }
    async fn mark_kyber_pre_key_used(
        &mut self,
        id: KyberPreKeyId,
        ec_prekey_id: SignedPreKeyId,
        base_key: &PublicKey,
    ) -> Sig<()> {
        let key = format!("{}.{}", u32::from(id), u32::from(ec_prekey_id));
        let seen = self.base_keys_seen.entry(key).or_default();
        let bk = base_key.serialize().to_vec();
        if seen.contains(&bk) {
            return Err(SignalProtocolError::InvalidMessage(
                CiphertextMessageType::PreKey,
                "reused base key".to_string(),
            ));
        }
        seen.push(bk);
        Ok(())
    }
}

/// Полный набор сторов одного устройства. Сериализуется целиком в снапшот.
#[derive(Default, Clone, Serialize, Deserialize)]
pub(crate) struct PersistStore {
    pub(crate) identity_store: IdentityStoreImpl,
    pub(crate) session_store: SessionStoreImpl,
    pub(crate) pre_key_store: PreKeyStoreImpl,
    pub(crate) signed_pre_key_store: SignedPreKeyStoreImpl,
    pub(crate) kyber_pre_key_store: KyberPreKeyStoreImpl,
}

impl PersistStore {
    pub(crate) fn new(id_pair: IdentityKeyPair, registration_id: u32) -> Self {
        Self {
            identity_store: IdentityStoreImpl {
                key_pair: id_pair.serialize().to_vec(),
                registration_id,
                known_keys: HashMap::new(),
            },
            ..Default::default()
        }
    }
}

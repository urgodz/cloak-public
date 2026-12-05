//! Крипто-движок клиента поверх ОФИЦИАЛЬНОГО libsignal (libsignal-protocol).
//!
//! Принцип №1: своя криптография не пишется. Здесь только тонкий glue-слой:
//! генерация бандла, установление сессии (X3DH+PQXDH), шифрование/расшифровка
//! (Double Ratchet) — всё внутри аудированной libsignal. Поверхность повторяет
//! эталон server/src/signal/refclient.ts.
//!
//! Состояние живёт в сериализуемом [crate::persist::PersistStore], что позволяет
//! сохранять его между запусками: `export_state()` отдаёт снапшот (base64),
//! `restore()` поднимает клиент из снапшота. async-вызовы libsignal гоняются
//! синхронно через pollster: реального IO в сторах нет.

use std::sync::Mutex;
use std::time::SystemTime;

use anyhow::{anyhow, Result};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use libsignal_protocol::{
    kem, message_decrypt_prekey, message_decrypt_signal, message_encrypt, process_prekey_bundle,
    CiphertextMessageType, DeviceId, GenericSignedPreKey, IdentityKey, IdentityKeyPair,
    IdentityKeyStore, KeyPair, KyberPreKeyRecord, KyberPreKeyStore, PreKeyBundle, PreKeyRecord,
    PreKeySignalMessage, PreKeyStore, ProtocolAddress, PublicKey, SignalMessage, SignedPreKeyRecord,
    SignedPreKeyStore, Timestamp,
};
use rand::{RngCore, TryRngCore};

use crate::persist::PersistStore;

fn b64e(bytes: &[u8]) -> String {
    B64.encode(bytes)
}

fn b64d(s: &str) -> Result<Vec<u8>> {
    Ok(B64.decode(s)?)
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn dev(id: u32) -> Result<DeviceId> {
    let small: u8 = id
        .try_into()
        .map_err(|_| anyhow!("deviceId {id} вне диапазона (1..255)"))?;
    DeviceId::new(small).map_err(|e| anyhow!("некорректный deviceId: {e:?}"))
}

// --- DTO моста (повторяют JSON-контракт сервера и dto.dart) ---

pub struct FrbSignedPreKey {
    pub id: u32,
    pub public_key: String,
    pub signature: String,
}

pub struct FrbOneTimePreKey {
    pub id: u32,
    pub public_key: String,
}

/// Нагрузка для POST /keys.
pub struct FrbRegistration {
    pub registration_id: u32,
    pub identity_key: String,
    pub signed_pre_key: FrbSignedPreKey,
    pub kyber_pre_key: FrbSignedPreKey,
    pub one_time_pre_keys: Vec<FrbOneTimePreKey>,
}

/// Бандл устройства получателя (вход X3DH/PQXDH).
pub struct FrbBundleDevice {
    pub device_id: u32,
    pub registration_id: u32,
    pub identity_key: String,
    pub signed_pre_key: FrbSignedPreKey,
    pub kyber_pre_key: FrbSignedPreKey,
    pub one_time_pre_key: Option<FrbOneTimePreKey>,
}

/// Шифрблоб: тип кадра libsignal (Whisper=2 / PreKey=3) + тело base64.
pub struct FrbCiphertext {
    pub msg_type: i32,
    pub body: String,
}

/// Опаковый для Dart крипто-клиент одного устройства.
pub struct SignalClient {
    inner: Mutex<Inner>,
}

struct Inner {
    store: PersistStore,
    username: String,
    /// 0 — устройство ещё не зарегистрировано на сервере (deviceId не назначен).
    device_id: u8,
}

impl SignalClient {
    /// Создать клиент со свежей identity-парой (Ed25519). Приватные ключи
    /// остаются внутри и наружу не выходят.
    #[flutter_rust_bridge::frb(sync)]
    pub fn new(username: String) -> Result<SignalClient> {
        let mut rng = rand::rngs::OsRng.unwrap_err();
        let id_pair = IdentityKeyPair::generate(&mut rng);
        let registration_id = (rng.next_u32() % 16380) + 1;
        Ok(SignalClient {
            inner: Mutex::new(Inner {
                store: PersistStore::new(id_pair, registration_id),
                username,
                device_id: 0,
            }),
        })
    }

    /// Поднять клиент из ранее сохранённого снапшота состояния (base64).
    /// Восстанавливает identity-ключ, сессии и prekey'и — E2E переживает рестарт.
    #[flutter_rust_bridge::frb(sync)]
    pub fn restore(username: String, device_id: u32, state_b64: String) -> Result<SignalClient> {
        let bytes = b64d(&state_b64)?;
        let store: PersistStore =
            bincode::deserialize(&bytes).map_err(|e| anyhow!("снапшот повреждён: {e}"))?;
        let small: u8 = device_id
            .try_into()
            .map_err(|_| anyhow!("deviceId {device_id} вне диапазона (1..255)"))?;
        Ok(SignalClient {
            inner: Mutex::new(Inner {
                store,
                username,
                device_id: small,
            }),
        })
    }

    /// Снять снапшот всего крипто-состояния (base64) для сохранения в keystore.
    #[flutter_rust_bridge::frb(sync)]
    pub fn export_state(&self) -> Result<String> {
        let bytes = bincode::serialize(&self.lock().store)
            .map_err(|e| anyhow!("сериализация снапшота: {e}"))?;
        Ok(b64e(&bytes))
    }

    /// Сообщить назначенный сервером deviceId (после публикации ключей).
    #[flutter_rust_bridge::frb(sync)]
    pub fn set_device_id(&self, device_id: u32) -> Result<()> {
        let small: u8 = device_id
            .try_into()
            .map_err(|_| anyhow!("deviceId {device_id} вне диапазона (1..255)"))?;
        self.lock().device_id = small;
        Ok(())
    }

    /// Сгенерировать identity + prekey-материал и вернуть нагрузку для POST /keys.
    pub fn build_registration(&self, one_time_count: u32) -> Result<FrbRegistration> {
        pollster::block_on(self.lock().build_registration(one_time_count))
    }

    /// Установить сессию с устройством получателя по его бандлу (X3DH/PQXDH).
    pub fn establish_session(
        &self,
        peer_username: String,
        peer_device_id: u32,
        device: FrbBundleDevice,
    ) -> Result<()> {
        pollster::block_on(
            self.lock()
                .establish_session(peer_username, peer_device_id, device),
        )
    }

    /// Зашифровать текст для устройства получателя (Double Ratchet).
    pub fn encrypt(
        &self,
        peer_username: String,
        peer_device_id: u32,
        plaintext: String,
    ) -> Result<FrbCiphertext> {
        pollster::block_on(self.lock().encrypt(peer_username, peer_device_id, plaintext))
    }

    /// Расшифровать входящий шифрблоб от устройства отправителя.
    pub fn decrypt(
        &self,
        from_username: String,
        from_device_id: u32,
        ciphertext: FrbCiphertext,
    ) -> Result<String> {
        pollster::block_on(
            self.lock()
                .decrypt(from_username, from_device_id, ciphertext),
        )
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().expect("SignalClient mutex отравлен")
    }
}

impl Inner {
    fn local_address(&self) -> Result<ProtocolAddress> {
        if self.device_id == 0 {
            return Err(anyhow!(
                "deviceId не установлен — сначала опубликуйте ключи и вызовите setDeviceId"
            ));
        }
        Ok(ProtocolAddress::new(
            self.username.clone(),
            DeviceId::new(self.device_id).map_err(|e| anyhow!("deviceId: {e:?}"))?,
        ))
    }

    async fn build_registration(&mut self, one_time_count: u32) -> Result<FrbRegistration> {
        let mut rng = rand::rngs::OsRng.unwrap_err();

        let id_pair = self.store.identity_store.get_identity_key_pair().await?;
        let id_priv = *id_pair.private_key();
        let identity_key = b64e(&id_pair.identity_key().serialize());
        let registration_id = self.store.identity_store.get_local_registration_id().await?;

        // Signed prekey (EC), подписан identity-ключом.
        let spk_id: u32 = 1;
        let spk_pair = KeyPair::generate(&mut rng);
        let spk_sig = id_priv
            .calculate_signature(&spk_pair.public_key.serialize(), &mut rng)?
            .to_vec();
        let spk_record = SignedPreKeyRecord::new(
            spk_id.into(),
            Timestamp::from_epoch_millis(now_millis()),
            &spk_pair,
            &spk_sig,
        );
        self.store
            .signed_pre_key_store
            .save_signed_pre_key(spk_id.into(), &spk_record)
            .await?;

        // Kyber prekey (PQXDH), генерация+подпись внутри libsignal.
        let kyber_id: u32 = 1;
        let kyber_record =
            KyberPreKeyRecord::generate(kem::KeyType::Kyber1024, kyber_id.into(), &id_priv)?;
        self.store
            .kyber_pre_key_store
            .save_kyber_pre_key(kyber_id.into(), &kyber_record)
            .await?;
        let kyber_pub = kyber_record.public_key()?.serialize();
        let kyber_sig = kyber_record.signature()?;

        // Пул одноразовых prekey'ев.
        let mut one_time_pre_keys = Vec::with_capacity(one_time_count as usize);
        for id in 1..=one_time_count {
            let kp = KeyPair::generate(&mut rng);
            let record = PreKeyRecord::new(id.into(), &kp);
            self.store.pre_key_store.save_pre_key(id.into(), &record).await?;
            one_time_pre_keys.push(FrbOneTimePreKey {
                id,
                public_key: b64e(&kp.public_key.serialize()),
            });
        }

        Ok(FrbRegistration {
            registration_id,
            identity_key,
            signed_pre_key: FrbSignedPreKey {
                id: spk_id,
                public_key: b64e(&spk_pair.public_key.serialize()),
                signature: b64e(&spk_sig),
            },
            kyber_pre_key: FrbSignedPreKey {
                id: kyber_id,
                public_key: b64e(&kyber_pub),
                signature: b64e(&kyber_sig),
            },
            one_time_pre_keys,
        })
    }

    async fn establish_session(
        &mut self,
        peer_username: String,
        peer_device_id: u32,
        device: FrbBundleDevice,
    ) -> Result<()> {
        let mut rng = rand::rngs::OsRng.unwrap_err();
        let remote = ProtocolAddress::new(peer_username, dev(peer_device_id)?);
        let local = self.local_address()?;

        let identity = IdentityKey::decode(&b64d(&device.identity_key)?)?;
        let spk_pub = PublicKey::deserialize(&b64d(&device.signed_pre_key.public_key)?)?;
        let kyber_pub = kem::PublicKey::deserialize(&b64d(&device.kyber_pre_key.public_key)?)?;
        let one_time = match &device.one_time_pre_key {
            Some(otk) => Some((
                otk.id.into(),
                PublicKey::deserialize(&b64d(&otk.public_key)?)?,
            )),
            None => None,
        };

        let bundle = PreKeyBundle::new(
            device.registration_id,
            dev(device.device_id)?,
            one_time,
            device.signed_pre_key.id.into(),
            spk_pub,
            b64d(&device.signed_pre_key.signature)?,
            device.kyber_pre_key.id.into(),
            kyber_pub,
            b64d(&device.kyber_pre_key.signature)?,
            identity,
        )?;

        process_prekey_bundle(
            &remote,
            &local,
            &mut self.store.session_store,
            &mut self.store.identity_store,
            &bundle,
            SystemTime::now(),
            &mut rng,
        )
        .await?;
        Ok(())
    }

    async fn encrypt(
        &mut self,
        peer_username: String,
        peer_device_id: u32,
        plaintext: String,
    ) -> Result<FrbCiphertext> {
        let mut rng = rand::rngs::OsRng.unwrap_err();
        let remote = ProtocolAddress::new(peer_username, dev(peer_device_id)?);
        let local = self.local_address()?;

        let msg = message_encrypt(
            plaintext.as_bytes(),
            &remote,
            &local,
            &mut self.store.session_store,
            &mut self.store.identity_store,
            SystemTime::now(),
            &mut rng,
        )
        .await?;

        Ok(FrbCiphertext {
            msg_type: msg.message_type() as u8 as i32,
            body: b64e(msg.serialize()),
        })
    }

    async fn decrypt(
        &mut self,
        from_username: String,
        from_device_id: u32,
        ciphertext: FrbCiphertext,
    ) -> Result<String> {
        let mut rng = rand::rngs::OsRng.unwrap_err();
        let remote = ProtocolAddress::new(from_username, dev(from_device_id)?);
        let local = self.local_address()?;
        let raw = b64d(&ciphertext.body)?;

        let plaintext = if ciphertext.msg_type == CiphertextMessageType::PreKey as u8 as i32 {
            let msg = PreKeySignalMessage::try_from(raw.as_slice())?;
            message_decrypt_prekey(
                &msg,
                &remote,
                &local,
                &mut self.store.session_store,
                &mut self.store.identity_store,
                &mut self.store.pre_key_store,
                &self.store.signed_pre_key_store,
                &mut self.store.kyber_pre_key_store,
                &mut rng,
            )
            .await?
        } else {
            let msg = SignalMessage::try_from(raw.as_slice())?;
            message_decrypt_signal(
                &msg,
                &remote,
                &local,
                &mut self.store.session_store,
                &mut self.store.identity_store,
                &mut rng,
            )
            .await?
        };

        Ok(String::from_utf8(plaintext)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Собрать бандл устройства из его регистрации (берём один одноразовый prekey).
    fn bundle_from(reg: &FrbRegistration, device_id: u32) -> FrbBundleDevice {
        let otk = reg.one_time_pre_keys.first().map(|k| FrbOneTimePreKey {
            id: k.id,
            public_key: k.public_key.clone(),
        });
        FrbBundleDevice {
            device_id,
            registration_id: reg.registration_id,
            identity_key: reg.identity_key.clone(),
            signed_pre_key: FrbSignedPreKey {
                id: reg.signed_pre_key.id,
                public_key: reg.signed_pre_key.public_key.clone(),
                signature: reg.signed_pre_key.signature.clone(),
            },
            kyber_pre_key: FrbSignedPreKey {
                id: reg.kyber_pre_key.id,
                public_key: reg.kyber_pre_key.public_key.clone(),
                signature: reg.kyber_pre_key.signature.clone(),
            },
            one_time_pre_key: otk,
        }
    }

    #[test]
    fn full_e2e_round_trip() {
        let alice = SignalClient::new("alice".into()).unwrap();
        alice.set_device_id(1).unwrap();
        let bob = SignalClient::new("bob".into()).unwrap();
        bob.set_device_id(1).unwrap();

        let _alice_reg = alice.build_registration(5).unwrap();
        let bob_reg = bob.build_registration(5).unwrap();

        alice
            .establish_session("bob".into(), 1, bundle_from(&bob_reg, 1))
            .unwrap();

        let ct = alice.encrypt("bob".into(), 1, "привет, Боб".into()).unwrap();
        assert_eq!(ct.msg_type, CiphertextMessageType::PreKey as u8 as i32);
        let got = bob.decrypt("alice".into(), 1, ct).unwrap();
        assert_eq!(got, "привет, Боб");

        let ct2 = bob.encrypt("alice".into(), 1, "и тебе привет".into()).unwrap();
        let got2 = alice.decrypt("bob".into(), 1, ct2).unwrap();
        assert_eq!(got2, "и тебе привет");
    }

    /// Состояние переживает «перезапуск»: восстановленный из снапшота клиент
    /// продолжает расшифровывать (сессия/ratchet сохранены).
    #[test]
    fn persistence_survives_restart() {
        let alice = SignalClient::new("alice".into()).unwrap();
        alice.set_device_id(1).unwrap();
        let bob = SignalClient::new("bob".into()).unwrap();
        bob.set_device_id(1).unwrap();

        let _alice_reg = alice.build_registration(5).unwrap();
        let bob_reg = bob.build_registration(5).unwrap();
        alice
            .establish_session("bob".into(), 1, bundle_from(&bob_reg, 1))
            .unwrap();

        // 1) Алиса -> Боб (PreKey), 2) Боб -> Алиса (Whisper) — ratchet продвинут.
        let ct1 = alice.encrypt("bob".into(), 1, "первое".into()).unwrap();
        assert_eq!(bob.decrypt("alice".into(), 1, ct1).unwrap(), "первое");
        let reply = bob.encrypt("alice".into(), 1, "ответ".into()).unwrap();
        assert_eq!(alice.decrypt("bob".into(), 1, reply).unwrap(), "ответ");

        // «Перезапуск» Боба из снапшота.
        let snapshot = bob.export_state().unwrap();
        let bob2 = SignalClient::restore("bob".into(), 1, snapshot).unwrap();

        // Алиса -> Боб2: восстановленный клиент расшифровывает по сохранённой сессии.
        let ct2 = alice.encrypt("bob".into(), 1, "второе".into()).unwrap();
        assert_eq!(bob2.decrypt("alice".into(), 1, ct2).unwrap(), "второе");
    }
}

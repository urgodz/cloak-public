/**
 * Референс-клиент на официальном libsignal (@signalapp/libsignal-client).
 * Используется для интеграционных тестов и как эталон протокола для будущего
 * Flutter-клиента. Выполняет настоящие X3DH + PQXDH + Double Ratchet.
 *
 * ВАЖНО: вся криптография — внутри libsignal. Мы не реализуем шифры сами.
 */
import {
  CiphertextMessageType,
  IdentityChange,
  IdentityKeyPair,
  IdentityKeyStore,
  KEMKeyPair,
  KEMPublicKey,
  KyberPreKeyRecord,
  KyberPreKeyStore,
  PreKeyBundle,
  PreKeyRecord,
  PreKeySignalMessage,
  PreKeyStore,
  PrivateKey,
  ProtocolAddress,
  PublicKey,
  SessionRecord,
  SessionStore,
  SignalMessage,
  SignedPreKeyRecord,
  SignedPreKeyStore,
  processPreKeyBundle,
  signalDecrypt,
  signalDecryptPreKey,
  signalEncrypt,
  type Direction,
} from "@signalapp/libsignal-client";

const enc = (b: Uint8Array): string => Buffer.from(b).toString("base64");
const dec = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(Buffer.from(s, "base64"));
const addrKey = (a: ProtocolAddress): string => `${a.name()}.${a.deviceId()}`;
const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b));

/** Общий контейнер состояния клиента (всё in-memory). */
class State {
  idKeyPair = IdentityKeyPair.generate();
  registrationId = 1 + Math.floor(Math.random() * 16380);
  sessions = new Map<string, Uint8Array<ArrayBuffer>>();
  identities = new Map<string, Uint8Array<ArrayBuffer>>();
  preKeys = new Map<number, Uint8Array<ArrayBuffer>>();
  signedPreKeys = new Map<number, Uint8Array<ArrayBuffer>>();
  kyberPreKeys = new Map<number, Uint8Array<ArrayBuffer>>();
}

class IdStore extends IdentityKeyStore {
  constructor(private s: State) {
    super();
  }
  async getIdentityKey(): Promise<PrivateKey> {
    return this.s.idKeyPair.privateKey;
  }
  async getLocalRegistrationId(): Promise<number> {
    return this.s.registrationId;
  }
  async saveIdentity(name: ProtocolAddress, key: PublicKey): Promise<IdentityChange> {
    const k = addrKey(name);
    const prev = this.s.identities.get(k);
    this.s.identities.set(k, key.serialize());
    return prev !== undefined && !bytesEqual(prev, key.serialize())
      ? IdentityChange.ReplacedExisting
      : IdentityChange.NewOrUnchanged;
  }
  async isTrustedIdentity(name: ProtocolAddress, key: PublicKey, _d: Direction): Promise<boolean> {
    const prev = this.s.identities.get(addrKey(name));
    return prev === undefined || bytesEqual(prev, key.serialize()); // TOFU
  }
  async getIdentity(name: ProtocolAddress): Promise<PublicKey | null> {
    const b = this.s.identities.get(addrKey(name));
    return b ? PublicKey.deserialize(b) : null;
  }
}

class SessStore extends SessionStore {
  constructor(private s: State) {
    super();
  }
  async saveSession(name: ProtocolAddress, record: SessionRecord): Promise<void> {
    this.s.sessions.set(addrKey(name), record.serialize());
  }
  async getSession(name: ProtocolAddress): Promise<SessionRecord | null> {
    const b = this.s.sessions.get(addrKey(name));
    return b ? SessionRecord.deserialize(b) : null;
  }
  async getExistingSessions(addresses: ProtocolAddress[]): Promise<SessionRecord[]> {
    return addresses.map((a) => {
      const b = this.s.sessions.get(addrKey(a));
      if (!b) throw new Error(`нет сессии для ${addrKey(a)}`);
      return SessionRecord.deserialize(b);
    });
  }
}

class PreStore extends PreKeyStore {
  constructor(private s: State) {
    super();
  }
  async savePreKey(id: number, record: PreKeyRecord): Promise<void> {
    this.s.preKeys.set(id, record.serialize());
  }
  async getPreKey(id: number): Promise<PreKeyRecord> {
    const b = this.s.preKeys.get(id);
    if (!b) throw new Error(`нет prekey ${id}`);
    return PreKeyRecord.deserialize(b);
  }
  async removePreKey(id: number): Promise<void> {
    this.s.preKeys.delete(id);
  }
}

class SignStore extends SignedPreKeyStore {
  constructor(private s: State) {
    super();
  }
  async saveSignedPreKey(id: number, record: SignedPreKeyRecord): Promise<void> {
    this.s.signedPreKeys.set(id, record.serialize());
  }
  async getSignedPreKey(id: number): Promise<SignedPreKeyRecord> {
    const b = this.s.signedPreKeys.get(id);
    if (!b) throw new Error(`нет signed prekey ${id}`);
    return SignedPreKeyRecord.deserialize(b);
  }
}

class KyberStore extends KyberPreKeyStore {
  constructor(private s: State) {
    super();
  }
  async saveKyberPreKey(id: number, record: KyberPreKeyRecord): Promise<void> {
    this.s.kyberPreKeys.set(id, record.serialize());
  }
  async getKyberPreKey(id: number): Promise<KyberPreKeyRecord> {
    const b = this.s.kyberPreKeys.get(id);
    if (!b) throw new Error(`нет kyber prekey ${id}`);
    return KyberPreKeyRecord.deserialize(b);
  }
  async markKyberPreKeyUsed(_id: number): Promise<void> {
    // Held kyber prekey переиспользуется до ротации — ничего не удаляем.
  }
}

export interface RegistrationPayload {
  registrationId: number;
  identityKey: string;
  signedPreKey: { id: number; publicKey: string; signature: string };
  kyberPreKey: { id: number; publicKey: string; signature: string };
  oneTimePreKeys: { id: number; publicKey: string }[];
}

/** Описание prekey-бандла, как его отдаёт сервер. */
export interface BundleDevice {
  deviceId: number;
  registrationId: number;
  identityKey: string;
  signedPreKey: { id: number; publicKey: string; signature: string };
  kyberPreKey: { id: number; publicKey: string; signature: string };
  oneTimePreKey: { id: number; publicKey: string } | null;
}

export interface Ciphertext {
  type: number;
  body: string;
}

export class RefClient {
  readonly username: string;
  /** Назначается сервером при публикации ключей. */
  deviceId = 0;

  private readonly state = new State();
  private readonly idStore = new IdStore(this.state);
  private readonly sessStore = new SessStore(this.state);
  private readonly preStore = new PreStore(this.state);
  private readonly signStore = new SignStore(this.state);
  private readonly kyberStore = new KyberStore(this.state);

  constructor(username: string) {
    this.username = username;
  }

  /** Сгенерировать prekey-материал и вернуть полезную нагрузку для POST /keys. */
  async buildRegistration(oneTimeCount = 5): Promise<RegistrationPayload> {
    const idPriv = this.state.idKeyPair.privateKey;
    const idPub = this.state.idKeyPair.publicKey;

    const spkId = 1;
    const spkPair = PrivateKey.generate();
    const spkPub = spkPair.getPublicKey();
    const spkSig = idPriv.sign(spkPub.serialize());
    await this.signStore.saveSignedPreKey(spkId, SignedPreKeyRecord.new(spkId, Date.now(), spkPub, spkPair, spkSig));

    const kyberId = 1;
    const kemPair = KEMKeyPair.generate();
    const kemPub = kemPair.getPublicKey();
    const kyberSig = idPriv.sign(kemPub.serialize());
    await this.kyberStore.saveKyberPreKey(kyberId, KyberPreKeyRecord.new(kyberId, Date.now(), kemPair, kyberSig));

    const oneTimePreKeys: { id: number; publicKey: string }[] = [];
    for (let id = 1; id <= oneTimeCount; id++) {
      const pair = PrivateKey.generate();
      const pub = pair.getPublicKey();
      await this.preStore.savePreKey(id, PreKeyRecord.new(id, pub, pair));
      oneTimePreKeys.push({ id, publicKey: enc(pub.serialize()) });
    }

    return {
      registrationId: this.state.registrationId,
      identityKey: enc(idPub.serialize()),
      signedPreKey: { id: spkId, publicKey: enc(spkPub.serialize()), signature: enc(spkSig) },
      kyberPreKey: { id: kyberId, publicKey: enc(kemPub.serialize()), signature: enc(kyberSig) },
      oneTimePreKeys,
    };
  }

  /** Установить сессию с устройством получателя по его бандлу (X3DH/PQXDH). */
  async establishSession(peerUsername: string, d: BundleDevice): Promise<void> {
    const addr = ProtocolAddress.new(peerUsername, d.deviceId);
    const bundle = PreKeyBundle.new(
      d.registrationId,
      d.deviceId,
      d.oneTimePreKey ? d.oneTimePreKey.id : null,
      d.oneTimePreKey ? PublicKey.deserialize(dec(d.oneTimePreKey.publicKey)) : null,
      d.signedPreKey.id,
      PublicKey.deserialize(dec(d.signedPreKey.publicKey)),
      dec(d.signedPreKey.signature),
      PublicKey.deserialize(dec(d.identityKey)),
      d.kyberPreKey.id,
      KEMPublicKey.deserialize(dec(d.kyberPreKey.publicKey)),
      dec(d.kyberPreKey.signature),
    );
    await processPreKeyBundle(bundle, addr, this.localAddress(), this.sessStore, this.idStore);
  }

  /** Собственный адрес устройства (libsignal 0.96 требует его явно). */
  private localAddress(): ProtocolAddress {
    return ProtocolAddress.new(this.username, this.deviceId);
  }

  async encrypt(peerUsername: string, peerDeviceId: number, plaintext: string): Promise<Ciphertext> {
    const addr = ProtocolAddress.new(peerUsername, peerDeviceId);
    const msg = await signalEncrypt(
      new TextEncoder().encode(plaintext),
      addr,
      this.localAddress(),
      this.sessStore,
      this.idStore,
    );
    return { type: msg.type(), body: enc(msg.serialize()) };
  }

  async decrypt(fromUsername: string, fromDeviceId: number, ct: Ciphertext): Promise<string> {
    const addr = ProtocolAddress.new(fromUsername, fromDeviceId);
    const raw = dec(ct.body);
    let plaintext: Uint8Array;
    if (ct.type === CiphertextMessageType.PreKey) {
      plaintext = await signalDecryptPreKey(
        PreKeySignalMessage.deserialize(raw),
        addr,
        this.localAddress(),
        this.sessStore,
        this.idStore,
        this.preStore,
        this.signStore,
        this.kyberStore,
      );
    } else {
      plaintext = await signalDecrypt(
        SignalMessage.deserialize(raw),
        addr,
        this.localAddress(),
        this.sessStore,
        this.idStore,
      );
    }
    return new TextDecoder().decode(plaintext);
  }
}

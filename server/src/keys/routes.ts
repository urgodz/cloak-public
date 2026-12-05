import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { PublicKey, KEMPublicKey } from "@signalapp/libsignal-client";
import type { DeviceKeys, Store } from "../store/types.js";

export interface KeyRoutesDeps {
  store: Store;
  requireAuth: preHandlerHookHandler;
}

interface PublishBody {
  registrationId: number;
  identityKey: string;
  signedPreKey: { id: number; publicKey: string; signature: string };
  kyberPreKey: { id: number; publicKey: string; signature: string };
  oneTimePreKeys: { id: number; publicKey: string }[];
}

const b64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(Buffer.from(s, "base64"));

const signedKeySchema = {
  type: "object",
  required: ["id", "publicKey", "signature"],
  additionalProperties: false,
  properties: {
    id: { type: "integer", minimum: 0 },
    publicKey: { type: "string", minLength: 1 },
    signature: { type: "string", minLength: 1 },
  },
};
const publishSchema = {
  body: {
    type: "object",
    required: ["registrationId", "identityKey", "signedPreKey", "kyberPreKey", "oneTimePreKeys"],
    additionalProperties: false,
    properties: {
      registrationId: { type: "integer", minimum: 1 },
      identityKey: { type: "string", minLength: 1 },
      signedPreKey: signedKeySchema,
      kyberPreKey: signedKeySchema,
      oneTimePreKeys: {
        type: "array",
        maxItems: 200,
        items: {
          type: "object",
          required: ["id", "publicKey"],
          additionalProperties: false,
          properties: {
            id: { type: "integer", minimum: 0 },
            publicKey: { type: "string", minLength: 1 },
          },
        },
      },
    },
  },
};

export async function registerKeyRoutes(app: FastifyInstance, deps: KeyRoutesDeps): Promise<void> {
  const { store, requireAuth } = deps;

  // Публикация identity/prekey устройства. Сервер ПРОВЕРЯЕТ подписи prekey'ев
  // ключом identity — это доказывает, что загрузивший владеет приватным
  // identity-ключом (привязка устройства к аккаунту). Приватных ключей сервер
  // не получает никогда.
  app.post<{ Body: PublishBody }>(
    "/keys",
    { preHandler: requireAuth, schema: publishSchema },
    async (req, reply) => {
      const userId = req.userId!;
      const user = await store.getUserById(userId);
      if (!user) return reply.code(401).send({ error: "UNAUTHORIZED" });

      const body = req.body;
      try {
        const identity = PublicKey.deserialize(b64(body.identityKey));
        const spk = PublicKey.deserialize(b64(body.signedPreKey.publicKey));
        const kpk = KEMPublicKey.deserialize(b64(body.kyberPreKey.publicKey));

        const spkOk = identity.verify(spk.serialize(), b64(body.signedPreKey.signature));
        const kpkOk = identity.verify(kpk.serialize(), b64(body.kyberPreKey.signature));
        if (!spkOk || !kpkOk) {
          return reply
            .code(400)
            .send({ error: "INVALID_KEY_SIGNATURE", message: "Подпись prekey недействительна." });
        }
      } catch {
        return reply.code(400).send({ error: "MALFORMED_KEY", message: "Некорректный ключ." });
      }

      const deviceId = await store.nextDeviceId(userId);
      const device: DeviceKeys = {
        userId,
        username: user.username,
        deviceId,
        registrationId: body.registrationId,
        identityKey: body.identityKey,
        signedPreKey: body.signedPreKey,
        kyberPreKey: body.kyberPreKey,
        oneTimePreKeys: body.oneTimePreKeys,
      };
      await store.saveDeviceKeys(device);
      return reply.code(201).send({ deviceId });
    },
  );

  // Получить prekey-бандлы пользователя (по одному одноразовому prekey с
  // устройства — он потребляется). Это вход X3DH/PQXDH для отправителя.
  app.get<{ Params: { username: string } }>(
    "/keys/:username",
    { preHandler: requireAuth },
    async (req, reply) => {
      const target = await store.getUserByUsername(req.params.username);
      if (!target) return reply.code(404).send({ error: "USER_NOT_FOUND" });

      const devices = await store.listDevices(target.id);
      const bundles = [];
      for (const d of devices) {
        const otpk = await store.popOneTimePreKey(target.id, d.deviceId);
        bundles.push({
          deviceId: d.deviceId,
          registrationId: d.registrationId,
          identityKey: d.identityKey,
          signedPreKey: d.signedPreKey,
          kyberPreKey: d.kyberPreKey,
          oneTimePreKey: otpk ?? null,
        });
      }
      return reply.send({ username: target.username, devices: bundles });
    },
  );
}

import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import type { Store } from "../store/types.js";
import { verifyAccessToken } from "../auth/tokens.js";
import type { ConnectionHub } from "./hub.js";
import { buildCallRelay } from "./calls.js";

export interface GatewayDeps {
  store: Store;
  jwtSecret: string;
  hub: ConnectionHub;
  /** Максимум одновременных WS-соединений на пользователя. */
  maxWsPerUser: number;
}

/**
 * WebSocket-шлюз реалтайм-доставки.
 *
 * Подключение: ws://HOST/ws?token=<access-JWT>&deviceId=<N>
 * После аутентификации сервер:
 *   - дренирует очередь (шлёт накопленные офлайн-сообщения),
 *   - пушит новые сообщения по мере поступления,
 *   - принимает кадры { type: "ack", ids: [...] } для подтверждения доставки.
 * Содержимое сообщений серверу недоступно — он пересылает шифрблобы.
 */
export async function registerWebSocketGateway(
  app: FastifyInstance,
  deps: GatewayDeps,
): Promise<void> {
  const { store, jwtSecret, hub, maxWsPerUser } = deps;

  app.get<{ Querystring: { token?: string; deviceId?: string } }>(
    "/ws",
    { websocket: true },
    (socket: WebSocket, req) => {
      void (async () => {
        const token = req.query.token;
        const deviceId = Number(req.query.deviceId);
        if (!token || !Number.isInteger(deviceId)) {
          socket.close(1008, "missing token/deviceId");
          return;
        }

        let userId: string;
        try {
          userId = (await verifyAccessToken(token, jwtSecret)).sub;
        } catch {
          socket.close(1008, "invalid token");
          return;
        }
        if (!(await store.getDevice(userId, deviceId))) {
          socket.close(1008, "unknown device");
          return;
        }
        // Анти-исчерпание: ограничиваем число одновременных соединений на юзера.
        if (hub.countForUser(userId) >= maxWsPerUser) {
          req.log.warn({ userId }, "ws: превышен лимит соединений");
          socket.close(1013, "too many connections");
          return;
        }
        const myUsername = (await store.getUserById(userId))?.username ?? "";

        hub.add(userId, deviceId, socket);
        req.log.info({ userId, deviceId }, "ws: устройство онлайн");
        socket.send(JSON.stringify({ type: "ready" }));

        // Дренируем очередь: всё, что накопилось офлайн.
        for (const message of await store.getMessages(userId, deviceId)) {
          socket.send(JSON.stringify({ type: "message", message }));
        }

        socket.on("message", (raw: Buffer) => {
          void (async () => {
            let frame: unknown;
            try {
              frame = JSON.parse(raw.toString("utf8"));
            } catch {
              return; // игнорируем некорректные кадры
            }
            if (typeof frame !== "object" || frame === null) return;
            const f = frame as Record<string, unknown>;
            if (f.type === "ack" && Array.isArray(f.ids)) {
              const ids = (f.ids as unknown[]).filter(
                (x): x is string => typeof x === "string",
              );
              await store.ackMessages(userId, deviceId, ids);
            } else if (f.type === "typing" && typeof f.to === "string") {
              // Эфемерный статус «печатает»: пересылаем устройствам получателя.
              const peer = await store.getUserByUsername(f.to);
              if (peer) {
                hub.sendToUser(peer.id, {
                  type: "typing",
                  from: myUsername,
                  state: Boolean(f.state),
                });
              }
            } else if (f.type === "read" && typeof f.to === "string") {
              // Квитанция о прочтении (эфемерно): сообщаем отправителю, что его
              // сообщения в этом диалоге прочитаны до момента upTo.
              const peer = await store.getUserByUsername(f.to);
              if (peer) {
                hub.sendToUser(peer.id, {
                  type: "read",
                  from: myUsername,
                  kind: typeof f.kind === "string" ? f.kind : "cloud",
                  upTo: typeof f.upTo === "number" ? f.upTo : Date.now(),
                });
              }
            } else if (typeof f.type === "string" && f.type.startsWith("call:")) {
              // Сигналинг звонка: пересылаем offer/answer/ICE/hangup получателю.
              const relay = buildCallRelay(myUsername, f);
              if (relay) {
                const peer = await store.getUserByUsername(relay.to);
                const online = peer ? hub.isUserOnline(peer.id) : false;
                if (peer && online) {
                  hub.sendToUser(peer.id, relay.frame);
                } else if (relay.frame.type === "call:invite") {
                  // Абонент не в сети (или не найден) — сообщаем звонящему.
                  socket.send(
                    JSON.stringify({ type: "call:unavailable", callId: relay.frame.callId, to: relay.to }),
                  );
                }
              }
            }
          })();
        });

        socket.on("close", () => {
          hub.remove(userId, deviceId, socket);
          req.log.info({ userId, deviceId }, "ws: устройство офлайн");
        });
      })();
    },
  );
}

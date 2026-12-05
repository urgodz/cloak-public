import type { WebSocket } from "ws";
import type { QueuedMessage } from "../store/types.js";

/**
 * Реестр живых WebSocket-соединений по ключу `${userId}:${deviceId}`.
 * Позволяет маршруту /messages мгновенно доставлять шифрблоб подключённому
 * получателю (реалтайм), не разбирая его содержимое.
 */
export class ConnectionHub {
  private readonly conns = new Map<string, Set<WebSocket>>();
  /** userId -> время последнего ухода в офлайн (ms). Для «был(а) в сети». */
  private readonly lastSeenAt = new Map<string, number>();

  private key(userId: string, deviceId: number): string {
    return `${userId}:${deviceId}`;
  }

  add(userId: string, deviceId: number, socket: WebSocket): void {
    const k = this.key(userId, deviceId);
    let set = this.conns.get(k);
    if (!set) {
      set = new Set();
      this.conns.set(k, set);
    }
    set.add(socket);
  }

  remove(userId: string, deviceId: number, socket: WebSocket): void {
    const k = this.key(userId, deviceId);
    const set = this.conns.get(k);
    if (!set) return;
    set.delete(socket);
    if (set.size === 0) this.conns.delete(k);
    // Если ушло последнее соединение пользователя — фиксируем «был в сети».
    if (!this.isUserOnline(userId)) this.lastSeenAt.set(userId, Date.now());
  }

  /** Когда пользователь последний раз был онлайн (ms) или undefined. */
  lastSeen(userId: string): number | undefined {
    return this.lastSeenAt.get(userId);
  }

  /** Доставить сообщение всем живым сокетам устройства. true — если доставлено. */
  deliver(userId: string, deviceId: number, message: QueuedMessage): boolean {
    const set = this.conns.get(this.key(userId, deviceId));
    if (!set || set.size === 0) return false;
    const frame = JSON.stringify({ type: "message", message });
    let delivered = false;
    for (const socket of set) {
      if (socket.readyState === socket.OPEN) {
        socket.send(frame);
        delivered = true;
      }
    }
    return delivered;
  }

  isOnline(userId: string, deviceId: number): boolean {
    return (this.conns.get(this.key(userId, deviceId))?.size ?? 0) > 0;
  }

  /** Онлайн ли пользователь хотя бы на одном устройстве. */
  isUserOnline(userId: string): boolean {
    const prefix = `${userId}:`;
    for (const [key, set] of this.conns) {
      if (key.startsWith(prefix) && set.size > 0) return true;
    }
    return false;
  }

  /** Сколько живых соединений у пользователя суммарно по всем устройствам. */
  countForUser(userId: string): number {
    const prefix = `${userId}:`;
    let n = 0;
    for (const [key, set] of this.conns) {
      if (key.startsWith(prefix)) n += set.size;
    }
    return n;
  }

  /**
   * Отправить эфемерный JSON-кадр (например, "печатает") всем устройствам
   * пользователя. Ничего не хранит — только живым сокетам.
   */
  sendToUser(userId: string, frame: object): void {
    const prefix = `${userId}:`;
    const data = JSON.stringify(frame);
    for (const [key, set] of this.conns) {
      if (!key.startsWith(prefix)) continue;
      for (const socket of set) {
        if (socket.readyState === socket.OPEN) socket.send(data);
      }
    }
  }
}

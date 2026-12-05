import { randomBytes, randomUUID } from "node:crypto";
import type { Invite, Store } from "../store/types.js";

/** Создать инвайт-код. ttlMs — срок жизни (undefined = бессрочно). */
export async function createInvite(store: Store, ttlMs?: number): Promise<Invite> {
  const invite: Invite = {
    code: randomBytes(12).toString("base64url"),
    createdAt: Date.now(),
    expiresAt: ttlMs !== undefined ? Date.now() + ttlMs : undefined,
  };
  await store.createInvite(invite);
  return invite;
}

/** Сгенерировать новый id пользователя. */
export function newUserId(): string {
  return randomUUID();
}

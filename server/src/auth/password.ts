import { hash, verify, Algorithm } from "@node-rs/argon2";

/**
 * Хеширование паролей через Argon2id (через @node-rs/argon2 — нативная,
 * аудированная реализация; собственную крипту не пишем).
 * Параметры по рекомендациям OWASP: m=19 MiB, t=2, p=1.
 */
const OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(plain: string): Promise<string> {
  return hash(plain, OPTIONS);
}

export async function verifyPassword(hashed: string, plain: string): Promise<boolean> {
  try {
    return await verify(hashed, plain);
  } catch {
    // Битый/несовместимый хеш — трактуем как неуспех, не роняем процесс.
    return false;
  }
}

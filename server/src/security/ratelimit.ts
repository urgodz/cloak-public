import type { FastifyReply, FastifyRequest, onRequestHookHandler } from "fastify";
import type { RateLimitConfig } from "../config.js";
import { verifyAccessToken } from "../auth/tokens.js";

/**
 * Простой счётчик частоты в фиксированном окне, по ключу (обычно IP).
 * Не криптография — обычная защита от перебора/флуда. In-memory, на один инстанс
 * (для нескольких инстансов позже понадобится общий стор, напр. Redis).
 */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  /** now() инъектируется для детерминированных тестов. */
  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Учесть запрос. Возвращает разрешён ли он и сколько ждать до сброса. */
  take(key: string, max: number, windowMs: number): { allowed: boolean; retryAfterMs: number } {
    const t = this.now();
    const e = this.hits.get(key);
    if (!e || e.resetAt <= t) {
      this.hits.set(key, { count: 1, resetAt: t + windowMs });
      this.maybeSweep(t);
      return { allowed: true, retryAfterMs: 0 };
    }
    if (e.count < max) {
      e.count++;
      return { allowed: true, retryAfterMs: 0 };
    }
    return { allowed: false, retryAfterMs: e.resetAt - t };
  }

  /** Лениво подчищаем протухшие ключи, чтобы карта не росла бесконечно. */
  private maybeSweep(t: number): void {
    if (this.hits.size < 10_000) return;
    for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
  }
}

/** Чувствительные auth-эндпоинты — строгий лимит по IP. */
const AUTH_ROUTES = new Set(["/auth/login", "/auth/register", "/auth/totp/confirm"]);
/** Эндпоинты отправки сообщений — антифлуд по IP. */
const SEND_ROUTES = new Set(["/cloud/messages", "/conversations/:id/messages"]);

/**
 * onRequest-хук: общий лимит + специфичные для auth (по IP) и отправки
 * (по IP И по userId). Отклоняет рано (до парсинга тела). Каждый отказ пишет
 * аудит-строку в лог. jwtSecret нужен, чтобы достать userId из Bearer-токена
 * для per-user антифлуда (токен здесь только читаем; requireAuth проверит позже).
 */
export function makeRateLimitHook(
  cfg: RateLimitConfig,
  jwtSecret: string,
  limiter = new RateLimiter(),
): onRequestHookHandler {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (!cfg.enabled) return;
    const ip = req.ip || "unknown";
    const route = req.routeOptions?.url ?? req.url;

    const deny = (kind: string, retryAfterMs: number, userId?: string): FastifyReply => {
      // Аудит: фиксируем срабатывание лимита (антибрутфорс/антифлуд).
      req.log.warn({ audit: "rate_limit", kind, ip, route, userId }, "rate limited");
      reply.header("retry-after", Math.max(1, Math.ceil(retryAfterMs / 1000)));
      return reply
        .code(429)
        .send({ error: "RATE_LIMITED", message: "Слишком много запросов, попробуйте позже." });
    };

    const g = limiter.take(`g:${ip}`, cfg.globalMax, cfg.windowMs);
    if (!g.allowed) return deny("global", g.retryAfterMs);

    if (req.method === "POST" && AUTH_ROUTES.has(route)) {
      const a = limiter.take(`a:${ip}`, cfg.authMax, cfg.windowMs);
      if (!a.allowed) return deny("auth", a.retryAfterMs);
    } else if (req.method === "POST" && SEND_ROUTES.has(route)) {
      const s = limiter.take(`s:${ip}`, cfg.sendMax, cfg.windowMs);
      if (!s.allowed) return deny("send_ip", s.retryAfterMs);
      // Per-user антифлуд: ключ по userId из Bearer-токена (честнее за общим NAT).
      const authHeader = req.headers.authorization;
      if (authHeader?.startsWith("Bearer ")) {
        let userId: string | undefined;
        try {
          userId = (await verifyAccessToken(authHeader.slice(7), jwtSecret)).sub;
        } catch {
          /* невалидный/просроченный токен — пусть разбирается requireAuth */
        }
        if (userId) {
          const u = limiter.take(`u:${userId}`, cfg.sendUserMax, cfg.windowMs);
          if (!u.allowed) return deny("send_user", u.retryAfterMs, userId);
        }
      }
    }
  };
}

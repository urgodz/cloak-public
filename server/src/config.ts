/**
 * Конфигурация сервера из переменных окружения.
 * Намеренно без секретов в коде — всё через env/.env.
 */
export interface Config {
  host: string;
  port: number;
  logLevel: string;
  jwtSecret: string;
  databaseUrl: string | undefined;
  redisUrl: string | undefined;
  isProduction: boolean;
  /** Каталог для зашифрованных медиа-блобов (фаза 3). */
  mediaDir: string;
  /** Максимальный размер медиа-блоба, байт. */
  mediaMaxBytes: number;
  /** Максимальный размер обычного (JSON) тела запроса, байт. */
  bodyLimitBytes: number;
  /** Ограничение частоты запросов (антибрутфорс/антифлуд). */
  rateLimit: RateLimitConfig;
  /** ICE-серверы (STUN/TURN) для WebRTC-звонков — отдаются клиенту. */
  iceServers: IceServerConfig[];
  /** Максимум одновременных WS-соединений на пользователя (анти-исчерпание). */
  wsMaxPerUser: number;
}

/** Запись ICE-сервера в формате RTCIceServer (urls + опц. креды для TURN). */
export interface IceServerConfig {
  urls: string;
  username?: string;
  credential?: string;
}

/** Собрать список ICE-серверов из env: STUN (через запятую) + опц. TURN. */
function loadIceServers(): IceServerConfig[] {
  const stun = (process.env.STUN_URLS ?? "stun:stun.l.google.com:19302")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const servers: IceServerConfig[] = stun.map((urls) => ({ urls }));
  const turnUrl = process.env.TURN_URL;
  if (turnUrl) {
    servers.push({
      urls: turnUrl,
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_PASSWORD,
    });
  }
  return servers;
}

/** Параметры rate-limiting по IP в скользящем окне фиксированной длины. */
export interface RateLimitConfig {
  enabled: boolean;
  windowMs: number;
  /** Лимит на чувствительные auth-эндпоинты (login/register/confirm). */
  authMax: number;
  /** Лимит на отправку сообщений по IP (антифлуд). */
  sendMax: number;
  /** Лимит на отправку сообщений по пользователю (антифлуд, честнее за NAT). */
  sendUserMax: number;
  /** Общий лимит на любые запросы (грубая защита от DoS). */
  globalMax: number;
}

function boolFromEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw.toLowerCase() === "true";
}

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`Переменная окружения ${name} должна быть числом, получено: "${raw}"`);
  }
  return parsed;
}

/** Секрет для подписи JWT. В проде обязателен; в dev допускаем временный. */
function resolveJwtSecret(isProduction: boolean): string {
  const fromEnv = process.env.JWT_SECRET;
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  if (isProduction) {
    throw new Error("JWT_SECRET обязателен в production и должен быть не короче 16 символов.");
  }
  // Только для локальной разработки — НЕ использовать на сервере.
  return "dev-insecure-secret-change-me-please-0001";
}

export function loadConfig(): Config {
  const isProduction = process.env.NODE_ENV === "production";
  return {
    host: process.env.HOST ?? "0.0.0.0",
    port: intFromEnv("PORT", 8080),
    logLevel: process.env.LOG_LEVEL ?? "info",
    jwtSecret: resolveJwtSecret(isProduction),
    databaseUrl: process.env.DATABASE_URL,
    redisUrl: process.env.REDIS_URL,
    isProduction,
    mediaDir: process.env.MEDIA_DIR ?? "data/media",
    mediaMaxBytes: intFromEnv("MEDIA_MAX_BYTES", 100 * 1024 * 1024),
    bodyLimitBytes: intFromEnv("BODY_LIMIT_BYTES", 256 * 1024),
    rateLimit: {
      enabled: boolFromEnv("RATE_LIMIT_ENABLED", true),
      windowMs: intFromEnv("RATE_LIMIT_WINDOW_MS", 60_000),
      authMax: intFromEnv("RATE_LIMIT_AUTH_MAX", 30),
      sendMax: intFromEnv("RATE_LIMIT_SEND_MAX", 60),
      sendUserMax: intFromEnv("RATE_LIMIT_SEND_USER_MAX", 60),
      globalMax: intFromEnv("RATE_LIMIT_GLOBAL_MAX", 1000),
    },
    iceServers: loadIceServers(),
    wsMaxPerUser: intFromEnv("WS_MAX_PER_USER", 10),
  };
}

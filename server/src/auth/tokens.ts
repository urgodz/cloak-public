import { SignJWT, jwtVerify } from "jose";

/**
 * Выдача и проверка JWT (access + refresh) через jose.
 * Access — короткоживущий (для запросов), refresh — долгий (для обновления).
 */
const ACCESS_TTL = "15m";
const REFRESH_TTL = "30d";
const ALG = "HS256";

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export interface AccessClaims {
  sub: string; // user id
  typ: "access";
}

function key(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export async function issueTokens(userId: string, secret: string): Promise<TokenPair> {
  const k = key(secret);
  const accessToken = await new SignJWT({ typ: "access" })
    .setProtectedHeader({ alg: ALG })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(ACCESS_TTL)
    .sign(k);

  const refreshToken = await new SignJWT({ typ: "refresh" })
    .setProtectedHeader({ alg: ALG })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(REFRESH_TTL)
    .sign(k);

  return { accessToken, refreshToken };
}

export async function verifyAccessToken(token: string, secret: string): Promise<AccessClaims> {
  const { payload } = await jwtVerify(token, key(secret));
  if (payload.typ !== "access" || typeof payload.sub !== "string") {
    throw new Error("Невалидный access-токен");
  }
  return { sub: payload.sub, typ: "access" };
}

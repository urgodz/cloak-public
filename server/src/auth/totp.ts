import { authenticator } from "otplib";

/**
 * TOTP (RFC 6238) через otplib. Совместимо с Google Authenticator, Aegis,
 * 1Password и пр. Допускаем дрейф времени в ±1 окно (30 c).
 */
authenticator.options = { window: 1 };

const ISSUER = "cloak";

export function generateTotpSecret(): string {
  return authenticator.generateSecret();
}

/** otpauth://-URL для QR-кода в приложении-аутентификаторе. */
export function totpAuthUrl(username: string, secret: string): string {
  return authenticator.keyuri(username, ISSUER, secret);
}

export function verifyTotp(token: string, secret: string): boolean {
  try {
    return authenticator.verify({ token, secret });
  } catch {
    return false;
  }
}

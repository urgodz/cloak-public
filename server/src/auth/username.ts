/**
 * Правила @юзернейма (уникального хэндла для поиска и адресации):
 * латиница, цифры, `_`, `-`; длина 5..32 (для админов — от 3).
 * Имя (displayName) этим правилам НЕ подчиняется — оно произвольное.
 */
const USERNAME_RE = /^[a-zA-Z0-9_-]+$/;

/** Вернуть текст ошибки или null, если @юзернейм валиден. */
export function validateUsername(name: string, isAdmin: boolean): string | null {
  const min = isAdmin ? 3 : 5;
  if (name.length < min) return `@юзернейм минимум ${min} символов.`;
  if (name.length > 32) return "@юзернейм не длиннее 32 символов.";
  if (!USERNAME_RE.test(name)) {
    return "@юзернейм: только латиница, цифры, _ и - (без пробелов и спецсимволов).";
  }
  return null;
}

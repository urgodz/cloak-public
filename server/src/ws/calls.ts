/**
 * Сигналинг звонков 1:1 поверх WebSocket. Сервер — zero-knowledge реле:
 * он пересылает SDP-offer/answer и ICE-кандидаты между участниками, НЕ интерпретируя
 * их. Сами медиа идут P2P (WebRTC), для секретных звонков шифруются DTLS-SRTP.
 *
 * Кадры (клиент → сервер; сервер пересылает получателю, добавляя `from`):
 *   call:invite  {to, callId, sdp, media:"audio"|"video"}  — позвонить
 *   call:answer  {to, callId, sdp}                          — принять (с answer-SDP)
 *   call:ice     {to, callId, candidate}                    — ICE-кандидат
 *   call:reject  {to, callId, reason?}                      — отклонить
 *   call:hangup  {to, callId, reason?}                      — завершить/отменить
 */
export const CALL_SIGNAL_TYPES = new Set([
  "call:invite",
  "call:answer",
  "call:ice",
  "call:reject",
  "call:hangup",
]);

export interface CallRelay {
  /** @юзернейм получателя. */
  to: string;
  /** Кадр, который надо доставить получателю на все его устройства. */
  frame: Record<string, unknown>;
}

/**
 * Построить кадр пересылки сигналинга, либо null если кадр невалиден.
 * Пересылается только известный набор полей (без слепого проброса произвольных).
 */
export function buildCallRelay(
  fromUsername: string,
  f: Record<string, unknown>,
): CallRelay | null {
  const type = f.type;
  if (typeof type !== "string" || !CALL_SIGNAL_TYPES.has(type)) return null;
  if (typeof f.to !== "string" || typeof f.callId !== "string") return null;

  const frame: Record<string, unknown> = { type, from: fromUsername, callId: f.callId };
  if (f.sdp !== undefined) frame.sdp = f.sdp;
  if (f.candidate !== undefined) frame.candidate = f.candidate;
  if (typeof f.media === "string") frame.media = f.media;
  if (typeof f.reason === "string") frame.reason = f.reason;
  return { to: f.to, frame };
}

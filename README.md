# cloak

Приватный мессенджер со сквозным шифрованием для узкого круга («для своих»).
Десктоп (Windows/macOS/Linux) + мобильный (iOS/Android). Без веб-версии.

> ⚠️ **Принцип №1:** мы не пишем криптографию сами. Используются только
> аудированные библиотеки (`libsignal`, `OpenMLS`). Любой PR, добавляющий
> «самописную» криптографию, отклоняется.

## Стек

- **Клиент:** Flutter (один код на десктоп и мобайл)
- **Крипто:** libsignal (Signal Protocol, X3DH + Double Ratchet) для 1:1,
  MLS (RFC 9420) для групп — через FFI
- **Локальное хранилище:** SQLCipher, ключи в OS keystore
- **Сервер:** Node.js + TypeScript (Fastify + WebSocket) — zero-knowledge реле
- **Звонки:** WebRTC (1:1 E2E), позже SFU + E2EE для групп
- **Хранилище медиа:** S3/MinIO (только зашифрованные блобы)
- **Метаданные/очередь:** PostgreSQL + Redis

Подробности и модель угроз — в [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Структура

```
cloak/
├── docs/         архитектура, модель угроз, протокол
├── server/       Node.js/TS бэкенд (zero-knowledge реле)
└── app/          Flutter-клиент (появится в фазе 2)
```

## Дорожная карта

> Подробная дорожная карта по всем направлениям — в [docs/ROADMAP.md](docs/ROADMAP.md).

| Фаза | Содержание | Статус |
|------|-----------|--------|
| 0 | Репозиторий, архитектура, каркас сервера | ✅ готово |
| 1 | Аутентификация (пароль+TOTP+инвайты), identity/prekey, **1:1 текст E2E** ✓ | ✅ готово |
| 1+ | PostgreSQL ✓, WebSocket-доставка ✓, инвайт-CLI ✓ | ✅ готово |
| 2 | Flutter-клиент ✓, авторизация ✓, живые 1:1 ✓, персистентность (крипто-состояние + история) ✓ | ✅ готово |
| 3 | Медиа: сервер ✓, клиент (шифр файла + отправка/приём + UI картинок/файлов) ✓ | ✅ готово |
| 3+ | Реалтайм-UX ✓: статус «печатает» (WS-реле), оптимистичная отправка, дебаунс сохранения истории | ✅ готово |
| 4 | **Cloud-чаты (по умолчанию)** ✓ (сервер): хранение (/cloud) + синхронизация + реалтайм; первый чат облачный. Пагинация ✓ (курсор before/limit). Медиа ✓: вложения в облачных 1:1 и беседах/каналах (ссылка на /media + метаданные, текст-подпись опционален; memory+pg-mem) | ✅ сервер |
| 5 | **Секретные чаты (E2E)** ✓: создание (меню «три точки»), **только мобайл** (на ПК отключено), привязка к устройству — секрет в keystore, недоступен с другого устройства | ✅ готово |
| 6 | **Защита секретных чатов** ✓: хардлок скачивания фото (настройка вкл/выкл на чат) + защита от скриншотов (Android FLAG_SECURE, собрано в APK). iOS-аналог — позже (нет iOS-проекта) | ✅ Android |
| 7 | **Аттестация клиента:** Play Integrity (Android) + App Attest (iOS), проверка на сервере; неофициальный/модифицированный клиент → отказ «Скачайте официальный клиент Cloak. Скажите нет небезопасности». Нужны Google/Apple-аккаунты | ⬜ |
| 8 | **Поиск**: люди (клиент+сервер ✓), сообщения внутри чатов — сервер ✓ (/search/messages по облачным 1:1 и беседам/каналам, секретные E2E не ищутся; memory+pg-mem) + UI ✓ (`message_search.dart`) | ✅ готово |
| 9 | Звонки 1:1 (аудио/видео, WebRTC E2E; для секретных — DTLS-SRTP) — **серверный сигналинг ✓**: WS-реле offer/answer/ICE/hangup (`call:*`), zero-knowledge (SDP не интерпретируется). Осталось: WebRTC-клиент | 🟡 сигналинг |
| 10 | **Беседы и каналы (cloud)** — сервер ✓ (создание group/channel, роли owner/admin/member, права записи, история, realtime; memory+pg-mem) + клиентский UI ✓ (`conversations_screen.dart`). Секретные группы (MLS) — позже | ✅ cloud |
| 10+ | **Настройки** — сервер ✓ (уведомления dm/беседы/каналы + звук/пуш, приватность; /me/settings GET+PUT, синхронизация между устройствами; memory+pg-mem) + UI ✓ (`settings_screen.dart`) | ✅ готово |
| 11 | **Хардненинг** — rate-limiting по IP **и по userId** (антибрутфорс auth + антифлуд сообщений + общий лимит), **аудит-лог отказов 429**, лимит JSON-тела (413), security-заголовки (nosniff/DENY/HSTS в проде), лимит WS-соединений на юзера (1013). Настраивается через env. Осталось: оптимизация | 🟡 |

> Оставшиеся **заблокированные пункты** (требуют внешних аккаунтов/железа —
> аттестация Play Integrity/App Attest, iOS-сборка, WebRTC-медиаслой звонков
> [тест на 2 телефонах]) собраны в [docs/CLIENT_TODO.md](docs/CLIENT_TODO.md).
> Всё, что можно сделать кодом (сервер и Flutter-клиент), делаем сами.

## Запуск сервера (dev)

```bash
cd server
npm install
npm run dev        # http://localhost:8080/health
npm run smoke      # проверка аутентификации
npm run e2e        # сквозной E2E (in-memory хранилище)
npm run pgcheck    # тот же E2E против PostgreSQL-адаптера (через pg-mem)
npm run wscheck    # реалтайм-доставка по WebSocket
npm run mediacheck # загрузка/скачивание медиа-блобов
npm run cloudcheck # облачные 1:1 чаты (не-E2E) + синхронизация
npm run usercheck  # профили и поиск людей
npm run groupcheck # беседы и каналы (in-memory)
npm run pggroupcheck # беседы и каналы против PostgreSQL/pg-mem
npm run searchcheck # поиск по сообщениям (in-memory)
npm run pgsearchcheck # поиск по сообщениям против PostgreSQL/pg-mem
npm run paginationcheck # курсорная пагинация (in-memory)
npm run pgpaginationcheck # курсорная пагинация против PostgreSQL/pg-mem
npm run settingscheck # настройки уведомлений/приватности (in-memory)
npm run pgsettingscheck # настройки против PostgreSQL/pg-mem
npm run attachcheck # вложения в сообщениях (in-memory)
npm run pgattachcheck # вложения в сообщениях против PostgreSQL/pg-mem
npm run ratelimitcheck # хардненинг: rate-limit, лимит тела, security-заголовки
npm run callcheck  # сигналинг звонков 1:1 по WebSocket (offer/answer/ICE/hangup)
npm run wscapcheck # лимит одновременных WS-соединений на пользователя
npm run cli -- invite:create 5   # создать инвайт-коды
```

## Хранилище

Интерфейс `Store` ([server/src/store/types.ts](server/src/store/types.ts)) имеет две реализации:

- **in-memory** — по умолчанию в dev (данные не сохраняются);
- **PostgreSQL** ([server/src/store/postgres.ts](server/src/store/postgres.ts)) — включается
  автоматически при заданном `DATABASE_URL`. Схема применяется идемпотентно при
  старте, либо явно через `npm run migrate`. Один и тот же сквозной сценарий
  ([scenario.ts](server/src/scenario.ts)) проходит на обоих хранилищах.

Адаптер проверен и против **настоящего PostgreSQL 18** (`npm run pgcheck:real` —
создаёт временную БД, гоняет E2E, удаляет; нужен `PG_ADMIN_URL` в `server/.env`).

## Аутентификация (фаза 1)

Реализована и проверена сквозным тестом (`npm run smoke`):

| Метод | Путь | Назначение |
|-------|------|-----------|
| POST | `/auth/register` | регистрация по инвайт-коду, возвращает TOTP-секрет |
| POST | `/auth/totp/confirm` | подтверждение 2FA, выдаёт токены |
| POST | `/auth/login` | вход: пароль + TOTP, выдаёт access/refresh-токены |
| GET | `/me` | пример защищённого эндпоинта (Bearer access-токен) |

Пароли хешируются Argon2id, 2FA — TOTP (RFC 6238), токены — JWT.
Пароль защищает только вход на сервер и **не** участвует в E2E-шифровании
(см. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#43-почему-пароль-не-открывает-переписку)).

## Сквозное шифрование (фаза 1) ✓

Работает настоящее E2E через официальный **libsignal** (X3DH + PQXDH + Double
Ratchet). Проверено тестом `npm run e2e`: два клиента обмениваются сообщениями
через сервер, и тест подтверждает, что **в хранилище сервера только шифртекст**.

| Метод | Путь | Назначение |
|-------|------|-----------|
| POST | `/keys` | публикация identity + prekey-бандла устройства (сервер проверяет подписи) |
| GET | `/keys/:username` | получить бандл получателя (X3DH/PQXDH), одноразовый prekey потребляется |
| POST | `/messages` | положить шифрблоб в очередь получателя |
| GET | `/messages?deviceId=N` | забрать свою очередь (резерв/синхронизация) |
| POST | `/messages/ack` | подтвердить доставку (удалить из очереди) |
| WS | `/ws?token&deviceId` | реалтайм: пуш новых сообщений, дренаж очереди при подключении, ack |
| POST | `/media` | загрузить шифрблоб (octet-stream), вернёт id |
| GET | `/media/:id` | скачать шифрблоб |

Доставка работает в реалтайме: при `POST /messages` сервер пушит шифрблоб
подключённому получателю по WebSocket; офлайн-сообщения копятся в очереди и
дренируются при следующем подключении. Проверено тестом `npm run wscheck`.

Эталонный клиент протокола — [server/src/signal/refclient.ts](server/src/signal/refclient.ts)
(основа для будущего Flutter-клиента в фазе 2).

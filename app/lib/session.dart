import 'package:flutter/foundation.dart';

import 'api/api_client.dart';
import 'api/dto.dart';
import 'api/ws_client.dart';
import 'chat/chat_service.dart';
import 'config.dart';
import 'crypto/ffi_signal_engine.dart';
import 'crypto/signal_engine.dart';
import 'store/secure_store.dart';
import 'store/history_store.dart';

/// Этап жизненного цикла авторизации.
enum AuthStage {
  /// Идёт восстановление сохранённой сессии при старте.
  loading,

  /// Не авторизован — показываем экран входа/регистрации.
  unauthenticated,

  /// Аккаунт создан, ждём подтверждения TOTP (между register и confirm).
  awaitingTotp,

  /// Авторизован — токены есть, устройство зарегистрировано.
  authenticated,
}

/// Контроллер сессии: единая точка состояния авторизации, REST/WS-клиентов и
/// крипто-движка. UI подписывается на него через [ChangeNotifier].
///
/// Крипто берётся через [SignalEngine] — по умолчанию [FfiSignalEngine]
/// (официальный libsignal через Rust-мост).
class Session extends ChangeNotifier {
  final AppConfig config;
  final ApiClient api;
  final WsClient ws;
  final SecureStore store;
  final SignalEngine crypto;
  late final HistoryStore _history = HistoryStore(
    loadKey: store.loadHistoryKey,
    saveKey: store.saveHistoryKey,
  );

  /// Сервис чатов; создаётся после успешной авторизации.
  ChatService? chat;

  AuthStage _stage = AuthStage.loading;
  String? _username;
  int? _deviceId;
  String? _lastError;

  /// Незавершённая регистрация: нужны для шага confirmTotp.
  RegisterResult? _pendingRegister;
  String? _pendingPassword;

  Session({
    AppConfig? config,
    ApiClient? api,
    WsClient? ws,
    SecureStore? store,
    SignalEngine? crypto,
  }) : config = config ?? AppConfig.dev,
       api = api ?? ApiClient(config ?? AppConfig.dev),
       ws = ws ?? WsClient(config ?? AppConfig.dev),
       store = store ?? SecureStore(),
       crypto = crypto ?? FfiSignalEngine();

  AuthStage get stage => _stage;
  String? get username => _username;
  int? get deviceId => _deviceId;
  String? get lastError => _lastError;
  RegisterResult? get pendingRegister => _pendingRegister;

  /// Попытаться восстановить сессию из keystore при запуске приложения.
  Future<void> bootstrap() async {
    final saved = await store.loadSession();
    final cryptoState = saved == null ? null : await store.loadCryptoState();
    if (saved == null || cryptoState == null) {
      // Без сохранённого крипто-состояния восстановить E2E нельзя — просим
      // авторизоваться заново (повторная публикация ключей).
      if (saved != null) await store.clear();
      _set(AuthStage.unauthenticated);
      return;
    }
    api.accessToken = saved.accessToken;
    _username = saved.username;
    _deviceId = saved.deviceId;
    // Восстанавливаем крипто-состояние прошлого запуска: identity, сессии, prekey'и.
    await crypto.restoreAccount(
      username: saved.username,
      deviceId: saved.deviceId,
      state: cryptoState,
    );
    _set(AuthStage.authenticated);
    await _connectRealtime();
  }

  /// Шаг 1: регистрация по инвайту. Переводит в [AuthStage.awaitingTotp].
  Future<void> register({
    required String inviteCode,
    required String username,
    required String password,
  }) async {
    await _guard(() async {
      final res = await api.register(
        inviteCode: inviteCode,
        username: username,
        password: password,
      );
      _pendingRegister = res;
      _pendingPassword = password;
      _username = username;
      _set(AuthStage.awaitingTotp);
    });
  }

  /// Шаг 2: подтверждение TOTP после register. Выдаёт токены и регистрирует
  /// устройство (публикация prekey-бандла) — последнее требует FFI-движка.
  Future<void> confirmTotp(String code) async {
    final pending = _pendingRegister;
    final password = _pendingPassword;
    if (pending == null || password == null) {
      _fail('Нет незавершённой регистрации.');
      return;
    }
    await _guard(() async {
      final tokens = await api.confirmTotp(
        username: pending.username,
        password: password,
        code: code,
      );
      await _onAuthenticated(pending.username, tokens, registerDevice: true);
      _pendingRegister = null;
      _pendingPassword = null;
    });
  }

  /// Вход существующего пользователя: пароль + TOTP.
  Future<void> login({
    required String username,
    required String password,
    required String totp,
  }) async {
    await _guard(() async {
      final tokens = await api.login(
        username: username,
        password: password,
        totp: totp,
      );
      // На уже знакомом устройстве deviceId восстанавливается из keystore;
      // на новом — потребуется публикация ключей (FFI-движок, следующий срез).
      final saved = await store.loadSession();
      await _onAuthenticated(
        username,
        tokens,
        registerDevice: saved?.username != username,
        knownDeviceId: saved?.username == username ? saved?.deviceId : null,
      );
    });
  }

  Future<void> logout() async {
    chat?.dispose();
    chat = null;
    await ws.disconnect();
    await store.clear();
    await _history.clear();
    api.accessToken = null;
    _username = null;
    _deviceId = null;
    _set(AuthStage.unauthenticated);
  }

  // --- внутреннее ---

  Future<void> _onAuthenticated(
    String username,
    TokenPair tokens, {
    required bool registerDevice,
    int? knownDeviceId,
  }) async {
    api.accessToken = tokens.accessToken;
    _username = username;
    await crypto.bindAccount(username: username, deviceId: knownDeviceId);

    if (knownDeviceId != null) {
      _deviceId = knownDeviceId;
    } else if (registerDevice) {
      // Публикация identity/prekey-бандла через libsignal, затем фиксируем
      // назначенный сервером deviceId в крипто-движке.
      final payload = await crypto.buildRegistration();
      _deviceId = await api.publishKeys(payload);
      await crypto.setDeviceId(_deviceId!);
    }

    // Снимок крипто-состояния (identity/prekey'и/сессии) — чтобы переживало рестарт.
    await _persistCryptoState();
    await store.saveSession(
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      username: username,
      deviceId: _deviceId ?? 0,
    );
    _set(AuthStage.authenticated);
    await _connectRealtime();
  }

  /// Сохранить снапшот крипто-состояния движка в keystore.
  Future<void> _persistCryptoState() async {
    final state = await crypto.exportState();
    if (state != null) await store.saveCryptoState(state);
  }

  Future<void> _connectRealtime() async {
    final token = api.accessToken;
    final deviceId = _deviceId;
    if (token == null || deviceId == null || deviceId == 0) return;
    try {
      await ws.connect(token: token, deviceId: deviceId);
    } catch (_) {
      // Реалтайм опционален: офлайн-очередь дренируется при следующем коннекте.
    }
    _initChat();
  }

  void _initChat() {
    final username = _username;
    final deviceId = _deviceId;
    if (username == null || deviceId == null || deviceId == 0) return;
    chat?.dispose();
    chat = ChatService(
      api: api,
      ws: ws,
      crypto: crypto,
      myUsername: username,
      myDeviceId: deviceId,
      onStateChanged: _persistCryptoState,
      history: _history,
    )..start();
    notifyListeners();
  }

  Future<void> _guard(Future<void> Function() action) async {
    _lastError = null;
    try {
      await action();
    } on ApiException catch (e) {
      _fail(e.message);
    } on UnimplementedError catch (e) {
      _fail(e.message ?? 'Не реализовано.');
    } catch (e) {
      _fail('Сбой сети или сервера: $e');
    }
  }

  void _fail(String message) {
    _lastError = message;
    notifyListeners();
  }

  void _set(AuthStage stage) {
    _stage = stage;
    notifyListeners();
  }

  @override
  void dispose() {
    chat?.dispose();
    ws.dispose();
    api.close();
    super.dispose();
  }
}

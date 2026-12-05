/// Конфигурация клиента. Адрес gateway берётся из --dart-define=CLOAK_SERVER,
/// иначе локальный dev-сервер. Менять сервер в проде — через сборочный define,
/// а не хардкодом.
class AppConfig {
  /// Базовый HTTP(S)-адрес gateway, например http://localhost:8080.
  final String serverBaseUrl;

  const AppConfig({required this.serverBaseUrl});

  static const AppConfig dev = AppConfig(
    serverBaseUrl: String.fromEnvironment(
      'CLOAK_SERVER',
      defaultValue: 'http://localhost:8080',
    ),
  );

  /// ws(s)-схема того же origin для реалтайм-канала /ws.
  Uri wsUri({required String token, required int deviceId}) {
    final http = Uri.parse(serverBaseUrl);
    final wsScheme = http.scheme == 'https' ? 'wss' : 'ws';
    return http.replace(
      scheme: wsScheme,
      path: '/ws',
      queryParameters: {'token': token, 'deviceId': '$deviceId'},
    );
  }
}

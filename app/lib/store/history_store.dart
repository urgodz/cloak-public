import 'dart:convert';
import 'dart:io';

import 'package:cryptography/cryptography.dart';
import 'package:path_provider/path_provider.dart';

import '../chat/models.dart';

/// Локальное ЗАШИФРОВАННОЕ хранилище истории переписки.
///
/// История сериализуется в JSON и шифруется AES-256-GCM (библиотека
/// `cryptography`, свою крипту не пишем). Ключ (32 байта, base64) берётся через
/// [loadKey]/[saveKey] (в проде — OS-keystore), шифртекст пишется файлом в
/// app-data. Сервер истории не видит; на диске она недоступна без ключа.
///
/// Зависимости инъектируются (ключ-функции и директория), чтобы хранилище
/// тестировалось без платформенных плагинов.
class HistoryStore {
  final Future<String?> Function() loadKey;
  final Future<void> Function(String) saveKey;

  /// Каталог для файла истории; null — стандартный app-data (path_provider).
  /// Параметр для тестов (подмена директории).
  final Directory? dir;
  final AesGcm _algo = AesGcm.with256bits();

  /// Цепочка для последовательной записи (без гонок при частых сохранениях).
  Future<void> _writeChain = Future.value();

  HistoryStore({required this.loadKey, required this.saveKey, this.dir});

  Future<File> _file() async {
    final base = dir ?? await getApplicationSupportDirectory();
    return File('${base.path}/cloak_history.enc');
  }

  Future<SecretKey> _key() async {
    final existing = await loadKey();
    if (existing != null) {
      return SecretKey(base64Decode(existing));
    }
    final key = await _algo.newSecretKey();
    final bytes = await key.extractBytes();
    await saveKey(base64Encode(bytes));
    return SecretKey(bytes);
  }

  /// Загрузить и расшифровать историю. Пустой список — если файла нет или он
  /// не читается (повреждён/другой ключ).
  Future<List<Conversation>> load() async {
    try {
      final file = await _file();
      if (!await file.exists()) return [];
      final bytes = await file.readAsBytes();
      final nonceLen = _algo.nonceLength; // 12
      const macLen = 16; // GCM tag
      if (bytes.length < nonceLen + macLen) return [];
      final nonce = bytes.sublist(0, nonceLen);
      final mac = bytes.sublist(bytes.length - macLen);
      final cipher = bytes.sublist(nonceLen, bytes.length - macLen);
      final clear = await _algo.decrypt(
        SecretBox(cipher, nonce: nonce, mac: Mac(mac)),
        secretKey: await _key(),
      );
      final map = jsonDecode(utf8.decode(clear)) as Map<String, dynamic>;
      return (map['conversations'] as List)
          .map((e) => Conversation.fromJson(e as Map<String, dynamic>))
          .toList();
    } catch (_) {
      return [];
    }
  }

  /// Зашифровать и сохранить историю (атомарно через temp-файл).
  Future<void> save(List<Conversation> conversations) {
    _writeChain = _writeChain.then((_) => _doSave(conversations));
    return _writeChain;
  }

  Future<void> _doSave(List<Conversation> conversations) async {
    final json = jsonEncode({
      'conversations': conversations.map((c) => c.toJson()).toList(),
    });
    final box = await _algo.encrypt(utf8.encode(json), secretKey: await _key());
    final out = <int>[...box.nonce, ...box.cipherText, ...box.mac.bytes];
    final file = await _file();
    final tmp = File('${file.path}.tmp');
    await tmp.writeAsBytes(out, flush: true);
    await tmp.rename(file.path);
  }

  /// Удалить файл истории (при выходе из аккаунта).
  Future<void> clear() async {
    try {
      final file = await _file();
      if (await file.exists()) await file.delete();
    } catch (_) {}
  }
}

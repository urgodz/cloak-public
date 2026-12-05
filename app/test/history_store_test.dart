import 'dart:convert';
import 'dart:io';

import 'package:cloak/chat/models.dart';
import 'package:cloak/store/history_store.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('история шифруется и восстанавливается между «запусками»', () async {
    final tmp = await Directory.systemTemp.createTemp('cloak_hist_test');
    String? key; // имитация OS-keystore

    HistoryStore makeStore() => HistoryStore(
          loadKey: () async => key,
          saveKey: (k) async => key = k,
          dir: tmp,
        );

    // Пустая история, если файла ещё нет.
    expect(await makeStore().load(), isEmpty);

    // Сохраняем диалог.
    final conv = Conversation('bob')
      ..messages.add(ChatMessage(
          text: 'привет, секрет',
          outgoing: true,
          time: DateTime.fromMillisecondsSinceEpoch(1000)))
      ..messages.add(ChatMessage(
          text: 'и тебе',
          outgoing: false,
          time: DateTime.fromMillisecondsSinceEpoch(2000)));
    await makeStore().save([conv]);

    // На диске — шифртекст: открытого текста там нет.
    final raw = await File('${tmp.path}/cloak_history.enc').readAsBytes();
    expect(utf8.decode(raw, allowMalformed: true).contains('секрет'), isFalse);

    // Новый стор (как после перезапуска) с тем же ключом читает историю.
    final loaded = await makeStore().load();
    expect(loaded.length, 1);
    expect(loaded.first.peerUsername, 'bob');
    expect(loaded.first.messages.map((m) => m.text).toList(),
        ['привет, секрет', 'и тебе']);
    expect(loaded.first.messages.first.outgoing, isTrue);

    // С другим ключом — расшифровать нельзя, история пустая (без краша).
    final wrongKey = makeStore();
    key = base64Encode(List<int>.filled(32, 7));
    expect(await wrongKey.load(), isEmpty);

    await tmp.delete(recursive: true);
  });
}

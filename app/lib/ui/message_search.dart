import 'dart:async';
import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../api/dto.dart';
import '../theme.dart';

/// Открыть поиск по сообщениям. Возвращает @юзернейм собеседника (для облачного
/// 1:1), чтобы открыть этот чат; null — если закрыли без выбора.
/// [myUsername] нужен, чтобы определить собеседника в найденном 1:1.
Future<String?> showMessageSearch(BuildContext context, ApiClient api, String myUsername) {
  return showDialog<String>(
    context: context,
    builder: (_) => _MessageSearchDialog(api: api, myUsername: myUsername),
  );
}

class _MessageSearchDialog extends StatefulWidget {
  final ApiClient api;
  final String myUsername;
  const _MessageSearchDialog({required this.api, required this.myUsername});

  @override
  State<_MessageSearchDialog> createState() => _MessageSearchDialogState();
}

class _MessageSearchDialogState extends State<_MessageSearchDialog> {
  final _controller = TextEditingController();
  Timer? _debounce;
  MessageSearchResults? _results;
  bool _loading = false;
  String _query = '';

  @override
  void dispose() {
    _debounce?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _onChanged(String value) {
    _query = value.trim();
    _debounce?.cancel();
    if (_query.isEmpty) {
      setState(() => _results = null);
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 250), _search);
  }

  Future<void> _search() async {
    final q = _query;
    if (q.isEmpty) return;
    setState(() => _loading = true);
    try {
      final res = await widget.api.searchMessages(q);
      if (mounted && q == _query) setState(() => _results = res);
    } catch (_) {
      if (mounted) setState(() => _results = const MessageSearchResults(cloud: [], groups: []));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  String _peerOf(CloudMessageDto m) =>
      m.fromUsername == widget.myUsername ? m.toUsername : m.fromUsername;

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Поиск по сообщениям'),
      content: SizedBox(
        width: 380,
        height: 420,
        child: Column(
          children: [
            TextField(
              controller: _controller,
              autofocus: true,
              onChanged: _onChanged,
              decoration: InputDecoration(
                hintText: 'текст сообщения',
                prefixIcon: const Icon(Icons.search, size: 20),
                filled: true,
                fillColor: CloakColors.search,
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                  borderSide: BorderSide.none,
                ),
              ),
            ),
            const SizedBox(height: 8),
            Expanded(child: _body()),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Закрыть')),
      ],
    );
  }

  Widget _body() {
    if (_loading && _results == null) {
      return const Center(child: CircularProgressIndicator(color: CloakColors.accent));
    }
    if (_query.isEmpty || _results == null) {
      return const Center(
        child: Text('Введите текст для поиска по чатам',
            style: TextStyle(color: CloakColors.textMuted, fontSize: 14)),
      );
    }
    final cloud = _results!.cloud;
    final groups = _results!.groups;
    if (cloud.isEmpty && groups.isEmpty) {
      return const Center(
        child: Text('Ничего не найдено',
            style: TextStyle(color: CloakColors.textMuted, fontSize: 14)),
      );
    }
    return ListView(
      children: [
        if (cloud.isNotEmpty) _section('В личных'),
        ...cloud.map((m) {
          final peer = _peerOf(m);
          return ListTile(
            leading: const Icon(Icons.person_outline, color: CloakColors.accent),
            title: Text('@$peer', style: const TextStyle(fontSize: 14)),
            subtitle: Text(m.body, maxLines: 1, overflow: TextOverflow.ellipsis),
            trailing: Text(_hhmm(m.createdAt),
                style: const TextStyle(fontSize: 11, color: CloakColors.textMuted)),
            onTap: () => Navigator.pop(context, peer),
          );
        }),
        if (groups.isNotEmpty) _section('В беседах и каналах'),
        ...groups.map((g) => ListTile(
              leading: Icon(g.kind == 'channel' ? Icons.campaign_outlined : Icons.groups_outlined,
                  color: CloakColors.accent),
              title: Text(g.convTitle ?? 'Беседа', style: const TextStyle(fontSize: 14)),
              subtitle: Text('${g.fromUsername}: ${g.body}',
                  maxLines: 1, overflow: TextOverflow.ellipsis),
              trailing: Text(_hhmm(g.createdAt),
                  style: const TextStyle(fontSize: 11, color: CloakColors.textMuted)),
            )),
      ],
    );
  }

  Widget _section(String text) => Padding(
        padding: const EdgeInsets.fromLTRB(4, 10, 4, 4),
        child: Text(text,
            style: const TextStyle(
                fontSize: 12, fontWeight: FontWeight.w700, color: CloakColors.textMuted)),
      );

  static String _hhmm(int ms) {
    final d = DateTime.fromMillisecondsSinceEpoch(ms).toLocal();
    return '${d.hour.toString().padLeft(2, '0')}:${d.minute.toString().padLeft(2, '0')}';
  }
}

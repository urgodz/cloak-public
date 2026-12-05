import 'dart:async';
import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../api/dto.dart';
import '../theme.dart';
import 'avatar.dart';

/// Открыть диалог поиска людей. Возвращает выбранный @юзернейм или null.
Future<String?> showPeopleSearch(BuildContext context, ApiClient api) {
  return showDialog<String>(
    context: context,
    builder: (_) => _PeopleSearchDialog(api: api),
  );
}

class _PeopleSearchDialog extends StatefulWidget {
  final ApiClient api;
  const _PeopleSearchDialog({required this.api});

  @override
  State<_PeopleSearchDialog> createState() => _PeopleSearchDialogState();
}

class _PeopleSearchDialogState extends State<_PeopleSearchDialog> {
  final _controller = TextEditingController();
  Timer? _debounce;
  List<PublicProfile> _results = const [];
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
      setState(() => _results = const []);
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 250), _search);
  }

  Future<void> _search() async {
    final q = _query;
    if (q.isEmpty) return;
    setState(() => _loading = true);
    try {
      final users = await widget.api.searchUsers(q);
      if (mounted && q == _query) setState(() => _results = users);
    } catch (_) {
      if (mounted) setState(() => _results = const []);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Найти человека'),
      content: SizedBox(
        width: 360,
        height: 380,
        child: Column(
          children: [
            TextField(
              controller: _controller,
              autofocus: true,
              onChanged: _onChanged,
              decoration: InputDecoration(
                hintText: '@юзернейм',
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
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Отмена'),
        ),
      ],
    );
  }

  Widget _body() {
    if (_loading && _results.isEmpty) {
      return const Center(child: CircularProgressIndicator(color: CloakColors.accent));
    }
    if (_query.isEmpty) {
      return const Center(
        child: Text('Введите @юзернейм для поиска',
            style: TextStyle(color: CloakColors.textMuted, fontSize: 14)),
      );
    }
    if (_results.isEmpty) {
      // Ничего не нашли — предложить написать точному @юзернейму.
      return ListView(
        children: [
          ListTile(
            leading: const Icon(Icons.alternate_email, color: CloakColors.accent),
            title: Text('Написать @$_query'),
            subtitle: const Text('если знаете точный юзернейм'),
            onTap: () => Navigator.pop(context, _query),
          ),
        ],
      );
    }
    return ListView.builder(
      itemCount: _results.length,
      itemBuilder: (context, i) {
        final u = _results[i];
        return ListTile(
          leading: AvatarImage(
            api: widget.api,
            mediaId: u.avatarMediaId,
            initials: (u.username.isNotEmpty ? u.username[0] : '?').toUpperCase(),
            color: CloakColors.accentSoft,
            size: 40,
          ),
          title: Row(
            children: [
              Flexible(child: Text(u.displayOrUsername, overflow: TextOverflow.ellipsis)),
              if (u.isAdmin) ...[
                const SizedBox(width: 6),
                const Icon(Icons.verified, size: 15, color: CloakColors.accent),
              ],
            ],
          ),
          subtitle: Text('@${u.username}',
              style: const TextStyle(color: CloakColors.textMuted)),
          onTap: () => Navigator.pop(context, u.username),
        );
      },
    );
  }
}

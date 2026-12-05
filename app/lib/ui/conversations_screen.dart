import 'dart:async';
import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../api/dto.dart';
import '../api/ws_client.dart';
import '../theme.dart';
import 'people_search.dart';

/// Экран списка бесед и каналов + создание. Открывается из NavRail.
class ConversationsScreen extends StatefulWidget {
  final ApiClient api;
  final WsClient ws;
  final String myUsername;
  const ConversationsScreen({
    super.key,
    required this.api,
    required this.ws,
    required this.myUsername,
  });

  @override
  State<ConversationsScreen> createState() => _ConversationsScreenState();
}

class _ConversationsScreenState extends State<ConversationsScreen> {
  List<ConversationDto> _items = const [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final items = await widget.api.listConversations();
      if (!mounted) return;
      setState(() {
        _items = items;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = 'Не удалось загрузить: $e';
        _loading = false;
      });
    }
  }

  Future<void> _create() async {
    final created = await showDialog<ConversationDto>(
      context: context,
      builder: (_) => _CreateConversationDialog(api: widget.api),
    );
    if (created != null && mounted) {
      await _load();
      _open(created);
    }
  }

  void _open(ConversationDto c) {
    Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => GroupChatScreen(
        api: widget.api,
        ws: widget.ws,
        myUsername: widget.myUsername,
        conversation: c,
      ),
    ));
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: CloakColors.wallpaper,
      appBar: AppBar(
        title: const Text('Беседы и каналы'),
        backgroundColor: Colors.white,
        foregroundColor: CloakColors.textPrimary,
        actions: [
          IconButton(onPressed: _load, icon: const Icon(Icons.refresh), tooltip: 'Обновить'),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        backgroundColor: CloakColors.accent,
        onPressed: _create,
        icon: const Icon(Icons.add),
        label: const Text('Создать'),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator(color: CloakColors.accent))
          : _error != null
              ? Center(child: Text(_error!, style: const TextStyle(color: Color(0xFFD64545))))
              : _items.isEmpty
                  ? const Center(
                      child: Text('Пока нет бесед и каналов',
                          style: TextStyle(color: CloakColors.textMuted, fontSize: 15)))
                  : ListView.builder(
                      itemCount: _items.length,
                      itemBuilder: (context, i) {
                        final c = _items[i];
                        return ListTile(
                          leading: CircleAvatar(
                            backgroundColor: CloakColors.accentSoft,
                            child: Icon(
                              c.isChannel ? Icons.campaign : Icons.groups,
                              color: Colors.white,
                              size: 20,
                            ),
                          ),
                          title: Text(c.title),
                          subtitle: Text(
                            '${c.isChannel ? 'Канал' : 'Беседа'} · ${_roleLabel(c.myRole)}',
                            style: const TextStyle(color: CloakColors.textMuted, fontSize: 12),
                          ),
                          onTap: () => _open(c),
                        );
                      },
                    ),
    );
  }
}

String _roleLabel(String role) => switch (role) {
      'owner' => 'владелец',
      'admin' => 'админ',
      _ => 'участник',
    };

/// Диалог создания беседы/канала: тип + название + участники.
class _CreateConversationDialog extends StatefulWidget {
  final ApiClient api;
  const _CreateConversationDialog({required this.api});

  @override
  State<_CreateConversationDialog> createState() => _CreateConversationDialogState();
}

class _CreateConversationDialogState extends State<_CreateConversationDialog> {
  String _kind = 'group';
  final _title = TextEditingController();
  final List<String> _members = [];
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  Future<void> _addMember() async {
    final u = await showPeopleSearch(context, widget.api);
    if (u != null && u.isNotEmpty && !_members.contains(u)) {
      setState(() => _members.add(u));
    }
  }

  Future<void> _create() async {
    final title = _title.text.trim();
    if (title.isEmpty) {
      setState(() => _error = 'Укажите название.');
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final c = await widget.api.createConversation(kind: _kind, title: title, members: _members);
      if (mounted) Navigator.pop(context, c);
    } on ApiException catch (e) {
      setState(() {
        _error = e.message;
        _saving = false;
      });
    } catch (e) {
      setState(() {
        _error = 'Не удалось создать: $e';
        _saving = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Новая беседа / канал'),
      content: SizedBox(
        width: 380,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SegmentedButton<String>(
              segments: const [
                ButtonSegment(value: 'group', label: Text('Беседа'), icon: Icon(Icons.groups)),
                ButtonSegment(value: 'channel', label: Text('Канал'), icon: Icon(Icons.campaign)),
              ],
              selected: {_kind},
              onSelectionChanged: _saving ? null : (s) => setState(() => _kind = s.first),
            ),
            const SizedBox(height: 6),
            Text(
              _kind == 'channel'
                  ? 'В канале пишут только владелец и админы, остальные читают.'
                  : 'В беседе пишут все участники.',
              style: const TextStyle(fontSize: 12, color: CloakColors.textMuted),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _title,
              maxLength: 128,
              decoration: const InputDecoration(labelText: 'Название'),
            ),
            Row(
              children: [
                const Text('Участники:', style: TextStyle(color: CloakColors.textMuted)),
                const Spacer(),
                TextButton.icon(
                  onPressed: _saving ? null : _addMember,
                  icon: const Icon(Icons.person_add_alt, size: 18),
                  label: const Text('Добавить'),
                ),
              ],
            ),
            if (_members.isNotEmpty)
              Wrap(
                spacing: 6,
                runSpacing: 4,
                children: _members
                    .map((u) => Chip(
                          label: Text('@$u'),
                          onDeleted: _saving ? null : () => setState(() => _members.remove(u)),
                        ))
                    .toList(),
              ),
            if (_error != null) ...[
              const SizedBox(height: 8),
              Text(_error!, style: const TextStyle(color: Color(0xFFD64545), fontSize: 13)),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: _saving ? null : () => Navigator.pop(context),
          child: const Text('Отмена'),
        ),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: CloakColors.accent),
          onPressed: _saving ? null : _create,
          child: _saving
              ? const SizedBox(
                  width: 18, height: 18,
                  child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
              : const Text('Создать'),
        ),
      ],
    );
  }
}

/// Экран одной беседы/канала: сообщения + отправка + участники.
class GroupChatScreen extends StatefulWidget {
  final ApiClient api;
  final WsClient ws;
  final String myUsername;
  final ConversationDto conversation;
  const GroupChatScreen({
    super.key,
    required this.api,
    required this.ws,
    required this.myUsername,
    required this.conversation,
  });

  @override
  State<GroupChatScreen> createState() => _GroupChatScreenState();
}

class _GroupChatScreenState extends State<GroupChatScreen> {
  final _composer = TextEditingController();
  final _scroll = ScrollController();
  final List<GroupMessageDto> _messages = [];
  final Set<String> _seen = {};
  StreamSubscription? _sub;
  bool _loading = true;
  bool _sending = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _sub = widget.ws.group.listen((m) {
      if (m.convId == widget.conversation.id) _add(m);
    });
    _load();
  }

  @override
  void dispose() {
    _sub?.cancel();
    _composer.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _add(GroupMessageDto m) {
    if (_seen.contains(m.id)) return;
    _seen.add(m.id);
    setState(() => _messages.add(m));
    _scrollToBottom();
  }

  Future<void> _load() async {
    try {
      final msgs = await widget.api.conversationMessages(widget.conversation.id);
      if (!mounted) return;
      setState(() {
        for (final m in msgs) {
          if (_seen.add(m.id)) _messages.add(m);
        }
        _messages.sort((a, b) => a.createdAt.compareTo(b.createdAt));
        _loading = false;
      });
      _scrollToBottom();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = 'Не удалось загрузить историю: $e';
        _loading = false;
      });
    }
  }

  Future<void> _send() async {
    final text = _composer.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() => _sending = true);
    _composer.clear();
    try {
      await widget.api.sendConversationMessage(widget.conversation.id, text: text);
      // Сообщение придёт обратно реалтайм-кадром {type:"group"} и добавится с дедупом.
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = 'Не удалось отправить: $e');
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) _scroll.jumpTo(_scroll.position.maxScrollExtent);
    });
  }

  Future<void> _openMembers() async {
    await showDialog<void>(
      context: context,
      builder: (_) => _MembersDialog(api: widget.api, conversation: widget.conversation),
    );
  }

  Future<void> _leave() async {
    try {
      await widget.api.removeConversationMember(widget.conversation.id, widget.myUsername);
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Не вышло выйти: $e')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.conversation;
    return Scaffold(
      backgroundColor: CloakColors.wallpaper,
      appBar: AppBar(
        backgroundColor: Colors.white,
        foregroundColor: CloakColors.textPrimary,
        title: Row(
          children: [
            Icon(c.isChannel ? Icons.campaign : Icons.groups, size: 20, color: CloakColors.accent),
            const SizedBox(width: 8),
            Flexible(child: Text(c.title, overflow: TextOverflow.ellipsis)),
          ],
        ),
        actions: [
          IconButton(onPressed: _openMembers, icon: const Icon(Icons.people_outline), tooltip: 'Участники'),
          PopupMenuButton<String>(
            onSelected: (v) {
              if (v == 'leave') _leave();
            },
            itemBuilder: (_) => [
              const PopupMenuItem(value: 'leave', child: Text('Выйти')),
            ],
          ),
        ],
      ),
      body: Column(
        children: [
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator(color: CloakColors.accent))
                : _messages.isEmpty
                    ? const Center(
                        child: Text('Сообщений пока нет',
                            style: TextStyle(color: CloakColors.textMuted)))
                    : ListView.builder(
                        controller: _scroll,
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                        itemCount: _messages.length,
                        itemBuilder: (context, i) => _bubble(_messages[i]),
                      ),
          ),
          if (_error != null)
            Container(
              width: double.infinity,
              color: const Color(0xFFFCE8E8),
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              child: Text(_error!, style: const TextStyle(color: Color(0xFFD64545), fontSize: 13)),
            ),
          _composerBar(c),
        ],
      ),
    );
  }

  Widget _bubble(GroupMessageDto m) {
    final out = m.fromUsername == widget.myUsername;
    return Align(
      alignment: out ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 4),
        constraints: const BoxConstraints(maxWidth: 460),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        decoration: BoxDecoration(
          color: out ? CloakColors.bubbleOut : CloakColors.bubbleIn,
          borderRadius: BorderRadius.circular(14),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            if (!out)
              Text('@${m.fromUsername}',
                  style: const TextStyle(
                      fontSize: 12, fontWeight: FontWeight.w700, color: CloakColors.accent)),
            if (m.media != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 2),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(m.media!.isImage ? Icons.image_outlined : Icons.attach_file,
                        size: 16, color: out ? Colors.white : CloakColors.textPrimary),
                    const SizedBox(width: 4),
                    Flexible(
                      child: Text(m.media!.name,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                              color: out ? Colors.white : CloakColors.textPrimary, fontSize: 13)),
                    ),
                  ],
                ),
              ),
            if (m.body.isNotEmpty)
              Text(m.body,
                  style: TextStyle(
                      color: out ? Colors.white : CloakColors.textPrimary, fontSize: 14)),
            Text(_hhmm(m.createdAt),
                style: TextStyle(
                    color: (out ? Colors.white : CloakColors.textMuted).withValues(alpha: 0.7),
                    fontSize: 11)),
          ],
        ),
      ),
    );
  }

  Widget _composerBar(ConversationDto c) {
    if (!c.canWrite) {
      return Container(
        width: double.infinity,
        color: Colors.white,
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
        child: const Text('Только владелец и админы могут писать в канал.',
            textAlign: TextAlign.center,
            style: TextStyle(color: CloakColors.textMuted, fontSize: 13)),
      );
    }
    return Container(
      color: Colors.white,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
      child: Row(
        children: [
          Expanded(
            child: TextField(
              controller: _composer,
              minLines: 1,
              maxLines: 5,
              textInputAction: TextInputAction.send,
              onSubmitted: (_) => _send(),
              decoration: InputDecoration(
                hintText: 'Сообщение…',
                filled: true,
                fillColor: CloakColors.search,
                contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(20),
                  borderSide: BorderSide.none,
                ),
              ),
            ),
          ),
          const SizedBox(width: 12),
          GestureDetector(
            onTap: _send,
            child: Container(
              width: 44,
              height: 44,
              decoration: const BoxDecoration(color: CloakColors.accent, shape: BoxShape.circle),
              child: const Icon(Icons.send, color: Colors.white, size: 20),
            ),
          ),
        ],
      ),
    );
  }

  static String _hhmm(int ms) {
    final d = DateTime.fromMillisecondsSinceEpoch(ms).toLocal();
    return '${d.hour.toString().padLeft(2, '0')}:${d.minute.toString().padLeft(2, '0')}';
  }
}

/// Диалог участников: список + добавление/удаление (для владельца/админа).
class _MembersDialog extends StatefulWidget {
  final ApiClient api;
  final ConversationDto conversation;
  const _MembersDialog({required this.api, required this.conversation});

  @override
  State<_MembersDialog> createState() => _MembersDialogState();
}

class _MembersDialogState extends State<_MembersDialog> {
  List<ConversationMemberDto> _members = const [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final m = await widget.api.conversationMembers(widget.conversation.id);
      if (!mounted) return;
      setState(() {
        _members = m;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = 'Не удалось загрузить: $e';
        _loading = false;
      });
    }
  }

  Future<void> _add() async {
    final u = await showPeopleSearch(context, widget.api);
    if (u == null || u.isEmpty) return;
    try {
      await widget.api.addConversationMember(widget.conversation.id, u);
      await _load();
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  Future<void> _remove(String username) async {
    try {
      await widget.api.removeConversationMember(widget.conversation.id, username);
      await _load();
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  @override
  Widget build(BuildContext context) {
    final canManage = widget.conversation.canManage;
    return AlertDialog(
      title: const Text('Участники'),
      content: SizedBox(
        width: 360,
        height: 360,
        child: _loading
            ? const Center(child: CircularProgressIndicator(color: CloakColors.accent))
            : Column(
                children: [
                  if (canManage)
                    Align(
                      alignment: Alignment.centerRight,
                      child: TextButton.icon(
                        onPressed: _add,
                        icon: const Icon(Icons.person_add_alt, size: 18),
                        label: const Text('Добавить'),
                      ),
                    ),
                  if (_error != null)
                    Text(_error!, style: const TextStyle(color: Color(0xFFD64545), fontSize: 12)),
                  Expanded(
                    child: ListView(
                      children: _members.map((m) {
                        final isOwner = m.role == 'owner';
                        return ListTile(
                          dense: true,
                          leading: CircleAvatar(
                            backgroundColor: CloakColors.accentSoft,
                            child: Text((m.username.isNotEmpty ? m.username[0] : '?').toUpperCase(),
                                style: const TextStyle(color: Colors.white)),
                          ),
                          title: Text('@${m.username}'),
                          subtitle: Text(_roleLabel(m.role),
                              style: const TextStyle(fontSize: 12, color: CloakColors.textMuted)),
                          trailing: (canManage && !isOwner)
                              ? IconButton(
                                  icon: const Icon(Icons.remove_circle_outline, color: Color(0xFFD64545)),
                                  tooltip: 'Удалить',
                                  onPressed: () => _remove(m.username),
                                )
                              : null,
                        );
                      }).toList(),
                    ),
                  ),
                ],
              ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Закрыть')),
      ],
    );
  }
}

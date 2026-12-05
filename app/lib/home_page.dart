import 'dart:typed_data';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/material.dart';
import 'api/api_client.dart';
import 'ui/avatar.dart';
import 'theme.dart';
import 'session.dart';
import 'platform_support.dart';
import 'screen_security.dart';
import 'chat/chat_service.dart';
import 'chat/models.dart';
import 'ui/people_search.dart';
import 'ui/profile_screen.dart';
import 'ui/profile_card.dart';
import 'ui/settings_screen.dart';
import 'ui/message_search.dart';
import 'ui/conversations_screen.dart';

/// Главный экран: список диалогов + переписка. Данные — из [ChatService]
/// (реальные E2E-сообщения), без демо-заглушек.
class HomePage extends StatefulWidget {
  final Session session;
  const HomePage({super.key, required this.session});

  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> {
  String? _selectedKey; // ключ выбранного диалога ("${kind}:${peer}")
  bool _showArchived = false; // показываем список архива вместо основного
  bool _archiveRevealed = false; // на мобильном: строка «Архив» выехала по потягиванию
  double _pullAccum = 0; // накопленное потягивание вниз у верха списка
  final Set<String> _openFolders = {}; // раскрытые папки
  final _composer = TextEditingController();
  final _scrollController = ScrollController();
  final _screenSecurity = ScreenSecurity();

  @override
  void dispose() {
    _screenSecurity.setSecure(false);
    _composer.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.session,
      builder: (context, _) {
        final chat = widget.session.chat;
        if (chat == null) {
          return const Scaffold(
            backgroundColor: CloakColors.wallpaper,
            body: Center(child: CircularProgressIndicator(color: CloakColors.accent)),
          );
        }
        return AnimatedBuilder(
          animation: chat,
          builder: (context, _) => _scaffold(chat),
        );
      },
    );
  }

  Widget _scaffold(ChatService chat) {
    final selected = _selectedKey == null ? null : chat.conversationByKey(_selectedKey!);
    // Лениво подгружаем аватары собеседников видимых диалогов + свой.
    chat.ensurePeerProfile(chat.myUsername);
    for (final c in chat.conversations) {
      chat.ensurePeerProfile(c.peerUsername);
    }
    // Защита от скриншотов включается только в секретном чате (Android FLAG_SECURE).
    WidgetsBinding.instance.addPostFrameCallback(
      (_) => _screenSecurity.setSecure(selected?.isSecret ?? false),
    );
    return Scaffold(
      body: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _NavRail(
            username: chat.myUsername,
            api: widget.session.api,
            avatarId: chat.peerAvatarId(chat.myUsername),
            onLogout: widget.session.logout,
            onProfile: _openProfile,
            onSearch: () => _newChatDialog(chat),
            onSettings: _openSettings,
            onConversations: () => _openConversations(chat),
          ),
          SizedBox(
            width: 300,
            child: _ChatListPane(
              conversations:
                  _showArchived ? chat.archivedConversations : chat.visibleConversations,
              selectedKey: _selectedKey,
              onSelect: (key) {
                setState(() => _selectedKey = key);
                chat.setActive(key); // входящие в открытом чате сразу читаются
              },
              onNewChat: () => _newChatDialog(chat),
              onSearchMessages: () => _searchMessages(chat),
              archivedCount: chat.archivedCount,
              showArchived: _showArchived,
              archiveRevealed: _archiveRevealed,
              onPull: _onPull,
              onPullEnd: () => _pullAccum = 0,
              onToggleArchived: (v) => setState(() {
                _showArchived = v;
                _archiveRevealed = false;
                _pullAccum = 0;
              }),
              onTogglePin: (c) => chat.setPinned(c, !c.pinned),
              onToggleArchive: (c) {
                chat.setArchived(c, !c.archived);
                if (_showArchived && chat.archivedCount == 0) {
                  setState(() => _showArchived = false);
                }
              },
              openFolders: _openFolders,
              onToggleFolder: (name) => setState(() {
                _openFolders.contains(name) ? _openFolders.remove(name) : _openFolders.add(name);
              }),
              onMerge: (dragKey, targetKey) => _mergeChats(chat, dragKey, targetKey),
              onDropToFolder: (dragKey, folder) => _dropToFolder(chat, dragKey, folder),
              onRenameFolder: (name) => _renameFolder(chat, name),
              onRemoveFromFolder: (c) => chat.setFolder(c, null),
              api: widget.session.api,
              avatarIdOf: chat.peerAvatarId,
              onlineOf: chat.peerOnline,
              titleOf: chat.peerDisplay,
            ),
          ),
          Expanded(
            child: selected == null
                ? const _EmptyConversation()
                : _ConversationPane(
                    conversation: selected,
                    composer: _composer,
                    scrollController: _scrollController,
                    error: chat.lastError,
                    onSend: () => _send(chat),
                    onAttach: () => _attach(chat),
                    onSecretChat: () => _startSecret(chat, selected.peerUsername),
                    onToggleDownload: () =>
                        chat.setAllowImageDownload(selected, !selected.allowImageDownload),
                    onSaveMedia: (m) => _saveImage(chat, m),
                    onTyping: () => chat.notifyTyping(selected.peerUsername),
                    peerTyping: chat.isPeerTyping(selected.peerUsername),
                    loadMedia: chat.loadMedia,
                    onViewPeer: () => _viewPeer(selected.peerUsername),
                    api: widget.session.api,
                    peerAvatarId: chat.peerAvatarId(selected.peerUsername),
                    peerOnline: chat.peerOnline(selected.peerUsername),
                    peerTitle: chat.peerDisplay(selected.peerUsername),
                  ),
          ),
        ],
      ),
    );
  }

  Conversation? get _selectedConv =>
      _selectedKey == null ? null : widget.session.chat?.conversationByKey(_selectedKey!);

  Future<void> _send(ChatService chat) async {
    final conv = _selectedConv;
    final text = _composer.text.trim();
    if (conv == null || text.isEmpty) return;
    _composer.clear();
    await chat.sendText(conv, text);
    _scrollToBottom();
  }

  Future<void> _attach(ChatService chat) async {
    final conv = _selectedConv;
    if (conv == null) return;
    final file = await openFile();
    if (file == null) return;
    final bytes = await file.readAsBytes();
    final mime = (file.mimeType?.isNotEmpty ?? false) ? file.mimeType! : _guessMime(file.name);
    await chat.sendMedia(conv, bytes, file.name, mime);
    _scrollToBottom();
  }

  String _guessMime(String name) {
    final n = name.toLowerCase();
    if (n.endsWith('.png')) return 'image/png';
    if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
    if (n.endsWith('.gif')) return 'image/gif';
    if (n.endsWith('.webp')) return 'image/webp';
    if (n.endsWith('.pdf')) return 'application/pdf';
    return 'application/octet-stream';
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scrollController.hasClients) {
        _scrollController.jumpTo(_scrollController.position.maxScrollExtent);
      }
    });
  }

  void _startSecret(ChatService chat, String peer) {
    chat.openChat(ChatKind.secret, peer);
    final key = Conversation.keyFor(ChatKind.secret, peer);
    setState(() => _selectedKey = key);
    chat.setActive(key);
  }

  /// Сохранить изображение на устройство (доступно только если чат это разрешает —
  /// в секретных по умолчанию запрещено, хардлок).
  Future<void> _saveImage(ChatService chat, MediaRef m) async {
    try {
      final bytes = await chat.loadMedia(m);
      final loc = await getSaveLocation(suggestedName: m.name);
      if (loc == null) return;
      await XFile.fromData(bytes, name: m.name, mimeType: m.mime).saveTo(loc.path);
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Не удалось сохранить файл на этой платформе.')),
        );
      }
    }
  }

  Future<void> _newChatDialog(ChatService chat) async {
    final peer = await showPeopleSearch(context, widget.session.api);
    if (peer != null && peer.isNotEmpty && peer != chat.myUsername) {
      chat.openChat(ChatKind.cloud, peer);
      final key = Conversation.keyFor(ChatKind.cloud, peer);
      setState(() => _selectedKey = key);
      chat.setActive(key);
    }
  }

  Future<void> _searchMessages(ChatService chat) async {
    final peer = await showMessageSearch(context, widget.session.api, chat.myUsername);
    if (peer != null && peer.isNotEmpty) {
      chat.openChat(ChatKind.cloud, peer);
      final key = Conversation.keyFor(ChatKind.cloud, peer);
      setState(() => _selectedKey = key);
      chat.setActive(key);
    }
  }

  /// Открыть карточку-витрину собеседника (просмотр + управление контактом).
  Future<void> _viewPeer(String peer) {
    return showProfileCard(
      context,
      widget.session.api,
      username: peer,
      isMe: false,
      onContactChanged: () => widget.session.chat?.refreshPeerProfile(peer),
    );
  }

  /// Открыть свою карточку-витрину (с кнопкой-карандашом → редактор).
  Future<void> _openProfile() {
    final me = widget.session.chat?.myUsername ?? '';
    return showProfileCard(
      context,
      widget.session.api,
      username: me,
      isMe: true,
      onEdit: () => showProfileEditor(context, widget.session.api),
    );
  }

  Future<void> _openSettings() => showSettings(context, widget.session.api);

  /// Перетащили чат [dragKey] на чат [targetKey] → свернуть в папку.
  Future<void> _mergeChats(ChatService chat, String dragKey, String targetKey) async {
    if (dragKey == targetKey) return;
    final drag = chat.conversationByKey(dragKey);
    final target = chat.conversationByKey(targetKey);
    if (drag == null || target == null) return;
    var folder = target.folderName;
    if (folder == null) {
      folder = await _promptFolderName('Новая папка');
      if (folder == null || folder.isEmpty) return;
      chat.setFolder(target, folder);
    }
    chat.setFolder(drag, folder);
    setState(() => _openFolders.add(folder!));
  }

  Future<void> _dropToFolder(ChatService chat, String dragKey, String folder) async {
    final drag = chat.conversationByKey(dragKey);
    if (drag == null) return;
    chat.setFolder(drag, folder);
    setState(() => _openFolders.add(folder));
  }

  Future<void> _renameFolder(ChatService chat, String name) async {
    final newName = await _promptFolderName('Переименовать папку', initial: name);
    if (newName == null || newName.isEmpty || newName == name) return;
    chat.renameFolder(name, newName);
    setState(() {
      if (_openFolders.remove(name)) _openFolders.add(newName);
    });
  }

  /// Диалог ввода имени папки. Возвращает имя или null (отмена).
  Future<String?> _promptFolderName(String title, {String initial = ''}) async {
    final ctrl = TextEditingController(text: initial);
    final result = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          maxLength: 40,
          decoration: const InputDecoration(hintText: 'Название папки'),
          onSubmitted: (v) => Navigator.pop(ctx, v.trim()),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Отмена')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: CloakColors.accent),
            onPressed: () => Navigator.pop(ctx, ctrl.text.trim()),
            child: const Text('OK'),
          ),
        ],
      ),
    );
    ctrl.dispose();
    return result;
  }

  /// Сильное потягивание вниз у верхнего края (мобайл) раскрывает строку «Архив».
  /// Порог в 90px отсекает случайные короткие протяжки.
  void _onPull(double overscroll) {
    if (!isMobile || _archiveRevealed || overscroll >= 0) return;
    _pullAccum += -overscroll;
    if (_pullAccum > 90) setState(() => _archiveRevealed = true);
  }

  Future<void> _openConversations(ChatService chat) {
    return Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => ConversationsScreen(
        api: widget.session.api,
        ws: widget.session.ws,
        myUsername: chat.myUsername,
      ),
    ));
  }
}

class _NavRail extends StatelessWidget {
  final String username;
  final ApiClient api;
  final String? avatarId;
  final Future<void> Function() onLogout;
  final VoidCallback onProfile;
  final VoidCallback onSearch;
  final VoidCallback onSettings;
  final VoidCallback onConversations;
  const _NavRail({
    required this.username,
    required this.api,
    required this.avatarId,
    required this.onLogout,
    required this.onProfile,
    required this.onSearch,
    required this.onSettings,
    required this.onConversations,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 64,
      color: CloakColors.sidebar,
      padding: const EdgeInsets.symmetric(vertical: 14),
      child: Column(
        children: [
          Image.asset('assets/logo_mark.png', width: 30),
          const SizedBox(height: 14),
          _navIcon(Icons.chat_bubble_outline, active: true),
          _navIcon(Icons.person_search_outlined, onTap: onSearch, tooltip: 'Найти людей'),
          _navIcon(Icons.groups_outlined, onTap: onConversations, tooltip: 'Беседы и каналы'),
          _navIcon(Icons.settings_outlined, onTap: onSettings, tooltip: 'Настройки'),
          const Spacer(),
          IconButton(
            tooltip: 'Выйти',
            onPressed: onLogout,
            icon: const Icon(Icons.logout, color: CloakColors.sidebarIcon, size: 20),
          ),
          const SizedBox(height: 6),
          Tooltip(
            message: 'Мой профиль',
            child: InkWell(
              customBorder: const CircleBorder(),
              onTap: onProfile,
              child: AvatarImage(
                api: api,
                mediaId: avatarId,
                initials: _initials(username),
                color: const Color(0xFF378ADD),
                size: 36,
              ),
            ),
          ),
        ],
      ),
    );
  }

  static String _initials(String u) => u.isEmpty
      ? '?'
      : (u.length >= 2 ? u.substring(0, 2) : u.substring(0, 1)).toUpperCase();

  Widget _navIcon(IconData icon, {bool active = false, VoidCallback? onTap, String? tooltip}) {
    final btn = InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(12),
      child: Container(
        width: 42,
        height: 42,
        decoration: BoxDecoration(
          color: active ? CloakColors.sidebarActive : Colors.transparent,
          borderRadius: BorderRadius.circular(12),
        ),
        child: Icon(icon, color: active ? Colors.white : CloakColors.sidebarIcon, size: 21),
      ),
    );
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: tooltip == null ? btn : Tooltip(message: tooltip, child: btn),
    );
  }
}

class _ChatListPane extends StatelessWidget {
  final List<Conversation> conversations;
  final String? selectedKey;
  final ValueChanged<String> onSelect;
  final VoidCallback onNewChat;
  final VoidCallback onSearchMessages;
  final int archivedCount;
  final bool showArchived;
  final bool archiveRevealed;
  final ValueChanged<double> onPull;
  final VoidCallback onPullEnd;
  final ValueChanged<bool> onToggleArchived;
  final ValueChanged<Conversation> onTogglePin;
  final ValueChanged<Conversation> onToggleArchive;

  final Set<String> openFolders;
  final ValueChanged<String> onToggleFolder;
  final void Function(String dragKey, String targetKey) onMerge;
  final void Function(String dragKey, String folder) onDropToFolder;
  final ValueChanged<String> onRenameFolder;
  final ValueChanged<Conversation> onRemoveFromFolder;
  final ApiClient api;
  final String? Function(String peer) avatarIdOf;
  final bool Function(String peer) onlineOf;
  final String Function(String peer) titleOf;

  const _ChatListPane({
    required this.conversations,
    required this.selectedKey,
    required this.onSelect,
    required this.onNewChat,
    required this.onSearchMessages,
    required this.archivedCount,
    required this.showArchived,
    required this.archiveRevealed,
    required this.onPull,
    required this.onPullEnd,
    required this.onToggleArchived,
    required this.onTogglePin,
    required this.onToggleArchive,
    required this.openFolders,
    required this.onToggleFolder,
    required this.onMerge,
    required this.onDropToFolder,
    required this.onRenameFolder,
    required this.onRemoveFromFolder,
    required this.api,
    required this.avatarIdOf,
    required this.onlineOf,
    required this.titleOf,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: const BoxDecoration(
        border: Border(right: BorderSide(color: CloakColors.divider)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          showArchived ? _archivedHeader() : _mainHeader(),
          const Divider(height: 1, color: CloakColors.divider),
          // Строка «Архив N». На десктопе показана всегда; на мобильном скрыта и
          // выезжает сильным потягиванием списка вниз (archiveRevealed).
          if (!showArchived && archivedCount > 0 && (!isMobile || archiveRevealed)) _archiveRow(),
          Expanded(
            child: conversations.isEmpty
                ? _emptyList()
                : NotificationListener<ScrollNotification>(
                    onNotification: (n) {
                      if (n is OverscrollNotification) {
                        onPull(n.overscroll);
                      } else if (n is ScrollEndNotification) {
                        onPullEnd();
                      }
                      return false;
                    },
                    child: ListView(
                      padding: EdgeInsets.zero,
                      physics: const AlwaysScrollableScrollPhysics(),
                      children: _buildItems(),
                    ),
                  ),
          ),
        ],
      ),
    );
  }

  static int _byTimeDesc(Conversation a, Conversation b) {
    final ta = a.last?.time.millisecondsSinceEpoch ?? 0;
    final tb = b.last?.time.millisecondsSinceEpoch ?? 0;
    return tb.compareTo(ta);
  }

  int _folderTime(List<Conversation> members) => members.fold<int>(
      0, (m, c) => (c.last?.time.millisecondsSinceEpoch ?? 0) > m ? (c.last?.time.millisecondsSinceEpoch ?? 0) : m);

  Widget _row(Conversation c, {required bool inFolder}) => _ChatRow(
        key: ValueKey('row:${c.key}'),
        conversation: c,
        selected: c.key == selectedKey,
        inFolder: inFolder,
        draggable: !showArchived,
        api: api,
        avatarId: avatarIdOf(c.peerUsername),
        online: onlineOf(c.peerUsername),
        title: titleOf(c.peerUsername),
        onTap: () => onSelect(c.key),
        onTogglePin: () => onTogglePin(c),
        onToggleArchive: () => onToggleArchive(c),
        onRemoveFromFolder: () => onRemoveFromFolder(c),
        onAcceptDrop: (dragKey) => onMerge(dragKey, c.key),
      );

  /// Сборка списка: закреплённые → папки → обычные чаты. В архиве — плоско.
  List<Widget> _buildItems() {
    if (showArchived) {
      return [for (final c in conversations) _row(c, inFolder: false)];
    }
    final pinned = conversations.where((c) => c.pinned && c.folderName == null).toList()
      ..sort(_byTimeDesc);
    final standalone = conversations.where((c) => !c.pinned && c.folderName == null).toList()
      ..sort(_byTimeDesc);
    final folders = <String, List<Conversation>>{};
    for (final c in conversations) {
      if (c.folderName != null) folders.putIfAbsent(c.folderName!, () => []).add(c);
    }
    final names = folders.keys.toList()
      ..sort((a, b) => _folderTime(folders[b]!).compareTo(_folderTime(folders[a]!)));

    final items = <Widget>[];
    for (final c in pinned) {
      items.add(_row(c, inFolder: false));
    }
    for (final name in names) {
      final members = folders[name]!..sort(_byTimeDesc);
      items.add(_FolderRow(
        key: ValueKey('folder:$name'),
        name: name,
        count: members.length,
        open: openFolders.contains(name),
        onTap: () => onToggleFolder(name),
        onRename: () => onRenameFolder(name),
        onAcceptDrop: (dragKey) => onDropToFolder(dragKey, name),
      ));
      if (openFolders.contains(name)) {
        for (final m in members) {
          items.add(_row(m, inFolder: true));
        }
      }
    }
    for (final c in standalone) {
      items.add(_row(c, inFolder: false));
    }
    return items;
  }

  Widget _mainHeader() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 14, 10, 6),
      child: Row(
        children: [
          Image.asset('assets/logo_mark.png', width: 24),
          const SizedBox(width: 8),
          const Text('cloak',
              style: TextStyle(
                  fontSize: 20, fontWeight: FontWeight.w600, color: Color(0xFF3C3489))),
          const Spacer(),
          IconButton(
            tooltip: 'Поиск по сообщениям',
            onPressed: onSearchMessages,
            icon: const Icon(Icons.search, color: CloakColors.accent),
          ),
          IconButton(
            tooltip: 'Новый чат',
            onPressed: onNewChat,
            icon: const Icon(Icons.edit_outlined, color: CloakColors.accent),
          ),
        ],
      ),
    );
  }

  Widget _archivedHeader() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(6, 14, 10, 6),
      child: Row(
        children: [
          IconButton(
            tooltip: 'Назад',
            onPressed: () => onToggleArchived(false),
            icon: const Icon(Icons.arrow_back, color: CloakColors.accent),
          ),
          const Text('Архив',
              style: TextStyle(
                  fontSize: 18, fontWeight: FontWeight.w600, color: Color(0xFF3C3489))),
        ],
      ),
    );
  }

  /// Кликабельная строка «Архив N» (как в Telegram на десктопе).
  Widget _archiveRow() {
    return InkWell(
      onTap: () => onToggleArchived(true),
      hoverColor: CloakColors.rowHover,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        decoration: const BoxDecoration(
          border: Border(bottom: BorderSide(color: CloakColors.divider)),
        ),
        child: Row(
          children: [
            const Icon(Icons.archive_outlined, size: 22, color: CloakColors.textMuted),
            const SizedBox(width: 12),
            const Expanded(
              child: Text('Архив',
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
              decoration: BoxDecoration(
                color: CloakColors.textMuted,
                borderRadius: BorderRadius.circular(12),
              ),
              child: Text('$archivedCount',
                  style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w600)),
            ),
          ],
        ),
      ),
    );
  }

  Widget _emptyList() {
    if (showArchived) {
      return const Center(
        child: Text('Архив пуст',
            style: TextStyle(color: CloakColors.textMuted, fontSize: 15)),
      );
    }
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Icon(Icons.forum_outlined, size: 40, color: CloakColors.textMuted),
          const SizedBox(height: 12),
          const Text('Пока нет чатов',
              style: TextStyle(color: CloakColors.textMuted, fontSize: 15)),
          const SizedBox(height: 4),
          TextButton.icon(
            onPressed: onNewChat,
            icon: const Icon(Icons.add, size: 18, color: CloakColors.accent),
            label: const Text('Начать переписку',
                style: TextStyle(color: CloakColors.accent)),
          ),
        ],
      ),
    );
  }
}

class _ChatRow extends StatelessWidget {
  final Conversation conversation;
  final bool selected;
  final bool inFolder;
  final bool draggable;
  final ApiClient api;
  final String? avatarId;
  final bool online;
  final String title;
  final VoidCallback onTap;
  final VoidCallback onTogglePin;
  final VoidCallback onToggleArchive;
  final VoidCallback onRemoveFromFolder;
  final ValueChanged<String> onAcceptDrop;
  const _ChatRow({
    super.key,
    required this.conversation,
    required this.selected,
    required this.inFolder,
    required this.draggable,
    required this.api,
    required this.avatarId,
    required this.online,
    required this.title,
    required this.onTap,
    required this.onTogglePin,
    required this.onToggleArchive,
    required this.onRemoveFromFolder,
    required this.onAcceptDrop,
  });

  @override
  Widget build(BuildContext context) {
    // Чат — и источник перетаскивания, и цель (бросив чат на чат, создаём папку).
    return DragTarget<String>(
      onWillAcceptWithDetails: (d) => draggable && d.data != conversation.key,
      onAcceptWithDetails: (d) => onAcceptDrop(d.data),
      builder: (context, candidate, rejected) {
        final highlighted = candidate.isNotEmpty;
        final row = _rowBody(context, highlighted: highlighted);
        if (!draggable) return row;
        return LongPressDraggable<String>(
          data: conversation.key,
          feedback: _dragFeedback(),
          childWhenDragging: Opacity(opacity: 0.4, child: row),
          child: row,
        );
      },
    );
  }

  Widget _dragFeedback() => Material(
        color: Colors.transparent,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(12),
            boxShadow: const [BoxShadow(color: Colors.black26, blurRadius: 8)],
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              _Avatar(initials: conversation.initials, color: conversation.color, size: 30),
              const SizedBox(width: 8),
              Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
            ],
          ),
        ),
      );

  Widget _rowBody(BuildContext context, {required bool highlighted}) {
    final last = conversation.last;
    return InkWell(
      onTap: onTap,
      hoverColor: CloakColors.rowHover,
      child: Container(
        color: highlighted
            ? CloakColors.accentSoft.withValues(alpha: 0.35)
            : (selected ? CloakColors.rowSelected : Colors.transparent),
        padding: EdgeInsets.fromLTRB(inFolder ? 28 : 12, 10, 6, 10),
        child: Row(
          children: [
            AvatarImage(
                api: api,
                mediaId: avatarId,
                initials: conversation.initials,
                color: conversation.color,
                size: inFolder ? 34 : 40,
                online: online),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      if (conversation.isSecret) ...[
                        const Icon(Icons.lock, size: 13, color: CloakColors.online),
                        const SizedBox(width: 3),
                      ],
                      Expanded(
                        child: Text(title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
                      ),
                      if (conversation.pinned) ...[
                        const Icon(Icons.push_pin, size: 13, color: CloakColors.textMuted),
                        const SizedBox(width: 4),
                      ],
                      if (last != null)
                        Text(last.hhmm,
                            style: const TextStyle(fontSize: 12, color: CloakColors.textMuted)),
                    ],
                  ),
                  const SizedBox(height: 3),
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          last?.preview ?? 'Нет сообщений',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 13, color: CloakColors.textMuted),
                        ),
                      ),
                      if (conversation.unread > 0) _unreadBadge(conversation.unread),
                    ],
                  ),
                ],
              ),
            ),
            _menu(),
          ],
        ),
      ),
    );
  }

  Widget _menu() {
    return PopupMenuButton<String>(
      icon: const Icon(Icons.more_vert, size: 18, color: CloakColors.textMuted),
      tooltip: 'Действия',
      onSelected: (v) {
        if (v == 'pin') onTogglePin();
        if (v == 'archive') onToggleArchive();
        if (v == 'unfolder') onRemoveFromFolder();
      },
      itemBuilder: (context) => [
        PopupMenuItem(
          value: 'pin',
          child: _menuRow(
              conversation.pinned ? Icons.push_pin : Icons.push_pin_outlined,
              conversation.pinned ? 'Открепить' : 'Закрепить'),
        ),
        PopupMenuItem(
          value: 'archive',
          child: _menuRow(
              conversation.archived ? Icons.unarchive_outlined : Icons.archive_outlined,
              conversation.archived ? 'Вернуть из архива' : 'В архив'),
        ),
        if (conversation.folderName != null)
          PopupMenuItem(
            value: 'unfolder',
            child: _menuRow(Icons.folder_off_outlined, 'Убрать из папки'),
          ),
      ],
    );
  }

  Widget _menuRow(IconData icon, String text) => Row(
        children: [Icon(icon, size: 18), const SizedBox(width: 8), Text(text)],
      );

  Widget _unreadBadge(int n) => Container(
        margin: const EdgeInsets.only(left: 6),
        constraints: const BoxConstraints(minWidth: 20),
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
        decoration: BoxDecoration(
          color: CloakColors.online,
          borderRadius: BorderRadius.circular(11),
        ),
        child: Text(n > 99 ? '99+' : '$n',
            textAlign: TextAlign.center,
            style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w700)),
      );
}

/// Строка-папка: сворачивает группу чатов. Кликабельна (раскрыть), принимает
/// перетаскиваемые чаты (добавить в папку), даёт переименование.
class _FolderRow extends StatelessWidget {
  final String name;
  final int count;
  final bool open;
  final VoidCallback onTap;
  final VoidCallback onRename;
  final ValueChanged<String> onAcceptDrop;
  const _FolderRow({
    super.key,
    required this.name,
    required this.count,
    required this.open,
    required this.onTap,
    required this.onRename,
    required this.onAcceptDrop,
  });

  @override
  Widget build(BuildContext context) {
    return DragTarget<String>(
      onWillAcceptWithDetails: (_) => true,
      onAcceptWithDetails: (d) => onAcceptDrop(d.data),
      builder: (context, candidate, rejected) {
        final highlighted = candidate.isNotEmpty;
        return InkWell(
          onTap: onTap,
          hoverColor: CloakColors.rowHover,
          child: Container(
            color: highlighted ? CloakColors.accentSoft.withValues(alpha: 0.35) : Colors.transparent,
            padding: const EdgeInsets.fromLTRB(12, 10, 6, 10),
            child: Row(
              children: [
                Icon(open ? Icons.folder_open : Icons.folder, color: CloakColors.accent, size: 30),
                const SizedBox(width: 12),
                Expanded(
                  child: Text(name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
                ),
                Text('$count',
                    style: const TextStyle(fontSize: 12, color: CloakColors.textMuted)),
                Icon(open ? Icons.expand_less : Icons.expand_more, color: CloakColors.textMuted),
                PopupMenuButton<String>(
                  icon: const Icon(Icons.more_vert, size: 18, color: CloakColors.textMuted),
                  tooltip: 'Папка',
                  onSelected: (v) {
                    if (v == 'rename') onRename();
                  },
                  itemBuilder: (context) => [
                    PopupMenuItem(
                      value: 'rename',
                      child: Row(children: const [
                        Icon(Icons.drive_file_rename_outline, size: 18),
                        SizedBox(width: 8),
                        Text('Переименовать'),
                      ]),
                    ),
                  ],
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

class _ConversationPane extends StatelessWidget {
  final Conversation conversation;
  final TextEditingController composer;
  final ScrollController scrollController;
  final String? error;
  final VoidCallback onSend;
  final VoidCallback onAttach;
  final VoidCallback onSecretChat;
  final VoidCallback onToggleDownload;
  final void Function(MediaRef) onSaveMedia;
  final VoidCallback onTyping;
  final bool peerTyping;
  final Future<Uint8List> Function(MediaRef) loadMedia;
  final VoidCallback onViewPeer;
  final ApiClient api;
  final String? peerAvatarId;
  final bool peerOnline;
  final String peerTitle;

  const _ConversationPane({
    required this.conversation,
    required this.composer,
    required this.scrollController,
    required this.error,
    required this.onSend,
    required this.onAttach,
    required this.onSecretChat,
    required this.onToggleDownload,
    required this.onSaveMedia,
    required this.onTyping,
    required this.peerTyping,
    required this.loadMedia,
    required this.onViewPeer,
    required this.api,
    required this.peerAvatarId,
    required this.peerOnline,
    required this.peerTitle,
  });

  @override
  Widget build(BuildContext context) {
    final messages = conversation.messages;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _header(),
        Expanded(
          child: Container(
            color: CloakColors.wallpaper,
            child: messages.isEmpty
                ? const Center(
                    child: Text('Сообщений пока нет. Напишите первым 👋',
                        style: TextStyle(color: CloakColors.textMuted, fontSize: 14)))
                : ListView.builder(
                    controller: scrollController,
                    padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
                    itemCount: messages.length,
                    itemBuilder: (context, i) => _MessageBubble(
                      message: messages[i],
                      loadMedia: loadMedia,
                      canDownload: conversation.canDownloadMedia,
                      onSave: onSaveMedia,
                      showUnreadDot: conversation.isUnreadOutgoing(messages[i]),
                    ),
                  ),
          ),
        ),
        if (peerTyping)
          Container(
            width: double.infinity,
            color: Colors.white,
            padding: const EdgeInsets.fromLTRB(18, 2, 18, 4),
            child: Row(
              children: [
                const Icon(Icons.more_horiz, size: 16, color: CloakColors.accent),
                const SizedBox(width: 6),
                Text('${conversation.peerUsername} печатает…',
                    style: const TextStyle(fontSize: 12, color: CloakColors.accent)),
              ],
            ),
          ),
        if (error != null)
          Container(
            width: double.infinity,
            color: const Color(0xFFFCE8E8),
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            child: Text(error!,
                style: const TextStyle(color: Color(0xFFD64545), fontSize: 13)),
          ),
        _composerBar(),
      ],
    );
  }

  Widget _header() {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 9),
      decoration: const BoxDecoration(
        color: Colors.white,
        border: Border(bottom: BorderSide(color: CloakColors.divider)),
      ),
      child: Row(
        children: [
          Expanded(
            child: InkWell(
              onTap: onViewPeer,
              child: Row(
                children: [
                  AvatarImage(
                      api: api,
                      mediaId: peerAvatarId,
                      initials: conversation.initials,
                      color: conversation.color,
                      size: 38,
                      online: peerOnline),
                  const SizedBox(width: 11),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            if (conversation.isSecret) ...[
                              const Icon(Icons.lock, size: 13, color: CloakColors.online),
                              const SizedBox(width: 4),
                            ],
                            Flexible(
                              child: Text(peerTitle,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
                            ),
                          ],
                        ),
                        Text(conversation.isSecret ? 'секретный чат · E2E' : 'облачный чат',
                            style: const TextStyle(fontSize: 12, color: CloakColors.textMuted)),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
          const Icon(Icons.search, color: CloakColors.accent, size: 21),
          const SizedBox(width: 4),
          PopupMenuButton<String>(
            icon: const Icon(Icons.more_horiz, color: CloakColors.textMuted),
            tooltip: 'Меню',
            onSelected: (v) {
              if (v == 'secret') onSecretChat();
              if (v == 'download') onToggleDownload();
            },
            itemBuilder: (context) => [
              PopupMenuItem<String>(
                value: 'secret',
                enabled: !conversation.isSecret && secretChatsAvailable,
                child: Row(
                  children: [
                    const Icon(Icons.lock_outline, size: 18, color: CloakColors.accent),
                    const SizedBox(width: 8),
                    Text(secretChatsAvailable
                        ? 'Создать секретный чат'
                        : 'Секретный чат — только на телефоне'),
                  ],
                ),
              ),
              // Настройка только для секретных чатов: разрешить ли сохранять фото.
              if (conversation.isSecret)
                CheckedPopupMenuItem<String>(
                  value: 'download',
                  checked: conversation.allowImageDownload,
                  child: const Text('Разрешить сохранение фото'),
                ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _composerBar() {
    return Container(
      color: Colors.white,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 11),
      child: Row(
        children: [
          IconButton(
            tooltip: 'Прикрепить файл',
            onPressed: onAttach,
            icon: const Icon(Icons.attach_file, color: CloakColors.textMuted),
          ),
          Expanded(
            child: TextField(
              controller: composer,
              minLines: 1,
              maxLines: 5,
              textInputAction: TextInputAction.send,
              onChanged: (_) => onTyping(),
              onSubmitted: (_) => onSend(),
              decoration: InputDecoration(
                hintText: 'Напишите сообщение…',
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
            onTap: onSend,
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
}

class _MessageBubble extends StatelessWidget {
  final ChatMessage message;
  final Future<Uint8List> Function(MediaRef) loadMedia;
  final bool canDownload;
  final void Function(MediaRef) onSave;
  final bool showUnreadDot;
  const _MessageBubble({
    required this.message,
    required this.loadMedia,
    required this.canDownload,
    required this.onSave,
    required this.showUnreadDot,
  });

  @override
  Widget build(BuildContext context) {
    final out = message.outgoing;
    final hasMedia = message.media != null;
    final radius = BorderRadius.only(
      topLeft: const Radius.circular(16),
      topRight: const Radius.circular(16),
      bottomLeft: Radius.circular(out ? 16 : 5),
      bottomRight: Radius.circular(out ? 5 : 16),
    );
    final textColor = out ? Colors.white : CloakColors.textPrimary;
    final bubble = Container(
        margin: const EdgeInsets.symmetric(vertical: 4),
        constraints: const BoxConstraints(maxWidth: 420),
        padding: const EdgeInsets.all(6),
        decoration: BoxDecoration(
          color: out ? CloakColors.bubbleOut : CloakColors.bubbleIn,
          borderRadius: radius,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            if (hasMedia) _media(out, message.media!),
            if (message.text.isNotEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
                child: Text(message.text,
                    style: TextStyle(color: textColor, fontSize: 14, height: 1.3)),
              ),
            Padding(
              padding: const EdgeInsets.fromLTRB(6, 2, 6, 0),
              child: Align(
                alignment: Alignment.centerRight,
                child: Text(message.hhmm,
                    style: TextStyle(
                        color: (out ? Colors.white : CloakColors.textMuted)
                            .withValues(alpha: 0.7),
                        fontSize: 11)),
              ),
            ),
          ],
        ),
      );
    // «•» слева от своего сообщения, пока собеседник его не прочитал.
    if (out && showUnreadDot) {
      return Align(
        alignment: Alignment.centerRight,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 8,
              height: 8,
              decoration: const BoxDecoration(color: CloakColors.accent, shape: BoxShape.circle),
            ),
            const SizedBox(width: 6),
            Flexible(child: bubble),
          ],
        ),
      );
    }
    return Align(
      alignment: out ? Alignment.centerRight : Alignment.centerLeft,
      child: bubble,
    );
  }

  Widget _media(bool out, MediaRef m) {
    if (m.isImage) {
      return ClipRRect(
        borderRadius: BorderRadius.circular(12),
        child: FutureBuilder<Uint8List>(
          future: loadMedia(m),
          builder: (context, snap) {
            if (snap.hasData) {
              final img = ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 280, maxHeight: 320),
                child: Image.memory(snap.data!, fit: BoxFit.cover),
              );
              // Кнопка сохранения — только если чат это разрешает (в секретных
              // по умолчанию нет: хардлок).
              if (!canDownload) return img;
              return Stack(
                children: [
                  img,
                  Positioned(
                    right: 4,
                    top: 4,
                    child: Material(
                      color: Colors.black45,
                      shape: const CircleBorder(),
                      child: IconButton(
                        tooltip: 'Сохранить',
                        iconSize: 18,
                        icon: const Icon(Icons.download, color: Colors.white),
                        onPressed: () => onSave(m),
                      ),
                    ),
                  ),
                ],
              );
            }
            if (snap.hasError) return _fileRow(out, m, failed: true);
            return const SizedBox(
              width: 220,
              height: 150,
              child: Center(
                child: CircularProgressIndicator(strokeWidth: 2, color: CloakColors.accent),
              ),
            );
          },
        ),
      );
    }
    return Padding(padding: const EdgeInsets.all(4), child: _fileRow(out, m));
  }

  Widget _fileRow(bool out, MediaRef m, {bool failed = false}) {
    final color = out ? Colors.white : CloakColors.textPrimary;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(failed ? Icons.error_outline : Icons.insert_drive_file_outlined,
            color: color, size: 30),
        const SizedBox(width: 10),
        Flexible(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(m.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: color, fontSize: 14, fontWeight: FontWeight.w500)),
              Text(failed ? 'ошибка загрузки' : _fmtSize(m.size),
                  style: TextStyle(color: color.withValues(alpha: 0.7), fontSize: 11)),
            ],
          ),
        ),
      ],
    );
  }
}

String _fmtSize(int bytes) {
  if (bytes < 1024) return '$bytes Б';
  if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} КБ';
  return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} МБ';
}

class _EmptyConversation extends StatelessWidget {
  const _EmptyConversation();
  @override
  Widget build(BuildContext context) {
    return Container(
      color: CloakColors.wallpaper,
      child: const Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.lock_outline, size: 56, color: CloakColors.accentSoft),
            SizedBox(height: 16),
            Text('Выберите чат или начните новый',
                style: TextStyle(color: CloakColors.textMuted, fontSize: 15)),
          ],
        ),
      ),
    );
  }
}

class _Avatar extends StatelessWidget {
  final String initials;
  final Color color;
  final double size;
  const _Avatar({required this.initials, required this.color, this.size = 40});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(color: color, shape: BoxShape.circle),
      alignment: Alignment.center,
      child: Text(initials,
          style: TextStyle(
              color: Colors.white, fontSize: size * 0.36, fontWeight: FontWeight.w600)),
    );
  }
}

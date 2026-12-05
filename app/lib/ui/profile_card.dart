// WIP: недоделано — не хватает PrivacyRule, ContactInfo, addContact/removeContact в API
import 'dart:typed_data';
import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../api/dto.dart';
import '../theme.dart';

/// Парсинг акцентного цвета #RRGGBB → Color (или дефолтный акцент).
Color accentColorOf(String? hex) {
  if (hex != null && RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(hex)) {
    return Color(int.parse('FF${hex.substring(1)}', radix: 16));
  }
  return CloakColors.accent;
}

/// Открыть широкую карточку профиля (витрину). [isMe] — свой профиль (с кнопкой
/// редактирования). [onEdit] вызывается по кнопке-карандашу.
Future<void> showProfileCard(
  BuildContext context,
  ApiClient api, {
  required String username,
  required bool isMe,
  VoidCallback? onEdit,
  VoidCallback? onContactChanged,
}) {
  return showDialog<void>(
    context: context,
    builder: (_) => _ProfileCard(
        api: api, username: username, isMe: isMe, onEdit: onEdit, onContactChanged: onContactChanged),
  );
}

class _ProfileCard extends StatefulWidget {
  final ApiClient api;
  final String username;
  final bool isMe;
  final VoidCallback? onEdit;
  final VoidCallback? onContactChanged;
  const _ProfileCard({
    required this.api,
    required this.username,
    required this.isMe,
    this.onEdit,
    this.onContactChanged,
  });

  @override
  State<_ProfileCard> createState() => _ProfileCardState();
}

class _ProfileCardState extends State<_ProfileCard> {
  String _username = '';
  String? _displayName, _bio, _avatarId, _bannerId, _accent;
  bool _isAdmin = false;
  List<ShowcaseItem> _showcase = const [];
  bool? _online;
  int? _lastSeen;
  String? _phone;
  ContactInfo? _contact;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      if (widget.isMe) {
        final p = await widget.api.getMyProfile();
        _apply(p.username, p.displayName, p.bio, p.avatarMediaId, p.bannerMediaId, p.accentColor,
            p.isAdmin, p.showcase, true, null, p.phone, null);
      } else {
        final p = await widget.api.getPublicProfile(widget.username);
        _apply(p.username, p.displayName, p.bio, p.avatarMediaId, p.bannerMediaId, p.accentColor,
            p.isAdmin, p.showcase, p.online, p.lastSeen, p.phone, p.contact);
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = 'Не удалось загрузить профиль: $e';
        _loading = false;
      });
    }
  }

  void _apply(String u, String? dn, String? bio, String? av, String? bn, String? ac, bool admin,
      List<ShowcaseItem> sc, bool? online, int? lastSeen, String? phone, ContactInfo? contact) {
    if (!mounted) return;
    setState(() {
      _username = u;
      _displayName = dn;
      _bio = bio;
      _avatarId = av;
      _bannerId = bn;
      _accent = ac;
      _isAdmin = admin;
      _showcase = sc;
      _online = online;
      _lastSeen = lastSeen;
      _phone = phone;
      _contact = contact;
      _loading = false;
    });
  }

  Future<void> _addOrEditContact() async {
    final saved = await showDialog<bool>(
      context: context,
      builder: (_) => _AddContactDialog(
        api: widget.api,
        username: _username,
        existing: _contact,
      ),
    );
    if (saved == true) {
      _load(); // перечитать карточку (имя/телефон/контакт)
      widget.onContactChanged?.call();
    }
  }

  Future<void> _removeContact() async {
    try {
      await widget.api.removeContact(_username);
      _load();
      widget.onContactChanged?.call();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('Не удалось удалить: $e')));
      }
    }
  }

  /// Текст статуса присутствия + признак «онлайн» (для цвета).
  ({String text, bool online}) _status() {
    if (_online == true) return (text: 'в сети', online: true);
    final ls = _lastSeen;
    if (ls == null) return (text: 'был(а) недавно', online: false);
    final diff = DateTime.now().difference(DateTime.fromMillisecondsSinceEpoch(ls));
    String t;
    if (diff.inMinutes < 1) {
      t = 'был(а) в сети только что';
    } else if (diff.inMinutes < 60) {
      t = 'был(а) в сети ${diff.inMinutes} мин назад';
    } else if (diff.inHours < 24) {
      t = 'был(а) в сети ${diff.inHours} ч назад';
    } else if (diff.inDays == 1) {
      t = 'был(а) в сети вчера';
    } else {
      t = 'был(а) в сети ${diff.inDays} дн назад';
    }
    return (text: t, online: false);
  }

  Widget _media(String id, {BoxFit fit = BoxFit.cover}) => FutureBuilder<List<int>>(
        future: widget.api.downloadMedia(id),
        builder: (c, s) => s.hasData
            ? Image.memory(Uint8List.fromList(s.data!), fit: fit, gaplessPlayback: true)
            : const SizedBox.shrink(),
      );

  @override
  Widget build(BuildContext context) {
    final accent = accentColorOf(_accent);
    return Dialog(
      backgroundColor: Colors.transparent,
      insetPadding: const EdgeInsets.all(24),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(16),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 760),
          child: _loading
              ? const SizedBox(
                  height: 300,
                  width: 760,
                  child: Center(child: CircularProgressIndicator(color: CloakColors.accent)))
              : _error != null
                  ? SizedBox(
                      height: 160,
                      width: 760,
                      child: Center(child: Text(_error!, style: const TextStyle(color: Colors.white70))))
                  : SizedBox(height: 460, width: 760, child: _content(accent)),
        ),
      ),
    );
  }

  /// Карточка с баннером на ВСЮ площадь: фон (картинка/градиент) → затемнение →
  /// контент поверх.
  Widget _content(Color accent) {
    final name = _contact?.name ?? ((_displayName?.isNotEmpty ?? false) ? _displayName! : _username);
    return Stack(
      fit: StackFit.expand,
      children: [
        // База — пока грузится картинка, чтобы не мелькала прозрачность.
        const ColoredBox(color: Color(0xFF12181E)),
        // Баннер на всю карточку: картинка или градиент из акцента.
        _bannerId != null
            ? _media(_bannerId!)
            : DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topLeft,
                    end: Alignment.bottomRight,
                    colors: [accent, accent.withValues(alpha: 0.5), const Color(0xFF12181E)],
                  ),
                ),
              ),
        // Затемнение для читаемости текста поверх любого фона.
        const DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [Color(0x40000000), Color(0x99000000), Color(0xE0000000)],
              stops: [0.0, 0.45, 1.0],
            ),
          ),
        ),
        // Кнопки управления сверху-справа.
        Positioned(
          right: 6,
          top: 6,
          child: Row(children: [
            if (widget.isMe)
              IconButton(
                tooltip: 'Редактировать',
                onPressed: () {
                  Navigator.pop(context);
                  widget.onEdit?.call();
                },
                icon: const Icon(Icons.edit, color: Colors.white),
              ),
            if (!widget.isMe)
              PopupMenuButton<String>(
                tooltip: 'Ещё',
                icon: const Icon(Icons.more_vert, color: Colors.white),
                onSelected: (v) {
                  if (v == 'contact') _addOrEditContact();
                  if (v == 'remove') _removeContact();
                },
                itemBuilder: (_) => [
                  PopupMenuItem(
                    value: 'contact',
                    child: Row(children: [
                      const Icon(Icons.person_add_alt_1, size: 18),
                      const SizedBox(width: 8),
                      Text(_contact == null ? 'Добавить контакт' : 'Изменить контакт'),
                    ]),
                  ),
                  if (_contact != null)
                    const PopupMenuItem(
                      value: 'remove',
                      child: Row(children: [
                        Icon(Icons.person_remove, size: 18),
                        SizedBox(width: 8),
                        Text('Удалить из контактов'),
                      ]),
                    ),
                ],
              ),
            IconButton(
              tooltip: 'Закрыть',
              onPressed: () => Navigator.pop(context),
              icon: const Icon(Icons.close, color: Colors.white),
            ),
          ]),
        ),
        // Контент поверх фона.
        Padding(
          padding: const EdgeInsets.fromLTRB(24, 52, 24, 22),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Stack(
                    clipBehavior: Clip.none,
                    children: [
                      Container(
                        padding: const EdgeInsets.all(3),
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: Colors.black.withValues(alpha: 0.3),
                          border: Border.all(color: accent, width: 3),
                          boxShadow: [BoxShadow(color: accent.withValues(alpha: 0.5), blurRadius: 12)],
                        ),
                        child: ClipOval(
                          child: SizedBox(
                            width: 88,
                            height: 88,
                            child: _avatarId != null
                                ? _media(_avatarId!)
                                : Container(
                                    color: accent,
                                    alignment: Alignment.center,
                                    child: Text(
                                      (_username.isNotEmpty ? _username[0] : '?').toUpperCase(),
                                      style: const TextStyle(
                                          color: Colors.white, fontSize: 32, fontWeight: FontWeight.w700),
                                    ),
                                  ),
                          ),
                        ),
                      ),
                      if (_online == true)
                        Positioned(
                          right: 4,
                          bottom: 4,
                          child: Container(
                            width: 20,
                            height: 20,
                            decoration: BoxDecoration(
                              color: CloakColors.online,
                              shape: BoxShape.circle,
                              border: Border.all(color: const Color(0xFF1E2730), width: 3),
                            ),
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Row(children: [
                          Flexible(
                            child: Text(name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                    color: Colors.white, fontSize: 24, fontWeight: FontWeight.w700)),
                          ),
                          if (_isAdmin) ...[
                            const SizedBox(width: 6),
                            Icon(Icons.star, color: accent, size: 20),
                          ],
                        ]),
                        const SizedBox(height: 2),
                        Builder(builder: (_) {
                          final s = _status();
                          return Text(s.text,
                              style: TextStyle(
                                  color: s.online ? CloakColors.online : Colors.white60,
                                  fontSize: 13));
                        }),
                      ],
                    ),
                  ),
                ],
              ),
              const Spacer(),
              // Низ: инфо слева + витрина любимых групп справа.
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(
                    flex: 3,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        if (_bio?.isNotEmpty ?? false) ...[
                          Text(_bio!,
                              maxLines: 3,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(color: Colors.white, fontSize: 15, height: 1.35)),
                          const Text('О себе', style: TextStyle(color: Colors.white60, fontSize: 12)),
                          const SizedBox(height: 12),
                        ],
                        Text('@$_username',
                            style: TextStyle(color: accent, fontSize: 15, fontWeight: FontWeight.w700)),
                        const Text('Имя пользователя',
                            style: TextStyle(color: Colors.white60, fontSize: 12)),
                        if (_phone != null) ...[
                          const SizedBox(height: 12),
                          Row(children: [
                            const Icon(Icons.phone_outlined, size: 16, color: Colors.white70),
                            const SizedBox(width: 6),
                            Text(_phone!, style: const TextStyle(color: Colors.white, fontSize: 15)),
                          ]),
                          const Text('Телефон', style: TextStyle(color: Colors.white60, fontSize: 12)),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(width: 20),
                  Expanded(
                    flex: 2,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Text('Любимые группы',
                            style: TextStyle(
                                color: Colors.white70, fontSize: 13, fontWeight: FontWeight.w700)),
                        const SizedBox(height: 8),
                        if (_showcase.isEmpty)
                          Text(widget.isMe ? 'Добавьте в редакторе профиля' : 'Пока пусто',
                              style: const TextStyle(color: Colors.white38, fontSize: 13))
                        else
                          ..._showcase.map((s) => _showcaseTile(s, accent)),
                      ],
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _showcaseTile(ShowcaseItem s, Color accent) => Container(
        margin: const EdgeInsets.only(bottom: 8),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: Colors.black.withValues(alpha: 0.35),
          borderRadius: BorderRadius.circular(10),
          border: Border(left: BorderSide(color: accent, width: 3)),
        ),
        child: Row(
          children: [
            Icon(s.kind == 'channel' ? Icons.campaign : Icons.groups, color: accent, size: 20),
            const SizedBox(width: 10),
            Expanded(
              child: Text(s.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(color: Colors.white, fontSize: 14)),
            ),
          ],
        ),
      );
}

/// Диалог добавления/изменения контакта: приватные имя/фамилия (видны только мне)
/// + галочка «показать номер телефона» (открыть свой телефон этому контакту).
class _AddContactDialog extends StatefulWidget {
  final ApiClient api;
  final String username;
  final ContactInfo? existing;
  const _AddContactDialog({required this.api, required this.username, this.existing});

  @override
  State<_AddContactDialog> createState() => _AddContactDialogState();
}

class _AddContactDialogState extends State<_AddContactDialog> {
  late final _first = TextEditingController(text: widget.existing?.firstName ?? '');
  late final _last = TextEditingController(text: widget.existing?.lastName ?? '');
  late bool _sharePhone = widget.existing?.sharePhone ?? false;
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _first.dispose();
    _last.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await widget.api.addContact(
        widget.username,
        firstName: _first.text.trim(),
        lastName: _last.text.trim(),
        sharePhone: _sharePhone,
      );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      setState(() {
        _error = 'Не удалось сохранить: $e';
        _saving = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.existing == null ? 'Добавить контакт' : 'Изменить контакт'),
      content: SizedBox(
        width: 340,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('@${widget.username}',
                style: const TextStyle(color: CloakColors.accent, fontWeight: FontWeight.w600)),
            const SizedBox(height: 4),
            const Text('Имя и фамилия видны только вам.',
                style: TextStyle(fontSize: 12, color: CloakColors.textMuted)),
            TextField(controller: _first, maxLength: 64, decoration: const InputDecoration(labelText: 'Имя')),
            TextField(controller: _last, maxLength: 64, decoration: const InputDecoration(labelText: 'Фамилия')),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              dense: true,
              activeThumbColor: CloakColors.accent,
              title: const Text('Показать номер телефона', style: TextStyle(fontSize: 14)),
              subtitle: const Text('открыть свой телефон этому контакту',
                  style: TextStyle(fontSize: 12, color: CloakColors.textMuted)),
              value: _sharePhone,
              onChanged: _saving ? null : (v) => setState(() => _sharePhone = v),
            ),
            if (_error != null)
              Text(_error!, style: const TextStyle(color: Color(0xFFD64545), fontSize: 13)),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: _saving ? null : () => Navigator.pop(context), child: const Text('Отмена')),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: CloakColors.accent),
          onPressed: _saving ? null : _save,
          child: _saving
              ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
              : const Text('Сохранить'),
        ),
      ],
    );
  }
}

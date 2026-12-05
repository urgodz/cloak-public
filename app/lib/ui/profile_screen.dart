import 'package:file_selector/file_selector.dart';
import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../api/dto.dart';
import '../theme.dart';
import 'profile_card.dart';

/// Открыть экран редактирования своего профиля.
Future<void> showProfileEditor(BuildContext context, ApiClient api) {
  return showDialog<void>(
    context: context,
    builder: (_) => _ProfileDialog(api: api),
  );
}

/// Пресеты акцентного цвета профиля.
const _accentSwatches = [
  '#7C4DFF', '#378ADD', '#1D9E75', '#D4537E', '#D85A30', '#BA7517', '#6C5CE7', '#E0245E',
];

const _privacyLabels = {
  'everyone': 'Всем',
  'contacts': 'Контактам',
  'nobody': 'Никому',
};

class _ProfileDialog extends StatefulWidget {
  final ApiClient api;
  const _ProfileDialog({required this.api});

  @override
  State<_ProfileDialog> createState() => _ProfileDialogState();
}

class _ProfileDialogState extends State<_ProfileDialog> {
  final _displayName = TextEditingController();
  final _bio = TextEditingController();
  final _phone = TextEditingController();
  String _privacy = 'everyone';
  String? _accent;
  String? _avatarId;
  String? _bannerId;
  List<ShowcaseItem> _showcase = [];
  MyProfile? _profile;
  bool _loading = true;
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _displayName.dispose();
    _bio.dispose();
    _phone.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final p = await widget.api.getMyProfile();
      setState(() {
        _profile = p;
        _displayName.text = p.displayName ?? '';
        _bio.text = p.bio ?? '';
        _phone.text = p.phone ?? '';
        _privacy = p.avatarPrivacy;
        _accent = p.accentColor;
        _avatarId = p.avatarMediaId;
        _bannerId = p.bannerMediaId;
        _showcase = List.of(p.showcase);
        _loading = false;
      });
    } catch (e) {
      setState(() {
        _error = 'Не удалось загрузить профиль: $e';
        _loading = false;
      });
    }
  }

  Future<void> _save() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await widget.api.updateMyProfile(
        displayName: _displayName.text.trim(),
        bio: _bio.text.trim(),
        phone: _phone.text.trim(),
        avatarPrivacy: _privacy,
        accentColor: _accent,
        avatarMediaId: _avatarId,
        bannerMediaId: _bannerId,
        showcase: _showcase,
      );
      if (mounted) Navigator.pop(context);
    } on ApiException catch (e) {
      setState(() {
        _error = e.message;
        _saving = false;
      });
    } catch (e) {
      setState(() {
        _error = 'Не удалось сохранить: $e';
        _saving = false;
      });
    }
  }

  /// Выбрать изображение и загрузить как блоб; вернуть его id ([banner] — баннер).
  Future<void> _pickImage({required bool banner}) async {
    const typeGroup = XTypeGroup(label: 'images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif']);
    final file = await openFile(acceptedTypeGroups: [typeGroup]);
    if (file == null) return;
    try {
      final bytes = await file.readAsBytes();
      final id = await widget.api.uploadMedia(bytes);
      setState(() {
        if (banner) {
          _bannerId = id;
        } else {
          _avatarId = id;
        }
      });
    } catch (e) {
      if (mounted) setState(() => _error = 'Не удалось загрузить изображение: $e');
    }
  }

  /// Добавить группу/канал в витрину (из своих бесед, до 3).
  Future<void> _addShowcase() async {
    if (_showcase.length >= 3) return;
    List<ConversationDto> convs;
    try {
      convs = await widget.api.listConversations();
    } catch (e) {
      if (mounted) setState(() => _error = 'Не удалось получить беседы: $e');
      return;
    }
    if (!mounted) return;
    final picked = await showDialog<ConversationDto>(
      context: context,
      builder: (ctx) => SimpleDialog(
        title: const Text('Добавить в витрину'),
        children: convs.isEmpty
            ? [const Padding(padding: EdgeInsets.all(16), child: Text('Нет бесед/каналов'))]
            : convs
                .map((c) => SimpleDialogOption(
                      onPressed: () => Navigator.pop(ctx, c),
                      child: Row(children: [
                        Icon(c.isChannel ? Icons.campaign : Icons.groups, size: 18),
                        const SizedBox(width: 8),
                        Expanded(child: Text(c.title)),
                      ]),
                    ))
                .toList(),
      ),
    );
    if (picked != null) {
      setState(() => _showcase.add(ShowcaseItem(title: picked.title, kind: picked.kind)));
    }
  }

  Widget _swatch(String hex) {
    final selected = _accent == hex;
    return GestureDetector(
      onTap: _saving ? null : () => setState(() => _accent = hex),
      child: Container(
        width: 30,
        height: 30,
        decoration: BoxDecoration(
          color: accentColorOf(hex),
          shape: BoxShape.circle,
          border: Border.all(color: selected ? Colors.white : Colors.black26, width: 2),
        ),
        child: selected ? const Icon(Icons.check, size: 16, color: Colors.white) : null,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Мой профиль'),
      content: SizedBox(
        width: 360,
        child: _loading
            ? const SizedBox(
                height: 120,
                child: Center(child: CircularProgressIndicator(color: CloakColors.accent)),
              )
            : SingleChildScrollView(
                child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      Text('@${_profile?.username ?? ''}',
                          style: const TextStyle(
                              fontWeight: FontWeight.w600, color: CloakColors.accent)),
                      if (_profile?.isAdmin ?? false) ...[
                        const SizedBox(width: 6),
                        const Icon(Icons.verified, size: 16, color: CloakColors.accent),
                      ],
                    ],
                  ),
                  const SizedBox(height: 14),
                  TextField(
                    controller: _displayName,
                    maxLength: 64,
                    decoration: const InputDecoration(
                      labelText: 'Имя',
                      hintText: 'как вас показывать',
                    ),
                  ),
                  TextField(
                    controller: _bio,
                    maxLength: 280,
                    maxLines: 3,
                    decoration: const InputDecoration(
                      labelText: 'О себе',
                      hintText: 'пара слов о вас',
                    ),
                  ),
                  TextField(
                    controller: _phone,
                    maxLength: 32,
                    keyboardType: TextInputType.phone,
                    decoration: const InputDecoration(
                      labelText: 'Телефон',
                      hintText: 'виден только контактам, кому открыт',
                    ),
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      const Icon(Icons.photo_camera_outlined,
                          size: 18, color: CloakColors.textMuted),
                      const SizedBox(width: 8),
                      const Text('Кто видит аватар:',
                          style: TextStyle(color: CloakColors.textMuted)),
                      const Spacer(),
                      DropdownButton<String>(
                        value: _privacy,
                        underline: const SizedBox.shrink(),
                        items: _privacyLabels.entries
                            .map((e) => DropdownMenuItem(value: e.key, child: Text(e.value)))
                            .toList(),
                        onChanged: (v) => setState(() => _privacy = v ?? 'everyone'),
                      ),
                    ],
                  ),
                  const SizedBox(height: 14),
                  // --- оформление профиля (как в Steam/Discord) ---
                  Row(children: [
                    OutlinedButton.icon(
                      onPressed: _saving ? null : () => _pickImage(banner: false),
                      icon: const Icon(Icons.account_circle_outlined, size: 18),
                      label: Text(_avatarId == null ? 'Аватар' : 'Аватар ✓'),
                    ),
                    const SizedBox(width: 8),
                    OutlinedButton.icon(
                      onPressed: _saving ? null : () => _pickImage(banner: true),
                      icon: const Icon(Icons.wallpaper, size: 18),
                      label: Text(_bannerId == null ? 'Фон профиля' : 'Фон ✓'),
                    ),
                  ]),
                  const SizedBox(height: 12),
                  const Align(
                    alignment: Alignment.centerLeft,
                    child: Text('Акцентный цвет', style: TextStyle(color: CloakColors.textMuted)),
                  ),
                  const SizedBox(height: 6),
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final hex in _accentSwatches) _swatch(hex),
                  ]),
                  const SizedBox(height: 14),
                  Row(children: [
                    const Text('Любимые группы (до 3)',
                        style: TextStyle(color: CloakColors.textMuted)),
                    const Spacer(),
                    TextButton.icon(
                      onPressed: (_saving || _showcase.length >= 3) ? null : _addShowcase,
                      icon: const Icon(Icons.add, size: 18),
                      label: const Text('Добавить'),
                    ),
                  ]),
                  if (_showcase.isNotEmpty)
                    Wrap(spacing: 6, runSpacing: 4, children: [
                      for (var i = 0; i < _showcase.length; i++)
                        Chip(
                          label: Text(_showcase[i].title),
                          onDeleted: _saving ? null : () => setState(() => _showcase.removeAt(i)),
                        ),
                    ]),
                  if (_error != null) ...[
                    const SizedBox(height: 8),
                    Text(_error!,
                        style: const TextStyle(color: Color(0xFFD64545), fontSize: 13)),
                  ],
                ],
              ),
              ),
      ),
      actions: [
        TextButton(
          onPressed: _saving ? null : () => Navigator.pop(context),
          child: const Text('Отмена'),
        ),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: CloakColors.accent),
          onPressed: _loading || _saving ? null : _save,
          child: _saving
              ? const SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                )
              : const Text('Сохранить'),
        ),
      ],
    );
  }
}

// WIP: недоделано — не хватает PrivacyRule в DTO
import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../api/dto.dart';
import '../theme.dart';
import 'people_search.dart';

/// Открыть экран настроек (уведомления + приватность).
Future<void> showSettings(BuildContext context, ApiClient api) {
  return showDialog<void>(
    context: context,
    builder: (_) => _SettingsDialog(api: api),
  );
}

/// Уровни видимости (как в Telegram).
const _visLabels = {
  'everyone': 'Все',
  'contacts': 'Только контакты',
  'nobody': 'Никто',
};

/// Поля приватности: ключ → заголовок. 'avatar' — особый (profile.avatarPrivacy,
/// без исключений); остальные — правила в settings.privacy (с исключениями).
const _privacyFields = <(String, String)>[
  ('avatar', 'Фотографии профиля'),
  ('phone', 'Номер телефона'),
  ('lastSeen', 'Время захода'),
  ('forwards', 'Пересылка сообщений'),
  ('calls', 'Звонки'),
  ('voice', 'Голосовые сообщения'),
  ('messages', 'Сообщения'),
  ('birthday', 'День рождения'),
  ('bio', 'О себе'),
  ('invites', 'Приглашения'),
];

class _SettingsDialog extends StatefulWidget {
  final ApiClient api;
  const _SettingsDialog({required this.api});

  @override
  State<_SettingsDialog> createState() => _SettingsDialogState();
}

class _SettingsDialogState extends State<_SettingsDialog> {
  bool _dm = true, _groups = true, _channels = true, _sound = true, _push = true;
  final Map<String, PrivacyRule> _privacy = {};
  String _avatar = 'everyone';
  String _avatarInitial = 'everyone';
  bool _loading = true;
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final s = await widget.api.getSettings();
      final p = await widget.api.getMyProfile();
      if (!mounted) return;
      setState(() {
        _dm = s.dm;
        _groups = s.groups;
        _channels = s.channels;
        _sound = s.sound;
        _push = s.push;
        _privacy
          ..clear()
          ..addAll(s.privacy);
        _avatar = p.avatarPrivacy;
        _avatarInitial = p.avatarPrivacy;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = 'Не удалось загрузить настройки: $e';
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
      await widget.api.updateSettings(
        dm: _dm,
        groups: _groups,
        channels: _channels,
        sound: _sound,
        push: _push,
        privacy: _privacy,
      );
      if (_avatar != _avatarInitial) {
        await widget.api.updateMyProfile(avatarPrivacy: _avatar);
      }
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

  PrivacyRule _ruleOf(String key) => _privacy[key] ?? const PrivacyRule(value: 'everyone');

  Future<void> _editExceptions(String key) async {
    final rule = _ruleOf(key);
    final res = await showDialog<({List<String> allow, List<String> deny})>(
      context: context,
      builder: (_) => _ExceptionsDialog(api: widget.api, allow: rule.allow, deny: rule.deny),
    );
    if (res != null) {
      setState(() => _privacy[key] = rule.copyWith(allow: res.allow, deny: res.deny));
    }
  }

  Widget _toggle(String title, String subtitle, bool value, ValueChanged<bool> onChanged) {
    return SwitchListTile(
      contentPadding: EdgeInsets.zero,
      dense: true,
      activeThumbColor: CloakColors.accent,
      title: Text(title, style: const TextStyle(fontSize: 14)),
      subtitle: Text(subtitle, style: const TextStyle(fontSize: 12, color: CloakColors.textMuted)),
      value: value,
      onChanged: _saving ? null : onChanged,
    );
  }

  /// Сменить видимость поля; для телефона «Все» требует подтверждения (доксинг).
  Future<void> _changePrivacyValue(String key, String v) async {
    if (key == 'phone' && v == 'everyone') {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Показать телефон всем?'),
          content: const Text(
              'Номер станет виден ЛЮБОМУ пользователю. Это повышает риск доксинга '
              'и попадания номера в сторонние базы. Рекомендуем «Только контакты».\n\nВы уверены?'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Нет')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: const Color(0xFFD64545)),
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Да, показать всем'),
            ),
          ],
        ),
      );
      if (ok != true) return;
    }
    setState(() => _privacy[key] = _ruleOf(key).copyWith(value: v));
  }

  Widget _visDropdown(String value, ValueChanged<String> onChanged) => DropdownButton<String>(
        value: value,
        underline: const SizedBox.shrink(),
        isDense: true,
        style: const TextStyle(color: CloakColors.accent, fontSize: 14),
        items: _visLabels.entries
            .map((e) => DropdownMenuItem(value: e.key, child: Text(e.value)))
            .toList(),
        onChanged: _saving ? null : (v) => onChanged(v ?? 'everyone'),
      );

  Widget _privacyRow(String key, String label) {
    final isAvatar = key == 'avatar';
    // Видимость аватара хранится в профиле (avatarPrivacy); остальное — в правиле.
    final value = isAvatar ? _avatar : _ruleOf(key).value;
    final rule = _ruleOf(key); // исключения (allow/deny) — всегда из правила
    final exCount = rule.allow.length + rule.deny.length;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Row(
        children: [
          Expanded(child: Text(label, style: const TextStyle(fontSize: 14))),
          TextButton(
            onPressed: _saving ? null : () => _editExceptions(key),
            style: TextButton.styleFrom(
                padding: const EdgeInsets.symmetric(horizontal: 6), minimumSize: Size.zero),
            child: Text(
              exCount == 0 ? 'искл.' : 'искл. $exCount',
              style: TextStyle(
                  fontSize: 12, color: exCount == 0 ? CloakColors.textMuted : CloakColors.accent),
            ),
          ),
          _visDropdown(value, (v) {
            if (isAvatar) {
              setState(() => _avatar = v);
            } else {
              _changePrivacyValue(key, v);
            }
          }),
        ],
      ),
    );
  }

  Widget _sectionTitle(String text) => Padding(
        padding: const EdgeInsets.only(top: 10, bottom: 4),
        child: Text(text,
            style: const TextStyle(
                fontSize: 13, fontWeight: FontWeight.w700, color: CloakColors.accent)),
      );

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Настройки'),
      content: SizedBox(
        width: 400,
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
                    _sectionTitle('Уведомления'),
                    _toggle('Личные сообщения', 'уведомлять о 1:1', _dm, (v) => setState(() => _dm = v)),
                    _toggle('Беседы', 'уведомлять о групповых чатах', _groups, (v) => setState(() => _groups = v)),
                    _toggle('Каналы', 'уведомлять о каналах', _channels, (v) => setState(() => _channels = v)),
                    const Divider(height: 16),
                    _toggle('Звук', 'звуковой сигнал', _sound, (v) => setState(() => _sound = v)),
                    _toggle('Пуш-баннеры', 'показывать баннеры', _push, (v) => setState(() => _push = v)),
                    _sectionTitle('Конфиденциальность'),
                    for (final f in _privacyFields) _privacyRow(f.$1, f.$2),
                    const Padding(
                      padding: EdgeInsets.only(top: 6),
                      child: Text(
                          'Кому видно каждое поле. «искл.» — кто видит всегда (даже при «Никто»). '
                          'Онлайн настраивается через «Время захода».',
                          style: TextStyle(fontSize: 11, color: CloakColors.textMuted)),
                    ),
                    if (_error != null) ...[
                      const SizedBox(height: 8),
                      Text(_error!, style: const TextStyle(color: Color(0xFFD64545), fontSize: 13)),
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

/// Диалог исключений: два списка @юзернеймов — «видят всегда» (allow) и
/// «не видят» (deny). Возвращает обновлённые списки.
class _ExceptionsDialog extends StatefulWidget {
  final ApiClient api;
  final List<String> allow;
  final List<String> deny;
  const _ExceptionsDialog({required this.api, required this.allow, required this.deny});

  @override
  State<_ExceptionsDialog> createState() => _ExceptionsDialogState();
}

class _ExceptionsDialogState extends State<_ExceptionsDialog> {
  late final List<String> _allow = List.of(widget.allow);
  late final List<String> _deny = List.of(widget.deny);

  Future<void> _add(List<String> into, List<String> other) async {
    final u = await showPeopleSearch(context, widget.api);
    if (u == null || u.isEmpty) return;
    final name = u.toLowerCase();
    setState(() {
      other.remove(name); // человек не может быть одновременно в обоих списках
      if (!into.contains(name)) into.add(name);
    });
  }

  Widget _section(String title, String hint, List<String> list, List<String> other) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
        Text(hint, style: const TextStyle(fontSize: 11, color: CloakColors.textMuted)),
        const SizedBox(height: 6),
        if (list.isEmpty)
          const Text('Пусто', style: TextStyle(color: CloakColors.textMuted, fontSize: 13))
        else
          Wrap(
            spacing: 6,
            runSpacing: 4,
            children: list
                .map((u) => Chip(label: Text('@$u'), onDeleted: () => setState(() => list.remove(u))))
                .toList(),
          ),
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton.icon(
            onPressed: () => _add(list, other),
            icon: const Icon(Icons.person_add_alt, size: 18),
            label: const Text('Добавить'),
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Исключения'),
      content: SizedBox(
        width: 360,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              _section('Видят всегда', 'даже если выбрано «Никто»', _allow, _deny),
              const Divider(height: 18),
              _section('Не видят никогда', 'даже если выбрано «Все»', _deny, _allow),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Отмена')),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: CloakColors.accent),
          onPressed: () => Navigator.pop(context, (allow: _allow, deny: _deny)),
          child: const Text('Готово'),
        ),
      ],
    );
  }
}

import 'dart:typed_data';
import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../theme.dart';

/// Аватар: показывает загруженную картинку (с кэшем) или инициалы как запасной
/// вариант. Картинки профилей — публичные блобы (/media), не E2E.
/// [online] — рисует зелёную точку справа снизу (индикатор «в сети»).
/// [ringColor] — опциональная цветная рамка вокруг аватара (акцент профиля).
class AvatarImage extends StatelessWidget {
  final ApiClient api;
  final String? mediaId;
  final String initials;
  final Color color;
  final double size;
  final bool online;
  final Color? ringColor;

  const AvatarImage({
    super.key,
    required this.api,
    required this.mediaId,
    required this.initials,
    required this.color,
    this.size = 40,
    this.online = false,
    this.ringColor,
  });

  // Простой кэш байтов аватаров в памяти процесса (по mediaId).
  static final Map<String, Future<Uint8List>> _cache = {};

  static Future<Uint8List> _bytes(ApiClient api, String id) =>
      _cache.putIfAbsent(id, () => api.downloadMedia(id).then(Uint8List.fromList));

  Widget _fallback() => Container(
        width: size,
        height: size,
        decoration: BoxDecoration(color: color, shape: BoxShape.circle),
        alignment: Alignment.center,
        child: Text(initials,
            style: TextStyle(
                color: Colors.white, fontSize: size * 0.38, fontWeight: FontWeight.w600)),
      );

  Widget _circle() {
    final id = mediaId;
    final inner = (id == null || id.isEmpty)
        ? _fallback()
        : ClipOval(
            child: SizedBox(
              width: size,
              height: size,
              child: FutureBuilder<Uint8List>(
                future: _bytes(api, id),
                builder: (c, s) => s.hasData
                    ? Image.memory(s.data!, fit: BoxFit.cover, gaplessPlayback: true)
                    : _fallback(),
              ),
            ),
          );
    if (ringColor == null) return inner;
    return Container(
      padding: const EdgeInsets.all(2),
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        border: Border.all(color: ringColor!, width: 2),
      ),
      child: inner,
    );
  }

  @override
  Widget build(BuildContext context) {
    if (!online) return _circle();
    // Зелёная точка «в сети» справа снизу.
    final dot = size * 0.3;
    return Stack(
      clipBehavior: Clip.none,
      children: [
        _circle(),
        Positioned(
          right: -1,
          bottom: -1,
          child: Container(
            width: dot,
            height: dot,
            decoration: BoxDecoration(
              color: CloakColors.online,
              shape: BoxShape.circle,
              border: Border.all(color: Colors.white, width: 1.5),
            ),
          ),
        ),
      ],
    );
  }
}

import 'package:flutter/material.dart';

/// Палитра cloak (см. docs/UI.md). Фиксированные брендовые цвета.
class CloakColors {
  static const accent = Color(0xFF6C5CE7);
  static const accentSoft = Color(0xFFA29BFE);
  static const sidebar = Color(0xFF2C2A40);
  static const sidebarActive = Color(0xFF3A3656);
  static const sidebarIcon = Color(0xFF9D98BC);
  static const rowSelected = Color(0xFFF1EFFE);
  static const rowHover = Color(0xFFF7F6FD);
  static const bubbleIn = Color(0xFFFFFFFF);
  static const bubbleOut = Color(0xFF6C5CE7);
  static const wallpaper = Color(0xFFEFEAFB);
  static const online = Color(0xFF2ECC71);
  static const textPrimary = Color(0xFF1F2233);
  static const textMuted = Color(0xFF8A8A9E);
  static const search = Color(0xFFF4F4F8);
  static const divider = Color(0xFFECECF2);
}

ThemeData buildCloakTheme() {
  return ThemeData(
    useMaterial3: true,
    colorScheme: ColorScheme.fromSeed(
      seedColor: CloakColors.accent,
      primary: CloakColors.accent,
    ),
    scaffoldBackgroundColor: Colors.white,
    textTheme: const TextTheme().apply(
      bodyColor: CloakColors.textPrimary,
      displayColor: CloakColors.textPrimary,
    ),
  );
}

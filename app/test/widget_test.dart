import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:cloak/session.dart';
import 'package:cloak/ui/auth_screen.dart';

void main() {
  testWidgets('экран входа рендерит бренд и кнопку входа', (WidgetTester tester) async {
    // Session конструируется без обращения к keystore/сети (bootstrap не зовём),
    // поэтому экран входа рендерится автономно.
    final session = Session();
    addTearDown(session.dispose);

    await tester.pumpWidget(MaterialApp(home: AuthScreen(session: session)));

    // Бренд рисуется логотипом + подписью, кнопка входа подписана «Войти».
    expect(find.text('приватный мессенджер'), findsOneWidget);
    expect(find.text('Войти'), findsWidgets);
  });
}

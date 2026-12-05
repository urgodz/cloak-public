import 'package:flutter/material.dart';

import '../session.dart';
import '../theme.dart';

/// Экран входа/регистрации. Три шага: вход, регистрация по инвайту,
/// подтверждение TOTP. Состояние и сетевые вызовы — в [Session].
class AuthScreen extends StatefulWidget {
  final Session session;
  const AuthScreen({super.key, required this.session});

  @override
  State<AuthScreen> createState() => _AuthScreenState();
}

enum _Mode { login, register }

class _AuthScreenState extends State<AuthScreen> {
  _Mode _mode = _Mode.login;
  bool _busy = false;

  final _invite = TextEditingController();
  final _username = TextEditingController();
  final _password = TextEditingController();
  final _totp = TextEditingController();

  Session get _s => widget.session;

  @override
  void dispose() {
    _invite.dispose();
    _username.dispose();
    _password.dispose();
    _totp.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() action) async {
    setState(() => _busy = true);
    await action();
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: CloakColors.wallpaper,
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 380),
            child: Card(
              elevation: 0,
              color: Colors.white,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(18),
              ),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(28, 30, 28, 28),
                child: AnimatedBuilder(
                  animation: _s,
                  builder: (context, _) => _body(),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _body() {
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const _Brand(),
        const SizedBox(height: 22),
        if (_s.stage == AuthStage.awaitingTotp)
          ..._totpStep()
        else ...[
          ..._credentialsStep(),
        ],
        if (_s.lastError != null) ...[
          const SizedBox(height: 14),
          Text(
            _s.lastError!,
            style: const TextStyle(color: Color(0xFFD64545), fontSize: 13),
          ),
        ],
      ],
    );
  }

  List<Widget> _credentialsStep() {
    final isRegister = _mode == _Mode.register;
    return [
      if (isRegister) ...[
        _field(_invite, 'Инвайт-код', Icons.vpn_key_outlined),
        const SizedBox(height: 12),
      ],
      _field(_username, 'Имя пользователя', Icons.person_outline),
      const SizedBox(height: 12),
      _field(_password, 'Пароль', Icons.lock_outline, obscure: true),
      if (!isRegister) ...[
        const SizedBox(height: 12),
        _field(
          _totp,
          'Код 2FA',
          Icons.shield_outlined,
          keyboard: TextInputType.number,
        ),
      ],
      const SizedBox(height: 20),
      _primaryButton(
        isRegister ? 'Зарегистрироваться' : 'Войти',
        () => _run(() async {
          if (isRegister) {
            await _s.register(
              inviteCode: _invite.text.trim(),
              username: _username.text.trim(),
              password: _password.text,
            );
          } else {
            await _s.login(
              username: _username.text.trim(),
              password: _password.text,
              totp: _totp.text.trim(),
            );
          }
        }),
      ),
      const SizedBox(height: 6),
      TextButton(
        onPressed: _busy
            ? null
            : () => setState(() {
                _mode = isRegister ? _Mode.login : _Mode.register;
              }),
        child: Text(
          isRegister
              ? 'Уже есть аккаунт? Войти'
              : 'Есть инвайт? Зарегистрироваться',
          style: const TextStyle(color: CloakColors.accent),
        ),
      ),
    ];
  }

  List<Widget> _totpStep() {
    final secret = _s.pendingRegister?.totpSecret ?? '';
    return [
      const Text(
        'Двухфакторная аутентификация',
        textAlign: TextAlign.center,
        style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
      ),
      const SizedBox(height: 10),
      const Text(
        'Добавьте секрет в приложение-аутентификатор (Aegis, Google '
        'Authenticator, 1Password) и введите 6-значный код.',
        textAlign: TextAlign.center,
        style: TextStyle(fontSize: 13, color: CloakColors.textMuted),
      ),
      const SizedBox(height: 14),
      SelectableText(
        secret,
        textAlign: TextAlign.center,
        style: const TextStyle(
          fontSize: 15,
          letterSpacing: 1.5,
          fontWeight: FontWeight.w600,
          color: CloakColors.accent,
        ),
      ),
      const SizedBox(height: 18),
      _field(
        _totp,
        'Код из приложения',
        Icons.shield_outlined,
        keyboard: TextInputType.number,
      ),
      const SizedBox(height: 20),
      _primaryButton(
        'Подтвердить',
        () => _run(() => _s.confirmTotp(_totp.text.trim())),
      ),
    ];
  }

  Widget _field(
    TextEditingController c,
    String label,
    IconData icon, {
    bool obscure = false,
    TextInputType? keyboard,
  }) {
    return TextField(
      controller: c,
      obscureText: obscure,
      keyboardType: keyboard,
      enabled: !_busy,
      decoration: InputDecoration(
        labelText: label,
        prefixIcon: Icon(icon, size: 20),
        filled: true,
        fillColor: CloakColors.search,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: BorderSide.none,
        ),
      ),
    );
  }

  Widget _primaryButton(String label, VoidCallback onTap) {
    return SizedBox(
      height: 48,
      child: FilledButton(
        style: FilledButton.styleFrom(
          backgroundColor: CloakColors.accent,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
          ),
        ),
        onPressed: _busy ? null : onTap,
        child: _busy
            ? const SizedBox(
                width: 20,
                height: 20,
                child: CircularProgressIndicator(
                  strokeWidth: 2,
                  color: Colors.white,
                ),
              )
            : Text(label, style: const TextStyle(fontSize: 15)),
      ),
    );
  }
}

class _Brand extends StatelessWidget {
  const _Brand();

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Image.asset('assets/logo.png', width: 150, filterQuality: FilterQuality.medium),
        const SizedBox(height: 4),
        const Text(
          'приватный мессенджер',
          style: TextStyle(fontSize: 13, color: CloakColors.textMuted),
        ),
      ],
    );
  }
}

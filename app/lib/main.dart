import 'package:flutter/material.dart';
import 'theme.dart';
import 'home_page.dart';
import 'session.dart';
import 'ui/auth_screen.dart';
import 'src/rust/frb_generated.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Загружаем нативную библиотеку (Rust-мост, где живёт libsignal через FFI).
  await RustLib.init();
  runApp(const CloakApp());
}

class CloakApp extends StatefulWidget {
  const CloakApp({super.key});

  @override
  State<CloakApp> createState() => _CloakAppState();
}

class _CloakAppState extends State<CloakApp> {
  late final Session _session;

  @override
  void initState() {
    super.initState();
    _session = Session();
    _session.bootstrap();
  }

  @override
  void dispose() {
    _session.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'cloak',
      debugShowCheckedModeBanner: false,
      theme: buildCloakTheme(),
      home: AnimatedBuilder(
        animation: _session,
        builder: (context, _) {
          switch (_session.stage) {
            case AuthStage.loading:
              return const _Splash();
            case AuthStage.authenticated:
              return HomePage(session: _session);
            case AuthStage.unauthenticated:
            case AuthStage.awaitingTotp:
              return AuthScreen(session: _session);
          }
        },
      ),
    );
  }
}

class _Splash extends StatelessWidget {
  const _Splash();

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      backgroundColor: CloakColors.wallpaper,
      body: Center(
        child: CircularProgressIndicator(color: CloakColors.accent),
      ),
    );
  }
}

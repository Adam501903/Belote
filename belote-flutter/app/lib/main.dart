// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import 'lobby_flow.dart';

void main() {
  runApp(const BeloteStandaloneApp());
}

class BeloteStandaloneApp extends StatelessWidget {
  const BeloteStandaloneApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Belote',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        brightness: Brightness.dark,
        colorScheme: ColorScheme.fromSeed(
            seedColor: const Color(0xFF2A6FC0), brightness: Brightness.dark),
        scaffoldBackgroundColor: const Color(0xFF0B1B36),
        useMaterial3: true,
      ),
      home: const LobbyBrowserPage(),
    );
  }
}

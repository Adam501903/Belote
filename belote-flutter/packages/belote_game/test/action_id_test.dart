import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:belote_game/src/models/action_id.dart';

void main() {
  test('generates a valid unique-action envelope suffix on web-safe bounds',
      () {
    final id = createActionId(
      now: DateTime.fromMicrosecondsSinceEpoch(123456),
      random: Random(1),
    );

    expect(id, matches(r'^123456_\d+$'));
  });
}

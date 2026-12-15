import 'dart:math';

String createActionId({DateTime? now, Random? random}) {
  final suffix = (random ?? Random.secure()).nextInt(1 << 31);
  return '${(now ?? DateTime.now()).microsecondsSinceEpoch}_$suffix';
}

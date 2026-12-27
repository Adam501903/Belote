import 'card_view.dart';

/// Bidding all eight tricks, sent as 500 points.
const capot = 500;

class PlayerView {
  const PlayerView({
    required this.id,
    required this.name,
    required this.team,
    required this.cardCount,
    required this.belote,
    required this.ready,
    this.bot = false,
    this.suspended = false,
    this.left = false,
  });

  final String id;
  final String name;

  /// 0 or 1; partners sit across from each other.
  final int team;
  final int cardCount;

  /// 1 once this player said "belote" this hand, 2 after "rebelote".
  final int belote;
  final bool ready;

  /// Played by a bot for good: it always was one, or the player left.
  final bool bot;

  /// Away: a bot plays for them until they resume.
  final bool suspended;
  final bool left;

  factory PlayerView.fromJson(Map<String, Object?> json) => PlayerView(
        id: _string(json['id']),
        name: _string(json['name']),
        team: _int(json['team']),
        cardCount: _int(json['cardCount']),
        belote: _int(json['belote']),
        ready: _bool(json['ready']),
        bot: json['bot'] == true,
        suspended: json['suspended'] == true,
        left: json['left'] == true,
      );
}

/// Before the first deal everyone rolls a die. The highest deals; those tied for it roll again.
class OpeningRollView {
  const OpeningRollView({
    required this.round,
    required this.seats,
    required this.rolls,
    required this.endsAtMs,
  });

  final int round;

  /// Who rolls in this round.
  final List<int> seats;

  /// Every roll so far, of all rounds.
  final List<RollView> rolls;

  /// Server epoch ms when the dice are rolled for whoever has not.
  final int endsAtMs;

  /// The seats still to roll in this round.
  List<int> get waiting => [
        for (final seat in seats)
          if (!rolls.any((roll) => roll.seat == seat && roll.round == round))
            seat,
      ];

  /// Whoever rolled highest in this round so far: more than one is a tie.
  List<int> get highest {
    final latest = rolls.where((roll) => roll.round == round);
    return [
      for (final roll in latest)
        if (latest.every((other) => other.value <= roll.value)) roll.seat,
    ];
  }

  factory OpeningRollView.fromJson(Map<String, Object?> json) =>
      OpeningRollView(
        round: _int(json['round']),
        seats: (json['seats']! as List).cast<int>(),
        rolls: _list(json['rolls'], RollView.fromJson),
        endsAtMs: _int(json['endsAtMs']),
      );
}

class RollView {
  const RollView(
      {required this.seat, required this.value, required this.round});

  final int seat;
  final int value;
  final int round;

  factory RollView.fromJson(Map<String, Object?> json) => RollView(
        seat: _int(json['seat']),
        value: _int(json['value']),
        round: _int(json['round']),
      );
}

class BidView {
  const BidView(
      {required this.seat, required this.kind, this.points, this.suit});

  final int seat;

  /// 'pass', 'bid', 'contre' or 'surcontre'.
  final String kind;
  final int? points;
  final String? suit;

  factory BidView.fromJson(Map<String, Object?> json) => BidView(
        seat: _int(json['seat']),
        kind: _string(json['kind']),
        points: json['points'] == null ? null : _int(json['points']),
        suit: json['suit'] as String?,
      );
}

class ContractView {
  const ContractView({
    required this.seat,
    required this.points,
    required this.suit,
    required this.multiplier,
  });

  final int seat;
  final int points;
  final String suit;
  final int multiplier;

  factory ContractView.fromJson(Map<String, Object?> json) => ContractView(
        seat: _int(json['seat']),
        points: _int(json['points']),
        suit: _string(json['suit']),
        multiplier: _int(json['multiplier']),
      );
}

class PlayView {
  const PlayView({required this.seat, required this.card});

  final int seat;
  final CardView card;

  factory PlayView.fromJson(Map<String, Object?> json) => PlayView(
      seat: _int(json['seat']), card: CardView.fromJson(_object(json['card'])));
}

class TrickView {
  const TrickView({required this.plays, required this.winner});

  final List<PlayView> plays;
  final int winner;

  factory TrickView.fromJson(Map<String, Object?> json) => TrickView(
      plays: _list(json['plays'], PlayView.fromJson),
      winner: _int(json['winner']));
}

/// A deal cancelled because one hand has seven or more cards of a suit.
class MisdealView {
  const MisdealView(
      {required this.seat, required this.suit, required this.cards});

  final int seat;
  final String suit;
  final List<CardView> cards;

  factory MisdealView.fromJson(Map<String, Object?> json) => MisdealView(
        seat: _int(json['seat']),
        suit: _string(json['suit']),
        cards: _list(json['cards'], CardView.fromJson),
      );
}

/// A player who put all their cards down, saying every remaining trick was theirs.
class ClaimView {
  const ClaimView({
    required this.seat,
    required this.good,
    required this.cards,
    required this.counter,
  });

  final int seat;
  final bool good;
  final List<CardView> cards;

  /// If it failed, how the opponents beat it: the tricks up to the one they take.
  final List<TrickView> counter;

  factory ClaimView.fromJson(Map<String, Object?> json) => ClaimView(
        seat: _int(json['seat']),
        good: _bool(json['good']),
        cards: _list(json['cards'], CardView.fromJson),
        counter: _list(json['counter'], TrickView.fromJson),
      );
}

class HandResultView {
  const HandResultView({
    required this.contract,
    required this.made,
    required this.cards,
    required this.points,
    required this.tricks,
    required this.score,
    this.beloteTeam,
  });

  final ContractView contract;
  final bool made;

  /// Card points per team as collected, before rounding.
  final List<int> cards;

  /// Card points per team as counted for the score: 160 together, or 180 with the belote.
  final List<int> points;

  final List<int> tricks;

  /// What each team added to its score.
  final List<int> score;
  final int? beloteTeam;

  factory HandResultView.fromJson(Map<String, Object?> json) => HandResultView(
        contract: ContractView.fromJson(_object(json['contract'])),
        made: _bool(json['made']),
        cards: _pair(json['cards']),
        points: _pair(json['points']),
        tricks: _pair(json['tricks']),
        score: _pair(json['score']),
        beloteTeam: json['beloteTeam'] as int?,
      );
}

class LegalBidsView {
  const LegalBidsView(
      {required this.turn,
      this.minPoints,
      this.beloteSuits = const [],
      required this.contre,
      required this.surcontre});

  /// Their turn to bid or pass. Without it they may only contre.
  final bool turn;

  /// The lowest bid allowed; null when no bid is.
  final int? minPoints;

  /// Suits in which this player holds king and queen: only these can be bid above 160.
  final List<String> beloteSuits;
  final bool contre;
  final bool surcontre;

  /// The bids allowed with [suit] as trumps: 170 and 180 only appear once a suit with the belote is chosen.
  List<int> amounts(String? suit) => [
        if (minPoints case final min?) ...[
          for (var points = min;
              points <= (beloteSuits.contains(suit) ? 180 : 160);
              points += 10)
            points,
          capot,
        ],
      ];

  factory LegalBidsView.fromJson(Map<String, Object?> json) => LegalBidsView(
        turn: _bool(json['turn']),
        minPoints: json['minPoints'] == null ? null : _int(json['minPoints']),
        beloteSuits: (json['beloteSuits'] as List? ?? const []).cast<String>(),
        contre: _bool(json['contre']),
        surcontre: _bool(json['surcontre']),
      );
}

class GameSnapshot {
  const GameSnapshot({
    required this.gameId,
    required this.matchId,
    required this.targetScore,
    required this.revision,
    required this.phase,
    required this.serverTimeMs,
    required this.handNumber,
    required this.dealerId,
    required this.players,
    required this.bids,
    required this.trick,
    required this.tricksBySeat,
    required this.points,
    required this.scores,
    required this.history,
    required this.selfPlayerId,
    required this.hand,
    required this.legalCards,
    this.openingRoll,
    this.currentPlayerId,
    this.turnDeadlineMs,
    this.contract,
    this.lastTrick,
    this.lastHand,
    this.winnerTeam,
    this.legalBids,
    this.canClaim = false,
    this.bidPause = false,
    this.misdeal,
    this.claim,
    this.ownerId,
    this.offlinePlayerIds = const [],
  });

  final String gameId;
  final int matchId;
  final int targetScore;
  final int revision;

  /// 'ROLLING', 'BIDDING', 'PLAYING', 'HAND_COMPLETE' or 'GAME_OVER'.
  final String phase;
  final int serverTimeMs;
  final int handNumber;
  final String dealerId;

  /// In seat order, which is also play order.
  final List<PlayerView> players;
  final List<BidView> bids;
  final List<PlayView> trick;

  /// Tricks won by each player, in seat order.
  final List<int> tricksBySeat;

  /// Card points each team collected so far this hand.
  final List<int> points;
  final List<int> scores;

  /// Every finished hand, oldest first.
  final List<HandResultView> history;
  final String selfPlayerId;
  final List<CardView> hand;
  final List<CardView> legalCards;
  final String? currentPlayerId;

  /// The dice that decide the first dealer, while the phase is 'ROLLING'. No cards are dealt yet.
  final OpeningRollView? openingRoll;

  /// Server epoch ms when whoever the table waits for is marked away.
  final int? turnDeadlineMs;
  final ContractView? contract;
  final TrickView? lastTrick;
  final HandResultView? lastHand;
  final int? winnerTeam;

  /// What this player may say now, if anything.
  final LegalBidsView? legalBids;

  /// A bid was just made and can be contred before the next player's turn.
  final bool bidPause;

  /// Why this deal is being cancelled; the next one follows by itself.
  final MisdealView? misdeal;

  /// This player leads and may put all their cards down for the rest.
  final bool canClaim;

  /// Set once a claim ended the hand, until the next deal.
  final ClaimView? claim;

  /// The lobby owner, for games started from a lobby; null otherwise.
  final String? ownerId;

  /// Players whose connection dropped, as of joining (later changes arrive as presence events).
  final List<String> offlinePlayerIds;

  int get selfSeat => players.indexWhere((player) => player.id == selfPlayerId);
  PlayerView get self => players[selfSeat];
  bool get canRoll => openingRoll?.waiting.contains(selfSeat) ?? false;

  factory GameSnapshot.fromJson(Map<String, Object?> json) {
    if (json['protocolVersion'] != 1) {
      throw const FormatException(
          'This game server uses an incompatible protocol');
    }
    const phases = {
      'ROLLING',
      'BIDDING',
      'PLAYING',
      'HAND_COMPLETE',
      'GAME_OVER'
    };
    if (!phases.contains(json['phase']) ||
        (json['phase'] == 'ROLLING') != (json['openingRoll'] != null)) {
      throw const FormatException('Snapshot phase is invalid');
    }
    final self = _object(json['self']);
    final players = _list(json['players'], PlayerView.fromJson);
    final selfId = _string(self['playerId']);
    if (players.length != 4 || !players.any((player) => player.id == selfId)) {
      throw const FormatException('Snapshot players are invalid');
    }
    final lastTrick =
        json['lastTrick'] == null ? null : _object(json['lastTrick']);
    return GameSnapshot(
      gameId: _string(json['gameId']),
      matchId: _int(json['matchId']),
      targetScore: _int(json['targetScore']),
      revision: _int(json['revision']),
      phase: _string(json['phase']),
      serverTimeMs: _int(json['serverTimeMs']),
      handNumber: _int(json['handNumber']),
      dealerId: _string(json['dealerId']),
      players: players,
      bids: _list(json['bids'], BidView.fromJson),
      trick: _list(json['trick'], PlayView.fromJson),
      tricksBySeat: _ints(json['tricksBySeat'], 4),
      points: _pair(json['points']),
      scores: _pair(json['scores']),
      history: _list(json['history'], HandResultView.fromJson),
      selfPlayerId: selfId,
      hand: _list(self['hand'], CardView.fromJson),
      legalCards: _list(self['legalCards'], CardView.fromJson),
      openingRoll: json['openingRoll'] == null
          ? null
          : OpeningRollView.fromJson(_object(json['openingRoll'])),
      currentPlayerId: json['currentPlayerId'] as String?,
      turnDeadlineMs:
          json['turnDeadlineMs'] == null ? null : _int(json['turnDeadlineMs']),
      contract: json['contract'] == null
          ? null
          : ContractView.fromJson(_object(json['contract'])),
      lastTrick: lastTrick == null ? null : TrickView.fromJson(lastTrick),
      lastHand: json['lastHand'] == null
          ? null
          : HandResultView.fromJson(_object(json['lastHand'])),
      winnerTeam: json['winnerTeam'] as int?,
      legalBids: self['legalBids'] == null
          ? null
          : LegalBidsView.fromJson(_object(self['legalBids'])),
      canClaim: self['canClaim'] == true,
      bidPause: json['bidPause'] == true,
      misdeal: json['misdeal'] == null
          ? null
          : MisdealView.fromJson(_object(json['misdeal'])),
      claim: json['claim'] == null
          ? null
          : ClaimView.fromJson(_object(json['claim'])),
      ownerId: json['ownerId'] as String?,
      offlinePlayerIds: json['offlinePlayerIds'] == null
          ? const []
          : (json['offlinePlayerIds']! as List).cast<String>(),
    );
  }
}

Map<String, Object?> _object(Object? value) {
  if (value is! Map) {
    throw const FormatException('Snapshot object is malformed');
  }
  return value.map((key, item) => MapEntry(key.toString(), item));
}

List<T> _list<T>(Object? value, T Function(Map<String, Object?>) decode) {
  if (value is! List) {
    throw const FormatException('Snapshot list is malformed');
  }
  return value.map((item) => decode(_object(item))).toList(growable: false);
}

List<int> _pair(Object? value) => _ints(value, 2);

List<int> _ints(Object? value, int length) {
  if (value is! List ||
      value.length != length ||
      value.any((each) => each is! int)) {
    throw const FormatException('Snapshot values are malformed');
  }
  return value.cast<int>();
}

String _string(Object? value) {
  if (value is! String) {
    throw const FormatException('Snapshot string is malformed');
  }
  return value;
}

int _int(Object? value) {
  if (value is! int) {
    throw const FormatException('Snapshot number is malformed');
  }
  return value;
}

bool _bool(Object? value) {
  if (value is! bool) {
    throw const FormatException('Snapshot flag is malformed');
  }
  return value;
}

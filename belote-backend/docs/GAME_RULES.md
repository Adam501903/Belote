# Belote contrée rules

- **Slug and name:** `belote`, Belote.
- **Variant:** contrée (coinched belote) with obligatory overtrumping and the imposed undercut, scored by the bid. The text is original; no rulebook is quoted.
- **Players:** exactly 4, in two teams. Seats follow the roster: the 1st and 3rd players are partners against the 2nd and 4th. In a development lobby players choose their seats before the start, and can ask each other to swap. Play goes anticlockwise.
- **Cards:** 32 (7 to ace). Trumps rank J, 9, A, 10, K, Q, 8, 7 and count 20, 14, 11, 10, 4, 3, 0, 0. Other suits rank A, 10, K, Q, J, 9, 8, 7 and count 11, 10, 4, 3, 2, 0, 0, 0. The last trick is worth 10, so a hand holds 162 points.
- **Deal:** a fresh shuffle every hand, dealt 3-2-3. On ElBat7a everyone rolls a die and the highest deals first, ties rolling again; in the development app the last player deals first. Then the deal moves to the next player.

- **Misdeal:** if anyone is dealt seven or eight cards of one suit, the hand is cancelled before the bidding. The cards are shown to everyone, nobody scores, and the next player deals.

## Bidding

- The player after the dealer speaks first. A bid is an amount and a trump suit: 90 to 180 in tens, then **capot** (all eight tricks, sent as 500). Each bid must be higher than the last one. Only a player holding king and queen of the suit they bid may say 170 or 180, as a hand has 162 points without the belote.
- **Contre:** either opponent may contre the current bid at any moment until a higher one is made, whoever's turn it is. A player who passes on a bid can no longer contre it, but may contre a later one; their partner still can until they pass too. Every bid is followed by a pause of 2.5 seconds, in which the next player waits, so there is always time for it. A contre closes the bidding. The two takers may then each answer **surcontre** or pass.
- The bidding ends after three passes, two passes after a contre, or a surcontre. If all four pass, the next dealer deals again.
- There is no "no trumps" or "all trumps" bid.

## Play

The player after the dealer leads. In order:

1. Follow suit if you can. If trumps were led, you must play higher than the best trump on the table if you can.
2. If you cannot follow and your partner is winning the trick, play anything.
3. If an opponent is winning, you must trump, over any trump already played if you can.
4. **Imposed undercut:** if you cannot go over it, you must still play a lower trump. You may not discard.
5. With no trumps either, play anything.

**Belote:** a player dealt both king and queen of trumps scores 20 for their team. It is announced automatically: "belote" when the first of the two is played and "rebelote" when the second is. Until then, nobody is told who holds it.

A player's last card is played by the server after a moment, as there is nothing to choose.

## Ending a lost hand early

As soon as a trick makes the bid impossible, the hand is over and the defenders score as for any failed bid, with the contre and the belote. The cards left are not played.

- **Capot:** the defenders took a trick.
- **Any other bid:** the defenders' rounded points are more than 160 minus the bid, or more than 180 minus the bid if the takers hold the belote. At exactly that number the takers still have their bid, so play goes on.
- The last trick's 10 does not count before it is won, and the 250 for all eight tricks is only for hands played to the end.

## Claiming the rest

A player about to lead, with at least two cards, may put them all down at once and claim every remaining trick.

- The server searches every legal way the hand could go with the cards everyone really holds (`src/domain/claim.ts`). The claim is **good** if the opponents have no way to take a single trick.
- The claimer is given the best order for their cards. Their partner does not help: they take a trick from the claimer only when the rules leave them no other card, and then play on as well as possible.
- **Good:** the claimer wins the rest, with the last trick's 10, and the hand is scored as usual.
- **Wrong:** the opponents score the maximum, whoever bid: 160, or 500 if the contract was capot, times the contre, plus 20 with the belote. The claimer's team scores 0. Everyone is shown one way to beat it.
- Bots never claim.

## Scoring

| Result | Score |
|---|---|
| Takers reach their bid | Defenders get their card points, rounded; takers get 160 minus that |
| Takers fall short | Defenders get 160, takers nothing |
| Capot bid and made | Takers get 500 |
| Capot bid and failed | Defenders get 500, at their first trick |
| All eight tricks without bidding capot (not contred) | 250 instead of the bid (takers) or the 160 (defenders) |
| Belote, contract made (not contred) | 20 to the team that holds it, even the defenders |
| Belote, contract failed | 20 to the defenders, whoever holds it |

- **Counting:** only the defenders' cards are counted, with the last trick's 10 if they won it, and rounded to the ten below, or up from 8: 60 to 67 count as 60, 68 and 69 as 70. The takers have the rest of 160. A made contract without contre is therefore always worth 160 in all, or 180 with the belote.
- The same count, plus their own belote's 20, decides whether the takers reach their bid. With 65 for the defenders, the takers have 100. Capot needs all eight tricks, whatever the points.
- **Contre is all or nothing:** whoever wins the hand scores 320, or 340 with the belote, whichever team held it; surcontred, 640 or 660. The others score 0. All eight tricks without bidding capot change nothing here; a capot that was bid is 500 doubled or quadrupled.

The first team to reach the target (**1000 or 2000**, chosen when the game is created) wins. If both reach it in the same hand, the higher score wins, and on a tie the takers do.

## Time, absence and leaving

- **Turn limit:** 30 s by default (ElBat7a sets `turnTimeoutSeconds`, 10 to 300, per match), for bidding, playing, and pressing Continue between hands. A new game's first turn gets 30 s more to load the table. One person playing with bots in a development game has no limit; platform matches always keep it, so an abandoned one still ends.
- **Away:** when the time runs out the player is marked away and keeps their seat. A bot takes over about a second into each of their turns, until they press Resume. Away players don't hold up the next hand, and if everyone is away the bots finish the game.
- **Disconnecting** changes nothing by itself; the turn limit applies.
- **Leaving:** a bot takes the seat for the rest of the game, and the leaver cannot come back to it. In a platform match the leaver is recorded as a loser whoever wins; their partner keeps the team's real result. Leaving a lobby also puts a bot in the seat until someone joins.
- **Bots:** the owner of a development lobby can fill the empty seats with bots; a person who joins later takes a bot's seat. The same bot plays for anyone away. It is given only what that seat could know: its own cards, the bids and the cards already played (`src/domain/bot.ts`). There is one level of difficulty.
- **Spectators:** not supported.

## Worked examples

1. **Made:** North bids 100 hearts; North and South hold the belote. The others collect 68, so 70; that leaves 90, plus 20: North and South score 110, the others 70.
2. **Failed with belote:** East bids 120 spades and the team counts 110 including its own belote. The other team scores 180.
3. **Belote against:** North bids 100 hearts, and East, who held the belote, collects 45 with West: 40, plus 20, so 60. North's team scores 120.
4. **Contre:** North's 90 clubs is contred and made: 320 to North's team, 0 to the others. Had it failed: 320 to the defenders, or 340 with the belote.
5. **Undercut:** spades are led, the next player trumps with the 10, and that is winning. You have no spades and hold only the 7 and 8 of trumps: you must play one of them, not a discard.
6. **Partner winning:** same trick, but the 10 of trumps is your partner's. You may discard.

Tests for each rule are in `test/belote.spec.ts`, including 60 random full games that check card and point conservation.

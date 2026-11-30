import assert from 'node:assert/strict';
import {
  YansanCard,
  parseYansanCombo,
  canBeatYansanCombo,
  getYansanSmartAIPlay,
  isYansanComboDeductivelyUnbeatable,
  findYansanWinningSequence,
  shouldYansanAIQiangGong,
  calculateYansanSettlement,
  calculateYansanSurrenderSettlement,
} from '../src/engine/yansanRules.ts';
import { getSceneRequiredCoins } from '../src/games/index.ts';
import {
  SSSCard,
  detectAutoSpecialHand,
  detectArrangedSpecialHand,
  detectSpecialHand,
  isFoulHand,
  compareTwoPlayers,
  autoArrangeThirteen,
  evaluate3CardTier,
  evaluate5CardTier,
} from '../src/engine/shisanshuiRules.ts';
import {
  MahjongTile,
  checkMahjongWin,
  computeMahjongSettlement,
} from '../src/engine/mahjongRules.ts';
import { calculateMahjongSettlement } from '../src/games/mahjong/settlement.ts';
import {
  SEATS_4,
  SEATS_8,
  calculateNext0600Countdown,
  getToday0600CycleInfo,
  setActiveBookingScope,
  getCurrentCarriage,
  submitCurrentTableHand,
  pickNextRandomTable,
  advanceToNextCarriage,
  checkAndAutoSettle0600,
  getBookingSettlementHistory,
  toSSSCard,
  doBookingCardsMatchDealt,
  MAX_BOOKING_CARRIAGES,
} from '../src/engine/shisanshuiBookingTrain.ts';
import {
  sortMahjongHand,
  isYiWuJiuMaTile,
  calculateMahjongShanten,
  shouldSmartPengHand,
  shouldSmartKongHand,
  findSmartSelfKong,
  findSmartBestDiscardIdx,
  normalizeServerMelds,
  createMahjongTilePool,
  checkMahjongWinLocal,
  scoreMahjongHand,
} from '../src/games/mahjong/aiWinEngine.ts';
import {
  reconcileMySeatDiscardEcho,
  shouldAutoPassServerClaimWindow,
  isMyHandCountDesynced,
  didMahjongWinSettle,
} from '../src/games/mahjong/mahjongStateGuard.ts';

function yCard(rank: number, suit: '♠' | '♥' | '♣' | '♦'): YansanCard {
  const suitVal = suit === '♠' ? 4 : suit === '♥' ? 3 : suit === '♣' ? 2 : 1;
  const label = rank === 15 ? '2' : rank === 14 ? 'A' : rank === 13 ? 'K' : rank === 12 ? 'Q' : rank === 11 ? 'J' : String(rank);
  return {
    id: `${label}-${suit}`,
    rank,
    suitVal,
    label,
    suit,
    isRed: suit === '♥' || suit === '♦',
  };
}

function sCard(rank: number, suit: '♠' | '♥' | '♣' | '♦', tag = ''): SSSCard {
  const suitVal = suit === '♠' ? 4 : suit === '♥' ? 3 : suit === '♣' ? 2 : 1;
  const label = rank === 14 ? 'A' : rank === 13 ? 'K' : rank === 12 ? 'Q' : rank === 11 ? 'J' : String(rank);
  return {
    id: `${label}-${suit}${tag}`,
    rank,
    suitVal,
    suit,
    label,
    isRed: suit === '♥' || suit === '♦',
  };
}

function mjTile(type: 'wan' | 'tiao' | 'tong' | 'zi', value: number, idSuffix: string): MahjongTile {
  const cn = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const unit = type === 'wan' ? '万' : type === 'tiao' ? '条' : type === 'tong' ? '筒' : '';
  const text = type === 'zi' ? (value === 5 ? '红中' : '东风') : `${cn[value]}${unit}`;
  return {
    id: `${type}-${value}-${idSuffix}`,
    type,
    value,
    text,
    isRedDragon: type === 'zi' && value === 5,
  };
}

function runYansanTests() {
  // 1. Canonical ID & rank weight ordering (3 > 2 > A > ... > 4)
  const single3S = parseYansanCombo([yCard(3, '♠')]);
  const single2S = parseYansanCombo([yCard(15, '♠')]);
  assert(single3S && single2S);
  assert.equal(canBeatYansanCombo(single3S, single2S), true, '♠3 must beat ♠2');
  assert.equal(canBeatYansanCombo(single2S, single3S), false, '♠2 must not beat ♠3');

  // 2. First turn must play ♦4 via SmartAI lead solver (exercises canonical availablePool IDs)
  const firstTurnHand: YansanCard[] = [
    yCard(4, '♦'),
    yCard(5, '♣'),
    yCard(6, '♥'),
    yCard(7, '♠'),
    yCard(8, '♦'),
    yCard(3, '♠'),
  ];
  const aiPlay = getYansanSmartAIPlay(firstTurnHand, null, {
    seat: 0,
    isFirstTurn: true,
    handsCount: [6, 13, 13, 13],
  });
  assert(aiPlay.cards.some((c) => c.id === '4-♦'), 'First turn lead must include ♦4');

  // 3. Deductive unbeatable check (3-arg signature: combo, availablePool, maxOpponentHandSize)
  const combo3S = parseYansanCombo([yCard(3, '♠')])!;
  assert.equal(
    isYansanComboDeductivelyUnbeatable(combo3S, [yCard(4, '♣'), yCard(15, '♠')], 5),
    true,
    '♠3 single must be deductively unbeatable even against ♠2 in pool'
  );

  const combo3H = parseYansanCombo([yCard(3, '♥')])!;
  assert.equal(
    isYansanComboDeductivelyUnbeatable(combo3H, [yCard(3, '♠'), yCard(15, '♠')], 5),
    false,
    '♥3 single is not unbeatable while ♠3 remains in availablePool'
  );
  assert.equal(
    isYansanComboDeductivelyUnbeatable(combo3H, [yCard(15, '♠'), yCard(14, '♠')], 5),
    true,
    '♥3 single must be unbeatable once ♠3 is excluded from availablePool (played or held by practice player)'
  );

  const pair3SpadeDiamond = parseYansanCombo([yCard(3, '♠'), yCard(3, '♦')])!;
  assert.equal(
    isYansanComboDeductivelyUnbeatable(pair3SpadeDiamond, [yCard(3, '♥'), yCard(3, '♣'), yCard(15, '♠')], 5),
    true,
    '对3 (♠3+♦3) must be deductively unbeatable against remaining ♥3+♣3'
  );

  const pair3HeartClub = parseYansanCombo([yCard(3, '♥'), yCard(3, '♣')])!;
  assert.equal(
    isYansanComboDeductivelyUnbeatable(pair3HeartClub, [yCard(3, '♠'), yCard(3, '♦')], 5),
    false,
    '对3 (♥3+♣3) cannot be marked unbeatable while ♠3+♦3 remain in pool'
  );
  assert.equal(
    isYansanComboDeductivelyUnbeatable(pair3HeartClub, [yCard(3, '♦'), yCard(15, '♠'), yCard(15, '♥')], 5),
    true,
    '对3 (♥3+♣3) must be unbeatable once ♠3 is excluded (only ♦3 remains of 3s)'
  );

  const triplet3 = parseYansanCombo([yCard(3, '♠'), yCard(3, '♥'), yCard(3, '♣')])!;
  assert.equal(
    isYansanComboDeductivelyUnbeatable(triplet3, [yCard(3, '♦'), yCard(15, '♠'), yCard(15, '♥'), yCard(15, '♣')], 5),
    true,
    '三条3 must be deductively unbeatable'
  );

  const triplet2 = parseYansanCombo([yCard(15, '♠'), yCard(15, '♥'), yCard(15, '♣')])!;
  assert.equal(
    isYansanComboDeductivelyUnbeatable(triplet2, [yCard(3, '♠'), yCard(3, '♥'), yCard(14, '♠'), yCard(14, '♥'), yCard(14, '♣')], 5),
    true,
    '三条2 must be unbeatable when fewer than 3 threes remain in pool'
  );

  const fourTwo = parseYansanCombo([yCard(15, '♠'), yCard(15, '♥'), yCard(15, '♣'), yCard(15, '♦'), yCard(4, '♣')])!;
  assert.equal(
    isYansanComboDeductivelyUnbeatable(fourTwo, [yCard(3, '♠'), yCard(4, '♠'), yCard(5, '♠'), yCard(6, '♠'), yCard(7, '♠')], 5),
    false,
    '四带一2 is beatable if a straight flush can exist in pool with maxOpponentHandSize >= 5'
  );
  assert.equal(
    isYansanComboDeductivelyUnbeatable(fourTwo, [yCard(3, '♠'), yCard(4, '♠'), yCard(5, '♠'), yCard(6, '♠'), yCard(7, '♠')], 4),
    true,
    '四带一2 must be unbeatable when maxOpponentHandSize < 5'
  );
  assert.equal(
    isYansanComboDeductivelyUnbeatable(fourTwo, [yCard(3, '♠'), yCard(3, '♥'), yCard(3, '♣'), yCard(14, '♠'), yCard(13, '♥')], 5),
    true,
    '四带一2 must be unbeatable when no higher four-of-a-kind or straight flush exists in pool'
  );

  const royalSpadeSF = parseYansanCombo([yCard(3, '♠'), yCard(4, '♠'), yCard(5, '♠'), yCard(6, '♠'), yCard(7, '♠')])!;
  assert.equal(
    isYansanComboDeductivelyUnbeatable(royalSpadeSF, [yCard(3, '♥'), yCard(4, '♥'), yCard(5, '♥'), yCard(6, '♥'), yCard(7, '♥')], 13),
    true,
    '♠3-4-5-6-7 同花顺 must be deductively unbeatable'
  );

  // 4. SmartAI must NEVER answer a single/pair/triplet with a 5-card combo during emergency follow
  const handWith5CardOnly = [
    yCard(4, '♠'), yCard(5, '♠'), yCard(6, '♠'), yCard(7, '♠'), yCard(8, '♠'),
  ];
  const emergencyFollowSingle = getYansanSmartAIPlay(handWith5CardOnly, single3S, {
    seat: 1,
    handsCount: [1, 5, 8, 8],
  });
  assert.equal(emergencyFollowSingle.cards, null, 'AI must pass rather than answer a single with a 5-card combo');

  const highPairA = parseYansanCombo([yCard(14, '♠'), yCard(14, '♥')])!;
  const emergencyFollowPair = getYansanSmartAIPlay(handWith5CardOnly, highPairA, {
    seat: 1,
    handsCount: [1, 5, 8, 8],
  });
  assert.equal(emergencyFollowPair.cards, null, 'AI must pass rather than answer a pair with a 5-card combo');

  // 5. Smart AI control preservation: never waste ♥3/♣3/♦3 or 对3 on tiny 5/对4 midgame
  const handWithHeart3And9 = [
    yCard(3, '♥'), yCard(9, '♠'), yCard(4, '♣'), yCard(4, '♦'), yCard(7, '♠'), yCard(7, '♥'),
  ];
  const single5S = parseYansanCombo([yCard(5, '♠')])!;
  single5S.seat = 0;
  const follow5 = getYansanSmartAIPlay(handWithHeart3And9, single5S, {
    seat: 1,
    handsCount: [6, 6, 8, 8],
  });
  assert(follow5.cards && follow5.cards[0].rank === 9, 'AI must play 9♠ instead of wasting ♥3 on a 5♠');

  const handWithHeart3AndStraight = [
    yCard(3, '♥'), yCard(4, '♣'), yCard(5, '♠'), yCard(6, '♥'), yCard(7, '♦'), yCard(8, '♠'),
  ];
  const holdHeart3 = getYansanSmartAIPlay(handWithHeart3AndStraight, single5S, {
    seat: 1,
    handsCount: [6, 6, 8, 8],
  });
  assert.equal(holdHeart3.cards, null, 'AI must pass rather than waste ♥3 or break 4-8 straight on a tiny 5');

  const pair4Target = parseYansanCombo([yCard(4, '♠'), yCard(4, '♥')])!;
  pair4Target.seat = 0;
  const handWithPair3AndPair8 = [
    yCard(3, '♥'), yCard(3, '♦'), yCard(8, '♠'), yCard(8, '♥'), yCard(10, '♣'), yCard(11, '♦'),
  ];
  const followPair4 = getYansanSmartAIPlay(handWithPair3AndPair8, pair4Target, {
    seat: 1,
    handsCount: [6, 6, 8, 8],
  });
  assert(followPair4.cards && followPair4.cards[0].rank === 8, 'AI must play 对8 instead of wasting 对3 on 对4');

  // 6. Smart AI midgame free lead: never dump 同花顺 / 四带一 ahead of weaker 顺子
  const handStraightAndSF = [
    yCard(4, '♠'), yCard(5, '♠'), yCard(6, '♠'), yCard(7, '♠'), yCard(8, '♠'),
    yCard(4, '♥'), yCard(5, '♣'), yCard(6, '♦'), yCard(7, '♥'), yCard(8, '♣'),
    yCard(9, '♦'), yCard(10, '♣'),
  ];
  const freeLeadRes = getYansanSmartAIPlay(handStraightAndSF, null, {
    seat: 1,
    handsCount: [10, 12, 10, 10],
  });
  const freeLeadCombo = parseYansanCombo(freeLeadRes.cards || []);
  assert(
    freeLeadCombo && freeLeadCombo.type === '5_card' && freeLeadCombo.comboTier === 1,
    'Midgame free lead must shed ordinary 顺子 before 同花顺'
  );

  // 7. Smart AI must block 1-card unknown seat (never feed small single on lead or follow!)
  const handBlockingBaodan = [yCard(4, '♣'), yCard(9, '♠'), yCard(9, '♥'), yCard(11, '♦')];
  const blockUnknown1Card = getYansanSmartAIPlay(handBlockingBaodan, null, {
    seat: 2,
    handsCount: [8, 1, 4, 8], // seat 1 (unknown) only has 1 card left!
  });
  assert(
    blockUnknown1Card.cards && blockUnknown1Card.cards.length === 2 && blockUnknown1Card.cards[0].rank === 9,
    'AI must lead pair/combo rather than feeding a 1-card unknown player'
  );

  const followBlockHand = [yCard(6, '♣'), yCard(13, '♠'), yCard(15, '♦')];
  const enemySingle5 = parseYansanCombo([yCard(5, '♠')])!;
  enemySingle5.seat = 3;
  const followBlockRes = getYansanSmartAIPlay(followBlockHand, enemySingle5, {
    seat: 2,
    handsCount: [8, 1, 3, 8],
    downstreamSeat: 1,
    lastTargetSeat: 3,
  });
  assert(
    followBlockRes.cards && followBlockRes.cards.length === 1 && followBlockRes.cards[0].rank === 15,
    'AI must cover with top single (2♦) rather than feeding 6♣ when downstream non-ally has 1 card'
  );

  // Even if ally plays a weak 5♠ while downstream enemy has 1 card, AI must block rather than yield!
  const allyWeak5 = parseYansanCombo([yCard(5, '♠')])!;
  allyWeak5.seat = 0;
  const blockOverWeakAllyRes = getYansanSmartAIPlay(followBlockHand, allyWeak5, {
    seat: 2,
    handsCount: [8, 1, 3, 8],
    downstreamSeat: 1,
    lastTargetSeat: 0,
    seatPlayedCards: [[yCard(3, '♠')], [], [yCard(14, '♠')], []],
  });
  assert(
    blockOverWeakAllyRes.cards && blockOverWeakAllyRes.cards.length === 1 && blockOverWeakAllyRes.cards[0].rank === 15,
    'AI must block downstream 1-card enemy with top single even if ally played a weak 5♠'
  );

  // 8. Smart AI in 1v3 QiangGong must never block ally when downstream is also ally
  const qgAllySingle6 = parseYansanCombo([yCard(6, '♣')])!;
  qgAllySingle6.seat = 0;
  const aiDefenseHand = [yCard(10, '♠'), yCard(11, '♥'), yCard(4, '♦'), yCard(5, '♦'), yCard(7, '♣'), yCard(9, '♣')];
  const yieldInQG = getYansanSmartAIPlay(aiDefenseHand, qgAllySingle6, {
    seat: 2, // seat 2 -> downstream is seat 1 (ally!) while seat 3 is QiangGong solo enemy
    handsCount: [6, 6, 6, 6],
    isQiangGong: true,
    qiangGongSeat: 3,
  });
  assert.equal(yieldInQG.cards, null, 'AI must yield to ally when downstream is also an ally in 1v3');

  // 9. N-step forced win sequence & follow snatching forced win
  const threeStepHand = [
    yCard(3, '♠'),
    yCard(15, '♠'), yCard(15, '♥'),
    yCard(4, '♣'), yCard(5, '♦'), yCard(6, '♥'), yCard(7, '♠'), yCard(8, '♣'),
  ];
  const threeStepWin = findYansanWinningSequence(
    threeStepHand,
    [yCard(14, '♠'), yCard(13, '♣'), yCard(9, '♦'), yCard(10, '♥'), yCard(11, '♠')], // no 3s left in pool
    5
  );
  assert(threeStepWin && threeStepWin.length > 0, 'N-step solver must recognize ♠3 -> 对2 -> 顺子 forced win');

  const singleKS = parseYansanCombo([yCard(13, '♠')])!;
  singleKS.seat = 1;
  // Case A: All other 3s are played, so ♥2 itself is deductively unbeatable and keeps ♠3+♠2+4-8 forced win
  const followForcedWin2 = getYansanSmartAIPlay(threeStepHand, singleKS, {
    seat: 2,
    handsCount: [5, 5, 8, 5],
    seatPlayedCards: [[yCard(3, '♥'), yCard(3, '♣'), yCard(3, '♦')], [], [], []],
  });
  assert(
    followForcedWin2.cards && followForcedWin2.cards.length === 1 && followForcedWin2.cards[0].rank === 15 && followForcedWin2.tacticalIntent === 'win_clear',
    'AI should snatch forced-win lead with unbeatable ♥2 when all 3s are accounted for'
  );

  // Case B: ♦3 is still in opponent hands, so 2s are beatable; AI must snatch lead with ♠3 so 对2+顺子 wins guaranteed
  const followForcedWin3 = getYansanSmartAIPlay(threeStepHand, singleKS, {
    seat: 2,
    handsCount: [5, 5, 8, 5],
    seatPlayedCards: [[yCard(3, '♥'), yCard(3, '♣')], [], [], []],
  });
  assert(
    followForcedWin3.cards && followForcedWin3.cards.length === 1 && followForcedWin3.cards[0].rank === 3 && followForcedWin3.tacticalIntent === 'win_clear',
    'AI must snatch lead with ♠3 when ♦3 is still out and remaining hand (对2+顺子) forms a 100% forced win'
  );

  // 10. Smart QiangGong evaluation rejects weak scattered hands and accepts monster hands
  const weakQGHand = [
    yCard(3, '♠'), yCard(14, '♠'), yCard(13, '♦'), yCard(13, '♣'),
    yCard(4, '♣'), yCard(4, '♥'), yCard(6, '♦'), yCard(7, '♠'), yCard(9, '♥'),
    yCard(9, '♣'), yCard(10, '♦'), yCard(11, '♣'), yCard(12, '♥'),
  ];
  assert.equal(shouldYansanAIQiangGong(weakQGHand), false, 'Weak scattered hand with ♠3+♠A must not QiangGong');

  const monsterQGHand = [
    yCard(3, '♠'), yCard(14, '♠'), yCard(15, '♠'), yCard(15, '♥'),
    yCard(12, '♠'), yCard(12, '♥'), yCard(12, '♣'), yCard(12, '♦'),
    yCard(4, '♣'), yCard(5, '♦'), yCard(6, '♥'), yCard(7, '♠'), yCard(8, '♣'),
  ];
  assert.equal(shouldYansanAIQiangGong(monsterQGHand), true, 'Monster low-turn hand with ♠3+♠A+对2+四带一+顺子 should QiangGong');

  // 11. 2v2 vs 1v3 settlements zero-sum check
  const s2v2 = calculateYansanSettlement('5-10', 0, false, null, 0, 2, [0, 2]);
  assert.equal(s2v2.seatScores.reduce((a, b) => a + b, 0), 0, '2v2 settlement must sum to 0');
  assert.equal(s2v2.seatScores[0], 10);
  assert.equal(s2v2.seatScores[1], -10);

  const s1v3 = calculateYansanSettlement('5-10', 1, false, null, 1, 1, [0, 1]);
  assert.equal(s1v3.seatScores.reduce((a, b) => a + b, 0), 0, '1v3 settlement must sum to 0');

  // 12. 2v2 Tie (allies finish 1st and 4th) & straight with rank 3
  const straightWith3 = parseYansanCombo([
    yCard(3, '♠'), yCard(4, '♥'), yCard(5, '♣'), yCard(6, '♦'), yCard(7, '♠'),
  ]);
  assert(straightWith3 && straightWith3.type === '5_card', '3-4-5-6-7 must parse as a valid 5-card straight');
  const tie2v2 = calculateYansanSettlement('yansan-10-20', 0, false, null, 0, 2, [0, 1, 3, 2]);
  assert.deepEqual(tie2v2.seatScores, [0, 0, 0, 0], '2v2 1st+4th vs 2nd+3rd must be 0-score tie');
  assert.equal(tie2v2.winnerSeat, -1, '2v2 tie must report winnerSeat = -1');
  const singleWin2v2 = calculateYansanSettlement('yansan-10-20', 0, false, null, 0, 2, [0, 1, 2, 3]);
  assert.deepEqual(singleWin2v2.seatScores, [10, -10, 10, -10], '2v2 1st+3rd must win lowStake (10)');

  // 13. Straight suit tie-break & ordering: 3♣-4-5-6-7 beats 3♦-4-5-6-7, and 3♦-4-5-6-7 beats 9-10-J-Q-K
  const straight3D = parseYansanCombo([yCard(3, '♦'), yCard(4, '♣'), yCard(5, '♥'), yCard(6, '♠'), yCard(7, '♦')])!;
  const straight3C = parseYansanCombo([yCard(3, '♣'), yCard(4, '♦'), yCard(5, '♣'), yCard(6, '♥'), yCard(7, '♣')])!;
  const straight9K = parseYansanCombo([yCard(9, '♠'), yCard(10, '♠'), yCard(11, '♥'), yCard(12, '♣'), yCard(13, '♦')])!;
  assert.equal(canBeatYansanCombo(straight3C, straight3D), true, '3♣ straight must beat 3♦ straight');
  assert.equal(canBeatYansanCombo(straight3D, straight3C), false, '3♦ straight must not beat 3♣ straight');
  assert.equal(canBeatYansanCombo(straight3D, straight9K), true, '3-4-5-6-7 straight must beat 9-10-J-Q-K straight');
}

function runShisanshuiTests() {
  // 1. Auto special hands detection: 一条清龙(52), 一条龙(26), 六对半/五对三条(6)
  const supremeDragon = Array.from({ length: 13 }, (_, i) => sCard(i + 2, '♠'));
  const supRes = detectAutoSpecialHand(supremeDragon);
  assert.equal(supRes?.name, '一条清龙');
  assert.equal(supRes?.bonusWater, 52);

  const mixedDragon = Array.from({ length: 13 }, (_, i) => sCard(i + 2, i % 2 === 0 ? '♠' : '♥'));
  const drgRes = detectAutoSpecialHand(mixedDragon);
  assert.equal(drgRes?.name, '一条龙');
  assert.equal(drgRes?.bonusWater, 26);

  const sixAndHalfPairs: SSSCard[] = [
    sCard(2, '♠'), sCard(2, '♥'),
    sCard(4, '♠'), sCard(4, '♥'),
    sCard(6, '♠'), sCard(6, '♥'),
    sCard(8, '♠'), sCard(8, '♥'),
    sCard(10, '♠'), sCard(10, '♥'),
    sCard(12, '♠'), sCard(12, '♥'),
    sCard(14, '♣'),
  ];
  const sixRes = detectAutoSpecialHand(sixAndHalfPairs);
  assert.equal(sixRes?.name, '六对半');
  assert.equal(sixRes?.bonusWater, 6);

  // 六对半带四条、五对三条（含带四条）统一为 6 分
  const sixPairsWithQuad: SSSCard[] = [
    sCard(14, '♠'), sCard(14, '♥'), sCard(14, '♣'), sCard(14, '♦'),
    sCard(12, '♠'), sCard(12, '♥'),
    sCard(10, '♣'), sCard(10, '♦'),
    sCard(8, '♠'), sCard(8, '♥'),
    sCard(5, '♣'), sCard(5, '♦'),
    sCard(3, '♠'),
  ];
  const sixQuadRes = detectSpecialHand(sixPairsWithQuad);
  assert.equal(sixQuadRes?.type, 'six_and_half_pairs');
  assert.equal(sixQuadRes?.bonusWater, 6);

  const fivePairsOneTrip: SSSCard[] = [
    sCard(11, '♠'), sCard(11, '♥'), sCard(11, '♣'),
    sCard(9, '♠'), sCard(9, '♥'),
    sCard(7, '♠'), sCard(7, '♥'),
    sCard(5, '♣'), sCard(5, '♦'),
    sCard(4, '♠'), sCard(4, '♥'),
    sCard(3, '♣'), sCard(3, '♦'),
  ];
  const fpRes = detectSpecialHand(fivePairsOneTrip);
  assert.equal(fpRes?.type, 'five_pairs_one_triplet');
  assert.equal(fpRes?.bonusWater, 6);

  // 2. Foul hand detection (head stronger than mid)
  const head = [sCard(14, '♠'), sCard(14, '♥'), sCard(14, '♣')];
  const mid = [sCard(3, '♠'), sCard(5, '♥'), sCard(7, '♣'), sCard(9, '♦'), sCard(11, '♠')];
  const tail = [sCard(13, '♠'), sCard(13, '♥'), sCard(13, '♣'), sCard(13, '♦'), sCard(2, '♠')];
  assert.equal(isFoulHand(head, mid, tail), true, 'Triplet A head beating high-card mid must be foul');

  // 3. Valid hand vs weaker hand (shotgun check)
  const strong = {
    head: [sCard(14, '♠'), sCard(14, '♥'), sCard(9, '♣')],
    mid: [sCard(8, '♠'), sCard(8, '♥'), sCard(8, '♣'), sCard(4, '♦'), sCard(2, '♠')],
    tail: [sCard(13, '♠'), sCard(13, '♥'), sCard(13, '♣'), sCard(13, '♦'), sCard(5, '♠')],
  };
  const weak = {
    head: [sCard(3, '♠'), sCard(5, '♥'), sCard(7, '♣')],
    mid: [sCard(4, '♠'), sCard(6, '♥'), sCard(9, '♣'), sCard(10, '♦'), sCard(12, '♠')],
    tail: [sCard(7, '♠'), sCard(7, '♥'), sCard(11, '♣'), sCard(12, '♦'), sCard(14, '♦')],
  };
  assert.equal(isFoulHand(strong.head, strong.mid, strong.tail), false);
  assert.equal(isFoulHand(weak.head, weak.mid, weak.tail), false);
  const cmp = compareTwoPlayers(strong, weak, 1, '测试牌友');
  assert.equal(cmp.isShot, true, 'Winning all 3 tiers must trigger shotgun');
  assert(cmp.finalWater > 0, 'Stronger valid hand must yield positive water');

  // 4. Booking countdown & cycle helper with calibrated dates
  const before0600 = new Date(2026, 4, 10, 5, 30, 0);
  const cdBefore = calculateNext0600Countdown(before0600);
  assert.equal(cdBefore.hours, 0);
  assert.equal(cdBefore.minutes, 30);
  const cycleBefore = getToday0600CycleInfo(before0600);
  assert.equal(cycleBefore.latestCycleKey, '2026-05-09_0600');

  const after0600 = new Date(2026, 4, 10, 8, 0, 0);
  const cycleAfter = getToday0600CycleInfo(after0600);
  assert.equal(cycleAfter.latestCycleKey, '2026-05-10_0600');

  // 5. Removed special hands (十二皇族、三铁支、三同花顺独立加分) must NOT auto-trigger
  const twelveRoyals = [
    sCard(11, '♠'), sCard(12, '♠'), sCard(13, '♠'), sCard(14, '♠'),
    sCard(11, '♥'), sCard(12, '♥'), sCard(13, '♥'), sCard(14, '♥'),
    sCard(11, '♣'), sCard(12, '♣'), sCard(13, '♣'), sCard(14, '♣'),
    sCard(2, '♦'),
  ];
  assert.equal(detectAutoSpecialHand(twelveRoyals), null, '12 royals must no longer be detected');

  const threeQuads = [
    sCard(14, '♠'), sCard(14, '♥'), sCard(14, '♣'), sCard(14, '♦'),
    sCard(10, '♠'), sCard(10, '♥'), sCard(10, '♣'), sCard(10, '♦'),
    sCard(6, '♠'), sCard(6, '♥'), sCard(6, '♣'), sCard(6, '♦'),
    sCard(3, '♠'),
  ];
  assert.equal(detectAutoSpecialHand(threeQuads), null, 'three_quads must no longer be detected');

  // 三同花、三顺子（含同花顺）在未摆出时不触发自动免摆；只有按头3/中5/尾5摆出后才触发 6 分免摆
  const threeSF = [
    sCard(2, '♠'), sCard(3, '♠'), sCard(4, '♠'),
    sCard(2, '♥'), sCard(3, '♥'), sCard(4, '♥'), sCard(5, '♥'), sCard(6, '♥'),
    sCard(10, '♣'), sCard(11, '♣'), sCard(12, '♣'), sCard(13, '♣'), sCard(14, '♣'),
  ];
  assert.equal(detectAutoSpecialHand(threeSF), null, 'Unarranged 3-flush/3-straight hand must NOT auto-detect special');
  const arrThreeSF = detectArrangedSpecialHand(threeSF.slice(0, 3), threeSF.slice(3, 8), threeSF.slice(8, 13));
  assert.equal(arrThreeSF?.type, 'three_flushes', 'Arranged 3 flushes (with SF) must trigger three_flushes');
  assert.equal(arrThreeSF?.bonusWater, 6, 'Arranged three_flushes must be +6');

  const threeStraightsCards = {
    head: [sCard(2, '♠'), sCard(3, '♥'), sCard(4, '♣')],
    mid: [sCard(4, '♠'), sCard(5, '♠'), sCard(6, '♠'), sCard(7, '♠'), sCard(8, '♠')],
    tail: [sCard(9, '♥'), sCard(10, '♣'), sCard(11, '♦'), sCard(12, '♠'), sCard(13, '♥')],
  };
  assert.equal(
    detectAutoSpecialHand([...threeStraightsCards.head, ...threeStraightsCards.mid, ...threeStraightsCards.tail]),
    null,
    'Unarranged 3-straights must NOT auto-detect special'
  );
  const arrThreeStr = detectArrangedSpecialHand(threeStraightsCards.head, threeStraightsCards.mid, threeStraightsCards.tail);
  assert.equal(arrThreeStr?.type, 'three_straights');
  assert.equal(arrThreeStr?.bonusWater, 6);

  // 6. Special vs special difference (52 vs 26 = +26) & Shot bonus check
  const spVsSp = compareTwoPlayers(
    { head: supremeDragon.slice(0, 3), mid: supremeDragon.slice(3, 8), tail: supremeDragon.slice(8, 13) },
    { head: mixedDragon.slice(0, 3), mid: mixedDragon.slice(3, 8), tail: mixedDragon.slice(8, 13) },
    1,
    '对手'
  );
  assert.equal(spVsSp.finalWater, 26, 'Supreme Dragon (52) vs Dragon (26) must yield +26');

  const shotWithHeadTrip = {
    head: [sCard(10, '♠'), sCard(10, '♥'), sCard(10, '♣')],
    mid: [sCard(11, '♠'), sCard(11, '♥'), sCard(11, '♣'), sCard(4, '♦'), sCard(5, '♠')],
    tail: [sCard(14, '♠'), sCard(14, '♥'), sCard(14, '♣'), sCard(13, '♠'), sCard(13, '♥')],
  };
  const shotRes = compareTwoPlayers(shotWithHeadTrip, weak, 1, '弱手');
  assert.equal(shotRes.isShot, true);
  assert.equal(shotRes.rawWater, 5, 'Raw water must sum 3 base + 2 head triplet bonus = 5');
  assert.equal(shotRes.finalWater, 10, 'Shot must double total water (5*2=10)');

  // Exact user scenario: Head (+1), Mid Full House (+2), Tail Quads (+4) => raw 7 => shot 14
  const sevenWaterHand = {
    head: [sCard(14, '♠'), sCard(14, '♥'), sCard(9, '♣')],
    mid: [sCard(10, '♠'), sCard(10, '♥'), sCard(10, '♣'), sCard(6, '♦'), sCard(6, '♠')],
    tail: [sCard(13, '♠'), sCard(13, '♥'), sCard(13, '♣'), sCard(13, '♦'), sCard(5, '♠')],
  };
  const sevenShotRes = compareTwoPlayers(sevenWaterHand, weak, 2, '人机2');
  assert.equal(sevenShotRes.isShot, true);
  assert.equal(sevenShotRes.shotBy, false);
  assert.equal(sevenShotRes.rawWater, 7, '1 + 2 + 4 must equal 7 raw water');
  assert.equal(sevenShotRes.finalWater, 14, '7 raw water with gunshot must double to 14');

  const sevenShotReverse = compareTwoPlayers(weak, sevenWaterHand, 0, '本家');
  assert.equal(sevenShotReverse.isShot, false);
  assert.equal(sevenShotReverse.shotBy, true);
  assert.equal(sevenShotReverse.finalWater, -14, 'Reverse matchup must be symmetric (-14)');
  assert.equal(sevenShotRes.finalWater + sevenShotReverse.finalWater, 0, 'Matchup must remain zero-sum');

  // 7. Opt-out regression tests: 放弃【免摆】直接点【开牌比水】按正常牌型计分
  const quadSixLayout = sixQuadRes!.recommendedLayout!;
  assert.equal(
    isFoulHand(quadSixLayout.head, quadSixLayout.mid, quadSixLayout.tail),
    false,
    'six_and_half_pairs with quad recommendedLayout must not foul'
  );
  const sixQuadSpecialCmp = compareTwoPlayers(quadSixLayout, weak, 1, '免摆测试', { myUseSpecial: true, oppUseSpecial: false });
  assert.equal(sixQuadSpecialCmp.finalWater, 6, 'Clicking 免摆 on six_and_half_pairs with quad must win +6');
  const sixQuadNormalCmp = compareTwoPlayers(quadSixLayout, weak, 1, '正常比水测试', { myUseSpecial: false, oppUseSpecial: false });
  assert(sixQuadNormalCmp.finalWater > 6, `Forfeiting 免摆 on quad six_and_half_pairs must score normal quads+shotgun (>6), got ${sixQuadNormalCmp.finalWater}`);

  const sfArrangedHand = {
    head: threeSF.slice(0, 3),
    mid: threeSF.slice(3, 8),
    tail: threeSF.slice(8, 13),
  };
  const sfOptInCmp = compareTwoPlayers(sfArrangedHand, weak, 1, '三同花免摆', { myUseSpecial: true, oppUseSpecial: false });
  assert.equal(sfOptInCmp.finalWater, 6, 'Clicking 免摆 on arranged three_flushes with SFs must win +6');
  const sfOptOutCmp = compareTwoPlayers(sfArrangedHand, weak, 1, '三同花放弃免摆', { myUseSpecial: false, oppUseSpecial: false });
  assert(sfOptOutCmp.finalWater > 6, `Forfeiting 免摆 on arranged 3-flush with SFs must score SF bonuses (>6), got ${sfOptOutCmp.finalWater}`);

  // 8. Negative special-hand per-tier display split must use symmetric truncation (-52 -> -17, -17, -18)
  const regularHandForNegTest = {
    head: weak.head,
    mid: weak.mid,
    tail: weak.tail,
  };
  const oppSupremeDragon = {
    head: supremeDragon.slice(0, 3),
    mid: supremeDragon.slice(3, 8),
    tail: supremeDragon.slice(8, 13),
  };
  const negSpecialVs = compareTwoPlayers(regularHandForNegTest, oppSupremeDragon, 1, '一条清龙对手');
  assert.equal(negSpecialVs.finalWater, -52);
  assert.equal(negSpecialVs.tiers.reduce((sum, t) => sum + t.netWater, 0), -52);

  const oppMixedDragon = {
    head: mixedDragon.slice(0, 3),
    mid: mixedDragon.slice(3, 8),
    tail: mixedDragon.slice(8, 13),
  }; // 一条龙 = 26 water -> -26 when losing
  const negOdd26 = compareTwoPlayers(regularHandForNegTest, oppMixedDragon, 1, '一条龙对手');
  assert.equal(negOdd26.finalWater, -26);
  assert.deepEqual(
    negOdd26.tiers.map((t) => t.netWater),
    [-8, -8, -10],
    'Negative -26 special-hand display split must truncate symmetrically (-8, -8, -10)'
  );

  const oppSixPairs = {
    head: sixAndHalfPairs.slice(0, 3),
    mid: sixAndHalfPairs.slice(3, 8),
    tail: sixAndHalfPairs.slice(8, 13),
  }; // 六对半 = 6 water -> -6 when losing
  const negEven6 = compareTwoPlayers(regularHandForNegTest, oppSixPairs, 1, '六对半对手');
  assert.equal(negEven6.finalWater, -6);
  assert.deepEqual(
    negEven6.tiers.map((t) => t.netWater),
    [-2, -2, -2],
    'Negative -6 special-hand display split must be [-2, -2, -2]'
  );

  // Special-vs-special negative difference (26 vs 52 = -26 -> [-8, -8, -10])
  const spVsSpNeg = compareTwoPlayers(oppMixedDragon, oppSupremeDragon, 1, '清龙对手');
  assert.equal(spVsSpNeg.finalWater, -26);
  assert.deepEqual(
    spVsSpNeg.tiers.map((t) => t.netWater),
    [-8, -8, -10],
    'Special-vs-special -26 display split must truncate symmetrically (-8, -8, -10)'
  );
}

function runMahjongTests() {
  // 1. Standard 4 melds + pair (14 tiles)
  const stdWin: MahjongTile[] = [
    mjTile('wan', 1, 'a'), mjTile('wan', 2, 'a'), mjTile('wan', 3, 'a'),
    mjTile('tiao', 4, 'a'), mjTile('tiao', 5, 'a'), mjTile('tiao', 6, 'a'),
    mjTile('tong', 7, 'a'), mjTile('tong', 8, 'a'), mjTile('tong', 9, 'a'),
    mjTile('wan', 5, 'a'), mjTile('wan', 5, 'b'), mjTile('wan', 5, 'c'),
    mjTile('tong', 2, 'a'), mjTile('tong', 2, 'b'),
  ];
  assert.equal(checkMahjongWin(stdWin, false).win, true, 'Standard 14-tile hand must win');

  // 2. Seven pairs with Hongzhong wildcard
  const sevenPairsWithHz: MahjongTile[] = [
    mjTile('wan', 1, 'a'), mjTile('wan', 1, 'b'),
    mjTile('wan', 3, 'a'), mjTile('wan', 3, 'b'),
    mjTile('tiao', 2, 'a'), mjTile('tiao', 2, 'b'),
    mjTile('tiao', 6, 'a'), mjTile('tiao', 6, 'b'),
    mjTile('tong', 4, 'a'), mjTile('tong', 4, 'b'),
    mjTile('tong', 8, 'a'), mjTile('tong', 8, 'b'),
    mjTile('wan', 9, 'a'), mjTile('zi', 5, 'hz'),
  ];
  assert.equal(checkMahjongWin(sevenPairsWithHz, true).win, true, 'Seven pairs with 1 Hongzhong must win');

  // 3. No-Hongzhong bonus +2 Ma in Hongzhong-6 mode
  const wallMa = Array.from({ length: 8 }, (_, i) => mjTile('wan', 1, `m${i}`)); // all 1-wan => all hit Ma!
  const noHzSettlement = computeMahjongSettlement(0, stdWin, [], wallMa, 'hongzhong-6', [0, 0, 0, 0]);
  assert.equal(noHzSettlement.maTiles.length, 8, 'No-Hongzhong in 6-ma mode must draw 8 Ma');
  assert.equal(noHzSettlement.hitMaCount, 8);
  assert.equal(noHzSettlement.netCoinsPerSeat.reduce((a, b) => a + b, 0), 0, 'Mahjong settlement must be zero-sum');

  // 4. 4 Hongzhong instant win (6-ma => +70 each, +210 total)
  const fourHzHand = [
    mjTile('zi', 5, '1'), mjTile('zi', 5, '2'), mjTile('zi', 5, '3'), mjTile('zi', 5, '4'),
    ...stdWin.slice(0, 10),
  ];
  const fourHzSettle = computeMahjongSettlement(0, fourHzHand, [], wallMa, 'hongzhong-6', [0, 0, 0, 0]);
  assert.equal(fourHzSettle.isFourHongzhong, true);
  assert.equal(fourHzSettle.payoutPerOpponent, 70);
  assert.equal(fourHzSettle.netCoinsPerSeat[0], 210);
  assert.equal(fourHzSettle.netCoinsPerSeat.reduce((a, b) => a + b, 0), 0);

  // 5. Unsorted winningHand + object melds must be normalized & sorted (wan -> tiao -> tong -> zi)
  const unsortedWin: MahjongTile[] = [
    mjTile('zi', 5, 's1'),
    mjTile('tong', 9, 's2'),
    mjTile('wan', 1, 's3'),
    mjTile('tiao', 4, 's4'),
    mjTile('wan', 3, 's5'),
    mjTile('tong', 2, 's6'),
    mjTile('wan', 2, 's7'),
    mjTile('tiao', 5, 's8'),
  ];
  const rawObjectMelds: any[] = [
    { type: 'peng', tile: mjTile('tong', 7, 'm1') },
    [mjTile('tiao', 3, 'm2a'), mjTile('tiao', 3, 'm2b'), mjTile('tiao', 3, 'm2c')],
  ];
  const sortedSettle = computeMahjongSettlement(1, unsortedWin, rawObjectMelds, wallMa, 'hongzhong-6', [0, 0, 0, 0]);
  assert.deepEqual(
    sortedSettle.winningHand.map((t) => `${t.type}-${t.value}`),
    ['wan-1', 'wan-2', 'wan-3', 'tiao-4', 'tiao-5', 'tong-2', 'tong-9', 'zi-5'],
    'computeMahjongSettlement must sort winningHand deterministically'
  );
  assert.equal(sortedSettle.winningMelds.length, 2);
  assert.equal(sortedSettle.winningMelds[0].length, 3);

  // 6. Self-draw with 0 hit Ma across every seat 0..3: winner MUST win +30, opponents MUST lose -10 each
  const zeroHitWallMa = Array.from({ length: 8 }, (_, i) => mjTile('wan', 2, `miss${i}`)); // 2-wan never hits Ma
  for (let wSeat = 0; wSeat < 4; wSeat++) {
    const zeroMaStl = computeMahjongSettlement(wSeat, stdWin, [], zeroHitWallMa, 'hongzhong-6', [0, 0, 0, 0]);
    assert.equal(zeroMaStl.hitMaCount, 0, '2-wan Ma tiles must hit 0 Ma');
    assert.equal(zeroMaStl.payoutPerOpponent, 10, '0-Ma payoutPerOpponent must be base 10');
    assert.equal(zeroMaStl.netCoinsPerSeat[wSeat], 30, `Winner seat ${wSeat} with 0 Ma must win +30`);
    for (let opp = 0; opp < 4; opp++) {
      if (opp !== wSeat) {
        assert.equal(zeroMaStl.netCoinsPerSeat[opp], -10, `Opponent seat ${opp} must lose -10 when seat ${wSeat} wins 0 Ma`);
      }
    }
    assert.equal(zeroMaStl.netCoinsPerSeat.reduce((a, b) => a + b, 0), 0, '0-Ma settlement must be zero-sum');
  }

  // 7. Kong scoring (明杠 +10/-10, 暗杠 +30/-10*3, 补杠 +30/-10*3) combined with 0-Ma Zimo must stay zero-sum
  const kongScores: [number, number, number, number] = [0, 0, 0, 0];
  // Seat 1 明杠 Seat 0 -> seat1 +10, seat0 -10
  kongScores[1] += 10;
  kongScores[0] -= 10;
  // Seat 0 暗杠 -> seat0 +30, seats 1/2/3 -10 each => net [20, 0, -10, -10]
  kongScores[0] += 30;
  kongScores[1] -= 10;
  kongScores[2] -= 10;
  kongScores[3] -= 10;
  // Seat 2 补杠 -> seat2 +30, seats 0/1/3 -10 each => net [10, -10, 20, -20]
  kongScores[2] += 30;
  kongScores[0] -= 10;
  kongScores[1] -= 10;
  kongScores[3] -= 10;
  assert.deepEqual(kongScores, [10, -10, 20, -20]);
  assert.equal(kongScores.reduce((a, b) => a + b, 0), 0, 'Kong scores alone must be zero-sum');

  const kongPlusZeroMa = computeMahjongSettlement(3, stdWin, [], zeroHitWallMa, 'hongzhong-6', kongScores);
  // Seat 3 wins Zimo 0 Ma (+30) + kong (-20) = +10; Seat 0 (-10 + 10 = 0); Seat 1 (-10 - 10 = -20); Seat 2 (-10 + 20 = +10)
  assert.deepEqual(kongPlusZeroMa.netCoinsPerSeat, [0, -20, 10, 10]);
  assert.equal(kongPlusZeroMa.netCoinsPerSeat.reduce((a, b) => a + b, 0), 0, 'Kong + Zimo settlement must be zero-sum');

  // 7b. Concealed Kong (暗杠) preserves gangType='an' via normalizeServerMelds & reveals face tiles in winningMelds
  const serverAnGangMeld = [
    {
      type: 'gang',
      gangType: 'an',
      seat: 0,
      tile: mjTile('tong', 8, 'an8'),
      tiles: [mjTile('tong', 8, 'a0'), mjTile('tong', 8, 'a1'), mjTile('tong', 8, 'a2'), mjTile('tong', 8, 'a3')],
    },
  ];
  const normAnMelds = normalizeServerMelds(serverAnGangMeld);
  assert.equal(normAnMelds.length, 1);
  assert.equal(normAnMelds[0].length, 4);
  assert.equal(normAnMelds[0][0].gangType, 'an', 'normalizeServerMelds must preserve gangType=an');
  const anGangSettle = computeMahjongSettlement(
    0,
    stdWin.slice(0, 11),
    serverAnGangMeld as any,
    zeroHitWallMa,
    'hongzhong-6',
    [30, -10, -10, -10]
  );
  assert.equal(anGangSettle.winningMelds[0].length, 4);
  assert.equal(anGangSettle.winningMelds[0][0].gangType, 'an', 'Settlement winningMelds must preserve gangType=an');
  assert.equal(anGangSettle.winningMelds[0][0].hidden, false, 'Settlement winningMelds must reveal tile faces (hidden=false)');

  // 8. Client settlement helper fallback consistency (0-Ma Zimo + tie stalemate)
  const fallbackSelfWin = calculateMahjongSettlement({ winner: 0, payoutPerOpponent: 10 });
  assert.equal(fallbackSelfWin.scorePoints, 30);
  assert.equal(fallbackSelfWin.coinsDelta, 30);
  const fallbackOppWin = calculateMahjongSettlement({ winner: 1, payoutPerOpponent: 10 });
  assert.equal(fallbackOppWin.scorePoints, -10);
  assert.equal(fallbackOppWin.coinsDelta, -10);
  const stalemateWithKong = calculateMahjongSettlement({ winner: -1, rewardCoins: 20 });
  assert.equal(stalemateWithKong.isTie, true);
  assert.equal(stalemateWithKong.scorePoints, 20);
  assert.equal(stalemateWithKong.coinsDelta, 20);
  // 9. Extracted Mahjong aiWinEngine helpers
  const unsortedAiTiles = [
    { id: 'z1', type: 'zi' as const, value: 5, text: '红中', color: '#DC2626' },
    { id: 'to2', type: 'tong' as const, value: 9, text: '九筒', color: '#2563EB' },
    { id: 'w1', type: 'wan' as const, value: 1, text: '一万', color: '#DC2626' },
    { id: 'ti5', type: 'tiao' as const, value: 5, text: '五条', color: '#16A34A' },
  ];
  assert.deepEqual(
    sortMahjongHand(unsortedAiTiles).map((t) => t.id),
    ['w1', 'ti5', 'to2', 'z1'],
    'sortMahjongHand must sort wan -> tiao -> tong -> zi'
  );
  assert.equal(isYiWuJiuMaTile(unsortedAiTiles[0]), true, '红中 must hit Ma');
  assert.equal(isYiWuJiuMaTile(unsortedAiTiles[2]), true, '一万 must hit Ma');
  assert.equal(
    isYiWuJiuMaTile({ id: 'w2', type: 'wan', value: 2, text: '二万', color: '#DC2626' }),
    false,
    '二万 must not hit Ma'
  );

  // 10. Hongzhong-10 mode Ma count & Scene required coins matrix
  const wallMa12 = Array.from({ length: 12 }, (_, i) => mjTile('wan', 1, `m10-${i}`));
  const hz10Stl = computeMahjongSettlement(0, stdWin, [], wallMa12, 'hongzhong-10', [0, 0, 0, 0]);
  assert.equal(hz10Stl.maTiles.length, 12, 'No-Hongzhong in 10-ma mode must draw 12 Ma');
  assert.equal(hz10Stl.hitMaCount, 12);
  assert.equal(hz10Stl.netCoinsPerSeat.reduce((a, b) => a + b, 0), 0);

  assert.equal(getSceneRequiredCoins('yansan', 'yansan-5-10'), 100);
  assert.equal(getSceneRequiredCoins('yansan', 'yansan-10-20'), 200);
  assert.equal(getSceneRequiredCoins('yansan', 'yansan-20-40'), 500);
  assert.equal(getSceneRequiredCoins('shisanshui', 'four-realtime'), 100);
  assert.equal(getSceneRequiredCoins('shisanshui', 'eight-realtime'), 500);
  assert.equal(getSceneRequiredCoins('shisanshui', 'four-booking'), 100);
  assert.equal(getSceneRequiredCoins('shisanshui', 'eight-booking'), 500);
  assert.equal(getSceneRequiredCoins('shisanshui', 'shisanshui-10-20'), 200);
  assert.equal(getSceneRequiredCoins('shisanshui', 'shisanshui-20-40'), 500);
  assert.equal(getSceneRequiredCoins('mahjong', 'hongzhong-6'), 100);
  assert.equal(getSceneRequiredCoins('mahjong', 'hongzhong-10'), 200);
  assert.equal(getSceneRequiredCoins('mahjong', 'standard-10'), 100);
  assert.equal(getSceneRequiredCoins('mahjong', 'standard-6'), 100);
  assert.equal(getSceneRequiredCoins('mahjong', 'mahjong-10-20'), 200);
  assert.equal(getSceneRequiredCoins('mahjong', 'mahjong-20-40'), 500);

  // 11. Mahjong Shanten, Smart Peng, Smart Kong, Smart Discard AI checks
  const tenpaiHand13: MahjongTile[] = [
    mjTile('wan', 1, 't1'), mjTile('wan', 2, 't2'), mjTile('wan', 3, 't3'),
    mjTile('tiao', 4, 't4'), mjTile('tiao', 5, 't5'), mjTile('tiao', 6, 't6'),
    mjTile('tong', 2, 't7'), mjTile('tong', 3, 't8'),
    mjTile('wan', 7, 't9'), mjTile('wan', 7, 't10'), mjTile('wan', 7, 't11'),
    mjTile('tong', 9, 't12'), mjTile('tong', 9, 't13'),
  ];
  assert.equal(calculateMahjongShanten(tenpaiHand13, false, 0).shanten, 0, 'Tenpai 13-tile hand must have shanten 0');

  // Hand that enters Tenpai (shanten 1 -> 0) by Penging 九筒, even with 1 meld already open
  const openHand10: MahjongTile[] = [
    mjTile('wan', 2, 'p1'), mjTile('wan', 3, 'p2'), mjTile('wan', 4, 'p3'),
    mjTile('tiao', 5, 'p4'), mjTile('tiao', 6, 'p5'),
    mjTile('tong', 9, 'p6'), mjTile('tong', 9, 'p7'),
    mjTile('wan', 8, 'p8'), mjTile('wan', 8, 'p9'),
    mjTile('zi', 1, 'p10'),
  ];
  const existingMeld = [mjTile('tiao', 2, 'm1'), mjTile('tiao', 2, 'm2'), mjTile('tiao', 2, 'm3')];
  assert.equal(
    shouldSmartPengHand(openHand10, mjTile('tong', 9, 'disc'), true, {
      hongzhongMode: true,
      discards: [],
      meldedTiles: [existingMeld],
      oppMelds: [[], [], []],
      wallCount: 40,
    }),
    true,
    'Smart AI must Peng when doing so advances shanten toward Tenpai'
  );

  // Clean 0-shanten Seven Pairs hand (6 pairs + 1 single, 0 melds): must NOT break 7-pairs by Penging!
  const sevenPairsTenpai13: MahjongTile[] = [
    mjTile('wan', 1, 'q1'), mjTile('wan', 1, 'q2'),
    mjTile('wan', 3, 'q3'), mjTile('wan', 3, 'q4'),
    mjTile('tiao', 2, 'q5'), mjTile('tiao', 2, 'q6'),
    mjTile('tiao', 6, 'q7'), mjTile('tiao', 6, 'q8'),
    mjTile('tong', 4, 'q9'), mjTile('tong', 4, 'q10'),
    mjTile('tong', 8, 'q11'), mjTile('tong', 8, 'q12'),
    mjTile('zi', 1, 'q13'),
  ];
  assert.equal(
    shouldSmartPengHand(sevenPairsTenpai13, mjTile('wan', 1, 'disc7p'), false, {
      hongzhongMode: false,
      discards: [],
      meldedTiles: [],
      oppMelds: [[], [], []],
      wallCount: 40,
    }),
    false,
    'Smart AI must protect 0-shanten Seven Pairs hand instead of ruining it with Peng'
  );

  // Best discard must shed isolated East Wind rather than breaking Tenpai or discarding Hongzhong
  const discardTest14: MahjongTile[] = [
    ...tenpaiHand13,
    mjTile('zi', 1, 'isolated-east'),
  ];
  const bestIdx = findSmartBestDiscardIdx(discardTest14, {
    hongzhongMode: true,
    discards: [],
    meldedTiles: [],
    oppMelds: [[], [], []],
    wallCount: 40,
  });
  assert.equal(discardTest14[bestIdx].id, 'zi-1-isolated-east', 'Smart discard must shed isolated East Wind to lock Tenpai');

  // Self-Kong detection (An-Gang & Bu-Gang)
  const anGangHand14: MahjongTile[] = [
    mjTile('wan', 4, 'ag1'), mjTile('wan', 4, 'ag2'), mjTile('wan', 4, 'ag3'), mjTile('wan', 4, 'ag4'),
    ...tenpaiHand13.slice(0, 10),
  ];
  const foundAnGang = findSmartSelfKong(anGangHand14, [], true, {
    hongzhongMode: true,
    discards: [],
    meldedTiles: [],
    oppMelds: [[], [], []],
    wallCount: 30,
  });
  assert(foundAnGang && foundAnGang.gangType === 'an' && foundAnGang.tile.value === 4, 'Smart AI must detect valid An-Gang');

  const buGangHand11: MahjongTile[] = [
    mjTile('tiao', 2, 'bg1'),
    ...openHand10,
  ];
  const foundBuGang = findSmartSelfKong(buGangHand11, [existingMeld], true, {
    hongzhongMode: true,
    discards: [],
    meldedTiles: [existingMeld],
    oppMelds: [[], [], []],
    wallCount: 30,
  });
  assert(foundBuGang && foundBuGang.gangType === 'bu' && foundBuGang.tile.value === 2, 'Smart AI must detect valid Bu-Gang');
  assert.equal(shouldSmartKongHand(anGangHand14, mjTile('wan', 4, 'ag1'), 'an', true, { wallCount: 30 }), true);

  // 12. Short maTilesOverride in no-Hongzhong Hongzhong-6 mode must backfill to 8 Ma without duplicating IDs
  const shortOverride = Array.from({ length: 6 }, (_, i) => mjTile('tiao', 1, `ov-${i}`));
  const backfillWall = [
    mjTile('tiao', 1, 'ov-0'), // duplicate ID of override, must be skipped
    mjTile('wan', 5, 'bw-1'),
    mjTile('wan', 2, 'bw-2'),
    mjTile('tong', 9, 'bw-3'),
  ];
  const backfilledStl = computeMahjongSettlement(0, stdWin, [], backfillWall, 'hongzhong-6', [0, 0, 0, 0], false, shortOverride);
  assert.equal(backfilledStl.maCount, 8);
  assert.equal(backfilledStl.maTiles.length, 8, 'Short 6-tile maTilesOverride must backfill up to 8 Ma when player has no Hongzhong');
  assert.equal(new Set(backfilledStl.maTiles.map((t) => t.id)).size, 8, 'Backfilled Ma tiles must not duplicate existing tile IDs');
  assert.equal(backfilledStl.hitMaCount, 7, '6 override 1-tiao + 5-wan should hit 7 Ma (2-wan misses)');
  assert.equal(backfilledStl.netCoinsPerSeat.reduce((a, b) => a + b, 0), 0);

  // 13. Mid-game freeze & online desync guards
  // (a) Server timeout/auto-discard echo where hand still has 3k+2 (14) tiles must remove discarded tile even if autoDiscard flag was omitted
  const hand14 = [...tenpaiHand13, mjTile('zi', 1, 'auto-d')];
  const river: MahjongTile[] = [];
  const echoRes = reconcileMySeatDiscardEcho({
    myHand: hand14,
    discards: river,
    evt: { action: 'discard', seat: 2, tile: mjTile('zi', 1, 'auto-d'), nextTurn: 3 },
    absToRelSeat: (abs) => (abs - 2 + 4) % 4,
    sortHandFn: sortMahjongHand,
  });
  assert.equal(echoRes.didRemoveTile, true, '3k+2 hand on server discard echo must reconcile and remove tile');
  assert.equal(echoRes.updatedHand.length, 13, 'Hand must drop back to 13 (3k+1) tiles so next draw works');
  assert.equal(river.length, 1, 'Discarded tile must be recorded in discard river');
  assert.equal(echoRes.nextTurnRel, 1, 'Turn must advance to next seat');

  // When hand already removed optimistically (13 tiles) and non-auto discard echo arrives, must NOT double-remove
  const alreadyRemovedRes = reconcileMySeatDiscardEcho({
    myHand: echoRes.updatedHand,
    discards: river,
    evt: { action: 'discard', seat: 2, tile: mjTile('zi', 1, 'auto-d'), nextTurn: 3, autoDiscard: false },
    absToRelSeat: (abs) => (abs - 2 + 4) % 4,
    sortHandFn: sortMahjongHand,
  });
  assert.equal(alreadyRemovedRes.didRemoveTile, false, 'Optimistically discarded 3k+1 hand must not double-remove');
  assert.equal(alreadyRemovedRes.updatedHand.length, 13);

  // (b) ClaimWindow includes mySeat yet client cannot Peng/Gang -> must auto-pass immediately
  assert.equal(
    shouldAutoPassServerClaimWindow({
      evt: { hasClaimWindow: true, pendingClaimSeats: [0, 2] },
      mySeat: 2,
      canPeng: false,
      canGang: false,
    }),
    true,
    'Client listed in pendingClaimSeats without local claim must auto-pass to prevent 10.5s stall'
  );
  assert.equal(
    shouldAutoPassServerClaimWindow({
      evt: { hasClaimWindow: true, pendingClaimSeats: [0, 2] },
      mySeat: 2,
      canPeng: true,
      canGang: false,
    }),
    false,
    'Client able to Peng must NOT auto-pass'
  );

  // (c) Desync detection & bot win settlement guard
  assert.equal(isMyHandCountDesynced({ handsCount: [13, 13, 13, 13] }, 0, 14), true, '14 local vs 13 server must flag desync');
  assert.equal(isMyHandCountDesynced({ handsCount: [13, 13, 13, 13] }, 0, 13), false);
  assert.equal(didMahjongWinSettle({ hasWon: false, showSettlement: false, dealingPhase: 'playing' }), false, 'Guarded win rejection must allow turn loop to continue');
  assert.equal(didMahjongWinSettle({ hasWon: true, showSettlement: true, dealingPhase: 'settled' }), true);

  // (d) Unexpected tile type must not throw in checkMahjongWinLocal or scoreMahjongHand
  const malformedHand: any[] = [{ id: 'bad', type: 'unknown', value: 1, text: '?' }, ...tenpaiHand13];
  assert.doesNotThrow(() => checkMahjongWinLocal(malformedHand));
  assert.doesNotThrow(() => scoreMahjongHand(malformedHand, { hongzhongMode: true, discards: [], meldedTiles: [] }));

  // (e) Mahjong tile pool integrity (136 unique tiles from Fisher-Yates shuffle)
  const pool = createMahjongTilePool();
  assert.equal(pool.length, 136, 'Mahjong tile pool must contain 136 tiles');
  assert.equal(new Set(pool.map((t) => t.id)).size, 136, 'Mahjong tile pool IDs must all be unique');
}

function runBookingTrainTests() {
  console.log('Testing Shisanshui Booking Train auto-seat & 06:00 auto-host settlement...');

  // Shim localStorage in Node environment
  const memStore = new Map<string, string>();
  if (typeof (globalThis as any).localStorage === 'undefined') {
    (globalThis as any).localStorage = {
      getItem: (k: string) => (memStore.has(k) ? memStore.get(k)! : null),
      setItem: (k: string, v: string) => {
        memStore.set(k, String(v));
      },
      removeItem: (k: string) => {
        memStore.delete(k);
      },
      clear: () => {
        memStore.clear();
      },
    };
  }

  setActiveBookingScope(`test_booking_${Date.now()}`, false);

  // 1. Entering a fresh carriage auto-assigns a valid seat and initial active table (1..10)
  const car4 = getCurrentCarriage('four-booking');
  assert(car4.selectedSeat !== null && (SEATS_4 as readonly string[]).includes(car4.selectedSeat), 'four-booking must auto-assign a valid 4P seat');
  assert(
    typeof car4.currentActiveTableIndex === 'number' && car4.currentActiveTableIndex >= 1 && car4.currentActiveTableIndex <= 10,
    'four-booking must auto-pick an initial active table (1..10)'
  );
  assert.equal(car4.tables.length, 10);
  assert.equal(car4.isCompleted, false);

  const car8 = advanceToNextCarriage('eight-booking');
  assert(car8.selectedSeat !== null && (SEATS_8 as readonly string[]).includes(car8.selectedSeat), 'eight-booking advanceToNextCarriage must auto-assign a valid 8P seat');
  assert(
    typeof car8.currentActiveTableIndex === 'number' && car8.currentActiveTableIndex >= 1 && car8.currentActiveTableIndex <= 10,
    'eight-booking must auto-pick an initial active table (1..10)'
  );

  // 2. Submit 2 tables manually, then trigger 06:00 settlement with forceAutoHost=true
  for (let round = 0; round < 2; round++) {
    const curCar = getCurrentCarriage('four-booking');
    const activeIdx = curCar.currentActiveTableIndex!;
    const activeTbl = curCar.tables.find((t) => t.tableIndex === activeIdx)!;
    const rawCards = activeTbl.seatCards[curCar.selectedSeat!] || [];
    assert.equal(rawCards.length, 13);

    const cardMap = new Map(rawCards.map((c) => [c.id, c]));
    const lay = autoArrangeThirteen(rawCards.map(toSSSCard), 'optimal');
    const mapBack = (arr: any[]) => arr.map((sc) => cardMap.get(sc.id)!);

    const subRes = submitCurrentTableHand('four-booking', {
      front: mapBack(lay.head),
      mid: mapBack(lay.mid),
      back: mapBack(lay.tail),
      frontLabel: evaluate3CardTier(lay.head).name,
      midLabel: evaluate5CardTier(lay.mid).name,
      backLabel: evaluate5CardTier(lay.tail).name,
      specialHand: lay.specialHand || null,
    });
    assert.equal(subRes.isCarriageCompleted, false);
    assert.equal(subRes.remainingTablesCount, 9 - round);

    const nextPick = pickNextRandomTable('four-booking');
    assert(nextPick.activeTable !== null, 'Next unsubmitted round must be immediately pickable');
  }

  // Trigger 06:00 settlement cutoff with remaining 8 rounds unsubmitted -> must auto-host all 10 and settle
  const settlementRecord = checkAndAutoSettle0600('four-booking', true);
  assert(settlementRecord !== null, 'checkAndAutoSettle0600(four-booking, true) must return settlement record');
  assert.equal(settlementRecord.settledTablesCount, 10, 'All 10 rounds must be settled after 06:00 auto-hosting');

  const settledCar4 = getCurrentCarriage('four-booking');
  assert.equal(settledCar4.isCompleted, true, 'Carriage must be marked completed after 06:00 auto-hosting');
  assert.equal(settledCar4.unplayedTableIndices.length, 0);
  assert.equal(settledCar4.tables.every((t) => t.isSubmitted && t.playerHand), true, 'All 10 tables must be submitted');

  const history = getBookingSettlementHistory();
  assert(history.length >= 1 && history[0].settledTablesCount === 10, 'Settlement history must record the 10-round auto-hosted carriage');

  // 3. Regression tests for doBookingCardsMatchDealt (preventing "所提交手牌与系统预发牌面不一致")
  const sampleDealt13 = [
    { id: 'A-♠-0', suit: '♠', rank: 'A' },
    { id: 'K-♠-0', suit: '♠', rank: 'K' },
    { id: 'Q-♠-0', suit: '♠', rank: 'Q' },
    { id: 'J-♥-0', suit: '♥', rank: 'J' },
    { id: '10-♥-0', suit: '♥', rank: '10' },
    { id: '9-♥-0', suit: '♥', rank: '9' },
    { id: '8-♥-0', suit: '♥', rank: '8' },
    { id: '7-♥-0', suit: '♥', rank: '7' },
    { id: '6-♣-0', suit: '♣', rank: '6' },
    { id: '5-♣-0', suit: '♣', rank: '5' },
    { id: '4-♣-0', suit: '♣', rank: '4' },
    { id: '3-♦-0', suit: '♦', rank: '3' },
    { id: 'A-♠-1', suit: '♠', rank: 'A' },
  ];
  assert.equal(
    doBookingCardsMatchDealt(sampleDealt13.slice(0, 3), sampleDealt13.slice(3, 8), sampleDealt13.slice(8, 13), sampleDealt13),
    true,
    'Exact 3/5/5 match including dual-deck IDs (-0 and -1) must pass'
  );
  // Duplicate -0 while omitting -1 must fail
  assert.equal(
    doBookingCardsMatchDealt(
      sampleDealt13.slice(0, 3),
      sampleDealt13.slice(3, 8),
      [...sampleDealt13.slice(8, 12), { id: 'A-♠-0', suit: '♠', rank: 'A' }],
      sampleDealt13
    ),
    false,
    'Duplicate card ID substituting another deck index must fail'
  );
  // Stale card from another round must fail
  assert.equal(
    doBookingCardsMatchDealt(
      sampleDealt13.slice(0, 3),
      sampleDealt13.slice(3, 8),
      [...sampleDealt13.slice(8, 12), { id: '2-♦-0', suit: '♦', rank: '2' }],
      sampleDealt13
    ),
    false,
    'Mismatched card ID from another round must fail'
  );
  // Wrong tier counts must fail
  assert.equal(
    doBookingCardsMatchDealt(sampleDealt13.slice(0, 2), sampleDealt13.slice(2, 8), sampleDealt13.slice(8, 13), sampleDealt13),
    false,
    'Wrong tier length (2/6/5) must fail'
  );
  // Fail-closed when dealt pool is null/empty
  assert.equal(
    doBookingCardsMatchDealt(sampleDealt13.slice(0, 3), sampleDealt13.slice(3, 8), sampleDealt13.slice(8, 13), null),
    false,
    'Missing dealt hand pool must fail closed'
  );
  assert.equal(
    doBookingCardsMatchDealt(sampleDealt13.slice(0, 3), sampleDealt13.slice(3, 8), sampleDealt13.slice(8, 13), []),
    false,
    'Empty dealt hand pool must fail closed'
  );
  // Attribute spoofing (same ID as dealt card, forged rank/suit) must fail
  assert.equal(
    doBookingCardsMatchDealt(
      [{ id: 'A-♠-0', suit: '♥', rank: '2' }, ...sampleDealt13.slice(1, 3)],
      sampleDealt13.slice(3, 8),
      sampleDealt13.slice(8, 13),
      sampleDealt13
    ),
    false,
    'Card with matching ID but forged suit/rank must fail validation'
  );

  // 4. Finite 10-carriage limit & post-settlement rollover to carriage 1
  assert.equal(MAX_BOOKING_CARRIAGES, 10, 'MAX_BOOKING_CARRIAGES must be 10');
  setActiveBookingScope(`test_booking_limit_${Date.now()}`, false);
  let carLimit = getCurrentCarriage('four-booking');
  assert.equal(carLimit.carriageNumber, 1);
  assert.equal(carLimit.maxCarriages, 10);
  assert.equal(carLimit.isLastCarriage, false);
  for (let c = 2; c <= 10; c++) {
    carLimit = advanceToNextCarriage('four-booking');
    assert.equal(carLimit.carriageNumber, c);
    assert.equal(carLimit.isLastCarriage, c === 10);
  }
  assert.throws(
    () => advanceToNextCarriage('four-booking'),
    /10 节|100 局/,
    'Advancing past carriage 10 while cycle is unsettled must throw'
  );
  const settledFinal = checkAndAutoSettle0600('four-booking', true);
  assert(settledFinal !== null);
  const rolledBack = advanceToNextCarriage('four-booking');
  assert.equal(rolledBack.carriageNumber, 1, 'After 06:00 settlement, advancing starts cleanly at carriage 1');
  assert.equal(rolledBack.isLastCarriage, false);
}

async function runAll() {
  runYansanTests();
  runShisanshuiTests();
  runMahjongTests();
  runBookingTrainTests();
  console.log('✅ All frontend rule engine regression tests passed (Yansan, Shisanshui, Booking, Mahjong).');
}

runAll().catch((err) => {
  console.error('❌ Verification failed:', err);
  process.exit(1);
});

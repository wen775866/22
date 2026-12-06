import { cryptoShuffle } from './security.ts';
import type { EngineHubBridge } from './yansan.ts';
import {
  type Card,
  type RoomDeal,
  type RoomState,
  type SSSRawTiers,
  type SSSSpecialHand,
  type SSSTiers,
  type ShisanshuiSubmission,
  isBotLikePlayer,
  nowMs,
  randomHex,
  sanitizeBoardStateForSeat,
} from './types.ts';

const sssMultCat = 10_000_000_000;
const sssMultSuit = 1_000_000_000;
const sssMultR1 = 100_000_000;
const sssMultR2 = 1_000_000;
const sssMultK1 = 10_000;
const sssMultK2 = 100;
const sssMultK3 = 10;

export interface SSSEvaluatedTier {
  name: string;
  type: string;
  scoreRank: number;
  cards: Card[];
  detailLabel: string;
}

export interface SSSLayout {
  head: Card[];
  mid: Card[];
  tail: Card[];
  specialHand?: SSSSpecialHand | null;
}

export interface SSSMatchupSummary {
  againstSeat: number;
  againstName: string;
  netWater: number;
  isShot: boolean;
  shotBy: boolean;
  details: string[];
}

export interface SSSPlayerResult {
  seat: number;
  name: string;
  totalWater: number;
  scoreDelta: number;
  ratingDelta: number;
  isFoul: boolean;
  isSpecial: boolean;
  specialHand?: SSSSpecialHand | null;
  isGrandSlam: boolean;
  shotCount: number;
  headEval?: SSSEvaluatedTier;
  midEval?: SSSEvaluatedTier;
  tailEval?: SSSEvaluatedTier;
  head: Card[];
  mid: Card[];
  tail: Card[];
  matchups: SSSMatchupSummary[];
  summaryTags?: string[];
}

export interface SSSPlayerPrep {
  seat: number;
  name: string;
  head: Card[];
  mid: Card[];
  tail: Card[];
  allCards: Card[];
  isFoul: boolean;
  isSpecial: boolean;
  specialHand: SSSSpecialHand | null;
  headEval: SSSEvaluatedTier;
  midEval: SSSEvaluatedTier;
  tailEval: SSSEvaluatedTier;
}

const sssCombos13_5: [number, number, number, number, number][] = [];
const sssCombos8_5: [number, number, number, number, number][] = [];

for (let a = 0; a < 9; a++) {
  for (let b = a + 1; b < 10; b++) {
    for (let c = b + 1; c < 11; c++) {
      for (let d = c + 1; d < 12; d++) {
        for (let e = d + 1; e < 13; e++) {
          sssCombos13_5.push([a, b, c, d, e]);
        }
      }
    }
  }
}
for (let a = 0; a < 4; a++) {
  for (let b = a + 1; b < 5; b++) {
    for (let c = b + 1; c < 6; c++) {
      for (let d = c + 1; d < 7; d++) {
        for (let e = d + 1; e < 8; e++) {
          sssCombos8_5.push([a, b, c, d, e]);
        }
      }
    }
  }
}

export function sssRankChar(r: number): string {
  switch (r) {
    case 14:
      return 'A';
    case 13:
      return 'K';
    case 12:
      return 'Q';
    case 11:
      return 'J';
    case 10:
      return '10';
    default:
      return String(r);
  }
}

export function sortSSSCardsDesc(cards: Card[]): Card[] {
  return [...cards].sort((a, b) => {
    if (a.rank !== b.rank) return b.rank - a.rank;
    return b.suitVal - a.suitVal;
  });
}

export function createShisanshuiDeal(sceneMode: string, maxPlayers: number): RoomDeal {
  const isEight = maxPlayers === 8 || sceneMode === 'eight-realtime' || sceneMode === 'eight-booking';
  const players = isEight ? 8 : 4;
  const deckCount = isEight ? 2 : 1;
  const suits = [
    { sym: '♠', val: 4, red: false },
    { sym: '♥', val: 3, red: true },
    { sym: '♣', val: 2, red: false },
    { sym: '♦', val: 1, red: true },
  ];
  const deck: Card[] = [];
  for (let d = 0; d < deckCount; d++) {
    for (const s of suits) {
      for (let r = 2; r <= 14; r++) {
        const lbl = sssRankChar(r);
        deck.push({
          id: `${lbl}-${s.sym}-${d}`,
          rank: r,
          suitVal: s.val,
          label: lbl,
          suit: s.sym,
          isRed: s.red,
        });
      }
    }
  }
  cryptoShuffle(deck);

  const seatCards: Record<number, Card[]> = {};
  for (let s = 0; s < players; s++) {
    const start = s * 13;
    seatCards[s] = sortSSSCardsDesc(deck.slice(start, start + 13));
  }

  return {
    gameType: 'shisanshui',
    sceneMode,
    dealId: `sss-${nowMs() & 0x7fffffff}-${randomHex(3)}`,
    deckCount,
    starterSeat: 0,
    deck,
    seatCards,
    createdAt: nowMs(),
  };
}

export function evaluate5CardTier(cards: Card[]): SSSEvaluatedTier {
  if (!cards || cards.length !== 5) {
    return { name: '散牌', type: 'high_card', scoreRank: 0, cards: cards || [], detailLabel: '缺牌' };
  }
  const sorted = sortSSSCardsDesc(cards);
  const isSameSuit = sorted.every((c) => c.suit === sorted[0].suit);

  let isStraight = false;
  let straightTierRank = 0;
  let straightHighCardRank = 0;
  let standardStraight = true;
  for (let i = 1; i < 5; i++) {
    if (sorted[i].rank !== sorted[i - 1].rank - 1) {
      standardStraight = false;
      break;
    }
  }
  if (standardStraight) {
    isStraight = true;
    const top = sorted[0].rank;
    straightHighCardRank = top;
    straightTierRank = top === 14 && sorted[1].rank === 13 ? 14.5 : top;
  } else if (
    sorted[0].rank === 14 &&
    sorted[1].rank === 5 &&
    sorted[2].rank === 4 &&
    sorted[3].rank === 3 &&
    sorted[4].rank === 2
  ) {
    isStraight = true;
    straightTierRank = 14.2;
    straightHighCardRank = 14;
  }

  const counts = new Map<number, number>();
  for (const c of sorted) counts.set(c.rank, (counts.get(c.rank) ?? 0) + 1);
  const entries = Array.from(counts.entries())
    .map(([rank, count]) => ({ rank, count }))
    .sort((a, b) => (a.count !== b.count ? b.count - a.count : b.rank - a.rank));

  if (entries[0].count >= 5) {
    const rk = entries[0].rank;
    return {
      name: '五同(五条)',
      type: 'five_of_a_kind',
      scoreRank: 10 * sssMultCat + rk * sssMultR1 + sorted[0].suitVal,
      cards: sorted,
      detailLabel: `五条${sssRankChar(rk)}`,
    };
  }

  if (isSameSuit && isStraight) {
    const topCard = sorted.find((c) => c.rank === straightHighCardRank) ?? sorted[0];
    return {
      name: `${sorted[0].suit}同花顺`,
      type: 'straight_flush',
      scoreRank: 9 * sssMultCat + Math.floor(straightTierRank * 100) * sssMultR2 + topCard.suitVal * sssMultK1,
      cards: sorted,
      detailLabel: `${sorted[0].suit}同花顺`,
    };
  }

  if (entries[0].count === 4) {
    const qRank = entries[0].rank;
    const kicker = entries[1]?.rank ?? 0;
    const qSuit = sorted.find((c) => c.rank === qRank)?.suitVal ?? 1;
    return {
      name: '铁支(四条)',
      type: 'quads',
      scoreRank: 8 * sssMultCat + qRank * sssMultR1 + kicker * sssMultR2 + qSuit,
      cards: sorted,
      detailLabel: `铁支${sssRankChar(qRank)}`,
    };
  }

  if (entries[0].count === 3 && entries.length > 1 && entries[1].count >= 2) {
    const tr = entries[0].rank;
    const pr = entries[1].rank;
    const tSuit = sorted.find((c) => c.rank === tr)?.suitVal ?? 1;
    return {
      name: '葫芦',
      type: 'full_house',
      scoreRank: 7 * sssMultCat + tr * sssMultR1 + pr * sssMultR2 + tSuit,
      cards: sorted,
      detailLabel: `${sssRankChar(tr)}带${sssRankChar(pr)}葫芦`,
    };
  }

  if (isSameSuit) {
    const sv = sorted[0].suitVal;
    return {
      name: `${sorted[0].suit}同花`,
      type: 'flush',
      scoreRank:
        6 * sssMultCat +
        sv * sssMultSuit +
        sorted[0].rank * sssMultR2 +
        sorted[1].rank * sssMultK1 +
        sorted[2].rank * sssMultK2 +
        sorted[3].rank * sssMultK3 +
        sorted[4].rank,
      cards: sorted,
      detailLabel: `${sorted[0].suit}同花${sssRankChar(sorted[0].rank)}领衔`,
    };
  }

  if (isStraight) {
    const topCard = sorted.find((c) => c.rank === straightHighCardRank) ?? sorted[0];
    let lbl = `${sssRankChar(straightHighCardRank)}高`;
    if (straightTierRank === 14.5) lbl = '10JQKA';
    else if (straightTierRank === 14.2 || straightTierRank === 5.2) lbl = 'A2345';
    return {
      name: '顺子',
      type: 'straight',
      scoreRank: 5 * sssMultCat + Math.floor(straightTierRank * 100) * sssMultR2 + topCard.suitVal * sssMultK1,
      cards: sorted,
      detailLabel: `${topCard.suit}${lbl}顺子`,
    };
  }

  if (entries[0].count === 3) {
    const tr = entries[0].rank;
    const kickers: number[] = [];
    let tSuit = 1;
    for (const c of sorted) {
      if (c.rank === tr) {
        if (c.suitVal > tSuit) tSuit = c.suitVal;
      } else {
        kickers.push(c.rank);
      }
    }
    return {
      name: '三条',
      type: 'triplet',
      scoreRank: 4 * sssMultCat + tr * sssMultR1 + (kickers[0] ?? 0) * sssMultR2 + (kickers[1] ?? 0) * sssMultK1 + tSuit,
      cards: sorted,
      detailLabel: `三条${sssRankChar(tr)}`,
    };
  }

  if (entries[0].count === 2 && entries.length > 1 && entries[1].count === 2) {
    let hp = entries[0].rank;
    let lp = entries[1].rank;
    if (lp > hp) [hp, lp] = [lp, hp];
    let kicker = 0;
    let hpSuit = 1;
    for (const c of sorted) {
      if (c.rank === hp) {
        if (c.suitVal > hpSuit) hpSuit = c.suitVal;
      } else if (c.rank !== lp) {
        kicker = c.rank;
      }
    }
    return {
      name: '两对',
      type: 'two_pairs',
      scoreRank: 3 * sssMultCat + hp * sssMultR1 + lp * sssMultR2 + kicker * sssMultK1 + hpSuit,
      cards: sorted,
      detailLabel: `${sssRankChar(hp)}配${sssRankChar(lp)}两对`,
    };
  }

  if (entries[0].count === 2) {
    const pr = entries[0].rank;
    const kickers: number[] = [];
    let pSuit = 1;
    for (const c of sorted) {
      if (c.rank === pr) {
        if (c.suitVal > pSuit) pSuit = c.suitVal;
      } else {
        kickers.push(c.rank);
      }
    }
    return {
      name: '对子',
      type: 'pair',
      scoreRank:
        2 * sssMultCat +
        pr * sssMultR1 +
        (kickers[0] ?? 0) * sssMultR2 +
        (kickers[1] ?? 0) * sssMultK1 +
        (kickers[2] ?? 0) * sssMultK2 +
        pSuit,
      cards: sorted,
      detailLabel: `对${sssRankChar(pr)}`,
    };
  }

  return {
    name: '乌龙(散牌)',
    type: 'high_card',
    scoreRank:
      1 * sssMultCat +
      sorted[0].rank * sssMultR1 +
      sorted[1].rank * sssMultR2 +
      sorted[2].rank * sssMultK1 +
      sorted[3].rank * sssMultK2 +
      sorted[4].rank * sssMultK3 +
      sorted[0].suitVal,
    cards: sorted,
    detailLabel: `${sssRankChar(sorted[0].rank)}高散牌`,
  };
}

export function evaluate3CardTier(cards: Card[]): SSSEvaluatedTier {
  if (!cards || cards.length !== 3) {
    return { name: '散牌', type: 'high_card', scoreRank: 0, cards: cards || [], detailLabel: '缺牌' };
  }
  const sorted = sortSSSCardsDesc(cards);
  if (sorted[0].rank === sorted[1].rank && sorted[1].rank === sorted[2].rank) {
    const rk = sorted[0].rank;
    return {
      name: rk === 14 ? '冲天三条A' : '冲三条',
      type: 'triplet',
      scoreRank: 4 * sssMultCat + rk * sssMultR1 + sorted[0].suitVal,
      cards: sorted,
      detailLabel: `冲三${sssRankChar(rk)}`,
    };
  }
  if (sorted[0].rank === sorted[1].rank) {
    const pr = sorted[0].rank;
    const k = sorted[2].rank;
    return {
      name: pr === 14 ? '头道冲对A' : '头道对子',
      type: 'pair',
      scoreRank: 2 * sssMultCat + pr * sssMultR1 + k * sssMultR2 + sorted[0].suitVal,
      cards: sorted,
      detailLabel: `对${sssRankChar(pr)}带${sssRankChar(k)}`,
    };
  }
  if (sorted[1].rank === sorted[2].rank) {
    const pr = sorted[1].rank;
    const k = sorted[0].rank;
    return {
      name: pr === 14 ? '头道冲对A' : '头道对子',
      type: 'pair',
      scoreRank: 2 * sssMultCat + pr * sssMultR1 + k * sssMultR2 + sorted[1].suitVal,
      cards: sorted,
      detailLabel: `对${sssRankChar(pr)}带${sssRankChar(k)}`,
    };
  }
  return {
    name: '头道乌龙',
    type: 'high_card',
    scoreRank:
      1 * sssMultCat +
      sorted[0].rank * sssMultR1 +
      sorted[1].rank * sssMultR2 +
      sorted[2].rank * sssMultK1 +
      sorted[0].suitVal,
    cards: sorted,
    detailLabel: `${sssRankChar(sorted[0].rank)}高散牌`,
  };
}

export function isFoulHand(head: Card[], mid: Card[], tail: Card[]): boolean {
  if (head.length !== 3 || mid.length !== 5 || tail.length !== 5) return false;
  const hEval = evaluate3CardTier(head);
  const mEval = evaluate5CardTier(mid);
  const tEval = evaluate5CardTier(tail);
  return mEval.scoreRank > tEval.scoreRank || hEval.scoreRank > mEval.scoreRank;
}

export function getSSSTierBonusWater(tierName: string, evalRes: SSSEvaluatedTier): { water: number; label: string } {
  if (tierName === 'head' && evalRes.type === 'triplet') {
    return { water: 2, label: '头道冲三条 (+3水)' };
  }
  if (tierName === 'mid') {
    switch (evalRes.type) {
      case 'five_of_a_kind':
        return { water: 9, label: '中道五同至尊 (+10水)' };
      case 'straight_flush':
        return { water: 9, label: '中道同花顺 (+10水)' };
      case 'quads':
        return { water: 7, label: '中道四带一铁支 (+8水)' };
      case 'full_house':
        return { water: 1, label: '中道葫芦 (+2水)' };
    }
  }
  if (tierName === 'tail') {
    switch (evalRes.type) {
      case 'five_of_a_kind':
        return { water: 4, label: '尾道五同至尊 (+5水)' };
      case 'straight_flush':
        return { water: 4, label: '尾道同花顺 (+5水)' };
      case 'quads':
        return { water: 3, label: '尾道四带一铁支 (+4水)' };
    }
  }
  return { water: 0, label: '' };
}

function is3CardStraight(cards: Card[]): boolean {
  if (cards.length !== 3) return false;
  const s = sortSSSCardsDesc(cards);
  if (s[0].rank === s[1].rank + 1 && s[1].rank === s[2].rank + 1) return true;
  return s[0].rank === 14 && s[1].rank === 3 && s[2].rank === 2;
}

function is3CardFlush(cards: Card[]): boolean {
  return cards.length === 3 && cards[0].suit === cards[1].suit && cards[1].suit === cards[2].suit;
}

function is5CardFlush(cards: Card[]): boolean {
  return cards.length === 5 && cards.every((c) => c.suit === cards[0].suit);
}

function is5CardStraight(cards: Card[]): boolean {
  if (cards.length !== 5) return false;
  const s = sortSSSCardsDesc(cards);
  let consecutive = true;
  for (let i = 1; i < 5; i++) {
    if (s[i].rank !== s[i - 1].rank - 1) {
      consecutive = false;
      break;
    }
  }
  if (consecutive) return true;
  return s[0].rank === 14 && s[1].rank === 5 && s[2].rank === 4 && s[3].rank === 3 && s[4].rank === 2;
}

function analyzeSixAndHalfPairs(cards: Card[]): { ok: boolean; qCnt: number; layout: SSSLayout | null } {
  const byRank = new Map<number, Card[]>();
  for (const c of cards) {
    const list = byRank.get(c.rank) ?? [];
    list.push(c);
    byRank.set(c.rank, list);
  }
  for (const list of byRank.values()) {
    if (list.length >= 5) return { ok: false, qCnt: 0, layout: null };
  }
  const quadRanks: number[] = [];
  const pairRanks: number[] = [];
  const singleRanks: number[] = [];
  let tripCount = 0;
  for (const [r, list] of byRank.entries()) {
    if (list.length === 4) quadRanks.push(r);
    else if (list.length === 3) tripCount++;
    else if (list.length === 2) pairRanks.push(r);
    else if (list.length === 1) singleRanks.push(r);
  }
  if (tripCount !== 0 || singleRanks.length !== 1 || pairRanks.length + quadRanks.length * 2 !== 6) {
    return { ok: false, qCnt: 0, layout: null };
  }
  quadRanks.sort((a, b) => b - a);
  pairRanks.sort((a, b) => b - a);
  const single = byRank.get(singleRanks[0])![0];
  let head: Card[] = [];
  let mid: Card[] = [];
  let tail: Card[] = [];
  if (quadRanks.length === 0) {
    const [p1, p2, p3, p4, p5, p6] = pairRanks.map((r) => byRank.get(r)!);
    tail = [...p1, ...p2, single];
    mid = [...p3, ...p4, p6[0]];
    head = [...p5, p6[1]];
  } else if (quadRanks.length === 1) {
    const q1 = byRank.get(quadRanks[0])!;
    const [p1, p2, p3, p4] = pairRanks.map((r) => byRank.get(r)!);
    tail = [...q1, single];
    mid = [...p1, ...p2, p4[0]];
    head = [...p3, p4[1]];
  } else if (quadRanks.length === 2) {
    const [q1, q2] = quadRanks.map((r) => byRank.get(r)!);
    const [p1, p2] = pairRanks.map((r) => byRank.get(r)!);
    tail = [...q1, single];
    mid = [...q2, p2[0]];
    head = [...p1, p2[1]];
  } else {
    return { ok: false, qCnt: 0, layout: null };
  }
  if (isFoulHand(head, mid, tail)) return { ok: false, qCnt: 0, layout: null };
  return { ok: true, qCnt: quadRanks.length, layout: { head, mid, tail } };
}

function analyzeFivePairsOneTriplet(cards: Card[]): { ok: boolean; qCnt: number; layout: SSSLayout | null } {
  const byRank = new Map<number, Card[]>();
  for (const c of cards) {
    const list = byRank.get(c.rank) ?? [];
    list.push(c);
    byRank.set(c.rank, list);
  }
  for (const list of byRank.values()) {
    if (list.length >= 5) return { ok: false, qCnt: 0, layout: null };
  }
  const quadRanks: number[] = [];
  const tripRanks: number[] = [];
  const pairRanks: number[] = [];
  for (const [r, list] of byRank.entries()) {
    if (list.length === 4) quadRanks.push(r);
    else if (list.length === 3) tripRanks.push(r);
    else if (list.length === 2) pairRanks.push(r);
  }
  if (tripRanks.length !== 1 || pairRanks.length + quadRanks.length * 2 !== 5) {
    return { ok: false, qCnt: 0, layout: null };
  }
  quadRanks.sort((a, b) => b - a);
  pairRanks.sort((a, b) => b - a);
  const trip = byRank.get(tripRanks[0])!;
  let head: Card[] = [];
  let mid: Card[] = [];
  let tail: Card[] = [];
  if (quadRanks.length === 0) {
    const [p1, p2, p3, p4, p5] = pairRanks.map((r) => byRank.get(r)!);
    tail = [...trip, ...p1];
    mid = [...p2, ...p3, p5[0]];
    head = [...p4, p5[1]];
  } else if (quadRanks.length === 1) {
    const q1 = byRank.get(quadRanks[0])!;
    const [p1, p2, p3] = pairRanks.map((r) => byRank.get(r)!);
    tail = [...q1, p3[0]];
    mid = [...trip, ...p1];
    head = [...p2, p3[1]];
  } else if (quadRanks.length === 2) {
    const [q1, q2] = quadRanks.map((r) => byRank.get(r)!);
    const p1 = byRank.get(pairRanks[0])!;
    tail = [...q1, p1[0]];
    mid = [...q2, p1[1]];
    head = [...trip];
  } else {
    return { ok: false, qCnt: 0, layout: null };
  }
  if (isFoulHand(head, mid, tail)) return { ok: false, qCnt: 0, layout: null };
  return { ok: true, qCnt: quadRanks.length, layout: { head, mid, tail } };
}

function layoutFoulFreeGeneral(sorted: Card[]): SSSLayout {
  let t5 = sorted.slice(0, 5);
  let m5 = sorted.slice(5, 10);
  const h3 = sorted.slice(10, 13);
  if (evaluate5CardTier(m5).scoreRank > evaluate5CardTier(t5).scoreRank) {
    [t5, m5] = [m5, t5];
  }
  return { head: h3, mid: m5, tail: t5 };
}

export function detectSSSAutoSpecialHandWithLayout(cards: Card[]): {
  special: SSSSpecialHand | null;
  layout: SSSLayout | null;
} {
  if (!cards || cards.length !== 13) return { special: null, layout: null };
  const sorted = sortSSSCardsDesc(cards);
  const byRank = new Set(sorted.map((c) => c.rank));
  const bySuit = new Set(sorted.map((c) => c.suit));
  if (byRank.size === 13 && bySuit.size === 1) {
    return {
      special: {
        type: 'supreme_dragon',
        name: '一条清龙',
        bonusWater: 52,
        desc: '同花2至A一条龙，直接通杀全场 (+52分)',
      },
      layout: { head: sorted.slice(10, 13), mid: sorted.slice(5, 10), tail: sorted.slice(0, 5) },
    };
  }
  if (byRank.size === 13) {
    return {
      special: {
        type: 'dragon',
        name: '一条龙',
        bonusWater: 26,
        desc: '2至A十三张通顺无重 (+26分)',
      },
      layout: layoutFoulFreeGeneral(sorted),
    };
  }
  const fpt = analyzeFivePairsOneTriplet(sorted);
  if (fpt.ok && fpt.layout) {
    return {
      special: {
        type: 'five_pairs_one_triplet',
        name: '五对三条',
        bonusWater: 6,
        desc:
          fpt.qCnt > 0
            ? '六对半(五对三条·带四条) · 点【免摆】+6分；按正常开牌比水则依实际三道计分'
            : '六对半(五对三条) (+6分)',
      },
      layout: fpt.layout,
    };
  }
  const shp = analyzeSixAndHalfPairs(sorted);
  if (shp.ok && shp.layout) {
    return {
      special: {
        type: 'six_and_half_pairs',
        name: '六对半',
        bonusWater: 6,
        desc:
          shp.qCnt > 0
            ? '六对半(含四条) · 点【免摆】+6分；按正常开牌比水则依实际三道计分'
            : '六对半 (六对一单) (+6分)',
      },
      layout: shp.layout,
    };
  }
  return { special: null, layout: null };
}

export function detectSSSArrangedSpecialHand(head: Card[], mid: Card[], tail: Card[]): SSSSpecialHand | null {
  if (head.length !== 3 || mid.length !== 5 || tail.length !== 5) return null;
  if (is3CardFlush(head) && is5CardFlush(mid) && is5CardFlush(tail)) {
    return {
      type: 'three_flushes',
      name: '三同花',
      bonusWater: 6,
      desc: '头中尾三道各成同花 (+6分)',
    };
  }
  if (is3CardStraight(head) && is5CardStraight(mid) && is5CardStraight(tail)) {
    return {
      type: 'three_straights',
      name: '三顺子',
      bonusWater: 6,
      desc: '头中尾三道皆为顺子 (+6分)',
    };
  }
  return null;
}

export function detectSSSSpecialHandForLayout(head: Card[], mid: Card[], tail: Card[]): SSSSpecialHand | null {
  const all = [...head, ...mid, ...tail];
  const { special } = detectSSSAutoSpecialHandWithLayout(all);
  if (special) return special;
  return detectSSSArrangedSpecialHand(head, mid, tail);
}

function evaluateSSSLayoutFitness(head: Card[], mid: Card[], tail: Card[]): number {
  if (isFoulHand(head, mid, tail)) return -1_000_000_000;
  const hEval = evaluate3CardTier(head);
  const mEval = evaluate5CardTier(mid);
  const tEval = evaluate5CardTier(tail);
  const hb = getSSSTierBonusWater('head', hEval).water;
  const mb = getSSSTierBonusWater('mid', mEval).water;
  const tb = getSSSTierBonusWater('tail', tEval).water;

  let score = hb * 3000 + mb * 2500 + tb * 2000;
  if (hEval.type === 'triplet') {
    score += 4200 + head[0].rank * 40;
  } else if (hEval.type === 'pair') {
    score += 1800 + ((hEval.scoreRank % sssMultCat) / sssMultR1) * 30;
  } else {
    score += head[0].rank * 18;
  }
  const mCat = Math.floor(mEval.scoreRank / sssMultCat);
  score += mCat * 1200 + ((mEval.scoreRank % sssMultCat) / sssMultR1) * 15;
  const tCat = Math.floor(tEval.scoreRank / sssMultCat);
  score += tCat * 900 + ((tEval.scoreRank % sssMultCat) / sssMultR1) * 10;
  return score;
}

export function autoArrangeThirteen(cards: Card[]): SSSLayout {
  if (!cards || cards.length !== 13) return { head: cards || [], mid: [], tail: [] };
  const sorted = sortSSSCardsDesc(cards);
  const { special, layout } = detectSSSAutoSpecialHandWithLayout(sorted);
  if (special) {
    if (layout && !isFoulHand(layout.head, layout.mid, layout.tail)) {
      return { ...layout, specialHand: special };
    }
    return {
      head: sorted.slice(10, 13),
      mid: sorted.slice(5, 10),
      tail: sorted.slice(0, 5),
      specialHand: special,
    };
  }

  let bestScore = -1e18;
  let bestHead: Card[] = [];
  let bestMid: Card[] = [];
  let bestTail: Card[] = [];
  const tail: Card[] = new Array(5);
  const mid: Card[] = new Array(5);
  const rem8: Card[] = new Array(8);
  const head: Card[] = new Array(3);

  for (const c13 of sssCombos13_5) {
    tail[0] = sorted[c13[0]];
    tail[1] = sorted[c13[1]];
    tail[2] = sorted[c13[2]];
    tail[3] = sorted[c13[3]];
    tail[4] = sorted[c13[4]];
    const tEval = evaluate5CardTier(tail);
    if (tEval.scoreRank < 2 * sssMultCat && bestScore > 0) continue;

    let ri = 0;
    let ci = 0;
    for (let i = 0; i < 13; i++) {
      if (ci < 5 && c13[ci] === i) {
        ci++;
        continue;
      }
      rem8[ri++] = sorted[i];
    }
    for (const c8 of sssCombos8_5) {
      mid[0] = rem8[c8[0]];
      mid[1] = rem8[c8[1]];
      mid[2] = rem8[c8[2]];
      mid[3] = rem8[c8[3]];
      mid[4] = rem8[c8[4]];
      let hi = 0;
      let mi = 0;
      for (let i = 0; i < 8; i++) {
        if (mi < 5 && c8[mi] === i) {
          mi++;
          continue;
        }
        head[hi++] = rem8[i];
      }
      const fit = evaluateSSSLayoutFitness(head, mid, tail);
      if (fit > bestScore) {
        bestScore = fit;
        bestHead = [...head];
        bestMid = [...mid];
        bestTail = [...tail];
      }
    }
  }
  if (bestHead.length !== 3) {
    return { head: sorted.slice(10, 13), mid: sorted.slice(5, 10), tail: sorted.slice(0, 5) };
  }
  return { head: bestHead, mid: bestMid, tail: bestTail };
}

function breakSpecialHandTie(p1: SSSPlayerPrep, p2: SSSPlayerPrep): number {
  const spA = p1.specialHand;
  const spB = p2.specialHand;
  if (!spA || !spB) return 0;

  if (spA.type !== spB.type || spA.type === 'three_flushes' || spA.type === 'three_straights') {
    let layA: SSSLayout = { head: p1.head, mid: p1.mid, tail: p1.tail };
    if (spA.type !== 'three_flushes' && spA.type !== 'three_straights') {
      const rec = detectSSSAutoSpecialHandWithLayout(p1.allCards).layout;
      if (rec) layA = rec;
    }
    let layB: SSSLayout = { head: p2.head, mid: p2.mid, tail: p2.tail };
    if (spB.type !== 'three_flushes' && spB.type !== 'three_straights') {
      const rec = detectSSSAutoSpecialHandWithLayout(p2.allCards).layout;
      if (rec) layB = rec;
    }
    const aT = evaluate5CardTier(layA.tail).scoreRank;
    const bT = evaluate5CardTier(layB.tail).scoreRank;
    if (aT !== bT) return aT > bT ? 1 : -1;
    const aM = evaluate5CardTier(layA.mid).scoreRank;
    const bM = evaluate5CardTier(layB.mid).scoreRank;
    if (aM !== bM) return aM > bM ? 1 : -1;
    const aH = evaluate3CardTier(layA.head).scoreRank;
    const bH = evaluate3CardTier(layB.head).scoreRank;
    if (aH !== bH) return aH > bH ? 1 : -1;
    return 0;
  }

  if (spA.type === 'six_and_half_pairs' || spA.type === 'five_pairs_one_triplet') {
    const extractGroups = (list: Card[]) => {
      const byRank = new Map<number, Card[]>();
      for (const c of list) {
        const arr = byRank.get(c.rank) ?? [];
        arr.push(c);
        byRank.set(c.rank, arr);
      }
      const quads: number[] = [];
      let trip = 0;
      const pairs: number[] = [];
      let single: Card | null = null;
      for (const [r, cs] of byRank.entries()) {
        if (cs.length === 4) quads.push(r);
        else if (cs.length === 3) trip = r;
        else if (cs.length === 2) pairs.push(r);
        else if (cs.length === 1) single = cs[0];
      }
      quads.sort((a, b) => b - a);
      pairs.sort((a, b) => b - a);
      return { quads, trip, pairs, single, byRank };
    };
    const maxSuit = (cs: Card[] | undefined) => Math.max(0, ...(cs || []).map((c) => c.suitVal));
    const g1 = extractGroups(p1.allCards);
    const g2 = extractGroups(p2.allCards);
    for (let i = 0; i < g1.quads.length && i < g2.quads.length; i++) {
      if (g1.quads[i] !== g2.quads[i]) return g1.quads[i] > g2.quads[i] ? 1 : -1;
    }
    if (g1.trip !== g2.trip) return g1.trip > g2.trip ? 1 : -1;
    if (g1.trip > 0) {
      const ms1 = maxSuit(g1.byRank.get(g1.trip));
      const ms2 = maxSuit(g2.byRank.get(g2.trip));
      if (ms1 !== ms2) return ms1 > ms2 ? 1 : -1;
    }
    for (let i = 0; i < g1.pairs.length && i < g2.pairs.length; i++) {
      if (g1.pairs[i] !== g2.pairs[i]) return g1.pairs[i] > g2.pairs[i] ? 1 : -1;
      const ms1 = maxSuit(g1.byRank.get(g1.pairs[i]));
      const ms2 = maxSuit(g2.byRank.get(g2.pairs[i]));
      if (ms1 !== ms2) return ms1 > ms2 ? 1 : -1;
    }
    if (g1.single && g2.single) {
      if (g1.single.rank !== g2.single.rank) return g1.single.rank > g2.single.rank ? 1 : -1;
      if (g1.single.suitVal !== g2.single.suitVal) return g1.single.suitVal > g2.single.suitVal ? 1 : -1;
    }
    return 0;
  }

  const sa = sortSSSCardsDesc(p1.allCards);
  const sb = sortSSSCardsDesc(p2.allCards);
  for (let i = 0; i < sa.length && i < sb.length; i++) {
    if (sa[i].rank !== sb[i].rank) return sa[i].rank > sb[i].rank ? 1 : -1;
  }
  for (let i = 0; i < sa.length && i < sb.length; i++) {
    if (sa[i].suitVal !== sb[i].suitVal) return sa[i].suitVal > sb[i].suitVal ? 1 : -1;
  }
  return 0;
}

export function prepareSSSPlayer(seat: number, name: string, sub: ShisanshuiSubmission): SSSPlayerPrep {
  let head: Card[] = [];
  let mid: Card[] = [];
  let tail: Card[] = [];
  if (sub.tiers) {
    head = sub.tiers.head;
    mid = sub.tiers.mid;
    tail = sub.tiers.tail;
  } else if (sub.rawTiers) {
    head = sub.rawTiers.front;
    mid = sub.rawTiers.mid;
    tail = sub.rawTiers.back;
  }
  const allCards = [...head, ...mid, ...tail];
  const sp = sub.isSpecial ? detectSSSSpecialHandForLayout(head, mid, tail) : null;
  const headEval = evaluate3CardTier(head);
  const midEval = evaluate5CardTier(mid);
  const tailEval = evaluate5CardTier(tail);
  const foul = sp === null && isFoulHand(head, mid, tail);
  return {
    seat,
    name,
    head,
    mid,
    tail,
    allCards,
    isFoul: foul,
    isSpecial: sp !== null,
    specialHand: sp,
    headEval,
    midEval,
    tailEval,
  };
}

export function compareTwoSSSPlayers(
  p1: SSSPlayerPrep,
  p2: SSSPlayerPrep,
): { netWater: number; isShot: boolean; shotBy: boolean; details: string[] } {
  if (p1.specialHand || p2.specialHand) {
    if (p1.specialHand && !p2.specialHand) {
      const w = p1.specialHand.bonusWater;
      return { netWater: w, isShot: false, shotBy: false, details: [`${p1.specialHand.name} 通杀 (+${w}水)`] };
    }
    if (p2.specialHand && !p1.specialHand) {
      const w = p2.specialHand.bonusWater;
      return { netWater: -w, isShot: false, shotBy: false, details: [`被对手 ${p2.specialHand.name} 击败 (-${w}水)`] };
    }
    if (p1.specialHand && p2.specialHand) {
      if (p1.specialHand.bonusWater > p2.specialHand.bonusWater) {
        const diff = p1.specialHand.bonusWater - p2.specialHand.bonusWater;
        return {
          netWater: diff,
          isShot: false,
          shotBy: false,
          details: [`${p1.specialHand.name} 压制 ${p2.specialHand.name} (净差+${diff}水)`],
        };
      }
      if (p2.specialHand.bonusWater > p1.specialHand.bonusWater) {
        const diff = p2.specialHand.bonusWater - p1.specialHand.bonusWater;
        return {
          netWater: -diff,
          isShot: false,
          shotBy: false,
          details: [`${p2.specialHand.name} 压制 ${p1.specialHand.name} (净差-${diff}水)`],
        };
      }
      const tie = breakSpecialHandTie(p1, p2);
      if (tie > 0) {
        const w = p1.specialHand.bonusWater;
        return { netWater: w, isShot: false, shotBy: false, details: [`同特殊牌型比大胜出 (+${w}水)`] };
      }
      if (tie < 0) {
        const w = p2.specialHand.bonusWater;
        return { netWater: -w, isShot: false, shotBy: false, details: [`同特殊牌型比大落败 (-${w}水)`] };
      }
      return { netWater: 0, isShot: false, shotBy: false, details: ['同特殊牌型平水 (0水)'] };
    }
  }

  if (p1.isFoul && p2.isFoul) {
    return { netWater: 0, isShot: false, shotBy: false, details: ['双方相公倒水互免 (0水)'] };
  }
  if (p1.isFoul) {
    const hb = getSSSTierBonusWater('head', p2.headEval).water;
    const mb = getSSSTierBonusWater('mid', p2.midEval).water;
    const tb = getSSSTierBonusWater('tail', p2.tailEval).water;
    const loss = 6 + hb + mb + tb;
    return { netWater: -loss, isShot: false, shotBy: true, details: [`己方倒水相公被通打 (-${loss}水)`] };
  }
  if (p2.isFoul) {
    const hb = getSSSTierBonusWater('head', p1.headEval).water;
    const mb = getSSSTierBonusWater('mid', p1.midEval).water;
    const tb = getSSSTierBonusWater('tail', p1.tailEval).water;
    const gain = 6 + hb + mb + tb;
    return { netWater: gain, isShot: true, shotBy: false, details: [`对手倒水相公全收打枪 (+${gain}水)`] };
  }

  let rawBase = 0;
  let rawBonus = 0;
  let p1Wins = 0;
  let p2Wins = 0;
  const details: string[] = [];

  const cmpTier = (tier: 'head' | 'mid' | 'tail', tierCN: string, e1: SSSEvaluatedTier, e2: SSSEvaluatedTier) => {
    if (e1.scoreRank > e2.scoreRank) {
      const nb = Math.max(0, getSSSTierBonusWater(tier, e1).water - getSSSTierBonusWater(tier, e2).water);
      rawBase++;
      rawBonus += nb;
      p1Wins++;
      details.push(`${tierCN}胜 ${e1.detailLabel} (+${1 + nb})`);
    } else if (e2.scoreRank > e1.scoreRank) {
      const nb = Math.max(0, getSSSTierBonusWater(tier, e2).water - getSSSTierBonusWater(tier, e1).water);
      rawBase--;
      rawBonus -= nb;
      p2Wins++;
      details.push(`${tierCN}负 ${e2.detailLabel} (-${1 + nb})`);
    } else {
      details.push(`${tierCN}打平 (0)`);
    }
  };

  cmpTier('head', '头道', p1.headEval, p2.headEval);
  cmpTier('mid', '中道', p1.midEval, p2.midEval);
  cmpTier('tail', '尾道', p1.tailEval, p2.tailEval);

  const rawWater = rawBase + rawBonus;
  let isShot = false;
  let shotBy = false;
  let multiplier = 1;
  if (p1Wins === 3) {
    isShot = true;
    multiplier = 2;
    details.push(`🔫 打枪三道全胜总水数翻倍 (${rawWater}×2=${rawWater * 2})！`);
  } else if (p2Wins === 3) {
    shotBy = true;
    multiplier = 2;
    details.push(`💥 被对手三道打枪总水数翻倍 (${rawWater}×2=${rawWater * 2})！`);
  }
  return { netWater: rawWater * multiplier, isShot, shotBy, details };
}

export function settleAllSSSPlayers(preps: SSSPlayerPrep[], pointValuePerWater: number): SSSPlayerResult[] {
  const n = preps.length;
  const pairNet: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  const pairShot: boolean[][] = Array.from({ length: n }, () => new Array(n).fill(false));
  const pairShotBy: boolean[][] = Array.from({ length: n }, () => new Array(n).fill(false));
  const pairDetails: string[][][] = Array.from({ length: n }, () => Array.from({ length: n }, () => []));
  const shotCounts = new Array(n).fill(0);

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const cmp = compareTwoSSSPlayers(preps[i], preps[j]);
      pairNet[i][j] = cmp.netWater;
      pairNet[j][i] = -cmp.netWater;
      pairShot[i][j] = cmp.isShot;
      pairShotBy[i][j] = cmp.shotBy;
      pairShot[j][i] = cmp.shotBy;
      pairShotBy[j][i] = cmp.isShot;
      pairDetails[i][j] = cmp.details;
      pairDetails[j][i] = cmp.details;
      if (cmp.isShot) shotCounts[i]++;
      if (cmp.shotBy) shotCounts[j]++;
    }
  }

  let grandSlamIdx = -1;
  for (let i = 0; i < n; i++) {
    if (n >= 4 && shotCounts[i] === n - 1 && !preps[i].isFoul) {
      grandSlamIdx = i;
      break;
    }
  }
  if (grandSlamIdx >= 0) {
    for (let j = 0; j < n; j++) {
      if (j === grandSlamIdx) continue;
      pairNet[grandSlamIdx][j] *= 2;
      pairNet[j][grandSlamIdx] *= 2;
    }
  }

  const results: SSSPlayerResult[] = [];
  for (let i = 0; i < n; i++) {
    let totalWater = 0;
    const matchups: SSSMatchupSummary[] = [];
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      totalWater += pairNet[i][j];
      matchups.push({
        againstSeat: preps[j].seat,
        againstName: preps[j].name,
        netWater: pairNet[i][j],
        isShot: pairShot[i][j],
        shotBy: pairShotBy[i][j],
        details: pairDetails[i][j],
      });
    }
    const tags: string[] = [];
    if (preps[i].isFoul) tags.push('倒水相公');
    if (preps[i].specialHand) tags.push(preps[i].specialHand!.name);
    if (grandSlamIdx === i) tags.push('🏆 全垒打通杀 (×2)');
    else if (shotCounts[i] > 0) tags.push(`🔫 打枪 ${shotCounts[i]} 家`);

    results.push({
      seat: preps[i].seat,
      name: preps[i].name,
      totalWater,
      scoreDelta: totalWater * pointValuePerWater,
      ratingDelta: Math.round(totalWater * 2.5),
      isFoul: preps[i].isFoul,
      isSpecial: preps[i].isSpecial,
      specialHand: preps[i].specialHand,
      isGrandSlam: grandSlamIdx === i,
      shotCount: shotCounts[i],
      headEval: preps[i].headEval,
      midEval: preps[i].midEval,
      tailEval: preps[i].tailEval,
      head: preps[i].head,
      mid: preps[i].mid,
      tail: preps[i].tail,
      matchups,
      summaryTags: tags,
    });
  }
  return results;
}

export function getSSSTotalSeats(room: RoomState): number {
  if (room.maxPlayers === 8) return 8;
  if (room.sceneMode === 'eight-realtime' || room.sceneMode === 'eight-booking') return 8;
  if (room.deal?.deckCount === 2) return 8;
  return 4;
}

export function settleShisanshuiRound(hub: EngineHubBridge, room: RoomState, isTimeout: boolean): void {
  if (!room.boardState || room.boardState.phase === 'ended') return;
  const bs = room.boardState;
  if (!bs.shisanshuiSubmissions) bs.shisanshuiSubmissions = {};
  const totalSeats = getSSSTotalSeats(room);

  for (let s = 0; s < totalSeats; s++) {
    if (!bs.shisanshuiSubmissions[String(s)]) {
      const hand = room.deal?.seatCards?.[s] ?? [];
      const lay = autoArrangeThirteen(hand);
      const hE = evaluate3CardTier(lay.head);
      const mE = evaluate5CardTier(lay.mid);
      const tE = evaluate5CardTier(lay.tail);
      bs.shisanshuiSubmissions[String(s)] = {
        seat: s,
        tiers: { head: lay.head, mid: lay.mid, tail: lay.tail },
        rawTiers: {
          front: lay.head,
          mid: lay.mid,
          back: lay.tail,
          frontLabel: hE.name,
          midLabel: mE.name,
          backLabel: tE.name,
          specialHand: lay.specialHand ?? null,
        },
        isSpecial: Boolean(lay.specialHand),
        autoSubmitted: true,
        submittedAt: nowMs(),
      };
    }
  }

  const preps: SSSPlayerPrep[] = [];
  for (let s = 0; s < totalSeats; s++) {
    const sub = bs.shisanshuiSubmissions[String(s)];
    const pl = room.players.find((p) => p.seat === s && p.name);
    const pName = pl ? pl.name : `牌友${s + 1}`;
    preps.push(prepareSSSPlayer(s, pName, sub));
  }

  const results = settleAllSSSPlayers(preps, 1);
  let winnerSeat: number | null = null;
  let bestWater = -999999;
  const coinsDelta = new Array(totalSeats).fill(0);
  const ratingDelta = new Array(totalSeats).fill(0);
  const netWaters = new Array(totalSeats).fill(0);
  const grandSlamSeats = new Array(totalSeats).fill(false);
  const perSeatOppResults: Record<number, Record<string, unknown>[]> = {};

  for (const r of results) {
    if (r.seat >= 0 && r.seat < totalSeats) {
      coinsDelta[r.seat] = r.scoreDelta;
      ratingDelta[r.seat] = r.ratingDelta;
      netWaters[r.seat] = r.totalWater;
      grandSlamSeats[r.seat] = r.isGrandSlam;
      if (r.totalWater > bestWater) {
        bestWater = r.totalWater;
        winnerSeat = r.seat;
      }
      perSeatOppResults[r.seat] = r.matchups.map((m) => ({
        seat: m.againstSeat,
        name: m.againstName,
        netWater: m.netWater,
        isShot: m.isShot,
        shotBy: m.shotBy,
        isFoulOpp: preps[m.againstSeat]?.isFoul ?? false,
        isFoulMe: preps[r.seat]?.isFoul ?? false,
        summary: m.details[0] ?? '',
        specialMe: r.specialHand ?? null,
        specialOpp: preps[m.againstSeat]?.specialHand ?? null,
      }));
    }
  }

  const settlementPayload = {
    netWaters,
    grandSlamSeats,
    perSeatOppResults,
    results,
    winnerSeat,
    coinsDelta,
    ratingDelta,
    totalSeats,
    settledAt: nowMs(),
  };

  bs.phase = 'ended';
  bs.winnerSeat = winnerSeat;
  bs.shisanshuiSettlement = settlementPayload;
  bs.settlement = settlementPayload;
  bs.actionSeq++;
  bs.updatedAt = nowMs();
  room.status = 'finished';

  hub.settleRoomCoins(room, coinsDelta, 'shisanshui', ratingDelta);
  hub.resetSceneRoomReady(room.id);

  const evt: Record<string, unknown> = {
    action: 'shisanshui_all_submitted',
    submissions: bs.shisanshuiSubmissions,
    settlement: settlementPayload,
    shisanshuiSettlement: settlementPayload,
    winner: winnerSeat,
  };
  if (isTimeout) evt.timeout = true;

  hub.sendSanitizedToRoom(room, () => ({
    type: 'game_event',
    roomId: room.id,
    event: evt,
    payload: evt,
    moveCount: room.moveCount,
    boardState: bs,
  }));
  hub.scheduleSnapshot();
}

export function canonicalizeSSSCardsFromHand(
  hand: Card[],
  tiers?: SSSTiers,
  rawTiers?: SSSRawTiers,
): { head: Card[]; mid: Card[]; tail: Card[]; ok: boolean } {
  if (!hand || hand.length !== 13) return { head: [], mid: [], tail: [], ok: false };
  const head = tiers ? tiers.head : rawTiers?.front || [];
  const mid = tiers ? tiers.mid : rawTiers?.mid || [];
  const tail = tiers ? tiers.tail : rawTiers?.back || [];
  if (head.length !== 3 || mid.length !== 5 || tail.length !== 5) {
    return { head: [], mid: [], tail: [], ok: false };
  }
  const pool = new Map<string, Card[]>();
  for (const c of hand) {
    if (!c.id || c.hidden) return { head: [], mid: [], tail: [], ok: false };
    const arr = pool.get(c.id) ?? [];
    arr.push(c);
    pool.set(c.id, arr);
  }
  const takeCanonical = (list: Card[]): Card[] | null => {
    const out: Card[] = [];
    for (const c of list) {
      const avail = pool.get(c.id);
      if (!avail || avail.length === 0) return null;
      out.push(avail.shift()!);
    }
    return out;
  };
  const cHead = takeCanonical(head);
  const cMid = takeCanonical(mid);
  const cTail = takeCanonical(tail);
  if (!cHead || !cMid || !cTail) return { head: [], mid: [], tail: [], ok: false };
  return { head: cHead, mid: cMid, tail: cTail, ok: true };
}

function sendSSSReject(hub: EngineHubBridge, sender: unknown, room: RoomState, seat: number, reason: string, message: string): void {
  if (!sender) return;
  const evt = {
    action: 'shisanshui_submit_rejected',
    reason,
    message,
  };
  hub.sendToConn(sender, {
    type: 'game_event',
    roomId: room.id,
    seat,
    event: evt,
    payload: evt,
    boardState: sanitizeBoardStateForSeat(room.boardState, 'shisanshui', seat),
  });
}

export function handleShisanshuiGameMove(
  hub: EngineHubBridge,
  sender: unknown,
  room: RoomState,
  seat: number,
  payloadMap: Record<string, unknown>,
): void {
  if (!room.boardState || room.boardState.phase !== 'playing') return;
  const bs = room.boardState;
  if (!bs.shisanshuiSubmissions) bs.shisanshuiSubmissions = {};
  const totalSeats = getSSSTotalSeats(room);
  if (seat < 0 || seat >= totalSeats) return;
  if (bs.shisanshuiSubmissions[String(seat)]) return;

  let tiers = payloadMap.tiers as SSSTiers | undefined;
  let rawTiers = payloadMap.rawTiers as SSSRawTiers | undefined;
  if (tiers && (tiers.head?.length !== 3 || tiers.mid?.length !== 5 || tiers.tail?.length !== 5)) {
    tiers = undefined;
  }
  if (rawTiers && (rawTiers.front?.length !== 3 || rawTiers.mid?.length !== 5 || rawTiers.back?.length !== 5)) {
    rawTiers = undefined;
  }
  if (!tiers && rawTiers) {
    tiers = { head: rawTiers.front, mid: rawTiers.mid, tail: rawTiers.back };
  }
  if (!rawTiers && tiers) {
    rawTiers = { front: tiers.head, mid: tiers.mid, back: tiers.tail };
  }
  if (!tiers) {
    sendSSSReject(hub, sender, room, seat, 'invalid_count', '三道摆牌张数必须为 3 / 5 / 5');
    return;
  }

  const hand = room.deal?.seatCards?.[seat];
  if (!hand || hand.length !== 13) {
    sendSSSReject(hub, sender, room, seat, 'deal_not_ready', '未找到本席位的服务器发牌数据');
    return;
  }
  const canon = canonicalizeSSSCardsFromHand(hand, tiers, rawTiers);
  if (!canon.ok) {
    sendSSSReject(hub, sender, room, seat, 'invalid_cards', '所提交牌组与服务器所发手牌不符');
    return;
  }
  tiers = { head: canon.head, mid: canon.mid, tail: canon.tail };
  rawTiers = {
    ...(rawTiers || {}),
    front: canon.head,
    mid: canon.mid,
    back: canon.tail,
  };

  const wantsSpecial = Boolean(payloadMap.isSpecial);
  let serverSpecial: SSSSpecialHand | null = null;
  if (wantsSpecial) {
    serverSpecial = detectSSSSpecialHandForLayout(tiers.head, tiers.mid, tiers.tail);
    if (!serverSpecial) {
      sendSSSReject(hub, sender, room, seat, 'invalid_special', '当前牌型不满足免摆特殊牌型条件，请调整后或选择开牌比水提交');
      return;
    }
  }
  if (!serverSpecial && isFoulHand(tiers.head, tiers.mid, tiers.tail)) {
    sendSSSReject(hub, sender, room, seat, 'foul_hand', '当前摆牌倒水相公（尾道需 >= 中道 >= 头道），请调整后提交');
    return;
  }

  const hE = evaluate3CardTier(tiers.head);
  const mE = evaluate5CardTier(tiers.mid);
  const tE = evaluate5CardTier(tiers.tail);
  rawTiers.frontLabel = hE.name;
  rawTiers.midLabel = mE.name;
  rawTiers.backLabel = tE.name;
  rawTiers.specialHand = serverSpecial;

  const autoSubmitted = Boolean(payloadMap.autoSubmitted);
  bs.shisanshuiSubmissions[String(seat)] = {
    seat,
    tiers,
    rawTiers,
    isSpecial: Boolean(serverSpecial),
    autoSubmitted,
    submittedAt: nowMs(),
  };

  room.moveCount++;
  bs.moveCount = room.moveCount;
  bs.actionSeq++;
  bs.updatedAt = nowMs();

  const submittedCount = Object.keys(bs.shisanshuiSubmissions).length;
  const evt = {
    action: 'shisanshui_submit_hand',
    seat,
    submittedCount,
    targetCount: totalSeats,
    isSpecial: Boolean(serverSpecial),
    autoSubmitted,
  };
  hub.sendSanitizedToRoom(room, (rSeat) => ({
    type: 'game_event',
    roomId: room.id,
    seat,
    event: evt,
    payload: evt,
    moveCount: room.moveCount,
    boardState: sanitizeBoardStateForSeat(bs, 'shisanshui', rSeat),
  }));

  if (submittedCount >= totalSeats) {
    settleShisanshuiRound(hub, room, false);
  } else {
    hub.scheduleSnapshot();
  }
}

export function tickShisanshuiRoom(hub: EngineHubBridge, room: RoomState, now: number): void {
  if (!room.boardState || room.boardState.phase !== 'playing') return;
  const bs = room.boardState;
  if (!bs.shisanshuiSubmissions) bs.shisanshuiSubmissions = {};
  const totalSeats = getSSSTotalSeats(room);
  const submittedCount = Object.keys(bs.shisanshuiSubmissions).length;
  if (submittedCount >= totalSeats) {
    settleShisanshuiRound(hub, room, false);
    return;
  }
  let onlyAutoRemaining = submittedCount > 0;
  if (onlyAutoRemaining) {
    for (let s = 0; s < totalSeats; s++) {
      if (bs.shisanshuiSubmissions[String(s)]) continue;
      const pl = room.players.find((p) => p.seat === s);
      const isAutoSeat =
        (pl && (pl.isAutoManaged || pl.isDisconnected || isBotLikePlayer(pl))) ||
        Boolean(bs.autoManagedSeats?.[s]);
      if (pl && !isAutoSeat) {
        onlyAutoRemaining = false;
        break;
      }
    }
  }
  if (onlyAutoRemaining || (room.lastTurnTs && room.lastTurnTs > 0 && now - room.lastTurnTs > 90_000)) {
    room.lastTurnTs = now;
    settleShisanshuiRound(hub, room, !onlyAutoRemaining);
  }
}

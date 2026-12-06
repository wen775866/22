import { cryptoShuffle } from './security.ts';
import {
  type AuthoritativeBoardState,
  type Card,
  type ExtraBoardState,
  type RoomDeal,
  type RoomState,
  type ScenePlayer,
  type YansanCombo,
  type YansanSettlement,
  cloneJson,
  nowMs,
  randomHex,
} from './types.ts';

export interface EngineHubBridge {
  sendToConn: (conn: unknown, payload: Record<string, unknown>) => void;
  sendSanitizedToRoom: (
    room: RoomState,
    buildPayload: (seat: number, player: ScenePlayer) => Record<string, unknown> | null,
  ) => void;
  settleRoomCoins: (room: RoomState, deltas: number[], gameType: string, ratingDeltas: number[]) => void;
  resetSceneRoomReady: (roomId: string) => void;
  setRoomLastWinnerSeat: (roomId: string, seat: number | null) => void;
  scheduleSnapshot: () => void;
}

export function getYansanRankLabel(rank: number): string {
  switch (rank) {
    case 15:
      return '2';
    case 14:
      return 'A';
    case 13:
      return 'K';
    case 12:
      return 'Q';
    case 11:
      return 'J';
    default:
      return String(rank);
  }
}

export function getYansanRankWeight(rank: number): number {
  switch (rank) {
    case 3:
      return 13;
    case 15:
      return 12;
    case 14:
      return 11;
    case 13:
      return 10;
    case 12:
      return 9;
    case 11:
      return 8;
    case 10:
      return 7;
    case 9:
      return 6;
    case 8:
      return 5;
    case 7:
      return 4;
    case 6:
      return 3;
    case 5:
      return 2;
    case 4:
      return 1;
    default:
      return 0;
  }
}

export function getYansanCardPower(c: Card): number {
  return getYansanRankWeight(c.rank) * 10 + c.suitVal;
}

export function sortYansanCardsDesc(cards: Card[]): Card[] {
  return [...cards].sort((a, b) => getYansanCardPower(b) - getYansanCardPower(a));
}

export function getYansanComboLabel(c: YansanCombo | null | undefined): string {
  if (!c) return '';
  const rLabel = getYansanRankLabel(c.rank);
  const suit = c.cards?.[0]?.suit ?? '';
  switch (c.type) {
    case 'single':
      return `单张 ${suit}${rLabel}`;
    case 'pair':
      return `对${rLabel}`;
    case 'triplet':
      return `三条 ${rLabel}`;
    case '5_card':
      switch (c.comboTier) {
        case 5:
          return `同花顺 (${suit})`;
        case 4:
          return `四带一 (${rLabel})`;
        case 3:
          return `俘虏/葫芦 (${rLabel})`;
        case 2:
          return `同花 (${suit}${rLabel})`;
        default:
          return `顺子 (至${rLabel})`;
      }
    default:
      return c.label || '组合牌';
  }
}

export function createYansanDeal(sceneMode: string): RoomDeal {
  const suits = [
    { sym: '♠', val: 4, red: false },
    { sym: '♥', val: 3, red: true },
    { sym: '♣', val: 2, red: false },
    { sym: '♦', val: 1, red: true },
  ];
  const ranks = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  const deck: Card[] = [];
  for (const s of suits) {
    for (const r of ranks) {
      const lbl = getYansanRankLabel(r);
      deck.push({
        id: `${lbl}-${s.sym}`,
        rank: r,
        suitVal: s.val,
        label: lbl,
        suit: s.sym,
        isRed: s.red,
      });
    }
  }
  cryptoShuffle(deck);

  const seatCards: Record<number, Card[]> = { 0: [], 1: [], 2: [], 3: [] };
  deck.forEach((c, idx) => {
    seatCards[idx % 4].push(c);
  });

  let starterSeat = 0;
  let spade3Seat = 0;
  let spadeASeat = 0;
  const initSeats: Card[][] = [];
  for (let s = 0; s < 4; s++) {
    const sorted = sortYansanCardsDesc(seatCards[s]);
    seatCards[s] = sorted;
    initSeats[s] = cloneJson(sorted);
    for (const c of sorted) {
      if (c.rank === 4 && c.suit === '♦') starterSeat = s;
      if (c.rank === 3 && c.suit === '♠') spade3Seat = s;
      if (c.rank === 14 && c.suit === '♠') spadeASeat = s;
    }
  }

  return {
    gameType: 'yansan',
    sceneMode,
    dealId: `ys-${nowMs() & 0x7fffffff}-${randomHex(3)}`,
    deckCount: 1,
    starterSeat,
    spade3Seat,
    spadeASeat,
    deck,
    seatCards,
    initialSeatCards: initSeats,
    createdAt: nowMs(),
  };
}

export function recognizeYansanCombo(cards: Card[]): YansanCombo | null {
  if (!cards || cards.length === 0) return null;
  const sorted = sortYansanCardsDesc(cards);
  const count = sorted.length;
  const rankCounts = new Map<number, number>();
  for (const c of sorted) {
    rankCounts.set(c.rank, (rankCounts.get(c.rank) ?? 0) + 1);
  }

  let result: YansanCombo | null = null;
  if (count === 1) {
    result = {
      type: 'single',
      rank: sorted[0].rank,
      suitVal: sorted[0].suitVal,
      length: 1,
      cards: sorted,
    };
  } else if (count === 2 && rankCounts.size === 1) {
    const highSuit = Math.max(...sorted.map((c) => c.suitVal));
    result = {
      type: 'pair',
      rank: sorted[0].rank,
      suitVal: highSuit,
      length: 2,
      cards: sorted,
    };
  } else if (count === 3 && rankCounts.size === 1) {
    result = {
      type: 'triplet',
      rank: sorted[0].rank,
      length: 3,
      cards: sorted,
    };
  } else if (count === 5) {
    const isFlush = sorted.every((c) => c.suit === sorted[0].suit);
    const ranks = sorted.map((c) => c.rank).sort((a, b) => a - b);
    let isNormalSeq = true;
    let hasTwo = false;
    for (let i = 0; i < 5; i++) {
      if (ranks[i] === 15) hasTwo = true;
      if (i > 0 && ranks[i] !== ranks[i - 1] + 1) isNormalSeq = false;
    }
    if (hasTwo) isNormalSeq = false;
    const isA2345 = ranks[0] === 3 && ranks[1] === 4 && ranks[2] === 5 && ranks[3] === 14 && ranks[4] === 15;
    const is10JQKA = ranks[0] === 10 && ranks[1] === 11 && ranks[2] === 12 && ranks[3] === 13 && ranks[4] === 14;
    const isLegalStraight = (isNormalSeq || isA2345) && !is10JQKA;

    let fourRank = 0;
    let threeRank = 0;
    for (const [r, cnt] of rankCounts.entries()) {
      if (cnt === 4) fourRank = r;
      else if (cnt === 3) threeRank = r;
    }

    if (isFlush && isLegalStraight) {
      result = {
        type: '5_card',
        comboTier: 5,
        rank: sorted[0].rank,
        suitVal: sorted[0].suitVal,
        length: 5,
        cards: sorted,
        flushSuit: sorted[0].suitVal,
      };
    } else if (fourRank > 0) {
      result = {
        type: '5_card',
        comboTier: 4,
        rank: fourRank,
        length: 5,
        cards: sorted,
      };
    } else if (threeRank > 0 && rankCounts.size === 2) {
      result = {
        type: '5_card',
        comboTier: 3,
        rank: threeRank,
        length: 5,
        cards: sorted,
      };
    } else if (isFlush) {
      result = {
        type: '5_card',
        comboTier: 2,
        rank: sorted[0].rank,
        suitVal: sorted[0].suitVal,
        length: 5,
        cards: sorted,
        flushSuit: sorted[0].suitVal,
      };
    } else if (isLegalStraight) {
      result = {
        type: '5_card',
        comboTier: 1,
        rank: sorted[0].rank,
        suitVal: sorted[0].suitVal,
        length: 5,
        cards: sorted,
      };
    }
  }

  if (result) {
    result.primaryRank = getYansanRankWeight(result.rank);
    result.primarySuitVal = result.suitVal ?? 0;
    result.label = getYansanComboLabel(result);
  }
  return result;
}

export function canBeatYansanCombo(candidate: YansanCombo | null | undefined, target: YansanCombo | null | undefined): boolean {
  if (!candidate) return false;
  if (!target) return true;
  if (candidate.type !== target.type) return false;
  if (candidate.type === 'single' || candidate.type === 'pair') {
    const cw = getYansanRankWeight(candidate.rank);
    const tw = getYansanRankWeight(target.rank);
    if (cw !== tw) return cw > tw;
    return (candidate.suitVal ?? 0) > (target.suitVal ?? 0);
  }
  if (candidate.type === 'triplet') {
    return getYansanRankWeight(candidate.rank) > getYansanRankWeight(target.rank);
  }
  if (candidate.type === '5_card') {
    const ct = candidate.comboTier || 1;
    const tt = target.comboTier || 1;
    if (ct !== tt) return ct > tt;
    if (ct === 5 || ct === 2) {
      const cs = candidate.suitVal ?? 0;
      const ts = target.suitVal ?? 0;
      if (cs !== ts) return cs > ts;
      return getYansanRankWeight(candidate.rank) > getYansanRankWeight(target.rank);
    }
    if (ct === 4 || ct === 3) {
      return getYansanRankWeight(candidate.rank) > getYansanRankWeight(target.rank);
    }
    const cw = getYansanRankWeight(candidate.rank);
    const tw = getYansanRankWeight(target.rank);
    if (cw !== tw) return cw > tw;
    return (candidate.suitVal ?? 0) > (target.suitVal ?? 0);
  }
  return false;
}

function buildFullYansanDeckMap(playedCards: Card[], handCards: Card[]): Card[] {
  const used = new Set<string>();
  for (const c of playedCards) used.add(c.id);
  for (const c of handCards) used.add(c.id);
  const suits = [
    { sym: '♠', val: 4, red: false },
    { sym: '♥', val: 3, red: true },
    { sym: '♣', val: 2, red: false },
    { sym: '♦', val: 1, red: true },
  ];
  const rem: Card[] = [];
  for (const s of suits) {
    for (let r = 3; r <= 15; r++) {
      const lbl = getYansanRankLabel(r);
      const id = `${lbl}-${s.sym}`;
      if (!used.has(id)) {
        rem.push({ id, rank: r, suitVal: s.val, label: lbl, suit: s.sym, isRed: s.red });
      }
    }
  }
  return rem;
}

export function isYansanUnbeatableCombo(
  combo: YansanCombo | null | undefined,
  playedCards: Card[],
  handCards: Card[],
  maxOppCards?: number,
): boolean {
  if (!combo || !combo.cards || combo.cards.length === 0) return false;
  if (maxOppCards !== undefined && maxOppCards >= 0 && combo.cards.length > maxOppCards) return true;
  const allUnseen = buildFullYansanDeckMap(playedCards, handCards);

  if (combo.type === 'single') {
    const myPow = getYansanCardPower(combo.cards[0]);
    return !allUnseen.some((c) => getYansanCardPower(c) > myPow);
  }
  if (combo.type === 'pair') {
    const byRank = new Map<number, Card[]>();
    for (const c of allUnseen) {
      const list = byRank.get(c.rank) ?? [];
      list.push(c);
      byRank.set(c.rank, list);
    }
    for (const [rk, list] of byRank.entries()) {
      if (list.length < 2) continue;
      const maxSuit = Math.max(...list.map((c) => c.suitVal));
      if (canBeatYansanCombo({ type: 'pair', rank: rk, suitVal: maxSuit, cards: [] }, combo)) return false;
    }
    return true;
  }
  if (combo.type === 'triplet') {
    const byRank = new Map<number, number>();
    for (const c of allUnseen) byRank.set(c.rank, (byRank.get(c.rank) ?? 0) + 1);
    for (const [rk, cnt] of byRank.entries()) {
      if (cnt >= 3 && canBeatYansanCombo({ type: 'triplet', rank: rk, cards: [] }, combo)) return false;
    }
    return true;
  }
  if (combo.type === '5_card') {
    if (allUnseen.length < 5) return true;
    const bySuit = new Map<string, Card[]>([['♠', []], ['♥', []], ['♣', []], ['♦', []]]);
    const byRank = new Map<number, Card[]>();
    for (const c of allUnseen) {
      bySuit.get(c.suit)?.push(c);
      const list = byRank.get(c.rank) ?? [];
      list.push(c);
      byRank.set(c.rank, list);
    }
    // Tier 5: Straight Flush
    for (const list of bySuit.values()) {
      if (list.length < 5) continue;
      const rankSet = new Map<number, Card>();
      for (const c of list) rankSet.set(c.rank, c);
      if (rankSet.has(3) && rankSet.has(4) && rankSet.has(5) && rankSet.has(14) && rankSet.has(15)) {
        const sf = recognizeYansanCombo([rankSet.get(3)!, rankSet.get(4)!, rankSet.get(5)!, rankSet.get(14)!, rankSet.get(15)!]);
        if (canBeatYansanCombo(sf, combo)) return false;
      }
      for (let start = 3; start <= 9; start++) {
        const cards5: Card[] = [];
        let ok = true;
        for (let k = 0; k < 5; k++) {
          const c = rankSet.get(start + k);
          if (!c) { ok = false; break; }
          cards5.push(c);
        }
        if (ok && canBeatYansanCombo(recognizeYansanCombo(cards5), combo)) return false;
      }
    }
    if ((combo.comboTier ?? 0) >= 5) return true;
    // Tier 4: Quads + 1
    for (const [rk, list] of byRank.entries()) {
      if (list.length === 4 && allUnseen.length >= 5) {
        if (canBeatYansanCombo({ type: '5_card', comboTier: 4, rank: rk, cards: [] }, combo)) return false;
      }
    }
    if ((combo.comboTier ?? 0) >= 4) return true;
    // Tier 3: Full House
    const triRanks: number[] = [];
    const pairRanks: number[] = [];
    for (const [rk, list] of byRank.entries()) {
      if (list.length >= 3) triRanks.push(rk);
      if (list.length >= 2) pairRanks.push(rk);
    }
    for (const tr of triRanks) {
      for (const pr of pairRanks) {
        if (pr !== tr && canBeatYansanCombo({ type: '5_card', comboTier: 3, rank: tr, cards: [] }, combo)) return false;
      }
    }
    if ((combo.comboTier ?? 0) >= 3) return true;
    // Tier 2: Flush
    for (const list of bySuit.values()) {
      if (list.length >= 5) {
        const cand = recognizeYansanCombo(sortYansanCardsDesc(list).slice(0, 5));
        if (cand) {
          cand.comboTier = 2;
          if (canBeatYansanCombo(cand, combo)) return false;
        }
      }
    }
    if ((combo.comboTier ?? 0) >= 2) return true;
    // Tier 1: Straight
    if (byRank.has(3) && byRank.has(4) && byRank.has(5) && byRank.has(14) && byRank.has(15)) {
      const list3 = byRank.get(3)!;
      const best3 = list3.reduce((a, b) => (b.suitVal > a.suitVal ? b : a));
      if (canBeatYansanCombo({ type: '5_card', comboTier: 1, rank: best3.rank, suitVal: best3.suitVal, cards: [] }, combo)) {
        return false;
      }
    }
    for (let start = 3; start <= 9; start++) {
      let ok = true;
      for (let k = 0; k < 5; k++) {
        if (!byRank.get(start + k)?.length) { ok = false; break; }
      }
      if (ok) {
        const topList = byRank.get(start === 3 ? 3 : start + 4)!;
        const best = topList.reduce((a, b) => (b.suitVal > a.suitVal ? b : a));
        if (canBeatYansanCombo({ type: '5_card', comboTier: 1, rank: best.rank, suitVal: best.suitVal, cards: [] }, combo)) {
          return false;
        }
      }
    }
    return true;
  }
  return false;
}

export function validateYansanComboStrict(cards: Card[]): { ok: boolean; combo: YansanCombo | null; reason: string } {
  if (!cards || cards.length === 0) return { ok: false, combo: null, reason: '请至少选择一张牌' };
  if (cards.length === 4 || cards.length > 5) {
    return { ok: false, combo: null, reason: '烟三不支持4张或超过5张的牌型（仅支持单张、对子、三条、五张组合）' };
  }
  const c = recognizeYansanCombo(cards);
  if (!c) {
    return { ok: false, combo: null, reason: '所选牌不符合烟三合法牌型规则（顺子不可含10JQKA）' };
  }
  return { ok: true, combo: c, reason: '' };
}

export function getYansanBaseStake(sceneMode: string): number {
  switch (sceneMode) {
    case 'yansan-50-100':
      return 50;
    case 'yansan-20-40':
      return 20;
    case 'yansan-10-20':
      return 10;
    default:
      return 5;
  }
}

export function calculateYansanSettlement(
  winnerSeat: number,
  spade3Seat: number,
  spadeASeat: number,
  isQiangGong: boolean,
  qiangGongSeat: number | null,
  sceneMode: string,
  finishedSeats: number[],
): YansanSettlement {
  const lowStake = getYansanBaseStake(sceneMode);
  const highStake = lowStake * 2;
  const seatNames = ['本家', '西席', '北席', '东席'];
  const scores = [0, 0, 0, 0];
  let winnerAlliance = '';
  let summary = '';
  let isTie = false;
  let soloSeatPtr: number | null = null;
  let resolvedWinner = winnerSeat;

  if (isQiangGong && qiangGongSeat !== null) {
    const qg = qiangGongSeat;
    soloSeatPtr = qg;
    const eachStake = highStake * 2;
    const totalStake = eachStake * 3;
    if (winnerSeat === qg) {
      winnerAlliance = `${seatNames[qg]} (强攻独胜)`;
      for (let i = 0; i < 4; i++) scores[i] = i === qg ? totalStake : -eachStake;
      summary = `${seatNames[qg]} 开启强攻率先出清，全胜翻倍！独赢 +${totalStake} 分，其余三家各输 -${eachStake} 分`;
    } else {
      winnerAlliance = `${seatNames[winnerSeat]} (防守同盟)`;
      for (let i = 0; i < 4; i++) scores[i] = i === qg ? -totalStake : eachStake;
      summary = `强攻被破！${seatNames[winnerSeat]} 率先出清，强攻者 ${seatNames[qg]} 翻倍全输 -${totalStake} 分，其余三家各得 +${eachStake} 分`;
    }
  } else if (spade3Seat !== spadeASeat) {
    const isSpade = (s: number) => s === spade3Seat || s === spadeASeat;
    const p1 = finishedSeats[0] ?? winnerSeat;
    const p2 = finishedSeats[1] ?? -1;
    const p3 = finishedSeats[2] ?? -1;
    let spadeWinPoints = 0;
    if (p2 !== -1 && isSpade(p1) === isSpade(p2)) {
      if (isSpade(p1)) {
        spadeWinPoints = highStake;
        winnerAlliance = '黑桃同盟 (♠3 & ♠A)';
        summary = `黑桃同盟 (♠3 & ♠A) 双跑全胜！包揽前两名率先出清，各得 +${highStake} 分，平民各输 -${highStake} 分`;
      } else {
        spadeWinPoints = -highStake;
        winnerAlliance = '平民同盟';
        summary = `平民同盟 双跑全胜！包揽前两名率先出清，各得 +${highStake} 分，黑桃同盟各输 -${highStake} 分`;
      }
    } else if (p3 !== -1) {
      if (isSpade(p1) && isSpade(p3)) {
        spadeWinPoints = lowStake;
        winnerAlliance = '黑桃同盟 (♠3 & ♠A)';
        summary = `黑桃同盟 (♠3 & ♠A) 单胜！夺得第一名及第三名出清，各得 +${lowStake} 分，平民各输 -${lowStake} 分`;
      } else if (!isSpade(p1) && !isSpade(p3)) {
        spadeWinPoints = -lowStake;
        winnerAlliance = '平民同盟';
        summary = `平民同盟 单胜！夺得第一名及第三名出清，各得 +${lowStake} 分，黑桃同盟各输 -${lowStake} 分`;
      } else {
        spadeWinPoints = 0;
        winnerAlliance = '双方平局 (打和)';
        isTie = true;
        resolvedWinner = -1;
        summary = '势均力敌 · 本局打和！一方拿下头彩但另一方包揽二三名，双方势均力敌，大家都没有输赢 (各 0 分)';
      }
    } else {
      if (isSpade(p1)) {
        spadeWinPoints = lowStake;
        winnerAlliance = '黑桃同盟 (♠3 & ♠A)';
        summary = `黑桃同盟率先出清，各得 +${lowStake} 分，平民同盟各输 -${lowStake} 分`;
      } else {
        spadeWinPoints = -lowStake;
        winnerAlliance = '平民同盟';
        summary = `平民同盟率先出清，各得 +${lowStake} 分，黑桃同盟各输 -${lowStake} 分`;
      }
    }
    for (let i = 0; i < 4; i++) scores[i] = isSpade(i) ? spadeWinPoints : -spadeWinPoints;
  } else {
    const solo = spade3Seat;
    soloSeatPtr = solo;
    const soloRank = finishedSeats.indexOf(solo);
    let soloScore = 0;
    let eachFarmerScore = 0;
    switch (soloRank) {
      case 0:
        soloScore = highStake * 3;
        eachFarmerScore = -highStake;
        winnerAlliance = `${seatNames[solo]} (双煞全胜)`;
        summary = `${seatNames[solo]} (持双煞♠3♠A) 第一个打完手牌夺得头游，1打3全胜大捷！独赢 +${soloScore} 分，其余三家各输 -${highStake} 分`;
        resolvedWinner = solo;
        break;
      case 1:
        soloScore = lowStake * 3;
        eachFarmerScore = -lowStake;
        winnerAlliance = `${seatNames[solo]} (双煞半胜)`;
        summary = `${seatNames[solo]} (双煞) 第二个打完手牌出清，1打3半赢！独赢 +${soloScore} 分，其余三家各输 -${lowStake} 分`;
        if (finishedSeats.length > 0) resolvedWinner = finishedSeats[0];
        break;
      case 2:
        soloScore = -(lowStake * 3);
        eachFarmerScore = lowStake;
        winnerAlliance = '平民同盟 (半胜)';
        summary = `前两名平民率先出清，${seatNames[solo]} (双煞) 第三个打完手牌出清半输，扣 -${lowStake * 3} 分，其余三家各得 +${lowStake} 分`;
        if (finishedSeats.length > 0) resolvedWinner = finishedSeats[0];
        break;
      default:
        soloScore = -(highStake * 3);
        eachFarmerScore = highStake;
        winnerAlliance = '平民同盟 (全胜)';
        summary = `其他三名平民全部打完手牌包揽前三，只剩下双煞 ${seatNames[solo]}，双煞全输！扣 -${highStake * 3} 分，其余三家各得 +${highStake} 分`;
        if (finishedSeats.length > 0) resolvedWinner = finishedSeats[0];
        break;
    }
    for (let i = 0; i < 4; i++) scores[i] = i === solo ? soloScore : eachFarmerScore;
  }

  return {
    winnerSeat: resolvedWinner,
    winnerAlliance,
    isQiangGong,
    qiangGongSeat,
    seatScores: scores,
    summary,
    isTie,
    spade3Seat,
    spadeASeat,
    soloSeat: soloSeatPtr,
  };
}

export function calculateYansanSurrenderSettlement(sceneMode: string, surrenderSeat: number): YansanSettlement {
  const eachStake = getYansanBaseStake(sceneMode);
  const totalStake = eachStake * 3;
  const seatNames = ['本家', '西席', '北席', '东席'];
  const scores = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) scores[i] = i === surrenderSeat ? -totalStake : eachStake;
  return {
    winnerSeat: (surrenderSeat + 1) % 4,
    winnerAlliance: '胜方同盟 (对手投降)',
    isQiangGong: false,
    qiangGongSeat: null,
    seatScores: scores,
    summary: `${seatNames[surrenderSeat]} 在起手手牌未动时选择投降认输！输给其他玩家各 ${eachStake} 分，共输 -${totalStake} 分，其余三家各得 +${eachStake} 分`,
    isTie: false,
    spade3Seat: 0,
    spadeASeat: 0,
    soloSeat: null,
  };
}

function getYansanAllCombosFromHand(hand: Card[]): YansanCombo[] {
  const sorted = sortYansanCardsDesc(hand);
  const out: YansanCombo[] = [];

  for (let i = sorted.length - 1; i >= 0; i--) {
    const c = recognizeYansanCombo([sorted[i]]);
    if (c) out.push(c);
  }

  const byRank = new Map<number, Card[]>();
  for (const c of sorted) {
    const list = byRank.get(c.rank) ?? [];
    list.push(c);
    byRank.set(c.rank, list);
  }
  const ranksAsc = Array.from(byRank.keys()).sort((a, b) => getYansanRankWeight(a) - getYansanRankWeight(b));

  for (const r of ranksAsc) {
    const list = byRank.get(r)!;
    const n = list.length;
    if (n >= 2) {
      const cLow = recognizeYansanCombo([list[n - 2], list[n - 1]]);
      if (cLow) out.push(cLow);
      if (n > 2) {
        const cHigh = recognizeYansanCombo([list[0], list[1]]);
        if (cHigh) out.push(cHigh);
      }
    }
    if (n >= 3) {
      const cTrip = recognizeYansanCombo([list[n - 3], list[n - 2], list[n - 1]]);
      if (cTrip) out.push(cTrip);
    }
  }

  // A2345
  if (byRank.has(3) && byRank.has(4) && byRank.has(5) && byRank.has(14) && byRank.has(15)) {
    const c = recognizeYansanCombo([
      byRank.get(3)![byRank.get(3)!.length - 1],
      byRank.get(4)![byRank.get(4)!.length - 1],
      byRank.get(5)![byRank.get(5)!.length - 1],
      byRank.get(14)![byRank.get(14)!.length - 1],
      byRank.get(15)![byRank.get(15)!.length - 1],
    ]);
    if (c) out.push(c);
  }
  for (let start = 3; start <= 9; start++) {
    if (byRank.has(start) && byRank.has(start + 1) && byRank.has(start + 2) && byRank.has(start + 3) && byRank.has(start + 4)) {
      const c = recognizeYansanCombo([
        byRank.get(start)![byRank.get(start)!.length - 1],
        byRank.get(start + 1)![byRank.get(start + 1)!.length - 1],
        byRank.get(start + 2)![byRank.get(start + 2)!.length - 1],
        byRank.get(start + 3)![byRank.get(start + 3)!.length - 1],
        byRank.get(start + 4)![byRank.get(start + 4)!.length - 1],
      ]);
      if (c) out.push(c);
    }
  }

  const bySuit = new Map<string, Card[]>();
  for (const c of sorted) {
    const list = bySuit.get(c.suit) ?? [];
    list.push(c);
    bySuit.set(c.suit, list);
  }
  for (const list of bySuit.values()) {
    if (list.length >= 5) {
      const n = list.length;
      const cLow = recognizeYansanCombo(list.slice(n - 5, n));
      if (cLow) out.push(cLow);
      if (n > 5) {
        const cHigh = recognizeYansanCombo(list.slice(0, 5));
        if (cHigh) out.push(cHigh);
      }
    }
  }

  for (const r3 of ranksAsc) {
    const l3 = byRank.get(r3)!;
    if (l3.length < 3) continue;
    for (const r2 of ranksAsc) {
      if (r2 === r3) continue;
      const l2 = byRank.get(r2)!;
      if (l2.length < 2) continue;
      const c = recognizeYansanCombo([l3[l3.length - 3], l3[l3.length - 2], l3[l3.length - 1], l2[l2.length - 2], l2[l2.length - 1]]);
      if (c) out.push(c);
    }
  }

  for (const r4 of ranksAsc) {
    const l4 = byRank.get(r4)!;
    if (l4.length !== 4) continue;
    for (const rk of ranksAsc) {
      if (rk === r4) continue;
      const lk = byRank.get(rk)!;
      if (lk.length === 0) continue;
      const c = recognizeYansanCombo([...l4, lk[lk.length - 1]]);
      if (c) out.push(c);
      break;
    }
  }
  return out;
}

function getYansanHintCombos(hand: Card[], target: YansanCombo | null, isFirstPlay: boolean, hasD4: boolean): YansanCombo[] {
  const all = getYansanAllCombosFromHand(hand);
  return all.filter((cand) => {
    if (isFirstPlay && hasD4 && !cand.cards.some((c) => c.rank === 4 && c.suit === '♦')) {
      return false;
    }
    return canBeatYansanCombo(cand, target);
  });
}

function removeCardsFromHand(hand: Card[], remove: Card[]): Card[] {
  const rm = new Set(remove.map((c) => c.id));
  return hand.filter((c) => !rm.has(c.id));
}

function findYansanWinningSequence(
  hand: Card[],
  target: YansanCombo | null,
  playedCards: Card[],
  isFirstPlay: boolean,
  hasD4: boolean,
  depth: number,
): YansanCombo[] | null {
  if (hand.length === 0) return [];
  const whole = recognizeYansanCombo(hand);
  if (whole) {
    const okD4 = !(isFirstPlay && hasD4) || whole.cards.some((c) => c.rank === 4 && c.suit === '♦');
    if (okD4 && canBeatYansanCombo(whole, target)) {
      return [whole];
    }
  }
  if (depth <= 1) return null;
  const cands = getYansanHintCombos(hand, target, isFirstPlay, hasD4);
  for (let i = cands.length - 1; i >= 0; i--) {
    const c = cands[i];
    if (!isYansanUnbeatableCombo(c, playedCards, hand)) continue;
    const rem = removeCardsFromHand(hand, c.cards);
    const nextPlayed = [...playedCards, ...c.cards];
    const sub = findYansanWinningSequence(rem, null, nextPlayed, false, false, depth - 1);
    if (sub) return [c, ...sub];
  }
  return null;
}

function inferYansanAllySeats(observerSeat: number, hand: Card[], bs: AuthoritativeBoardState | null | undefined): number[] {
  const scores = [0, 0, 0, 0];
  scores[observerSeat] = 1.0;
  if (bs?.extraState?.isQiangGongActive && bs.extraState.qiangGongSeat != null) {
    const qg = bs.extraState.qiangGongSeat;
    for (let s = 0; s < 4; s++) {
      if (s === observerSeat) continue;
      scores[s] = observerSeat === qg || s === qg ? -1.0 : 1.0;
    }
    return scores;
  }

  let spade3Known = -1;
  let spadeAKnown = -1;
  for (const c of hand) {
    if (c.rank === 3 && c.suit === '♠') spade3Known = observerSeat;
    if (c.rank === 14 && c.suit === '♠') spadeAKnown = observerSeat;
  }
  if (bs?.extraState) {
    for (let s = 0; s < 4 && s < (bs.extraState.seatPlayedCards?.length ?? 0); s++) {
      for (const c of bs.extraState.seatPlayedCards![s]) {
        if (c.rank === 3 && c.suit === '♠') spade3Known = s;
        if (c.rank === 14 && c.suit === '♠') spadeAKnown = s;
      }
    }
    for (const rec of bs.extraState.playHistory || []) {
      const ts = rec.targetCombo?.seat;
      if (ts === undefined || ts === null || ts < 0 || ts >= 4 || ts === rec.seat) continue;
      if (rec.isPass) {
        scores[ts] += 0.12;
      } else if (rec.seat === observerSeat) {
        scores[ts] -= 0.15;
      }
    }
  }
  if (spade3Known >= 0 && spadeAKnown >= 0) {
    const obsInSpade = observerSeat === spade3Known || observerSeat === spadeAKnown;
    for (let s = 0; s < 4; s++) {
      if (s === observerSeat) continue;
      const sInSpade = s === spade3Known || s === spadeAKnown;
      scores[s] = obsInSpade === sInSpade ? 1.0 : -1.0;
    }
    return scores;
  }
  if (spade3Known === observerSeat && spadeAKnown >= 0) scores[spadeAKnown] = 1.0;
  else if (spadeAKnown === observerSeat && spade3Known >= 0) scores[spade3Known] = 1.0;
  return scores;
}

export function chooseYansanAISmartPlay(
  hand: Card[],
  target: YansanCombo | null,
  isFirstPlay: boolean,
  seat: number,
  room: RoomState,
): YansanCombo | null {
  if (!hand || hand.length === 0) return null;
  const hasD4 = hand.some((c) => c.rank === 4 && c.suit === '♦');
  const played = room.boardState?.extraState?.playedCardsHistory ?? [];

  const winSeq = findYansanWinningSequence(hand, target, played, isFirstPlay, hasD4, 3);
  if (winSeq && winSeq.length > 0) return winSeq[0];

  const cands = getYansanHintCombos(hand, target, isFirstPlay, hasD4);
  if (cands.length === 0) return null;

  const allyScores = inferYansanAllySeats(seat, hand, room.boardState);
  if (target && target.seat !== undefined && target.seat !== seat) {
    const ts = target.seat;
    if (ts >= 0 && ts < 4 && allyScores[ts] >= 0.75 && hand.length > 2) {
      if (target.type === '5_card' || getYansanRankWeight(target.rank) >= 9) {
        return null;
      }
    }
  }

  const nextSeat = (seat - 1 + 4) % 4;
  const nextCount = room.boardState?.handsCount?.[nextSeat] ?? 13;
  const nextIsEnemy = allyScores[nextSeat] < 0.3;

  if (!target) {
    cands.sort((a, b) => {
      if (b.cards.length !== a.cards.length) return b.cards.length - a.cards.length;
      return getYansanRankWeight(a.rank) - getYansanRankWeight(b.rank);
    });
    if (nextCount === 1 && nextIsEnemy) {
      const multi = cands.find((c) => c.cards.length > 1);
      if (multi) return multi;
      return cands.reduce((best, c) =>
        getYansanCardPower(c.cards[0]) > getYansanCardPower(best.cards[0]) ? c : best,
      );
    }
    return cands[0];
  }

  if (nextCount === 1 && nextIsEnemy && target.type === 'single') {
    return cands.reduce((best, c) =>
      getYansanCardPower(c.cards[0]) > getYansanCardPower(best.cards[0]) ? c : best,
    );
  }
  return cands[0];
}

function resolveYansanEffectiveTarget(bs: AuthoritativeBoardState, currentSeat: number): YansanCombo | null {
  const last = bs.lastCombo;
  if (!last) return null;
  if (last.seat !== undefined && last.seat === currentSeat) return null;
  return last;
}

function countActivePassesAndNextYansanSeat(currentSeat: number, finishedSeats: number[]): number {
  const fin = new Set(finishedSeats);
  for (let i = 1; i <= 4; i++) {
    const cand = (currentSeat - i + 4) % 4;
    if (!fin.has(cand)) return cand;
  }
  return (currentSeat - 1 + 4) % 4;
}

export function settleYansanRoomMatch(
  hub: EngineHubBridge,
  room: RoomState,
  winnerSeat: number,
  isQiangGong: boolean,
  qgSeat: number | null,
): void {
  if (!room.boardState || !room.deal) return;
  const bs = room.boardState;
  const s3 = room.deal.spade3Seat ?? 0;
  const sA = room.deal.spadeASeat ?? 0;
  const finishedSeats = bs.finishedSeats || [];
  const firstFin = finishedSeats[0] ?? winnerSeat;
  const settle = calculateYansanSettlement(firstFin, s3, sA, isQiangGong, qgSeat, room.sceneMode, finishedSeats);

  bs.winnerSeat = settle.winnerSeat;
  bs.phase = 'ended';
  bs.allianceScoreResult = settle;
  bs.settlement = settle;
  room.status = 'finished';
  if (bs.extraState) {
    bs.extraState.isQiangGongActive = isQiangGong;
    bs.extraState.qiangGongSeat = qgSeat;
  }

  const coinsDelta = [...settle.seatScores];
  const ratingDelta = settle.seatScores.map((sc) => Math.round(sc * 0.8));
  hub.settleRoomCoins(room, coinsDelta, 'yansan', ratingDelta);
  hub.resetSceneRoomReady(room.id);
}

function sendYansanReject(hub: EngineHubBridge, sender: unknown, room: RoomState, seat: number, reason: string): void {
  if (!sender || !room.boardState) return;
  const bs = room.boardState;
  const seatHand = room.deal?.seatCards?.[seat] ?? [];
  const rejectEvt: Record<string, unknown> = {
    action: 'yansan_move_rejected',
    seat,
    absSeat: seat,
    turnSeat: bs.turnSeat,
    lastCombo: bs.lastCombo ?? null,
    seatHand,
    handsCount: bs.handsCount,
    finishedSeats: bs.finishedSeats || [],
    reason,
  };
  if (bs.extraState) {
    rejectEvt.playedCardsHistory = bs.extraState.playedCardsHistory || [];
    rejectEvt.seatPlayedCards = bs.extraState.seatPlayedCards || [[], [], [], []];
    rejectEvt.isQiangGongActive = bs.extraState.isQiangGongActive || false;
    rejectEvt.qiangGongSeat = bs.extraState.qiangGongSeat ?? null;
    rejectEvt.hasPassedSeats = bs.extraState.hasPassedSeats || [false, false, false, false];
    rejectEvt.consecutivePasses = bs.extraState.consecutivePasses || 0;
  }
  const payload: Record<string, unknown> = {
    type: 'game_event',
    roomId: room.id,
    seat,
    event: rejectEvt,
    payload: rejectEvt,
    boardState: bs,
  };
  if (room.deal) {
    payload.deal = {
      ...room.deal,
      deck: undefined,
      initialSeatCards: undefined,
      seatCards: { [seat]: seatHand },
    };
  }
  hub.sendToConn(sender, payload);
}

export function handleYansanGameMove(
  hub: EngineHubBridge,
  sender: unknown,
  room: RoomState,
  seat: number,
  action: string,
  payloadMap: Record<string, unknown>,
): void {
  if (!room.boardState) return;
  const bs = room.boardState;
  if (!bs.extraState) {
    bs.extraState = {
      playedCardsHistory: [],
      seatPlayedCards: [[], [], [], []],
      playHistory: [],
      hasPassedSeats: [false, false, false, false],
    };
  }
  const ex: ExtraBoardState = bs.extraState;
  if (!ex.hasPassedSeats) ex.hasPassedSeats = [false, false, false, false];
  while (ex.hasPassedSeats.length < 4) ex.hasPassedSeats.push(false);
  if (!ex.seatPlayedCards) ex.seatPlayedCards = [[], [], [], []];
  while (ex.seatPlayedCards.length < 4) ex.seatPlayedCards.push([]);
  if (!bs.handsCount) bs.handsCount = [13, 13, 13, 13];
  while (bs.handsCount.length < 4) bs.handsCount.push(13);
  if (!bs.finishedSeats) bs.finishedSeats = [];

  const s3Seat = room.deal?.spade3Seat ?? 0;
  const sASeat = room.deal?.spadeASeat ?? 0;
  const hasCard = (cards: Card[], rank: number, suit: string) => cards.some((c) => c.rank === rank && c.suit === suit);

  if (action === 'qianggong') {
    if (bs.phase !== 'playing') {
      sendYansanReject(hub, sender, room, seat, 'invalid_qianggong');
      return;
    }
    const curHand = room.deal?.seatCards?.[seat] ?? [];
    if (
      ex.isQiangGongActive ||
      ex.hasPassedSeats[seat] ||
      curHand.length !== 13 ||
      !hasCard(curHand, 3, '♠') ||
      !hasCard(curHand, 14, '♠')
    ) {
      sendYansanReject(hub, sender, room, seat, 'invalid_qianggong');
      return;
    }
    ex.isQiangGongActive = true;
    ex.qiangGongSeat = seat;
    let d4Seat = room.deal?.starterSeat ?? 0;
    if (room.deal && room.deal.initialSeatCards && room.deal.initialSeatCards.length === 4) {
      room.deal.seatCards = {};
      for (let s = 0; s < 4; s++) {
        const cp = cloneJson(room.deal.initialSeatCards[s]);
        room.deal.seatCards[s] = cp;
        if (hasCard(cp, 4, '♦')) d4Seat = s;
      }
    }
    bs.handsCount = [13, 13, 13, 13];
    bs.finishedSeats = [];
    bs.lastCombo = null;
    bs.discardsHistory = [];
    ex.playedCardsHistory = [];
    ex.seatPlayedCards = [[], [], [], []];
    ex.playHistory = [];
    ex.consecutivePasses = 0;
    ex.hasPassedSeats = [false, false, false, false];
    bs.turnSeat = d4Seat;
    room.turnSeat = d4Seat;
    bs.multiplier *= 2;
    room.moveCount++;
    bs.moveCount = room.moveCount;
    bs.actionSeq++;
    bs.updatedAt = nowMs();
    room.lastTurnTs = nowMs();

    const evt = {
      action: 'qianggong',
      seat,
      qiangGongSeat: seat,
      starterSeat: d4Seat,
      nextTurn: d4Seat,
      multiplier: bs.multiplier,
    };
    hub.sendSanitizedToRoom(room, () => ({
      type: 'game_event',
      roomId: room.id,
      seat,
      event: evt,
      payload: evt,
      moveCount: room.moveCount,
      boardState: bs,
    }));
    hub.scheduleSnapshot();
    return;
  }

  if (action === 'surrender') {
    if (bs.phase !== 'playing') {
      sendYansanReject(hub, sender, room, seat, 'invalid_surrender');
      return;
    }
    const hand = room.deal?.seatCards?.[seat] ?? [];
    if (
      ex.isQiangGongActive ||
      ex.hasPassedSeats[seat] ||
      hand.length !== 13 ||
      !hasCard(hand, 3, '♠') ||
      !hasCard(hand, 14, '♠')
    ) {
      sendYansanReject(hub, sender, room, seat, 'invalid_surrender');
      return;
    }
    const stl = calculateYansanSurrenderSettlement(room.sceneMode, seat);
    bs.winnerSeat = stl.winnerSeat;
    bs.phase = 'ended';
    room.status = 'finished';
    bs.allianceScoreResult = stl;
    bs.settlement = stl;
    room.moveCount++;
    bs.moveCount = room.moveCount;
    bs.actionSeq++;
    bs.updatedAt = nowMs();

    const coinsDelta = [...stl.seatScores];
    const ratingDelta = stl.seatScores.map((sc) => Math.round(sc * 0.8));
    hub.settleRoomCoins(room, coinsDelta, 'yansan', ratingDelta);
    hub.resetSceneRoomReady(room.id);

    const evt = {
      action: 'surrender',
      seat,
      winner: stl.winnerSeat,
      finishedSeats: [stl.winnerSeat],
      allianceScoreResult: stl,
      fromServerSettlement: true,
    };
    hub.sendSanitizedToRoom(room, () => ({
      type: 'game_event',
      roomId: room.id,
      seat,
      event: evt,
      payload: evt,
      moveCount: room.moveCount,
      boardState: bs,
    }));
    hub.scheduleSnapshot();
    return;
  }

  if (bs.phase !== 'playing') {
    sendYansanReject(hub, sender, room, seat, 'game_not_playing');
    return;
  }
  if (bs.turnSeat !== seat) {
    sendYansanReject(hub, sender, room, seat, 'not_your_turn');
    return;
  }
  if (bs.finishedSeats.includes(seat)) {
    sendYansanReject(hub, sender, room, seat, 'seat_already_finished');
    return;
  }

  if (action === 'pass') {
    const effTarget = resolveYansanEffectiveTarget(bs, seat);
    if (!effTarget) {
      sendYansanReject(hub, sender, room, seat, 'cannot_pass_on_lead');
      return;
    }
    ex.consecutivePasses = (ex.consecutivePasses ?? 0) + 1;
    ex.hasPassedSeats[seat] = true;
    ex.playHistory = ex.playHistory || [];
    ex.playHistory.push({
      seat,
      isPass: true,
      targetCombo: effTarget,
      remainingCardsCount: bs.handsCount[seat],
      timestamp: nowMs(),
    });
    if (ex.playHistory.length > 64) {
      ex.playHistory = ex.playHistory.slice(ex.playHistory.length - 64);
    }

    const nextTurn = countActivePassesAndNextYansanSeat(seat, bs.finishedSeats);
    const activeCount = 4 - bs.finishedSeats.length;
    const ownerSeat = effTarget.seat ?? -1;
    const ownerFinished = ownerSeat >= 0 && bs.finishedSeats.includes(ownerSeat);
    const passesNeeded = ownerFinished ? activeCount : activeCount - 1;
    let clearTable = false;
    if ((ex.consecutivePasses ?? 0) >= passesNeeded || nextTurn === ownerSeat) {
      bs.lastCombo = null;
      ex.consecutivePasses = 0;
      clearTable = true;
    }

    bs.turnSeat = nextTurn;
    room.turnSeat = nextTurn;
    room.moveCount++;
    bs.moveCount = room.moveCount;
    bs.actionSeq++;
    bs.updatedAt = nowMs();
    room.lastTurnTs = nowMs();

    const evt = {
      action: 'pass',
      seat,
      nextTurn,
      clearTable,
      lastCombo: clearTable ? null : bs.lastCombo,
      handsCount: bs.handsCount,
      finishedSeats: bs.finishedSeats,
    };
    hub.sendSanitizedToRoom(room, () => ({
      type: 'game_event',
      roomId: room.id,
      seat,
      event: evt,
      payload: evt,
      moveCount: room.moveCount,
      boardState: bs,
    }));
    hub.scheduleSnapshot();
    return;
  }

  if (action === 'play' || action === 'finish') {
    const rawCombo = payloadMap.combo as YansanCombo | undefined;
    if (!rawCombo || !rawCombo.cards || rawCombo.cards.length === 0) {
      sendYansanReject(hub, sender, room, seat, 'invalid_combo');
      return;
    }
    const val = validateYansanComboStrict(rawCombo.cards);
    if (!val.ok || !val.combo) {
      sendYansanReject(hub, sender, room, seat, 'invalid_combo');
      return;
    }
    const recognized = val.combo;
    recognized.seat = seat;

    const hand = room.deal?.seatCards?.[seat] ?? [];
    if (room.deal?.seatCards) {
      const handMap = new Map<string, Card>();
      for (const c of hand) handMap.set(c.id, c);
      for (const pc of recognized.cards) {
        if (!handMap.has(pc.id)) {
          sendYansanReject(hub, sender, room, seat, 'card_not_in_hand');
          return;
        }
      }
      const isVeryFirstMove = (ex.playedCardsHistory?.length ?? 0) === 0;
      if (isVeryFirstMove && hasCard(hand, 4, '♦') && !hasCard(recognized.cards, 4, '♦')) {
        sendYansanReject(hub, sender, room, seat, 'must_include_diamond_4');
        return;
      }
    }

    const effTarget = resolveYansanEffectiveTarget(bs, seat);
    if (effTarget && !canBeatYansanCombo(recognized, effTarget)) {
      sendYansanReject(hub, sender, room, seat, 'combo_too_small');
      return;
    }

    let remCount = bs.handsCount[seat] - recognized.cards.length;
    if (room.deal?.seatCards) {
      const rem = removeCardsFromHand(hand, recognized.cards);
      room.deal.seatCards[seat] = rem;
      remCount = rem.length;
    }
    if (remCount < 0) remCount = 0;
    bs.handsCount[seat] = remCount;

    ex.playedCardsHistory = ex.playedCardsHistory || [];
    ex.playedCardsHistory.push(...recognized.cards);
    ex.seatPlayedCards[seat] = [...(ex.seatPlayedCards[seat] || []), ...recognized.cards];
    ex.hasPassedSeats[seat] = true;
    ex.consecutivePasses = 0;
    ex.playHistory = ex.playHistory || [];
    ex.playHistory.push({
      seat,
      isPass: false,
      combo: recognized,
      targetCombo: effTarget,
      remainingCardsCount: remCount,
      timestamp: nowMs(),
    });
    if (ex.playHistory.length > 64) {
      ex.playHistory = ex.playHistory.slice(ex.playHistory.length - 64);
    }

    bs.lastCombo = recognized;
    bs.discardsHistory = bs.discardsHistory || [];
    bs.discardsHistory.push(recognized);
    if (bs.discardsHistory.length > 40) {
      bs.discardsHistory = bs.discardsHistory.slice(bs.discardsHistory.length - 40);
    }

    if (remCount === 0 && !bs.finishedSeats.includes(seat)) {
      bs.finishedSeats.push(seat);
    }

    let gameEnded = false;
    const isQg = Boolean(ex.isQiangGongActive);
    const qgSeat = ex.qiangGongSeat ?? null;
    const isDualSha = s3Seat === sASeat;

    if (remCount === 0) {
      if (isQg) {
        gameEnded = true;
      } else if (isDualSha) {
        if (bs.finishedSeats.length >= 3 || !bs.finishedSeats.includes(s3Seat)) {
          gameEnded = true;
        }
      } else {
        const finLen = bs.finishedSeats.length;
        if (finLen >= 3) {
          gameEnded = true;
        } else if (finLen === 2) {
          const isSpade = (s: number) => s === s3Seat || s === sASeat;
          if (isSpade(bs.finishedSeats[0]) === isSpade(bs.finishedSeats[1])) {
            gameEnded = true;
          }
        }
      }
    }

    if (gameEnded) {
      settleYansanRoomMatch(hub, room, bs.finishedSeats[0], isQg, qgSeat);
      room.moveCount++;
      bs.moveCount = room.moveCount;
      bs.actionSeq++;
      bs.updatedAt = nowMs();

      const evt: Record<string, unknown> = {
        action: 'finish',
        seat,
        combo: recognized,
        winner: (bs.settlement as YansanSettlement | null)?.winnerSeat ?? bs.finishedSeats[0],
        finishedSeats: bs.finishedSeats,
        handsCount: bs.handsCount,
        allianceScoreResult: bs.allianceScoreResult,
        isBaoDan: false,
        fromServerSettlement: true,
        lastCombo: recognized,
      };
      if (typeof payloadMap.isAuto === 'boolean') evt.isAuto = payloadMap.isAuto;
      hub.sendSanitizedToRoom(room, () => ({
        type: 'game_event',
        roomId: room.id,
        seat,
        event: evt,
        payload: evt,
        moveCount: room.moveCount,
        boardState: bs,
      }));
      hub.scheduleSnapshot();
      return;
    }

    let maxOppCards = 0;
    for (let s = 0; s < 4; s++) {
      if (s !== seat && !bs.finishedSeats.includes(s) && bs.handsCount[s] > maxOppCards) {
        maxOppCards = bs.handsCount[s];
      }
    }
    const isClearWin =
      remCount === 0 ||
      isYansanUnbeatableCombo(recognized, ex.playedCardsHistory || [], hand, maxOppCards);

    let nextTurn = countActivePassesAndNextYansanSeat(seat, bs.finishedSeats);
    if (isClearWin && remCount > 0) {
      nextTurn = seat;
      bs.lastCombo = null;
      ex.consecutivePasses = 0;
    }

    bs.turnSeat = nextTurn;
    room.turnSeat = nextTurn;
    room.moveCount++;
    bs.moveCount = room.moveCount;
    bs.actionSeq++;
    bs.updatedAt = nowMs();
    room.lastTurnTs = nowMs();

    const evt: Record<string, unknown> = {
      action: 'play',
      seat,
      combo: recognized,
      nextTurn,
      clearTable: isClearWin,
      lastCombo: isClearWin ? null : recognized,
      handsCount: bs.handsCount,
      finishedSeats: bs.finishedSeats,
      isBaoDan: remCount === 1,
    };
    if (typeof payloadMap.isAuto === 'boolean') evt.isAuto = payloadMap.isAuto;
    hub.sendSanitizedToRoom(room, () => ({
      type: 'game_event',
      roomId: room.id,
      seat,
      event: evt,
      payload: evt,
      moveCount: room.moveCount,
      boardState: bs,
    }));
    hub.scheduleSnapshot();
  }
}

export function tickYansanAutoTurn(hub: EngineHubBridge, room: RoomState, seat: number): void {
  if (!room.boardState || room.boardState.phase !== 'playing' || !room.deal?.seatCards) return;
  const bs = room.boardState;
  if (bs.turnSeat !== seat) return;
  const hand = room.deal.seatCards[seat] || [];
  if (hand.length === 0) {
    if (!bs.finishedSeats?.includes(seat)) {
      bs.finishedSeats = [...(bs.finishedSeats || []), seat];
    }
    bs.turnSeat = countActivePassesAndNextYansanSeat(seat, bs.finishedSeats || []);
    room.turnSeat = bs.turnSeat;
    room.lastTurnTs = nowMs();
    return;
  }

  const isFirstPlay = (bs.extraState?.playedCardsHistory?.length ?? 0) === 0;
  const target = resolveYansanEffectiveTarget(bs, seat);
  const chosen = chooseYansanAISmartPlay(hand, target, isFirstPlay, seat, room);
  if (!chosen) {
    if (target) {
      handleYansanGameMove(hub, null, room, seat, 'pass', { isAuto: true });
      return;
    }
    const sorted = sortYansanCardsDesc(hand);
    const single = recognizeYansanCombo([sorted[sorted.length - 1]]);
    if (single) {
      handleYansanGameMove(hub, null, room, seat, 'play', { combo: single, isAuto: true });
    }
    return;
  }
  handleYansanGameMove(hub, null, room, seat, 'play', { combo: chosen, isAuto: true });
}

/**
 * Thirteen Cards (十三张 / 水镜十三水) Professional Rules & Scoring Engine
 * 包含：
 * 1. 头道(3张)、中道(5张)、尾道(5张) 精确牌型判定与全位比牌 (Tie-Breaking)
 * 2. 5张顺子/同花顺包括 A-2-3-4-5 (轮子顺) 与 10-J-Q-K-A (至尊顺) 判定
 * 3. 8人场双副牌专属 五同 (Five of a kind) 至尊判定
 * 4. 经典倒水 (相公) 严谨校验：尾道 >= 中道 >= 头道 (严格杜绝头道对子大过中道两对大对等各种隐蔽倒水)
 * 5. 道数牌型计分：头道冲三(3水)、中道葫芦(2水)、中道铁支(8水)、中道同花顺与五同(10水)、尾道铁支(4水)、尾道同花顺与五同(5水)、其他普通胜出(1水)
 * 6. 花色压制层级：黑桃(♠) > 红桃(♥) > 梅花(♣) > 方块(♦)
 * 7. 顺子大小层级：10-J-Q-K-A (至尊顺最大) > A-2-3-4-5 (次大顺) > 9-10-J-Q-K > ... > 2-3-4-5-6 (最小顺)
 * 8. 特殊牌型精简与计分：一条清龙(+52分)、一条龙(+26分)、三同花(+6分)、三顺子(+6分)、六对半含五对三条(+6分)
 * 9. 高性能全排列组合数学一键最优求解器 (Auto-Arrange Optimizer)，毫秒级剪枝，100% 杜绝倒水相公，最大化期望水数与喜水
 * 10. 两两对战全维度比水、打枪翻倍 (2x)、全垒打通关全场再翻倍 (2x)、相公倒水惩罚（支持免摆 vs 放弃免摆常规比水）
 */

export interface SSSCard {
  id: string;
  rank: number; // 2..14 (14=A, 13=K... 2=2)
  suitVal: number; // 4=♠, 3=♥, 2=♣, 1=♦
  label: string;
  suit: '♠' | '♥' | '♣' | '♦';
  isRed: boolean;
}

export type TierRank =
  | 'five_of_a_kind'
  | 'straight_flush'
  | 'quads'
  | 'full_house'
  | 'flush'
  | 'straight'
  | 'triplet'
  | 'two_pairs'
  | 'pair'
  | 'high_card';

export interface EvaluatedTier {
  name: string;
  type: TierRank;
  scoreRank: number; // 全局统一高分辨率数值（64位安全范围），头道与中尾道可直接比大小
  cards: SSSCard[];
  detailLabel: string;
}

export type SpecialHandType =
  | 'supreme_dragon' // 一条清龙 (52分)
  | 'dragon' // 一条龙 (26分)
  | 'five_pairs_one_triplet' // 五对三条 (属六对半体系，6分)
  | 'six_and_half_pairs' // 六对半 (6分)
  | 'three_flushes' // 三同花 (摆出后触发免摆，6分)
  | 'three_straights'; // 三顺子 (摆出后触发免摆，6分)

export interface SpecialHandResult {
  type: SpecialHandType;
  name: string;
  bonusWater: number;
  desc: string;
  recommendedLayout?: {
    head: SSSCard[];
    mid: SSSCard[];
    tail: SSSCard[];
  };
}

export function getRankChar(r: number): string {
  if (r === 14) return 'A';
  if (r === 13) return 'K';
  if (r === 12) return 'Q';
  if (r === 11) return 'J';
  if (r === 10) return '10';
  return String(r);
}

// 统一权值基数（Base 100 体系，最大值 ~10^11，安全处于 JS 2^53 内）
export const MULT_CAT = 10_000_000_000; // 类别权重 (1..10)
export const MULT_SUIT = 1_000_000_000; // 花色权重 (1..4)
export const MULT_R1  =    100_000_000; // 主点数 (2..14)
export const MULT_R2  =      1_000_000; // 副点数 (2..14)
export const MULT_K1  =         10_000; // 踢脚 1 (2..14)
export const MULT_K2  =            100; // 踢脚 2 (2..14)
export const MULT_K3  =             10; // 踢脚 3 (2..14)，留空 1..4 用于花色比大小 (♠4 > ♥3 > ♣2 > ♦1)

/**
 * 校验5张牌牌型 (中道、尾道)
 * 严格遵从：点数优先按顺序比较；若点数完全相同时，按最大牌/主张牌花色比较 (♠ 黑桃 > ♥ 红桃 > ♣ 梅花 > ♦ 方块)
 */
export function evaluate5CardTier(cards: SSSCard[]): EvaluatedTier {
  if (cards.length !== 5) {
    return { name: '散牌', type: 'high_card', scoreRank: 0, cards, detailLabel: '缺牌' };
  }
  const sorted = [...cards].sort((a, b) => b.rank - a.rank || b.suitVal - a.suitVal);
  const isSameSuit = sorted.every((c) => c.suit === sorted[0].suit);

  // 顺子检测：
  // 1. 10 J Q K A (至尊顺) -> rankOrder = 14.5
  // 2. 9 10 J Q K (K高) -> rankOrder = 13
  // ...
  // 6. A 2 3 4 5 (轮子顺) -> rankOrder = 5.2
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
    const topRank = sorted[0].rank;
    straightHighCardRank = topRank;
    if (topRank === 14 && sorted[1].rank === 13) {
      straightTierRank = 14.5;
    } else {
      straightTierRank = topRank;
    }
  } else if (
    sorted[0].rank === 14 &&
    sorted[1].rank === 5 &&
    sorted[2].rank === 4 &&
    sorted[3].rank === 3 &&
    sorted[4].rank === 2
  ) {
    isStraight = true;
    straightTierRank = 14.2; // A-2-3-4-5 为第二大顺子 (仅次于 10-J-Q-K-A)
    straightHighCardRank = 14;
  }

  const counts: Record<number, number> = {};
  sorted.forEach((c) => (counts[c.rank] = (counts[c.rank] || 0) + 1));
  const entries = Object.entries(counts)
    .map(([r, c]) => ({ rank: Number(r), count: c }))
    .sort((a, b) => b.count - a.count || b.rank - a.rank);

  // 1. 五同 (Five of a Kind - 8人双副牌专用)
  if (entries[0].count >= 5) {
    const rk = entries[0].rank;
    return {
      name: '五同(五条)',
      type: 'five_of_a_kind',
      scoreRank: 10 * MULT_CAT + rk * MULT_R1 + sorted[0].suitVal,
      cards: sorted,
      detailLabel: `五条${getRankChar(rk)}`,
    };
  }

  // 2. 同花顺 (Straight Flush)
  // 严格规则：顺子点数优先 (10JQKA至尊顺 > A2345次大顺 > 910JQK... > 23456最小顺)
  // 同顺子点数时，再依花色决胜 (♠ 黑桃 > ♥ 红桃 > ♣ 梅花 > ♦ 方块)
  if (isSameSuit && isStraight) {
    const maxCardInStraight = sorted.find((c) => c.rank === straightHighCardRank) || sorted[0];
    const topSuit = maxCardInStraight.suitVal; // 4=♠, 3=♥, 2=♣, 1=♦
    return {
      name: `${sorted[0].suit}同花顺`,
      type: 'straight_flush',
      scoreRank: 9 * MULT_CAT + Math.floor(straightTierRank * 100) * MULT_R2 + topSuit * MULT_K1,
      cards: sorted,
      detailLabel: `${sorted[0].suit}同花顺`,
    };
  }

  // 3. 铁支 / 四条 (Four of a kind)
  if (entries[0].count === 4) {
    const quadRank = entries[0].rank;
    const kicker = entries[1] ? entries[1].rank : 0;
    const quadCards = sorted.filter((c) => c.rank === quadRank);
    return {
      name: '铁支(四条)',
      type: 'quads',
      scoreRank: 8 * MULT_CAT + quadRank * MULT_R1 + kicker * MULT_R2 + quadCards[0].suitVal,
      cards: sorted,
      detailLabel: `铁支${getRankChar(quadRank)}`,
    };
  }

  // 4. 葫芦 (Full house)
  if (entries[0].count === 3 && entries[1] && entries[1].count >= 2) {
    const tripRank = entries[0].rank;
    const pairRank = entries[1].rank;
    const tripCards = sorted.filter((c) => c.rank === tripRank);
    return {
      name: '葫芦',
      type: 'full_house',
      scoreRank: 7 * MULT_CAT + tripRank * MULT_R1 + pairRank * MULT_R2 + tripCards[0].suitVal,
      cards: sorted,
      detailLabel: `${getRankChar(tripRank)}带${getRankChar(pairRank)}葫芦`,
    };
  }

  // 5. 同花 (Flush)
  // 严格规则：黑桃同花 (♠) > 红桃同花 (♥) > 梅花同花 (♣) > 方块同花 (♦)
  // 花色相同（如双副牌中两副同色同花，或理牌时）时，再依五张牌点数由大至小依次比对
  if (isSameSuit) {
    const suitVal = sorted[0].suitVal; // 4=♠, 3=♥, 2=♣, 1=♦
    return {
      name: `${sorted[0].suit}同花`,
      type: 'flush',
      scoreRank:
        6 * MULT_CAT +
        suitVal * MULT_SUIT +
        sorted[0].rank * MULT_R2 +
        sorted[1].rank * MULT_K1 +
        sorted[2].rank * MULT_K2 +
        sorted[3].rank * MULT_K3 +
        sorted[4].rank * 1,
      cards: sorted,
      detailLabel: `${sorted[0].suit}同花${getRankChar(sorted[0].rank)}领衔`,
    };
  }

  // 6. 顺子 (Straight)
  if (isStraight) {
    const maxCardInStraight = sorted.find((c) => c.rank === straightHighCardRank) || sorted[0];
    const topSuit = maxCardInStraight.suitVal;
    return {
      name: '顺子',
      type: 'straight',
      scoreRank: 5 * MULT_CAT + Math.floor(straightTierRank * 100) * MULT_R2 + topSuit * MULT_K1,
      cards: sorted,
      detailLabel: `${maxCardInStraight.suit}${
        straightTierRank === 14.5
          ? '10JQKA'
          : straightTierRank === 14.2
          ? 'A2345'
          : `${getRankChar(straightHighCardRank)}高`
      }顺子`,
    };
  }

  // 7. 三条 (Three of a kind)
  if (entries[0].count === 3) {
    const tripRank = entries[0].rank;
    const kickers = sorted.filter((c) => c.rank !== tripRank).sort((a, b) => b.rank - a.rank);
    const tripCards = sorted.filter((c) => c.rank === tripRank);
    const k1 = kickers[0]?.rank || 0;
    const k2 = kickers[1]?.rank || 0;
    return {
      name: '三条',
      type: 'triplet',
      scoreRank: 4 * MULT_CAT + tripRank * MULT_R1 + k1 * MULT_R2 + k2 * MULT_K1 + tripCards[0].suitVal,
      cards: sorted,
      detailLabel: `三条${getRankChar(tripRank)}`,
    };
  }

  // 8. 两对 (Two pairs)
  if (entries[0].count === 2 && entries[1] && entries[1].count === 2) {
    const highPair = Math.max(entries[0].rank, entries[1].rank);
    const lowPair = Math.min(entries[0].rank, entries[1].rank);
    const kicker = sorted.filter((c) => c.rank !== highPair && c.rank !== lowPair)[0]?.rank || 0;
    const highPairCards = sorted.filter((c) => c.rank === highPair);
    return {
      name: '两对',
      type: 'two_pairs',
      scoreRank: 3 * MULT_CAT + highPair * MULT_R1 + lowPair * MULT_R2 + kicker * MULT_K1 + highPairCards[0].suitVal,
      cards: sorted,
      detailLabel: `${getRankChar(highPair)}配${getRankChar(lowPair)}两对`,
    };
  }

  // 9. 对子 (One pair)
  if (entries[0].count === 2) {
    const pairRank = entries[0].rank;
    const kickers = sorted.filter((c) => c.rank !== pairRank).sort((a, b) => b.rank - a.rank);
    const pairCards = sorted.filter((c) => c.rank === pairRank);
    const k1 = kickers[0]?.rank || 0;
    const k2 = kickers[1]?.rank || 0;
    const k3 = kickers[2]?.rank || 0;
    return {
      name: '对子',
      type: 'pair',
      scoreRank:
        2 * MULT_CAT +
        pairRank * MULT_R1 +
        k1 * MULT_R2 +
        k2 * MULT_K1 +
        k3 * MULT_K2 +
        pairCards[0].suitVal,
      cards: sorted,
      detailLabel: `对${getRankChar(pairRank)}`,
    };
  }

  // 10. 散牌 / 乌龙 (High card)
  return {
    name: '乌龙(散牌)',
    type: 'high_card',
    scoreRank:
      1 * MULT_CAT +
      sorted[0].rank * MULT_R1 +
      sorted[1].rank * MULT_R2 +
      sorted[2].rank * MULT_K1 +
      sorted[3].rank * MULT_K2 +
      sorted[4].rank * MULT_K3 +
      sorted[0].suitVal,
    cards: sorted,
    detailLabel: `${getRankChar(sorted[0].rank)}高散牌`,
  };
}

/**
 * 校验3张牌牌型 (头道)
 * 采用完全一致的归一化体系与花色决胜标准 (♠ > ♥ > ♣ > ♦)
 */
export function evaluate3CardTier(cards: SSSCard[]): EvaluatedTier {
  if (cards.length !== 3) {
    return { name: '散牌', type: 'high_card', scoreRank: 0, cards, detailLabel: '缺牌' };
  }
  const sorted = [...cards].sort((a, b) => b.rank - a.rank || b.suitVal - a.suitVal);

  // 冲三 (三条): Category 4
  if (sorted[0].rank === sorted[1].rank && sorted[1].rank === sorted[2].rank) {
    const rk = sorted[0].rank;
    return {
      name: rk === 14 ? '冲天三条A' : '冲三条',
      type: 'triplet',
      scoreRank: 4 * MULT_CAT + rk * MULT_R1 + sorted[0].suitVal,
      cards: sorted,
      detailLabel: `冲三${getRankChar(rk)}`,
    };
  }

  // 对子 (头对): Category 2
  if (sorted[0].rank === sorted[1].rank) {
    const pairRank = sorted[0].rank;
    const kicker = sorted[2].rank;
    return {
      name: pairRank === 14 ? '头道冲对A' : '头道对子',
      type: 'pair',
      scoreRank: 2 * MULT_CAT + pairRank * MULT_R1 + kicker * MULT_R2 + sorted[0].suitVal,
      cards: sorted,
      detailLabel: `对${getRankChar(pairRank)}带${getRankChar(kicker)}`,
    };
  }
  if (sorted[1].rank === sorted[2].rank) {
    const pairRank = sorted[1].rank;
    const kicker = sorted[0].rank;
    const pairCards = sorted.filter((c) => c.rank === pairRank);
    return {
      name: pairRank === 14 ? '头道冲对A' : '头道对子',
      type: 'pair',
      scoreRank: 2 * MULT_CAT + pairRank * MULT_R1 + kicker * MULT_R2 + pairCards[0].suitVal,
      cards: sorted,
      detailLabel: `对${getRankChar(pairRank)}带${getRankChar(kicker)}`,
    };
  }

  // 乌龙散牌: Category 1
  return {
    name: '头道乌龙',
    type: 'high_card',
    scoreRank: 1 * MULT_CAT + sorted[0].rank * MULT_R1 + sorted[1].rank * MULT_R2 + sorted[2].rank * MULT_K1 + sorted[0].suitVal,
    cards: sorted,
    detailLabel: `${getRankChar(sorted[0].rank)}高散牌`,
  };
}

/**
 * 倒水 (相公) 严格判定
 * 规则：尾道 >= 中道 >= 头道
 * 且在中道为两对时，头道对子不可大于中道的大对（杜绝头道僭越倒水）
 */
export function isFoulHand(head: SSSCard[], mid: SSSCard[], tail: SSSCard[]): boolean {
  if (head.length !== 3 || mid.length !== 5 || tail.length !== 5) return false;
  const hEval = evaluate3CardTier(head);
  const mEval = evaluate5CardTier(mid);
  const tEval = evaluate5CardTier(tail);

  // 1. 中道强于尾道 -> 倒水 (尾道必须 >= 中道)
  if (mEval.scoreRank > tEval.scoreRank) return true;

  // 2. 头道强于中道 -> 倒水 (中道必须 >= 头道；注意：中道两对为Category 3，头道一对为Category 2，两对比一对更大，故中道两对对头道一对绝不倒水)
  if (hEval.scoreRank > mEval.scoreRank) return true;

  return false;
}

export interface WateringDetailResult {
  isWater: boolean;
  reason: string;
  violatingTier: 'front' | 'mid' | 'back' | null;
  fixAction: 'none' | 'swap_mid_back' | 'rebalance_front_mid';
  fixLabel: string;
}

/**
 * 精确倒水诊断并返回修复指引
 */
export function checkWateringDetail(head: SSSCard[], mid: SSSCard[], tail: SSSCard[]): WateringDetailResult {
  if (head.length !== 3 || mid.length !== 5 || tail.length !== 5) {
    return { isWater: false, reason: '', violatingTier: null, fixAction: 'none', fixLabel: '' };
  }
  const hEval = evaluate3CardTier(head);
  const mEval = evaluate5CardTier(mid);
  const tEval = evaluate5CardTier(tail);

  // 中道强于尾道 -> 倒水
  if (mEval.scoreRank > tEval.scoreRank) {
    let extraHint = '';
    if (mEval.type === 'flush' && tEval.type === 'flush') {
      extraHint = '（同花比花色：黑桃♠ > 红桃♥ > 梅花♣ > 方块♦）';
    } else if (mEval.type === 'straight_flush' && tEval.type === 'straight_flush') {
      extraHint = '（同花顺比花色：黑桃♠ > 红桃♥ > 梅花♣ > 方块♦）';
    }
    return {
      isWater: true,
      reason: `⚠️ 倒水：中道【${mEval.name}】强于尾道【${tEval.name}】${extraHint}`,
      violatingTier: 'mid',
      fixAction: 'swap_mid_back',
      fixLabel: '点击一键对调中尾道',
    };
  }

  // 头道强于中道 -> 倒水
  if (hEval.scoreRank > mEval.scoreRank) {
    return {
      isWater: true,
      reason: `⚠️ 倒水：头道【${hEval.name}】强于中道【${mEval.name}】`,
      violatingTier: 'front',
      fixAction: 'rebalance_front_mid',
      fixLabel: '点击一键平衡头中道',
    };
  }

  return { isWater: false, reason: '', violatingTier: null, fixAction: 'none', fixLabel: '' };
}

/**
 * 道数特奖喜水计算 (Tier Bonus Water)
 */
export function getTierBonusWater(
  tierName: 'head' | 'mid' | 'tail',
  evalTier: EvaluatedTier
): { bonus: number; desc: string } {
  if (tierName === 'head') {
    if (evalTier.type === 'triplet') {
      return {
        bonus: 2,
        desc: '头道冲三条 (+3水)',
      };
    }
    return { bonus: 0, desc: '' };
  } else if (tierName === 'mid') {
    if (evalTier.type === 'five_of_a_kind') {
      return { bonus: 9, desc: '中道五同至尊 (+10水)' };
    }
    if (evalTier.type === 'straight_flush') {
      return { bonus: 9, desc: '中道同花顺 (+10水)' };
    }
    if (evalTier.type === 'quads') {
      return { bonus: 7, desc: '中道四带一铁支 (+8水)' };
    }
    if (evalTier.type === 'full_house') {
      return { bonus: 1, desc: '中道葫芦 (+2水)' };
    }
  } else if (tierName === 'tail') {
    if (evalTier.type === 'five_of_a_kind') {
      return { bonus: 4, desc: '尾道五同至尊 (+5水)' };
    }
    if (evalTier.type === 'straight_flush') {
      return { bonus: 4, desc: '尾道同花顺 (+5水)' };
    }
    if (evalTier.type === 'quads') {
      return { bonus: 3, desc: '尾道四带一铁支 (+4水)' };
    }
  }
  return { bonus: 0, desc: '' };
}

// -------------------------------------------------------------
// 特殊牌型 (Special Natural Hands) 完备检测与推荐摆牌生成器
// -------------------------------------------------------------

function is3CardStraight(cards: SSSCard[]): boolean {
  if (cards.length !== 3) return false;
  const sorted = [...cards].sort((a, b) => b.rank - a.rank);
  if (sorted[0].rank === sorted[1].rank + 1 && sorted[1].rank === sorted[2].rank + 1) return true;
  // A-2-3
  if (sorted[0].rank === 14 && sorted[1].rank === 3 && sorted[2].rank === 2) return true;
  return false;
}

function is3CardFlush(cards: SSSCard[]): boolean {
  if (cards.length !== 3) return false;
  return cards[0].suit === cards[1].suit && cards[1].suit === cards[2].suit;
}

function is5CardFlush(cards: SSSCard[]): boolean {
  if (cards.length !== 5) return false;
  return cards.every((c) => c.suit === cards[0].suit);
}

function is5CardStraight(cards: SSSCard[]): boolean {
  if (cards.length !== 5) return false;
  const sorted = [...cards].sort((a, b) => b.rank - a.rank);
  let consecutive = true;
  for (let i = 1; i < 5; i++) {
    if (sorted[i].rank !== sorted[i - 1].rank - 1) {
      consecutive = false;
      break;
    }
  }
  if (consecutive) return true;
  // A-2-3-4-5
  return (
    sorted[0].rank === 14 &&
    sorted[1].rank === 5 &&
    sorted[2].rank === 4 &&
    sorted[3].rank === 3 &&
    sorted[4].rank === 2
  );
}

/**
 * 智能六对半推荐排布（支持普通六对半、带四条、带双四条），100% 杜绝倒水
 */
function analyzeSixAndHalfPairs(cards: SSSCard[]): {
  quadsCount: number;
  layout: { head: SSSCard[]; mid: SSSCard[]; tail: SSSCard[] };
} | undefined {
  const counts: Record<number, SSSCard[]> = {};
  cards.forEach((c) => {
    if (!counts[c.rank]) counts[c.rank] = [];
    counts[c.rank].push(c);
  });

  // 八人双副牌若出现同点数 >= 5 张，不拆算为六对半
  if (Object.values(counts).some((list) => list.length >= 5)) return undefined;

  const quadRanks = Object.entries(counts)
    .filter(([_, list]) => list.length === 4)
    .map(([r]) => Number(r))
    .sort((a, b) => b - a);
  const tripRanks = Object.entries(counts).filter(([_, list]) => list.length === 3);
  const pairRanks = Object.entries(counts)
    .filter(([_, list]) => list.length === 2)
    .map(([r]) => Number(r))
    .sort((a, b) => b - a);
  const singleRanks = Object.entries(counts)
    .filter(([_, list]) => list.length === 1)
    .map(([r]) => Number(r));

  if (tripRanks.length !== 0 || singleRanks.length !== 1) return undefined;
  if (pairRanks.length + quadRanks.length * 2 !== 6) return undefined;

  const single = counts[singleRanks[0]][0];

  if (quadRanks.length === 0 && pairRanks.length === 6) {
    const p1 = counts[pairRanks[0]];
    const p2 = counts[pairRanks[1]];
    const p3 = counts[pairRanks[2]];
    const p4 = counts[pairRanks[3]];
    const p5 = counts[pairRanks[4]];
    const p6 = counts[pairRanks[5]];
    const tail = [...p1, ...p2, single];
    const mid = [...p3, ...p4, p6[0]];
    const head = [...p5, p6[1]];
    if (!isFoulHand(head, mid, tail)) {
      return { quadsCount: 0, layout: { head, mid, tail } };
    }
  } else if (quadRanks.length === 1 && pairRanks.length === 4) {
    const q1 = counts[quadRanks[0]];
    const p1 = counts[pairRanks[0]];
    const p2 = counts[pairRanks[1]];
    const p3 = counts[pairRanks[2]];
    const p4 = counts[pairRanks[3]];
    const tail = [...q1, single];
    const mid = [...p1, ...p2, p4[0]];
    const head = [...p3, p4[1]];
    if (!isFoulHand(head, mid, tail)) {
      return { quadsCount: 1, layout: { head, mid, tail } };
    }
  } else if (quadRanks.length === 2 && pairRanks.length === 2) {
    const q1 = counts[quadRanks[0]];
    const q2 = counts[quadRanks[1]];
    const p1 = counts[pairRanks[0]];
    const p2 = counts[pairRanks[1]];
    const tail = [...q1, single];
    const mid = [...q2, p2[0]];
    const head = [...p1, p2[1]];
    if (!isFoulHand(head, mid, tail)) {
      return { quadsCount: 2, layout: { head, mid, tail } };
    }
  }
  return undefined;
}

/**
 * 智能五对三条推荐排布（支持五对三条、带四条、带双四条），100% 杜绝倒水
 */
function analyzeFivePairsOneTriplet(cards: SSSCard[]): {
  quadsCount: number;
  layout: { head: SSSCard[]; mid: SSSCard[]; tail: SSSCard[] };
} | undefined {
  const counts: Record<number, SSSCard[]> = {};
  cards.forEach((c) => {
    if (!counts[c.rank]) counts[c.rank] = [];
    counts[c.rank].push(c);
  });

  if (Object.values(counts).some((list) => list.length >= 5)) return undefined;

  const quadRanks = Object.entries(counts)
    .filter(([_, list]) => list.length === 4)
    .map(([r]) => Number(r))
    .sort((a, b) => b - a);
  const tripRanks = Object.entries(counts)
    .filter(([_, list]) => list.length === 3)
    .map(([r]) => Number(r));
  const pairRanks = Object.entries(counts)
    .filter(([_, list]) => list.length === 2)
    .map(([r]) => Number(r))
    .sort((a, b) => b - a);

  if (tripRanks.length !== 1) return undefined;
  if (pairRanks.length + quadRanks.length * 2 !== 5) return undefined;

  const tripCards = counts[tripRanks[0]];

  if (quadRanks.length === 0 && pairRanks.length === 5) {
    const p1 = counts[pairRanks[0]];
    const p2 = counts[pairRanks[1]];
    const p3 = counts[pairRanks[2]];
    const p4 = counts[pairRanks[3]];
    const p5 = counts[pairRanks[4]];
    const tail = [...tripCards, ...p1];
    const mid = [...p2, ...p3, p5[0]];
    const head = [...p4, p5[1]];
    if (!isFoulHand(head, mid, tail)) {
      return { quadsCount: 0, layout: { head, mid, tail } };
    }
  } else if (quadRanks.length === 1 && pairRanks.length === 3) {
    const q1 = counts[quadRanks[0]];
    const p1 = counts[pairRanks[0]];
    const p2 = counts[pairRanks[1]];
    const p3 = counts[pairRanks[2]];
    const tail = [...q1, p3[0]];
    const mid = [...tripCards, ...p1];
    const head = [...p2, p3[1]];
    if (!isFoulHand(head, mid, tail)) {
      return { quadsCount: 1, layout: { head, mid, tail } };
    }
  } else if (quadRanks.length === 2 && pairRanks.length === 1) {
    const q1 = counts[quadRanks[0]];
    const q2 = counts[quadRanks[1]];
    const p1 = counts[pairRanks[0]];
    const tail = [...q1, p1[0]];
    const mid = [...q2, p1[1]];
    const head = [...tripCards];
    if (!isFoulHand(head, mid, tail)) {
      return { quadsCount: 2, layout: { head, mid, tail } };
    }
  }
  return undefined;
}

/**
 * 识别无需手动摆牌即可直接触发【免摆】按钮的特殊牌型：
 * 1. 一条清龙 (52分)
 * 2. 一条龙 (26分)
 * 3. 六对半（含五对三条及带四条变体，6分）
 * 注：三同花、三顺子不在此处自动识别提示，必须由玩家手动摆出对应三道牌型后才会出现【免摆】按钮。
 */
export function detectAutoSpecialHand(cards: SSSCard[]): SpecialHandResult | null {
  if (cards.length !== 13) return null;
  const sorted = [...cards].sort((a, b) => b.rank - a.rank || b.suitVal - a.suitVal);

  const ranksSet = new Set(cards.map((c) => c.rank));
  const hasAtoK = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].every((r) => ranksSet.has(r));
  const isAllSameSuit = cards.every((c) => c.suit === cards[0].suit);

  // 1. 一条清龙 (同花一条龙 +52分)
  if (isAllSameSuit && hasAtoK) {
    return {
      type: 'supreme_dragon',
      name: '一条清龙',
      bonusWater: 52,
      desc: '一条清龙 (同花2至A一条龙) · 可点击【免摆】直赢 +52分',
      recommendedLayout: {
        tail: sorted.slice(0, 5),
        mid: sorted.slice(5, 10),
        head: sorted.slice(10, 13),
      },
    };
  }

  // 2. 一条龙 (杂色一条龙 +26分)
  if (hasAtoK) {
    const tail5 = sorted.slice(0, 5);
    const mid5 = sorted.slice(5, 10);
    const head3 = sorted.slice(10, 13);
    const evalT = evaluate5CardTier(tail5);
    const evalM = evaluate5CardTier(mid5);
    const tail = evalT.scoreRank >= evalM.scoreRank ? tail5 : mid5;
    const mid = evalT.scoreRank >= evalM.scoreRank ? mid5 : tail5;

    return {
      type: 'dragon',
      name: '一条龙',
      bonusWater: 26,
      desc: '杂色一条龙 (2至A贯通) · 可点击【免摆】直赢 +26分',
      recommendedLayout: {
        tail,
        mid,
        head: head3,
      },
    };
  }

  // 3. 六对半体系（含五对三条，统一 +6分；带四条时若不点免摆而点开牌比水则走常规比牌计分）
  const fpRes = analyzeFivePairsOneTriplet(cards);
  if (fpRes) {
    return {
      type: 'five_pairs_one_triplet',
      name: '五对三条',
      bonusWater: 6,
      desc:
        fpRes.quadsCount > 0
          ? '六对半(五对三条·带四条) · 点【免摆】+6分；点【开牌比水】按正常牌型比水'
          : '六对半(五对三条) · 可点击【免摆】直赢 +6分',
      recommendedLayout: fpRes.layout,
    };
  }

  const spRes = analyzeSixAndHalfPairs(cards);
  if (spRes) {
    return {
      type: 'six_and_half_pairs',
      name: '六对半',
      bonusWater: 6,
      desc:
        spRes.quadsCount > 0
          ? '六对半(含四条铁支) · 点【免摆】+6分；点【开牌比水】按正常牌型比水'
          : '六对半 (六对一单) · 可点击【免摆】直赢 +6分',
      recommendedLayout: spRes.layout,
    };
  }

  return null;
}

/**
 * 识别玩家已经按头(3)/中(5)/尾(5)摆出的特殊牌型：三同花 (+6分)、三顺子 (+6分)
 * 包含其中带有同花顺的情况；必须实际摆成对应牌型才触发。
 */
export function detectArrangedSpecialHand(
  head: SSSCard[],
  mid: SSSCard[],
  tail: SSSCard[]
): SpecialHandResult | null {
  if (head.length !== 3 || mid.length !== 5 || tail.length !== 5) return null;

  const isThreeFlushes = is3CardFlush(head) && is5CardFlush(mid) && is5CardFlush(tail);
  if (isThreeFlushes) {
    return {
      type: 'three_flushes',
      name: '三同花',
      bonusWater: 6,
      desc: '已摆出三同花 · 点【免摆】+6分；若点【开牌比水】按正常牌型比水',
      recommendedLayout: { head: [...head], mid: [...mid], tail: [...tail] },
    };
  }

  const isThreeStraights = is3CardStraight(head) && is5CardStraight(mid) && is5CardStraight(tail);
  if (isThreeStraights) {
    return {
      type: 'three_straights',
      name: '三顺子',
      bonusWater: 6,
      desc: '已摆出三顺子 · 点【免摆】+6分；若点【开牌比水】按正常牌型比水',
      recommendedLayout: { head: [...head], mid: [...mid], tail: [...tail] },
    };
  }

  return null;
}

export function detectEffectiveSpecialHand(
  head: SSSCard[],
  mid: SSSCard[],
  tail: SSSCard[]
): SpecialHandResult | null {
  const all = [...head, ...mid, ...tail];
  return detectAutoSpecialHand(all) || detectArrangedSpecialHand(head, mid, tail);
}

export function detectSpecialHand(cards: SSSCard[]): SpecialHandResult | null {
  return detectAutoSpecialHand(cards);
}

// -------------------------------------------------------------
// 高性能全排列一键最优求解器 (Comprehensive Optimal Arrangement Solver)
// -------------------------------------------------------------

const COMBINATIONS_13_5: number[][] = [];
(function () {
  const chosen: number[] = [];
  function backtrack(start: number) {
    if (chosen.length === 5) {
      COMBINATIONS_13_5.push([...chosen]);
      return;
    }
    for (let i = start; i < 13; i++) {
      chosen.push(i);
      backtrack(i + 1);
      chosen.pop();
    }
  }
  backtrack(0);
})();

const COMBINATIONS_8_5: number[][] = [];
(function () {
  const chosen: number[] = [];
  function backtrack(start: number) {
    if (chosen.length === 5) {
      COMBINATIONS_8_5.push([...chosen]);
      return;
    }
    for (let i = start; i < 8; i++) {
      chosen.push(i);
      backtrack(i + 1);
      chosen.pop();
    }
  }
  backtrack(0);
})();

export interface OptimalArrangementResult {
  head: SSSCard[];
  mid: SSSCard[];
  tail: SSSCard[];
  specialHand?: SpecialHandResult | null;
  fitness: number;
  strategyLabel: string;
}

/**
 * 评估理牌方案在战局中的综合期望水数与期望胜率 (Master Game-Theory Fitness Score)
 * 采用全位面博弈期望模型：
 * 1. 精确测算头道、中道、尾道在实战对局中的期望胜率与加分喜水
 * 2. 考量打枪完胜翻倍 (2x) 与全垒打通关全场巨额收益
 * 3. 严防单道虚脱被反打枪，杜绝牺牲中道/头道盲目追求尾道同花顺等劣质理牌
 */
function evaluateLayoutFitness(
  tailEval: EvaluatedTier,
  midEval: EvaluatedTier,
  headEval: EvaluatedTier,
  strategy: 'optimal' | 'solid' | 'flush' | 'balanced'
): number {
  const headBonus = getTierBonusWater('head', headEval).bonus;
  const midBonus = getTierBonusWater('mid', midEval).bonus;
  const tailBonus = getTierBonusWater('tail', tailEval).bonus;

  // 1. 头道实战真实胜率测算 (3张牌维度)
  let ph = 0;
  if (headEval.type === 'triplet') {
    const trip = Math.floor((headEval.scoreRank % MULT_CAT) / MULT_R1);
    ph = 0.995 + (trip === 14 ? 0.005 : trip * 0.0003);
  } else if (headEval.type === 'pair') {
    const pairRank = Math.floor((headEval.scoreRank % MULT_CAT) / MULT_R1);
    const kicker = Math.floor((headEval.scoreRank % MULT_R1) / MULT_R2);
    ph = 0.55 + (pairRank - 2) * 0.035 + kicker * 0.001;
  } else {
    const highRank = Math.floor((headEval.scoreRank % MULT_CAT) / MULT_R1);
    const secRank = Math.floor((headEval.scoreRank % MULT_R1) / MULT_R2);
    if (highRank >= 14) ph = 0.32 + secRank * 0.008;
    else if (highRank >= 13) ph = 0.22 + secRank * 0.006;
    else if (highRank >= 12) ph = 0.14 + secRank * 0.004;
    else ph = Math.max(0.01, 0.05 * (highRank / 11));
  }

  // 2. 中道实战真实胜率测算 (5张牌维度)
  let pm = 0;
  switch (midEval.type) {
    case 'five_of_a_kind': pm = 1.0; break;
    case 'straight_flush': pm = 0.999; break;
    case 'quads': pm = 0.99; break;
    case 'full_house': {
      const trip = Math.floor((midEval.scoreRank % MULT_CAT) / MULT_R1);
      pm = 0.86 + (trip - 2) * 0.01;
      break;
    }
    case 'flush': {
      const high = Math.floor((midEval.scoreRank % MULT_CAT) / MULT_R1);
      pm = 0.68 + (high - 6) * 0.025;
      break;
    }
    case 'straight': {
      const high = Math.floor((midEval.scoreRank % MULT_CAT) / MULT_R1);
      pm = 0.52 + (high - 5) * 0.03;
      break;
    }
    case 'triplet': {
      const trip = Math.floor((midEval.scoreRank % MULT_CAT) / MULT_R1);
      pm = 0.38 + (trip - 2) * 0.02;
      break;
    }
    case 'two_pairs': {
      const p1 = Math.floor((midEval.scoreRank % MULT_CAT) / MULT_R1);
      const p2 = Math.floor((midEval.scoreRank % MULT_R1) / MULT_R2);
      pm = 0.18 + (p1 - 3) * 0.02 + (p2 - 2) * 0.006;
      break;
    }
    case 'pair': {
      const pair = Math.floor((midEval.scoreRank % MULT_CAT) / MULT_R1);
      pm = 0.03 + (pair - 2) * 0.01;
      break;
    }
    default: pm = 0.005; break;
  }

  // 3. 尾道实战真实胜率测算 (5张牌压阵维度)
  let pt = 0;
  switch (tailEval.type) {
    case 'five_of_a_kind': pt = 1.0; break;
    case 'straight_flush': pt = 0.995; break;
    case 'quads': pt = 0.98; break;
    case 'full_house': {
      const trip = Math.floor((tailEval.scoreRank % MULT_CAT) / MULT_R1);
      pt = 0.55 + (trip - 2) * 0.028;
      break;
    }
    case 'flush': {
      const high = Math.floor((tailEval.scoreRank % MULT_CAT) / MULT_R1);
      pt = 0.32 + (high - 6) * 0.025;
      break;
    }
    case 'straight': {
      const high = Math.floor((tailEval.scoreRank % MULT_CAT) / MULT_R1);
      pt = 0.16 + (high - 5) * 0.022;
      break;
    }
    case 'triplet': {
      const trip = Math.floor((tailEval.scoreRank % MULT_CAT) / MULT_R1);
      pt = 0.06 + (trip - 2) * 0.008;
      break;
    }
    case 'two_pairs': {
      const p1 = Math.floor((tailEval.scoreRank % MULT_CAT) / MULT_R1);
      pt = 0.02 + (p1 - 3) * 0.005;
      break;
    }
    case 'pair': pt = 0.005; break;
    default: pt = 0.001; break;
  }

  // 4. 三家对局全位面期望模型 (Expected Value Modeling)
  const oppCount = 3;
  const pWinAll = pt * pm * ph;
  const pLoseAll = (1 - pt) * (1 - pm) * (1 - ph);
  const pWin2 = pt * pm * (1 - ph) + pt * (1 - pm) * ph + (1 - pt) * pm * ph;
  const pLose2 = (1 - pt) * (1 - pm) * ph + (1 - pt) * pm * (1 - ph) + pt * (1 - pm) * (1 - ph);

  // 单家水数净值期望 (完胜打枪翻倍，赢2道 +1水，输2道 -1水，全败被打枪翻倍；打枪时道数喜水亦随总水数翻倍)
  const evBasePerOpp = pWinAll * 6 + pWin2 * 1 - pLose2 * 1 - pLoseAll * 6;
  const evBonusPerOpp =
    (pt * tailBonus + pm * midBonus + ph * headBonus) +
    pWinAll * (tailBonus + midBonus + headBonus);

  // 三家总期望与全垒打翻倍加成
  const evTotal = (evBasePerOpp + evBonusPerOpp) * oppCount;
  const pGrandSlam = Math.pow(pWinAll, oppCount);
  const grandSlamVal = pGrandSlam * Math.max(0, evTotal);

  let totalFitness = (evTotal + grandSlamVal) * 10;

  // 策略微调权重
  if (strategy === 'solid') {
    if (tailEval.type === 'full_house' || tailEval.type === 'quads' || tailEval.type === 'straight_flush') {
      totalFitness += 40;
    }
  } else if (strategy === 'flush') {
    if (tailEval.type === 'flush' || midEval.type === 'flush') {
      totalFitness += 40;
    }
  } else if (strategy === 'balanced') {
    const minP = Math.min(pt, pm, ph);
    totalFitness += minP * 80;
  }

  return totalFitness;
}

/**
 * 智能理牌顶级优化器 (一键最优 / 战术策略理牌)
 * 遍历评估所有组合，100% 杜绝倒水相公，最大化期望水数与喜水
 */
export function autoArrangeThirteen(
  cards: SSSCard[],
  strategy: 'optimal' | 'solid' | 'flush' | 'balanced' = 'optimal'
): OptimalArrangementResult {
  if (cards.length !== 13) {
    return {
      head: cards.slice(0, 3),
      mid: cards.slice(3, 8),
      tail: cards.slice(8, 13),
      fitness: 0,
      strategyLabel: '默认分组',
    };
  }

  const special = detectAutoSpecialHand(cards);
  // 若有无需摆牌即可直接触发免摆的特殊牌型推荐阵型，直接权威返回
  if (
    special &&
    special.recommendedLayout &&
    !isFoulHand(special.recommendedLayout.head, special.recommendedLayout.mid, special.recommendedLayout.tail)
  ) {
    return {
      head: special.recommendedLayout.head,
      mid: special.recommendedLayout.mid,
      tail: special.recommendedLayout.tail,
      specialHand: special,
      fitness: 9999 + special.bonusWater * 100,
      strategyLabel: `特殊牌型【${special.name}】`,
    };
  }

  interface Subset5 {
    mask: number;
    indices: number[];
    evaluated: EvaluatedTier;
    scoreRank: number;
  }

  const subsetMap = new Map<number, Subset5>();
  const allSubsets: Subset5[] = [];

  for (let i = 0; i < COMBINATIONS_13_5.length; i++) {
    const idxs = COMBINATIONS_13_5[i];
    let mask = 0;
    const c5: SSSCard[] = [];
    for (let k = 0; k < 5; k++) {
      mask |= 1 << idxs[k];
      c5.push(cards[idxs[k]]);
    }
    const evaluated = evaluate5CardTier(c5);
    const item: Subset5 = {
      mask,
      indices: idxs,
      evaluated,
      scoreRank: evaluated.scoreRank,
    };
    subsetMap.set(mask, item);
    allSubsets.push(item);
  }

  allSubsets.sort((a, b) => b.scoreRank - a.scoreRank);

  let bestFitness = -Infinity;
  let bestHead: SSSCard[] = [];
  let bestMid: SSSCard[] = [];
  let bestTail: SSSCard[] = [];

  for (let tIdx = 0; tIdx < allSubsets.length; tIdx++) {
    const tailItem = allSubsets[tIdx];
    const tailMask = tailItem.mask;
    const tailScore = tailItem.scoreRank;

    const remIndices: number[] = [];
    for (let i = 0; i < 13; i++) {
      if ((tailMask & (1 << i)) === 0) {
        remIndices.push(i);
      }
    }

    for (let mIdx = 0; mIdx < COMBINATIONS_8_5.length; mIdx++) {
      const midRel = COMBINATIONS_8_5[mIdx];
      let midMask = 0;
      for (let k = 0; k < 5; k++) {
        midMask |= 1 << remIndices[midRel[k]];
      }

      const midItem = subsetMap.get(midMask)!;

      // 倒水剪枝 1：尾道必须 >= 中道 (完全统一比较)
      if (midItem.scoreRank > tailScore) {
        continue;
      }

      const headCards: SSSCard[] = [];
      for (let k = 0; k < 8; k++) {
        if (!midRel.includes(k)) {
          headCards.push(cards[remIndices[k]]);
        }
      }

      const headEval = evaluate3CardTier(headCards);

      // 倒水剪枝 2：中道必须 >= 头道 (完全统一比较)
      if (headEval.scoreRank > midItem.scoreRank) {
        continue;
      }

      // 终极倒水拦截：确保候选阵型绝不倒水
      if (isFoulHand(headCards, midItem.evaluated.cards, tailItem.evaluated.cards)) {
        continue;
      }

      const fitness = evaluateLayoutFitness(tailItem.evaluated, midItem.evaluated, headEval, strategy);

      if (fitness > bestFitness) {
        bestFitness = fitness;
        bestTail = tailItem.evaluated.cards;
        bestMid = midItem.evaluated.cards;
        bestHead = headCards;
      }
    }
  }

  // 兜底校验：绝不允许返回倒水牌型
  if (bestTail.length === 0 || isFoulHand(bestHead, bestMid, bestTail)) {
    // 强制寻找任何一个绝对不倒水的合法解
    for (let tIdx = 0; tIdx < allSubsets.length; tIdx++) {
      const tailItem = allSubsets[tIdx];
      const remIndices: number[] = [];
      for (let i = 0; i < 13; i++) {
        if ((tailItem.mask & (1 << i)) === 0) remIndices.push(i);
      }
      for (let mIdx = 0; mIdx < COMBINATIONS_8_5.length; mIdx++) {
        const midRel = COMBINATIONS_8_5[mIdx];
        let midMask = 0;
        for (let k = 0; k < 5; k++) midMask |= 1 << remIndices[midRel[k]];
        const midItem = subsetMap.get(midMask)!;
        if (midItem.scoreRank > tailItem.scoreRank) continue;

        const headCards: SSSCard[] = [];
        for (let k = 0; k < 8; k++) {
          if (!midRel.includes(k)) headCards.push(cards[remIndices[k]]);
        }

        if (!isFoulHand(headCards, midItem.evaluated.cards, tailItem.evaluated.cards)) {
          bestTail = tailItem.evaluated.cards;
          bestMid = midItem.evaluated.cards;
          bestHead = headCards;
          break;
        }
      }
      if (bestTail.length > 0) break;
    }
  }

  // 终极安全保底：若因极端情况仍未匹配，按点数绝对降序排列（确保尾道 >= 中道 >= 头道）
  if (bestTail.length === 0 || isFoulHand(bestHead, bestMid, bestTail)) {
    const fallbackSorted = [...cards].sort((a, b) => b.rank - a.rank || b.suitVal - a.suitVal);
    bestTail = fallbackSorted.slice(0, 5);
    bestMid = fallbackSorted.slice(5, 10);
    bestHead = fallbackSorted.slice(10, 13);
  }

  const stratLabel =
    strategy === 'solid'
      ? '稳健葫芦'
      : strategy === 'flush'
      ? '同花攻势'
      : strategy === 'balanced'
      ? '三道均衡'
      : '一键最优';

  return {
    head: bestHead,
    mid: bestMid,
    tail: bestTail,
    specialHand: special,
    fitness: bestFitness,
    strategyLabel: special ? `特殊牌型【${special.name}】` : stratLabel,
  };
}

// -------------------------------------------------------------
// 比牌对决与计分结算 (Showdown & Settlement)
// -------------------------------------------------------------

export interface TierMatchDetail {
  tierName: '头道' | '中道' | '尾道';
  myLabel: string;
  oppLabel: string;
  winner: 'me' | 'opp' | 'tie';
  baseWater: number;
  bonusWater: number;
  netWater: number;
  bonusDesc?: string;
}

export interface ThirteenVersusResult {
  oppSeat: number;
  oppName: string;
  tiers: TierMatchDetail[];
  isShot: boolean;
  shotBy?: boolean;
  isFoulOpp: boolean;
  isFoulMe: boolean;
  specialMe?: SpecialHandResult | null;
  specialOpp?: SpecialHandResult | null;
  rawWater: number;
  multiplier: number;
  finalWater: number;
  summary: string;
}

/**
 * 特殊牌同类型精准破平 (Special Hand Tiebreaker)
 * 严格按照十三水权威规则与花色层级 (♠ 黑桃 > ♥ 红桃 > ♣ 梅花 > ♦ 方块)
 */
function breakSpecialHandTie(
  specialMe: SpecialHandResult,
  myCards: SSSCard[],
  specialOpp: SpecialHandResult,
  oppCards: SSSCard[],
  myHand: { head: SSSCard[]; mid: SSSCard[]; tail: SSSCard[] },
  oppHand: { head: SSSCard[]; mid: SSSCard[]; tail: SSSCard[] }
): 'me' | 'opp' | 'tie' {
  if (specialMe.bonusWater > specialOpp.bonusWater) return 'me';
  if (specialMe.bonusWater < specialOpp.bonusWater) return 'opp';

  const type = specialMe.type;

  // 1. 一条清龙：比青龙同花花色 (♠ > ♥ > ♣ > ♦)
  if (type === 'supreme_dragon') {
    const mySuit = myCards[0].suitVal;
    const oppSuit = oppCards[0].suitVal;
    if (mySuit > oppSuit) return 'me';
    if (mySuit < oppSuit) return 'opp';
    return 'tie';
  }

  // 2. 杂色一条龙：由大到小比对 A, K, Q, J... 牌张的花色 (♠ > ♥ > ♣ > ♦)
  if (type === 'dragon') {
    const mySorted = [...myCards].sort((a, b) => b.rank - a.rank);
    const oppSorted = [...oppCards].sort((a, b) => b.rank - a.rank);
    for (let i = 0; i < 13; i++) {
      if (mySorted[i].suitVal > oppSorted[i].suitVal) return 'me';
      if (mySorted[i].suitVal < oppSorted[i].suitVal) return 'opp';
    }
    return 'tie';
  }

  // 同水数(6分)但不同特殊牌型（如三同花 vs 三顺子 vs 六对半 vs 五对三条）：按尾/中/头逐道比较，完全对称
  if (specialMe.type !== specialOpp.type || type === 'three_flushes' || type === 'three_straights') {
    const myLayout =
      type === 'three_flushes' || type === 'three_straights'
        ? myHand
        : specialMe.recommendedLayout || myHand;
    const oppLayout =
      specialOpp.type === 'three_flushes' || specialOpp.type === 'three_straights'
        ? oppHand
        : specialOpp.recommendedLayout || oppHand;
    const myT = evaluate5CardTier(myLayout.tail);
    const oppT = evaluate5CardTier(oppLayout.tail);
    if (myT.scoreRank > oppT.scoreRank) return 'me';
    if (myT.scoreRank < oppT.scoreRank) return 'opp';

    const myM = evaluate5CardTier(myLayout.mid);
    const oppM = evaluate5CardTier(oppLayout.mid);
    if (myM.scoreRank > oppM.scoreRank) return 'me';
    if (myM.scoreRank < oppM.scoreRank) return 'opp';

    const myH = evaluate3CardTier(myLayout.head);
    const oppH = evaluate3CardTier(oppLayout.head);
    if (myH.scoreRank > oppH.scoreRank) return 'me';
    if (myH.scoreRank < oppH.scoreRank) return 'opp';
    return 'tie';
  }

  // 3. 五对三条（含带四条变体）：先比四条，再比三条，再比剩余对子
  if (type === 'five_pairs_one_triplet') {
    const buildGroups = (list: SSSCard[]) => {
      const m: Record<number, SSSCard[]> = {};
      list.forEach((c) => {
        if (!m[c.rank]) m[c.rank] = [];
        m[c.rank].push(c);
      });
      const quads = Object.entries(m).filter(([_, cs]) => cs.length === 4).map(([r]) => Number(r)).sort((a, b) => b - a);
      const trip = Number(Object.entries(m).find(([_, cs]) => cs.length === 3)?.[0] || 0);
      const pairs = Object.entries(m).filter(([_, cs]) => cs.length === 2).map(([r]) => Number(r)).sort((a, b) => b - a);
      return { map: m, quads, trip, pairs };
    };
    const g1 = buildGroups(myCards);
    const g2 = buildGroups(oppCards);
    for (let i = 0; i < Math.min(g1.quads.length, g2.quads.length); i++) {
      if (g1.quads[i] !== g2.quads[i]) return g1.quads[i] > g2.quads[i] ? 'me' : 'opp';
    }
    if (g1.trip !== g2.trip) return g1.trip > g2.trip ? 'me' : 'opp';
    const ts1 = Math.max(...(g1.map[g1.trip] || []).map((c) => c.suitVal), 0);
    const ts2 = Math.max(...(g2.map[g2.trip] || []).map((c) => c.suitVal), 0);
    if (ts1 !== ts2) return ts1 > ts2 ? 'me' : 'opp';
    for (let i = 0; i < Math.min(g1.pairs.length, g2.pairs.length); i++) {
      if (g1.pairs[i] !== g2.pairs[i]) return g1.pairs[i] > g2.pairs[i] ? 'me' : 'opp';
      const s1 = Math.max(...g1.map[g1.pairs[i]].map((c) => c.suitVal));
      const s2 = Math.max(...g2.map[g2.pairs[i]].map((c) => c.suitVal));
      if (s1 !== s2) return s1 > s2 ? 'me' : 'opp';
    }
    return 'tie';
  }

  // 4. 六对半（含带四条变体）：先比四条，再由大到小比其余对子及最大花色，最后比单张
  if (type === 'six_and_half_pairs') {
    const buildGroups = (list: SSSCard[]) => {
      const m: Record<number, SSSCard[]> = {};
      list.forEach((c) => {
        if (!m[c.rank]) m[c.rank] = [];
        m[c.rank].push(c);
      });
      const quads = Object.entries(m).filter(([_, cs]) => cs.length === 4).map(([r]) => Number(r)).sort((a, b) => b - a);
      const pairs = Object.entries(m).filter(([_, cs]) => cs.length === 2).map(([r]) => Number(r)).sort((a, b) => b - a);
      const single = Object.values(m).find((cs) => cs.length === 1)?.[0];
      return { map: m, quads, pairs, single };
    };
    const g1 = buildGroups(myCards);
    const g2 = buildGroups(oppCards);

    for (let i = 0; i < Math.min(g1.quads.length, g2.quads.length); i++) {
      if (g1.quads[i] !== g2.quads[i]) return g1.quads[i] > g2.quads[i] ? 'me' : 'opp';
    }
    for (let i = 0; i < Math.min(g1.pairs.length, g2.pairs.length); i++) {
      if (g1.pairs[i] !== g2.pairs[i]) return g1.pairs[i] > g2.pairs[i] ? 'me' : 'opp';
      const myPairMaxSuit = Math.max(...g1.map[g1.pairs[i]].map((c) => c.suitVal));
      const oppPairMaxSuit = Math.max(...g2.map[g2.pairs[i]].map((c) => c.suitVal));
      if (myPairMaxSuit !== oppPairMaxSuit) return myPairMaxSuit > oppPairMaxSuit ? 'me' : 'opp';
    }
    if (g1.single && g2.single) {
      if (g1.single.rank !== g2.single.rank) return g1.single.rank > g2.single.rank ? 'me' : 'opp';
      if (g1.single.suitVal !== g2.single.suitVal) return g1.single.suitVal > g2.single.suitVal ? 'me' : 'opp';
    }
    return 'tie';
  }

  return 'tie';
}

export interface ComparePlayerOptions {
  myUseSpecial?: boolean;
  oppUseSpecial?: boolean;
  mySpecialOverride?: SpecialHandResult | null;
  oppSpecialOverride?: SpecialHandResult | null;
}

export function compareTwoPlayers(
  myHand: { head: SSSCard[]; mid: SSSCard[]; tail: SSSCard[] },
  oppHand: { head: SSSCard[]; mid: SSSCard[]; tail: SSSCard[] },
  oppSeat: number = 1,
  oppName: string = '牌友',
  options?: ComparePlayerOptions
): ThirteenVersusResult {
  const allMyCards = [...myHand.head, ...myHand.mid, ...myHand.tail];
  const allOppCards = [...oppHand.head, ...oppHand.mid, ...oppHand.tail];

  const specialMe =
    options?.myUseSpecial === false
      ? null
      : options?.mySpecialOverride !== undefined
      ? options.mySpecialOverride
      : detectEffectiveSpecialHand(myHand.head, myHand.mid, myHand.tail);
  const specialOpp =
    options?.oppUseSpecial === false
      ? null
      : options?.oppSpecialOverride !== undefined
      ? options.oppSpecialOverride
      : detectEffectiveSpecialHand(oppHand.head, oppHand.mid, oppHand.tail);

  if (specialMe || specialOpp) {
    if (specialMe && specialOpp) {
      let finalW = 0;
      let summaryText = '';
      let winner: 'me' | 'opp' | 'tie' = 'tie';

      if (specialMe.bonusWater !== specialOpp.bonusWater) {
        finalW = specialMe.bonusWater - specialOpp.bonusWater;
        winner = finalW > 0 ? 'me' : 'opp';
        summaryText = `双方皆为特殊牌！我方【${specialMe.name}】对战【${oppName}】的【${specialOpp.name}】，净胜 ${
          finalW >= 0 ? `+${finalW}` : finalW
        } 水`;
      } else {
        const tieResult = breakSpecialHandTie(specialMe, allMyCards, specialOpp, allOppCards, myHand, oppHand);
        winner = tieResult;
        if (tieResult === 'me') {
          finalW = specialMe.bonusWater;
          summaryText = `双方同为【${specialMe.name}】！比对牌型花色我方更胜一筹，赢取【${oppName}】+${finalW} 水`;
        } else if (tieResult === 'opp') {
          finalW = -specialOpp.bonusWater;
          summaryText = `双方同为【${specialMe.name}】！【${oppName}】牌型花色更占优势，我方输付 ${finalW} 水`;
        } else {
          finalW = 0;
          summaryText = `双方同为【${specialMe.name}】且牌面完全相同，双方打和 0 水`;
        }
      }

      const t1 = Math.trunc(finalW / 3);
      const t2 = Math.trunc(finalW / 3);
      const t3 = finalW - t1 - t2;

      const specialTiers: TierMatchDetail[] = [
        {
          tierName: '头道',
          myLabel: specialMe.name,
          oppLabel: specialOpp.name,
          winner,
          baseWater: 0,
          bonusWater: t1,
          netWater: t1,
          bonusDesc: finalW > 0 ? `特殊牌胜出` : finalW < 0 ? `特殊牌劣势` : `特殊牌打和`,
        },
        {
          tierName: '中道',
          myLabel: specialMe.name,
          oppLabel: specialOpp.name,
          winner,
          baseWater: 0,
          bonusWater: t2,
          netWater: t2,
          bonusDesc: finalW > 0 ? `特殊牌胜出` : finalW < 0 ? `特殊牌劣势` : `特殊牌打和`,
        },
        {
          tierName: '尾道',
          myLabel: specialMe.name,
          oppLabel: specialOpp.name,
          winner,
          baseWater: 0,
          bonusWater: t3,
          netWater: t3,
          bonusDesc: finalW > 0 ? `特殊牌胜出` : finalW < 0 ? `特殊牌劣势` : `特殊牌打和`,
        },
      ];

      return {
        oppSeat,
        oppName,
        tiers: specialTiers,
        isShot: false,
        isFoulOpp: false,
        isFoulMe: false,
        specialMe,
        specialOpp,
        rawWater: finalW,
        multiplier: 1,
        finalWater: finalW,
        summary: summaryText,
      };
    }

    if (specialMe) {
      const finalW = specialMe.bonusWater;
      const t1 = Math.trunc(finalW / 3);
      const t2 = Math.trunc(finalW / 3);
      const t3 = finalW - t1 - t2;
      const specialTiers: TierMatchDetail[] = [
        {
          tierName: '头道',
          myLabel: specialMe.name,
          oppLabel: '特殊免比',
          winner: 'me',
          baseWater: 0,
          bonusWater: t1,
          netWater: t1,
          bonusDesc: `特殊牌【${specialMe.name}】通关`,
        },
        {
          tierName: '中道',
          myLabel: specialMe.name,
          oppLabel: '特殊免比',
          winner: 'me',
          baseWater: 0,
          bonusWater: t2,
          netWater: t2,
          bonusDesc: `特殊牌【${specialMe.name}】通关`,
        },
        {
          tierName: '尾道',
          myLabel: specialMe.name,
          oppLabel: '特殊免比',
          winner: 'me',
          baseWater: 0,
          bonusWater: t3,
          netWater: t3,
          bonusDesc: `特殊牌【${specialMe.name}】通关`,
        },
      ];

      return {
        oppSeat,
        oppName,
        tiers: specialTiers,
        isShot: false,
        isFoulOpp: false,
        isFoulMe: false,
        specialMe,
        specialOpp: null,
        rawWater: finalW,
        multiplier: 1,
        finalWater: finalW,
        summary: `🎉 我方特殊牌【${specialMe.name}】免比三道！直取【${oppName}】+${finalW} 水`,
      };
    }

    if (specialOpp) {
      const finalW = -specialOpp.bonusWater;
      const t1 = Math.trunc(finalW / 3);
      const t2 = Math.trunc(finalW / 3);
      const t3 = finalW - t1 - t2;
      const specialTiers: TierMatchDetail[] = [
        {
          tierName: '头道',
          myLabel: '特殊免比',
          oppLabel: specialOpp.name,
          winner: 'opp',
          baseWater: 0,
          bonusWater: t1,
          netWater: t1,
          bonusDesc: `对手【${specialOpp.name}】通关`,
        },
        {
          tierName: '中道',
          myLabel: '特殊免比',
          oppLabel: specialOpp.name,
          winner: 'opp',
          baseWater: 0,
          bonusWater: t2,
          netWater: t2,
          bonusDesc: `对手【${specialOpp.name}】通关`,
        },
        {
          tierName: '尾道',
          myLabel: '特殊免比',
          oppLabel: specialOpp.name,
          winner: 'opp',
          baseWater: 0,
          bonusWater: t3,
          netWater: t3,
          bonusDesc: `对手【${specialOpp.name}】通关`,
        },
      ];

      return {
        oppSeat,
        oppName,
        tiers: specialTiers,
        isShot: false,
        isFoulOpp: false,
        isFoulMe: false,
        specialMe: null,
        specialOpp,
        rawWater: finalW,
        multiplier: 1,
        finalWater: finalW,
        summary: `【${oppName}】展出特殊牌【${specialOpp.name}】！我方输付 ${finalW} 水`,
      };
    }
  }

  const isFoulMe = isFoulHand(myHand.head, myHand.mid, myHand.tail);
  const isFoulOpp = isFoulHand(oppHand.head, oppHand.mid, oppHand.tail);

  if (isFoulMe && isFoulOpp) {
    const bothFoulTiers: TierMatchDetail[] = [
      { tierName: '头道', myLabel: '倒水相公', oppLabel: '倒水相公', winner: 'tie', baseWater: 0, bonusWater: 0, netWater: 0, bonusDesc: '双方倒水打和' },
      { tierName: '中道', myLabel: '倒水相公', oppLabel: '倒水相公', winner: 'tie', baseWater: 0, bonusWater: 0, netWater: 0, bonusDesc: '双方倒水打和' },
      { tierName: '尾道', myLabel: '倒水相公', oppLabel: '倒水相公', winner: 'tie', baseWater: 0, bonusWater: 0, netWater: 0, bonusDesc: '双方倒水打和' },
    ];
    return {
      oppSeat,
      oppName,
      tiers: bothFoulTiers,
      isShot: false,
      isFoulOpp: true,
      isFoulMe: true,
      rawWater: 0,
      multiplier: 1,
      finalWater: 0,
      summary: `双方均倒水相公，按规则打和 0 水`,
    };
  }

  if (isFoulMe) {
    const myH = evaluate3CardTier(myHand.head);
    const myM = evaluate5CardTier(myHand.mid);
    const myT = evaluate5CardTier(myHand.tail);
    const oppH = evaluate3CardTier(oppHand.head);
    const oppM = evaluate5CardTier(oppHand.mid);
    const oppT = evaluate5CardTier(oppHand.tail);
    const oppBonusH = getTierBonusWater('head', oppH).bonus;
    const oppBonusM = getTierBonusWater('mid', oppM).bonus;
    const oppBonusT = getTierBonusWater('tail', oppT).bonus;
    const oppBonus = oppBonusH + oppBonusM + oppBonusT;
    const finalW = -(6 + oppBonus);
    const foulTiers: TierMatchDetail[] = [
      {
        tierName: '头道',
        myLabel: `${myH.name}(倒水)`,
        oppLabel: oppH.name,
        winner: 'opp',
        baseWater: -2,
        bonusWater: -oppBonusH,
        netWater: -(2 + oppBonusH),
        bonusDesc: oppBonusH ? `对手${getTierBonusWater('head', oppH).desc}` : '倒水判负',
      },
      {
        tierName: '中道',
        myLabel: `${myM.name}(倒水)`,
        oppLabel: oppM.name,
        winner: 'opp',
        baseWater: -2,
        bonusWater: -oppBonusM,
        netWater: -(2 + oppBonusM),
        bonusDesc: oppBonusM ? `对手${getTierBonusWater('mid', oppM).desc}` : '倒水判负',
      },
      {
        tierName: '尾道',
        myLabel: `${myT.name}(倒水)`,
        oppLabel: oppT.name,
        winner: 'opp',
        baseWater: -2,
        bonusWater: -oppBonusT,
        netWater: -(2 + oppBonusT),
        bonusDesc: oppBonusT ? `对手${getTierBonusWater('tail', oppT).desc}` : '倒水判负',
      },
    ];
    return {
      oppSeat,
      oppName,
      tiers: foulTiers,
      isShot: false,
      shotBy: true,
      isFoulOpp: false,
      isFoulMe: true,
      rawWater: finalW,
      multiplier: 1,
      finalWater: finalW,
      summary: `我方摆牌倒水相公！被【${oppName}】全胜打枪惩罚 ${finalW} 水`,
    };
  }

  if (isFoulOpp) {
    const myH = evaluate3CardTier(myHand.head);
    const myM = evaluate5CardTier(myHand.mid);
    const myT = evaluate5CardTier(myHand.tail);
    const oppH = evaluate3CardTier(oppHand.head);
    const oppM = evaluate5CardTier(oppHand.mid);
    const oppT = evaluate5CardTier(oppHand.tail);
    const myBonusH = getTierBonusWater('head', myH).bonus;
    const myBonusM = getTierBonusWater('mid', myM).bonus;
    const myBonusT = getTierBonusWater('tail', myT).bonus;
    const myBonus = myBonusH + myBonusM + myBonusT;
    const finalW = 6 + myBonus;
    const foulTiers: TierMatchDetail[] = [
      {
        tierName: '头道',
        myLabel: myH.name,
        oppLabel: `${oppH.name}(倒水)`,
        winner: 'me',
        baseWater: 2,
        bonusWater: myBonusH,
        netWater: 2 + myBonusH,
        bonusDesc: myBonusH ? getTierBonusWater('head', myH).desc : '全胜进账',
      },
      {
        tierName: '中道',
        myLabel: myM.name,
        oppLabel: `${oppM.name}(倒水)`,
        winner: 'me',
        baseWater: 2,
        bonusWater: myBonusM,
        netWater: 2 + myBonusM,
        bonusDesc: myBonusM ? getTierBonusWater('mid', myM).desc : '全胜进账',
      },
      {
        tierName: '尾道',
        myLabel: myT.name,
        oppLabel: `${oppT.name}(倒水)`,
        winner: 'me',
        baseWater: 2,
        bonusWater: myBonusT,
        netWater: 2 + myBonusT,
        bonusDesc: myBonusT ? getTierBonusWater('tail', myT).desc : '全胜进账',
      },
    ];
    return {
      oppSeat,
      oppName,
      tiers: foulTiers,
      isShot: true,
      shotBy: false,
      isFoulOpp: true,
      isFoulMe: false,
      rawWater: finalW,
      multiplier: 1,
      finalWater: finalW,
      summary: `【${oppName}】摆牌倒水相公！我方全胜打枪进账 +${finalW} 水`,
    };
  }

  // 正常比牌流程
  const myH = evaluate3CardTier(myHand.head);
  const myM = evaluate5CardTier(myHand.mid);
  const myT = evaluate5CardTier(myHand.tail);

  const opH = evaluate3CardTier(oppHand.head);
  const opM = evaluate5CardTier(oppHand.mid);
  const opT = evaluate5CardTier(oppHand.tail);

  const tierDetails: TierMatchDetail[] = [];

  function areCardsIdentical(c1: SSSCard[], c2: SSSCard[]): boolean {
    if (c1.length !== c2.length) return false;
    const s1 = [...c1].sort((a, b) => b.rank - a.rank || b.suitVal - a.suitVal);
    const s2 = [...c2].sort((a, b) => b.rank - a.rank || b.suitVal - a.suitVal);
    return s1.every((c, idx) => c.rank === s2[idx].rank && c.suitVal === s2[idx].suitVal);
  }

  function computeTierShowdown(
    tierName: 'head' | 'mid' | 'tail',
    myCards: SSSCard[],
    opCards: SSSCard[],
    myEval: EvaluatedTier,
    opEval: EvaluatedTier
  ): TierMatchDetail {
    const isIdentical = areCardsIdentical(myCards, opCards);
    let base = 0;
    let winner: 'me' | 'opp' | 'tie' = 'tie';

    if (isIdentical) {
      winner = 'tie';
      base = 0;
    } else if (myEval.scoreRank > opEval.scoreRank) {
      winner = 'me';
      base = 1;
    } else if (myEval.scoreRank < opEval.scoreRank) {
      winner = 'opp';
      base = -1;
    }

    const myB = getTierBonusWater(tierName, myEval);
    const opB = getTierBonusWater(tierName, opEval);
    let bonus = 0;
    let desc = '';

    if (winner === 'me') {
      const netBonus = Math.max(0, myB.bonus - opB.bonus);
      bonus = netBonus;
      if (myB.bonus > 0 && opB.bonus > 0) {
        desc = `${myB.desc} (抵扣对手喜水差额+${netBonus}水)`;
      } else if (myB.bonus > 0) {
        desc = myB.desc;
      }
    } else if (winner === 'opp') {
      const netBonus = Math.max(0, opB.bonus - myB.bonus);
      bonus = -netBonus;
      if (myB.bonus > 0 && opB.bonus > 0) {
        desc = `对手${opB.desc} (抵扣我方喜水差额-${netBonus}水)`;
      } else if (opB.bonus > 0) {
        desc = `对手${opB.desc}`;
      }
    }

    const tierZh = tierName === 'head' ? '头道' : tierName === 'mid' ? '中道' : '尾道';
    return {
      tierName: tierZh,
      myLabel: myEval.name,
      oppLabel: opEval.name,
      winner,
      baseWater: base,
      bonusWater: bonus,
      netWater: base + bonus,
      bonusDesc: desc,
    };
  }

  tierDetails.push(computeTierShowdown('head', myHand.head, oppHand.head, myH, opH));
  tierDetails.push(computeTierShowdown('mid', myHand.mid, oppHand.mid, myM, opM));
  tierDetails.push(computeTierShowdown('tail', myHand.tail, oppHand.tail, myT, opT));

  const myWins = tierDetails.filter((t) => t.winner === 'me').length;
  const oppWins = tierDetails.filter((t) => t.winner === 'opp').length;
  const isShot = myWins === 3;
  const shotBy = oppWins === 3;
  const multiplier = isShot || shotBy ? 2 : 1;

  const rawBase = tierDetails.reduce((sum, t) => sum + t.baseWater, 0);
  const rawBonus = tierDetails.reduce((sum, t) => sum + t.bonusWater, 0);
  const rawWater = rawBase + rawBonus;
  const finalWater = rawWater * multiplier;

  let summary = '';
  if (isShot) {
    summary = `💥 完胜打枪【${oppName}】！三道共 +${rawWater} 水打枪翻倍 (${rawWater}×2) = 净胜 +${finalWater} 水`;
  } else if (shotBy) {
    summary = `⚠️ 被【${oppName}】全胜打枪！三道共 ${rawWater} 水被打枪翻倍 (${rawWater}×2) = 净负 ${finalWater} 水`;
  } else {
    summary = `对阵【${oppName}】：${tierDetails[0].winner === 'me' ? '胜' : tierDetails[0].winner === 'opp' ? '负' : '平'} / ${
      tierDetails[1].winner === 'me' ? '胜' : tierDetails[1].winner === 'opp' ? '负' : '平'
    } / ${tierDetails[2].winner === 'me' ? '胜' : tierDetails[2].winner === 'opp' ? '负' : '平'}，净计 ${
      finalWater >= 0 ? `+${finalWater}` : finalWater
    } 水`;
  }

  return {
    oppSeat,
    oppName,
    tiers: tierDetails,
    isShot,
    shotBy,
    isFoulOpp: false,
    isFoulMe: false,
    rawWater,
    multiplier,
    finalWater,
    summary,
  };
}

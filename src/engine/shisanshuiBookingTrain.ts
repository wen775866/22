/**
 * 十三张预约场 · 每日06:00结算火车车厢赛核心引擎 (Train Carriage Asynchronous Tournament Engine)
 *
 * 核心机制：
 * 1. 结算周期：每日凌晨 06:00 准时统一比水结算，倒计时实时展示
 * 2. 火车车厢：预约场为一列持续进阶的火车，每节车厢为一个场次（第1节车厢、第2节车厢...）
 * 3. 牌桌规制：每节车厢包含正好 10 张独立牌桌（第1桌 ~ 第10桌）
 *    - 四人场 (four-booking)：1 副扑克 (52张)，东南西北 4 份各 13 张手牌
 *    - 八人场 (eight-booking)：2 副扑克 (104张)，8 个方位各 13 张手牌
 * 4. 选位入席：玩家进入车厢后，首先选择该车厢的固定坐席方位（如四人场选择【东】，八人场选择8个方位之一）
 * 5. 乱序派牌：系统从该车厢 10 张牌桌中随机抽取一张未挑战牌桌的对应方位手牌分配给玩家理牌
 * 6. 连战封牌：理牌确认后封牌提交，玩家可继续挑战，系统乱序分配剩余牌桌中对应方位的手牌
 * 7. 车厢通关：完成该车厢全部 10 张牌桌的选定方位挑战后，完成该场次，可随时发车进入下一节车厢（第二场次）
 * 8. 结算比水：支持每日 06:00 统一结算比水，亦支持随时「提前模拟06:00比水测算」即时查看10桌战绩
 */

import {
  SSSCard,
  autoArrangeThirteen,
  compareTwoPlayers,
  evaluate3CardTier,
  evaluate5CardTier,
  SpecialHandResult,
  ThirteenVersusResult,
} from './shisanshuiRules';

export interface Card {
  id: string;
  rank: number;
  suit: '♠' | '♥' | '♣' | '♦';
  label: string;
  isRed: boolean;
}

export type BookingSeat4 = '东' | '南' | '西' | '北';
export type BookingSeat8 = '东' | '东南' | '南' | '西南' | '西' | '西北' | '北' | '东北';
export type BookingSeat = BookingSeat4 | BookingSeat8;

export const MAX_BOOKING_CARRIAGES = 10;
export const MAX_BOOKING_TABLES_TOTAL = MAX_BOOKING_CARRIAGES * 10;

export const SEATS_4: BookingSeat4[] = ['东', '南', '西', '北'];
export const SEATS_8: BookingSeat8[] = ['东', '东南', '南', '西南', '西', '西北', '北', '东北'];

export const SEAT_DESCRIPTIONS: Record<string, { title: string; desc: string; icon: string }> = {
  东: { title: '东风破浪', desc: '紫气东来 · 祥瑞吉位', icon: '🌅' },
  南: { title: '南方离火', desc: '运筹帷幄 · 势不可挡', icon: '🔥' },
  西: { title: '西方金坚', desc: '坚如磐石 · 稳若泰山', icon: '⛰️' },
  北: { title: '北斗定鼎', desc: '谋定后动 · 掌控全局', icon: '⭐' },
  东南: { title: '东南巽风', desc: '风生水起 · 变幻莫测', icon: '🍃' },
  西南: { title: '西南坤厚', desc: '厚德载物 · 气定神闲', icon: '🍂' },
  西北: { title: '西北乾天', desc: '天行健毅 · 破军夺魁', icon: '⚡' },
  东北: { title: '东北艮山', desc: '山海潜龙 · 蓄势待发', icon: '🏔️' },
};

export interface SubmittedHandTiers {
  front: Card[];
  mid: Card[];
  back: Card[];
  frontLabel: string;
  midLabel: string;
  backLabel: string;
  specialHand?: SpecialHandResult | null;
}

export interface BookingSeatOccupant {
  seat: string;
  playerId: string;
  playerName: string;
  avatar?: string;
  selectedAt: number;
  submittedCount: number;
}

export interface TableSettlementOpponentSummary {
  oppSeat: number;
  seatLabel: string;
  oppName: string;
  isRealPlayer: boolean;
  frontLabel: string;
  midLabel: string;
  backLabel: string;
  frontCards?: Card[];
  midCards?: Card[];
  backCards?: Card[];
  specialHandName?: string;
  finalWater: number;
  isShot: boolean;
  shotBy?: boolean;
  isFoulOpp: boolean;
}

export interface TableSettlementDetail {
  isSettled: boolean;
  totalWater: number;
  netScore: number;
  isGrandSlam: boolean;
  opponentsBreakdown: ThirteenVersusResult[];
  opponentSummaries?: TableSettlementOpponentSummary[];
  settledAt?: number;
}

export interface BookingTableState {
  tableIndex: number; // 1 to 10
  tableName: string; // e.g. "第 1 桌"
  isSubmitted: boolean;
  submittedAt?: number;
  playerSeat: string;
  playerHand?: SubmittedHandTiers;
  tableDeckSeed: string;
  seatCards: Record<string, Card[]>;
  settlement?: TableSettlementDetail;
  realOpponentsSubmittedSeats?: string[];
  settledCycleKey?: string;
  graceFor0600Cycle?: string;
}

export interface BookingCarriageState {
  carriageId?: string; // e.g. four-booking_car_1_g1
  predealtId?: string; // 预发牌库批次编号
  carriageNumber: number; // 1, 2, 3... (player stage number)
  groupIndex?: number; // 1, 2, 3... (parallel cohort within same carriageNumber)
  sceneMode: 'four-booking' | 'eight-booking';
  selectedSeat: string | null; // e.g. '东'
  tables: BookingTableState[]; // exactly 10 tables
  unplayedTableIndices: number[]; // remaining tables to play (1..10)
  currentActiveTableIndex: number | null; // currently selected table
  isCompleted: boolean; // all 10 tables submitted
  joinedAt?: number;
  completedAt?: number;
  seatOccupants?: Record<string, BookingSeatOccupant>;
  settledCycleKey?: string;
  maxCarriages?: number;
  maxTablesTotal?: number;
  isLastCarriage?: boolean;
}

export interface BookingSettlementRecord {
  id: string;
  dateStr: string;
  sceneMode: 'four-booking' | 'eight-booking';
  carriageId?: string;
  carriageNumber: number;
  settledTablesCount: number;
  totalWater: number;
  netScore: number;
  depositAmount?: number;
  coinsDelta?: number;
  balanceAfter?: number;
  settledAt: number;
  isSimulation: boolean;
  settledCycleKey?: string;
  coinsCredited?: boolean;
  tablesSummary: {
    tableIndex: number;
    playerSeat: string;
    totalWater: number;
    specialHandName?: string;
  }[];
}

export interface BookingTrainStorage {
  'four-booking': {
    currentCarriageNumber: number;
    carriages: Record<number, BookingCarriageState>;
  };
  'eight-booking': {
    currentCarriageNumber: number;
    carriages: Record<number, BookingCarriageState>;
  };
  settlementHistory: BookingSettlementRecord[];
}

const STORAGE_KEY_BASE = 'sss_booking_train_data_v2';
let activeStorageScope = 'practice';

export function setActiveBookingScope(userId?: string, isPractice = false): void {
  if (isPractice || !userId) {
    activeStorageScope = 'practice';
  } else {
    activeStorageScope = String(userId).replace(/[^a-zA-Z0-9_-]/g, '_');
  }
}

function getScopedStorageKey(scope?: string): string {
  const s = scope || activeStorageScope || 'practice';
  return `${STORAGE_KEY_BASE}_${s}`;
}

const SUITS: { suit: '♠' | '♥' | '♣' | '♦'; isRed: boolean }[] = [
  { suit: '♠', isRed: false },
  { suit: '♥', isRed: true },
  { suit: '♣', isRed: false },
  { suit: '♦', isRed: true },
];

const RANKS = [
  { rank: 2, label: '2' }, { rank: 3, label: '3' }, { rank: 4, label: '4' },
  { rank: 5, label: '5' }, { rank: 6, label: '6' }, { rank: 7, label: '7' },
  { rank: 8, label: '8' }, { rank: 9, label: '9' }, { rank: 10, label: '10' },
  { rank: 11, label: 'J' }, { rank: 12, label: 'Q' }, { rank: 13, label: 'K' },
  { rank: 14, label: 'A' },
];

function generateShuffledDeck(deckCount: number, seed: string): Card[] {
  const pool: Card[] = [];
  for (let d = 0; d < deckCount; d++) {
    for (const r of RANKS) {
      for (const s of SUITS) {
        pool.push({
          id: `${r.label}-${s.suit}-${d}-${seed}`,
          rank: r.rank,
          suit: s.suit,
          label: r.label,
          isRed: s.isRed,
        });
      }
    }
  }

  // Pseudo-random Fisher-Yates shuffle seeded with table seed
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const seededRandom = () => {
    hash = (hash * 1664525 + 1013904223) >>> 0;
    return hash / 4294967296;
  };

  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(seededRandom() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool;
}

export function toSSSCard(c: Card): SSSCard {
  const suitMap: Record<string, number> = { '♠': 4, '♥': 3, '♣': 2, '♦': 1 };
  return {
    id: c.id,
    rank: c.rank,
    suitVal: suitMap[c.suit] || 1,
    label: c.label,
    suit: c.suit,
    isRed: c.isRed,
  };
}

function createTableState(tableIndex: number, sceneMode: 'four-booking' | 'eight-booking', carriageNum: number): BookingTableState {
  const isEight = sceneMode === 'eight-booking';
  const deckCount = isEight ? 2 : 1;
  const seats = isEight ? SEATS_8 : SEATS_4;
  const seed = `train-car${carriageNum}-tab${tableIndex}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const deck = generateShuffledDeck(deckCount, seed);

  const seatCards: Record<string, Card[]> = {};
  seats.forEach((seat, idx) => {
    seatCards[seat] = deck.slice(idx * 13, (idx + 1) * 13);
  });

  return {
    tableIndex,
    tableName: `第 ${tableIndex} 桌`,
    isSubmitted: false,
    playerSeat: '',
    tableDeckSeed: seed,
    seatCards,
  };
}

function pickRandomSeat(sceneMode: 'four-booking' | 'eight-booking'): BookingSeat {
  const seats = sceneMode === 'eight-booking' ? SEATS_8 : SEATS_4;
  return seats[Math.floor(Math.random() * seats.length)];
}

export function ensureCarriageAutoSeat(
  carriage: BookingCarriageState,
  sceneMode: 'four-booking' | 'eight-booking'
): boolean {
  let changed = false;
  if (!carriage.selectedSeat) {
    carriage.selectedSeat = pickRandomSeat(sceneMode);
    changed = true;
  }
  if (!carriage.joinedAt) {
    carriage.joinedAt = Date.now();
    changed = true;
  }
  const submittedSet = new Set(
    (carriage.tables || []).filter((t) => t.isSubmitted).map((t) => t.tableIndex)
  );
  const cleanUnplayed = (carriage.unplayedTableIndices || []).filter((idx) => !submittedSet.has(idx));
  if (cleanUnplayed.length !== (carriage.unplayedTableIndices || []).length) {
    carriage.unplayedTableIndices = cleanUnplayed;
    changed = true;
  }
  if (cleanUnplayed.length === 0) {
    if (!carriage.isCompleted) {
      carriage.isCompleted = true;
      changed = true;
    }
    if (carriage.currentActiveTableIndex !== null) {
      carriage.currentActiveTableIndex = null;
      changed = true;
    }
  } else if (
    !carriage.currentActiveTableIndex ||
    !cleanUnplayed.includes(carriage.currentActiveTableIndex)
  ) {
    carriage.currentActiveTableIndex =
      cleanUnplayed[Math.floor(Math.random() * cleanUnplayed.length)];
    changed = true;
  }
  return changed;
}

export function createCarriage(carriageNumber: number, sceneMode: 'four-booking' | 'eight-booking'): BookingCarriageState {
  const tables: BookingTableState[] = [];
  for (let i = 1; i <= 10; i++) {
    tables.push(createTableState(i, sceneMode, carriageNumber));
  }
  const carriage: BookingCarriageState = {
    carriageNumber,
    sceneMode,
    selectedSeat: pickRandomSeat(sceneMode),
    tables,
    unplayedTableIndices: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    currentActiveTableIndex: null,
    isCompleted: false,
    joinedAt: Date.now(),
    maxCarriages: MAX_BOOKING_CARRIAGES,
    maxTablesTotal: MAX_BOOKING_TABLES_TOTAL,
    isLastCarriage: carriageNumber >= MAX_BOOKING_CARRIAGES,
  };
  carriage.currentActiveTableIndex =
    carriage.unplayedTableIndices[Math.floor(Math.random() * carriage.unplayedTableIndices.length)];
  return carriage;
}

export function getToday0600CycleInfo(nowDate = new Date()): {
  today0600Ts: number;
  latestCutoffTs: number;
  latestCycleKey: string;
} {
  const today0600 = new Date(nowDate);
  today0600.setHours(6, 0, 0, 0);
  const today0600Ts = today0600.getTime();
  const cutoffDate = new Date(today0600);
  if (nowDate.getTime() < today0600Ts) {
    cutoffDate.setDate(cutoffDate.getDate() - 1);
  }
  const pad = (n: number) => n.toString().padStart(2, '0');
  const latestCycleKey = `${cutoffDate.getFullYear()}-${pad(cutoffDate.getMonth() + 1)}-${pad(cutoffDate.getDate())}_0600`;
  return {
    today0600Ts,
    latestCutoffTs: cutoffDate.getTime(),
    latestCycleKey,
  };
}

export function loadTrainStorage(scope?: string): BookingTrainStorage {
  try {
    const raw = localStorage.getItem(getScopedStorageKey(scope));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed['four-booking'] && parsed['eight-booking']) {
        return parsed;
      }
    }
  } catch (e) {
    console.warn('Failed to load booking train state:', e);
  }

  const initial: BookingTrainStorage = {
    'four-booking': {
      currentCarriageNumber: 1,
      carriages: {
        1: createCarriage(1, 'four-booking'),
      },
    },
    'eight-booking': {
      currentCarriageNumber: 1,
      carriages: {
        1: createCarriage(1, 'eight-booking'),
      },
    },
    settlementHistory: [],
  };
  saveTrainStorage(initial, scope);
  return initial;
}

export function saveTrainStorage(data: BookingTrainStorage, scope?: string): void {
  try {
    localStorage.setItem(getScopedStorageKey(scope), JSON.stringify(data));
  } catch (e) {
    console.warn('Failed to save booking train state:', e);
  }
}

export function getCurrentCarriage(sceneMode: 'four-booking' | 'eight-booking'): BookingCarriageState {
  const storage = loadTrainStorage();
  const modeData = storage[sceneMode];
  let carriage = modeData.carriages[modeData.currentCarriageNumber];
  let dirty = false;
  if (!carriage) {
    carriage = createCarriage(modeData.currentCarriageNumber, sceneMode);
    modeData.carriages[modeData.currentCarriageNumber] = carriage;
    dirty = true;
  } else if (ensureCarriageAutoSeat(carriage, sceneMode)) {
    dirty = true;
  }
  if (dirty) {
    saveTrainStorage(storage);
  }
  return carriage;
}

/**
 * 玩家选择车厢的固定坐席（如东位），并乱序抽取第一张未挑战的牌桌
 */
export function selectCarriageSeat(
  sceneMode: 'four-booking' | 'eight-booking',
  seat: BookingSeat
): { carriage: BookingCarriageState; activeTable: BookingTableState } {
  const storage = loadTrainStorage();
  const modeData = storage[sceneMode];
  const carriage = modeData.carriages[modeData.currentCarriageNumber];

  carriage.selectedSeat = seat;

  if (carriage.unplayedTableIndices.length > 0) {
    const randIdx = Math.floor(Math.random() * carriage.unplayedTableIndices.length);
    const chosenTableNum = carriage.unplayedTableIndices[randIdx];
    carriage.currentActiveTableIndex = chosenTableNum;
  } else {
    carriage.currentActiveTableIndex = null;
    carriage.isCompleted = true;
  }

  saveTrainStorage(storage);
  const activeTable = carriage.tables.find((t) => t.tableIndex === carriage.currentActiveTableIndex)!;
  return { carriage, activeTable };
}

/**
 * 乱序抽取或指定进入当前车厢中下一张未挑战的牌桌
 */
export function pickNextRandomTable(
  sceneMode: 'four-booking' | 'eight-booking',
  specificTableIndex?: number
): { carriage: BookingCarriageState; activeTable: BookingTableState | null } {
  const storage = loadTrainStorage();
  const modeData = storage[sceneMode];
  const carriage = modeData.carriages[modeData.currentCarriageNumber];

  if (!carriage.selectedSeat) {
    ensureCarriageAutoSeat(carriage, sceneMode);
  }

  if (carriage.unplayedTableIndices.length === 0) {
    carriage.currentActiveTableIndex = null;
    carriage.isCompleted = true;
    saveTrainStorage(storage);
    return { carriage, activeTable: null };
  }

  const chosenTableNum =
    typeof specificTableIndex === 'number' && carriage.unplayedTableIndices.includes(specificTableIndex)
      ? specificTableIndex
      : carriage.unplayedTableIndices[Math.floor(Math.random() * carriage.unplayedTableIndices.length)];

  carriage.currentActiveTableIndex = chosenTableNum;

  saveTrainStorage(storage);
  const activeTable = carriage.tables.find((t) => t.tableIndex === chosenTableNum)!;
  return { carriage, activeTable };
}

/**
 * 提交并封存当前牌桌手牌
 */
export function submitCurrentTableHand(
  sceneMode: 'four-booking' | 'eight-booking',
  handTiers: SubmittedHandTiers,
  isGraceSubmission = false
): {
  carriage: BookingCarriageState;
  submittedTable: BookingTableState;
  isCarriageCompleted: boolean;
  remainingTablesCount: number;
} {
  const storage = loadTrainStorage();
  const modeData = storage[sceneMode];
  const carriage = modeData.carriages[modeData.currentCarriageNumber];

  if (!carriage.currentActiveTableIndex) {
    throw new Error('当前没有正在挑战的牌桌');
  }

  const table = carriage.tables.find((t) => t.tableIndex === carriage.currentActiveTableIndex);
  if (!table) {
    throw new Error('未找到对应牌桌数据');
  }

  table.isSubmitted = true;
  table.submittedAt = Date.now();
  table.playerSeat = carriage.selectedSeat || '东';
  table.playerHand = handTiers;
  if (isGraceSubmission) {
    table.graceFor0600Cycle = getToday0600CycleInfo().latestCycleKey;
  }

  carriage.unplayedTableIndices = carriage.unplayedTableIndices.filter(
    (idx) => idx !== carriage.currentActiveTableIndex
  );

  const isCarriageCompleted = carriage.unplayedTableIndices.length === 0;
  if (isCarriageCompleted) {
    carriage.isCompleted = true;
    carriage.completedAt = Date.now();
  }

  carriage.currentActiveTableIndex = null;

  saveTrainStorage(storage);
  return {
    carriage,
    submittedTable: table,
    isCarriageCompleted,
    remainingTablesCount: carriage.unplayedTableIndices.length,
  };
}

/**
 * 推进至下一节车厢（每轮最多 10 节车厢 / 共 100 局上限；06:00 结算后可重开新一轮第 1 节车厢）
 */
export function advanceToNextCarriage(
  sceneMode: 'four-booking' | 'eight-booking'
): BookingCarriageState {
  const storage = loadTrainStorage();
  const modeData = storage[sceneMode];
  const curCarriage = modeData.carriages[modeData.currentCarriageNumber];

  let nextCarriageNum = modeData.currentCarriageNumber + 1;
  if (curCarriage?.settledCycleKey) {
    modeData.carriages = {};
    nextCarriageNum = 1;
  } else if (modeData.currentCarriageNumber >= MAX_BOOKING_CARRIAGES) {
    throw new Error(
      `本轮预约专列已达第 ${MAX_BOOKING_CARRIAGES} 节终点车厢（共 ${MAX_BOOKING_TABLES_TOTAL} 局上限），请等待每日 06:00 统一结算后再开启新一轮`
    );
  }

  modeData.currentCarriageNumber = nextCarriageNum;

  const newCarriage = createCarriage(nextCarriageNum, sceneMode);
  ensureCarriageAutoSeat(newCarriage, sceneMode);
  modeData.carriages[nextCarriageNum] = newCarriage;

  saveTrainStorage(storage);
  return newCarriage;
}

/**
 * 计算距离每日凌晨 06:00 的结算倒计时
 */
export function calculateNext0600Countdown(nowInput: Date = new Date()): {
  hours: number;
  minutes: number;
  seconds: number;
  countdownText: string;
  next0600Timestamp: number;
  formattedTargetTime: string;
} {
  const now = new Date(nowInput.getTime());
  const target = new Date(now);

  target.setHours(6, 0, 0, 0);

  if (now.getTime() >= target.getTime()) {
    target.setDate(target.getDate() + 1);
  }

  const diffMs = Math.max(0, target.getTime() - now.getTime());
  const totalSeconds = Math.floor(diffMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad = (n: number) => n.toString().padStart(2, '0');
  const countdownText = `${pad(hours)}小时 ${pad(minutes)}分 ${pad(seconds)}秒`;
  const formattedTargetTime = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())} 06:00:00`;

  return {
    hours,
    minutes,
    seconds,
    countdownText,
    next0600Timestamp: target.getTime(),
    formattedTargetTime,
  };
}

/**
 * 比水结算一张牌桌（比对玩家提交手牌 vs 牌桌其余坐席预设或真实玩家手牌）
 */
export function settleSingleTable(
  table: BookingTableState,
  sceneMode: 'four-booking' | 'eight-booking',
  isSimulation = false,
  cycleKey?: string
): TableSettlementDetail {
  if (!table.isSubmitted || !table.playerHand) {
    return {
      isSettled: false,
      totalWater: 0,
      netScore: 0,
      isGrandSlam: false,
      opponentsBreakdown: [],
      opponentSummaries: [],
    };
  }

  const isEight = sceneMode === 'eight-booking';
  const allSeats = isEight ? SEATS_8 : SEATS_4;
  const otherSeats = allSeats.filter((s) => s !== table.playerSeat);

  const myHandSSS = {
    head: table.playerHand.front.map(toSSSCard),
    mid: table.playerHand.mid.map(toSSSCard),
    tail: table.playerHand.back.map(toSSSCard),
  };

  const breakdowns: ThirteenVersusResult[] = [];
  const opponentSummaries: TableSettlementOpponentSummary[] = [];
  let totalWater = 0;
  let gunshotWinsCount = 0;

  otherSeats.forEach((seat, idx) => {
    const oppCards = table.seatCards[seat] || [];
    const oppCardsSSS = oppCards.map(toSSSCard);
    const oppArrangement = autoArrangeThirteen(oppCardsSSS, 'optimal');
    const oppName = `【${seat}位】牌友`;

    const vsResult = compareTwoPlayers(
      myHandSSS,
      {
        head: oppArrangement.head,
        mid: oppArrangement.mid,
        tail: oppArrangement.tail,
      },
      idx + 1,
      oppName,
      {
        myUseSpecial: Boolean(table.playerHand?.specialHand),
        mySpecialOverride: table.playerHand?.specialHand || null,
        oppUseSpecial: Boolean(oppArrangement.specialHand),
        oppSpecialOverride: oppArrangement.specialHand || null,
      }
    );

    breakdowns.push(vsResult);
    opponentSummaries.push({
      oppSeat: idx + 1,
      seatLabel: seat,
      oppName,
      isRealPlayer: false,
      frontLabel: evaluate3CardTier(oppArrangement.head).name,
      midLabel: evaluate5CardTier(oppArrangement.mid).name,
      backLabel: evaluate5CardTier(oppArrangement.tail).name,
      frontCards: oppArrangement.head as Card[],
      midCards: oppArrangement.mid as Card[],
      backCards: oppArrangement.tail as Card[],
      specialHandName: oppArrangement.specialHand?.name,
      finalWater: vsResult.finalWater,
      isShot: vsResult.isShot,
      shotBy: vsResult.shotBy,
      isFoulOpp: vsResult.isFoulOpp,
    });
    totalWater += vsResult.finalWater;
    if (vsResult.isShot && vsResult.finalWater > 0) {
      gunshotWinsCount++;
    }
  });

  const isGrandSlam = gunshotWinsCount === otherSeats.length && otherSeats.length > 0;
  if (isGrandSlam) {
    totalWater *= 2;
    breakdowns.forEach((b) => {
      b.multiplier = (b.multiplier || 1) * 2;
      b.finalWater *= 2;
      b.summary += ' · 【触发全垒打再翻倍！】';
    });
    opponentSummaries.forEach((s) => {
      s.finalWater *= 2;
    });
  }

  const netScore = totalWater;

  const result: TableSettlementDetail = {
    isSettled: !isSimulation,
    totalWater,
    netScore,
    isGrandSlam,
    opponentsBreakdown: breakdowns,
    opponentSummaries,
    settledAt: Date.now(),
  };

  table.settlement = result;
  if (!isSimulation && cycleKey) {
    table.settledCycleKey = cycleKey;
  }
  return result;
}

/**
 * 结算指定车厢所有已提交牌桌（每日 06:00 结算 或 玩家点击提前模拟测算）
 */
export function settleCarriageTables(
  sceneMode: 'four-booking' | 'eight-booking',
  carriageNumber?: number,
  isSimulation = false,
  cycleKey?: string
): BookingSettlementRecord {
  const storage = loadTrainStorage();
  const modeData = storage[sceneMode];
  const targetCarriageNum = carriageNumber || modeData.currentCarriageNumber;
  const carriage = modeData.carriages[targetCarriageNum];

  if (!carriage) {
    throw new Error('未找到指定车厢');
  }

  const tablesSummary: BookingSettlementRecord['tablesSummary'] = [];
  let sumWater = 0;
  let sumScore = 0;
  let settledCount = 0;
  const effectiveCycleKey = cycleKey || getToday0600CycleInfo().latestCycleKey;

  carriage.tables.forEach((table) => {
    if (table.isSubmitted && table.playerHand) {
      if (!isSimulation && table.settledCycleKey) {
        return;
      }
      const detail = settleSingleTable(table, sceneMode, isSimulation, effectiveCycleKey);
      sumWater += detail.totalWater;
      sumScore += detail.netScore;
      settledCount++;
      tablesSummary.push({
        tableIndex: table.tableIndex,
        playerSeat: table.playerSeat,
        totalWater: detail.totalWater,
        specialHandName: table.playerHand.specialHand?.name,
      });
    }
  });

  const record: BookingSettlementRecord = {
    id: `settle-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    dateStr: new Date().toLocaleDateString('zh-CN'),
    sceneMode,
    carriageId: carriage.carriageId,
    carriageNumber: targetCarriageNum,
    settledTablesCount: settledCount,
    totalWater: sumWater,
    netScore: sumScore,
    settledAt: Date.now(),
    isSimulation,
    settledCycleKey: isSimulation ? undefined : effectiveCycleKey,
    coinsCredited: false,
    tablesSummary,
  };

  if (!isSimulation && settledCount > 0) {
    carriage.settledCycleKey = effectiveCycleKey;
    storage.settlementHistory.unshift(record);
    if (storage.settlementHistory.length > 50) {
      storage.settlementHistory = storage.settlementHistory.slice(0, 50);
    }
  }

  saveTrainStorage(storage);
  return record;
}

/**
 * 获取预约场全部车厢（含往期已归档车厢与当前出战车厢）
 */
export function getAllCarriages(sceneMode: 'four-booking' | 'eight-booking'): BookingCarriageState[] {
  const storage = loadTrainStorage();
  const modeData = storage[sceneMode];
  if (!modeData?.carriages) return [];
  return Object.values(modeData.carriages).sort((a, b) => b.carriageNumber - a.carriageNumber);
}

/**
 * 获取预约场历史 06:00 比水结算记录
 */
export function getBookingSettlementHistory(): BookingSettlementRecord[] {
  const storage = loadTrainStorage();
  return storage.settlementHistory || [];
}

function autoHostCarriageRemainingTables(
  carriage: BookingCarriageState,
  cycleKey: string,
  nowTs = Date.now()
): boolean {
  const seat = carriage.selectedSeat || pickRandomSeat(carriage.sceneMode);
  carriage.selectedSeat = seat;
  let changed = false;

  for (const tbl of carriage.tables || []) {
    if (tbl.isSubmitted && tbl.playerHand) continue;
    const rawCards = tbl.seatCards?.[seat] || [];
    if (rawCards.length !== 13) continue;
    const cardMap = new Map(rawCards.map((c) => [c.id, c]));
    const lay = autoArrangeThirteen(rawCards.map(toSSSCard), 'optimal');
    const mapBack = (arr: SSSCard[]): Card[] =>
      arr.map((sc) => cardMap.get(sc.id) || {
        id: sc.id,
        rank: sc.rank,
        suit: sc.suit as Card['suit'],
        label: sc.label,
        isRed: sc.isRed,
      });
    const front = mapBack(lay.head);
    const mid = mapBack(lay.mid);
    const back = mapBack(lay.tail);

    tbl.isSubmitted = true;
    tbl.submittedAt = nowTs;
    tbl.playerSeat = seat;
    tbl.graceFor0600Cycle = cycleKey;
    tbl.playerHand = {
      front,
      mid,
      back,
      frontLabel: evaluate3CardTier(lay.head).name,
      midLabel: evaluate5CardTier(lay.mid).name,
      backLabel: evaluate5CardTier(lay.tail).name,
      specialHand: lay.specialHand || null,
    } as SubmittedHandTiers;
    changed = true;
  }

  if (carriage.unplayedTableIndices.length > 0 || !carriage.isCompleted || carriage.currentActiveTableIndex !== null) {
    carriage.unplayedTableIndices = [];
    carriage.currentActiveTableIndex = null;
    carriage.isCompleted = true;
    carriage.completedAt = carriage.completedAt || nowTs;
    changed = true;
  }

  return changed;
}

/**
 * 自动检查并触发每日 06:00 比水结算（遍历所有未结算车厢，未提交满10局则由托管自动补齐并结算）
 */
export function checkAndAutoSettle0600(
  sceneMode: 'four-booking' | 'eight-booking',
  forceAutoHost = false
): BookingSettlementRecord | null {
  const storage = loadTrainStorage();
  const modeData = storage[sceneMode];
  if (!modeData?.carriages) return null;

  const { latestCutoffTs, latestCycleKey } = getToday0600CycleInfo();
  const nowTs = Date.now();
  if (!forceAutoHost && nowTs < latestCutoffTs) return null;

  const sortedCarriages = Object.values(modeData.carriages).sort(
    (a, b) => a.carriageNumber - b.carriageNumber
  );

  let latestRecord: BookingSettlementRecord | null = null;
  for (const carriage of sortedCarriages) {
    const submittedList = (carriage.tables || []).filter((t) => t.isSubmitted && t.playerHand);
    const hasDueSubmission = submittedList.some(
      (t) =>
        !t.settledCycleKey &&
        ((t.submittedAt || 0) < latestCutoffTs || t.graceFor0600Cycle === latestCycleKey)
    );
    const joinedBeforeCutoff =
      typeof carriage.joinedAt === 'number' &&
      carriage.joinedAt > 0 &&
      carriage.joinedAt < latestCutoffTs &&
      !carriage.settledCycleKey;
    const isForceEligible =
      forceAutoHost &&
      !carriage.settledCycleKey &&
      carriage.carriageNumber === modeData.currentCarriageNumber;

    if (hasDueSubmission || joinedBeforeCutoff || isForceEligible) {
      if (autoHostCarriageRemainingTables(carriage, latestCycleKey, nowTs)) {
        saveTrainStorage(storage);
      }
      latestRecord = settleCarriageTables(sceneMode, carriage.carriageNumber, false, latestCycleKey);
    }
  }

  return latestRecord;
}

/**
 * 校验待提交的三道13张手牌是否与系统本局预发13张牌面完全一致（fail-closed + 卡牌属性防篡改比对）
 */
export function doBookingCardsMatchDealt(
  front: Card[],
  mid: Card[],
  back: Card[],
  dealt: Card[] | undefined | null
): boolean {
  if (!Array.isArray(dealt) || dealt.length !== 13) return false;
  if (!Array.isArray(front) || !Array.isArray(mid) || !Array.isArray(back)) return false;
  if (front.length !== 3 || mid.length !== 5 || back.length !== 5) return false;

  const dealtMeta = new Map<string, { count: number; rank: string; suit: string }>();
  for (const c of dealt) {
    if (!c || !c.id || (c as any).hidden || (c.suit as string) === '?' || !c.rank) return false;
    const prev = dealtMeta.get(c.id);
    if (prev) {
      prev.count += 1;
    } else {
      dealtMeta.set(c.id, { count: 1, rank: String(c.rank), suit: String(c.suit) });
    }
  }

  const usedCounts = new Map<string, number>();
  for (const c of [...front, ...mid, ...back]) {
    if (!c || !c.id || (c as any).hidden || (c.suit as string) === '?' || !c.rank) return false;
    const ref = dealtMeta.get(c.id);
    if (!ref) return false;
    if (String(c.rank) !== ref.rank || String(c.suit) !== ref.suit) {
      return false;
    }
    const next = (usedCounts.get(c.id) || 0) + 1;
    usedCounts.set(c.id, next);
    if (next > ref.count) {
      return false;
    }
  }
  return true;
}


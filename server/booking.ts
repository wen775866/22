import fs from 'fs';
import path from 'path';
import type { Request } from 'express';
import { addCoinsAllowNegative, cryptoIntn, maskPhoneDisplay, safeTokenEqual } from './security.ts';
import {
  autoArrangeThirteen,
  canonicalizeSSSCardsFromHand,
  createShisanshuiDeal,
  detectSSSSpecialHandForLayout,
  evaluate3CardTier,
  evaluate5CardTier,
  isFoulHand,
  prepareSSSPlayer,
  settleAllSSSPlayers,
} from './shisanshui.ts';
import {
  type StorageManager,
  appendAdminLog,
  isBookingAuthorizedPhone,
  recordServerPointsTx,
  resolveDataPath,
} from './storage.ts';
import {
  type Card,
  type GameStat,
  type MatchRecord,
  type SSSRawTiers,
  type SSSSpecialHand,
  type SceneWaitingPlayerSummary,
  type SceneWaitingStat,
  computeLevelFromRating,
  defaultStatsMap,
  formatShanghaiDateDash,
  getShanghaiParts,
  nowMs,
  randomHex,
  shanghaiHHMM,
} from './types.ts';

export const BOOKING_STORE_FILE = 'data/booking_carriages_v2.json';
export const BOOKING_MAX_CARRIAGES = 10;
export const BOOKING_TABLES_PER_CARRIAGE = 10;
export const BOOKING_MAX_TABLES_TOTAL = BOOKING_MAX_CARRIAGES * BOOKING_TABLES_PER_CARRIAGE;
export const BOOKING_POINT_PER_WATER = 1;
export const BOOKING_DEPOSIT_COINS = 300;
export const BOOKING_GRACE_WINDOW_MS = 70_000;

export const BOOKING_SEATS_4 = ['东', '南', '西', '北'];
export const BOOKING_SEATS_8 = ['东', '东南', '南', '西南', '西', '西北', '北', '东北'];

export interface BookingSubmittedHand {
  front: Card[];
  mid: Card[];
  back: Card[];
  frontLabel: string;
  midLabel: string;
  backLabel: string;
  specialHand?: SSSSpecialHand | null;
}

export interface BookingSeatOccupant {
  seat: string;
  playerId: string;
  playerName: string;
  avatar?: string;
  selectedAt: number;
  submittedCount: number;
}

export interface BookingOpponentSummary {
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
  shotBy: boolean;
  isFoulOpp: boolean;
}

export interface BookingTableSettlement {
  isSettled: boolean;
  totalWater: number;
  netScore: number;
  isGrandSlam: boolean;
  opponentsBreakdown: unknown[];
  opponentSummaries?: BookingOpponentSummary[];
  settledAt?: number;
}

export interface ServerTableSeatSubmission {
  playerId: string;
  playerName: string;
  avatar?: string;
  playerSeat: string;
  playerHand: BookingSubmittedHand;
  submittedAt: number;
  graceFor0600Cycle?: string;
  settledCycleKey?: string;
  settlement?: BookingTableSettlement | null;
}

export interface ServerMultiBookingTable {
  tableIndex: number;
  tableName: string;
  tableDeckSeed: string;
  seatCards: Record<string, Card[]> | null;
  seatSubmissions: Record<string, ServerTableSeatSubmission>;
}

export interface ServerPlayerCarriageProgress {
  playerId: string;
  playerName: string;
  avatar?: string;
  selectedSeat: string;
  unplayedTableIndices: number[];
  currentActiveTableIndex: number | null;
  isCompleted: boolean;
  completedAt?: number;
  settledCycleKey?: string;
  simulationCache?: Record<number, BookingTableSettlement>;
}

export interface ServerMultiBookingCarriage {
  carriageId: string;
  predealtId?: string;
  carriageNumber: number;
  groupIndex: number;
  sceneMode: string;
  createdAt: number;
  seatOccupants: Record<string, BookingSeatOccupant>;
  playerProgress: Record<string, ServerPlayerCarriageProgress>;
  tables: ServerMultiBookingTable[];
}

export interface BookingTableSummaryItem {
  tableIndex: number;
  playerSeat: string;
  totalWater: number;
  specialHandName?: string;
}

export interface BookingSettlementRecord {
  id: string;
  dateStr: string;
  sceneMode: string;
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
  tablesSummary: BookingTableSummaryItem[];
}

export interface BookingDepositRecord {
  userId: string;
  sceneMode: string;
  amount: number;
  deductedAt: number;
  carriageId?: string;
}

export interface BookingDepositNotice {
  userId: string;
  sceneMode: string;
  amount: number;
  coins: number;
  phone?: string;
  username?: string;
  name?: string;
  rating?: number;
  level?: number;
}

export interface ServerBookingStore {
  version: number;
  updatedAt: number;
  carriages: Record<string, ServerMultiBookingCarriage>;
  userCurrentCarriage: Record<string, number>;
  userCurrentCarriageId: Record<string, string>;
  userDeposits?: Record<string, BookingDepositRecord>;
  userSettlementHistory: Record<string, BookingSettlementRecord[]>;
  userUnreadSettlements: Record<string, BookingSettlementRecord[]>;
  predealtPool: Record<string, unknown[]>;
  predealtSeq: Record<string, number>;
}

export interface ClientBookingTable {
  tableIndex: number;
  tableName: string;
  isSubmitted: boolean;
  submittedAt?: number;
  playerSeat: string;
  playerHand?: BookingSubmittedHand;
  tableDeckSeed: string;
  seatCards: Record<string, Card[]>;
  settlement?: BookingTableSettlement | null;
  realOpponentsSubmittedSeats?: string[];
  settledCycleKey?: string;
  graceFor0600Cycle?: string;
}

export interface ClientBookingCarriage {
  carriageId?: string;
  predealtId?: string;
  carriageNumber: number;
  maxCarriages?: number;
  maxTablesTotal?: number;
  isLastCarriage?: boolean;
  groupIndex?: number;
  sceneMode: string;
  selectedSeat: string | null;
  tables: ClientBookingTable[];
  unplayedTableIndices: number[];
  currentActiveTableIndex: number | null;
  isCompleted: boolean;
  completedAt?: number;
  seatOccupants?: Record<string, BookingSeatOccupant>;
  settledCycleKey?: string;
}

export interface BookingSettledNotification {
  userId: string;
  coins: number;
  delta: number;
  rating: number;
  level: number;
  stats?: Record<string, GameStat>;
  record: BookingSettlementRecord;
}

export interface BookingHubBridge {
  storage: StorageManager;
  booking: BookingManager;
  sendToConn: (conn: unknown, payload: Record<string, unknown>) => void;
  broadcastJSON: (payload: Record<string, unknown>) => void;
  emitBookingNotifications: (notifs: BookingSettledNotification[]) => void;
  broadcastPresenceAndPlayers: () => void;
}

export interface BookingWSConn {
  id: string;
  authenticatedUserID: string;
  userID: string;
}

export function normalizeBookingSceneMode(raw: string): string {
  return raw === 'eight-booking' ? 'eight-booking' : 'four-booking';
}

export function getBookingSeats(sceneMode: string): string[] {
  return sceneMode === 'eight-booking' ? BOOKING_SEATS_8 : BOOKING_SEATS_4;
}

function buildBookingCarriageID(sceneMode: string, carriageNumber: number, groupIndex: number): string {
  return `${sceneMode}_car_${carriageNumber}_g${groupIndex}`;
}

function bookingUserModeKey(userId: string, sceneMode: string): string {
  return `${userId}::${sceneMode}`;
}

function defaultBookingStore(): ServerBookingStore {
  return {
    version: 3,
    updatedAt: nowMs(),
    carriages: {},
    userCurrentCarriage: {},
    userCurrentCarriageId: {},
    userDeposits: {},
    userSettlementHistory: {},
    userUnreadSettlements: {},
    predealtPool: {
      'four-booking': [],
      'eight-booking': [],
    },
    predealtSeq: {
      'four-booking': 0,
      'eight-booking': 0,
    },
  };
}

export function getLatest0600CycleCutoff(now = nowMs()): {
  cycleKey: string;
  cutoffMs: number;
  dateStr: string;
} {
  const p = getShanghaiParts(now);
  let cutoffMs = Date.UTC(p.year, p.month - 1, p.day, 6 - 8, 0, 0, 0);
  if (now < cutoffMs) {
    cutoffMs -= 24 * 3600 * 1000;
  }
  const dateStr = formatShanghaiDateDash(cutoffMs);
  return {
    cycleKey: `${dateStr}_0600`,
    cutoffMs,
    dateStr,
  };
}

export function isInBookingGraceWindow(now = nowMs()): boolean {
  const { cutoffMs } = getLatest0600CycleCutoff(now);
  return now >= cutoffMs && now - cutoffMs < BOOKING_GRACE_WINDOW_MS;
}

export function checkBookingUserAuthorized(
  storage: StorageManager | null | undefined,
  userId: string,
): { ok: boolean; errMsg: string } {
  if (!storage) return { ok: true, errMsg: '' };
  if (!userId || userId === 'guest') {
    return { ok: false, errMsg: '请先使用已授权手机号登录后再进入预约场（需由 Bot 管理员授权）' };
  }
  let ok = false;
  let errMsg = '您的手机号尚未获得 Bot 管理员授权进入预约场，请联系管理员授权';
  storage.WithDBRead((db) => {
    const prof = db.profiles[userId];
    if (!prof) {
      errMsg = '未找到您的账号信息，请联系 Bot 管理员授权手机号';
      return;
    }
    if (prof.isBanned) {
      errMsg = '该账号已被封禁，无法进入预约场';
      return;
    }
    if (!isBookingAuthorizedPhone(db, prof.phone || '')) {
      errMsg = '您的手机号尚未获得 Bot 管理员授权进入预约场，请联系管理员在 Bot 中授权手机号';
      return;
    }
    ok = true;
    errMsg = '';
  });
  return { ok, errMsg };
}

function checkBookingUserMinCoins(
  storage: StorageManager | null | undefined,
  userId: string,
  required: number,
): { coins: number; ok: boolean } {
  if (!storage || !userId) return { coins: 0, ok: true };
  let coins = 0;
  let found = false;
  storage.WithDBRead((db) => {
    const prof = db.profiles[userId];
    if (prof) {
      coins = prof.coins;
      found = true;
    }
  });
  if (!found) return { coins: 0, ok: true };
  return { coins, ok: coins >= required };
}

function generateCarriageTables(
  st: ServerBookingStore,
  sceneMode: string,
): { batchId: string; tables: ServerMultiBookingTable[] } {
  if (!st.predealtSeq) {
    st.predealtSeq = { 'four-booking': 0, 'eight-booking': 0 };
  }
  const seq = (st.predealtSeq[sceneMode] || 0) + 1;
  st.predealtSeq[sceneMode] = seq;
  const seats = getBookingSeats(sceneMode);
  const maxP = seats.length;

  const tables: ServerMultiBookingTable[] = [];
  for (let t = 0; t < BOOKING_TABLES_PER_CARRIAGE; t++) {
    const deal = createShisanshuiDeal(sceneMode, maxP);
    const seatMap: Record<string, Card[]> = {};
    seats.forEach((sl, idx) => {
      seatMap[sl] = deal.seatCards?.[idx] || [];
    });
    tables.push({
      tableIndex: t + 1,
      tableName: `第 ${t + 1} 桌`,
      tableDeckSeed: deal.dealId,
      seatCards: seatMap,
      seatSubmissions: {},
    });
  }
  const batchId = `${sceneMode}-car-${seq}-${randomHex(3)}`;
  return { batchId, tables };
}

function isCarriageFullySettledArchive(car: ServerMultiBookingCarriage | undefined | null): boolean {
  if (!car || !car.playerProgress || Object.keys(car.playerProgress).length === 0) return false;
  for (const prog of Object.values(car.playerProgress)) {
    if (!prog || !prog.settledCycleKey) return false;
  }
  for (const tbl of car.tables || []) {
    if (!tbl || !tbl.seatSubmissions) continue;
    for (const sub of Object.values(tbl.seatSubmissions)) {
      if (!sub.settledCycleKey) return false;
    }
  }
  return true;
}

function compactSettledBookingCarriagesLocked(st: ServerBookingStore | null | undefined): {
  prunedTables: number;
  hadLegacyPool: boolean;
} {
  if (!st) return { prunedTables: 0, hadLegacyPool: false };
  const hadLegacyPool =
    (st.predealtPool?.['four-booking']?.length ?? 0) > 0 ||
    (st.predealtPool?.['eight-booking']?.length ?? 0) > 0;
  st.predealtPool = {
    'four-booking': [],
    'eight-booking': [],
  };
  let prunedTables = 0;
  for (const car of Object.values(st.carriages || {})) {
    if (!isCarriageFullySettledArchive(car)) continue;
    for (const tbl of car.tables || []) {
      if (tbl && tbl.seatCards && Object.keys(tbl.seatCards).length > 0) {
        tbl.seatCards = null;
        prunedTables++;
      }
    }
  }
  return { prunedTables, hadLegacyPool };
}

function createCarriageEntity(
  st: ServerBookingStore,
  sceneMode: string,
  carriageNumber: number,
  groupIndex: number,
): ServerMultiBookingCarriage {
  let num = carriageNumber;
  if (num < 1) num = 1;
  else if (num > BOOKING_MAX_CARRIAGES) num = BOOKING_MAX_CARRIAGES;

  const { batchId, tables } = generateCarriageTables(st, sceneMode);
  const cid = buildBookingCarriageID(sceneMode, num, groupIndex);
  const car: ServerMultiBookingCarriage = {
    carriageId: cid,
    predealtId: batchId,
    carriageNumber: num,
    groupIndex,
    sceneMode,
    createdAt: nowMs(),
    seatOccupants: {},
    playerProgress: {},
    tables,
  };
  st.carriages[cid] = car;
  return car;
}

function isBookingCarriageStarted(car: ServerMultiBookingCarriage | undefined | null): boolean {
  if (!car) return false;
  for (const tbl of car.tables || []) {
    if (tbl && tbl.seatSubmissions && Object.keys(tbl.seatSubmissions).length > 0) {
      return true;
    }
  }
  return false;
}

function isBookingCarriageCompletedAll(car: ServerMultiBookingCarriage | undefined | null): boolean {
  if (!car || !car.seatOccupants || Object.keys(car.seatOccupants).length === 0) return false;
  for (const occ of Object.values(car.seatOccupants)) {
    if (!occ || !occ.playerId) continue;
    const prog = car.playerProgress?.[occ.playerId];
    if (!prog || !prog.isCompleted) return false;
  }
  return true;
}

function isCarriageSettledForAnyPlayer(car: ServerMultiBookingCarriage | undefined | null): boolean {
  if (!car || !car.playerProgress) return false;
  for (const prog of Object.values(car.playerProgress)) {
    if (prog && prog.settledCycleKey) return true;
  }
  return false;
}

function getOrAssignCarriageForUser(
  st: ServerBookingStore,
  sceneMode: string,
  userId: string,
  requestedCarriageId: string,
  requestedNum: number,
  createFresh: boolean,
): ServerMultiBookingCarriage {
  const uKey = bookingUserModeKey(userId, sceneMode);
  let reqNum = requestedNum;
  if (reqNum > BOOKING_MAX_CARRIAGES) reqNum = BOOKING_MAX_CARRIAGES;

  if (requestedCarriageId && !createFresh) {
    const c = st.carriages[requestedCarriageId];
    if (c && c.sceneMode === sceneMode) return c;
  }
  if (!createFresh && reqNum <= 0) {
    const cid = st.userCurrentCarriageId[uKey];
    if (cid) {
      const c = st.carriages[cid];
      if (c && c.sceneMode === sceneMode) {
        const prog = c.playerProgress?.[userId];
        if (!prog || !prog.settledCycleKey) return c;
        delete st.userCurrentCarriageId[uKey];
        st.userCurrentCarriage[uKey] = 0;
      }
    }
  }

  let targetNum = reqNum;
  if (targetNum <= 0) {
    const prev = st.userCurrentCarriage[uKey] || 0;
    targetNum = prev > 0 ? prev : 1;
  }
  if (targetNum > BOOKING_MAX_CARRIAGES) targetNum = BOOKING_MAX_CARRIAGES;

  if (!createFresh) {
    for (const c of Object.values(st.carriages)) {
      if (c && c.sceneMode === sceneMode && c.carriageNumber === targetNum) {
        const prog = c.playerProgress?.[userId];
        if (prog && !prog.settledCycleKey) {
          st.userCurrentCarriage[uKey] = c.carriageNumber;
          st.userCurrentCarriageId[uKey] = c.carriageId;
          return c;
        }
      }
    }
  }

  const seats = getBookingSeats(sceneMode);
  const candidates = Object.values(st.carriages)
    .filter((c) => c && c.sceneMode === sceneMode && c.carriageNumber === targetNum)
    .sort((a, b) => a.groupIndex - b.groupIndex);

  let maxGroup = 0;
  const activeCandidates: ServerMultiBookingCarriage[] = [];
  for (const c of candidates) {
    if (c.groupIndex > maxGroup) maxGroup = c.groupIndex;
    if (isCarriageSettledForAnyPlayer(c)) continue;
    activeCandidates.push(c);
    if (createFresh && c.playerProgress?.[userId]) continue;
    if (Object.keys(c.seatOccupants || {}).length < seats.length) {
      if (sceneMode === 'eight-booking' || !isBookingCarriageStarted(c)) {
        st.userCurrentCarriage[uKey] = c.carriageNumber;
        st.userCurrentCarriageId[uKey] = c.carriageId;
        return c;
      }
    }
  }

  if (!createFresh && activeCandidates.length > 0) {
    const lastCar = activeCandidates[activeCandidates.length - 1];
    st.userCurrentCarriage[uKey] = lastCar.carriageNumber;
    st.userCurrentCarriageId[uKey] = lastCar.carriageId;
    return lastCar;
  }

  const car = createCarriageEntity(st, sceneMode, targetNum, maxGroup + 1);
  st.userCurrentCarriage[uKey] = car.carriageNumber;
  st.userCurrentCarriageId[uKey] = car.carriageId;
  return car;
}

function projectCarriageForUser(
  car: ServerMultiBookingCarriage,
  userId: string,
  isSim: boolean,
): ClientBookingCarriage {
  const prog = car.playerProgress?.[userId];
  let selectedSeat: string | null = null;
  let unplayed: number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  let activeIdx: number | null = null;
  let isCompleted = false;
  let completedAt = 0;
  let settledCycleKey = '';

  if (prog) {
    if (prog.selectedSeat) selectedSeat = prog.selectedSeat;
    const seatLabel = prog.selectedSeat || '';
    const submittedMap = new Set<number>();
    if (seatLabel) {
      for (const tbl of car.tables || []) {
        const s = tbl.seatSubmissions?.[seatLabel];
        if (s && s.playerId === userId) {
          submittedMap.add(tbl.tableIndex);
        }
      }
    }
    if (prog.isCompleted || submittedMap.size >= (car.tables?.length || 0)) {
      unplayed = [];
      isCompleted = true;
      activeIdx = null;
    } else {
      const filtered: number[] = [];
      const seen = new Set<number>();
      for (const idx of prog.unplayedTableIndices || []) {
        if (idx >= 1 && idx <= (car.tables?.length || 0) && !submittedMap.has(idx) && !seen.has(idx)) {
          seen.add(idx);
          filtered.push(idx);
        }
      }
      if (filtered.length === 0) {
        for (const tbl of car.tables || []) {
          if (!submittedMap.has(tbl.tableIndex)) filtered.push(tbl.tableIndex);
        }
      }
      unplayed = filtered;
      if (unplayed.length === 0) {
        isCompleted = true;
        activeIdx = null;
      } else {
        activeIdx = prog.currentActiveTableIndex ?? null;
        if (activeIdx !== null && submittedMap.has(activeIdx)) {
          activeIdx = null;
        }
      }
    }
    completedAt = prog.completedAt || 0;
    settledCycleKey = prog.settledCycleKey || '';
  }

  const tables: ClientBookingTable[] = (car.tables || []).map((tbl) => {
    const seatLabel = selectedSeat || '';
    let sub: ServerTableSeatSubmission | null = null;
    if (seatLabel) {
      const s = tbl.seatSubmissions?.[seatLabel];
      if (s && s.playerId === userId) {
        sub = { ...s };
      }
    }

    const projectedCards: Record<string, Card[]> = {};
    for (const [sl, cards] of Object.entries(tbl.seatCards || {})) {
      if (seatLabel === sl || (sub && sub.settlement)) {
        projectedCards[sl] = cards;
      } else {
        projectedCards[sl] = (cards || []).map((_, idx) => ({
          id: `hidden-${sl}-${idx}`,
          rank: 0,
          suitVal: 0,
          label: '?',
          suit: '?',
          isRed: false,
          hidden: true,
        }));
      }
    }

    const realOppSeats: string[] = [];
    for (const sl of Object.keys(tbl.seatSubmissions || {})) {
      if (sl !== seatLabel) realOppSeats.push(sl);
    }

    let stl: BookingTableSettlement | null = null;
    if (sub && sub.settlement) {
      stl = sub.settlement;
    } else if (isSim && prog && prog.simulationCache && prog.simulationCache[tbl.tableIndex]) {
      stl = prog.simulationCache[tbl.tableIndex];
    }

    const ct: ClientBookingTable = {
      tableIndex: tbl.tableIndex,
      tableName: tbl.tableName,
      isSubmitted: sub !== null,
      playerSeat: seatLabel,
      tableDeckSeed: tbl.tableDeckSeed,
      seatCards: projectedCards,
      settlement: stl,
      realOpponentsSubmittedSeats: realOppSeats,
    };
    if (sub) {
      ct.submittedAt = sub.submittedAt;
      ct.playerHand = { ...sub.playerHand };
      if (sub.settledCycleKey) ct.settledCycleKey = sub.settledCycleKey;
      if (sub.graceFor0600Cycle) ct.graceFor0600Cycle = sub.graceFor0600Cycle;
    }
    return ct;
  });

  return {
    carriageId: car.carriageId,
    predealtId: car.predealtId,
    carriageNumber: car.carriageNumber,
    maxCarriages: BOOKING_MAX_CARRIAGES,
    maxTablesTotal: BOOKING_MAX_TABLES_TOTAL,
    isLastCarriage: car.carriageNumber >= BOOKING_MAX_CARRIAGES,
    groupIndex: car.groupIndex,
    sceneMode: car.sceneMode,
    selectedSeat,
    tables,
    unplayedTableIndices: unplayed,
    currentActiveTableIndex: activeIdx,
    isCompleted,
    completedAt: completedAt || undefined,
    seatOccupants: car.seatOccupants,
    settledCycleKey: settledCycleKey || undefined,
  };
}

function buildArchivedCarriages(
  st: ServerBookingStore,
  sceneMode: string,
  userId: string,
  activeCid: string,
): ClientBookingCarriage[] {
  const list: ClientBookingCarriage[] = [];
  for (const car of Object.values(st.carriages || {})) {
    if (!car || car.sceneMode !== sceneMode || car.carriageId === activeCid) continue;
    if (car.playerProgress?.[userId]) {
      list.push(projectCarriageForUser(car, userId, false));
    }
  }
  list.sort((a, b) => b.carriageNumber - a.carriageNumber);
  return list;
}

function settleSingleBookingTableForUser(
  car: ServerMultiBookingCarriage,
  tbl: ServerMultiBookingTable,
  _userId: string,
  sub: ServerTableSeatSubmission,
): BookingTableSettlement {
  const seats = getBookingSeats(car.sceneMode);
  const preps = [];
  const isReal: boolean[] = [];
  const seatLabels: string[] = [];
  let myIdx = -1;

  for (let idx = 0; idx < seats.length; idx++) {
    const sl = seats[idx];
    seatLabels[idx] = sl;
    if (sl === sub.playerSeat) {
      myIdx = idx;
      isReal[idx] = true;
      preps.push(
        prepareSSSPlayer(idx, sub.playerName, {
          seat: idx,
          rawTiers: {
            front: sub.playerHand.front,
            mid: sub.playerHand.mid,
            back: sub.playerHand.back,
            specialHand: sub.playerHand.specialHand,
          },
          isSpecial: Boolean(sub.playerHand.specialHand),
          submittedAt: sub.submittedAt,
        }),
      );
    } else if (tbl.seatSubmissions?.[sl]) {
      const oppSub = tbl.seatSubmissions[sl];
      isReal[idx] = true;
      preps.push(
        prepareSSSPlayer(idx, oppSub.playerName, {
          seat: idx,
          rawTiers: {
            front: oppSub.playerHand.front,
            mid: oppSub.playerHand.mid,
            back: oppSub.playerHand.back,
            specialHand: oppSub.playerHand.specialHand,
          },
          isSpecial: Boolean(oppSub.playerHand.specialHand),
          submittedAt: oppSub.submittedAt,
        }),
      );
    } else {
      isReal[idx] = false;
      const cards = tbl.seatCards?.[sl] || [];
      const lay = autoArrangeThirteen(cards);
      preps.push(
        prepareSSSPlayer(idx, `守擂 AI (${sl})`, {
          seat: idx,
          rawTiers: {
            front: lay.head,
            mid: lay.mid,
            back: lay.tail,
            specialHand: lay.specialHand,
          },
          isSpecial: Boolean(lay.specialHand),
          submittedAt: nowMs(),
        }),
      );
    }
  }

  if (myIdx < 0) {
    return {
      isSettled: true,
      totalWater: 0,
      netScore: 0,
      isGrandSlam: false,
      opponentsBreakdown: [],
    };
  }

  const results = settleAllSSSPlayers(preps, BOOKING_POINT_PER_WATER);
  const myRes = results[myIdx];
  const oppSummaries: BookingOpponentSummary[] = myRes.matchups.map((m) => {
    const oppIdx = m.againstSeat;
    const oppPrep = preps[oppIdx];
    return {
      oppSeat: oppIdx,
      seatLabel: seatLabels[oppIdx],
      oppName: oppPrep.name,
      isRealPlayer: isReal[oppIdx],
      frontLabel: oppPrep.headEval.detailLabel,
      midLabel: oppPrep.midEval.detailLabel,
      backLabel: oppPrep.tailEval.detailLabel,
      frontCards: oppPrep.head,
      midCards: oppPrep.mid,
      backCards: oppPrep.tail,
      specialHandName: oppPrep.specialHand?.name || undefined,
      finalWater: m.netWater,
      isShot: m.isShot,
      shotBy: m.shotBy,
      isFoulOpp: oppPrep.isFoul,
    };
  });

  return {
    isSettled: true,
    totalWater: myRes.totalWater,
    netScore: myRes.scoreDelta,
    isGrandSlam: myRes.isGrandSlam,
    opponentsBreakdown: [],
    opponentSummaries: oppSummaries,
    settledAt: nowMs(),
  };
}

function ensureBookingDepositLocked(
  bm: BookingManager,
  st: ServerBookingStore,
  sceneMode: string,
  userId: string,
  carriageId: string,
): { notice: BookingDepositNotice | null; errCode: string; errMsg: string } {
  if (!bm || !bm.storage) return { notice: null, errCode: '', errMsg: '' };
  const auth = checkBookingUserAuthorized(bm.storage, userId);
  if (!auth.ok) {
    return { notice: null, errCode: 'booking_unauthorized', errMsg: auth.errMsg };
  }
  if (!st.userDeposits) st.userDeposits = {};
  const uModeKey = bookingUserModeKey(userId, sceneMode);
  const existing = st.userDeposits[uModeKey];
  if (existing && existing.amount > 0) {
    return { notice: null, errCode: '', errMsg: '' };
  }

  let notice: BookingDepositNotice | null = null;
  let errCode = '';
  let errMsg = '';
  bm.storage.WithDBWrite((db) => {
    const prof = db.profiles[userId];
    if (!prof) {
      errCode = 'booking_unauthorized';
      errMsg = '未找到您的账号信息，请联系 Bot 管理员授权手机号';
      return false;
    }
    if (prof.isBanned) {
      errCode = 'booking_unauthorized';
      errMsg = '该账号已被封禁，无法进入预约场';
      return false;
    }
    if (!isBookingAuthorizedPhone(db, prof.phone || '')) {
      errCode = 'booking_unauthorized';
      errMsg = '您的手机号尚未获得 Bot 管理员授权进入预约场，请联系管理员在 Bot 中授权手机号';
      return false;
    }
    if (prof.coins < BOOKING_DEPOSIT_COINS) {
      errCode = 'insufficient_coins';
      errMsg = `进入预约场需扣除 ${BOOKING_DEPOSIT_COINS} 积分作押金（您当前仅有 ${prof.coins} 分，积分不足）`;
      return false;
    }

    prof.coins = addCoinsAllowNegative(prof.coins, -BOOKING_DEPOSIT_COINS);
    const now = nowMs();
    prof.updatedAt = now;
    const modeLabel = sceneMode === 'eight-booking' ? '八人预约场' : '四人预约场';
    recordServerPointsTx(
      db,
      prof.id,
      'booking_deposit',
      `进入十三张${modeLabel}扣除押金`,
      -BOOKING_DEPOSIT_COINS,
      prof.coins,
    );
    appendAdminLog(
      db,
      'BOOKING_DEPOSIT',
      'System',
      prof.name,
      `进入${modeLabel}扣除 ${BOOKING_DEPOSIT_COINS} 积分作押金（余 ${prof.coins} 分）`,
      -BOOKING_DEPOSIT_COINS,
    );

    st.userDeposits![uModeKey] = {
      userId,
      sceneMode,
      amount: BOOKING_DEPOSIT_COINS,
      deductedAt: now,
      carriageId,
    };
    notice = {
      userId: prof.id,
      sceneMode,
      amount: BOOKING_DEPOSIT_COINS,
      coins: prof.coins,
      phone: maskPhoneDisplay(prof.phone || ''),
      username: maskPhoneDisplay(prof.username || ''),
      name: prof.name,
      rating: prof.rating,
      level: prof.level,
    };
    return true;
  });

  return { notice, errCode, errMsg };
}

function autoAssignBookingSeatLocked(
  bm: BookingManager,
  st: ServerBookingStore,
  sceneMode: string,
  userId: string,
  playerName: string,
  avatar: string,
  reqCid: string,
  reqNum: number,
  createFresh: boolean,
): {
  car: ServerMultiBookingCarriage | null;
  depNotice: BookingDepositNotice | null;
  errCode: string;
  errMsg: string;
} {
  const auth = checkBookingUserAuthorized(bm.storage, userId);
  if (!auth.ok) {
    return { car: null, depNotice: null, errCode: 'booking_unauthorized', errMsg: auth.errMsg };
  }
  let car = getOrAssignCarriageForUser(st, sceneMode, userId, reqCid, reqNum, createFresh);
  if (!car || !userId) {
    return { car: car || null, depNotice: null, errCode: '', errMsg: '' };
  }
  const pName = playerName || '茶客';
  const pAv = avatar || '👑';

  const existingProg = car.playerProgress?.[userId];
  if (existingProg && existingProg.selectedSeat) {
    let depNotice: BookingDepositNotice | null = null;
    if (!existingProg.settledCycleKey) {
      const dep = ensureBookingDepositLocked(bm, st, sceneMode, userId, car.carriageId);
      if (dep.errMsg) {
        return { car, depNotice: null, errCode: dep.errCode, errMsg: dep.errMsg };
      }
      depNotice = dep.notice;
    }
    let submittedCount = 0;
    const unplayed: number[] = [];
    for (const tbl of car.tables || []) {
      const sub = tbl.seatSubmissions?.[existingProg.selectedSeat];
      if (sub && sub.playerId === userId) {
        submittedCount++;
      } else {
        unplayed.push(tbl.tableIndex);
      }
    }
    if (unplayed.length === 0) {
      existingProg.isCompleted = true;
      existingProg.unplayedTableIndices = [];
      existingProg.currentActiveTableIndex = null;
    } else {
      existingProg.unplayedTableIndices = unplayed;
      const validActive =
        existingProg.currentActiveTableIndex !== null &&
        unplayed.includes(existingProg.currentActiveTableIndex);
      if (!validActive) {
        existingProg.currentActiveTableIndex = unplayed[cryptoIntn(unplayed.length)];
      }
    }
    const occ = car.seatOccupants?.[existingProg.selectedSeat];
    if (!occ || !occ.playerId) {
      car.seatOccupants[existingProg.selectedSeat] = {
        seat: existingProg.selectedSeat,
        playerId: userId,
        playerName: pName,
        avatar: pAv,
        selectedAt: nowMs(),
        submittedCount,
      };
    }
    return { car, depNotice, errCode: '', errMsg: '' };
  }

  const seats = getBookingSeats(sceneMode);
  if (
    Object.keys(car.seatOccupants || {}).length >= seats.length ||
    (sceneMode !== 'eight-booking' && isBookingCarriageStarted(car))
  ) {
    car = getOrAssignCarriageForUser(st, sceneMode, userId, '', car.carriageNumber, true);
  }

  const dep = ensureBookingDepositLocked(bm, st, sceneMode, userId, car.carriageId);
  if (dep.errMsg) {
    return { car, depNotice: null, errCode: dep.errCode, errMsg: dep.errMsg };
  }

  let freeSeats = seats.filter((s) => {
    const occ = car.seatOccupants?.[s];
    return !occ || !occ.playerId || occ.playerId === userId;
  });
  if (freeSeats.length === 0) {
    car = getOrAssignCarriageForUser(st, sceneMode, userId, '', car.carriageNumber, true);
    freeSeats = [...seats];
  }

  const seat = freeSeats[cryptoIntn(freeSeats.length)];
  let unplayed = (car.tables || []).map((t) => t.tableIndex);
  if (unplayed.length === 0) {
    unplayed = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  }
  const firstTbl = unplayed[cryptoIntn(unplayed.length)];

  car.playerProgress[userId] = {
    playerId: userId,
    playerName: pName,
    avatar: pAv,
    selectedSeat: seat,
    unplayedTableIndices: unplayed,
    currentActiveTableIndex: firstTbl,
    isCompleted: false,
  };
  car.seatOccupants[seat] = {
    seat,
    playerId: userId,
    playerName: pName,
    avatar: pAv,
    selectedAt: nowMs(),
    submittedCount: 0,
  };
  return { car, depNotice: dep.notice, errCode: '', errMsg: '' };
}

function run0600SweepLocked(
  bm: BookingManager,
  st: ServerBookingStore,
  onlyUserId: string,
  forceIncludeGraceUserId: string,
): BookingSettledNotification[] {
  const nowMillis = nowMs();
  const { cycleKey, cutoffMs, dateStr } = getLatest0600CycleCutoff(nowMillis);

  interface PendingUserCarriage {
    userId: string;
    car: ServerMultiBookingCarriage;
    tables: ServerMultiBookingTable[];
  }
  const toSettle: PendingUserCarriage[] = [];

  for (const car of Object.values(st.carriages || {})) {
    if (!car) continue;
    for (const [uid, prog] of Object.entries(car.playerProgress || {})) {
      if (!prog || !prog.selectedSeat) continue;
      if (onlyUserId && uid !== onlyUserId) continue;

      const occ = car.seatOccupants?.[prog.selectedSeat];
      const joinedBeforeCutoff =
        Boolean(occ && occ.playerId === uid && occ.selectedAt > 0 && occ.selectedAt < cutoffMs);
      let hasSubBeforeCutoff = false;
      let hasGraceSubForCycle = false;
      let hasUnsubmitted = false;

      for (const tbl of car.tables || []) {
        const sub = tbl.seatSubmissions?.[prog.selectedSeat];
        if (!sub || sub.playerId !== uid) {
          hasUnsubmitted = true;
          continue;
        }
        if (!sub.settledCycleKey) {
          if (sub.submittedAt < cutoffMs) hasSubBeforeCutoff = true;
          if (sub.graceFor0600Cycle === cycleKey) hasGraceSubForCycle = true;
        }
      }

      const shouldAutoHost =
        hasUnsubmitted &&
        prog.settledCycleKey !== cycleKey &&
        (joinedBeforeCutoff || hasSubBeforeCutoff || hasGraceSubForCycle) &&
        (nowMillis - cutoffMs >= BOOKING_GRACE_WINDOW_MS ||
          (forceIncludeGraceUserId !== '' && uid === forceIncludeGraceUserId));

      if (shouldAutoHost) {
        const pName = prog.playerName || occ?.playerName || '茶客';
        const av = prog.avatar || occ?.avatar || '👑';
        for (const tbl of car.tables || []) {
          const existingSub = tbl.seatSubmissions?.[prog.selectedSeat];
          if (existingSub && existingSub.playerId === uid) continue;
          const dealt = tbl.seatCards?.[prog.selectedSeat];
          if (!dealt || dealt.length !== 13) continue;
          const lay = autoArrangeThirteen(dealt);
          const hEval = evaluate3CardTier(lay.head);
          const mEval = evaluate5CardTier(lay.mid);
          const tEval = evaluate5CardTier(lay.tail);
          const hand: BookingSubmittedHand = {
            front: lay.head,
            mid: lay.mid,
            back: lay.tail,
            frontLabel: hEval.name,
            midLabel: mEval.name,
            backLabel: tEval.name,
            specialHand: lay.specialHand ?? null,
          };
          tbl.seatSubmissions[prog.selectedSeat] = {
            playerId: uid,
            playerName: pName,
            avatar: av,
            playerSeat: prog.selectedSeat,
            playerHand: hand,
            submittedAt: nowMillis,
            graceFor0600Cycle: cycleKey,
          };
        }
        prog.unplayedTableIndices = [];
        prog.currentActiveTableIndex = null;
        prog.isCompleted = true;
        if (!prog.completedAt) prog.completedAt = nowMillis;
        if (occ) occ.submittedCount = (car.tables || []).length;
      }

      const eligible: ServerMultiBookingTable[] = [];
      for (const tbl of car.tables || []) {
        const sub = tbl.seatSubmissions?.[prog.selectedSeat];
        if (!sub || sub.playerId !== uid || sub.settledCycleKey) continue;
        if (sub.submittedAt < cutoffMs) {
          eligible.push(tbl);
        } else if (forceIncludeGraceUserId && uid === forceIncludeGraceUserId) {
          eligible.push(tbl);
        } else if (
          sub.graceFor0600Cycle === cycleKey &&
          nowMillis - cutoffMs >= BOOKING_GRACE_WINDOW_MS
        ) {
          eligible.push(tbl);
        }
      }
      if (eligible.length > 0) {
        toSettle.push({ userId: uid, car, tables: eligible });
      }
    }
  }

  if (toSettle.length === 0) return [];

  interface PrecomputedTableResult {
    tbl: ServerMultiBookingTable;
    sub: ServerTableSeatSubmission;
    det: BookingTableSettlement;
    spName: string;
  }
  interface PrecomputedUserCarriage {
    item: PendingUserCarriage;
    prog: ServerPlayerCarriageProgress;
    results: PrecomputedTableResult[];
    summaries: BookingTableSummaryItem[];
    totalW: number;
    totalNet: number;
  }

  const prepared: PrecomputedUserCarriage[] = [];
  for (const item of toSettle) {
    const prog = item.car.playerProgress?.[item.userId];
    if (!prog) continue;
    const pc: PrecomputedUserCarriage = {
      item,
      prog,
      results: [],
      summaries: [],
      totalW: 0,
      totalNet: 0,
    };
    for (const tbl of item.tables) {
      const sub = tbl.seatSubmissions[prog.selectedSeat];
      const det = settleSingleBookingTableForUser(item.car, tbl, item.userId, sub);
      const spName = sub.playerHand.specialHand?.name || '';
      pc.totalW += det.totalWater;
      pc.totalNet += det.netScore;
      pc.results.push({ tbl, sub, det, spName });
      pc.summaries.push({
        tableIndex: tbl.tableIndex,
        playerSeat: sub.playerSeat,
        totalWater: det.totalWater,
        specialHandName: spName || undefined,
      });
    }
    prepared.push(pc);
  }

  if (prepared.length === 0) return [];

  const notifications: BookingSettledNotification[] = [];
  const hhmm = shanghaiHHMM(nowMillis);

  bm.storage.WithDBWrite((db) => {
    let dirty = false;
    for (const pc of prepared) {
      const { item, prog, totalW, totalNet, summaries } = pc;
      for (const pr of pc.results) {
        const updatedSub: ServerTableSeatSubmission = {
          ...pr.sub,
          settlement: pr.det,
          settledCycleKey: cycleKey,
        };
        pr.tbl.seatSubmissions[prog.selectedSeat] = updatedSub;
      }
      prog.settledCycleKey = cycleKey;

      const uModeKey = bookingUserModeKey(item.userId, item.car.sceneMode);
      let depositApplied = 0;
      const dep = st.userDeposits?.[uModeKey];
      if (dep && dep.amount > 0) {
        depositApplied = dep.amount;
        delete st.userDeposits![uModeKey];
      }
      const coinsDelta = depositApplied + totalNet;

      const rec: BookingSettlementRecord = {
        id: `bk-${Math.trunc(nowMillis & 0x7fffffff)}-${randomHex(3)}`,
        dateStr,
        sceneMode: item.car.sceneMode,
        carriageId: item.car.carriageId,
        carriageNumber: item.car.carriageNumber,
        settledTablesCount: item.tables.length,
        totalWater: totalW,
        netScore: totalNet,
        depositAmount: depositApplied || undefined,
        coinsDelta: coinsDelta || undefined,
        settledAt: nowMillis,
        isSimulation: false,
        settledCycleKey: cycleKey,
        coinsCredited: false,
        tablesSummary: summaries,
      };

      const prof = db.profiles[item.userId];
      if (prof) {
        prof.coins = addCoinsAllowNegative(prof.coins, coinsDelta);
        rec.balanceAfter = prof.coins;
        const ratingDelta = Math.round(totalW * 1.2);
        prof.rating += ratingDelta;
        if (prof.rating < 1000) prof.rating = 1000;
        prof.level = computeLevelFromRating(prof.rating);
        if (!prof.stats) prof.stats = defaultStatsMap();
        const stSSS = prof.stats.shisanshui || { played: 0, won: 0, highestScore: 0 };
        stSSS.played += item.tables.length;
        if (totalNet > 0) {
          const wonTables = summaries.filter((ts) => ts.totalWater > 0).length;
          stSSS.won += wonTables;
          if (totalNet > stSSS.highestScore) stSSS.highestScore = totalNet;
        }
        prof.stats.shisanshui = stSSS;
        prof.updatedAt = nowMillis;
        rec.coinsCredited = true;

        const gameLabel =
          item.car.sceneMode === 'eight-booking' ? '十三张·八人预约专列' : '十三张·四人预约专列';
        const resStr = totalNet > 0 ? 'win' : totalNet < 0 ? 'lose' : 'draw';
        const wSign = totalW >= 0 ? '+' : '';
        const depDetail =
          depositApplied > 0 ? ` · 押金${depositApplied}结算(余${prof.coins}分)` : '';
        const newRec: MatchRecord = {
          id: rec.id,
          playerId: prof.id,
          gameType: 'shisanshui',
          gameName: gameLabel,
          result: resStr,
          coinsDelta: totalNet,
          ratingDelta,
          details: `第${item.car.carriageNumber}节车厢 (${item.tables.length}桌06:00结算) · 净胜 ${wSign}${totalW} 水${depDetail}`,
          timestamp: hhmm,
          updatedAt: nowMillis,
        };
        db.records.unshift(newRec);
        if (db.records.length > 500) db.records.length = 500;

        if (coinsDelta !== 0 || depositApplied > 0) {
          const sign = totalNet >= 0 ? '+' : '';
          const txTitle =
            depositApplied > 0
              ? `十三张预约专列 #${item.car.carriageNumber} 06:00押金结算 (输赢 ${sign}${totalNet}, 押金 ${depositApplied})`
              : `十三张预约专列 #${item.car.carriageNumber} 06:00结算 (${sign}${totalNet})`;
          recordServerPointsTx(db, prof.id, 'booking_settle', txTitle, coinsDelta, prof.coins);
        }

        const statsCopy: Record<string, GameStat> = {};
        for (const [sk, sv] of Object.entries(prof.stats)) {
          statsCopy[sk] = { ...sv };
        }
        dirty = true;
        notifications.push({
          userId: prof.id,
          coins: prof.coins,
          delta: coinsDelta,
          rating: prof.rating,
          level: prof.level,
          stats: statsCopy,
          record: rec,
        });
      }

      if (st.userCurrentCarriageId[uModeKey] === item.car.carriageId) {
        delete st.userCurrentCarriageId[uModeKey];
        st.userCurrentCarriage[uModeKey] = 0;
      }

      if (!st.userSettlementHistory) st.userSettlementHistory = {};
      const hist = [rec, ...(st.userSettlementHistory[item.userId] || [])];
      if (hist.length > 60) hist.length = 60;
      st.userSettlementHistory[item.userId] = hist;

      if (!st.userUnreadSettlements) st.userUnreadSettlements = {};
      const unread = [rec, ...(st.userUnreadSettlements[item.userId] || [])];
      if (unread.length > 20) unread.length = 20;
      st.userUnreadSettlements[item.userId] = unread;
    }
    return dirty;
  });

  compactSettledBookingCarriagesLocked(st);
  bm.saveStoreLocked(st);
  return notifications;
}

export class BookingManager {
  readonly storage: StorageManager;
  private cachedStore: ServerBookingStore | null = null;

  constructor(storage: StorageManager) {
    this.storage = storage;
  }

  loadStoreLocked(): ServerBookingStore {
    if (this.cachedStore) return this.cachedStore;
    const storePath = resolveDataPath(BOOKING_STORE_FILE);
    for (const cand of [storePath, `${storePath}.bak`]) {
      if (!fs.existsSync(cand)) continue;
      try {
        const raw = fs.readFileSync(cand, 'utf8');
        if (!raw.trim()) continue;
        const parsed = JSON.parse(raw) as Partial<ServerBookingStore>;
        const st: ServerBookingStore = {
          version: parsed.version ?? 3,
          updatedAt: parsed.updatedAt ?? nowMs(),
          carriages: parsed.carriages ?? {},
          userCurrentCarriage: parsed.userCurrentCarriage ?? {},
          userCurrentCarriageId: parsed.userCurrentCarriageId ?? {},
          userDeposits: parsed.userDeposits ?? {},
          userSettlementHistory: parsed.userSettlementHistory ?? {},
          userUnreadSettlements: parsed.userUnreadSettlements ?? {},
          predealtPool: parsed.predealtPool ?? { 'four-booking': [], 'eight-booking': [] },
          predealtSeq: parsed.predealtSeq ?? { 'four-booking': 0, 'eight-booking': 0 },
        };
        if (!st.predealtPool['four-booking']) st.predealtPool['four-booking'] = [];
        if (!st.predealtPool['eight-booking']) st.predealtPool['eight-booking'] = [];
        this.cachedStore = st;
        return this.cachedStore;
      } catch {
        // try bak
      }
    }
    this.cachedStore = defaultBookingStore();
    return this.cachedStore;
  }

  saveStoreLocked(st: ServerBookingStore): void {
    this.cachedStore = st;
    st.version = 3;
    st.updatedAt = nowMs();
    const storePath = resolveDataPath(BOOKING_STORE_FILE);
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    if (fs.existsSync(storePath)) {
      try {
        fs.copyFileSync(storePath, `${storePath}.bak`);
      } catch {
        // ignore
      }
    }
    const tmp = `${storePath}.tmp-${process.pid}-${randomHex(3)}`;
    fs.writeFileSync(tmp, JSON.stringify(st), 'utf8');
    fs.renameSync(tmp, storePath);
  }

  initInventory(): { prunedTables: number } {
    const st = this.loadStoreLocked();
    const { prunedTables, hadLegacyPool } = compactSettledBookingCarriagesLocked(st);
    if (prunedTables > 0 || hadLegacyPool || !fs.existsSync(resolveDataPath(BOOKING_STORE_FILE))) {
      this.saveStoreLocked(st);
    }
    return { prunedTables };
  }

  run0600Sweep(onlyUserId: string, forceGraceUserId: string): BookingSettledNotification[] {
    const st = this.loadStoreLocked();
    return run0600SweepLocked(this, st, onlyUserId, forceGraceUserId);
  }

  getState(
    sceneModeRaw: string,
    userId: string,
    playerName: string,
    avatar: string,
    reqCid: string,
    reqNum: number,
  ): Record<string, unknown> {
    const sceneMode = normalizeBookingSceneMode(sceneModeRaw);
    const st = this.loadStoreLocked();
    const notifs = run0600SweepLocked(this, st, userId, '');
    const auth = checkBookingUserAuthorized(this.storage, userId);
    if (!auth.ok) {
      this.saveStoreLocked(st);
      return {
        ok: false,
        reason: 'booking_unauthorized',
        error: auth.errMsg,
        settlementHistory: st.userSettlementHistory[userId] || [],
        unreadSettlements: st.userUnreadSettlements[userId] || [],
        settledNotifications: notifs,
      };
    }

    const { car, depNotice, errCode, errMsg } = autoAssignBookingSeatLocked(
      this,
      st,
      sceneMode,
      userId,
      playerName,
      avatar,
      reqCid,
      reqNum,
      false,
    );
    this.saveStoreLocked(st);

    let proj: ClientBookingCarriage | null = null;
    let archived: ClientBookingCarriage[] = [];
    if (car) {
      proj = projectCarriageForUser(car, userId, false);
      archived = buildArchivedCarriages(st, sceneMode, userId, car.carriageId);
    }
    const out: Record<string, unknown> = {
      ok: errMsg === '',
      carriage: proj,
      archivedCarriages: archived,
      settlementHistory: st.userSettlementHistory[userId] || [],
      unreadSettlements: st.userUnreadSettlements[userId] || [],
      settledNotifications: notifs,
    };
    if (depNotice) out.depositNotice = depNotice;
    if (errMsg) {
      out.error = errMsg;
      if (errCode) out.reason = errCode;
    }
    return out;
  }

  selectSeat(
    sceneModeRaw: string,
    userId: string,
    playerName: string,
    avatar: string,
    seat: string,
    reqCid: string,
    reqNum: number,
  ): Record<string, unknown> {
    const sceneMode = normalizeBookingSceneMode(sceneModeRaw);
    const auth = checkBookingUserAuthorized(this.storage, userId);
    if (!auth.ok) {
      return { ok: false, reason: 'booking_unauthorized', error: auth.errMsg };
    }
    const st = this.loadStoreLocked();
    const car = getOrAssignCarriageForUser(st, sceneMode, userId, reqCid, reqNum, false);
    const seats = getBookingSeats(sceneMode);
    if (!seats.includes(seat)) {
      return { ok: false, error: '无效的方位坐席' };
    }

    const dep = ensureBookingDepositLocked(this, st, sceneMode, userId, car.carriageId);
    if (dep.errMsg) {
      const { coins } = checkBookingUserMinCoins(this.storage, userId, BOOKING_DEPOSIT_COINS);
      return {
        ok: false,
        reason: dep.errCode,
        requiredCoins: BOOKING_DEPOSIT_COINS,
        currentCoins: coins,
        error: dep.errMsg,
      };
    }

    const alreadySeatedInCar = Object.values(car.seatOccupants || {}).some(
      (occ) => occ && occ.playerId === userId,
    );
    if (!alreadySeatedInCar) {
      if (Object.keys(car.seatOccupants || {}).length >= seats.length) {
        return {
          ok: false,
          error: '当前房间已满员（人数已达上限），无法继续入座！',
          carriage: projectCarriageForUser(car, userId, false),
        };
      }
      if (sceneMode !== 'eight-booking' && isBookingCarriageStarted(car)) {
        return {
          ok: false,
          error: '四人预约场对局已开始，无法中途入座，请等待本局结束或选择其他分场！',
          carriage: projectCarriageForUser(car, userId, false),
        };
      }
    }

    const takenOcc = car.seatOccupants?.[seat];
    if (takenOcc && takenOcc.playerId !== userId) {
      return {
        ok: false,
        error: `该方位已被 ${takenOcc.playerName} 抢先入座，请选择其他空余方位！`,
        carriage: projectCarriageForUser(car, userId, false),
      };
    }

    let prog = car.playerProgress?.[userId];
    if (prog && prog.selectedSeat && prog.selectedSeat !== seat) {
      const submittedAny = (car.tables || []).some((tbl) => {
        const s = tbl.seatSubmissions?.[prog!.selectedSeat];
        return Boolean(s && s.playerId === userId);
      });
      if (submittedAny) {
        return {
          ok: false,
          error: '您已在该车厢完成理牌封牌，不可中途更换方位',
          carriage: projectCarriageForUser(car, userId, false),
        };
      }
      delete car.seatOccupants[prog.selectedSeat];
    }

    if (!prog) {
      const unplayed = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      const firstTbl = unplayed[cryptoIntn(unplayed.length)];
      prog = {
        playerId: userId,
        playerName: playerName || '茶客',
        avatar: avatar || '👑',
        selectedSeat: seat,
        unplayedTableIndices: unplayed,
        currentActiveTableIndex: firstTbl,
        isCompleted: false,
      };
      car.playerProgress[userId] = prog;
    } else {
      prog.selectedSeat = seat;
      prog.playerName = playerName || prog.playerName;
      if (prog.unplayedTableIndices.length > 0 && prog.currentActiveTableIndex == null) {
        prog.currentActiveTableIndex =
          prog.unplayedTableIndices[cryptoIntn(prog.unplayedTableIndices.length)];
      }
    }

    car.seatOccupants[seat] = {
      seat,
      playerId: userId,
      playerName: prog.playerName,
      avatar: prog.avatar || avatar || '👑',
      selectedAt: nowMs(),
      submittedCount: 10 - prog.unplayedTableIndices.length,
    };

    this.saveStoreLocked(st);
    const out: Record<string, unknown> = {
      ok: true,
      carriage: projectCarriageForUser(car, userId, false),
      archivedCarriages: buildArchivedCarriages(st, sceneMode, userId, car.carriageId),
      carriageId: car.carriageId,
      carriageNumber: car.carriageNumber,
      rawSeatOccupants: car.seatOccupants,
    };
    if (dep.notice) out.depositNotice = dep.notice;
    return out;
  }

  pickTable(
    sceneModeRaw: string,
    userId: string,
    playerNameRaw: string,
    avatarRaw: string,
    reqCid: string,
    reqNum: number,
    specificTable: number,
  ): Record<string, unknown> {
    const sceneMode = normalizeBookingSceneMode(sceneModeRaw);
    const playerName = playerNameRaw || '茶客';
    const avatar = avatarRaw || '👑';
    const auth = checkBookingUserAuthorized(this.storage, userId);
    if (!auth.ok) {
      return { ok: false, reason: 'booking_unauthorized', error: auth.errMsg };
    }
    const st = this.loadStoreLocked();
    const { car, depNotice, errCode, errMsg } = autoAssignBookingSeatLocked(
      this,
      st,
      sceneMode,
      userId,
      playerName,
      avatar,
      reqCid,
      reqNum,
      false,
    );
    if (errMsg || !car) {
      this.saveStoreLocked(st);
      return { ok: false, reason: errCode || 'insufficient_coins', error: errMsg || '分配失败' };
    }
    const prog = car.playerProgress?.[userId];
    if (!prog || !prog.selectedSeat) {
      return { ok: false, error: '系统分配车厢席位失败，请重试' };
    }
    const cleanUnplayed = (prog.unplayedTableIndices || []).filter((idx) => {
      if (idx < 1 || idx > car.tables.length) return false;
      const sub = car.tables[idx - 1]?.seatSubmissions?.[prog.selectedSeat];
      return !(sub && sub.playerId === userId);
    });
    prog.unplayedTableIndices = cleanUnplayed;
    if (cleanUnplayed.length === 0) {
      prog.isCompleted = true;
      prog.currentActiveTableIndex = null;
      this.saveStoreLocked(st);
      const out: Record<string, unknown> = {
        ok: true,
        carriage: projectCarriageForUser(car, userId, false),
        archivedCarriages: buildArchivedCarriages(st, sceneMode, userId, car.carriageId),
      };
      if (depNotice) out.depositNotice = depNotice;
      return out;
    }

    let chosen = cleanUnplayed[cryptoIntn(cleanUnplayed.length)];
    if (specificTable > 0 && cleanUnplayed.includes(specificTable)) {
      chosen = specificTable;
    }
    prog.currentActiveTableIndex = chosen;
    this.saveStoreLocked(st);
    const out: Record<string, unknown> = {
      ok: true,
      carriage: projectCarriageForUser(car, userId, false),
      archivedCarriages: buildArchivedCarriages(st, sceneMode, userId, car.carriageId),
    };
    if (depNotice) out.depositNotice = depNotice;
    return out;
  }

  submitHand(
    sceneModeRaw: string,
    userId: string,
    playerNameRaw: string,
    avatarRaw: string,
    reqCid: string,
    reqNum: number,
    tableIndexRaw: number,
    _playerSeat: string,
    rawHandObj: unknown,
    isGrace: boolean,
  ): Record<string, unknown> {
    const sceneMode = normalizeBookingSceneMode(sceneModeRaw);
    const playerName = playerNameRaw || '茶客';
    const avatar = avatarRaw || '👑';
    const auth = checkBookingUserAuthorized(this.storage, userId);
    if (!auth.ok) {
      return { ok: false, reason: 'booking_unauthorized', error: auth.errMsg };
    }
    const st = this.loadStoreLocked();
    const { car, depNotice, errCode, errMsg } = autoAssignBookingSeatLocked(
      this,
      st,
      sceneMode,
      userId,
      playerName,
      avatar,
      reqCid,
      reqNum,
      false,
    );
    if (errMsg || !car) {
      this.saveStoreLocked(st);
      return { ok: false, reason: errCode, error: errMsg || '分配失败' };
    }
    const prog = car.playerProgress?.[userId];
    if (!prog || !prog.selectedSeat) {
      return { ok: false, error: '系统分配车厢席位失败，请重试' };
    }
    if (prog.settledCycleKey) {
      return {
        ok: false,
        error: '本节车厢已完成 06:00 结算归档，请开启新一轮第 1 节车厢继续对局',
        carriage: projectCarriageForUser(car, userId, false),
      };
    }

    const seat = prog.selectedSeat;
    let tableIndex = tableIndexRaw;
    if (tableIndex <= 0 && prog.currentActiveTableIndex != null) {
      tableIndex = prog.currentActiveTableIndex;
    }
    let tbl = car.tables.find((t) => t && t.tableIndex === tableIndex);
    if (!tbl && tableIndex >= 1 && tableIndex <= car.tables.length) {
      tbl = car.tables[tableIndex - 1];
    }
    if (!tbl) {
      return {
        ok: false,
        error: '无效的牌桌编号',
        carriage: projectCarriageForUser(car, userId, false),
      };
    }
    const existing = tbl.seatSubmissions?.[seat];
    if (existing && existing.playerId === userId) {
      return {
        ok: false,
        error: '本桌已完成封牌，不可重复提交',
        carriage: projectCarriageForUser(car, userId, false),
      };
    }

    const hRaw = (rawHandObj || {}) as Partial<BookingSubmittedHand>;
    if (!Array.isArray(hRaw.front) || hRaw.front.length !== 3 || !Array.isArray(hRaw.mid) || hRaw.mid.length !== 5 || !Array.isArray(hRaw.back) || hRaw.back.length !== 5) {
      return { ok: false, error: '理牌格式不合法（须为 3 / 5 / 5）' };
    }

    const dealt = tbl.seatCards?.[seat];
    if (!dealt || dealt.length !== 13) {
      return {
        ok: false,
        error: '本桌服务器发牌数据异常或已归档',
        carriage: projectCarriageForUser(car, userId, false),
      };
    }
    const rawTiers: SSSRawTiers = { front: hRaw.front, mid: hRaw.mid, back: hRaw.back };
    const canon = canonicalizeSSSCardsFromHand(dealt, undefined, rawTiers);
    if (!canon.ok) {
      return {
        ok: false,
        error: '所提交手牌与系统预发牌面不一致',
        carriage: projectCarriageForUser(car, userId, false),
      };
    }

    const wantsSpecial = Boolean(hRaw.specialHand);
    let serverSpecial: SSSSpecialHand | null = null;
    if (wantsSpecial) {
      serverSpecial = detectSSSSpecialHandForLayout(canon.head, canon.mid, canon.tail);
      if (!serverSpecial) {
        return {
          ok: false,
          error: '当前牌型不满足免摆特殊牌型条件，请调整后或选择封牌比水',
        };
      }
    }
    if (!serverSpecial && isFoulHand(canon.head, canon.mid, canon.tail)) {
      return {
        ok: false,
        error: '当前摆牌倒水相公（尾道需 >= 中道 >= 头道），请调整后提交',
      };
    }

    const hand: BookingSubmittedHand = {
      front: canon.head,
      mid: canon.mid,
      back: canon.tail,
      frontLabel: evaluate3CardTier(canon.head).name,
      midLabel: evaluate5CardTier(canon.mid).name,
      backLabel: evaluate5CardTier(canon.tail).name,
      specialHand: serverSpecial,
    };

    const nowTs = nowMs();
    const effectiveGrace = isGrace && isInBookingGraceWindow(nowTs);
    const graceCycle = effectiveGrace ? getLatest0600CycleCutoff(nowTs).cycleKey : '';
    tbl.seatSubmissions[seat] = {
      playerId: userId,
      playerName,
      avatar,
      playerSeat: seat,
      playerHand: hand,
      submittedAt: nowTs,
      graceFor0600Cycle: graceCycle || undefined,
    };

    const nextUnplayed = (prog.unplayedTableIndices || []).filter((idx) => {
      if (idx === tableIndex) return false;
      const existingSub = car.tables[idx - 1]?.seatSubmissions?.[seat];
      return !(existingSub && existingSub.playerId === userId);
    });
    prog.unplayedTableIndices = nextUnplayed;
    if (nextUnplayed.length === 0) {
      prog.isCompleted = true;
      prog.completedAt = nowTs;
      prog.currentActiveTableIndex = null;
    } else {
      prog.currentActiveTableIndex = nextUnplayed[cryptoIntn(nextUnplayed.length)];
    }

    const occ = car.seatOccupants?.[seat];
    if (occ) {
      occ.submittedCount = car.tables.length - nextUnplayed.length;
    }

    const notifs = run0600SweepLocked(this, st, userId, effectiveGrace ? userId : '');
    this.saveStoreLocked(st);

    const proj = projectCarriageForUser(car, userId, false);
    const submittedTbl = proj.tables.find((t) => t.tableIndex === tableIndex) || null;

    const out: Record<string, unknown> = {
      ok: true,
      carriage: proj,
      submittedTable: submittedTbl,
      remainingCount: nextUnplayed.length,
      isCarriageCompleted: prog.isCompleted,
      archivedCarriages: buildArchivedCarriages(st, sceneMode, userId, car.carriageId),
      settlementHistory: st.userSettlementHistory[userId] || [],
      settledNotifications: notifs,
      carriageId: car.carriageId,
      carriageNumber: car.carriageNumber,
      tableIndex,
      seat,
      seatOccupants: car.seatOccupants,
    };
    if (depNotice) out.depositNotice = depNotice;
    return out;
  }

  advanceCarriage(
    sceneModeRaw: string,
    userId: string,
    playerName: string,
    avatar: string,
    createFresh: boolean,
  ): Record<string, unknown> {
    const sceneMode = normalizeBookingSceneMode(sceneModeRaw);
    const auth = checkBookingUserAuthorized(this.storage, userId);
    if (!auth.ok) {
      return { ok: false, reason: 'booking_unauthorized', error: auth.errMsg };
    }
    const st = this.loadStoreLocked();
    const uKey = bookingUserModeKey(userId, sceneMode);
    let curNum = st.userCurrentCarriage[uKey] || 0;
    if (curNum <= 0) curNum = 1;

    let releasedInfo: Record<string, unknown> | null = null;
    let submittedAnyInCurrent = false;
    let prevSettled = false;
    let prevCarRef: ServerMultiBookingCarriage | null = null;

    const prevCid = st.userCurrentCarriageId[uKey];
    if (prevCid && st.carriages[prevCid]) {
      const prevCar = st.carriages[prevCid];
      prevCarRef = prevCar;
      const prog = prevCar.playerProgress?.[userId];
      if (prog && prog.selectedSeat) {
        if (prog.settledCycleKey) prevSettled = true;
        for (const tbl of prevCar.tables || []) {
          const s = tbl.seatSubmissions?.[prog.selectedSeat];
          if (s && s.playerId === userId) {
            submittedAnyInCurrent = true;
            break;
          }
        }
        if (!submittedAnyInCurrent && !prevSettled) {
          delete prevCar.seatOccupants[prog.selectedSeat];
          delete prevCar.playerProgress[userId];
          releasedInfo = {
            carriageId: prevCar.carriageId,
            carriageNumber: prevCar.carriageNumber,
            seatOccupants: prevCar.seatOccupants,
          };
        }
      }
    }

    let targetNum = curNum + 1;
    let effectiveCreateFresh = createFresh;
    if (prevSettled) {
      targetNum = 1;
      effectiveCreateFresh = true;
    } else if (createFresh && !submittedAnyInCurrent) {
      targetNum = curNum;
    }

    if (targetNum > BOOKING_MAX_CARRIAGES) {
      return {
        ok: false,
        error: `本周期预约专列已达第 ${BOOKING_MAX_CARRIAGES} 节终点车厢（共 ${BOOKING_MAX_TABLES_TOTAL} 局上限），请等待每日 06:00 统一结算后开启新一轮车厢`,
        isLastCarriage: true,
        maxCarriages: BOOKING_MAX_CARRIAGES,
        carriage: prevCarRef ? projectCarriageForUser(prevCarRef, userId, false) : null,
        archivedCarriages: buildArchivedCarriages(st, sceneMode, userId, prevCarRef?.carriageId || ''),
      };
    }

    let car = getOrAssignCarriageForUser(st, sceneMode, userId, '', targetNum, effectiveCreateFresh);
    if (!effectiveCreateFresh && targetNum > curNum && car) {
      const alreadyInTarget = Boolean(car.playerProgress?.[userId]);
      const maxSeats = getBookingSeats(sceneMode).length;
      if (
        !alreadyInTarget &&
        (Object.keys(car.seatOccupants || {}).length >= maxSeats ||
          (sceneMode !== 'eight-booking' && isBookingCarriageStarted(car)))
      ) {
        car = getOrAssignCarriageForUser(st, sceneMode, userId, '', targetNum, true);
      }
    }

    let depNotice: BookingDepositNotice | null = null;
    if (car) {
      const assigned = autoAssignBookingSeatLocked(
        this,
        st,
        sceneMode,
        userId,
        playerName,
        avatar,
        car.carriageId,
        car.carriageNumber,
        false,
      );
      if (assigned.errMsg || !assigned.car) {
        this.saveStoreLocked(st);
        return {
          ok: false,
          reason: assigned.errCode || 'insufficient_coins',
          error: assigned.errMsg,
        };
      }
      car = assigned.car;
      depNotice = assigned.depNotice;
    }
    this.saveStoreLocked(st);

    const out: Record<string, unknown> = {
      ok: true,
      carriage: projectCarriageForUser(car, userId, false),
      archivedCarriages: buildArchivedCarriages(st, sceneMode, userId, car.carriageId),
      releasedSeatInfo: releasedInfo,
    };
    if (depNotice) out.depositNotice = depNotice;
    return out;
  }

  simulateSettlement(
    sceneModeRaw: string,
    userId: string,
    reqCid: string,
    reqNum: number,
  ): Record<string, unknown> {
    const sceneMode = normalizeBookingSceneMode(sceneModeRaw);
    const auth = checkBookingUserAuthorized(this.storage, userId);
    if (!auth.ok) {
      return { ok: false, reason: 'booking_unauthorized', error: auth.errMsg };
    }
    const st = this.loadStoreLocked();
    const car = getOrAssignCarriageForUser(st, sceneMode, userId, reqCid, reqNum, false);
    const prog = car.playerProgress?.[userId];
    if (!prog || !prog.selectedSeat) {
      return { ok: false, error: '请先在本节车厢选定方位并至少封牌 1 桌再进行模拟比水' };
    }
    if (!prog.simulationCache) prog.simulationCache = {};

    let totalW = 0;
    let totalNet = 0;
    const summaries: BookingTableSummaryItem[] = [];
    for (const tbl of car.tables || []) {
      const sub = tbl.seatSubmissions?.[prog.selectedSeat];
      if (!sub || sub.playerId !== userId) continue;
      const det = settleSingleBookingTableForUser(car, tbl, userId, sub);
      prog.simulationCache[tbl.tableIndex] = det;
      const spName = sub.playerHand.specialHand?.name || '';
      totalW += det.totalWater;
      totalNet += det.netScore;
      summaries.push({
        tableIndex: tbl.tableIndex,
        playerSeat: sub.playerSeat,
        totalWater: det.totalWater,
        specialHandName: spName || undefined,
      });
    }
    if (summaries.length === 0) {
      return { ok: false, error: '请先至少提交 1 桌理牌后再模拟比水测算' };
    }

    const now = nowMs();
    const rec: BookingSettlementRecord = {
      id: `sim-${Math.trunc(now & 0x7fffffff)}`,
      dateStr: formatShanghaiDateDash(now),
      sceneMode: car.sceneMode,
      carriageId: car.carriageId,
      carriageNumber: car.carriageNumber,
      settledTablesCount: summaries.length,
      totalWater: totalW,
      netScore: totalNet,
      settledAt: now,
      isSimulation: true,
      tablesSummary: summaries,
    };
    this.saveStoreLocked(st);

    return {
      ok: true,
      record: rec,
      carriage: projectCarriageForUser(car, userId, true),
      archivedCarriages: buildArchivedCarriages(st, sceneMode, userId, car.carriageId),
    };
  }

  ackSettlements(userId: string): void {
    if (!userId) return;
    const st = this.loadStoreLocked();
    st.userUnreadSettlements[userId] = [];
    this.saveStoreLocked(st);
  }

  getUserBookingStatus(userId: string): Record<string, unknown>[] {
    const joined: Record<string, unknown>[] = [];
    if (!userId || userId === 'guest') return joined;
    const st = this.loadStoreLocked();
    run0600SweepLocked(this, st, userId, '');
    const auth = checkBookingUserAuthorized(this.storage, userId);
    if (!auth.ok) {
      this.saveStoreLocked(st);
      return joined;
    }

    for (const mode of ['four-booking', 'eight-booking']) {
      const sceneName = mode === 'eight-booking' ? '八人预约场' : '四人预约场';
      const uKey = bookingUserModeKey(userId, mode);
      const curCid = st.userCurrentCarriageId[uKey] || '';
      const candidates = Object.values(st.carriages || {}).filter((car) => {
        if (!car || car.sceneMode !== mode) return false;
        const prog = car.playerProgress?.[userId];
        return Boolean(prog && prog.selectedSeat && !prog.settledCycleKey);
      });
      if (candidates.length === 0) continue;

      let chosen = curCid ? candidates.find((c) => c.carriageId === curCid) : undefined;
      if (!chosen) {
        candidates.sort((a, b) =>
          a.carriageNumber !== b.carriageNumber
            ? b.carriageNumber - a.carriageNumber
            : b.groupIndex - a.groupIndex,
        );
        chosen = candidates[0];
      }
      const prog = chosen.playerProgress[userId];
      let submittedCount = 0;
      for (const tbl of chosen.tables || []) {
        const sub = tbl.seatSubmissions?.[prog.selectedSeat];
        if (sub && sub.playerId === userId) submittedCount++;
      }
      const isDone = prog.isCompleted || submittedCount >= chosen.tables.length;
      joined.push({
        sceneMode: mode,
        sceneName,
        carriageId: chosen.carriageId,
        carriageNumber: chosen.carriageNumber,
        groupIndex: chosen.groupIndex,
        selectedSeat: prog.selectedSeat,
        submittedCount,
        totalTables: chosen.tables.length,
        isCompleted: isDone,
        pendingCarriagesCount: candidates.length,
      });
    }
    return joined;
  }

  getActiveBookingRoomStats(): Record<string, SceneWaitingStat> {
    const out: Record<string, SceneWaitingStat> = {};
    const st = this.loadStoreLocked();
    for (const mode of ['four-booking', 'eight-booking']) {
      const maxP = getBookingSeats(mode).length;
      const isEight = mode === 'eight-booking';

      let activeCar: ServerMultiBookingCarriage | null = null;
      for (const car of Object.values(st.carriages || {})) {
        if (!car || car.sceneMode !== mode || Object.keys(car.seatOccupants || {}).length === 0) {
          continue;
        }
        if (isBookingCarriageCompletedAll(car)) continue;
        if (
          !activeCar ||
          car.carriageNumber > activeCar.carriageNumber ||
          (car.carriageNumber === activeCar.carriageNumber && car.groupIndex > activeCar.groupIndex)
        ) {
          activeCar = car;
        }
      }
      if (!activeCar) continue;

      const occs = Object.values(activeCar.seatOccupants || {})
        .filter((o): o is BookingSeatOccupant => Boolean(o && o.playerId))
        .sort((a, b) => a.selectedAt - b.selectedAt);
      const players: SceneWaitingPlayerSummary[] = occs.map((occ) => ({
        id: occ.playerId,
        name: occ.playerName || '牌友',
        avatar: occ.avatar || '👑',
        coins: 0,
      }));
      const occCount = players.length;
      const started = isBookingCarriageStarted(activeCar);
      const isFull = occCount >= maxP;

      const stat: SceneWaitingStat = {
        gameType: 'shisanshui',
        sceneMode: mode,
        maxPlayers: maxP,
        waitingCount: 0,
        playingCount: 0,
        totalInScene: occCount,
        activeTablesCount: 0,
        isJoinable: !isFull,
        isInGame: isEight ? started : started || isFull,
        waitingPlayers: [],
      };
      if (isEight) {
        if (started) {
          stat.playingCount = occCount;
          stat.activeTablesCount = 1;
          if (!isFull) {
            stat.waitingCount = occCount;
            stat.waitingPlayers = players;
          }
        } else {
          stat.waitingCount = occCount;
          stat.waitingPlayers = players;
        }
      } else {
        stat.isJoinable = !started && !isFull;
        if (stat.isInGame) {
          stat.playingCount = occCount;
          stat.activeTablesCount = 1;
        } else {
          stat.waitingCount = occCount;
          stat.waitingPlayers = players;
        }
      }
      out[mode] = stat;
    }
    return out;
  }

  getArchivedAndHistory(sceneModeRaw: string, userId: string): {
    archivedCarriages: ClientBookingCarriage[];
    latestCar: ClientBookingCarriage | null;
    settlementHistory: BookingSettlementRecord[];
    unreadSettlements: BookingSettlementRecord[];
  } {
    const st = this.loadStoreLocked();
    const sceneMode = normalizeBookingSceneMode(sceneModeRaw);
    const archivedCarriages = buildArchivedCarriages(st, sceneMode, userId, '');
    return {
      archivedCarriages,
      latestCar: archivedCarriages[0] || null,
      settlementHistory: st.userSettlementHistory[userId] || [],
      unreadSettlements: st.userUnreadSettlements[userId] || [],
    };
  }
}

export function bookingUserFromRequest(
  req: Request,
  storage: StorageManager,
  fallbackId: string,
): {
  userId: string;
  playerName: string;
  avatar: string;
  errStatus: number;
  errMsg: string;
} {
  let userId = '';
  let playerName = '';
  let avatar = '';
  let hasPwd = false;
  let isBanned = false;
  let bannedReason = '';

  storage.WithDBRead((db) => {
    const authUser = storage.authenticateRequest(req, db);
    if (authUser) {
      userId = authUser.id;
      playerName = authUser.name;
      avatar = authUser.avatar;
    } else if (fallbackId) {
      const prof = db.profiles[fallbackId];
      if (prof) {
        if (prof.isBanned) {
          isBanned = true;
          bannedReason = prof.bannedReason || '';
        } else {
          hasPwd = true;
        }
      }
    }
  });

  if (userId) return { userId, playerName, avatar, errStatus: 0, errMsg: '' };
  if (isBanned) {
    return {
      userId: '',
      playerName: '',
      avatar: '',
      errStatus: 403,
      errMsg: bannedReason ? `该账号已被封禁：${bannedReason}` : '该账号已被封禁',
    };
  }
  if (hasPwd) {
    return { userId: '', playerName: '', avatar: '', errStatus: 401, errMsg: '会话失效，请重新登录' };
  }
  return {
    userId: (fallbackId || '').trim() || 'guest',
    playerName: '',
    avatar: '',
    errStatus: 0,
    errMsg: '',
  };
}

export function handleBookingWsMessage(
  hub: BookingHubBridge,
  conn: BookingWSConn,
  rawMap: Record<string, unknown>,
): boolean {
  const msgType = typeof rawMap.type === 'string' ? rawMap.type : '';
  if (!msgType.startsWith('booking_')) return false;

  const rawUid =
    (typeof rawMap.playerId === 'string' && rawMap.playerId) ||
    (typeof rawMap.userId === 'string' && rawMap.userId) ||
    conn.authenticatedUserID ||
    conn.userID ||
    'guest';
  const token = typeof rawMap.sessionToken === 'string' ? rawMap.sessionToken : '';

  let authErr = '';
  let finalUid = rawUid;
  let dbName = '';
  let dbAvatar = '';
  hub.storage.WithDBRead((db) => {
    const prof = db.profiles[rawUid];
    if (!prof) return;
    if (prof.isBanned) {
      authErr = '该账号已被封禁，无法进入预约专列';
      return;
    }
    if (token && prof.sessionToken && safeTokenEqual(prof.sessionToken, token)) {
      if (prof.sessionExpiresAt && prof.sessionExpiresAt > 0 && nowMs() > prof.sessionExpiresAt) {
        authErr = '登录会话已过期，请重新登录';
        return;
      }
      conn.authenticatedUserID = prof.id;
      finalUid = prof.id;
      dbName = prof.name;
      dbAvatar = prof.avatar;
      return;
    }
    if (conn.authenticatedUserID === rawUid) {
      dbName = prof.name;
      dbAvatar = prof.avatar;
      return;
    }
    authErr = '账号会话校验未通过，请重新登录或刷新重连';
  });

  if (authErr) {
    hub.sendToConn(conn, {
      type: 'booking_error',
      action: msgType.replace(/^booking_/, ''),
      error: authErr,
      serverTs: nowMs(),
    });
    return true;
  }

  const sceneMode = normalizeBookingSceneMode(
    typeof rawMap.sceneMode === 'string' ? rawMap.sceneMode : '',
  );
  const playerName =
    dbName || (typeof rawMap.playerName === 'string' && rawMap.playerName) || '茶客';
  const avatar = dbAvatar || (typeof rawMap.avatar === 'string' && rawMap.avatar) || '👑';
  const carriageId = typeof rawMap.carriageId === 'string' ? rawMap.carriageId : '';
  let carriageNumber = typeof rawMap.carriageNumber === 'number' ? Math.trunc(rawMap.carriageNumber) : 0;
  if (carriageNumber < 0) carriageNumber = 0;
  if (carriageNumber > BOOKING_MAX_CARRIAGES) {
    hub.sendToConn(conn, {
      type: 'booking_error',
      action: msgType.replace(/^booking_/, ''),
      error: `本周期预约专列最多开放 ${BOOKING_MAX_CARRIAGES} 节车厢（共 ${BOOKING_MAX_TABLES_TOTAL} 局上限）`,
      serverTs: nowMs(),
    });
    return true;
  }

  const emitDepositUpdate = (raw: unknown) => {
    const dn = raw as BookingDepositNotice | undefined;
    if (!dn) return;
    hub.broadcastJSON({
      type: 'user_coins_updated',
      userId: dn.userId,
      phone: dn.phone,
      username: dn.username,
      name: dn.name,
      coins: dn.coins,
      rating: dn.rating,
      level: dn.level,
      delta: -dn.amount,
      source: 'booking_deposit',
      sceneMode: dn.sceneMode,
      timestamp: nowMs(),
    });
    hub.broadcastPresenceAndPlayers();
  };

  switch (msgType) {
    case 'booking_get_carriage': {
      const st = hub.booking.getState(sceneMode, finalUid, playerName, avatar, carriageId, carriageNumber);
      const notifs = st.settledNotifications as BookingSettledNotification[] | undefined;
      if (notifs && notifs.length > 0) hub.emitBookingNotifications(notifs);
      emitDepositUpdate(st.depositNotice);
      if (typeof st.error === 'string' && st.error) {
        hub.sendToConn(conn, {
          type: 'booking_error',
          action: 'get_carriage',
          reason: st.reason,
          error: st.error,
          settlementHistory: st.settlementHistory,
          unreadSettlements: st.unreadSettlements,
          serverTs: nowMs(),
        });
        return true;
      }
      hub.sendToConn(conn, {
        type: 'booking_carriage_state',
        sceneMode,
        carriage: st.carriage,
        archivedCarriages: st.archivedCarriages,
        settlementHistory: st.settlementHistory,
        unreadSettlements: st.unreadSettlements,
        serverTs: nowMs(),
      });
      return true;
    }

    case 'booking_select_seat': {
      const seat = typeof rawMap.seat === 'string' && rawMap.seat ? rawMap.seat : '东';
      const res = hub.booking.selectSeat(sceneMode, finalUid, playerName, avatar, seat, carriageId, carriageNumber);
      if (!res.ok) {
        hub.sendToConn(conn, {
          type: 'booking_error',
          action: 'select_seat',
          reason: res.reason,
          error: res.error,
          carriage: res.carriage,
          serverTs: nowMs(),
        });
        return true;
      }
      emitDepositUpdate(res.depositNotice);
      const car = res.carriage as ClientBookingCarriage;
      hub.sendToConn(conn, {
        type: 'booking_seat_selected',
        sceneMode,
        carriage: car,
        archivedCarriages: res.archivedCarriages,
        activeTableIndex: car.currentActiveTableIndex,
        serverTs: nowMs(),
      });
      hub.broadcastJSON({
        type: 'booking_carriage_occupants_updated',
        sceneMode,
        carriageId: res.carriageId,
        carriageNumber: res.carriageNumber,
        seatOccupants: res.rawSeatOccupants,
      });
      hub.broadcastPresenceAndPlayers();
      return true;
    }

    case 'booking_pick_table': {
      const tableIdx = typeof rawMap.tableIndex === 'number' ? Math.trunc(rawMap.tableIndex) : 0;
      const res = hub.booking.pickTable(sceneMode, finalUid, playerName, avatar, carriageId, carriageNumber, tableIdx);
      if (!res.ok) {
        hub.sendToConn(conn, {
          type: 'booking_error',
          action: 'pick_table',
          reason: res.reason,
          error: res.error,
          serverTs: nowMs(),
        });
        return true;
      }
      emitDepositUpdate(res.depositNotice);
      const car = res.carriage as ClientBookingCarriage;
      hub.sendToConn(conn, {
        type: 'booking_table_picked',
        sceneMode,
        carriage: car,
        archivedCarriages: res.archivedCarriages,
        activeTableIndex: car.currentActiveTableIndex,
        serverTs: nowMs(),
      });
      return true;
    }

    case 'booking_submit_hand':
    case 'booking_submit': {
      const tableIdx = typeof rawMap.tableIndex === 'number' ? Math.trunc(rawMap.tableIndex) : 0;
      const pSeat = typeof rawMap.playerSeat === 'string' ? rawMap.playerSeat : '';
      const isGrace = Boolean(rawMap.isGraceSubmission) && isInBookingGraceWindow();
      const res = hub.booking.submitHand(
        sceneMode,
        finalUid,
        playerName,
        avatar,
        carriageId,
        carriageNumber,
        tableIdx,
        pSeat,
        rawMap.playerHand,
        isGrace,
      );
      if (!res.ok) {
        const errPayload: Record<string, unknown> = {
          type: 'booking_error',
          action: 'submit_hand',
          reason: res.reason,
          error: res.error,
          serverTs: nowMs(),
        };
        if (res.carriage) errPayload.carriage = res.carriage;
        hub.sendToConn(conn, errPayload);
        return true;
      }
      emitDepositUpdate(res.depositNotice);
      const notifs = res.settledNotifications as BookingSettledNotification[] | undefined;
      if (notifs && notifs.length > 0) hub.emitBookingNotifications(notifs);
      hub.sendToConn(conn, {
        type: 'booking_submit_ack',
        success: true,
        sceneMode,
        carriage: res.carriage,
        submittedTable: res.submittedTable,
        remainingCount: res.remainingCount,
        isCarriageCompleted: res.isCarriageCompleted,
        archivedCarriages: res.archivedCarriages,
        settlementHistory: res.settlementHistory,
        serverTs: nowMs(),
      });
      hub.broadcastJSON({
        type: 'booking_carriage_occupants_updated',
        sceneMode,
        carriageId: res.carriageId,
        carriageNumber: res.carriageNumber,
        tableIndex: res.tableIndex,
        seat: res.seat,
        seatOccupants: res.seatOccupants,
      });
      hub.broadcastPresenceAndPlayers();
      return true;
    }

    case 'booking_advance_carriage': {
      const createFresh = Boolean(rawMap.createFresh);
      const res = hub.booking.advanceCarriage(sceneMode, finalUid, playerName, avatar, createFresh);
      if (!res.ok) {
        hub.sendToConn(conn, {
          type: 'booking_error',
          action: 'advance_carriage',
          reason: res.reason,
          error: res.error,
          isLastCarriage: res.isLastCarriage,
          maxCarriages: res.maxCarriages,
          carriage: res.carriage,
          serverTs: nowMs(),
        });
        return true;
      }
      emitDepositUpdate(res.depositNotice);
      hub.sendToConn(conn, {
        type: 'booking_carriage_advanced',
        sceneMode,
        carriage: res.carriage,
        archivedCarriages: res.archivedCarriages,
        serverTs: nowMs(),
      });
      const rel = res.releasedSeatInfo as Record<string, unknown> | undefined;
      if (rel) {
        hub.broadcastJSON({
          type: 'booking_carriage_occupants_updated',
          sceneMode,
          carriageId: rel.carriageId,
          carriageNumber: rel.carriageNumber,
          seatOccupants: rel.seatOccupants,
        });
      }
      hub.broadcastPresenceAndPlayers();
      return true;
    }

    case 'booking_simulate_settle': {
      const res = hub.booking.simulateSettlement(sceneMode, finalUid, carriageId, carriageNumber);
      if (!res.ok) {
        hub.sendToConn(conn, {
          type: 'booking_error',
          action: 'simulate_settle',
          reason: res.reason,
          error: res.error,
          serverTs: nowMs(),
        });
        return true;
      }
      hub.sendToConn(conn, {
        type: 'booking_simulation_result',
        sceneMode,
        record: res.record,
        carriage: res.carriage,
        archivedCarriages: res.archivedCarriages,
        serverTs: nowMs(),
      });
      return true;
    }

    case 'booking_settle_0600': {
      const forceGrace = Boolean(rawMap.forceIncludeGrace);
      const graceUid = forceGrace && isInBookingGraceWindow() ? finalUid : '';
      const notifs = hub.booking.run0600Sweep(finalUid, graceUid);
      if (notifs.length > 0) hub.emitBookingNotifications(notifs);
      if (finalUid && finalUid !== 'guest') {
        const snap = hub.booking.getArchivedAndHistory(sceneMode, finalUid);
        hub.sendToConn(conn, {
          type: 'booking_carriage_state',
          sceneMode,
          carriage: snap.latestCar,
          archivedCarriages: snap.archivedCarriages,
          settlementHistory: snap.settlementHistory,
          unreadSettlements: snap.unreadSettlements,
          serverTs: nowMs(),
        });
      }
      return true;
    }

    case 'booking_ack_settlement':
      hub.booking.ackSettlements(finalUid);
      return true;

    case 'booking_my_status': {
      const joined = hub.booking.getUserBookingStatus(finalUid);
      hub.sendToConn(conn, {
        type: 'booking_my_status',
        joinedRooms: joined,
        serverTs: nowMs(),
      });
      return true;
    }
  }
  return false;
}

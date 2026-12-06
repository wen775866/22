export interface Card {
  id: string;
  rank: number;
  suitVal: number;
  label: string;
  suit: string;
  isRed: boolean;
  hidden?: boolean;
}

export interface MahjongTile {
  id: string;
  type: string; // "wan" | "tiao" | "tong" | "zi"
  value: number; // 1..9 or 1..7
  text: string;
  color?: string;
  isRedDragon?: boolean;
  hidden?: boolean;
  discardBy?: number;
  gangType?: string;
}

export interface YansanCombo {
  type: string; // "single" | "pair" | "triplet" | "5_card"
  comboTier?: number;
  rank: number;
  suitVal?: number;
  length?: number;
  cards: Card[];
  seat?: number;
  label?: string;
  primaryRank?: number;
  primarySuitVal?: number;
  flushSuit?: number;
}

export interface YansanPlayRecord {
  seat: number;
  cards?: Card[];
  combo?: YansanCombo | null;
  targetCombo?: YansanCombo | null;
  isPass: boolean;
  actionSeq?: number;
  remainingCardsCount?: number;
  timestamp?: number;
}

export interface YansanSettlement {
  winnerSeat: number;
  winnerAlliance: string;
  isQiangGong: boolean;
  qiangGongSeat: number | null;
  seatScores: number[];
  summary: string;
  isTie?: boolean;
  spade3Seat?: number;
  spadeASeat?: number;
  soloSeat?: number | null;
}

export interface MahjongMeld {
  type: string; // "peng" | "gang"
  tile: MahjongTile;
  tiles: MahjongTile[];
  seat: number;
  gangType?: string; // "ming" | "an" | "bu"
}

export interface MahjongClaimWindow {
  discardId: string;
  discarderSeat: number;
  pendingSeats: number[];
  passedSeats: number[];
  createdAt: number;
}

export interface MahjongKongRecord {
  gangType: string;
  seat: number;
  fromSeat?: number | null;
  tile: MahjongTile;
  deltas: number[];
}

export interface SSSSpecialHand {
  type: string;
  name: string;
  bonusWater: number;
  desc: string;
}

export interface SSSTiers {
  head: Card[];
  mid: Card[];
  tail: Card[];
}

export interface SSSRawTiers {
  front: Card[];
  mid: Card[];
  back: Card[];
  frontLabel?: string;
  midLabel?: string;
  backLabel?: string;
  specialHand?: SSSSpecialHand | null;
}

export interface ShisanshuiSubmission {
  seat: number;
  tiers?: SSSTiers;
  rawTiers?: SSSRawTiers;
  isSpecial: boolean;
  autoSubmitted?: boolean;
  submittedAt: number;
  hidden?: boolean;
}

export interface RoomDeal {
  gameType: string;
  sceneMode?: string;
  dealId: string;
  deckCount?: number;
  starterSeat?: number;
  dealerSeat?: number;
  spade3Seat?: number | null;
  spadeASeat?: number | null;
  dice?: Record<string, number>;
  deck?: Card[];
  seatCards?: Record<number, Card[]>;
  initialSeatCards?: Card[][];
  mahjongSeatCards?: Record<number, MahjongTile[]>;
  remainingWall?: MahjongTile[];
  wallCount?: number;
  createdAt: number;
}

export interface ExtraBoardState {
  playedCardsHistory?: Card[];
  seatPlayedCards?: Card[][];
  playHistory?: YansanPlayRecord[];
  hasPassedSeats?: boolean[];
  consecutivePasses?: number;
  isQiangGongActive?: boolean;
  qiangGongSeat?: number | null;

  mahjongDiscards?: MahjongTile[];
  mahjongMelds?: MahjongMeld[][];
  lastDiscarded?: MahjongTile | null;
  lastDrawnSeat?: number | null;
  lastDrawnTile?: MahjongTile | null;
  pendingPengSeat?: number | null;
  claimWindow?: MahjongClaimWindow | null;
  kongHistory?: MahjongKongRecord[];
  wallRemaining?: number;
}

export interface AuthoritativeBoardState {
  roomId: string;
  gameType: string;
  phase: string;
  turnSeat: number;
  actionSeq: number;
  moveCount: number;
  multiplier: number;
  handsCount: number[];
  lastCombo: YansanCombo | null;
  winnerSeat: number | null;
  isDraw?: boolean;
  winDesc?: string;
  finishedSeats?: number[];
  discardsHistory?: unknown[];
  seatKongScores?: number[];
  autoManagedSeats?: Record<number, boolean>;
  shisanshuiSubmissions?: Record<string, ShisanshuiSubmission>;
  shisanshuiSettlement?: unknown;
  settlement?: unknown;
  allianceScoreResult?: unknown;
  extraState?: ExtraBoardState;
  updatedAt: number;
}

export interface ScenePlayer {
  id: string;
  name: string;
  avatar: string;
  rating: number;
  coins: number;
  seat: number;
  isSimulated?: boolean;
  isAi?: boolean;
  isBot?: boolean;
  isReady?: boolean;
  socketId?: string;
  isDisconnected?: boolean;
  disconnectedAt?: number;
  isAutoManaged?: boolean;
  originalId?: string;
  originalName?: string;
  userId?: string;
}

export interface SceneWaitingRoom {
  id: string;
  gameType: string;
  sceneMode: string;
  sceneName: string;
  maxPlayers: number;
  players: ScenePlayer[];
  status: string;
  createdAt: number;
  waitingSince?: number;
  lastTurnTs?: number;
  roundIndex?: number;
  settlementExpiresAt?: number;
  lastWinnerSeat?: number | null;
  deal?: RoomDeal | null;
}

export interface RoomChatMessage {
  id: string;
  sender: string;
  senderId?: string;
  avatar?: string;
  text: string;
  prop?: string;
  targetSeat?: number;
  voice?: boolean;
  audio?: string;
  audioUrl?: string;
  duration?: number;
  timestamp: string;
}

export interface RoomState {
  id: string;
  title: string;
  gameType: string;
  sceneMode?: string;
  maxPlayers?: number;
  status: string;
  hasPasscode?: boolean;
  passcode?: string;
  players: ScenePlayer[];
  spectators: number;
  turnSeat: number;
  lastTurnTs?: number;
  moveCount: number;
  roundIndex?: number;
  modeLabel: string;
  chat: RoomChatMessage[];
  boardState?: AuthoritativeBoardState | null;
  settlementExpiresAt?: number;
  createdAt?: number;
  waitingSince?: number;
  coinsSettledKey?: string;
  lastWinnerSeat?: number | null;
  deal?: RoomDeal | null;
}

export interface ClientPresenceInfo {
  socketId: string;
  gameType: string;
  playerId?: string;
  playerName?: string;
  avatar?: string;
  coins?: number;
  rating?: number;
  phone?: string;
  sceneMode?: string;
  lastSeen: number;
}

export interface TeahousePlayerItem {
  id: string;
  name: string;
  avatar: string;
  coins: number;
  rating: number;
  level: number;
  phone?: string;
  isAdmin?: boolean;
  bookingAuthorized?: boolean;
  isOnline: boolean;
  gameType: string;
  sceneMode?: string;
  lastSeen?: number;
}

export interface SceneWaitingPlayerSummary {
  id: string;
  name: string;
  avatar: string;
  coins: number;
}

export interface SceneWaitingStat {
  gameType: string;
  sceneMode: string;
  maxPlayers: number;
  waitingCount: number;
  playingCount: number;
  totalInScene: number;
  activeTablesCount: number;
  isJoinable: boolean;
  isInGame: boolean;
  waitingPlayers: SceneWaitingPlayerSummary[];
}

export interface RealPresenceCounts {
  yansan: number;
  shisanshui: number;
  mahjong: number;
  totalOnline: number;
  sceneWaitingStats: Record<string, SceneWaitingStat>;
}

export interface ActiveChallengeRecord {
  id: string;
  senderId: string;
  senderName: string;
  avatar: string;
  gameType: string;
  sceneMode: string;
  sceneName: string;
  text: string;
  status: string;
  acceptedBy?: Record<string, string>;
  timestamp: string;
  createdAt: number;
}

export interface GameStat {
  played: number;
  won: number;
  highestScore: number;
}

export interface UserProfile {
  id: string;
  name: string;
  username?: string;
  password?: string;
  avatar: string;
  phone?: string;
  isAdmin?: boolean;
  isBanned?: boolean;
  bannedReason?: string;
  coins: number;
  rating: number;
  level: number;
  lastCheckinDate: string;
  stats: Record<string, GameStat>;
  updatedAt?: number;
  registeredAt?: number;
  sessionToken?: string;
  sessionExpiresAt?: number;
}

export interface MatchRecord {
  id: string;
  playerId?: string;
  gameType: string;
  gameName: string;
  result: string;
  coinsDelta: number;
  ratingDelta: number;
  details: string;
  timestamp: string;
  updatedAt?: number;
}

export interface AdminLog {
  id: string;
  action: string;
  operator: string;
  target: string;
  amount?: number;
  details: string;
  timestamp: string;
}

export interface SystemAnnouncement {
  id: string;
  text: string;
  author: string;
  timestamp: string;
}

export interface PointsTx {
  id: string;
  type: string;
  title: string;
  amount: number;
  balanceAfter: number;
  timestamp: string;
  createdAt: number;
  meta?: string;
}

export interface DatabaseSchema {
  profiles: Record<string, UserProfile>;
  records: MatchRecord[];
  authorizedPhones: string[];
  bookingAuthorizedPhones?: string[];
  adminPhones: string[];
  revokedPhones?: string[];
  adminLogs: AdminLog[];
  systemAnnouncements: SystemAnnouncement[];
  pointsLedger?: Record<string, PointsTx[]>;
}

export interface PersistedActiveRoomsSnapshot {
  version: number;
  savedAt: number;
  rooms: Record<string, RoomState>;
}

export const MIN_CONTINUE_COINS = 50;

export function nowMs(): number {
  return Date.now();
}

export function randomHex(bytes = 4): string {
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i++) {
    arr[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function cloneJson<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

export function getShanghaiParts(ms = Date.now()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
} {
  // Asia/Shanghai is strictly UTC+8 year-round
  const d = new Date(ms + 8 * 3600 * 1000);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    weekday: d.getUTCDay(),
  };
}

export function shanghaiHHMM(ms = Date.now()): string {
  const p = getShanghaiParts(ms);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function formatShanghaiTime(ms = Date.now()): string {
  const p = getShanghaiParts(ms);
  return `${p.year}/${p.month}/${p.day} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${String(p.second).padStart(2, '0')}`;
}

export function formatShanghaiDateTag(ms = Date.now()): string {
  const p = getShanghaiParts(ms);
  return `${p.year}${String(p.month).padStart(2, '0')}${String(p.day).padStart(2, '0')}_${String(p.hour).padStart(2, '0')}${String(p.minute).padStart(2, '0')}${String(p.second).padStart(2, '0')}`;
}

export function formatShanghaiDateDash(ms = Date.now()): string {
  const p = getShanghaiParts(ms);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function formatIntComma(n: number): string {
  return Math.trunc(n).toLocaleString('en-US');
}

export function defaultStatsMap(): Record<string, GameStat> {
  return {
    yansan: { played: 0, won: 0, highestScore: 0 },
    shisanshui: { played: 0, won: 0, highestScore: 0 },
    mahjong: { played: 0, won: 0, highestScore: 0 },
  };
}

export function computeLevelFromRating(rating: number): number {
  const lvl = Math.floor(rating / 500);
  return Math.max(1, Math.min(10, lvl));
}

export function getSceneRequiredCoins(gameType: string, sceneMode: string): number {
  switch (gameType) {
    case 'yansan':
      if (sceneMode === 'yansan-50-100') return 1000;
      if (sceneMode === 'yansan-20-40') return 500;
      if (sceneMode === 'yansan-10-20') return 300;
      return 300;
    case 'shisanshui':
      if (sceneMode === 'four-booking' || sceneMode === 'eight-booking') return 300;
      if (sceneMode === 'eight-realtime' || sceneMode === 'shisanshui-20-40') return 500;
      if (sceneMode === 'shisanshui-10-20') return 300;
      return 300;
    case 'mahjong':
      if (sceneMode === 'mahjong-20-40') return 500;
      if (sceneMode === 'mahjong-10-20' || sceneMode === 'hongzhong-10') return 300;
      return 300;
    default:
      return 300;
  }
}

export function isBotLikePlayer(p: ScenePlayer | undefined | null): boolean {
  if (!p) return false;
  if (p.isAi || p.isSimulated || p.isBot) return true;
  return p.id.startsWith('BOT-') || p.id.startsWith('sim-') || p.id.startsWith('P-sim-');
}

export function filterHumanPlayers(players: ScenePlayer[]): ScenePlayer[] {
  return players.filter((p) => !isBotLikePlayer(p) && (Boolean(p.id) || Boolean(p.name)));
}

export function maskHiddenMahjongTile(tile: MahjongTile | null | undefined): MahjongTile | null {
  if (!tile) return null;
  return {
    id: tile.id || 'hidden-tile',
    type: 'wan',
    value: 1,
    text: '一万',
    color: '#DC2626',
    hidden: true,
  };
}

export function createDefaultBoardState(roomId: string, gameType: string): AuthoritativeBoardState {
  const gt = gameType || 'yansan';
  const hands =
    gt === 'shisanshui' && roomId.includes('eight')
      ? [13, 13, 13, 13, 13, 13, 13, 13]
      : [13, 13, 13, 13];
  const bs: AuthoritativeBoardState = {
    roomId,
    gameType: gt,
    phase: 'playing',
    turnSeat: 0,
    actionSeq: 1,
    moveCount: 0,
    multiplier: 1,
    handsCount: hands,
    lastCombo: null,
    winnerSeat: null,
    discardsHistory: [],
    updatedAt: nowMs(),
  };
  if (gt === 'mahjong') {
    bs.seatKongScores = [0, 0, 0, 0];
    bs.extraState = {
      mahjongDiscards: [],
      mahjongMelds: [[], [], [], []],
      kongHistory: [],
      wallRemaining: 83,
    };
  } else if (gt === 'yansan') {
    bs.extraState = {
      playedCardsHistory: [],
      seatPlayedCards: [[], [], [], []],
      playHistory: [],
      hasPassedSeats: [false, false, false, false],
    };
  } else {
    bs.shisanshuiSubmissions = {};
    bs.extraState = {};
  }
  return bs;
}

export function sanitizeDealForSeat(deal: RoomDeal | null | undefined, recipientSeat: number): Record<string, unknown> | null {
  if (!deal) return null;
  const res: Record<string, unknown> = {
    gameType: deal.gameType,
    dealId: deal.dealId,
    createdAt: deal.createdAt,
  };
  if (deal.sceneMode) res.sceneMode = deal.sceneMode;
  if (deal.deckCount && deal.deckCount > 0) res.deckCount = deal.deckCount;
  if (deal.starterSeat !== undefined && deal.starterSeat >= 0) res.starterSeat = deal.starterSeat;

  if (deal.gameType === 'mahjong') {
    res.dealerSeat = deal.dealerSeat ?? 0;
    if (deal.dice) res.dice = deal.dice;
    const seatTiles: Record<number, MahjongTile[]> = {};
    if (deal.mahjongSeatCards) {
      for (const [sKey, hand] of Object.entries(deal.mahjongSeatCards)) {
        const s = Number(sKey);
        if (s === recipientSeat) {
          seatTiles[s] = cloneJson(hand);
        } else {
          seatTiles[s] = hand.map((_, idx) => ({
            id: `hidden-${s}-${idx}`,
            type: 'wan',
            value: 1,
            text: '一万',
            color: '#DC2626',
            hidden: true,
          }));
        }
      }
    }
    res.seatCards = seatTiles;
    const wall = deal.remainingWall || [];
    res.remainingWall = wall.map((_, idx) => ({
      id: `hidden-wall-${idx}`,
      type: 'wan',
      value: 1,
      text: '一万',
      color: '#DC2626',
      hidden: true,
    }));
    res.wallCount = wall.length;
    return res;
  }

  const seatCards: Record<number, Card[]> = {};
  if (deal.seatCards) {
    for (const [sKey, hand] of Object.entries(deal.seatCards)) {
      const s = Number(sKey);
      if (s === recipientSeat) {
        seatCards[s] = cloneJson(hand);
      } else {
        seatCards[s] = hand.map((_, idx) => ({
          id: `hidden-${s}-${idx}`,
          rank: 0,
          suitVal: 0,
          label: '?',
          suit: '?',
          isRed: false,
          hidden: true,
        }));
      }
    }
  }
  res.seatCards = seatCards;
  return res;
}

export function sanitizeBoardStateForSeat(
  bs: AuthoritativeBoardState | null | undefined,
  gameType: string,
  recipientSeat: number,
): AuthoritativeBoardState | null {
  if (!bs || bs.phase === 'ended') return bs ?? null;

  if (gameType === 'shisanshui' && bs.shisanshuiSubmissions && Object.keys(bs.shisanshuiSubmissions).length > 0) {
    const clone = { ...bs };
    const masked: Record<string, ShisanshuiSubmission> = {};
    for (const [k, sub] of Object.entries(bs.shisanshuiSubmissions)) {
      if (sub.seat === recipientSeat) {
        masked[k] = sub;
      } else {
        masked[k] = {
          seat: sub.seat,
          isSpecial: sub.isSpecial,
          autoSubmitted: sub.autoSubmitted,
          submittedAt: sub.submittedAt,
          hidden: true,
        };
      }
    }
    clone.shisanshuiSubmissions = masked;
    return clone;
  }

  if (gameType === 'mahjong' && bs.extraState) {
    const ex = bs.extraState;
    const needMaskDrawn =
      ex.lastDrawnTile != null && (ex.lastDrawnSeat == null || ex.lastDrawnSeat !== recipientSeat);
    const needMaskMelds = (ex.mahjongMelds || []).some(
      (melds, s) => s !== recipientSeat && melds.some((m) => m.gangType === 'an'),
    );
    const needMaskHistory = (ex.kongHistory || []).some(
      (rec) => rec.gangType === 'an' && rec.seat !== recipientSeat,
    );
    if (!needMaskDrawn && !needMaskMelds && !needMaskHistory) return bs;

    const clone: AuthoritativeBoardState = { ...bs, extraState: { ...ex } };
    if (needMaskDrawn && ex.lastDrawnTile) {
      clone.extraState!.lastDrawnTile = maskHiddenMahjongTile(ex.lastDrawnTile);
    }
    if (needMaskMelds && ex.mahjongMelds) {
      clone.extraState!.mahjongMelds = ex.mahjongMelds.map((melds, s) =>
        melds.map((m) => {
          if (s !== recipientSeat && m.gangType === 'an') {
            const maskedTile = { ...maskHiddenMahjongTile(m.tile)!, gangType: 'an' };
            const cnt = m.tiles?.length || 4;
            const maskedTiles: MahjongTile[] = [];
            for (let j = 0; j < cnt; j++) {
              const src = m.tiles?.[j] ?? m.tile;
              maskedTiles.push({ ...maskHiddenMahjongTile(src)!, gangType: 'an' });
            }
            return {
              type: m.type,
              tile: maskedTile,
              tiles: maskedTiles,
              seat: m.seat,
              gangType: 'an',
            };
          }
          return m;
        }),
      );
    }
    if (needMaskHistory && ex.kongHistory) {
      clone.extraState!.kongHistory = ex.kongHistory.map((rec) => {
        if (rec.gangType === 'an' && rec.seat !== recipientSeat) {
          return {
            ...rec,
            tile: { ...maskHiddenMahjongTile(rec.tile)!, gangType: 'an' },
          };
        }
        return rec;
      });
    }
    return clone;
  }

  return bs;
}

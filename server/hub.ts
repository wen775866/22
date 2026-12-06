import type { WebSocket } from 'ws';
import {
  type BookingHubBridge,
  type BookingManager,
  type BookingSettledNotification,
  type BookingWSConn,
  handleBookingWsMessage,
} from './booking.ts';
import { createMahjongDeal, handleMahjongGameMove, tickMahjongAutoTurn, tickMahjongClaimWindow } from './mahjong.ts';
import {
  boundedIntAmount,
  cryptoHex,
  cryptoIntn,
  isPhoneInList,
  maskPhoneDisplay,
  normalizePhone,
  safeTokenEqual,
  stripControlChars,
} from './security.ts';
import { createShisanshuiDeal, handleShisanshuiGameMove, tickShisanshuiRoom } from './shisanshui.ts';
import {
  type StorageManager,
  appendAdminLog,
  recordServerPointsTx,
} from './storage.ts';
import {
  type ActiveChallengeRecord,
  type AuthoritativeBoardState,
  type ClientPresenceInfo,
  type DatabaseSchema,
  type GameStat,
  MIN_CONTINUE_COINS,
  type MatchRecord,
  type RealPresenceCounts,
  type RoomChatMessage,
  type RoomDeal,
  type RoomState,
  type ScenePlayer,
  type SceneWaitingPlayerSummary,
  type SceneWaitingRoom,
  type SceneWaitingStat,
  type TeahousePlayerItem,
  type UserProfile,
  computeLevelFromRating,
  createDefaultBoardState,
  defaultStatsMap,
  filterHumanPlayers,
  getSceneRequiredCoins,
  isBotLikePlayer,
  nowMs,
  randomHex,
  sanitizeBoardStateForSeat,
  sanitizeDealForSeat,
  shanghaiHHMM,
} from './types.ts';
import { type EngineHubBridge, createYansanDeal, handleYansanGameMove, tickYansanAutoTurn } from './yansan.ts';

export const SETTLEMENT_TIMEOUT_MS = 60_000;
export const WAITING_ROOM_TIMEOUT_MS = 20 * 60 * 1000;
export const WAITING_GHOST_GRACE_MS = 30 * 1000;
export const WS_PING_INTERVAL_MS = 15_000;
export const WS_HEARTBEAT_TIMEOUT_MS = 45_000;

export class WSConn implements BookingWSConn {
  readonly ws: WebSocket;
  readonly id: string;
  authenticatedUserID = '';
  userID = '';
  sceneRoomID = '';
  scenePlayerID = '';
  lastHeartbeat: number = nowMs();
  remoteIP: string;
  closed = false;

  private chatTimestamps: number[] = [];
  private msgTimestamps: number[] = [];

  constructor(ws: WebSocket, id: string, remoteIP = 'unknown') {
    this.ws = ws;
    this.id = id;
    this.remoteIP = remoteIP;
  }

  allowWSMessage(): boolean {
    if (this.closed) return false;
    const now = nowMs();
    const cutoff = now - 10_000;
    this.msgTimestamps = this.msgTimestamps.filter((ts) => ts >= cutoff);
    if (this.msgTimestamps.length >= 150) {
      return false;
    }
    this.msgTimestamps.push(now);
    return true;
  }

  allowChat(): boolean {
    const now = nowMs();
    const cutoff = now - 10_000;
    this.chatTimestamps = this.chatTimestamps.filter((ts) => ts > cutoff);
    if (this.chatTimestamps.length >= 15) {
      return false;
    }
    this.chatTimestamps.push(now);
    return true;
  }

  writeJSON(v: unknown): void {
    if (this.closed || this.ws.readyState !== 1) return;
    try {
      this.ws.send(JSON.stringify(v));
    } catch {
      this.close();
    }
  }

  writeText(raw: string): void {
    if (this.closed || this.ws.readyState !== 1) return;
    try {
      this.ws.send(raw);
    } catch {
      this.close();
    }
  }

  sendPing(): void {
    if (this.closed || this.ws.readyState !== 1) return;
    try {
      this.ws.ping(Buffer.from('hb'));
    } catch {
      this.close();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.ws.readyState === 1 || this.ws.readyState === 0) {
        this.ws.close();
      }
    } catch {
      try {
        this.ws.terminate();
      } catch {
        // ignore
      }
    }
  }
}

export function isDefaultSeedRoomID(id: string): boolean {
  return id === 'RM-202' || id === 'RM-204' || id === 'RM-205';
}

function isEightPlayerShisanshui(gameType: string, sceneMode: string, maxP = 0): boolean {
  if (gameType !== 'shisanshui') return false;
  return maxP === 8 || sceneMode.includes('eight');
}

function resolveSceneMaxPlayers(gameType: string, sceneMode: string, maxP = 0): number {
  if (isEightPlayerShisanshui(gameType, sceneMode, maxP)) {
    return 8;
  }
  return 4;
}

function sanitizeWsText(v: unknown, maxRunes: number): string {
  if (typeof v !== 'string') return '';
  let out = '';
  for (const ch of v) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code < 32 && ch !== '\n' && ch !== '\t') || code === 127) {
      continue;
    }
    out += ch;
  }
  const trimmed = out.trim();
  if (maxRunes <= 0) return trimmed;
  const runes = Array.from(trimmed);
  return runes.length <= maxRunes ? trimmed : runes.slice(0, maxRunes).join('');
}

function sanitizeVoiceURL(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 300) return null;
  if (trimmed.startsWith('/api/voice/')) return trimmed;
  if ((trimmed.startsWith('http://') || trimmed.startsWith('https://')) && trimmed.includes('/api/voice/')) {
    return trimmed;
  }
  return null;
}

function jsonString(m: Record<string, unknown> | undefined | null, key: string): string {
  if (!m) return '';
  const v = m[key];
  return typeof v === 'string' ? v : '';
}

function jsonInt(m: Record<string, unknown> | undefined | null, key: string, def = 0): number {
  if (!m) return def;
  const v = m[key];
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  return def;
}

function jsonBool(m: Record<string, unknown> | undefined | null, key: string, def = false): boolean {
  if (!m) return def;
  const v = m[key];
  return typeof v === 'boolean' ? v : def;
}

function truncateRunes(s: string, max: number): string {
  const arr = Array.from(s);
  return arr.length <= max ? s : arr.slice(0, max).join('');
}

function isProfileSessionValidLocked(prof: UserProfile | undefined | null, db: DatabaseSchema | null | undefined): boolean {
  if (!prof || prof.isBanned || !prof.sessionToken) return false;
  if (prof.sessionExpiresAt && prof.sessionExpiresAt > 0 && nowMs() > prof.sessionExpiresAt) {
    return false;
  }
  if (db && prof.phone && isPhoneInList(prof.phone, db.revokedPhones || [])) {
    return false;
  }
  return true;
}

function effectiveWaitingSince(waitingSince?: number, createdAt?: number): number {
  return waitingSince && waitingSince > 0 ? waitingSince : createdAt || 0;
}

function countOnlineTeahouse(players: TeahousePlayerItem[]): number {
  let n = 0;
  for (const p of players) {
    if (p.isOnline) n++;
  }
  return n;
}

function buildSceneWaitingSummaries(players: ScenePlayer[], limit: number): SceneWaitingPlayerSummary[] {
  const out: SceneWaitingPlayerSummary[] = [];
  const seen = new Set<string>();
  for (const p of players) {
    if (isBotLikePlayer(p)) continue;
    const key = p.originalId || p.id || p.name;
    if (key) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push({
      id: p.id,
      name: p.name || '牌友',
      avatar: p.avatar || '👑',
      coins: p.coins,
    });
    if (limit > 0 && out.length >= limit) break;
  }
  return out;
}

function buildSanitizedRoomMap(r: RoomState | undefined | null, seat: number): Record<string, unknown> | null {
  if (!r) return null;
  return {
    id: r.id,
    title: r.title,
    gameType: r.gameType,
    sceneMode: r.sceneMode ?? '',
    maxPlayers: r.maxPlayers ?? 4,
    status: r.status,
    hasPasscode: Boolean(r.hasPasscode),
    players: r.players,
    spectators: r.spectators,
    turnSeat: r.turnSeat,
    moveCount: r.moveCount,
    roundIndex: r.roundIndex ?? 0,
    modeLabel: r.modeLabel,
    chat: r.chat,
    boardState: sanitizeBoardStateForSeat(r.boardState, r.gameType, seat),
  };
}

export class Hub implements EngineHubBridge, BookingHubBridge {
  readonly storage: StorageManager;
  readonly booking: BookingManager;
  readonly bootTime: number = Date.now();

  clients = new Map<string, WSConn>();
  presence = new Map<string, ClientPresenceInfo>();
  rooms = new Map<string, RoomState>();
  sceneRooms = new Map<string, SceneWaitingRoom>();
  challenges: ActiveChallengeRecord[] = [];

  private tickInterval: NodeJS.Timeout | null = null;
  private pingInterval: NodeJS.Timeout | null = null;
  private bookingBootTimer: NodeJS.Timeout | null = null;
  private bookingInterval: NodeJS.Timeout | null = null;
  private cleanupInterval: NodeJS.Timeout | null = null;
  private snapshotTimer: NodeJS.Timeout | null = null;
  private teahouseTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(storage: StorageManager, booking: BookingManager) {
    this.storage = storage;
    this.booking = booking;
    this.seedDefaultRooms();
    this.restoreActiveRoomsFromSnapshot();
  }

  private seedDefaultRooms(): void {
    const now = nowMs();
    this.rooms.set('RM-202', {
      id: 'RM-202',
      title: '风雷堂 · 经典烟三四人赛',
      gameType: 'yansan',
      status: 'playing',
      players: [
        { id: 'P-4', name: '快枪手张三', avatar: '🃏', coins: 2000, rating: 2010, seat: 0 },
        { id: 'P-5', name: '关门客李四', avatar: '🃏', coins: 2000, rating: 1940, seat: 1 },
        { id: 'P-6', name: '岭南少侠', avatar: '🃏', coins: 2000, rating: 1870, seat: 2 },
      ],
      spectators: 9,
      turnSeat: 0,
      moveCount: 6,
      modeLabel: '方块四首出 · 四人争锋',
      chat: [{ id: 'c2', sender: '快枪手张三', text: '方块四首出直接开顺子！', timestamp: '10:04' }],
      boardState: createDefaultBoardState('RM-202', 'yansan'),
      createdAt: now,
    });
    this.rooms.set('RM-204', {
      id: 'RM-204',
      title: '水镜阁 · 经典十三水',
      gameType: 'shisanshui',
      status: 'playing',
      players: [
        { id: 'P-11', name: '罗宋巧手', avatar: '🂡', coins: 2000, rating: 2060, seat: 0 },
        { id: 'P-12', name: '倒水掌门', avatar: '🂡', coins: 2000, rating: 1850, seat: 1 },
        { id: 'P-13', name: '十三飞龙', avatar: '🂡', coins: 2000, rating: 2200, seat: 2 },
        { id: 'P-14', name: '七星居士', avatar: '🂡', coins: 2000, rating: 1970, seat: 3 },
      ],
      spectators: 18,
      turnSeat: 0,
      moveCount: 1,
      modeLabel: '头中尾三道 · 智能理牌',
      chat: [{ id: 'c4', sender: '十三飞龙', text: '尾道葫芦中道同花，防倒水稳如磐石。', timestamp: '10:06' }],
      boardState: createDefaultBoardState('RM-204', 'shisanshui'),
      createdAt: now,
    });
    this.rooms.set('RM-205', {
      id: 'RM-205',
      title: '雀神楼 · 经典国标麻将',
      gameType: 'mahjong',
      status: 'playing',
      players: [
        { id: 'P-15', name: '天和雀圣', avatar: '🀄', coins: 2000, rating: 2240, seat: 0 },
        { id: 'P-16', name: '清一色老叟', avatar: '🀄', coins: 2000, rating: 2110, seat: 1 },
        { id: 'P-17', name: '大三元道长', avatar: '🀄', coins: 2000, rating: 2180, seat: 2 },
        { id: 'P-18', name: '十三幺隐士', avatar: '🀄', coins: 2000, rating: 2290, seat: 3 },
      ],
      spectators: 31,
      turnSeat: 0,
      moveCount: 12,
      modeLabel: '万条筒字 · 碰杠听胡',
      chat: [{ id: 'c5', sender: '天和雀圣', text: '自摸万字清一色，听牌在手！', timestamp: '10:07' }],
      boardState: createDefaultBoardState('RM-205', 'mahjong'),
      createdAt: now,
    });
  }

  private restoreActiveRoomsFromSnapshot(): void {
    const snap = this.storage.loadActiveRoomsSnapshot();
    const now = nowMs();
    let restored = 0;
    for (const [id, r] of Object.entries(snap)) {
      if (!r || isDefaultSeedRoomID(id)) continue;
      for (const pl of r.players || []) {
        if (pl) {
          pl.socketId = '';
          if (r.status === 'playing' || r.status === 'starting') {
            pl.isDisconnected = true;
            pl.disconnectedAt = now;
          }
        }
      }
      this.rooms.set(id, r);
      if (id.startsWith('SCENE-') || r.sceneMode) {
        this.sceneRooms.set(id, {
          id: r.id,
          gameType: r.gameType,
          sceneMode: r.sceneMode || 'standard',
          sceneName: r.title || '经典场',
          maxPlayers: resolveSceneMaxPlayers(r.gameType, r.sceneMode || 'standard', r.maxPlayers || 4),
          players: r.players || [],
          status: r.status === 'starting' ? 'playing' : r.status,
          createdAt: r.createdAt || now,
          waitingSince: r.waitingSince,
          lastTurnTs: r.lastTurnTs,
          roundIndex: r.roundIndex,
          settlementExpiresAt: r.settlementExpiresAt,
          lastWinnerSeat: r.lastWinnerSeat,
          deal: r.deal,
        });
      }
      restored++;
    }
    if (restored > 0) {
      console.log(`[Snapshot] Restored ${restored} active rooms from crash-recovery snapshot`);
    }
  }

  startBackgroundLoops(): void {
    this.tickInterval = setInterval(() => this.tickRooms(), 350);
    this.pingInterval = setInterval(() => this.sweepStaleSockets(), WS_PING_INTERVAL_MS);
    this.bookingBootTimer = setTimeout(() => {
      if (this.stopped) return;
      const list = this.booking.run0600Sweep('', '');
      if (list.length > 0) this.emitBookingNotifications(list);
      this.bookingInterval = setInterval(() => {
        if (this.stopped) return;
        const nextList = this.booking.run0600Sweep('', '');
        if (nextList.length > 0) this.emitBookingNotifications(nextList);
      }, 30_000);
    }, 5_000);
    this.cleanupInterval = setInterval(() => this.cleanupEmptyRooms(), 10 * 60_000);
  }

  stop(): void {
    this.stopped = true;
    if (this.tickInterval) clearInterval(this.tickInterval);
    if (this.pingInterval) clearInterval(this.pingInterval);
    if (this.bookingBootTimer) clearTimeout(this.bookingBootTimer);
    if (this.bookingInterval) clearInterval(this.bookingInterval);
    if (this.cleanupInterval) clearInterval(this.cleanupInterval);
    if (this.snapshotTimer) {
      clearTimeout(this.snapshotTimer);
      this.snapshotTimer = null;
    }
    if (this.teahouseTimer) {
      clearTimeout(this.teahouseTimer);
      this.teahouseTimer = null;
    }
    try {
      this.storage.saveActiveRoomsSnapshot(this.rooms);
    } catch {
      // ignore
    }
  }

  // ---- Bridge Methods (EngineHubBridge + BookingHubBridge) ----

  sendToConn = (conn: unknown, payload: Record<string, unknown>): void => {
    const c = conn as WSConn | null | undefined;
    if (!c || !payload) return;
    c.writeJSON(payload);
  };

  broadcastJSON = (payload: Record<string, unknown>): void => {
    if (!payload) return;
    const raw = JSON.stringify(payload);
    for (const c of this.clients.values()) {
      c.writeText(raw);
    }
  };

  sendSanitizedToRoom = (
    room: RoomState,
    buildPayload: (seat: number, player: ScenePlayer) => Record<string, unknown> | null,
  ): void => {
    if (!room || !buildPayload) return;
    const combined: ScenePlayer[] = [...(room.players || [])];
    const sr = this.sceneRooms.get(room.id);
    if (sr && sr.players) {
      combined.push(...sr.players);
    }

    const connsByID = new Map<string, WSConn>();
    const connsByPlayer = new Map<string, WSConn>();
    const roomConns: WSConn[] = [];
    for (const c of this.clients.values()) {
      if (c.closed) continue;
      connsByID.set(c.id, c);
      if (c.scenePlayerID) connsByPlayer.set(c.scenePlayerID, c);
      if (c.sceneRoomID === room.id) roomConns.push(c);
    }

    const messages: Array<{ conn: WSConn; payload: Record<string, unknown> | null }> = [];
    const sent = new Set<WSConn>();

    for (const pl of combined) {
      if (isBotLikePlayer(pl)) continue;
      let target: WSConn | undefined;
      if (pl.socketId) {
        const c = connsByID.get(pl.socketId);
        if (c && !c.closed) target = c;
      }
      if (!target && pl.id) {
        const c = connsByPlayer.get(pl.id);
        if (c && !c.closed) target = c;
      }
      if (target && !sent.has(target)) {
        sent.add(target);
        messages.push({ conn: target, payload: buildPayload(pl.seat, pl) });
      }
    }

    for (const c of roomConns) {
      if (sent.has(c)) continue;
      sent.add(c);
      let seat = -1;
      let matched: ScenePlayer = {
        id: c.scenePlayerID || '',
        name: '牌友',
        avatar: '👑',
        coins: 0,
        rating: 1800,
        seat: -1,
      };
      for (const pl of combined) {
        if (pl.id === c.scenePlayerID) {
          seat = pl.seat;
          matched = pl;
          break;
        }
      }
      messages.push({ conn: c, payload: buildPayload(seat, matched) });
    }

    for (const m of messages) {
      if (m.payload) m.conn.writeJSON(m.payload);
    }
  };

  settleRoomCoins = (room: RoomState, deltas: number[], gameType: string, ratingDeltas: number[]): void => {
    if (!room) return;
    const dealID = room.deal?.dealId || '';
    const rIdx = room.roundIndex && room.roundIndex > 0 ? room.roundIndex : 1;
    const roundKey = `${gameType}_${room.id}_r${rIdx}_${dealID}`;
    if (room.coinsSettledKey === roundKey) return;
    room.coinsSettledKey = roundKey;

    interface CoinUpdateMsg {
      userId: string;
      coins: number;
      delta: number;
      rating: number;
      level: number;
      stats: Record<string, GameStat>;
    }
    const updates: CoinUpdateMsg[] = [];

    let gLabel = '经典烟三';
    if (gameType === 'mahjong') gLabel = '经典国标麻将';
    else if (gameType === 'shisanshui') gLabel = '水镜十三水';

    this.storage.WithDBWrite((db) => {
      let dirty = false;
      const existingRecIDs = new Set<string>();
      for (const rec of db.records) {
        if (rec?.id) existingRecIDs.add(rec.id);
      }
      const newRecords: MatchRecord[] = [];
      const now = nowMs();
      const d = new Date(now + 8 * 3600 * 1000);
      const tsDisplay = `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;

      for (const pl of room.players || []) {
        if (pl.seat < 0 || pl.seat >= deltas.length || isBotLikePlayer(pl)) continue;
        const delta = deltas[pl.seat] ?? 0;
        let prof = db.profiles[pl.id];
        if (!prof && pl.originalId) prof = db.profiles[pl.originalId];
        if (!prof) continue;

        prof.coins += delta;
        if (prof.coins < 0) prof.coins = 0;

        let rDelta = 0;
        if (pl.seat < ratingDeltas.length) {
          rDelta = ratingDeltas[pl.seat] ?? 0;
          prof.rating += rDelta;
          if (prof.rating < 1000) prof.rating = 1000;
          prof.level = computeLevelFromRating(prof.rating);
        }

        if (!prof.stats) prof.stats = defaultStatsMap();
        if (gameType) {
          const st = prof.stats[gameType] || { played: 0, won: 0, highestScore: 0 };
          st.played += 1;
          if (delta > 0) {
            st.won += 1;
            if (delta > st.highestScore) st.highestScore = delta;
          }
          prof.stats[gameType] = st;
        }
        prof.updatedAt = now;

        if (delta !== 0) {
          const txType = delta < 0 ? 'game_loss' : 'game_win';
          const sign = delta >= 0 ? '+' : '';
          recordServerPointsTx(db, prof.id, txType, `${gLabel} · 牌桌结算 (${sign}${delta})`, delta, prof.coins);
        }

        const recID = `${roundKey}_${prof.id}`;
        if (!existingRecIDs.has(recID) && gameType) {
          existingRecIDs.add(recID);
          const recRes = delta > 0 ? 'win' : delta < 0 ? 'lose' : 'draw';
          const sign = delta >= 0 ? '+' : '';
          newRecords.push({
            id: recID,
            playerId: prof.id,
            gameType,
            gameName: gLabel,
            result: recRes,
            coinsDelta: delta,
            ratingDelta: rDelta,
            details: `${gLabel} 牌桌结算 (${sign}${delta})`,
            timestamp: tsDisplay,
            updatedAt: now,
          });
        }

        updates.push({
          userId: prof.id,
          coins: prof.coins,
          delta,
          rating: prof.rating,
          level: prof.level,
          stats: { ...prof.stats },
        });
        dirty = true;
      }

      if (newRecords.length > 0) {
        const merged = [...newRecords, ...db.records];
        if (merged.length > 100) merged.length = 100;
        db.records = merged;
      }
      return dirty;
    });

    for (const u of updates) {
      this.broadcastJSON({
        type: 'user_coins_updated',
        userId: u.userId,
        coins: u.coins,
        delta: u.delta,
        rating: u.rating,
        level: u.level,
        stats: u.stats,
        source: 'match_settlement',
        gameType,
        roomId: room.id,
        roundKey,
      });
    }
  };

  resetSceneRoomReady = (roomId: string): void => {
    if (!roomId) return;
    const authRoom = this.rooms.get(roomId);
    const sr = this.sceneRooms.get(roomId);

    let expiresAt = nowMs() + SETTLEMENT_TIMEOUT_MS;
    if (authRoom && authRoom.settlementExpiresAt && authRoom.settlementExpiresAt > 0) {
      expiresAt = authRoom.settlementExpiresAt;
    } else if (sr && sr.settlementExpiresAt && sr.settlementExpiresAt > 0) {
      expiresAt = sr.settlementExpiresAt;
    }

    if (authRoom) {
      authRoom.settlementExpiresAt = expiresAt;
      for (const pl of authRoom.players) {
        pl.isReady = isBotLikePlayer(pl);
      }
    }
    if (sr) {
      sr.status = 'finished';
      sr.settlementExpiresAt = expiresAt;
      for (const pl of sr.players) {
        pl.isReady = isBotLikePlayer(pl);
      }
      this.sendSanitizedToRoom(
        {
          id: sr.id,
          title: sr.sceneName,
          gameType: sr.gameType,
          status: sr.status,
          players: sr.players,
          spectators: 0,
          turnSeat: 0,
          moveCount: 0,
          modeLabel: '',
          chat: [],
        },
        () => ({
          type: 'scene_room_update',
          roomId: sr.id,
          gameType: sr.gameType,
          sceneMode: sr.sceneMode,
          players: sr.players,
          maxPlayers: sr.maxPlayers,
          status: sr.status,
          settlementExpiresAt: expiresAt,
          serverTs: nowMs(),
        }),
      );
    }
    this.scheduleSnapshot();
    this.broadcastPresenceAndPlayers();
  };

  setRoomLastWinnerSeat = (roomId: string, seat: number | null): void => {
    if (!roomId) return;
    const copyVal = seat === null || seat === undefined ? null : seat;
    const sr = this.sceneRooms.get(roomId);
    if (sr) sr.lastWinnerSeat = copyVal;
    const ar = this.rooms.get(roomId);
    if (ar) ar.lastWinnerSeat = copyVal;
  };

  scheduleSnapshot = (): void => {
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      if (this.stopped) return;
      try {
        this.storage.saveActiveRoomsSnapshot(this.rooms);
      } catch {
        // ignore
      }
    }, 1500);
  };

  emitBookingNotifications = (notifs: BookingSettledNotification[]): void => {
    if (!notifs || notifs.length === 0) return;
    for (const item of notifs) {
      const payload: Record<string, unknown> = {
        type: 'user_coins_updated',
        userId: item.userId,
        coins: item.coins,
        delta: item.delta,
        rating: item.rating,
        level: item.level,
        source: 'booking_0600_settlement',
        sceneMode: item.record.sceneMode,
        carriageNumber: item.record.carriageNumber,
        settledTablesCount: item.record.settledTablesCount,
      };
      if (item.stats && Object.keys(item.stats).length > 0) {
        payload.stats = item.stats;
      }
      this.broadcastJSON(payload);
      this.broadcastJSON({
        type: 'booking_0600_settled',
        userId: item.userId,
        sceneMode: item.record.sceneMode,
        record: item.record,
        coins: item.coins,
        delta: item.delta,
      });
    }
  };

  broadcastTeahousePlayers = (): void => {
    if (this.teahouseTimer) return;
    this.teahouseTimer = setTimeout(() => {
      this.teahouseTimer = null;
      if (this.stopped) return;
      let players: TeahousePlayerItem[] = [];
      this.storage.WithDBRead((db) => {
        players = this.getAllPlayers(db.profiles, db.bookingAuthorizedPhones || []);
      });
      this.broadcastJSON({
        type: 'teahouse_players_update',
        count: players.length,
        onlineCount: countOnlineTeahouse(players),
        players,
      });
    }, 500);
  };

  broadcastPresenceAndPlayers = (): void => {
    this.broadcastJSON({
      type: 'presence_counts',
      counts: this.getRealGamePresence(),
    });
    this.broadcastTeahousePlayers();
  };

  // ---- Socket Helpers & Client Lifecycle ----

  isSocketOpen(sid: string): boolean {
    if (!sid) return false;
    const c = this.clients.get(sid);
    return Boolean(c && !c.closed);
  }

  canActOnSeat(client: WSConn | null | undefined, pl: ScenePlayer): boolean {
    if (!client) return false;
    if (!pl.socketId || pl.socketId === client.id) return true;
    if (!this.isSocketOpen(pl.socketId)) return true;
    if (
      client.authenticatedUserID &&
      (pl.id === client.authenticatedUserID ||
        pl.userId === client.authenticatedUserID ||
        pl.originalId === client.authenticatedUserID)
    ) {
      return true;
    }
    return false;
  }

  registerClient(c: WSConn): void {
    this.clients.set(c.id, c);
    this.presence.set(c.id, {
      socketId: c.id,
      gameType: 'lobby',
      lastSeen: nowMs(),
    });

    const safeRooms = this.buildSanitizedRoomsList();
    const counts = this.getRealGamePresence();
    let teahousePlayers: TeahousePlayerItem[] = [];
    this.storage.WithDBRead((db) => {
      teahousePlayers = this.getAllPlayers(db.profiles, db.bookingAuthorizedPhones || []);
    });

    c.writeJSON({
      type: 'lobby_snapshot',
      rooms: safeRooms,
      onlineCount: this.clients.size,
      counts,
      players: teahousePlayers,
      serverTs: nowMs(),
    });
    this.broadcastPresenceAndPlayers();
  }

  unregisterClient(c: WSConn): void {
    if (!c) return;
    this.clients.delete(c.id);
    this.presence.delete(c.id);
    c.close();

    const roomsListChanged = this.handleClientDisconnect(c);
    if (roomsListChanged) {
      this.broadcastJSON({
        type: 'room_updated',
        rooms: this.buildSanitizedRoomsList(),
      });
    }
    this.broadcastPresenceAndPlayers();
  }

  disconnectUser(userID: string): void {
    this.disconnectUserWithReason(userID, '您的账号状态已变更或权限已被收回，连接已断开', 'status_changed');
  }

  revokeLoginSessions(userID: string): void {
    this.disconnectUserWithReason(userID, '您的账号已在另一台设备登录，当前会话已失效', 'logged_in_elsewhere');
  }

  private disconnectUserWithReason(userID: string, reasonMsg: string, reasonCode: string): void {
    const uid = userID.trim();
    if (!uid) return;
    const targets: WSConn[] = [];
    const seen = new Set<string>();
    for (const c of this.clients.values()) {
      if (c.authenticatedUserID === uid || c.userID === uid || c.scenePlayerID === uid) {
        targets.push(c);
        seen.add(c.id);
      }
    }
    for (const [sid, pr] of this.presence.entries()) {
      if (pr?.playerId === uid && !seen.has(sid)) {
        const c = this.clients.get(sid);
        if (c) {
          targets.push(c);
          seen.add(sid);
        }
      }
    }

    for (const c of targets) {
      c.writeJSON({
        type: 'session_revoked',
        sessionExpired: true,
        reason: reasonCode,
        error: reasonMsg,
      });
      this.clients.delete(c.id);
      this.presence.delete(c.id);

      const roomsListChanged = this.handleClientDisconnect(c);
      if (roomsListChanged) {
        this.broadcastJSON({
          type: 'room_updated',
          rooms: this.buildSanitizedRoomsList(),
        });
      }
      this.broadcastPresenceAndPlayers();
      setTimeout(() => c.close(), 80);
    }
  }

  private handleClientDisconnect(c: WSConn): boolean {
    let roomsListChanged = false;
    const sRoomID = c.sceneRoomID;
    const pID = c.scenePlayerID;
    const now = nowMs();

    let hasActiveOtherSocket = false;
    if (pID) {
      for (const other of this.clients.values()) {
        if (other && other.id !== c.id && other.scenePlayerID === pID) {
          hasActiveOtherSocket = true;
          break;
        }
      }
      if (!hasActiveOtherSocket) {
        for (const pr of this.presence.values()) {
          if (pr && pr.socketId !== c.id && pr.playerId === pID) {
            hasActiveOtherSocket = true;
            break;
          }
        }
      }
    }

    const room = sRoomID ? this.sceneRooms.get(sRoomID) : undefined;
    const authRoom = sRoomID ? this.rooms.get(sRoomID) : undefined;

    if (sRoomID && (room || authRoom)) {
      const gType = room?.gameType || authRoom?.gameType || '';
      const sMode = room?.sceneMode || authRoom?.sceneMode || '';
      const status = room?.status || authRoom?.status || '';
      const isSSSRes =
        gType === 'shisanshui' &&
        (sMode === 'reservation' || sMode === 'four-booking' || sMode === 'eight-booking');

      if (status === 'finished' && !isSSSRes) {
        let matchedFinishedID = '';
        if (room) {
          for (const pl of room.players) {
            if (pl.socketId === c.id || (!pl.socketId && pID && (pl.id === pID || pl.originalId === pID))) {
              pl.isDisconnected = true;
              pl.disconnectedAt = now;
              pl.socketId = '';
              matchedFinishedID = pl.id;
            }
          }
        }
        if (authRoom) {
          for (const apl of authRoom.players) {
            if (
              apl.socketId === c.id ||
              (!apl.socketId &&
                ((matchedFinishedID && apl.id === matchedFinishedID) ||
                  (pID && (apl.id === pID || apl.originalId === pID))))
            ) {
              apl.isDisconnected = true;
              apl.disconnectedAt = now;
              apl.socketId = '';
            }
          }
        }
      } else if ((status === 'starting' || status === 'playing') && !isSSSRes) {
        let matchedPl: ScenePlayer | null = null;
        if (room) {
          for (const pl of room.players) {
            if (pl.socketId === c.id || (!pl.socketId && pID && pl.id === pID)) {
              pl.isDisconnected = true;
              pl.disconnectedAt = now;
              pl.isAutoManaged = true;
              pl.socketId = '';
              matchedPl = pl;
              break;
            }
          }
        }
        if (authRoom) {
          for (const apl of authRoom.players) {
            if (
              apl.socketId === c.id ||
              (!apl.socketId && ((pID && apl.id === pID) || (matchedPl && apl.id === matchedPl.id)))
            ) {
              apl.isDisconnected = true;
              apl.disconnectedAt = now;
              apl.isAutoManaged = true;
              apl.socketId = '';
              if (!matchedPl) matchedPl = apl;
            }
          }
          if (matchedPl) {
            if (!authRoom.boardState) {
              authRoom.boardState = createDefaultBoardState(authRoom.id, authRoom.gameType);
            }
            if (!authRoom.boardState.autoManagedSeats) {
              authRoom.boardState.autoManagedSeats = {};
            }
            authRoom.boardState.autoManagedSeats[matchedPl.seat] = true;
            if (authRoom.turnSeat === matchedPl.seat) {
              authRoom.lastTurnTs = nowMs() - 2000;
            }
          }
        }
        if (matchedPl) {
          const plSeat = matchedPl.seat;
          const plName = matchedPl.name;
          const targetRef: RoomState =
            authRoom || {
              id: room!.id,
              title: room!.sceneName,
              gameType: room!.gameType,
              sceneMode: room!.sceneMode,
              maxPlayers: room!.maxPlayers,
              players: room!.players,
              status: room!.status,
              spectators: 0,
              turnSeat: 0,
              moveCount: 0,
              modeLabel: '',
              chat: [],
            };
          if (room) {
            this.sendSanitizedToRoom(targetRef, (rSeat) => {
              const m: Record<string, unknown> = {
                type: 'scene_room_update',
                roomId: room.id,
                gameType: room.gameType,
                sceneMode: room.sceneMode,
                players: room.players,
                maxPlayers: room.maxPlayers,
                status: room.status,
              };
              if (rSeat >= 0) m.assignedSeat = rSeat;
              return m;
            });
          }
          if (authRoom) {
            this.sendSanitizedToRoom(authRoom, (rSeat) => {
              const evt = {
                action: 'set_auto_host',
                seat: plSeat,
                absSeat: plSeat,
                isAutoManaged: true,
                isAutoHost: true,
                isDisconnected: true,
                playerName: plName,
              };
              return {
                type: 'game_event',
                roomId: authRoom.id,
                seat: plSeat,
                event: evt,
                payload: evt,
                boardState: sanitizeBoardStateForSeat(authRoom.boardState, authRoom.gameType, rSeat),
              };
            });
          }
        }
      } else {
        if (room) {
          const prevLen = room.players.length;
          room.players = room.players.filter((pl) => {
            if (pl.socketId) return pl.socketId !== c.id;
            return !pID || pl.id !== pID;
          });
          if (room.players.length !== prevLen) {
            if (room.players.length === 0) {
              this.sceneRooms.delete(sRoomID);
            } else {
              room.players.forEach((pl, i) => {
                pl.seat = i;
              });
              if (room.status !== 'playing' && room.status !== 'starting') {
                room.status = 'waiting';
                if (!room.waitingSince) room.waitingSince = now;
              }
              this.sendSanitizedToRoom(
                {
                  id: room.id,
                  title: room.sceneName,
                  gameType: room.gameType,
                  status: room.status,
                  players: room.players,
                  spectators: 0,
                  turnSeat: 0,
                  moveCount: 0,
                  modeLabel: '',
                  chat: [],
                },
                () => ({
                  type: 'scene_room_update',
                  roomId: room.id,
                  gameType: room.gameType,
                  sceneMode: room.sceneMode,
                  players: room.players,
                  maxPlayers: room.maxPlayers,
                  status: room.status,
                }),
              );
            }
            this.scheduleSnapshot();
          }
        }
        if (
          authRoom &&
          !isDefaultSeedRoomID(sRoomID) &&
          authRoom.status !== 'playing' &&
          authRoom.status !== 'starting' &&
          authRoom.status !== 'finished'
        ) {
          const prevLen = authRoom.players.length;
          authRoom.players = authRoom.players.filter((apl) => {
            if (apl.socketId) return apl.socketId !== c.id;
            return !pID || apl.id !== pID;
          });
          if (authRoom.players.length !== prevLen) {
            if (authRoom.players.length === 0) {
              this.rooms.delete(sRoomID);
            } else {
              authRoom.players.forEach((apl, i) => {
                apl.seat = i;
              });
              authRoom.status = 'waiting';
              if (!authRoom.waitingSince) authRoom.waitingSince = now;
            }
            roomsListChanged = true;
            this.scheduleSnapshot();
          }
        }
      }
    }

    if (pID && !hasActiveOtherSocket) {
      this.challenges = this.challenges.filter((ch) => {
        if (ch.senderId === pID && (!ch.acceptedBy || Object.keys(ch.acceptedBy).length === 0)) {
          this.broadcastJSON({
            type: 'challenge_status_update',
            challengeId: ch.id,
            status: 'removed',
            senderId: pID,
            senderName: ch.senderName,
            gameType: ch.gameType,
            sceneMode: ch.sceneMode,
          });
          return false;
        }
        return true;
      });
    }
    return roomsListChanged;
  }

  private sweepStaleSockets(): void {
    const now = nowMs();
    for (const c of this.clients.values()) {
      if (c.lastHeartbeat > 0 && now - c.lastHeartbeat > WS_HEARTBEAT_TIMEOUT_MS) {
        c.close();
      } else {
        c.sendPing();
      }
    }
  }

  private cleanupEmptyRooms(): void {
    const now = nowMs();
    for (const [id, r] of this.rooms.entries()) {
      if (isDefaultSeedRoomID(id)) continue;
      if (r.createdAt && now - r.createdAt > 3_600_000 && (r.spectators <= 1 || r.players.length === 0)) {
        this.rooms.delete(id);
      }
    }
    for (const [id, sr] of this.sceneRooms.entries()) {
      if (sr.createdAt > 0 && now - sr.createdAt > 3_600_000 && sr.players.length === 0) {
        this.sceneRooms.delete(id);
      }
    }
  }

  buildSanitizedRoomsList(): Record<string, unknown>[] {
    const list: Record<string, unknown>[] = [];
    for (const r of this.rooms.values()) {
      const m = buildSanitizedRoomMap(r, -1);
      if (m) list.push(m);
    }
    return list;
  }

  // ---- Presence & Teahouse Roster ----

  private buildAuthoritativeSeatMap(): Map<string, { gameType: string; sceneMode: string; status: string }> {
    const seatMap = new Map<string, { gameType: string; sceneMode: string; status: string }>();
    for (const room of this.sceneRooms.values()) {
      if (!room || !room.gameType || !room.sceneMode) continue;
      const entry = {
        gameType: room.gameType,
        sceneMode: room.sceneMode,
        status: room.status || 'waiting',
      };
      for (const pl of room.players) {
        if (isBotLikePlayer(pl)) continue;
        if (pl.id) seatMap.set(pl.id, entry);
        if (pl.originalId) seatMap.set(pl.originalId, entry);
        if (pl.socketId) seatMap.set(`sock:${pl.socketId}`, entry);
      }
    }
    return seatMap;
  }

  getSceneWaitingStats(): Record<string, SceneWaitingStat> {
    const stats: Record<string, SceneWaitingStat> = {};
    const bestWaitingRoom = new Map<string, SceneWaitingRoom>();
    const openPlaying8Room = new Map<string, SceneWaitingRoom>();

    for (const room of this.sceneRooms.values()) {
      if (!room || !room.sceneMode) continue;
      const mode = room.sceneMode;
      const maxP = resolveSceneMaxPlayers(room.gameType, mode, room.maxPlayers);
      const humans = filterHumanPlayers(room.players);
      if (humans.length === 0) continue;

      let st = stats[mode];
      if (!st) {
        st = {
          gameType: room.gameType,
          sceneMode: mode,
          maxPlayers: maxP,
          waitingCount: 0,
          playingCount: 0,
          totalInScene: 0,
          activeTablesCount: 0,
          isJoinable: true,
          isInGame: false,
          waitingPlayers: [],
        };
        stats[mode] = st;
      }
      if (maxP > st.maxPlayers) st.maxPlayers = maxP;

      if (room.status === 'waiting') {
        if (humans.length < maxP) {
          const curBest = bestWaitingRoom.get(mode);
          const curLen = curBest ? filterHumanPlayers(curBest.players).length : 0;
          if (!curBest || humans.length > curLen) {
            bestWaitingRoom.set(mode, room);
          }
        } else {
          st.activeTablesCount += 1;
          st.playingCount += humans.length;
        }
      } else {
        if (room.status === 'starting' || room.status === 'playing') {
          st.activeTablesCount += 1;
        }
        st.playingCount += humans.length;
        if (isEightPlayerShisanshui(room.gameType, mode, maxP) && room.status === 'playing' && humans.length < maxP) {
          const cur8 = openPlaying8Room.get(mode);
          if (!cur8 || humans.length > filterHumanPlayers(cur8.players).length) {
            openPlaying8Room.set(mode, room);
          }
        }
      }
    }

    for (const [mode, st] of Object.entries(stats)) {
      const isEight = isEightPlayerShisanshui(st.gameType, mode, st.maxPlayers);
      const wr = bestWaitingRoom.get(mode);
      const r8 = openPlaying8Room.get(mode);
      if (wr) {
        const summaries = buildSceneWaitingSummaries(wr.players, st.maxPlayers);
        st.isInGame = false;
        st.waitingCount = summaries.length;
        st.waitingPlayers = summaries;
        st.isJoinable = st.waitingCount < st.maxPlayers;
        st.totalInScene = st.waitingCount;
      } else if (isEight && r8) {
        const summaries = buildSceneWaitingSummaries(r8.players, st.maxPlayers);
        st.isInGame = true;
        st.waitingCount = summaries.length;
        st.waitingPlayers = summaries;
        st.isJoinable = st.waitingCount < st.maxPlayers;
        st.totalInScene = st.waitingCount;
      } else {
        st.isInGame = false;
        st.isJoinable = true;
        st.waitingCount = 0;
        st.waitingPlayers = [];
        st.totalInScene = 0;
      }
    }

    if (this.booking) {
      const bStats = this.booking.getActiveBookingRoomStats();
      for (const [mode, bst] of Object.entries(bStats)) {
        if (bst) stats[mode] = bst;
      }
    }

    return stats;
  }

  getAllPlayers(dbProfiles: Record<string, UserProfile>, ...bookingAuthPhones: string[][]): TeahousePlayerItem[] {
    const list: TeahousePlayerItem[] = [];
    const now = nowMs();
    const seenIDs = new Set<string>();
    const authPhoneSet = new Set<string>();
    for (const grp of bookingAuthPhones) {
      for (const ph of grp || []) {
        const n = normalizePhone(ph);
        if (n) authPhoneSet.add(n);
      }
    }
    const seatMap = this.buildAuthoritativeSeatMap();

    const activeSockMap = new Map<string, ClientPresenceInfo>();
    const presCopy: ClientPresenceInfo[] = [];
    for (const info of this.presence.values()) {
      const cp = { ...info };
      presCopy.push(cp);
      if (cp.playerId) activeSockMap.set(cp.playerId, cp);
      if (cp.playerName) activeSockMap.set(cp.playerName, cp);
      if (cp.phone) activeSockMap.set(cp.phone, cp);
    }

    const resolveLoc = (pID: string, activeSock?: ClientPresenceInfo): { gameType: string; sceneMode: string } => {
      const seatInfo = seatMap.get(pID);
      if (seatInfo) return { gameType: seatInfo.gameType, sceneMode: seatInfo.sceneMode };
      if (activeSock?.socketId) {
        const sInfo = seatMap.get(`sock:${activeSock.socketId}`);
        if (sInfo) return { gameType: sInfo.gameType, sceneMode: sInfo.sceneMode };
      }
      if (activeSock && (activeSock.sceneMode === 'four-booking' || activeSock.sceneMode === 'eight-booking')) {
        return { gameType: 'shisanshui', sceneMode: activeSock.sceneMode };
      }
      return { gameType: 'lobby', sceneMode: 'hall' };
    };

    for (const [id, prof] of Object.entries(dbProfiles || {})) {
      if (!prof || prof.isBanned) continue;
      if (prof.name === '测试茶客' || prof.username === 'admin') continue;
      const pID = prof.id || id;
      seenIDs.add(pID);
      if (prof.phone) seenIDs.add(normalizePhone(prof.phone));

      let activeSock = activeSockMap.get(pID);
      if (!activeSock && prof.phone) activeSock = activeSockMap.get(prof.phone);
      if (!activeSock && prof.name) activeSock = activeSockMap.get(prof.name);

      const isOnline = Boolean(activeSock && now - activeSock.lastSeen < 300_000);
      let loc = { gameType: 'lobby', sceneMode: 'hall' };
      if (isOnline) loc = resolveLoc(pID, activeSock);

      let pName = prof.name;
      if (!pName) {
        const suf = prof.phone && prof.phone.length >= 4 ? prof.phone.slice(-4) : '9999';
        pName = `茶客${suf}`;
      }
      const avatar = prof.avatar || '👑';
      const rating = prof.rating > 0 ? prof.rating : 1800;
      const level = prof.level > 0 ? prof.level : 1;
      let lastSeen = prof.updatedAt || prof.registeredAt || 0;
      if (activeSock && activeSock.lastSeen > 0) lastSeen = activeSock.lastSeen;

      list.push({
        id: pID,
        name: pName,
        avatar,
        coins: prof.coins,
        rating,
        level,
        phone: maskPhoneDisplay(prof.phone || ''),
        isAdmin: Boolean(prof.isAdmin),
        bookingAuthorized: Boolean(prof.phone && authPhoneSet.has(normalizePhone(prof.phone))),
        isOnline,
        gameType: loc.gameType,
        sceneMode: loc.sceneMode,
        lastSeen,
      });
    }

    for (const c of presCopy) {
      if (!c.playerId && !c.playerName && !c.phone) continue;
      const cID = c.playerId || `sock-${c.socketId}`;
      const cName = c.playerName || '在线牌友';
      if (seenIDs.has(cID) || seenIDs.has(cName)) continue;
      seenIDs.add(cID);
      seenIDs.add(cName);
      const loc = resolveLoc(cID, c);
      let coins = 2000;
      if (c.coins !== undefined) {
        const clamped = boundedIntAmount(c.coins, 0, 2000);
        coins = clamped.ok ? clamped.val : c.coins > 2000 ? 2000 : 0;
      }
      let rating = 1800;
      if (c.rating !== undefined && c.rating > 0) {
        rating = Math.max(1000, Math.min(2200, c.rating));
      }
      list.push({
        id: cID,
        name: cName,
        avatar: c.avatar || '👑',
        coins,
        rating,
        level: 1,
        phone: maskPhoneDisplay(c.phone || ''),
        isOnline: true,
        gameType: loc.gameType,
        sceneMode: loc.sceneMode,
        lastSeen: c.lastSeen || now,
      });
    }

    list.sort((a, b) => {
      if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
      if (a.coins !== b.coins) return b.coins - a.coins;
      return (b.lastSeen || 0) - (a.lastSeen || 0);
    });

    return list;
  }

  getRealGamePresence(): RealPresenceCounts {
    const totalOnline = this.clients.size;
    const presCopy = Array.from(this.presence.values());
    const sceneWaitingStats = this.getSceneWaitingStats();
    const counts: RealPresenceCounts = {
      yansan: 0,
      shisanshui: 0,
      mahjong: 0,
      totalOnline,
      sceneWaitingStats,
    };

    for (const gt of ['yansan', 'shisanshui', 'mahjong'] as const) {
      const distinct = new Set<string>();
      for (const sr of this.sceneRooms.values()) {
        if (!sr || sr.gameType !== gt) continue;
        for (const p of sr.players) {
          if (!isBotLikePlayer(p)) {
            const k = p.originalId || p.id || p.name;
            if (k) distinct.add(k);
          }
        }
      }
      if (gt === 'shisanshui') {
        for (const c of presCopy) {
          if (c.gameType === 'shisanshui' && (c.sceneMode === 'four-booking' || c.sceneMode === 'eight-booking')) {
            distinct.add(c.playerId || c.playerName || `sock-${c.socketId}`);
          }
        }
      }
      for (const r of this.rooms.values()) {
        if (!r || isDefaultSeedRoomID(r.id) || r.gameType !== gt) continue;
        for (const p of r.players) {
          if (!isBotLikePlayer(p) && p.id && !p.id.startsWith('P-sim-')) {
            const k = p.originalId || p.id || p.name;
            if (k) distinct.add(k);
          }
        }
      }
      counts[gt] = distinct.size;
    }

    return counts;
  }

  // ---- Room Lifecycle & Matchmaking ----

  private removeUnacceptedChallengesLocked(playerIDs: Set<string>): void {
    if (playerIDs.size === 0 || this.challenges.length === 0) return;
    this.challenges = this.challenges.filter((ch) => {
      if (playerIDs.has(ch.senderId) && (!ch.acceptedBy || Object.keys(ch.acceptedBy).length === 0)) {
        this.broadcastJSON({
          type: 'challenge_status_update',
          challengeId: ch.id,
          status: 'removed',
          senderId: ch.senderId,
          senderName: ch.senderName,
          gameType: ch.gameType,
          sceneMode: ch.sceneMode,
        });
        return false;
      }
      return true;
    });
  }

  private releaseClientWaitingSeat(client: WSConn, oldRoomID: string, pID: string): boolean {
    if (!client || !oldRoomID || isDefaultSeedRoomID(oldRoomID)) return false;
    let roomsListChanged = false;
    const sr = this.sceneRooms.get(oldRoomID);
    if (sr && sr.status === 'waiting') {
      const kept = sr.players.filter(
        (pl) => !(pl.socketId === client.id || (pID && (pl.id === pID || pl.originalId === pID))),
      );
      if (kept.length !== sr.players.length) {
        sr.players = kept;
        if (sr.players.length === 0) {
          this.sceneRooms.delete(oldRoomID);
        } else {
          sr.players.forEach((pl, i) => {
            pl.seat = i;
          });
          this.sendSanitizedToRoom(
            {
              id: sr.id,
              title: sr.sceneName,
              gameType: sr.gameType,
              status: sr.status,
              players: sr.players,
              spectators: 0,
              turnSeat: 0,
              moveCount: 0,
              modeLabel: '',
              chat: [],
            },
            () => ({
              type: 'scene_room_update',
              roomId: sr.id,
              gameType: sr.gameType,
              sceneMode: sr.sceneMode,
              players: sr.players,
              maxPlayers: sr.maxPlayers,
              status: sr.status,
            }),
          );
        }
        this.scheduleSnapshot();
      }
    }

    const ar = this.rooms.get(oldRoomID);
    if (ar && ar.status === 'waiting') {
      const kept = ar.players.filter(
        (apl) => !(apl.socketId === client.id || (pID && (apl.id === pID || apl.originalId === pID))),
      );
      if (kept.length !== ar.players.length) {
        ar.players = kept;
        if (ar.players.length === 0) {
          this.rooms.delete(oldRoomID);
        } else {
          ar.players.forEach((apl, i) => {
            apl.seat = i;
          });
        }
        roomsListChanged = true;
        this.scheduleSnapshot();
      }
    }
    return roomsListChanged;
  }

  private pruneDisconnectedWaitingPlayers(now: number): { presenceChanged: boolean; roomsListChanged: boolean } {
    let presenceChanged = false;
    let roomsListChanged = false;

    const openConns = new Map<string, WSConn>();
    const openPlayerIDs = new Set<string>();
    for (const c of this.clients.values()) {
      if (!c || c.closed) continue;
      openConns.set(c.id, c);
      if (c.scenePlayerID) openPlayerIDs.add(c.scenePlayerID);
      if (c.authenticatedUserID) openPlayerIDs.add(c.authenticatedUserID);
    }

    const isWaitingSeatAlive = (pl: ScenePlayer): boolean => {
      if (isBotLikePlayer(pl)) return false;
      if (pl.socketId) return openConns.has(pl.socketId);
      if (pl.isDisconnected) {
        if (pl.id && openPlayerIDs.has(pl.id)) return true;
        return Boolean(pl.disconnectedAt && now - pl.disconnectedAt < WAITING_GHOST_GRACE_MS);
      }
      return true;
    };

    for (const id of Array.from(this.sceneRooms.keys())) {
      const sr = this.sceneRooms.get(id);
      if (!sr || sr.status !== 'waiting') continue;
      const kept: ScenePlayer[] = [];
      const evictedIDs = new Set<string>();
      for (const pl of sr.players) {
        if (isWaitingSeatAlive(pl)) {
          kept.push(pl);
        } else {
          if (pl.id) evictedIDs.add(pl.id);
          if (pl.originalId) evictedIDs.add(pl.originalId);
        }
      }
      if (kept.length === sr.players.length) continue;

      sr.players = kept;
      presenceChanged = true;
      this.removeUnacceptedChallengesLocked(evictedIDs);
      const ar = this.rooms.get(id);
      if (sr.players.length === 0) {
        this.sceneRooms.delete(id);
        if (ar && !isDefaultSeedRoomID(id) && ar.status === 'waiting') {
          this.rooms.delete(id);
          roomsListChanged = true;
        }
      } else {
        sr.players.forEach((pl, i) => {
          pl.seat = i;
        });
        if (ar && ar.status === 'waiting') {
          ar.players = sr.players.map((p) => ({ ...p }));
          roomsListChanged = true;
        }
        this.sendSanitizedToRoom(
          {
            id: sr.id,
            title: sr.sceneName,
            gameType: sr.gameType,
            status: sr.status,
            players: sr.players,
            spectators: 0,
            turnSeat: 0,
            moveCount: 0,
            modeLabel: '',
            chat: [],
          },
          () => ({
            type: 'scene_room_update',
            roomId: sr.id,
            gameType: sr.gameType,
            sceneMode: sr.sceneMode,
            players: sr.players,
            maxPlayers: sr.maxPlayers,
            status: sr.status,
          }),
        );
      }
      this.scheduleSnapshot();
    }

    for (const id of Array.from(this.rooms.keys())) {
      if (isDefaultSeedRoomID(id) || this.sceneRooms.has(id)) continue;
      const r = this.rooms.get(id);
      if (!r || r.status !== 'waiting') continue;
      const kept: ScenePlayer[] = [];
      const evictedIDs = new Set<string>();
      for (const pl of r.players) {
        if (isWaitingSeatAlive(pl)) {
          kept.push(pl);
        } else {
          if (pl.id) evictedIDs.add(pl.id);
          if (pl.originalId) evictedIDs.add(pl.originalId);
        }
      }
      if (kept.length === r.players.length) continue;

      r.players = kept;
      presenceChanged = true;
      roomsListChanged = true;
      this.removeUnacceptedChallengesLocked(evictedIDs);
      if (r.players.length === 0) {
        this.rooms.delete(id);
      } else {
        r.players.forEach((pl, i) => {
          pl.seat = i;
        });
      }
      this.scheduleSnapshot();
    }

    return { presenceChanged, roomsListChanged };
  }

  private dissolveTimedOutWaitingRooms(now: number): { presenceChanged: boolean; roomsListChanged: boolean } {
    let presenceChanged = false;
    let roomsListChanged = false;

    const dissolveRoom = (roomID: string, gType: string, sMode: string, players: ScenePlayer[]) => {
      const socketIDSet = new Set<string>();
      const playerIDSet = new Set<string>();
      for (const pl of players) {
        if (pl.socketId) socketIDSet.add(pl.socketId);
        if (pl.id) playerIDSet.add(pl.id);
        if (pl.originalId) playerIDSet.add(pl.originalId);
      }
      const targetConns: WSConn[] = [];
      for (const c of this.clients.values()) {
        if (!c || c.closed) continue;
        if (c.sceneRoomID === roomID || socketIDSet.has(c.id) || (c.scenePlayerID && playerIDSet.has(c.scenePlayerID))) {
          targetConns.push(c);
          if (c.sceneRoomID === roomID || socketIDSet.has(c.id)) {
            c.sceneRoomID = '';
            c.scenePlayerID = '';
          }
          const info = this.presence.get(c.id);
          if (info) {
            info.gameType = 'lobby';
            info.sceneMode = '';
            info.lastSeen = now;
          }
        }
      }
      const payload = {
        type: 'room_dissolved',
        roomId: roomID,
        gameType: gType,
        sceneMode: sMode,
        reason: 'waiting_timeout',
        timeoutMin: 20,
        message: '房间超过20分钟未开始游戏，已自动解散',
        serverTs: now,
      };
      for (const c of targetConns) c.writeJSON(payload);

      this.removeUnacceptedChallengesLocked(playerIDSet);
      this.sceneRooms.delete(roomID);
      const ar = this.rooms.get(roomID);
      if (ar && !isDefaultSeedRoomID(roomID) && ar.status === 'waiting') {
        this.rooms.delete(roomID);
        roomsListChanged = true;
      }
      presenceChanged = true;
    };

    for (const id of Array.from(this.sceneRooms.keys())) {
      const sr = this.sceneRooms.get(id);
      if (!sr || sr.status !== 'waiting') continue;
      const wsince = effectiveWaitingSince(sr.waitingSince, sr.createdAt);
      if (wsince > 0 && now - wsince >= WAITING_ROOM_TIMEOUT_MS) {
        const playersCopy = [...sr.players];
        const ar = this.rooms.get(id);
        if (ar) playersCopy.push(...ar.players);
        dissolveRoom(id, sr.gameType, sr.sceneMode, playersCopy);
      }
    }

    for (const id of Array.from(this.rooms.keys())) {
      if (isDefaultSeedRoomID(id)) continue;
      const r = this.rooms.get(id);
      if (!r || r.status !== 'waiting') continue;
      const wsince = effectiveWaitingSince(r.waitingSince, r.createdAt);
      if (wsince > 0 && now - wsince >= WAITING_ROOM_TIMEOUT_MS) {
        dissolveRoom(id, r.gameType, r.sceneMode || '', [...r.players]);
        roomsListChanged = true;
      }
    }

    if (presenceChanged || roomsListChanged) {
      this.scheduleSnapshot();
    }
    return { presenceChanged, roomsListChanged };
  }

  private startRoomGameIfFull(room: SceneWaitingRoom | undefined | null): boolean {
    if (!room) return false;
    const humans = filterHumanPlayers(room.players);
    if (humans.length !== room.players.length) room.players = humans;

    if (room.players.length < room.maxPlayers) {
      if (room.status !== 'waiting') {
        room.status = 'waiting';
        room.deal = null;
      }
      if (!room.waitingSince) room.waitingSince = nowMs();
      return false;
    }

    if (
      (room.status === 'starting' || room.status === 'playing') &&
      room.deal &&
      (room.deal.seatCards || room.deal.mahjongSeatCards)
    ) {
      return true;
    }

    const validPlayers = [...humans].sort((a, b) => {
      const sa = a.seat < 0 ? 999 : a.seat;
      const sb = b.seat < 0 ? 999 : b.seat;
      return sa - sb;
    });
    if (validPlayers.length > room.maxPlayers) validPlayers.length = room.maxPlayers;
    if (validPlayers.length < room.maxPlayers) {
      room.players = validPlayers;
      room.status = 'waiting';
      room.deal = null;
      if (!room.waitingSince) room.waitingSince = nowMs();
      return false;
    }

    const now = nowMs();
    validPlayers.forEach((pl, idx) => {
      pl.seat = idx;
      pl.isReady = false;
      pl.isDisconnected = false;
      pl.disconnectedAt = 0;
      pl.isAutoManaged = false;
      if (!pl.id) pl.id = `P-usr-${idx}-${randomHex(2)}`;
      if (!pl.name) pl.name = `茶客 #${idx + 1}`;
    });
    room.players = validPlayers;
    room.status = 'starting';
    room.waitingSince = 0;
    room.settlementExpiresAt = 0;
    room.roundIndex = (room.roundIndex || 0) + 1;

    let freshDeal: RoomDeal;
    if (room.gameType === 'shisanshui') {
      freshDeal = createShisanshuiDeal(room.sceneMode, room.maxPlayers);
    } else if (room.gameType === 'mahjong') {
      freshDeal = createMahjongDeal(room.sceneMode, room.lastWinnerSeat);
    } else {
      freshDeal = createYansanDeal(room.sceneMode);
    }
    if (!freshDeal.dealId) {
      freshDeal.dealId = `${room.gameType}-${randomHex(4)}`;
    }
    if (room.gameType === 'yansan' && freshDeal.seatCards) {
      const initCards = [];
      for (let s = 0; s < 4; s++) {
        initCards.push([...(freshDeal.seatCards[s] || [])]);
      }
      freshDeal.initialSeatCards = initCards;
    }
    room.deal = freshDeal;

    const defaultBoard = createDefaultBoardState(room.id, room.gameType);
    if (room.gameType === 'yansan') {
      defaultBoard.turnSeat = freshDeal.starterSeat ?? 0;
      defaultBoard.extraState = {
        ...defaultBoard.extraState,
        hasPassedSeats: [false, false, false, false],
        seatPlayedCards: [[], [], [], []],
        playHistory: [],
        isQiangGongActive: false,
        qiangGongSeat: null,
      };
    } else if (room.gameType === 'mahjong') {
      const dSeat = freshDeal.dealerSeat ?? 0;
      defaultBoard.seatKongScores = [0, 0, 0, 0];
      defaultBoard.turnSeat = dSeat;
      defaultBoard.extraState = {
        ...defaultBoard.extraState,
        kongHistory: [],
        claimWindow: null,
        wallRemaining: (freshDeal.remainingWall || []).length,
      };
      defaultBoard.handsCount = [0, 1, 2, 3].map((s) => {
        const l = freshDeal.mahjongSeatCards?.[s]?.length ?? 0;
        if (l > 0) return l;
        return s === dSeat ? 14 : 13;
      });
    } else if (room.gameType === 'shisanshui' && room.maxPlayers === 8) {
      defaultBoard.handsCount = [13, 13, 13, 13, 13, 13, 13, 13];
    }

    const roomPlayersCopy = room.players.map((pl, i) => ({
      ...pl,
      seat: i,
      rating: pl.rating || 1900,
    }));

    let authRoom = this.rooms.get(room.id);
    if (!authRoom) {
      authRoom = {
        id: room.id,
        title: `${room.sceneName} · 纯真人对决`,
        gameType: room.gameType,
        sceneMode: room.sceneMode,
        maxPlayers: room.maxPlayers,
        status: 'starting',
        players: roomPlayersCopy,
        spectators: 0,
        turnSeat: freshDeal.starterSeat ?? 0,
        lastTurnTs: now,
        moveCount: 0,
        roundIndex: room.roundIndex,
        deal: freshDeal,
        modeLabel: `${room.sceneName} · 实时对决`,
        chat: [],
        boardState: defaultBoard,
        createdAt: now,
      };
      this.rooms.set(room.id, authRoom);
    } else {
      authRoom.status = 'starting';
      authRoom.waitingSince = 0;
      authRoom.sceneMode = room.sceneMode;
      authRoom.maxPlayers = room.maxPlayers;
      authRoom.settlementExpiresAt = 0;
      authRoom.moveCount = 0;
      authRoom.roundIndex = room.roundIndex;
      authRoom.coinsSettledKey = '';
      authRoom.deal = freshDeal;
      authRoom.turnSeat = freshDeal.starterSeat ?? 0;
      authRoom.lastTurnTs = now;
      authRoom.boardState = defaultBoard;
      authRoom.players = roomPlayersCopy;
    }

    this.sendSanitizedToRoom(authRoom, (seat, player) => {
      const m: Record<string, unknown> = {
        type: 'scene_room_full',
        roomId: room.id,
        gameType: room.gameType,
        sceneMode: room.sceneMode,
        players: room.players,
        maxPlayers: room.maxPlayers,
        deal: sanitizeDealForSeat(freshDeal, seat),
        turnSeat: freshDeal.starterSeat ?? 0,
        boardState: defaultBoard,
        status: 'starting',
        lockGameLaunch: true,
        forceReset: true,
        timestamp: now,
      };
      if (seat >= 0) m.assignedSeat = seat;
      if (player.id) m.assignedPlayerId = player.id;
      return m;
    });

    const roomID = room.id;
    const expectedDeal = freshDeal;
    setTimeout(() => {
      if (this.stopped) return;
      const sr = this.sceneRooms.get(roomID);
      const ar = this.rooms.get(roomID);
      if (sr && sr.deal === expectedDeal) {
        sr.status = 'playing';
        for (const pl of sr.players) pl.isReady = isBotLikePlayer(pl);
        if (ar) {
          ar.status = 'playing';
          ar.lastTurnTs = nowMs();
          for (const pl of ar.players) pl.isReady = isBotLikePlayer(pl);
        }
        const bs = ar?.boardState || defaultBoard;
        const target: RoomState =
          ar || {
            id: sr.id,
            title: sr.sceneName,
            gameType: sr.gameType,
            status: sr.status,
            players: sr.players,
            spectators: 0,
            turnSeat: expectedDeal.starterSeat ?? 0,
            moveCount: 0,
            modeLabel: '',
            chat: [],
          };
        this.sendSanitizedToRoom(target, (seat, player) => {
          const m: Record<string, unknown> = {
            type: 'scene_room_started',
            roomId: sr.id,
            gameType: sr.gameType,
            sceneMode: sr.sceneMode,
            players: sr.players,
            maxPlayers: sr.maxPlayers,
            deal: sanitizeDealForSeat(expectedDeal, seat),
            turnSeat: expectedDeal.starterSeat ?? 0,
            boardState: bs,
            status: 'playing',
            lockGameLaunch: true,
            forceReset: true,
            timestamp: nowMs(),
          };
          if (seat >= 0) m.assignedSeat = seat;
          if (player.id) m.assignedPlayerId = player.id;
          return m;
        });
        this.scheduleSnapshot();
      }
      this.broadcastPresenceAndPlayers();
    }, 1400);

    this.scheduleSnapshot();
    this.broadcastPresenceAndPlayers();
    return true;
  }

  private tickRooms(): void {
    const now = nowMs();
    let needPresenceBroadcast = false;
    let needRoomsListBroadcast = false;

    const pruned = this.pruneDisconnectedWaitingPlayers(now);
    if (pruned.presenceChanged) needPresenceBroadcast = true;
    if (pruned.roomsListChanged) needRoomsListBroadcast = true;

    const dissolved = this.dissolveTimedOutWaitingRooms(now);
    if (dissolved.presenceChanged) needPresenceBroadcast = true;
    if (dissolved.roomsListChanged) needRoomsListBroadcast = true;

    for (const id of Array.from(this.rooms.keys())) {
      const room = this.rooms.get(id);
      if (!room) continue;

      if (
        (room.status === 'finished' || room.boardState?.phase === 'ended') &&
        room.settlementExpiresAt &&
        room.settlementExpiresAt > 0 &&
        now >= room.settlementExpiresAt
      ) {
        const sr = this.sceneRooms.get(room.id);
        const curPlayers = sr && sr.players.length > 0 ? sr.players : room.players;
        const timedOutIDs: string[] = [];
        const timedOutSeats: number[] = [];
        const readyPlayers: ScenePlayer[] = [];

        for (const p of curPlayers) {
          if (isBotLikePlayer(p)) continue;
          let canContinue = Boolean(p.isReady);
          if (canContinue) {
            let coinsOK = true;
            let matchedProf = false;
            this.storage.WithDBRead((db) => {
              let prof: UserProfile | undefined;
              for (const cid of [p.userId, p.id, p.originalId]) {
                if (cid && db.profiles[cid]) {
                  prof = db.profiles[cid];
                  break;
                }
              }
              if (prof) {
                matchedProf = true;
                coinsOK = prof.coins >= MIN_CONTINUE_COINS;
              }
            });
            if (!matchedProf && p.coins > 0) {
              coinsOK = p.coins >= MIN_CONTINUE_COINS;
            }
            if (!coinsOK) canContinue = false;
          }
          if (canContinue) {
            readyPlayers.push(p);
          } else {
            timedOutIDs.push(p.id);
            timedOutSeats.push(p.seat);
          }
        }

        if (timedOutIDs.length > 0) {
          this.sendSanitizedToRoom(room, () => ({
            type: 'settlement_timeout',
            roomId: room.id,
            gameType: room.gameType,
            timedOutPlayerIds: timedOutIDs,
            timedOutSeats,
            message: '结算超时未点击继续下一局，已自动返回大厅',
          }));
          const timedOutSet = new Set(timedOutIDs);
          for (const c of this.clients.values()) {
            if (
              c.sceneRoomID === room.id &&
              (timedOutSet.has(c.scenePlayerID) || (c.authenticatedUserID && timedOutSet.has(c.authenticatedUserID)))
            ) {
              c.sceneRoomID = '';
              c.scenePlayerID = '';
            }
          }
        }

        room.settlementExpiresAt = 0;
        if (sr) sr.settlementExpiresAt = 0;

        if (readyPlayers.length === 0) {
          this.sceneRooms.delete(room.id);
          if (!isDefaultSeedRoomID(room.id)) {
            this.rooms.delete(room.id);
          }
          needRoomsListBroadcast = true;
        } else {
          readyPlayers.forEach((p, idx) => {
            p.seat = idx;
            p.isReady = true;
          });
          if (sr) {
            sr.players = readyPlayers;
            sr.status = 'waiting';
            sr.waitingSince = now;
            sr.deal = null;
          }
          room.players = readyPlayers.map((p) => ({ ...p }));
          room.status = 'waiting';
          room.waitingSince = now;
          room.moveCount = 0;
          room.turnSeat = 0;
          room.deal = null;
          room.lastTurnTs = 0;
          room.coinsSettledKey = '';
          room.boardState = createDefaultBoardState(room.id, room.gameType);

          const sceneMode = room.sceneMode || sr?.sceneMode || '';
          const maxP = room.maxPlayers || sr?.maxPlayers || 4;
          this.sendSanitizedToRoom(room, () => ({
            type: 'scene_room_update',
            roomId: room.id,
            gameType: room.gameType,
            sceneMode,
            players: room.players,
            maxPlayers: maxP,
            status: 'waiting',
          }));
        }

        this.scheduleSnapshot();
        needPresenceBroadcast = true;
        continue;
      }

      if (room.status !== 'playing' || !room.boardState || room.boardState.phase !== 'playing') {
        continue;
      }

      if (room.gameType === 'shisanshui') {
        tickShisanshuiRoom(this, room, now);
        continue;
      }

      if (tickMahjongClaimWindow(this, room, now)) {
        continue;
      }

      const currentSeat = room.turnSeat;
      const curPlayer = room.players.find((p) => p.seat === currentSeat);
      let isAuto = false;
      let isDisconnOrBot = false;
      if (curPlayer) {
        isDisconnOrBot = Boolean(curPlayer.isDisconnected || isBotLikePlayer(curPlayer));
        if (curPlayer.isAutoManaged || isDisconnOrBot) isAuto = true;
      }
      if (room.boardState.autoManagedSeats?.[currentSeat]) {
        isAuto = true;
      }
      const isConnectedManualAuto = isAuto && !isDisconnOrBot;

      let mjWallEmptyPendingDraw = false;
      if (
        room.gameType === 'mahjong' &&
        room.deal &&
        (!room.deal.remainingWall || room.deal.remainingWall.length === 0)
      ) {
        if (room.boardState.extraState?.pendingPengSeat == null) {
          mjWallEmptyPendingDraw = true;
        }
      }

      let baseTimeout = room.gameType === 'mahjong' ? 90_000 : 60_000;
      if (isConnectedManualAuto) baseTimeout = 1100;
      else if (isAuto) baseTimeout = 650;

      const isYansanBaoDan =
        room.gameType === 'yansan' &&
        room.deal?.seatCards &&
        (room.deal.seatCards[currentSeat]?.length ?? 0) === 1;

      let threshold = baseTimeout;
      if (mjWallEmptyPendingDraw && threshold > 2500) threshold = 2500;
      else if (isYansanBaoDan && threshold > 900) threshold = 900;

      if (!room.lastTurnTs || now - room.lastTurnTs <= threshold) continue;
      room.lastTurnTs = now;

      if (!isAuto && !mjWallEmptyPendingDraw) {
        if (curPlayer) curPlayer.isAutoManaged = true;
        if (!room.boardState.autoManagedSeats) room.boardState.autoManagedSeats = {};
        room.boardState.autoManagedSeats[currentSeat] = true;
        this.sendSanitizedToRoom(room, (rSeat) => {
          const evt = {
            action: 'set_auto_host',
            seat: currentSeat,
            absSeat: currentSeat,
            isAutoManaged: true,
            isAutoHost: true,
          };
          return {
            type: 'game_event',
            roomId: room.id,
            seat: currentSeat,
            event: evt,
            payload: evt,
            boardState: sanitizeBoardStateForSeat(room.boardState, room.gameType, rSeat),
          };
        });
      }

      if (room.gameType === 'mahjong') {
        tickMahjongAutoTurn(this, room, currentSeat);
      } else {
        tickYansanAutoTurn(this, room, currentSeat);
      }
    }

    if (needRoomsListBroadcast) {
      this.broadcastJSON({
        type: 'room_updated',
        rooms: this.buildSanitizedRoomsList(),
      });
    }
    if (needPresenceBroadcast) {
      this.broadcastPresenceAndPlayers();
    }
  }

  // ---- WebSocket Dispatcher ----

  verifyWsSession(c: WSConn, playerID: string, sessionToken: string): UserProfile | null {
    if (!playerID || !sessionToken) return null;
    let matched: UserProfile | null = null;
    this.storage.WithDBRead((db) => {
      const prof = db.profiles[playerID];
      if (prof && safeTokenEqual(prof.sessionToken || '', sessionToken) && isProfileSessionValidLocked(prof, db)) {
        matched = { ...prof };
      }
    });
    if (matched) {
      c.authenticatedUserID = (matched as UserProfile).id;
      c.userID = (matched as UserProfile).id;
      return matched;
    }
    return null;
  }

  handleMessage(client: WSConn, rawStr: string): void {
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawStr);
      if (!parsed || typeof parsed !== 'object') return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    client.lastHeartbeat = nowMs();
    const msgType = jsonString(msg, 'type');
    const now = nowMs();

    if (msgType === 'ping') {
      client.writeJSON({
        type: 'pong',
        clientTs: msg.clientTs,
        serverTs: now,
        onlineCount: this.clients.size,
      });
      return;
    }

    if (!client.allowWSMessage()) return;

    if (msgType === 'presence_update') {
      this.handlePresenceUpdate(client, msg, now);
      return;
    }

    if (msgType === 'request_teahouse_players') {
      let players: TeahousePlayerItem[] = [];
      this.storage.WithDBRead((db) => {
        players = this.getAllPlayers(db.profiles, db.bookingAuthorizedPhones || []);
      });
      client.writeJSON({
        type: 'teahouse_players_update',
        count: players.length,
        onlineCount: countOnlineTeahouse(players),
        players,
      });
      return;
    }

    if (handleBookingWsMessage(this, client, msg)) {
      return;
    }

    switch (msgType) {
      case 'scene_reconnect':
        this.handleSceneReconnect(client, msg);
        break;
      case 'scene_player_ready':
      case 'room_restart':
        this.handleScenePlayerReady(client, msg);
        break;
      case 'scene_start_game': {
        const roomID = jsonString(msg, 'roomId');
        const sr = this.sceneRooms.get(roomID);
        if (sr) this.startRoomGameIfFull(sr);
        break;
      }
      case 'scene_fill_bots':
      case 'scene_quick_match':
        break;
      case 'scene_join':
        this.handleSceneJoin(client, msg);
        break;
      case 'scene_leave':
        this.handleSceneLeave(client, msg);
        break;
      case 'scene_chat':
        this.handleSceneChat(client, msg);
        break;
      case 'scene_accept_challenge':
        this.handleSceneAcceptChallenge(client, msg);
        break;
      case 'room_create':
        this.handleRoomCreate(client, msg);
        break;
      case 'room_join':
        this.handleRoomJoin(client, msg);
        break;
      case 'room_leave':
        this.handleRoomLeave(client, msg);
        break;
      case 'room_reconnect':
        this.handleRoomReconnect(client, msg);
        break;
      case 'request_game_deal':
        this.handleRequestGameDeal(client, msg);
        break;
      case 'game_move':
        this.handleGameMove(client, msg);
        break;
      case 'game_chat':
      case 'room_voice':
        this.handleRoomChat(client, msg);
        break;
    }
  }

  private handlePresenceUpdate(client: WSConn, msg: Record<string, unknown>, now: number): void {
    let targetGame = jsonString(msg, 'gameType');
    if (targetGame !== 'yansan' && targetGame !== 'shisanshui' && targetGame !== 'mahjong') {
      targetGame = 'lobby';
    }
    let pID = jsonString(msg, 'playerId');
    if ('sessionToken' in msg) {
      const tok = jsonString(msg, 'sessionToken');
      if (tok) {
        if (!this.verifyWsSession(client, pID, tok)) {
          client.authenticatedUserID = '';
          client.userID = '';
          pID = '';
        }
      } else {
        client.authenticatedUserID = '';
        client.userID = '';
      }
    } else if (pID && client.authenticatedUserID && pID !== client.authenticatedUserID) {
      client.authenticatedUserID = '';
      client.userID = '';
    }

    let authProfCoins: number | undefined;
    let authProfRating: number | undefined;
    if (pID) {
      let isProtectedProfile = false;
      this.storage.WithDBRead((db) => {
        const prof = db.profiles[pID];
        if (prof) {
          if (prof.isBanned || client.authenticatedUserID !== prof.id) {
            isProtectedProfile = true;
          } else {
            authProfCoins = prof.coins;
            if (prof.rating > 0) authProfRating = prof.rating;
          }
        }
      });
      if (isProtectedProfile) {
        client.authenticatedUserID = '';
        client.userID = '';
        pID = '';
      }
    }

    const sMode = jsonString(msg, 'sceneMode');
    let info = this.presence.get(client.id);
    if (!info) {
      info = { socketId: client.id, gameType: 'lobby', lastSeen: now };
      this.presence.set(client.id, info);
    }
    info.gameType = targetGame;
    if ('sceneMode' in msg) info.sceneMode = sMode;
    if (pID) {
      info.playerId = pID;
      const n = sanitizeWsText(msg.playerName, 24);
      if (n) info.playerName = n;
      const av = sanitizeWsText(msg.avatar, 12);
      if (av) info.avatar = av;
      if (client.authenticatedUserID && client.authenticatedUserID === pID) {
        if (authProfCoins !== undefined) info.coins = authProfCoins;
        if (authProfRating !== undefined) info.rating = authProfRating;
      } else {
        if ('phone' in msg) info.phone = sanitizeWsText(msg.phone, 20);
        if (typeof msg.coins === 'number') {
          info.coins = Math.max(0, Math.min(2000, Math.trunc(msg.coins)));
        }
        if (typeof msg.rating === 'number') {
          info.rating = Math.max(1000, Math.min(2200, Math.trunc(msg.rating)));
        }
      }
    } else if ('sessionToken' in msg) {
      info.playerId = '';
      info.phone = '';
    }
    info.lastSeen = now;
    this.broadcastPresenceAndPlayers();
  }

  private handleSceneReconnect(client: WSConn, msg: Record<string, unknown>): void {
    const tok = jsonString(msg, 'sessionToken');
    const rawPID = jsonString(msg, 'playerId');
    if (tok && rawPID) this.verifyWsSession(client, rawPID, tok);
    const pID = rawPID || client.authenticatedUserID || client.scenePlayerID;
    const targetRoomID = jsonString(msg, 'roomId');
    const pName = jsonString(msg, 'playerName');
    const discoveryOnly = jsonBool(msg, 'discoveryOnly', false);

    const matchPlayerInList = (players: ScenePlayer[]): number => {
      if (pID || client.authenticatedUserID) {
        for (let i = 0; i < players.length; i++) {
          const p = players[i];
          if (
            (pID && (p.id === pID || p.originalId === pID || p.userId === pID)) ||
            (client.authenticatedUserID &&
              (p.id === client.authenticatedUserID ||
                p.originalId === client.authenticatedUserID ||
                p.userId === client.authenticatedUserID))
          ) {
            return i;
          }
        }
      }
      if (!pID && !client.authenticatedUserID && pName) {
        return players.findIndex((p) => p.name === pName);
      }
      return -1;
    };

    const isMatchUnfinished = (status: string, authRoom?: RoomState): boolean => {
      if (status !== 'starting' && status !== 'playing') return false;
      if (authRoom?.boardState?.phase === 'ended') return false;
      if (authRoom?.status === 'finished') return false;
      return true;
    };

    let targetRoom: SceneWaitingRoom | undefined;
    let targetCustomRoom: RoomState | undefined;

    if (targetRoomID) {
      const sr = this.sceneRooms.get(targetRoomID);
      if (sr) targetRoom = sr;
      else {
        const ar = this.rooms.get(targetRoomID);
        if (ar && !isDefaultSeedRoomID(targetRoomID)) targetCustomRoom = ar;
      }
    } else {
      for (const r of this.sceneRooms.values()) {
        const authR = this.rooms.get(r.id);
        if (!isMatchUnfinished(r.status, authR)) continue;
        if (matchPlayerInList(r.players) >= 0) {
          targetRoom = r;
          break;
        }
      }
      if (!targetRoom) {
        for (const [id, r] of this.rooms.entries()) {
          if (isDefaultSeedRoomID(id) || this.sceneRooms.has(id)) continue;
          if (!isMatchUnfinished(r.status, r)) continue;
          if (matchPlayerInList(r.players) >= 0) {
            targetCustomRoom = r;
            break;
          }
        }
      }
      if (!targetRoom && !targetCustomRoom && !discoveryOnly) {
        for (const r of this.sceneRooms.values()) {
          if (matchPlayerInList(r.players) >= 0) {
            targetRoom = r;
            break;
          }
        }
        if (!targetRoom) {
          for (const [id, r] of this.rooms.entries()) {
            if (isDefaultSeedRoomID(id) || this.sceneRooms.has(id)) continue;
            if (matchPlayerInList(r.players) >= 0) {
              targetCustomRoom = r;
              break;
            }
          }
        }
      }
    }

    let resolvedPlayers: ScenePlayer[] = [];
    let authRoom: RoomState | undefined;
    let roomID = '';
    let gameType = '';
    let sceneMode = '';
    let roomStatus = '';
    let maxPlayers = 4;
    let settleExp = 0;
    let rawDeal: RoomDeal | null | undefined;

    if (targetRoom) {
      const plIdx = matchPlayerInList(targetRoom.players);
      if (plIdx >= 0) {
        authRoom = this.rooms.get(targetRoom.id);
        resolvedPlayers = targetRoom.players;
        roomID = targetRoom.id;
        gameType = targetRoom.gameType;
        sceneMode = targetRoom.sceneMode;
        roomStatus = targetRoom.status;
        maxPlayers = targetRoom.maxPlayers;
        settleExp = authRoom?.settlementExpiresAt || targetRoom.settlementExpiresAt || 0;
        rawDeal = authRoom?.deal || targetRoom.deal;
      } else {
        targetRoom = undefined;
      }
    } else if (targetCustomRoom) {
      const plIdx = matchPlayerInList(targetCustomRoom.players);
      if (plIdx >= 0) {
        authRoom = targetCustomRoom;
        resolvedPlayers = targetCustomRoom.players;
        roomID = targetCustomRoom.id;
        gameType = targetCustomRoom.gameType;
        sceneMode = targetCustomRoom.sceneMode || 'standard';
        roomStatus = targetCustomRoom.status;
        maxPlayers = resolveSceneMaxPlayers(gameType, sceneMode, targetCustomRoom.maxPlayers || 4);
        settleExp = targetCustomRoom.settlementExpiresAt || 0;
        rawDeal = targetCustomRoom.deal;
      } else {
        targetCustomRoom = undefined;
      }
    }

    if (targetRoom || targetCustomRoom) {
      const plIdx = matchPlayerInList(resolvedPlayers);
      if (plIdx >= 0) {
        const pl = targetRoom ? targetRoom.players[plIdx] : targetCustomRoom!.players[plIdx];
        let invalid = false;
        this.storage.WithDBRead((db) => {
          const prof = db.profiles[pl.id] || (pl.userId ? db.profiles[pl.userId] : undefined);
          if (prof) {
            if (prof.isBanned) {
              invalid = true;
              return;
            }
            if (client.authenticatedUserID !== prof.id && (!tok || !prof.sessionToken || !safeTokenEqual(prof.sessionToken, tok))) {
              invalid = true;
            }
          }
        });
        if (!invalid && !this.canActOnSeat(client, pl)) invalid = true;
        if (invalid) {
          client.writeJSON({
            type: 'scene_reconnect_ack',
            failed: true,
            reason: 'invalid_session',
            roomId: targetRoomID,
            discoveryOnly,
          });
          return;
        }

        const isFinished = roomStatus === 'finished' || authRoom?.boardState?.phase === 'ended';
        if (isFinished) {
          roomStatus = 'finished';
          if (targetRoom) targetRoom.status = 'finished';
          if (authRoom) authRoom.status = 'finished';
        }
        pl.isDisconnected = false;
        if (!isFinished) pl.isAutoManaged = false;
        pl.socketId = client.id;
        client.sceneRoomID = roomID;
        client.scenePlayerID = pl.id;

        if (authRoom) {
          for (const apl of authRoom.players) {
            if (
              apl.id === pl.id ||
              (pID && (apl.id === pID || apl.originalId === pID || apl.userId === pID)) ||
              (!pID && pName && apl.name === pName)
            ) {
              apl.isDisconnected = false;
              if (!isFinished) apl.isAutoManaged = false;
              apl.socketId = client.id;
              break;
            }
          }
          if (!isFinished && authRoom.boardState?.autoManagedSeats) {
            delete authRoom.boardState.autoManagedSeats[pl.seat];
          }
        }

        const bs = authRoom?.boardState;
        const nowTs = nowMs();
        const info = this.presence.get(client.id);
        if (info) {
          info.gameType = gameType;
          info.sceneMode = sceneMode;
          if (pl.id) info.playerId = pl.id;
          if (pl.name) info.playerName = pl.name;
          info.lastSeen = nowTs;
        }

        const roomPayload = targetRoom
          ? targetRoom
          : {
              id: roomID,
              title: targetCustomRoom!.title,
              gameType,
              sceneMode,
              maxPlayers,
              status: roomStatus,
              players: targetCustomRoom!.players,
              settlementExpiresAt: settleExp,
              isCustomRoom: true,
            };

        client.writeJSON({
          type: 'scene_reconnect_ack',
          room: roomPayload,
          boardState: sanitizeBoardStateForSeat(bs, gameType, pl.seat),
          players: resolvedPlayers,
          deal: sanitizeDealForSeat(rawDeal, pl.seat),
          assignedPlayerId: pl.id,
          assignedSeat: pl.seat,
          settlementExpiresAt: settleExp,
          serverTs: nowTs,
        });

        const roomRef: RoomState =
          authRoom || {
            id: roomID,
            title: '',
            gameType,
            sceneMode,
            maxPlayers,
            status: roomStatus,
            players: resolvedPlayers,
            spectators: 0,
            turnSeat: 0,
            moveCount: 0,
            modeLabel: '',
            chat: [],
          };
        this.sendSanitizedToRoom(roomRef, () => ({
          type: 'scene_room_update',
          roomId: roomID,
          gameType,
          sceneMode,
          players: resolvedPlayers,
          maxPlayers,
          status: roomStatus,
          settlementExpiresAt: settleExp,
          serverTs: nowTs,
        }));
        if (!isFinished) {
          this.sendSanitizedToRoom(roomRef, (rSeat) => {
            const evt = {
              action: 'set_auto_host',
              seat: pl.seat,
              absSeat: pl.seat,
              isAutoManaged: false,
              isAutoHost: false,
              isDisconnected: false,
            };
            return {
              type: 'game_event',
              roomId: roomID,
              seat: pl.seat,
              event: evt,
              payload: evt,
              boardState: sanitizeBoardStateForSeat(bs, gameType, rSeat),
            };
          });
        }
        this.scheduleSnapshot();
        this.broadcastPresenceAndPlayers();
        return;
      }
    }

    client.writeJSON({
      type: 'scene_reconnect_ack',
      failed: true,
      reason: 'room_not_found',
      roomId: targetRoomID,
      discoveryOnly,
    });
  }

  private handleScenePlayerReady(client: WSConn, msg: Record<string, unknown>): void {
    const targetRoomID = jsonString(msg, 'roomId') || client.sceneRoomID;
    const pID = jsonString(msg, 'playerId') || client.scenePlayerID;
    const pName = jsonString(msg, 'playerName');

    let room = targetRoomID ? this.sceneRooms.get(targetRoomID) : undefined;
    if (!room) {
      for (const r of this.sceneRooms.values()) {
        for (const pl of r.players) {
          if (pl.socketId === client.id || (pID && (pl.id === pID || pl.originalId === pID || pl.userId === pID))) {
            room = r;
            break;
          }
        }
        if (room) break;
      }
    }
    if (!room) return;

    const authRoom = this.rooms.get(room.id);
    if (authRoom && (authRoom.boardState?.phase === 'ended' || authRoom.status === 'finished')) {
      room.status = 'finished';
    }
    if (room.status === 'starting' || room.status === 'playing') return;

    let plIdx = room.players.findIndex((p) => p.socketId === client.id);
    if (plIdx === -1 && pID) {
      plIdx = room.players.findIndex(
        (p) => (p.id === pID || p.originalId === pID || p.userId === pID) && this.canActOnSeat(client, p),
      );
    }
    if (plIdx === -1 && !pID && !client.authenticatedUserID && !client.scenePlayerID && pName) {
      plIdx = room.players.findIndex((p) => !p.id && p.name === pName && this.canActOnSeat(client, p));
    }
    if (plIdx === -1) return;

    const isReady = jsonBool(msg, 'isReady', true);
    if (isReady) {
      let curCoins = room.players[plIdx].coins;
      let hasExplicitCoins = curCoins > 0;
      if (typeof msg.coins === 'number') {
        const mc = Math.trunc(msg.coins);
        if (!hasExplicitCoins || mc < curCoins) curCoins = mc;
        hasExplicitCoins = true;
      }
      let matchedProf = false;
      this.storage.WithDBRead((db) => {
        const pl = room!.players[plIdx];
        for (const cid of [pl.userId, pl.id, pl.originalId, client.authenticatedUserID, pID]) {
          if (cid && db.profiles[cid]) {
            matchedProf = true;
            curCoins = db.profiles[cid].coins;
            break;
          }
        }
      });

      if ((matchedProf || hasExplicitCoins) && curCoins < MIN_CONTINUE_COINS) {
        room.players[plIdx].isReady = false;
        room.players[plIdx].coins = curCoins;
        const plID = room.players[plIdx].id;
        if (authRoom) {
          for (const ap of authRoom.players) {
            if (ap.id === plID || (pID && (ap.id === pID || ap.originalId === pID))) {
              ap.isReady = false;
              ap.coins = curCoins;
              break;
            }
          }
        }
        client.writeJSON({
          type: 'scene_ready_rejected',
          roomId: room.id,
          gameType: room.gameType,
          sceneMode: room.sceneMode,
          reason: 'insufficient_coins',
          minCoins: MIN_CONTINUE_COINS,
          currentCoins: curCoins,
          error: `您的当前积分（${curCoins} 分）低于 ${MIN_CONTINUE_COINS} 分，无法继续下一局，请返回大厅前往钱庄补充积分！`,
        });
        const settleExp = room.settlementExpiresAt || authRoom?.settlementExpiresAt || 0;
        this.sendSanitizedToRoom(
          {
            id: room.id,
            title: room.sceneName,
            gameType: room.gameType,
            status: room.status,
            players: room.players,
            spectators: 0,
            turnSeat: 0,
            moveCount: 0,
            modeLabel: '',
            chat: [],
          },
          () => ({
            type: 'scene_room_update',
            roomId: room!.id,
            gameType: room!.gameType,
            sceneMode: room!.sceneMode,
            players: room!.players,
            maxPlayers: room!.maxPlayers,
            status: room!.status,
            settlementExpiresAt: settleExp,
            serverTs: nowMs(),
          }),
        );
        return;
      }
    }

    room.players[plIdx].socketId = client.id;
    room.players[plIdx].isReady = isReady;
    const plID = room.players[plIdx].id;
    if (authRoom) {
      for (const ap of authRoom.players) {
        if (ap.id === plID || (pID && (ap.id === pID || ap.originalId === pID))) {
          ap.isReady = isReady;
          break;
        }
      }
    }
    room.players = filterHumanPlayers(room.players);

    const readyCount = room.players.filter((p) => p.isReady).length;
    if (room.players.length >= room.maxPlayers && readyCount === room.players.length) {
      room.status = 'waiting';
      room.deal = null;
      room.settlementExpiresAt = 0;
      if (authRoom) authRoom.settlementExpiresAt = 0;
      this.startRoomGameIfFull(room);
      return;
    }

    const settleExp = room.settlementExpiresAt || authRoom?.settlementExpiresAt || 0;
    this.sendSanitizedToRoom(
      {
        id: room.id,
        title: room.sceneName,
        gameType: room.gameType,
        status: room.status,
        players: room.players,
        spectators: 0,
        turnSeat: 0,
        moveCount: 0,
        modeLabel: '',
        chat: [],
      },
      () => ({
        type: 'scene_room_update',
        roomId: room!.id,
        gameType: room!.gameType,
        sceneMode: room!.sceneMode,
        players: room!.players,
        maxPlayers: room!.maxPlayers,
        status: room!.status,
        settlementExpiresAt: settleExp,
        serverTs: nowMs(),
      }),
    );
  }

  private handleSceneJoin(client: WSConn, msg: Record<string, unknown>): void {
    const gType = jsonString(msg, 'gameType') || 'yansan';
    const sMode = jsonString(msg, 'sceneMode') || 'standard';
    const sName = jsonString(msg, 'sceneName') || '经典场';
    const maxP = resolveSceneMaxPlayers(gType, sMode, jsonInt(msg, 'maxPlayers', 0));

    const p: ScenePlayer = {
      id: `P-${nowMs()}-${randomHex(2)}`,
      name: '牌友',
      avatar: '👑',
      rating: 1900,
      coins: 2000,
      seat: 0,
    };
    const pm = msg.player as Record<string, unknown> | undefined;
    if (pm && typeof pm === 'object') {
      const id = jsonString(pm, 'id');
      if (id) p.id = id;
      const nm = stripControlChars(jsonString(pm, 'name'));
      if (nm) p.name = truncateRunes(nm, 16);
      const av = stripControlChars(jsonString(pm, 'avatar'));
      if (av) p.avatar = truncateRunes(av, 12);
      const r = jsonInt(pm, 'rating', 0);
      if (r > 0) p.rating = r;
      if (typeof pm.coins === 'number') p.coins = Math.trunc(pm.coins);
    }

    const rawID = p.id;
    if (!p.id || p.id === 'P-me' || p.id === 'P-123') {
      p.id = `P-usr-${client.id}`;
      p.originalId = rawID || 'P-me';
    }
    p.isSimulated = false;
    p.isAi = false;
    p.isBot = false;

    const tok = jsonString(msg, 'sessionToken');
    if (tok && rawID) this.verifyWsSession(client, rawID, tok);

    let rejected = false;
    let matchedProfile = false;
    this.storage.WithDBRead((db) => {
      const prof = db.profiles[rawID] || db.profiles[p.id];
      if (!prof) return;
      matchedProfile = true;
      if (prof.isBanned) {
        client.writeJSON({
          type: 'scene_join_rejected',
          reason: 'banned',
          text: `该账号已被管理员封禁：${prof.bannedReason || '违规操作'}`,
        });
        rejected = true;
        return;
      }
      if (client.authenticatedUserID !== prof.id) {
        client.writeJSON({
          type: 'scene_join_rejected',
          reason: 'invalid_session',
          text: '登录会话已失效，请重新登录后再入座！',
        });
        rejected = true;
        return;
      }
      p.id = prof.id;
      p.userId = prof.id;
      p.coins = prof.coins;
      if (prof.rating > 0) p.rating = prof.rating;
      if (prof.name) p.name = prof.name;
      if (prof.avatar) p.avatar = prof.avatar;
    });
    if (rejected) return;

    if (!matchedProfile) {
      p.coins = Math.max(0, Math.min(2000, p.coins));
      p.rating = Math.max(1000, Math.min(2200, p.rating));
    }

    const reqCoins = Math.max(MIN_CONTINUE_COINS, getSceneRequiredCoins(gType, sMode));
    if (p.coins < MIN_CONTINUE_COINS || p.coins < reqCoins || p.coins <= 0) {
      const info = this.presence.get(client.id);
      if (info) {
        info.gameType = 'lobby';
        info.sceneMode = '';
        info.lastSeen = nowMs();
      }
      const errText =
        p.coins < MIN_CONTINUE_COINS
          ? `您的当前积分（${p.coins} 分）低于 ${MIN_CONTINUE_COINS} 分，无法加入房间（本场准入 ${reqCoins} 分）！`
          : `您的积分不足 (${p.coins}/${reqCoins} 分)，无法加入房间！`;
      client.writeJSON({
        type: 'scene_join_rejected',
        reason: 'insufficient_coins',
        gameType: gType,
        sceneMode: sMode,
        requiredCoins: reqCoins,
        minCoins: MIN_CONTINUE_COINS,
        currentCoins: p.coins,
        text: errText,
      });
      this.broadcastPresenceAndPlayers();
      return;
    }

    this.pruneDisconnectedWaitingPlayers(nowMs());
    if (client.sceneRoomID) {
      const oldAR = this.rooms.get(client.sceneRoomID);
      if (oldAR && !isDefaultSeedRoomID(oldAR.id) && oldAR.status === 'waiting' && !this.sceneRooms.has(client.sceneRoomID)) {
        this.releaseClientWaitingSeat(client, client.sceneRoomID, p.id);
      }
    }

    for (const [otherID, otherRoom] of Array.from(this.sceneRooms.entries())) {
      const inOther = otherRoom.players.some(
        (pl) =>
          (pl.id && pl.id === p.id) ||
          (pl.originalId && pl.originalId === p.id) ||
          (pl.userId && pl.userId === p.id) ||
          pl.socketId === client.id,
      );
      if (!inOther) continue;

      const isSameScene = otherRoom.gameType === gType && otherRoom.sceneMode === sMode;
      const authOther = this.rooms.get(otherID);
      const isOtherFinished = otherRoom.status === 'finished' || authOther?.boardState?.phase === 'ended';

      if (!isSameScene || isOtherFinished) {
        if (!isOtherFinished && (otherRoom.status === 'playing' || otherRoom.status === 'starting')) {
          const switchedPlayers: ScenePlayer[] = [];
          for (const pl of otherRoom.players) {
            if (
              (pl.id && pl.id === p.id) ||
              (pl.originalId && pl.originalId === p.id) ||
              (pl.userId && pl.userId === p.id) ||
              pl.socketId === client.id
            ) {
              pl.isDisconnected = true;
              pl.isAutoManaged = true;
              pl.socketId = '';
              switchedPlayers.push({ ...pl });
            }
          }
          if (switchedPlayers.length > 0) {
            if (authOther) {
              for (const sp of switchedPlayers) {
                for (const apl of authOther.players) {
                  if (apl.id === sp.id || apl.seat === sp.seat) {
                    apl.isDisconnected = true;
                    apl.isAutoManaged = true;
                    apl.socketId = '';
                  }
                }
                if (!authOther.boardState) authOther.boardState = createDefaultBoardState(authOther.id, authOther.gameType);
                if (!authOther.boardState.autoManagedSeats) authOther.boardState.autoManagedSeats = {};
                authOther.boardState.autoManagedSeats[sp.seat] = true;
                if (authOther.turnSeat === sp.seat) authOther.lastTurnTs = nowMs() - 2000;
              }
            }
            const roomRef: RoomState =
              authOther || {
                id: otherRoom.id,
                title: otherRoom.sceneName,
                gameType: otherRoom.gameType,
                status: otherRoom.status,
                players: otherRoom.players,
                spectators: 0,
                turnSeat: 0,
                moveCount: 0,
                modeLabel: '',
                chat: [],
              };
            this.sendSanitizedToRoom(roomRef, () => ({
              type: 'scene_room_update',
              roomId: otherRoom.id,
              gameType: otherRoom.gameType,
              sceneMode: otherRoom.sceneMode,
              players: otherRoom.players,
              maxPlayers: otherRoom.maxPlayers,
              status: otherRoom.status,
            }));
            for (const sp of switchedPlayers) {
              this.sendSanitizedToRoom(roomRef, (rSeat) => {
                const evt = {
                  action: 'set_auto_host',
                  seat: sp.seat,
                  absSeat: sp.seat,
                  isAutoManaged: true,
                  isAutoHost: true,
                  isDisconnected: true,
                  playerName: sp.name,
                };
                return {
                  type: 'game_event',
                  roomId: otherRoom.id,
                  seat: sp.seat,
                  event: evt,
                  payload: evt,
                  boardState: sanitizeBoardStateForSeat(authOther?.boardState, otherRoom.gameType, rSeat),
                };
              });
            }
          }
        } else {
          otherRoom.players = filterHumanPlayers(
            otherRoom.players.filter(
              (pl) => pl.id !== p.id && pl.originalId !== p.id && pl.userId !== p.id && pl.socketId !== client.id,
            ),
          );
          if (otherRoom.players.length === 0) {
            this.sceneRooms.delete(otherID);
            if (!isDefaultSeedRoomID(otherID) && (isOtherFinished || authOther?.status === 'waiting')) {
              this.rooms.delete(otherID);
            }
          } else if (!isOtherFinished) {
            otherRoom.players.forEach((pl, idx) => {
              pl.seat = idx;
            });
            otherRoom.status = 'waiting';
            if (authOther && authOther.status === 'waiting') {
              authOther.players = otherRoom.players.map((pl) => ({ ...pl }));
            }
            this.sendSanitizedToRoom(
              {
                id: otherRoom.id,
                title: otherRoom.sceneName,
                gameType: otherRoom.gameType,
                status: otherRoom.status,
                players: otherRoom.players,
                spectators: 0,
                turnSeat: 0,
                moveCount: 0,
                modeLabel: '',
                chat: [],
              },
              () => ({
                type: 'scene_room_update',
                roomId: otherRoom.id,
                gameType: otherRoom.gameType,
                sceneMode: otherRoom.sceneMode,
                players: otherRoom.players,
                maxPlayers: otherRoom.maxPlayers,
                status: otherRoom.status,
              }),
            );
          }
        }
      }
    }

    const isEightSSS = isEightPlayerShisanshui(gType, sMode, maxP);
    let room: SceneWaitingRoom | undefined;
    for (const r of this.sceneRooms.values()) {
      if (
        r.gameType === gType &&
        r.sceneMode === sMode &&
        (r.status === 'waiting' || r.status === 'starting' || r.status === 'playing')
      ) {
        if (
          r.players.some(
            (pl) =>
              pl.socketId === client.id ||
              (p.id && (pl.id === p.id || pl.originalId === p.id || pl.userId === p.id)),
          )
        ) {
          room = r;
          break;
        }
      }
    }

    if (!room) {
      let openWaiting: SceneWaitingRoom | undefined;
      let openPlaying8: SceneWaitingRoom | undefined;
      for (const r of this.sceneRooms.values()) {
        if (!r || r.gameType !== gType || r.sceneMode !== sMode) continue;
        r.players = filterHumanPlayers(r.players);
        const rMax = resolveSceneMaxPlayers(r.gameType, r.sceneMode, r.maxPlayers);
        r.maxPlayers = rMax;
        if (r.status === 'waiting') {
          if (r.players.length < rMax && (!openWaiting || r.players.length > openWaiting.players.length)) {
            openWaiting = r;
          }
        } else if (isEightSSS && r.status === 'playing' && r.players.length < rMax) {
          if (!openPlaying8 || r.players.length > openPlaying8.players.length) {
            openPlaying8 = r;
          }
        }
      }
      room = isEightSSS ? openWaiting || openPlaying8 : openWaiting;
    }

    if (!room) {
      const id = `SCENE-${gType}-${sMode}-${randomHex(4)}`;
      const now = nowMs();
      room = {
        id,
        gameType: gType,
        sceneMode: sMode,
        sceneName: sName,
        maxPlayers: maxP,
        players: [],
        status: 'waiting',
        createdAt: now,
        waitingSince: now,
      };
      this.sceneRooms.set(id, room);
    }

    room.maxPlayers = resolveSceneMaxPlayers(room.gameType, room.sceneMode, room.maxPlayers);
    room.players = filterHumanPlayers(room.players);

    let existingIdx = room.players.findIndex((pl) => pl.socketId === client.id);
    if (existingIdx === -1 && p.id) {
      existingIdx = room.players.findIndex((pl) => pl.id === p.id || pl.originalId === p.id || pl.userId === p.id);
    }

    if (existingIdx === -1) {
      if (room.players.length >= room.maxPlayers) {
        const info = this.presence.get(client.id);
        if (info) {
          info.gameType = 'lobby';
          info.sceneMode = '';
          info.lastSeen = nowMs();
        }
        client.writeJSON({
          type: 'scene_join_rejected',
          reason: 'room_full',
          gameType: gType,
          sceneMode: sMode,
          text: `当前分场已满员 (${room.maxPlayers}/${room.maxPlayers})，无法继续加入！`,
        });
        this.broadcastPresenceAndPlayers();
        return;
      }
      if (room.status !== 'waiting' && !(isEightSSS && room.status === 'playing' && room.players.length < room.maxPlayers)) {
        const info = this.presence.get(client.id);
        if (info) {
          info.gameType = 'lobby';
          info.sceneMode = '';
          info.lastSeen = nowMs();
        }
        client.writeJSON({
          type: 'scene_join_rejected',
          reason: 'game_in_progress',
          gameType: gType,
          sceneMode: sMode,
          text: '当前分场对局已开始，请等待本局结束或选择其他分场！',
        });
        this.broadcastPresenceAndPlayers();
        return;
      }
    }

    if (existingIdx !== -1 && !this.canActOnSeat(client, room.players[existingIdx])) {
      const info = this.presence.get(client.id);
      if (info) {
        info.gameType = 'lobby';
        info.sceneMode = '';
        info.lastSeen = nowMs();
      }
      client.writeJSON({
        type: 'scene_join_rejected',
        reason: 'seat_in_use',
        gameType: gType,
        sceneMode: sMode,
        text: '该账号座位当前正在其他有效连接中使用！',
      });
      this.broadcastPresenceAndPlayers();
      return;
    }

    if (existingIdx !== -1) {
      const existing = room.players[existingIdx];
      p.seat = existing.seat;
      p.id = existing.id;
      if (existing.originalId) p.originalId = existing.originalId;
      p.socketId = client.id;
      p.isDisconnected = false;
      p.disconnectedAt = 0;
      if (room.status === 'waiting') {
        p.isReady = true;
        if (!room.waitingSince) room.waitingSince = nowMs();
      } else {
        p.isReady = existing.isReady;
        p.isAutoManaged = false;
      }
      room.players[existingIdx] = p;
      const authRoom = this.rooms.get(room.id);
      if (authRoom) {
        for (let i = 0; i < authRoom.players.length; i++) {
          if (authRoom.players[i].seat === p.seat || authRoom.players[i].id === p.id) {
            authRoom.players[i] = { ...p };
            break;
          }
        }
        if (authRoom.boardState?.autoManagedSeats) {
          delete authRoom.boardState.autoManagedSeats[p.seat];
        }
      }
    } else {
      const usedSeats = new Set(room.players.map((pl) => pl.seat));
      let freeSeat = 0;
      while (usedSeats.has(freeSeat) && freeSeat < room.maxPlayers) freeSeat++;
      p.seat = freeSeat;
      p.socketId = client.id;
      p.isReady = room.status === 'waiting';
      room.players.push(p);
      if (room.status === 'playing') {
        const authRoom = this.rooms.get(room.id);
        if (authRoom) {
          authRoom.players.push({ ...p });
          if (authRoom.boardState?.autoManagedSeats) {
            delete authRoom.boardState.autoManagedSeats[p.seat];
          }
        }
      }
    }

    client.sceneRoomID = room.id;
    client.scenePlayerID = p.id;

    let info = this.presence.get(client.id);
    if (!info) {
      info = { socketId: client.id, gameType: gType, lastSeen: nowMs() };
      this.presence.set(client.id, info);
    }
    info.gameType = gType;
    info.sceneMode = sMode;
    info.playerId = rawID || p.id;
    info.playerName = p.originalName || p.name;
    info.lastSeen = nowMs();

    if (room.status === 'playing' && isEightSSS) {
      const authRoom = this.rooms.get(room.id);
      const bs = authRoom?.boardState;
      const ack: Record<string, unknown> = {
        type: 'scene_join_ack',
        roomId: room.id,
        gameType: room.gameType,
        sceneMode: room.sceneMode,
        player: p,
        assignedPlayerId: p.id,
        assignedSeat: p.seat,
        players: room.players,
        maxPlayers: room.maxPlayers,
        status: room.status,
        boardState: sanitizeBoardStateForSeat(bs, room.gameType, p.seat),
      };
      if (room.deal) ack.deal = sanitizeDealForSeat(room.deal, p.seat);
      client.writeJSON(ack);

      client.writeJSON({
        type: 'scene_room_started',
        roomId: room.id,
        gameType: room.gameType,
        sceneMode: room.sceneMode,
        players: room.players,
        maxPlayers: room.maxPlayers,
        deal: sanitizeDealForSeat(room.deal, p.seat),
        boardState: sanitizeBoardStateForSeat(bs, room.gameType, p.seat),
        status: 'playing',
        assignedSeat: p.seat,
        assignedPlayerId: p.id,
        lockGameLaunch: true,
        timestamp: nowMs(),
      });

      const targetRef: RoomState =
        authRoom || {
          id: room.id,
          title: room.sceneName,
          gameType: room.gameType,
          status: room.status,
          players: room.players,
          spectators: 0,
          turnSeat: 0,
          moveCount: 0,
          modeLabel: '',
          chat: [],
        };
      this.sendSanitizedToRoom(targetRef, (rSeat) => ({
        type: 'scene_room_update',
        roomId: room!.id,
        gameType: room!.gameType,
        sceneMode: room!.sceneMode,
        players: room!.players,
        maxPlayers: room!.maxPlayers,
        status: room!.status,
        boardState: sanitizeBoardStateForSeat(bs, room!.gameType, rSeat),
      }));
      this.scheduleSnapshot();
      this.broadcastPresenceAndPlayers();
      return;
    }

    const isFullStarted = this.startRoomGameIfFull(room);
    const ack: Record<string, unknown> = {
      type: 'scene_join_ack',
      roomId: room.id,
      gameType: room.gameType,
      sceneMode: room.sceneMode,
      player: p,
      assignedPlayerId: p.id,
      assignedSeat: p.seat,
      players: room.players,
      maxPlayers: room.maxPlayers,
      status: room.status,
    };
    if (room.deal) ack.deal = sanitizeDealForSeat(room.deal, p.seat);
    client.writeJSON(ack);

    if (!isFullStarted) {
      room.status = 'waiting';
      room.deal = null;
      this.sendSanitizedToRoom(
        {
          id: room.id,
          title: room.sceneName,
          gameType: room.gameType,
          status: room.status,
          players: room.players,
          spectators: 0,
          turnSeat: 0,
          moveCount: 0,
          modeLabel: '',
          chat: [],
        },
        () => ({
          type: 'scene_room_update',
          roomId: room!.id,
          gameType: room!.gameType,
          sceneMode: room!.sceneMode,
          players: room!.players,
          maxPlayers: room!.maxPlayers,
          status: room!.status,
        }),
      );
    }
    this.scheduleSnapshot();
    this.broadcastPresenceAndPlayers();
  }

  private handleSceneLeave(client: WSConn, msg: Record<string, unknown>): void {
    const info = this.presence.get(client.id);
    if (info) {
      info.gameType = 'lobby';
      info.sceneMode = '';
      info.lastSeen = nowMs();
    }

    const leavePID = jsonString(msg, 'playerId') || client.scenePlayerID || client.authenticatedUserID;
    const leavePName = jsonString(msg, 'playerName');
    const targetRoomID = jsonString(msg, 'roomId') || client.sceneRoomID;

    const isSameLeavingPlayer = (pl: ScenePlayer): boolean => {
      if (pl.socketId && pl.socketId === client.id) return true;
      if (!this.canActOnSeat(client, pl)) return false;
      if (leavePID && (pl.id === leavePID || pl.originalId === leavePID || pl.userId === leavePID)) return true;
      if (
        client.authenticatedUserID &&
        (pl.id === client.authenticatedUserID ||
          pl.originalId === client.authenticatedUserID ||
          pl.userId === client.authenticatedUserID)
      ) {
        return true;
      }
      if (client.scenePlayerID && (pl.id === client.scenePlayerID || pl.originalId === client.scenePlayerID)) {
        return true;
      }
      if (!leavePID && !client.authenticatedUserID && !client.scenePlayerID && !pl.id && leavePName && pl.name === leavePName) {
        return true;
      }
      return false;
    };

    const findLeaving = (list: ScenePlayer[]): number => {
      const bySock = list.findIndex((pl) => pl.socketId && pl.socketId === client.id);
      if (bySock >= 0) return bySock;
      if (leavePID) {
        const idx = list.findIndex(
          (pl) => (pl.id === leavePID || pl.originalId === leavePID || pl.userId === leavePID) && this.canActOnSeat(client, pl),
        );
        if (idx >= 0) return idx;
      }
      if (client.authenticatedUserID) {
        const idx = list.findIndex(
          (pl) =>
            pl.id === client.authenticatedUserID ||
            pl.originalId === client.authenticatedUserID ||
            pl.userId === client.authenticatedUserID,
        );
        if (idx >= 0) return idx;
      }
      if (client.scenePlayerID) {
        const idx = list.findIndex((pl) => pl.id === client.scenePlayerID || pl.originalId === client.scenePlayerID);
        if (idx >= 0) return idx;
      }
      if (!leavePID && !client.authenticatedUserID && !client.scenePlayerID && leavePName) {
        return list.findIndex((pl) => !pl.id && pl.name === leavePName);
      }
      return -1;
    };

    for (const id of Array.from(this.sceneRooms.keys())) {
      const room = this.sceneRooms.get(id);
      if (!room) continue;
      const lIdx = findLeaving(room.players);
      if (lIdx < 0 || (targetRoomID && id !== targetRoomID && room.status !== 'waiting')) continue;

      const leavingPl = room.players[lIdx];
      const authRoom = this.rooms.get(id);
      const isSSSRes =
        room.gameType === 'shisanshui' &&
        (room.sceneMode === 'reservation' || room.sceneMode === 'four-booking' || room.sceneMode === 'eight-booking');
      const isMatchActive =
        (room.status === 'starting' || room.status === 'playing') &&
        !isSSSRes &&
        authRoom?.boardState?.phase !== 'ended';

      if (isMatchActive) {
        const plSeat = leavingPl.seat;
        room.players[lIdx].isDisconnected = true;
        room.players[lIdx].isAutoManaged = true;
        room.players[lIdx].socketId = '';
        if (authRoom) {
          for (const ap of authRoom.players) {
            if (ap.id === leavingPl.id || (ap.socketId && ap.socketId === client.id)) {
              ap.isDisconnected = true;
              ap.isAutoManaged = true;
              ap.socketId = '';
              break;
            }
          }
          if (!authRoom.boardState) authRoom.boardState = createDefaultBoardState(authRoom.id, authRoom.gameType);
          if (!authRoom.boardState.autoManagedSeats) authRoom.boardState.autoManagedSeats = {};
          authRoom.boardState.autoManagedSeats[plSeat] = true;
          if (authRoom.turnSeat === plSeat) authRoom.lastTurnTs = nowMs() - 2000;
        }
        const roomRef: RoomState =
          authRoom || {
            id: room.id,
            title: room.sceneName,
            gameType: room.gameType,
            status: room.status,
            players: room.players,
            spectators: 0,
            turnSeat: 0,
            moveCount: 0,
            modeLabel: '',
            chat: [],
          };
        this.sendSanitizedToRoom(roomRef, () => ({
          type: 'scene_room_update',
          roomId: room.id,
          gameType: room.gameType,
          sceneMode: room.sceneMode,
          players: room.players,
          maxPlayers: room.maxPlayers,
          status: room.status,
        }));
        this.sendSanitizedToRoom(roomRef, (rSeat) => {
          const evt = {
            action: 'set_auto_host',
            seat: plSeat,
            absSeat: plSeat,
            isAutoManaged: true,
            isAutoHost: true,
            isDisconnected: true,
            playerName: leavingPl.name,
          };
          return {
            type: 'game_event',
            roomId: room.id,
            seat: plSeat,
            event: evt,
            payload: evt,
            boardState: sanitizeBoardStateForSeat(authRoom?.boardState, room.gameType, rSeat),
          };
        });
      } else {
        const wasFinished = room.status === 'finished' || authRoom?.boardState?.phase === 'ended';
        room.players = room.players.filter((pl, i) => i !== lIdx && !isSameLeavingPlayer(pl));
        if (client.sceneRoomID === id || targetRoomID === id) {
          client.sceneRoomID = '';
          client.scenePlayerID = '';
        }
        const allRemainingOffline =
          room.players.length > 0 &&
          wasFinished &&
          room.players.every((pl) => pl.isDisconnected || isBotLikePlayer(pl));

        if (room.players.length === 0 || allRemainingOffline) {
          this.sceneRooms.delete(id);
          this.rooms.delete(id);
        } else if (wasFinished) {
          room.lastWinnerSeat = null;
          if (authRoom) {
            authRoom.lastWinnerSeat = null;
            authRoom.players = authRoom.players.filter((ap) => ap.id !== leavingPl.id && !isSameLeavingPlayer(ap));
          }
          const settleExp = room.settlementExpiresAt || authRoom?.settlementExpiresAt || 0;
          this.sendSanitizedToRoom(
            {
              id: room.id,
              title: room.sceneName,
              gameType: room.gameType,
              status: room.status,
              players: room.players,
              spectators: 0,
              turnSeat: 0,
              moveCount: 0,
              modeLabel: '',
              chat: [],
            },
            () => ({
              type: 'scene_room_update',
              roomId: room.id,
              gameType: room.gameType,
              sceneMode: room.sceneMode,
              players: room.players,
              maxPlayers: room.maxPlayers,
              status: room.status,
              settlementExpiresAt: settleExp,
              serverTs: nowMs(),
            }),
          );
        } else {
          room.players.forEach((pl, idx) => {
            pl.seat = idx;
          });
          if (room.players.length < room.maxPlayers) {
            room.status = 'waiting';
            room.deal = null;
            if (!room.waitingSince) room.waitingSince = nowMs();
          }
          if (authRoom) {
            authRoom.players = room.players.map((pl) => ({ ...pl }));
            authRoom.status = room.status;
            if (room.status === 'waiting') {
              authRoom.deal = null;
              authRoom.waitingSince = room.waitingSince;
            }
          }
          this.sendSanitizedToRoom(
            {
              id: room.id,
              title: room.sceneName,
              gameType: room.gameType,
              status: room.status,
              players: room.players,
              spectators: 0,
              turnSeat: 0,
              moveCount: 0,
              modeLabel: '',
              chat: [],
            },
            () => ({
              type: 'scene_room_update',
              roomId: room.id,
              gameType: room.gameType,
              sceneMode: room.sceneMode,
              players: room.players,
              maxPlayers: room.maxPlayers,
              status: room.status,
            }),
          );
        }
      }
      this.scheduleSnapshot();
    }

    if (client.sceneRoomID && !this.sceneRooms.has(client.sceneRoomID) && !this.rooms.has(client.sceneRoomID)) {
      client.sceneRoomID = '';
      client.scenePlayerID = '';
    }

    const reqRoomID = jsonString(msg, 'roomId') || client.sceneRoomID;
    let customRoomUpdated = false;
    let customSafeList: Record<string, unknown>[] = [];
    if (reqRoomID && !this.sceneRooms.has(reqRoomID)) {
      const r = this.rooms.get(reqRoomID);
      if (r && !isDefaultSeedRoomID(reqRoomID) && r.status !== 'playing' && r.status !== 'starting') {
        const idx = findLeaving(r.players);
        if (idx >= 0) {
          r.players = r.players.filter((pl, i) => i !== idx && !isSameLeavingPlayer(pl));
          if (client.sceneRoomID === reqRoomID) {
            client.sceneRoomID = '';
            client.scenePlayerID = '';
          }
          if (r.players.length === 0) {
            this.rooms.delete(reqRoomID);
          } else {
            r.players.forEach((pl, i) => {
              pl.seat = i;
            });
            r.status = 'waiting';
            r.deal = null;
            if (!r.waitingSince) r.waitingSince = nowMs();
          }
          customRoomUpdated = true;
          customSafeList = this.buildSanitizedRoomsList();
          this.scheduleSnapshot();
        }
      }
    }

    const msgScene = jsonString(msg, 'sceneMode');
    this.challenges = this.challenges.filter((ch) => {
      if (
        (ch.senderId === leavePID || ch.senderName === leavePName) &&
        (!msgScene || ch.sceneMode === msgScene) &&
        (!ch.acceptedBy || Object.keys(ch.acceptedBy).length === 0)
      ) {
        this.broadcastJSON({
          type: 'challenge_status_update',
          challengeId: ch.id,
          status: 'removed',
          senderId: leavePID,
          senderName: leavePName,
          gameType: ch.gameType,
          sceneMode: ch.sceneMode,
        });
        return false;
      }
      return true;
    });

    if (customRoomUpdated) {
      this.broadcastJSON({
        type: 'room_updated',
        rooms: customSafeList,
      });
    }
    this.broadcastPresenceAndPlayers();
  }

  private handleSceneChat(client: WSConn, msg: Record<string, unknown>): void {
    if (!client.allowChat()) return;
    const safeAudioURL = sanitizeVoiceURL(msg.audioUrl);
    let safeAudio: string | undefined;
    if (!safeAudioURL && typeof msg.audio === 'string' && msg.audio.length > 0 && msg.audio.length <= 450_000) {
      safeAudio = msg.audio;
    }
    const safeText = sanitizeWsText(msg.text, 300);
    if (!safeText && !safeAudio && !safeAudioURL) return;

    const action = jsonString(msg, 'action');
    const isChallenge = action === 'challenge';
    const targetChannel = isChallenge ? 'hall' : jsonString(msg, 'channel') || 'hall';
    const gType = jsonString(msg, 'gameType');
    const sMode = jsonString(msg, 'sceneMode');
    const sName = sanitizeWsText(msg.sceneName, 32);
    const tok = jsonString(msg, 'sessionToken');
    const rawSenderID = jsonString(msg, 'senderId');
    if (tok && rawSenderID) this.verifyWsSession(client, rawSenderID, tok);

    let sender = sanitizeWsText(msg.sender, 24) || '牌友';
    let senderID = rawSenderID;
    let avatar = sanitizeWsText(msg.avatar, 12) || '👑';
    let isBannedSender = false;
    this.storage.WithDBRead((db) => {
      if (client.authenticatedUserID) {
        const prof = db.profiles[client.authenticatedUserID];
        if (prof) {
          if (prof.isBanned) {
            isBannedSender = true;
            return;
          }
          senderID = prof.id;
          if (prof.name) sender = prof.name;
          if (prof.avatar) avatar = prof.avatar;
          return;
        }
      }
      if (senderID === 'BOT-SYSTEM' || (senderID && db.profiles[senderID])) {
        senderID = `P-sock-${client.id}`;
      }
      if (sender.includes('BOT') || sender.includes('牌楼官播')) {
        sender = '牌友';
      }
    });
    if (isBannedSender) return;

    let challengeID = jsonString(msg, 'challengeId');
    const ts = jsonString(msg, 'timestamp') || shanghaiHHMM();

    if (isChallenge && gType && sMode) {
      if (!senderID) senderID = `P-sock-${client.id}`;
      const kept: ActiveChallengeRecord[] = [];
      for (const oldCh of this.challenges) {
        const isSameChallenger =
          oldCh.senderId === senderID ||
          ((!oldCh.senderId || oldCh.senderId.startsWith('P-sock-') || oldCh.senderId === 'P-guest') &&
            (senderID.startsWith('P-sock-') || senderID === 'P-guest') &&
            oldCh.senderName === sender);
        if (isSameChallenger && oldCh.status !== 'cancelled' && oldCh.status !== 'removed') {
          if (oldCh.acceptedBy && Object.keys(oldCh.acceptedBy).length > 0) {
            const newHostID = oldCh.acceptedBy.id;
            const newHostName = oldCh.acceptedBy.name;
            oldCh.senderId = newHostID;
            oldCh.senderName = newHostName;
            oldCh.status = 'transferred';
            oldCh.text = `⚔️ 在【${oldCh.sceneName}】由 [${newHostName}] 继承守擂：“谁来与我一战到底！”`;
            oldCh.acceptedBy = undefined;
            kept.push(oldCh);

            this.broadcastJSON({
              type: 'challenge_status_update',
              challengeId: oldCh.id,
              status: 'transferred',
              newSenderId: newHostID,
              newSenderName: newHostName,
              gameType: oldCh.gameType,
              sceneMode: oldCh.sceneMode,
              sceneName: oldCh.sceneName,
              text: oldCh.text,
            });
            this.broadcastJSON({
              type: 'scene_chat_broadcast',
              gameType: oldCh.gameType,
              sceneMode: oldCh.sceneMode,
              sceneName: oldCh.sceneName,
              channel: 'hall',
              sender: '🤖 牌楼官播 BOT',
              senderId: 'BOT-SYSTEM',
              avatar: '🤖',
              text: `⚔️【擂台过继】牌友 [${sender}] 已移步至新场景，原【${oldCh.sceneName}】战帖已顺位过继由 [${newHostName}] 继承守擂！`,
              action: 'notice',
              timestamp: shanghaiHHMM(),
            });
          } else {
            this.broadcastJSON({
              type: 'challenge_status_update',
              challengeId: oldCh.id,
              status: 'removed',
              senderId: senderID,
              senderName: sender,
              gameType: oldCh.gameType,
              sceneMode: oldCh.sceneMode,
            });
          }
          continue;
        }
        kept.push(oldCh);
      }
      if (!challengeID) challengeID = `ch-${nowMs()}-${randomHex(2)}`;
      const chText = truncateRunes(safeText || '摆下战帖，谁敢来与我一战到底！', 200);
      const newCh: ActiveChallengeRecord = {
        id: challengeID,
        senderId: senderID,
        senderName: sender,
        avatar,
        gameType: gType,
        sceneMode: sMode,
        sceneName: sName || '经典分场',
        text: chText,
        status: 'open',
        timestamp: ts,
        createdAt: nowMs(),
      };
      this.challenges = [newCh, ...kept].slice(0, 30);
    }

    const topCh = this.challenges.slice(0, 10);
    const displayText = safeText || '🎤 [等候室实时语音]';
    const phraseText = sanitizeWsText(msg.phraseText, 200);
    const isVoice = jsonBool(msg, 'voice', false) && Boolean(safeAudio || safeAudioURL || phraseText);
    const pitch = typeof msg.pitch === 'number' ? msg.pitch : 1.0;
    const rate = typeof msg.rate === 'number' ? msg.rate : 1.0;
    const dur = Math.max(0, Math.min(30, jsonInt(msg, 'duration', 0)));

    this.broadcastJSON({
      type: 'scene_chat_broadcast',
      challengeId: challengeID || null,
      gameType: gType,
      sceneMode: sMode,
      sceneName: sName || null,
      channel: targetChannel,
      sender,
      senderId: senderID || null,
      avatar,
      text: displayText,
      voice: isVoice,
      phraseText: phraseText || null,
      roleId: msg.roleId ?? null,
      roleName: sanitizeWsText(msg.roleName, 24) || null,
      pitch,
      rate,
      isFemale: jsonBool(msg, 'isFemale', false),
      audio: safeAudio ?? null,
      audioUrl: safeAudioURL ?? null,
      duration: dur,
      action: action || null,
      targetPlayerId: msg.targetPlayerId ?? null,
      targetPlayerName: sanitizeWsText(msg.targetPlayerName, 24) || null,
      giftAmount: jsonInt(msg, 'giftAmount', 0),
      timestamp: ts,
      activeChallenges: topCh,
    });
  }

  private handleSceneAcceptChallenge(client: WSConn, msg: Record<string, unknown>): void {
    const chID = jsonString(msg, 'challengeId');
    const challengerName = jsonString(msg, 'challengerName');
    const sMode = jsonString(msg, 'sceneMode');
    const gType = jsonString(msg, 'gameType');
    const tok = jsonString(msg, 'sessionToken');
    const rawAcceptorID = jsonString(msg, 'acceptorId');
    if (tok && rawAcceptorID) this.verifyWsSession(client, rawAcceptorID, tok);

    let acceptorID = rawAcceptorID;
    let acceptorName = sanitizeWsText(msg.acceptorName, 24) || '热血牌友';
    let isBannedAcceptor = false;
    let acceptorCoins = 0;
    let acceptorHasProf = false;

    this.storage.WithDBRead((db) => {
      if (client.authenticatedUserID) {
        const prof = db.profiles[client.authenticatedUserID];
        if (prof) {
          if (prof.isBanned) {
            isBannedAcceptor = true;
            return;
          }
          acceptorHasProf = true;
          acceptorCoins = prof.coins;
          acceptorID = prof.id;
          if (prof.name) acceptorName = prof.name;
          return;
        }
      }
      if (acceptorID === 'BOT-SYSTEM' || (acceptorID && db.profiles[acceptorID])) {
        acceptorID = `P-sock-${client.id}`;
      }
    });
    if (isBannedAcceptor) return;

    if (gType && sMode && acceptorHasProf) {
      const reqCoins = getSceneRequiredCoins(gType, sMode);
      if (acceptorCoins < MIN_CONTINUE_COINS || acceptorCoins < reqCoins) {
        client.writeJSON({
          type: 'scene_join_rejected',
          reason: 'insufficient_coins',
          gameType: gType,
          sceneMode: sMode,
          requiredCoins: reqCoins,
          minCoins: MIN_CONTINUE_COINS,
          currentCoins: acceptorCoins,
          text: `您的当前积分不足 (${acceptorCoins}/${reqCoins} 分)，无法应战加入房间！`,
        });
        return;
      }
    }
    if (!acceptorID) acceptorID = 'guest';

    for (const c of this.challenges) {
      if (c.id === chID || (c.senderName === challengerName && c.sceneMode === sMode && c.status === 'open')) {
        c.status = 'accepted';
        c.acceptedBy = { id: acceptorID, name: acceptorName };
        this.broadcastJSON({
          type: 'challenge_status_update',
          challengeId: c.id,
          status: 'accepted',
          acceptedBy: c.acceptedBy,
        });
        break;
      }
    }
    const topCh = this.challenges.slice(0, 10);

    if (gType && sMode) {
      let info = this.presence.get(client.id);
      if (!info) {
        info = { socketId: client.id, gameType: gType, lastSeen: nowMs() };
        this.presence.set(client.id, info);
      }
      info.gameType = gType;
      info.sceneMode = sMode;
      if (acceptorID !== 'guest') {
        info.playerId = acceptorID;
        info.playerName = acceptorName;
      }
      info.lastSeen = nowMs();
      this.broadcastPresenceAndPlayers();
    }

    const sName = sanitizeWsText(msg.sceneName, 32) || '经典分场';
    const cName = sanitizeWsText(challengerName, 24) || '牌友';
    this.broadcastJSON({
      type: 'scene_chat_broadcast',
      gameType: gType,
      sceneMode: sMode,
      sceneName: sName,
      channel: 'hall',
      sender: '🤖 牌楼官播 BOT',
      senderId: 'BOT-SYSTEM',
      avatar: '🤖',
      text: `⚔️【应战捷报】牌友 [${acceptorName}] 已成功响应 [${cName}] 在【${sName}】的擂台战帖，已切入相同桌台！`,
      action: 'notice',
      timestamp: shanghaiHHMM(),
      activeChallenges: topCh,
    });
  }

  private handleRoomCreate(client: WSConn, msg: Record<string, unknown>): void {
    let pID = jsonString(msg, 'playerId');
    const tok = jsonString(msg, 'sessionToken');
    if (tok && pID) this.verifyWsSession(client, pID, tok);
    if (!pID) pID = client.authenticatedUserID;
    if (!pID) pID = `P-${nowMs()}`;

    const gType = jsonString(msg, 'gameType') || 'yansan';
    const sModeReq = jsonString(msg, 'sceneMode');
    const reqCoins = Math.max(MIN_CONTINUE_COINS, getSceneRequiredCoins(gType, sModeReq));

    let rejected = false;
    let insufficientCoins = false;
    let currentCoins = jsonInt(msg, 'coins', 2000);
    this.storage.WithDBRead((db) => {
      const prof = db.profiles[pID];
      if (prof) {
        if (prof.isBanned || client.authenticatedUserID !== prof.id) {
          rejected = true;
          return;
        }
        currentCoins = prof.coins;
        if (prof.coins < MIN_CONTINUE_COINS || prof.coins < reqCoins) {
          insufficientCoins = true;
        }
      }
    });
    if (rejected) {
      client.writeJSON({
        type: 'room_create_rejected',
        reason: 'invalid_session',
        error: '登录会话已失效，请重新登录后再建房',
      });
      return;
    }
    if (!insufficientCoins && typeof msg.coins === 'number' && (currentCoins < MIN_CONTINUE_COINS || currentCoins < reqCoins)) {
      insufficientCoins = true;
    }
    if (insufficientCoins) {
      client.writeJSON({
        type: 'room_create_rejected',
        reason: 'insufficient_coins',
        gameType: gType,
        sceneMode: sModeReq,
        requiredCoins: reqCoins,
        minCoins: MIN_CONTINUE_COINS,
        currentCoins,
        error: `您的可用积分不足 (${currentCoins}/${reqCoins} 分)，最低需 ${MIN_CONTINUE_COINS} 分且达到本场准入要求方可建房！`,
      });
      return;
    }

    const id = `RM-${207 + cryptoIntn(800)}`;
    const cleanPass = truncateRunes(jsonString(msg, 'passcode').trim(), 6);
    const pName = sanitizeWsText(msg.playerName, 24) || '茗局雅客';
    const title = sanitizeWsText(msg.title, 40) || `${pName}的牌局`;
    const modeLabel = cleanPass ? '私密口令牌桌' : '实时 WebSocket 牌桌';
    const passNote = cleanPass ? '（已设私密口令）' : '';
    const maxP = resolveSceneMaxPlayers(gType, sModeReq, jsonInt(msg, 'maxPlayers', 0));
    const now = nowMs();

    const newRoom: RoomState = {
      id,
      title,
      gameType: gType,
      sceneMode: sModeReq,
      maxPlayers: maxP,
      status: 'waiting',
      hasPasscode: Boolean(cleanPass),
      passcode: cleanPass,
      players: [{ id: pID, userId: client.authenticatedUserID, name: pName, avatar: '👑', coins: currentCoins, rating: 1900, seat: 0, socketId: client.id }],
      spectators: 1,
      turnSeat: 0,
      moveCount: 0,
      modeLabel,
      chat: [
        {
          id: `c-${now}`,
          sender: '系统司仪',
          text: `房间 ${id} 已建立${passNote}，欢迎各路牌友入席！`,
          timestamp: shanghaiHHMM(now),
        },
      ],
      boardState: createDefaultBoardState(id, gType),
      createdAt: now,
      waitingSince: now,
    };

    if (client.sceneRoomID && client.sceneRoomID !== id) {
      this.releaseClientWaitingSeat(client, client.sceneRoomID, pID);
    }
    this.rooms.set(id, newRoom);
    client.sceneRoomID = id;
    client.scenePlayerID = pID;
    const safeList = this.buildSanitizedRoomsList();
    this.scheduleSnapshot();

    const info = this.presence.get(client.id);
    if (info) {
      info.gameType = gType;
      info.sceneMode = sModeReq;
      info.playerId = pID;
      info.playerName = pName;
      info.lastSeen = now;
    }

    this.broadcastJSON({
      type: 'room_created',
      room: buildSanitizedRoomMap(newRoom, -1),
      rooms: safeList,
    });
    this.broadcastPresenceAndPlayers();
  }

  private handleRoomJoin(client: WSConn, msg: Record<string, unknown>): void {
    const tok = jsonString(msg, 'sessionToken');
    const rawPID = jsonString(msg, 'playerId');
    if (tok && rawPID) this.verifyWsSession(client, rawPID, tok);
    let pID = rawPID || client.authenticatedUserID;
    let hadProfile = false;
    let profCoins = jsonInt(msg, 'coins', 2000);
    const hasExplicitMsgCoins = typeof msg.coins === 'number';

    if (pID) {
      let rejectedReason = '';
      let rejectedErr = '';
      this.storage.WithDBRead((db) => {
        const prof = db.profiles[pID];
        if (prof) {
          if (prof.isBanned) {
            rejectedReason = 'banned';
            rejectedErr = '该账号已被管理员封禁';
          } else if (client.authenticatedUserID !== prof.id) {
            rejectedReason = 'invalid_session';
            rejectedErr = '登录会话已失效，请重新登录后再入座';
          } else {
            hadProfile = true;
            profCoins = prof.coins;
          }
        }
      });
      if (rejectedReason) {
        client.writeJSON({
          type: 'room_join_rejected',
          roomId: jsonString(msg, 'roomId'),
          reason: rejectedReason,
          error: rejectedErr,
        });
        return;
      }
    }

    const roomID = jsonString(msg, 'roomId');
    const room = this.rooms.get(roomID);
    if (!room) {
      client.writeJSON({
        type: 'room_join_rejected',
        roomId: roomID,
        reason: 'room_not_found',
        error: '目标房间不存在或已解散',
      });
      return;
    }
    if (room.passcode && jsonString(msg, 'passcode').trim() !== room.passcode) {
      client.writeJSON({
        type: 'room_join_rejected',
        roomId: roomID,
        reason: 'invalid_passcode',
        error: '私密房间口令不正确，请核对后再试',
      });
      return;
    }

    const pName = sanitizeWsText(msg.playerName, 24) || '牌友';
    const hadPID = Boolean(pID);
    if (!pID) pID = `P-${nowMs()}`;
    const rating = jsonInt(msg, 'rating', 1900);

    const maxP = resolveSceneMaxPlayers(room.gameType, room.sceneMode || '', room.maxPlayers || 0);
    room.maxPlayers = maxP;
    const isEightSSS = isEightPlayerShisanshui(room.gameType, room.sceneMode || '', maxP);
    const humans = filterHumanPlayers(room.players);

    const existingIdx = room.players.findIndex(
      (p) => p.id === pID || (p.originalId && p.originalId === pID) || (!hadPID && !p.id && p.name === pName),
    );
    const reqCoins = Math.max(MIN_CONTINUE_COINS, getSceneRequiredCoins(room.gameType, room.sceneMode || ''));
    let joinedSeat = -1;
    let newlyStartedFullRoom = false;

    if (existingIdx === -1) {
      if ((hadProfile || hasExplicitMsgCoins) && (profCoins < MIN_CONTINUE_COINS || profCoins < reqCoins)) {
        const errMsg =
          profCoins < MIN_CONTINUE_COINS
            ? `您的当前积分（${profCoins} 分）低于 ${MIN_CONTINUE_COINS} 分，无法加入房间（本场准入 ${reqCoins} 分）！`
            : `您的可用积分不足 (${profCoins}/${reqCoins} 分)，无法加入房间！`;
        client.writeJSON({
          type: 'room_join_rejected',
          roomId: roomID,
          gameType: room.gameType,
          sceneMode: room.sceneMode,
          reason: 'insufficient_coins',
          requiredCoins: reqCoins,
          minCoins: MIN_CONTINUE_COINS,
          currentCoins: profCoins,
          error: errMsg,
        });
        return;
      }
      const isEnded = room.status === 'finished' || room.boardState?.phase === 'ended';
      const isInGame = room.status === 'starting' || room.status === 'playing' || isEnded;
      if (isInGame && !(isEightSSS && room.status === 'playing' && humans.length < maxP)) {
        client.writeJSON({
          type: 'room_join_rejected',
          roomId: roomID,
          reason: 'game_in_progress',
          error: '该房间对局已开始，无法中途加入！',
        });
        return;
      }
      if (humans.length >= maxP) {
        client.writeJSON({
          type: 'room_join_rejected',
          roomId: roomID,
          reason: 'room_full',
          error: `该房间已满员 (${humans.length}/${maxP})，无法继续加入！`,
        });
        return;
      }
      const usedSeats = new Set(room.players.map((pl) => pl.seat));
      let freeSeat = 0;
      while (usedSeats.has(freeSeat) && freeSeat < maxP) freeSeat++;
      room.players.push({
        id: pID,
        userId: client.authenticatedUserID,
        name: pName,
        avatar: '👑',
        coins: profCoins,
        rating,
        seat: freeSeat,
        socketId: client.id,
      });
      joinedSeat = freeSeat;

      if (room.players.length >= maxP && room.status === 'waiting') {
        room.players.sort((a, b) => a.seat - b.seat);
        room.players.forEach((pl, i) => {
          pl.seat = i;
          pl.isReady = false;
          pl.isDisconnected = false;
          pl.disconnectedAt = 0;
          pl.isAutoManaged = false;
          if (pl.id === pID || pl.socketId === client.id) joinedSeat = i;
        });
        const now = nowMs();
        room.status = 'playing';
        room.waitingSince = 0;
        room.settlementExpiresAt = 0;
        room.moveCount = 0;
        room.roundIndex = (room.roundIndex || 0) + 1;
        room.coinsSettledKey = '';
        room.lastTurnTs = now;

        let freshDeal: RoomDeal;
        if (room.gameType === 'shisanshui') freshDeal = createShisanshuiDeal(room.sceneMode || '', maxP);
        else if (room.gameType === 'mahjong') freshDeal = createMahjongDeal(room.sceneMode || '', room.lastWinnerSeat);
        else freshDeal = createYansanDeal(room.sceneMode || '');

        if (!freshDeal.dealId) freshDeal.dealId = `${room.gameType}-${randomHex(4)}`;
        if (room.gameType === 'yansan' && freshDeal.seatCards) {
          freshDeal.initialSeatCards = [0, 1, 2, 3].map((s) => [...(freshDeal.seatCards![s] || [])]);
        }
        room.deal = freshDeal;
        room.turnSeat = freshDeal.starterSeat ?? 0;

        const defaultBoard = createDefaultBoardState(room.id, room.gameType);
        if (room.gameType === 'yansan') {
          defaultBoard.turnSeat = freshDeal.starterSeat ?? 0;
          defaultBoard.extraState = {
            ...defaultBoard.extraState,
            hasPassedSeats: [false, false, false, false],
            seatPlayedCards: [[], [], [], []],
            playHistory: [],
            isQiangGongActive: false,
            qiangGongSeat: null,
          };
        } else if (room.gameType === 'mahjong') {
          const dSeat = freshDeal.dealerSeat ?? 0;
          defaultBoard.seatKongScores = [0, 0, 0, 0];
          defaultBoard.turnSeat = dSeat;
          room.turnSeat = dSeat;
          defaultBoard.extraState = {
            ...defaultBoard.extraState,
            kongHistory: [],
            claimWindow: null,
            wallRemaining: (freshDeal.remainingWall || []).length,
          };
          defaultBoard.handsCount = [0, 1, 2, 3].map((s) => {
            const l = freshDeal.mahjongSeatCards?.[s]?.length ?? 0;
            if (l > 0) return l;
            return s === dSeat ? 14 : 13;
          });
        } else if (room.gameType === 'shisanshui' && maxP === 8) {
          defaultBoard.handsCount = [13, 13, 13, 13, 13, 13, 13, 13];
        }
        room.boardState = defaultBoard;
        newlyStartedFullRoom = true;
      }
    } else {
      if (!this.canActOnSeat(client, room.players[existingIdx])) {
        client.writeJSON({
          type: 'room_join_rejected',
          roomId: roomID,
          reason: 'seat_in_use',
          error: '该座位当前正在其他连接中使用，无法强行接管！',
        });
        return;
      }
      const isEnded = room.status === 'finished' || room.boardState?.phase === 'ended';
      room.players[existingIdx].socketId = client.id;
      room.players[existingIdx].isDisconnected = false;
      room.players[existingIdx].disconnectedAt = 0;
      joinedSeat = room.players[existingIdx].seat;
      if (!isEnded) {
        room.players[existingIdx].isAutoManaged = false;
        if (room.boardState?.autoManagedSeats) {
          delete room.boardState.autoManagedSeats[joinedSeat];
        }
      }
    }

    if (client.sceneRoomID && client.sceneRoomID !== room.id) {
      this.releaseClientWaitingSeat(client, client.sceneRoomID, pID);
    }
    client.sceneRoomID = room.id;
    client.scenePlayerID = pID;

    const safeRoomForJoined = buildSanitizedRoomMap(room, joinedSeat);
    const safeDealForJoined = sanitizeDealForSeat(room.deal, joinedSeat);
    const safeRoomPublic = buildSanitizedRoomMap(room, -1);
    const safeList = this.buildSanitizedRoomsList();

    if (newlyStartedFullRoom && room.deal) {
      this.sendSanitizedToRoom(room, (seat, player) => {
        const m: Record<string, unknown> = {
          type: 'scene_room_started',
          roomId: room.id,
          gameType: room.gameType,
          sceneMode: room.sceneMode,
          players: room.players,
          maxPlayers: maxP,
          deal: sanitizeDealForSeat(room.deal, seat),
          turnSeat: room.turnSeat,
          boardState: sanitizeBoardStateForSeat(room.boardState, room.gameType, seat),
          status: 'playing',
          lockGameLaunch: true,
          forceReset: true,
          timestamp: nowMs(),
        };
        if (seat >= 0) m.assignedSeat = seat;
        if (player.id) m.assignedPlayerId = player.id;
        return m;
      });
    }
    this.scheduleSnapshot();

    const info = this.presence.get(client.id);
    if (info) {
      info.gameType = room.gameType;
      info.sceneMode = room.sceneMode;
      info.playerId = pID;
      info.playerName = pName;
      info.lastSeen = nowMs();
    }

    const ackPayload: Record<string, unknown> = {
      type: 'room_join_ack',
      room: safeRoomForJoined,
      rooms: safeList,
      assignedPlayerId: pID,
    };
    if (joinedSeat >= 0) ackPayload.assignedSeat = joinedSeat;
    if (safeDealForJoined) ackPayload.deal = safeDealForJoined;
    client.writeJSON(ackPayload);

    this.broadcastJSON({
      type: 'room_updated',
      room: safeRoomPublic,
      rooms: safeList,
    });
    this.broadcastPresenceAndPlayers();
  }

  private handleRoomLeave(client: WSConn, msg: Record<string, unknown>): void {
    const roomID = jsonString(msg, 'roomId') || client.sceneRoomID;
    const pID = jsonString(msg, 'playerId') || client.scenePlayerID;
    let room = this.rooms.get(roomID);
    if (!room) return;
    if (room.spectators > 0) room.spectators--;

    if (!isDefaultSeedRoomID(roomID) && room.status !== 'playing' && room.status !== 'starting') {
      room.players = room.players.filter(
        (pl) =>
          !(
            (pl.socketId && pl.socketId === client.id) ||
            (pID && (pl.id === pID || pl.originalId === pID) && this.canActOnSeat(client, pl))
          ),
      );
      if (client.sceneRoomID === roomID) {
        client.sceneRoomID = '';
        client.scenePlayerID = '';
      }
      if (room.players.length === 0) {
        this.rooms.delete(roomID);
        this.sceneRooms.delete(roomID);
        room = undefined;
      } else {
        room.players.forEach((pl, i) => {
          pl.seat = i;
        });
        if (!room.waitingSince) room.waitingSince = nowMs();
      }
      this.scheduleSnapshot();
    }

    this.broadcastJSON({
      type: 'room_updated',
      room: buildSanitizedRoomMap(room, -1),
      rooms: this.buildSanitizedRoomsList(),
    });
    this.broadcastPresenceAndPlayers();
  }

  private handleRoomReconnect(client: WSConn, msg: Record<string, unknown>): void {
    const tok = jsonString(msg, 'sessionToken');
    const rawPID = jsonString(msg, 'playerId');
    if (tok && rawPID) this.verifyWsSession(client, rawPID, tok);
    const roomID = jsonString(msg, 'roomId');
    const room = this.rooms.get(roomID);
    if (!room) {
      client.writeJSON({
        type: 'reconnect_ack',
        failed: true,
        reason: 'room_not_found',
        roomId: roomID,
      });
      return;
    }

    const pID = rawPID || client.authenticatedUserID || client.scenePlayerID;
    const pName = jsonString(msg, 'playerName');
    let matchedIdx = room.players.findIndex(
      (p) => p.socketId === client.id || (pID && (p.id === pID || p.originalId === pID || p.userId === pID)),
    );
    if (matchedIdx === -1 && !pID && pName) {
      matchedIdx = room.players.findIndex((p) => p.name === pName);
    }

    let seat = -1;
    if (matchedIdx >= 0) {
      const matched = room.players[matchedIdx];
      let invalid = false;
      this.storage.WithDBRead((db) => {
        const prof = db.profiles[matched.id] || (matched.userId ? db.profiles[matched.userId] : undefined);
        if (prof) {
          if (prof.isBanned) {
            invalid = true;
            return;
          }
          if (client.authenticatedUserID !== prof.id && (!tok || !prof.sessionToken || !safeTokenEqual(prof.sessionToken, tok))) {
            invalid = true;
          }
        }
      });
      if (!invalid && !this.canActOnSeat(client, matched)) invalid = true;
      if (invalid) {
        client.writeJSON({ type: 'reconnect_ack', failed: true, reason: 'invalid_session' });
        return;
      }
      const isEnded = room.status === 'finished' || room.boardState?.phase === 'ended';
      matched.socketId = client.id;
      matched.isDisconnected = false;
      matched.disconnectedAt = 0;
      if (!isEnded) {
        matched.isAutoManaged = false;
        if (room.boardState?.autoManagedSeats) {
          delete room.boardState.autoManagedSeats[matched.seat];
        }
      }
      client.sceneRoomID = room.id;
      client.scenePlayerID = matched.id;
      seat = matched.seat;
    }

    const roomPayload = buildSanitizedRoomMap(room, seat)!;
    roomPayload.deal = sanitizeDealForSeat(room.deal, seat);
    client.writeJSON({
      type: 'reconnect_ack',
      room: roomPayload,
      boardState: sanitizeBoardStateForSeat(room.boardState, room.gameType, seat),
      serverTs: nowMs(),
    });
  }

  private handleRequestGameDeal(client: WSConn, msg: Record<string, unknown>): void {
    const roomID = jsonString(msg, 'roomId');
    const r = this.rooms.get(roomID);
    const sr = this.sceneRooms.get(roomID);
    let deal: RoomDeal | null | undefined;
    let gType = '';
    let sMode = '';
    let players: ScenePlayer[] = [];

    if (r) {
      if (!r.deal) {
        if (r.status === 'waiting') return;
        if (r.gameType === 'shisanshui') r.deal = createShisanshuiDeal(r.sceneMode || '', r.maxPlayers || 4);
        else if (r.gameType === 'mahjong') r.deal = createMahjongDeal(r.sceneMode || '', r.lastWinnerSeat);
        else r.deal = createYansanDeal(r.sceneMode || '');
      }
      deal = r.deal;
      gType = r.gameType;
      sMode = r.sceneMode || '';
      players = r.players;
    } else if (sr) {
      if (!sr.deal) {
        if (sr.status === 'waiting') return;
        if (sr.gameType === 'shisanshui') sr.deal = createShisanshuiDeal(sr.sceneMode, sr.maxPlayers);
        else if (sr.gameType === 'mahjong') sr.deal = createMahjongDeal(sr.sceneMode, sr.lastWinnerSeat);
        else sr.deal = createYansanDeal(sr.sceneMode);
      }
      deal = sr.deal;
      gType = sr.gameType;
      sMode = sr.sceneMode;
      players = sr.players;
    } else {
      return;
    }

    const pID = jsonString(msg, 'playerId') || client.authenticatedUserID || client.scenePlayerID;
    let seat = -1;
    let matchedPlayerID = '';
    for (const pl of players) {
      const isMatch =
        pl.socketId === client.id ||
        (((pID && (pl.id === pID || pl.originalId === pID || pl.userId === pID)) ||
          (client.authenticatedUserID &&
            (pl.id === client.authenticatedUserID || pl.userId === client.authenticatedUserID))) &&
          this.canActOnSeat(client, pl));
      if (isMatch) {
        seat = pl.seat;
        matchedPlayerID = pl.id;
        break;
      }
    }

    const resp: Record<string, unknown> = {
      type: 'game_deal',
      roomId: roomID,
      gameType: gType,
      sceneMode: sMode,
      players,
      deal: sanitizeDealForSeat(deal, seat),
    };
    if (seat >= 0) resp.assignedSeat = seat;
    if (matchedPlayerID) resp.assignedPlayerId = matchedPlayerID;
    client.writeJSON(resp);
  }

  private handleGameMove(client: WSConn, msg: Record<string, unknown>): void {
    const targetRoomID = jsonString(msg, 'roomId');
    let room = this.rooms.get(targetRoomID);
    if (!room) {
      const sr = this.sceneRooms.get(targetRoomID);
      if (sr) {
        room = {
          id: sr.id,
          title: sr.sceneName,
          gameType: sr.gameType,
          sceneMode: sr.sceneMode,
          maxPlayers: sr.maxPlayers,
          status: sr.status,
          players: sr.players,
          spectators: 0,
          turnSeat: 0,
          moveCount: 0,
          modeLabel: '',
          chat: [],
          roundIndex: sr.roundIndex,
          deal: sr.deal,
          boardState: createDefaultBoardState(sr.id, sr.gameType),
        };
        this.rooms.set(targetRoomID, room);
      }
    }
    if (!room) return;

    const evt = (msg.event as Record<string, unknown> | undefined) || {};
    const payloadMap = (msg.payload as Record<string, unknown> | undefined) || {};
    const merged: Record<string, unknown> = { ...evt, ...payloadMap };
    const action = jsonString(merged, 'action') || 'play';

    let requestedSeat = jsonInt(msg, 'seat', -1);
    if (requestedSeat < 0) requestedSeat = jsonInt(evt, 'seat', -1);
    if (requestedSeat < 0) requestedSeat = jsonInt(merged, 'seat', 0);

    const wsPlayerID = client.authenticatedUserID || client.scenePlayerID;
    const senderPlayer = room.players.find(
      (pl) => (pl.socketId && pl.socketId === client.id) || (pl.id && wsPlayerID && pl.id === wsPlayerID),
    );

    const mutating = new Set([
      'play',
      'pass',
      'draw',
      'discard',
      'peng',
      'gang',
      'hu',
      'draw_stalemate',
      'finish',
      'qianggong',
      'surrender',
      'shisanshui_submit_hand',
    ]);
    if (!senderPlayer && mutating.has(action)) return;

    const seat = senderPlayer ? senderPlayer.seat : requestedSeat;
    if (!room.boardState) room.boardState = createDefaultBoardState(room.id, room.gameType);
    const bs = room.boardState;
    if (bs.phase === 'ended' && mutating.has(action)) return;

    if (action === 'set_auto_host') {
      if (!senderPlayer) return;
      const isAuto =
        typeof merged.isAutoManaged === 'boolean'
          ? merged.isAutoManaged
          : typeof merged.isAutoHost === 'boolean'
            ? merged.isAutoHost
            : false;
      for (const pl of room.players) {
        if (pl.seat === seat) {
          pl.isAutoManaged = isAuto;
          break;
        }
      }
      const sr = this.sceneRooms.get(room.id);
      if (sr) {
        for (const pl of sr.players) {
          if (pl.seat === seat) {
            pl.isAutoManaged = isAuto;
            break;
          }
        }
      }
      if (!bs.autoManagedSeats) bs.autoManagedSeats = {};
      bs.autoManagedSeats[seat] = isAuto;
      if (isAuto && room.turnSeat === seat) room.lastTurnTs = nowMs() - 2000;

      this.sendSanitizedToRoom(room, (rSeat) => {
        const ev = {
          action: 'set_auto_host',
          seat,
          absSeat: seat,
          isAutoManaged: isAuto,
          isAutoHost: isAuto,
        };
        return {
          type: 'game_event',
          roomId: room!.id,
          seat,
          event: ev,
          payload: ev,
          boardState: sanitizeBoardStateForSeat(bs, room!.gameType, rSeat),
        };
      });
      return;
    }

    if (room.gameType === 'mahjong') {
      handleMahjongGameMove(this, client, room, seat, action, merged);
      return;
    }
    if (room.gameType === 'yansan') {
      handleYansanGameMove(this, client, room, seat, action, merged);
      return;
    }
    if (action === 'shisanshui_submit_hand') {
      handleShisanshuiGameMove(this, client, room, seat, merged);
      return;
    }
  }

  private handleRoomChat(client: WSConn, msg: Record<string, unknown>): void {
    if (!client.allowChat()) return;
    const targetRoomID = jsonString(msg, 'roomId') || 'RM-202';
    const audioURLPtr = sanitizeVoiceURL(msg.audioUrl);
    let audioPtr: string | undefined;
    if (!audioURLPtr && typeof msg.audio === 'string' && msg.audio.length > 0 && msg.audio.length <= 450_000) {
      audioPtr = msg.audio;
    }
    let safeText = sanitizeWsText(msg.text, 120);
    if (!safeText && !audioPtr && !audioURLPtr) return;
    if (!safeText && (audioPtr || audioURLPtr)) safeText = '🎤 [牌桌实时语音]';

    const tok = jsonString(msg, 'sessionToken');
    const rawSenderID = jsonString(msg, 'senderId');
    if (tok && rawSenderID) this.verifyWsSession(client, rawSenderID, tok);

    let sender = sanitizeWsText(msg.sender, 24) || '牌友';
    let avatar = sanitizeWsText(msg.avatar, 12) || '👤';
    let resolvedSID = rawSenderID;
    let isBannedSender = false;
    this.storage.WithDBRead((db) => {
      if (client.authenticatedUserID) {
        const prof = db.profiles[client.authenticatedUserID];
        if (prof) {
          if (prof.isBanned) {
            isBannedSender = true;
            return;
          }
          resolvedSID = prof.id;
          if (prof.name) sender = prof.name;
          if (prof.avatar) avatar = prof.avatar;
          return;
        }
      }
      if (resolvedSID === 'BOT-SYSTEM' || (resolvedSID && db.profiles[resolvedSID])) {
        resolvedSID = `P-sock-${client.id}`;
      }
      if (sender.includes('BOT') || sender.includes('牌楼官播')) {
        sender = '牌友';
      }
    });
    if (isBannedSender) return;

    const dur = Math.max(0, Math.min(30, jsonInt(msg, 'duration', 0)));
    const prop = jsonString(msg, 'prop') || undefined;
    const targetSeat = typeof msg.targetSeat === 'number' ? Math.trunc(msg.targetSeat) : undefined;

    const chatMsg: RoomChatMessage = {
      id: `chat-${nowMs()}-${randomHex(2)}`,
      sender,
      senderId: resolvedSID || undefined,
      avatar,
      text: safeText,
      prop,
      targetSeat,
      voice: jsonBool(msg, 'voice', false) && Boolean(audioPtr || audioURLPtr),
      audio: audioPtr,
      audioUrl: audioURLPtr || undefined,
      duration: dur,
      timestamp: shanghaiHHMM(),
    };

    const room = this.rooms.get(targetRoomID);
    if (room) {
      if (room.chat.length >= 50) room.chat = [...room.chat.slice(-49), chatMsg];
      else room.chat.push(chatMsg);
      this.sendSanitizedToRoom(room, () => ({
        type: 'chat_broadcast',
        roomId: targetRoomID,
        message: chatMsg,
      }));
      return;
    }

    this.broadcastJSON({
      type: 'chat_broadcast',
      roomId: targetRoomID,
      message: chatMsg,
    });
  }
}

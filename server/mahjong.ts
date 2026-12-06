import { cryptoIntn, cryptoShuffle } from './security.ts';
import type { EngineHubBridge } from './yansan.ts';
import {
  type AuthoritativeBoardState,
  type MahjongClaimWindow,
  type MahjongKongRecord,
  type MahjongMeld,
  type MahjongTile,
  type RoomDeal,
  type RoomState,
  isBotLikePlayer,
  maskHiddenMahjongTile,
  nowMs,
  randomHex,
  sanitizeBoardStateForSeat,
} from './types.ts';

export function isHongzhong(t: MahjongTile): boolean {
  return t.type === 'zi' && (t.value === 5 || t.text === '红中' || Boolean(t.isRedDragon));
}

export function isMahjongTileMatch(a: MahjongTile, b: MahjongTile): boolean {
  return a.type === b.type && a.value === b.value;
}

export function isYiWuJiuMa(t: MahjongTile): boolean {
  if (isHongzhong(t)) return true;
  if (t.type === 'zi') return t.value === 1 || t.value === 5 || t.text === '东风' || t.text === '红中';
  return t.value === 1 || t.value === 5 || t.value === 9;
}

export function sortMahjongTiles(tiles: MahjongTile[]): MahjongTile[] {
  const order: Record<string, number> = { wan: 0, tiao: 1, tong: 2, zi: 3 };
  return [...tiles].sort((a, b) => {
    const oa = order[a.type] ?? 9;
    const ob = order[b.type] ?? 9;
    if (oa !== ob) return oa - ob;
    return a.value - b.value;
  });
}

export function createMahjongDeal(sceneMode: string, designatedDealer?: number | null): RoomDeal {
  const numNames = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const typeNames: Record<string, string> = { wan: '万', tiao: '条', tong: '筒' };
  const ziNames = ['', '东风', '南风', '西风', '北风', '红中', '发财', '白板'];
  const colors: Record<string, string> = { wan: '#DC2626', tiao: '#16A34A', tong: '#2563EB', zi: '#78350F' };

  const pool: MahjongTile[] = [];
  for (const t of ['wan', 'tiao', 'tong']) {
    for (let v = 1; v <= 9; v++) {
      for (let k = 0; k < 4; k++) {
        pool.push({
          id: `${t}-${v}-${k}`,
          type: t,
          value: v,
          text: `${numNames[v]}${typeNames[t]}`,
          color: colors[t],
        });
      }
    }
  }
  for (let v = 1; v <= 7; v++) {
    for (let k = 0; k < 4; k++) {
      pool.push({
        id: `zi-${v}-${k}`,
        type: 'zi',
        value: v,
        text: ziNames[v],
        color: v === 5 ? '#DC2626' : colors.zi,
        isRedDragon: v === 5,
      });
    }
  }
  cryptoShuffle(pool);

  const d1 = 1 + cryptoIntn(6);
  const d2 = 1 + cryptoIntn(6);
  let dealerSeat = (d1 + d2 - 1) % 4;
  if (designatedDealer !== undefined && designatedDealer !== null && designatedDealer >= 0 && designatedDealer < 4) {
    dealerSeat = designatedDealer;
  }

  let offset = 0;
  const seatCards: Record<number, MahjongTile[]> = {};
  for (let step = 0; step < 4; step++) {
    const s = (dealerSeat + step) % 4;
    const cnt = s === dealerSeat ? 14 : 13;
    seatCards[s] = sortMahjongTiles(pool.slice(offset, offset + cnt));
    offset += cnt;
  }
  const wall = pool.slice(53);

  return {
    gameType: 'mahjong',
    sceneMode,
    dealId: `mj-deal-${nowMs() & 0x7fffffff}-${randomHex(3)}`,
    dealerSeat,
    starterSeat: dealerSeat,
    dice: { d1, d2, sum: d1 + d2 },
    mahjongSeatCards: seatCards,
    remainingWall: wall,
    wallCount: wall.length,
    createdAt: nowMs(),
  };
}

function mjTileKey(t: string, v: number): string {
  return `${t}_${v}`;
}

function parseMJTileKey(k: string): { type: string; value: number } {
  const idx = k.indexOf('_');
  if (idx <= 0) return { type: k, value: 0 };
  return { type: k.slice(0, idx), value: parseInt(k.slice(idx + 1), 10) || 0 };
}

function checkMeldsOnly(m: Map<string, number>, wildcards: number): boolean {
  const keys = Array.from(m.entries())
    .filter(([, cnt]) => cnt > 0)
    .map(([k]) => k)
    .sort();
  if (keys.length === 0) return wildcards % 3 === 0;

  const k = keys[0];
  const { type, value } = parseMJTileKey(k);
  const cur = m.get(k) ?? 0;

  if (cur >= 3) {
    m.set(k, cur - 3);
    if (checkMeldsOnly(m, wildcards)) { m.set(k, cur); return true; }
    m.set(k, cur);
  }
  if (cur >= 2 && wildcards >= 1) {
    m.set(k, cur - 2);
    if (checkMeldsOnly(m, wildcards - 1)) { m.set(k, cur); return true; }
    m.set(k, cur);
  }
  if (cur >= 1 && wildcards >= 2) {
    m.set(k, cur - 1);
    if (checkMeldsOnly(m, wildcards - 2)) { m.set(k, cur); return true; }
    m.set(k, cur);
  }

  if (type !== 'zi') {
    const k2 = mjTileKey(type, value + 1);
    const k3 = mjTileKey(type, value + 2);
    const c2 = m.get(k2) ?? 0;
    const c3 = m.get(k3) ?? 0;
    if (cur >= 1 && c2 >= 1 && c3 >= 1) {
      m.set(k, cur - 1); m.set(k2, c2 - 1); m.set(k3, c3 - 1);
      if (checkMeldsOnly(m, wildcards)) { m.set(k, cur); m.set(k2, c2); m.set(k3, c3); return true; }
      m.set(k, cur); m.set(k2, c2); m.set(k3, c3);
    }
    if (wildcards >= 1) {
      if (cur >= 1 && c2 >= 1) {
        m.set(k, cur - 1); m.set(k2, c2 - 1);
        if (checkMeldsOnly(m, wildcards - 1)) { m.set(k, cur); m.set(k2, c2); return true; }
        m.set(k, cur); m.set(k2, c2);
      }
      if (cur >= 1 && c3 >= 1) {
        m.set(k, cur - 1); m.set(k3, c3 - 1);
        if (checkMeldsOnly(m, wildcards - 1)) { m.set(k, cur); m.set(k3, c3); return true; }
        m.set(k, cur); m.set(k3, c3);
      }
    }
  }
  return false;
}

function decomposeMahjongMelds(normalTiles: MahjongTile[], wildcards: number): boolean {
  const m = new Map<string, number>();
  for (const t of normalTiles) {
    const k = mjTileKey(t.type, t.value);
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  const keys = Array.from(m.keys()).sort();
  for (const pk of keys) {
    const cnt = m.get(pk) ?? 0;
    if (cnt >= 2) {
      m.set(pk, cnt - 2);
      if (checkMeldsOnly(m, wildcards)) return true;
      m.set(pk, cnt);
    }
    if (cnt >= 1 && wildcards >= 1) {
      m.set(pk, cnt - 1);
      if (checkMeldsOnly(m, wildcards - 1)) return true;
      m.set(pk, cnt);
    }
  }
  if (wildcards >= 2 && checkMeldsOnly(m, wildcards - 2)) return true;
  return false;
}

export function checkMahjongWin(
  tiles: MahjongTile[],
  isHongzhongMode: boolean,
): { win: boolean; desc: string; fan: number } {
  if (!tiles || tiles.length % 3 !== 2) return { win: false, desc: '', fan: 0 };
  let hzCount = 0;
  const normalTiles: MahjongTile[] = [];
  for (const t of tiles) {
    if (isHongzhongMode && isHongzhong(t)) hzCount++;
    else normalTiles.push(t);
  }
  if (isHongzhongMode && hzCount >= 4) {
    return { win: true, desc: '【四红中直接天胡满贯】', fan: 8 };
  }
  if (tiles.length === 14) {
    const counts = new Map<string, number>();
    for (const t of normalTiles) {
      const k = mjTileKey(t.type, t.value);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    let pairs = 0;
    let singles = 0;
    for (const cnt of counts.values()) {
      pairs += Math.floor(cnt / 2);
      if (cnt % 2 === 1) singles++;
    }
    const minS = Math.min(hzCount, singles);
    const remHz = Math.max(0, hzCount - singles);
    if (pairs + minS + Math.floor(remHz / 2) >= 7) {
      return { win: true, desc: '【七对自摸】', fan: 4 };
    }
  }
  if (decomposeMahjongMelds(normalTiles, hzCount)) {
    let isQing = true;
    if (normalTiles.length > 0) {
      const ft = normalTiles[0].type;
      if (ft === 'zi' || normalTiles.some((t) => t.type !== ft)) isQing = false;
    }
    if (isQing) return { win: true, desc: '【清一色自摸大胡】', fan: 6 };
    return { win: true, desc: '【自摸和牌】', fan: 2 };
  }
  return { win: false, desc: '', fan: 0 };
}

export interface MahjongSettlementResult {
  winnerSeat: number;
  winningHand: MahjongTile[];
  winningMelds: MahjongTile[][];
  maCount: number;
  maTiles: MahjongTile[];
  hitMaCount: number;
  payoutPerOpponent: number;
  isFourHongzhong: boolean;
  isFourHz: boolean;
  netCoinsPerSeat: number[];
  seatKongScores: number[];
}

export function computeMahjongSettlement(
  winnerSeat: number,
  winningHand: MahjongTile[],
  melds: MahjongMeld[],
  remainingWall: MahjongTile[],
  sceneMode: string,
  seatKongScores: number[],
  isFourHzOverride?: boolean,
  maTilesOverride?: MahjongTile[],
): MahjongSettlementResult {
  const sortedHand = sortMahjongTiles(winningHand);
  const winningMelds: MahjongTile[][] = (melds || []).map((m) => {
    if (m.tiles && m.tiles.length > 0) {
      return sortMahjongTiles(m.tiles).map((t) => ({
        ...t,
        hidden: false,
        gangType: m.gangType || t.gangType,
      }));
    }
    const cnt = m.type === 'gang' ? 4 : 3;
    const arr: MahjongTile[] = [];
    for (let i = 0; i < cnt; i++) {
      arr.push({
        ...m.tile,
        id: `${m.tile.id}-m-${i}`,
        hidden: false,
        gangType: m.gangType || m.tile.gangType,
      });
    }
    return arr;
  });

  const isHzMode = sceneMode.includes('hongzhong') || sceneMode === '';
  const baseMaCount = sceneMode.includes('10') ? 10 : 6;
  const hzCount = sortedHand.filter((t) => isHongzhong(t)).length;
  const isFourHz = isFourHzOverride !== undefined ? isFourHzOverride : isHzMode && hzCount >= 4;

  let maCount = baseMaCount;
  let hitMaCount = 0;
  let payoutPerOpponent = 0;
  const maTiles: MahjongTile[] = [];

  if (isFourHz) {
    hitMaCount = baseMaCount;
    payoutPerOpponent = 10 + hitMaCount * 10;
    const take = Math.min(maCount, remainingWall.length);
    maTiles.push(...remainingWall.slice(0, take));
    while (maTiles.length < maCount) {
      maTiles.push({
        id: `hz-win-${maTiles.length}`,
        type: 'zi',
        value: 5,
        text: '红中',
        color: '#DC2626',
        isRedDragon: true,
      });
    }
  } else {
    if (isHzMode && hzCount === 0) maCount = baseMaCount + 2;
    if (maTilesOverride && maTilesOverride.length > 0) {
      maTiles.push(...maTilesOverride.slice(0, maCount));
    }
    if (maTiles.length < maCount) {
      const usedIds = new Set(maTiles.map((t) => t.id).filter(Boolean));
      for (const wt of remainingWall) {
        if (maTiles.length >= maCount) break;
        if (wt.id && usedIds.has(wt.id)) continue;
        if (wt.id) usedIds.add(wt.id);
        maTiles.push(wt);
      }
      const suitTypes = ['wan', 'tiao', 'tong'];
      const suitTexts: Record<string, string[]> = {
        wan: ['', '一万', '二万', '三万', '四万', '五万', '六万', '七万', '八万', '九万'],
        tiao: ['', '一条', '二条', '三条', '四条', '五条', '六条', '七条', '八条', '九条'],
        tong: ['', '一筒', '二筒', '三筒', '四筒', '五筒', '六筒', '七筒', '八筒', '九筒'],
      };
      let idx = 0;
      while (maTiles.length < maCount) {
        const st = suitTypes[idx % 3];
        const val = (idx % 9) + 1;
        maTiles.push({
          id: `fallback-ma-${maTiles.length}`,
          type: st,
          value: val,
          text: suitTexts[st][val],
        });
        idx++;
      }
    }
    hitMaCount = maTiles.filter((mt) => isYiWuJiuMa(mt)).length;
    payoutPerOpponent = 10 + hitMaCount * 10;
  }

  const netCoinsPerSeat = [0, 0, 0, 0].map((_, s) => {
    const zimoDelta = s === winnerSeat ? payoutPerOpponent * 3 : -payoutPerOpponent;
    return zimoDelta + (seatKongScores[s] ?? 0);
  });

  return {
    winnerSeat,
    winningHand: sortedHand,
    winningMelds,
    maCount,
    maTiles,
    hitMaCount,
    payoutPerOpponent,
    isFourHongzhong: isFourHz,
    isFourHz,
    netCoinsPerSeat,
    seatKongScores: [0, 1, 2, 3].map((i) => seatKongScores[i] ?? 0),
  };
}

export function executeMahjongWinSettlement(
  hub: EngineHubBridge,
  room: RoomState,
  winnerSeat: number,
  isFourHz: boolean,
): void {
  if (!room.boardState || room.boardState.phase === 'ended' || !room.deal?.mahjongSeatCards) return;
  const bs = room.boardState;
  const expiresAt = nowMs() + 30_000;
  bs.winnerSeat = winnerSeat;
  bs.phase = 'ended';
  if (bs.extraState) {
    bs.extraState.claimWindow = null;
    bs.extraState.pendingPengSeat = null;
  }
  room.status = 'finished';
  room.settlementExpiresAt = expiresAt;

  const winnerHand = (room.deal.mahjongSeatCards[winnerSeat] || []).filter((t) => !t.hidden);
  const remWall = room.deal.remainingWall || [];
  const winnerMelds = bs.extraState?.mahjongMelds?.[winnerSeat] || [];
  const kongScores = [0, 1, 2, 3].map((i) => bs.seatKongScores?.[i] ?? 0);
  const sMode = room.sceneMode || 'hongzhong-6';

  const stl = computeMahjongSettlement(winnerSeat, winnerHand, winnerMelds, remWall, sMode, kongScores, isFourHz);
  bs.winDesc = stl.isFourHongzhong ? '摸到四张红中直接胡牌' : '自摸和牌';
  const kongHistory = [...(bs.extraState?.kongHistory || [])];

  bs.settlement = {
    winnerSeat: stl.winnerSeat,
    winningHand: stl.winningHand,
    winningMelds: stl.winningMelds,
    maCount: stl.maCount,
    maTiles: stl.maTiles,
    hitMaCount: stl.hitMaCount,
    payoutPerOpponent: stl.payoutPerOpponent,
    isFourHongzhong: stl.isFourHongzhong,
    isFourHz: stl.isFourHongzhong,
    netCoinsPerSeat: stl.netCoinsPerSeat,
    seatKongScores: stl.seatKongScores,
    kongHistory,
    settlementExpiresAt: expiresAt,
    winDesc: bs.winDesc,
  };

  const ratingDelta = stl.netCoinsPerSeat.map((c) => (c > 0 ? 15 : c < 0 ? -5 : 0));
  hub.settleRoomCoins(room, stl.netCoinsPerSeat, 'mahjong', ratingDelta);

  const huEvt = {
    action: 'hu',
    seat: winnerSeat,
    absSeat: winnerSeat,
    winner: winnerSeat,
    isFourHz: stl.isFourHongzhong,
    winningHand: stl.winningHand,
    winningMelds: stl.winningMelds,
    maCount: stl.maCount,
    maTiles: stl.maTiles,
    hitMaCount: stl.hitMaCount,
    payoutPerOpponent: stl.payoutPerOpponent,
    netCoinsPerSeat: stl.netCoinsPerSeat,
    seatKongScores: stl.seatKongScores,
    kongHistory,
    rewardCoins: stl.netCoinsPerSeat[winnerSeat],
    reason: stl.isFourHongzhong ? 'four_hongzhong' : 'zimo_hu',
    settlementExpiresAt: expiresAt,
    serverTs: nowMs(),
  };

  hub.sendSanitizedToRoom(room, () => ({
    type: 'game_event',
    roomId: room.id,
    seat: winnerSeat,
    event: huEvt,
    payload: huEvt,
    boardState: bs,
  }));
  room.lastWinnerSeat = winnerSeat;
  hub.setRoomLastWinnerSeat(room.id, winnerSeat);
  hub.resetSceneRoomReady(room.id);
}

export function executeMahjongDrawStalemate(
  hub: EngineHubBridge,
  room: RoomState,
  triggerSeat: number,
  reasonMsg: string,
): void {
  if (!room.boardState || room.boardState.phase === 'ended') return;
  const bs = room.boardState;
  if (!bs.extraState) bs.extraState = {};
  const hadKong =
    (bs.extraState.kongHistory?.length ?? 0) > 0 ||
    (bs.seatKongScores || []).some((s) => s !== 0);

  if (!reasonMsg || reasonMsg === '牌墙抓毕，本局荒庄（流局）！' || reasonMsg === '牌墙已摸空，荒牌流局！') {
    reasonMsg = hadKong
      ? '牌墙抓毕，本局荒庄流局（所有杠牌作废，各家无输赢）！'
      : '牌墙抓毕，本局荒庄流局（各家均无输赢）！';
  }

  const nowTs = nowMs();
  const expiresAt = nowTs + 30_000;
  bs.phase = 'ended';
  bs.isDraw = true;
  bs.extraState.wallRemaining = 0;
  bs.extraState.pendingPengSeat = null;
  bs.extraState.claimWindow = null;
  const zeroScores = [0, 0, 0, 0];
  bs.seatKongScores = [0, 0, 0, 0];
  bs.extraState.kongHistory = [];

  room.status = 'finished';
  room.settlementExpiresAt = expiresAt;
  room.moveCount++;
  bs.actionSeq++;
  bs.moveCount = room.moveCount;
  bs.updatedAt = nowTs;

  bs.settlement = {
    isDraw: true,
    kongVoided: true,
    message: reasonMsg,
    seatKongScores: zeroScores,
    netCoinsPerSeat: zeroScores,
    kongHistory: [],
    settlementExpiresAt: expiresAt,
  };

  room.lastWinnerSeat = null;
  hub.setRoomLastWinnerSeat(room.id, null);
  hub.resetSceneRoomReady(room.id);

  const stEvt = {
    action: 'draw_stalemate',
    isDraw: true,
    kongVoided: true,
    reason: 'wall_exhausted',
    message: reasonMsg,
    msg: reasonMsg,
    seatKongScores: zeroScores,
    netCoinsPerSeat: zeroScores,
    kongHistory: [],
    settlementExpiresAt: expiresAt,
    serverTs: nowTs,
  };
  hub.sendSanitizedToRoom(room, () => ({
    type: 'game_event',
    roomId: room.id,
    seat: triggerSeat,
    event: stEvt,
    payload: stEvt,
    moveCount: room.moveCount,
    boardState: bs,
  }));
}

function isMahjongSeatAutoLike(room: RoomState, bs: AuthoritativeBoardState, seat: number): boolean {
  const pl = room.players.find((p) => p.seat === seat);
  return (
    Boolean(pl && (pl.isAutoManaged || pl.isDisconnected || isBotLikePlayer(pl))) ||
    Boolean(bs.autoManagedSeats?.[seat])
  );
}

function areAllClaimPendingSeatsDone(room: RoomState, bs: AuthoritativeBoardState, cw: MahjongClaimWindow | null | undefined): boolean {
  if (!cw) return true;
  const passed = new Set(cw.passedSeats || []);
  return (cw.pendingSeats || []).every((ps) => passed.has(ps) || isMahjongSeatAutoLike(room, bs, ps));
}

function computeMahjongClaimPendingSeats(
  room: RoomState,
  bs: AuthoritativeBoardState,
  discardSeat: number,
  discTile: MahjongTile | null,
): number[] {
  if (!discTile || !room.deal?.mahjongSeatCards) return [];
  const isHzMode = !room.sceneMode || room.sceneMode.includes('hongzhong');
  if (isHzMode && isHongzhong(discTile)) return [];

  const pending: number[] = [];
  for (let s = 0; s < 4; s++) {
    if (s === discardSeat || isMahjongSeatAutoLike(room, bs, s)) continue;
    const hand = room.deal.mahjongSeatCards[s] || [];
    if (hand.length % 3 !== 1) continue;
    const matchCount = hand.filter((c) => isMahjongTileMatch(c, discTile)).length;
    if (matchCount >= 2) pending.push(s);
  }
  return pending;
}

function sendMahjongReject(
  hub: EngineHubBridge,
  sender: unknown,
  room: RoomState,
  seat: number,
  rejectAction: string,
  reason: string,
): void {
  if (!sender || !room.boardState) return;
  const bs = room.boardState;
  const seatHand = room.deal?.mahjongSeatCards?.[seat] ?? [];
  const evt = {
    action: rejectAction,
    seat,
    absSeat: seat,
    turnSeat: bs.turnSeat,
    pendingPengSeat: bs.extraState?.pendingPengSeat ?? null,
    wallRemaining: bs.extraState?.wallRemaining ?? 0,
    seatHand,
    reason,
  };
  hub.sendToConn(sender, {
    type: 'game_event',
    roomId: room.id,
    seat,
    event: evt,
    payload: evt,
    boardState: sanitizeBoardStateForSeat(bs, 'mahjong', seat),
  });
}

export function handleMahjongGameMove(
  hub: EngineHubBridge,
  sender: unknown,
  room: RoomState,
  seat: number,
  action: string,
  p: Record<string, unknown>,
): void {
  if (!room.boardState) return;
  const bs = room.boardState;
  if (!bs.extraState) {
    bs.extraState = {
      mahjongDiscards: [],
      mahjongMelds: [[], [], [], []],
      kongHistory: [],
    };
  }
  const ex = bs.extraState;
  if (!ex.mahjongMelds) ex.mahjongMelds = [[], [], [], []];
  while (ex.mahjongMelds.length < 4) ex.mahjongMelds.push([]);
  if (!ex.mahjongDiscards) ex.mahjongDiscards = [];
  if (!ex.kongHistory) ex.kongHistory = [];
  if (!bs.seatKongScores) bs.seatKongScores = [0, 0, 0, 0];
  while (bs.seatKongScores.length < 4) bs.seatKongScores.push(0);
  if (!bs.handsCount) bs.handsCount = [13, 13, 13, 13];
  while (bs.handsCount.length < 4) bs.handsCount.push(13);

  const isHzMode = !room.sceneMode || room.sceneMode.includes('hongzhong');
  const rawT = p.tile as MahjongTile | undefined;
  const tilePtr = rawT && rawT.type ? rawT : null;

  if (action === 'discard') {
    if ((ex.pendingPengSeat != null && ex.pendingPengSeat !== seat) || bs.turnSeat !== seat) {
      sendMahjongReject(hub, sender, room, seat, 'discard_rejected', 'not_your_turn');
      return;
    }
    if (!tilePtr) {
      sendMahjongReject(hub, sender, room, seat, 'discard_rejected', 'missing_tile');
      return;
    }
    let discTile: MahjongTile;
    if (room.deal?.mahjongSeatCards) {
      const hand = [...(room.deal.mahjongSeatCards[seat] || [])];
      if (hand.length % 3 !== 2) {
        sendMahjongReject(hub, sender, room, seat, 'discard_rejected', 'invalid_hand_count');
        return;
      }
      let fIdx = tilePtr.id ? hand.findIndex((c) => c.id === tilePtr.id) : -1;
      if (fIdx < 0) fIdx = hand.findIndex((c) => isMahjongTileMatch(c, tilePtr));
      if (fIdx < 0) {
        sendMahjongReject(hub, sender, room, seat, 'discard_rejected', 'tile_not_in_hand');
        return;
      }
      discTile = { ...hand[fIdx] };
      hand.splice(fIdx, 1);
      room.deal.mahjongSeatCards[seat] = hand;
      bs.handsCount[seat] = hand.length;
    } else {
      discTile = { ...tilePtr };
      if (bs.handsCount[seat] > 0) bs.handsCount[seat]--;
    }

    discTile.discardBy = seat;
    ex.mahjongDiscards.push(discTile);
    ex.lastDiscarded = discTile;
    ex.pendingPengSeat = null;
    ex.lastDrawnSeat = null;
    ex.lastDrawnTile = null;

    const nextTurn = (seat + 1) % 4;
    bs.turnSeat = nextTurn;
    room.turnSeat = nextTurn;
    if (room.deal?.remainingWall) ex.wallRemaining = room.deal.remainingWall.length;

    const pendingSeats = computeMahjongClaimPendingSeats(room, bs, seat, discTile);
    ex.claimWindow =
      pendingSeats.length > 0
        ? { discardId: discTile.id, discarderSeat: seat, pendingSeats, passedSeats: [], createdAt: nowMs() }
        : null;

    room.moveCount++;
    bs.actionSeq++;
    bs.moveCount = room.moveCount;
    bs.updatedAt = nowMs();
    room.lastTurnTs = nowMs();

    const evt = {
      action: 'discard',
      seat,
      tile: discTile,
      nextTurn,
      wallRemaining: ex.wallRemaining ?? 0,
      pendingClaimSeats: pendingSeats,
      hasClaimWindow: pendingSeats.length > 0,
      autoDiscard: Boolean(p.autoDiscard),
    };
    hub.sendSanitizedToRoom(room, (rSeat) => ({
      type: 'game_event',
      roomId: room.id,
      seat,
      event: evt,
      payload: evt,
      moveCount: room.moveCount,
      boardState: sanitizeBoardStateForSeat(bs, 'mahjong', rSeat),
    }));

    if (pendingSeats.length === 0) {
      if (room.deal && (room.deal.remainingWall?.length ?? 0) === 0) {
        executeMahjongDrawStalemate(hub, room, nextTurn, '牌墙抓毕，本局荒庄（流局）！');
      } else {
        bs.actionSeq++;
        const cr = {
          action: 'claim_resolved',
          discardId: discTile.id,
          nextTurn,
          wallRemaining: ex.wallRemaining ?? 0,
        };
        hub.sendSanitizedToRoom(room, (rSeat) => ({
          type: 'game_event',
          roomId: room.id,
          seat: nextTurn,
          event: cr,
          payload: cr,
          moveCount: room.moveCount,
          boardState: sanitizeBoardStateForSeat(bs, 'mahjong', rSeat),
        }));
      }
    }
    hub.scheduleSnapshot();
    return;
  }

  if (action === 'draw') {
    if (ex.claimWindow) {
      const passed = new Set(ex.claimWindow.passedSeats || []);
      if (ex.claimWindow.pendingSeats.some((ps) => !passed.has(ps))) {
        sendMahjongReject(hub, sender, room, seat, 'draw_rejected', 'claim_window_open');
        return;
      }
    }
    if (ex.pendingPengSeat != null && ex.pendingPengSeat !== seat) {
      sendMahjongReject(hub, sender, room, seat, 'draw_rejected', 'pending_peng');
      return;
    }
    if (bs.turnSeat !== seat) {
      sendMahjongReject(hub, sender, room, seat, 'draw_rejected', 'not_your_turn');
      return;
    }
    if (!room.deal?.mahjongSeatCards) return;
    const hand = [...(room.deal.mahjongSeatCards[seat] || [])];
    if (hand.length % 3 !== 1) {
      sendMahjongReject(hub, sender, room, seat, 'draw_rejected', 'already_drew');
      return;
    }
    const wall = room.deal.remainingWall || [];
    if (wall.length === 0) {
      executeMahjongDrawStalemate(hub, room, seat, '牌墙抓毕，本局荒庄（流局）！');
      return;
    }
    const drawn = wall.shift()!;
    room.deal.remainingWall = wall;
    hand.push(drawn);
    room.deal.mahjongSeatCards[seat] = hand;
    ex.claimWindow = null;
    ex.lastDiscarded = null;
    ex.wallRemaining = wall.length;
    bs.handsCount[seat] = hand.length;
    ex.lastDrawnSeat = seat;
    ex.lastDrawnTile = drawn;
    bs.turnSeat = seat;
    room.turnSeat = seat;
    room.moveCount++;
    bs.actionSeq++;
    bs.moveCount = room.moveCount;
    bs.updatedAt = nowMs();
    room.lastTurnTs = nowMs();

    const isAutoDraw = Boolean(p.autoDraw);
    hub.sendSanitizedToRoom(room, (rSeat) => {
      const masked = rSeat === seat ? drawn : maskHiddenMahjongTile(drawn);
      const evt = {
        action: 'draw',
        seat,
        tile: masked,
        wallRemaining: ex.wallRemaining,
        autoDraw: isAutoDraw,
      };
      return {
        type: 'game_event',
        roomId: room.id,
        seat,
        event: evt,
        payload: evt,
        moveCount: room.moveCount,
        boardState: sanitizeBoardStateForSeat(bs, 'mahjong', rSeat),
      };
    });
    hub.scheduleSnapshot();
    return;
  }

  if (action === 'peng') {
    const lastDisc = ex.lastDiscarded;
    if (
      !lastDisc ||
      ex.pendingPengSeat != null ||
      lastDisc.discardBy === seat ||
      !tilePtr ||
      !isMahjongTileMatch(tilePtr, lastDisc) ||
      (isHzMode && isHongzhong(lastDisc))
    ) {
      sendMahjongReject(hub, sender, room, seat, 'claim_rejected', 'discard_not_available');
      return;
    }
    if (!room.deal?.mahjongSeatCards) return;
    const hand = [...(room.deal.mahjongSeatCards[seat] || [])];
    const matchIdx: number[] = [];
    for (let i = hand.length - 1; i >= 0 && matchIdx.length < 2; i--) {
      if (isMahjongTileMatch(hand[i], lastDisc)) matchIdx.push(i);
    }
    if (hand.length % 3 !== 1 || matchIdx.length < 2) {
      sendMahjongReject(hub, sender, room, seat, 'claim_rejected', 'insufficient_matching_tiles');
      return;
    }

    ex.claimWindow = null;
    let canceledSeat: number | null = null;
    let canceledTile: MahjongTile | null = null;
    if (ex.lastDrawnSeat != null && ex.lastDrawnSeat !== seat) {
      const dSeat = ex.lastDrawnSeat;
      const dHand = [...(room.deal.mahjongSeatCards[dSeat] || [])];
      if (dHand.length % 3 === 2) {
        let rIdx = dHand.length - 1;
        if (ex.lastDrawnTile) {
          const fi = dHand.findIndex((c) => c.id === ex.lastDrawnTile!.id);
          if (fi >= 0) rIdx = fi;
        }
        const ret = dHand.splice(rIdx, 1)[0];
        room.deal.mahjongSeatCards[dSeat] = dHand;
        bs.handsCount[dSeat] = dHand.length;
        room.deal.remainingWall = [ret, ...(room.deal.remainingWall || [])];
        ex.wallRemaining = room.deal.remainingWall.length;
        canceledSeat = dSeat;
        canceledTile = ret;
      }
      ex.lastDrawnSeat = null;
      ex.lastDrawnTile = null;
    }

    let claimedTile = lastDisc;
    for (let i = ex.mahjongDiscards.length - 1; i >= 0; i--) {
      if (ex.mahjongDiscards[i].id === lastDisc.id) {
        claimedTile = ex.mahjongDiscards.splice(i, 1)[0];
        break;
      }
    }
    const removedTiles: MahjongTile[] = [];
    for (const idx of matchIdx) {
      removedTiles.push(hand.splice(idx, 1)[0]);
    }
    room.deal.mahjongSeatCards[seat] = hand;
    bs.handsCount[seat] = hand.length;

    const meldTiles = [...removedTiles, claimedTile];
    ex.mahjongMelds[seat].push({
      type: 'peng',
      tile: claimedTile,
      tiles: meldTiles,
      seat,
    });
    ex.lastDiscarded = null;
    ex.pendingPengSeat = seat;
    bs.turnSeat = seat;
    room.turnSeat = seat;
    room.moveCount++;
    bs.actionSeq++;
    bs.moveCount = room.moveCount;
    bs.updatedAt = nowMs();
    room.lastTurnTs = nowMs();

    const evt: Record<string, unknown> = {
      action: 'peng',
      seat,
      tile: claimedTile,
      meldTiles,
      wallRemaining: ex.wallRemaining ?? 0,
    };
    if (canceledSeat !== null) {
      evt.canceledDrawSeat = canceledSeat;
      if (canceledTile) evt.canceledDrawTile = canceledTile;
    }
    hub.sendSanitizedToRoom(room, (rSeat) => ({
      type: 'game_event',
      roomId: room.id,
      seat,
      event: evt,
      payload: evt,
      moveCount: room.moveCount,
      boardState: sanitizeBoardStateForSeat(bs, 'mahjong', rSeat),
    }));
    hub.scheduleSnapshot();
    return;
  }

  if (action === 'gang') {
    if (!room.deal?.mahjongSeatCards) return;
    if ((room.deal.remainingWall?.length ?? 0) === 0) {
      sendMahjongReject(hub, sender, room, seat, 'claim_rejected', 'wall_empty_no_gang');
      return;
    }
    const lastDisc = ex.lastDiscarded;
    let hand = [...(room.deal.mahjongSeatCards[seat] || [])];
    let gangType = typeof p.gangType === 'string' ? p.gangType : '';
    if (!gangType || gangType === 'an_or_bu') {
      const hasPeng = tilePtr ? ex.mahjongMelds[seat].some((m) => m.type === 'peng' && isMahjongTileMatch(m.tile, tilePtr)) : false;
      if (lastDisc && lastDisc.discardBy !== seat && gangType === '' && bs.turnSeat !== seat) gangType = 'ming';
      else if (hasPeng) gangType = 'bu';
      else gangType = 'an';
    }

    let targetTile: MahjongTile;
    let needRemove = 3;
    let fromSeatPtr: number | null = null;

    if (gangType === 'ming') {
      if (
        !lastDisc ||
        ex.pendingPengSeat != null ||
        lastDisc.discardBy == null ||
        lastDisc.discardBy === seat ||
        !tilePtr ||
        !isMahjongTileMatch(tilePtr, lastDisc) ||
        (isHzMode && isHongzhong(lastDisc))
      ) {
        sendMahjongReject(hub, sender, room, seat, 'claim_rejected', 'discard_not_available');
        return;
      }
      const cnt = hand.filter((c) => isMahjongTileMatch(c, lastDisc)).length;
      if (hand.length % 3 !== 1 || cnt < 3) {
        sendMahjongReject(hub, sender, room, seat, 'claim_rejected', 'insufficient_matching_tiles');
        return;
      }
      targetTile = lastDisc;
      fromSeatPtr = lastDisc.discardBy;
      needRemove = 3;
    } else if (gangType === 'an') {
      if (
        bs.turnSeat !== seat ||
        (ex.pendingPengSeat != null && ex.pendingPengSeat !== seat) ||
        !tilePtr ||
        (isHzMode && isHongzhong(tilePtr))
      ) {
        sendMahjongReject(hub, sender, room, seat, 'claim_rejected', 'invalid_an_gang');
        return;
      }
      const cnt = hand.filter((c) => isMahjongTileMatch(c, tilePtr)).length;
      if (hand.length % 3 !== 2 || cnt !== 4) {
        sendMahjongReject(hub, sender, room, seat, 'claim_rejected', 'insufficient_matching_tiles');
        return;
      }
      targetTile = tilePtr;
      needRemove = 4;
    } else {
      if (bs.turnSeat !== seat || (ex.pendingPengSeat != null && ex.pendingPengSeat !== seat) || !tilePtr) {
        sendMahjongReject(hub, sender, room, seat, 'claim_rejected', 'invalid_bu_gang');
        return;
      }
      const hasPeng = ex.mahjongMelds[seat].some((m) => m.type === 'peng' && isMahjongTileMatch(m.tile, tilePtr));
      const cnt = hand.filter((c) => isMahjongTileMatch(c, tilePtr)).length;
      if (!hasPeng || hand.length % 3 !== 2 || cnt < 1) {
        sendMahjongReject(hub, sender, room, seat, 'claim_rejected', 'invalid_bu_gang');
        return;
      }
      targetTile = tilePtr;
      needRemove = 1;
    }

    ex.claimWindow = null;
    let canceledSeat: number | null = null;
    let canceledTile: MahjongTile | null = null;
    if (gangType === 'ming' && ex.lastDrawnSeat != null && ex.lastDrawnSeat !== seat) {
      const dSeat = ex.lastDrawnSeat;
      const dHand = [...(room.deal.mahjongSeatCards[dSeat] || [])];
      if (dHand.length % 3 === 2) {
        let rIdx = dHand.length - 1;
        if (ex.lastDrawnTile) {
          const fi = dHand.findIndex((c) => c.id === ex.lastDrawnTile!.id);
          if (fi >= 0) rIdx = fi;
        }
        const ret = dHand.splice(rIdx, 1)[0];
        room.deal.mahjongSeatCards[dSeat] = dHand;
        bs.handsCount[dSeat] = dHand.length;
        room.deal.remainingWall = [ret, ...(room.deal.remainingWall || [])];
        ex.wallRemaining = room.deal.remainingWall.length;
        canceledSeat = dSeat;
        canceledTile = ret;
      }
      ex.lastDrawnSeat = null;
      ex.lastDrawnTile = null;
      hand = [...(room.deal.mahjongSeatCards[seat] || [])];
    }

    const removed: MahjongTile[] = [];
    for (let i = hand.length - 1; i >= 0 && removed.length < needRemove; i--) {
      if (isMahjongTileMatch(hand[i], targetTile)) {
        removed.push(hand.splice(i, 1)[0]);
      }
    }

    let meldTiles: MahjongTile[] = [];
    if (gangType === 'bu') {
      for (let i = 0; i < ex.mahjongMelds[seat].length; i++) {
        const m = ex.mahjongMelds[seat][i];
        if (m.type === 'peng' && isMahjongTileMatch(m.tile, targetTile)) {
          meldTiles = [...m.tiles, removed[0]];
          ex.mahjongMelds[seat][i] = {
            type: 'gang',
            tile: removed[0],
            tiles: meldTiles,
            seat,
            gangType: 'bu',
          };
          break;
        }
      }
    } else {
      if (gangType === 'ming' && lastDisc) {
        for (let i = ex.mahjongDiscards.length - 1; i >= 0; i--) {
          if (ex.mahjongDiscards[i].id === lastDisc.id) {
            ex.mahjongDiscards.splice(i, 1);
            break;
          }
        }
        meldTiles = [...removed, lastDisc];
      } else {
        meldTiles = removed;
      }
      ex.mahjongMelds[seat].push({
        type: 'gang',
        tile: targetTile,
        tiles: meldTiles,
        seat,
        gangType,
      });
    }
    ex.lastDiscarded = null;

    const wall = room.deal.remainingWall || [];
    const suppTile = wall.pop()!;
    room.deal.remainingWall = wall;
    hand.push(suppTile);
    room.deal.mahjongSeatCards[seat] = hand;
    bs.handsCount[seat] = hand.length;
    ex.wallRemaining = wall.length;
    ex.lastDrawnSeat = seat;
    ex.lastDrawnTile = suppTile;

    const deltas = [0, 0, 0, 0];
    if (gangType === 'ming' && fromSeatPtr !== null) {
      deltas[seat] = 10;
      deltas[fromSeatPtr] = -10;
    } else {
      for (let s = 0; s < 4; s++) deltas[s] = s === seat ? 30 : -10;
    }
    for (let s = 0; s < 4; s++) bs.seatKongScores[s] += deltas[s];
    ex.kongHistory.push({
      gangType,
      seat,
      fromSeat: fromSeatPtr,
      tile: targetTile,
      deltas,
    });

    bs.turnSeat = seat;
    room.turnSeat = seat;
    ex.pendingPengSeat = seat;
    room.moveCount++;
    bs.actionSeq++;
    bs.moveCount = room.moveCount;
    bs.updatedAt = nowMs();
    room.lastTurnTs = nowMs();

    hub.sendSanitizedToRoom(room, (rSeat) => {
      const maskedSupp = rSeat === seat ? suppTile : maskHiddenMahjongTile(suppTile);
      let evtTile = { ...targetTile };
      let evtMeldTiles = meldTiles.map((t) => ({ ...t, gangType }));
      if (gangType === 'an' && rSeat !== seat) {
        evtTile = { ...maskHiddenMahjongTile(targetTile)!, gangType: 'an' };
        evtMeldTiles = evtMeldTiles.map((mt) => ({ ...maskHiddenMahjongTile(mt)!, gangType: 'an' }));
      }
      const evtHistory: MahjongKongRecord[] = ex.kongHistory!.map((rec) =>
        rec.gangType === 'an' && rec.seat !== rSeat
          ? { ...rec, tile: { ...maskHiddenMahjongTile(rec.tile)!, gangType: 'an' } }
          : rec,
      );
      const evt: Record<string, unknown> = {
        action: 'gang',
        seat,
        gangType,
        tile: evtTile,
        meldTiles: evtMeldTiles,
        suppTile: maskedSupp,
        wallRemaining: ex.wallRemaining,
        kongDeltas: deltas,
        seatKongScores: bs.seatKongScores,
        kongHistory: evtHistory,
      };
      if (fromSeatPtr !== null) evt.fromSeat = fromSeatPtr;
      if (canceledSeat !== null) {
        evt.canceledDrawSeat = canceledSeat;
        if (canceledTile) evt.canceledDrawTile = canceledTile;
      }
      return {
        type: 'game_event',
        roomId: room.id,
        seat,
        event: evt,
        payload: evt,
        moveCount: room.moveCount,
        boardState: sanitizeBoardStateForSeat(bs, 'mahjong', rSeat),
      };
    });
    hub.scheduleSnapshot();
    return;
  }

  if (action === 'pass') {
    if (!ex.claimWindow) return;
    if (!ex.claimWindow.passedSeats.includes(seat)) {
      ex.claimWindow.passedSeats.push(seat);
    }
    if (areAllClaimPendingSeatsDone(room, bs, ex.claimWindow)) {
      const discId = ex.claimWindow.discardId;
      ex.claimWindow = null;
      ex.lastDiscarded = null;
      bs.actionSeq++;
      bs.updatedAt = nowMs();
      room.lastTurnTs = nowMs();
      if (room.deal && (room.deal.remainingWall?.length ?? 0) === 0) {
        executeMahjongDrawStalemate(hub, room, bs.turnSeat, '牌墙抓毕，本局荒庄（流局）！');
        return;
      }
      const cr = {
        action: 'claim_resolved',
        discardId: discId,
        nextTurn: bs.turnSeat,
        wallRemaining: ex.wallRemaining ?? 0,
      };
      hub.sendSanitizedToRoom(room, (rSeat) => ({
        type: 'game_event',
        roomId: room.id,
        seat: bs.turnSeat,
        event: cr,
        payload: cr,
        moveCount: room.moveCount,
        boardState: sanitizeBoardStateForSeat(bs, 'mahjong', rSeat),
      }));
      hub.scheduleSnapshot();
    }
    return;
  }

  if (action === 'hu') {
    if (!room.deal?.mahjongSeatCards) return;
    const hand = room.deal.mahjongSeatCards[seat] || [];
    const seatMelds = ex.mahjongMelds[seat] || [];
    const expectedTotal = hand.length + seatMelds.length * 3;
    const hzCnt = isHzMode ? hand.filter((t) => isHongzhong(t)).length : 0;
    const isFourHzAuth = isHzMode && hzCnt >= 4;
    const winRes = hand.length % 3 === 2 ? checkMahjongWin(hand, isHzMode) : { win: false, desc: '', fan: 0 };
    if (expectedTotal !== 14 || hand.length % 3 !== 2 || (!isFourHzAuth && !winRes.win)) {
      sendMahjongReject(hub, sender, room, seat, 'hu_rejected', 'invalid_hu_hand');
      return;
    }
    if (bs.turnSeat !== seat && (ex.pendingPengSeat == null || ex.pendingPengSeat !== seat)) {
      sendMahjongReject(hub, sender, room, seat, 'hu_rejected', 'not_your_turn');
      return;
    }
    room.moveCount++;
    bs.actionSeq++;
    bs.moveCount = room.moveCount;
    bs.updatedAt = nowMs();
    executeMahjongWinSettlement(hub, room, seat, isFourHzAuth);
    return;
  }

  if (action === 'draw_stalemate') {
    if (room.deal && (room.deal.remainingWall?.length ?? 0) > 0) {
      sendMahjongReject(hub, sender, room, seat, 'draw_rejected', 'wall_not_empty');
      return;
    }
    executeMahjongDrawStalemate(hub, room, seat, '牌墙抓毕，本局荒庄（流局）！');
  }
}

export function tickMahjongClaimWindow(hub: EngineHubBridge, room: RoomState, now: number): boolean {
  if (room.gameType !== 'mahjong' || !room.boardState?.extraState?.claimWindow) return false;
  const bs = room.boardState;
  const cw = bs.extraState!.claimWindow!;
  if (!areAllClaimPendingSeatsDone(room, bs, cw) && now - cw.createdAt < 10_500) return true;

  const discId = cw.discardId;
  bs.extraState!.claimWindow = null;
  bs.extraState!.lastDiscarded = null;
  bs.actionSeq++;
  bs.updatedAt = now;
  room.lastTurnTs = now;
  if (room.deal && (room.deal.remainingWall?.length ?? 0) === 0) {
    executeMahjongDrawStalemate(hub, room, bs.turnSeat, '牌墙抓毕，本局荒庄（流局）！');
    return true;
  }
  const cr = {
    action: 'claim_resolved',
    discardId: discId,
    nextTurn: bs.turnSeat,
    wallRemaining: bs.extraState!.wallRemaining ?? 0,
  };
  hub.sendSanitizedToRoom(room, (rSeat) => ({
    type: 'game_event',
    roomId: room.id,
    seat: bs.turnSeat,
    event: cr,
    payload: cr,
    moveCount: room.moveCount,
    boardState: sanitizeBoardStateForSeat(bs, 'mahjong', rSeat),
  }));
  hub.scheduleSnapshot();
  return false;
}

export function pickMahjongAutoDiscard(hand: MahjongTile[], isHzMode: boolean): MahjongTile {
  const counts = new Map<string, number>();
  for (const t of hand) {
    const k = mjTileKey(t.type, t.value);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  let bestTile = hand[hand.length - 1];
  let bestScore = 99999;
  for (const t of hand) {
    if (isHzMode && isHongzhong(t)) continue;
    let sc = ((counts.get(mjTileKey(t.type, t.value)) ?? 0) - 1) * 30;
    if (t.type !== 'zi') {
      if ((counts.get(mjTileKey(t.type, t.value - 1)) ?? 0) > 0) sc += 20;
      if ((counts.get(mjTileKey(t.type, t.value + 1)) ?? 0) > 0) sc += 20;
      if ((counts.get(mjTileKey(t.type, t.value - 2)) ?? 0) > 0) sc += 8;
      if ((counts.get(mjTileKey(t.type, t.value + 2)) ?? 0) > 0) sc += 8;
    } else {
      sc -= 10;
    }
    if (sc < bestScore) {
      bestScore = sc;
      bestTile = t;
    }
  }
  return bestTile;
}

export function tickMahjongAutoTurn(hub: EngineHubBridge, room: RoomState, currentSeat: number): void {
  if (!room.boardState || !room.deal?.mahjongSeatCards) return;
  if (room.boardState.extraState?.claimWindow) return;
  let hand = room.deal.mahjongSeatCards[currentSeat] || [];
  const isHzMode = !room.sceneMode || room.sceneMode.includes('hongzhong');

  if (hand.length % 3 === 1) {
    if ((room.deal.remainingWall?.length ?? 0) === 0) {
      executeMahjongDrawStalemate(hub, room, currentSeat, '牌墙已摸空，荒牌流局！');
      return;
    }
    handleMahjongGameMove(hub, null, room, currentSeat, 'draw', { action: 'draw', seat: currentSeat, autoDraw: true });
    hand = room.deal.mahjongSeatCards[currentSeat] || [];
  }

  const winRes = checkMahjongWin(hand, isHzMode);
  if (winRes.win) {
    const hzCnt = hand.filter((t) => isHongzhong(t)).length;
    executeMahjongWinSettlement(hub, room, currentSeat, isHzMode && hzCnt >= 4);
    return;
  }

  if (hand.length % 3 === 2) {
    const disc = pickMahjongAutoDiscard(hand, isHzMode);
    handleMahjongGameMove(hub, null, room, currentSeat, 'discard', {
      action: 'discard',
      seat: currentSeat,
      tile: disc,
      autoDiscard: true,
    });
  }
}

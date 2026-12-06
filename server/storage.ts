import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request } from 'express';
import {
  cryptoHex,
  cryptoIntn,
  isPhoneInList,
  maskPhoneDisplay,
  normalizePhone,
  phonesMatch,
  safeTokenEqual,
} from './security.ts';
import {
  type AdminLog,
  type DatabaseSchema,
  type PersistedActiveRoomsSnapshot,
  type PointsTx,
  type RoomState,
  type UserProfile,
  cloneJson,
  computeLevelFromRating,
  defaultStatsMap,
  formatIntComma,
  formatShanghaiDateTag,
  formatShanghaiTime,
  nowMs,
} from './types.ts';

export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
export const SANDBOX_INITIAL_COINS = 2000;

const DB_REL_PATH = 'data/game_database.json';
const ROOMS_SNAPSHOT_REL_PATH = 'data/active_rooms_snapshot.json';

export function resolveDataPath(relPath: string): string {
  return path.resolve(process.cwd(), relPath);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const dk = crypto.pbkdf2Sync(password, salt, 120_000, 32, 'sha256');
  return `pbkdf2$120000$${salt.toString('hex')}$${dk.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!password || !stored) return false;
  if (stored.startsWith('pbkdf2$')) {
    const parts = stored.split('$');
    if (parts.length !== 4) return false;
    const iters = parseInt(parts[1], 10);
    const saltHex = parts[2];
    const dkHex = parts[3];
    if (!Number.isFinite(iters) || iters < 1000 || iters > 5_000_000) return false;
    try {
      const salt = Buffer.from(saltHex, 'hex');
      const dk = crypto.pbkdf2Sync(password, salt, iters, 32, 'sha256').toString('hex');
      return safeTokenEqual(dk, dkHex.toLowerCase());
    } catch {
      return false;
    }
  }
  if (stored.startsWith('sha256$')) {
    const parts = stored.split('$');
    if (parts.length !== 3) return false;
    const hash = crypto.createHash('sha256').update(parts[1] + password).digest('hex');
    return safeTokenEqual(hash, parts[2].toLowerCase());
  }
  if (!stored.includes(':')) {
    return safeTokenEqual(stored, password);
  }
  return false;
}

export function generateSecureSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function isBookingAuthorizedPhone(db: DatabaseSchema | null | undefined, phone: string): boolean {
  if (!db) return false;
  const clean = normalizePhone(phone);
  if (!clean) return false;
  if ((db.revokedPhones || []).some((rp) => phonesMatch(rp, clean))) {
    return false;
  }
  return isPhoneInList(clean, db.bookingAuthorizedPhones || []);
}

export function defaultDatabaseSchema(): DatabaseSchema {
  return {
    profiles: {},
    records: [],
    authorizedPhones: [],
    bookingAuthorizedPhones: [],
    adminPhones: [],
    revokedPhones: [],
    adminLogs: [],
    systemAnnouncements: [],
    pointsLedger: {},
  };
}

function hydrateDatabaseSchema(raw: Partial<DatabaseSchema>): DatabaseSchema {
  const db: DatabaseSchema = {
    profiles: raw.profiles && typeof raw.profiles === 'object' ? raw.profiles : {},
    records: Array.isArray(raw.records) ? raw.records : [],
    authorizedPhones: Array.isArray(raw.authorizedPhones) ? raw.authorizedPhones : [],
    bookingAuthorizedPhones: Array.isArray(raw.bookingAuthorizedPhones) ? raw.bookingAuthorizedPhones : [],
    adminPhones: Array.isArray(raw.adminPhones) ? raw.adminPhones : [],
    revokedPhones: Array.isArray(raw.revokedPhones) ? raw.revokedPhones : [],
    adminLogs: Array.isArray(raw.adminLogs) ? raw.adminLogs : [],
    systemAnnouncements: Array.isArray(raw.systemAnnouncements) ? raw.systemAnnouncements : [],
    pointsLedger: raw.pointsLedger && typeof raw.pointsLedger === 'object' ? raw.pointsLedger : {},
  };
  for (const [pid, prof] of Object.entries(db.profiles)) {
    if (!prof) {
      delete db.profiles[pid];
      continue;
    }
    if (!prof.id) prof.id = pid;
    if (!prof.stats) prof.stats = defaultStatsMap();
    if (!prof.rating) prof.rating = 1800;
    if (!prof.level || prof.level < 1) prof.level = computeLevelFromRating(prof.rating);
    if (prof.lastCheckinDate === undefined) prof.lastCheckinDate = '';
  }
  return db;
}

export function findUserInDB(ident: string, db: DatabaseSchema | null | undefined): UserProfile | null {
  if (!ident || !db) return null;
  const trimmed = ident.trim();
  if (db.profiles[trimmed]) return db.profiles[trimmed];
  const cleanPhone = normalizePhone(trimmed);
  for (const p of Object.values(db.profiles)) {
    if (!p) continue;
    if (p.id === trimmed) return p;
    if (cleanPhone && p.phone && phonesMatch(p.phone, cleanPhone)) return p;
    if (p.username && p.username.toLowerCase() === trimmed.toLowerCase()) return p;
  }
  return null;
}

export function recordServerPointsTx(
  db: DatabaseSchema | null | undefined,
  userId: string,
  txType: string,
  title: string,
  amount: number,
  balanceAfter: number,
  meta = '',
): void {
  if (!db || !userId || amount === 0) return;
  if (!db.pointsLedger) db.pointsLedger = {};
  const now = nowMs();
  const tx: PointsTx = {
    id: `tx-${now}-${cryptoHex(3)}`,
    type: txType,
    title,
    amount,
    balanceAfter,
    timestamp: formatShanghaiTime(now),
    createdAt: now,
    meta: meta || undefined,
  };
  const existing = db.pointsLedger[userId] || [];
  const next = [tx, ...existing];
  if (next.length > 200) next.length = 200;
  db.pointsLedger[userId] = next;
}

export function appendAdminLog(
  db: DatabaseSchema | null | undefined,
  action: string,
  operator: string,
  target: string,
  details: string,
  amount = 0,
): void {
  if (!db) return;
  if (!db.adminLogs) db.adminLogs = [];
  const entry: AdminLog = {
    id: `log-${nowMs()}-${cryptoHex(2)}`,
    action,
    operator,
    target,
    amount: amount || undefined,
    details,
    timestamp: formatShanghaiTime(nowMs()),
  };
  db.adminLogs.unshift(entry);
  if (db.adminLogs.length > 300) db.adminLogs.length = 300;
}

export function sanitizeProfileForClientWithDB(
  p: UserProfile | null | undefined,
  db: DatabaseSchema | null | undefined,
): Record<string, unknown> | null {
  if (!p) return null;
  const maskedPhone = p.phone ? maskPhoneDisplay(p.phone) : '';
  let maskedUsername = p.username || '';
  if (normalizePhone(maskedUsername).length >= 7) {
    maskedUsername = maskPhoneDisplay(maskedUsername);
  }
  return {
    id: p.id,
    name: p.name,
    username: maskedUsername,
    avatar: p.avatar,
    phone: maskedPhone,
    isAdmin: Boolean(p.isAdmin),
    bookingAuthorized: isBookingAuthorizedPhone(db, p.phone || ''),
    isBanned: Boolean(p.isBanned),
    bannedReason: p.bannedReason || '',
    coins: p.coins,
    rating: p.rating,
    level: p.level || computeLevelFromRating(p.rating),
    lastCheckinDate: p.lastCheckinDate || '',
    stats: p.stats || defaultStatsMap(),
    updatedAt: p.updatedAt,
    registeredAt: p.registeredAt,
    hasPassword: Boolean(p.password),
  };
}

export interface ExportedPointsTxt {
  txtContent: string;
  fileName: string;
  safeFileName: string;
  playerCount: number;
  totalCoins: number;
}

export function exportPlayersPointsTxt(db: DatabaseSchema | null | undefined): ExportedPointsTxt {
  const profiles = db ? Object.values(db.profiles).filter(Boolean) : [];
  let totalCoins = 0;
  for (const p of profiles) totalCoins += p.coins;
  profiles.sort((a, b) => {
    if (a.coins !== b.coins) return b.coins - a.coins;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });

  const now = nowMs();
  const timeStr = formatShanghaiTime(now);
  const dateTag = formatShanghaiDateTag(now);
  const fileName = `茶楼玩家积分全量备份_${dateTag}.txt`;
  const safeFileName = `Teahouse_Players_Backup_${dateTag}.txt`;

  const lines: string[] = [
    '\uFEFF=================================================================',
    '       🏮 经典棋牌茶楼 - 玩家积分与资产全量数据备份 TXT 文件',
    '=================================================================',
    `• 备份生成时间: ${timeStr} (北京时间)`,
    `• 注册玩家总数: ${profiles.length} 人`,
    `• 全服筹码流动总量: ${formatIntComma(totalCoins)} 分`,
    '-----------------------------------------------------------------',
    '序号 | UID | 登录手机号 | 牌桌名号 | 可用筹码(分) | 等级 | 状态 | 最后活跃时间',
    '-----------------------------------------------------------------',
  ];
  if (profiles.length === 0) {
    lines.push('(暂无注册玩家资料)');
  } else {
    profiles.forEach((p, idx) => {
      let pPhone = normalizePhone(p.phone || '') || normalizePhone(p.username || '') || (p.phone || '').trim();
      if (!pPhone) pPhone = '未绑定';
      let statusStr = p.isBanned ? '已封禁' : p.coins < 0 ? '欠分待补' : '正常';
      if (isBookingAuthorizedPhone(db, p.phone || '')) statusStr += '·预约已授权';
      const lastActive = p.updatedAt && p.updatedAt > 0 ? formatShanghaiTime(p.updatedAt) : '无活跃记录';
      const name = (p.name || '无名茶客').trim().replace(/\|/g, '｜').replace(/[\r\n]/g, ' ');
      const lv = p.level > 0 ? p.level : 1;
      lines.push(
        `${String(idx + 1).padStart(2, ' ')}. | ${p.id} | ${pPhone} | ${name} | ${formatIntComma(p.coins)} | Lv.${lv} | ${statusStr} | ${lastActive}`,
      );
    });
  }
  lines.push('-----------------------------------------------------------------');
  return {
    txtContent: lines.join('\r\n') + '\r\n',
    fileName,
    safeFileName,
    playerCount: profiles.length,
    totalCoins,
  };
}

export class StorageManager {
  private db: DatabaseSchema;
  private envMap: Record<string, string> = {};
  private dirty = false;
  private saveTimer: NodeJS.Timeout | null = null;
  private readonly initialHadWhitelist: boolean;

  constructor() {
    this.loadEnvFile();
    this.db = this.loadDBFromDisk();
    this.initialHadWhitelist =
      (this.db.authorizedPhones?.length ?? 0) > 0 ||
      (this.db.bookingAuthorizedPhones?.length ?? 0) > 0;
  }

  loadEnvFile(): void {
    const candidates = [
      path.resolve(process.cwd(), '.env'),
      path.resolve(process.cwd(), '..', '.env'),
      process.env.HOME ? path.resolve(process.env.HOME, '.env') : '',
    ].filter(Boolean);

    const nextMap: Record<string, string> = {};
    for (const filePath of candidates) {
      if (!fs.existsSync(filePath)) continue;
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        for (const line of raw.split('\n')) {
          let trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          if (trimmed.startsWith('export ')) trimmed = trimmed.slice(7).trim();
          const eqIdx = trimmed.indexOf('=');
          if (eqIdx <= 0) continue;
          const k = trimmed.slice(0, eqIdx).trim();
          const v = trimmed.slice(eqIdx + 1).trim().replace(/^['"]+|['"]+$/g, '');
          if (k && v && !(k in nextMap)) {
            nextMap[k] = v;
          }
        }
      } catch {
        // ignore
      }
    }
    this.envMap = nextMap;
  }

  getEnv(key: string): string {
    const fromProc = process.env[key];
    if (fromProc !== undefined && fromProc.trim() !== '') {
      return fromProc.trim();
    }
    return (this.envMap[key] || '').trim();
  }

  isOpenSandboxMode(): boolean {
    if (this.getEnv('STRICT_WHITELIST').toLowerCase() === 'true') return false;
    if (this.getEnv('ALLOWED_PHONES') !== '') return false;
    const tgToken = this.getEnv('TELEGRAM_BOT_TOKEN');
    if (tgToken !== '' && tgToken !== 'YOUR_TELEGRAM_BOT_TOKEN_HERE') return false;
    if (this.getEnv('ADMIN_API_SECRET') !== '') return false;
    if (this.initialHadWhitelist) return false;
    return true;
  }

  private loadDBFromDisk(): DatabaseSchema {
    const dbPath = resolveDataPath(DB_REL_PATH);
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    for (const cand of [dbPath, `${dbPath}.bak`]) {
      if (!fs.existsSync(cand)) continue;
      try {
        const raw = fs.readFileSync(cand, 'utf8');
        if (!raw.trim()) continue;
        return hydrateDatabaseSchema(JSON.parse(raw) as Partial<DatabaseSchema>);
      } catch {
        // try bak
      }
    }
    return defaultDatabaseSchema();
  }

  private writeDBSync(snapshot: DatabaseSchema): void {
    const dbPath = resolveDataPath(DB_REL_PATH);
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const tmpPath = `${dbPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), 'utf8');
    if (fs.existsSync(dbPath)) {
      try {
        fs.copyFileSync(dbPath, `${dbPath}.bak`);
      } catch {
        // ignore
      }
    }
    fs.renameSync(tmpPath, dbPath);
  }

  private scheduleSave(): void {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (!this.dirty) return;
      this.dirty = false;
      try {
        this.writeDBSync(this.db);
      } catch (err) {
        console.error('[Storage] Save failed:', err);
      }
    }, 150);
  }

  flushSync(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.dirty || !fs.existsSync(resolveDataPath(DB_REL_PATH))) {
      this.dirty = false;
      this.writeDBSync(this.db);
    }
  }

  withDBRead<T>(fn: (db: DatabaseSchema) => T): T {
    return fn(this.db);
  }

  WithDBRead<T>(fn: (db: DatabaseSchema) => T): T {
    return fn(this.db);
  }

  withDBWrite(fn: (db: DatabaseSchema) => boolean): boolean {
    const changed = fn(this.db);
    if (changed) this.scheduleSave();
    return changed;
  }

  WithDBWrite(fn: (db: DatabaseSchema) => boolean): boolean {
    return this.withDBWrite(fn);
  }

  saveEnvVariable(key: string, val: string): void {
    const cleanKey = (key || '').trim();
    const cleanVal = (val || '').trim();
    if (!cleanKey) return;
    process.env[cleanKey] = cleanVal;
    this.envMap[cleanKey] = cleanVal;
  }

  getAllowedAndAdminPhones(db: DatabaseSchema): { allowedPhones: string[]; adminPhones: string[] } {
    const allowedSet = new Set<string>();
    const adminSet = new Set<string>();
    const allowedPhones: string[] = [];
    const adminPhones: string[] = [];

    const addUnique = (raw: string, list: string[], set: Set<string>) => {
      const n = normalizePhone(raw);
      if (n && !set.has(n)) {
        set.add(n);
        list.push(n);
      }
    };

    for (const p of db.authorizedPhones || []) addUnique(p, allowedPhones, allowedSet);
    for (const p of db.adminPhones || []) {
      addUnique(p, adminPhones, adminSet);
      addUnique(p, allowedPhones, allowedSet);
    }
    const envAllowed = this.getEnv('ALLOWED_PHONES');
    if (envAllowed) {
      for (const tok of envAllowed.split(/[\s,;]+/)) addUnique(tok, allowedPhones, allowedSet);
    }
    const envAdmins = this.getEnv('ADMIN_PHONES');
    if (envAdmins) {
      for (const tok of envAdmins.split(/[\s,;]+/)) {
        addUnique(tok, adminPhones, adminSet);
        addUnique(tok, allowedPhones, allowedSet);
      }
    }
    return { allowedPhones, adminPhones };
  }

  ensureUserProfile(phone: string, db: DatabaseSchema, initialCoins = 0): UserProfile | null {
    const cleanPhone = normalizePhone(phone);
    if (!cleanPhone) return null;
    const existing = findUserInDB(cleanPhone, db);
    if (existing) return existing;

    const { adminPhones } = this.getAllowedAndAdminPhones(db);
    const suf = cleanPhone.length > 4 ? cleanPhone.slice(-4) : cleanPhone;
    let newId = `USER-${1000 + cryptoIntn(9000)}`;
    while (db.profiles[newId]) {
      newId = `USER-${1000 + cryptoIntn(9000)}`;
    }
    const now = nowMs();
    const prof: UserProfile = {
      id: newId,
      username: cleanPhone,
      password: '',
      name: `茶客${suf}`,
      avatar: '👑',
      phone: cleanPhone,
      isAdmin: isPhoneInList(cleanPhone, adminPhones),
      isBanned: false,
      coins: initialCoins,
      rating: 1800,
      level: 1,
      lastCheckinDate: '',
      registeredAt: now,
      updatedAt: now,
      stats: defaultStatsMap(),
    };
    db.profiles[newId] = prof;
    return prof;
  }

  syncAuthorizedProfilesLocked(db: DatabaseSchema): boolean {
    const { allowedPhones } = this.getAllowedAndAdminPhones(db);
    let changed = false;
    for (const p of allowedPhones) {
      if (p.length >= 5 && !findUserInDB(p, db)) {
        this.ensureUserProfile(p, db, 0);
        changed = true;
      }
    }
    return changed;
  }

  extractTokenFromRequest(req: Request): string {
    const auth = req.get('authorization') || '';
    if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
    const hdr = req.get('x-session-token');
    if (hdr && hdr.trim()) return hdr.trim();
    const qTok = typeof req.query?.sessionToken === 'string' ? req.query.sessionToken : '';
    return qTok.trim();
  }

  authenticateRequest(req: Request, db: DatabaseSchema): UserProfile | null {
    const tok = this.extractTokenFromRequest(req);
    if (!tok || !db) return null;
    const now = nowMs();
    for (const p of Object.values(db.profiles)) {
      if (!p || !p.sessionToken) continue;
      if (safeTokenEqual(p.sessionToken, tok)) {
        if (p.isBanned) return null;
        if (p.sessionExpiresAt && p.sessionExpiresAt > 0 && now > p.sessionExpiresAt) return null;
        return p;
      }
    }
    return null;
  }

  authenticateAdmin(req: Request, db: DatabaseSchema): boolean {
    const secret = this.getEnv('ADMIN_API_SECRET');
    const hdrSecret = (req.get('x-admin-secret') || '').trim();
    const auth = req.get('authorization') || '';
    const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
    if (secret && ((hdrSecret && safeTokenEqual(hdrSecret, secret)) || (bearer && safeTokenEqual(bearer, secret)))) {
      return true;
    }
    const user = this.authenticateRequest(req, db);
    if (!user) return false;
    const { adminPhones } = this.getAllowedAndAdminPhones(db);
    return Boolean(user.isAdmin) || isPhoneInList(user.phone || '', adminPhones);
  }

  saveActiveRoomsSnapshot(roomsMap: Map<string, RoomState>): void {
    const snapPath = resolveDataPath(ROOMS_SNAPSHOT_REL_PATH);
    fs.mkdirSync(path.dirname(snapPath), { recursive: true });
    const roomsObj: Record<string, RoomState> = {};
    for (const [id, r] of roomsMap.entries()) {
      if (r && (r.status === 'playing' || r.status === 'finished' || r.status === 'arranging')) {
        roomsObj[id] = cloneJson(r);
      }
    }
    const payload: PersistedActiveRoomsSnapshot = {
      version: 1,
      savedAt: nowMs(),
      rooms: roomsObj,
    };
    const tmp = `${snapPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    if (fs.existsSync(snapPath)) {
      try {
        fs.copyFileSync(snapPath, `${snapPath}.bak`);
      } catch {
        // ignore
      }
    }
    fs.renameSync(tmp, snapPath);
  }

  loadActiveRoomsSnapshot(): Record<string, RoomState> {
    const snapPath = resolveDataPath(ROOMS_SNAPSHOT_REL_PATH);
    for (const cand of [snapPath, `${snapPath}.bak`]) {
      if (!fs.existsSync(cand)) continue;
      try {
        const raw = fs.readFileSync(cand, 'utf8');
        const parsed = JSON.parse(raw) as PersistedActiveRoomsSnapshot;
        if (parsed && parsed.rooms && typeof parsed.rooms === 'object') {
          if (nowMs() - (parsed.savedAt || 0) <= 6 * 3600 * 1000) {
            return parsed.rooms;
          }
        }
      } catch {
        // ignore
      }
    }
    return {};
  }
}

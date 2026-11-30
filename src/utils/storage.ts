import { resolveApiUrl, setAuthToken } from './networkConfig';

export interface GameStat {
  played: number;
  won: number;
  highestScore: number;
}

export interface UserProfile {
  id: string;
  name: string;
  username: string;
  avatar: string;
  phone?: string;
  isAdmin?: boolean;
  bookingAuthorized?: boolean;
  isBanned?: boolean;
  bannedReason?: string;
  coins: number;
  rating: number;
  level: number;
  lastCheckinDate: string;
  isLoggedIn: boolean;
  stats: {
    yansan: GameStat;
    shisanshui: GameStat;
    mahjong: GameStat;
    [key: string]: GameStat | undefined;
  };
  updatedAt?: number;
  sessionToken?: string;
}

export interface MatchRecord {
  id: string;
  gameType: string;
  gameName: string;
  result: 'win' | 'lose' | 'draw';
  coinsDelta: number;
  ratingDelta: number;
  details: string;
  timestamp: string;
  updatedAt?: number;
  replayData?: {
    rounds?: Array<{
      step: number;
      seatName: string;
      action: string;
      cards?: string[];
      tag?: string;
    }>;
    alliances?: string;
    summary?: string;
    handsSnapshot?: Array<{ seatName: string; handCount: number; cards?: string[] }>;
  };
}

export interface PointsTransaction {
  id: string;
  type: 'checkin' | 'game_win' | 'game_loss' | 'relief' | 'exchange' | 'achievement' | 'reward' | 'admin_grant' | 'admin_deduct' | 'transfer_out' | 'transfer_in' | string;
  title: string;
  amount: number;
  balanceAfter: number;
  timestamp: string;
  createdAt?: number;
}

export interface AccountData {
  username: string;
  phone?: string;
  password: string;
  profile: UserProfile;
  updatedAt?: number;
}

export async function hashPassword(plain: string): Promise<string> {
  if (!plain) return '';
  if (plain.startsWith('sha256:')) return plain;
  try {
    const encoder = new TextEncoder();
    const data = encoder.encode(`rustchess_salt_2026_${plain}`);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const hex = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
    return `sha256:${hex}`;
  } catch {
    return plain;
  }
}

export async function verifyPassword(input: string, stored: string): Promise<boolean> {
  if (!stored) return false;
  if (!stored.startsWith('sha256:')) {
    return input === stored;
  }
  const hashedInput = await hashPassword(input);
  return hashedInput === stored;
}

function generateUniqueGuestId(): string {
  return `guest-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

const DEFAULT_PROFILE: UserProfile = {
  id: generateUniqueGuestId(),
  name: '牌友茶客',
  username: '',
  avatar: '👑',
  phone: '',
  isAdmin: false,
  bookingAuthorized: false,
  coins: 0,
  rating: 1000,
  level: 1,
  lastCheckinDate: '',
  isLoggedIn: false,
  stats: {
    yansan: { played: 0, won: 0, highestScore: 0 },
    shisanshui: { played: 0, won: 0, highestScore: 0 },
    mahjong: { played: 0, won: 0, highestScore: 0 },
  },
};

const STORAGE_KEY_PROFILE = 'rustchess_user_profile_v3';
const STORAGE_KEY_RECORDS = 'rustchess_match_records_v3';
const STORAGE_KEY_OFFLINE_PRACTICE_RECORDS = 'rustchess_offline_practice_records_v1';
const STORAGE_KEY_POINTS_TX = 'rustchess_points_tx_v3';
const STORAGE_KEY_SETTLED_ROUNDS = 'rustchess_settled_rounds_v1';
const STORAGE_KEY_ACCOUNTS = 'rustchess_accounts_v3';

function getUserStorageKey(baseKey: string, customPhoneOrId?: string): string {
  try {
    let key = customPhoneOrId;
    if (!key) {
      const raw = localStorage.getItem(STORAGE_KEY_PROFILE);
      if (raw) {
        const parsed = JSON.parse(raw);
        key = parsed.phone || parsed.id;
      }
    }
    if (key && key !== 'guest' && key !== 'default') {
      const cleanKey = String(key).trim().replace(/\D/g, '') || String(key).trim();
      return `${baseKey}_${cleanKey}`;
    }
  } catch {}
  return baseKey;
}

export function loadLocalProfile(): UserProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PROFILE);
    if (raw) {
      const parsed = JSON.parse(raw);
      const profile = { ...DEFAULT_PROFILE, ...parsed };
      if (!profile.id || profile.id === 'P-me' || profile.id === 'P-123') {
        profile.id = generateUniqueGuestId();
      }
      profile.coins = Math.trunc(Number(profile.coins) || 0);
      if (!profile.avatar) {
        profile.avatar = '👑';
      }
      if (!profile.stats.yansan) {
        profile.stats.yansan = { played: 0, won: 0, highestScore: 0 };
      }
      setAuthToken(profile.sessionToken || '');
      return profile;
    }
  } catch {}
  setAuthToken('');
  return { ...DEFAULT_PROFILE, id: generateUniqueGuestId() };
}

export function saveLocalProfile(profile: UserProfile): void {
  try {
    if (!profile.avatar) {
      profile.avatar = '👑';
    }
    profile.coins = Math.trunc(Number(profile.coins) || 0);
    profile.updatedAt = Date.now();
    setAuthToken(profile.sessionToken || '');
    localStorage.setItem(STORAGE_KEY_PROFILE, JSON.stringify(profile));
  } catch {}
}

export function loadLocalRecords(userKey?: string): MatchRecord[] {
  try {
    const key = getUserStorageKey(STORAGE_KEY_RECORDS, userKey);
    const raw = localStorage.getItem(key);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {}
  return [];
}

export function saveLocalRecords(records: MatchRecord[], userKey?: string): void {
  try {
    const key = getUserStorageKey(STORAGE_KEY_RECORDS, userKey);
    localStorage.setItem(key, JSON.stringify(records));
  } catch {}
}

export function loadOfflinePracticeRecords(): MatchRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_OFFLINE_PRACTICE_RECORDS);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {}
  return [];
}

export function saveOfflinePracticeRecord(record: MatchRecord): void {
  try {
    const list = loadOfflinePracticeRecords();
    list.unshift(record);
    if (list.length > 50) list.pop();
    localStorage.setItem(STORAGE_KEY_OFFLINE_PRACTICE_RECORDS, JSON.stringify(list));
  } catch {}
}

export function clearOfflinePracticeRecords(): void {
  try {
    localStorage.removeItem(STORAGE_KEY_OFFLINE_PRACTICE_RECORDS);
  } catch {}
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function formatLedgerTimestamp(tsMs: number, existing?: string): string {
  if (existing && /^\d{2}-\d{2}\s+\d{2}:\d{2}/.test(existing.trim())) {
    return existing.trim();
  }
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return existing || '';
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hour = String(d.getHours()).padStart(2, '0');
  const minute = String(d.getMinutes()).padStart(2, '0');
  return `${month}-${day} ${hour}:${minute}`;
}

function getTxCreatedAtMs(tx: Partial<PointsTransaction>): number | undefined {
  if (typeof tx.createdAt === 'number' && !Number.isNaN(tx.createdAt) && tx.createdAt > 0) {
    return tx.createdAt;
  }
  if (typeof tx.id === 'string') {
    const match = tx.id.match(/^tx[_-](\d+)[_-]/);
    if (match && match[1]) {
      const parsed = Number(match[1]);
      if (!Number.isNaN(parsed) && parsed > 0) return parsed;
    }
  }
  return undefined;
}

function dedupeLedgerTransactions(list: PointsTransaction[]): PointsTransaction[] {
  const serverTxs = list.filter((tx) => typeof tx.id === 'string' && tx.id.startsWith('tx-'));
  const seenIds = new Set<string>();
  const cleaned: PointsTransaction[] = [];

  for (const tx of list) {
    if (!tx || typeof tx.amount !== 'number') continue;
    const keyId = tx.id || `${tx.createdAt || 0}_${tx.title}_${tx.amount}`;
    if (seenIds.has(keyId)) continue;

    // Clean out legacy client-side shadow duplicates (`tx_...`) that mirror an authoritative server record (`tx-...`)
    const isClientShadow = typeof tx.id === 'string' && tx.id.startsWith('tx_');
    if (isClientShadow && serverTxs.length > 0) {
      const txTs = getTxCreatedAtMs(tx) || 0;
      const matchesServer = serverTxs.some((srv) => {
        if (srv.amount !== tx.amount) return false;
        const srvTs = getTxCreatedAtMs(srv) || 0;
        if (txTs > 0 && srvTs > 0 && Math.abs(srvTs - txTs) <= 120_000) return true;
        if (tx.title === '新茶客开局好运礼金' && srv.amount === tx.amount) return true;
        return false;
      });
      if (matchesServer) continue;
    }

    seenIds.add(keyId);
    const createdAt = getTxCreatedAtMs(tx) ?? Date.now();
    cleaned.push({
      ...tx,
      createdAt,
      timestamp: formatLedgerTimestamp(createdAt, tx.timestamp),
    });
  }

  cleaned.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (cleaned.length > 100) cleaned.length = 100;
  return cleaned;
}

export function loadPointsTransactions(userKey?: string): PointsTransaction[] {
  try {
    const key = getUserStorageKey(STORAGE_KEY_POINTS_TX, userKey);
    const raw = localStorage.getItem(key);
    if (raw) {
      const list: PointsTransaction[] = JSON.parse(raw);
      if (Array.isArray(list)) {
        const now = Date.now();
        const withinWindow = list.filter((tx) => {
          const time = getTxCreatedAtMs(tx);
          if (time) {
            return now - time <= SEVEN_DAYS_MS;
          }
          return true;
        });
        const validList = dedupeLedgerTransactions(withinWindow);
        if (validList.length !== list.length) {
          localStorage.setItem(key, JSON.stringify(validList));
        }
        return validList;
      }
    }
  } catch {}
  return [];
}

export function recordPointsTx(
  type: PointsTransaction['type'],
  title: string,
  amount: number,
  balanceAfter: number,
  userKey?: string
): void {
  try {
    const now = Date.now();
    const list = loadPointsTransactions(userKey);
    const formattedTimestamp = formatLedgerTimestamp(now);

    const newTx: PointsTransaction = {
      id: `tx_${now}_${Math.random().toString(36).slice(2, 6)}`,
      type,
      title,
      amount,
      balanceAfter,
      timestamp: formattedTimestamp,
      createdAt: now,
    };

    list.unshift(newTx);
    const validList = dedupeLedgerTransactions(
      list.filter((tx) => {
        const time = getTxCreatedAtMs(tx);
        return time ? now - time <= SEVEN_DAYS_MS : true;
      })
    );

    const key = getUserStorageKey(STORAGE_KEY_POINTS_TX, userKey);
    localStorage.setItem(key, JSON.stringify(validList));
  } catch {}
}

// User accounts management (Local Accounts & Persistent Auth)
export function getRegisteredAccounts(): AccountData[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_ACCOUNTS);
    if (raw) return JSON.parse(raw);
  } catch {}
  return [];
}

export function saveRegisteredAccounts(accounts: AccountData[]): void {
  try {
    localStorage.setItem(STORAGE_KEY_ACCOUNTS, JSON.stringify(accounts));
  } catch {}
}

export async function fetchCloudPointsLedger(userKey?: string): Promise<PointsTransaction[]> {
  const local = loadPointsTransactions(userKey);
  try {
    const res = await fetch(resolveApiUrl('/api/points/ledger'));
    if (!res.ok) return local;
    const data = await res.json();
    const ledgerList = Array.isArray(data?.ledger) ? data.ledger : data?.transactions;
    if (!data?.success || !Array.isArray(ledgerList)) return local;

    // Cloud ledger from Go backend is the single authoritative source of truth for logged-in users.
    // Do NOT merge stale client-side `tx_...` shadow entries back in, which previously caused every item to appear twice.
    const now = Date.now();
    const filteredCloud = ledgerList.filter((item: any) => {
      if (!item || typeof item.amount !== 'number') return false;
      const createdAt = getTxCreatedAtMs(item) ?? now;
      return now - createdAt <= SEVEN_DAYS_MS;
    });
    const cleanCloud = dedupeLedgerTransactions(filteredCloud);

    const key = getUserStorageKey(STORAGE_KEY_POINTS_TX, userKey);
    localStorage.setItem(key, JSON.stringify(cleanCloud));
    return cleanCloud;
  } catch {
    return local;
  }
}

export function clearLocalAuthData(): void {
  try {
    setAuthToken('');
    localStorage.removeItem(STORAGE_KEY_PROFILE);
    localStorage.removeItem(STORAGE_KEY_ACCOUNTS);
  } catch {}
}

export function hasSettledRoundKey(roundKey: string, userKey?: string): boolean {
  if (!roundKey) return false;
  try {
    const key = getUserStorageKey(STORAGE_KEY_SETTLED_ROUNDS, userKey);
    const raw = localStorage.getItem(key);
    if (!raw) return false;
    const list = JSON.parse(raw);
    return Array.isArray(list) && list.includes(roundKey);
  } catch {
    return false;
  }
}

export function markSettledRoundKey(roundKey: string, userKey?: string): void {
  if (!roundKey) return;
  try {
    const key = getUserStorageKey(STORAGE_KEY_SETTLED_ROUNDS, userKey);
    const raw = localStorage.getItem(key);
    let list: string[] = [];
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        list = parsed.filter((item): item is string => typeof item === 'string');
      }
    }
    const filtered = list.filter((item) => item !== roundKey);
    filtered.unshift(roundKey);
    if (filtered.length > 30) filtered.length = 30;
    localStorage.setItem(key, JSON.stringify(filtered));
  } catch {}
}

export function resetToDefaultGuestProfile(): UserProfile {
  clearLocalAuthData();
  const guest: UserProfile = { ...DEFAULT_PROFILE, id: generateUniqueGuestId(), isLoggedIn: false };
  saveLocalProfile(guest);
  return guest;
}

// Sync with server API
export async function syncWithServer(profile: UserProfile, records: MatchRecord[]): Promise<any> {
  if (!profile || !profile.isLoggedIn || !profile.id || profile.id === 'guest' || profile.id === 'default') {
    return { success: true, skipped: true };
  }
  try {
    const safeProfile = {
      id: profile.id,
      name: profile.name,
      avatar: profile.avatar,
    };
    const res = await fetch(resolveApiUrl('/api/user/sync'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: safeProfile, records }),
    });
    const data = await res.json();
    if (data && data.notFound) {
      clearLocalAuthData();
      return { success: false, notFound: true, error: data.error };
    }
    if (data && data.success) {
      let changed = false;
      if (typeof data.coins === 'number' && data.coins !== profile.coins) {
        profile.coins = data.coins;
        changed = true;
      }
      if (typeof data.rating === 'number' && data.rating !== profile.rating) {
        profile.rating = data.rating;
        changed = true;
      }
      if (typeof data.level === 'number' && data.level !== profile.level) {
        profile.level = data.level;
        changed = true;
      }
      const nextStats = data.stats || data.profile?.stats;
      if (nextStats && typeof nextStats === 'object') {
        profile.stats = { ...profile.stats, ...nextStats };
        changed = true;
      }
      const nextBookingAuth = typeof data.bookingAuthorized === 'boolean'
        ? data.bookingAuthorized
        : (typeof data.profile?.bookingAuthorized === 'boolean' ? data.profile.bookingAuthorized : undefined);
      if (typeof nextBookingAuth === 'boolean' && nextBookingAuth !== Boolean(profile.bookingAuthorized)) {
        profile.bookingAuthorized = nextBookingAuth;
        changed = true;
      }
      if (changed) {
        saveLocalProfile(profile);
      }
    }
    return data;
  } catch {
    return null;
  }
}

// Backup & restore utilities (安全数据备份与恢复)
export function exportGameBackup(): string {
  try {
    const { sessionToken: _omitToken, ...safeProfile } = loadLocalProfile();
    const records = loadLocalRecords();
    const pointsTx = loadPointsTransactions();
    const backupObj = {
      version: 'v3',
      exportDate: new Date().toISOString(),
      profile: safeProfile,
      records,
      pointsTx,
    };
    return JSON.stringify(backupObj, null, 2);
  } catch {
    return '';
  }
}

export function importGameBackup(jsonStr: string): boolean {
  try {
    const parsed = JSON.parse(jsonStr);
    if (!parsed || !parsed.profile) return false;
    const userScope = parsed.profile.phone || parsed.profile.id;
    if (parsed.profile) saveLocalProfile(parsed.profile);
    if (Array.isArray(parsed.records)) saveLocalRecords(parsed.records, userScope);
    if (Array.isArray(parsed.pointsTx)) {
      const scopedTxKey = getUserStorageKey(STORAGE_KEY_POINTS_TX, userScope);
      localStorage.setItem(scopedTxKey, JSON.stringify(parsed.pointsTx));
    }
    return true;
  } catch {
    return false;
  }
}

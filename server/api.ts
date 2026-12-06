import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import {
  BOOKING_MAX_CARRIAGES,
  type BookingDepositNotice,
  type BookingSettledNotification,
  bookingUserFromRequest,
  isInBookingGraceWindow,
} from './booking.ts';
import type { Hub } from './hub.ts';
import {
  addCoinsAllowNegative,
  authReqLimiter,
  bookingWriteLimiter,
  boundedIntAmount,
  clientIPFromRequest,
  cryptoIntn,
  isPhoneInList,
  loginFailGuard,
  maskPhoneDisplay,
  maxCoinAmountBound,
  normalizePhone,
  phonesMatch,
  safeAddCoins,
  safeTokenEqual,
  stripControlChars,
  transferReqLimiter,
  voiceUploadLimiter,
} from './security.ts';
import {
  SANDBOX_INITIAL_COINS,
  SESSION_TTL_MS,
  type StorageManager,
  appendAdminLog,
  exportPlayersPointsTxt,
  findUserInDB,
  generateSecureSessionToken,
  hashPassword,
  isBookingAuthorizedPhone,
  recordServerPointsTx,
  sanitizeProfileForClientWithDB,
  verifyPassword,
} from './storage.ts';
import {
  type AdminLog,
  type DatabaseSchema,
  type MatchRecord,
  type PointsTx,
  type SystemAnnouncement,
  type TeahousePlayerItem,
  type UserProfile,
  defaultStatsMap,
  formatIntComma,
  nowMs,
  randomHex,
  shanghaiHHMM,
} from './types.ts';

const MAX_REQUEST_BODY_BYTES = 2 << 20;
const DEFAULT_JSON_BODY_BYTES = 256 << 10;

const PRIVATE_NET_192_RE = /^192\.168\.\d+\.\d+$/;
const PRIVATE_NET_10_RE = /^10\.\d+\.\d+\.\d+$/;
const PRIVATE_NET_172_RE = /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/;
const TTS_STRIP_RE = /[^\p{Script=Han}a-zA-Z0-9，。！、？]/gu;
const TTS_DAN_LEAD_RE = /^单([0-9一二三四五六七八九十勾圈老K尖A-Z])/;
const VOICE_DATA_URL_RE = /^data:(audio\/[a-zA-Z0-9.+-]+)(?:;[a-zA-Z0-9.=_-]+)*;base64,([A-Za-z0-9+/=]+)$/;
const TG_WEBHOOK_SEC_RE = /^[A-Za-z0-9_-]{1,256}$/;

const VOICE_CLIP_TTL_MS = 15 * 60 * 1000;
const VOICE_CLIP_MAX_ITEMS = 120;
const VOICE_CLIP_MAX_BYTES = 650_000;

interface VoiceClipEntry {
  mime: string;
  data: Buffer;
  createdAt: number;
}

class VoiceClipStore {
  private order: string[] = [];
  private items = new Map<string, VoiceClipEntry>();

  set(id: string, mime: string, data: Buffer): void {
    const now = nowMs();
    const kept: string[] = [];
    for (const k of this.order) {
      const entry = this.items.get(k);
      if (entry && now - entry.createdAt <= VOICE_CLIP_TTL_MS) {
        kept.push(k);
      } else {
        this.items.delete(k);
      }
    }
    this.order = kept;
    while (this.order.length >= VOICE_CLIP_MAX_ITEMS) {
      const oldest = this.order.shift();
      if (oldest) this.items.delete(oldest);
    }
    this.order.push(id);
    this.items.set(id, { mime, data, createdAt: now });
  }

  get(id: string): VoiceClipEntry | null {
    const entry = this.items.get(id);
    if (!entry) return null;
    if (nowMs() - entry.createdAt > VOICE_CLIP_TTL_MS) {
      this.items.delete(id);
      return null;
    }
    return entry;
  }
}

class TTSCacheStore {
  private order: string[] = [];
  private data = new Map<string, Buffer>();

  get(key: string): Buffer | null {
    return this.data.get(key) ?? null;
  }

  set(key: string, val: Buffer): void {
    if (!this.data.has(key)) {
      if (this.order.length >= 500) {
        const oldest = this.order.shift();
        if (oldest) this.data.delete(oldest);
      }
      this.order.push(key);
    }
    this.data.set(key, val);
  }
}

export function normalizePublicURL(raw: string): string {
  const trimmed = (raw || '').trim().replace(/^['"]+|['"]+$/g, '');
  if (!trimmed) return '';
  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  try {
    const u = new URL(candidate);
    if (!u.hostname) return '';
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function isTrustedOrigin(origin: string, reqHost: string, storage: StorageManager): boolean {
  const trimmed = (origin || '').trim();
  if (!trimmed) return false;
  const low = trimmed.toLowerCase();
  if (low.startsWith('capacitor://') || low.startsWith('ionic://')) {
    return true;
  }
  let host = '';
  try {
    host = new URL(trimmed).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!host) return false;

  if (reqHost) {
    const bareReqHost = reqHost.split(',')[0].trim().split(':')[0].toLowerCase();
    if (bareReqHost && host === bareReqHost) {
      return true;
    }
  }
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    PRIVATE_NET_192_RE.test(host) ||
    PRIVATE_NET_10_RE.test(host) ||
    PRIVATE_NET_172_RE.test(host)
  ) {
    return true;
  }

  for (const k of ['URL', 'APP_URL', 'WEBHOOK_URL', 'SERVER_URL', 'ALLOWED_ORIGIN']) {
    const eu = storage.getEnv(k);
    if (eu) {
      const norm = normalizePublicURL(eu);
      if (norm) {
        try {
          if (new URL(norm).hostname.toLowerCase() === host) return true;
        } catch {
          // ignore
        }
      }
    }
  }

  const extraOrigins = storage.getEnv('ALLOWED_ORIGINS');
  if (extraOrigins) {
    for (const item of extraOrigins.split(',')) {
      const norm = normalizePublicURL(item.trim());
      if (norm) {
        try {
          if (new URL(norm).hostname.toLowerCase() === host) return true;
        } catch {
          // ignore
        }
      }
    }
  }
  return false;
}

function isPublicCORSEndpoint(reqPath: string): boolean {
  if (reqPath === '/api/health' || reqPath === '/api/tts' || reqPath.startsWith('/api/voice/')) {
    return true;
  }
  return !reqPath.startsWith('/api/');
}

export function applyCORSHeaders(req: Request, res: Response, storage: StorageManager): void {
  const origin = (req.get('origin') || '').trim();
  const reqHost = req.get('x-forwarded-host') || req.get('host') || '';
  if (origin && isTrustedOrigin(origin, reqHost, storage)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  } else if (origin) {
    res.setHeader('Vary', 'Origin');
    if (isPublicCORSEndpoint(req.path)) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
  } else if (isPublicCORSEndpoint(req.path)) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, HEAD, PATCH');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Session-Token, X-Admin-Secret, X-Requested-With, Range, Accept, Origin, x-telegram-bot-api-secret-token',
  );
  res.setHeader('Access-Control-Max-Age', '86400');
}

function jsonStr(obj: Record<string, unknown> | null | undefined, key: string): string {
  if (!obj) return '';
  const val = obj[key];
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  return '';
}

function jsonIntVal(obj: Record<string, unknown> | null | undefined, key: string, def = 0): number {
  if (!obj) return def;
  const val = obj[key];
  if (typeof val === 'number' && Number.isFinite(val)) return Math.trunc(val);
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number.parseInt(val.trim(), 10);
    if (Number.isFinite(n)) return n;
  }
  return def;
}

function jsonBoolVal(obj: Record<string, unknown> | null | undefined, key: string, def = false): boolean {
  if (!obj) return def;
  const val = obj[key];
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const low = val.trim().toLowerCase();
    if (low === 'true' || low === '1') return true;
    if (low === 'false' || low === '0') return false;
  }
  return def;
}

class BodyLimitError extends Error {
  constructor() {
    super('请求数据体积超出限制');
  }
}

function parseBodyPayload(req: Request, maxBytes = DEFAULT_JSON_BODY_BYTES): Record<string, unknown> {
  if (req.body === undefined || req.body === null) return {};
  if (Buffer.isBuffer(req.body)) {
    if (req.body.byteLength > maxBytes) throw new BodyLimitError();
    const trimmed = req.body.toString('utf8').trim();
    if (!trimmed) return {};
    const ct = (req.get('content-type') || '').toLowerCase();
    if (ct.includes('application/x-www-form-urlencoded')) {
      const params = new URLSearchParams(trimmed);
      const out: Record<string, unknown> = {};
      for (const [k, v] of params.entries()) {
        if (!(k in out)) out[k] = v;
      }
      return out;
    }
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch (err) {
      if (trimmed.includes('=')) {
        const params = new URLSearchParams(trimmed);
        const out: Record<string, unknown> = {};
        let hasAny = false;
        for (const [k, v] of params.entries()) {
          if (!(k in out)) {
            out[k] = v;
            hasAny = true;
          }
        }
        if (hasAny) return out;
      }
      throw err;
    }
  }
  if (typeof req.body === 'object' && !Array.isArray(req.body)) {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string') {
    const trimmed = req.body.trim();
    if (!trimmed) return {};
    if (Buffer.byteLength(trimmed, 'utf8') > maxBytes) throw new BodyLimitError();
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  }
  return {};
}

function handleParseBodyError(res: Response, err: unknown): void {
  if (err instanceof BodyLimitError) {
    res.status(413).json({ success: false, error: '请求数据体积超出限制' });
    return;
  }
  const msg = err instanceof Error ? err.message : '请求格式错误';
  res.status(400).json({ success: false, error: msg });
}

function isUserAuthorizedAndNotRevoked(
  storage: StorageManager,
  db: DatabaseSchema,
  phone: string,
): { allowed: boolean; revoked: boolean } {
  const pPhone = normalizePhone(phone);
  if (!pPhone) return { allowed: true, revoked: false };
  if ((db.revokedPhones || []).some((rp) => phonesMatch(rp, pPhone))) {
    return { allowed: false, revoked: true };
  }
  const { allowedPhones, adminPhones } = storage.getAllowedAndAdminPhones(db);
  return {
    allowed: isPhoneInList(pPhone, allowedPhones) || isPhoneInList(pPhone, adminPhones),
    revoked: false,
  };
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isValidTTSBytes(ct: string, buf: Buffer): boolean {
  if (buf.byteLength <= 300) return false;
  const ctLow = (ct || '').toLowerCase();
  if (ctLow.includes('text/html') || ctLow.includes('application/json') || ctLow.includes('text/plain')) {
    return false;
  }
  const textHead = buf.subarray(0, 64).toString('utf8').trimStart();
  if (!textHead || textHead.startsWith('<') || textHead.startsWith('{') || textHead.startsWith('[')) {
    return false;
  }
  return true;
}

function getTelegramToken(storage: StorageManager): string {
  const raw = storage.getEnv('TELEGRAM_BOT_TOKEN');
  if (!raw || raw === 'YOUR_TELEGRAM_BOT_TOKEN_HERE') return '';
  return raw.replace(/^['"]+|['"]+$/g, '').trim();
}

function getTelegramAPIBase(storage: StorageManager): string {
  const raw = storage.getEnv('TELEGRAM_API_BASE') || 'https://api.telegram.org';
  return raw.replace(/\/+$/, '');
}

function getPublicWebhookURL(storage: StorageManager): string {
  for (const k of ['WEBHOOK_URL', 'APP_URL', 'URL', 'SERVER_URL']) {
    const v = normalizePublicURL(storage.getEnv(k));
    if (v) return v;
  }
  return '';
}

function redactToken(msg: string, token: string): string {
  if (!token || !msg) return msg;
  return msg.split(token).join('[REDACTED]');
}

export function createApiRouter(hub: Hub): Router {
  const router = express.Router();
  const ttsCache = new TTSCacheStore();
  const voiceStore = new VoiceClipStore();

  router.use(
    express.raw({
      type: () => true,
      limit: MAX_REQUEST_BODY_BYTES,
    }),
  );

  router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err && typeof err === 'object' && 'status' in err && (err as { status?: number }).status === 413) {
      res.status(413).json({ success: false, error: '请求数据体积超出限制' });
      return;
    }
    next(err);
  });

  // =========================================================================
  // 1. Health Endpoint
  // =========================================================================
  router.get('/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: 'ok',
      engine: 'Node-Authoritative',
      pid: process.pid,
      onlineCount: hub.clients.size,
      uptimeSecs: Math.floor((Date.now() - hub.bootTime) / 1000),
      sandboxMode: hub.storage.isOpenSandboxMode(),
      timestamp: nowMs(),
    });
  });

  // =========================================================================
  // 2. TTS Speech Proxy with Memory Caching
  // =========================================================================
  const handleTTS = async (req: Request, res: Response) => {
    let text = typeof req.query.text === 'string' ? req.query.text : '';
    let isFemale = req.query.female === 'true';

    if (req.method === 'POST') {
      try {
        const body = parseBodyPayload(req);
        const bodyText = jsonStr(body, 'text');
        if (bodyText) text = bodyText;
        if ('female' in body) {
          isFemale = jsonBoolVal(body, 'female', isFemale);
        }
      } catch {
        // ignore invalid post body, fallback to query
      }
    }

    let cleanText = text.replace(TTS_STRIP_RE, '').trim();
    if (!cleanText) {
      res.status(400).json({ error: 'Text parameter required' });
      return;
    }
    const runes = Array.from(cleanText);
    if (runes.length > 200) {
      cleanText = runes.slice(0, 200).join('');
    }
    let speechText = cleanText.replace(/单张/g, '丹张');
    speechText = speechText.replace(TTS_DAN_LEAD_RE, '丹$1');

    const genderTag = isFemale ? 'f' : 'm';
    const per = isFemale ? '0' : '1';
    const cacheKey = `${cleanText}_${genderTag}`;

    const cached = ttsCache.get(cacheKey);
    if (cached) {
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', String(cached.byteLength));
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      res.status(200).send(cached);
      return;
    }

    const encodedSpeech = encodeURIComponent(speechText);
    const endpoints = [
      `https://fanyi.baidu.com/gettts?lan=zh&per=${per}&text=${encodedSpeech}&spd=6&source=web`,
      `https://tts.baidu.com/text2audio?cuid=baike&lan=ZH&ctp=1&per=${per}&padd=&tp=1&tex=${encodedSpeech}`,
    ];

    for (const ep of endpoints) {
      try {
        const resp = await fetch(ep, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36',
            Referer: 'https://fanyi.baidu.com/',
          },
          signal: AbortSignal.timeout(2500),
        });
        const buf = Buffer.from(await resp.arrayBuffer());
        const ct = resp.headers.get('content-type') || '';
        if (resp.ok && isValidTTSBytes(ct, buf)) {
          ttsCache.set(cacheKey, buf);
          res.setHeader('Content-Type', 'audio/mpeg');
          res.setHeader('Content-Length', String(buf.byteLength));
          res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
          res.status(200).send(buf);
          return;
        }
      } catch {
        // try next endpoint
      }
    }

    const voiceName = isFemale ? 'zh-CN-XiaoxiaoNeural' : 'zh-CN-YunxiNeural';
    const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'><voice name='${voiceName}'><prosody pitch='+0Hz' rate='+12%'>${escapeXml(cleanText)}</prosody></voice></speak>`;
    try {
      const edgeResp = await fetch(
        'https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/single/v1?trustedclienttoken=6A5AA1D4EA2D4738320C0F880E4CB756',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
          },
          body: JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataversion: '1.0',
                  name: 'speech',
                  outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
                  type: 'audio',
                },
              },
            },
            script: ssml,
          }),
          signal: AbortSignal.timeout(2000),
        },
      );
      const buf = Buffer.from(await edgeResp.arrayBuffer());
      const ct = edgeResp.headers.get('content-type') || '';
      if (edgeResp.ok && isValidTTSBytes(ct, buf)) {
        ttsCache.set(cacheKey, buf);
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', String(buf.byteLength));
        res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
        res.status(200).send(buf);
        return;
      }
    } catch {
      // ignore
    }

    res.status(500).json({ error: 'TTS synthesis temporary failure' });
  };

  router.get('/tts', handleTTS);
  router.post('/tts', handleTTS);

  // =========================================================================
  // 3. Shisanshui Multi-Table Booking Train HTTP APIs
  // =========================================================================
  const emitHTTPDepositUpdate = (raw: unknown) => {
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

  const bookingFailStatus = (resObj: Record<string, unknown>): number => {
    return resObj.reason === 'booking_unauthorized' ? 403 : 400;
  };

  router.get('/booking/my-status', (req, res) => {
    const fbID =
      (typeof req.query.playerId === 'string' && req.query.playerId) ||
      (typeof req.query.userId === 'string' && req.query.userId) ||
      '';
    const u = bookingUserFromRequest(req, hub.storage, fbID);
    if (u.errStatus !== 0) {
      res.status(u.errStatus).json({ success: false, error: u.errMsg });
      return;
    }
    const joinedRooms = hub.booking.getUserBookingStatus(u.userId);
    res.json({
      success: true,
      joinedRooms,
      serverTs: nowMs(),
    });
  });

  router.get('/booking/carriage', (req, res) => {
    const fbID =
      (typeof req.query.playerId === 'string' && req.query.playerId) ||
      (typeof req.query.userId === 'string' && req.query.userId) ||
      '';
    const u = bookingUserFromRequest(req, hub.storage, fbID);
    if (u.errStatus !== 0) {
      res.status(u.errStatus).json({ success: false, error: u.errMsg });
      return;
    }
    const pName =
      u.playerName ||
      (typeof req.query.playerName === 'string' && req.query.playerName) ||
      '茶客';
    const av =
      u.avatar ||
      (typeof req.query.avatar === 'string' && req.query.avatar) ||
      '👑';
    const sceneMode = typeof req.query.sceneMode === 'string' ? req.query.sceneMode : '';
    const carriageId = typeof req.query.carriageId === 'string' ? req.query.carriageId : '';
    const reqNum = Number.parseInt(typeof req.query.carriageNumber === 'string' ? req.query.carriageNumber : '0', 10) || 0;

    const state = hub.booking.getState(sceneMode, u.userId, pName, av, carriageId, reqNum);
    const notifs = state.settledNotifications as BookingSettledNotification[] | undefined;
    if (notifs && notifs.length > 0) {
      hub.emitBookingNotifications(notifs);
    }
    emitHTTPDepositUpdate(state.depositNotice);

    let ok = Boolean(state.ok);
    if (typeof state.error === 'string' && state.error) ok = false;
    state.success = ok;
    res.status(ok ? 200 : bookingFailStatus(state)).json(state);
  });

  router.post('/booking/select-seat', (req, res) => {
    if (!bookingWriteLimiter.allow(`bk:${clientIPFromRequest(req)}`, 120, 60_000)) {
      res.status(429).json({ success: false, error: '操作过于频繁，请稍后再试' });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const fbID = jsonStr(payload, 'playerId') || jsonStr(payload, 'userId');
    const u = bookingUserFromRequest(req, hub.storage, fbID);
    if (u.errStatus !== 0) {
      res.status(u.errStatus).json({ success: false, error: u.errMsg });
      return;
    }
    const reqCNum = jsonIntVal(payload, 'carriageNumber', 0);
    if (reqCNum < 0 || reqCNum > BOOKING_MAX_CARRIAGES) {
      res.status(400).json({ success: false, error: `车厢编号超出有效范围 (1-${BOOKING_MAX_CARRIAGES})` });
      return;
    }
    const pName = u.playerName || jsonStr(payload, 'playerName') || '茶客';
    const av = u.avatar || jsonStr(payload, 'avatar') || '👑';
    const seat = jsonStr(payload, 'seat') || '东';
    const resData = hub.booking.selectSeat(
      jsonStr(payload, 'sceneMode'),
      u.userId,
      pName,
      av,
      seat,
      jsonStr(payload, 'carriageId'),
      reqCNum,
    );
    const ok = Boolean(resData.ok);
    resData.success = ok;
    if (ok) {
      emitHTTPDepositUpdate(resData.depositNotice);
      hub.broadcastPresenceAndPlayers();
      res.status(200).json(resData);
    } else {
      res.status(bookingFailStatus(resData)).json(resData);
    }
  });

  router.post('/booking/pick-table', (req, res) => {
    if (!bookingWriteLimiter.allow(`bk:${clientIPFromRequest(req)}`, 120, 60_000)) {
      res.status(429).json({ success: false, error: '操作过于频繁，请稍后再试' });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const fbID = jsonStr(payload, 'playerId') || jsonStr(payload, 'userId');
    const u = bookingUserFromRequest(req, hub.storage, fbID);
    if (u.errStatus !== 0) {
      res.status(u.errStatus).json({ success: false, error: u.errMsg });
      return;
    }
    const reqCNum = jsonIntVal(payload, 'carriageNumber', 0);
    if (reqCNum < 0 || reqCNum > BOOKING_MAX_CARRIAGES) {
      res.status(400).json({ success: false, error: `车厢编号超出有效范围 (1-${BOOKING_MAX_CARRIAGES})` });
      return;
    }
    const pName = u.playerName || jsonStr(payload, 'playerName') || '茶客';
    const av = u.avatar || jsonStr(payload, 'avatar') || '👑';
    const resData = hub.booking.pickTable(
      jsonStr(payload, 'sceneMode'),
      u.userId,
      pName,
      av,
      jsonStr(payload, 'carriageId'),
      reqCNum,
      jsonIntVal(payload, 'tableIndex', 0),
    );
    const ok = Boolean(resData.ok);
    resData.success = ok;
    if (ok) {
      emitHTTPDepositUpdate(resData.depositNotice);
      res.status(200).json(resData);
    } else {
      res.status(bookingFailStatus(resData)).json(resData);
    }
  });

  router.post('/booking/submit', (req, res) => {
    if (!bookingWriteLimiter.allow(`bk:${clientIPFromRequest(req)}`, 120, 60_000)) {
      res.status(429).json({ success: false, error: '操作过于频繁，请稍后再试' });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const fbID = jsonStr(payload, 'playerId') || jsonStr(payload, 'userId');
    const u = bookingUserFromRequest(req, hub.storage, fbID);
    if (u.errStatus !== 0) {
      res.status(u.errStatus).json({ success: false, error: u.errMsg });
      return;
    }
    const reqCNum = jsonIntVal(payload, 'carriageNumber', 0);
    if (reqCNum < 0 || reqCNum > BOOKING_MAX_CARRIAGES) {
      res.status(400).json({ success: false, error: `车厢编号超出有效范围 (1-${BOOKING_MAX_CARRIAGES})` });
      return;
    }
    const pName = u.playerName || jsonStr(payload, 'playerName') || '茶客';
    const av = u.avatar || jsonStr(payload, 'avatar') || '👑';
    const isGrace = jsonBoolVal(payload, 'isGraceSubmission', false) && isInBookingGraceWindow();
    const resData = hub.booking.submitHand(
      jsonStr(payload, 'sceneMode'),
      u.userId,
      pName,
      av,
      jsonStr(payload, 'carriageId'),
      reqCNum,
      jsonIntVal(payload, 'tableIndex', 0),
      jsonStr(payload, 'playerSeat'),
      payload.playerHand,
      isGrace,
    );
    const ok = Boolean(resData.ok);
    resData.success = ok;
    const notifs = resData.settledNotifications as BookingSettledNotification[] | undefined;
    if (notifs && notifs.length > 0) {
      hub.emitBookingNotifications(notifs);
    }
    if (ok) {
      emitHTTPDepositUpdate(resData.depositNotice);
      hub.broadcastPresenceAndPlayers();
      res.status(200).json(resData);
    } else {
      res.status(bookingFailStatus(resData)).json(resData);
    }
  });

  router.post('/booking/advance-carriage', (req, res) => {
    if (!bookingWriteLimiter.allow(`bk:${clientIPFromRequest(req)}`, 120, 60_000)) {
      res.status(429).json({ success: false, error: '操作过于频繁，请稍后再试' });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const fbID = jsonStr(payload, 'playerId') || jsonStr(payload, 'userId');
    const u = bookingUserFromRequest(req, hub.storage, fbID);
    if (u.errStatus !== 0) {
      res.status(u.errStatus).json({ success: false, error: u.errMsg });
      return;
    }
    const pName = u.playerName || jsonStr(payload, 'playerName') || '茶客';
    const av = u.avatar || jsonStr(payload, 'avatar') || '👑';
    const resData = hub.booking.advanceCarriage(
      jsonStr(payload, 'sceneMode'),
      u.userId,
      pName,
      av,
      jsonBoolVal(payload, 'createFresh', false),
    );
    const ok = Boolean(resData.ok);
    resData.success = ok;
    if (ok) {
      emitHTTPDepositUpdate(resData.depositNotice);
      hub.broadcastPresenceAndPlayers();
      res.status(200).json(resData);
    } else {
      res.status(bookingFailStatus(resData)).json(resData);
    }
  });

  router.post('/booking/simulate-settle', (req, res) => {
    if (!bookingWriteLimiter.allow(`bk:${clientIPFromRequest(req)}`, 120, 60_000)) {
      res.status(429).json({ success: false, error: '操作过于频繁，请稍后再试' });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const fbID = jsonStr(payload, 'playerId') || jsonStr(payload, 'userId');
    const u = bookingUserFromRequest(req, hub.storage, fbID);
    if (u.errStatus !== 0) {
      res.status(u.errStatus).json({ success: false, error: u.errMsg });
      return;
    }
    const reqCNum = jsonIntVal(payload, 'carriageNumber', 0);
    if (reqCNum < 0 || reqCNum > BOOKING_MAX_CARRIAGES) {
      res.status(400).json({ success: false, error: `车厢编号超出有效范围 (1-${BOOKING_MAX_CARRIAGES})` });
      return;
    }
    const resData = hub.booking.simulateSettlement(
      jsonStr(payload, 'sceneMode'),
      u.userId,
      jsonStr(payload, 'carriageId'),
      reqCNum,
    );
    const ok = Boolean(resData.ok);
    resData.success = ok;
    res.status(ok ? 200 : bookingFailStatus(resData)).json(resData);
  });

  router.post('/booking/ack-settlement', (req, res) => {
    let payload: Record<string, unknown> = {};
    try {
      payload = parseBodyPayload(req);
    } catch {
      payload = {};
    }
    const fbID = jsonStr(payload, 'playerId') || jsonStr(payload, 'userId');
    const u = bookingUserFromRequest(req, hub.storage, fbID);
    if (u.errStatus !== 0) {
      res.status(u.errStatus).json({ success: false, error: u.errMsg });
      return;
    }
    if (u.userId && u.userId !== 'guest') {
      hub.booking.ackSettlements(u.userId);
    }
    res.json({ success: true });
  });

  // =========================================================================
  // 4. Database Export, User Sync, Profile & Points Ledger
  // =========================================================================
  router.get('/database/export', (req, res) => {
    let allowed = false;
    let out: Record<string, unknown> = {};
    hub.storage.withDBRead((db) => {
      allowed = hub.storage.authenticateAdmin(req, db);
      if (!allowed) return;
      const sanitized: Record<string, unknown> = {};
      for (const [k, p] of Object.entries(db.profiles)) {
        sanitized[k] = sanitizeProfileForClientWithDB(p, db);
      }
      const ledgerCopy: Record<string, PointsTx[]> = {};
      for (const [uid, list] of Object.entries(db.pointsLedger || {})) {
        ledgerCopy[uid] = [...(list || [])];
      }
      out = {
        profiles: sanitized,
        records: [...(db.records || [])] as MatchRecord[],
        authorizedPhones: [...(db.authorizedPhones || [])],
        bookingAuthorizedPhones: [...(db.bookingAuthorizedPhones || [])],
        adminPhones: [...(db.adminPhones || [])],
        revokedPhones: [...(db.revokedPhones || [])],
        adminLogs: [...(db.adminLogs || [])] as AdminLog[],
        systemAnnouncements: [...(db.systemAnnouncements || [])] as SystemAnnouncement[],
        pointsLedger: ledgerCopy,
      };
    });
    if (!allowed) {
      res.status(403).json({ success: false, error: '需要管理员权限方可导出数据' });
      return;
    }
    res.json(out);
  });

  router.post('/user/sync', (req, res) => {
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const profMap =
      payload.profile && typeof payload.profile === 'object' && !Array.isArray(payload.profile)
        ? (payload.profile as Record<string, unknown>)
        : {};

    let status = 200;
    let respBody: Record<string, unknown> = {};

    hub.storage.withDBWrite((db) => {
      const authUser = hub.storage.authenticateRequest(req, db);
      if (!authUser) {
        status = 401;
        respBody = { success: false, error: '会话无效或未登录，请重新登录' };
        return false;
      }
      const reqID = jsonStr(profMap, 'id');
      if (reqID && reqID !== authUser.id) {
        status = 403;
        respBody = { success: false, error: '无权同步他人账号数据' };
        return false;
      }
      const { allowed, revoked } = isUserAuthorizedAndNotRevoked(hub.storage, db, authUser.phone || '');
      if (revoked || !allowed) {
        delete db.profiles[authUser.id];
        status = 200;
        respBody = {
          success: false,
          notFound: true,
          revoked: true,
          error: '该账号手机号授权已被管理员移除，已注销',
        };
        return true;
      }
      if (authUser.isBanned) {
        status = 403;
        respBody = { success: false, error: '该账号已被封禁，禁止同步操作' };
        return false;
      }

      const name = stripControlChars(jsonStr(profMap, 'name'));
      if (name && Array.from(name).length <= 3) {
        authUser.name = name;
      }
      let av = stripControlChars(jsonStr(profMap, 'avatar'));
      if (av) {
        const avRunes = Array.from(av);
        if (avRunes.length > 12) av = avRunes.slice(0, 12).join('');
        authUser.avatar = av;
      }
      authUser.updatedAt = nowMs();

      respBody = {
        success: true,
        coins: authUser.coins,
        rating: authUser.rating,
        level: authUser.level,
        stats: authUser.stats,
        profile: sanitizeProfileForClientWithDB(authUser, db),
      };
      return true;
    });

    res.status(status).json(respBody);
  });

  router.post('/user/profile', (req, res) => {
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const cleanName = stripControlChars(jsonStr(payload, 'name'));
    if (Array.from(cleanName).length > 3) {
      res.status(400).json({ success: false, error: '昵称长度不能超过3个字' });
      return;
    }

    let status = 200;
    let respBody: Record<string, unknown> = {};
    let changed = false;

    hub.storage.withDBWrite((db) => {
      const authUser = hub.storage.authenticateRequest(req, db);
      if (!authUser) {
        status = 401;
        respBody = { success: false, error: '请先登录后再修改资料' };
        return false;
      }
      if (cleanName) authUser.name = cleanName;
      let av = stripControlChars(jsonStr(payload, 'avatar'));
      if (av) {
        const avRunes = Array.from(av);
        if (avRunes.length > 12) av = avRunes.slice(0, 12).join('');
        authUser.avatar = av;
      }
      authUser.updatedAt = nowMs();
      changed = true;
      respBody = {
        success: true,
        profile: sanitizeProfileForClientWithDB(authUser, db),
      };
      return true;
    });

    if (changed) hub.broadcastTeahousePlayers();
    res.status(status).json(respBody);
  });

  router.get('/points/ledger', (req, res) => {
    let status = 200;
    let respBody: Record<string, unknown> = {};
    hub.storage.withDBRead((db) => {
      const authUser = hub.storage.authenticateRequest(req, db);
      if (!authUser) {
        status = 401;
        respBody = { success: false, error: '请先登录查看账单流水' };
        return;
      }
      const txs = [...(db.pointsLedger[authUser.id] || [])];
      respBody = {
        success: true,
        ledger: txs,
        transactions: txs,
      };
    });
    res.status(status).json(respBody);
  });

  // =========================================================================
  // 5. Authentication (/auth/register, /login, /check-session)
  // =========================================================================
  router.post('/auth/register', (req, res) => {
    if (!authReqLimiter.allow(`reg:${clientIPFromRequest(req)}`, 25, 60_000)) {
      res.status(429).json({ success: false, error: '注册请求过于频繁，请稍后再试' });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }

    const cleanPhone = normalizePhone(jsonStr(payload, 'phone'));
    const password = jsonStr(payload, 'password').trim();
    const nickname = stripControlChars(jsonStr(payload, 'nickname'));
    let avatar = stripControlChars(jsonStr(payload, 'avatar'));
    const avRunes = Array.from(avatar);
    if (avRunes.length > 12) avatar = avRunes.slice(0, 12).join('');

    if (!cleanPhone || !password) {
      res.json({ success: false, error: '请填写完整的手机号和密码' });
      return;
    }
    if (Array.from(password).length !== 6) {
      res.json({ success: false, error: '密码必须为六位数' });
      return;
    }
    if (cleanPhone.length < 5) {
      res.json({ success: false, error: '手机号格式不正确' });
      return;
    }
    if (Array.from(nickname).length > 3) {
      res.json({ success: false, error: '昵称长度不能超过3个字' });
      return;
    }

    let respBody: Record<string, unknown> = {};
    let didRegister = false;

    hub.storage.withDBWrite((db) => {
      const isRevoked = (db.revokedPhones || []).some((rp) => phonesMatch(rp, cleanPhone));
      if (isRevoked) {
        respBody = {
          success: false,
          error: '该手机号授权已被管理员移除，请联系管理员重新授权后方可注册',
        };
        return false;
      }

      let { allowedPhones, adminPhones } = hub.storage.getAllowedAndAdminPhones(db);
      let isAuth = isPhoneInList(cleanPhone, allowedPhones) || isPhoneInList(cleanPhone, adminPhones);
      const sandboxMode = hub.storage.isOpenSandboxMode();

      if (!isAuth && sandboxMode) {
        if (!isPhoneInList(cleanPhone, db.authorizedPhones)) {
          db.authorizedPhones.push(cleanPhone);
        }
        if (!isPhoneInList(cleanPhone, db.bookingAuthorizedPhones)) {
          db.bookingAuthorizedPhones.push(cleanPhone);
        }
        if (Object.keys(db.profiles).length === 0 && (db.adminPhones?.length ?? 0) === 0) {
          db.adminPhones.push(cleanPhone);
        }
        ({ allowedPhones, adminPhones } = hub.storage.getAllowedAndAdminPhones(db));
        isAuth = true;
      }

      if (!isAuth) {
        respBody = {
          success: false,
          error: '该手机号未获得 Telegram Bot 授权白名单！必须先由管理员在 Bot 中发送 /authphone 授权后方可注册。',
        };
        return false;
      }

      const isAdmin = isPhoneInList(cleanPhone, adminPhones);
      let existing: UserProfile | null = null;
      for (const p of Object.values(db.profiles)) {
        if (p && p.phone && phonesMatch(p.phone, cleanPhone)) {
          if (p.isBanned) {
            const reason = p.bannedReason || '违规操作';
            respBody = { success: false, error: `该账号已被封禁：${reason}` };
            return false;
          }
          if (p.password) {
            respBody = { success: false, error: '该授权手机号已注册过账号，请直接使用手机号登录' };
            return false;
          }
          existing = p;
          break;
        }
      }

      const sessToken = generateSecureSessionToken();
      const now = nowMs();
      const sessExp = now + SESSION_TTL_MS;
      const suf = cleanPhone.length > 4 ? cleanPhone.slice(-4) : cleanPhone;

      if (existing) {
        const finalName = nickname || existing.name || `茶客${suf}`;
        existing.password = hashPassword(password);
        existing.name = finalName;
        if (avatar) {
          existing.avatar = avatar;
        } else if (!existing.avatar) {
          existing.avatar = '👑';
        }
        existing.isAdmin = isAdmin;
        existing.updatedAt = now;
        existing.sessionToken = sessToken;
        existing.sessionExpiresAt = sessExp;
        appendAdminLog(
          db,
          'USER_REGISTER',
          sandboxMode ? 'Sandbox Auth' : 'Telegram Auth',
          cleanPhone,
          `白名单预建用户激活注册成功: ${existing.name} (📱 ${cleanPhone}, UID: ${existing.id})`,
          0,
        );
        didRegister = true;
        respBody = {
          success: true,
          profile: sanitizeProfileForClientWithDB(existing, db),
          sessionToken: sessToken,
        };
        return true;
      }

      const finalName = nickname || `茶客${suf}`;
      const finalAvatar = avatar || '👑';
      let newID = `USER-${1000 + cryptoIntn(9000)}`;
      while (db.profiles[newID]) {
        newID = `USER-${1000 + cryptoIntn(9000)}`;
      }
      const initialCoins = sandboxMode ? SANDBOX_INITIAL_COINS : 0;
      const newProf: UserProfile = {
        id: newID,
        username: cleanPhone,
        password: hashPassword(password),
        name: finalName,
        avatar: finalAvatar,
        phone: cleanPhone,
        isAdmin,
        isBanned: false,
        coins: initialCoins,
        rating: 1800,
        level: 1,
        lastCheckinDate: '',
        registeredAt: now,
        updatedAt: now,
        stats: defaultStatsMap(),
        sessionToken: sessToken,
        sessionExpiresAt: sessExp,
      };
      db.profiles[newID] = newProf;
      if (initialCoins > 0) {
        recordServerPointsTx(
          db,
          newID,
          'admin_grant',
          `茶楼开户体验积分 (+${initialCoins})`,
          initialCoins,
          initialCoins,
        );
      }
      appendAdminLog(
        db,
        'USER_REGISTER',
        sandboxMode ? 'Sandbox Auth' : 'Telegram Auth',
        cleanPhone,
        `新用户注册: ${newProf.name} (📱 ${cleanPhone}, UID: ${newID})，初始筹码: ${initialCoins}`,
        initialCoins,
      );
      didRegister = true;
      respBody = {
        success: true,
        profile: sanitizeProfileForClientWithDB(newProf, db),
        sessionToken: sessToken,
      };
      return true;
    });

    if (didRegister) {
      hub.broadcastTeahousePlayers();
    }
    res.json(respBody);
  });

  router.post('/auth/login', (req, res) => {
    const clientIP = clientIPFromRequest(req);
    if (!authReqLimiter.allow(`login:${clientIP}`, 60, 60_000)) {
      res.status(429).json({ success: false, error: '登录请求过于频繁，请稍后再试' });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }

    const rawIdent = jsonStr(payload, 'phone') || jsonStr(payload, 'username');
    const cleanPhone = normalizePhone(rawIdent);
    const password = jsonStr(payload, 'password').trim();
    if (!cleanPhone || !password) {
      res.json({ success: false, error: '请输入手机号和密码' });
      return;
    }
    if (cleanPhone.length < 5) {
      res.json({ success: false, error: '手机号格式不正确' });
      return;
    }

    const lockKey = `${clientIP}|${cleanPhone}`;
    const lockState = loginFailGuard.isLocked(lockKey);
    if (lockState.locked) {
      res.status(429).json({
        success: false,
        error: `密码尝试失败次数过多，账号登录已被临时锁定，请 ${lockState.remSeconds} 秒后再试`,
      });
      return;
    }

    let respBody: Record<string, unknown> = {};
    let loginSucceeded = false;
    let loginFailed = false;
    let loggedInUserID = '';

    hub.storage.withDBWrite((db) => {
      let found: UserProfile | null = null;
      for (const p of Object.values(db.profiles)) {
        if (p && p.phone && phonesMatch(p.phone, cleanPhone)) {
          found = p;
          break;
        }
      }
      const { allowedPhones, adminPhones } = hub.storage.getAllowedAndAdminPhones(db);
      if (!found) {
        if (isPhoneInList(cleanPhone, allowedPhones) || isPhoneInList(cleanPhone, adminPhones)) {
          respBody = {
            success: false,
            needRegister: true,
            error: '该手机号已在白名单授权，但尚未激活注册。请先点击【注册账号】设置您的6位密码与牌桌昵称！',
          };
          return false;
        }
        loginFailed = true;
        respBody = { success: false, error: '该手机号尚未注册或密码错误，请先注册' };
        return false;
      }
      if (found.isBanned) {
        const reason = found.bannedReason || '违规操作';
        respBody = { success: false, error: `该账号已被管理员封禁: ${reason}` };
        return false;
      }
      const { allowed, revoked } = isUserAuthorizedAndNotRevoked(hub.storage, db, found.phone || '');
      if (revoked || !allowed) {
        delete db.profiles[found.id];
        respBody = {
          success: false,
          error: '该账号绑定的手机号授权已被管理员移除，账号已注销。如需使用请联系管理员重新授权。',
        };
        return true;
      }
      if (!found.password || !found.password.trim()) {
        respBody = {
          success: false,
          needRegister: true,
          error: '该手机号已在白名单授权，但尚未激活注册。请先点击【注册账号】设置您的6位密码与牌桌昵称！',
        };
        return false;
      }
      if (!verifyPassword(password, found.password)) {
        loginFailed = true;
        if (found.password.includes(':') && !found.password.startsWith('sha256$')) {
          respBody = { success: false, error: '检测到旧版密码格式迁移，请联系管理员在 Telegram Bot 重新授权或重置' };
          return false;
        }
        respBody = { success: false, error: '手机号或密码不正确' };
        return false;
      }
      if (!found.password.startsWith('pbkdf2$')) {
        found.password = hashPassword(password);
      }

      const sessToken = generateSecureSessionToken();
      const now = nowMs();
      found.sessionToken = sessToken;
      found.sessionExpiresAt = now + SESSION_TTL_MS;
      found.updatedAt = now;
      loginSucceeded = true;
      loggedInUserID = found.id;
      respBody = {
        success: true,
        profile: sanitizeProfileForClientWithDB(found, db),
        sessionToken: sessToken,
      };
      return true;
    });

    if (loginSucceeded) {
      loginFailGuard.reset(lockKey);
      if (loggedInUserID) hub.revokeLoginSessions(loggedInUserID);
    } else if (loginFailed) {
      loginFailGuard.recordFailure(lockKey);
    }

    res.json(respBody);
  });

  router.post('/auth/check-session', (req, res) => {
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const userID = jsonStr(payload, 'userId');
    const sessToken = jsonStr(payload, 'sessionToken');
    let respBody: Record<string, unknown> = {};

    hub.storage.withDBWrite((db) => {
      const user = db.profiles[userID];
      if (!user) {
        respBody = { success: true, valid: false, sessionExpired: true, error: '用户不存在或已被清理' };
        return false;
      }
      if (user.isBanned) {
        respBody = {
          success: true,
          valid: false,
          sessionExpired: true,
          banned: true,
          error: '该账号已被管理员封禁，当前会话已失效',
        };
        return false;
      }
      const { allowed, revoked } = isUserAuthorizedAndNotRevoked(hub.storage, db, user.phone || '');
      if (revoked || !allowed) {
        delete db.profiles[user.id];
        respBody = {
          success: true,
          valid: false,
          sessionExpired: true,
          error: '该账号手机号授权已被管理员移出白名单，账号已注销',
        };
        return true;
      }
      if (
        (user.sessionToken || user.password) &&
        (!sessToken || !user.sessionToken || !safeTokenEqual(user.sessionToken, sessToken))
      ) {
        respBody = {
          success: true,
          valid: false,
          sessionExpired: true,
          error: '您的账号已在另一台设备登录或会话已失效，当前会话已失效',
        };
        return false;
      }
      const now = nowMs();
      if (user.sessionExpiresAt && user.sessionExpiresAt > 0 && now > user.sessionExpiresAt) {
        user.sessionToken = '';
        user.sessionExpiresAt = 0;
        respBody = {
          success: true,
          valid: false,
          sessionExpired: true,
          error: '登录会话已超过有效期，请重新登录',
        };
        return true;
      }
      let dirty = false;
      if (
        user.sessionToken &&
        (!user.sessionExpiresAt || user.sessionExpiresAt - now < SESSION_TTL_MS - 24 * 3600 * 1000)
      ) {
        user.sessionExpiresAt = now + SESSION_TTL_MS;
        dirty = true;
      }
      respBody = {
        success: true,
        valid: true,
        coins: user.coins,
        rating: user.rating,
        level: user.level,
        name: user.name,
        stats: user.stats,
        profile: sanitizeProfileForClientWithDB(user, db),
      };
      return dirty;
    });

    res.json(respBody);
  });

  // =========================================================================
  // 6. User Search, Points Transfer, Voice, Teahouse Roster, Presence & Rooms
  // =========================================================================
  router.get('/users/search', (req, res) => {
    const rawPhone = typeof req.query.phone === 'string' ? req.query.phone.trim() : '';
    const cleanPhone = normalizePhone(rawPhone);
    let status = 200;
    let respBody: Record<string, unknown> = {};

    hub.storage.withDBRead((db) => {
      if (!hub.storage.authenticateRequest(req, db)) {
        status = 401;
        respBody = { success: false, error: '请先登录后再查找茶客' };
        return;
      }
      if (!cleanPhone) {
        status = 400;
        respBody = { success: false, error: '请输入要搜索的手机号' };
        return;
      }
      const found = findUserInDB(cleanPhone, db);
      if (!found && cleanPhone.length >= 7) {
        const { allowedPhones, adminPhones } = hub.storage.getAllowedAndAdminPhones(db);
        if (isPhoneInList(cleanPhone, allowedPhones) || isPhoneInList(cleanPhone, adminPhones)) {
          const suf = cleanPhone.length > 4 ? cleanPhone.slice(-4) : cleanPhone;
          respBody = {
            success: true,
            user: {
              id: '',
              name: `茶客${suf}`,
              username: maskPhoneDisplay(cleanPhone),
              phone: maskPhoneDisplay(cleanPhone),
              coins: 0,
              rating: 1800,
              level: 1,
              avatar: '👑',
              isAdmin: isPhoneInList(cleanPhone, adminPhones),
              isBanned: false,
              pendingActivation: true,
            },
          };
          return;
        }
      }
      if (!found) {
        respBody = { success: false, error: '未找到该手机号对应的茶客，请确认手机号是否正确或已获白名单授权' };
        return;
      }
      const maskedPhone = maskPhoneDisplay(found.phone || '');
      let maskedUser = found.username || '';
      if (normalizePhone(maskedUser).length >= 7) {
        maskedUser = maskPhoneDisplay(maskedUser);
      }
      respBody = {
        success: true,
        user: {
          id: found.id,
          name: found.name,
          username: maskedUser,
          phone: maskedPhone,
          coins: found.coins,
          rating: found.rating,
          level: found.level,
          avatar: found.avatar,
          isAdmin: Boolean(found.isAdmin),
          isBanned: Boolean(found.isBanned),
        },
      };
    });

    res.status(status).json(respBody);
  });

  router.post('/points/transfer', (req, res) => {
    if (!transferReqLimiter.allow(`xfer:${clientIPFromRequest(req)}`, 30, 60_000)) {
      res.status(429).json({ success: false, error: '赠送请求过于频繁，请稍后再试' });
      return;
    }
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const senderID = jsonStr(payload, 'senderId');
    const recipientID = jsonStr(payload, 'recipientId');
    const recipientPhone = jsonStr(payload, 'recipientPhone');
    const amt = jsonIntVal(payload, 'amount', 0);

    let status = 200;
    let respBody: Record<string, unknown> = {};
    let senderSnap: UserProfile | null = null;
    let recSnap: UserProfile | null = null;
    let transferred = false;

    hub.storage.withDBWrite((db) => {
      const authUser = hub.storage.authenticateRequest(req, db);
      if (!authUser) {
        status = 401;
        respBody = { success: false, error: '请先登录后再赠送筹码' };
        return false;
      }
      if (senderID && senderID !== authUser.id) {
        status = 403;
        respBody = { success: false, error: '身份校验失败，禁止操作他人账户' };
        return false;
      }
      if (amt <= 0 || amt > 10_000_000) {
        status = 400;
        respBody = { success: false, error: '赠送筹码数量无效 (需为 1 - 10,000,000 之间的整数)' };
        return false;
      }
      if (authUser.isBanned) {
        status = 403;
        respBody = { success: false, error: '当前账号已被封禁，禁止划转筹码' };
        return false;
      }
      if (authUser.coins < amt) {
        respBody = { success: false, error: `持有筹码不足，当前仅有 ${authUser.coins} 分，无法赠送` };
        return false;
      }

      let recipient: UserProfile | null = null;
      if (recipientID) recipient = db.profiles[recipientID] ?? null;
      if (!recipient && recipientPhone) recipient = findUserInDB(recipientPhone, db);
      if (!recipient && recipientPhone) {
        const cleanRec = normalizePhone(recipientPhone);
        if (cleanRec.length >= 7) {
          const { allowedPhones, adminPhones } = hub.storage.getAllowedAndAdminPhones(db);
          if (isPhoneInList(cleanRec, allowedPhones) || isPhoneInList(cleanRec, adminPhones)) {
            recipient = hub.storage.ensureUserProfile(cleanRec, db, 0);
          }
        }
      }
      if (!recipient) {
        respBody = { success: false, error: '未找到该接收手机号对应的已授权茶客' };
        return false;
      }
      if (recipient.isBanned) {
        respBody = { success: false, error: '对方账号当前处于封禁状态，无法接收筹码' };
        return false;
      }
      const sPhone = normalizePhone(authUser.phone || '');
      const rPhone = normalizePhone(recipient.phone || '');
      if (recipient.id === authUser.id || (sPhone && rPhone && sPhone === rPhone)) {
        respBody = { success: false, error: '不能向自己的手机号赠送筹码' };
        return false;
      }
      if (recipient.coins + amt > 2_000_000_000) {
        respBody = { success: false, error: '接收方积分余额已达上限' };
        return false;
      }

      const now = nowMs();
      authUser.coins = safeAddCoins(authUser.coins, -amt);
      recipient.coins = safeAddCoins(recipient.coins, amt);
      authUser.updatedAt = now;
      recipient.updatedAt = now;

      const recDesc = recipient.phone || recipient.id;
      const sndDesc = authUser.phone || authUser.id;
      recordServerPointsTx(
        db,
        authUser.id,
        'transfer_out',
        `向 ${recipient.name} (${recDesc}) 赠送筹码`,
        -amt,
        authUser.coins,
      );
      recordServerPointsTx(
        db,
        recipient.id,
        'transfer_in',
        `收到 ${authUser.name} (${sndDesc}) 赠送筹码`,
        amt,
        recipient.coins,
      );
      appendAdminLog(
        db,
        'POINTS_TRANSFER',
        authUser.name,
        recipient.name,
        `互赠筹码 ${amt} 分 (发起人: ${sndDesc} -> 接收人: ${recDesc})`,
        amt,
      );

      senderSnap = { ...authUser };
      recSnap = { ...recipient };
      transferred = true;

      respBody = {
        success: true,
        transferAmount: amt,
        senderCoins: authUser.coins,
        recipientCoins: recipient.coins,
        senderProfile: sanitizeProfileForClientWithDB(authUser, db),
        recipientProfile: sanitizeProfileForClientWithDB(recipient, db),
      };
      return true;
    });

    if (transferred && senderSnap && recSnap) {
      const sSnap = senderSnap as UserProfile;
      const rSnap = recSnap as UserProfile;
      hub.broadcastJSON({
        type: 'user_coins_updated',
        userId: sSnap.id,
        phone: maskPhoneDisplay(sSnap.phone || ''),
        username: maskPhoneDisplay(sSnap.username || ''),
        name: sSnap.name,
        coins: sSnap.coins,
        rating: sSnap.rating,
        level: sSnap.level,
        delta: -amt,
      });
      hub.broadcastJSON({
        type: 'user_coins_updated',
        userId: rSnap.id,
        phone: maskPhoneDisplay(rSnap.phone || ''),
        username: maskPhoneDisplay(rSnap.username || ''),
        name: rSnap.name,
        coins: rSnap.coins,
        rating: rSnap.rating,
        level: rSnap.level,
        delta: amt,
      });
      hub.broadcastTeahousePlayers();
      hub.broadcastJSON({
        type: 'chat',
        message: {
          id: `gift_${nowMs()}`,
          sender: '钱庄管家',
          avatar: '🪙',
          text: `🎉 茶客【${sSnap.name}】向【${rSnap.name}】赠送了 ${formatIntComma(amt)} 分筹码！`,
          time: shanghaiHHMM(),
          channel: 'world',
          action: 'gift',
        },
      });
    }

    res.status(status).json(respBody);
  });

  router.post('/voice/upload', (req, res) => {
    if (!voiceUploadLimiter.allow(`voice:${clientIPFromRequest(req)}`, 25, 60_000)) {
      res.status(429).json({ success: false, error: '语音上传过于频繁，请稍后再试' });
      return;
    }
    let authed = false;
    hub.storage.withDBRead((db) => {
      authed = Boolean(hub.storage.authenticateRequest(req, db));
    });
    if (!authed) {
      res.status(401).json({ success: false, error: '请先登录后再发送语音消息' });
      return;
    }
    let body: Record<string, unknown>;
    try {
      body = parseBodyPayload(req, MAX_REQUEST_BODY_BYTES);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const rawAudio = jsonStr(body, 'audio').trim();
    const m = VOICE_DATA_URL_RE.exec(rawAudio);
    if (!m) {
      res.status(400).json({ success: false, error: '无效的语音音频格式' });
      return;
    }
    const decoded = Buffer.from(m[2], 'base64');
    if (decoded.byteLength === 0 || decoded.byteLength > VOICE_CLIP_MAX_BYTES) {
      res.status(413).json({ success: false, error: '语音文件过大或为空' });
      return;
    }
    const voiceID = `v_${nowMs()}_${randomHex(4)}`;
    voiceStore.set(voiceID, m[1], decoded);
    res.json({
      success: true,
      voiceId: voiceID,
      voiceUrl: `/api/voice/${voiceID}`,
    });
  });

  router.get('/voice/:id', (req, res) => {
    const rawID = String(req.params.id || '');
    const voiceID = rawID.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!voiceID) {
      res.status(404).json({ success: false, error: '语音已过期或不存在' });
      return;
    }
    const entry = voiceStore.get(voiceID);
    if (!entry) {
      res.status(404).json({ success: false, error: '语音已过期或不存在' });
      return;
    }
    res.setHeader('Content-Type', entry.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=900');
    res.setHeader('Content-Length', String(entry.data.byteLength));
    res.status(200).send(entry.data);
  });

  router.get('/teahouse/players', (_req, res) => {
    let players: TeahousePlayerItem[] = [];
    hub.storage.withDBRead((db) => {
      players = hub.getAllPlayers(db.profiles, db.bookingAuthorizedPhones || []);
    });
    const onlineCount = players.filter((p) => p.isOnline).length;
    res.json({
      success: true,
      count: players.length,
      onlineCount,
      players,
    });
  });

  router.get('/presence', (req, res) => {
    const counts = hub.getRealGamePresence();
    if (req.query.includePlayers === '1') {
      let players: TeahousePlayerItem[] = [];
      hub.storage.withDBRead((db) => {
        players = hub.getAllPlayers(db.profiles, db.bookingAuthorizedPhones || []);
      });
      res.json({
        success: true,
        yansan: counts.yansan,
        shisanshui: counts.shisanshui,
        mahjong: counts.mahjong,
        totalOnline: counts.totalOnline,
        sceneWaitingStats: counts.sceneWaitingStats,
        playersCount: players.length,
        players,
      });
      return;
    }
    res.json({
      success: true,
      yansan: counts.yansan,
      shisanshui: counts.shisanshui,
      mahjong: counts.mahjong,
      totalOnline: counts.totalOnline,
      sceneWaitingStats: counts.sceneWaitingStats,
    });
  });

  router.get('/rooms', (_req, res) => {
    const rooms = hub.buildSanitizedRoomsList();
    res.json({
      success: true,
      rooms,
    });
  });

  // =========================================================================
  // 7. Admin Control APIs (/api/admin/*)
  // =========================================================================
  const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    let allowed = false;
    hub.storage.withDBRead((db) => {
      allowed = hub.storage.authenticateAdmin(req, db);
    });
    if (!allowed) {
      res.status(403).json({ success: false, error: '管理员权限校验失败' });
      return;
    }
    next();
  };

  router.get('/admin/users', requireAdmin, (_req, res) => {
    const users: Record<string, unknown>[] = [];
    hub.storage.withDBRead((db) => {
      for (const p of Object.values(db.profiles)) {
        if (!p) continue;
        users.push({
          id: p.id,
          name: p.name,
          username: p.username,
          avatar: p.avatar,
          phone: p.phone || '未绑定',
          isAdmin: Boolean(p.isAdmin),
          bookingAuthorized: isBookingAuthorizedPhone(db, p.phone || ''),
          isBanned: Boolean(p.isBanned),
          bannedReason: p.bannedReason || '',
          coins: p.coins,
          rating: p.rating,
          level: p.level,
          updatedAt: p.updatedAt,
          stats: p.stats,
        });
      }
    });
    res.json({ success: true, users });
  });

  router.post('/admin/points/adjust', requireAdmin, (req, res) => {
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const targetID = jsonStr(payload, 'targetId');
    const phone = jsonStr(payload, 'phone');
    const adjType = jsonStr(payload, 'type') || 'add';
    const reason = jsonStr(payload, 'reason') || '管理员调整';
    const operator = jsonStr(payload, 'operator') || 'Admin';
    const num = jsonIntVal(payload, 'delta', 0);
    const absNum = Math.abs(num);
    if (!boundedIntAmount(absNum, 0, maxCoinAmountBound).ok) {
      res.status(400).json({ success: false, error: '单次调整金额超出安全上限 (100,000,000)' });
      return;
    }

    let status = 200;
    let respBody: Record<string, unknown> = {};
    let adjusted: UserProfile | null = null;
    let netDelta = 0;

    hub.storage.withDBWrite((db) => {
      let user: UserProfile | null = null;
      if (targetID) user = db.profiles[targetID] ?? null;
      if (!user && phone) user = findUserInDB(phone, db);
      if (!user) {
        status = 404;
        respBody = { success: false, error: '未找到目标用户' };
        return false;
      }
      const oldCoins = user.coins;
      if (adjType === 'set') {
        user.coins = num;
      } else if (adjType === 'subtract') {
        user.coins = addCoinsAllowNegative(oldCoins, -absNum);
      } else {
        user.coins = addCoinsAllowNegative(oldCoins, absNum);
      }
      user.updatedAt = nowMs();
      netDelta = user.coins - oldCoins;
      if (netDelta !== 0) {
        const txType = netDelta < 0 ? 'admin_deduct' : 'admin_grant';
        const sign = netDelta >= 0 ? '+' : '';
        recordServerPointsTx(db, user.id, txType, `${reason} (${sign}${netDelta})`, netDelta, user.coins);
      }
      const sign = netDelta >= 0 ? '+' : '';
      appendAdminLog(
        db,
        `POINTS_${adjType.toUpperCase()}`,
        operator,
        user.name,
        `${reason}: ${oldCoins} -> ${user.coins} (变动: ${sign}${netDelta})`,
        netDelta,
      );
      adjusted = { ...user };
      respBody = {
        success: true,
        user: sanitizeProfileForClientWithDB(user, db),
        oldCoins,
        newCoins: user.coins,
        delta: netDelta,
      };
      return true;
    });

    if (adjusted) {
      const adj = adjusted as UserProfile;
      hub.broadcastJSON({
        type: 'user_coins_updated',
        userId: adj.id,
        phone: maskPhoneDisplay(adj.phone || ''),
        username: maskPhoneDisplay(adj.username || ''),
        name: adj.name,
        coins: adj.coins,
        rating: adj.rating,
        level: adj.level,
        delta: netDelta,
        operator,
        timestamp: nowMs(),
      });
      hub.broadcastTeahousePlayers();
    }
    res.status(status).json(respBody);
  });

  const handleExportPointsTxt = (_req: Request, res: Response) => {
    let exp = exportPlayersPointsTxt(null);
    hub.storage.withDBWrite((db) => {
      const changed = hub.storage.syncAuthorizedProfilesLocked(db);
      exp = exportPlayersPointsTxt(db);
      return changed;
    });
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${exp.safeFileName}"; filename*=UTF-8''${encodeURIComponent(exp.fileName)}`,
    );
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.status(200).send(exp.txtContent);
  };
  router.get('/admin/export-points-txt', requireAdmin, handleExportPointsTxt);
  router.get('/admin/points/export-txt', requireAdmin, handleExportPointsTxt);

  router.post('/admin/points/batch', requireAdmin, (req, res) => {
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const num = jsonIntVal(payload, 'amount', 0);
    if (num === 0) {
      res.status(400).json({ success: false, error: '批量调整数量不能为0' });
      return;
    }
    if (!boundedIntAmount(Math.abs(num), 1, maxCoinAmountBound).ok) {
      res.status(400).json({ success: false, error: '批量调整金额超出安全上限 (100,000,000)' });
      return;
    }
    const reason = jsonStr(payload, 'reason') || '全服福利金发放';
    const operator = jsonStr(payload, 'operator') || 'Admin';
    let affected = 0;

    hub.storage.withDBWrite((db) => {
      const now = nowMs();
      for (const u of Object.values(db.profiles)) {
        if (!u) continue;
        const oldCoins = u.coins;
        u.coins = addCoinsAllowNegative(oldCoins, num);
        u.updatedAt = now;
        const delta = u.coins - oldCoins;
        if (delta !== 0) {
          const txType = delta < 0 ? 'admin_deduct' : 'admin_grant';
          const sign = delta >= 0 ? '+' : '';
          recordServerPointsTx(db, u.id, txType, `${reason} (${sign}${delta})`, delta, u.coins);
        }
        affected++;
      }
      const sign = num >= 0 ? '+' : '';
      appendAdminLog(db, 'POINTS_BATCH', operator, `全服玩家 (${affected}人)`, `${reason}: 每人发放 ${sign}${num} 分`, num);
      return true;
    });

    hub.broadcastJSON({
      type: 'chat_broadcast',
      roomId: 'ALL',
      overwrite: true,
      message: {
        id: `sys-${nowMs()}`,
        sender: '茶楼通告',
        avatar: '📢',
        text: `【全服通告】${reason}：所有茶客每人到账 ${num} 分筹码！`,
        timestamp: shanghaiHHMM(),
        isSystemBroadcast: true,
      },
    });
    hub.broadcastJSON({ type: 'all_users_coins_updated', timestamp: nowMs() });
    hub.broadcastTeahousePlayers();
    res.json({ success: true, affectedCount: affected, amount: num });
  });

  router.get('/admin/whitelist', requireAdmin, (_req, res) => {
    let allowedPhones: string[] = [];
    let adminPhones: string[] = [];
    let bookingPhones: string[] = [];
    hub.storage.withDBRead((db) => {
      ({ allowedPhones, adminPhones } = hub.storage.getAllowedAndAdminPhones(db));
      bookingPhones = [...(db.bookingAuthorizedPhones || [])];
    });
    res.json({
      success: true,
      authorizedPhones: allowedPhones,
      bookingAuthorizedPhones: bookingPhones,
      adminPhones,
    });
  });

  router.post('/admin/booking-auth/add', requireAdmin, (req, res) => {
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const cleanPhone = normalizePhone(jsonStr(payload, 'phone'));
    if (!cleanPhone || cleanPhone.length < 5) {
      res.status(400).json({ success: false, error: '请输入有效的手机号' });
      return;
    }
    const operator = jsonStr(payload, 'operator') || 'Admin';
    let affectedUID = '';
    let totalBooking: string[] = [];

    hub.storage.withDBWrite((db) => {
      if (!isPhoneInList(cleanPhone, db.authorizedPhones)) db.authorizedPhones.push(cleanPhone);
      if (!isPhoneInList(cleanPhone, db.bookingAuthorizedPhones)) db.bookingAuthorizedPhones.push(cleanPhone);
      db.revokedPhones = (db.revokedPhones || []).filter((rp) => !phonesMatch(rp, cleanPhone));
      const u = hub.storage.ensureUserProfile(cleanPhone, db, 0);
      if (u) affectedUID = u.id;
      appendAdminLog(db, 'BOOKING_AUTH_ADD', operator, cleanPhone, `授权手机号 ${cleanPhone} 进入十三张预约场`, 0);
      totalBooking = [...db.bookingAuthorizedPhones];
      return true;
    });

    if (affectedUID) {
      hub.broadcastJSON({
        type: 'booking_auth_updated',
        userId: affectedUID,
        phone: maskPhoneDisplay(cleanPhone),
        bookingAuthorized: true,
        timestamp: nowMs(),
      });
    }
    res.json({ success: true, phone: cleanPhone, bookingAuthorizedPhones: totalBooking });
  });

  router.post('/admin/booking-auth/remove', requireAdmin, (req, res) => {
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const cleanPhone = normalizePhone(jsonStr(payload, 'phone'));
    if (!cleanPhone || cleanPhone.length < 5) {
      res.status(400).json({ success: false, error: '请输入要撤销预约场授权的手机号' });
      return;
    }
    const operator = jsonStr(payload, 'operator') || 'Admin';
    let affectedUID = '';
    let totalBooking: string[] = [];

    hub.storage.withDBWrite((db) => {
      db.bookingAuthorizedPhones = (db.bookingAuthorizedPhones || []).filter((bp) => !phonesMatch(bp, cleanPhone));
      const u = findUserInDB(cleanPhone, db);
      if (u) affectedUID = u.id;
      appendAdminLog(db, 'BOOKING_AUTH_REMOVE', operator, cleanPhone, `撤销手机号 ${cleanPhone} 十三张预约场进入权限`, 0);
      totalBooking = [...db.bookingAuthorizedPhones];
      return true;
    });

    if (affectedUID) {
      hub.broadcastJSON({
        type: 'booking_auth_updated',
        userId: affectedUID,
        phone: maskPhoneDisplay(cleanPhone),
        bookingAuthorized: false,
        timestamp: nowMs(),
      });
    }
    res.json({ success: true, phone: cleanPhone, bookingAuthorizedPhones: totalBooking });
  });

  router.post('/admin/whitelist/add', requireAdmin, (req, res) => {
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const operator = jsonStr(payload, 'operator') || 'Admin';
    const rawList: string[] = [];
    if (Array.isArray(payload.phones)) {
      for (const it of payload.phones) {
        const p = normalizePhone(String(it ?? ''));
        if (p) rawList.push(p);
      }
    } else {
      for (const tok of jsonStr(payload, 'phones').split(/[\s,;]+/)) {
        const p = normalizePhone(tok);
        if (p) rawList.push(p);
      }
    }
    if (rawList.length === 0) {
      res.status(400).json({ success: false, error: '请输入有效的手机号' });
      return;
    }
    const added: string[] = [];
    let totalAuth: string[] = [];
    hub.storage.withDBWrite((db) => {
      for (const p of rawList) {
        if (!isPhoneInList(p, db.authorizedPhones)) {
          db.authorizedPhones.push(p);
          added.push(p);
        }
        db.revokedPhones = (db.revokedPhones || []).filter((rp) => !phonesMatch(rp, p));
        if (p.length >= 5) {
          hub.storage.ensureUserProfile(p, db, 0);
        }
      }
      appendAdminLog(
        db,
        'WHITELIST_ADD',
        operator,
        added.join(', '),
        `将 ${added.length} 个手机号加入授权白名单: ${added.join(', ')}`,
        0,
      );
      totalAuth = [...db.authorizedPhones];
      return true;
    });
    res.json({ success: true, added, totalAuthorized: totalAuth });
  });

  router.post('/admin/whitelist/remove', requireAdmin, (req, res) => {
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const cleanPhone = normalizePhone(jsonStr(payload, 'phone'));
    if (!cleanPhone) {
      res.status(400).json({ success: false, error: '请提供要移出的手机号' });
      return;
    }
    const operator = jsonStr(payload, 'operator') || 'Admin';
    const deleted: string[] = [];
    const deletedIDs: string[] = [];
    let totalAuth: string[] = [];

    hub.storage.withDBWrite((db) => {
      db.authorizedPhones = (db.authorizedPhones || []).filter((p) => !phonesMatch(p, cleanPhone));
      db.bookingAuthorizedPhones = (db.bookingAuthorizedPhones || []).filter((p) => !phonesMatch(p, cleanPhone));
      db.adminPhones = (db.adminPhones || []).filter((p) => !phonesMatch(p, cleanPhone));
      if (!isPhoneInList(cleanPhone, db.revokedPhones)) {
        db.revokedPhones.push(cleanPhone);
      }
      for (const [pid, prof] of Object.entries(db.profiles)) {
        if (prof && prof.phone && phonesMatch(prof.phone, cleanPhone)) {
          deleted.push(`${prof.name} (${pid})`);
          deletedIDs.push(pid);
          delete db.profiles[pid];
        }
      }
      const delDesc = deleted.length > 0 ? deleted.join(', ') : '无注册用户';
      appendAdminLog(
        db,
        'WHITELIST_REMOVE',
        operator,
        cleanPhone,
        `将手机号 ${cleanPhone} 移出授权白名单，彻底清理注销账号: ${delDesc}`,
        0,
      );
      totalAuth = [...db.authorizedPhones];
      return true;
    });

    for (const did of deletedIDs) hub.disconnectUser(did);
    hub.broadcastTeahousePlayers();
    res.json({ success: true, removed: cleanPhone, deletedUsers: deleted, totalAuthorized: totalAuth });
  });

  router.post('/admin/user/delete', requireAdmin, (req, res) => {
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const userID = jsonStr(payload, 'userId');
    const phone = jsonStr(payload, 'phone');
    const operator = jsonStr(payload, 'operator') || 'Admin';

    let status = 200;
    let respBody: Record<string, unknown> = {};
    let deletedPID = '';

    hub.storage.withDBWrite((db) => {
      let u: UserProfile | null = null;
      if (userID) u = db.profiles[userID] ?? null;
      if (!u && phone) u = findUserInDB(phone, db);
      if (!u) {
        status = 404;
        respBody = { success: false, error: '未找到指定用户' };
        return false;
      }
      const pid = u.id;
      deletedPID = pid;
      const uName = u.name;
      const uPhone = normalizePhone(u.phone || '');
      delete db.profiles[pid];
      if (uPhone) {
        db.authorizedPhones = (db.authorizedPhones || []).filter((p) => !phonesMatch(p, uPhone));
        db.bookingAuthorizedPhones = (db.bookingAuthorizedPhones || []).filter((p) => !phonesMatch(p, uPhone));
        db.adminPhones = (db.adminPhones || []).filter((p) => !phonesMatch(p, uPhone));
        if (!isPhoneInList(uPhone, db.revokedPhones)) {
          db.revokedPhones.push(uPhone);
        }
      }
      appendAdminLog(
        db,
        'USER_DELETE',
        operator,
        uName,
        `管理员彻底删除并注销用户: ${uName} (${pid}, 📱 ${uPhone || '未绑'})`,
        0,
      );
      respBody = { success: true, deletedUser: uName, userId: pid };
      return true;
    });

    if (deletedPID) hub.disconnectUser(deletedPID);
    hub.broadcastTeahousePlayers();
    res.status(status).json(respBody);
  });

  router.post('/admin/user/ban', requireAdmin, (req, res) => {
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const userID = jsonStr(payload, 'userId');
    const phone = jsonStr(payload, 'phone');
    const isBanned = jsonBoolVal(payload, 'isBanned', false);
    const reason = jsonStr(payload, 'reason') || '违反茶楼守则';
    const operator = jsonStr(payload, 'operator') || 'Admin';

    let status = 200;
    let respBody: Record<string, unknown> = {};
    let bannedUID = '';

    hub.storage.withDBWrite((db) => {
      let u: UserProfile | null = null;
      if (userID) u = db.profiles[userID] ?? null;
      if (!u && phone) u = findUserInDB(phone, db);
      if (!u) {
        status = 404;
        respBody = { success: false, error: '未找到指定用户' };
        return false;
      }
      u.isBanned = isBanned;
      if (isBanned) {
        u.bannedReason = reason;
        u.sessionToken = '';
        u.sessionExpiresAt = 0;
        bannedUID = u.id;
      } else {
        u.bannedReason = '';
      }
      u.updatedAt = nowMs();
      appendAdminLog(
        db,
        isBanned ? 'USER_BAN' : 'USER_UNBAN',
        operator,
        u.name,
        isBanned ? `封禁账号 (${u.phone}): ${reason}` : `解封账号 (${u.phone})`,
        0,
      );
      respBody = { success: true, user: sanitizeProfileForClientWithDB(u, db) };
      return true;
    });

    if (bannedUID) {
      hub.disconnectUser(bannedUID);
      hub.broadcastTeahousePlayers();
    }
    res.status(status).json(respBody);
  });

  router.post('/admin/broadcast', requireAdmin, (req, res) => {
    let payload: Record<string, unknown>;
    try {
      payload = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const cleanText = jsonStr(payload, 'text').trim();
    if (!cleanText) {
      res.status(400).json({ success: false, error: '公告内容不能为空' });
      return;
    }
    const author = jsonStr(payload, 'author') || '茶楼管理员';
    const now = nowMs();
    const ann: SystemAnnouncement = {
      id: `ann-${now}`,
      text: cleanText,
      author,
      timestamp: shanghaiHHMM(now),
    };
    hub.storage.withDBWrite((db) => {
      db.systemAnnouncements = [ann];
      appendAdminLog(db, 'ANNOUNCEMENT_BROADCAST', author, '全服房间', cleanText, 0);
      return true;
    });
    hub.broadcastJSON({
      type: 'chat_broadcast',
      roomId: 'ALL',
      overwrite: true,
      message: {
        id: `broadcast-${now}`,
        sender: `📢 ${author}`,
        avatar: '🏮',
        text: cleanText,
        timestamp: ann.timestamp,
        isSystemBroadcast: true,
      },
    });
    res.json({ success: true, announcement: ann });
  });

  router.get('/admin/logs', requireAdmin, (_req, res) => {
    let logs: AdminLog[] = [];
    hub.storage.withDBRead((db) => {
      logs = [...(db.adminLogs || [])];
    });
    res.json({ success: true, logs });
  });

  // =========================================================================
  // 8. Telegram Bot Admin & Webhook Endpoints
  // =========================================================================
  router.get('/telegram/status', async (req, res) => {
    const token = getTelegramToken(hub.storage);
    const webhookBase = getPublicWebhookURL(hub.storage);
    const webhookUrl = webhookBase ? `${webhookBase}/api/telegram/webhook` : '';
    const botUsername = hub.storage.getEnv('TELEGRAM_BOT_USERNAME') || '';
    const botStatus = {
      enabled: Boolean(token),
      mode: token ? 'webhook' : 'unconfigured',
      botUsername,
      webhookUrl,
      pollingActive: false,
      tokenConfigured: Boolean(token),
    };

    let connectionTest: unknown = undefined;
    if (req.query.test === '1') {
      let allowed = false;
      hub.storage.withDBRead((db) => {
        allowed = hub.storage.authenticateAdmin(req, db);
      });
      if (!allowed) {
        res.status(403).json({ success: false, error: '需要管理员权限方可执行机器人连通性测试' });
        return;
      }
      if (token) {
        const apiBase = getTelegramAPIBase(hub.storage);
        const t0 = Date.now();
        try {
          const resp = await fetch(`${apiBase}/bot${token}/getMe`, {
            signal: AbortSignal.timeout(10_000),
          });
          const data = (await resp.json()) as { ok?: boolean; result?: { username?: string } };
          connectionTest = {
            ok: Boolean(data.ok),
            latencyMs: Date.now() - t0,
            username: data.result?.username || '',
          };
          if (data.ok && data.result?.username) {
            botStatus.botUsername = data.result.username;
          }
        } catch (err) {
          connectionTest = {
            ok: false,
            error: redactToken(err instanceof Error ? err.message : String(err), token),
          };
        }
      }
    }

    res.json({
      success: true,
      bot: botStatus,
      connectionTest,
    });
  });

  const handleSetWebhook = async (req: Request, res: Response) => {
    let allowed = false;
    hub.storage.withDBRead((db) => {
      allowed = hub.storage.authenticateAdmin(req, db);
    });
    if (!allowed) {
      res.status(403).json({ success: false, error: '需要管理员权限方可配置或激活 Telegram Webhook' });
      return;
    }
    if (req.method === 'GET') {
      const token = getTelegramToken(hub.storage);
      const targetAppURL = getPublicWebhookURL(hub.storage);
      res.json({
        success: true,
        mode: token ? 'webhook' : 'unconfigured',
        tokenConfigured: Boolean(token),
        configuredWebhookUrl: targetAppURL ? `${targetAppURL}/api/telegram/webhook` : '',
        message: '请使用 POST JSON 请求更新并激活 Telegram Webhook',
      });
      return;
    }
    let body: Record<string, unknown>;
    try {
      body = parseBodyPayload(req);
    } catch (err) {
      handleParseBodyError(res, err);
      return;
    }
    const providedToken = jsonStr(body, 'token').replace(/^['"]+|['"]+$/g, '').trim();
    if (providedToken) {
      hub.storage.saveEnvVariable('TELEGRAM_BOT_TOKEN', providedToken);
    }
    const token = getTelegramToken(hub.storage);
    const targetAppURL = normalizePublicURL(jsonStr(body, 'url')) || getPublicWebhookURL(hub.storage);
    const webhookURL = targetAppURL ? `${targetAppURL}/api/telegram/webhook` : '';
    const dropPending = 'drop_pending' in body ? jsonBoolVal(body, 'drop_pending', true) : true;
    const rawSec = hub.storage.getEnv('TELEGRAM_WEBHOOK_SECRET').replace(/^['"]+|['"]+$/g, '').trim();
    const secParam = TG_WEBHOOK_SEC_RE.test(rawSec) ? `&secret_token=${encodeURIComponent(rawSec)}` : '';

    let serverOK = false;
    let serverErrMsg: unknown = null;
    if (token && targetAppURL) {
      const apiBase = getTelegramAPIBase(hub.storage);
      const fetchURL = `${apiBase}/bot${token}/setWebhook?url=${encodeURIComponent(webhookURL)}${secParam}&drop_pending_updates=${dropPending}&allowed_updates=${encodeURIComponent('["message","edited_message","channel_post","callback_query"]')}`;
      try {
        const resp = await fetch(fetchURL, { signal: AbortSignal.timeout(10_000) });
        const out = (await resp.json()) as { ok?: boolean; description?: string };
        if (out.ok) {
          serverOK = true;
        } else {
          serverErrMsg = out.description || 'Unknown Telegram API error';
        }
      } catch (err) {
        serverErrMsg = redactToken(err instanceof Error ? err.message : String(err), token);
      }
    }

    res.json({
      success: serverOK,
      mode: serverOK ? 'server_registered' : 'pending_server_registration',
      tokenConfigured: Boolean(token),
      message: serverOK
        ? 'Webhook 已成功在 Telegram 官方服务器注册并生效！'
        : '服务端直连注册未完成，请确认服务器公网 URL 与网络/反代可达性。',
      configuredWebhookUrl: webhookURL,
      serverFetchError: serverErrMsg,
    });
  };
  router.get('/telegram/set-webhook', handleSetWebhook);
  router.post('/telegram/set-webhook', handleSetWebhook);
  router.get('/telegram/register', handleSetWebhook);
  router.post('/telegram/register', handleSetWebhook);

  router.get('/telegram/webhook-info', async (req, res) => {
    let allowed = false;
    hub.storage.withDBRead((db) => {
      allowed = hub.storage.authenticateAdmin(req, db);
    });
    if (!allowed) {
      res.status(403).json({ success: false, error: '需要管理员权限方可查看 Webhook 诊断信息' });
      return;
    }
    const token = getTelegramToken(hub.storage);
    if (!token) {
      res.status(400).json({ success: false, error: '环境变量未配置 TELEGRAM_BOT_TOKEN' });
      return;
    }
    const normURL = getPublicWebhookURL(hub.storage);
    const expectedWebhook = normURL ? `${normURL}/api/telegram/webhook` : '';
    const apiBase = getTelegramAPIBase(hub.storage);
    try {
      const resp = await fetch(`${apiBase}/bot${token}/getWebhookInfo`, {
        signal: AbortSignal.timeout(8000),
      });
      const data = (await resp.json()) as { ok?: boolean; result?: Record<string, unknown> };
      if (!data.ok || !data.result) {
        res.json({ success: false, expectedWebhookUrl: expectedWebhook, envUrl: normURL });
        return;
      }
      const regURL = typeof data.result.url === 'string' ? data.result.url : '';
      const isMatched = Boolean(expectedWebhook && regURL === expectedWebhook);
      const lastErr = typeof data.result.last_error_message === 'string' ? data.result.last_error_message : '';
      let diag = '🟢 Webhook 挂载状态完全正常，Telegram 官方可毫秒级直推消息！';
      if (!regURL) {
        diag = 'Telegram 官方未注册任何 Webhook 回调地址。请访问 /api/telegram/set-webhook 激活！';
      } else if (!isMatched) {
        diag = `URL 不匹配：Telegram 登记的地址为 [${regURL}]，而当前配置的是 [${expectedWebhook}]。`;
      } else if (lastErr) {
        diag = `Telegram 官方上报错误: "${lastErr}"`;
      }
      res.json({
        success: true,
        normalizedEnvUrl: normURL,
        expectedWebhookUrl: expectedWebhook,
        registeredWebhookUrl: regURL,
        isUrlMatched: isMatched,
        hasPendingUpdates: data.result.pending_update_count,
        lastErrorMessage: data.result.last_error_message,
        diagnosis: diag,
        webhookInfo: data.result,
      });
    } catch {
      res.json({
        success: false,
        networkNotice: '本地服务器直连 Telegram 官方受限，请检查公网反代或网络连通性。',
        expectedWebhookUrl: expectedWebhook,
        envUrl: normURL,
      });
    }
  });

  const handleSyncCommands = async (req: Request, res: Response) => {
    let allowed = false;
    hub.storage.withDBRead((db) => {
      allowed = hub.storage.authenticateAdmin(req, db);
    });
    if (!allowed) {
      res.status(403).json({ success: false, error: '需要管理员权限方可同步 Telegram Bot 菜单' });
      return;
    }
    const token = getTelegramToken(hub.storage);
    if (!token) {
      res.json({ success: false, message: '⚠️ 未配置 TELEGRAM_BOT_TOKEN', error: 'missing token' });
      return;
    }
    const apiBase = getTelegramAPIBase(hub.storage);
    try {
      const resp = await fetch(`${apiBase}/bot${token}/setMyCommands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          commands: [
            { command: 'start', description: '打开管理总台菜单' },
            { command: 'users', description: '查看茶客名单与筹码' },
            { command: 'authphone', description: '授权手机号加入茶楼' },
          ],
        }),
        signal: AbortSignal.timeout(8000),
      });
      const out = (await resp.json()) as { ok?: boolean; description?: string };
      res.json({
        success: Boolean(out.ok),
        message: out.ok
          ? '🟢 成功向 Telegram 官方注册下拉菜单指令与快捷键盘菜单！'
          : `⚠️ 同步 Telegram 键盘菜单提示: ${out.description || '请求失败'}`,
        error: out.ok ? '' : out.description || 'failed',
      });
    } catch (err) {
      const errStr = redactToken(err instanceof Error ? err.message : String(err), token);
      res.json({ success: false, message: `⚠️ 同步 Telegram 键盘菜单提示: ${errStr}`, error: errStr });
    }
  };
  router.post('/telegram/sync-commands', handleSyncCommands);
  router.post('/telegram/sync', handleSyncCommands);

  const handleStartPolling = (req: Request, res: Response) => {
    let allowed = false;
    hub.storage.withDBRead((db) => {
      allowed = hub.storage.authenticateAdmin(req, db);
    });
    if (!allowed) {
      res.status(403).json({ success: false, error: '需要管理员权限方可切换长轮询模式' });
      return;
    }
    const token = getTelegramToken(hub.storage);
    if (!token) {
      res.status(400).json({ success: false, error: '未配置 TELEGRAM_BOT_TOKEN' });
      return;
    }
    res.json({ success: true, message: '当前 Node 服务使用按需 Webhook 模式' });
  };
  router.get('/telegram/start-polling', handleStartPolling);
  router.post('/telegram/start-polling', handleStartPolling);
  router.get('/telegram/polling', handleStartPolling);
  router.post('/telegram/polling', handleStartPolling);

  return router;
}

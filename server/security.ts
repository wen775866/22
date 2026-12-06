import crypto from 'crypto';
import type { IncomingMessage } from 'http';
import type { Request, Response } from 'express';

export const maxCoinAmountBound = 100_000_000;
export const minSafeCoinBalance = -2_000_000_000;
export const maxSafeCoinBalance = 2_000_000_000;
export const maxWSMsgBytes = 4 << 20;
export const maxConnsPerIP = 32;

export function cryptoIntn(n: number): number {
  if (n <= 1) return 0;
  return crypto.randomInt(0, n);
}

export function cryptoShuffle<T>(arr: T[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = cryptoIntn(i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
}

export function cryptoHex(bytes = 4): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function safeTokenEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function clampCoinBalance(v: number): number {
  if (v > maxSafeCoinBalance) return maxSafeCoinBalance;
  if (v < minSafeCoinBalance) return minSafeCoinBalance;
  return Math.trunc(v);
}

export function safeAddCoins(cur: number, delta: number): number {
  return clampCoinBalance(cur + delta);
}

export function addCoinsAllowNegative(cur: number, delta: number): number {
  return clampCoinBalance(cur + delta);
}

export function boundedIntAmount(val: number, minVal: number, maxVal: number): { val: number; ok: boolean } {
  const n = Math.trunc(val);
  if (!Number.isFinite(val) || n < minVal || n > maxVal) {
    return { val: 0, ok: false };
  }
  return { val: n, ok: true };
}

export function stripControlChars(s: string): string {
  if (!s) return '';
  let out = '';
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x20 && code !== 0x7f) {
      out += ch;
    }
  }
  return out.trim();
}

export function normalizePhone(raw: string): string {
  let digits = (raw || '').replace(/\D/g, '');
  if (digits.startsWith('86') && digits.length >= 13) {
    digits = digits.slice(2);
  }
  return digits;
}

export function phonesMatch(a: string, b: string): boolean {
  const na = normalizePhone(a);
  const nb = normalizePhone(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 7 && nb.length >= 7) {
    return na.endsWith(nb) || nb.endsWith(na);
  }
  return false;
}

export function isPhoneInList(phone: string, list: string[]): boolean {
  const clean = normalizePhone(phone);
  if (!clean) return false;
  return list.some((item) => phonesMatch(item, clean));
}

export function maskPhoneDisplay(phone: string): string {
  const clean = normalizePhone(phone);
  if (clean.length >= 7) {
    return clean.slice(0, 3) + '****' + clean.slice(-4);
  }
  if (clean.length >= 4) {
    return '****' + clean.slice(-2);
  }
  return clean;
}

export function clientIPFromRequest(req: IncomingMessage | Request): string {
  const getHeader = (name: string): string => {
    const raw = req.headers?.[name];
    if (Array.isArray(raw)) return (raw[0] || '').trim();
    return typeof raw === 'string' ? raw.trim() : '';
  };
  for (const hdr of ['cf-connecting-ip', 'x-real-ip']) {
    const v = getHeader(hdr);
    if (v) return v;
  }
  const xff = getHeader('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return ('ip' in req && req.ip) || req.socket?.remoteAddress || 'unknown';
}

export function applySecurityHeaders(res: Response): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

export class SlidingWindowLimiter {
  private buckets = new Map<string, number[]>();
  private ops = 0;

  allow(key: string, maxReq: number, windowMs: number): boolean {
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = this.buckets.get(key) ?? [];
    const pruned = prev.filter((ts) => ts > cutoff);
    if (pruned.length >= maxReq) {
      this.buckets.set(key, pruned);
      return false;
    }
    pruned.push(now);
    this.buckets.set(key, pruned);
    this.ops++;
    if (this.ops % 512 === 0) {
      for (const [k, list] of this.buckets.entries()) {
        if (list.length === 0 || list[list.length - 1] <= now - 15 * 60_000) {
          this.buckets.delete(k);
        }
      }
    }
    return true;
  }
}

interface LoginFailEntry {
  failures: number;
  lockedUntil: number;
  lastFailAt: number;
}

export class LoginBruteForceGuard {
  private entries = new Map<string, LoginFailEntry>();

  isLocked(key: string): { locked: boolean; remSeconds: number } {
    const entry = this.entries.get(key);
    if (!entry) return { locked: false, remSeconds: 0 };
    const now = Date.now();
    if (entry.lockedUntil > now) {
      return { locked: true, remSeconds: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)) };
    }
    if (now - entry.lastFailAt > 15 * 60_000) {
      this.entries.delete(key);
    }
    return { locked: false, remSeconds: 0 };
  }

  recordFailure(key: string): { locked: boolean; lockMinutes: number } {
    const now = Date.now();
    let entry = this.entries.get(key);
    if (!entry || now - entry.lastFailAt > 15 * 60_000) {
      entry = { failures: 0, lockedUntil: 0, lastFailAt: now };
    }
    entry.failures++;
    entry.lastFailAt = now;
    if (entry.failures >= 5) {
      entry.lockedUntil = now + 5 * 60_000;
      this.entries.set(key, entry);
      return { locked: true, lockMinutes: 5 };
    }
    this.entries.set(key, entry);
    return { locked: false, lockMinutes: 0 };
  }

  reset(key: string): void {
    this.entries.delete(key);
  }
}

export class WSIPConnTracker {
  private counts = new Map<string, number>();

  acquire(ip: string): boolean {
    if (!ip) return true;
    const cur = this.counts.get(ip) ?? 0;
    if (cur >= maxConnsPerIP) return false;
    this.counts.set(ip, cur + 1);
    return true;
  }

  release(ip: string): void {
    if (!ip) return;
    const cur = this.counts.get(ip) ?? 0;
    if (cur <= 1) {
      this.counts.delete(ip);
    } else {
      this.counts.set(ip, cur - 1);
    }
  }
}

export const authReqLimiter = new SlidingWindowLimiter();
export const transferReqLimiter = new SlidingWindowLimiter();
export const voiceUploadLimiter = new SlidingWindowLimiter();
export const bookingWriteLimiter = new SlidingWindowLimiter();
export const loginFailGuard = new LoginBruteForceGuard();
export const wsConnIPGuard = new WSIPConnTracker();

package main

import (
	"crypto/rand"
	"math/big"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

const maxCoinAmountBound = 100_000_000

// cryptoIntn returns a cryptographically random integer in [0, n).
func cryptoIntn(n int) int {
	if n <= 1 {
		return 0
	}
	v, err := rand.Int(rand.Reader, big.NewInt(int64(n)))
	if err != nil {
		return int(nowMs() % int64(n))
	}
	return int(v.Int64())
}

// cryptoShuffle performs an unbiased Fisher-Yates shuffle backed by crypto/rand.
func cryptoShuffle[T any](items []T) {
	for i := len(items) - 1; i > 0; i-- {
		j := cryptoIntn(i + 1)
		items[i], items[j] = items[j], items[i]
	}
}

func boundedIntAmount(v, minVal, maxVal int) (int, bool) {
	if v < minVal || v > maxVal {
		return 0, false
	}
	return v, true
}

func safeAddCoins(cur, delta int) int {
	sum := int64(cur) + int64(delta)
	if sum < 0 {
		return 0
	}
	if sum > 2_000_000_000 {
		return 2_000_000_000
	}
	return int(sum)
}

func addCoinsAllowNegative(cur, delta int) int {
	sum := int64(cur) + int64(delta)
	if sum < -2_000_000_000 {
		return -2_000_000_000
	}
	if sum > 2_000_000_000 {
		return 2_000_000_000
	}
	return int(sum)
}

func addSecurityHeaders(w http.ResponseWriter) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
	w.Header().Set("Permissions-Policy", "camera=(), geolocation=()")
}

func clientIPFromRequest(r *http.Request) string {
	if r == nil {
		return "unknown"
	}
	host := strings.TrimSpace(r.RemoteAddr)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" {
			if cfIP := net.ParseIP(cf); cfIP != nil {
				return cfIP.String()
			}
		}
	}
	if host == "" {
		return "unknown"
	}
	return host
}

type slidingWindowLimiter struct {
	mu      sync.Mutex
	buckets map[string][]int64
	lastGC  int64
}

func newSlidingWindowLimiter() *slidingWindowLimiter {
	return &slidingWindowLimiter{
		buckets: map[string][]int64{},
		lastGC:  nowMs(),
	}
}

func (l *slidingWindowLimiter) Allow(key string, limit int, window time.Duration) bool {
	if l == nil || limit <= 0 || window <= 0 {
		return true
	}
	now := nowMs()
	winMs := window.Milliseconds()
	cutoff := now - winMs

	l.mu.Lock()
	defer l.mu.Unlock()

	if now-l.lastGC > 120_000 && len(l.buckets) > 256 {
		for k, arr := range l.buckets {
			if len(arr) == 0 || arr[len(arr)-1] < cutoff {
				delete(l.buckets, k)
			}
		}
		l.lastGC = now
	}

	ts := l.buckets[key]
	kept := ts[:0]
	for _, t := range ts {
		if t >= cutoff {
			kept = append(kept, t)
		}
	}
	if len(kept) >= limit {
		l.buckets[key] = kept
		return false
	}
	kept = append(kept, now)
	l.buckets[key] = kept
	return true
}

type loginFailEntry struct {
	fails       []int64
	lockedUntil int64
}

type loginBruteForceGuard struct {
	mu      sync.Mutex
	entries map[string]*loginFailEntry
	maxFail int
	window  time.Duration
	lockFor time.Duration
}

func newLoginBruteForceGuard(maxFail int, window, lockFor time.Duration) *loginBruteForceGuard {
	return &loginBruteForceGuard{
		entries: map[string]*loginFailEntry{},
		maxFail: maxFail,
		window:  window,
		lockFor: lockFor,
	}
}

func (g *loginBruteForceGuard) IsLocked(key string) (bool, int) {
	if g == nil {
		return false, 0
	}
	now := nowMs()
	g.mu.Lock()
	defer g.mu.Unlock()
	ent := g.entries[key]
	if ent == nil {
		return false, 0
	}
	if ent.lockedUntil > now {
		remSec := int((ent.lockedUntil - now + 999) / 1000)
		return true, remSec
	}
	return false, 0
}

func (g *loginBruteForceGuard) RecordFailure(key string) {
	if g == nil {
		return
	}
	now := nowMs()
	cutoff := now - g.window.Milliseconds()
	g.mu.Lock()
	defer g.mu.Unlock()
	if len(g.entries) > 2048 {
		for k, v := range g.entries {
			if v.lockedUntil < now && (len(v.fails) == 0 || v.fails[len(v.fails)-1] < cutoff) {
				delete(g.entries, k)
			}
		}
	}
	ent := g.entries[key]
	if ent == nil {
		ent = &loginFailEntry{}
		g.entries[key] = ent
	}
	kept := ent.fails[:0]
	for _, t := range ent.fails {
		if t >= cutoff {
			kept = append(kept, t)
		}
	}
	kept = append(kept, now)
	ent.fails = kept
	if len(kept) >= g.maxFail {
		ent.lockedUntil = now + g.lockFor.Milliseconds()
	}
}

func (g *loginBruteForceGuard) Reset(key string) {
	if g == nil {
		return
	}
	g.mu.Lock()
	delete(g.entries, key)
	g.mu.Unlock()
}

type wsIPConnTracker struct {
	mu     sync.Mutex
	counts map[string]int
	limit  int
}

func newWSIPConnTracker(limit int) *wsIPConnTracker {
	return &wsIPConnTracker{
		counts: map[string]int{},
		limit:  limit,
	}
}

func (t *wsIPConnTracker) Acquire(ip string) bool {
	if t == nil || t.limit <= 0 {
		return true
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.counts[ip] >= t.limit {
		return false
	}
	t.counts[ip]++
	return true
}

func (t *wsIPConnTracker) Release(ip string) {
	if t == nil || ip == "" {
		return
	}
	t.mu.Lock()
	if cur := t.counts[ip]; cur <= 1 {
		delete(t.counts, ip)
	} else {
		t.counts[ip] = cur - 1
	}
	t.mu.Unlock()
}

var (
	authReqLimiter      = newSlidingWindowLimiter()
	transferReqLimiter  = newSlidingWindowLimiter()
	bookingWriteLimiter = newSlidingWindowLimiter()
	voiceUploadLimiter  = newSlidingWindowLimiter()
	loginFailGuard      = newLoginBruteForceGuard(8, 5*time.Minute, 5*time.Minute)
	wsConnIPGuard       = newWSIPConnTracker(32)
)

package main

import (
	"bytes"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	maxRequestBodyBytes  = 2 << 20
	defaultJSONBodyBytes = 256 << 10
)

var errRequestBodyTooLarge = errors.New("request body too large")

var (
	privateNet192Re = regexp.MustCompile(`^192\.168\.\d+\.\d+$`)
	privateNet10Re  = regexp.MustCompile(`^10\.\d+\.\d+\.\d+$`)
	privateNet172Re = regexp.MustCompile(`^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$`)
	ttsStripRe      = regexp.MustCompile(`[^\p{Han}a-zA-Z0-9，。！、？]`)
	ttsDanLeadRe    = regexp.MustCompile(`^单([0-9一二三四五六七八九十勾圈老K尖A-Z])`)
	voiceDataURLRe  = regexp.MustCompile(`^data:(audio/[a-zA-Z0-9.+-]+)(?:;[a-zA-Z0-9.=_-]+)*;base64,([A-Za-z0-9+/=]+)$`)
	activeBundleRe  = regexp.MustCompile(`index-[A-Za-z0-9_-]+\.js`)
)

const (
	voiceClipTTL      = 15 * time.Minute
	voiceClipMaxItems = 120
	voiceClipMaxBytes = 650000
)

type voiceClipEntry struct {
	mime      string
	data      []byte
	createdAt time.Time
}

type voiceClipStore struct {
	mu    sync.RWMutex
	order []string
	items map[string]voiceClipEntry
}

func newVoiceClipStore() *voiceClipStore {
	return &voiceClipStore{
		items: make(map[string]voiceClipEntry),
	}
}

func (vc *voiceClipStore) set(id, mime string, data []byte) {
	vc.mu.Lock()
	defer vc.mu.Unlock()
	now := time.Now()
	kept := vc.order[:0]
	for _, k := range vc.order {
		if entry, ok := vc.items[k]; ok && now.Sub(entry.createdAt) <= voiceClipTTL {
			kept = append(kept, k)
		} else {
			delete(vc.items, k)
		}
	}
	vc.order = kept
	for len(vc.order) >= voiceClipMaxItems {
		oldest := vc.order[0]
		vc.order = vc.order[1:]
		delete(vc.items, oldest)
	}
	vc.order = append(vc.order, id)
	vc.items[id] = voiceClipEntry{mime: mime, data: data, createdAt: now}
}

func (vc *voiceClipStore) get(id string) (voiceClipEntry, bool) {
	vc.mu.RLock()
	entry, ok := vc.items[id]
	vc.mu.RUnlock()
	if !ok {
		return voiceClipEntry{}, false
	}
	if time.Since(entry.createdAt) > voiceClipTTL {
		vc.mu.Lock()
		delete(vc.items, id)
		vc.mu.Unlock()
		return voiceClipEntry{}, false
	}
	return entry, true
}

type ttsCacheStore struct {
	mu    sync.Mutex
	order []string
	data  map[string][]byte
}

func newTTSCacheStore() *ttsCacheStore {
	return &ttsCacheStore{
		data: make(map[string][]byte),
	}
}

func (tc *ttsCacheStore) get(key string) ([]byte, bool) {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	b, ok := tc.data[key]
	return b, ok
}

func (tc *ttsCacheStore) set(key string, val []byte) {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	if _, exists := tc.data[key]; !exists {
		if len(tc.order) >= 500 {
			oldest := tc.order[0]
			tc.order = tc.order[1:]
			delete(tc.data, oldest)
		}
		tc.order = append(tc.order, key)
	}
	tc.data[key] = val
}

func stripControlChars(s string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s))
}

func sendJSON(w http.ResponseWriter, status int, body interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func sendParseJSONError(w http.ResponseWriter, err error) {
	if errors.Is(err, errRequestBodyTooLarge) {
		sendJSON(w, http.StatusRequestEntityTooLarge, map[string]interface{}{"success": false, "error": "请求数据体积超出限制"})
		return
	}
	sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": err.Error()})
}

func parseRequestJSON(r *http.Request) (map[string]interface{}, error) {
	return parseRequestJSONLimit(r, defaultJSONBodyBytes)
}

func parseRequestJSONLimit(r *http.Request, limit int64) (map[string]interface{}, error) {
	if r.Body == nil {
		return map[string]interface{}{}, nil
	}
	if limit <= 0 {
		limit = defaultJSONBodyBytes
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > limit {
		return nil, errRequestBodyTooLarge
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return map[string]interface{}{}, nil
	}
	ct := strings.ToLower(r.Header.Get("Content-Type"))
	if strings.Contains(ct, "application/x-www-form-urlencoded") {
		vals, err := url.ParseQuery(trimmed)
		if err == nil {
			out := map[string]interface{}{}
			for k, v := range vals {
				if len(v) > 0 {
					out[k] = v[0]
				}
			}
			return out, nil
		}
	}
	var out map[string]interface{}
	if err := json.Unmarshal(raw, &out); err != nil {
		if strings.Contains(trimmed, "=") {
			if vals, qErr := url.ParseQuery(trimmed); qErr == nil {
				out = map[string]interface{}{}
				for k, v := range vals {
					if len(v) > 0 {
						out[k] = v[0]
					}
				}
				return out, nil
			}
		}
		return nil, err
	}
	if out == nil {
		out = map[string]interface{}{}
	}
	return out, nil
}

func isTrustedOrigin(origin, reqHost string, sm *StorageManager) bool {
	trimmed := strings.TrimSpace(origin)
	if trimmed == "" {
		return false
	}
	low := strings.ToLower(trimmed)
	if strings.HasPrefix(low, "capacitor://") || strings.HasPrefix(low, "ionic://") {
		return true
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return false
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "" {
		return false
	}
	if reqHost != "" {
		bareReqHost := strings.ToLower(strings.Split(reqHost, ":")[0])
		if bareReqHost != "" && host == bareReqHost {
			return true
		}
	}
	if host == "localhost" ||
		host == "127.0.0.1" ||
		host == "::1" ||
		privateNet192Re.MatchString(host) ||
		privateNet10Re.MatchString(host) ||
		privateNet172Re.MatchString(host) {
		return true
	}
	for _, k := range []string{"URL", "APP_URL", "WEBHOOK_URL", "SERVER_URL", "ALLOWED_ORIGIN"} {
		if eu := sm.getEnv(k); eu != "" {
			if u, uErr := url.Parse(normalizePublicURL(eu)); uErr == nil && strings.ToLower(u.Hostname()) == host {
				return true
			}
		}
	}
	if extraOrigins := sm.getEnv("ALLOWED_ORIGINS"); extraOrigins != "" {
		for _, item := range strings.Split(extraOrigins, ",") {
			if u, uErr := url.Parse(normalizePublicURL(strings.TrimSpace(item))); uErr == nil && strings.ToLower(u.Hostname()) == host {
				return true
			}
		}
	}
	return false
}

func isPublicCORSEndpoint(path string) bool {
	if path == "/api/health" ||
		path == "/api/tts" ||
		strings.HasPrefix(path, "/api/voice/") {
		return true
	}
	return !strings.HasPrefix(path, "/api/")
}

func applyCORSHeaders(w http.ResponseWriter, r *http.Request, sm *StorageManager) {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin != "" && isTrustedOrigin(origin, r.Host, sm) {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Access-Control-Allow-Credentials", "true")
		w.Header().Set("Vary", "Origin")
	} else if origin != "" {
		w.Header().Set("Vary", "Origin")
		if isPublicCORSEndpoint(r.URL.Path) {
			w.Header().Set("Access-Control-Allow-Origin", "*")
		}
	} else if isPublicCORSEndpoint(r.URL.Path) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
	}
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, HEAD, PATCH")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Session-Token, X-Admin-Secret, X-Requested-With, Range, Accept, Origin, x-telegram-bot-api-secret-token")
	w.Header().Set("Access-Control-Max-Age", "86400")
}

func isUserAuthorizedAndNotRevoked(h *Hub, db *DatabaseSchema, phone string) (allowed bool, revoked bool) {
	pPhone := normalizePhone(phone)
	if pPhone == "" {
		return true, false
	}
	for _, rp := range db.RevokedPhones {
		if phonesMatch(rp, pPhone) {
			return false, true
		}
	}
	allowedPhones, adminPhones := h.storage.getAllowedAndAdminPhones(db)
	return isPhoneInList(pPhone, allowedPhones) || isPhoneInList(pPhone, adminPhones), false
}

func bookingUserFromRequest(r *http.Request, h *Hub, fallbackID string) (userID, playerName, avatar string, errStatus int, errMsg string) {
	var authUser *UserProfile
	var hasPwd bool
	var isBanned bool
	var bannedReason string
	var resolvedName, resolvedAvatar string
	h.storage.WithDBRead(func(db *DatabaseSchema) {
		authUser = h.storage.authenticateRequest(r, db)
		if authUser != nil {
			resolvedName = authUser.Name
			resolvedAvatar = authUser.Avatar
		} else if fallbackID != "" {
			if prof := db.Profiles[fallbackID]; prof != nil {
				if prof.IsBanned {
					isBanned = true
					bannedReason = prof.BannedReason
				} else {
					hasPwd = true
				}
			}
		}
	})
	if authUser != nil {
		return authUser.ID, resolvedName, resolvedAvatar, 0, ""
	}
	if isBanned {
		msg := "该账号已被封禁"
		if bannedReason != "" {
			msg = "该账号已被封禁：" + bannedReason
		}
		return "", "", "", http.StatusForbidden, msg
	}
	if hasPwd {
		return "", "", "", http.StatusUnauthorized, "会话失效，请重新登录"
	}
	uid := strings.TrimSpace(fallbackID)
	if uid == "" {
		uid = "guest"
	}
	return uid, "", "", 0, ""
}

func setStaticContentTypeAndCache(w http.ResponseWriter, cleanPath string) {
	ext := strings.ToLower(filepath.Ext(cleanPath))
	switch ext {
	case ".html":
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
	case ".js", ".mjs":
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	case ".css":
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	case ".svg":
		w.Header().Set("Content-Type", "image/svg+xml")
	case ".json":
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
	case ".webmanifest":
		w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
	case ".mp3":
		w.Header().Set("Content-Type", "audio/mpeg")
	case ".wav":
		w.Header().Set("Content-Type", "audio/wav")
	case ".png":
		w.Header().Set("Content-Type", "image/png")
	case ".jpg", ".jpeg":
		w.Header().Set("Content-Type", "image/jpeg")
	case ".woff2":
		w.Header().Set("Content-Type", "font/woff2")
	}

	if strings.HasPrefix(cleanPath, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else if cleanPath == "index.html" || cleanPath == "app-config.json" || cleanPath == "manifest.json" || cleanPath == "manifest.webmanifest" || cleanPath == "sw.js" || cleanPath == "registerSW.js" {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		w.Header().Set("CDN-Cache-Control", "no-store")
		w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store")
		w.Header().Set("Surrogate-Control", "no-store")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=3600")
	}
}

func setupRoutes(h *Hub, tm *TelegramManager) http.Handler {
	mux := http.NewServeMux()
	ttsCache := newTTSCacheStore()

	// =========================================================================
	// 1. WebSocket Upgrade Endpoint (/ws)
	// =========================================================================
	mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
			http.Error(w, "Expected websocket upgrade", http.StatusBadRequest)
			return
		}
		if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" && !isTrustedOrigin(origin, r.Host, h.storage) {
			http.Error(w, "Untrusted WebSocket origin", http.StatusForbidden)
			return
		}
		clientIP := clientIPFromRequest(r)
		if !wsConnIPGuard.Acquire(clientIP) {
			http.Error(w, "Too many WebSocket connections", http.StatusTooManyRequests)
			return
		}
		key := r.Header.Get("Sec-WebSocket-Key")
		if key == "" {
			wsConnIPGuard.Release(clientIP)
			http.Error(w, "Missing Sec-WebSocket-Key", http.StatusBadRequest)
			return
		}

		hSha := sha1.New()
		_, _ = hSha.Write([]byte(key + wsGUID))
		accept := base64.StdEncoding.EncodeToString(hSha.Sum(nil))

		hj, ok := w.(http.Hijacker)
		if !ok {
			wsConnIPGuard.Release(clientIP)
			http.Error(w, "Hijack failed", http.StatusInternalServerError)
			return
		}
		conn, bufrw, err := hj.Hijack()
		if err != nil {
			wsConnIPGuard.Release(clientIP)
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if tcp, ok := conn.(*net.TCPConn); ok {
			_ = tcp.SetNoDelay(true)
		}

		resp := "HTTP/1.1 101 Switching Protocols\r\n" +
			"Upgrade: websocket\r\n" +
			"Connection: Upgrade\r\n" +
			"Sec-WebSocket-Accept: " + accept + "\r\n\r\n"
		if _, err := bufrw.WriteString(resp); err != nil {
			wsConnIPGuard.Release(clientIP)
			_ = conn.Close()
			return
		}
		if err := bufrw.Flush(); err != nil {
			wsConnIPGuard.Release(clientIP)
			_ = conn.Close()
			return
		}

		socketID := fmt.Sprintf("go-ws-%d-%d", time.Now().UnixNano(), cryptoIntn(10000))
		wsConn := newWSConn(conn, bufrw.Reader, bufrw.Writer, socketID)
		wsConn.remoteIP = clientIP
		h.registerClient(wsConn)

		go func() {
			defer wsConnIPGuard.Release(clientIP)
			defer h.unregisterClient(wsConn)
			for {
				op, payload, err := wsConn.ReadMessage()
				if err != nil {
					break
				}
				if op == opText {
					h.handleMessage(wsConn, payload)
				}
			}
		}()
	})

	embeddedSubFS, subErr := fs.Sub(embeddedDistFS, "dist")
	if subErr != nil {
		embeddedSubFS = embeddedDistFS
	}
	hasIndexHTML := func(fsys fs.FS) bool {
		if fsys == nil {
			return false
		}
		f, err := fsys.Open("index.html")
		if err != nil {
			return false
		}
		info, stErr := f.Stat()
		_ = f.Close()
		return stErr == nil && !info.IsDir()
	}
	resolveRootFSWithSource := func() (fs.FS, string) {
		candidates := []string{"dist", "../dist", "go-server/dist"}
		if exePath, exeErr := os.Executable(); exeErr == nil {
			exeDir := filepath.Dir(exePath)
			candidates = append(candidates,
				filepath.Join(exeDir, "dist"),
				filepath.Join(exeDir, "..", "dist"),
			)
		}
		for _, candidate := range candidates {
			if info, err := os.Stat(filepath.Join(candidate, "index.html")); err == nil && !info.IsDir() {
				return os.DirFS(candidate), "disk:" + filepath.Clean(candidate)
			}
		}
		if hasIndexHTML(embeddedSubFS) {
			return embeddedSubFS, "embedded"
		}
		return nil, "none"
	}
	resolveRootFS := func() fs.FS {
		fsys, _ := resolveRootFSWithSource()
		return fsys
	}
	getActiveFrontendMeta := func() (bundle string, frontendHash string, source string) {
		fsys, src := resolveRootFSWithSource()
		source = src
		if fsys == nil {
			return "", "", source
		}
		if f, err := fsys.Open("index.html"); err == nil {
			if raw, rErr := io.ReadAll(io.LimitReader(f, 256*1024)); rErr == nil {
				bundle = activeBundleRe.FindString(string(raw))
			}
			_ = f.Close()
		}
		if f, err := fsys.Open(".frontend-hash"); err == nil {
			if raw, rErr := io.ReadAll(io.LimitReader(f, 256)); rErr == nil {
				frontendHash = strings.TrimSpace(string(raw))
			}
			_ = f.Close()
		}
		return bundle, frontendHash, source
	}

	if b, fh, src := getActiveFrontendMeta(); b != "" || src != "none" {
		log.Printf("[Static FS] Active frontend bundle: %s (hash: %s, source: %s)", b, fh, src)
	} else {
		log.Printf("[Static FS] WARNING: no frontend dist/index.html found on disk or embedded FS")
	}

	// =========================================================================
	// 2. Health & APK Endpoints
	// =========================================================================
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		h.clientsMu.RLock()
		online := len(h.clients)
		h.clientsMu.RUnlock()
		bundle, frontendHash, frontendSource := getActiveFrontendMeta()
		w.Header().Set("Cache-Control", "no-store")
		sendJSON(w, http.StatusOK, map[string]interface{}{
			"status":         "ok",
			"engine":         "Go-Authoritative",
			"pid":            os.Getpid(),
			"onlineCount":    online,
			"uptimeSecs":     int64(time.Since(h.bootTime).Seconds()),
			"activeBundle":   bundle,
			"frontendHash":   frontendHash,
			"frontendSource": frontendSource,
			"timestamp":      nowMs(),
		})
	})

	// =========================================================================
	// 3. TTS Speech Proxy with Server Memory Caching
	// =========================================================================
	mux.HandleFunc("/api/tts", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		text := r.URL.Query().Get("text")
		isFemale := r.URL.Query().Get("female") == "true"
		if r.Method == http.MethodPost {
			body, err := parseRequestJSON(r)
			if err == nil {
				if t := jsonString(body, "text"); t != "" {
					text = t
				}
				if _, ok := body["female"]; ok {
					isFemale = jsonBool(body, "female", isFemale)
				}
			}
		}
		cleanText := strings.TrimSpace(ttsStripRe.ReplaceAllString(text, ""))
		if cleanText == "" {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "Text parameter required"})
			return
		}
		if runes := []rune(cleanText); len(runes) > 200 {
			cleanText = string(runes[:200])
		}
		speechText := strings.ReplaceAll(cleanText, "单张", "丹张")
		speechText = ttsDanLeadRe.ReplaceAllString(speechText, "丹$1")

		genderTag := "m"
		per := "1"
		if isFemale {
			genderTag = "f"
			per = "0"
		}
		cacheKey := cleanText + "_" + genderTag
		if cached, ok := ttsCache.get(cacheKey); ok {
			w.Header().Set("Content-Type", "audio/mpeg")
			w.Header().Set("Content-Length", strconv.Itoa(len(cached)))
			w.Header().Set("Cache-Control", "public, max-age=604800, immutable")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(cached)
			return
		}

		isValidTTSBytes := func(ct string, b []byte) bool {
			if len(b) <= 300 {
				return false
			}
			ctLower := strings.ToLower(ct)
			if strings.Contains(ctLower, "text/html") || strings.Contains(ctLower, "application/json") || strings.Contains(ctLower, "text/plain") {
				return false
			}
			trimmed := bytes.TrimLeft(b, " \t\r\n")
			if len(trimmed) == 0 || trimmed[0] == '<' || trimmed[0] == '{' || trimmed[0] == '[' {
				return false
			}
			return true
		}

		client := newResilientHTTPClient(h.storage, 2500*time.Millisecond, true)
		endpoints := []string{
			fmt.Sprintf("https://fanyi.baidu.com/gettts?lan=zh&per=%s&text=%s&spd=6&source=web", per, url.QueryEscape(speechText)),
			fmt.Sprintf("https://tts.baidu.com/text2audio?cuid=baike&lan=ZH&ctp=1&per=%s&padd=&tp=1&tex=%s", per, url.QueryEscape(speechText)),
		}
		for _, ep := range endpoints {
			req, err := http.NewRequest(http.MethodGet, ep, nil)
			if err != nil {
				continue
			}
			req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36")
			req.Header.Set("Referer", "https://fanyi.baidu.com/")
			resp, err := client.Do(req)
			if err != nil {
				continue
			}
			data, readErr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
			status := resp.StatusCode
			ct := resp.Header.Get("Content-Type")
			_ = resp.Body.Close()
			if readErr == nil && status >= 200 && status < 300 && isValidTTSBytes(ct, data) {
				ttsCache.set(cacheKey, data)
				w.Header().Set("Content-Type", "audio/mpeg")
				w.Header().Set("Content-Length", strconv.Itoa(len(data)))
				w.Header().Set("Cache-Control", "public, max-age=604800, immutable")
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write(data)
				return
			}
		}

		voiceName := "zh-CN-YunxiNeural"
		if isFemale {
			voiceName = "zh-CN-XiaoxiaoNeural"
		}
		ssml := fmt.Sprintf("<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'><voice name='%s'><prosody pitch='+0Hz' rate='+12%%'>%s</prosody></voice></speak>", voiceName, html.EscapeString(cleanText))
		edgeBody, _ := json.Marshal(map[string]interface{}{
			"context": map[string]interface{}{
				"synthesis": map[string]interface{}{
					"audio": map[string]interface{}{
						"metadataversion": "1.0",
						"name":            "speech",
						"outputFormat":    "audio-24khz-48kbitrate-mono-mp3",
						"type":            "audio",
					},
				},
			},
			"script": ssml,
		})
		edgeReq, _ := http.NewRequest(http.MethodPost, "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/single/v1?trustedclienttoken=6A5AA1D4EA2D4738320C0F880E4CB756", bytes.NewReader(edgeBody))
		edgeReq.Header.Set("Content-Type", "application/json")
		edgeReq.Header.Set("User-Agent", "Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0")
		if resp, err := newResilientHTTPClient(h.storage, 2*time.Second, true).Do(edgeReq); err == nil {
			data, readErr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
			status := resp.StatusCode
			ct := resp.Header.Get("Content-Type")
			_ = resp.Body.Close()
			if readErr == nil && status >= 200 && status < 300 && isValidTTSBytes(ct, data) {
				ttsCache.set(cacheKey, data)
				w.Header().Set("Content-Type", "audio/mpeg")
				w.Header().Set("Content-Length", strconv.Itoa(len(data)))
				w.Header().Set("Cache-Control", "public, max-age=604800, immutable")
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write(data)
				return
			}
		}

		sendJSON(w, http.StatusInternalServerError, map[string]interface{}{"error": "TTS synthesis temporary failure"})
	})

	// =========================================================================
	// 4. Shisanshui Multi-Table Booking Train HTTP APIs
	// =========================================================================
	mux.HandleFunc("/api/booking/my-status", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		q := r.URL.Query()
		fbID := q.Get("playerId")
		if fbID == "" {
			fbID = q.Get("userId")
		}
		userID, _, _, errSt, errMsg := bookingUserFromRequest(r, h, fbID)
		if errSt != 0 {
			sendJSON(w, errSt, map[string]interface{}{"success": false, "error": errMsg})
			return
		}
		joined := h.booking.GetUserBookingStatus(userID)
		sendJSON(w, http.StatusOK, map[string]interface{}{
			"success":     true,
			"joinedRooms": joined,
			"serverTs":    nowMs(),
		})
	})

	emitHTTPDepositUpdate := func(raw interface{}) {
		dn, ok := raw.(*bookingDepositNotice)
		if !ok || dn == nil {
			return
		}
		h.BroadcastJSON(map[string]interface{}{
			"type":      "user_coins_updated",
			"userId":    dn.UserID,
			"phone":     dn.Phone,
			"username":  dn.Username,
			"name":      dn.Name,
			"coins":     dn.Coins,
			"rating":    dn.Rating,
			"level":     dn.Level,
			"delta":     -dn.Amount,
			"source":    "booking_deposit",
			"sceneMode": dn.SceneMode,
			"timestamp": nowMs(),
		})
		go h.broadcastPresenceAndPlayers()
	}

	bookingFailStatus := func(res map[string]interface{}) int {
		if r, _ := res["reason"].(string); r == "booking_unauthorized" {
			return http.StatusForbidden
		}
		return http.StatusBadRequest
	}

	mux.HandleFunc("/api/booking/carriage", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		q := r.URL.Query()
		fbID := q.Get("playerId")
		if fbID == "" {
			fbID = q.Get("userId")
		}
		userID, authName, authAvatar, errSt, errMsg := bookingUserFromRequest(r, h, fbID)
		if errSt != 0 {
			sendJSON(w, errSt, map[string]interface{}{"success": false, "error": errMsg})
			return
		}
		pName := authName
		if pName == "" {
			pName = q.Get("playerName")
		}
		if pName == "" {
			pName = "茶客"
		}
		av := authAvatar
		if av == "" {
			av = q.Get("avatar")
		}
		if av == "" {
			av = "👑"
		}
		reqNum, _ := strconv.Atoi(q.Get("carriageNumber"))
		state := h.booking.GetState(q.Get("sceneMode"), userID, pName, av, q.Get("carriageId"), reqNum)
		if notifs, ok := state["settledNotifications"].([]BookingSettledNotification); ok && len(notifs) > 0 {
			h.ctx.EmitBookingNotifications(notifs)
		}
		emitHTTPDepositUpdate(state["depositNotice"])
		ok, _ := state["ok"].(bool)
		if errStr, _ := state["error"].(string); errStr != "" {
			ok = false
		}
		state["success"] = ok
		stCode := http.StatusOK
		if !ok {
			stCode = bookingFailStatus(state)
		}
		sendJSON(w, stCode, state)
	})

	mux.HandleFunc("/api/booking/select-seat", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if !bookingWriteLimiter.Allow("bk:"+clientIPFromRequest(r), 120, time.Minute) {
			sendJSON(w, http.StatusTooManyRequests, map[string]interface{}{"success": false, "error": "操作过于频繁，请稍后再试"})
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		fbID := jsonString(payload, "playerId")
		if fbID == "" {
			fbID = jsonString(payload, "userId")
		}
		userID, authName, authAvatar, errSt, errMsg := bookingUserFromRequest(r, h, fbID)
		if errSt != 0 {
			sendJSON(w, errSt, map[string]interface{}{"success": false, "error": errMsg})
			return
		}
		reqCNum := jsonInt(payload, "carriageNumber", 0)
		if reqCNum < 0 || reqCNum > bookingMaxCarriages {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": fmt.Sprintf("车厢编号超出有效范围 (1-%d)", bookingMaxCarriages)})
			return
		}
		pName := authName
		if pName == "" {
			pName = jsonString(payload, "playerName")
		}
		if pName == "" {
			pName = "茶客"
		}
		av := authAvatar
		if av == "" {
			av = jsonString(payload, "avatar")
		}
		if av == "" {
			av = "👑"
		}
		seat := jsonString(payload, "seat")
		if seat == "" {
			seat = "东"
		}
		resData := h.booking.SelectSeat(jsonString(payload, "sceneMode"), userID, pName, av, seat, jsonString(payload, "carriageId"), reqCNum)
		ok, _ := resData["ok"].(bool)
		resData["success"] = ok
		st := bookingFailStatus(resData)
		if ok {
			st = http.StatusOK
			emitHTTPDepositUpdate(resData["depositNotice"])
			go h.broadcastPresenceAndPlayers()
		}
		sendJSON(w, st, resData)
	})

	mux.HandleFunc("/api/booking/pick-table", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if !bookingWriteLimiter.Allow("bk:"+clientIPFromRequest(r), 120, time.Minute) {
			sendJSON(w, http.StatusTooManyRequests, map[string]interface{}{"success": false, "error": "操作过于频繁，请稍后再试"})
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		fbID := jsonString(payload, "playerId")
		if fbID == "" {
			fbID = jsonString(payload, "userId")
		}
		userID, authName, authAvatar, errSt, errMsg := bookingUserFromRequest(r, h, fbID)
		if errSt != 0 {
			sendJSON(w, errSt, map[string]interface{}{"success": false, "error": errMsg})
			return
		}
		reqCNum := jsonInt(payload, "carriageNumber", 0)
		if reqCNum < 0 || reqCNum > bookingMaxCarriages {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": fmt.Sprintf("车厢编号超出有效范围 (1-%d)", bookingMaxCarriages)})
			return
		}
		pName := authName
		if pName == "" {
			pName = jsonString(payload, "playerName")
		}
		if pName == "" {
			pName = "茶客"
		}
		av := authAvatar
		if av == "" {
			av = jsonString(payload, "avatar")
		}
		if av == "" {
			av = "👑"
		}
		resData := h.booking.PickTable(jsonString(payload, "sceneMode"), userID, pName, av, jsonString(payload, "carriageId"), reqCNum, jsonInt(payload, "tableIndex", 0))
		ok, _ := resData["ok"].(bool)
		resData["success"] = ok
		st := bookingFailStatus(resData)
		if ok {
			st = http.StatusOK
			emitHTTPDepositUpdate(resData["depositNotice"])
		}
		sendJSON(w, st, resData)
	})

	mux.HandleFunc("/api/booking/submit", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if !bookingWriteLimiter.Allow("bk:"+clientIPFromRequest(r), 120, time.Minute) {
			sendJSON(w, http.StatusTooManyRequests, map[string]interface{}{"success": false, "error": "操作过于频繁，请稍后再试"})
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		fbID := jsonString(payload, "playerId")
		if fbID == "" {
			fbID = jsonString(payload, "userId")
		}
		userID, authName, authAvatar, errSt, errMsg := bookingUserFromRequest(r, h, fbID)
		if errSt != 0 {
			sendJSON(w, errSt, map[string]interface{}{"success": false, "error": errMsg})
			return
		}
		reqCNum := jsonInt(payload, "carriageNumber", 0)
		if reqCNum < 0 || reqCNum > bookingMaxCarriages {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": fmt.Sprintf("车厢编号超出有效范围 (1-%d)", bookingMaxCarriages)})
			return
		}
		pName := authName
		if pName == "" {
			pName = jsonString(payload, "playerName")
		}
		if pName == "" {
			pName = "茶客"
		}
		av := authAvatar
		if av == "" {
			av = jsonString(payload, "avatar")
		}
		if av == "" {
			av = "👑"
		}
		rawHand, _ := json.Marshal(payload["playerHand"])
		isGrace := jsonBool(payload, "isGraceSubmission", false) && isInBookingGraceWindow(time.Now())
		resData := h.booking.SubmitHand(
			jsonString(payload, "sceneMode"),
			userID,
			pName,
			av,
			jsonString(payload, "carriageId"),
			reqCNum,
			jsonInt(payload, "tableIndex", 0),
			jsonString(payload, "playerSeat"),
			rawHand,
			isGrace,
		)
		ok, _ := resData["ok"].(bool)
		resData["success"] = ok
		if notifs, hasNotifs := resData["settledNotifications"].([]BookingSettledNotification); hasNotifs && len(notifs) > 0 {
			h.ctx.EmitBookingNotifications(notifs)
		}
		st := bookingFailStatus(resData)
		if ok {
			st = http.StatusOK
			emitHTTPDepositUpdate(resData["depositNotice"])
			go h.broadcastPresenceAndPlayers()
		}
		sendJSON(w, st, resData)
	})

	mux.HandleFunc("/api/booking/advance-carriage", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if !bookingWriteLimiter.Allow("bk:"+clientIPFromRequest(r), 120, time.Minute) {
			sendJSON(w, http.StatusTooManyRequests, map[string]interface{}{"success": false, "error": "操作过于频繁，请稍后再试"})
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		fbID := jsonString(payload, "playerId")
		if fbID == "" {
			fbID = jsonString(payload, "userId")
		}
		userID, authName, authAvatar, errSt, errMsg := bookingUserFromRequest(r, h, fbID)
		if errSt != 0 {
			sendJSON(w, errSt, map[string]interface{}{"success": false, "error": errMsg})
			return
		}
		pName := authName
		if pName == "" {
			pName = jsonString(payload, "playerName")
		}
		if pName == "" {
			pName = "茶客"
		}
		av := authAvatar
		if av == "" {
			av = jsonString(payload, "avatar")
		}
		if av == "" {
			av = "👑"
		}
		resData := h.booking.AdvanceCarriage(jsonString(payload, "sceneMode"), userID, pName, av, jsonBool(payload, "createFresh", false))
		ok, _ := resData["ok"].(bool)
		resData["success"] = ok
		st := bookingFailStatus(resData)
		if ok {
			st = http.StatusOK
			emitHTTPDepositUpdate(resData["depositNotice"])
			go h.broadcastPresenceAndPlayers()
		}
		sendJSON(w, st, resData)
	})

	mux.HandleFunc("/api/booking/simulate-settle", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if !bookingWriteLimiter.Allow("bk:"+clientIPFromRequest(r), 120, time.Minute) {
			sendJSON(w, http.StatusTooManyRequests, map[string]interface{}{"success": false, "error": "操作过于频繁，请稍后再试"})
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		fbID := jsonString(payload, "playerId")
		if fbID == "" {
			fbID = jsonString(payload, "userId")
		}
		userID, _, _, errSt, errMsg := bookingUserFromRequest(r, h, fbID)
		if errSt != 0 {
			sendJSON(w, errSt, map[string]interface{}{"success": false, "error": errMsg})
			return
		}
		reqCNum := jsonInt(payload, "carriageNumber", 0)
		if reqCNum < 0 || reqCNum > bookingMaxCarriages {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": fmt.Sprintf("车厢编号超出有效范围 (1-%d)", bookingMaxCarriages)})
			return
		}
		resData := h.booking.SimulateSettlement(jsonString(payload, "sceneMode"), userID, jsonString(payload, "carriageId"), reqCNum)
		ok, _ := resData["ok"].(bool)
		resData["success"] = ok
		st := bookingFailStatus(resData)
		if ok {
			st = http.StatusOK
		}
		sendJSON(w, st, resData)
	})

	mux.HandleFunc("/api/booking/ack-settlement", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, _ := parseRequestJSON(r)
		fbID := jsonString(payload, "playerId")
		if fbID == "" {
			fbID = jsonString(payload, "userId")
		}
		userID, _, _, errSt, errMsg := bookingUserFromRequest(r, h, fbID)
		if errSt != 0 {
			sendJSON(w, errSt, map[string]interface{}{"success": false, "error": errMsg})
			return
		}
		if userID != "" && userID != "guest" {
			h.booking.AckSettlements(userID)
		}
		sendJSON(w, http.StatusOK, map[string]interface{}{"success": true})
	})

	// =========================================================================
	// 5. Database Export, User Sync, Profile & Points Ledger
	// =========================================================================
	mux.HandleFunc("/api/database/export", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var allowed bool
		var out map[string]interface{}
		h.storage.WithDBRead(func(db *DatabaseSchema) {
			allowed = h.storage.authenticateAdmin(r, db)
			if !allowed {
				return
			}
			sanitized := make(map[string]interface{}, len(db.Profiles))
			for k, p := range db.Profiles {
				sanitized[k] = sanitizeProfileForClientWithDB(p, db)
			}
			ledgerCopy := make(map[string][]PointsTx, len(db.PointsLedger))
			for uid, list := range db.PointsLedger {
				ledgerCopy[uid] = append([]PointsTx(nil), list...)
			}
			out = map[string]interface{}{
				"profiles":                sanitized,
				"records":                 append([]MatchRecord(nil), db.Records...),
				"authorizedPhones":        append([]string(nil), db.AuthorizedPhones...),
				"bookingAuthorizedPhones": append([]string(nil), db.BookingAuthorizedPhones...),
				"adminPhones":             append([]string(nil), db.AdminPhones...),
				"revokedPhones":           append([]string(nil), db.RevokedPhones...),
				"adminLogs":               append([]AdminLog(nil), db.AdminLogs...),
				"systemAnnouncements":     append([]SystemAnnouncement(nil), db.SystemAnnouncements...),
				"pointsLedger":            ledgerCopy,
			}
		})
		if !allowed {
			sendJSON(w, http.StatusForbidden, map[string]interface{}{"success": false, "error": "需要管理员权限方可导出数据"})
			return
		}
		sendJSON(w, http.StatusOK, out)
	})

	mux.HandleFunc("/api/user/sync", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		profMap, _ := payload["profile"].(map[string]interface{})

		var status = http.StatusOK
		var respBody map[string]interface{}

		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			authUser := h.storage.authenticateRequest(r, db)
			if authUser == nil {
				status = http.StatusUnauthorized
				respBody = map[string]interface{}{"success": false, "error": "会话无效或未登录，请重新登录"}
				return false
			}
			if reqID := jsonString(profMap, "id"); reqID != "" && reqID != authUser.ID {
				status = http.StatusForbidden
				respBody = map[string]interface{}{"success": false, "error": "无权同步他人账号数据"}
				return false
			}
			isAllowed, isRevoked := isUserAuthorizedAndNotRevoked(h, db, authUser.Phone)
			if isRevoked || !isAllowed {
				delete(db.Profiles, authUser.ID)
				status = http.StatusOK
				respBody = map[string]interface{}{
					"success":  false,
					"notFound": true,
					"revoked":  true,
					"error":    "该账号手机号授权已被管理员移除，已注销",
				}
				return true
			}
			if authUser.IsBanned {
				status = http.StatusForbidden
				respBody = map[string]interface{}{"success": false, "error": "该账号已被封禁，禁止同步操作"}
				return false
			}

			if name := strings.TrimSpace(stripControlChars(jsonString(profMap, "name"))); name != "" && len([]rune(name)) <= 3 {
				authUser.Name = name
			}
			if av := stripControlChars(jsonString(profMap, "avatar")); av != "" {
				runes := []rune(av)
				if len(runes) > 12 {
					av = string(runes[:12])
				}
				authUser.Avatar = av
			}
			authUser.UpdatedAt = nowMs()

			respBody = map[string]interface{}{
				"success": true,
				"coins":   authUser.Coins,
				"rating":  authUser.Rating,
				"level":   authUser.Level,
				"stats":   authUser.Stats,
				"profile": sanitizeProfileForClientWithDB(authUser, db),
			}
			return true
		})
		sendJSON(w, status, respBody)
	})

	mux.HandleFunc("/api/user/profile", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		cleanName := stripControlChars(jsonString(payload, "name"))
		if len([]rune(cleanName)) > 3 {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": "昵称长度不能超过3个字"})
			return
		}
		var status = http.StatusOK
		var respBody map[string]interface{}
		changed := false
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			authUser := h.storage.authenticateRequest(r, db)
			if authUser == nil {
				status = http.StatusUnauthorized
				respBody = map[string]interface{}{"success": false, "error": "请先登录后再修改资料"}
				return false
			}
			if cleanName != "" {
				authUser.Name = cleanName
			}
			if av := stripControlChars(jsonString(payload, "avatar")); av != "" {
				runes := []rune(av)
				if len(runes) > 12 {
					av = string(runes[:12])
				}
				authUser.Avatar = av
			}
			authUser.UpdatedAt = nowMs()
			changed = true
			respBody = map[string]interface{}{"success": true, "profile": sanitizeProfileForClientWithDB(authUser, db)}
			return true
		})
		if changed {
			h.broadcastTeahousePlayers()
		}
		sendJSON(w, status, respBody)
	})

	mux.HandleFunc("/api/points/ledger", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var status = http.StatusOK
		var respBody map[string]interface{}
		h.storage.WithDBRead(func(db *DatabaseSchema) {
			authUser := h.storage.authenticateRequest(r, db)
			if authUser == nil {
				status = http.StatusUnauthorized
				respBody = map[string]interface{}{"success": false, "error": "请先登录查看账单流水"}
				return
			}
			txs := append([]PointsTx(nil), db.PointsLedger[authUser.ID]...)
			if txs == nil {
				txs = []PointsTx{}
			}
			respBody = map[string]interface{}{
				"success":      true,
				"ledger":       txs,
				"transactions": txs,
			}
		})
		sendJSON(w, status, respBody)
	})

	// =========================================================================
	// 6. Authentication (/api/auth/register, /login, /check-session)
	// =========================================================================
	mux.HandleFunc("/api/auth/register", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if !authReqLimiter.Allow("reg:"+clientIPFromRequest(r), 25, time.Minute) {
			sendJSON(w, http.StatusTooManyRequests, map[string]interface{}{"success": false, "error": "注册请求过于频繁，请稍后再试"})
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		cleanPhone := normalizePhone(jsonString(payload, "phone"))
		password := strings.TrimSpace(jsonString(payload, "password"))
		nickname := stripControlChars(jsonString(payload, "nickname"))
		avatar := stripControlChars(jsonString(payload, "avatar"))
		if runes := []rune(avatar); len(runes) > 12 {
			avatar = string(runes[:12])
		}
		if cleanPhone == "" || password == "" {
			sendJSON(w, http.StatusOK, map[string]interface{}{"success": false, "error": "请填写完整的手机号和密码"})
			return
		}
		if len([]rune(password)) != 6 {
			sendJSON(w, http.StatusOK, map[string]interface{}{"success": false, "error": "密码必须为六位数"})
			return
		}
		if len(cleanPhone) < 5 {
			sendJSON(w, http.StatusOK, map[string]interface{}{"success": false, "error": "手机号格式不正确"})
			return
		}
		if len([]rune(nickname)) > 3 {
			sendJSON(w, http.StatusOK, map[string]interface{}{"success": false, "error": "昵称长度不能超过3个字"})
			return
		}

		var respBody map[string]interface{}
		var registeredName string
		didRegister := false
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			allowedPhones, adminPhones := h.storage.getAllowedAndAdminPhones(db)
			isAuth := isPhoneInList(cleanPhone, allowedPhones) || isPhoneInList(cleanPhone, adminPhones)
			if !isAuth {
				respBody = map[string]interface{}{
					"success": false,
					"error":   "该手机号未获得 Telegram Bot 授权白名单！必须先由管理员在 Bot 中发送 /authphone 授权后方可注册。",
				}
				return false
			}
			isAdmin := isPhoneInList(cleanPhone, adminPhones)
			var existing *UserProfile
			for _, p := range db.Profiles {
				if p != nil && p.Phone != "" && phonesMatch(p.Phone, cleanPhone) {
					if p.IsBanned {
						reason := p.BannedReason
						if reason == "" {
							reason = "违规操作"
						}
						respBody = map[string]interface{}{"success": false, "error": "该账号已被封禁：" + reason}
						return false
					}
					if p.Password != "" {
						respBody = map[string]interface{}{"success": false, "error": "该授权手机号已注册过账号，请直接使用手机号登录"}
						return false
					}
					existing = p
					break
				}
			}

			sessToken := generateSecureSessionToken()
			now := nowMs()
			sessExp := now + sessionTTLMs
			if existing != nil {
				finalName := nickname
				if finalName == "" {
					finalName = existing.Name
				}
				if finalName == "" {
					suf := cleanPhone
					if len(suf) > 4 {
						suf = suf[len(suf)-4:]
					}
					finalName = "茶客" + suf
				}
				existing.Password = hashPasswordGo(password)
				existing.Name = finalName
				if avatar != "" {
					existing.Avatar = avatar
				} else if existing.Avatar == "" {
					existing.Avatar = "👑"
				}
				existing.IsAdmin = isAdmin
				existing.UpdatedAt = now
				existing.SessionToken = sessToken
				existing.SessionExpiresAt = sessExp
				appendAdminLog(db, "USER_REGISTER", "Telegram Auth", cleanPhone,
					fmt.Sprintf("白名单预建用户激活注册成功: %s (📱 %s, UID: %s)", existing.Name, cleanPhone, existing.ID), 0)
				registeredName = existing.Name
				didRegister = true
				respBody = map[string]interface{}{
					"success":      true,
					"profile":      sanitizeProfileForClientWithDB(existing, db),
					"sessionToken": sessToken,
				}
				return true
			}

			suf := cleanPhone
			if len(suf) > 4 {
				suf = suf[len(suf)-4:]
			}
			finalName := nickname
			if finalName == "" {
				finalName = "茶客" + suf
			}
			if avatar == "" {
				avatar = "👑"
			}
			newID := fmt.Sprintf("USER-%d", 1000+cryptoIntn(9000))
			for {
				if _, exists := db.Profiles[newID]; !exists {
					break
				}
				newID = fmt.Sprintf("USER-%d", 1000+cryptoIntn(9000))
			}
			newProf := &UserProfile{
				ID:               newID,
				Username:         cleanPhone,
				Password:         hashPasswordGo(password),
				Name:             finalName,
				Avatar:           avatar,
				Phone:            cleanPhone,
				IsAdmin:          isAdmin,
				Coins:            0,
				Rating:           1800,
				Level:            1,
				RegisteredAt:     now,
				UpdatedAt:        now,
				Stats:            defaultStatsMap(),
				SessionToken:     sessToken,
				SessionExpiresAt: sessExp,
			}
			db.Profiles[newID] = newProf
			appendAdminLog(db, "USER_REGISTER", "Telegram Auth", cleanPhone,
				fmt.Sprintf("新用户注册: %s (📱 %s, UID: %s)，初始筹码: 0", newProf.Name, cleanPhone, newID), 0)
			registeredName = newProf.Name
			didRegister = true
			respBody = map[string]interface{}{
				"success":      true,
				"profile":      sanitizeProfileForClientWithDB(newProf, db),
				"sessionToken": sessToken,
			}
			return true
		})

		if didRegister {
			tm.triggerDebouncedTxtBackup(h.storage, fmt.Sprintf("新茶客注册 (%s)", registeredName), "")
			h.broadcastTeahousePlayers()
		}
		sendJSON(w, http.StatusOK, respBody)
	})

	mux.HandleFunc("/api/auth/login", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		clientIP := clientIPFromRequest(r)
		if !authReqLimiter.Allow("login:"+clientIP, 60, time.Minute) {
			sendJSON(w, http.StatusTooManyRequests, map[string]interface{}{"success": false, "error": "登录请求过于频繁，请稍后再试"})
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		rawIdent := jsonString(payload, "phone")
		if rawIdent == "" {
			rawIdent = jsonString(payload, "username")
		}
		cleanPhone := normalizePhone(rawIdent)
		password := strings.TrimSpace(jsonString(payload, "password"))
		if cleanPhone == "" || password == "" {
			sendJSON(w, http.StatusOK, map[string]interface{}{"success": false, "error": "请输入手机号和密码"})
			return
		}
		if len(cleanPhone) < 5 {
			sendJSON(w, http.StatusOK, map[string]interface{}{"success": false, "error": "手机号格式不正确"})
			return
		}
		lockKey := clientIP + "|" + cleanPhone
		if locked, remSec := loginFailGuard.IsLocked(lockKey); locked {
			sendJSON(w, http.StatusTooManyRequests, map[string]interface{}{
				"success": false,
				"error":   fmt.Sprintf("密码尝试失败次数过多，账号登录已被临时锁定，请 %d 秒后再试", remSec),
			})
			return
		}

		var respBody map[string]interface{}
		loginSucceeded := false
		loginFailed := false
		loggedInUserID := ""
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			var found *UserProfile
			for _, p := range db.Profiles {
				if p != nil && p.Phone != "" && phonesMatch(p.Phone, cleanPhone) {
					found = p
					break
				}
			}
			allowedPhones, adminPhones := h.storage.getAllowedAndAdminPhones(db)
			if found == nil {
				if isPhoneInList(cleanPhone, allowedPhones) || isPhoneInList(cleanPhone, adminPhones) {
					respBody = map[string]interface{}{
						"success":      false,
						"needRegister": true,
						"error":        "该手机号已在白名单授权，但尚未激活注册。请先点击【注册账号】设置您的6位密码与牌桌昵称！",
					}
					return false
				}
				loginFailed = true
				respBody = map[string]interface{}{"success": false, "error": "该手机号尚未注册或密码错误，请先注册"}
				return false
			}
			if found.IsBanned {
				reason := found.BannedReason
				if reason == "" {
					reason = "违规操作"
				}
				respBody = map[string]interface{}{"success": false, "error": "该账号已被管理员封禁: " + reason}
				return false
			}
			isStillAuth, isRevoked := isUserAuthorizedAndNotRevoked(h, db, found.Phone)
			if isRevoked || !isStillAuth {
				delete(db.Profiles, found.ID)
				respBody = map[string]interface{}{
					"success": false,
					"error":   "该账号绑定的手机号授权已被管理员移除，账号已注销。如需使用请联系管理员重新授权。",
				}
				return true
			}
			if strings.TrimSpace(found.Password) == "" {
				respBody = map[string]interface{}{
					"success":      false,
					"needRegister": true,
					"error":        "该手机号已在白名单授权，但尚未激活注册。请先点击【注册账号】设置您的6位密码与牌桌昵称！",
				}
				return false
			}
			if !verifyPasswordGo(password, found.Password) {
				loginFailed = true
				if strings.Contains(found.Password, ":") && !strings.HasPrefix(found.Password, "sha256$") {
					respBody = map[string]interface{}{"success": false, "error": "检测到旧版密码格式迁移，请联系管理员在 Telegram Bot 重新授权或重置"}
					return false
				}
				respBody = map[string]interface{}{"success": false, "error": "手机号或密码不正确"}
				return false
			}
			if !strings.HasPrefix(found.Password, "pbkdf2$") {
				found.Password = hashPasswordGo(password)
			}
			sessToken := generateSecureSessionToken()
			now := nowMs()
			found.SessionToken = sessToken
			found.SessionExpiresAt = now + sessionTTLMs
			found.UpdatedAt = now
			loginSucceeded = true
			loggedInUserID = found.ID
			respBody = map[string]interface{}{
				"success":      true,
				"profile":      sanitizeProfileForClientWithDB(found, db),
				"sessionToken": sessToken,
			}
			return true
		})
		if loginSucceeded {
			loginFailGuard.Reset(lockKey)
			if loggedInUserID != "" {
				h.revokeLoginSessions(loggedInUserID)
			}
		} else if loginFailed {
			loginFailGuard.RecordFailure(lockKey)
		}
		sendJSON(w, http.StatusOK, respBody)
	})

	mux.HandleFunc("/api/auth/check-session", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": err.Error()})
			return
		}
		userID := jsonString(payload, "userId")
		sessToken := jsonString(payload, "sessionToken")
		var respBody map[string]interface{}
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			user := db.Profiles[userID]
			if user == nil {
				respBody = map[string]interface{}{"success": true, "valid": false, "sessionExpired": true, "error": "用户不存在或已被清理"}
				return false
			}
			if user.IsBanned {
				respBody = map[string]interface{}{"success": true, "valid": false, "sessionExpired": true, "banned": true, "error": "该账号已被管理员封禁，当前会话已失效"}
				return false
			}
			isStillAuth, isRevoked := isUserAuthorizedAndNotRevoked(h, db, user.Phone)
			if isRevoked || !isStillAuth {
				delete(db.Profiles, user.ID)
				respBody = map[string]interface{}{"success": true, "valid": false, "sessionExpired": true, "error": "该账号手机号授权已被管理员移出白名单，账号已注销"}
				return true
			}
			if (user.SessionToken != "" || user.Password != "") && (sessToken == "" || user.SessionToken == "" || !safeTokenEqual(user.SessionToken, sessToken)) {
				respBody = map[string]interface{}{"success": true, "valid": false, "sessionExpired": true, "error": "您的账号已在另一台设备登录或会话已失效，当前会话已失效"}
				return false
			}
			now := nowMs()
			if user.SessionExpiresAt > 0 && now > user.SessionExpiresAt {
				user.SessionToken = ""
				user.SessionExpiresAt = 0
				respBody = map[string]interface{}{"success": true, "valid": false, "sessionExpired": true, "error": "登录会话已超过有效期，请重新登录"}
				return true
			}
			dirty := false
			if user.SessionToken != "" && (user.SessionExpiresAt == 0 || user.SessionExpiresAt-now < sessionTTLMs-24*3600*1000) {
				user.SessionExpiresAt = now + sessionTTLMs
				dirty = true
			}
			respBody = map[string]interface{}{
				"success": true,
				"valid":   true,
				"coins":   user.Coins,
				"rating":  user.Rating,
				"level":   user.Level,
				"name":    user.Name,
				"stats":   user.Stats,
				"profile": sanitizeProfileForClientWithDB(user, db),
			}
			return dirty
		})
		sendJSON(w, http.StatusOK, respBody)
	})

	// =========================================================================
	// 7. User Search, Points Transfer, Teahouse Roster, Presence & Rooms
	// =========================================================================
	mux.HandleFunc("/api/users/search", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		rawPhone := strings.TrimSpace(r.URL.Query().Get("phone"))
		cleanPhone := normalizePhone(rawPhone)
		var status = http.StatusOK
		var respBody map[string]interface{}
		h.storage.WithDBRead(func(db *DatabaseSchema) {
			if h.storage.authenticateRequest(r, db) == nil {
				status = http.StatusUnauthorized
				respBody = map[string]interface{}{"success": false, "error": "请先登录后再查找茶客"}
				return
			}
			if cleanPhone == "" {
				status = http.StatusBadRequest
				respBody = map[string]interface{}{"success": false, "error": "请输入要搜索的手机号"}
				return
			}
			found := findUserInDB(cleanPhone, db)
			if found == nil && len(cleanPhone) >= 7 {
				allowedPhones, adminPhones := h.storage.getAllowedAndAdminPhones(db)
				if isPhoneInList(cleanPhone, allowedPhones) || isPhoneInList(cleanPhone, adminPhones) {
					suf := cleanPhone
					if len(suf) > 4 {
						suf = suf[len(suf)-4:]
					}
					respBody = map[string]interface{}{
						"success": true,
						"user": map[string]interface{}{
							"id":                "",
							"name":              "茶客" + suf,
							"username":          maskPhoneDisplay(cleanPhone),
							"phone":             maskPhoneDisplay(cleanPhone),
							"coins":             0,
							"rating":            1800,
							"level":             1,
							"avatar":            "👑",
							"isAdmin":           isPhoneInList(cleanPhone, adminPhones),
							"isBanned":          false,
							"pendingActivation": true,
						},
					}
					return
				}
			}
			if found == nil {
				respBody = map[string]interface{}{"success": false, "error": "未找到该手机号对应的茶客，请确认手机号是否正确或已获白名单授权"}
				return
			}
			maskedPhone := maskPhoneDisplay(found.Phone)
			maskedUser := found.Username
			if len(normalizePhone(maskedUser)) >= 7 {
				maskedUser = maskPhoneDisplay(maskedUser)
			}
			respBody = map[string]interface{}{
				"success": true,
				"user": map[string]interface{}{
					"id":       found.ID,
					"name":     found.Name,
					"username": maskedUser,
					"phone":    maskedPhone,
					"coins":    found.Coins,
					"rating":   found.Rating,
					"level":    found.Level,
					"avatar":   found.Avatar,
					"isAdmin":  found.IsAdmin,
					"isBanned": found.IsBanned,
				},
			}
		})
		sendJSON(w, status, respBody)
	})

	mux.HandleFunc("/api/points/transfer", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if !transferReqLimiter.Allow("xfer:"+clientIPFromRequest(r), 30, time.Minute) {
			sendJSON(w, http.StatusTooManyRequests, map[string]interface{}{"success": false, "error": "赠送请求过于频繁，请稍后再试"})
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		senderID := jsonString(payload, "senderId")
		recipientID := jsonString(payload, "recipientId")
		recipientPhone := jsonString(payload, "recipientPhone")
		amt := jsonInt(payload, "amount", 0)

		var status = http.StatusOK
		var respBody map[string]interface{}
		var senderSnap, recSnap *UserProfile
		transferred := false

		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			authUser := h.storage.authenticateRequest(r, db)
			if authUser == nil {
				status = http.StatusUnauthorized
				respBody = map[string]interface{}{"success": false, "error": "请先登录后再赠送筹码"}
				return false
			}
			if senderID != "" && senderID != authUser.ID {
				status = http.StatusForbidden
				respBody = map[string]interface{}{"success": false, "error": "身份校验失败，禁止操作他人账户"}
				return false
			}
			if amt <= 0 || amt > 10000000 {
				status = http.StatusBadRequest
				respBody = map[string]interface{}{"success": false, "error": "赠送筹码数量无效 (需为 1 - 10,000,000 之间的整数)"}
				return false
			}
			if authUser.IsBanned {
				status = http.StatusForbidden
				respBody = map[string]interface{}{"success": false, "error": "当前账号已被封禁，禁止划转筹码"}
				return false
			}
			if authUser.Coins < amt {
				respBody = map[string]interface{}{"success": false, "error": fmt.Sprintf("持有筹码不足，当前仅有 %d 分，无法赠送", authUser.Coins)}
				return false
			}

			var recipient *UserProfile
			if recipientID != "" {
				recipient = db.Profiles[recipientID]
			}
			if recipient == nil && recipientPhone != "" {
				recipient = findUserInDB(recipientPhone, db)
			}
			if recipient == nil && recipientPhone != "" {
				cleanRec := normalizePhone(recipientPhone)
				if len(cleanRec) >= 7 {
					allowedPhones, adminPhones := h.storage.getAllowedAndAdminPhones(db)
					if isPhoneInList(cleanRec, allowedPhones) || isPhoneInList(cleanRec, adminPhones) {
						recipient = h.storage.ensureUserProfile(cleanRec, db, 0)
					}
				}
			}
			if recipient == nil {
				respBody = map[string]interface{}{"success": false, "error": "未找到该接收手机号对应的已授权茶客"}
				return false
			}
			if recipient.IsBanned {
				respBody = map[string]interface{}{"success": false, "error": "对方账号当前处于封禁状态，无法接收筹码"}
				return false
			}
			sPhone := normalizePhone(authUser.Phone)
			rPhone := normalizePhone(recipient.Phone)
			if recipient.ID == authUser.ID || (sPhone != "" && rPhone != "" && sPhone == rPhone) {
				respBody = map[string]interface{}{"success": false, "error": "不能向自己的手机号赠送筹码"}
				return false
			}
			if int64(recipient.Coins)+int64(amt) > 2_000_000_000 {
				respBody = map[string]interface{}{"success": false, "error": "接收方积分余额已达上限"}
				return false
			}

			now := nowMs()
			authUser.Coins = safeAddCoins(authUser.Coins, -amt)
			recipient.Coins = safeAddCoins(recipient.Coins, amt)
			authUser.UpdatedAt = now
			recipient.UpdatedAt = now

			recDesc := recipient.Phone
			if recDesc == "" {
				recDesc = recipient.ID
			}
			sndDesc := authUser.Phone
			if sndDesc == "" {
				sndDesc = authUser.ID
			}
			recordServerPointsTx(db, authUser.ID, "transfer_out", fmt.Sprintf("向 %s (%s) 赠送筹码", recipient.Name, recDesc), -amt, authUser.Coins)
			recordServerPointsTx(db, recipient.ID, "transfer_in", fmt.Sprintf("收到 %s (%s) 赠送筹码", authUser.Name, sndDesc), amt, recipient.Coins)
			appendAdminLog(db, "POINTS_TRANSFER", authUser.Name, recipient.Name,
				fmt.Sprintf("互赠筹码 %d 分 (发起人: %s -> 接收人: %s)", amt, sndDesc, recDesc), amt)

			sCopy := *authUser
			rCopy := *recipient
			senderSnap = &sCopy
			recSnap = &rCopy
			transferred = true

			respBody = map[string]interface{}{
				"success":          true,
				"transferAmount":   amt,
				"senderCoins":      authUser.Coins,
				"recipientCoins":   recipient.Coins,
				"senderProfile":    sanitizeProfileForClientWithDB(authUser, db),
				"recipientProfile": sanitizeProfileForClientWithDB(recipient, db),
			}
			return true
		})

		if transferred && senderSnap != nil && recSnap != nil {
			tm.triggerDebouncedTxtBackup(h.storage, fmt.Sprintf("互赠筹码 (%s -> %s)", senderSnap.Name, recSnap.Name), "")
			h.BroadcastJSON(map[string]interface{}{
				"type":     "user_coins_updated",
				"userId":   senderSnap.ID,
				"phone":    maskPhoneDisplay(senderSnap.Phone),
				"username": maskPhoneDisplay(senderSnap.Username),
				"name":     senderSnap.Name,
				"coins":    senderSnap.Coins,
				"rating":   senderSnap.Rating,
				"level":    senderSnap.Level,
				"delta":    -amt,
			})
			h.BroadcastJSON(map[string]interface{}{
				"type":     "user_coins_updated",
				"userId":   recSnap.ID,
				"phone":    maskPhoneDisplay(recSnap.Phone),
				"username": maskPhoneDisplay(recSnap.Username),
				"name":     recSnap.Name,
				"coins":    recSnap.Coins,
				"rating":   recSnap.Rating,
				"level":    recSnap.Level,
				"delta":    amt,
			})
			h.broadcastTeahousePlayers()
			h.BroadcastJSON(map[string]interface{}{
				"type": "chat",
				"message": map[string]interface{}{
					"id":      fmt.Sprintf("gift_%d", nowMs()),
					"sender":  "钱庄管家",
					"avatar":  "🪙",
					"text":    fmt.Sprintf("🎉 茶客【%s】向【%s】赠送了 %s 分筹码！", senderSnap.Name, recSnap.Name, formatIntComma(amt)),
					"time":    time.Now().In(shanghaiZone).Format("15:04"),
					"channel": "world",
					"action":  "gift",
				},
			})
		}
		sendJSON(w, status, respBody)
	})

	voiceStore := newVoiceClipStore()

	mux.HandleFunc("/api/voice/upload", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if !voiceUploadLimiter.Allow("voice:"+clientIPFromRequest(r), 25, time.Minute) {
			sendJSON(w, http.StatusTooManyRequests, map[string]interface{}{"success": false, "error": "语音上传过于频繁，请稍后再试"})
			return
		}
		var authed bool
		h.storage.WithDBRead(func(db *DatabaseSchema) {
			authed = h.storage.authenticateRequest(r, db) != nil
		})
		if !authed {
			sendJSON(w, http.StatusUnauthorized, map[string]interface{}{"success": false, "error": "请先登录后再发送语音消息"})
			return
		}
		body, err := parseRequestJSONLimit(r, maxRequestBodyBytes)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		rawAudio := strings.TrimSpace(jsonString(body, "audio"))
		m := voiceDataURLRe.FindStringSubmatch(rawAudio)
		if len(m) != 3 {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": "无效的语音音频格式"})
			return
		}
		decoded, err := base64.StdEncoding.DecodeString(m[2])
		if err != nil || len(decoded) == 0 || len(decoded) > voiceClipMaxBytes {
			sendJSON(w, http.StatusRequestEntityTooLarge, map[string]interface{}{"success": false, "error": "语音文件过大或为空"})
			return
		}
		voiceID := fmt.Sprintf("v_%d_%s", nowMs(), randomHex(4))
		voiceStore.set(voiceID, m[1], decoded)
		sendJSON(w, http.StatusOK, map[string]interface{}{
			"success":  true,
			"voiceId":  voiceID,
			"voiceUrl": "/api/voice/" + voiceID,
		})
	})

	mux.HandleFunc("/api/voice/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		rawID := strings.TrimPrefix(r.URL.Path, "/api/voice/")
		var cleanB strings.Builder
		for _, ch := range rawID {
			if (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-' {
				cleanB.WriteRune(ch)
			}
		}
		voiceID := cleanB.String()
		if voiceID == "" {
			sendJSON(w, http.StatusNotFound, map[string]interface{}{"success": false, "error": "语音已过期或不存在"})
			return
		}
		entry, ok := voiceStore.get(voiceID)
		if !ok {
			sendJSON(w, http.StatusNotFound, map[string]interface{}{"success": false, "error": "语音已过期或不存在"})
			return
		}
		w.Header().Set("Content-Type", entry.mime)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "public, max-age=900")
		w.Header().Set("Content-Length", strconv.Itoa(len(entry.data)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(entry.data)
	})

	mux.HandleFunc("/api/teahouse/players", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var players []TeahousePlayerItem
		h.storage.WithDBRead(func(db *DatabaseSchema) {
			players = h.getAllPlayers(db.Profiles, db.BookingAuthorizedPhones)
		})
		sendJSON(w, http.StatusOK, map[string]interface{}{
			"success":     true,
			"count":       len(players),
			"onlineCount": countOnlineTeahouse(players),
			"players":     players,
		})
	})

	mux.HandleFunc("/api/presence", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		counts := h.getRealGamePresence()
		if r.URL.Query().Get("includePlayers") == "1" {
			var players []TeahousePlayerItem
			h.storage.WithDBRead(func(db *DatabaseSchema) {
				players = h.getAllPlayers(db.Profiles, db.BookingAuthorizedPhones)
			})
			sendJSON(w, http.StatusOK, map[string]interface{}{
				"success":           true,
				"yansan":            counts.Yansan,
				"shisanshui":        counts.Shisanshui,
				"mahjong":           counts.Mahjong,
				"totalOnline":       counts.TotalOnline,
				"sceneWaitingStats": counts.SceneWaitingStats,
				"playersCount":      len(players),
				"players":           players,
			})
			return
		}
		sendJSON(w, http.StatusOK, map[string]interface{}{
			"success":           true,
			"yansan":            counts.Yansan,
			"shisanshui":        counts.Shisanshui,
			"mahjong":           counts.Mahjong,
			"totalOnline":       counts.TotalOnline,
			"sceneWaitingStats": counts.SceneWaitingStats,
		})
	})

	mux.HandleFunc("/api/rooms", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		h.roomMu.Lock()
		rooms := h.buildSanitizedRoomsListLocked()
		h.roomMu.Unlock()
		sendJSON(w, http.StatusOK, map[string]interface{}{
			"success": true,
			"rooms":   rooms,
		})
	})

	// =========================================================================
	// 8. Admin Control APIs (/api/admin/*)
	// =========================================================================
	withAdmin := func(fn func(http.ResponseWriter, *http.Request)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			allowed := false
			h.storage.WithDBRead(func(db *DatabaseSchema) {
				allowed = h.storage.authenticateAdmin(r, db)
			})
			if !allowed {
				sendJSON(w, http.StatusForbidden, map[string]interface{}{"success": false, "error": "管理员权限校验失败"})
				return
			}
			fn(w, r)
		}
	}

	mux.HandleFunc("/api/admin/users", withAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var users []map[string]interface{}
		h.storage.WithDBRead(func(db *DatabaseSchema) {
			users = make([]map[string]interface{}, 0, len(db.Profiles))
			for _, p := range db.Profiles {
				if p == nil {
					continue
				}
				ph := p.Phone
				if ph == "" {
					ph = "未绑定"
				}
				users = append(users, map[string]interface{}{
					"id":                p.ID,
					"name":              p.Name,
					"username":          p.Username,
					"avatar":            p.Avatar,
					"phone":             ph,
					"isAdmin":           p.IsAdmin,
					"bookingAuthorized": isBookingAuthorizedPhone(db, p.Phone),
					"isBanned":          p.IsBanned,
					"bannedReason":      p.BannedReason,
					"coins":             p.Coins,
					"rating":            p.Rating,
					"level":             p.Level,
					"updatedAt":         p.UpdatedAt,
					"stats":             p.Stats,
				})
			}
		})
		sendJSON(w, http.StatusOK, map[string]interface{}{"success": true, "users": users})
	}))

	mux.HandleFunc("/api/admin/points/adjust", withAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		targetID := jsonString(payload, "targetId")
		phone := jsonString(payload, "phone")
		adjType := jsonString(payload, "type")
		if adjType == "" {
			adjType = "add"
		}
		reason := jsonString(payload, "reason")
		if reason == "" {
			reason = "管理员调整"
		}
		operator := jsonString(payload, "operator")
		if operator == "" {
			operator = "Telegram Admin"
		}
		num := jsonInt(payload, "delta", 0)
		absNum := num
		if absNum < 0 {
			absNum = -absNum
		}
		if _, ok := boundedIntAmount(absNum, 0, maxCoinAmountBound); !ok {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": "单次调整金额超出安全上限 (100,000,000)"})
			return
		}

		var status = http.StatusOK
		var respBody map[string]interface{}
		var adjusted *UserProfile
		var netDelta int

		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			var user *UserProfile
			if targetID != "" {
				user = db.Profiles[targetID]
			}
			if user == nil && phone != "" {
				user = findUserInDB(phone, db)
			}
			if user == nil {
				status = http.StatusNotFound
				respBody = map[string]interface{}{"success": false, "error": "未找到目标用户"}
				return false
			}
			oldCoins := user.Coins
			switch adjType {
			case "set":
				user.Coins = num
			case "subtract":
				user.Coins = addCoinsAllowNegative(oldCoins, -absNum)
			default:
				user.Coins = addCoinsAllowNegative(oldCoins, absNum)
			}
			user.UpdatedAt = nowMs()
			netDelta = user.Coins - oldCoins
			if netDelta != 0 {
				txType := "admin_grant"
				if netDelta < 0 {
					txType = "admin_deduct"
				}
				recordServerPointsTx(db, user.ID, txType, fmt.Sprintf("%s (%+d)", reason, netDelta), netDelta, user.Coins)
			}
			appendAdminLog(db, "POINTS_"+strings.ToUpper(adjType), operator, user.Name,
				fmt.Sprintf("%s: %d -> %d (变动: %+d)", reason, oldCoins, user.Coins, netDelta), netDelta)
			cp := *user
			adjusted = &cp
			respBody = map[string]interface{}{
				"success":  true,
				"user":     sanitizeProfileForClientWithDB(user, db),
				"oldCoins": oldCoins,
				"newCoins": user.Coins,
				"delta":    netDelta,
			}
			return true
		})

		if adjusted != nil {
			tm.triggerDebouncedTxtBackup(h.storage, fmt.Sprintf("Web后台调整筹码 (%s)", adjusted.Name), "")
			h.BroadcastJSON(map[string]interface{}{
				"type":      "user_coins_updated",
				"userId":    adjusted.ID,
				"phone":     maskPhoneDisplay(adjusted.Phone),
				"username":  maskPhoneDisplay(adjusted.Username),
				"name":      adjusted.Name,
				"coins":     adjusted.Coins,
				"rating":    adjusted.Rating,
				"level":     adjusted.Level,
				"delta":     netDelta,
				"operator":  operator,
				"timestamp": nowMs(),
			})
			h.broadcastTeahousePlayers()
		}
		sendJSON(w, status, respBody)
	}))

	handleExportPointsTxt := withAdmin(func(w http.ResponseWriter, r *http.Request) {
		var exp exportedPointsTxt
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			changed := h.storage.syncAuthorizedProfilesLocked(db)
			exp = exportPlayersPointsTxt(db)
			return changed
		})
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, exp.SafeFileName, url.QueryEscape(exp.FileName)))
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(exp.TxtContent))
	})
	mux.HandleFunc("/api/admin/export-points-txt", handleExportPointsTxt)
	mux.HandleFunc("/api/admin/points/export-txt", handleExportPointsTxt)

	mux.HandleFunc("/api/admin/points/batch", withAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendParseJSONError(w, err)
			return
		}
		num := jsonInt(payload, "amount", 0)
		if num == 0 {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": "批量调整数量不能为0"})
			return
		}
		absBatch := num
		if absBatch < 0 {
			absBatch = -absBatch
		}
		if _, ok := boundedIntAmount(absBatch, 1, maxCoinAmountBound); !ok {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": "批量调整金额超出安全上限 (100,000,000)"})
			return
		}
		reason := jsonString(payload, "reason")
		if reason == "" {
			reason = "全服福利金发放"
		}
		operator := jsonString(payload, "operator")
		if operator == "" {
			operator = "Telegram Admin"
		}
		affected := 0
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			now := nowMs()
			for _, u := range db.Profiles {
				if u == nil {
					continue
				}
				oldCoins := u.Coins
				u.Coins = addCoinsAllowNegative(oldCoins, num)
				u.UpdatedAt = now
				delta := u.Coins - oldCoins
				if delta != 0 {
					txType := "admin_grant"
					if delta < 0 {
						txType = "admin_deduct"
					}
					recordServerPointsTx(db, u.ID, txType, fmt.Sprintf("%s (%+d)", reason, delta), delta, u.Coins)
				}
				affected++
			}
			appendAdminLog(db, "POINTS_BATCH", operator, fmt.Sprintf("全服玩家 (%d人)", affected),
				fmt.Sprintf("%s: 每人发放 %+d 分", reason, num), num)
			return true
		})
		h.BroadcastJSON(map[string]interface{}{
			"type":      "chat_broadcast",
			"roomId":    "ALL",
			"overwrite": true,
			"message": map[string]interface{}{
				"id":                fmt.Sprintf("sys-%d", nowMs()),
				"sender":            "茶楼通告",
				"avatar":            "📢",
				"text":              fmt.Sprintf("【全服通告】%s：所有茶客每人到账 %d 分筹码！", reason, num),
				"timestamp":         time.Now().In(shanghaiZone).Format("15:04"),
				"isSystemBroadcast": true,
			},
		})
		h.BroadcastJSON(map[string]interface{}{"type": "all_users_coins_updated", "timestamp": nowMs()})
		h.broadcastTeahousePlayers()
		sendJSON(w, http.StatusOK, map[string]interface{}{"success": true, "affectedCount": affected, "amount": num})
	}))

	mux.HandleFunc("/api/admin/whitelist", withAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var allowedPhones, adminPhones, bookingPhones []string
		h.storage.WithDBRead(func(db *DatabaseSchema) {
			allowedPhones, adminPhones = h.storage.getAllowedAndAdminPhones(db)
			bookingPhones = append([]string(nil), db.BookingAuthorizedPhones...)
		})
		sendJSON(w, http.StatusOK, map[string]interface{}{
			"success":                 true,
			"authorizedPhones":        allowedPhones,
			"bookingAuthorizedPhones": bookingPhones,
			"adminPhones":             adminPhones,
		})
	}))

	mux.HandleFunc("/api/admin/booking-auth/add", withAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": err.Error()})
			return
		}
		cleanPhone := normalizePhone(jsonString(payload, "phone"))
		if cleanPhone == "" || len(cleanPhone) < 5 {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": "请输入有效的手机号"})
			return
		}
		operator := jsonString(payload, "operator")
		if operator == "" {
			operator = "Telegram Admin"
		}
		var affectedUID string
		var totalBooking []string
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			if !isPhoneInList(cleanPhone, db.AuthorizedPhones) {
				db.AuthorizedPhones = append(db.AuthorizedPhones, cleanPhone)
			}
			if !isPhoneInList(cleanPhone, db.BookingAuthorizedPhones) {
				db.BookingAuthorizedPhones = append(db.BookingAuthorizedPhones, cleanPhone)
			}
			kept := db.RevokedPhones[:0]
			for _, rp := range db.RevokedPhones {
				if !phonesMatch(rp, cleanPhone) {
					kept = append(kept, rp)
				}
			}
			db.RevokedPhones = kept
			u := h.storage.ensureUserProfile(cleanPhone, db, 0)
			if u != nil {
				affectedUID = u.ID
			}
			appendAdminLog(db, "BOOKING_AUTH_ADD", operator, cleanPhone,
				fmt.Sprintf("授权手机号 %s 进入十三张预约场", cleanPhone), 0)
			totalBooking = append([]string(nil), db.BookingAuthorizedPhones...)
			return true
		})
		if affectedUID != "" {
			h.BroadcastJSON(map[string]interface{}{
				"type":              "booking_auth_updated",
				"userId":            affectedUID,
				"phone":             maskPhoneDisplay(cleanPhone),
				"bookingAuthorized": true,
				"timestamp":         nowMs(),
			})
		}
		sendJSON(w, http.StatusOK, map[string]interface{}{
			"success":                 true,
			"phone":                   cleanPhone,
			"bookingAuthorizedPhones": totalBooking,
		})
	}))

	mux.HandleFunc("/api/admin/booking-auth/remove", withAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": err.Error()})
			return
		}
		cleanPhone := normalizePhone(jsonString(payload, "phone"))
		if cleanPhone == "" || len(cleanPhone) < 5 {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": "请输入要撤销预约场授权的手机号"})
			return
		}
		operator := jsonString(payload, "operator")
		if operator == "" {
			operator = "Telegram Admin"
		}
		var affectedUID string
		var totalBooking []string
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			kept := db.BookingAuthorizedPhones[:0]
			for _, bp := range db.BookingAuthorizedPhones {
				if !phonesMatch(bp, cleanPhone) {
					kept = append(kept, bp)
				}
			}
			db.BookingAuthorizedPhones = kept
			if u := findUserInDB(cleanPhone, db); u != nil {
				affectedUID = u.ID
			}
			appendAdminLog(db, "BOOKING_AUTH_REMOVE", operator, cleanPhone,
				fmt.Sprintf("撤销手机号 %s 十三张预约场进入权限", cleanPhone), 0)
			totalBooking = append([]string(nil), db.BookingAuthorizedPhones...)
			return true
		})
		if affectedUID != "" {
			h.BroadcastJSON(map[string]interface{}{
				"type":              "booking_auth_updated",
				"userId":            affectedUID,
				"phone":             maskPhoneDisplay(cleanPhone),
				"bookingAuthorized": false,
				"timestamp":         nowMs(),
			})
		}
		sendJSON(w, http.StatusOK, map[string]interface{}{
			"success":                 true,
			"phone":                   cleanPhone,
			"bookingAuthorizedPhones": totalBooking,
		})
	}))

	mux.HandleFunc("/api/admin/whitelist/add", withAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": err.Error()})
			return
		}
		operator := jsonString(payload, "operator")
		if operator == "" {
			operator = "Telegram Admin"
		}
		var rawList []string
		if arr, ok := payload["phones"].([]interface{}); ok {
			for _, it := range arr {
				if p := normalizePhone(fmt.Sprintf("%v", it)); p != "" {
					rawList = append(rawList, p)
				}
			}
		} else {
			for _, tok := range strings.FieldsFunc(jsonString(payload, "phones"), func(r rune) bool {
				return r == ' ' || r == ',' || r == ';'
			}) {
				if p := normalizePhone(tok); p != "" {
					rawList = append(rawList, p)
				}
			}
		}
		if len(rawList) == 0 {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": "请输入有效的手机号"})
			return
		}

		added := []string{}
		var totalAuth []string
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			for _, p := range rawList {
				if !isPhoneInList(p, db.AuthorizedPhones) {
					db.AuthorizedPhones = append(db.AuthorizedPhones, p)
					added = append(added, p)
				}
				kept := db.RevokedPhones[:0]
				for _, rp := range db.RevokedPhones {
					if !phonesMatch(rp, p) {
						kept = append(kept, rp)
					}
				}
				db.RevokedPhones = kept
				if len(p) >= 5 {
					h.storage.ensureUserProfile(p, db, 0)
				}
			}
			appendAdminLog(db, "WHITELIST_ADD", operator, strings.Join(added, ", "),
				fmt.Sprintf("将 %d 个手机号加入 Telegram 授权白名单: %s", len(added), strings.Join(added, ", ")), 0)
			totalAuth = db.AuthorizedPhones
			return true
		})
		sendJSON(w, http.StatusOK, map[string]interface{}{
			"success":         true,
			"added":           added,
			"totalAuthorized": totalAuth,
		})
	}))

	mux.HandleFunc("/api/admin/whitelist/remove", withAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": err.Error()})
			return
		}
		cleanPhone := normalizePhone(jsonString(payload, "phone"))
		if cleanPhone == "" {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": "请提供要移出的手机号"})
			return
		}
		operator := jsonString(payload, "operator")
		if operator == "" {
			operator = "Telegram Admin"
		}
		deleted := []string{}
		var deletedIDs []string
		var totalAuth []string
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			authKept := db.AuthorizedPhones[:0]
			for _, p := range db.AuthorizedPhones {
				if !phonesMatch(p, cleanPhone) {
					authKept = append(authKept, p)
				}
			}
			db.AuthorizedPhones = authKept
			bkKept := db.BookingAuthorizedPhones[:0]
			for _, p := range db.BookingAuthorizedPhones {
				if !phonesMatch(p, cleanPhone) {
					bkKept = append(bkKept, p)
				}
			}
			db.BookingAuthorizedPhones = bkKept
			admKept := db.AdminPhones[:0]
			for _, p := range db.AdminPhones {
				if !phonesMatch(p, cleanPhone) {
					admKept = append(admKept, p)
				}
			}
			db.AdminPhones = admKept
			if !isPhoneInList(cleanPhone, db.RevokedPhones) {
				db.RevokedPhones = append(db.RevokedPhones, cleanPhone)
			}
			for pid, prof := range db.Profiles {
				if prof != nil && prof.Phone != "" && phonesMatch(prof.Phone, cleanPhone) {
					deleted = append(deleted, fmt.Sprintf("%s (%s)", prof.Name, pid))
					deletedIDs = append(deletedIDs, pid)
					delete(db.Profiles, pid)
				}
			}
			delDesc := "无注册用户"
			if len(deleted) > 0 {
				delDesc = strings.Join(deleted, ", ")
			}
			appendAdminLog(db, "WHITELIST_REMOVE", operator, cleanPhone,
				fmt.Sprintf("将手机号 %s 移出授权白名单，彻底清理注销账号: %s", cleanPhone, delDesc), 0)
			totalAuth = db.AuthorizedPhones
			return true
		})
		for _, did := range deletedIDs {
			h.disconnectUser(did)
		}
		h.broadcastTeahousePlayers()
		sendJSON(w, http.StatusOK, map[string]interface{}{
			"success":         true,
			"removed":         cleanPhone,
			"deletedUsers":    deleted,
			"totalAuthorized": totalAuth,
		})
	}))

	mux.HandleFunc("/api/admin/user/delete", withAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": err.Error()})
			return
		}
		userID := jsonString(payload, "userId")
		phone := jsonString(payload, "phone")
		operator := jsonString(payload, "operator")
		if operator == "" {
			operator = "Telegram Admin"
		}
		var status = http.StatusOK
		var respBody map[string]interface{}
		var deletedPID string
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			var u *UserProfile
			if userID != "" {
				u = db.Profiles[userID]
			}
			if u == nil && phone != "" {
				u = findUserInDB(phone, db)
			}
			if u == nil {
				status = http.StatusNotFound
				respBody = map[string]interface{}{"success": false, "error": "未找到指定用户"}
				return false
			}
			pid := u.ID
			deletedPID = pid
			uName := u.Name
			uPhone := normalizePhone(u.Phone)
			delete(db.Profiles, pid)
			if uPhone != "" {
				authKept := db.AuthorizedPhones[:0]
				for _, p := range db.AuthorizedPhones {
					if !phonesMatch(p, uPhone) {
						authKept = append(authKept, p)
					}
				}
				db.AuthorizedPhones = authKept
				bkKept := db.BookingAuthorizedPhones[:0]
				for _, p := range db.BookingAuthorizedPhones {
					if !phonesMatch(p, uPhone) {
						bkKept = append(bkKept, p)
					}
				}
				db.BookingAuthorizedPhones = bkKept
				admKept := db.AdminPhones[:0]
				for _, p := range db.AdminPhones {
					if !phonesMatch(p, uPhone) {
						admKept = append(admKept, p)
					}
				}
				db.AdminPhones = admKept
				if !isPhoneInList(uPhone, db.RevokedPhones) {
					db.RevokedPhones = append(db.RevokedPhones, uPhone)
				}
			}
			pShow := uPhone
			if pShow == "" {
				pShow = "未绑"
			}
			appendAdminLog(db, "USER_DELETE", operator, uName, fmt.Sprintf("管理员彻底删除并注销用户: %s (%s, 📱 %s)", uName, pid, pShow), 0)
			respBody = map[string]interface{}{"success": true, "deletedUser": uName, "userId": pid}
			return true
		})
		if deletedPID != "" {
			h.disconnectUser(deletedPID)
		}
		h.broadcastTeahousePlayers()
		sendJSON(w, status, respBody)
	}))

	mux.HandleFunc("/api/admin/user/ban", withAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": err.Error()})
			return
		}
		userID := jsonString(payload, "userId")
		phone := jsonString(payload, "phone")
		isBanned := jsonBool(payload, "isBanned", false)
		reason := jsonString(payload, "reason")
		if reason == "" {
			reason = "违反茶楼守则"
		}
		operator := jsonString(payload, "operator")
		if operator == "" {
			operator = "Telegram Admin"
		}
		var status = http.StatusOK
		var respBody map[string]interface{}
		var bannedUID string
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			var u *UserProfile
			if userID != "" {
				u = db.Profiles[userID]
			}
			if u == nil && phone != "" {
				u = findUserInDB(phone, db)
			}
			if u == nil {
				status = http.StatusNotFound
				respBody = map[string]interface{}{"success": false, "error": "未找到指定用户"}
				return false
			}
			u.IsBanned = isBanned
			if isBanned {
				u.BannedReason = reason
				u.SessionToken = ""
				u.SessionExpiresAt = 0
				bannedUID = u.ID
			} else {
				u.BannedReason = ""
			}
			u.UpdatedAt = nowMs()
			act := "USER_UNBAN"
			det := fmt.Sprintf("解封账号 (%s)", u.Phone)
			if isBanned {
				act = "USER_BAN"
				det = fmt.Sprintf("封禁账号 (%s): %s", u.Phone, reason)
			}
			appendAdminLog(db, act, operator, u.Name, det, 0)
			respBody = map[string]interface{}{"success": true, "user": sanitizeProfileForClientWithDB(u, db)}
			return true
		})
		if bannedUID != "" {
			h.disconnectUser(bannedUID)
			h.broadcastTeahousePlayers()
		}
		sendJSON(w, status, respBody)
	}))

	mux.HandleFunc("/api/admin/broadcast", withAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		payload, err := parseRequestJSON(r)
		if err != nil {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": err.Error()})
			return
		}
		cleanText := strings.TrimSpace(jsonString(payload, "text"))
		if cleanText == "" {
			sendJSON(w, http.StatusBadRequest, map[string]interface{}{"success": false, "error": "公告内容不能为空"})
			return
		}
		author := jsonString(payload, "author")
		if author == "" {
			author = "Telegram 管理员"
		}
		now := nowMs()
		ann := SystemAnnouncement{
			ID:        fmt.Sprintf("ann-%d", now),
			Text:      cleanText,
			Author:    author,
			Timestamp: time.Now().In(shanghaiZone).Format("15:04"),
		}
		_ = h.storage.WithDBWrite(func(db *DatabaseSchema) bool {
			db.SystemAnnouncements = []SystemAnnouncement{ann}
			appendAdminLog(db, "ANNOUNCEMENT_BROADCAST", author, "全服房间", cleanText, 0)
			return true
		})
		h.BroadcastJSON(map[string]interface{}{
			"type":      "chat_broadcast",
			"roomId":    "ALL",
			"overwrite": true,
			"message": map[string]interface{}{
				"id":                fmt.Sprintf("broadcast-%d", now),
				"sender":            "📢 " + author,
				"avatar":            "🏮",
				"text":              cleanText,
				"timestamp":         ann.Timestamp,
				"isSystemBroadcast": true,
			},
		})
		sendJSON(w, http.StatusOK, map[string]interface{}{"success": true, "announcement": ann})
	}))

	mux.HandleFunc("/api/admin/logs", withAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var logs []AdminLog
		h.storage.WithDBRead(func(db *DatabaseSchema) {
			logs = append([]AdminLog(nil), db.AdminLogs...)
			if logs == nil {
				logs = []AdminLog{}
			}
		})
		sendJSON(w, http.StatusOK, map[string]interface{}{"success": true, "logs": logs})
	}))

	// =========================================================================
	// 9. Telegram Bot Admin & Webhook Endpoints
	// =========================================================================
	registerTelegramRoutes(mux, h, tm)

	// =========================================================================
	// 10. Static Files & Embedded SPA Fallback (./dist -> ../dist -> go-server/dist -> embed)
	// =========================================================================

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/ws" {
			http.NotFound(w, r)
			return
		}

		rootFS := resolveRootFS()
		if rootFS == nil {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("Frontend dist/index.html missing. Run npm run build or ./deploy_termux_native.sh --update-dist --force-build.\n"))
			return
		}

		cleanPath := strings.TrimPrefix(filepath.ToSlash(filepath.Clean(r.URL.Path)), "/")
		if cleanPath == "" || cleanPath == "." {
			cleanPath = "index.html"
		}

		for _, seg := range strings.Split(cleanPath, "/") {
			if strings.HasPrefix(seg, ".") {
				http.NotFound(w, r)
				return
			}
		}

		if cleanPath == "app-config.json" {
			h.storage.loadEnvFile()
			envServerURL := ""
			for _, k := range []string{"URL", "APP_URL", "SERVER_URL", "WEBHOOK_URL"} {
				if v := strings.TrimSpace(h.storage.getEnv(k)); v != "" {
					if norm := normalizePublicURL(v); norm != "" {
						envServerURL = norm
						break
					}
				}
			}
			if envServerURL != "" {
				setStaticContentTypeAndCache(w, "app-config.json")
				sendJSON(w, http.StatusOK, map[string]interface{}{
					"serverUrl":   envServerURL,
					"source":      "env",
					"description": "Resolved dynamically from runtime .env URL",
				})
				return
			}
		}

		if cleanPath != "index.html" {
			for _, fsys := range []fs.FS{rootFS, embeddedSubFS} {
				if fsys == nil {
					continue
				}
				if f, err := fsys.Open(cleanPath); err == nil {
					info, stErr := f.Stat()
					if stErr == nil && !info.IsDir() {
						if cleanPath == "app-config.json" || cleanPath == "manifest.json" || cleanPath == "manifest.webmanifest" || cleanPath == "sw.js" || cleanPath == "registerSW.js" {
							data, readErr := io.ReadAll(f)
							_ = f.Close()
							if readErr == nil {
								setStaticContentTypeAndCache(w, cleanPath)
								w.WriteHeader(http.StatusOK)
								_, _ = w.Write(data)
								return
							}
						} else {
							_ = f.Close()
							setStaticContentTypeAndCache(w, cleanPath)
							http.FileServer(http.FS(fsys)).ServeHTTP(w, r)
							return
						}
					} else {
						_ = f.Close()
					}
				}
			}
		}

		// index.html & SPA Fallback -> serve directly without Last-Modified/304/301 caching
		for _, fsys := range []fs.FS{rootFS, embeddedSubFS} {
			if fsys == nil {
				continue
			}
			if idxFile, err := fsys.Open("index.html"); err == nil {
				data, readErr := io.ReadAll(idxFile)
				_ = idxFile.Close()
				if readErr == nil {
					setStaticContentTypeAndCache(w, "index.html")
					w.WriteHeader(http.StatusOK)
					_, _ = w.Write(data)
					return
				}
			}
		}
		http.NotFound(w, r)
	})

	// Universal CORS, Security Headers & Preflight wrapper
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		addSecurityHeaders(w)
		applyCORSHeaders(w, r, h.storage)
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

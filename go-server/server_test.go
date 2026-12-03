package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func withTempWorkspace(t *testing.T) string {
	t.Helper()
	origDir, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	tmpDir := t.TempDir()
	if err := os.Chdir(tmpDir); err != nil {
		t.Fatalf("chdir temp: %v", err)
	}
	t.Cleanup(func() {
		_ = os.Chdir(origDir)
	})
	return tmpDir
}

func newIsolatedTestStorage(t *testing.T) *StorageManager {
	t.Helper()
	withTempWorkspace(t)
	sm := newStorageManager()
	t.Cleanup(func() {
		_ = sm.FlushSync()
	})
	return sm
}

func TestLoadEnvFilePrecedence(t *testing.T) {
	tmp := withTempWorkspace(t)
	homeDir := filepath.Join(tmp, "fakehome")
	if err := os.MkdirAll(homeDir, 0755); err != nil {
		t.Fatalf("mkdir home: %v", err)
	}
	t.Setenv("HOME", homeDir)
	t.Setenv("ADMIN_API_SECRET", "")
	t.Setenv("PORT", "")

	if err := os.WriteFile(filepath.Join(tmp, ".env"), []byte("PORT=3000\nexport ADMIN_API_SECRET=\"local-secret\"\n"), 0600); err != nil {
		t.Fatalf("write local env: %v", err)
	}
	if err := os.WriteFile(filepath.Join(homeDir, ".env"), []byte("ADMIN_API_SECRET=\"home-override\"\n"), 0600); err != nil {
		t.Fatalf("write home env: %v", err)
	}

	sm := &StorageManager{envMap: map[string]string{}}
	sm.loadEnvFile()

	if got := sm.getEnv("PORT"); got != "3000" {
		t.Fatalf("expected PORT=3000, got %q", got)
	}
	if got := sm.getEnv("ADMIN_API_SECRET"); got != "home-override" {
		t.Fatalf("expected ~/.env override 'home-override', got %q", got)
	}
}

func TestHealthAuthAndCORS(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	t.Setenv("ADMIN_API_SECRET", "test-admin-secret")
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	// 1. /api/health returns Go-Authoritative
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/health, got %d", rec.Code)
	}
	var health map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &health); err != nil {
		t.Fatalf("decode health: %v", err)
	}
	if health["engine"] != "Go-Authoritative" {
		t.Fatalf("expected Go-Authoritative engine, got %v", health["engine"])
	}

	// 2. Untrusted origin must NOT receive wildcard CORS on authenticated /api/admin/users
	untrustedReq := httptest.NewRequest(http.MethodGet, "/api/admin/users", nil)
	untrustedReq.Header.Set("Origin", "https://evil.example.com")
	untrustedRec := httptest.NewRecorder()
	handler.ServeHTTP(untrustedRec, untrustedReq)
	if untrustedRec.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("unexpected CORS header on untrusted admin request: %q", untrustedRec.Header().Get("Access-Control-Allow-Origin"))
	}
	if untrustedRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for unauthenticated admin endpoint, got %d", untrustedRec.Code)
	}

	// 3. Trusted Capacitor origin receives origin + credentials
	capReq := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	capReq.Header.Set("Origin", "capacitor://localhost")
	capRec := httptest.NewRecorder()
	handler.ServeHTTP(capRec, capReq)
	if got := capRec.Header().Get("Access-Control-Allow-Origin"); got != "capacitor://localhost" {
		t.Fatalf("expected capacitor://localhost CORS, got %q", got)
	}

	// 4. Whitelist -> Register -> Login -> Check Session roundtrip
	wlBody := strings.NewReader(`{"phones":["13800138000"]}`)
	wlReq := httptest.NewRequest(http.MethodPost, "/api/admin/whitelist/add", wlBody)
	wlReq.Header.Set("Content-Type", "application/json")
	wlReq.Header.Set("X-Admin-Secret", "test-admin-secret")
	wlRec := httptest.NewRecorder()
	handler.ServeHTTP(wlRec, wlReq)
	if wlRec.Code != http.StatusOK {
		t.Fatalf("whitelist add failed: %d %s", wlRec.Code, wlRec.Body.String())
	}

	regBody := strings.NewReader(`{"phone":"13800138000","password":"123456","nickname":"测试者"}`)
	regReq := httptest.NewRequest(http.MethodPost, "/api/auth/register", regBody)
	regReq.Header.Set("Content-Type", "application/json")
	regRec := httptest.NewRecorder()
	handler.ServeHTTP(regRec, regReq)
	var regResp map[string]interface{}
	if err := json.Unmarshal(regRec.Body.Bytes(), &regResp); err != nil {
		t.Fatalf("decode register: %v", err)
	}
	if ok, _ := regResp["success"].(bool); !ok {
		t.Fatalf("expected register success, got %v", regResp)
	}
	token, _ := regResp["sessionToken"].(string)
	if token == "" {
		t.Fatalf("expected non-empty sessionToken")
	}

	loginBody := strings.NewReader(`{"phone":"13800138000","password":"123456"}`)
	loginReq := httptest.NewRequest(http.MethodPost, "/api/auth/login", loginBody)
	loginReq.Header.Set("Content-Type", "application/json")
	loginRec := httptest.NewRecorder()
	handler.ServeHTTP(loginRec, loginReq)
	var loginResp map[string]interface{}
	if err := json.Unmarshal(loginRec.Body.Bytes(), &loginResp); err != nil {
		t.Fatalf("decode login: %v", err)
	}
	if ok, _ := loginResp["success"].(bool); !ok {
		t.Fatalf("expected login success, got %v", loginResp)
	}
}

func TestVoiceCORSAndSceneSwitchAutoHost(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	// 1. /api/voice/ endpoint allows public CORS for WebAudio gain playback
	voiceReq := httptest.NewRequest(http.MethodGet, "/api/voice/sample.webm", nil)
	voiceReq.Header.Set("Origin", "https://external.example.com")
	voiceRec := httptest.NewRecorder()
	handler.ServeHTTP(voiceRec, voiceReq)
	if got := voiceRec.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Fatalf("expected Access-Control-Allow-Origin '*' on /api/voice/, got %q", got)
	}

	// 2. Switching scenes while in an active room marks AutoManagedSeats and disconnects SocketID
	c := &WSConn{
		id:     "sock-switch-1",
		sendCh: make(chan wsFrame, 32),
	}
	hub.clientsMu.Lock()
	hub.clients[c.id] = c
	hub.clientsMu.Unlock()

	oldRoomID := "ROOM-ACTIVE-1"
	bs := createDefaultBoardState(oldRoomID, "yansan")
	bs.Phase = "playing"
	hub.roomMu.Lock()
	hub.sceneRooms[oldRoomID] = &SceneWaitingRoom{
		ID:         oldRoomID,
		GameType:   "yansan",
		SceneMode:  "yansan-5-10",
		Status:     "playing",
		MaxPlayers: 4,
		Players: []ScenePlayer{
			{ID: "u-switch-1", Name: "玩家甲", Seat: 0, Coins: 500, SocketID: c.id},
			{ID: "u-other-2", Name: "玩家乙", Seat: 1, Coins: 500, SocketID: "sock-other-2"},
		},
	}
	hub.rooms[oldRoomID] = &RoomState{
		ID:         oldRoomID,
		GameType:   "yansan",
		Status:     "playing",
		BoardState: bs,
		Players: []ScenePlayer{
			{ID: "u-switch-1", Name: "玩家甲", Seat: 0, Coins: 500, SocketID: c.id},
			{ID: "u-other-2", Name: "玩家乙", Seat: 1, Coins: 500, SocketID: "sock-other-2"},
		},
	}
	hub.roomMu.Unlock()

	hub.handleSceneJoin(c, map[string]interface{}{
		"gameType":  "mahjong",
		"sceneMode": "standard-6",
		"player": map[string]interface{}{
			"id":     "u-switch-1",
			"name":   "玩家甲",
			"coins":  float64(500),
			"rating": float64(1500),
		},
	})

	hub.roomMu.Lock()
	oldSceneRoom := hub.sceneRooms[oldRoomID]
	oldAuthRoom := hub.rooms[oldRoomID]
	hub.roomMu.Unlock()

	if oldSceneRoom == nil || !oldSceneRoom.Players[0].IsAutoManaged || !oldSceneRoom.Players[0].IsDisconnected || oldSceneRoom.Players[0].SocketID != "" {
		t.Fatalf("expected old sceneRoom player 0 disconnected & auto-managed with cleared socketId, got %+v", oldSceneRoom)
	}
	if oldAuthRoom == nil || oldAuthRoom.BoardState == nil || !oldAuthRoom.BoardState.AutoManagedSeats[0] {
		t.Fatalf("expected AutoManagedSeats[0] = true on auth room after scene switch")
	}
	if !oldAuthRoom.Players[0].IsAutoManaged || oldAuthRoom.Players[0].SocketID != "" {
		t.Fatalf("expected auth room player 0 synced as auto-managed with empty socketId, got %+v", oldAuthRoom.Players[0])
	}
}

func TestTelegramTxtExportAndSendDocument(t *testing.T) {
	_ = withTempWorkspace(t)
	if err := os.MkdirAll("data", 0755); err != nil {
		t.Fatalf("mkdir data: %v", err)
	}

	mockTG := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "/sendDocument") {
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"ok":false,"description":"bad multipart"}`))
				return
			}
			chat := r.FormValue("chat_id")
			if chat == "" {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"ok":false,"description":"missing chat_id"}`))
				return
			}
			file, _, err := r.FormFile("document")
			if err != nil {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"ok":false,"description":"missing document"}`))
				return
			}
			defer file.Close()
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":123}}`))
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer mockTG.Close()

	if err := os.WriteFile(".env", []byte(fmt.Sprintf("TELEGRAM_BOT_TOKEN=\"123456:ABC-DEF1234abcd\"\nTELEGRAM_API_BASE=\"%s\"\n", mockTG.URL)), 0600); err != nil {
		t.Fatalf("write env: %v", err)
	}

	sm := newStorageManager()
	tm := newTelegramManager()

	db := defaultDatabase()
	db.Profiles["u-1"] = &UserProfile{
		ID:    "u-1",
		Name:  "测试棋手",
		Phone: "13812345678",
		Coins: 8888,
		Level: 3,
	}

	exp := exportPlayersPointsTxt(db)
	if !strings.HasPrefix(exp.TxtContent, "\uFEFF") {
		t.Fatalf("expected UTF-8 BOM prefix in TXT export")
	}

	ok := tm.notifyPointsTxtWithExport(sm, "单元测试导出TXT", exp, "99988877", 5*time.Second)
	if !ok {
		t.Fatalf("expected notifyPointsTxtWithExport to succeed against mock telegram server")
	}
}

func TestStorageEnvReloadCleanCache(t *testing.T) {
	withTempWorkspace(t)
	if err := os.WriteFile(".env", []byte("TELEGRAM_API_BASE=\"https://first.example.com\"\n"), 0600); err != nil {
		t.Fatalf("write env 1: %v", err)
	}
	sm := newStorageManager()
	if got := getTelegramAPIBase(sm); got != "https://first.example.com" {
		t.Fatalf("expected first.example.com, got %q", got)
	}

	// Overwrite .env without TELEGRAM_API_BASE to verify envMap is fully replaced rather than stale-merged
	if err := os.WriteFile(".env", []byte("PORT=3000\n"), 0600); err != nil {
		t.Fatalf("write env 2: %v", err)
	}
	sm.loadEnvFile()
	if got := getTelegramAPIBase(sm); got != "https://api.telegram.org" {
		t.Fatalf("expected default https://api.telegram.org after removal from .env, got %q", got)
	}
}

func TestBookingShanghaiTimezone(t *testing.T) {
	// Verify 06:00 cycle cutoff calculation uses Asia/Shanghai regardless of host timezone
	utcMorning := time.Date(2026, 11, 27, 2, 0, 0, 0, time.UTC) // 10:00 AM Beijing time
	cycleKey, cutoffMs, dateStr := getLatest0600CycleCutoff(utcMorning)
	if dateStr != "2026-11-27" || !strings.HasSuffix(cycleKey, "_0600") {
		t.Fatalf("expected 2026-11-27_0600, got key=%q date=%q", cycleKey, dateStr)
	}
	_ = cutoffMs
}

func TestTelegramWebhookDirectMultipartTxtFallback(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	if err := os.MkdirAll("data", 0755); err != nil {
		t.Fatalf("mkdir data: %v", err)
	}

	// Failing mock Telegram API server (simulates blocked/failing outbound sendDocument on Termux)
	failingTG := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte(`{"ok":false,"description":"upstream unavailable"}`))
	}))
	defer failingTG.Close()

	if err := os.WriteFile(".env", []byte(fmt.Sprintf("TELEGRAM_BOT_TOKEN=\"123456:ABC-DEF1234abcd\"\nTELEGRAM_API_BASE=\"%s\"\nADMIN_USERNAMES=\"adminboss\"\n", failingTG.URL)), 0600); err != nil {
		t.Fatalf("write env: %v", err)
	}
	sm.loadEnvFile()
	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles["u-1"] = &UserProfile{
			ID:       "u-1",
			Name:     "888",
			Phone:    "13812345678",
			Coins:    5105,
			Level:    3,
			Password: "hashed_password",
		}
		return true
	})

	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	// 1. Outbound failure MUST return false (never falsely report attachment delivery)
	var exp exportedPointsTxt
	sm.WithDBRead(func(db *DatabaseSchema) {
		exp = exportPlayersPointsTxt(db)
	})
	ok, errMsg := tm.notifyPointsTxtWithExportDetailed(sm, "test failure", exp, "123456789", 2*time.Second)
	if ok || errMsg == "" {
		t.Fatalf("expected notifyPointsTxtWithExportDetailed to return false when sendDocument fails, got ok=%v err=%q", ok, errMsg)
	}

	// 2. Webhook /exporttxt MUST respond directly with multipart/form-data sendDocument + TXT attachment
	whBody := strings.NewReader(`{"update_id":9001,"message":{"message_id":1,"from":{"id":123456789,"username":"adminboss"},"chat":{"id":123456789,"type":"private"},"text":"📄 玩家积分TXT榜单"}}`)
	req := httptest.NewRequest(http.MethodPost, "/api/telegram/webhook", whBody)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK from webhook, got %d: %s", rec.Code, rec.Body.String())
	}
	ct := rec.Header().Get("Content-Type")
	if !strings.HasPrefix(ct, "multipart/form-data") {
		t.Fatalf("expected multipart/form-data webhook response when outbound sendDocument fails, got %q body=%s", ct, rec.Body.String())
	}

	// Parse the multipart webhook response just like Telegram's server does
	parseReq := &http.Request{
		Method: http.MethodPost,
		Header: http.Header{"Content-Type": []string{ct}},
		Body:   rec.Result().Body,
	}
	if err := parseReq.ParseMultipartForm(4 << 20); err != nil {
		t.Fatalf("ParseMultipartForm on webhook response: %v", err)
	}
	if got := parseReq.FormValue("method"); got != "sendDocument" {
		t.Fatalf("expected method=sendDocument, got %q", got)
	}
	if got := parseReq.FormValue("chat_id"); got != "123456789" {
		t.Fatalf("expected chat_id=123456789, got %q", got)
	}
	if got := parseReq.FormValue("caption"); !strings.Contains(got, "13812345678") {
		t.Fatalf("expected caption to contain leaderboard entry, got %q", got)
	}
	file, fh, err := parseReq.FormFile("document")
	if err != nil {
		t.Fatalf("expected document file part in webhook multipart response: %v", err)
	}
	defer file.Close()
	if !strings.HasSuffix(fh.Filename, ".txt") {
		t.Fatalf("expected .txt filename, got %q", fh.Filename)
	}
	rawTxt := make([]byte, 4096)
	n, _ := file.Read(rawTxt)
	if !strings.Contains(string(rawTxt[:n]), "13812345678") || !strings.Contains(string(rawTxt[:n]), "5,105") {
		t.Fatalf("unexpected TXT attachment content: %q", string(rawTxt[:n]))
	}
}

func makeTestCard(id string, rank int, suit string) Card {
	return Card{
		ID:      id,
		Rank:    rank,
		Suit:    suit,
		Label:   fmt.Sprintf("%d", rank),
		SuitVal: 1,
		IsRed:   suit == "♥" || suit == "♦",
	}
}

func TestBooking0600GraceAfterPartialCarriageSettlement(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles["u-bk-1"] = &UserProfile{ID: "u-bk-1", Name: "预约测试", Phone: "13800138999", Coins: 5000, Rating: 1500, Level: 3}
		return true
	})
	bm := newBookingManager(sm)
	cycleKey, cutoffMs, _ := getLatest0600CycleCutoff(time.Now().In(shanghaiZone))

	car := &ServerMultiBookingCarriage{
		CarriageID:     "four-booking-c1-g1",
		CarriageNumber: 1,
		GroupIndex:     1,
		SceneMode:      "four-booking",
		SeatOccupants: map[string]*BookingSeatOccupant{
			"东": {Seat: "东", PlayerID: "u-bk-1", PlayerName: "预约测试"},
		},
		PlayerProgress: map[string]*ServerPlayerCarriageProgress{
			"u-bk-1": {
				PlayerID:        "u-bk-1",
				SelectedSeat:    "东",
				SettledCycleKey: cycleKey, // Simulate carriage already settled earlier in the same 06:00 cycle
			},
		},
		Tables: []*ServerMultiBookingTable{
			{
				TableIndex: 1,
				SeatCards: map[string][]Card{
					"东": createTest13Cards(0),
					"南": createTest13Cards(13),
					"西": createTest13Cards(26),
					"北": createTest13Cards(39),
				},
				SeatSubmissions: map[string]ServerTableSeatSubmission{
					"东": {
						PlayerID:        "u-bk-1",
						PlayerName:      "预约测试",
						PlayerSeat:      "东",
						SubmittedAt:     cutoffMs - 10000,
						SettledCycleKey: cycleKey, // Table 1 already settled
						PlayerHand:      BookingSubmittedHand{Front: createTest13Cards(0)[:3], Mid: createTest13Cards(0)[3:8], Back: createTest13Cards(0)[8:13]},
					},
				},
			},
			{
				TableIndex: 2,
				SeatCards: map[string][]Card{
					"东": createTest13Cards(0),
					"南": createTest13Cards(13),
					"西": createTest13Cards(26),
					"北": createTest13Cards(39),
				},
				SeatSubmissions: map[string]ServerTableSeatSubmission{
					"东": {
						PlayerID:          "u-bk-1",
						PlayerName:        "预约测试",
						PlayerSeat:        "东",
						SubmittedAt:       cutoffMs + 15000,
						GraceFor0600Cycle: cycleKey, // Submitted in 60s grace window
						PlayerHand:        BookingSubmittedHand{Front: createTest13Cards(0)[:3], Mid: createTest13Cards(0)[3:8], Back: createTest13Cards(0)[8:13]},
					},
				},
			},
		},
	}

	st := &ServerBookingStore{
		Carriages:             map[string]*ServerMultiBookingCarriage{car.CarriageID: car},
		UserSettlementHistory: map[string][]BookingSettlementRecord{},
		UserCurrentCarriage:   map[string]int{},
		UserCurrentCarriageID: map[string]string{},
		PredealtPool:          map[string][]PredealtCarriageUnit{},
	}

	notifs := run0600SweepLocked(bm, st, "", "u-bk-1")
	if len(notifs) != 1 || notifs[0].Record.SettledTablesCount != 1 {
		t.Fatalf("expected Table 2 grace submission to settle independently (count=1), got %+v", notifs)
	}
	if car.Tables[1].SeatSubmissions["东"].SettledCycleKey != cycleKey {
		t.Fatalf("expected Table 2 SettledCycleKey=%q, got %q", cycleKey, car.Tables[1].SeatSubmissions["东"].SettledCycleKey)
	}
}

func createTest13Cards(offset int) []Card {
	suits := []string{"♠", "♥", "♣", "♦"}
	out := make([]Card, 13)
	for i := 0; i < 13; i++ {
		idx := offset + i
		rank := (idx % 13) + 2
		suit := suits[(idx/13)%4]
		out[i] = makeTestCard(fmt.Sprintf("c-%d-%d", offset, i), rank, suit)
	}
	return out
}

func TestYansanQianggongMidHandRejection(t *testing.T) {
	withTempWorkspace(t)
	sm := newStorageManager()
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	c := &WSConn{id: "sock-ys-1", sendCh: make(chan wsFrame, 16)}
	init0 := append([]Card{makeTestCard("s3", 3, "♠"), makeTestCard("sA", 14, "♠")}, createTest13Cards(0)[:11]...)
	// Current hand only has 12 cards (seat 0 already played a card)
	cur0 := append([]Card{}, init0[1:]...)
	cur0 = append([]Card{makeTestCard("s3", 3, "♠"), makeTestCard("sA", 14, "♠")}, init0[2:12]...) // 12 cards

	bs := createDefaultBoardState("ROOM-YS-1", "yansan")
	bs.Phase = "playing"
	bs.HandsCount = []int{12, 13, 13, 13}
	room := &RoomState{
		ID:         "ROOM-YS-1",
		GameType:   "yansan",
		Status:     "playing",
		BoardState: bs,
		Deal: &RoomDeal{
			StarterSeat:      1,
			InitialSeatCards: [][]Card{init0, createTest13Cards(13), createTest13Cards(26), createTest13Cards(39)},
			SeatCards: map[int][]Card{
				0: cur0,
				1: createTest13Cards(13),
				2: createTest13Cards(26),
				3: createTest13Cards(39),
			},
		},
	}

	hub.roomMu.Lock()
	handleYansanGameMove(hub.ctx, c, room, 0, "qianggong", nil, map[string]interface{}{"action": "qianggong", "seat": 0})
	hub.roomMu.Unlock()

	if bs.ExtraState.IsQiangGongActive {
		t.Fatalf("expected mid-hand qianggong after playing a card to be rejected")
	}
	if bs.HandsCount[0] != 12 {
		t.Fatalf("expected HandsCount[0] to remain 12, got %d", bs.HandsCount[0])
	}
}

func TestMahjongDrawClearsStaleDiscard(t *testing.T) {
	withTempWorkspace(t)
	sm := newStorageManager()
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	c1 := &WSConn{id: "sock-mj-1", sendCh: make(chan wsFrame, 16)}
	c2 := &WSConn{id: "sock-mj-2", sendCh: make(chan wsFrame, 16)}

	discSeat := 0
	discTile := MahjongTile{ID: "wan-5-0", Type: "wan", Value: 5, Text: "五万", DiscardBy: &discSeat}
	bs := createDefaultBoardState("ROOM-MJ-1", "mahjong")
	bs.Phase = "playing"
	bs.TurnSeat = 1
	bs.HandsCount = []int{13, 13, 13, 13}
	bs.ExtraState.LastDiscarded = &discTile
	bs.ExtraState.MahjongDiscards = []MahjongTile{discTile}

	s1Hand := make([]MahjongTile, 13)
	s2Hand := make([]MahjongTile, 13)
	for i := 0; i < 13; i++ {
		s1Hand[i] = MahjongTile{ID: fmt.Sprintf("tiao-%d-0", (i%9)+1), Type: "tiao", Value: (i % 9) + 1, Text: "条"}
		s2Hand[i] = MahjongTile{ID: fmt.Sprintf("tong-%d-0", (i%9)+1), Type: "tong", Value: (i % 9) + 1, Text: "筒"}
	}
	s2Hand[0] = MahjongTile{ID: "wan-5-1", Type: "wan", Value: 5, Text: "五万"}
	s2Hand[1] = MahjongTile{ID: "wan-5-2", Type: "wan", Value: 5, Text: "五万"}

	room := &RoomState{
		ID:         "ROOM-MJ-1",
		GameType:   "mahjong",
		Status:     "playing",
		TurnSeat:   1,
		BoardState: bs,
		Deal: &RoomDeal{
			MahjongSeatCards: map[int][]MahjongTile{0: make([]MahjongTile, 13), 1: s1Hand, 2: s2Hand, 3: make([]MahjongTile, 13)},
			RemainingWall:    []MahjongTile{{ID: "wan-9-0", Type: "wan", Value: 9, Text: "九万"}},
		},
	}

	hub.roomMu.Lock()
	handleMahjongGameMove(hub.ctx, c1, room, 1, "draw", map[string]interface{}{"action": "draw", "seat": 1})
	if bs.ExtraState.LastDiscarded != nil || bs.ExtraState.ClaimWindow != nil {
		hub.roomMu.Unlock()
		t.Fatalf("expected draw to clear LastDiscarded and ClaimWindow")
	}
	handleMahjongGameMove(hub.ctx, c2, room, 2, "peng", map[string]interface{}{
		"action": "peng",
		"seat":   2,
		"tile":   map[string]interface{}{"id": "wan-5-0", "type": "wan", "value": 5, "text": "五万"},
	})
	hub.roomMu.Unlock()

	if len(room.Deal.MahjongSeatCards[1]) != 14 {
		t.Fatalf("expected seat 1 hand to stay at 14 after stale peng rejection, got %d", len(room.Deal.MahjongSeatCards[1]))
	}
}

func TestShisanshuiTwoDeckSpecialHandsAndTimer(t *testing.T) {
	// 1. three_quads has been removed: 5-of-a-kind + two 4-of-a-kind must NOT trigger special hands; must split into 3-5-5
	hQuads := []Card{
		makeTestCard("q1", 14, "♠"), makeTestCard("q2", 14, "♥"), makeTestCard("q3", 14, "♣"), makeTestCard("q4", 14, "♦"), makeTestCard("q5", 14, "♠"),
		makeTestCard("k1", 13, "♠"), makeTestCard("k2", 13, "♥"), makeTestCard("k3", 13, "♣"), makeTestCard("k4", 13, "♦"),
		makeTestCard("n1", 9, "♠"), makeTestCard("n2", 9, "♥"), makeTestCard("n3", 9, "♣"), makeTestCard("n4", 9, "♦"),
	}
	if sp := detectSSSSpecialHand(hQuads); sp != nil {
		t.Fatalf("expected nil after removing three_quads for 5+4+4 hand, got %+v", sp)
	}
	layQuads := autoArrangeThirteen(hQuads)
	if layQuads.SpecialHand != nil || len(layQuads.Head) != 3 || len(layQuads.Mid) != 5 || len(layQuads.Tail) != 5 || isFoulHand(layQuads.Head, layQuads.Mid, layQuads.Tail) {
		t.Fatalf("expected valid non-foul 3-5-5 layout for 5+4+4 hand, got %+v", layQuads)
	}

	// 2. 6-8 of same rank in 8-player mode must NOT trigger special hands; must split into 3-5-5
	hSeven := []Card{
		makeTestCard("a1", 10, "♠"), makeTestCard("a2", 10, "♥"), makeTestCard("a3", 10, "♣"), makeTestCard("a4", 10, "♦"),
		makeTestCard("a5", 10, "♠"), makeTestCard("a6", 10, "♥"), makeTestCard("a7", 10, "♣"),
		makeTestCard("b1", 6, "♠"), makeTestCard("b2", 6, "♥"),
		makeTestCard("c1", 4, "♠"), makeTestCard("c2", 4, "♥"),
		makeTestCard("d1", 2, "♠"), makeTestCard("d2", 2, "♥"),
	}
	if sp := detectSSSSpecialHand(hSeven); sp != nil {
		t.Fatalf("expected nil special hand for 7+2+2+2 hand (must split 3-5-5), got %+v", sp)
	}
	laySeven := autoArrangeThirteen(hSeven)
	if laySeven.SpecialHand != nil || len(laySeven.Head) != 3 || len(laySeven.Mid) != 5 || len(laySeven.Tail) != 5 || isFoulHand(laySeven.Head, laySeven.Mid, laySeven.Tail) {
		t.Fatalf("expected valid non-foul 3-5-5 layout for 7-of-a-kind hand, got %+v", laySeven)
	}

	hSix := []Card{
		makeTestCard("a1", 12, "♠"), makeTestCard("a2", 12, "♥"), makeTestCard("a3", 12, "♣"), makeTestCard("a4", 12, "♦"),
		makeTestCard("a5", 12, "♠"), makeTestCard("a6", 12, "♥"),
		makeTestCard("b1", 7, "♠"), makeTestCard("b2", 7, "♥"),
		makeTestCard("c1", 5, "♠"), makeTestCard("c2", 5, "♥"),
		makeTestCard("d1", 3, "♠"), makeTestCard("d2", 3, "♥"),
		makeTestCard("s1", 2, "♣"),
	}
	if sp := detectSSSSpecialHand(hSix); sp != nil {
		t.Fatalf("expected nil special hand for 6+2+2+2+1 hand (must split 3-5-5), got %+v", sp)
	}
	laySix := autoArrangeThirteen(hSix)
	if laySix.SpecialHand != nil || len(laySix.Head) != 3 || len(laySix.Mid) != 5 || len(laySix.Tail) != 5 || isFoulHand(laySix.Head, laySix.Mid, laySix.Tail) {
		t.Fatalf("expected valid non-foul 3-5-5 layout for 6-of-a-kind hand, got %+v", laySix)
	}

	hEight := []Card{
		makeTestCard("e1", 9, "♠"), makeTestCard("e2", 9, "♥"), makeTestCard("e3", 9, "♣"), makeTestCard("e4", 9, "♦"),
		makeTestCard("e5", 9, "♠"), makeTestCard("e6", 9, "♥"), makeTestCard("e7", 9, "♣"), makeTestCard("e8", 9, "♦"),
		makeTestCard("f1", 5, "♠"), makeTestCard("f2", 5, "♥"), makeTestCard("f3", 5, "♣"),
		makeTestCard("g1", 3, "♠"), makeTestCard("g2", 2, "♦"),
	}
	if sp := detectSSSSpecialHand(hEight); sp != nil {
		t.Fatalf("expected nil special hand for 8-of-a-kind hand (must split 3-5-5), got %+v", sp)
	}
	layEight := autoArrangeThirteen(hEight)
	if layEight.SpecialHand != nil || len(layEight.Head) != 3 || len(layEight.Mid) != 5 || len(layEight.Tail) != 5 || isFoulHand(layEight.Head, layEight.Mid, layEight.Tail) {
		t.Fatalf("expected valid non-foul 3-5-5 layout for 8-of-a-kind hand, got %+v", layEight)
	}
	prepEight := prepareSSSPlayer(0, "p0", ShisanshuiSubmission{
		Seat:  0,
		Tiers: &SSSTiers{Head: layEight.Head, Mid: layEight.Mid, Tail: layEight.Tail},
	})
	prepOther := prepareSSSPlayer(1, "p1", ShisanshuiSubmission{
		Seat: 1,
		Tiers: &SSSTiers{
			Head: []Card{makeTestCard("o1", 7, "♠"), makeTestCard("o2", 4, "♥"), makeTestCard("o3", 2, "♣")},
			Mid:  []Card{makeTestCard("o4", 11, "♠"), makeTestCard("o5", 11, "♦"), makeTestCard("o6", 8, "♥"), makeTestCard("o7", 6, "♣"), makeTestCard("o8", 3, "♦")},
			Tail: []Card{makeTestCard("o9", 14, "♠"), makeTestCard("o10", 14, "♥"), makeTestCard("o11", 13, "♣"), makeTestCard("o12", 13, "♦"), makeTestCard("o13", 10, "♠")},
		},
	})
	if prepEight.isSpecial || prepEight.isFoul {
		t.Fatalf("expected 8-of-a-kind 3-5-5 submission not to be special or foul")
	}
	netW, _, _, _ := compareTwoSSSPlayers(prepEight, prepOther)
	if netW <= 0 {
		t.Fatalf("expected 8-of-a-kind split into 3-5-5 tiers to score positively against normal hand, got %d", netW)
	}

	// 3. Valid distinct five_pairs_one_triplet (3+2+2+2+2+2) and six_and_half_pairs (2+2+2+2+2+2+1) still work
	hValidFiveOne := []Card{
		makeTestCard("a1", 10, "♠"), makeTestCard("a2", 10, "♥"), makeTestCard("a3", 10, "♣"),
		makeTestCard("b1", 8, "♠"), makeTestCard("b2", 8, "♥"),
		makeTestCard("c1", 6, "♠"), makeTestCard("c2", 6, "♥"),
		makeTestCard("d1", 4, "♠"), makeTestCard("d2", 4, "♥"),
		makeTestCard("e1", 3, "♠"), makeTestCard("e2", 3, "♥"),
		makeTestCard("f1", 2, "♠"), makeTestCard("f2", 2, "♥"),
	}
	if sp := detectSSSSpecialHand(hValidFiveOne); sp == nil || sp.Type != "five_pairs_one_triplet" {
		t.Fatalf("expected five_pairs_one_triplet for 3+2+2+2+2+2 hand, got %+v", sp)
	}
	hValidSixHalf := []Card{
		makeTestCard("a1", 12, "♠"), makeTestCard("a2", 12, "♥"),
		makeTestCard("b1", 9, "♠"), makeTestCard("b2", 9, "♥"),
		makeTestCard("c1", 7, "♠"), makeTestCard("c2", 7, "♥"),
		makeTestCard("d1", 5, "♠"), makeTestCard("d2", 5, "♥"),
		makeTestCard("e1", 4, "♠"), makeTestCard("e2", 4, "♥"),
		makeTestCard("f1", 3, "♠"), makeTestCard("f2", 3, "♥"),
		makeTestCard("s1", 2, "♣"),
	}
	if sp := detectSSSSpecialHand(hValidSixHalf); sp == nil || sp.Type != "six_and_half_pairs" {
		t.Fatalf("expected six_and_half_pairs for 2+2+2+2+2+2+1 hand, got %+v", sp)
	}

	// 4. Partial submission must not reset LastTurnTs
	withTempWorkspace(t)
	sm := newStorageManager()
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	hand0 := createTest13Cards(0)
	bs := createDefaultBoardState("ROOM-SSS-1", "shisanshui")
	bs.Phase = "playing"
	initialTurnTs := int64(1000000)
	room := &RoomState{
		ID:         "ROOM-SSS-1",
		GameType:   "shisanshui",
		MaxPlayers: 4,
		Status:     "playing",
		LastTurnTs: initialTurnTs,
		BoardState: bs,
		Deal:       &RoomDeal{SeatCards: map[int][]Card{0: hand0, 1: createTest13Cards(13), 2: createTest13Cards(26), 3: createTest13Cards(39)}},
	}
	hub.roomMu.Lock()
	handleShisanshuiGameMove(hub.ctx, nil, room, 0, map[string]interface{}{
		"rawTiers": map[string]interface{}{
			"front": hand0[:3],
			"mid":   hand0[3:8],
			"back":  hand0[8:13],
		},
	})
	hub.roomMu.Unlock()
	if room.LastTurnTs != initialTurnTs {
		t.Fatalf("expected partial shisanshui submission not to reset LastTurnTs, got %d vs %d", room.LastTurnTs, initialTurnTs)
	}
}

func TestWsSessionAuthAndRoomSanitization(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles["u-auth-1"] = &UserProfile{
			ID:           "u-auth-1",
			Name:         "认证玩家",
			Phone:        "13800138111",
			Password:     hashPasswordGo("123456"),
			SessionToken: "tok-secret-xyz",
			Coins:        5000,
			Rating:       1800,
		}
		db.AuthorizedPhones = []string{"13800138111"}
		return true
	})
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	// 1. check-session with empty sessionToken for passworded user must fail
	csReq := httptest.NewRequest(http.MethodPost, "/api/auth/check-session", strings.NewReader(`{"userId":"u-auth-1","sessionToken":""}`))
	csReq.Header.Set("Content-Type", "application/json")
	csRec := httptest.NewRecorder()
	handler.ServeHTTP(csRec, csReq)
	var csResp map[string]interface{}
	if err := json.Unmarshal(csRec.Body.Bytes(), &csResp); err != nil {
		t.Fatalf("decode check-session: %v", err)
	}
	if valid, _ := csResp["valid"].(bool); valid {
		t.Fatalf("expected empty sessionToken to fail check-session, got %v", csResp)
	}

	// 2. scene_join without valid sessionToken targeting registered user must be rejected
	c := &WSConn{id: "sock-impersonate", sendCh: make(chan wsFrame, 16)}
	hub.handleSceneJoin(c, map[string]interface{}{
		"gameType":  "yansan",
		"sceneMode": "yansan-5-10",
		"player": map[string]interface{}{
			"id":   "u-auth-1",
			"name": "认证玩家",
		},
	})
	select {
	case f := <-c.sendCh:
		var msg map[string]interface{}
		_ = json.Unmarshal(f.data, &msg)
		if msg["type"] != "scene_join_rejected" || msg["reason"] != "invalid_session" {
			t.Fatalf("expected scene_join_rejected invalid_session, got %v", msg)
		}
	default:
		t.Fatalf("expected rejection frame on unauthenticated scene_join")
	}

	// 3. buildSanitizedRoomsListLocked must mask ShisanshuiSubmissions tiers
	bs := createDefaultBoardState("ROOM-MASK-1", "shisanshui")
	bs.Phase = "playing"
	bs.ShisanshuiSubmissions["0"] = ShisanshuiSubmission{
		Seat: 0,
		Tiers: &SSSTiers{
			Head: createTest13Cards(0)[:3],
			Mid:  createTest13Cards(0)[3:8],
			Tail: createTest13Cards(0)[8:13],
		},
	}
	hub.roomMu.Lock()
	hub.rooms["ROOM-MASK-1"] = &RoomState{ID: "ROOM-MASK-1", GameType: "shisanshui", Status: "playing", BoardState: bs}
	safeRooms := hub.buildSanitizedRoomsListLocked()
	hub.roomMu.Unlock()

	var maskRoom map[string]interface{}
	for _, sr := range safeRooms {
		if sr["id"] == "ROOM-MASK-1" {
			maskRoom = sr
			break
		}
	}
	if maskRoom == nil {
		t.Fatalf("expected ROOM-MASK-1 in sanitized list, got %d rooms", len(safeRooms))
	}
	sanBS, ok := maskRoom["boardState"].(*AuthoritativeBoardState)
	if !ok || sanBS == nil || !sanBS.ShisanshuiSubmissions["0"].Hidden || sanBS.ShisanshuiSubmissions["0"].Tiers != nil {
		t.Fatalf("expected ShisanshuiSubmissions[0] to be masked in lobby list, got %+v", maskRoom["boardState"])
	}
}

func TestRoomCapacityAndMidGameJoinProtection(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles["p-1"] = &UserProfile{ID: "p-1", Name: "P1", Coins: 5000, SessionToken: "tok-1"}
		db.Profiles["p-2"] = &UserProfile{ID: "p-2", Name: "P2", Coins: 5000, SessionToken: "tok-2"}
		db.Profiles["p-3"] = &UserProfile{ID: "p-3", Name: "P3", Coins: 5000, SessionToken: "tok-3"}
		db.Profiles["p-4"] = &UserProfile{ID: "p-4", Name: "P4", Coins: 5000, SessionToken: "tok-4"}
		db.Profiles["p-5"] = &UserProfile{ID: "p-5", Name: "P5", Coins: 5000, SessionToken: "tok-5"}
		db.Profiles["p-9"] = &UserProfile{ID: "p-9", Name: "P9", Coins: 5000, SessionToken: "tok-9"}
		return true
	})

	rMahjong := &SceneWaitingRoom{
		ID:         "MJ-1",
		GameType:   "mahjong",
		SceneMode:  "standard-6",
		MaxPlayers: 4,
		Status:     "playing",
		Players: []ScenePlayer{
			{ID: "p-1", Name: "P1", Seat: 0},
			{ID: "p-2", Name: "P2", Seat: 1},
			{ID: "p-3", Name: "P3", Seat: 2},
			{ID: "p-4", Name: "P4", Seat: 3},
		},
	}
	hub.roomMu.Lock()
	hub.sceneRooms["MJ-1"] = rMahjong
	hub.roomMu.Unlock()
	stats := hub.getSceneWaitingStats()

	stMJ := stats["standard-6"]
	if stMJ == nil || stMJ.IsInGame || !stMJ.IsJoinable || stMJ.WaitingCount != 0 || stMJ.TotalInScene != 0 || stMJ.PlayingCount != 4 {
		t.Fatalf("expected full playing standard-6 room to be hidden from waiting queue (0/4 joinable), got %+v", stMJ)
	}

	r8 := &SceneWaitingRoom{
		ID:         "SSS-8",
		GameType:   "shisanshui",
		SceneMode:  "eight-realtime",
		MaxPlayers: 8,
		Status:     "playing",
		Players: []ScenePlayer{
			{ID: "p-1", Name: "P1", Seat: 0},
			{ID: "p-2", Name: "P2", Seat: 1},
			{ID: "p-3", Name: "P3", Seat: 2},
			{ID: "p-4", Name: "P4", Seat: 3},
			{ID: "p-5", Name: "P5", Seat: 4},
			{ID: "p-9", Name: "P9", Seat: 5},
		},
	}
	hub.roomMu.Lock()
	hub.sceneRooms["SSS-8"] = r8
	hub.roomMu.Unlock()
	stats8 := hub.getSceneWaitingStats()

	st8 := stats8["eight-realtime"]
	if st8 == nil || !st8.IsJoinable || st8.WaitingCount != 6 {
		t.Fatalf("expected eight-realtime with 6/8 players to be joinable, got %+v", st8)
	}
}

func TestYansanUnbeatableTier1AndMaxOppCards(t *testing.T) {
	str3D := []Card{
		makeTestCard("3-♦", 3, "♦"),
		makeTestCard("4-♣", 4, "♣"),
		makeTestCard("5-♥", 5, "♥"),
		makeTestCard("6-♠", 6, "♠"),
		makeTestCard("7-♦", 7, "♦"),
	}
	combo3D := recognizeYansanCombo(str3D)
	if combo3D == nil || combo3D.Rank != 3 || combo3D.ComboTier != 1 {
		t.Fatalf("expected 3-4-5-6-7 straight with Rank=3, got %+v", combo3D)
	}
	// When maxOppCards is 4, a 5-card straight cannot be beaten
	if !isYansanUnbeatableCombo(combo3D, nil, nil, 4) {
		t.Fatalf("expected 5-card combo to be unbeatable when maxOppCards=4")
	}
	// When maxOppCards >= 5 and stronger 3-suit straight still exists unseen, must be false
	if isYansanUnbeatableCombo(combo3D, nil, nil, 5) {
		t.Fatalf("expected 3♦ straight not to be unbeatable while ♠3-4-5-6-7 is unseen and maxOppCards=5")
	}
}

func TestYansanHoldingHigherTripletDoesNotLeakContinuousPlay(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	mk := func(id string, rank int, suit string) Card {
		c := makeTestCard(id, rank, suit)
		switch suit {
		case "♠":
			c.SuitVal = 4
		case "♥":
			c.SuitVal = 3
		case "♣":
			c.SuitVal = 2
		default:
			c.SuitVal = 1
		}
		c.Label = getYansanRankLabel(rank)
		return c
	}

	c := &WSConn{id: "sock-ys-leak", sendCh: make(chan wsFrame, 16)}
	triple2 := []Card{mk("2-♠", 15, "♠"), mk("2-♥", 15, "♥"), mk("2-♣", 15, "♣")}
	triple3 := []Card{mk("3-♠", 3, "♠"), mk("3-♥", 3, "♥"), mk("3-♣", 3, "♣")}
	seat0Hand := append(append([]Card{}, triple2...), triple3...)
	seat0Hand = append(seat0Hand, mk("6-♦", 6, "♦"))

	combo2 := recognizeYansanCombo(triple2)
	if combo2 == nil {
		t.Fatalf("expected triple2 to be recognized as valid triplet")
	}
	rawCombo, _ := json.Marshal(combo2)

	assertNoReject := func(label string) {
		t.Helper()
		for {
			select {
			case f := <-c.sendCh:
				if strings.Contains(string(f.data), "yansan_move_rejected") {
					t.Fatalf("%s: unexpected yansan_move_rejected: %s", label, string(f.data))
				}
			default:
				return
			}
		}
	}

	bs := createDefaultBoardState("ROOM-YS-LEAK", "yansan")
	bs.Phase = "playing"
	bs.TurnSeat = 0
	bs.HandsCount = []int{len(seat0Hand), 7, 7, 7}
	bs.ExtraState.PlayedCardsHistory = []Card{mk("4-♦", 4, "♦")}
	bs.ExtraState.PlayHistory = []YansanPlayRecord{{Seat: 1, ActionSeq: 1}}

	room := &RoomState{
		ID:         "ROOM-YS-LEAK",
		GameType:   "yansan",
		Status:     "playing",
		TurnSeat:   0,
		BoardState: bs,
		Deal: &RoomDeal{
			StarterSeat: 0,
			SeatCards: map[int][]Card{
				0: seat0Hand,
				1: createTest13Cards(13)[:7],
				2: createTest13Cards(26)[:7],
				3: createTest13Cards(39)[:7],
			},
		},
	}

	hub.roomMu.Lock()
	handleYansanGameMove(hub.ctx, c, room, 0, "play", rawCombo, map[string]interface{}{"action": "play", "seat": 0})
	hub.roomMu.Unlock()
	assertNoReject("room1")

	if len(room.Deal.SeatCards[0]) != 4 || bs.HandsCount[0] != 4 {
		t.Fatalf("expected seat 0 hand to drop from 7 to 4 after playing 222, got hand=%d count=%d", len(room.Deal.SeatCards[0]), bs.HandsCount[0])
	}
	if bs.TurnSeat == 0 {
		t.Fatalf("expected playing 222 while holding 333 (and no 3s played yet) NOT to grant continuous play, got TurnSeat=%d", bs.TurnSeat)
	}
	if bs.TurnSeat != 3 {
		t.Fatalf("expected TurnSeat to advance counter-clockwise to 3, got %d", bs.TurnSeat)
	}
	if getYansanComboFromRaw(bs.LastCombo) == nil {
		t.Fatalf("expected LastCombo to stay on table after non-public-unbeatable 222, got %s", string(bs.LastCombo))
	}

	// Now simulate that 3-♦ and 3-♣ are already publicly played, so at most two 3s remain unseen:
	// playing 222 (from a hand that still holds 3-♠, 3-♥) IS publicly unbeatable and MUST grant continuous play.
	bs2 := createDefaultBoardState("ROOM-YS-PUB", "yansan")
	bs2.Phase = "playing"
	bs2.TurnSeat = 0
	bs2.HandsCount = []int{6, 7, 7, 7}
	bs2.ExtraState.PlayedCardsHistory = []Card{mk("4-♦", 4, "♦"), mk("3-♦", 3, "♦"), mk("3-♣", 3, "♣")}
	bs2.ExtraState.PlayHistory = []YansanPlayRecord{{Seat: 1, ActionSeq: 1}}

	room2 := &RoomState{
		ID:         "ROOM-YS-PUB",
		GameType:   "yansan",
		Status:     "playing",
		TurnSeat:   0,
		BoardState: bs2,
		Deal: &RoomDeal{
			StarterSeat: 0,
			SeatCards: map[int][]Card{
				0: append(append([]Card{}, triple2...), mk("3-♠", 3, "♠"), mk("3-♥", 3, "♥"), mk("7-♦", 7, "♦")),
				1: createTest13Cards(13)[:7],
				2: createTest13Cards(26)[:7],
				3: createTest13Cards(39)[:7],
			},
		},
	}

	hub.roomMu.Lock()
	handleYansanGameMove(hub.ctx, c, room2, 0, "play", rawCombo, map[string]interface{}{"action": "play", "seat": 0})
	hub.roomMu.Unlock()
	assertNoReject("room2")

	if len(room2.Deal.SeatCards[0]) != 3 || bs2.HandsCount[0] != 3 {
		t.Fatalf("expected seat 0 hand to drop from 6 to 3 after playing 222, got hand=%d count=%d", len(room2.Deal.SeatCards[0]), bs2.HandsCount[0])
	}
	if bs2.TurnSeat != 0 {
		t.Fatalf("expected 222 to be publicly unbeatable after two 3s were played (TurnSeat=0), got TurnSeat=%d", bs2.TurnSeat)
	}
	if getYansanComboFromRaw(bs2.LastCombo) != nil {
		t.Fatalf("expected LastCombo to be cleared on publicly unbeatable 222, got %s", string(bs2.LastCombo))
	}
}

func TestShisanshuiArrangedThreeFlushesAndStraights(t *testing.T) {
	cards := []Card{
		makeTestCard("sA", 14, "♠"), makeTestCard("sK", 13, "♠"), makeTestCard("sQ", 12, "♠"),
		makeTestCard("s10", 10, "♠"), makeTestCard("s9", 9, "♠"), makeTestCard("s7", 7, "♠"),
		makeTestCard("s5", 5, "♠"), makeTestCard("s2", 2, "♠"),
		makeTestCard("hJ", 11, "♥"), makeTestCard("h9", 9, "♥"), makeTestCard("h6", 6, "♥"),
		makeTestCard("h4", 4, "♥"), makeTestCard("h3", 3, "♥"),
	}
	for i := range cards {
		if cards[i].Suit == "♠" {
			cards[i].SuitVal = 4
		} else {
			cards[i].SuitVal = 3
		}
	}
	// 三同花不可在原始 13 张直接自动识别免摆
	if sp := detectSSSSpecialHand(cards); sp != nil {
		t.Fatalf("expected nil auto special for unarranged three_flushes, got %+v", sp)
	}
	// 手动摆出 3/5/5 同花后才会识别三同花 (+6)
	head := cards[5:8]
	mid := cards[8:13]
	tail := cards[0:5]
	spArr := detectSSSArrangedSpecialHand(head, mid, tail)
	if spArr == nil || spArr.Type != "three_flushes" || spArr.BonusWater != 6 {
		t.Fatalf("expected arranged three_flushes (+6), got %+v", spArr)
	}
}

func TestShisanshuiUpdatedSpecialHands(t *testing.T) {
	suitValOf := func(s string) int {
		switch s {
		case "♠":
			return 4
		case "♥":
			return 3
		case "♣":
			return 2
		default:
			return 1
		}
	}
	mk := func(id string, rank int, suit string) Card {
		c := makeTestCard(id, rank, suit)
		c.SuitVal = suitValOf(suit)
		c.IsRed = suit == "♥" || suit == "♦"
		return c
	}

	// 1. 保留：一条清龙 (52)、一条龙 (26)；移除：十二皇族、三同花顺、三铁支
	var supremeDragon []Card
	var mixedDragon []Card
	for r := 2; r <= 14; r++ {
		supremeDragon = append(supremeDragon, mk("sd"+itoa(r), r, "♠"))
		sym := "♠"
		if r%2 == 1 {
			sym = "♥"
		}
		mixedDragon = append(mixedDragon, mk("md"+itoa(r), r, sym))
	}
	if sp := detectSSSSpecialHand(supremeDragon); sp == nil || sp.Type != "supreme_dragon" || sp.Name != "一条清龙" || sp.BonusWater != 52 {
		t.Fatalf("expected 一条清龙 52 water, got %+v", sp)
	}
	if sp := detectSSSSpecialHand(mixedDragon); sp == nil || sp.Type != "dragon" || sp.Name != "一条龙" || sp.BonusWater != 26 {
		t.Fatalf("expected 一条龙 26 water, got %+v", sp)
	}

	twelveRoyals := []Card{
		mk("r1", 11, "♠"), mk("r2", 12, "♠"), mk("r3", 13, "♠"), mk("r4", 14, "♠"),
		mk("r5", 11, "♥"), mk("r6", 12, "♥"), mk("r7", 13, "♥"), mk("r8", 14, "♥"),
		mk("r9", 11, "♣"), mk("r10", 12, "♣"), mk("r11", 13, "♣"), mk("r12", 14, "♣"),
		mk("r13", 2, "♦"),
	}
	if sp := detectSSSSpecialHand(twelveRoyals); sp != nil {
		t.Fatalf("expected nil after removing 十二皇族, got %+v", sp)
	}

	threeQuads := []Card{
		mk("q1a", 14, "♠"), mk("q1b", 14, "♥"), mk("q1c", 14, "♣"), mk("q1d", 14, "♦"),
		mk("q2a", 10, "♠"), mk("q2b", 10, "♥"), mk("q2c", 10, "♣"), mk("q2d", 10, "♦"),
		mk("q3a", 6, "♠"), mk("q3b", 6, "♥"), mk("q3c", 6, "♣"), mk("q3d", 6, "♦"),
		mk("s1", 3, "♠"),
	}
	if sp := detectSSSSpecialHand(threeQuads); sp != nil {
		t.Fatalf("expected nil after removing 三铁支, got %+v", sp)
	}

	// 2. 六对半带四条与五对三条统一 6 分，不点击免摆走常规比牌可拿到铁支奖励水数
	hSixPairs1Quad := []Card{
		mk("q1", 14, "♠"), mk("q2", 14, "♥"), mk("q3", 14, "♣"), mk("q4", 14, "♦"),
		mk("p1a", 12, "♠"), mk("p1b", 12, "♥"),
		mk("p2a", 10, "♣"), mk("p2b", 10, "♦"),
		mk("p3a", 8, "♠"), mk("p3b", 8, "♥"),
		mk("p4a", 5, "♣"), mk("p4b", 5, "♦"),
		mk("s1", 3, "♠"),
	}
	sp5, lay5 := detectSSSSpecialHandWithLayout(hSixPairs1Quad)
	if sp5 == nil || sp5.Type != "six_and_half_pairs" || sp5.BonusWater != 6 || lay5 == nil || isFoulHand(lay5.Head, lay5.Mid, lay5.Tail) {
		t.Fatalf("expected six_and_half_pairs 6 water with non-foul layout, got sp=%+v lay=%+v", sp5, lay5)
	}

	// 放弃免摆（IsSpecial: false）时按正常牌型比牌计分（尾道四条 +4 水，打枪 ×2 等正常生效）
	prepQuadOptOut := prepareSSSPlayer(0, "p0", ShisanshuiSubmission{
		Seat:      0,
		IsSpecial: false,
		Tiers:     &SSSTiers{Head: lay5.Head, Mid: lay5.Mid, Tail: lay5.Tail},
	})
	prepWeak := prepareSSSPlayer(1, "p1", ShisanshuiSubmission{
		Seat:      1,
		IsSpecial: false,
		Tiers: &SSSTiers{
			Head: []Card{mk("w1", 7, "♠"), mk("w2", 4, "♥"), mk("w3", 2, "♣")},
			Mid:  []Card{mk("w4", 11, "♠"), mk("w5", 9, "♦"), mk("w6", 7, "♥"), mk("w7", 5, "♣"), mk("w8", 3, "♦")},
			Tail: []Card{mk("w9", 13, "♠"), mk("w10", 13, "♥"), mk("w11", 6, "♣"), mk("w12", 4, "♦"), mk("w13", 2, "♠")},
		},
	})
	if prepQuadOptOut.isSpecial || prepQuadOptOut.specialHand != nil {
		t.Fatalf("expected opt-out IsSpecial:false not to set specialHand")
	}
	netNormal, _, _, _ := compareTwoSSSPlayers(prepQuadOptOut, prepWeak)
	if netNormal == 6 || netNormal < 8 {
		t.Fatalf("expected normal comparison for quad opt-out (>6, including quad bonus), got %d", netNormal)
	}

	// 3. 五对三条（含带四条）统一 6 分
	hFiveOne1Quad := []Card{
		mk("q1", 11, "♠"), mk("q2", 11, "♥"), mk("q3", 11, "♣"), mk("q4", 11, "♦"),
		mk("t1", 9, "♠"), mk("t2", 9, "♥"), mk("t3", 9, "♣"),
		mk("p1a", 7, "♠"), mk("p1b", 7, "♦"),
		mk("p2a", 5, "♥"), mk("p2b", 5, "♣"),
		mk("p3a", 3, "♠"), mk("p3b", 3, "♦"),
	}
	sp7, lay7 := detectSSSSpecialHandWithLayout(hFiveOne1Quad)
	if sp7 == nil || sp7.Type != "five_pairs_one_triplet" || sp7.BonusWater != 6 || lay7 == nil || isFoulHand(lay7.Head, lay7.Mid, lay7.Tail) {
		t.Fatalf("expected five_pairs_one_triplet 6 water, got sp=%+v lay=%+v", sp7, lay7)
	}

	// 4. 三顺子/三同花带同花顺：未摆出时不触发免摆；摆出后点免摆为 6 分；点开牌比水按正常同花顺加分
	sfHead := []Card{mk("h1", 2, "♠"), mk("h2", 3, "♠"), mk("h3", 4, "♠")}
	sfMid := []Card{mk("m1", 2, "♥"), mk("m2", 3, "♥"), mk("m3", 4, "♥"), mk("m4", 5, "♥"), mk("m5", 6, "♥")}
	sfTail := []Card{mk("t1", 10, "♣"), mk("t2", 11, "♣"), mk("t3", 12, "♣"), mk("t4", 13, "♣"), mk("t5", 14, "♣")}
	allSF := append(append(append([]Card{}, sfHead...), sfMid...), sfTail...)
	if spAuto := detectSSSSpecialHand(allSF); spAuto != nil {
		t.Fatalf("expected nil auto special before arranging three_flushes/three_straights, got %+v", spAuto)
	}
	if spArr := detectSSSSpecialHandForLayout(sfHead, sfMid, sfTail); spArr == nil || spArr.BonusWater != 6 {
		t.Fatalf("expected arranged special (+6) after placing 3/5/5 tiers, got %+v", spArr)
	}
	prepSFArrSpecial := prepareSSSPlayer(0, "p0", ShisanshuiSubmission{
		Seat:      0,
		IsSpecial: true,
		Tiers:     &SSSTiers{Head: sfHead, Mid: sfMid, Tail: sfTail},
	})
	wSpecial, _, _, _ := compareTwoSSSPlayers(prepSFArrSpecial, prepWeak)
	if wSpecial != 6 {
		t.Fatalf("expected +6 water when claiming arranged special, got %d", wSpecial)
	}
	prepSFArrNormal := prepareSSSPlayer(0, "p0", ShisanshuiSubmission{
		Seat:      0,
		IsSpecial: false,
		Tiers:     &SSSTiers{Head: sfHead, Mid: sfMid, Tail: sfTail},
	})
	wNormal, _, _, _ := compareTwoSSSPlayers(prepSFArrNormal, prepWeak)
	if wNormal <= 6 {
		t.Fatalf("expected normal tier scoring (>6) when forfeiting 免摆 on hand with straight flushes, got %d", wNormal)
	}
}

func TestMahjongMaTilesOverrideBackfill(t *testing.T) {
	stdWin := []MahjongTile{
		{ID: "wan-1-a", Type: "wan", Value: 1, Text: "一万"},
		{ID: "wan-2-a", Type: "wan", Value: 2, Text: "二万"},
		{ID: "wan-3-a", Type: "wan", Value: 3, Text: "三万"},
		{ID: "tiao-4-a", Type: "tiao", Value: 4, Text: "四条"},
		{ID: "tiao-5-a", Type: "tiao", Value: 5, Text: "五条"},
		{ID: "tiao-6-a", Type: "tiao", Value: 6, Text: "六条"},
		{ID: "tong-7-a", Type: "tong", Value: 7, Text: "七筒"},
		{ID: "tong-8-a", Type: "tong", Value: 8, Text: "八筒"},
		{ID: "tong-9-a", Type: "tong", Value: 9, Text: "九筒"},
		{ID: "wan-5-a", Type: "wan", Value: 5, Text: "五万"},
		{ID: "wan-5-b", Type: "wan", Value: 5, Text: "五万"},
		{ID: "wan-5-c", Type: "wan", Value: 5, Text: "五万"},
		{ID: "tong-2-a", Type: "tong", Value: 2, Text: "二筒"},
		{ID: "tong-2-b", Type: "tong", Value: 2, Text: "二筒"},
	}
	shortOverride := make([]MahjongTile, 6)
	for i := 0; i < 6; i++ {
		shortOverride[i] = MahjongTile{ID: fmt.Sprintf("ov-%d", i), Type: "tiao", Value: 1, Text: "一条"}
	}
	wall := []MahjongTile{
		{ID: "ov-0", Type: "tiao", Value: 1, Text: "一条"},
		{ID: "bw-1", Type: "wan", Value: 5, Text: "五万"},
		{ID: "bw-2", Type: "wan", Value: 2, Text: "二万"},
	}
	stl := computeMahjongSettlement(0, stdWin, nil, wall, "hongzhong-6", [4]int{}, nil, shortOverride)
	if stl.MaCount != 8 || len(stl.MaTiles) != 8 {
		t.Fatalf("expected 8 backfilled Ma tiles, got MaCount=%d len=%d", stl.MaCount, len(stl.MaTiles))
	}
	if stl.HitMaCount != 7 {
		t.Fatalf("expected HitMaCount=7, got %d", stl.HitMaCount)
	}
}

func TestWaitingRoom20MinAutoDissolveAndDisconnectCleanup(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	now := nowMs()

	// 1. Disconnected player in custom waiting room frees seat immediately on unregisterClient
	cCreator := &WSConn{id: "sock-custom-creator", sendCh: make(chan wsFrame, 32)}
	cJoiner := &WSConn{id: "sock-custom-joiner", sendCh: make(chan wsFrame, 32)}
	hub.clientsMu.Lock()
	hub.clients[cCreator.id] = cCreator
	hub.clients[cJoiner.id] = cJoiner
	hub.presence[cCreator.id] = &ClientPresenceInfo{SocketID: cCreator.id, GameType: "lobby", LastSeen: now}
	hub.presence[cJoiner.id] = &ClientPresenceInfo{SocketID: cJoiner.id, GameType: "lobby", LastSeen: now}
	hub.clientsMu.Unlock()

	hub.handleRoomCreate(cCreator, map[string]interface{}{
		"gameType":   "yansan",
		"playerId":   "u-custom-1",
		"playerName": "房主甲",
		"title":      "二十测试房",
	})

	hub.roomMu.Lock()
	createdRoomID := cCreator.sceneRoomID
	createdRoom := hub.rooms[createdRoomID]
	hub.roomMu.Unlock()
	if createdRoomID == "" || createdRoom == nil {
		t.Fatalf("expected custom room created and bound to client.sceneRoomID")
	}

	hub.handleRoomJoin(cJoiner, map[string]interface{}{
		"roomId":     createdRoomID,
		"playerId":   "u-custom-2",
		"playerName": "牌友乙",
	})
	if cJoiner.sceneRoomID != createdRoomID {
		t.Fatalf("expected joiner client.sceneRoomID=%s, got %s", createdRoomID, cJoiner.sceneRoomID)
	}

	// Joiner disconnects while waiting -> seat must be freed cleanly
	hub.unregisterClient(cJoiner)
	hub.roomMu.Lock()
	remPlayers := len(hub.rooms[createdRoomID].Players)
	hub.roomMu.Unlock()
	if remPlayers != 1 {
		t.Fatalf("expected custom waiting room to drop disconnected joiner and retain 1 player, got %d", remPlayers)
	}

	// 2. Custom room exceeding 20 minutes without starting auto-dissolves and notifies creator
	hub.roomMu.Lock()
	hub.rooms[createdRoomID].WaitingSince = now - waitingRoomTimeoutMs - 1000
	hub.roomMu.Unlock()
	hub.tickRooms()

	hub.roomMu.Lock()
	stillExists := hub.rooms[createdRoomID] != nil
	hub.roomMu.Unlock()
	if stillExists {
		t.Fatalf("expected custom waiting room %s to auto-dissolve after 20 minutes", createdRoomID)
	}
	if cCreator.sceneRoomID != "" {
		t.Fatalf("expected creator sceneRoomID cleared after room dissolution, got %q", cCreator.sceneRoomID)
	}
	foundDissolved := false
	for {
		select {
		case f := <-cCreator.sendCh:
			var m map[string]interface{}
			if json.Unmarshal(f.data, &m) == nil && m["type"] == "room_dissolved" && m["reason"] == "waiting_timeout" {
				foundDissolved = true
			}
		default:
			goto doneDrainCreator
		}
	}
doneDrainCreator:
	if !foundDissolved {
		t.Fatalf("expected room_dissolved waiting_timeout message sent to connected creator")
	}

	// 3. Dead-socket ghost occupant in scene waiting room is pruned on tickRooms
	cAlive := &WSConn{id: "sock-scene-alive", sendCh: make(chan wsFrame, 32)}
	hub.clientsMu.Lock()
	hub.clients[cAlive.id] = cAlive
	hub.presence[cAlive.id] = &ClientPresenceInfo{SocketID: cAlive.id, GameType: "mahjong", SceneMode: "standard-6", LastSeen: now}
	hub.clientsMu.Unlock()

	sceneRoomID := "SCENE-mahjong-ghost"
	hub.roomMu.Lock()
	cAlive.sceneRoomID = sceneRoomID
	cAlive.scenePlayerID = "u-alive"
	hub.sceneRooms[sceneRoomID] = &SceneWaitingRoom{
		ID:           sceneRoomID,
		GameType:     "mahjong",
		SceneMode:    "standard-6",
		MaxPlayers:   4,
		Status:       "waiting",
		CreatedAt:    now - 60000,
		WaitingSince: now - 60000,
		Players: []ScenePlayer{
			{ID: "u-alive", Name: "在线玩家", Seat: 0, SocketID: cAlive.id},
			{ID: "u-ghost", Name: "掉线占座", Seat: 1, SocketID: "sock-dead-missing"},
		},
	}
	hub.roomMu.Unlock()

	hub.tickRooms()

	hub.roomMu.Lock()
	srAfterPrune := hub.sceneRooms[sceneRoomID]
	hub.roomMu.Unlock()
	if srAfterPrune == nil || len(srAfterPrune.Players) != 1 || srAfterPrune.Players[0].ID != "u-alive" {
		t.Fatalf("expected dead-socket ghost occupant to be pruned, got %+v", srAfterPrune)
	}

	// 4. Scene waiting room exceeding 20 minutes dissolves and resets presence to lobby
	hub.roomMu.Lock()
	hub.sceneRooms[sceneRoomID].WaitingSince = now - waitingRoomTimeoutMs - 5000
	hub.roomMu.Unlock()
	hub.tickRooms()

	hub.roomMu.Lock()
	srGone := hub.sceneRooms[sceneRoomID] == nil
	rm202Preserved := hub.rooms["RM-202"] != nil
	hub.roomMu.Unlock()
	if !srGone {
		t.Fatalf("expected scene waiting room %s to auto-dissolve after 20 minutes", sceneRoomID)
	}
	if !rm202Preserved {
		t.Fatalf("expected showcase room RM-202 to remain preserved")
	}
}

func TestStaticServingSecurityAndCache(t *testing.T) {
	tmp := withTempWorkspace(t)
	if err := os.MkdirAll(filepath.Join(tmp, "dist", "assets"), 0755); err != nil {
		t.Fatalf("mkdir dist: %v", err)
	}
	if err := os.WriteFile(filepath.Join(tmp, "dist", "index.html"), []byte(`<!doctype html><html><body><div id="app"></div><script src="/assets/index-Test123.js"></script></body></html>`), 0644); err != nil {
		t.Fatalf("write index.html: %v", err)
	}
	if err := os.WriteFile(filepath.Join(tmp, "dist", ".frontend-hash"), []byte("deadbeef1234"), 0644); err != nil {
		t.Fatalf("write .frontend-hash: %v", err)
	}
	if err := os.WriteFile(filepath.Join(tmp, "dist", "manifest.json"), []byte(`{"name":"test"}`), 0644); err != nil {
		t.Fatalf("write manifest.json: %v", err)
	}
	if err := os.WriteFile(filepath.Join(tmp, "dist", "app-config.json"), []byte(`{"serverUrl":"https://example.com"}`), 0644); err != nil {
		t.Fatalf("write app-config.json: %v", err)
	}

	sm := newStorageManager()
	t.Cleanup(func() { _ = sm.FlushSync() })
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	// 1. Dotfiles inside dist/ must be blocked with 404
	dotReq := httptest.NewRequest(http.MethodGet, "/.frontend-hash", nil)
	dotRec := httptest.NewRecorder()
	handler.ServeHTTP(dotRec, dotReq)
	if dotRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 on /.frontend-hash, got %d", dotRec.Code)
	}

	// 2. manifest.json and app-config.json must serve 200 no-store even with If-Modified-Since
	for _, path := range []string{"/manifest.json", "/app-config.json"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("If-Modified-Since", "Wed, 21 Oct 2015 07:28:00 GMT")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 on %s even with If-Modified-Since, got %d", path, rec.Code)
		}
		if cc := rec.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
			t.Fatalf("expected no-store Cache-Control on %s, got %q", path, cc)
		}
		if cf := rec.Header().Get("Cloudflare-CDN-Cache-Control"); cf != "no-store" {
			t.Fatalf("expected Cloudflare-CDN-Cache-Control=no-store on %s, got %q", path, cf)
		}
	}

	// 3. /api/health reports activeBundle and frontendHash
	hReq := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	hRec := httptest.NewRecorder()
	handler.ServeHTTP(hRec, hReq)
	var health map[string]interface{}
	if err := json.Unmarshal(hRec.Body.Bytes(), &health); err != nil {
		t.Fatalf("decode health: %v", err)
	}
	if health["activeBundle"] != "index-Test123.js" {
		t.Fatalf("expected activeBundle=index-Test123.js, got %v", health["activeBundle"])
	}
	if health["frontendHash"] != "deadbeef1234" {
		t.Fatalf("expected frontendHash=deadbeef1234, got %v", health["frontendHash"])
	}

	// 4. /app-config.json dynamically reflects this instance's .env URL instead of a static hardcoded domain
	if err := os.WriteFile(filepath.Join(tmp, ".env"), []byte("URL=\"https://device2.example.com\"\n"), 0600); err != nil {
		t.Fatalf("write .env: %v", err)
	}
	t.Setenv("URL", "")
	t.Setenv("APP_URL", "")
	t.Setenv("SERVER_URL", "")
	t.Setenv("WEBHOOK_URL", "")
	cfgReq := httptest.NewRequest(http.MethodGet, "/app-config.json", nil)
	cfgRec := httptest.NewRecorder()
	handler.ServeHTTP(cfgRec, cfgReq)
	var cfgBody map[string]interface{}
	if err := json.Unmarshal(cfgRec.Body.Bytes(), &cfgBody); err != nil {
		t.Fatalf("decode /app-config.json: %v", err)
	}
	if cfgBody["serverUrl"] != "https://device2.example.com" {
		t.Fatalf("expected dynamic .env serverUrl https://device2.example.com, got %v", cfgBody["serverUrl"])
	}
}

func TestMahjongMultiplayerLifecycleAndLianzhuang(t *testing.T) {
	withTempWorkspace(t)
	sm := newStorageManager()
	t.Cleanup(func() { _ = sm.FlushSync() })
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	// 1. Seed 4 human user profiles and connect 4 sockets
	conns := make([]*WSConn, 4)
	for i := 0; i < 4; i++ {
		uid := fmt.Sprintf("u-mj-%d", i)
		sm.WithDBWrite(func(db *DatabaseSchema) bool {
			db.Profiles[uid] = &UserProfile{
				ID:     uid,
				Name:   fmt.Sprintf("牌友%d", i),
				Avatar: "🀄",
				Coins:  5000,
				Rating: 1900,
				Level:  3,
			}
			return true
		})
		c := &WSConn{id: fmt.Sprintf("sock-mj-%d", i), authenticatedUserID: uid, sendCh: make(chan wsFrame, 64)}
		conns[i] = c
		hub.clientsMu.Lock()
		hub.clients[c.id] = c
		hub.clientsMu.Unlock()
	}

	for i := 0; i < 4; i++ {
		hub.handleSceneJoin(conns[i], map[string]interface{}{
			"gameType":   "mahjong",
			"sceneMode":  "hongzhong-6",
			"maxPlayers": 4,
			"playerId":   fmt.Sprintf("u-mj-%d", i),
			"playerName": fmt.Sprintf("牌友%d", i),
			"avatar":     "🀄",
		})
	}

	roomID := conns[0].sceneRoomID
	if roomID == "" {
		t.Fatalf("expected 4 players to be matched into a Mahjong room")
	}

	hub.roomMu.Lock()
	room := hub.rooms[roomID]
	sr := hub.sceneRooms[roomID]
	if room == nil || sr == nil || room.Deal == nil {
		hub.roomMu.Unlock()
		t.Fatalf("expected authoritative room and deal to be created")
	}
	room.Status = "playing"
	sr.Status = "playing"
	room.BoardState.Phase = "playing"
	dealer := room.Deal.DealerSeat
	if dealer < 0 || dealer >= 4 {
		hub.roomMu.Unlock()
		t.Fatalf("invalid dealer seat %d", dealer)
	}
	if len(room.Deal.MahjongSeatCards[dealer]) != 14 {
		hub.roomMu.Unlock()
		t.Fatalf("expected dealer seat %d to have 14 tiles, got %d", dealer, len(room.Deal.MahjongSeatCards[dealer]))
	}
	if len(room.Deal.RemainingWall) != 83 {
		hub.roomMu.Unlock()
		t.Fatalf("expected 83 remaining wall tiles, got %d", len(room.Deal.RemainingWall))
	}

	// Verify sanitizeDealForSeat hides opponents' tiles
	sDealMap := sanitizeDealForSeat(room.Deal, 0)
	rawSeatCards := sDealMap["seatCards"].(map[int][]MahjongTile)
	oppSeat := (dealer + 1) % 4
	if oppSeat == 0 {
		oppSeat = 1
	}
	for _, tile := range rawSeatCards[oppSeat] {
		if !tile.Hidden {
			hub.roomMu.Unlock()
			t.Fatalf("expected opponent tile in seat %d to be masked for seat 0", oppSeat)
		}
	}

	// 2. Setup deterministic Peng -> Kong -> Hu flow for seat 2 (non-dealer or dealer)
	claimSeat := (dealer + 2) % 4
	discTile := MahjongTile{ID: "wan-3-0", Type: "wan", Value: 3, Text: "三万", Color: "#DC2626"}
	room.Deal.MahjongSeatCards[dealer][0] = discTile
	room.Deal.MahjongSeatCards[claimSeat] = []MahjongTile{
		{ID: "wan-3-1", Type: "wan", Value: 3, Text: "三万"},
		{ID: "wan-3-2", Type: "wan", Value: 3, Text: "三万"},
		{ID: "tiao-2-0", Type: "tiao", Value: 2, Text: "二条"},
		{ID: "tiao-3-0", Type: "tiao", Value: 3, Text: "三条"},
		{ID: "tiao-4-0", Type: "tiao", Value: 4, Text: "四条"},
		{ID: "tong-5-0", Type: "tong", Value: 5, Text: "五筒"},
		{ID: "tong-6-0", Type: "tong", Value: 6, Text: "六筒"},
		{ID: "tong-7-0", Type: "tong", Value: 7, Text: "七筒"},
		{ID: "wan-8-0", Type: "wan", Value: 8, Text: "八万"},
		{ID: "wan-8-1", Type: "wan", Value: 8, Text: "八万"},
		{ID: "wan-9-0", Type: "wan", Value: 9, Text: "九万"},
		{ID: "wan-9-1", Type: "wan", Value: 9, Text: "九万"},
		{ID: "wan-9-2", Type: "wan", Value: 9, Text: "九万"},
	}

	// Dealer discards 三万 -> opens ClaimWindow including claimSeat
	handleMahjongGameMove(hub.ctx, conns[dealer], room, dealer, "discard", map[string]interface{}{
		"action": "discard",
		"seat":   dealer,
		"tile":   discTile,
	})
	if room.BoardState.ExtraState.ClaimWindow == nil {
		hub.roomMu.Unlock()
		t.Fatalf("expected ClaimWindow to open when claimSeat holds 2 copies of discarded tile")
	}

	// ClaimSeat performs Peng
	handleMahjongGameMove(hub.ctx, conns[claimSeat], room, claimSeat, "peng", map[string]interface{}{
		"action":          "peng",
		"seat":            claimSeat,
		"tile":            discTile,
		"targetDiscardId": discTile.ID,
	})
	if room.TurnSeat != claimSeat || len(room.BoardState.ExtraState.MahjongMelds[claimSeat]) != 1 {
		hub.roomMu.Unlock()
		t.Fatalf("expected claimSeat %d to hold turn and 1 meld after peng", claimSeat)
	}

	// Give claimSeat 4x 九万 (7 + 4 = 11 tiles, 3k+2) and verify An-Gang broadcasts kongHistory and updates SeatKongScores
	room.Deal.MahjongSeatCards[claimSeat] = append(room.Deal.MahjongSeatCards[claimSeat][:7],
		MahjongTile{ID: "wan-9-0", Type: "wan", Value: 9, Text: "九万"},
		MahjongTile{ID: "wan-9-1", Type: "wan", Value: 9, Text: "九万"},
		MahjongTile{ID: "wan-9-2", Type: "wan", Value: 9, Text: "九万"},
		MahjongTile{ID: "wan-9-3", Type: "wan", Value: 9, Text: "九万"},
	)
	room.Deal.RemainingWall = append(room.Deal.RemainingWall, MahjongTile{ID: "zi-5-0", Type: "zi", Value: 5, Text: "红中", IsRedDragon: true})
	// Drain buffered messages before gang
	for _, c := range conns {
	drainBeforeGang:
		for {
			select {
			case <-c.sendCh:
			default:
				break drainBeforeGang
			}
		}
	}

	handleMahjongGameMove(hub.ctx, conns[claimSeat], room, claimSeat, "gang", map[string]interface{}{
		"action":   "gang",
		"seat":     claimSeat,
		"gangType": "an",
		"tile":     MahjongTile{ID: "wan-9-0", Type: "wan", Value: 9, Text: "九万"},
	})
	if room.BoardState.SeatKongScores[claimSeat] != 30 || len(room.BoardState.ExtraState.KongHistory) != 1 {
		hub.roomMu.Unlock()
		t.Fatalf("expected An-Gang to add +30 score and record kongHistory, got %v / %d", room.BoardState.SeatKongScores, len(room.BoardState.ExtraState.KongHistory))
	}
	foundKongHistoryBroadcast := false
drainGang:
	for {
		select {
		case f := <-conns[dealer].sendCh:
			var m map[string]interface{}
			if json.Unmarshal(f.data, &m) == nil && m["type"] == "game_event" {
				if ev, ok := m["event"].(map[string]interface{}); ok && ev["action"] == "gang" {
					if kh, ok := ev["kongHistory"].([]interface{}); ok && len(kh) == 1 {
						foundKongHistoryBroadcast = true
					}
				}
			}
		default:
			break drainGang
		}
	}
	if !foundKongHistoryBroadcast {
		hub.roomMu.Unlock()
		t.Fatalf("expected gang game_event broadcast to include kongHistory")
	}

	// Setup winning hand (2 melds + 8 tiles forming 2 melds + 1 pair) for claimSeat and trigger Hu
	room.Deal.MahjongSeatCards[claimSeat] = []MahjongTile{
		{ID: "tiao-2-0", Type: "tiao", Value: 2, Text: "二条"},
		{ID: "tiao-3-0", Type: "tiao", Value: 3, Text: "三条"},
		{ID: "tiao-4-0", Type: "tiao", Value: 4, Text: "四条"},
		{ID: "tong-5-0", Type: "tong", Value: 5, Text: "五筒"},
		{ID: "tong-6-0", Type: "tong", Value: 6, Text: "六筒"},
		{ID: "tong-7-0", Type: "tong", Value: 7, Text: "七筒"},
		{ID: "wan-8-0", Type: "wan", Value: 8, Text: "八万"},
		{ID: "wan-8-1", Type: "wan", Value: 8, Text: "八万"},
	}
	handleMahjongGameMove(hub.ctx, conns[claimSeat], room, claimSeat, "hu", map[string]interface{}{
		"action": "hu",
		"seat":   claimSeat,
	})
	if room.BoardState.Phase != "ended" || sr.LastWinnerSeat == nil || *sr.LastWinnerSeat != claimSeat {
		hub.roomMu.Unlock()
		t.Fatalf("expected phase ended and LastWinnerSeat=%d, got phase=%s lastWinner=%v", claimSeat, room.BoardState.Phase, sr.LastWinnerSeat)
	}
	hub.roomMu.Unlock()

	// Verify DB coin settlement stays strictly zero-sum across all 4 players
	totalCoins := 0
	sm.WithDBRead(func(db *DatabaseSchema) {
		for i := 0; i < 4; i++ {
			uid := fmt.Sprintf("u-mj-%d", i)
			if p := db.Profiles[uid]; p != nil {
				totalCoins += p.Coins
			}
		}
	})
	if totalCoins != 20000 {
		t.Fatalf("expected zero-sum coin settlement totaling 20000, got %d", totalCoins)
	}

	// 3. All 4 players click ready -> round 2 starts with 连庄 (DealerSeat == claimSeat)
	for i := 0; i < 4; i++ {
		hub.handleScenePlayerReady(conns[i], map[string]interface{}{
			"roomId":   roomID,
			"playerId": fmt.Sprintf("u-mj-%d", i),
			"isReady":  true,
		}, "scene_player_ready")
	}

	hub.roomMu.Lock()
	defer hub.roomMu.Unlock()
	if room.RoundIndex != 2 || room.Deal == nil || room.Deal.DealerSeat != claimSeat || room.TurnSeat != claimSeat {
		t.Fatalf("expected round 2 consecutive dealer (连庄) seat %d, got round=%d dealer=%d turn=%d",
			claimSeat, room.RoundIndex, room.Deal.DealerSeat, room.TurnSeat)
	}
}

func TestMahjongDrawStalemateVoidsAllKongs(t *testing.T) {
	withTempWorkspace(t)
	sm := newStorageManager()
	t.Cleanup(func() { _ = sm.FlushSync() })
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	conns := make([]*WSConn, 4)
	for i := 0; i < 4; i++ {
		uid := fmt.Sprintf("u-stale-%d", i)
		sm.WithDBWrite(func(db *DatabaseSchema) bool {
			db.Profiles[uid] = &UserProfile{
				ID:     uid,
				Name:   fmt.Sprintf("流局茶客%d", i),
				Avatar: "🀄",
				Coins:  5000,
				Rating: 1900,
				Level:  3,
			}
			return true
		})
		c := &WSConn{id: fmt.Sprintf("sock-stale-%d", i), authenticatedUserID: uid, sendCh: make(chan wsFrame, 64)}
		conns[i] = c
		hub.clientsMu.Lock()
		hub.clients[c.id] = c
		hub.clientsMu.Unlock()
	}

	for i := 0; i < 4; i++ {
		hub.handleSceneJoin(conns[i], map[string]interface{}{
			"gameType":   "mahjong",
			"sceneMode":  "hongzhong-6",
			"maxPlayers": 4,
			"playerId":   fmt.Sprintf("u-stale-%d", i),
			"playerName": fmt.Sprintf("流局茶客%d", i),
			"avatar":     "🀄",
		})
	}

	roomID := conns[0].sceneRoomID
	hub.roomMu.Lock()
	room := hub.rooms[roomID]
	sr := hub.sceneRooms[roomID]
	room.Status = "playing"
	sr.Status = "playing"
	room.BoardState.Phase = "playing"

	// Simulate prior An-Kong (+30 / -10 each) and Ming-Kong (+10 / -10) accumulated before stalemate
	room.BoardState.SeatKongScores = []int{40, -20, -10, -10}
	room.BoardState.ExtraState.KongHistory = []MahjongKongRecord{
		{GangType: "an", Seat: 0, Tile: MahjongTile{ID: "wan-9-0", Type: "wan", Value: 9, Text: "九万"}, Deltas: [4]int{30, -10, -10, -10}},
		{GangType: "ming", Seat: 0, Tile: MahjongTile{ID: "tiao-2-0", Type: "tiao", Value: 2, Text: "二条"}, Deltas: [4]int{10, -10, 0, 0}},
	}
	room.Deal.RemainingWall = nil
	room.BoardState.ExtraState.WallRemaining = 0

	executeMahjongDrawStalemate(hub.ctx, room, 0, "")

	for i, sc := range room.BoardState.SeatKongScores {
		if sc != 0 {
			hub.roomMu.Unlock()
			t.Fatalf("expected SeatKongScores[%d] voided to 0 on stalemate, got %d", i, sc)
		}
	}
	if len(room.BoardState.ExtraState.KongHistory) != 0 {
		hub.roomMu.Unlock()
		t.Fatalf("expected KongHistory cleared on stalemate, got %d", len(room.BoardState.ExtraState.KongHistory))
	}
	if sr.LastWinnerSeat != nil || room.LastWinnerSeat != nil {
		hub.roomMu.Unlock()
		t.Fatalf("expected LastWinnerSeat cleared on stalemate")
	}
	hub.roomMu.Unlock()

	// Verify NO player lost or won any coins in DB
	sm.WithDBRead(func(db *DatabaseSchema) {
		for i := 0; i < 4; i++ {
			uid := fmt.Sprintf("u-stale-%d", i)
			if db.Profiles[uid].Coins != 5000 {
				t.Fatalf("expected player %s coins unchanged at 5000 on stalemate, got %d", uid, db.Profiles[uid].Coins)
			}
		}
	})
}

func TestSceneLeaveClearsPresenceAndStats(t *testing.T) {
	withTempWorkspace(t)
	sm := newStorageManager()
	t.Cleanup(func() { _ = sm.FlushSync() })
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	uid := "u-leave-1"
	c := &WSConn{id: "sock-leave-1", authenticatedUserID: uid, sendCh: make(chan wsFrame, 64)}
	hub.clientsMu.Lock()
	hub.clients[c.id] = c
	hub.presence[c.id] = &ClientPresenceInfo{
		SocketID:   c.id,
		PlayerID:   uid,
		PlayerName: "离座茶客",
		GameType:   "mahjong",
		SceneMode:  "hongzhong-6",
		LastSeen:   nowMs(),
	}
	hub.clientsMu.Unlock()

	hub.handleSceneJoin(c, map[string]interface{}{
		"gameType":   "mahjong",
		"sceneMode":  "hongzhong-6",
		"maxPlayers": 4,
		"player": map[string]interface{}{
			"id":     uid,
			"name":   "离座茶客",
			"avatar": "🀄",
			"coins":  5000,
		},
	})

	if c.sceneRoomID == "" {
		t.Fatalf("expected c.sceneRoomID populated after scene_join")
	}
	statsBefore := hub.getSceneWaitingStats()
	stBefore := statsBefore["hongzhong-6"]
	if stBefore == nil || stBefore.WaitingCount != 1 || stBefore.TotalInScene != 1 {
		t.Fatalf("expected hongzhong-6 waiting/total == 1 before scene_leave, got %+v", stBefore)
	}

	// Send scene_leave with empty/mismatched roomId (simulates chatroom exit-seat edge case)
	hub.handleSceneLeave(c, map[string]interface{}{
		"roomId":     "",
		"gameType":   "mahjong",
		"sceneMode":  "hongzhong-6",
		"playerId":   uid,
		"playerName": "离座茶客",
	})

	if c.sceneRoomID != "" || c.scenePlayerID != "" {
		t.Fatalf("expected c.sceneRoomID & c.scenePlayerID cleared after scene_leave, got room=%q player=%q", c.sceneRoomID, c.scenePlayerID)
	}

	hub.clientsMu.RLock()
	pr := hub.presence[c.id]
	hub.clientsMu.RUnlock()
	if pr == nil || pr.GameType != "lobby" || pr.SceneMode != "" {
		t.Fatalf("expected presence reset to lobby with empty SceneMode, got %+v", pr)
	}

	statsAfter := hub.getSceneWaitingStats()
	if len(statsAfter) != 0 {
		t.Fatalf("expected empty sceneWaitingStats after sole player left, got %+v", statsAfter)
	}

	counts := hub.getRealGamePresence()
	if counts.Mahjong != 0 {
		t.Fatalf("expected RealPresenceCounts.Mahjong == 0 after scene_leave, got %d", counts.Mahjong)
	}

	raw, err := json.Marshal(counts)
	if err != nil {
		t.Fatalf("marshal RealPresenceCounts: %v", err)
	}
	if !strings.Contains(string(raw), `"sceneWaitingStats":{}`) {
		t.Fatalf("expected JSON to explicitly contain \"sceneWaitingStats\":{} (not omitted), got %s", string(raw))
	}
}

func TestWSConnConcurrentWriteAndClose(t *testing.T) {
	c1, c2 := net.Pipe()
	defer c1.Close()
	defer c2.Close()

	// Drain peer side asynchronously so writes don't block
	go func() {
		buf := make([]byte, 4096)
		for {
			if _, err := c2.Read(buf); err != nil {
				return
			}
		}
	}()

	ws := newWSConn(c1, bufio.NewReader(c1), bufio.NewWriter(c1), "ws-race-test")
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 40; i++ {
				_ = ws.WriteText(fmt.Sprintf(`{"n":%d,"i":%d}`, id, i))
			}
		}(g)
	}
	time.Sleep(2 * time.Millisecond)
	ws.Close()
	ws.Close()
	wg.Wait()
}

func TestRequestGameDealMasksUnmatchedCaller(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	roomID := "ROOM-DEAL-MASK"
	secretCard := Card{ID: "spade-3", Rank: 3, SuitVal: 4, Label: "3", Suit: "♠"}
	hub.roomMu.Lock()
	hub.rooms[roomID] = &RoomState{
		ID:        roomID,
		GameType:  "yansan",
		SceneMode: "yansan-5-10",
		Status:    "playing",
		Players: []ScenePlayer{
			{ID: "u-seat-0", Name: "甲", Seat: 0, SocketID: "sock-seat-0"},
			{ID: "u-seat-1", Name: "乙", Seat: 1, SocketID: "sock-seat-1"},
		},
		Deal: &RoomDeal{
			GameType:  "yansan",
			DealID:    "deal-mask-1",
			SeatCards: map[int][]Card{0: {secretCard}, 1: {secretCard}},
		},
	}
	hub.roomMu.Unlock()

	outsider := &WSConn{
		id:                  "sock-outsider",
		authenticatedUserID: "u-outsider",
		sendCh:              make(chan wsFrame, 8),
	}
	hub.handleRequestGameDeal(outsider, map[string]interface{}{
		"roomId": roomID,
		"seat":   float64(0), // Forged seat claim
	})

	select {
	case f := <-outsider.sendCh:
		var resp map[string]interface{}
		if err := json.Unmarshal(f.data, &resp); err != nil {
			t.Fatalf("unmarshal response: %v", err)
		}
		if _, hasSeat := resp["assignedSeat"]; hasSeat {
			t.Fatalf("did not expect assignedSeat for outsider, got %v", resp["assignedSeat"])
		}
		dealMap, _ := resp["deal"].(map[string]interface{})
		seatCards, _ := dealMap["seatCards"].(map[string]interface{})
		seat0Cards, _ := seatCards["0"].([]interface{})
		if len(seat0Cards) == 0 {
			t.Fatalf("expected masked cards for seat 0")
		}
		firstCard, _ := seat0Cards[0].(map[string]interface{})
		if hidden, _ := firstCard["hidden"].(bool); !hidden {
			t.Fatalf("expected seat 0 card to be masked for outsider, got %+v", firstCard)
		}
	default:
		t.Fatalf("expected game_deal response frame")
	}
}

func TestSetAutoHostRequiresRoomMembership(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	roomID := "ROOM-AUTOHOST-AUTH"
	bs := createDefaultBoardState(roomID, "yansan")
	bs.Phase = "playing"
	hub.roomMu.Lock()
	hub.rooms[roomID] = &RoomState{
		ID:         roomID,
		GameType:   "yansan",
		Status:     "playing",
		BoardState: bs,
		Players: []ScenePlayer{
			{ID: "u-seat-0", Name: "甲", Seat: 0, SocketID: "sock-seat-0"},
		},
	}
	hub.roomMu.Unlock()

	outsider := &WSConn{
		id:                  "sock-outsider-2",
		authenticatedUserID: "u-outsider-2",
		sendCh:              make(chan wsFrame, 8),
	}
	hub.handleGameMove(outsider, map[string]interface{}{
		"roomId": roomID,
		"seat":   float64(0),
		"payload": map[string]interface{}{
			"action":        "set_auto_host",
			"seat":          float64(0),
			"isAutoManaged": true,
		},
	})

	hub.roomMu.Lock()
	defer hub.roomMu.Unlock()
	if hub.rooms[roomID].Players[0].IsAutoManaged {
		t.Fatalf("expected outsider set_auto_host to be rejected")
	}
	if bs.AutoManagedSeats != nil && bs.AutoManagedSeats[0] {
		t.Fatalf("expected AutoManagedSeats[0] to remain false")
	}
}

func TestShisanshuiGunshotDoublesTotalWater(t *testing.T) {
	// Head (+1), Mid Full House (+2), Tail Quads (+4) => 7 raw water => 14 on gunshot
	strong := prepareSSSPlayer(0, "本家", ShisanshuiSubmission{
		Seat: 0,
		Tiers: &SSSTiers{
			Head: []Card{makeTestCard("s1", 14, "♠"), makeTestCard("s2", 14, "♥"), makeTestCard("s3", 9, "♣")},
			Mid:  []Card{makeTestCard("s4", 10, "♠"), makeTestCard("s5", 10, "♥"), makeTestCard("s6", 10, "♣"), makeTestCard("s7", 6, "♦"), makeTestCard("s8", 6, "♠")},
			Tail: []Card{makeTestCard("s9", 13, "♠"), makeTestCard("s10", 13, "♥"), makeTestCard("s11", 13, "♣"), makeTestCard("s12", 13, "♦"), makeTestCard("s13", 5, "♠")},
		},
	})
	weak := prepareSSSPlayer(1, "人机2", ShisanshuiSubmission{
		Seat: 1,
		Tiers: &SSSTiers{
			Head: []Card{makeTestCard("w1", 3, "♠"), makeTestCard("w2", 5, "♥"), makeTestCard("w3", 7, "♣")},
			Mid:  []Card{makeTestCard("w4", 4, "♠"), makeTestCard("w5", 6, "♥"), makeTestCard("w6", 9, "♣"), makeTestCard("w7", 10, "♦"), makeTestCard("w8", 12, "♠")},
			Tail: []Card{makeTestCard("w9", 7, "♠"), makeTestCard("w10", 7, "♥"), makeTestCard("w11", 11, "♣"), makeTestCard("w12", 12, "♦"), makeTestCard("w13", 14, "♦")},
		},
	})

	netW, isShot, shotBy, _ := compareTwoSSSPlayers(strong, weak)
	if !isShot || shotBy || netW != 14 {
		t.Fatalf("expected 7 raw water gunshot to yield netWater=14 (isShot=true, shotBy=false), got netW=%d isShot=%v shotBy=%v", netW, isShot, shotBy)
	}

	revW, revShot, revShotBy, _ := compareTwoSSSPlayers(weak, strong)
	if revShot || !revShotBy || revW != -14 {
		t.Fatalf("expected reverse matchup to yield netWater=-14 (isShot=false, shotBy=true), got netW=%d isShot=%v shotBy=%v", revW, revShot, revShotBy)
	}

	// Grand slam against 3 identical weak players: 3 * 14 * 2 = 84, strictly zero-sum
	weak2 := weak
	weak2.seat = 2
	weak2.name = "人机3"
	weak3 := weak
	weak3.seat = 3
	weak3.name = "人机4"
	results := settleAllSSSPlayers([]sssPlayerPrep{strong, weak, weak2, weak3}, 1)
	if !results[0].IsGrandSlam || results[0].TotalWater != 84 {
		t.Fatalf("expected grand slam totalWater=84, got total=%d grandSlam=%v", results[0].TotalWater, results[0].IsGrandSlam)
	}
	sum := 0
	for _, r := range results {
		sum += r.TotalWater
	}
	if sum != 0 {
		t.Fatalf("expected zero-sum 4-player settlement, got sum=%d", sum)
	}
}

func TestPBKDF2HashUpgradeAndSessionExpiry(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	hashed := hashPasswordGo("123456")
	if !strings.HasPrefix(hashed, "pbkdf2$120000$") {
		t.Fatalf("expected pbkdf2 prefix, got %q", hashed)
	}
	if !verifyPasswordGo("123456", hashed) {
		t.Fatalf("expected pbkdf2 verification to succeed")
	}
	if verifyPasswordGo("654321", hashed) {
		t.Fatalf("expected wrong password to fail pbkdf2 verification")
	}

	// Legacy sha256$ hash upgrades transparently to pbkdf2$ on login
	legacySalt := "abc12345"
	legacySum := sha256.Sum256([]byte(legacySalt + ":123456"))
	legacyHash := "sha256$" + legacySalt + "$" + hex.EncodeToString(legacySum[:])
	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.AuthorizedPhones = []string{"13900139000"}
		db.Profiles["u-legacy"] = &UserProfile{
			ID:       "u-legacy",
			Name:     "老茶客",
			Username: "13900139000",
			Phone:    "13900139000",
			Password: legacyHash,
			Coins:    1000,
			Rating:   1800,
			Level:    3,
			Stats:    defaultStatsMap(),
		}
		return true
	})

	loginReq := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(`{"phone":"13900139000","password":"123456"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginRec := httptest.NewRecorder()
	handler.ServeHTTP(loginRec, loginReq)
	var loginResp map[string]interface{}
	if err := json.Unmarshal(loginRec.Body.Bytes(), &loginResp); err != nil {
		t.Fatalf("decode login: %v", err)
	}
	if ok, _ := loginResp["success"].(bool); !ok {
		t.Fatalf("expected legacy sha256 login success, got %v", loginResp)
	}
	token, _ := loginResp["sessionToken"].(string)
	if token == "" {
		t.Fatalf("expected sessionToken on login")
	}

	sm.WithDBRead(func(db *DatabaseSchema) {
		u := db.Profiles["u-legacy"]
		if u == nil || !strings.HasPrefix(u.Password, "pbkdf2$") {
			t.Fatalf("expected password upgraded to pbkdf2$, got %v", u)
		}
		if u.SessionExpiresAt <= nowMs() {
			t.Fatalf("expected future SessionExpiresAt, got %d", u.SessionExpiresAt)
		}
	})

	// Expired session must be rejected by authenticateRequest and /api/auth/check-session
	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles["u-legacy"].SessionExpiresAt = nowMs() - 1000
		return true
	})
	checkReq := httptest.NewRequest(http.MethodPost, "/api/auth/check-session",
		strings.NewReader(fmt.Sprintf(`{"userId":"u-legacy","sessionToken":%q}`, token)))
	checkReq.Header.Set("Content-Type", "application/json")
	checkRec := httptest.NewRecorder()
	handler.ServeHTTP(checkRec, checkReq)
	var checkResp map[string]interface{}
	if err := json.Unmarshal(checkRec.Body.Bytes(), &checkResp); err != nil {
		t.Fatalf("decode check-session: %v", err)
	}
	if valid, _ := checkResp["valid"].(bool); valid {
		t.Fatalf("expected expired session to return valid=false, got %v", checkResp)
	}
}

func TestUserSyncRejectsRatingStatsTampering(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.AuthorizedPhones = []string{"13800138001"}
		db.Profiles["u-sync"] = &UserProfile{
			ID:               "u-sync",
			Name:             "原名",
			Avatar:           "👑",
			Phone:            "13800138001",
			Password:         hashPasswordGo("123456"),
			Coins:            500,
			Rating:           1800,
			Level:            3,
			Stats:            defaultStatsMap(),
			SessionToken:     "sess-sync-1",
			SessionExpiresAt: nowMs() + sessionTTLMs,
		}
		return true
	})

	body := `{
		"profile": {
			"id": "u-sync",
			"name": "新名",
			"avatar": "🀄",
			"coins": 999999,
			"rating": 9999,
			"level": 20,
			"stats": {"mahjong": {"played": 999, "won": 999, "highestScore": 99999}}
		},
		"records": [{"id": "fake-rec-1", "gameType": "mahjong", "result": "win", "coinsDelta": 9999}]
	}`
	req := httptest.NewRequest(http.MethodPost, "/api/user/sync", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer sess-sync-1")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d (%s)", rec.Code, rec.Body.String())
	}

	sm.WithDBRead(func(db *DatabaseSchema) {
		u := db.Profiles["u-sync"]
		if u.Name != "新名" || u.Avatar != "🀄" {
			t.Fatalf("expected safe profile fields updated, got name=%q avatar=%q", u.Name, u.Avatar)
		}
		if u.Coins != 500 || u.Rating != 1800 || u.Level != 3 {
			t.Fatalf("expected coins/rating/level unchanged, got coins=%d rating=%d level=%d", u.Coins, u.Rating, u.Level)
		}
		if u.Stats["mahjong"].Played != 0 || u.Stats["mahjong"].Won != 0 {
			t.Fatalf("expected client stats tampering rejected, got %+v", u.Stats["mahjong"])
		}
		if len(db.Records) != 0 {
			t.Fatalf("expected client-submitted match records rejected, got %d", len(db.Records))
		}
	})
}

func TestMahjongSettlementIgnoresClientMaTilesAndHandOverride(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	// Authoritative wall Ma tiles are all 2-wan (8 tiles for 6+2 no-Hongzhong Ma -> 0 hits -> +30 / -10)
	var wall []MahjongTile
	for i := 0; i < 8; i++ {
		wall = append(wall, MahjongTile{ID: fmt.Sprintf("w2-%d", i), Type: "wan", Value: 2, Text: "二万"})
	}
	authHand := []MahjongTile{
		{ID: "a1", Type: "wan", Value: 1}, {ID: "a2", Type: "wan", Value: 2}, {ID: "a3", Type: "wan", Value: 3},
		{ID: "a4", Type: "tiao", Value: 4}, {ID: "a5", Type: "tiao", Value: 5}, {ID: "a6", Type: "tiao", Value: 6},
		{ID: "a7", Type: "tong", Value: 7}, {ID: "a8", Type: "tong", Value: 8}, {ID: "a9", Type: "tong", Value: 9},
		{ID: "a10", Type: "wan", Value: 5}, {ID: "a11", Type: "wan", Value: 6}, {ID: "a12", Type: "wan", Value: 7},
		{ID: "a13", Type: "tong", Value: 2}, {ID: "a14", Type: "tong", Value: 2},
	}
	room := &RoomState{
		ID:        "MJ-TEST-1",
		GameType:  "mahjong",
		SceneMode: "hongzhong-6",
		Status:    "playing",
		Players: []ScenePlayer{
			{ID: "p0", Seat: 0, IsBot: true},
			{ID: "p1", Seat: 1, IsBot: true},
			{ID: "p2", Seat: 2, IsBot: true},
			{ID: "p3", Seat: 3, IsBot: true},
		},
		BoardState: createDefaultBoardState("MJ-TEST-1", "mahjong"),
		Deal: &RoomDeal{
			GameType:         "mahjong",
			DealID:           "deal-mj-1",
			MahjongSeatCards: map[int][]MahjongTile{0: authHand},
			RemainingWall:    wall,
		},
	}
	room.BoardState.Phase = "playing"

	// Client attempts to spoof 6 hitting Ma tiles (1-wan)
	spoofPayload := map[string]interface{}{
		"maTiles": []MahjongTile{
			{ID: "s1", Type: "wan", Value: 1},
			{ID: "s2", Type: "wan", Value: 1},
			{ID: "s3", Type: "wan", Value: 1},
			{ID: "s4", Type: "wan", Value: 1},
			{ID: "s5", Type: "wan", Value: 1},
			{ID: "s6", Type: "wan", Value: 1},
		},
	}
	executeMahjongWinSettlement(hub.ctx, room, 0, false, spoofPayload)

	stl := room.BoardState.Settlement.(map[string]interface{})
	if hit, _ := stl["hitMaCount"].(int); hit != 0 {
		t.Fatalf("expected server wall 0 hit Ma (ignoring client spoofed maTiles), got %d", hit)
	}
	if payout, _ := stl["payoutPerOpponent"].(int); payout != 10 {
		t.Fatalf("expected payoutPerOpponent=10, got %d", payout)
	}
}

func TestAdminBanRevokesSessionAndDisconnectsWS(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.AuthorizedPhones = []string{"13800000001", "13800000002"}
		db.AdminPhones = []string{"13800000001"}
		db.Profiles["u-admin"] = &UserProfile{
			ID:               "u-admin",
			Name:             "管理员",
			Phone:            "13800000001",
			IsAdmin:          true,
			SessionToken:     "sess-admin-1",
			SessionExpiresAt: nowMs() + sessionTTLMs,
		}
		db.Profiles["u-target"] = &UserProfile{
			ID:               "u-target",
			Name:             "违规者",
			Phone:            "13800000002",
			SessionToken:     "sess-target-1",
			SessionExpiresAt: nowMs() + sessionTTLMs,
		}
		return true
	})

	wsTarget := &WSConn{
		id:                  "sock-ban-target",
		authenticatedUserID: "u-target",
		userID:              "u-target",
		sendCh:              make(chan wsFrame, 16),
		doneCh:              make(chan struct{}),
	}
	hub.clientsMu.Lock()
	hub.clients[wsTarget.id] = wsTarget
	hub.clientsMu.Unlock()

	banReq := httptest.NewRequest(http.MethodPost, "/api/admin/user/ban",
		strings.NewReader(`{"userId":"u-target","isBanned":true,"reason":"测试封禁"}`))
	banReq.Header.Set("Content-Type", "application/json")
	banReq.Header.Set("Authorization", "Bearer sess-admin-1")
	banRec := httptest.NewRecorder()
	handler.ServeHTTP(banRec, banReq)
	if banRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on ban, got %d", banRec.Code)
	}

	sm.WithDBRead(func(db *DatabaseSchema) {
		u := db.Profiles["u-target"]
		if !u.IsBanned || u.SessionToken != "" || u.SessionExpiresAt != 0 {
			t.Fatalf("expected banned user session cleared, got %+v", u)
		}
	})
	hub.clientsMu.RLock()
	_, stillConnected := hub.clients[wsTarget.id]
	hub.clientsMu.RUnlock()
	if stillConnected {
		t.Fatalf("expected banned user's WebSocket to be disconnected")
	}
}

func TestBookingWSEnforcesSessionTokenEvenWithoutPassword(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles["u-nopwd"] = &UserProfile{
			ID:               "u-nopwd",
			Name:             "茶客A",
			SessionToken:     "sess-valid-abc",
			SessionExpiresAt: nowMs() + sessionTTLMs,
		}
		return true
	})

	unauthConn := &WSConn{
		id:     "sock-booking-unauth",
		sendCh: make(chan wsFrame, 16),
	}
	handled := handleBookingWsMessage(hub.ctx, unauthConn, map[string]interface{}{
		"type":      "booking_join",
		"playerId":  "u-nopwd",
		"sceneMode": "four-booking",
	})
	if !handled {
		t.Fatalf("expected booking_join to be handled")
	}
	select {
	case frame := <-unauthConn.sendCh:
		if !strings.Contains(string(frame.data), "booking_error") {
			t.Fatalf("expected booking_error frame, got %s", string(frame.data))
		}
	default:
		t.Fatalf("expected booking_error sent to unauthenticated socket")
	}
}

func TestPresenceUpdateUnbindsSessionOnLogout(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	wsConn := &WSConn{
		id:                  "sock-logout-test",
		authenticatedUserID: "u-logged-in",
		userID:              "u-logged-in",
		sendCh:              make(chan wsFrame, 16),
	}
	hub.clientsMu.Lock()
	hub.clients[wsConn.id] = wsConn
	hub.presence[wsConn.id] = &ClientPresenceInfo{
		SocketID:   wsConn.id,
		PlayerID:   "u-logged-in",
		PlayerName: "老茶客",
		Phone:      "13800001111",
		GameType:   "lobby",
	}
	hub.clientsMu.Unlock()

	raw, _ := json.Marshal(map[string]interface{}{
		"type":         "presence_update",
		"gameType":     "lobby",
		"playerId":     "guest-123",
		"playerName":   "牌友茶客",
		"phone":        "",
		"sessionToken": "",
	})
	hub.handleMessage(wsConn, raw)

	if wsConn.authenticatedUserID != "" || wsConn.userID != "" {
		t.Fatalf("expected WS auth bindings cleared on logout, got auth=%q uid=%q", wsConn.authenticatedUserID, wsConn.userID)
	}
	hub.clientsMu.RLock()
	p := hub.presence[wsConn.id]
	hub.clientsMu.RUnlock()
	if p == nil || p.Phone != "" || p.PlayerID != "guest-123" {
		t.Fatalf("expected presence updated to clean guest without stale phone, got %+v", p)
	}
}

func TestRequestGameDealGuardsWaitingRoom(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	wsConn := &WSConn{
		id:     "sock-wait-deal",
		sendCh: make(chan wsFrame, 8),
	}
	hub.roomMu.Lock()
	hub.sceneRooms["SCENE-WAIT-1"] = &SceneWaitingRoom{
		ID:         "SCENE-WAIT-1",
		GameType:   "mahjong",
		SceneMode:  "hongzhong-6",
		MaxPlayers: 4,
		Status:     "waiting",
		Players:    []ScenePlayer{{ID: "p0", Seat: 0, SocketID: wsConn.id}},
	}
	hub.roomMu.Unlock()

	hub.handleRequestGameDeal(wsConn, map[string]interface{}{"roomId": "SCENE-WAIT-1", "playerId": "p0"})

	hub.roomMu.Lock()
	sr := hub.sceneRooms["SCENE-WAIT-1"]
	if sr.Deal != nil {
		hub.roomMu.Unlock()
		t.Fatalf("expected waiting room Deal to remain nil on premature request_game_deal")
	}
	sr.Status = "playing"
	hub.roomMu.Unlock()

	hub.handleRequestGameDeal(wsConn, map[string]interface{}{"roomId": "SCENE-WAIT-1", "playerId": "p0"})

	select {
	case frame := <-wsConn.sendCh:
		if !strings.Contains(string(frame.data), `"type":"game_deal"`) {
			t.Fatalf("expected game_deal frame after room started, got %s", string(frame.data))
		}
	default:
		t.Fatalf("expected game_deal sent once room entered playing state")
	}
}

func TestSceneReconnectEmptyIDAndLeaveNoNameCollision(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	cAlice := &WSConn{id: "sock-alice", sendCh: make(chan wsFrame, 8)}
	cBob := &WSConn{id: "sock-bob", sendCh: make(chan wsFrame, 8)}
	roomID := "ROOM-NAME-COLLISION"
	bs := createDefaultBoardState(roomID, "yansan")
	bs.Phase = "playing"

	hub.roomMu.Lock()
	hub.sceneRooms[roomID] = &SceneWaitingRoom{
		ID:         roomID,
		GameType:   "yansan",
		SceneMode:  "yansan-5-10",
		Status:     "playing",
		MaxPlayers: 4,
		Players: []ScenePlayer{
			{ID: "u-alice", Name: "重名茶友", Seat: 0, SocketID: cAlice.id},
			{ID: "u-bob", Name: "重名茶友", Seat: 1, SocketID: cBob.id},
		},
	}
	hub.rooms[roomID] = &RoomState{
		ID:         roomID,
		GameType:   "yansan",
		Status:     "playing",
		BoardState: bs,
		Players: []ScenePlayer{
			{ID: "u-alice", Name: "重名茶友", Seat: 0, SocketID: cAlice.id},
			{ID: "u-bob", Name: "重名茶友", Seat: 1, SocketID: cBob.id},
		},
	}
	hub.roomMu.Unlock()

	// Bob sends scene_leave with unknown playerId and same display name — must NOT touch Alice!
	hub.handleSceneLeave(&WSConn{id: "sock-impostor", sendCh: make(chan wsFrame, 8)}, map[string]interface{}{
		"roomId":     roomID,
		"playerId":   "u-nobody",
		"playerName": "重名茶友",
	})
	hub.roomMu.Lock()
	sr := hub.sceneRooms[roomID]
	if sr.Players[0].IsDisconnected || sr.Players[1].IsDisconnected {
		hub.roomMu.Unlock()
		t.Fatalf("expected name-only fallback not to disconnect registered players when playerId is specified")
	}
	hub.roomMu.Unlock()

	// Reconnect with empty playerId finds player by playerName when room has empty-ID player
	roomAnon := "ROOM-ANON-RECON"
	hub.roomMu.Lock()
	hub.sceneRooms[roomAnon] = &SceneWaitingRoom{
		ID:         roomAnon,
		GameType:   "mahjong",
		SceneMode:  "standard-6",
		Status:     "playing",
		MaxPlayers: 4,
		Players: []ScenePlayer{
			{ID: "", Name: "匿名牌友", Seat: 0, IsDisconnected: true},
		},
	}
	hub.roomMu.Unlock()

	cAnon := &WSConn{id: "sock-anon-recon", sendCh: make(chan wsFrame, 8)}
	hub.handleSceneReconnect(cAnon, map[string]interface{}{
		"playerId":   "",
		"playerName": "匿名牌友",
	})
	select {
	case frame := <-cAnon.sendCh:
		if !strings.Contains(string(frame.data), `"type":"scene_reconnect_ack"`) || strings.Contains(string(frame.data), `"failed":true`) {
			t.Fatalf("expected successful reconnect ack for empty-playerId lookup, got %s", string(frame.data))
		}
	default:
		t.Fatalf("expected scene_reconnect_ack sent on empty playerId fallback")
	}
}

func TestChatIdentityAndBookingHTTPAuth(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles["u-seeded"] = &UserProfile{
			ID:     "u-seeded",
			Name:   "真实茶客",
			Avatar: "🍵",
			Coins:  2000,
		}
		return true
	})

	// Unauthenticated HTTP booking call targeting seeded profile must return 401
	req := httptest.NewRequest(http.MethodGet, "/api/booking/carriage?sceneMode=four-booking&playerId=u-seeded", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated access to seeded profile in booking, got %d", rec.Code)
	}

	// WS chat attempting to spoof registered profile ID or BOT-SYSTEM must be rewritten
	cSpoof := &WSConn{id: "sock-spoof-1", sendCh: make(chan wsFrame, 8)}
	hub.clientsMu.Lock()
	hub.clients[cSpoof.id] = cSpoof
	hub.clientsMu.Unlock()

	hub.handleSceneChat(cSpoof, map[string]interface{}{
		"sender":   "牌楼官播 BOT",
		"senderId": "BOT-SYSTEM",
		"text":     "伪造系统通知",
	})
	select {
	case frame := <-cSpoof.sendCh:
		s := string(frame.data)
		if strings.Contains(s, `"senderId":"BOT-SYSTEM"`) || strings.Contains(s, `"sender":"牌楼官播 BOT"`) {
			t.Fatalf("expected spoofed BOT sender/senderId to be stripped, got %s", s)
		}
	default:
		t.Fatalf("expected sanitized chat broadcast frame")
	}
}

func TestSSSSpoofedCardAttributesCanonicalizedAndNilDealRejected(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	ctx := hub.ctx

	deal := createShisanshuiDeal("four-realtime", 4)
	hand0 := deal.SeatCards[0]
	if len(hand0) != 13 {
		t.Fatalf("expected 13 dealt cards, got %d", len(hand0))
	}

	bs := createDefaultBoardState("ROOM-SSS-CANON", "shisanshui")
	bs.Phase = "playing"
	room := &RoomState{
		ID:         "ROOM-SSS-CANON",
		GameType:   "shisanshui",
		SceneMode:  "four-realtime",
		MaxPlayers: 4,
		Status:     "playing",
		BoardState: bs,
		Deal:       deal,
		Players: []ScenePlayer{
			{ID: "p0", Name: "玩家0", Seat: 0, SocketID: "sock-sss-0"},
		},
	}
	c0 := &WSConn{id: "sock-sss-0", sendCh: make(chan wsFrame, 8)}

	// Tamper Rank/Suit/Label on real IDs while arranging a non-foul split from server autoArrange
	lay := autoArrangeThirteen(hand0)
	forgedHead := append([]Card{}, lay.Head...)
	forgedHead[0].Rank = 14
	forgedHead[0].Suit = "♠"
	forgedHead[0].Label = "A"

	handleShisanshuiGameMove(ctx, c0, room, 0, map[string]interface{}{
		"action": "shisanshui_submit_hand",
		"tiers": map[string]interface{}{
			"head": forgedHead,
			"mid":  lay.Mid,
			"tail": lay.Tail,
		},
	})

	sub, ok := bs.ShisanshuiSubmissions["0"]
	if !ok {
		t.Fatalf("expected canonicalized SSS submission recorded")
	}
	expectedHead0 := lay.Head[0]
	if sub.Tiers.Head[0].Rank != expectedHead0.Rank || sub.Tiers.Head[0].Suit != expectedHead0.Suit {
		t.Fatalf("expected server canonical card (%+v), got client-tampered card (%+v)", expectedHead0, sub.Tiers.Head[0])
	}

	// Nil Deal must fail CLOSED
	bsNil := createDefaultBoardState("ROOM-SSS-NIL", "shisanshui")
	bsNil.Phase = "playing"
	roomNil := &RoomState{
		ID:         "ROOM-SSS-NIL",
		GameType:   "shisanshui",
		SceneMode:  "four-realtime",
		MaxPlayers: 4,
		Status:     "playing",
		BoardState: bsNil,
		Deal:       nil,
		Players:    []ScenePlayer{{ID: "p0", Seat: 0, SocketID: "sock-sss-nil"}},
	}
	cNil := &WSConn{id: "sock-sss-nil", sendCh: make(chan wsFrame, 8)}
	handleShisanshuiGameMove(ctx, cNil, roomNil, 0, map[string]interface{}{
		"action": "shisanshui_submit_hand",
		"tiers": map[string]interface{}{
			"head": lay.Head,
			"mid":  lay.Mid,
			"tail": lay.Tail,
		},
	})
	if len(bsNil.ShisanshuiSubmissions) != 0 {
		t.Fatalf("expected nil-deal SSS submit to fail closed, got %d submissions", len(bsNil.ShisanshuiSubmissions))
	}
}

func TestMahjongNilDealWinRejected(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	ctx := hub.ctx

	bs := createDefaultBoardState("ROOM-MJ-NIL", "mahjong")
	bs.Phase = "playing"
	room := &RoomState{
		ID:         "ROOM-MJ-NIL",
		GameType:   "mahjong",
		SceneMode:  "hongzhong-6",
		MaxPlayers: 4,
		Status:     "playing",
		BoardState: bs,
		Deal:       nil,
	}

	forgedHand := []MahjongTile{
		{ID: "zi-5-0", Type: "zi", Value: 5, Text: "红中", IsRedDragon: true},
		{ID: "zi-5-1", Type: "zi", Value: 5, Text: "红中", IsRedDragon: true},
		{ID: "zi-5-2", Type: "zi", Value: 5, Text: "红中", IsRedDragon: true},
		{ID: "zi-5-3", Type: "zi", Value: 5, Text: "红中", IsRedDragon: true},
	}
	executeMahjongWinSettlement(ctx, room, 0, true, map[string]interface{}{"winningHand": forgedHand})
	if bs.Settlement != nil {
		t.Fatalf("expected nil-deal mahjong settlement to fail closed and ignore client winningHand, got %+v", bs.Settlement)
	}
}

func TestBookingFiniteTenCarriagesAndAntiTamper(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	// 1. Lazy dealing returns (0, 0) stockpiled inventory
	fPool, ePool := bm.InitInventory()
	if fPool != 0 || ePool != 0 {
		t.Fatalf("expected lazy init inventory (0, 0), got (%d, %d)", fPool, ePool)
	}

	uid := "u-book-finite"
	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles[uid] = &UserProfile{
			ID:           uid,
			Name:         "预约专列测试",
			Phone:        "13800138888",
			Coins:        5000,
			Rating:       1500,
			Level:        3,
			SessionToken: "tok-book-finite",
		}
		db.BookingAuthorizedPhones = append(db.BookingAuthorizedPhones, "13800138888")
		return true
	})

	// 2. Get initial carriage (#1) and advance 1 -> 10
	st0 := bm.GetState("four-booking", uid, "预约专列测试", "🍵", "", 0)
	car1 := st0["carriage"].(ClientBookingCarriage)
	if car1.CarriageNumber != 1 || car1.MaxCarriages != 10 || car1.MaxTablesTotal != 100 || car1.IsLastCarriage {
		t.Fatalf("unexpected initial carriage metadata: %+v", car1)
	}

	// Submit table #1 with tampered Rank/Suit on real card IDs -> server must canonicalize to real card & labels
	activeIdx := 1
	if car1.CurrentActiveTableIndex != nil {
		activeIdx = *car1.CurrentActiveTableIndex
	}
	realHand := car1.Tables[activeIdx-1].SeatCards[*car1.SelectedSeat]
	lay := autoArrangeThirteen(realHand)
	tamperedFront := append([]Card{}, lay.Head...)
	tamperedFront[0].Rank = 14
	tamperedFront[0].Suit = "♠"
	tamperedFront[0].Label = "A"
	handBytes, _ := json.Marshal(BookingSubmittedHand{
		Front:      tamperedFront,
		Mid:        lay.Mid,
		Back:       lay.Tail,
		FrontLabel: "豹子三条", // forged label
		MidLabel:   "同花顺",
		BackLabel:  "五同",
	})
	subRes := bm.SubmitHand("four-booking", uid, "预约专列测试", "🍵", car1.CarriageID, 1, activeIdx, *car1.SelectedSeat, handBytes, true)
	if ok, _ := subRes["ok"].(bool); !ok {
		t.Fatalf("expected canonicalized booking submit to succeed, got %v", subRes)
	}
	subTbl := subRes["submittedTable"].(*ClientBookingTable)
	if subTbl.PlayerHand.Front[0].Rank != lay.Head[0].Rank {
		t.Fatalf("expected server canonical rank %d, got %d", lay.Head[0].Rank, subTbl.PlayerHand.Front[0].Rank)
	}
	if subTbl.PlayerHand.FrontLabel != evaluate3CardTier(lay.Head).Name {
		t.Fatalf("expected server-recomputed frontLabel %q, got %q", evaluate3CardTier(lay.Head).Name, subTbl.PlayerHand.FrontLabel)
	}

	// Forged card ID outside dealt 13 cards must be rejected
	otherIdx := 2
	if activeIdx == 2 {
		otherIdx = 3
	}
	badHand := BookingSubmittedHand{
		Front: []Card{
			{ID: "forged-not-dealt", Rank: 14, Suit: "♠", Label: "A", SuitVal: 4},
			lay.Head[1],
			lay.Head[2],
		},
		Mid:  lay.Mid,
		Back: lay.Tail,
	}
	badBytes, _ := json.Marshal(badHand)
	badRes := bm.SubmitHand("four-booking", uid, "预约专列测试", "🍵", car1.CarriageID, 1, otherIdx, *car1.SelectedSeat, badBytes, false)
	if ok, _ := badRes["ok"].(bool); ok {
		t.Fatalf("expected forged card ID submission to fail")
	}

	// Advance 2..10
	for n := 2; n <= 10; n++ {
		adv := bm.AdvanceCarriage("four-booking", uid, "预约专列测试", "🍵", false)
		if ok, _ := adv["ok"].(bool); !ok {
			t.Fatalf("expected advance to carriage %d to succeed, got %v", n, adv)
		}
		c := adv["carriage"].(ClientBookingCarriage)
		if c.CarriageNumber != n || c.IsLastCarriage != (n == 10) {
			t.Fatalf("unexpected carriage number %d isLast=%v", c.CarriageNumber, c.IsLastCarriage)
		}
	}

	// Advancing past 10 via direct manager AND HTTP endpoint must fail cleanly
	adv11 := bm.AdvanceCarriage("four-booking", uid, "预约专列测试", "🍵", false)
	if ok, _ := adv11["ok"].(bool); ok {
		t.Fatalf("expected advance past carriage 10 to fail, got %v", adv11)
	}
	if isLast, _ := adv11["isLastCarriage"].(bool); !isLast {
		t.Fatalf("expected isLastCarriage=true at carriage 10 limit")
	}

	reqBody := `{"sceneMode":"four-booking","playerId":"` + uid + `"}`
	req := httptest.NewRequest(http.MethodPost, "/api/booking/advance-carriage", strings.NewReader(reqBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer tok-book-finite")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"isLastCarriage":true`) {
		t.Fatalf("expected HTTP 400 with isLastCarriage=true at carriage 10, got %d: %s", rec.Code, rec.Body.String())
	}

	// Simulate compaction pruning on settled archive
	bm.mu.Lock()
	st := bm.loadStoreLocked()
	carEntity := st.Carriages[car1.CarriageID]
	carEntity.PlayerProgress[uid].SettledCycleKey = "2026-05-10_0600"
	for _, tbl := range carEntity.Tables {
		for sl, sub := range tbl.SeatSubmissions {
			sub.SettledCycleKey = "2026-05-10_0600"
			tbl.SeatSubmissions[sl] = sub
		}
	}
	pruned := compactSettledBookingCarriagesLocked(st)
	bm.saveStoreLocked(st)
	bm.mu.Unlock()
	if pruned == 0 {
		t.Fatalf("expected compactSettledBookingCarriagesLocked to prune settled carriage SeatCards")
	}

	// Once active settled carriage rolls over, advancing starts fresh at Carriage 1
	bm.mu.Lock()
	st2 := bm.loadStoreLocked()
	st2.UserCurrentCarriageID[bookingUserModeKey(uid, "four-booking")] = car1.CarriageID
	bm.saveStoreLocked(st2)
	bm.mu.Unlock()
	advReset := bm.AdvanceCarriage("four-booking", uid, "预约专列测试", "🍵", false)
	if ok, _ := advReset["ok"].(bool); !ok {
		t.Fatalf("expected settled cycle advance to roll over to Carriage 1, got %v", advReset)
	}
	resetCar := advReset["carriage"].(ClientBookingCarriage)
	if resetCar.CarriageNumber != 1 {
		t.Fatalf("expected rollover back to Carriage 1 after 06:00 settlement, got #%d", resetCar.CarriageNumber)
	}
}

func TestSecurityHardeningPoCs(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.AuthorizedPhones = append(db.AuthorizedPhones, "13800138000")
		db.Profiles["u-sec"] = &UserProfile{
			ID:           "u-sec",
			Phone:        "13800138000",
			Name:         "安全校验",
			Password:     hashPasswordGo("123456"),
			Coins:        1000,
			SessionToken: "tok-sec-valid",
		}
		return true
	})

	// 1. Security headers present and X-Frame-Options NOT set
	hReq := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	hRec := httptest.NewRecorder()
	handler.ServeHTTP(hRec, hReq)
	if hRec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("expected X-Content-Type-Options: nosniff header")
	}
	if hRec.Header().Get("X-Frame-Options") != "" {
		t.Fatalf("X-Frame-Options must not be set inside AI Studio iframe")
	}

	// 2. Oversized JSON payload returns HTTP 413
	huge := strings.Repeat("a", 300*1024)
	bigReq := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(`{"phone":"`+huge+`"}`))
	bigReq.Header.Set("Content-Type", "application/json")
	bigRec := httptest.NewRecorder()
	handler.ServeHTTP(bigRec, bigReq)
	if bigRec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized login payload, got %d", bigRec.Code)
	}

	// 3. Login brute-force lockout returns HTTP 429 after 8 failed password attempts
	for i := 0; i < 8; i++ {
		lReq := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(`{"phone":"13800138000","password":"wrong1"}`))
		lReq.RemoteAddr = "198.51.100.77:54321"
		lReq.Header.Set("Content-Type", "application/json")
		lRec := httptest.NewRecorder()
		handler.ServeHTTP(lRec, lReq)
		if lRec.Code != http.StatusOK || !strings.Contains(lRec.Body.String(), `"success":false`) {
			t.Fatalf("attempt %d expected JSON failure before lockout, got %d: %s", i+1, lRec.Code, lRec.Body.String())
		}
	}
	lockedReq := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(`{"phone":"13800138000","password":"123456"}`))
	lockedReq.RemoteAddr = "198.51.100.77:54321"
	lockedReq.Header.Set("Content-Type", "application/json")
	lockedRec := httptest.NewRecorder()
	handler.ServeHTTP(lockedRec, lockedReq)
	if lockedRec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 brute-force lockout on 9th login attempt, got %d: %s", lockedRec.Code, lockedRec.Body.String())
	}

	// 4. WebSocket untrusted cross-origin rejected with 403
	wsReq := httptest.NewRequest(http.MethodGet, "/ws", nil)
	wsReq.Host = "example.com"
	wsReq.Header.Set("Origin", "https://evil-attacker.invalid")
	wsReq.Header.Set("Connection", "Upgrade")
	wsReq.Header.Set("Upgrade", "websocket")
	wsRec := httptest.NewRecorder()
	handler.ServeHTTP(wsRec, wsReq)
	if wsRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for untrusted WebSocket Origin, got %d", wsRec.Code)
	}

	// 5. Guest coin & rating clamping via presence_update
	gConn := &WSConn{id: "sock-guest-clamp", sendCh: make(chan wsFrame, 8)}
	pMsg, _ := json.Marshal(map[string]interface{}{
		"type":       "presence_update",
		"playerId":   "guest-rich",
		"playerName": "伪造高分游客",
		"coins":      9999999,
		"rating":     99999,
	})
	hub.handleMessage(gConn, pMsg)
	hub.clientsMu.RLock()
	gp := hub.presence[gConn.id]
	hub.clientsMu.RUnlock()
	if gp == nil || gp.Coins == nil || *gp.Coins > 2000 || gp.Rating == nil || *gp.Rating > 2200 {
		t.Fatalf("expected guest coins<=2000 & rating<=2200, got %+v", gp)
	}

	// 6. Active seat hijacking prevention via scene_reconnect
	legitConn := &WSConn{id: "sock-legit-seat", sendCh: make(chan wsFrame, 8)}
	attackerConn := &WSConn{id: "sock-attacker-seat", sendCh: make(chan wsFrame, 8)}
	hub.clientsMu.Lock()
	hub.clients[legitConn.id] = legitConn
	hub.clients[attackerConn.id] = attackerConn
	hub.clientsMu.Unlock()

	hub.roomMu.Lock()
	hub.sceneRooms["ROOM-HIJACK"] = &SceneWaitingRoom{
		ID:         "ROOM-HIJACK",
		GameType:   "yansan",
		SceneMode:  "yansan-5-10",
		MaxPlayers: 4,
		Status:     "playing",
		Players: []ScenePlayer{
			{ID: "guest-victim", Name: "正常玩家", Seat: 0, SocketID: legitConn.id},
		},
	}
	hub.roomMu.Unlock()

	hub.handleSceneReconnect(attackerConn, map[string]interface{}{
		"roomId":     "ROOM-HIJACK",
		"playerId":   "guest-victim",
		"playerName": "正常玩家",
	})
	hub.roomMu.Lock()
	victimSock := hub.sceneRooms["ROOM-HIJACK"].Players[0].SocketID
	hub.roomMu.Unlock()
	if victimSock != legitConn.id {
		t.Fatalf("expected active socket %q protected from hijacking, got %q", legitConn.id, victimSock)
	}

	// 7. Unrecognized game_move action cannot mutate MoveCount or LastCombo
	bsMove := createDefaultBoardState("ROOM-BAD-MOVE", "yansan")
	bsMove.Phase = "playing"
	hub.roomMu.Lock()
	hub.rooms["ROOM-BAD-MOVE"] = &RoomState{
		ID:         "ROOM-BAD-MOVE",
		GameType:   "yansan",
		Status:     "playing",
		BoardState: bsMove,
		Players:    []ScenePlayer{{ID: "guest-victim", Seat: 0, SocketID: legitConn.id}},
	}
	hub.roomMu.Unlock()

	hub.handleGameMove(legitConn, map[string]interface{}{
		"roomId":  "ROOM-BAD-MOVE",
		"action":  "forged_win_inject",
		"payload": map[string]interface{}{"cards": []string{"fake"}},
	})
	if hub.rooms["ROOM-BAD-MOVE"].MoveCount != 0 || bsMove.LastCombo != nil {
		t.Fatalf("expected unrecognized game_move action ignored without mutating room state")
	}
}

func TestSceneReconnectDiscoveryAndCrossDeviceLogin(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.AuthorizedPhones = append(db.AuthorizedPhones, "13900139000", "13900139001")
		db.Profiles["u-disc"] = &UserProfile{
			ID:           "u-disc",
			Phone:        "13900139000",
			Name:         "发现测试",
			Password:     hashPasswordGo("123456"),
			Coins:        5000,
			SessionToken: "tok-disc-1",
		}
		db.Profiles["u-cross"] = &UserProfile{
			ID:           "u-cross",
			Phone:        "13900139001",
			Name:         "跨端玩家",
			Password:     hashPasswordGo("123456"),
			Coins:        5000,
			SessionToken: "tok-old-device",
		}
		return true
	})

	readMessages := func(c *WSConn) []map[string]interface{} {
		var out []map[string]interface{}
		for {
			select {
			case f := <-c.sendCh:
				var m map[string]interface{}
				if json.Unmarshal(f.data, &m) == nil {
					out = append(out, m)
				}
			default:
				return out
			}
		}
	}

	// 1. discoveryOnly prioritizes unfinished sceneRoom over finished sceneRoom
	hub.roomMu.Lock()
	hub.sceneRooms["SCENE-FIN"] = &SceneWaitingRoom{
		ID:         "SCENE-FIN",
		GameType:   "yansan",
		SceneMode:  "yansan-5-10",
		MaxPlayers: 4,
		Status:     "finished",
		Players:    []ScenePlayer{{ID: "u-disc", Name: "发现测试", Seat: 1}},
	}
	hub.sceneRooms["SCENE-LIVE"] = &SceneWaitingRoom{
		ID:         "SCENE-LIVE",
		GameType:   "shisanshui",
		SceneMode:  "four-realtime",
		MaxPlayers: 4,
		Status:     "playing",
		Players:    []ScenePlayer{{ID: "u-disc", Name: "发现测试", Seat: 2, IsDisconnected: true, IsAutoManaged: true}},
	}
	hub.rooms["SCENE-LIVE"] = &RoomState{
		ID:         "SCENE-LIVE",
		GameType:   "shisanshui",
		SceneMode:  "four-realtime",
		Status:     "playing",
		BoardState: &AuthoritativeBoardState{Phase: "playing"},
		Players:    []ScenePlayer{{ID: "u-disc", Name: "发现测试", Seat: 2, IsDisconnected: true, IsAutoManaged: true}},
	}
	hub.roomMu.Unlock()

	cDisc := &WSConn{id: "sock-disc", sendCh: make(chan wsFrame, 16)}
	hub.clientsMu.Lock()
	hub.clients[cDisc.id] = cDisc
	hub.presence[cDisc.id] = &ClientPresenceInfo{SocketID: cDisc.id, GameType: "lobby", LastSeen: nowMs()}
	hub.clientsMu.Unlock()

	hub.handleSceneReconnect(cDisc, map[string]interface{}{
		"roomId":        "",
		"discoveryOnly": true,
		"playerId":      "u-disc",
		"playerName":    "发现测试",
		"sessionToken":  "tok-disc-1",
	})
	msgs := readMessages(cDisc)
	var ack map[string]interface{}
	for _, m := range msgs {
		if m["type"] == "scene_reconnect_ack" {
			ack = m
			break
		}
	}
	if ack == nil || ack["failed"] == true {
		t.Fatalf("expected successful scene_reconnect_ack for SCENE-LIVE, got %+v", ack)
	}
	rmObj, _ := ack["room"].(map[string]interface{})
	if rmObj == nil || rmObj["id"] != "SCENE-LIVE" {
		t.Fatalf("expected unfinished SCENE-LIVE to be prioritized, got %+v", rmObj)
	}
	if ack["assignedPlayerId"] != "u-disc" || int(ack["assignedSeat"].(float64)) != 2 {
		t.Fatalf("expected assignedPlayerId=u-disc assignedSeat=2, got %+v", ack)
	}

	// 2. When SCENE-LIVE ends, discoveryOnly does not pull user into finished SCENE-FIN,
	//    and DOES discover an unfinished custom RM-* room.
	hub.roomMu.Lock()
	delete(hub.sceneRooms, "SCENE-LIVE")
	delete(hub.rooms, "SCENE-LIVE")
	hub.roomMu.Unlock()

	hub.handleSceneReconnect(cDisc, map[string]interface{}{
		"roomId":        "",
		"discoveryOnly": true,
		"playerId":      "u-disc",
		"sessionToken":  "tok-disc-1",
	})
	msgs = readMessages(cDisc)
	if len(msgs) == 0 || msgs[0]["failed"] != true || msgs[0]["discoveryOnly"] != true {
		t.Fatalf("expected failed discoveryOnly ack when only finished room remains, got %+v", msgs)
	}

	hub.roomMu.Lock()
	hub.rooms["RM-CUSTOM-99"] = &RoomState{
		ID:         "RM-CUSTOM-99",
		Title:      "私密定制局",
		GameType:   "mahjong",
		SceneMode:  "hongzhong-6",
		MaxPlayers: 4,
		Status:     "playing",
		BoardState: &AuthoritativeBoardState{Phase: "playing"},
		Players:    []ScenePlayer{{ID: "u-disc", Name: "发现测试", Seat: 3, IsDisconnected: true, IsAutoManaged: true}},
	}
	hub.roomMu.Unlock()

	hub.handleSceneReconnect(cDisc, map[string]interface{}{
		"roomId":        "",
		"discoveryOnly": true,
		"playerId":      "u-disc",
		"sessionToken":  "tok-disc-1",
	})
	msgs = readMessages(cDisc)
	var rmAck map[string]interface{}
	for _, m := range msgs {
		if m["type"] == "scene_reconnect_ack" {
			rmAck = m
			break
		}
	}
	if rmAck == nil || rmAck["failed"] == true {
		t.Fatalf("expected discoveryOnly to recover custom RM-CUSTOM-99, got %+v", rmAck)
	}
	if rmMap, _ := rmAck["room"].(map[string]interface{}); rmMap == nil || rmMap["id"] != "RM-CUSTOM-99" {
		t.Fatalf("expected room id RM-CUSTOM-99, got %+v", rmMap)
	}

	// 3. Cross-device login immediately revokes old WS with session_revoked while keeping active match seat,
	//    so the newly logged-in device immediately reclaims the unfinished match.
	cOld := &WSConn{
		id:                  "sock-device-a",
		authenticatedUserID: "u-cross",
		userID:              "u-cross",
		sceneRoomID:         "SCENE-CROSS",
		scenePlayerID:       "u-cross",
		sendCh:              make(chan wsFrame, 16),
	}
	hub.clientsMu.Lock()
	hub.clients[cOld.id] = cOld
	hub.presence[cOld.id] = &ClientPresenceInfo{SocketID: cOld.id, PlayerID: "u-cross", GameType: "yansan", SceneMode: "yansan-5-10", LastSeen: nowMs()}
	hub.clientsMu.Unlock()

	hub.roomMu.Lock()
	hub.sceneRooms["SCENE-CROSS"] = &SceneWaitingRoom{
		ID:         "SCENE-CROSS",
		GameType:   "yansan",
		SceneMode:  "yansan-5-10",
		MaxPlayers: 4,
		Status:     "playing",
		Players:    []ScenePlayer{{ID: "u-cross", Name: "跨端玩家", Seat: 0, SocketID: cOld.id}},
	}
	hub.rooms["SCENE-CROSS"] = &RoomState{
		ID:         "SCENE-CROSS",
		GameType:   "yansan",
		SceneMode:  "yansan-5-10",
		Status:     "playing",
		BoardState: &AuthoritativeBoardState{Phase: "playing"},
		Players:    []ScenePlayer{{ID: "u-cross", Name: "跨端玩家", Seat: 0, SocketID: cOld.id}},
	}
	hub.roomMu.Unlock()

	loginReq := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(`{"phone":"13900139001","password":"123456"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginRec := httptest.NewRecorder()
	handler.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("expected 200 login on Device B, got %d: %s", loginRec.Code, loginRec.Body.String())
	}
	var loginResp map[string]interface{}
	if err := json.Unmarshal(loginRec.Body.Bytes(), &loginResp); err != nil || loginResp["success"] != true {
		t.Fatalf("expected login success, got %s", loginRec.Body.String())
	}
	newToken, _ := loginResp["sessionToken"].(string)
	if newToken == "" || newToken == "tok-old-device" {
		t.Fatalf("expected fresh sessionToken on Device B login, got %q", newToken)
	}

	oldMsgs := readMessages(cOld)
	foundRevoked := false
	for _, m := range oldMsgs {
		if m["type"] == "session_revoked" && m["sessionExpired"] == true {
			foundRevoked = true
			break
		}
	}
	if !foundRevoked {
		t.Fatalf("expected old device socket to receive session_revoked immediately on Device B login, got %+v", oldMsgs)
	}

	hub.clientsMu.RLock()
	_, oldStillTracked := hub.clients[cOld.id]
	hub.clientsMu.RUnlock()
	if oldStillTracked {
		t.Fatalf("expected old device socket removed from hub.clients")
	}

	hub.roomMu.Lock()
	seatAfterKick := hub.sceneRooms["SCENE-CROSS"].Players[0]
	hub.roomMu.Unlock()
	if !seatAfterKick.IsDisconnected || !seatAfterKick.IsAutoManaged || seatAfterKick.SocketID != "" {
		t.Fatalf("expected active match seat preserved as disconnected/auto-managed, got %+v", seatAfterKick)
	}

	// Device B opens a new WS and probes via discoveryOnly
	cNew := &WSConn{id: "sock-device-b", sendCh: make(chan wsFrame, 16)}
	hub.clientsMu.Lock()
	hub.clients[cNew.id] = cNew
	hub.presence[cNew.id] = &ClientPresenceInfo{SocketID: cNew.id, GameType: "lobby", LastSeen: nowMs()}
	hub.clientsMu.Unlock()

	hub.handleSceneReconnect(cNew, map[string]interface{}{
		"roomId":        "",
		"discoveryOnly": true,
		"playerId":      "u-cross",
		"playerName":    "跨端玩家",
		"sessionToken":  newToken,
	})
	newMsgs := readMessages(cNew)
	var crossAck map[string]interface{}
	for _, m := range newMsgs {
		if m["type"] == "scene_reconnect_ack" {
			crossAck = m
			break
		}
	}
	if crossAck == nil || crossAck["failed"] == true {
		t.Fatalf("expected Device B to recover unfinished SCENE-CROSS match, got %+v", crossAck)
	}
	hub.roomMu.Lock()
	seatReclaimed := hub.sceneRooms["SCENE-CROSS"].Players[0]
	hub.roomMu.Unlock()
	if seatReclaimed.IsDisconnected || seatReclaimed.IsAutoManaged || seatReclaimed.SocketID != cNew.id {
		t.Fatalf("expected Device B socket %q to reclaim active seat cleanly, got %+v", cNew.id, seatReclaimed)
	}
}

func TestTelegramStatusButtonAndBroadcastOverwrite(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	handler := setupRoutes(hub, tm)

	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles["u-admin"] = &UserProfile{
			ID:           "u-admin",
			Phone:        "13800138000",
			Name:         "管理员",
			IsAdmin:      true,
			Coins:        10000,
			SessionToken: "tok-admin-1",
		}
		db.AdminPhones = append(db.AdminPhones, "13800138000")
		return true
	})

	// 1. Keyboard replaces whitelist button with 📊 查看系统状态
	kb := buildTelegramAdminKeyboard()
	rows, _ := kb["keyboard"].([][]map[string]string)
	hasStatusBtn := false
	hasWhitelistBtn := false
	for _, row := range rows {
		for _, btn := range row {
			if btn["text"] == "📊 查看系统状态" {
				hasStatusBtn = true
			}
			if strings.Contains(btn["text"], "白名单") {
				hasWhitelistBtn = true
			}
		}
	}
	if !hasStatusBtn || hasWhitelistBtn {
		t.Fatalf("expected keyboard to have 📊 查看系统状态 and no whitelist button, got %+v", rows)
	}

	// 2. Clicking 📊 查看系统状态 invokes /status and returns real server status
	statusRes := tm.executeTelegramUpdate(hub, map[string]interface{}{
		"command": "📊 查看系统状态",
		"message": map[string]interface{}{
			"chat": map[string]interface{}{"id": "admin-chat-1"},
			"from": map[string]interface{}{"id": "admin-chat-1", "username": "admin"},
		},
	}, false)
	if !statusRes.Success || !strings.Contains(statusRes.Reply, "系统运行状态总览") || !strings.Contains(statusRes.Reply, "当前在线连接") {
		t.Fatalf("expected /status reply with system overview, got %+v", statusRes)
	}

	// 3. New full-server broadcasts overwrite previous announcements in DB & WS
	client := &WSConn{id: "sock-broadcast-watcher", sendCh: make(chan wsFrame, 16)}
	hub.clientsMu.Lock()
	hub.clients[client.id] = client
	hub.clientsMu.Unlock()

	readLastBroadcast := func() map[string]interface{} {
		var last map[string]interface{}
		for {
			select {
			case f := <-client.sendCh:
				var m map[string]interface{}
				if json.Unmarshal(f.data, &m) == nil && m["type"] == "chat_broadcast" {
					last = m
				}
			default:
				return last
			}
		}
	}

	res1 := tm.executeTelegramUpdate(hub, map[string]interface{}{
		"command": "/broadcast 第一条旧广播",
		"message": map[string]interface{}{
			"chat": map[string]interface{}{"id": "admin-chat-1"},
			"from": map[string]interface{}{"id": "admin-chat-1", "username": "admin"},
		},
	}, false)
	if !res1.Success {
		t.Fatalf("first broadcast failed: %+v", res1)
	}
	_ = readLastBroadcast()

	res2 := tm.executeTelegramUpdate(hub, map[string]interface{}{
		"command": "/broadcast 第二条最新广播",
		"message": map[string]interface{}{
			"chat": map[string]interface{}{"id": "admin-chat-1"},
			"from": map[string]interface{}{"id": "admin-chat-1", "username": "admin"},
		},
	}, false)
	if !res2.Success {
		t.Fatalf("second broadcast failed: %+v", res2)
	}
	wsMsg := readLastBroadcast()
	if wsMsg == nil || wsMsg["overwrite"] != true {
		t.Fatalf("expected overwrite=true on chat_broadcast, got %+v", wsMsg)
	}
	sm.WithDBRead(func(db *DatabaseSchema) {
		if len(db.SystemAnnouncements) != 1 || db.SystemAnnouncements[0].Text != "第二条最新广播" {
			t.Fatalf("expected only latest TG broadcast stored, got %+v", db.SystemAnnouncements)
		}
	})

	// 4. HTTP /api/admin/broadcast also overwrites previous broadcasts
	bReq := httptest.NewRequest(http.MethodPost, "/api/admin/broadcast", strings.NewReader(`{"text":"第三条API覆盖广播"}`))
	bReq.Header.Set("Content-Type", "application/json")
	bReq.Header.Set("Authorization", "Bearer tok-admin-1")
	bRec := httptest.NewRecorder()
	handler.ServeHTTP(bRec, bReq)
	if bRec.Code != http.StatusOK {
		t.Fatalf("expected 200 from /api/admin/broadcast, got %d: %s", bRec.Code, bRec.Body.String())
	}
	wsMsgAPI := readLastBroadcast()
	if wsMsgAPI == nil || wsMsgAPI["overwrite"] != true {
		t.Fatalf("expected overwrite=true on API broadcast, got %+v", wsMsgAPI)
	}
	sm.WithDBRead(func(db *DatabaseSchema) {
		if len(db.SystemAnnouncements) != 1 || db.SystemAnnouncements[0].Text != "第三条API覆盖广播" {
			t.Fatalf("expected only latest API broadcast stored, got %+v", db.SystemAnnouncements)
		}
	})
}

func TestMinEntry300AndContinueBelow50Blocked(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)

	// 1. All 3 games default/100-tier scenes require at least 300 coins
	for _, tc := range []struct {
		gt, mode string
		want     int
	}{
		{"yansan", "yansan-5-10", 300},
		{"yansan", "yansan-10-20", 300},
		{"yansan", "yansan-20-40", 500},
		{"yansan", "yansan-50-100", 1000},
		{"shisanshui", "four-realtime", 300},
		{"shisanshui", "four-booking", 300},
		{"shisanshui", "eight-realtime", 500},
		{"mahjong", "hongzhong-6", 300},
		{"mahjong", "hongzhong-10", 300},
		{"mahjong", "standard-6", 300},
		{"mahjong", "standard-10", 300},
		{"mahjong", "mahjong-20-40", 500},
	} {
		if got := getSceneRequiredCoins(tc.gt, tc.mode); got != tc.want {
			t.Fatalf("getSceneRequiredCoins(%s, %s) = %d, want %d", tc.gt, tc.mode, got, tc.want)
		}
	}

	// 2. Player with 250 coins (< 300) cannot join scene or custom room, nor enter booking (300 deposit)
	sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles["u-250"] = &UserProfile{ID: "u-250", Name: "低分甲", Phone: "13800138250", Coins: 250}
		db.Profiles["u-49"] = &UserProfile{ID: "u-49", Name: "破产乙", Phone: "13800138049", Coins: 49}
		db.Profiles["u-500"] = &UserProfile{ID: "u-500", Name: "富足丙", Phone: "13800138500", Coins: 500}
		db.BookingAuthorizedPhones = append(db.BookingAuthorizedPhones, "13800138250", "13800138049", "13800138500")
		return true
	})

	readMessageOfType := func(c *WSConn, wantType string) map[string]interface{} {
		var matched map[string]interface{}
		for {
			select {
			case f := <-c.sendCh:
				var m map[string]interface{}
				if json.Unmarshal(f.data, &m) == nil {
					if m["type"] == wantType {
						matched = m
					}
				}
			default:
				return matched
			}
		}
	}

	c250 := &WSConn{id: "sock-250", authenticatedUserID: "u-250", sendCh: make(chan wsFrame, 16)}
	c49 := &WSConn{id: "sock-49", authenticatedUserID: "u-49", sendCh: make(chan wsFrame, 16)}
	c500 := &WSConn{id: "sock-500", authenticatedUserID: "u-500", sendCh: make(chan wsFrame, 16)}
	hub.clientsMu.Lock()
	hub.clients[c250.id] = c250
	hub.clients[c49.id] = c49
	hub.clients[c500.id] = c500
	hub.clientsMu.Unlock()

	hub.handleSceneJoin(c250, map[string]interface{}{
		"gameType":  "yansan",
		"sceneMode": "yansan-5-10",
		"player":    map[string]interface{}{"id": "u-250", "name": "低分甲"},
	})
	if m := readMessageOfType(c250, "scene_join_rejected"); m == nil || m["reason"] != "insufficient_coins" {
		t.Fatalf("expected 250-coin player rejected from yansan-5-10 (300 entry), got %+v", m)
	}

	// Custom room created by 500-coin player rejects 49-coin and 250-coin joiners
	hub.handleRoomCreate(c500, map[string]interface{}{
		"gameType":   "mahjong",
		"sceneMode":  "hongzhong-6",
		"playerId":   "u-500",
		"playerName": "富足丙",
	})
	if c500.sceneRoomID == "" {
		t.Fatalf("expected 500-coin user to create room")
	}
	hub.handleRoomJoin(c49, map[string]interface{}{
		"roomId":     c500.sceneRoomID,
		"playerId":   "u-49",
		"playerName": "破产乙",
	})
	if m := readMessageOfType(c49, "room_join_rejected"); m == nil || m["reason"] != "insufficient_coins" {
		t.Fatalf("expected 49-coin player rejected from room join, got %+v", m)
	}

	// 3. Seated player whose coins drop below 50 cannot click ready for next round in realtime rooms
	hub.roomMu.Lock()
	hub.sceneRooms["rm-ready-test"] = &SceneWaitingRoom{
		ID:         "rm-ready-test",
		GameType:   "yansan",
		SceneMode:  "yansan-5-10",
		Status:     "finished",
		MaxPlayers: 4,
		Players: []ScenePlayer{
			{ID: "u-49", UserID: "u-49", Name: "破产乙", Coins: 49, Seat: 0, SocketID: c49.id},
			{ID: "u-500", UserID: "u-500", Name: "富足丙", Coins: 500, Seat: 1, SocketID: c500.id},
		},
	}
	hub.roomMu.Unlock()

	hub.handleScenePlayerReady(c49, map[string]interface{}{
		"roomId":   "rm-ready-test",
		"playerId": "u-49",
		"isReady":  true,
	}, "scene_player_ready")
	if m := readMessageOfType(c49, "scene_ready_rejected"); m == nil || m["reason"] != "insufficient_coins" {
		t.Fatalf("expected <50-coin player blocked from ready next round, got %+v", m)
	}

	// 4. Booking train requires 300 deposit on initial entry (<300 blocked),
	//    but once deposit is paid (even if remaining balance < 50), PickTable & AdvanceCarriage are allowed!
	sel := bm.SelectSeat("four-booking", "u-250", "低分甲", "👑", "东", "", 0)
	if ok, _ := sel["ok"].(bool); ok {
		t.Fatalf("expected 250-coin user blocked from booking initial entry (300 deposit)")
	}
	// User with 320 coins enters booking -> deducts 300 deposit leaving 20 coins (<50) -> PickTable and AdvanceCarriage still work!
	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles["u-320"] = &UserProfile{ID: "u-320", Name: "押金玩家", Phone: "13800138320", Coins: 320}
		db.BookingAuthorizedPhones = append(db.BookingAuthorizedPhones, "13800138320")
		return true
	})
	stEnter := bm.GetState("four-booking", "u-320", "押金玩家", "👑", "", 0)
	if ok, _ := stEnter["ok"].(bool); !ok {
		t.Fatalf("expected 320-coin authorized player to enter booking, got %+v", stEnter)
	}
	sm.WithDBRead(func(db *DatabaseSchema) {
		if db.Profiles["u-320"].Coins != 20 {
			t.Fatalf("expected 300 deposit deducted leaving 20 coins (<50), got %d", db.Profiles["u-320"].Coins)
		}
	})
	pk := bm.PickTable("four-booking", "u-320", "押金玩家", "👑", "", 0, 2)
	if ok, _ := pk["ok"].(bool); !ok {
		t.Fatalf("expected <50-coin booking player with paid deposit to continue PickTable, got %+v", pk)
	}
	adv := bm.AdvanceCarriage("four-booking", "u-320", "押金玩家", "👑", true)
	if ok, _ := adv["ok"].(bool); !ok {
		t.Fatalf("expected <50-coin booking player with paid deposit to AdvanceCarriage, got %+v", adv)
	}
}

func TestBookingAuthDepositNegativeSettlementAndBotButtons(t *testing.T) {
	sm := newIsolatedTestStorage(t)
	bm := newBookingManager(sm)
	hub := newHub(sm, bm)
	tm := newTelegramManager()
	_ = setupRoutes(hub, tm)

	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles["u-admin"] = &UserProfile{
			ID:           "u-admin",
			Phone:        "13800138000",
			Name:         "管理员",
			IsAdmin:      true,
			Coins:        10000,
			SessionToken: "tok-admin-bk",
		}
		db.AdminPhones = append(db.AdminPhones, "13800138000")
		db.Profiles["u-lose"] = &UserProfile{
			ID:           "u-lose",
			Phone:        "13800138111",
			Name:         "负分测试甲",
			Coins:        300,
			SessionToken: "tok-lose",
		}
		db.Profiles["u-win"] = &UserProfile{
			ID:           "u-win",
			Phone:        "13800138222",
			Name:         "赢分测试乙",
			Coins:        300,
			SessionToken: "tok-win",
		}
		return true
	})

	// 1. Both eight-booking and four-booking require 300 deposit
	if got := getSceneRequiredCoins("shisanshui", "eight-booking"); got != 300 {
		t.Fatalf("expected eight-booking required coins = 300, got %d", got)
	}
	if got := getSceneRequiredCoins("shisanshui", "four-booking"); got != 300 {
		t.Fatalf("expected four-booking required coins = 300, got %d", got)
	}

	// 2. Telegram keyboard contains 🎫 授权预约场 and 🚫 撤销预约场 buttons
	kb := buildTelegramAdminKeyboard()
	rows, _ := kb["keyboard"].([][]map[string]string)
	hasAuthBtn, hasRevokeBtn := false, false
	for _, row := range rows {
		for _, btn := range row {
			if btn["text"] == "🎫 授权预约场" {
				hasAuthBtn = true
			}
			if btn["text"] == "🚫 撤销预约场" {
				hasRevokeBtn = true
			}
		}
	}
	if !hasAuthBtn || !hasRevokeBtn {
		t.Fatalf("expected 🎫 授权预约场 and 🚫 撤销预约场 in admin keyboard, got %+v", rows)
	}

	// 3. Unauthorized user is rejected from booking mode even with 300 coins
	unauthRes := bm.GetState("four-booking", "u-lose", "负分测试甲", "👑", "", 0)
	if ok, _ := unauthRes["ok"].(bool); ok || unauthRes["reason"] != "booking_unauthorized" {
		t.Fatalf("expected unauthorized player blocked with reason=booking_unauthorized, got %+v", unauthRes)
	}

	// 4. Bot admin authorizes via button pending flow and /bookingauth command
	watcher := &WSConn{id: "sock-auth-watch", authenticatedUserID: "u-lose", sendCh: make(chan wsFrame, 16)}
	hub.clientsMu.Lock()
	hub.clients[watcher.id] = watcher
	hub.clientsMu.Unlock()

	btnRes := tm.executeTelegramUpdate(hub, map[string]interface{}{
		"command": "🎫 授权预约场",
		"message": map[string]interface{}{
			"chat": map[string]interface{}{"id": "admin-chat-bk"},
			"from": map[string]interface{}{"id": "admin-chat-bk", "username": "admin"},
		},
	}, false)
	if !btnRes.Success || !strings.Contains(btnRes.Reply, "授权预约场手机号") {
		t.Fatalf("expected prompt after clicking 🎫 授权预约场, got %+v", btnRes)
	}
	inputRes := tm.executeTelegramUpdate(hub, map[string]interface{}{
		"command": "13800138111",
		"message": map[string]interface{}{
			"chat": map[string]interface{}{"id": "admin-chat-bk"},
			"from": map[string]interface{}{"id": "admin-chat-bk", "username": "admin"},
		},
	}, false)
	if !inputRes.Success || !strings.Contains(inputRes.Reply, "预约场授权开通成功") || !strings.Contains(inputRes.Reply, "已授权") {
		t.Fatalf("expected phone 13800138111 authorized via pending flow, got %+v", inputRes)
	}

	cmdRes := tm.executeTelegramUpdate(hub, map[string]interface{}{
		"command": "/bookingauth 13800138222",
		"message": map[string]interface{}{
			"chat": map[string]interface{}{"id": "admin-chat-bk"},
			"from": map[string]interface{}{"id": "admin-chat-bk", "username": "admin"},
		},
	}, false)
	if !cmdRes.Success || !strings.Contains(cmdRes.Reply, "13800138222") {
		t.Fatalf("expected /bookingauth 13800138222 to succeed, got %+v", cmdRes)
	}

	// Verify watcher received live booking_auth_updated WS notification
	gotAuthWS := false
	for {
		select {
		case f := <-watcher.sendCh:
			if strings.Contains(string(f.data), `"type":"booking_auth_updated"`) && strings.Contains(string(f.data), `"bookingAuthorized":true`) {
				gotAuthWS = true
			}
		default:
			goto doneDrainAuth
		}
	}
doneDrainAuth:
	if !gotAuthWS {
		t.Fatalf("expected watcher to receive booking_auth_updated WS event")
	}

	// 5. Authorized user enters booking -> 300 deposit deducted once (300 -> 0); subsequent actions work with 0 coins
	stLose := bm.GetState("four-booking", "u-lose", "负分测试甲", "👑", "", 0)
	if ok, _ := stLose["ok"].(bool); !ok {
		t.Fatalf("expected authorized u-lose to enter booking, got %+v", stLose)
	}
	sm.WithDBRead(func(db *DatabaseSchema) {
		if db.Profiles["u-lose"].Coins != 0 {
			t.Fatalf("expected u-lose coins=0 after 300 deposit deduction, got %d", db.Profiles["u-lose"].Coins)
		}
	})
	// Re-fetching state, picking table, advancing carriage with 0 coins does NOT double-deduct or fail <50 check
	stLose2 := bm.GetState("four-booking", "u-lose", "负分测试甲", "👑", "", 0)
	if ok, _ := stLose2["ok"].(bool); !ok {
		t.Fatalf("expected repeated GetState with 0 coins to succeed, got %+v", stLose2)
	}
	if pk0 := bm.PickTable("four-booking", "u-lose", "负分测试甲", "👑", "", 0, 3); pk0["ok"] != true {
		t.Fatalf("expected PickTable with 0 coins to succeed in booking, got %+v", pk0)
	}
	if adv0 := bm.AdvanceCarriage("four-booking", "u-lose", "负分测试甲", "👑", true); adv0["ok"] != true {
		t.Fatalf("expected AdvanceCarriage with 0 coins to succeed in booking, got %+v", adv0)
	}

	// 6. 06:00 settlement uses the 300 deposit and lets loser go negative while winner gets full payout
	// Set up an isolated deterministic store with 300 deposits held for u-lose & u-win
	pastMs := nowMs() - 25*3600*1000
	var loseCar *ServerMultiBookingCarriage
	var winCar *ServerMultiBookingCarriage
	// Hand that strongly loses (2,3,4... scattered) vs hand that strongly wins (4 Aces + straight flush/full house)
	weakHand := BookingSubmittedHand{
		Front: []Card{makeTestCard("w1", 2, "♠"), makeTestCard("w2", 5, "♥"), makeTestCard("w3", 8, "♣")},
		Mid:   []Card{makeTestCard("w4", 3, "♦"), makeTestCard("w5", 6, "♠"), makeTestCard("w6", 9, "♥"), makeTestCard("w7", 11, "♣"), makeTestCard("w8", 13, "♦")},
		Back:  []Card{makeTestCard("w9", 4, "♣"), makeTestCard("w10", 7, "♦"), makeTestCard("w11", 10, "♠"), makeTestCard("w12", 12, "♥"), makeTestCard("w13", 14, "♣")},
	}
	strongHand := BookingSubmittedHand{
		Front: []Card{makeTestCard("s1", 14, "♠"), makeTestCard("s2", 14, "♥"), makeTestCard("s3", 14, "♣")},
		Mid:   []Card{makeTestCard("s4", 13, "♠"), makeTestCard("s5", 13, "♥"), makeTestCard("s6", 13, "♣"), makeTestCard("s7", 12, "♠"), makeTestCard("s8", 12, "♥")},
		Back:  []Card{makeTestCard("s9", 10, "♠"), makeTestCard("s10", 11, "♠"), makeTestCard("s11", 12, "♠"), makeTestCard("s12", 13, "♠"), makeTestCard("s13", 14, "♠")},
	}
	weakMidOpp := weakHand
	// Construct 20 settled tables inside one carriage so u-lose loses heavily (> 300 points total)
	loseTables := make([]*ServerMultiBookingTable, 0, 20)
	winTables := make([]*ServerMultiBookingTable, 0, 20)
	for ti := 1; ti <= 20; ti++ {
		loseTables = append(loseTables, &ServerMultiBookingTable{
			TableIndex: ti,
			SeatSubmissions: map[string]ServerTableSeatSubmission{
				"东": {PlayerID: "u-lose", PlayerName: "负分测试甲", PlayerSeat: "东", SubmittedAt: pastMs, PlayerHand: weakHand},
				"南": {PlayerID: "npc-1", PlayerName: "对手1", PlayerSeat: "南", SubmittedAt: pastMs, PlayerHand: strongHand},
				"西": {PlayerID: "npc-2", PlayerName: "对手2", PlayerSeat: "西", SubmittedAt: pastMs, PlayerHand: strongHand},
				"北": {PlayerID: "npc-3", PlayerName: "对手3", PlayerSeat: "北", SubmittedAt: pastMs, PlayerHand: strongHand},
			},
		})
		winTables = append(winTables, &ServerMultiBookingTable{
			TableIndex: ti,
			SeatSubmissions: map[string]ServerTableSeatSubmission{
				"东": {PlayerID: "u-win", PlayerName: "赢分测试乙", PlayerSeat: "东", SubmittedAt: pastMs, PlayerHand: strongHand},
				"南": {PlayerID: "npc-4", PlayerName: "对手4", PlayerSeat: "南", SubmittedAt: pastMs, PlayerHand: weakMidOpp},
				"西": {PlayerID: "npc-5", PlayerName: "对手5", PlayerSeat: "西", SubmittedAt: pastMs, PlayerHand: weakMidOpp},
				"北": {PlayerID: "npc-6", PlayerName: "对手6", PlayerSeat: "北", SubmittedAt: pastMs, PlayerHand: weakMidOpp},
			},
		})
	}
	loseCar = &ServerMultiBookingCarriage{
		CarriageID: "four-booking-lose-c1", CarriageNumber: 1, GroupIndex: 1, SceneMode: "four-booking",
		SeatOccupants:  map[string]*BookingSeatOccupant{"东": {Seat: "东", PlayerID: "u-lose", PlayerName: "负分测试甲"}},
		PlayerProgress: map[string]*ServerPlayerCarriageProgress{"u-lose": {PlayerID: "u-lose", SelectedSeat: "东"}},
		Tables:         loseTables,
	}
	winCar = &ServerMultiBookingCarriage{
		CarriageID: "four-booking-win-c1", CarriageNumber: 1, GroupIndex: 2, SceneMode: "four-booking",
		SeatOccupants:  map[string]*BookingSeatOccupant{"东": {Seat: "东", PlayerID: "u-win", PlayerName: "赢分测试乙"}},
		PlayerProgress: map[string]*ServerPlayerCarriageProgress{"u-win": {PlayerID: "u-win", SelectedSeat: "东"}},
		Tables:         winTables,
	}

	// Reset both wallets to 0 (simulating 300 deposit held) and put UserDeposits in store
	_ = sm.WithDBWrite(func(db *DatabaseSchema) bool {
		db.Profiles["u-lose"].Coins = 0
		db.Profiles["u-win"].Coins = 0
		return true
	})
	stSettle := &ServerBookingStore{
		Carriages: map[string]*ServerMultiBookingCarriage{
			loseCar.CarriageID: loseCar,
			winCar.CarriageID:  winCar,
		},
		UserSettlementHistory: map[string][]BookingSettlementRecord{},
		UserUnreadSettlements: map[string][]BookingSettlementRecord{},
		UserCurrentCarriage:   map[string]int{},
		UserCurrentCarriageID: map[string]string{},
		PredealtPool:          map[string][]PredealtCarriageUnit{},
		UserDeposits: map[string]*BookingDepositRecord{
			bookingUserModeKey("u-lose", "four-booking"): {UserID: "u-lose", SceneMode: "four-booking", Amount: 300, DeductedAt: pastMs},
			bookingUserModeKey("u-win", "four-booking"):  {UserID: "u-win", SceneMode: "four-booking", Amount: 300, DeductedAt: pastMs},
		},
	}

	notifs := run0600SweepLocked(bm, stSettle, "", "")
	if len(notifs) != 2 {
		t.Fatalf("expected 2 settlement notifications (u-lose, u-win), got %d", len(notifs))
	}

	var loseAfter, winAfter int
	sm.WithDBRead(func(db *DatabaseSchema) {
		loseAfter = db.Profiles["u-lose"].Coins
		winAfter = db.Profiles["u-win"].Coins
	})
	if loseAfter >= 0 {
		t.Fatalf("expected losing player balance to go negative when loss exceeds 300 deposit, got %d", loseAfter)
	}
	if winAfter <= 300 {
		t.Fatalf("expected winning player balance to include 300 deposit + winnings (>300), got %d", winAfter)
	}

	// Check settlement record includes depositAmount=300 and negative coinsDelta for loser
	loseHist := stSettle.UserSettlementHistory["u-lose"]
	if len(loseHist) != 1 || loseHist[0].DepositAmount != 300 || loseHist[0].CoinsDelta != 300+loseHist[0].NetScore {
		t.Fatalf("expected loser settlement record to reflect 300 deposit settlement, got %+v", loseHist)
	}

	// 7. Bot admin sees negative debt warning in /users and /findphone, and /addpoints tops up mathematically from negative
	findRes := tm.executeTelegramUpdate(hub, map[string]interface{}{
		"command": "/findphone 13800138111",
		"message": map[string]interface{}{
			"chat": map[string]interface{}{"id": "admin-chat-bk"},
			"from": map[string]interface{}{"id": "admin-chat-bk", "username": "admin"},
		},
	}, false)
	if !findRes.Success || !strings.Contains(findRes.Reply, "负分欠费") || !strings.Contains(findRes.Reply, "已授权进入预约场") {
		t.Fatalf("expected /findphone to show negative debt marker and booking auth status, got %+v", findRes)
	}
	usersRes := tm.executeTelegramUpdate(hub, map[string]interface{}{
		"command": "/users",
		"message": map[string]interface{}{
			"chat": map[string]interface{}{"id": "admin-chat-bk"},
			"from": map[string]interface{}{"id": "admin-chat-bk", "username": "admin"},
		},
	}, false)
	if !usersRes.Success || !strings.Contains(usersRes.Reply, "欠分待补") || !strings.Contains(usersRes.Reply, "🎫预约") {
		t.Fatalf("expected /users to show negative debt marker and booking badge, got %+v", usersRes)
	}

	// Top up u-lose by abs(loseAfter)+50 -> resulting balance must be +50
	topUpAmt := -loseAfter + 50
	addRes := tm.executeTelegramUpdate(hub, map[string]interface{}{
		"command": fmt.Sprintf("/addpoints 13800138111 %d", topUpAmt),
		"message": map[string]interface{}{
			"chat": map[string]interface{}{"id": "admin-chat-bk"},
			"from": map[string]interface{}{"id": "admin-chat-bk", "username": "admin"},
		},
	}, false)
	if !addRes.Success {
		t.Fatalf("expected /addpoints on negative balance to succeed, got %+v", addRes)
	}
	sm.WithDBRead(func(db *DatabaseSchema) {
		if db.Profiles["u-lose"].Coins != 50 {
			t.Fatalf("expected /addpoints from %d + %d = 50, got %d", loseAfter, topUpAmt, db.Profiles["u-lose"].Coins)
		}
	})

	// 8. Bot admin revokes booking access via 🚫 撤销预约场 button -> blocks re-entry
	revBtnRes := tm.executeTelegramUpdate(hub, map[string]interface{}{
		"command": "🚫 撤销预约场",
		"message": map[string]interface{}{
			"chat": map[string]interface{}{"id": "admin-chat-bk"},
			"from": map[string]interface{}{"id": "admin-chat-bk", "username": "admin"},
		},
	}, false)
	if !revBtnRes.Success || !strings.Contains(revBtnRes.Reply, "撤销预约场手机号") {
		t.Fatalf("expected revoke prompt, got %+v", revBtnRes)
	}
	revInputRes := tm.executeTelegramUpdate(hub, map[string]interface{}{
		"command": "13800138111",
		"message": map[string]interface{}{
			"chat": map[string]interface{}{"id": "admin-chat-bk"},
			"from": map[string]interface{}{"id": "admin-chat-bk", "username": "admin"},
		},
	}, false)
	if !revInputRes.Success || !strings.Contains(revInputRes.Reply, "已撤销") {
		t.Fatalf("expected phone 13800138111 booking auth revoked, got %+v", revInputRes)
	}
	if reCheck := bm.GetState("four-booking", "u-lose", "负分测试甲", "👑", "", 0); reCheck["ok"] == true || reCheck["reason"] != "booking_unauthorized" {
		t.Fatalf("expected revoked user blocked from booking re-entry, got %+v", reCheck)
	}
}



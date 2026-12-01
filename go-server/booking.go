package main

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// ==============================================================================
// Shisanshui Booking Train (十三张预约专列 有限10车厢共100局 & 每日06:00权威结算)
// ==============================================================================

const (
	bookingStoreFile               = "data/booking_carriages_v2.json"
	bookingMaxCarriages            = 10
	bookingTablesPerCarriage       = 10
	bookingMaxTablesTotal          = bookingMaxCarriages * bookingTablesPerCarriage
	bookingPointPerWater           = 1
	bookingDepositCoins            = 300
	bookingGraceWindowMs     int64 = 70000
)

var (
	bookingSeats4 = []string{"东", "南", "西", "北"}
	bookingSeats8 = []string{"东", "东南", "南", "西南", "西", "西北", "北", "东北"}
)

type BookingSubmittedHand struct {
	Front       []Card          `json:"front"`
	Mid         []Card          `json:"mid"`
	Back        []Card          `json:"back"`
	FrontLabel  string          `json:"frontLabel"`
	MidLabel    string          `json:"midLabel"`
	BackLabel   string          `json:"backLabel"`
	SpecialHand *SSSSpecialHand `json:"specialHand,omitempty"`
}

type BookingSeatOccupant struct {
	Seat           string `json:"seat"`
	PlayerID       string `json:"playerId"`
	PlayerName     string `json:"playerName"`
	Avatar         string `json:"avatar,omitempty"`
	SelectedAt     int64  `json:"selectedAt"`
	SubmittedCount int    `json:"submittedCount"`
}

type BookingOpponentSummary struct {
	OppSeat         int    `json:"oppSeat"`
	SeatLabel       string `json:"seatLabel"`
	OppName         string `json:"oppName"`
	IsRealPlayer    bool   `json:"isRealPlayer"`
	FrontLabel      string `json:"frontLabel"`
	MidLabel        string `json:"midLabel"`
	BackLabel       string `json:"backLabel"`
	FrontCards      []Card `json:"frontCards,omitempty"`
	MidCards        []Card `json:"midCards,omitempty"`
	BackCards       []Card `json:"backCards,omitempty"`
	SpecialHandName string `json:"specialHandName,omitempty"`
	FinalWater      int    `json:"finalWater"`
	IsShot          bool   `json:"isShot"`
	ShotBy          bool   `json:"shotBy"`
	IsFoulOpp       bool   `json:"isFoulOpp"`
}

type BookingTableSettlement struct {
	IsSettled          bool                     `json:"isSettled"`
	TotalWater         int                      `json:"totalWater"`
	NetScore           int                      `json:"netScore"`
	IsGrandSlam        bool                     `json:"isGrandSlam"`
	OpponentsBreakdown []interface{}            `json:"opponentsBreakdown"`
	OpponentSummaries  []BookingOpponentSummary `json:"opponentSummaries,omitempty"`
	SettledAt          int64                    `json:"settledAt,omitempty"`
}

type ServerTableSeatSubmission struct {
	PlayerID          string                  `json:"playerId"`
	PlayerName        string                  `json:"playerName"`
	Avatar            string                  `json:"avatar,omitempty"`
	PlayerSeat        string                  `json:"playerSeat"`
	PlayerHand        BookingSubmittedHand    `json:"playerHand"`
	SubmittedAt       int64                   `json:"submittedAt"`
	GraceFor0600Cycle string                  `json:"graceFor0600Cycle,omitempty"`
	SettledCycleKey   string                  `json:"settledCycleKey,omitempty"`
	Settlement        *BookingTableSettlement `json:"settlement,omitempty"`
}

type ServerMultiBookingTable struct {
	TableIndex      int                                  `json:"tableIndex"`
	TableName       string                               `json:"tableName"`
	TableDeckSeed   string                               `json:"tableDeckSeed"`
	SeatCards       map[string][]Card                    `json:"seatCards"`
	SeatSubmissions map[string]ServerTableSeatSubmission `json:"seatSubmissions"`
}

type ServerPlayerCarriageProgress struct {
	PlayerID                string                          `json:"playerId"`
	PlayerName              string                          `json:"playerName"`
	Avatar                  string                          `json:"avatar,omitempty"`
	SelectedSeat            string                          `json:"selectedSeat"`
	UnplayedTableIndices    []int                           `json:"unplayedTableIndices"`
	CurrentActiveTableIndex *int                            `json:"currentActiveTableIndex"`
	IsCompleted             bool                            `json:"isCompleted"`
	CompletedAt             int64                           `json:"completedAt,omitempty"`
	SettledCycleKey         string                          `json:"settledCycleKey,omitempty"`
	SimulationCache         map[int]*BookingTableSettlement `json:"simulationCache,omitempty"`
}

type PredealtTableHands struct {
	TableIndex    int               `json:"tableIndex"`
	TableName     string            `json:"tableName"`
	TableDeckSeed string            `json:"tableDeckSeed"`
	SeatCards     map[string][]Card `json:"seatCards"`
}

type PredealtCarriageUnit struct {
	PredealtID string               `json:"predealtId"`
	Seq        int                  `json:"seq"`
	SceneMode  string               `json:"sceneMode"`
	CreatedAt  int64                `json:"createdAt"`
	Tables     []PredealtTableHands `json:"tables"`
}

type ServerMultiBookingCarriage struct {
	CarriageID     string                                   `json:"carriageId"`
	PredealtID     string                                   `json:"predealtId,omitempty"`
	CarriageNumber int                                      `json:"carriageNumber"`
	GroupIndex     int                                      `json:"groupIndex"`
	SceneMode      string                                   `json:"sceneMode"`
	CreatedAt      int64                                    `json:"createdAt"`
	SeatOccupants  map[string]*BookingSeatOccupant          `json:"seatOccupants"`
	PlayerProgress map[string]*ServerPlayerCarriageProgress `json:"playerProgress"`
	Tables         []*ServerMultiBookingTable               `json:"tables"`
}

type BookingTableSummaryItem struct {
	TableIndex      int    `json:"tableIndex"`
	PlayerSeat      string `json:"playerSeat"`
	TotalWater      int    `json:"totalWater"`
	SpecialHandName string `json:"specialHandName,omitempty"`
}

type BookingSettlementRecord struct {
	ID                 string                    `json:"id"`
	DateStr            string                    `json:"dateStr"`
	SceneMode          string                    `json:"sceneMode"`
	CarriageID         string                    `json:"carriageId,omitempty"`
	CarriageNumber     int                       `json:"carriageNumber"`
	SettledTablesCount int                       `json:"settledTablesCount"`
	TotalWater         int                       `json:"totalWater"`
	NetScore           int                       `json:"netScore"`
	DepositAmount      int                       `json:"depositAmount,omitempty"`
	CoinsDelta         int                       `json:"coinsDelta,omitempty"`
	BalanceAfter       *int                      `json:"balanceAfter,omitempty"`
	SettledAt          int64                     `json:"settledAt"`
	IsSimulation       bool                      `json:"isSimulation"`
	SettledCycleKey    string                    `json:"settledCycleKey,omitempty"`
	CoinsCredited      bool                      `json:"coinsCredited,omitempty"`
	TablesSummary      []BookingTableSummaryItem `json:"tablesSummary"`
}

type BookingDepositRecord struct {
	UserID     string `json:"userId"`
	SceneMode  string `json:"sceneMode"`
	Amount     int    `json:"amount"`
	DeductedAt int64  `json:"deductedAt"`
	CarriageID string `json:"carriageId,omitempty"`
}

type bookingDepositNotice struct {
	UserID    string `json:"userId"`
	SceneMode string `json:"sceneMode"`
	Amount    int    `json:"amount"`
	Coins     int    `json:"coins"`
	Phone     string `json:"phone,omitempty"`
	Username  string `json:"username,omitempty"`
	Name      string `json:"name,omitempty"`
	Rating    int    `json:"rating,omitempty"`
	Level     int    `json:"level,omitempty"`
}

type ServerBookingStore struct {
	Version               int                                    `json:"version"`
	UpdatedAt             int64                                  `json:"updatedAt"`
	Carriages             map[string]*ServerMultiBookingCarriage `json:"carriages"`
	UserCurrentCarriage   map[string]int                         `json:"userCurrentCarriage"`
	UserCurrentCarriageID map[string]string                      `json:"userCurrentCarriageId"`
	UserDeposits          map[string]*BookingDepositRecord       `json:"userDeposits,omitempty"`
	UserSettlementHistory map[string][]BookingSettlementRecord   `json:"userSettlementHistory"`
	UserUnreadSettlements map[string][]BookingSettlementRecord   `json:"userUnreadSettlements"`
	PredealtPool          map[string][]PredealtCarriageUnit      `json:"predealtPool"`
	PredealtSeq           map[string]int                         `json:"predealtSeq"`
}

// Client-facing projected table / carriage views (matches shisanshuiBookingTrain.ts)
type ClientBookingTable struct {
	TableIndex                  int                     `json:"tableIndex"`
	TableName                   string                  `json:"tableName"`
	IsSubmitted                 bool                    `json:"isSubmitted"`
	SubmittedAt                 int64                   `json:"submittedAt,omitempty"`
	PlayerSeat                  string                  `json:"playerSeat"`
	PlayerHand                  *BookingSubmittedHand   `json:"playerHand,omitempty"`
	TableDeckSeed               string                  `json:"tableDeckSeed"`
	SeatCards                   map[string][]Card       `json:"seatCards"`
	Settlement                  *BookingTableSettlement `json:"settlement,omitempty"`
	RealOpponentsSubmittedSeats []string                `json:"realOpponentsSubmittedSeats,omitempty"`
	SettledCycleKey             string                  `json:"settledCycleKey,omitempty"`
	GraceFor0600Cycle           string                  `json:"graceFor0600Cycle,omitempty"`
}

type ClientBookingCarriage struct {
	CarriageID              string                          `json:"carriageId,omitempty"`
	PredealtID              string                          `json:"predealtId,omitempty"`
	CarriageNumber          int                             `json:"carriageNumber"`
	MaxCarriages            int                             `json:"maxCarriages,omitempty"`
	MaxTablesTotal          int                             `json:"maxTablesTotal,omitempty"`
	IsLastCarriage          bool                            `json:"isLastCarriage,omitempty"`
	GroupIndex              int                             `json:"groupIndex,omitempty"`
	SceneMode               string                          `json:"sceneMode"`
	SelectedSeat            *string                         `json:"selectedSeat"`
	Tables                  []ClientBookingTable            `json:"tables"`
	UnplayedTableIndices    []int                           `json:"unplayedTableIndices"`
	CurrentActiveTableIndex *int                            `json:"currentActiveTableIndex"`
	IsCompleted             bool                            `json:"isCompleted"`
	CompletedAt             int64                           `json:"completedAt,omitempty"`
	SeatOccupants           map[string]*BookingSeatOccupant `json:"seatOccupants,omitempty"`
	SettledCycleKey         string                          `json:"settledCycleKey,omitempty"`
}

type BookingSettledNotification struct {
	UserID string                  `json:"userId"`
	Coins  int                     `json:"coins"`
	Delta  int                     `json:"delta"`
	Rating int                     `json:"rating"`
	Level  int                     `json:"level"`
	Stats  map[string]GameStat     `json:"stats,omitempty"`
	Record BookingSettlementRecord `json:"record"`
}

type BookingManager struct {
	mu          sync.Mutex
	storage     *StorageManager
	cachedStore *ServerBookingStore
}

func newBookingManager(sm *StorageManager) *BookingManager {
	return &BookingManager{storage: sm}
}

func normalizeBookingSceneMode(raw string) string {
	if raw == "eight-booking" {
		return "eight-booking"
	}
	return "four-booking"
}

func getBookingSeats(sceneMode string) []string {
	if sceneMode == "eight-booking" {
		return bookingSeats8
	}
	return bookingSeats4
}

func buildBookingCarriageID(sceneMode string, carriageNumber, groupIndex int) string {
	return sceneMode + "_car_" + itoa(carriageNumber) + "_g" + itoa(groupIndex)
}

func bookingUserModeKey(userID, sceneMode string) string {
	return userID + "::" + sceneMode
}

func defaultBookingStore() *ServerBookingStore {
	return &ServerBookingStore{
		Version:               3,
		UpdatedAt:             nowMs(),
		Carriages:             map[string]*ServerMultiBookingCarriage{},
		UserCurrentCarriage:   map[string]int{},
		UserCurrentCarriageID: map[string]string{},
		UserDeposits:          map[string]*BookingDepositRecord{},
		UserSettlementHistory: map[string][]BookingSettlementRecord{},
		UserUnreadSettlements: map[string][]BookingSettlementRecord{},
		PredealtPool: map[string][]PredealtCarriageUnit{
			"four-booking":  {},
			"eight-booking": {},
		},
		PredealtSeq: map[string]int{
			"four-booking":  0,
			"eight-booking": 0,
		},
	}
}

func (bm *BookingManager) loadStoreLocked() *ServerBookingStore {
	if bm.cachedStore != nil {
		return bm.cachedStore
	}
	storePath := resolveDataPath(bookingStoreFile)
	for _, cand := range []string{storePath, storePath + ".bak"} {
		raw, err := os.ReadFile(cand)
		if err != nil {
			continue
		}
		var st ServerBookingStore
		if err := json.Unmarshal(raw, &st); err == nil {
			if st.Carriages == nil {
				st.Carriages = map[string]*ServerMultiBookingCarriage{}
			}
			if st.UserCurrentCarriage == nil {
				st.UserCurrentCarriage = map[string]int{}
			}
			if st.UserCurrentCarriageID == nil {
				st.UserCurrentCarriageID = map[string]string{}
			}
			if st.UserDeposits == nil {
				st.UserDeposits = map[string]*BookingDepositRecord{}
			}
			if st.UserSettlementHistory == nil {
				st.UserSettlementHistory = map[string][]BookingSettlementRecord{}
			}
			if st.UserUnreadSettlements == nil {
				st.UserUnreadSettlements = map[string][]BookingSettlementRecord{}
			}
			if st.PredealtPool == nil {
				st.PredealtPool = map[string][]PredealtCarriageUnit{}
			}
			if st.PredealtPool["four-booking"] == nil {
				st.PredealtPool["four-booking"] = []PredealtCarriageUnit{}
			}
			if st.PredealtPool["eight-booking"] == nil {
				st.PredealtPool["eight-booking"] = []PredealtCarriageUnit{}
			}
			if st.PredealtSeq == nil {
				st.PredealtSeq = map[string]int{"four-booking": 0, "eight-booking": 0}
			}
			bm.cachedStore = &st
			return bm.cachedStore
		}
	}
	bm.cachedStore = defaultBookingStore()
	return bm.cachedStore
}

func (bm *BookingManager) saveStoreLocked(st *ServerBookingStore) {
	bm.cachedStore = st
	st.Version = 3
	st.UpdatedAt = nowMs()
	storePath := resolveDataPath(bookingStoreFile)
	_ = os.MkdirAll(filepath.Dir(storePath), 0755)
	if _, err := os.Stat(storePath); err == nil {
		if old, err := os.ReadFile(storePath); err == nil {
			_ = os.WriteFile(storePath+".bak", old, 0644)
		}
	}
	raw, err := json.Marshal(st)
	if err != nil {
		return
	}
	tmp := storePath + ".tmp." + randomHex(3)
	if os.WriteFile(tmp, raw, 0644) == nil {
		_ = os.Rename(tmp, storePath)
	}
}

func generateCarriageTables(st *ServerBookingStore, sceneMode string) (string, []*ServerMultiBookingTable) {
	if st.PredealtSeq == nil {
		st.PredealtSeq = map[string]int{"four-booking": 0, "eight-booking": 0}
	}
	seq := st.PredealtSeq[sceneMode] + 1
	st.PredealtSeq[sceneMode] = seq
	seats := getBookingSeats(sceneMode)
	maxP := len(seats)

	tables := make([]*ServerMultiBookingTable, bookingTablesPerCarriage)
	for t := 0; t < bookingTablesPerCarriage; t++ {
		deal := createShisanshuiDeal(sceneMode, maxP)
		seatMap := map[string][]Card{}
		for idx, sl := range seats {
			seatMap[sl] = deal.SeatCards[idx]
		}
		tables[t] = &ServerMultiBookingTable{
			TableIndex:      t + 1,
			TableName:       "第 " + itoa(t+1) + " 桌",
			TableDeckSeed:   deal.DealID,
			SeatCards:       seatMap,
			SeatSubmissions: map[string]ServerTableSeatSubmission{},
		}
	}
	batchID := sceneMode + "-car-" + itoa(seq) + "-" + randomHex(3)
	return batchID, tables
}

func isCarriageFullySettledArchive(car *ServerMultiBookingCarriage) bool {
	if car == nil || len(car.PlayerProgress) == 0 {
		return false
	}
	for _, prog := range car.PlayerProgress {
		if prog == nil || prog.SettledCycleKey == "" {
			return false
		}
	}
	for _, tbl := range car.Tables {
		if tbl == nil {
			continue
		}
		for _, sub := range tbl.SeatSubmissions {
			if sub.SettledCycleKey == "" {
				return false
			}
		}
	}
	return true
}

func compactSettledBookingCarriagesLocked(st *ServerBookingStore) int {
	if st == nil {
		return 0
	}
	// Purge any legacy 50-carriage pre-dealt stockpiles immediately
	st.PredealtPool = map[string][]PredealtCarriageUnit{
		"four-booking":  {},
		"eight-booking": {},
	}
	prunedTables := 0
	for _, car := range st.Carriages {
		if !isCarriageFullySettledArchive(car) {
			continue
		}
		for _, tbl := range car.Tables {
			if tbl != nil && len(tbl.SeatCards) > 0 {
				tbl.SeatCards = nil
				prunedTables++
			}
		}
	}
	return prunedTables
}

func (bm *BookingManager) InitInventory() (int, int) {
	bm.mu.Lock()
	defer bm.mu.Unlock()
	st := bm.loadStoreLocked()
	compactSettledBookingCarriagesLocked(st)
	bm.saveStoreLocked(st)
	return 0, 0
}

func createCarriageEntity(st *ServerBookingStore, sceneMode string, carriageNumber, groupIndex int) *ServerMultiBookingCarriage {
	if carriageNumber < 1 {
		carriageNumber = 1
	} else if carriageNumber > bookingMaxCarriages {
		carriageNumber = bookingMaxCarriages
	}
	batchID, tables := generateCarriageTables(st, sceneMode)
	cid := buildBookingCarriageID(sceneMode, carriageNumber, groupIndex)
	car := &ServerMultiBookingCarriage{
		CarriageID:     cid,
		PredealtID:     batchID,
		CarriageNumber: carriageNumber,
		GroupIndex:     groupIndex,
		SceneMode:      sceneMode,
		CreatedAt:      nowMs(),
		SeatOccupants:  map[string]*BookingSeatOccupant{},
		PlayerProgress: map[string]*ServerPlayerCarriageProgress{},
		Tables:         tables,
	}
	st.Carriages[cid] = car
	return car
}

func isBookingCarriageStarted(car *ServerMultiBookingCarriage) bool {
	if car == nil {
		return false
	}
	for _, tbl := range car.Tables {
		if tbl != nil && len(tbl.SeatSubmissions) > 0 {
			return true
		}
	}
	return false
}

func isBookingCarriageCompletedAll(car *ServerMultiBookingCarriage) bool {
	if car == nil || len(car.SeatOccupants) == 0 {
		return false
	}
	for _, occ := range car.SeatOccupants {
		if occ == nil || occ.PlayerID == "" {
			continue
		}
		prog := car.PlayerProgress[occ.PlayerID]
		if prog == nil || !prog.IsCompleted {
			return false
		}
	}
	return true
}

func isCarriageSettledForAnyPlayer(car *ServerMultiBookingCarriage) bool {
	if car == nil {
		return false
	}
	for _, prog := range car.PlayerProgress {
		if prog != nil && prog.SettledCycleKey != "" {
			return true
		}
	}
	return false
}

func getOrAssignCarriageForUser(st *ServerBookingStore, sceneMode, userID string, requestedCarriageID string, requestedNum int, createFresh bool) *ServerMultiBookingCarriage {
	uKey := bookingUserModeKey(userID, sceneMode)
	if requestedNum > bookingMaxCarriages {
		requestedNum = bookingMaxCarriages
	}
	if requestedCarriageID != "" && !createFresh {
		if c, ok := st.Carriages[requestedCarriageID]; ok && c != nil && c.SceneMode == sceneMode {
			return c
		}
	}
	if !createFresh && requestedNum <= 0 {
		if cid := st.UserCurrentCarriageID[uKey]; cid != "" {
			if c, ok := st.Carriages[cid]; ok && c != nil && c.SceneMode == sceneMode {
				prog := c.PlayerProgress[userID]
				if prog == nil || prog.SettledCycleKey == "" {
					return c
				}
				// Previous carriage has been settled after 06:00 -> roll over cleanly to Carriage 1
				delete(st.UserCurrentCarriageID, uKey)
				st.UserCurrentCarriage[uKey] = 0
			}
		}
	}

	targetNum := requestedNum
	if targetNum <= 0 {
		if prev := st.UserCurrentCarriage[uKey]; prev > 0 {
			targetNum = prev
		} else {
			targetNum = 1
		}
	}
	if targetNum > bookingMaxCarriages {
		targetNum = bookingMaxCarriages
	}

	if !createFresh {
		// Look for an unsettled carriage where user already has progress at targetNum
		for _, c := range st.Carriages {
			if c != nil && c.SceneMode == sceneMode && c.CarriageNumber == targetNum {
				if prog, has := c.PlayerProgress[userID]; has && prog != nil && prog.SettledCycleKey == "" {
					st.UserCurrentCarriage[uKey] = c.CarriageNumber
					st.UserCurrentCarriageID[uKey] = c.CarriageID
					return c
				}
			}
		}
	}

	seats := getBookingSeats(sceneMode)
	var candidates []*ServerMultiBookingCarriage
	for _, c := range st.Carriages {
		if c != nil && c.SceneMode == sceneMode && c.CarriageNumber == targetNum {
			candidates = append(candidates, c)
		}
	}
	sort.Slice(candidates, func(i, j int) bool {
		return candidates[i].GroupIndex < candidates[j].GroupIndex
	})

	maxGroup := 0
	var activeCandidates []*ServerMultiBookingCarriage
	for _, c := range candidates {
		if c.GroupIndex > maxGroup {
			maxGroup = c.GroupIndex
		}
		if isCarriageSettledForAnyPlayer(c) {
			continue
		}
		activeCandidates = append(activeCandidates, c)
		if createFresh {
			if _, has := c.PlayerProgress[userID]; has {
				continue
			}
		}
		if len(c.SeatOccupants) < len(seats) {
			if sceneMode == "eight-booking" || !isBookingCarriageStarted(c) {
				st.UserCurrentCarriage[uKey] = c.CarriageNumber
				st.UserCurrentCarriageID[uKey] = c.CarriageID
				return c
			}
		}
	}

	// Only reuse an active cohort if it still has seats or is open in current cycle
	if !createFresh && len(activeCandidates) > 0 {
		lastCar := activeCandidates[len(activeCandidates)-1]
		st.UserCurrentCarriage[uKey] = lastCar.CarriageNumber
		st.UserCurrentCarriageID[uKey] = lastCar.CarriageID
		return lastCar
	}

	car := createCarriageEntity(st, sceneMode, targetNum, maxGroup+1)
	st.UserCurrentCarriage[uKey] = car.CarriageNumber
	st.UserCurrentCarriageID[uKey] = car.CarriageID
	return car
}

func projectCarriageForUser(car *ServerMultiBookingCarriage, userID string, isSim bool) ClientBookingCarriage {
	prog := car.PlayerProgress[userID]
	var selectedSeat *string
	unplayed := []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}
	var activeIdx *int
	isCompleted := false
	var completedAt int64
	settledCycleKey := ""

	if prog != nil {
		if prog.SelectedSeat != "" {
			s := prog.SelectedSeat
			selectedSeat = &s
		}
		seatLabel := prog.SelectedSeat
		submittedMap := make(map[int]bool, len(car.Tables))
		if seatLabel != "" {
			for _, tbl := range car.Tables {
				if s, ok := tbl.SeatSubmissions[seatLabel]; ok && s.PlayerID == userID {
					submittedMap[tbl.TableIndex] = true
				}
			}
		}
		if prog.IsCompleted || len(submittedMap) >= len(car.Tables) {
			unplayed = []int{}
			isCompleted = true
			activeIdx = nil
		} else {
			filtered := make([]int, 0, len(car.Tables)-len(submittedMap))
			seen := make(map[int]bool, len(car.Tables))
			for _, idx := range prog.UnplayedTableIndices {
				if idx >= 1 && idx <= len(car.Tables) && !submittedMap[idx] && !seen[idx] {
					seen[idx] = true
					filtered = append(filtered, idx)
				}
			}
			if len(filtered) == 0 {
				for _, tbl := range car.Tables {
					if !submittedMap[tbl.TableIndex] {
						filtered = append(filtered, tbl.TableIndex)
					}
				}
			}
			unplayed = filtered
			if len(unplayed) == 0 {
				isCompleted = true
				activeIdx = nil
			} else {
				activeIdx = prog.CurrentActiveTableIndex
				if activeIdx != nil && submittedMap[*activeIdx] {
					activeIdx = nil
				}
			}
		}
		completedAt = prog.CompletedAt
		settledCycleKey = prog.SettledCycleKey
	}

	tables := make([]ClientBookingTable, len(car.Tables))
	for i, tbl := range car.Tables {
		seatLabel := ""
		if selectedSeat != nil {
			seatLabel = *selectedSeat
		}
		var sub *ServerTableSeatSubmission
		if seatLabel != "" {
			if s, ok := tbl.SeatSubmissions[seatLabel]; ok && s.PlayerID == userID {
				tmp := s
				sub = &tmp
			}
		}

		// Mask other seats' cards until submitted or settled
		projectedCards := map[string][]Card{}
		for sl, cards := range tbl.SeatCards {
			if seatLabel == sl || (sub != nil && sub.Settlement != nil) {
				projectedCards[sl] = cards
			} else {
				masked := make([]Card, len(cards))
				for idx := range cards {
					masked[idx] = Card{ID: "hidden-" + sl + "-" + itoa(idx), Label: "?", Suit: "?", Hidden: true}
				}
				projectedCards[sl] = masked
			}
		}

		var realOppSeats []string
		for sl := range tbl.SeatSubmissions {
			if sl != seatLabel {
				realOppSeats = append(realOppSeats, sl)
			}
		}

		var stl *BookingTableSettlement
		if sub != nil && sub.Settlement != nil {
			stl = sub.Settlement
		} else if isSim && prog != nil && prog.SimulationCache != nil {
			if simStl, ok := prog.SimulationCache[tbl.TableIndex]; ok {
				stl = simStl
			}
		}

		ct := ClientBookingTable{
			TableIndex:                  tbl.TableIndex,
			TableName:                   tbl.TableName,
			IsSubmitted:                 sub != nil,
			PlayerSeat:                  seatLabel,
			TableDeckSeed:               tbl.TableDeckSeed,
			SeatCards:                   projectedCards,
			Settlement:                  stl,
			RealOpponentsSubmittedSeats: realOppSeats,
		}
		if sub != nil {
			ct.SubmittedAt = sub.SubmittedAt
			hCopy := sub.PlayerHand
			ct.PlayerHand = &hCopy
			ct.SettledCycleKey = sub.SettledCycleKey
			ct.GraceFor0600Cycle = sub.GraceFor0600Cycle
		}
		tables[i] = ct
	}

	return ClientBookingCarriage{
		CarriageID:              car.CarriageID,
		PredealtID:              car.PredealtID,
		CarriageNumber:          car.CarriageNumber,
		MaxCarriages:            bookingMaxCarriages,
		MaxTablesTotal:          bookingMaxTablesTotal,
		IsLastCarriage:          car.CarriageNumber >= bookingMaxCarriages,
		GroupIndex:              car.GroupIndex,
		SceneMode:               car.SceneMode,
		SelectedSeat:            selectedSeat,
		Tables:                  tables,
		UnplayedTableIndices:    unplayed,
		CurrentActiveTableIndex: activeIdx,
		IsCompleted:             isCompleted,
		CompletedAt:             completedAt,
		SeatOccupants:           car.SeatOccupants,
		SettledCycleKey:         settledCycleKey,
	}
}

func buildArchivedCarriages(st *ServerBookingStore, sceneMode, userID, activeCid string) []ClientBookingCarriage {
	var list []ClientBookingCarriage
	for _, car := range st.Carriages {
		if car == nil || car.SceneMode != sceneMode || car.CarriageID == activeCid {
			continue
		}
		if _, has := car.PlayerProgress[userID]; has {
			list = append(list, projectCarriageForUser(car, userID, false))
		}
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].CarriageNumber > list[j].CarriageNumber
	})
	return list
}

func settleSingleBookingTableForUser(car *ServerMultiBookingCarriage, tbl *ServerMultiBookingTable, userID string, sub ServerTableSeatSubmission) BookingTableSettlement {
	seats := getBookingSeats(car.SceneMode)
	preps := make([]sssPlayerPrep, 0, len(seats))
	isReal := make([]bool, len(seats))
	seatLabels := make([]string, len(seats))
	myIdx := -1

	for idx, sl := range seats {
		seatLabels[idx] = sl
		if sl == sub.PlayerSeat {
			myIdx = idx
			isReal[idx] = true
			preps = append(preps, prepareSSSPlayer(idx, sub.PlayerName, ShisanshuiSubmission{
				Seat:      idx,
				RawTiers:  &SSSRawTiers{Front: sub.PlayerHand.Front, Mid: sub.PlayerHand.Mid, Back: sub.PlayerHand.Back, SpecialHand: sub.PlayerHand.SpecialHand},
				IsSpecial: sub.PlayerHand.SpecialHand != nil,
			}))
		} else if oppSub, ok := tbl.SeatSubmissions[sl]; ok {
			isReal[idx] = true
			preps = append(preps, prepareSSSPlayer(idx, oppSub.PlayerName, ShisanshuiSubmission{
				Seat:      idx,
				RawTiers:  &SSSRawTiers{Front: oppSub.PlayerHand.Front, Mid: oppSub.PlayerHand.Mid, Back: oppSub.PlayerHand.Back, SpecialHand: oppSub.PlayerHand.SpecialHand},
				IsSpecial: oppSub.PlayerHand.SpecialHand != nil,
			}))
		} else {
			cards := tbl.SeatCards[sl]
			lay := autoArrangeThirteen(cards)
			preps = append(preps, prepareSSSPlayer(idx, "守擂 AI ("+sl+")", ShisanshuiSubmission{
				Seat:      idx,
				RawTiers:  &SSSRawTiers{Front: lay.Head, Mid: lay.Mid, Back: lay.Tail, SpecialHand: lay.SpecialHand},
				IsSpecial: lay.SpecialHand != nil,
			}))
		}
	}

	if myIdx < 0 {
		return BookingTableSettlement{}
	}
	results := settleAllSSSPlayers(preps, bookingPointPerWater)
	myRes := results[myIdx]

	var oppSummaries []BookingOpponentSummary
	for _, m := range myRes.Matchups {
		oppIdx := m.AgainstSeat
		oppPrep := preps[oppIdx]
		spName := ""
		if oppPrep.specialHand != nil {
			spName = oppPrep.specialHand.Name
		}
		oppSummaries = append(oppSummaries, BookingOpponentSummary{
			OppSeat:         oppIdx,
			SeatLabel:       seatLabels[oppIdx],
			OppName:         oppPrep.name,
			IsRealPlayer:    isReal[oppIdx],
			FrontLabel:      oppPrep.headEval.DetailLabel,
			MidLabel:        oppPrep.midEval.DetailLabel,
			BackLabel:       oppPrep.tailEval.DetailLabel,
			FrontCards:      oppPrep.head,
			MidCards:        oppPrep.mid,
			BackCards:       oppPrep.tail,
			SpecialHandName: spName,
			FinalWater:      m.NetWater,
			IsShot:          m.IsShot,
			ShotBy:          m.ShotBy,
			IsFoulOpp:       oppPrep.isFoul,
		})
	}

	return BookingTableSettlement{
		IsSettled:          true,
		TotalWater:         myRes.TotalWater,
		NetScore:           myRes.ScoreDelta,
		IsGrandSlam:        myRes.IsGrandSlam,
		OpponentsBreakdown: []interface{}{},
		OpponentSummaries:  oppSummaries,
		SettledAt:          nowMs(),
	}
}

func getLatest0600CycleCutoff(now time.Time) (cycleKey string, cutoffMs int64, dateStr string) {
	t := now.In(shanghaiZone)
	cutoff := time.Date(t.Year(), t.Month(), t.Day(), 6, 0, 0, 0, shanghaiZone)
	if t.Before(cutoff) {
		cutoff = cutoff.AddDate(0, 0, -1)
	}
	return cutoff.Format("2006-01-02") + "_0600", cutoff.UnixMilli(), cutoff.Format("2006-01-02")
}

func isInBookingGraceWindow(now time.Time) bool {
	_, cutoffMs, _ := getLatest0600CycleCutoff(now)
	nowMillis := now.In(shanghaiZone).UnixMilli()
	return nowMillis >= cutoffMs && nowMillis-cutoffMs < bookingGraceWindowMs
}

func checkBookingUserAuthorized(storage *StorageManager, userID string) (bool, string) {
	if storage == nil {
		return true, ""
	}
	if userID == "" || userID == "guest" {
		return false, "请先使用已授权手机号登录后再进入预约场（需由 Bot 管理员授权）"
	}
	ok := false
	errMsg := "您的手机号尚未获得 Bot 管理员授权进入预约场，请联系管理员授权"
	storage.WithDBRead(func(db *DatabaseSchema) {
		prof := db.Profiles[userID]
		if prof == nil {
			errMsg = "未找到您的账号信息，请联系 Bot 管理员授权手机号"
			return
		}
		if prof.IsBanned {
			errMsg = "该账号已被封禁，无法进入预约场"
			return
		}
		if !isBookingAuthorizedPhone(db, prof.Phone) {
			errMsg = "您的手机号尚未获得 Bot 管理员授权进入预约场，请联系管理员在 Bot 中授权手机号"
			return
		}
		ok = true
		errMsg = ""
	})
	return ok, errMsg
}

func ensureBookingDepositLocked(
	bm *BookingManager,
	st *ServerBookingStore,
	sceneMode, userID, carriageID string,
) (*bookingDepositNotice, string, string) {
	if bm == nil || bm.storage == nil {
		return nil, "", ""
	}
	if okAuth, authMsg := checkBookingUserAuthorized(bm.storage, userID); !okAuth {
		return nil, "booking_unauthorized", authMsg
	}
	if st.UserDeposits == nil {
		st.UserDeposits = map[string]*BookingDepositRecord{}
	}
	uModeKey := bookingUserModeKey(userID, sceneMode)
	if existing := st.UserDeposits[uModeKey]; existing != nil && existing.Amount > 0 {
		return nil, "", ""
	}

	var notice *bookingDepositNotice
	var errCode, errMsg string
	_ = bm.storage.WithDBWrite(func(db *DatabaseSchema) bool {
		prof := db.Profiles[userID]
		if prof == nil {
			errCode = "booking_unauthorized"
			errMsg = "未找到您的账号信息，请联系 Bot 管理员授权手机号"
			return false
		}
		if prof.IsBanned {
			errCode = "booking_unauthorized"
			errMsg = "该账号已被封禁，无法进入预约场"
			return false
		}
		if !isBookingAuthorizedPhone(db, prof.Phone) {
			errCode = "booking_unauthorized"
			errMsg = "您的手机号尚未获得 Bot 管理员授权进入预约场，请联系管理员在 Bot 中授权手机号"
			return false
		}
		if prof.Coins < bookingDepositCoins {
			errCode = "insufficient_coins"
			errMsg = "进入预约场需扣除 " + itoa(bookingDepositCoins) + " 积分作押金（您当前仅有 " + itoa(prof.Coins) + " 分，积分不足）"
			return false
		}

		prof.Coins = addCoinsAllowNegative(prof.Coins, -bookingDepositCoins)
		now := nowMs()
		prof.UpdatedAt = now
		modeLabel := "四人预约场"
		if sceneMode == "eight-booking" {
			modeLabel = "八人预约场"
		}
		recordServerPointsTx(db, prof.ID, "booking_deposit", "进入十三张"+modeLabel+"扣除押金", -bookingDepositCoins, prof.Coins)
		appendAdminLog(db, "BOOKING_DEPOSIT", "System", prof.Name,
			"进入"+modeLabel+"扣除 "+itoa(bookingDepositCoins)+" 积分作押金（余 "+itoa(prof.Coins)+" 分）", -bookingDepositCoins)

		st.UserDeposits[uModeKey] = &BookingDepositRecord{
			UserID:     userID,
			SceneMode:  sceneMode,
			Amount:     bookingDepositCoins,
			DeductedAt: now,
			CarriageID: carriageID,
		}
		notice = &bookingDepositNotice{
			UserID:    prof.ID,
			SceneMode: sceneMode,
			Amount:    bookingDepositCoins,
			Coins:     prof.Coins,
			Phone:     maskPhoneDisplay(prof.Phone),
			Username:  maskPhoneDisplay(prof.Username),
			Name:      prof.Name,
			Rating:    prof.Rating,
			Level:     prof.Level,
		}
		return true
	})

	return notice, errCode, errMsg
}

func autoAssignBookingSeatLocked(
	bm *BookingManager,
	st *ServerBookingStore,
	sceneMode, userID, playerName, avatar, reqCid string,
	reqNum int,
	createFresh bool,
) (*ServerMultiBookingCarriage, *bookingDepositNotice, string, string) {
	if okAuth, authMsg := checkBookingUserAuthorized(bm.storage, userID); !okAuth {
		return nil, nil, "booking_unauthorized", authMsg
	}
	car := getOrAssignCarriageForUser(st, sceneMode, userID, reqCid, reqNum, createFresh)
	if car == nil || userID == "" {
		return car, nil, "", ""
	}
	if playerName == "" {
		playerName = "茶客"
	}
	if avatar == "" {
		avatar = "👑"
	}

	if prog := car.PlayerProgress[userID]; prog != nil && prog.SelectedSeat != "" {
		var depNotice *bookingDepositNotice
		if prog.SettledCycleKey == "" {
			var errCode, errMsg string
			depNotice, errCode, errMsg = ensureBookingDepositLocked(bm, st, sceneMode, userID, car.CarriageID)
			if errMsg != "" {
				return car, nil, errCode, errMsg
			}
		}
		submittedCount := 0
		unplayed := make([]int, 0, len(car.Tables))
		for _, tbl := range car.Tables {
			if sub, ok := tbl.SeatSubmissions[prog.SelectedSeat]; ok && sub.PlayerID == userID {
				submittedCount++
			} else {
				unplayed = append(unplayed, tbl.TableIndex)
			}
		}
		if len(unplayed) == 0 {
			prog.IsCompleted = true
			prog.UnplayedTableIndices = []int{}
			prog.CurrentActiveTableIndex = nil
		} else {
			prog.UnplayedTableIndices = unplayed
			validActive := false
			if prog.CurrentActiveTableIndex != nil {
				for _, idx := range unplayed {
					if idx == *prog.CurrentActiveTableIndex {
						validActive = true
						break
					}
				}
			}
			if !validActive {
				chosen := unplayed[cryptoIntn(len(unplayed))]
				prog.CurrentActiveTableIndex = &chosen
			}
		}
		if occ := car.SeatOccupants[prog.SelectedSeat]; occ == nil || occ.PlayerID == "" {
			car.SeatOccupants[prog.SelectedSeat] = &BookingSeatOccupant{
				Seat:           prog.SelectedSeat,
				PlayerID:       userID,
				PlayerName:     playerName,
				Avatar:         avatar,
				SelectedAt:     nowMs(),
				SubmittedCount: submittedCount,
			}
		}
		return car, depNotice, "", ""
	}

	seats := getBookingSeats(sceneMode)
	if len(car.SeatOccupants) >= len(seats) || (sceneMode != "eight-booking" && isBookingCarriageStarted(car)) {
		car = getOrAssignCarriageForUser(st, sceneMode, userID, "", car.CarriageNumber, true)
	}

	depNotice, errCode, errMsg := ensureBookingDepositLocked(bm, st, sceneMode, userID, car.CarriageID)
	if errMsg != "" {
		return car, nil, errCode, errMsg
	}

	freeSeats := make([]string, 0, len(seats))
	for _, s := range seats {
		if occ, taken := car.SeatOccupants[s]; !taken || occ == nil || occ.PlayerID == "" || occ.PlayerID == userID {
			freeSeats = append(freeSeats, s)
		}
	}
	if len(freeSeats) == 0 {
		car = getOrAssignCarriageForUser(st, sceneMode, userID, "", car.CarriageNumber, true)
		freeSeats = append(freeSeats, seats...)
	}

	seat := freeSeats[cryptoIntn(len(freeSeats))]
	unplayed := make([]int, 0, len(car.Tables))
	for _, tbl := range car.Tables {
		unplayed = append(unplayed, tbl.TableIndex)
	}
	if len(unplayed) == 0 {
		unplayed = []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}
	}
	firstTbl := unplayed[cryptoIntn(len(unplayed))]

	car.PlayerProgress[userID] = &ServerPlayerCarriageProgress{
		PlayerID:                userID,
		PlayerName:              playerName,
		Avatar:                  avatar,
		SelectedSeat:            seat,
		UnplayedTableIndices:    unplayed,
		CurrentActiveTableIndex: &firstTbl,
	}
	car.SeatOccupants[seat] = &BookingSeatOccupant{
		Seat:           seat,
		PlayerID:       userID,
		PlayerName:     playerName,
		Avatar:         avatar,
		SelectedAt:     nowMs(),
		SubmittedCount: 0,
	}
	return car, depNotice, "", ""
}

func run0600SweepLocked(bm *BookingManager, st *ServerBookingStore, onlyUserID string, forceIncludeGraceUserID string) []BookingSettledNotification {
	now := time.Now().In(shanghaiZone)
	nowMillis := now.UnixMilli()
	cycleKey, cutoffMs, dateStr := getLatest0600CycleCutoff(now)

	type pendingUserCarriage struct {
		userID string
		car    *ServerMultiBookingCarriage
		tables []*ServerMultiBookingTable
	}
	var toSettle []pendingUserCarriage

	for _, car := range st.Carriages {
		if car == nil {
			continue
		}
		for uid, prog := range car.PlayerProgress {
			if prog == nil || prog.SelectedSeat == "" {
				continue
			}
			if onlyUserID != "" && uid != onlyUserID {
				continue
			}

			occ := car.SeatOccupants[prog.SelectedSeat]
			joinedBeforeCutoff := occ != nil && occ.PlayerID == uid && occ.SelectedAt > 0 && occ.SelectedAt < cutoffMs
			hasSubBeforeCutoff := false
			hasGraceSubForCycle := false
			hasUnsubmitted := false
			for _, tbl := range car.Tables {
				sub, ok := tbl.SeatSubmissions[prog.SelectedSeat]
				if !ok || sub.PlayerID != uid {
					hasUnsubmitted = true
					continue
				}
				if sub.SettledCycleKey == "" {
					if sub.SubmittedAt < cutoffMs {
						hasSubBeforeCutoff = true
					}
					if sub.GraceFor0600Cycle == cycleKey {
						hasGraceSubForCycle = true
					}
				}
			}

			shouldAutoHost := hasUnsubmitted &&
				prog.SettledCycleKey != cycleKey &&
				(joinedBeforeCutoff || hasSubBeforeCutoff || hasGraceSubForCycle) &&
				((nowMillis-cutoffMs >= bookingGraceWindowMs) || (forceIncludeGraceUserID != "" && uid == forceIncludeGraceUserID))

			if shouldAutoHost {
				pName := prog.PlayerName
				if pName == "" && occ != nil && occ.PlayerName != "" {
					pName = occ.PlayerName
				}
				if pName == "" {
					pName = "茶客"
				}
				av := prog.Avatar
				if av == "" && occ != nil && occ.Avatar != "" {
					av = occ.Avatar
				}
				if av == "" {
					av = "👑"
				}
				for _, tbl := range car.Tables {
					if sub, ok := tbl.SeatSubmissions[prog.SelectedSeat]; ok && sub.PlayerID == uid {
						continue
					}
					dealt := tbl.SeatCards[prog.SelectedSeat]
					if len(dealt) != 13 {
						continue
					}
					lay := autoArrangeThirteen(dealt)
					hEval := evaluate3CardTier(lay.Head)
					mEval := evaluate5CardTier(lay.Mid)
					tEval := evaluate5CardTier(lay.Tail)
					hand := BookingSubmittedHand{
						Front:       lay.Head,
						Mid:         lay.Mid,
						Back:        lay.Tail,
						FrontLabel:  hEval.Name,
						MidLabel:    mEval.Name,
						BackLabel:   tEval.Name,
						SpecialHand: lay.SpecialHand,
					}
					tbl.SeatSubmissions[prog.SelectedSeat] = ServerTableSeatSubmission{
						PlayerID:          uid,
						PlayerName:        pName,
						Avatar:            av,
						PlayerSeat:        prog.SelectedSeat,
						PlayerHand:        hand,
						SubmittedAt:       nowMillis,
						GraceFor0600Cycle: cycleKey,
					}
				}
				prog.UnplayedTableIndices = []int{}
				prog.CurrentActiveTableIndex = nil
				prog.IsCompleted = true
				if prog.CompletedAt == 0 {
					prog.CompletedAt = nowMillis
				}
				if occ != nil {
					occ.SubmittedCount = len(car.Tables)
				}
			}

			var eligible []*ServerMultiBookingTable
			for _, tbl := range car.Tables {
				sub, ok := tbl.SeatSubmissions[prog.SelectedSeat]
				if !ok || sub.PlayerID != uid || sub.SettledCycleKey != "" {
					continue
				}
				if sub.SubmittedAt < cutoffMs {
					eligible = append(eligible, tbl)
				} else if forceIncludeGraceUserID != "" && uid == forceIncludeGraceUserID {
					eligible = append(eligible, tbl)
				} else if sub.GraceFor0600Cycle == cycleKey && nowMillis-cutoffMs >= bookingGraceWindowMs {
					eligible = append(eligible, tbl)
				}
			}
			if len(eligible) > 0 {
				toSettle = append(toSettle, pendingUserCarriage{userID: uid, car: car, tables: eligible})
			}
		}
	}

	if len(toSettle) == 0 {
		return nil
	}

	type precomputedTableResult struct {
		tbl    *ServerMultiBookingTable
		sub    ServerTableSeatSubmission
		det    BookingTableSettlement
		spName string
	}
	type precomputedUserCarriage struct {
		item      pendingUserCarriage
		prog      *ServerPlayerCarriageProgress
		results   []precomputedTableResult
		summaries []BookingTableSummaryItem
		totalW    int
		totalNet  int
	}

	prepared := make([]precomputedUserCarriage, 0, len(toSettle))
	for _, item := range toSettle {
		prog := item.car.PlayerProgress[item.userID]
		if prog == nil {
			continue
		}
		pc := precomputedUserCarriage{
			item: item,
			prog: prog,
		}
		for _, tbl := range item.tables {
			sub := tbl.SeatSubmissions[prog.SelectedSeat]
			det := settleSingleBookingTableForUser(item.car, tbl, item.userID, sub)
			spName := ""
			if sub.PlayerHand.SpecialHand != nil {
				spName = sub.PlayerHand.SpecialHand.Name
			}
			pc.totalW += det.TotalWater
			pc.totalNet += det.NetScore
			pc.results = append(pc.results, precomputedTableResult{
				tbl:    tbl,
				sub:    sub,
				det:    det,
				spName: spName,
			})
			pc.summaries = append(pc.summaries, BookingTableSummaryItem{
				TableIndex:      tbl.TableIndex,
				PlayerSeat:      sub.PlayerSeat,
				TotalWater:      det.TotalWater,
				SpecialHandName: spName,
			})
		}
		prepared = append(prepared, pc)
	}

	if len(prepared) == 0 {
		return nil
	}

	var notifications []BookingSettledNotification
	_ = bm.storage.WithDBWrite(func(db *DatabaseSchema) bool {
		dirty := false
		for _, pc := range prepared {
			item := pc.item
			prog := pc.prog
			totalW := pc.totalW
			totalNet := pc.totalNet
			summaries := pc.summaries

			for _, pr := range pc.results {
				sub := pr.sub
				det := pr.det
				sub.Settlement = &det
				sub.SettledCycleKey = cycleKey
				pr.tbl.SeatSubmissions[prog.SelectedSeat] = sub
			}
			prog.SettledCycleKey = cycleKey

			uModeKey := bookingUserModeKey(item.userID, item.car.SceneMode)
			depositApplied := 0
			if st.UserDeposits != nil {
				if dep := st.UserDeposits[uModeKey]; dep != nil && dep.Amount > 0 {
					depositApplied = dep.Amount
					delete(st.UserDeposits, uModeKey)
				}
			}
			coinsDelta := depositApplied + totalNet

			rec := BookingSettlementRecord{
				ID:                 "bk-" + itoa(int(nowMillis&0x7fffffff)) + "-" + randomHex(3),
				DateStr:            dateStr,
				SceneMode:          item.car.SceneMode,
				CarriageID:         item.car.CarriageID,
				CarriageNumber:     item.car.CarriageNumber,
				SettledTablesCount: len(item.tables),
				TotalWater:         totalW,
				NetScore:           totalNet,
				DepositAmount:      depositApplied,
				CoinsDelta:         coinsDelta,
				SettledAt:          nowMillis,
				IsSimulation:       false,
				SettledCycleKey:    cycleKey,
				CoinsCredited:      false,
				TablesSummary:      summaries,
			}

			if prof := db.Profiles[item.userID]; prof != nil {
				prof.Coins = addCoinsAllowNegative(prof.Coins, coinsDelta)
				balAfter := prof.Coins
				rec.BalanceAfter = &balAfter
				ratingDelta := int(math.Round(float64(totalW) * 1.2))
				prof.Rating += ratingDelta
				if prof.Rating < 1000 {
					prof.Rating = 1000
				}
				prof.Level = prof.Rating / 500
				if prof.Level < 1 {
					prof.Level = 1
				} else if prof.Level > 10 {
					prof.Level = 10
				}
				if prof.Stats == nil {
					prof.Stats = map[string]GameStat{}
				}
				stSSS := prof.Stats["shisanshui"]
				stSSS.Played += len(item.tables)
				if totalNet > 0 {
					wonTables := 0
					for _, tsItem := range summaries {
						if tsItem.TotalWater > 0 {
							wonTables++
						}
					}
					stSSS.Won += wonTables
					if totalNet > stSSS.HighestScore {
						stSSS.HighestScore = totalNet
					}
				}
				prof.Stats["shisanshui"] = stSSS
				prof.UpdatedAt = nowMillis
				rec.CoinsCredited = true
				gameLabel := "十三张·四人预约专列"
				if item.car.SceneMode == "eight-booking" {
					gameLabel = "十三张·八人预约专列"
				}
				resStr := "draw"
				if totalNet > 0 {
					resStr = "win"
				} else if totalNet < 0 {
					resStr = "lose"
				}
				wSign := ""
				if totalW >= 0 {
					wSign = "+"
				}
				depDetail := ""
				if depositApplied > 0 {
					depDetail = " · 押金" + itoa(depositApplied) + "结算(余" + itoa(prof.Coins) + "分)"
				}
				db.Records = append([]MatchRecord{{
					ID:          rec.ID,
					PlayerID:    prof.ID,
					GameType:    "shisanshui",
					GameName:    gameLabel,
					Result:      resStr,
					CoinsDelta:  totalNet,
					RatingDelta: ratingDelta,
					Details:     "第" + itoa(item.car.CarriageNumber) + "节车厢 (" + itoa(len(item.tables)) + "桌06:00结算) · 净胜 " + wSign + itoa(totalW) + " 水" + depDetail,
					Timestamp:   now.Format("15:04"),
					UpdatedAt:   nowMillis,
				}}, db.Records...)
				if len(db.Records) > maxRecordsKeep {
					db.Records = db.Records[:maxRecordsKeep]
				}
				if coinsDelta != 0 || depositApplied > 0 {
					sign := "+"
					if totalNet < 0 {
						sign = ""
					}
					txTitle := "十三张预约专列 #" + itoa(item.car.CarriageNumber) + " 06:00结算 (" + sign + itoa(totalNet) + ")"
					if depositApplied > 0 {
						txTitle = "十三张预约专列 #" + itoa(item.car.CarriageNumber) + " 06:00押金结算 (输赢 " + sign + itoa(totalNet) + ", 押金 " + itoa(depositApplied) + ")"
					}
					recordServerPointsTx(db, prof.ID, "booking_settle", txTitle, coinsDelta, prof.Coins)
				}
				statsCopy := make(map[string]GameStat, len(prof.Stats))
				for sk, sv := range prof.Stats {
					statsCopy[sk] = sv
				}
				dirty = true
				notifications = append(notifications, BookingSettledNotification{
					UserID: prof.ID,
					Coins:  prof.Coins,
					Delta:  coinsDelta,
					Rating: prof.Rating,
					Level:  prof.Level,
					Stats:  statsCopy,
					Record: rec,
				})
			}

			if st.UserCurrentCarriageID != nil && st.UserCurrentCarriageID[uModeKey] == item.car.CarriageID {
				delete(st.UserCurrentCarriageID, uModeKey)
				if st.UserCurrentCarriage != nil {
					st.UserCurrentCarriage[uModeKey] = 0
				}
			}

			if st.UserSettlementHistory == nil {
				st.UserSettlementHistory = map[string][]BookingSettlementRecord{}
			}
			hist := append([]BookingSettlementRecord{rec}, st.UserSettlementHistory[item.userID]...)
			if len(hist) > 60 {
				hist = hist[:60]
			}
			st.UserSettlementHistory[item.userID] = hist

			if st.UserUnreadSettlements == nil {
				st.UserUnreadSettlements = map[string][]BookingSettlementRecord{}
			}
			unread := append([]BookingSettlementRecord{rec}, st.UserUnreadSettlements[item.userID]...)
			if len(unread) > 20 {
				unread = unread[:20]
			}
			st.UserUnreadSettlements[item.userID] = unread
		}
		return dirty
	})

	compactSettledBookingCarriagesLocked(st)
	bm.saveStoreLocked(st)
	return notifications
}

func (bm *BookingManager) Run0600Sweep(onlyUserID, forceGraceUserID string) []BookingSettledNotification {
	bm.mu.Lock()
	defer bm.mu.Unlock()
	st := bm.loadStoreLocked()
	return run0600SweepLocked(bm, st, onlyUserID, forceGraceUserID)
}

func (bm *BookingManager) GetState(sceneMode, userID, playerName, avatar, reqCid string, reqNum int) map[string]interface{} {
	bm.mu.Lock()
	defer bm.mu.Unlock()
	sceneMode = normalizeBookingSceneMode(sceneMode)
	st := bm.loadStoreLocked()
	notifs := run0600SweepLocked(bm, st, userID, "")
	if okAuth, authMsg := checkBookingUserAuthorized(bm.storage, userID); !okAuth {
		bm.saveStoreLocked(st)
		return map[string]interface{}{
			"ok":                   false,
			"reason":               "booking_unauthorized",
			"error":                authMsg,
			"settlementHistory":    st.UserSettlementHistory[userID],
			"unreadSettlements":    st.UserUnreadSettlements[userID],
			"settledNotifications": notifs,
		}
	}
	car, depNotice, assignErrCode, assignErr := autoAssignBookingSeatLocked(bm, st, sceneMode, userID, playerName, avatar, reqCid, reqNum, false)
	bm.saveStoreLocked(st)

	var proj interface{}
	var archived interface{}
	if car != nil {
		proj = projectCarriageForUser(car, userID, false)
		archived = buildArchivedCarriages(st, sceneMode, userID, car.CarriageID)
	}
	out := map[string]interface{}{
		"ok":                   assignErr == "",
		"carriage":             proj,
		"archivedCarriages":    archived,
		"settlementHistory":    st.UserSettlementHistory[userID],
		"unreadSettlements":    st.UserUnreadSettlements[userID],
		"settledNotifications": notifs,
	}
	if depNotice != nil {
		out["depositNotice"] = depNotice
	}
	if assignErr != "" {
		out["error"] = assignErr
		if assignErrCode != "" {
			out["reason"] = assignErrCode
		}
	}
	return out
}

func (bm *BookingManager) SelectSeat(sceneMode, userID, playerName, avatar, seat, reqCid string, reqNum int) map[string]interface{} {
	bm.mu.Lock()
	defer bm.mu.Unlock()
	sceneMode = normalizeBookingSceneMode(sceneMode)
	if okAuth, authMsg := checkBookingUserAuthorized(bm.storage, userID); !okAuth {
		return map[string]interface{}{
			"ok":     false,
			"reason": "booking_unauthorized",
			"error":  authMsg,
		}
	}
	st := bm.loadStoreLocked()
	car := getOrAssignCarriageForUser(st, sceneMode, userID, reqCid, reqNum, false)

	validSeat := false
	for _, s := range getBookingSeats(sceneMode) {
		if s == seat {
			validSeat = true
			break
		}
	}
	if !validSeat {
		return map[string]interface{}{"ok": false, "error": "无效的方位坐席"}
	}

	depNotice, depErrCode, depErrMsg := ensureBookingDepositLocked(bm, st, sceneMode, userID, car.CarriageID)
	if depErrMsg != "" {
		out := map[string]interface{}{
			"ok":            false,
			"reason":        depErrCode,
			"requiredCoins": bookingDepositCoins,
			"error":         depErrMsg,
		}
		if curCoins, _ := checkBookingUserMinCoins(bm.storage, userID, bookingDepositCoins); true {
			out["currentCoins"] = curCoins
		}
		return out
	}

	alreadySeatedInCar := false
	for _, occ := range car.SeatOccupants {
		if occ != nil && occ.PlayerID == userID {
			alreadySeatedInCar = true
			break
		}
	}
	maxSeats := len(getBookingSeats(sceneMode))
	if !alreadySeatedInCar {
		if len(car.SeatOccupants) >= maxSeats {
			return map[string]interface{}{
				"ok":       false,
				"error":    "当前房间已满员（人数已达上限），无法继续入座！",
				"carriage": projectCarriageForUser(car, userID, false),
			}
		}
		if sceneMode != "eight-booking" && isBookingCarriageStarted(car) {
			return map[string]interface{}{
				"ok":       false,
				"error":    "四人预约场对局已开始，无法中途入座，请等待本局结束或选择其他分场！",
				"carriage": projectCarriageForUser(car, userID, false),
			}
		}
	}

	if occ, taken := car.SeatOccupants[seat]; taken && occ.PlayerID != userID {
		return map[string]interface{}{
			"ok":       false,
			"error":    "该方位已被 " + occ.PlayerName + " 抢先入座，请选择其他空余方位！",
			"carriage": projectCarriageForUser(car, userID, false),
		}
	}

	prog := car.PlayerProgress[userID]
	if prog != nil && prog.SelectedSeat != "" && prog.SelectedSeat != seat {
		// Release old seat only if no tables submitted yet
		submittedAny := false
		for _, tbl := range car.Tables {
			if sub, ok := tbl.SeatSubmissions[prog.SelectedSeat]; ok && sub.PlayerID == userID {
				submittedAny = true
				break
			}
		}
		if submittedAny {
			return map[string]interface{}{
				"ok":       false,
				"error":    "您已在该车厢完成理牌封牌，不可中途更换方位",
				"carriage": projectCarriageForUser(car, userID, false),
			}
		}
		delete(car.SeatOccupants, prog.SelectedSeat)
	}

	if prog == nil {
		unplayed := []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}
		randIdx := cryptoIntn(len(unplayed))
		firstTbl := unplayed[randIdx]
		prog = &ServerPlayerCarriageProgress{
			PlayerID:                userID,
			PlayerName:              playerName,
			Avatar:                  avatar,
			SelectedSeat:            seat,
			UnplayedTableIndices:    unplayed,
			CurrentActiveTableIndex: &firstTbl,
		}
		car.PlayerProgress[userID] = prog
	} else {
		prog.SelectedSeat = seat
		prog.PlayerName = playerName
		if len(prog.UnplayedTableIndices) > 0 && prog.CurrentActiveTableIndex == nil {
			firstTbl := prog.UnplayedTableIndices[cryptoIntn(len(prog.UnplayedTableIndices))]
			prog.CurrentActiveTableIndex = &firstTbl
		}
	}

	car.SeatOccupants[seat] = &BookingSeatOccupant{
		Seat:           seat,
		PlayerID:       userID,
		PlayerName:     playerName,
		Avatar:         avatar,
		SelectedAt:     nowMs(),
		SubmittedCount: 10 - len(prog.UnplayedTableIndices),
	}

	bm.saveStoreLocked(st)
	out := map[string]interface{}{
		"ok":                true,
		"carriage":          projectCarriageForUser(car, userID, false),
		"archivedCarriages": buildArchivedCarriages(st, sceneMode, userID, car.CarriageID),
		"carriageId":        car.CarriageID,
		"carriageNumber":    car.CarriageNumber,
		"rawSeatOccupants":  car.SeatOccupants,
	}
	if depNotice != nil {
		out["depositNotice"] = depNotice
	}
	return out
}

func (bm *BookingManager) PickTable(sceneMode, userID, playerName, avatar, reqCid string, reqNum, specificTable int) map[string]interface{} {
	bm.mu.Lock()
	defer bm.mu.Unlock()
	sceneMode = normalizeBookingSceneMode(sceneMode)
	if playerName == "" {
		playerName = "茶客"
	}
	if avatar == "" {
		avatar = "👑"
	}
	if okAuth, authMsg := checkBookingUserAuthorized(bm.storage, userID); !okAuth {
		return map[string]interface{}{
			"ok":     false,
			"reason": "booking_unauthorized",
			"error":  authMsg,
		}
	}
	st := bm.loadStoreLocked()
	car, depNotice, assignErrCode, assignErr := autoAssignBookingSeatLocked(bm, st, sceneMode, userID, playerName, avatar, reqCid, reqNum, false)
	if assignErr != "" {
		bm.saveStoreLocked(st)
		if assignErrCode == "" {
			assignErrCode = "insufficient_coins"
		}
		return map[string]interface{}{"ok": false, "reason": assignErrCode, "error": assignErr}
	}
	prog := car.PlayerProgress[userID]
	if prog == nil || prog.SelectedSeat == "" {
		return map[string]interface{}{"ok": false, "error": "系统分配车厢席位失败，请重试"}
	}
	if len(prog.UnplayedTableIndices) == 0 {
		prog.IsCompleted = true
		prog.CurrentActiveTableIndex = nil
		bm.saveStoreLocked(st)
		out := map[string]interface{}{
			"ok":                true,
			"carriage":          projectCarriageForUser(car, userID, false),
			"archivedCarriages": buildArchivedCarriages(st, sceneMode, userID, car.CarriageID),
		}
		if depNotice != nil {
			out["depositNotice"] = depNotice
		}
		return out
	}
	cleanUnplayed := make([]int, 0, len(prog.UnplayedTableIndices))
	for _, idx := range prog.UnplayedTableIndices {
		if idx >= 1 && idx <= len(car.Tables) {
			if sub, ok := car.Tables[idx-1].SeatSubmissions[prog.SelectedSeat]; ok && sub.PlayerID == userID {
				continue
			}
			cleanUnplayed = append(cleanUnplayed, idx)
		}
	}
	prog.UnplayedTableIndices = cleanUnplayed
	if len(cleanUnplayed) == 0 {
		prog.IsCompleted = true
		prog.CurrentActiveTableIndex = nil
		bm.saveStoreLocked(st)
		out := map[string]interface{}{
			"ok":                true,
			"carriage":          projectCarriageForUser(car, userID, false),
			"archivedCarriages": buildArchivedCarriages(st, sceneMode, userID, car.CarriageID),
		}
		if depNotice != nil {
			out["depositNotice"] = depNotice
		}
		return out
	}
	chosen := cleanUnplayed[cryptoIntn(len(cleanUnplayed))]
	if specificTable > 0 {
		for _, idx := range cleanUnplayed {
			if idx == specificTable {
				chosen = specificTable
				break
			}
		}
	}
	prog.CurrentActiveTableIndex = &chosen
	bm.saveStoreLocked(st)
	out := map[string]interface{}{
		"ok":                true,
		"carriage":          projectCarriageForUser(car, userID, false),
		"archivedCarriages": buildArchivedCarriages(st, sceneMode, userID, car.CarriageID),
	}
	if depNotice != nil {
		out["depositNotice"] = depNotice
	}
	return out
}

func (bm *BookingManager) SubmitHand(sceneMode, userID, playerName, avatar, reqCid string, reqNum, tableIndex int, playerSeat string, rawHand json.RawMessage, isGrace bool) map[string]interface{} {
	bm.mu.Lock()
	defer bm.mu.Unlock()
	sceneMode = normalizeBookingSceneMode(sceneMode)
	if okAuth, authMsg := checkBookingUserAuthorized(bm.storage, userID); !okAuth {
		return map[string]interface{}{"ok": false, "reason": "booking_unauthorized", "error": authMsg}
	}
	st := bm.loadStoreLocked()
	car, depNotice, assignErrCode, assignErr := autoAssignBookingSeatLocked(bm, st, sceneMode, userID, playerName, avatar, reqCid, reqNum, false)
	if assignErr != "" {
		bm.saveStoreLocked(st)
		return map[string]interface{}{"ok": false, "reason": assignErrCode, "error": assignErr}
	}
	prog := car.PlayerProgress[userID]
	if prog == nil || prog.SelectedSeat == "" {
		return map[string]interface{}{"ok": false, "error": "系统分配车厢席位失败，请重试"}
	}
	if prog.SettledCycleKey != "" {
		return map[string]interface{}{
			"ok":       false,
			"error":    "本节车厢已完成 06:00 结算归档，请开启新一轮第 1 节车厢继续对局",
			"carriage": projectCarriageForUser(car, userID, false),
		}
	}
	seat := prog.SelectedSeat
	if playerSeat != "" && playerSeat != seat {
		seat = prog.SelectedSeat
	}
	if tableIndex <= 0 && prog.CurrentActiveTableIndex != nil {
		tableIndex = *prog.CurrentActiveTableIndex
	}
	var tbl *ServerMultiBookingTable
	for _, candidate := range car.Tables {
		if candidate != nil && candidate.TableIndex == tableIndex {
			tbl = candidate
			break
		}
	}
	if tbl == nil && tableIndex >= 1 && tableIndex <= len(car.Tables) {
		tbl = car.Tables[tableIndex-1]
	}
	if tbl == nil {
		return map[string]interface{}{"ok": false, "error": "无效的牌桌编号", "carriage": projectCarriageForUser(car, userID, false)}
	}
	if existing, ok := tbl.SeatSubmissions[seat]; ok && existing.PlayerID == userID {
		return map[string]interface{}{
			"ok":       false,
			"error":    "本桌已完成封牌，不可重复提交",
			"carriage": projectCarriageForUser(car, userID, false),
		}
	}

	var hand BookingSubmittedHand
	if err := json.Unmarshal(rawHand, &hand); err != nil || len(hand.Front) != 3 || len(hand.Mid) != 5 || len(hand.Back) != 5 {
		return map[string]interface{}{"ok": false, "error": "理牌格式不合法（须为 3 / 5 / 5）"}
	}
	// Fail CLOSED and canonicalize submitted cards against server-dealt hand
	dealt := tbl.SeatCards[seat]
	if len(dealt) != 13 {
		return map[string]interface{}{
			"ok":       false,
			"error":    "本桌服务器发牌数据异常或已归档",
			"carriage": projectCarriageForUser(car, userID, false),
		}
	}
	cHead, cMid, cTail, cardsOK := canonicalizeSSSCardsFromHand(dealt, nil, &SSSRawTiers{Front: hand.Front, Mid: hand.Mid, Back: hand.Back})
	if !cardsOK {
		return map[string]interface{}{
			"ok":       false,
			"error":    "所提交手牌与系统预发牌面不一致",
			"carriage": projectCarriageForUser(car, userID, false),
		}
	}
	hand.Front = cHead
	hand.Mid = cMid
	hand.Back = cTail
	hand.FrontLabel = evaluate3CardTier(cHead).Name
	hand.MidLabel = evaluate5CardTier(cMid).Name
	hand.BackLabel = evaluate5CardTier(cTail).Name

	wantsSpecial := hand.SpecialHand != nil
	var serverSpecial *SSSSpecialHand
	if wantsSpecial {
		serverSpecial = detectSSSSpecialHandForLayout(hand.Front, hand.Mid, hand.Back)
		if serverSpecial == nil {
			return map[string]interface{}{"ok": false, "error": "当前牌型不满足免摆特殊牌型条件，请调整后或选择封牌比水"}
		}
	}
	if serverSpecial == nil && isFoulHand(hand.Front, hand.Mid, hand.Back) {
		return map[string]interface{}{"ok": false, "error": "当前摆牌倒水相公（尾道需 >= 中道 >= 头道），请调整后提交"}
	}
	hand.SpecialHand = serverSpecial

	nowTs := nowMs()
	graceCycle := ""
	effectiveGrace := isGrace && isInBookingGraceWindow(time.Now())
	if effectiveGrace {
		ck, _, _ := getLatest0600CycleCutoff(time.Now())
		graceCycle = ck
	}
	tbl.SeatSubmissions[seat] = ServerTableSeatSubmission{
		PlayerID:          userID,
		PlayerName:        playerName,
		Avatar:            avatar,
		PlayerSeat:        seat,
		PlayerHand:        hand,
		SubmittedAt:       nowTs,
		GraceFor0600Cycle: graceCycle,
	}

	// Remove from unplayed (never leave nil slice so JSON always marshals as [])
	nextUnplayed := make([]int, 0, len(prog.UnplayedTableIndices))
	for _, idx := range prog.UnplayedTableIndices {
		if idx != tableIndex {
			if existingSub, ok := car.Tables[idx-1].SeatSubmissions[seat]; ok && existingSub.PlayerID == userID {
				continue
			}
			nextUnplayed = append(nextUnplayed, idx)
		}
	}
	prog.UnplayedTableIndices = nextUnplayed
	if len(nextUnplayed) == 0 {
		prog.IsCompleted = true
		prog.CompletedAt = nowTs
		prog.CurrentActiveTableIndex = nil
	} else {
		nextTbl := nextUnplayed[cryptoIntn(len(nextUnplayed))]
		prog.CurrentActiveTableIndex = &nextTbl
	}

	if occ := car.SeatOccupants[seat]; occ != nil {
		occ.SubmittedCount = len(car.Tables) - len(nextUnplayed)
	}

	forceGraceUID := ""
	if effectiveGrace {
		forceGraceUID = userID
	}
	notifs := run0600SweepLocked(bm, st, userID, forceGraceUID)
	bm.saveStoreLocked(st)

	proj := projectCarriageForUser(car, userID, false)
	var submittedTbl *ClientBookingTable
	for i := range proj.Tables {
		if proj.Tables[i].TableIndex == tableIndex {
			submittedTbl = &proj.Tables[i]
			break
		}
	}

	out := map[string]interface{}{
		"ok":                   true,
		"carriage":             proj,
		"submittedTable":       submittedTbl,
		"remainingCount":       len(nextUnplayed),
		"isCarriageCompleted":  prog.IsCompleted,
		"archivedCarriages":    buildArchivedCarriages(st, sceneMode, userID, car.CarriageID),
		"settlementHistory":    st.UserSettlementHistory[userID],
		"settledNotifications": notifs,
		"carriageId":           car.CarriageID,
		"carriageNumber":       car.CarriageNumber,
		"tableIndex":           tableIndex,
		"seat":                 seat,
		"seatOccupants":        car.SeatOccupants,
	}
	if depNotice != nil {
		out["depositNotice"] = depNotice
	}
	return out
}

func checkBookingUserMinCoins(storage *StorageManager, userID string, required int) (int, bool) {
	if storage == nil || userID == "" {
		return 0, true
	}
	coins := 0
	found := false
	storage.WithDBRead(func(db *DatabaseSchema) {
		if prof := db.Profiles[userID]; prof != nil {
			coins = prof.Coins
			found = true
		}
	})
	if !found {
		return 0, true
	}
	return coins, coins >= required
}

func (bm *BookingManager) AdvanceCarriage(sceneMode, userID, playerName, avatar string, createFresh bool) map[string]interface{} {
	bm.mu.Lock()
	defer bm.mu.Unlock()
	sceneMode = normalizeBookingSceneMode(sceneMode)
	if okAuth, authMsg := checkBookingUserAuthorized(bm.storage, userID); !okAuth {
		return map[string]interface{}{
			"ok":     false,
			"reason": "booking_unauthorized",
			"error":  authMsg,
		}
	}
	st := bm.loadStoreLocked()
	uKey := bookingUserModeKey(userID, sceneMode)
	curNum := st.UserCurrentCarriage[uKey]
	if curNum <= 0 {
		curNum = 1
	}

	var releasedInfo map[string]interface{}
	submittedAnyInCurrent := false
	prevSettled := false
	var prevCarRef *ServerMultiBookingCarriage
	if prevCid := st.UserCurrentCarriageID[uKey]; prevCid != "" {
		if prevCar, ok := st.Carriages[prevCid]; ok && prevCar != nil {
			prevCarRef = prevCar
			if prog, has := prevCar.PlayerProgress[userID]; has && prog.SelectedSeat != "" {
				if prog.SettledCycleKey != "" {
					prevSettled = true
				}
				for _, tbl := range prevCar.Tables {
					if sub, ok := tbl.SeatSubmissions[prog.SelectedSeat]; ok && sub.PlayerID == userID {
						submittedAnyInCurrent = true
						break
					}
				}
				if !submittedAnyInCurrent && !prevSettled {
					delete(prevCar.SeatOccupants, prog.SelectedSeat)
					delete(prevCar.PlayerProgress, userID)
					releasedInfo = map[string]interface{}{
						"carriageId":     prevCar.CarriageID,
						"carriageNumber": prevCar.CarriageNumber,
						"seatOccupants":  prevCar.SeatOccupants,
					}
				}
			}
		}
	}

	targetNum := curNum + 1
	effectiveCreateFresh := createFresh
	if prevSettled {
		// Previous cycle already settled at 06:00 -> start a fresh cycle back at Carriage 1
		targetNum = 1
		effectiveCreateFresh = true
	} else if createFresh && !submittedAnyInCurrent {
		targetNum = curNum
	}

	if targetNum > bookingMaxCarriages {
		var curProj interface{}
		activeCid := ""
		if prevCarRef != nil {
			curProj = projectCarriageForUser(prevCarRef, userID, false)
			activeCid = prevCarRef.CarriageID
		}
		return map[string]interface{}{
			"ok":                false,
			"error":             "本周期预约专列已达第 " + itoa(bookingMaxCarriages) + " 节终点车厢（共 " + itoa(bookingMaxTablesTotal) + " 局上限），请等待每日 06:00 统一结算后开启新一轮车厢",
			"isLastCarriage":    true,
			"maxCarriages":      bookingMaxCarriages,
			"carriage":          curProj,
			"archivedCarriages": buildArchivedCarriages(st, sceneMode, userID, activeCid),
		}
	}

	car := getOrAssignCarriageForUser(st, sceneMode, userID, "", targetNum, effectiveCreateFresh)
	if !effectiveCreateFresh && targetNum > curNum && car != nil {
		_, alreadyInTarget := car.PlayerProgress[userID]
		maxSeats := len(getBookingSeats(sceneMode))
		if !alreadyInTarget && (len(car.SeatOccupants) >= maxSeats || (sceneMode != "eight-booking" && isBookingCarriageStarted(car))) {
			car = getOrAssignCarriageForUser(st, sceneMode, userID, "", targetNum, true)
		}
	}
	var depNotice *bookingDepositNotice
	if car != nil {
		var assignErrCode, assignErr string
		car, depNotice, assignErrCode, assignErr = autoAssignBookingSeatLocked(bm, st, sceneMode, userID, playerName, avatar, car.CarriageID, car.CarriageNumber, false)
		if assignErr != "" {
			bm.saveStoreLocked(st)
			if assignErrCode == "" {
				assignErrCode = "insufficient_coins"
			}
			return map[string]interface{}{
				"ok":     false,
				"reason": assignErrCode,
				"error":  assignErr,
			}
		}
	}
	bm.saveStoreLocked(st)

	out := map[string]interface{}{
		"ok":                true,
		"carriage":          projectCarriageForUser(car, userID, false),
		"archivedCarriages": buildArchivedCarriages(st, sceneMode, userID, car.CarriageID),
		"releasedSeatInfo":  releasedInfo,
	}
	if depNotice != nil {
		out["depositNotice"] = depNotice
	}
	return out
}

func (bm *BookingManager) SimulateSettlement(sceneMode, userID, reqCid string, reqNum int) map[string]interface{} {
	bm.mu.Lock()
	defer bm.mu.Unlock()
	sceneMode = normalizeBookingSceneMode(sceneMode)
	if okAuth, authMsg := checkBookingUserAuthorized(bm.storage, userID); !okAuth {
		return map[string]interface{}{"ok": false, "reason": "booking_unauthorized", "error": authMsg}
	}
	st := bm.loadStoreLocked()
	car := getOrAssignCarriageForUser(st, sceneMode, userID, reqCid, reqNum, false)
	prog := car.PlayerProgress[userID]
	if prog == nil || prog.SelectedSeat == "" {
		return map[string]interface{}{"ok": false, "error": "请先在本节车厢选定方位并至少封牌 1 桌再进行模拟比水"}
	}
	if prog.SimulationCache == nil {
		prog.SimulationCache = map[int]*BookingTableSettlement{}
	}

	totalW := 0
	totalNet := 0
	var summaries []BookingTableSummaryItem
	for _, tbl := range car.Tables {
		sub, ok := tbl.SeatSubmissions[prog.SelectedSeat]
		if !ok || sub.PlayerID != userID {
			continue
		}
		det := settleSingleBookingTableForUser(car, tbl, userID, sub)
		prog.SimulationCache[tbl.TableIndex] = &det
		spName := ""
		if sub.PlayerHand.SpecialHand != nil {
			spName = sub.PlayerHand.SpecialHand.Name
		}
		totalW += det.TotalWater
		totalNet += det.NetScore
		summaries = append(summaries, BookingTableSummaryItem{
			TableIndex:      tbl.TableIndex,
			PlayerSeat:      sub.PlayerSeat,
			TotalWater:      det.TotalWater,
			SpecialHandName: spName,
		})
	}
	if len(summaries) == 0 {
		return map[string]interface{}{"ok": false, "error": "请先至少提交 1 桌理牌后再模拟比水测算"}
	}

	rec := BookingSettlementRecord{
		ID:                 "sim-" + itoa(int(nowMs()&0x7fffffff)),
		DateStr:            time.Now().In(shanghaiZone).Format("2006-01-02"),
		SceneMode:          car.SceneMode,
		CarriageID:         car.CarriageID,
		CarriageNumber:     car.CarriageNumber,
		SettledTablesCount: len(summaries),
		TotalWater:         totalW,
		NetScore:           totalNet,
		SettledAt:          nowMs(),
		IsSimulation:       true,
		TablesSummary:      summaries,
	}
	bm.saveStoreLocked(st)

	return map[string]interface{}{
		"ok":                true,
		"record":            rec,
		"carriage":          projectCarriageForUser(car, userID, true),
		"archivedCarriages": buildArchivedCarriages(st, sceneMode, userID, car.CarriageID),
	}
}

func (bm *BookingManager) AckSettlements(userID string) {
	if userID == "" {
		return
	}
	bm.mu.Lock()
	defer bm.mu.Unlock()
	st := bm.loadStoreLocked()
	st.UserUnreadSettlements[userID] = []BookingSettlementRecord{}
	bm.saveStoreLocked(st)
}

func (bm *BookingManager) GetUserBookingStatus(userID string) []map[string]interface{} {
	joined := make([]map[string]interface{}, 0, 2)
	if userID == "" || userID == "guest" {
		return joined
	}
	bm.mu.Lock()
	defer bm.mu.Unlock()
	st := bm.loadStoreLocked()
	_ = run0600SweepLocked(bm, st, userID, "")
	if okAuth, _ := checkBookingUserAuthorized(bm.storage, userID); !okAuth {
		bm.saveStoreLocked(st)
		return joined
	}

	for _, mode := range []string{"four-booking", "eight-booking"} {
		sceneName := "四人预约场"
		if mode == "eight-booking" {
			sceneName = "八人预约场"
		}
		uKey := bookingUserModeKey(userID, mode)
		curCid := st.UserCurrentCarriageID[uKey]

		var candidates []*ServerMultiBookingCarriage
		for _, car := range st.Carriages {
			if car == nil || car.SceneMode != mode {
				continue
			}
			prog := car.PlayerProgress[userID]
			if prog == nil || prog.SelectedSeat == "" || prog.SettledCycleKey != "" {
				continue
			}
			candidates = append(candidates, car)
		}
		if len(candidates) == 0 {
			continue
		}

		// Prefer the active current carriage if joined & unsettled; otherwise pick latest unsettled carriage
		var chosen *ServerMultiBookingCarriage
		for _, car := range candidates {
			if curCid != "" && car.CarriageID == curCid {
				chosen = car
				break
			}
		}
		if chosen == nil {
			sort.Slice(candidates, func(i, j int) bool {
				if candidates[i].CarriageNumber != candidates[j].CarriageNumber {
					return candidates[i].CarriageNumber > candidates[j].CarriageNumber
				}
				return candidates[i].GroupIndex > candidates[j].GroupIndex
			})
			chosen = candidates[0]
		}

		prog := chosen.PlayerProgress[userID]
		submittedCount := 0
		for _, tbl := range chosen.Tables {
			if sub, ok := tbl.SeatSubmissions[prog.SelectedSeat]; ok && sub.PlayerID == userID {
				submittedCount++
			}
		}
		isDone := prog.IsCompleted || submittedCount >= len(chosen.Tables)

		joined = append(joined, map[string]interface{}{
			"sceneMode":             mode,
			"sceneName":             sceneName,
			"carriageId":            chosen.CarriageID,
			"carriageNumber":        chosen.CarriageNumber,
			"groupIndex":            chosen.GroupIndex,
			"selectedSeat":          prog.SelectedSeat,
			"submittedCount":        submittedCount,
			"totalTables":           len(chosen.Tables),
			"isCompleted":           isDone,
			"pendingCarriagesCount": len(candidates),
		})
	}
	return joined
}

func (bm *BookingManager) GetActiveBookingRoomStats() map[string]*SceneWaitingStat {
	out := map[string]*SceneWaitingStat{}
	bm.mu.Lock()
	defer bm.mu.Unlock()
	st := bm.loadStoreLocked()

	for _, mode := range []string{"four-booking", "eight-booking"} {
		maxP := len(getBookingSeats(mode))
		isEight := mode == "eight-booking"

		var activeCar *ServerMultiBookingCarriage
		for _, car := range st.Carriages {
			if car == nil || car.SceneMode != mode || len(car.SeatOccupants) == 0 {
				continue
			}
			if isBookingCarriageCompletedAll(car) {
				continue
			}
			if activeCar == nil ||
				car.CarriageNumber > activeCar.CarriageNumber ||
				(car.CarriageNumber == activeCar.CarriageNumber && car.GroupIndex > activeCar.GroupIndex) {
				activeCar = car
			}
		}
		if activeCar == nil {
			continue
		}

		occs := make([]*BookingSeatOccupant, 0, len(activeCar.SeatOccupants))
		for _, occ := range activeCar.SeatOccupants {
			if occ != nil && occ.PlayerID != "" {
				occs = append(occs, occ)
			}
		}
		sort.Slice(occs, func(i, j int) bool {
			return occs[i].SelectedAt < occs[j].SelectedAt
		})

		players := make([]SceneWaitingPlayerSummary, 0, len(occs))
		for _, occ := range occs {
			av := occ.Avatar
			if av == "" {
				av = "👑"
			}
			nm := occ.PlayerName
			if nm == "" {
				nm = "牌友"
			}
			players = append(players, SceneWaitingPlayerSummary{
				ID:     occ.PlayerID,
				Name:   nm,
				Avatar: av,
			})
		}

		occCount := len(players)
		started := isBookingCarriageStarted(activeCar)
		isFull := occCount >= maxP
		stat := &SceneWaitingStat{
			GameType:       "shisanshui",
			SceneMode:      mode,
			MaxPlayers:     maxP,
			TotalInScene:   occCount,
			WaitingPlayers: []SceneWaitingPlayerSummary{},
		}
		if isEight {
			stat.IsInGame = started
			stat.IsJoinable = !isFull
			if started {
				stat.PlayingCount = occCount
				stat.ActiveTablesCount = 1
				if !isFull {
					stat.WaitingCount = occCount
					stat.WaitingPlayers = players
				}
			} else {
				stat.WaitingCount = occCount
				stat.WaitingPlayers = players
			}
		} else {
			stat.IsInGame = started || isFull
			stat.IsJoinable = !started && !isFull
			if stat.IsInGame {
				stat.PlayingCount = occCount
				stat.ActiveTablesCount = 1
				stat.WaitingCount = 0
				stat.WaitingPlayers = []SceneWaitingPlayerSummary{}
			} else {
				stat.WaitingCount = occCount
				stat.WaitingPlayers = players
			}
		}
		out[mode] = stat
	}
	return out
}

func handleBookingWsMessage(ctx *HubContext, conn *WSConn, rawMap map[string]interface{}) bool {
	msgType, _ := rawMap["type"].(string)
	if !strings.HasPrefix(msgType, "booking_") {
		return false
	}

	rawUid, _ := rawMap["playerId"].(string)
	if rawUid == "" {
		rawUid, _ = rawMap["userId"].(string)
	}
	if rawUid == "" {
		rawUid = conn.authenticatedUserID
	}
	if rawUid == "" {
		rawUid = conn.userID
	}
	if rawUid == "" {
		rawUid = "guest"
	}
	token, _ := rawMap["sessionToken"].(string)

	// Verify session if user matches a registered profile
	authErr := ""
	finalUid := rawUid
	dbName := ""
	dbAvatar := ""
	ctx.Storage.WithDBRead(func(db *DatabaseSchema) {
		if prof := db.Profiles[rawUid]; prof != nil {
			if prof.IsBanned {
				authErr = "该账号已被封禁，无法进入预约专列"
				return
			}
			if token != "" && prof.SessionToken != "" && safeTokenEqual(prof.SessionToken, token) {
				if prof.SessionExpiresAt > 0 && nowMs() > prof.SessionExpiresAt {
					authErr = "登录会话已过期，请重新登录"
					return
				}
				conn.authenticatedUserID = prof.ID
				finalUid = prof.ID
				dbName = prof.Name
				dbAvatar = prof.Avatar
				return
			}
			if conn.authenticatedUserID == rawUid {
				dbName = prof.Name
				dbAvatar = prof.Avatar
				return
			}
			authErr = "账号会话校验未通过，请重新登录或刷新重连"
		}
	})
	if authErr != "" {
		ctx.SendToConn(conn, map[string]interface{}{
			"type":     "booking_error",
			"action":   strings.TrimPrefix(msgType, "booking_"),
			"error":    authErr,
			"serverTs": nowMs(),
		})
		return true
	}

	sceneMode, _ := rawMap["sceneMode"].(string)
	sceneMode = normalizeBookingSceneMode(sceneMode)
	playerName := dbName
	if playerName == "" {
		playerName, _ = rawMap["playerName"].(string)
	}
	if playerName == "" {
		playerName = "茶客"
	}
	avatar := dbAvatar
	if avatar == "" {
		avatar, _ = rawMap["avatar"].(string)
	}
	if avatar == "" {
		avatar = "👑"
	}
	carriageID, _ := rawMap["carriageId"].(string)
	carriageNumber := 0
	if n, ok := rawMap["carriageNumber"].(float64); ok {
		carriageNumber = int(n)
	}
	if carriageNumber < 0 {
		carriageNumber = 0
	} else if carriageNumber > bookingMaxCarriages {
		ctx.SendToConn(conn, map[string]interface{}{
			"type":     "booking_error",
			"action":   strings.TrimPrefix(msgType, "booking_"),
			"error":    "本周期预约专列最多开放 " + itoa(bookingMaxCarriages) + " 节车厢（共 " + itoa(bookingMaxTablesTotal) + " 局上限）",
			"serverTs": nowMs(),
		})
		return true
	}

	emitDepositUpdate := func(raw interface{}) {
		dn, ok := raw.(*bookingDepositNotice)
		if !ok || dn == nil || ctx.hub == nil {
			return
		}
		ctx.hub.BroadcastJSON(map[string]interface{}{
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
		go ctx.hub.broadcastPresenceAndPlayers()
	}

	switch msgType {
	case "booking_get_carriage":
		st := ctx.Booking.GetState(sceneMode, finalUid, playerName, avatar, carriageID, carriageNumber)
		if notifs, ok := st["settledNotifications"].([]BookingSettledNotification); ok && len(notifs) > 0 {
			ctx.EmitBookingNotifications(notifs)
		}
		emitDepositUpdate(st["depositNotice"])
		if errStr, _ := st["error"].(string); errStr != "" {
			ctx.SendToConn(conn, map[string]interface{}{
				"type":              "booking_error",
				"action":            "get_carriage",
				"reason":            st["reason"],
				"error":             errStr,
				"settlementHistory": st["settlementHistory"],
				"unreadSettlements": st["unreadSettlements"],
				"serverTs":          nowMs(),
			})
			return true
		}
		ctx.SendToConn(conn, map[string]interface{}{
			"type":              "booking_carriage_state",
			"sceneMode":         sceneMode,
			"carriage":          st["carriage"],
			"archivedCarriages": st["archivedCarriages"],
			"settlementHistory": st["settlementHistory"],
			"unreadSettlements": st["unreadSettlements"],
			"serverTs":          nowMs(),
		})
		return true

	case "booking_select_seat":
		seat, _ := rawMap["seat"].(string)
		if seat == "" {
			seat = "东"
		}
		res := ctx.Booking.SelectSeat(sceneMode, finalUid, playerName, avatar, seat, carriageID, carriageNumber)
		if ok, _ := res["ok"].(bool); !ok {
			ctx.SendToConn(conn, map[string]interface{}{
				"type":     "booking_error",
				"action":   "select_seat",
				"reason":   res["reason"],
				"error":    res["error"],
				"carriage": res["carriage"],
				"serverTs": nowMs(),
			})
			return true
		}
		emitDepositUpdate(res["depositNotice"])
		car := res["carriage"].(ClientBookingCarriage)
		ctx.SendToConn(conn, map[string]interface{}{
			"type":              "booking_seat_selected",
			"sceneMode":         sceneMode,
			"carriage":          car,
			"archivedCarriages": res["archivedCarriages"],
			"activeTableIndex":  car.CurrentActiveTableIndex,
			"serverTs":          nowMs(),
		})
		ctx.Broadcast(map[string]interface{}{
			"type":           "booking_carriage_occupants_updated",
			"sceneMode":      sceneMode,
			"carriageId":     res["carriageId"],
			"carriageNumber": res["carriageNumber"],
			"seatOccupants":  res["rawSeatOccupants"],
		})
		if ctx.hub != nil {
			go ctx.hub.broadcastPresenceAndPlayers()
		}
		return true

	case "booking_pick_table":
		tableIdx := 0
		if n, ok := rawMap["tableIndex"].(float64); ok {
			tableIdx = int(n)
		}
		res := ctx.Booking.PickTable(sceneMode, finalUid, playerName, avatar, carriageID, carriageNumber, tableIdx)
		if ok, _ := res["ok"].(bool); !ok {
			ctx.SendToConn(conn, map[string]interface{}{
				"type":     "booking_error",
				"action":   "pick_table",
				"reason":   res["reason"],
				"error":    res["error"],
				"serverTs": nowMs(),
			})
			return true
		}
		emitDepositUpdate(res["depositNotice"])
		car := res["carriage"].(ClientBookingCarriage)
		ctx.SendToConn(conn, map[string]interface{}{
			"type":              "booking_table_picked",
			"sceneMode":         sceneMode,
			"carriage":          car,
			"archivedCarriages": res["archivedCarriages"],
			"activeTableIndex":  car.CurrentActiveTableIndex,
			"serverTs":          nowMs(),
		})
		return true

	case "booking_submit_hand", "booking_submit":
		tableIdx := 0
		if n, ok := rawMap["tableIndex"].(float64); ok {
			tableIdx = int(n)
		}
		pSeat, _ := rawMap["playerSeat"].(string)
		isGrace, _ := rawMap["isGraceSubmission"].(bool)
		isGrace = isGrace && isInBookingGraceWindow(time.Now())
		rawHand, _ := json.Marshal(rawMap["playerHand"])
		res := ctx.Booking.SubmitHand(sceneMode, finalUid, playerName, avatar, carriageID, carriageNumber, tableIdx, pSeat, rawHand, isGrace)
		if ok, _ := res["ok"].(bool); !ok {
			errPayload := map[string]interface{}{
				"type":     "booking_error",
				"action":   "submit_hand",
				"reason":   res["reason"],
				"error":    res["error"],
				"serverTs": nowMs(),
			}
			if res["carriage"] != nil {
				errPayload["carriage"] = res["carriage"]
			}
			ctx.SendToConn(conn, errPayload)
			return true
		}
		emitDepositUpdate(res["depositNotice"])
		if notifs, ok := res["settledNotifications"].([]BookingSettledNotification); ok && len(notifs) > 0 {
			ctx.EmitBookingNotifications(notifs)
		}
		ctx.SendToConn(conn, map[string]interface{}{
			"type":                "booking_submit_ack",
			"success":             true,
			"sceneMode":           sceneMode,
			"carriage":            res["carriage"],
			"submittedTable":      res["submittedTable"],
			"remainingCount":      res["remainingCount"],
			"isCarriageCompleted": res["isCarriageCompleted"],
			"archivedCarriages":   res["archivedCarriages"],
			"settlementHistory":   res["settlementHistory"],
			"serverTs":            nowMs(),
		})
		ctx.Broadcast(map[string]interface{}{
			"type":           "booking_carriage_occupants_updated",
			"sceneMode":      sceneMode,
			"carriageId":     res["carriageId"],
			"carriageNumber": res["carriageNumber"],
			"tableIndex":     res["tableIndex"],
			"seat":           res["seat"],
			"seatOccupants":  res["seatOccupants"],
		})
		if ctx.hub != nil {
			go ctx.hub.broadcastPresenceAndPlayers()
		}
		return true

	case "booking_advance_carriage":
		createFresh, _ := rawMap["createFresh"].(bool)
		res := ctx.Booking.AdvanceCarriage(sceneMode, finalUid, playerName, avatar, createFresh)
		if ok, _ := res["ok"].(bool); !ok {
			ctx.SendToConn(conn, map[string]interface{}{
				"type":           "booking_error",
				"action":         "advance_carriage",
				"reason":         res["reason"],
				"error":          res["error"],
				"isLastCarriage": res["isLastCarriage"],
				"maxCarriages":   res["maxCarriages"],
				"carriage":       res["carriage"],
				"serverTs":       nowMs(),
			})
			return true
		}
		emitDepositUpdate(res["depositNotice"])
		ctx.SendToConn(conn, map[string]interface{}{
			"type":              "booking_carriage_advanced",
			"sceneMode":         sceneMode,
			"carriage":          res["carriage"],
			"archivedCarriages": res["archivedCarriages"],
			"serverTs":          nowMs(),
		})
		if rel, ok := res["releasedSeatInfo"].(map[string]interface{}); ok && rel != nil {
			ctx.Broadcast(map[string]interface{}{
				"type":           "booking_carriage_occupants_updated",
				"sceneMode":      sceneMode,
				"carriageId":     rel["carriageId"],
				"carriageNumber": rel["carriageNumber"],
				"seatOccupants":  rel["seatOccupants"],
			})
		}
		if ctx.hub != nil {
			go ctx.hub.broadcastPresenceAndPlayers()
		}
		return true

	case "booking_simulate_settle":
		res := ctx.Booking.SimulateSettlement(sceneMode, finalUid, carriageID, carriageNumber)
		if ok, _ := res["ok"].(bool); !ok {
			ctx.SendToConn(conn, map[string]interface{}{
				"type":     "booking_error",
				"action":   "simulate_settle",
				"reason":   res["reason"],
				"error":    res["error"],
				"serverTs": nowMs(),
			})
			return true
		}
		ctx.SendToConn(conn, map[string]interface{}{
			"type":              "booking_simulation_result",
			"sceneMode":         sceneMode,
			"record":            res["record"],
			"carriage":          res["carriage"],
			"archivedCarriages": res["archivedCarriages"],
			"serverTs":          nowMs(),
		})
		return true

	case "booking_settle_0600":
		forceGrace, _ := rawMap["forceIncludeGrace"].(bool)
		var graceUID string
		if forceGrace && isInBookingGraceWindow(time.Now()) {
			graceUID = finalUid
		}
		notifs := ctx.Booking.Run0600Sweep(finalUid, graceUID)
		if len(notifs) > 0 {
			ctx.EmitBookingNotifications(notifs)
		}
		if finalUid != "" && finalUid != "guest" {
			ctx.Booking.mu.Lock()
			st := ctx.Booking.loadStoreLocked()
			archived := buildArchivedCarriages(st, sceneMode, finalUid, "")
			var latestCar interface{}
			if len(archived) > 0 {
				latestCar = archived[0]
			}
			hist := st.UserSettlementHistory[finalUid]
			unread := st.UserUnreadSettlements[finalUid]
			ctx.Booking.mu.Unlock()
			ctx.SendToConn(conn, map[string]interface{}{
				"type":              "booking_carriage_state",
				"sceneMode":         sceneMode,
				"carriage":          latestCar,
				"archivedCarriages": archived,
				"settlementHistory": hist,
				"unreadSettlements": unread,
				"serverTs":          nowMs(),
			})
		}
		return true

	case "booking_ack_settlement":
		ctx.Booking.AckSettlements(finalUid)
		return true

	case "booking_my_status":
		joined := ctx.Booking.GetUserBookingStatus(finalUid)
		ctx.SendToConn(conn, map[string]interface{}{
			"type":        "booking_my_status",
			"joinedRooms": joined,
			"serverTs":    nowMs(),
		})
		return true
	}

	return false
}

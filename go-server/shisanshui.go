package main

import (
	"encoding/json"
	"math"
	"sort"
)

// ==============================================================================
// Shisanshui (水镜十三水 / 十三张) Authoritative Rules, Solver & Server Engine
// ==============================================================================

const (
	sssMultCat  int64 = 10_000_000_000
	sssMultSuit int64 = 1_000_000_000
	sssMultR1   int64 = 100_000_000
	sssMultR2   int64 = 1_000_000
	sssMultK1   int64 = 10_000
	sssMultK2   int64 = 100
	sssMultK3   int64 = 10
)

type SSSEvaluatedTier struct {
	Name        string `json:"name"`
	Type        string `json:"type"`
	ScoreRank   int64  `json:"scoreRank"`
	Cards       []Card `json:"cards"`
	DetailLabel string `json:"detailLabel"`
}

type SSSLayout struct {
	Head        []Card          `json:"head"`
	Mid         []Card          `json:"mid"`
	Tail        []Card          `json:"tail"`
	SpecialHand *SSSSpecialHand `json:"specialHand,omitempty"`
}

type SSSMatchupSummary struct {
	AgainstSeat int      `json:"againstSeat"`
	AgainstName string   `json:"againstName"`
	NetWater    int      `json:"netWater"`
	IsShot      bool     `json:"isShot"`
	ShotBy      bool     `json:"shotBy"`
	Details     []string `json:"details"`
}

type SSSPlayerResult struct {
	Seat        int                 `json:"seat"`
	Name        string              `json:"name"`
	TotalWater  int                 `json:"totalWater"`
	ScoreDelta  int                 `json:"scoreDelta"`
	RatingDelta int                 `json:"ratingDelta"`
	IsFoul      bool                `json:"isFoul"`
	IsSpecial   bool                `json:"isSpecial"`
	SpecialHand *SSSSpecialHand     `json:"specialHand,omitempty"`
	IsGrandSlam bool                `json:"isGrandSlam"`
	ShotCount   int                 `json:"shotCount"`
	HeadEval    *SSSEvaluatedTier   `json:"headEval,omitempty"`
	MidEval     *SSSEvaluatedTier   `json:"midEval,omitempty"`
	TailEval    *SSSEvaluatedTier   `json:"tailEval,omitempty"`
	Head        []Card              `json:"head"`
	Mid         []Card              `json:"mid"`
	Tail        []Card              `json:"tail"`
	Matchups    []SSSMatchupSummary `json:"matchups"`
	SummaryTags []string            `json:"summaryTags"`
}

var (
	sssCombos13_5 [][5]int
	sssCombos8_5  [][5]int
)

func init() {
	for a := 0; a < 9; a++ {
		for b := a + 1; b < 10; b++ {
			for c := b + 1; c < 11; c++ {
				for d := c + 1; d < 12; d++ {
					for e := d + 1; e < 13; e++ {
						sssCombos13_5 = append(sssCombos13_5, [5]int{a, b, c, d, e})
					}
				}
			}
		}
	}
	for a := 0; a < 4; a++ {
		for b := a + 1; b < 5; b++ {
			for c := b + 1; c < 6; c++ {
				for d := c + 1; d < 7; d++ {
					for e := d + 1; e < 8; e++ {
						sssCombos8_5 = append(sssCombos8_5, [5]int{a, b, c, d, e})
					}
				}
			}
		}
	}
}

func sssRankChar(r int) string {
	switch r {
	case 14:
		return "A"
	case 13:
		return "K"
	case 12:
		return "Q"
	case 11:
		return "J"
	case 10:
		return "10"
	default:
		return itoa(r)
	}
}

func sortSSSCardsDesc(cards []Card) []Card {
	out := make([]Card, len(cards))
	copy(out, cards)
	sort.Slice(out, func(i, j int) bool {
		if out[i].Rank != out[j].Rank {
			return out[i].Rank > out[j].Rank
		}
		return out[i].SuitVal > out[j].SuitVal
	})
	return out
}

func createShisanshuiDeal(sceneMode string, maxPlayers int) *RoomDeal {
	isEight := maxPlayers == 8 || sceneMode == "eight-realtime" || sceneMode == "eight-booking"
	players := 4
	deckCount := 1
	if isEight {
		players = 8
		deckCount = 2
	}
	suits := []struct {
		sym string
		val int
		red bool
	}{
		{"♠", 4, false}, {"♥", 3, true}, {"♣", 2, false}, {"♦", 1, true},
	}
	deck := make([]Card, 0, deckCount*52)
	for d := 0; d < deckCount; d++ {
		for _, s := range suits {
			for r := 2; r <= 14; r++ {
				lbl := sssRankChar(r)
				deck = append(deck, Card{
					ID:      lbl + "-" + s.sym + "-" + itoa(d),
					Rank:    r,
					SuitVal: s.val,
					Label:   lbl,
					Suit:    s.sym,
					IsRed:   s.red,
				})
			}
		}
	}
	cryptoShuffle(deck)

	seatCards := map[int][]Card{}
	for s := 0; s < players; s++ {
		start := s * 13
		hand := make([]Card, 13)
		copy(hand, deck[start:start+13])
		seatCards[s] = sortSSSCardsDesc(hand)
	}

	return &RoomDeal{
		GameType:    "shisanshui",
		SceneMode:   sceneMode,
		DealID:      "sss-" + itoa(int(nowMs()&0x7fffffff)) + "-" + randomHex(3),
		DeckCount:   deckCount,
		StarterSeat: 0,
		Deck:        deck,
		SeatCards:   seatCards,
		CreatedAt:   nowMs(),
	}
}

func evaluate5CardTier(cards []Card) SSSEvaluatedTier {
	if len(cards) != 5 {
		return SSSEvaluatedTier{Name: "散牌", Type: "high_card", ScoreRank: 0, Cards: cards, DetailLabel: "缺牌"}
	}
	sorted := sortSSSCardsDesc(cards)
	isSameSuit := true
	for i := 1; i < 5; i++ {
		if sorted[i].Suit != sorted[0].Suit {
			isSameSuit = false
			break
		}
	}

	isStraight := false
	straightTierRank := 0.0
	straightHighCardRank := 0
	standardStraight := true
	for i := 1; i < 5; i++ {
		if sorted[i].Rank != sorted[i-1].Rank-1 {
			standardStraight = false
			break
		}
	}
	if standardStraight {
		isStraight = true
		top := sorted[0].Rank
		straightHighCardRank = top
		if top == 14 && sorted[1].Rank == 13 {
			straightTierRank = 14.5
		} else {
			straightTierRank = float64(top)
		}
	} else if sorted[0].Rank == 14 && sorted[1].Rank == 5 && sorted[2].Rank == 4 && sorted[3].Rank == 3 && sorted[4].Rank == 2 {
		isStraight = true
		straightTierRank = 14.2
		straightHighCardRank = 14
	}

	counts := map[int]int{}
	for _, c := range sorted {
		counts[c.Rank]++
	}
	type rankEntry struct {
		rank  int
		count int
	}
	entries := make([]rankEntry, 0, len(counts))
	for r, c := range counts {
		entries = append(entries, rankEntry{rank: r, count: c})
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].count != entries[j].count {
			return entries[i].count > entries[j].count
		}
		return entries[i].rank > entries[j].rank
	})

	// 1. Five of a kind
	if entries[0].count >= 5 {
		rk := entries[0].rank
		return SSSEvaluatedTier{
			Name:        "五同(五条)",
			Type:        "five_of_a_kind",
			ScoreRank:   10*sssMultCat + int64(rk)*sssMultR1 + int64(sorted[0].SuitVal),
			Cards:       sorted,
			DetailLabel: "五条" + sssRankChar(rk),
		}
	}

	// 2. Straight Flush
	if isSameSuit && isStraight {
		topCard := sorted[0]
		for _, c := range sorted {
			if c.Rank == straightHighCardRank {
				topCard = c
				break
			}
		}
		return SSSEvaluatedTier{
			Name:        sorted[0].Suit + "同花顺",
			Type:        "straight_flush",
			ScoreRank:   9*sssMultCat + int64(math.Floor(straightTierRank*100))*sssMultR2 + int64(topCard.SuitVal)*sssMultK1,
			Cards:       sorted,
			DetailLabel: sorted[0].Suit + "同花顺",
		}
	}

	// 3. Quads
	if entries[0].count == 4 {
		qRank := entries[0].rank
		kicker := 0
		if len(entries) > 1 {
			kicker = entries[1].rank
		}
		qSuit := 1
		for _, c := range sorted {
			if c.Rank == qRank {
				qSuit = c.SuitVal
				break
			}
		}
		return SSSEvaluatedTier{
			Name:        "铁支(四条)",
			Type:        "quads",
			ScoreRank:   8*sssMultCat + int64(qRank)*sssMultR1 + int64(kicker)*sssMultR2 + int64(qSuit),
			Cards:       sorted,
			DetailLabel: "铁支" + sssRankChar(qRank),
		}
	}

	// 4. Full House
	if entries[0].count == 3 && len(entries) > 1 && entries[1].count >= 2 {
		tr := entries[0].rank
		pr := entries[1].rank
		tSuit := 1
		for _, c := range sorted {
			if c.Rank == tr {
				tSuit = c.SuitVal
				break
			}
		}
		return SSSEvaluatedTier{
			Name:        "葫芦",
			Type:        "full_house",
			ScoreRank:   7*sssMultCat + int64(tr)*sssMultR1 + int64(pr)*sssMultR2 + int64(tSuit),
			Cards:       sorted,
			DetailLabel: sssRankChar(tr) + "带" + sssRankChar(pr) + "葫芦",
		}
	}

	// 5. Flush
	if isSameSuit {
		sv := sorted[0].SuitVal
		return SSSEvaluatedTier{
			Name: sorted[0].Suit + "同花",
			Type: "flush",
			ScoreRank: 6*sssMultCat +
				int64(sv)*sssMultSuit +
				int64(sorted[0].Rank)*sssMultR2 +
				int64(sorted[1].Rank)*sssMultK1 +
				int64(sorted[2].Rank)*sssMultK2 +
				int64(sorted[3].Rank)*sssMultK3 +
				int64(sorted[4].Rank),
			Cards:       sorted,
			DetailLabel: sorted[0].Suit + "同花" + sssRankChar(sorted[0].Rank) + "领衔",
		}
	}

	// 6. Straight
	if isStraight {
		topCard := sorted[0]
		for _, c := range sorted {
			if c.Rank == straightHighCardRank {
				topCard = c
				break
			}
		}
		lbl := sssRankChar(straightHighCardRank) + "高"
		if straightTierRank == 14.5 {
			lbl = "10JQKA"
		} else if straightTierRank == 14.2 || straightTierRank == 5.2 {
			lbl = "A2345"
		}
		return SSSEvaluatedTier{
			Name:        "顺子",
			Type:        "straight",
			ScoreRank:   5*sssMultCat + int64(math.Floor(straightTierRank*100))*sssMultR2 + int64(topCard.SuitVal)*sssMultK1,
			Cards:       sorted,
			DetailLabel: topCard.Suit + lbl + "顺子",
		}
	}

	// 7. Triplet
	if entries[0].count == 3 {
		tr := entries[0].rank
		var kickers []int
		tSuit := 1
		for _, c := range sorted {
			if c.Rank == tr {
				if c.SuitVal > tSuit {
					tSuit = c.SuitVal
				}
			} else {
				kickers = append(kickers, c.Rank)
			}
		}
		k1, k2 := 0, 0
		if len(kickers) > 0 {
			k1 = kickers[0]
		}
		if len(kickers) > 1 {
			k2 = kickers[1]
		}
		return SSSEvaluatedTier{
			Name:        "三条",
			Type:        "triplet",
			ScoreRank:   4*sssMultCat + int64(tr)*sssMultR1 + int64(k1)*sssMultR2 + int64(k2)*sssMultK1 + int64(tSuit),
			Cards:       sorted,
			DetailLabel: "三条" + sssRankChar(tr),
		}
	}

	// 8. Two Pairs
	if entries[0].count == 2 && len(entries) > 1 && entries[1].count == 2 {
		hp := entries[0].rank
		lp := entries[1].rank
		if lp > hp {
			hp, lp = lp, hp
		}
		kicker := 0
		hpSuit := 1
		for _, c := range sorted {
			if c.Rank == hp {
				if c.SuitVal > hpSuit {
					hpSuit = c.SuitVal
				}
			} else if c.Rank != lp {
				kicker = c.Rank
			}
		}
		return SSSEvaluatedTier{
			Name:        "两对",
			Type:        "two_pairs",
			ScoreRank:   3*sssMultCat + int64(hp)*sssMultR1 + int64(lp)*sssMultR2 + int64(kicker)*sssMultK1 + int64(hpSuit),
			Cards:       sorted,
			DetailLabel: sssRankChar(hp) + "配" + sssRankChar(lp) + "两对",
		}
	}

	// 9. One Pair
	if entries[0].count == 2 {
		pr := entries[0].rank
		var kickers []int
		pSuit := 1
		for _, c := range sorted {
			if c.Rank == pr {
				if c.SuitVal > pSuit {
					pSuit = c.SuitVal
				}
			} else {
				kickers = append(kickers, c.Rank)
			}
		}
		k1, k2, k3 := 0, 0, 0
		if len(kickers) > 0 {
			k1 = kickers[0]
		}
		if len(kickers) > 1 {
			k2 = kickers[1]
		}
		if len(kickers) > 2 {
			k3 = kickers[2]
		}
		return SSSEvaluatedTier{
			Name: "对子",
			Type: "pair",
			ScoreRank: 2*sssMultCat +
				int64(pr)*sssMultR1 +
				int64(k1)*sssMultR2 +
				int64(k2)*sssMultK1 +
				int64(k3)*sssMultK2 +
				int64(pSuit),
			Cards:       sorted,
			DetailLabel: "对" + sssRankChar(pr),
		}
	}

	// 10. High card
	return SSSEvaluatedTier{
		Name: "乌龙(散牌)",
		Type: "high_card",
		ScoreRank: 1*sssMultCat +
			int64(sorted[0].Rank)*sssMultR1 +
			int64(sorted[1].Rank)*sssMultR2 +
			int64(sorted[2].Rank)*sssMultK1 +
			int64(sorted[3].Rank)*sssMultK2 +
			int64(sorted[4].Rank)*sssMultK3 +
			int64(sorted[0].SuitVal),
		Cards:       sorted,
		DetailLabel: sssRankChar(sorted[0].Rank) + "高散牌",
	}
}

func evaluate3CardTier(cards []Card) SSSEvaluatedTier {
	if len(cards) != 3 {
		return SSSEvaluatedTier{Name: "散牌", Type: "high_card", ScoreRank: 0, Cards: cards, DetailLabel: "缺牌"}
	}
	sorted := sortSSSCardsDesc(cards)
	if sorted[0].Rank == sorted[1].Rank && sorted[1].Rank == sorted[2].Rank {
		rk := sorted[0].Rank
		name := "冲三条"
		if rk == 14 {
			name = "冲天三条A"
		}
		return SSSEvaluatedTier{
			Name:        name,
			Type:        "triplet",
			ScoreRank:   4*sssMultCat + int64(rk)*sssMultR1 + int64(sorted[0].SuitVal),
			Cards:       sorted,
			DetailLabel: "冲三" + sssRankChar(rk),
		}
	}
	if sorted[0].Rank == sorted[1].Rank {
		pr := sorted[0].Rank
		k := sorted[2].Rank
		name := "头道对子"
		if pr == 14 {
			name = "头道冲对A"
		}
		return SSSEvaluatedTier{
			Name:        name,
			Type:        "pair",
			ScoreRank:   2*sssMultCat + int64(pr)*sssMultR1 + int64(k)*sssMultR2 + int64(sorted[0].SuitVal),
			Cards:       sorted,
			DetailLabel: "对" + sssRankChar(pr) + "带" + sssRankChar(k),
		}
	}
	if sorted[1].Rank == sorted[2].Rank {
		pr := sorted[1].Rank
		k := sorted[0].Rank
		name := "头道对子"
		if pr == 14 {
			name = "头道冲对A"
		}
		return SSSEvaluatedTier{
			Name:        name,
			Type:        "pair",
			ScoreRank:   2*sssMultCat + int64(pr)*sssMultR1 + int64(k)*sssMultR2 + int64(sorted[1].SuitVal),
			Cards:       sorted,
			DetailLabel: "对" + sssRankChar(pr) + "带" + sssRankChar(k),
		}
	}
	return SSSEvaluatedTier{
		Name:        "头道乌龙",
		Type:        "high_card",
		ScoreRank:   1*sssMultCat + int64(sorted[0].Rank)*sssMultR1 + int64(sorted[1].Rank)*sssMultR2 + int64(sorted[2].Rank)*sssMultK1 + int64(sorted[0].SuitVal),
		Cards:       sorted,
		DetailLabel: sssRankChar(sorted[0].Rank) + "高散牌",
	}
}

func isFoulHand(head, mid, tail []Card) bool {
	if len(head) != 3 || len(mid) != 5 || len(tail) != 5 {
		return false
	}
	hEval := evaluate3CardTier(head)
	mEval := evaluate5CardTier(mid)
	tEval := evaluate5CardTier(tail)
	if mEval.ScoreRank > tEval.ScoreRank {
		return true
	}
	if hEval.ScoreRank > mEval.ScoreRank {
		return true
	}
	return false
}

func getSSSTierBonusWater(tierName string, eval SSSEvaluatedTier) (int, string) {
	switch tierName {
	case "head":
		if eval.Type == "triplet" {
			return 2, "头道冲三条 (+3水)"
		}
	case "mid":
		switch eval.Type {
		case "five_of_a_kind":
			return 9, "中道五同至尊 (+10水)"
		case "straight_flush":
			return 9, "中道同花顺 (+10水)"
		case "quads":
			return 7, "中道四带一铁支 (+8水)"
		case "full_house":
			return 1, "中道葫芦 (+2水)"
		}
	case "tail":
		switch eval.Type {
		case "five_of_a_kind":
			return 4, "尾道五同至尊 (+5水)"
		case "straight_flush":
			return 4, "尾道同花顺 (+5水)"
		case "quads":
			return 3, "尾道四带一铁支 (+4水)"
		}
	}
	return 0, ""
}

// ==============================================================================
// Special Natural Hands Detection
// ==============================================================================

func is3CardStraight(cards []Card) bool {
	if len(cards) != 3 {
		return false
	}
	s := sortSSSCardsDesc(cards)
	if s[0].Rank == s[1].Rank+1 && s[1].Rank == s[2].Rank+1 {
		return true
	}
	return s[0].Rank == 14 && s[1].Rank == 3 && s[2].Rank == 2
}

func is3CardFlush(cards []Card) bool {
	return len(cards) == 3 && cards[0].Suit == cards[1].Suit && cards[1].Suit == cards[2].Suit
}

func is5CardFlush(cards []Card) bool {
	if len(cards) != 5 {
		return false
	}
	for i := 1; i < 5; i++ {
		if cards[i].Suit != cards[0].Suit {
			return false
		}
	}
	return true
}

func is5CardStraight(cards []Card) bool {
	if len(cards) != 5 {
		return false
	}
	s := sortSSSCardsDesc(cards)
	consecutive := true
	for i := 1; i < 5; i++ {
		if s[i].Rank != s[i-1].Rank-1 {
			consecutive = false
			break
		}
	}
	if consecutive {
		return true
	}
	return s[0].Rank == 14 && s[1].Rank == 5 && s[2].Rank == 4 && s[3].Rank == 3 && s[4].Rank == 2
}

func analyzeSixAndHalfPairsGo(cards []Card) (bool, int, *SSSLayout) {
	byRank := map[int][]Card{}
	for _, c := range cards {
		byRank[c.Rank] = append(byRank[c.Rank], c)
	}
	for _, list := range byRank {
		if len(list) >= 5 {
			return false, 0, nil
		}
	}
	var quadRanks, pairRanks, singleRanks []int
	tripCount := 0
	for r, list := range byRank {
		switch len(list) {
		case 4:
			quadRanks = append(quadRanks, r)
		case 3:
			tripCount++
		case 2:
			pairRanks = append(pairRanks, r)
		case 1:
			singleRanks = append(singleRanks, r)
		}
	}
	if tripCount != 0 || len(singleRanks) != 1 || len(pairRanks)+len(quadRanks)*2 != 6 {
		return false, 0, nil
	}
	sort.Slice(quadRanks, func(i, j int) bool { return quadRanks[i] > quadRanks[j] })
	sort.Slice(pairRanks, func(i, j int) bool { return pairRanks[i] > pairRanks[j] })
	single := byRank[singleRanks[0]][0]

	var head, mid, tail []Card
	switch len(quadRanks) {
	case 0:
		p1, p2, p3, p4, p5, p6 := byRank[pairRanks[0]], byRank[pairRanks[1]], byRank[pairRanks[2]], byRank[pairRanks[3]], byRank[pairRanks[4]], byRank[pairRanks[5]]
		tail = append(append(append([]Card{}, p1...), p2...), single)
		mid = append(append(append([]Card{}, p3...), p4...), p6[0])
		head = append(append([]Card{}, p5...), p6[1])
	case 1:
		q1 := byRank[quadRanks[0]]
		p1, p2, p3, p4 := byRank[pairRanks[0]], byRank[pairRanks[1]], byRank[pairRanks[2]], byRank[pairRanks[3]]
		tail = append(append([]Card{}, q1...), single)
		mid = append(append(append([]Card{}, p1...), p2...), p4[0])
		head = append(append([]Card{}, p3...), p4[1])
	case 2:
		q1, q2 := byRank[quadRanks[0]], byRank[quadRanks[1]]
		p1, p2 := byRank[pairRanks[0]], byRank[pairRanks[1]]
		tail = append(append([]Card{}, q1...), single)
		mid = append(append([]Card{}, q2...), p2[0])
		head = append(append([]Card{}, p1...), p2[1])
	default:
		return false, 0, nil
	}
	if isFoulHand(head, mid, tail) {
		return false, 0, nil
	}
	return true, len(quadRanks), &SSSLayout{Head: head, Mid: mid, Tail: tail}
}

func analyzeFivePairsOneTripletGo(cards []Card) (bool, int, *SSSLayout) {
	byRank := map[int][]Card{}
	for _, c := range cards {
		byRank[c.Rank] = append(byRank[c.Rank], c)
	}
	for _, list := range byRank {
		if len(list) >= 5 {
			return false, 0, nil
		}
	}
	var quadRanks, tripRanks, pairRanks []int
	for r, list := range byRank {
		switch len(list) {
		case 4:
			quadRanks = append(quadRanks, r)
		case 3:
			tripRanks = append(tripRanks, r)
		case 2:
			pairRanks = append(pairRanks, r)
		}
	}
	if len(tripRanks) != 1 || len(pairRanks)+len(quadRanks)*2 != 5 {
		return false, 0, nil
	}
	sort.Slice(quadRanks, func(i, j int) bool { return quadRanks[i] > quadRanks[j] })
	sort.Slice(pairRanks, func(i, j int) bool { return pairRanks[i] > pairRanks[j] })
	trip := byRank[tripRanks[0]]

	var head, mid, tail []Card
	switch len(quadRanks) {
	case 0:
		p1, p2, p3, p4, p5 := byRank[pairRanks[0]], byRank[pairRanks[1]], byRank[pairRanks[2]], byRank[pairRanks[3]], byRank[pairRanks[4]]
		tail = append(append([]Card{}, trip...), p1...)
		mid = append(append(append([]Card{}, p2...), p3...), p5[0])
		head = append(append([]Card{}, p4...), p5[1])
	case 1:
		q1 := byRank[quadRanks[0]]
		p1, p2, p3 := byRank[pairRanks[0]], byRank[pairRanks[1]], byRank[pairRanks[2]]
		tail = append(append([]Card{}, q1...), p3[0])
		mid = append(append([]Card{}, trip...), p1...)
		head = append(append([]Card{}, p2...), p3[1])
	case 2:
		q1, q2 := byRank[quadRanks[0]], byRank[quadRanks[1]]
		p1 := byRank[pairRanks[0]]
		tail = append(append([]Card{}, q1...), p1[0])
		mid = append(append([]Card{}, q2...), p1[1])
		head = append([]Card{}, trip...)
	default:
		return false, 0, nil
	}
	if isFoulHand(head, mid, tail) {
		return false, 0, nil
	}
	return true, len(quadRanks), &SSSLayout{Head: head, Mid: mid, Tail: tail}
}

func layoutFoulFreeGeneralGo(sorted []Card) *SSSLayout {
	t5 := append([]Card{}, sorted[0:5]...)
	m5 := append([]Card{}, sorted[5:10]...)
	h3 := append([]Card{}, sorted[10:13]...)
	if evaluate5CardTier(m5).ScoreRank > evaluate5CardTier(t5).ScoreRank {
		t5, m5 = m5, t5
	}
	return &SSSLayout{Head: h3, Mid: m5, Tail: t5}
}

// detectSSSAutoSpecialHandWithLayout detects special hands that are recognized directly from 13 raw cards:
// 一条清龙 (52分), 一条龙 (26分), 五对三条 (6分), 六对半 (6分).
func detectSSSAutoSpecialHandWithLayout(cards []Card) (*SSSSpecialHand, *SSSLayout) {
	if len(cards) != 13 {
		return nil, nil
	}
	sorted := sortSSSCardsDesc(cards)
	byRank := map[int]int{}
	bySuit := map[string]int{}
	for _, c := range sorted {
		byRank[c.Rank]++
		bySuit[c.Suit]++
	}
	// 1. 一条清龙 (52分): 13张同花顺 (2..A)
	if len(byRank) == 13 && len(bySuit) == 1 {
		return &SSSSpecialHand{Type: "supreme_dragon", Name: "一条清龙", BonusWater: 52, Desc: "同花2至A一条龙，直接通杀全场 (+52分)"}, &SSSLayout{
			Head: append([]Card{}, sorted[10:13]...),
			Mid:  append([]Card{}, sorted[5:10]...),
			Tail: append([]Card{}, sorted[0:5]...),
		}
	}
	// 2. 一条龙 (26分): 2..A 各1张
	if len(byRank) == 13 {
		return &SSSSpecialHand{Type: "dragon", Name: "一条龙", BonusWater: 26, Desc: "2至A十三张通顺无重 (+26分)"}, layoutFoulFreeGeneralGo(sorted)
	}
	// 3. 六对半体系（含五对三条及带四条变体，统一 6分）
	if ok, qCnt, lay := analyzeFivePairsOneTripletGo(sorted); ok && lay != nil {
		desc := "六对半(五对三条) (+6分)"
		if qCnt > 0 {
			desc = "六对半(五对三条·带四条) · 点【免摆】+6分；按正常开牌比水则依实际三道计分"
		}
		return &SSSSpecialHand{Type: "five_pairs_one_triplet", Name: "五对三条", BonusWater: 6, Desc: desc}, lay
	}
	if ok, qCnt, lay := analyzeSixAndHalfPairsGo(sorted); ok && lay != nil {
		desc := "六对半 (六对一单) (+6分)"
		if qCnt > 0 {
			desc = "六对半(含四条) · 点【免摆】+6分；按正常开牌比水则依实际三道计分"
		}
		return &SSSSpecialHand{Type: "six_and_half_pairs", Name: "六对半", BonusWater: 6, Desc: desc}, lay
	}
	return nil, nil
}

// detectSSSArrangedSpecialHand detects 三同花 (6分) and 三顺子 (6分) only after the player arranges 3/5/5 tiers.
func detectSSSArrangedSpecialHand(head, mid, tail []Card) *SSSSpecialHand {
	if len(head) != 3 || len(mid) != 5 || len(tail) != 5 {
		return nil
	}
	if is3CardFlush(head) && is5CardFlush(mid) && is5CardFlush(tail) {
		return &SSSSpecialHand{Type: "three_flushes", Name: "三同花", BonusWater: 6, Desc: "头中尾三道各成同花 (+6分)"}
	}
	if is3CardStraight(head) && is5CardStraight(mid) && is5CardStraight(tail) {
		return &SSSSpecialHand{Type: "three_straights", Name: "三顺子", BonusWater: 6, Desc: "头中尾三道皆为顺子 (+6分)"}
	}
	return nil
}

func detectSSSSpecialHandForLayout(head, mid, tail []Card) *SSSSpecialHand {
	all := append(append(append([]Card{}, head...), mid...), tail...)
	if sp, _ := detectSSSAutoSpecialHandWithLayout(all); sp != nil {
		return sp
	}
	return detectSSSArrangedSpecialHand(head, mid, tail)
}

func detectSSSSpecialHandWithLayout(cards []Card) (*SSSSpecialHand, *SSSLayout) {
	return detectSSSAutoSpecialHandWithLayout(cards)
}

func detectSSSSpecialHand(cards []Card) *SSSSpecialHand {
	sp, _ := detectSSSAutoSpecialHandWithLayout(cards)
	return sp
}

func evaluateSSSLayoutFitness(head, mid, tail []Card) float64 {
	if isFoulHand(head, mid, tail) {
		return -1_000_000_000
	}
	hEval := evaluate3CardTier(head)
	mEval := evaluate5CardTier(mid)
	tEval := evaluate5CardTier(tail)
	hb, _ := getSSSTierBonusWater("head", hEval)
	mb, _ := getSSSTierBonusWater("mid", mEval)
	tb, _ := getSSSTierBonusWater("tail", tEval)

	var score float64
	score += float64(hb*3000 + mb*2500 + tb*2000)

	// Head base weight (high impact because 3 cards often wins with pair/A)
	switch hEval.Type {
	case "triplet":
		score += 4200 + float64(head[0].Rank)*40
	case "pair":
		score += 1800 + float64(hEval.ScoreRank%sssMultCat)/float64(sssMultR1)*30
	default:
		score += float64(head[0].Rank) * 18
	}

	// Mid weight
	mCat := float64(mEval.ScoreRank / sssMultCat)
	score += mCat*1200 + float64(mEval.ScoreRank%sssMultCat)/float64(sssMultR1)*15

	// Tail weight
	tCat := float64(tEval.ScoreRank / sssMultCat)
	score += tCat*900 + float64(tEval.ScoreRank%sssMultCat)/float64(sssMultR1)*10

	return score
}

func autoArrangeThirteen(cards []Card) SSSLayout {
	if len(cards) != 13 {
		return SSSLayout{Head: cards}
	}
	sorted := sortSSSCardsDesc(cards)
	if sp, lay := detectSSSAutoSpecialHandWithLayout(sorted); sp != nil {
		if lay != nil && !isFoulHand(lay.Head, lay.Mid, lay.Tail) {
			lay.SpecialHand = sp
			return *lay
		}
		return SSSLayout{
			Head:        sorted[10:13],
			Mid:         sorted[5:10],
			Tail:        sorted[0:5],
			SpecialHand: sp,
		}
	}

	bestScore := -1e18
	var bestHead, bestMid, bestTail []Card
	var tail [5]Card
	var mid [5]Card
	var rem8 [8]Card
	var head [3]Card

	for _, c13 := range sssCombos13_5 {
		tail[0], tail[1], tail[2], tail[3], tail[4] = sorted[c13[0]], sorted[c13[1]], sorted[c13[2]], sorted[c13[3]], sorted[c13[4]]
		tEval := evaluate5CardTier(tail[:])
		if tEval.ScoreRank < 2*sssMultCat && bestScore > 0 {
			continue
		}
		// Build remaining 8
		ri := 0
		ci := 0
		for i := 0; i < 13; i++ {
			if ci < 5 && c13[ci] == i {
				ci++
				continue
			}
			rem8[ri] = sorted[i]
			ri++
		}
		for _, c8 := range sssCombos8_5 {
			mid[0], mid[1], mid[2], mid[3], mid[4] = rem8[c8[0]], rem8[c8[1]], rem8[c8[2]], rem8[c8[3]], rem8[c8[4]]
			hi := 0
			mi := 0
			for i := 0; i < 8; i++ {
				if mi < 5 && c8[mi] == i {
					mi++
					continue
				}
				head[hi] = rem8[i]
				hi++
			}
			fit := evaluateSSSLayoutFitness(head[:], mid[:], tail[:])
			if fit > bestScore {
				bestScore = fit
				bestHead = append([]Card{}, head[:]...)
				bestMid = append([]Card{}, mid[:]...)
				bestTail = append([]Card{}, tail[:]...)
			}
		}
	}
	if len(bestHead) != 3 {
		return SSSLayout{
			Head: sorted[10:13],
			Mid:  sorted[5:10],
			Tail: sorted[0:5],
		}
	}
	return SSSLayout{
		Head: bestHead,
		Mid:  bestMid,
		Tail: bestTail,
	}
}

func breakSpecialHandTie(p1, p2 sssPlayerPrep) int {
	spA := p1.specialHand
	spB := p2.specialHand
	if spA == nil || spB == nil {
		return 0
	}
	aCards := p1.allCards
	bCards := p2.allCards
	sp := spA

	// 不同特殊牌型同分或三同花/三顺子：按实际阵型尾道 -> 中道 -> 头道逐道比对
	if spA.Type != spB.Type || spA.Type == "three_flushes" || spA.Type == "three_straights" {
		layA := &SSSLayout{Head: p1.head, Mid: p1.mid, Tail: p1.tail}
		if spA.Type != "three_flushes" && spA.Type != "three_straights" {
			if _, recA := detectSSSAutoSpecialHandWithLayout(aCards); recA != nil {
				layA = recA
			}
		}
		layB := &SSSLayout{Head: p2.head, Mid: p2.mid, Tail: p2.tail}
		if spB.Type != "three_flushes" && spB.Type != "three_straights" {
			if _, recB := detectSSSAutoSpecialHandWithLayout(bCards); recB != nil {
				layB = recB
			}
		}
		aT := evaluate5CardTier(layA.Tail).ScoreRank
		bT := evaluate5CardTier(layB.Tail).ScoreRank
		if aT != bT {
			if aT > bT {
				return 1
			}
			return -1
		}
		aM := evaluate5CardTier(layA.Mid).ScoreRank
		bM := evaluate5CardTier(layB.Mid).ScoreRank
		if aM != bM {
			if aM > bM {
				return 1
			}
			return -1
		}
		aH := evaluate3CardTier(layA.Head).ScoreRank
		bH := evaluate3CardTier(layB.Head).ScoreRank
		if aH != bH {
			if aH > bH {
				return 1
			}
			return -1
		}
		return 0
	}

	if sp.Type == "six_and_half_pairs" || sp.Type == "five_pairs_one_triplet" {
		extractGroups := func(list []Card) (quads []int, trip int, pairs []int, single Card, byRank map[int][]Card) {
			byRank = map[int][]Card{}
			for _, c := range list {
				byRank[c.Rank] = append(byRank[c.Rank], c)
			}
			for r, cs := range byRank {
				switch len(cs) {
				case 4:
					quads = append(quads, r)
				case 3:
					trip = r
				case 2:
					pairs = append(pairs, r)
				case 1:
					single = cs[0]
				}
			}
			sort.Slice(quads, func(i, j int) bool { return quads[i] > quads[j] })
			sort.Slice(pairs, func(i, j int) bool { return pairs[i] > pairs[j] })
			return
		}
		maxSuit := func(cs []Card) int {
			m := 0
			for _, c := range cs {
				if c.SuitVal > m {
					m = c.SuitVal
				}
			}
			return m
		}
		q1, t1, p1, s1, m1 := extractGroups(aCards)
		q2, t2, p2, s2, m2 := extractGroups(bCards)
		for i := 0; i < len(q1) && i < len(q2); i++ {
			if q1[i] != q2[i] {
				if q1[i] > q2[i] {
					return 1
				}
				return -1
			}
		}
		if t1 != t2 {
			if t1 > t2 {
				return 1
			}
			return -1
		}
		if t1 > 0 {
			ms1, ms2 := maxSuit(m1[t1]), maxSuit(m2[t2])
			if ms1 != ms2 {
				if ms1 > ms2 {
					return 1
				}
				return -1
			}
		}
		for i := 0; i < len(p1) && i < len(p2); i++ {
			if p1[i] != p2[i] {
				if p1[i] > p2[i] {
					return 1
				}
				return -1
			}
			ms1, ms2 := maxSuit(m1[p1[i]]), maxSuit(m2[p2[i]])
			if ms1 != ms2 {
				if ms1 > ms2 {
					return 1
				}
				return -1
			}
		}
		if s1.Rank != s2.Rank {
			if s1.Rank > s2.Rank {
				return 1
			}
			return -1
		}
		if s1.SuitVal != s2.SuitVal {
			if s1.SuitVal > s2.SuitVal {
				return 1
			}
			return -1
		}
		return 0
	}

	sa := sortSSSCardsDesc(aCards)
	sb := sortSSSCardsDesc(bCards)
	for i := 0; i < len(sa) && i < len(sb); i++ {
		if sa[i].Rank != sb[i].Rank {
			if sa[i].Rank > sb[i].Rank {
				return 1
			}
			return -1
		}
	}
	for i := 0; i < len(sa) && i < len(sb); i++ {
		if sa[i].SuitVal != sb[i].SuitVal {
			if sa[i].SuitVal > sb[i].SuitVal {
				return 1
			}
			return -1
		}
	}
	return 0
}

type sssPlayerPrep struct {
	seat        int
	name        string
	head        []Card
	mid         []Card
	tail        []Card
	allCards    []Card
	isFoul      bool
	isSpecial   bool
	specialHand *SSSSpecialHand
	headEval    SSSEvaluatedTier
	midEval     SSSEvaluatedTier
	tailEval    SSSEvaluatedTier
}

func prepareSSSPlayer(seat int, name string, sub ShisanshuiSubmission) sssPlayerPrep {
	var head, mid, tail []Card
	if sub.Tiers != nil {
		head = sub.Tiers.Head
		mid = sub.Tiers.Mid
		tail = sub.Tiers.Tail
	} else if sub.RawTiers != nil {
		head = sub.RawTiers.Front
		mid = sub.RawTiers.Mid
		tail = sub.RawTiers.Back
	}
	all := append(append(append([]Card{}, head...), mid...), tail...)
	var sp *SSSSpecialHand
	if sub.IsSpecial {
		sp = detectSSSSpecialHandForLayout(head, mid, tail)
	}
	hEval := evaluate3CardTier(head)
	mEval := evaluate5CardTier(mid)
	tEval := evaluate5CardTier(tail)
	foul := sp == nil && isFoulHand(head, mid, tail)
	return sssPlayerPrep{
		seat:        seat,
		name:        name,
		head:        head,
		mid:         mid,
		tail:        tail,
		allCards:    all,
		isFoul:      foul,
		isSpecial:   sp != nil,
		specialHand: sp,
		headEval:    hEval,
		midEval:     mEval,
		tailEval:    tEval,
	}
}

func compareTwoSSSPlayers(p1, p2 sssPlayerPrep) (netWater int, isShot bool, shotBy bool, details []string) {
	// Case 1: Special hands
	if p1.specialHand != nil || p2.specialHand != nil {
		if p1.specialHand != nil && p2.specialHand == nil {
			w := p1.specialHand.BonusWater
			return w, false, false, []string{p1.specialHand.Name + " 通杀 (+" + itoa(w) + "水)"}
		}
		if p2.specialHand != nil && p1.specialHand == nil {
			w := p2.specialHand.BonusWater
			return -w, false, false, []string{"被对手 " + p2.specialHand.Name + " 击败 (-" + itoa(w) + "水)"}
		}
		if p1.specialHand != nil && p2.specialHand != nil {
			if p1.specialHand.BonusWater > p2.specialHand.BonusWater {
				diff := p1.specialHand.BonusWater - p2.specialHand.BonusWater
				return diff, false, false, []string{p1.specialHand.Name + " 压制 " + p2.specialHand.Name + " (净差+" + itoa(diff) + "水)"}
			}
			if p2.specialHand.BonusWater > p1.specialHand.BonusWater {
				diff := p2.specialHand.BonusWater - p1.specialHand.BonusWater
				return -diff, false, false, []string{p2.specialHand.Name + " 压制 " + p1.specialHand.Name + " (净差-" + itoa(diff) + "水)"}
			}
			tie := breakSpecialHandTie(p1, p2)
			if tie > 0 {
				w := p1.specialHand.BonusWater
				return w, false, false, []string{"同特殊牌型比大胜出 (+" + itoa(w) + "水)"}
			}
			if tie < 0 {
				w := p2.specialHand.BonusWater
				return -w, false, false, []string{"同特殊牌型比大落败 (-" + itoa(w) + "水)"}
			}
			return 0, false, false, []string{"同特殊牌型平水 (0水)"}
		}
	}

	// Case 2: Foul checks (base 3 doubles to 6, tier bonuses added once)
	if p1.isFoul && p2.isFoul {
		return 0, false, false, []string{"双方相公倒水互免 (0水)"}
	}
	if p1.isFoul {
		hb, _ := getSSSTierBonusWater("head", p2.headEval)
		mb, _ := getSSSTierBonusWater("mid", p2.midEval)
		tb, _ := getSSSTierBonusWater("tail", p2.tailEval)
		loss := 6 + hb + mb + tb
		return -loss, false, true, []string{"己方倒水相公被通打 (-" + itoa(loss) + "水)"}
	}
	if p2.isFoul {
		hb, _ := getSSSTierBonusWater("head", p1.headEval)
		mb, _ := getSSSTierBonusWater("mid", p1.midEval)
		tb, _ := getSSSTierBonusWater("tail", p1.tailEval)
		gain := 6 + hb + mb + tb
		return gain, true, false, []string{"对手倒水相公全收打枪 (+" + itoa(gain) + "水)"}
	}

	// Case 3: Normal 3-tier comparison (total water = base + bonus doubles on 3-tier shot)
	rawBase := 0
	rawBonus := 0
	p1Wins := 0
	p2Wins := 0

	// Head
	if p1.headEval.ScoreRank > p2.headEval.ScoreRank {
		b1, _ := getSSSTierBonusWater("head", p1.headEval)
		b2, _ := getSSSTierBonusWater("head", p2.headEval)
		nb := b1 - b2
		if nb < 0 {
			nb = 0
		}
		rawBase++
		rawBonus += nb
		p1Wins++
		details = append(details, "头道胜 "+p1.headEval.DetailLabel+" (+"+itoa(1+nb)+")")
	} else if p2.headEval.ScoreRank > p1.headEval.ScoreRank {
		b1, _ := getSSSTierBonusWater("head", p1.headEval)
		b2, _ := getSSSTierBonusWater("head", p2.headEval)
		nb := b2 - b1
		if nb < 0 {
			nb = 0
		}
		rawBase--
		rawBonus -= nb
		p2Wins++
		details = append(details, "头道负 "+p2.headEval.DetailLabel+" (-"+itoa(1+nb)+")")
	} else {
		details = append(details, "头道打平 (0)")
	}

	// Mid
	if p1.midEval.ScoreRank > p2.midEval.ScoreRank {
		b1, _ := getSSSTierBonusWater("mid", p1.midEval)
		b2, _ := getSSSTierBonusWater("mid", p2.midEval)
		nb := b1 - b2
		if nb < 0 {
			nb = 0
		}
		rawBase++
		rawBonus += nb
		p1Wins++
		details = append(details, "中道胜 "+p1.midEval.DetailLabel+" (+"+itoa(1+nb)+")")
	} else if p2.midEval.ScoreRank > p1.midEval.ScoreRank {
		b1, _ := getSSSTierBonusWater("mid", p1.midEval)
		b2, _ := getSSSTierBonusWater("mid", p2.midEval)
		nb := b2 - b1
		if nb < 0 {
			nb = 0
		}
		rawBase--
		rawBonus -= nb
		p2Wins++
		details = append(details, "中道负 "+p2.midEval.DetailLabel+" (-"+itoa(1+nb)+")")
	} else {
		details = append(details, "中道打平 (0)")
	}

	// Tail
	if p1.tailEval.ScoreRank > p2.tailEval.ScoreRank {
		b1, _ := getSSSTierBonusWater("tail", p1.tailEval)
		b2, _ := getSSSTierBonusWater("tail", p2.tailEval)
		nb := b1 - b2
		if nb < 0 {
			nb = 0
		}
		rawBase++
		rawBonus += nb
		p1Wins++
		details = append(details, "尾道胜 "+p1.tailEval.DetailLabel+" (+"+itoa(1+nb)+")")
	} else if p2.tailEval.ScoreRank > p1.tailEval.ScoreRank {
		b1, _ := getSSSTierBonusWater("tail", p1.tailEval)
		b2, _ := getSSSTierBonusWater("tail", p2.tailEval)
		nb := b2 - b1
		if nb < 0 {
			nb = 0
		}
		rawBase--
		rawBonus -= nb
		p2Wins++
		details = append(details, "尾道负 "+p2.tailEval.DetailLabel+" (-"+itoa(1+nb)+")")
	} else {
		details = append(details, "尾道打平 (0)")
	}

	rawWater := rawBase + rawBonus
	multiplier := 1
	if p1Wins == 3 {
		isShot = true
		multiplier = 2
		details = append(details, "🔫 打枪三道全胜总水数翻倍 ("+itoa(rawWater)+"×2="+itoa(rawWater*multiplier)+")！")
	} else if p2Wins == 3 {
		shotBy = true
		multiplier = 2
		details = append(details, "💥 被对手三道打枪总水数翻倍 ("+itoa(rawWater)+"×2="+itoa(rawWater*multiplier)+")！")
	}
	return rawWater * multiplier, isShot, shotBy, details
}

func settleAllSSSPlayers(preps []sssPlayerPrep, pointValuePerWater int) []SSSPlayerResult {
	n := len(preps)
	results := make([]SSSPlayerResult, n)
	pairNet := make([][]int, n)
	pairShot := make([][]bool, n)
	pairShotBy := make([][]bool, n)
	pairDetails := make([][][]string, n)
	for i := 0; i < n; i++ {
		pairNet[i] = make([]int, n)
		pairShot[i] = make([]bool, n)
		pairShotBy[i] = make([]bool, n)
		pairDetails[i] = make([][]string, n)
	}

	shotCounts := make([]int, n)
	for i := 0; i < n; i++ {
		for j := i + 1; j < n; j++ {
			w, sh, shBy, det := compareTwoSSSPlayers(preps[i], preps[j])
			pairNet[i][j] = w
			pairNet[j][i] = -w
			pairShot[i][j] = sh
			pairShotBy[i][j] = shBy
			pairShot[j][i] = shBy
			pairShotBy[j][i] = sh
			pairDetails[i][j] = det
			pairDetails[j][i] = det
			if sh {
				shotCounts[i]++
			}
			if shBy {
				shotCounts[j]++
			}
		}
	}

	// Grand slam (全垒打): shot all N-1 opponents (for N>=4)
	grandSlamIdx := -1
	for i := 0; i < n; i++ {
		if n >= 4 && shotCounts[i] == n-1 && !preps[i].isFoul {
			grandSlamIdx = i
			break
		}
	}
	if grandSlamIdx >= 0 {
		for j := 0; j < n; j++ {
			if j == grandSlamIdx {
				continue
			}
			pairNet[grandSlamIdx][j] *= 2
			pairNet[j][grandSlamIdx] *= 2
		}
	}

	for i := 0; i < n; i++ {
		totalW := 0
		matchups := make([]SSSMatchupSummary, 0, n-1)
		for j := 0; j < n; j++ {
			if i == j {
				continue
			}
			totalW += pairNet[i][j]
			matchups = append(matchups, SSSMatchupSummary{
				AgainstSeat: preps[j].seat,
				AgainstName: preps[j].name,
				NetWater:    pairNet[i][j],
				IsShot:      pairShot[i][j],
				ShotBy:      pairShotBy[i][j],
				Details:     pairDetails[i][j],
			})
		}
		var tags []string
		if preps[i].isFoul {
			tags = append(tags, "倒水相公")
		}
		if preps[i].specialHand != nil {
			tags = append(tags, preps[i].specialHand.Name)
		}
		if grandSlamIdx == i {
			tags = append(tags, "🏆 全垒打通杀 (×2)")
		} else if shotCounts[i] > 0 {
			tags = append(tags, "🔫 打枪 "+itoa(shotCounts[i])+" 家")
		}
		hCopy := preps[i].headEval
		mCopy := preps[i].midEval
		tCopy := preps[i].tailEval
		results[i] = SSSPlayerResult{
			Seat:        preps[i].seat,
			Name:        preps[i].name,
			TotalWater:  totalW,
			ScoreDelta:  totalW * pointValuePerWater,
			RatingDelta: int(math.Round(float64(totalW) * 2.5)),
			IsFoul:      preps[i].isFoul,
			IsSpecial:   preps[i].isSpecial,
			SpecialHand: preps[i].specialHand,
			IsGrandSlam: grandSlamIdx == i,
			ShotCount:   shotCounts[i],
			HeadEval:    &hCopy,
			MidEval:     &mCopy,
			TailEval:    &tCopy,
			Head:        preps[i].head,
			Mid:         preps[i].mid,
			Tail:        preps[i].tail,
			Matchups:    matchups,
			SummaryTags: tags,
		}
	}
	return results
}

// ==============================================================================
// Shisanshui Authoritative Realtime Server Engine
// ==============================================================================

func getSSSTotalSeats(room *RoomState) int {
	if room != nil && room.MaxPlayers == 8 {
		return 8
	}
	if room != nil && (room.SceneMode == "eight-realtime" || room.SceneMode == "eight-booking") {
		return 8
	}
	if room != nil && room.Deal != nil && room.Deal.DeckCount == 2 {
		return 8
	}
	return 4
}

func settleShisanshuiRound(ctx *HubContext, room *RoomState, isTimeout bool) {
	if room == nil || room.BoardState == nil {
		return
	}
	bs := room.BoardState
	if bs.Phase == "ended" {
		return
	}
	if bs.ShisanshuiSubmissions == nil {
		bs.ShisanshuiSubmissions = map[string]ShisanshuiSubmission{}
	}
	totalSeats := getSSSTotalSeats(room)
	for s := 0; s < totalSeats; s++ {
		if _, ok := bs.ShisanshuiSubmissions[itoa(s)]; !ok {
			var hand []Card
			if room.Deal != nil && room.Deal.SeatCards != nil {
				hand = room.Deal.SeatCards[s]
			}
			lay := autoArrangeThirteen(hand)
			hE := evaluate3CardTier(lay.Head)
			mE := evaluate5CardTier(lay.Mid)
			tE := evaluate5CardTier(lay.Tail)
			bs.ShisanshuiSubmissions[itoa(s)] = ShisanshuiSubmission{
				Seat:  s,
				Tiers: &SSSTiers{Head: lay.Head, Mid: lay.Mid, Tail: lay.Tail},
				RawTiers: &SSSRawTiers{
					Front:       lay.Head,
					Mid:         lay.Mid,
					Back:        lay.Tail,
					FrontLabel:  hE.Name,
					MidLabel:    mE.Name,
					BackLabel:   tE.Name,
					SpecialHand: lay.SpecialHand,
				},
				IsSpecial:     lay.SpecialHand != nil,
				AutoSubmitted: true,
				SubmittedAt:   nowMs(),
			}
		}
	}

	preps := make([]sssPlayerPrep, 0, totalSeats)
	for s := 0; s < totalSeats; s++ {
		sub := bs.ShisanshuiSubmissions[itoa(s)]
		pName := "牌友" + itoa(s+1)
		for _, pl := range room.Players {
			if pl.Seat == s && pl.Name != "" {
				pName = pl.Name
				break
			}
		}
		preps = append(preps, prepareSSSPlayer(s, pName, sub))
	}

	results := settleAllSSSPlayers(preps, 1)
	var winnerSeat *int
	bestWater := -999999
	coinsDelta := make([]int, totalSeats)
	ratingDelta := make([]int, totalSeats)
	netWaters := make([]int, totalSeats)
	grandSlamSeats := make([]bool, totalSeats)
	perSeatOppResults := map[int][]map[string]interface{}{}

	for _, r := range results {
		if r.Seat >= 0 && r.Seat < totalSeats {
			coinsDelta[r.Seat] = r.ScoreDelta
			ratingDelta[r.Seat] = r.RatingDelta
			netWaters[r.Seat] = r.TotalWater
			grandSlamSeats[r.Seat] = r.IsGrandSlam
			if r.TotalWater > bestWater {
				bestWater = r.TotalWater
				ws := r.Seat
				winnerSeat = &ws
			}
			oppList := make([]map[string]interface{}, 0, len(r.Matchups))
			for _, m := range r.Matchups {
				var oppSpecial *SSSSpecialHand
				if m.AgainstSeat >= 0 && m.AgainstSeat < len(preps) {
					oppSpecial = preps[m.AgainstSeat].specialHand
				}
				summaryStr := ""
				if len(m.Details) > 0 {
					summaryStr = m.Details[0]
				}
				oppList = append(oppList, map[string]interface{}{
					"seat":       m.AgainstSeat,
					"name":       m.AgainstName,
					"netWater":   m.NetWater,
					"isShot":     m.IsShot,
					"shotBy":     m.ShotBy,
					"isFoulOpp":  preps[m.AgainstSeat].isFoul,
					"isFoulMe":   preps[r.Seat].isFoul,
					"summary":    summaryStr,
					"specialMe":  r.SpecialHand,
					"specialOpp": oppSpecial,
				})
			}
			perSeatOppResults[r.Seat] = oppList
		}
	}

	settlementPayload := map[string]interface{}{
		"netWaters":         netWaters,
		"grandSlamSeats":    grandSlamSeats,
		"perSeatOppResults": perSeatOppResults,
		"results":           results,
		"winnerSeat":        winnerSeat,
		"coinsDelta":        coinsDelta,
		"ratingDelta":       ratingDelta,
		"totalSeats":        totalSeats,
		"settledAt":         nowMs(),
	}

	bs.Phase = "ended"
	bs.WinnerSeat = winnerSeat
	bs.ShisanshuiSettlement = settlementPayload
	bs.Settlement = settlementPayload
	bs.ActionSeq++
	bs.UpdatedAt = nowMs()
	room.Status = "finished"

	ctx.SettleRoomCoins(room, coinsDelta, "shisanshui", ratingDelta)
	ctx.ResetSceneRoomReady(room.ID)

	evt := map[string]interface{}{
		"action":               "shisanshui_all_submitted",
		"submissions":          bs.ShisanshuiSubmissions,
		"settlement":           settlementPayload,
		"shisanshuiSettlement": settlementPayload,
		"winner":               winnerSeat,
	}
	if isTimeout {
		evt["timeout"] = true
	}
	ctx.SendSanitizedToRoom(room, func(_ int, _ ScenePlayer) interface{} {
		return map[string]interface{}{
			"type":       "game_event",
			"roomId":     room.ID,
			"event":      evt,
			"payload":    evt,
			"moveCount":  room.MoveCount,
			"boardState": bs,
		}
	})
	ctx.ScheduleSnapshot()
}

func canonicalizeSSSCardsFromHand(hand []Card, tiers *SSSTiers, rawTiers *SSSRawTiers) ([]Card, []Card, []Card, bool) {
	if len(hand) != 13 {
		return nil, nil, nil, false
	}
	var head, mid, tail []Card
	if tiers != nil {
		head, mid, tail = tiers.Head, tiers.Mid, tiers.Tail
	} else if rawTiers != nil {
		head, mid, tail = rawTiers.Front, rawTiers.Mid, rawTiers.Back
	}
	if len(head) != 3 || len(mid) != 5 || len(tail) != 5 {
		return nil, nil, nil, false
	}

	pool := make(map[string][]Card, len(hand))
	for _, c := range hand {
		if c.ID == "" || c.Hidden {
			return nil, nil, nil, false
		}
		pool[c.ID] = append(pool[c.ID], c)
	}

	takeCanonical := func(list []Card) ([]Card, bool) {
		out := make([]Card, len(list))
		for i, c := range list {
			avail := pool[c.ID]
			if len(avail) == 0 {
				return nil, false
			}
			out[i] = avail[0]
			pool[c.ID] = avail[1:]
		}
		return out, true
	}

	cHead, okH := takeCanonical(head)
	cMid, okM := takeCanonical(mid)
	cTail, okT := takeCanonical(tail)
	if !okH || !okM || !okT {
		return nil, nil, nil, false
	}
	return cHead, cMid, cTail, true
}

func validateSSSPayloadCards(hand []Card, tiers *SSSTiers, rawTiers *SSSRawTiers) bool {
	_, _, _, ok := canonicalizeSSSCardsFromHand(hand, tiers, rawTiers)
	return ok
}

func sendSSSReject(ctx *HubContext, sender *WSConn, room *RoomState, seat int, reason, message string) {
	if sender == nil || room == nil {
		return
	}
	evt := map[string]interface{}{
		"action":  "shisanshui_submit_rejected",
		"reason":  reason,
		"message": message,
	}
	ctx.SendToConn(sender, map[string]interface{}{
		"type":       "game_event",
		"roomId":     room.ID,
		"seat":       seat,
		"event":      evt,
		"payload":    evt,
		"boardState": sanitizeBoardStateForSeat(room.BoardState, "shisanshui", seat),
	})
}

func handleShisanshuiGameMove(ctx *HubContext, sender *WSConn, room *RoomState, seat int, payloadMap map[string]interface{}) {
	if room == nil || room.BoardState == nil || room.BoardState.Phase != "playing" {
		return
	}
	bs := room.BoardState
	if bs.ShisanshuiSubmissions == nil {
		bs.ShisanshuiSubmissions = map[string]ShisanshuiSubmission{}
	}
	totalSeats := getSSSTotalSeats(room)
	if seat < 0 || seat >= totalSeats {
		return
	}
	if _, already := bs.ShisanshuiSubmissions[itoa(seat)]; already {
		return
	}

	var tiers *SSSTiers
	if rawT, ok := payloadMap["tiers"]; ok && rawT != nil {
		b, _ := json.Marshal(rawT)
		var t SSSTiers
		if json.Unmarshal(b, &t) == nil && len(t.Head) == 3 && len(t.Mid) == 5 && len(t.Tail) == 5 {
			tiers = &t
		}
	}
	var rawTiers *SSSRawTiers
	if rawRT, ok := payloadMap["rawTiers"]; ok && rawRT != nil {
		b, _ := json.Marshal(rawRT)
		var rt SSSRawTiers
		if json.Unmarshal(b, &rt) == nil && len(rt.Front) == 3 && len(rt.Mid) == 5 && len(rt.Back) == 5 {
			rawTiers = &rt
		}
	}

	if tiers == nil && rawTiers != nil {
		tiers = &SSSTiers{Head: rawTiers.Front, Mid: rawTiers.Mid, Tail: rawTiers.Back}
	}
	if rawTiers == nil && tiers != nil {
		rawTiers = &SSSRawTiers{Front: tiers.Head, Mid: tiers.Mid, Back: tiers.Tail}
	}

	if tiers == nil {
		sendSSSReject(ctx, sender, room, seat, "invalid_count", "三道摆牌张数必须为 3 / 5 / 5")
		return
	}

	if room.Deal == nil || room.Deal.SeatCards == nil {
		sendSSSReject(ctx, sender, room, seat, "deal_not_ready", "本局发牌尚未就绪，禁止提交手牌")
		return
	}
	hand, hasHand := room.Deal.SeatCards[seat]
	if !hasHand || len(hand) != 13 {
		sendSSSReject(ctx, sender, room, seat, "deal_not_ready", "未找到本席位的服务器发牌数据")
		return
	}
	cHead, cMid, cTail, cardsOK := canonicalizeSSSCardsFromHand(hand, tiers, rawTiers)
	if !cardsOK {
		sendSSSReject(ctx, sender, room, seat, "invalid_cards", "所提交牌组与服务器所发手牌不符")
		return
	}
	tiers = &SSSTiers{Head: cHead, Mid: cMid, Tail: cTail}
	if rawTiers == nil {
		rawTiers = &SSSRawTiers{}
	}
	rawTiers.Front = cHead
	rawTiers.Mid = cMid
	rawTiers.Back = cTail

	wantsSpecial := false
	if v, ok := payloadMap["isSpecial"].(bool); ok {
		wantsSpecial = v
	}
	var serverSpecial *SSSSpecialHand
	if wantsSpecial {
		serverSpecial = detectSSSSpecialHandForLayout(tiers.Head, tiers.Mid, tiers.Tail)
		if serverSpecial == nil {
			sendSSSReject(ctx, sender, room, seat, "invalid_special", "当前牌型不满足免摆特殊牌型条件，请调整后或选择开牌比水提交")
			return
		}
	}
	if serverSpecial == nil && isFoulHand(tiers.Head, tiers.Mid, tiers.Tail) {
		sendSSSReject(ctx, sender, room, seat, "foul_hand", "当前摆牌倒水相公（尾道需 >= 中道 >= 头道），请调整后提交")
		return
	}

	hE := evaluate3CardTier(tiers.Head)
	mE := evaluate5CardTier(tiers.Mid)
	tE := evaluate5CardTier(tiers.Tail)
	if rawTiers == nil {
		rawTiers = &SSSRawTiers{Front: tiers.Head, Mid: tiers.Mid, Back: tiers.Tail}
	}
	rawTiers.FrontLabel = hE.Name
	rawTiers.MidLabel = mE.Name
	rawTiers.BackLabel = tE.Name
	rawTiers.SpecialHand = serverSpecial

	autoSubmitted := false
	if v, ok := payloadMap["autoSubmitted"].(bool); ok {
		autoSubmitted = v
	}

	bs.ShisanshuiSubmissions[itoa(seat)] = ShisanshuiSubmission{
		Seat:          seat,
		Tiers:         tiers,
		RawTiers:      rawTiers,
		IsSpecial:     serverSpecial != nil,
		AutoSubmitted: autoSubmitted,
		SubmittedAt:   nowMs(),
	}

	room.MoveCount++
	bs.MoveCount = room.MoveCount
	bs.ActionSeq++
	bs.UpdatedAt = nowMs()

	submittedCount := len(bs.ShisanshuiSubmissions)
	evt := map[string]interface{}{
		"action":         "shisanshui_submit_hand",
		"seat":           seat,
		"submittedCount": submittedCount,
		"targetCount":    totalSeats,
		"isSpecial":      serverSpecial != nil,
		"autoSubmitted":  autoSubmitted,
	}
	ctx.SendSanitizedToRoom(room, func(rSeat int, _ ScenePlayer) interface{} {
		return map[string]interface{}{
			"type":       "game_event",
			"roomId":     room.ID,
			"seat":       seat,
			"event":      evt,
			"payload":    evt,
			"moveCount":  room.MoveCount,
			"boardState": sanitizeBoardStateForSeat(bs, "shisanshui", rSeat),
		}
	})

	if submittedCount >= totalSeats {
		settleShisanshuiRound(ctx, room, false)
	} else {
		ctx.ScheduleSnapshot()
	}
}

func tickShisanshuiRoom(ctx *HubContext, room *RoomState, now int64) {
	if room == nil || room.BoardState == nil || room.BoardState.Phase != "playing" {
		return
	}
	bs := room.BoardState
	if bs.ShisanshuiSubmissions == nil {
		bs.ShisanshuiSubmissions = map[string]ShisanshuiSubmission{}
	}
	totalSeats := getSSSTotalSeats(room)
	submittedCount := len(bs.ShisanshuiSubmissions)
	if submittedCount >= totalSeats {
		settleShisanshuiRound(ctx, room, false)
		return
	}
	onlyAutoRemaining := submittedCount > 0
	if onlyAutoRemaining {
		for s := 0; s < totalSeats; s++ {
			if _, ok := bs.ShisanshuiSubmissions[itoa(s)]; ok {
				continue
			}
			var pl *ScenePlayer
			for i := range room.Players {
				if room.Players[i].Seat == s {
					pl = &room.Players[i]
					break
				}
			}
			isAutoSeat := (pl != nil && (pl.IsAutoManaged || pl.IsDisconnected || isBotLikePlayer(*pl))) ||
				(bs.AutoManagedSeats != nil && bs.AutoManagedSeats[s])
			if pl != nil && !isAutoSeat {
				onlyAutoRemaining = false
				break
			}
		}
	}
	if onlyAutoRemaining || (room.LastTurnTs > 0 && now-room.LastTurnTs > 90000) {
		room.LastTurnTs = now
		settleShisanshuiRound(ctx, room, !onlyAutoRemaining)
	}
}

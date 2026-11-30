import type { MahjongTile } from './aiWinEngine';

export interface DiscardEchoReconcileResult {
  didRemoveTile: boolean;
  updatedHand: MahjongTile[];
  removedTile: MahjongTile | null;
  nextTurnRel: number | null;
  shouldClearPendingPeng: boolean;
}

/**
 * Reconciles a server `discard` event targeting `mySeat` against local state.
 * Covers both explicit `autoDiscard: true` and server-initiated/timeout discards
 * where `myHand` is still 3k+2 (14, 11, 8, 5, 2) on the client.
 */
export function reconcileMySeatDiscardEcho(params: {
  myHand: MahjongTile[];
  discards: MahjongTile[];
  evt: any;
  absToRelSeat: (absSeat: number) => number;
  sortHandFn: (tiles: MahjongTile[]) => MahjongTile[];
}): DiscardEchoReconcileResult {
  const { myHand, discards, evt, absToRelSeat, sortHandFn } = params;
  const isMod2 = myHand.length % 3 === 2;
  const hasExplicitAuto = Boolean(evt?.autoDiscard);
  const nextTurnRel =
    typeof evt?.nextTurn === 'number'
      ? absToRelSeat(evt.nextTurn)
      : hasExplicitAuto
        ? 1
        : null;

  if (!isMod2) {
    return {
      didRemoveTile: false,
      updatedHand: myHand,
      removedTile: null,
      nextTurnRel,
      shouldClearPendingPeng: hasExplicitAuto,
    };
  }

  // Only remove if server explicitly flagged autoDiscard OR local hand still holds 3k+2 tiles on a server discard echo
  const working = [...myHand];
  let disc: MahjongTile | undefined;
  if (evt?.tile && working.length > 0) {
    let idx = working.findIndex((c) => c.id === evt.tile.id);
    if (idx < 0) {
      idx = working.findIndex((c) => c.type === evt.tile.type && c.value === evt.tile.value);
    }
    if (idx >= 0) {
      disc = working.splice(idx, 1)[0];
    }
  }
  if (!disc && hasExplicitAuto && working.length > 0) {
    disc = working.pop();
  }

  if (disc) {
    disc = { ...disc, discardBy: 0 };
    const alreadyInRiver =
      discards.length > 0 && discards[discards.length - 1]?.id === disc.id;
    if (!alreadyInRiver) {
      discards.push(disc);
    }
    return {
      didRemoveTile: true,
      updatedHand: sortHandFn(working),
      removedTile: disc,
      nextTurnRel,
      shouldClearPendingPeng: true,
    };
  }

  return {
    didRemoveTile: false,
    updatedHand: myHand,
    removedTile: null,
    nextTurnRel,
    shouldClearPendingPeng: hasExplicitAuto,
  };
}

/**
 * Returns true if the server opened a ClaimWindow listing `mySeat` in `pendingClaimSeats`,
 * but the local client cannot legally Peng or Gang (e.g. client/server state or wildcard check diverged).
 * In that case the client MUST send an immediate `pass` so the table does not stall for 10.5s.
 */
export function shouldAutoPassServerClaimWindow(params: {
  evt: any;
  mySeat: number;
  canPeng: boolean;
  canGang: boolean;
}): boolean {
  const { evt, mySeat, canPeng, canGang } = params;
  if (!evt?.hasClaimWindow) return false;
  if (canPeng || canGang) return false;
  return Array.isArray(evt.pendingClaimSeats) && evt.pendingClaimSeats.includes(mySeat);
}

/**
 * Returns true if `boardState.handsCount[mySeat]` disagrees with the client's `myHand.length`.
 */
export function isMyHandCountDesynced(
  boardState: any,
  mySeat: number,
  localHandLength: number
): boolean {
  if (!boardState || !Array.isArray(boardState.handsCount)) return false;
  const serverCount = boardState.handsCount[mySeat];
  return typeof serverCount === 'number' && serverCount >= 0 && serverCount !== localHandLength;
}

/**
 * Returns true when settlement has actually started after calling `triggerMahjongWin`.
 * Used by botPlay so a guarded win rejection does not halt the turn loop.
 */
export function didMahjongWinSettle(state: {
  hasWon: boolean;
  showSettlement: boolean;
  dealingPhase: string;
}): boolean {
  return state.hasWon || state.showSettlement || state.dealingPhase === 'settled';
}

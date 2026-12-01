<template>
  <!-- Fullscreen Modal Overlay -->
  <div
    v-if="props.show"
    class="fixed inset-0 z-[70] flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-md select-none"
  >
    <!-- 1. 车厢 10 局总览与 06:00 结算中心 -->
    <div
      v-if="props.modalType === 'carriage-overview'"
      class="relative w-full max-w-3xl rounded-3xl bg-gradient-to-b from-[#2A1810] via-[#1A0E08] to-black border-2 border-amber-500/60 shadow-[0_0_50px_rgba(245,158,11,0.3)] p-4 sm:p-6 text-[#F5E8D0] flex flex-col max-h-[94%] animate-in fade-in zoom-in-95 duration-200"
    >
      <!-- Close button -->
      <button
        type="button"
        @click="$emit('close')"
        class="absolute top-4 right-4 w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-[#D8C7B5] hover:text-white flex items-center justify-center text-sm cursor-pointer transition-all"
      >
        ✕
      </button>

      <!-- Header with Countdown -->
      <div class="flex items-center gap-2 mb-2 pr-8">
        <span class="text-3xl">🚂</span>
        <div>
          <h2 class="text-lg sm:text-xl font-black text-amber-300 font-serif-title flex items-center gap-2 flex-wrap">
            <span>十三张预约专列 · 第 {{ props.carriage?.carriageNumber || 1 }} / {{ props.carriage?.maxCarriages || 10 }} 节车厢看板</span>
            <span
              v-if="props.carriage?.groupIndex && props.carriage.groupIndex > 1"
              class="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 text-[10px] font-mono"
            >
              {{ props.carriage.groupIndex }}号车组
            </span>
            <span class="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/40 text-[11px] font-mono">
              已提交 {{ completedTablesCount }}/10 局
            </span>
            <span class="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-200 border border-amber-400/30 text-[10px] font-mono">
              每轮上限 10 节 (100局)
            </span>
            <span v-if="props.isSyncing" class="px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-300 border border-blue-400/40 text-[10px] font-mono animate-pulse">
              同步中...
            </span>
          </h2>
          <div class="text-[11px] text-stone-300 flex items-center gap-2 mt-0.5 flex-wrap">
            <span>⏱️ 距离每日 06:00 结算还有:</span>
            <span class="text-amber-300 font-mono font-bold">{{ props.countdownText }}</span>
            <span class="text-stone-400 font-mono">· 系统匿名配席盲抽（防串通防透视）</span>
          </div>
        </div>
      </div>

      <!-- Carriage Tabs: Current vs Archive vs Settlement History -->
      <div class="flex items-center gap-1.5 p-1 bg-black/40 rounded-xl border border-amber-500/30 w-full mb-2 shrink-0">
        <button
          type="button"
          @click="carriageViewTab = 'current'"
          :class="carriageViewTab === 'current' ? 'bg-amber-600 text-white font-bold' : 'text-amber-200/70 hover:text-white'"
          class="flex-1 py-1.5 text-xs rounded-lg transition-all text-center cursor-pointer flex items-center justify-center gap-1"
        >
          <span>🚂</span>
          <span>当前车厢 (第{{ props.carriage?.carriageNumber || 1 }}场)</span>
        </button>
        <button
          type="button"
          @click="carriageViewTab = 'archive'"
          :class="carriageViewTab === 'archive' ? 'bg-amber-600 text-white font-bold' : 'text-amber-200/70 hover:text-white'"
          class="flex-1 py-1.5 text-xs rounded-lg transition-all text-center cursor-pointer flex items-center justify-center gap-1"
        >
          <span>📜</span>
          <span>往期归档 ({{ allArchivedCarriages.length }})</span>
        </button>
        <button
          type="button"
          @click="carriageViewTab = 'history'"
          :class="carriageViewTab === 'history' ? 'bg-amber-600 text-white font-bold' : 'text-amber-200/70 hover:text-white'"
          class="flex-1 py-1.5 text-xs rounded-lg transition-all text-center cursor-pointer flex items-center justify-center gap-1"
        >
          <span>🌅</span>
          <span>06:00战报 ({{ allSettlementHistory.length }})</span>
        </button>
      </div>

      <!-- View A: Current Carriage 10 Rounds Progress Grid (Anonymous order, no tableIndex/seat leaked) -->
      <div v-if="carriageViewTab === 'current'" class="flex-1 overflow-y-auto my-2 pr-1 space-y-2">
        <div
          class="grid gap-2"
          :class="props.isRotated90 ? 'grid-cols-5' : 'grid-cols-2 sm:grid-cols-5'"
        >
          <div
            v-for="slot in anonymousRoundSlots"
            :key="slot.roundNum"
            @click="onClickRoundSlot(slot)"
            class="relative rounded-2xl border p-2.5 flex flex-col justify-between transition-all"
            :class="[
              slot.isSubmitted
                ? 'bg-emerald-950/40 border-emerald-500/50 shadow-md hover:border-amber-400 cursor-pointer hover:scale-[1.02]'
                : slot.isCurrent
                  ? 'bg-amber-950/45 border-amber-400 shadow-md ring-1 ring-amber-400/50'
                  : 'bg-stone-900/60 border-stone-700/80'
            ]"
          >
            <div class="flex items-center justify-between gap-1">
              <span class="text-xs font-black font-mono text-amber-300">
                第 {{ slot.roundNum }} 局
              </span>
              <span
                class="px-1.5 py-0.2 rounded text-[10px] font-bold"
                :class="slot.isSubmitted
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'
                  : slot.isCurrent
                    ? 'bg-amber-500/25 text-amber-200 border border-amber-400/40'
                    : 'bg-stone-800 text-stone-400'"
              >
                {{ slot.isSubmitted ? '✅ 已封牌' : slot.isCurrent ? '🎯 理牌中' : '⏳ 待进行' }}
              </span>
            </div>

            <!-- Hand info if submitted -->
            <div v-if="slot.isSubmitted && slot.table.playerHand" class="text-[10px] text-stone-300 font-mono leading-tight space-y-0.5 mt-1.5">
              <div v-if="slot.table.playerHand.specialHand" class="text-[9px] text-amber-300 font-bold bg-amber-500/20 px-1 py-0.5 rounded inline-block mb-0.5">
                👑 {{ slot.table.playerHand.specialHand.name }}
              </div>
              <div class="truncate text-amber-200">头: {{ slot.table.playerHand.frontLabel }}</div>
              <div class="truncate text-blue-200">中: {{ slot.table.playerHand.midLabel }}</div>
              <div class="truncate text-rose-200">尾: {{ slot.table.playerHand.backLabel }}</div>
            </div>
            <div v-else class="text-[10px] text-stone-400 font-mono py-2">
              {{ slot.isCurrent ? '当前牌桌理牌中' : '封牌后自动顺序派发' }}
            </div>

            <!-- If table was settled or previewed -->
            <div
              v-if="slot.table.settlement"
              class="mt-1 pt-1 border-t border-white/10 text-[10px] font-mono font-bold flex items-center justify-between"
            >
              <span class="text-stone-400">{{ slot.table.settlement.isSettled ? '正式结算:' : '模拟测算:' }}</span>
              <span :class="slot.table.settlement.totalWater >= 0 ? 'text-amber-300' : 'text-red-400'">
                {{ slot.table.settlement.totalWater >= 0 ? `+${slot.table.settlement.totalWater}` : slot.table.settlement.totalWater }} 水
              </span>
            </div>
          </div>
        </div>

        <!-- 06:00 Settlement Explanation Banner -->
        <div class="p-3 rounded-2xl bg-amber-950/30 border border-amber-500/30 text-xs text-amber-100 flex items-start gap-2">
          <span class="text-base shrink-0">📜</span>
          <div class="space-y-1">
            <div class="font-bold text-amber-300">预约专列准入押金、管理员授权与 06:00 结算规则：</div>
            <div class="text-stone-300 text-[11px] leading-relaxed">
              • <b>管理员授权准入</b>：预约场仅限由 Bot 管理员授权手机号的玩家进入，系统自动随机配席并乱序派牌，防串通防透视。<br />
              • <b>300 积分押金与负分结算</b>：进入预约场将<b>扣除 300 积分作押金</b>，每日 06:00 结算时也会用押金结算；<b>不限制低于 50 分继续下一局</b>；若结算时积分不足，积分将显示为<b>负分</b>（赢分玩家正常获分），由管理员统筹补充。
            </div>
          </div>
        </div>
      </div>

      <!-- View B: Historical Archived Carriages List -->
      <div v-else-if="carriageViewTab === 'archive'" class="flex-1 overflow-y-auto my-2 pr-1 space-y-2.5">
        <div v-if="allArchivedCarriages.length === 0" class="p-8 text-center text-stone-400 text-xs bg-stone-900/40 rounded-2xl border border-white/5">
          <span class="text-3xl block mb-2">📦</span>
          暂无往期车厢记录。完成当前车厢 10 局挑战或开启新车厢后将自动归档入册！
        </div>
        <div
          v-for="car in allArchivedCarriages"
          :key="car.carriageId || `${car.sceneMode}_${car.carriageNumber}`"
          class="p-3.5 rounded-2xl bg-stone-900/80 border border-amber-500/40 space-y-2 shadow-md"
        >
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-lg">🚂</span>
              <span class="font-bold text-amber-300 text-sm">第 {{ car.carriageNumber }} 节车厢 (第 {{ car.carriageNumber }} 场次)</span>
              <span
                v-if="car.groupIndex && car.groupIndex > 1"
                class="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 font-mono"
              >
                {{ car.groupIndex }}号车组
              </span>
            </div>
            <span class="text-[11px] text-emerald-400 font-mono font-bold">
              {{ car.tables.filter(t => t.isSubmitted).length }} / 10 局已封牌
            </span>
          </div>

          <!-- Mini 10 rounds status bar -->
          <div class="grid grid-cols-5 sm:grid-cols-10 gap-1 pt-1">
            <div
              v-for="(t, idx) in car.tables"
              :key="t.tableIndex"
              @click="t.isSubmitted && openInspectArchiveTable(car, t, idx + 1)"
              class="p-1.5 rounded-lg text-center font-mono text-[10px] border transition-colors"
              :class="t.isSubmitted ? ((t.settlement?.totalWater ?? 0) >= 0 ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300 cursor-pointer hover:border-amber-400' : 'bg-red-950/60 border-red-500/50 text-red-300 cursor-pointer hover:border-amber-400') : 'bg-stone-800 border-stone-700 text-stone-500'"
            >
              <div>第{{ idx + 1 }}局</div>
              <div class="font-bold">{{ t.settlement?.totalWater !== undefined ? (t.settlement.totalWater >= 0 ? `+${t.settlement.totalWater}` : t.settlement.totalWater) : (t.isSubmitted ? '已交' : '—') }}</div>
            </div>
          </div>
        </div>
      </div>

      <!-- View C: 06:00 Settlement History -->
      <div v-else class="flex-1 overflow-y-auto my-2 pr-1 space-y-2.5">
        <div v-if="allSettlementHistory.length === 0" class="p-8 text-center text-stone-400 text-xs bg-stone-900/40 rounded-2xl border border-white/5">
          <span class="text-3xl block mb-2">🌅</span>
          暂无每日 06:00 正式结算战报记录。封牌提交牌局后，每日 06:00 将自动生成战报并入账！
        </div>
        <div
          v-else
          class="px-3 py-1.5 rounded-xl bg-amber-950/35 border border-amber-500/30 text-[11px] text-amber-200/90 font-mono"
        >
          💡 点击下方任意局次标签，即可直接打开该局的【每局比水界面】（含三道牌面与各家对手比水详单）
        </div>
        <div
          v-for="rec in allSettlementHistory"
          :key="rec.id"
          class="p-3.5 rounded-2xl bg-stone-900/80 border border-amber-500/40 space-y-2 shadow-md"
        >
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-lg">🌅</span>
              <span class="font-bold text-amber-300 text-sm">{{ rec.dateStr }} · 第 {{ rec.carriageNumber }} 节车厢</span>
              <span class="text-[10px] px-2 py-0.5 rounded-md bg-white/10 text-stone-200 border border-white/15 font-mono">
                {{ rec.sceneMode === 'eight-booking' ? '八人预约' : '四人预约' }}
              </span>
              <span class="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 font-mono">
                {{ rec.settledTablesCount }} 局结算
              </span>
              <span v-if="rec.depositAmount" class="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-200 border border-amber-400/30 font-mono">
                含{{ rec.depositAmount }}押金结算
              </span>
              <span v-if="rec.coinsCredited" class="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-200 border border-amber-400/30">
                🪙 已入账
              </span>
            </div>
            <span
              class="text-sm font-black font-mono"
              :class="rec.totalWater >= 0 ? 'text-amber-300' : 'text-red-400'"
            >
              {{ rec.totalWater >= 0 ? `+${rec.totalWater}` : rec.totalWater }} 水 ({{ rec.netScore >= 0 ? `+${rec.netScore}` : rec.netScore }}分<template v-if="typeof rec.balanceAfter === 'number'"> · 结余 {{ rec.balanceAfter }}</template>)
            </span>
          </div>
          <div class="flex flex-wrap gap-1.5 text-[10px] font-mono">
            <button
              v-for="(s, idx) in rec.tablesSummary"
              :key="s.tableIndex"
              type="button"
              @click="openInspectFromRecord(rec, s.tableIndex, idx + 1)"
              class="px-2 py-1 rounded-lg bg-black/55 hover:bg-amber-950/60 border transition-all cursor-pointer active:scale-95 flex items-center gap-1"
              :class="s.totalWater >= 0 ? 'border-emerald-500/45 text-emerald-300 hover:border-amber-400' : 'border-red-500/45 text-red-300 hover:border-amber-400'"
              :title="`点击查看第 ${idx + 1} 局比水详单`"
            >
              <span>第{{ idx + 1 }}局: {{ s.totalWater >= 0 ? `+${s.totalWater}` : s.totalWater }}水</span>
              <span class="text-amber-300/80 text-[9px]">🔍</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Footer Buttons -->
      <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10 shrink-0">
        <div class="flex flex-wrap items-center gap-2">
          <!-- 提前模拟测算按钮 -->
          <button
            type="button"
            :disabled="completedTablesCount === 0 || Boolean(props.isSyncing)"
            @click="$emit('simulate-settle')"
            class="px-3 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-bold text-xs sm:text-sm shadow-md active:scale-95 cursor-pointer transition-all flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <span>⚡ 提前模拟 06:00 比水测算</span>
          </button>

          <!-- 若还有未挑战牌局且当前无激活局，快捷随机分配（预约场不限制低于50分续局） -->
          <button
            v-if="remainingCount > 0 && !isCarriageAllDone && !props.carriage?.currentActiveTableIndex"
            type="button"
            :disabled="Boolean(props.isSyncing)"
            @click="$emit('next-table')"
            class="px-3 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold text-xs sm:text-sm shadow-md active:scale-95 cursor-pointer transition-all flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <span>🎲 抽取下一局</span>
          </button>

          <!-- 若全10局通关，未达第10节终点则允许继续下一车厢；达第10节则提示等待06:00结算 -->
          <button
            v-if="isCarriageAllDone && !isAtLastCarriage"
            type="button"
            :disabled="Boolean(props.isSyncing)"
            @click="$emit('advance-carriage')"
            class="px-3.5 py-2 rounded-xl bg-gradient-to-r from-amber-600 via-yellow-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 text-white font-black text-xs sm:text-sm shadow-lg border border-yellow-300/70 active:scale-95 cursor-pointer transition-all flex items-center gap-1.5 animate-pulse disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <span>🚂 继续下一车厢 (第 {{ (props.carriage?.carriageNumber || 1) + 1 }}/{{ props.carriage?.maxCarriages || 10 }} 节)</span>
          </button>
          <span
            v-else-if="isCarriageAllDone && isAtLastCarriage"
            class="px-3 py-1.5 rounded-xl bg-emerald-950/60 border border-emerald-400/40 text-emerald-300 font-bold text-xs"
          >
            🏁 已达第 {{ props.carriage?.maxCarriages || 10 }} 节终点车厢（100局上限）· 等候06:00结算
          </span>
        </div>

        <button
          type="button"
          @click="$emit('close')"
          class="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white font-bold text-xs sm:text-sm cursor-pointer transition-all"
        >
          返回牌桌
        </button>
      </div>
    </div>

    <!-- 2. 模拟测算 / 每日06:00正式结算战报弹窗 -->
    <div
      v-else-if="props.modalType === 'settlement-result'"
      class="relative w-full max-w-2xl rounded-3xl bg-gradient-to-b from-[#2A1810] via-[#1A0E08] to-black border-2 border-amber-500/70 shadow-[0_0_50px_rgba(245,158,11,0.4)] p-4 sm:p-6 text-[#F5E8D0] flex flex-col max-h-[94%] animate-in fade-in zoom-in-95 duration-200"
    >
      <button
        type="button"
        @click="$emit('close')"
        class="absolute top-4 right-4 w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-[#D8C7B5] hover:text-white flex items-center justify-center text-sm cursor-pointer transition-all"
      >
        ✕
      </button>

      <div class="text-center mb-3">
        <h2 class="text-xl sm:text-2xl font-black text-amber-300 font-serif-title flex items-center justify-center gap-2">
          <span>{{ props.settlementRecord?.isSimulation ? '🏆' : '🌅' }}</span>
          <span>
            {{ props.settlementRecord?.isSimulation
              ? `第 ${props.settlementRecord?.carriageNumber} 节车厢比水测算战报（模拟预览）`
              : `每日 06:00 正式结算战报 · 第 ${props.settlementRecord?.carriageNumber} 节车厢` }}
          </span>
        </h2>
        <div class="text-xs text-stone-300 font-mono mt-0.5">
          <template v-if="props.settlementRecord?.isSimulation">
            共测算 {{ props.settlementRecord?.settledTablesCount }} 局已提交牌局 · 本次仅作模拟预览（不计入真实筹码），每日 06:00 统一结算入账
          </template>
          <template v-else>
            共正式结算 {{ props.settlementRecord?.settledTablesCount }} 局牌局 · 筹码与对局战绩已自动发放至您的账户！
          </template>
        </div>
      </div>

      <!-- Total Score Card -->
      <div class="p-4 rounded-2xl bg-gradient-to-r from-amber-950/60 via-black/80 to-amber-950/60 border border-amber-500/40 text-center mb-3">
        <div class="text-xs text-stone-400">
          {{ props.settlementRecord?.isSimulation ? '已测算预估净胜水数' : '本次正式结算总净胜水数' }}
        </div>
        <div
          class="text-2xl sm:text-3xl font-black font-mono my-0.5"
          :class="(props.settlementRecord?.totalWater || 0) >= 0 ? 'text-amber-300' : 'text-red-400'"
        >
          {{ (props.settlementRecord?.totalWater || 0) >= 0 ? `+${props.settlementRecord?.totalWater}` : props.settlementRecord?.totalWater }}
          <span class="text-sm font-sans font-bold">水</span>
        </div>
        <div class="text-xs font-mono flex flex-wrap items-center justify-center gap-2" :class="props.settlementRecord?.isSimulation ? 'text-amber-200/80' : 'text-emerald-300 font-bold'">
          <span>
            {{ props.settlementRecord?.isSimulation ? '预估对应结算筹码' : '牌局净输赢' }}:
            {{ (props.settlementRecord?.netScore || 0) >= 0 ? `+${props.settlementRecord?.netScore}` : props.settlementRecord?.netScore }} 分
          </span>
          <span v-if="!props.settlementRecord?.isSimulation && props.settlementRecord?.depositAmount" class="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[10px]">
            押金结算 +{{ props.settlementRecord.depositAmount }} 分
          </span>
          <span v-if="!props.settlementRecord?.isSimulation && typeof props.settlementRecord?.balanceAfter === 'number'" class="px-2 py-0.5 rounded-full text-[10px] border" :class="props.settlementRecord.balanceAfter < 0 ? 'bg-rose-950/70 border-rose-400/50 text-rose-300' : 'bg-emerald-950/50 border-emerald-400/40 text-emerald-200'">
            结算后余额: {{ props.settlementRecord.balanceAfter.toLocaleString() }} 分{{ props.settlementRecord.balanceAfter < 0 ? '（负分待补）' : '' }}
          </span>
          <span v-if="!props.settlementRecord?.isSimulation && props.settlementRecord?.coinsCredited" class="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-[10px]">
            ✅ 已入账
          </span>
        </div>
      </div>

      <!-- Round by round breakdown (clickable to inspect per-round comparison UI) -->
      <div class="text-[11px] text-amber-200/85 font-mono mb-1 flex items-center justify-between px-1">
        <span>💡 点击任意局次即可进入该局比水界面，查看双方头/中/尾牌面与打枪明细</span>
      </div>
      <div class="flex-1 overflow-y-auto pr-1 space-y-1.5 my-1">
        <button
          v-for="(sum, idx) in props.settlementRecord?.tablesSummary"
          :key="sum.tableIndex"
          type="button"
          @click="openInspectFromRecord(props.settlementRecord, sum.tableIndex, idx + 1)"
          class="w-full flex items-center justify-between p-2.5 rounded-xl bg-white/5 hover:bg-amber-950/45 border border-white/10 hover:border-amber-400/60 text-xs font-mono transition-all cursor-pointer active:scale-[0.99] text-left group"
        >
          <div class="flex items-center gap-2 min-w-0">
            <span class="font-bold text-amber-300">第 {{ idx + 1 }} 局</span>
            <span v-if="sum.specialHandName" class="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 text-[10px]">
              👑 {{ sum.specialHandName }}
            </span>
          </div>
          <div class="flex items-center gap-2.5 shrink-0">
            <span
              class="font-black text-sm"
              :class="sum.totalWater >= 0 ? 'text-amber-300' : 'text-red-400'"
            >
              {{ sum.totalWater >= 0 ? `+${sum.totalWater}` : sum.totalWater }} 水
            </span>
            <span class="px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-200 border border-amber-400/30 text-[10px] group-hover:bg-amber-500 group-hover:text-black transition-colors">
              🔍 查看比水
            </span>
          </div>
        </button>
      </div>

      <div class="pt-3 border-t border-white/10 mt-2 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <button
            type="button"
            @click="$emit('open-overview')"
            class="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-amber-200 font-bold text-xs sm:text-sm cursor-pointer transition-all active:scale-95"
          >
            🚂 查看车厢看板
          </button>
          <button
            v-if="isCarriageAllDone && !isAtLastCarriage"
            type="button"
            :disabled="Boolean(props.isSyncing)"
            @click="$emit('advance-carriage')"
            class="px-3.5 py-2 rounded-xl bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 text-white font-black text-xs sm:text-sm cursor-pointer transition-all active:scale-95 disabled:opacity-45"
          >
            🚂 继续下一车厢 (第 {{ (props.carriage?.carriageNumber || 1) + 1 }}/{{ props.carriage?.maxCarriages || 10 }} 节)
          </button>
        </div>
        <button
          type="button"
          @click="$emit('close')"
          class="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-black font-black text-xs sm:text-sm cursor-pointer transition-all active:scale-95"
        >
          {{ props.settlementRecord?.isSimulation ? '明白，继续理牌' : '确认战报' }}
        </button>
      </div>
    </div>

    <!-- 3. 已封牌局 / 结算后每局比水界面弹窗 -->
    <div
      v-if="inspectingTable"
      class="fixed inset-0 z-[80] flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-lg select-none"
    >
      <div class="relative w-full max-w-2xl rounded-3xl bg-gradient-to-b from-[#2A1810] via-[#1A0E08] to-black border-2 border-amber-500/70 shadow-[0_0_50px_rgba(245,158,11,0.5)] p-4 sm:p-5 text-[#F5E8D0] flex flex-col max-h-[94%] animate-in fade-in zoom-in-95 duration-150">
        <button
          type="button"
          @click="closeInspectTable"
          class="absolute top-3.5 right-3.5 w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-[#D8C7B5] hover:text-white flex items-center justify-center text-sm cursor-pointer transition-all"
        >
          ✕
        </button>

        <div class="flex items-center gap-2.5 mb-2 pb-2 border-b border-white/10 shrink-0 pr-8">
          <span class="text-2xl">{{ inspectingTable.settlement ? '⚔️' : '🔍' }}</span>
          <div class="min-w-0">
            <h3 class="text-base sm:text-lg font-black text-amber-300 font-serif-title flex items-center gap-2 flex-wrap">
              <span>第 {{ inspectingRoundNum }} 局 · {{ inspectingTable.settlement ? (inspectingTable.settlement.isSettled ? '正式比水详情界面' : '模拟比水详情界面') : '已封牌手牌复盘' }}</span>
              <span
                v-if="inspectingTable.settlement"
                class="px-2 py-0.5 rounded-lg text-xs font-mono border"
                :class="inspectingTable.settlement.totalWater >= 0 ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/40' : 'bg-red-500/20 text-red-300 border-red-400/40'"
              >
                本局净胜 {{ inspectingTable.settlement.totalWater >= 0 ? `+${inspectingTable.settlement.totalWater}` : inspectingTable.settlement.totalWater }} 水
              </span>
              <span v-if="inspectingTable.settlement?.isGrandSlam" class="px-2 py-0.5 rounded-lg bg-amber-500/25 text-yellow-300 border border-amber-400/50 text-xs">
                🔥 全垒打×2
              </span>
            </h3>
            <div class="text-[10px] text-stone-400 font-mono">
              提交时间: {{ inspectingTable.submittedAt ? new Date(inspectingTable.submittedAt).toLocaleString() : '—' }}
              <template v-if="inspectingTable.playerSeat"> · 我的方位: 【{{ inspectingTable.playerSeat }}】</template>
            </div>
          </div>
        </div>

        <!-- Cards layout & Opponents comparison -->
        <div v-if="inspectingTable.playerHand" class="space-y-2.5 my-2 overflow-y-auto pr-1 flex-1">
          <div v-if="inspectingTable.playerHand.specialHand" class="p-2 rounded-xl bg-amber-500/20 border border-amber-400/40 text-xs font-bold text-amber-300 flex items-center gap-1.5">
            <span>👑 天降特殊牌：</span>
            <span>【{{ inspectingTable.playerHand.specialHand.name }}】(+{{ inspectingTable.playerHand.specialHand.bonusWater }}水)</span>
          </div>

          <div class="p-3 rounded-2xl bg-amber-950/25 border border-amber-500/35 space-y-2">
            <div class="text-xs font-black text-amber-300 flex items-center justify-between">
              <span>🃏 我的摆牌（头 / 中 / 尾三道）</span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div class="p-2 rounded-xl bg-black/40 border border-white/10">
                <div class="text-[10px] text-amber-200 font-bold mb-1">头道 (3张) · {{ inspectingTable.playerHand.frontLabel }}</div>
                <div class="flex flex-wrap gap-1 font-mono text-xs font-bold">
                  <span v-for="c in inspectingTable.playerHand.front" :key="c.id" :class="c.isRed ? 'text-red-400' : 'text-slate-100'" class="px-1.5 py-0.5 rounded bg-black/70 border border-white/15">
                    {{ c.suit }}{{ c.label }}
                  </span>
                </div>
              </div>

              <div class="p-2 rounded-xl bg-black/40 border border-white/10">
                <div class="text-[10px] text-blue-200 font-bold mb-1">中道 (5张) · {{ inspectingTable.playerHand.midLabel }}</div>
                <div class="flex flex-wrap gap-1 font-mono text-xs font-bold">
                  <span v-for="c in inspectingTable.playerHand.mid" :key="c.id" :class="c.isRed ? 'text-red-400' : 'text-slate-100'" class="px-1.5 py-0.5 rounded bg-black/70 border border-white/15">
                    {{ c.suit }}{{ c.label }}
                  </span>
                </div>
              </div>

              <div class="p-2 rounded-xl bg-black/40 border border-white/10">
                <div class="text-[10px] text-rose-200 font-bold mb-1">尾道 (5张) · {{ inspectingTable.playerHand.backLabel }}</div>
                <div class="flex flex-wrap gap-1 font-mono text-xs font-bold">
                  <span v-for="c in inspectingTable.playerHand.back" :key="c.id" :class="c.isRed ? 'text-red-400' : 'text-slate-100'" class="px-1.5 py-0.5 rounded bg-black/70 border border-white/15">
                    {{ c.suit }}{{ c.label }}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <!-- Versus result breakdown if simulated or settled -->
          <div v-if="inspectingTable.settlement" class="p-3 rounded-2xl bg-black/50 border border-white/10 text-xs font-mono">
            <div class="font-bold text-amber-300 mb-2 flex items-center justify-between">
              <span>⚔️ {{ inspectingTable.settlement.isSettled ? '各家对手正式比水明细:' : '各家对手模拟比水明细:' }}</span>
              <span :class="inspectingTable.settlement.totalWater >= 0 ? 'text-amber-300' : 'text-red-400'">
                总净胜 {{ inspectingTable.settlement.totalWater >= 0 ? `+${inspectingTable.settlement.totalWater}` : inspectingTable.settlement.totalWater }} 水
              </span>
            </div>

            <div v-if="inspectingTable.settlement.opponentSummaries && inspectingTable.settlement.opponentSummaries.length > 0" class="space-y-2 text-[11px]">
              <div
                v-for="(opp, oIdx) in inspectingTable.settlement.opponentSummaries"
                :key="opp.oppSeat"
                class="p-2.5 rounded-xl bg-white/5 border border-white/10 flex flex-col gap-1.5"
              >
                <div class="flex items-center justify-between gap-2 flex-wrap">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="text-stone-100 font-bold">
                      vs {{ opp.oppName || `对手 ${oIdx + 1}` }}
                      <template v-if="opp.seatLabel">（{{ opp.seatLabel }}位）</template>
                    </span>
                    <span
                      class="px-1.5 py-0.2 rounded text-[9px]"
                      :class="opp.isRealPlayer ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30' : 'bg-stone-800 text-stone-400'"
                    >
                      {{ opp.isRealPlayer ? '真人对决' : '系统守擂' }}
                    </span>
                    <span v-if="opp.isFoulOpp" class="px-1.5 py-0.2 rounded text-[9px] bg-rose-500/20 text-rose-300 border border-rose-400/30">⚠️倒水</span>
                    <span v-if="opp.isShot" class="px-1.5 py-0.2 rounded text-[9px] bg-amber-500/20 text-amber-300 border border-amber-400/30">💥打枪×2</span>
                    <span v-else-if="opp.shotBy" class="px-1.5 py-0.2 rounded text-[9px] bg-rose-500/20 text-rose-300 border border-rose-400/30">💥被打枪×2</span>
                  </div>
                  <span :class="opp.finalWater >= 0 ? 'text-emerald-300 font-black text-xs' : 'text-red-400 font-black text-xs'">
                    {{ opp.finalWater >= 0 ? `+${opp.finalWater}` : opp.finalWater }} 水
                  </span>
                </div>

                <div v-if="opp.specialHandName" class="text-[11px] text-amber-300 font-bold">
                  👑 特殊牌型【{{ opp.specialHandName }}】
                </div>

                <!-- Opponent 3-tier cards if available -->
                <div v-if="opp.frontCards?.length || opp.midCards?.length || opp.backCards?.length" class="grid grid-cols-1 sm:grid-cols-3 gap-1.5 pt-0.5">
                  <div class="p-1.5 rounded-lg bg-black/45 border border-white/10">
                    <div class="text-[9px] text-stone-400 mb-0.5">头: {{ opp.frontLabel }}</div>
                    <div class="flex flex-wrap gap-1 font-mono text-[10px] font-bold">
                      <span v-for="c in opp.frontCards" :key="c.id" :class="c.isRed ? 'text-red-400' : 'text-slate-200'" class="px-1 py-0.2 rounded bg-black/60 border border-white/10">
                        {{ c.suit }}{{ c.label }}
                      </span>
                    </div>
                  </div>
                  <div class="p-1.5 rounded-lg bg-black/45 border border-white/10">
                    <div class="text-[9px] text-stone-400 mb-0.5">中: {{ opp.midLabel }}</div>
                    <div class="flex flex-wrap gap-1 font-mono text-[10px] font-bold">
                      <span v-for="c in opp.midCards" :key="c.id" :class="c.isRed ? 'text-red-400' : 'text-slate-200'" class="px-1 py-0.2 rounded bg-black/60 border border-white/10">
                        {{ c.suit }}{{ c.label }}
                      </span>
                    </div>
                  </div>
                  <div class="p-1.5 rounded-lg bg-black/45 border border-white/10">
                    <div class="text-[9px] text-stone-400 mb-0.5">尾: {{ opp.backLabel }}</div>
                    <div class="flex flex-wrap gap-1 font-mono text-[10px] font-bold">
                      <span v-for="c in opp.backCards" :key="c.id" :class="c.isRed ? 'text-red-400' : 'text-slate-200'" class="px-1 py-0.2 rounded bg-black/60 border border-white/10">
                        {{ c.suit }}{{ c.label }}
                      </span>
                    </div>
                  </div>
                </div>
                <div v-else class="text-[10px] text-stone-400">
                  头:{{ opp.frontLabel }} · 中:{{ opp.midLabel }} · 尾:{{ opp.backLabel }}
                </div>
              </div>
            </div>

            <div v-else-if="inspectingTable.settlement.opponentsBreakdown" class="space-y-1 text-[11px]">
              <div
                v-for="(opp, oIdx) in inspectingTable.settlement.opponentsBreakdown"
                :key="opp.oppSeat"
                class="flex items-center justify-between text-stone-300"
              >
                <span>vs 对手 {{ oIdx + 1 }}</span>
                <span :class="opp.finalWater >= 0 ? 'text-emerald-300' : 'text-red-400'">
                  {{ opp.finalWater >= 0 ? `+${opp.finalWater}` : opp.finalWater }} 水
                </span>
              </div>
            </div>
          </div>

          <div v-else class="p-3 rounded-2xl bg-black/40 border border-white/10 text-xs text-stone-300 font-mono">
            ⏳ 该局尚未到 06:00 正式结算时刻（当前可在车厢看板点击【⚡ 提前模拟 06:00 比水测算】预览每局比水详情）。
          </div>
        </div>

        <div class="mt-2 pt-2 border-t border-white/10 flex items-center justify-between gap-2 shrink-0">
          <div class="flex items-center gap-2">
            <button
              v-if="canStepInspectPrev"
              type="button"
              @click="stepInspect(-1)"
              class="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-amber-200 font-bold text-xs cursor-pointer transition-all"
            >
              ⬅️ 上一局
            </button>
            <button
              v-if="canStepInspectNext"
              type="button"
              @click="stepInspect(1)"
              class="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-amber-200 font-bold text-xs cursor-pointer transition-all"
            >
              下一局 ➡️
            </button>
          </div>
          <button
            type="button"
            @click="closeInspectTable"
            class="px-4 py-1.5 rounded-xl bg-amber-500 text-black font-bold text-xs cursor-pointer hover:bg-amber-400"
          >
            关闭比水界面
          </button>
        </div>
      </div>
    </div>
    <div
      v-if="inspectErrorMsg"
      class="fixed bottom-6 left-1/2 -translate-x-1/2 z-[90] px-4 py-2 rounded-xl bg-black/90 border border-amber-400/60 text-amber-200 text-xs font-bold shadow-xl"
    >
      {{ inspectErrorMsg }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue';
import {
  BookingCarriageState,
  BookingTableState,
  BookingSettlementRecord,
  getAllCarriages,
  getBookingSettlementHistory,
} from '../../engine/shisanshuiBookingTrain';

interface AnonymousRoundSlot {
  roundNum: number;
  table: BookingTableState;
  isSubmitted: boolean;
  isCurrent: boolean;
}

const inspectingTable = ref<BookingTableState | null>(null);
const inspectingRoundNum = ref(1);
const inspectingSiblings = ref<{ table: BookingTableState; roundNum: number }[]>([]);
const inspectErrorMsg = ref('');
const carriageViewTab = ref<'current' | 'archive' | 'history'>('current');
let inspectErrorTimer: ReturnType<typeof setTimeout> | null = null;

function showInspectNotice(msg: string) {
  inspectErrorMsg.value = msg;
  if (inspectErrorTimer) clearTimeout(inspectErrorTimer);
  inspectErrorTimer = setTimeout(() => {
    inspectErrorMsg.value = '';
  }, 2800);
}

const props = defineProps<{
  show: boolean;
  modalType: 'carriage-overview' | 'settlement-result';
  sceneMode: 'four-booking' | 'eight-booking';
  carriage: BookingCarriageState | null;
  submittedTable?: BookingTableState | null;
  countdownText: string;
  formattedTargetTime?: string;
  settlementRecord: BookingSettlementRecord | null;
  archivedCarriages?: BookingCarriageState[];
  settlementHistory?: BookingSettlementRecord[];
  isSyncing?: boolean;
  insufficientContinueCoins?: boolean;
  currentCoins?: number;
  currentUserId?: string;
  isRotated90?: boolean;
}>();

defineEmits<{
  (e: 'close'): void;
  (e: 'next-table'): void;
  (e: 'open-overview'): void;
  (e: 'advance-carriage'): void;
  (e: 'simulate-settle'): void;
}>();

const allArchivedCarriages = computed(() => {
  if (props.archivedCarriages !== undefined) {
    return props.archivedCarriages;
  }
  return getAllCarriages(props.sceneMode).filter((c) => {
    const isSame = c.carriageId && props.carriage?.carriageId
      ? c.carriageId === props.carriage.carriageId
      : c.carriageNumber === props.carriage?.carriageNumber;
    return !isSame || c.isCompleted;
  });
});

const allSettlementHistory = computed(() => {
  if (props.settlementHistory !== undefined) {
    return props.settlementHistory;
  }
  return getBookingSettlementHistory();
});

const anonymousRoundSlots = computed<AnonymousRoundSlot[]>(() => {
  const tables = props.carriage?.tables || [];
  const activeIdx = props.carriage?.currentActiveTableIndex;
  const submitted = tables
    .filter((t) => t.isSubmitted)
    .sort((a, b) => (a.submittedAt || 0) - (b.submittedAt || 0));
  const current = tables.filter((t) => !t.isSubmitted && t.tableIndex === activeIdx);
  const pending = tables.filter((t) => !t.isSubmitted && t.tableIndex !== activeIdx);
  const ordered = [...submitted, ...current, ...pending];
  return ordered.map((t, i) => ({
    roundNum: i + 1,
    table: t,
    isSubmitted: Boolean(t.isSubmitted),
    isCurrent: !t.isSubmitted && t.tableIndex === activeIdx,
  }));
});

const completedTablesCount = computed(() => {
  if (!props.carriage?.tables) return 0;
  return props.carriage.tables.filter((t) => t.isSubmitted).length;
});

const isCarriageAllDone = computed(() => {
  if (!props.carriage) return false;
  return Boolean(props.carriage.isCompleted || completedTablesCount.value >= 10);
});

const isAtLastCarriage = computed(() => {
  if (!props.carriage) return false;
  const maxC = props.carriage.maxCarriages || 10;
  return Boolean(props.carriage.isLastCarriage || (props.carriage.carriageNumber || 1) >= maxC);
});

const remainingCount = computed(() => {
  if (!props.carriage) return 10;
  if (isCarriageAllDone.value) return 0;
  return Math.max(0, 10 - completedTablesCount.value);
});

const currentInspectPos = computed(() => {
  if (!inspectingTable.value || inspectingSiblings.value.length === 0) return -1;
  return inspectingSiblings.value.findIndex((s) => s.table.tableIndex === inspectingTable.value?.tableIndex);
});

const canStepInspectPrev = computed(() => currentInspectPos.value > 0);
const canStepInspectNext = computed(
  () => currentInspectPos.value >= 0 && currentInspectPos.value < inspectingSiblings.value.length - 1
);

function stepInspect(delta: number) {
  const nextPos = currentInspectPos.value + delta;
  if (nextPos >= 0 && nextPos < inspectingSiblings.value.length) {
    const target = inspectingSiblings.value[nextPos];
    inspectingRoundNum.value = target.roundNum;
    inspectingTable.value = target.table;
  }
}

function closeInspectTable() {
  inspectingTable.value = null;
  inspectingSiblings.value = [];
}

function openInspectTable(table: BookingTableState, roundNum: number, siblings?: { table: BookingTableState; roundNum: number }[]) {
  inspectingRoundNum.value = roundNum;
  inspectingTable.value = table;
  inspectingSiblings.value = siblings || [{ table, roundNum }];
}

function openInspectArchiveTable(car: BookingCarriageState, table: BookingTableState, roundNum: number) {
  const siblings: { table: BookingTableState; roundNum: number }[] = [];
  (car.tables || []).forEach((t, idx) => {
    if (t.isSubmitted) {
      siblings.push({ table: t, roundNum: idx + 1 });
    }
  });
  openInspectTable(table, roundNum, siblings);
}

function openInspectFromRecord(rec: BookingSettlementRecord | null, tableIndex: number, roundNum: number) {
  if (!rec) return;
  const candidates: BookingCarriageState[] = [];
  if (props.carriage) candidates.push(props.carriage);
  for (const c of allArchivedCarriages.value) {
    candidates.push(c);
  }
  const matchedCarriage =
    candidates.find((c) => rec.carriageId && c.carriageId && c.carriageId === rec.carriageId) ||
    candidates.find(
      (c) =>
        c.sceneMode === rec.sceneMode &&
        c.carriageNumber === rec.carriageNumber &&
        (!rec.settledCycleKey || c.settledCycleKey === rec.settledCycleKey) &&
        c.tables?.some((t) => t.tableIndex === tableIndex && t.isSubmitted)
    ) ||
    candidates.find(
      (c) =>
        c.sceneMode === rec.sceneMode &&
        c.carriageNumber === rec.carriageNumber &&
        c.tables?.some((t) => t.tableIndex === tableIndex && t.isSubmitted)
    );

  if (!matchedCarriage) {
    const modeLabel = rec.sceneMode === 'eight-booking' ? '八人预约场' : '四人预约场';
    showInspectNotice(`请进入【${modeLabel}】的看板查看该车厢第 ${roundNum} 局比水牌面`);
    return;
  }

  const tbl = matchedCarriage.tables?.find((t) => t.tableIndex === tableIndex);
  if (!tbl || !tbl.isSubmitted) {
    showInspectNotice(`未找到第 ${roundNum} 局已封牌记录`);
    return;
  }

  const siblings: { table: BookingTableState; roundNum: number }[] = [];
  rec.tablesSummary.forEach((s, idx) => {
    const found = matchedCarriage.tables?.find((t) => t.tableIndex === s.tableIndex && t.isSubmitted);
    if (found) {
      siblings.push({ table: found, roundNum: idx + 1 });
    }
  });
  openInspectTable(tbl, roundNum, siblings);
}

function onClickRoundSlot(slot: AnonymousRoundSlot) {
  if (slot.isSubmitted) {
    const siblings = anonymousRoundSlots.value
      .filter((s) => s.isSubmitted)
      .map((s) => ({ table: s.table, roundNum: s.roundNum }));
    openInspectTable(slot.table, slot.roundNum, siblings);
  }
}
</script>

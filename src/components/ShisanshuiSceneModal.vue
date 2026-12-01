<template>
  <div class="w-full h-full flex flex-col justify-between p-3 sm:p-5 select-none overflow-hidden bg-[#EFE5D3] text-[#3C2C1E]">
    <!-- Top Header Bar -->
    <div class="flex items-center justify-between pb-2.5 border-b border-[#D8C7B0] shrink-0 gap-2">
      <div class="flex items-center gap-2.5 sm:gap-3 min-w-0">
        <button
          type="button"
          @click="$emit('close')"
          class="px-3 sm:px-3.5 py-1.5 rounded-xl bg-[#FAF4E8] hover:bg-[#F4ECE0] text-xs sm:text-sm font-bold text-[#3C2C1E] border border-[#D8C7B0] transition-all flex items-center gap-1.5 active:scale-95 cursor-pointer shadow-xs shrink-0"
          title="返回游戏大厅"
        >
          <span>🏠</span>
          <span>返回大厅</span>
        </button>
        <div class="min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <h2 class="text-sm sm:text-lg md:text-xl font-black text-[#3C2C1E] font-serif-title truncate">
              水镜楼 · 十三张（十三水）场景选择
            </h2>
            <span class="text-[10px] sm:text-xs px-2.5 py-0.5 rounded-lg bg-[#FAF4E8] text-[#3C2C1E] border border-[#D8C7B0] font-mono font-bold whitespace-nowrap">
              头中尾三道比水 · 准入300分
            </span>
          </div>
          <p class="text-[10px] sm:text-xs text-[#6B5744] font-mono mt-0.5 truncate">
            四人场（1副牌52张全发 · 准入300分） · 八人场（2副扑克104张全发）
          </p>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          @click="$emit('close')"
          class="w-8 h-8 rounded-full bg-[#FAF4E8] hover:bg-[#F4ECE0] flex items-center justify-center text-sm text-[#3C2C1E] transition-colors cursor-pointer border border-[#D8C7B0]"
          title="关闭返回大厅"
        >
          ✕
        </button>
      </div>
    </div>

    <!-- 2+2 Four Cards (Responsive Grid, Bottom Action Bar Strictly Contained Inside Border) -->
    <div class="grid grid-cols-1 sm:grid-cols-2 sm:grid-rows-2 gap-2.5 sm:gap-4 flex-1 min-h-0 my-2.5 sm:my-3 overflow-y-auto sm:overflow-visible pr-0.5 sm:pr-0 items-stretch">
      <div
        v-for="s in SCENES"
        :key="s.id"
        @click="selectedScene = s.id"
        @dblclick="confirmAndEnter(s.id)"
        class="relative rounded-2xl sm:rounded-3xl border-2 transition-all duration-300 flex flex-col justify-between p-3.5 sm:p-5 overflow-hidden cursor-pointer group active:scale-[0.99] select-none shadow-md min-w-0 min-h-0 gap-2.5"
        :class="[
          selectedScene === s.id
            ? 'border-[#5C4533] bg-gradient-to-br from-[#FFFDF8] via-[#F5ECE0] to-[#EBE0D0] ring-2 ring-[#7D6049] shadow-md'
            : 'border-[#D8C7B0] bg-[#FAF4E8] hover:border-[#BFA98F] hover:bg-[#F4ECE0]'
        ]"
      >
        <!-- Active Tag Badge in Corner -->
        <div
          v-if="selectedScene === s.id"
          class="absolute top-0 right-0 text-[10px] sm:text-xs font-black px-3.5 py-0.5 rounded-bl-xl shadow-xs z-10 bg-[#5C4533] text-[#FAF4E8]"
        >
          已选中 ✓
        </div>

        <!-- Top Content Area: Title, Tags & Wrapped Rules -->
        <div class="min-w-0 flex-1 flex flex-col justify-center">
          <!-- Title Row + Tags -->
          <div class="flex items-center gap-1.5 sm:gap-2 flex-wrap pr-14">
            <h3
              class="text-xl sm:text-2xl lg:text-[28px] font-black font-serif-title tracking-wide whitespace-nowrap leading-tight transition-colors"
              :class="
                selectedScene === s.id
                  ? 'text-[#3C2C1E]'
                  : 'text-[#5C4533] group-hover:text-[#2A1E14]'
              "
            >
              {{ s.name }}
            </h3>

            <span
              class="px-2 py-0.5 rounded-lg text-[11px] sm:text-xs font-black font-mono shadow-xs shrink-0 whitespace-nowrap bg-[#EFE5D3] text-[#3C2C1E] border border-[#D8C7B0]"
            >
              {{ s.deckCountText }}
            </span>
            <span
              v-if="s.id.includes('booking')"
              class="px-2 py-0.5 rounded-lg text-[11px] sm:text-xs font-bold shadow-xs shrink-0 whitespace-nowrap bg-amber-500/15 text-amber-900 border border-amber-500/40"
            >
              🔒 需管理员授权
            </span>
            <span
              class="px-2 py-0.5 rounded-lg text-[11px] sm:text-xs font-black font-mono shadow-xs shrink-0 whitespace-nowrap border"
              :class="(props.sceneCounts?.[s.id] || 0) >= (s.isEight ? 8 : 4) ? 'bg-red-500/15 text-red-800 border-red-400/40 animate-pulse' : 'bg-emerald-500/15 text-emerald-800 border-emerald-400/40'"
            >
              👥 {{ formatSceneSeatDisplay(props.sceneCounts?.[s.id] || 0, s.isEight ? 8 : 4) }}
            </span>
          </div>

          <!-- Feature Description Lines (Properly Wrapped Inside Card) -->
          <div class="mt-2 space-y-1 min-w-0">
            <div class="text-xs sm:text-[13px] font-bold text-[#3C2C1E] leading-snug break-words">
              {{ s.modeDesc }}
            </div>
            <div class="text-[11px] sm:text-xs font-medium text-[#6B5744] leading-relaxed break-words">
              {{ s.ruleDesc }}
            </div>
          </div>
        </div>

        <!-- Bottom Action Bar (Strictly Contained Inside Card Border) -->
        <div class="flex items-center justify-between gap-2 pt-2.5 border-t border-[#D8C7B0]/85 shrink-0 min-w-0">
          <div class="flex items-baseline gap-1.5 min-w-0 flex-wrap">
            <span class="text-[11px] text-[#6B5744] font-mono whitespace-nowrap">
              {{ s.id.includes('booking') ? '授权·押金' : '底分准入' }}
            </span>
            <span class="text-base sm:text-xl font-mono font-black text-[#3C2C1E] whitespace-nowrap">
              {{ s.baseStake }} 分
            </span>
          </div>

          <button
            type="button"
            @click.stop="confirmAndEnter(s.id)"
            class="px-3.5 sm:px-5 py-2 text-xs sm:text-sm font-black rounded-xl shadow-md transition-all active:scale-95 cursor-pointer whitespace-nowrap shrink-0 border"
            :class="
              selectedScene === s.id
                ? 'bg-gradient-to-r from-[#5C4533] to-[#433022] hover:from-[#4E3929] hover:to-[#38271A] text-[#FAF4E8] border-[#7D6049] font-bold'
                : 'bg-[#EFE5D3] hover:bg-[#E5D7C2] text-[#3C2C1E] border-[#D8C7B0]'
            "
          >
            <span>{{ selectedScene === s.id ? '进入茶馆聊天室 ➔' : '选择此场' }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Bottom Footer Bar -->
    <div class="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[#D8C7B0] shrink-0">
      <div class="text-[10px] sm:text-xs text-[#6B5744] flex items-center gap-1.5 font-mono min-w-0 flex-1">
        <span class="text-[#3C2C1E] font-bold shrink-0">提示：</span>
        <span class="break-words">预约场需 Bot 管理员授权手机号方可进入，入场扣除 300 积分作押金并在 06:00 结算时一并结算（不足记负分，不限 50 分续局）。</span>
      </div>
      <div class="flex items-center gap-3 shrink-0">
        <button
          type="button"
          @click="confirmAndEnter(selectedScene)"
          class="px-5 sm:px-7 py-2 rounded-xl bg-gradient-to-r from-[#5C4533] to-[#433022] hover:from-[#4E3929] hover:to-[#38271A] text-[#FAF4E8] border border-[#7D6049] font-black text-xs sm:text-sm shadow-md transition-all active:scale-95 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
        >
          <span>进入茶馆大堂 · 等待开局 ➔</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';

export type ShisanshuiSceneMode = 'four-realtime' | 'four-booking' | 'eight-realtime' | 'eight-booking';

interface SceneItem {
  id: ShisanshuiSceneMode;
  name: string;
  isEight: boolean;
  deckCountText: string;
  modeDesc: string;
  ruleDesc: string;
  baseStake: number;
}

const props = defineProps<{
  initialScene?: ShisanshuiSceneMode;
  sceneCounts?: Record<string, number>;
  sceneWaitingStats?: Record<string, any>;
}>();

const emit = defineEmits<{
  (e: 'select', mode: ShisanshuiSceneMode): void;
  (e: 'close'): void;
}>();

const selectedScene = ref<ShisanshuiSceneMode>(props.initialScene || 'four-realtime');

function isSceneBlocked(s: SceneItem): boolean {
  const st = props.sceneWaitingStats?.[s.id];
  const count = props.sceneCounts?.[s.id] || 0;
  if (s.isEight) {
    if (count >= 8 || (st && st.isJoinable === false)) return true;
  } else {
    if (st && (st.isInGame || st.isJoinable === false || count >= 4)) return true;
    if (count >= 4) return true;
  }
  return false;
}

const SCENES: SceneItem[] = [
  {
    id: 'four-realtime',
    name: '四人实时场',
    isEight: false,
    deckCountText: '1 副牌 · 52张',
    modeDesc: '快速即配 · 实时竞技',
    ruleDesc: '4人×13张 = 52张全发 · 打枪翻倍 · 准入300分',
    baseStake: 300,
  },
  {
    id: 'four-booking',
    name: '四人预约场',
    isEight: false,
    deckCountText: '1 副牌 · 52张',
    modeDesc: 'Bot管理员授权进入 · 入场扣 300 积分作押金',
    ruleDesc: '06:00 结算时用押金结算，积分不足计负分（不限 50 分续局）。',
    baseStake: 300,
  },
  {
    id: 'eight-realtime',
    name: '八人实时场',
    isEight: true,
    deckCountText: '2 副牌 · 104张',
    modeDesc: '双副争霸 · 8人同台',
    ruleDesc: '8人×13张 = 104张全发 · 五同至尊 · 7位对手比水',
    baseStake: 500,
  },
  {
    id: 'eight-booking',
    name: '八人预约场',
    isEight: true,
    deckCountText: '2 副牌 · 104张',
    modeDesc: 'Bot管理员授权进入 · 入场扣 300 积分作押金',
    ruleDesc: '104张双副牌 · 06:00 用押金结算，积分不足计负分（不限 50 分续局）。',
    baseStake: 300,
  },
];

function confirmAndEnter(mode: ShisanshuiSceneMode) {
  const target = SCENES.find(s => s.id === mode);
  if (target && isSceneBlocked(target)) return;
  selectedScene.value = mode;
  emit('select', mode);
}

function formatSceneSeatDisplay(count: number, maxP: number = 4): string {
  const clamped = Math.min(maxP, Math.max(0, count));
  if (clamped <= 0) return `0 / ${maxP} 等候中`;
  if (clamped < maxP) return `${clamped} / ${maxP} 等候中`;
  return `${maxP} / ${maxP} 满桌竞技`;
}
</script>

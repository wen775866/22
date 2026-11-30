<template>
  <div
    class="relative w-full h-full flex flex-col justify-between select-none overflow-hidden bg-[#EFE5D3] text-[#3C2C1E]"
    style="background: radial-gradient(ellipse at 50% 45%, #FAF4E8 0%, #EFE5D3 60%, #D8C7B0 100%);"
  >
    <!-- Background Ambient Pattern Overlay -->
    <div class="absolute inset-0 pointer-events-none bg-[radial-gradient(ellipse_at_50%_35%,rgba(255,220,150,0.20)_0%,rgba(0,0,0,0.06)_80%)] z-1"></div>

    <!-- ======================================================== -->
    <!-- TOP HEADER BAR                                           -->
    <!-- ======================================================== -->
    <header class="relative z-30 w-full px-3 sm:px-6 py-2 flex items-center justify-between border-b border-[#D8C7B0] bg-[#FAF4E8]/95 backdrop-blur-md shrink-0 shadow-xs">
      <div class="flex items-center gap-2 sm:gap-3 min-w-0">
        <!-- Return / Leave Button -->
        <button
          type="button"
          @click="$emit('leave')"
          class="px-3 py-1.5 rounded-xl bg-[#EFE5D3] hover:bg-[#E5D7C2] text-[#3C2C1E] text-xs sm:text-sm font-black transition-all flex items-center gap-1.5 active:scale-95 cursor-pointer border border-[#D8C7B0] shadow-xs shrink-0 whitespace-nowrap"
          title="返回游戏大厅"
        >
          <span>游戏大厅</span>
        </button>

        <!-- Current Game & Seat Status Banner -->
        <!-- 1. Player has NOT joined a specific room yet -->
        <div v-if="!hasJoinedScene" class="flex items-center gap-2 pl-1 border-l border-[#D8C7B0] min-w-0">
          <div class="flex items-center gap-2 px-2.5 sm:px-3 py-1 rounded-xl bg-gradient-to-r from-amber-50 to-orange-50/80 border border-amber-300/90 shadow-xs min-w-0">
            <span class="text-base sm:text-lg shrink-0">{{ currentGameMeta.icon }}</span>
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <h2 class="text-xs sm:text-sm font-black text-[#451A03] font-serif-title truncate">
                  {{ currentGameMeta.name }} · 牌友聊天室
                </h2>
                <span class="px-1.5 py-0.2 rounded-full text-[9px] font-serif font-bold bg-amber-200/70 text-amber-900 border border-amber-300 whitespace-nowrap shrink-0">
                  观局品茗中
                </span>
              </div>
              <p class="text-[9px] sm:text-[10px] text-amber-800 font-serif font-bold truncate mt-0.5">
                💡 请点击右侧任意分场的「加入」按钮入座，满员自动开局
              </p>
            </div>
          </div>
        </div>

        <!-- 2. Player HAS joined a game scene (已加入指定分场) -->
        <div v-else class="flex items-center gap-2 pl-1 border-l border-[#D8C7B0] min-w-0">
          <div class="flex items-center gap-2 px-2.5 sm:px-3 py-1 rounded-xl bg-[#FFFDF8] border border-[#D8C7B0] shadow-xs min-w-0">
            <span class="text-base sm:text-lg shrink-0">{{ activeGameIcon }}</span>
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="text-[10px] sm:text-xs font-serif text-[#6B5744] whitespace-nowrap">您已加入</span>
                <h2 class="text-xs sm:text-sm font-black text-[#2A1E14] font-serif-title truncate bg-amber-500/10 px-1.5 py-0.2 rounded border border-amber-500/30">
                  {{ activeSceneDisplayName }}
                </h2>
                <span
                  class="px-2 py-0.2 rounded-full text-[9px] sm:text-[10px] font-mono font-bold border whitespace-nowrap shrink-0"
                  :class="activeTableCount >= currentSceneMax ? 'bg-amber-500/20 text-amber-900 border-amber-400/50' : 'bg-emerald-500/15 text-emerald-800 border-emerald-400/40'"
                >
                  👥 {{ activeTableCount }} / {{ currentSceneMax }}
                </span>
              </div>
              <p class="text-[9px] sm:text-[10px] text-amber-900/90 font-serif font-bold truncate mt-0.5">
                ⏳ 等待牌友加入自动进入牌桌 · 本场共 {{ activeSceneCount }} 人在线
              </p>
            </div>
          </div>

          <!-- Leave Seat Button -->
          <button
            type="button"
            @click="quickEnterScene('', '')"
            class="px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-red-800 to-rose-900 hover:from-red-700 hover:to-rose-800 text-red-100 text-xs font-black transition-all flex items-center gap-1 active:scale-95 cursor-pointer border border-red-500/80 shadow-xs whitespace-nowrap shrink-0"
            title="点击离座退出当前游戏分场"
          >
            <span>🚪</span>
            <span>退出座位</span>
          </button>
        </div>
      </div>

      <!-- Right: Settings & Connection Status -->
      <div class="flex items-center gap-2 shrink-0">
        <!-- Mic Permission / Error Prompt Popover -->
        <div
          v-if="micErrorTip"
          class="relative px-3 py-1.5 rounded-xl bg-red-950 border border-red-400 text-red-200 text-xs font-bold shadow-2xl backdrop-blur-md flex items-center gap-1.5 whitespace-nowrap animate-bounce"
        >
          <span>⚠️</span>
          <span>{{ micErrorTip }}</span>
          <button
            type="button"
            @click="micErrorTip = ''"
            class="w-4 h-4 rounded bg-white/20 text-white flex items-center justify-center text-[9px] cursor-pointer ml-1"
          >
            ✕
          </button>
        </div>

        <!-- Connection status -->
        <div
          class="hidden sm:flex px-2.5 py-1 rounded-xl border text-[10px] sm:text-xs font-mono items-center gap-1.5 shrink-0 shadow-xs"
          :class="props.wsConnected ? 'bg-[#FAF4E8] border-[#D8C7B0] text-[#5C4533]' : 'bg-amber-100 border-amber-400 text-amber-900'"
        >
          <span
            class="w-2 h-2 rounded-full"
            :class="props.wsConnected ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'"
          ></span>
          <span class="font-bold">{{ props.wsConnected ? '🟢 牌楼连线' : '🟡 重连中...' }}</span>
        </div>

        <!-- Fullscreen Toggle Button -->
        <button
          type="button"
          @click="emit('toggle-fullscreen')"
          class="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-[#EFE5D3] hover:bg-[#E5D7C2] border border-[#D8C7B0] flex items-center justify-center text-sm text-[#3C2C1E] shadow-xs transition-all active:scale-95 cursor-pointer shrink-0"
          :title="props.isFullscreen ? '退出全屏模式' : '点击切换全屏沉浸模式'"
        >
          ⛶
        </button>
      </div>
    </header>

    <!-- ======================================================== -->
    <!-- MAIN CHATROOM BODY: NARROW CHAT STREAM + WIDE GAME ROOMS -->
    <!-- ======================================================== -->
    <main class="relative z-10 flex-1 w-full max-w-[1360px] mx-auto p-2 sm:p-3 flex gap-2.5 sm:gap-3 min-h-0 overflow-hidden">
      
      <!-- Left Column (缩小公屏宽度): Real-Time Chat Stream & Bottom Dock -->
      <div class="w-[41%] sm:w-[40%] md:w-[38%] min-w-[205px] shrink-0 flex flex-col justify-between bg-[#FAF4E8] rounded-2xl sm:rounded-3xl border border-[#D8C7B0] shadow-md p-2 sm:p-2.5 min-h-0 overflow-hidden">
        


        <!-- Voice Broadcast Playing Banner -->
        <div
          v-if="activePlayingVoice"
          class="mb-2 px-3 py-1.5 rounded-xl bg-gradient-to-r from-emerald-950 via-stone-900 to-emerald-950 border border-emerald-400 text-amber-300 text-xs font-bold flex items-center justify-between shadow-md animate-pulse shrink-0"
        >
          <div class="flex items-center gap-2 truncate">
            <span class="text-emerald-400 animate-bounce">🔊</span>
            <span class="font-black text-amber-300 font-serif-title">{{ activePlayingVoice.sender }}</span>
            <span class="text-stone-300 font-normal">正在播放语音广播 ({{ activePlayingVoice.duration }}s)</span>
          </div>
          <div class="flex items-center gap-1 h-3 shrink-0">
            <span class="w-1 bg-emerald-400 rounded-full h-2 animate-pulse"></span>
            <span class="w-1 bg-emerald-300 rounded-full h-3 animate-pulse"></span>
            <span class="w-1 bg-emerald-400 rounded-full h-1.5 animate-pulse"></span>
            <span class="w-1 bg-emerald-300 rounded-full h-2.5 animate-pulse"></span>
          </div>
        </div>

        <!-- Messages Scrollable Stream Wrapper -->
        <div class="relative flex-1 flex flex-col min-h-0">
          <div
            ref="messageContainerRef"
            @scroll="handleChatScroll"
            class="flex-1 overflow-y-auto space-y-2.5 pr-1 font-serif text-xs sm:text-sm min-h-0"
          >
          <!-- BOT Full-Server Broadcast Top Banner -->
          <div
            v-if="latestBotBroadcastText"
            class="p-2.5 sm:p-3 rounded-2xl bg-gradient-to-r from-[#2B1E15] via-[#20150D] to-[#2B1E15] border border-amber-500/50 text-amber-200 text-xs leading-relaxed shadow-md shrink-0"
          >
            <div class="flex items-center justify-between mb-1">
              <div class="flex items-center gap-1.5 font-black text-amber-300 font-serif-title">
                <span class="text-sm animate-pulse">🤖</span>
                <span>牌楼官播 BOT</span>
                <span class="px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-300 text-[9px] font-mono border border-amber-500/40">全服广播</span>
              </div>
              <div v-if="props.currentUser?.isAdmin" class="flex items-center gap-2">
                <button
                  type="button"
                  @click.stop="deleteLatestBotBroadcast"
                  class="px-2 py-0.5 rounded bg-red-900/80 hover:bg-red-800 text-red-100 text-[10px] font-bold border border-red-400 cursor-pointer active:scale-95 transition-all"
                  title="删除此条全服广播"
                >
                  🗑️ 删除广播
                </button>
              </div>
            </div>
            <div class="text-[#F5EFE6] font-serif font-bold text-xs leading-relaxed break-words whitespace-pre-wrap">
              {{ latestBotBroadcastText }}
            </div>
          </div>

          <!-- Messages List -->
          <div
            v-for="m in filteredMessages"
            :key="m.id"
            class="transition-all"
          >
            <!-- 1. System / BOT Broadcast Message Type -->
            <div
              v-if="m.type === 'notice' || m.sender.includes('BOT') || m.sender === '茶楼通告' || m.sender === '系统'"
              class="my-2 p-2.5 sm:p-3 rounded-2xl bg-gradient-to-r from-[#2F2116] via-[#241910] to-[#2F2116] border border-amber-500/50 text-amber-200 text-xs shadow-md font-serif"
            >
              <div class="flex items-center justify-between mb-1 pb-1 border-b border-amber-900/40">
                <div class="flex items-center gap-1.5 font-black text-amber-300 font-serif-title">
                  <span class="text-sm">🤖</span>
                  <span>{{ m.sender || '🤖 牌楼官播 BOT' }}</span>
                  <span class="px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-300 text-[9px] font-mono border border-amber-500/40">全服广播</span>
                </div>
                <div class="flex items-center gap-2">
                  <button
                    v-if="props.currentUser?.isAdmin"
                    type="button"
                    @click.stop="deleteBroadcastMessage(m.id)"
                    class="px-2 py-0.5 rounded bg-red-900/80 hover:bg-red-800 text-red-100 text-[10px] font-bold border border-red-400 cursor-pointer active:scale-95 transition-all"
                    title="管理员删除此广播"
                  >
                    🗑️ 删除广播
                  </button>
                  <span class="text-[10px] text-stone-400 font-mono">{{ m.timestamp }}</span>
                </div>
              </div>
              <div class="text-[#F5EFE6] font-bold leading-relaxed tracking-wide">
                {{ m.text }}
              </div>
            </div>

            <!-- 2. Interactive Action Message (敬茶、抱拳、战帖、喝彩) -->
            <div
              v-else-if="m.action"
              v-show="m.challengeStatus !== 'overwritten' && m.challengeStatus !== 'removed'"
              class="my-1.5 p-2.5 rounded-2xl border text-xs flex items-center justify-between gap-2 shadow-xs transition-all"
              :class="m.action === 'challenge'
                ? 'bg-gradient-to-r from-red-950/20 via-amber-900/15 to-red-950/20 border-red-500/40 text-red-950'
                : 'bg-[#FFFDF8] border-[#D8C7B0] text-[#3C2C1E]'"
            >
              <div class="flex items-center gap-2 min-w-0">
                <span class="text-xl shrink-0">{{ getActionIcon(m.action) }}</span>
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <span class="font-black font-serif-title">{{ m.sender }}</span>
                    <span v-if="m.targetPlayerName" class="text-[#6B5744]">对 <strong class="text-[#2A1E14]">{{ m.targetPlayerName }}</strong></span>
                    <span class="text-[10px] text-stone-500 font-mono">{{ m.timestamp }}</span>
                    <span v-if="m.challengeStatus === 'transferred'" class="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-900 text-[9px] font-mono font-bold border border-amber-400/50">已顺位继承守擂</span>
                    <span v-else-if="m.challengeStatus === 'accepted'" class="px-1.5 py-0.2 rounded bg-emerald-600/15 text-emerald-900 text-[9px] font-mono font-bold border border-emerald-500/30">已应战</span>
                  </div>
                  <div class="font-serif break-words mt-0.5 text-[#2A1E14]">
                    {{ m.text }}
                  </div>
                </div>
              </div>

              <!-- Challenge action quick join button -->
              <template v-if="m.action === 'challenge' && m.gameType && m.sceneMode">
                <button
                  v-if="!m.isSelf && m.challengeStatus !== 'accepted'"
                  type="button"
                  @click="acceptPlayerChallenge(m)"
                  class="px-3 py-1.5 rounded-xl bg-gradient-to-r from-red-700 via-amber-700 to-red-700 hover:from-red-600 hover:to-amber-600 text-amber-100 text-xs font-black border border-amber-300 shadow-md active:scale-95 cursor-pointer whitespace-nowrap shrink-0"
                  title="点击立即应战并入座相同游戏分场"
                >
                  ⚔️ 立即应战
                </button>
                <span
                  v-else-if="m.challengeStatus === 'accepted'"
                  class="px-2 py-1 rounded-xl bg-emerald-100 text-emerald-800 text-[10px] font-mono shrink-0 border border-emerald-300"
                >
                  已应战
                </span>
              </template>
            </div>

            <!-- 3. Standard Text or Voice Message -->
            <div
              v-else
              class="flex items-start gap-2.5 p-2 sm:p-2.5 rounded-2xl border transition-all"
              :class="[
                m.isSelf ? 'bg-[#FFFDF8] border-[#C2AC92] ml-6' : 'bg-[#EFE5D3]/70 border-[#D8C7B0] mr-6',
                m.text && m.text.includes('@' + props.currentUser.name) ? 'ring-2 ring-amber-500/60' : ''
              ]"
            >
              <span
                @click="openPlayerModalByName(m.sender, m.avatar)"
                class="text-xl sm:text-2xl shrink-0 filter drop-shadow-xs cursor-pointer hover:scale-110 transition-transform"
                title="点击查看牌友名帖"
              >
                {{ m.avatar || '👑' }}
              </span>

              <div class="min-w-0 flex-1">
                <!-- Header: Sender, Role Badge, Time -->
                <div class="flex items-center justify-between text-[10px] sm:text-xs text-[#6B5744] font-mono mb-0.5">
                  <div class="flex items-center gap-1.5 truncate">
                    <span
                      @click="openPlayerModalByName(m.sender, m.avatar)"
                      class="font-black text-[#3C2C1E] font-serif-title cursor-pointer hover:underline truncate"
                    >
                      {{ m.sender }}
                    </span>
                    <span v-if="m.isSelf" class="px-1 py-0.2 rounded bg-[#5C4533] text-[#FAF4E8] text-[9px]">您</span>
                    <span
                      v-if="m.channel === 'scene'"
                      class="px-1 py-0.2 rounded bg-amber-600/20 text-amber-900 text-[9px] font-mono"
                    >
                      本场
                    </span>
                  </div>
                  <span class="shrink-0">{{ m.timestamp }}</span>
                </div>

                <!-- Voice Message Bubble -->
                <div v-if="m.voice && (m.audioUrl || m.audio)" class="pt-0.5">
                  <button
                    type="button"
                    @click="playVoiceMessage(m)"
                    class="px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#241B14] via-[#352519] to-[#241B14] hover:from-[#3D2C1E] hover:to-[#2F2116] border border-amber-500/60 text-amber-300 text-xs font-serif font-black flex items-center gap-2 shadow-xs active:scale-95 cursor-pointer transition-all"
                  >
                    <span class="text-sm">{{ activePlayingAudioMessageId === m.id ? '⏸️' : '▶️' }}</span>
                    <span>语音消息 ({{ m.duration || 2 }}s)</span>
                    <span class="flex items-center gap-0.5 h-3">
                      <span class="w-0.5 bg-amber-400 rounded-full" :class="activePlayingAudioMessageId === m.id ? 'h-3 animate-bounce' : 'h-1.5'"></span>
                      <span class="w-0.5 bg-amber-300 rounded-full" :class="activePlayingAudioMessageId === m.id ? 'h-3.5 animate-bounce delay-75' : 'h-2.5'"></span>
                      <span class="w-0.5 bg-amber-400 rounded-full" :class="activePlayingAudioMessageId === m.id ? 'h-2 animate-bounce delay-150' : 'h-1.5'"></span>
                    </span>
                  </button>
                </div>

                <!-- Regular Text Message Body -->
                <div v-else class="text-[#2A1E14] font-serif tracking-wide leading-relaxed break-words">
                  <div>{{ m.text }}</div>
                </div>
              </div>
            </div>
          </div>

          <!-- Empty state -->
          <div v-if="filteredMessages.length === 0" class="py-8 text-center text-[#8C755E] text-xs font-serif">
            <span>🍵 当前频道暂无发言记录</span>
          </div>
          </div>

          <!-- Floating "Back to Bottom" Pill Button -->
          <button
            v-if="showScrollToBottom"
            type="button"
            @click="scrollToBottom(true)"
            class="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1 rounded-full bg-gradient-to-r from-[#5C4533] to-[#433022] text-[#FAF4E8] text-xs font-serif font-bold shadow-lg border border-[#D8C7B0] flex items-center gap-1.5 cursor-pointer hover:scale-105 active:scale-95 transition-all"
          >
            <span>⬇️</span>
            <span>新消息直达</span>
          </button>
        </div>

        <!-- ======================================================== -->
        <!-- INTEGRATED ACTION BANNER: 🎙️语音对讲 + ⚙️聊天设置        -->
        <!-- ======================================================== -->
        <div class="pt-2 border-t border-[#D8C7B0] shrink-0 bg-[#FAF4E8]">
          <div class="w-full flex items-center gap-1.5">
            <!-- 语音对讲按钮 -->
            <button
              v-if="!isRecordingVoice"
              type="button"
              @click="startVoiceRecording"
              class="flex-1 min-w-0 py-2 px-2 rounded-2xl bg-gradient-to-r from-[#241B14] via-[#2F2218] to-[#201711] hover:from-[#32251B] hover:to-[#2B1F17] border border-amber-500/60 hover:border-amber-400 text-amber-300 font-serif font-black text-xs flex items-center justify-center gap-1 shadow-2xs active:scale-95 cursor-pointer transition-all whitespace-nowrap"
              title="按住发送实时麦克风语音对讲"
            >
              <span class="text-sm shrink-0">🎙️</span>
              <span class="truncate">语音对讲 (20s)</span>
            </button>
            <div v-else class="flex-1 min-w-0 flex items-center gap-1">
              <button
                type="button"
                @click="stopAndSendVoiceRecording"
                class="flex-1 min-w-0 py-2 px-2 rounded-2xl bg-gradient-to-r from-red-600 via-rose-600 to-red-500 border border-red-300 text-white font-serif font-black text-xs flex items-center justify-center gap-1 shadow-md shadow-red-600/40 animate-pulse active:scale-95 cursor-pointer transition-all whitespace-nowrap"
              >
                <span class="flex items-center gap-0.5 h-3 shrink-0">
                  <span class="w-1 bg-white rounded-full animate-bounce h-2"></span>
                  <span class="w-1 bg-white rounded-full animate-bounce h-3.5 delay-75"></span>
                </span>
                <span class="truncate">发送 ({{ 20 - recordingSeconds }}s)</span>
              </button>
              <button
                type="button"
                @click="cancelVoiceRecording"
                class="w-8 h-9 rounded-2xl bg-black/80 hover:bg-black border border-white/20 text-[#D8C7B5] hover:text-white text-xs flex items-center justify-center cursor-pointer shrink-0"
                title="取消录音"
              >
                ✕
              </button>
            </div>

            <!-- 聊天设置按钮 -->
            <button
              type="button"
              @click="showSettingsModal = !showSettingsModal"
              class="px-2.5 py-2 rounded-2xl bg-[#EFE5D3] hover:bg-[#E5D7C2] border border-[#D8C7B0] text-[#3C2C1E] font-serif font-bold text-xs flex items-center justify-center gap-1 shadow-xs active:scale-95 cursor-pointer transition-all shrink-0 whitespace-nowrap"
              title="聊天室设置"
            >
              <span>⚙️</span>
              <span>设置</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Right Column (加宽实时人数与四种游戏场景面板) -->
      <div class="flex-1 min-w-0 bg-[#FAF4E8] rounded-2xl sm:rounded-3xl border border-[#D8C7B0] shadow-md p-2.5 sm:p-3 flex flex-col justify-between min-h-0 overflow-hidden">
        <div class="flex-1 flex flex-col min-h-0 overflow-hidden">
          <!-- Panel Header: 当前游戏实时人数 -->
          <div class="pb-2 border-b border-[#D8C7B0] mb-2 shrink-0">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="text-base sm:text-lg shrink-0">{{ currentGameMeta.icon }}</span>
                <h3 class="font-black text-xs sm:text-sm text-[#3C2C1E] font-serif-title truncate">
                  {{ currentGameMeta.panelTitle }}
                </h3>
                <span class="px-2 py-0.2 rounded-full bg-amber-500/20 text-amber-900 border border-amber-400/40 text-[10px] font-mono font-bold shrink-0">
                  {{ currentGameTotalPlayers }}人在座
                </span>
              </div>
              <span class="text-[10px] text-emerald-800 font-bold font-mono flex items-center gap-1 shrink-0">
                <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                实时连线
              </span>
            </div>
          </div>

          <!-- 4 Game Scenes Grid -->
          <div class="flex-1 grid grid-cols-2 auto-rows-[minmax(116px,1fr)] sm:auto-rows-[minmax(144px,1fr)] gap-2.5 overflow-y-auto pr-0.5 py-0.5 min-h-0">
            <div
              v-for="s in displayedSceneList"
              :key="s.mode"
              class="h-full p-2.5 sm:p-3.5 rounded-2xl border transition-all flex flex-col justify-between gap-2"
              :class="[
                props.activeSceneMode === s.mode
                  ? 'bg-gradient-to-br from-[#FFFDF8] to-[#F7EEDF] border-amber-600 ring-2 ring-amber-500/50 shadow-md'
                  : 'bg-[#FFFDF8] hover:bg-[#EFE5D3]/50 border-[#D8C7B0] hover:border-[#C2AC92] shadow-2xs'
              ]"
            >
              <!-- Card Top: Full Scene Name + Occupancy -->
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0 flex-1">
                  <div class="flex items-center flex-wrap gap-1.5">
                    <span class="font-black text-sm sm:text-base md:text-[17px] text-red-700 font-serif-title leading-snug break-words tracking-wide">
                      {{ s.name }}
                    </span>
                    <span
                      v-if="props.activeSceneMode === s.mode"
                      class="px-1.5 py-0.2 rounded-full bg-amber-600 text-amber-100 text-[9px] font-mono font-bold shrink-0"
                    >
                      在座
                    </span>
                  </div>
                  <div class="text-[10px] sm:text-[11px] text-[#8C755E] font-serif mt-1 leading-tight">
                    {{ s.desc }}
                  </div>
                </div>

                <!-- Occupancy Count & Status Tag -->
                <div class="flex flex-col items-end shrink-0">
                  <span
                    class="text-xs font-mono font-black tabular-nums"
                    :class="s.count >= s.max ? 'text-red-700' : (s.count > 0 ? 'text-amber-900' : 'text-stone-600')"
                  >
                    👥 {{ s.count }} / {{ s.max }}
                  </span>
                  <span
                    class="px-1.5 py-0.2 rounded-full text-[9px] font-mono font-bold border mt-0.5"
                    :class="s.statusBadgeClass"
                  >
                    {{ s.statusText }}
                  </span>
                </div>
              </div>

              <!-- Occupancy Progress Bar -->
              <div class="w-full bg-[#EFE5D3] rounded-full h-1.5 overflow-hidden">
                <div
                  class="h-full rounded-full transition-all duration-300"
                  :class="s.count >= s.max ? 'bg-red-600' : (s.count > 0 ? 'bg-amber-600' : 'bg-stone-300')"
                  :style="{ width: `${Math.min(100, Math.round((s.count / s.max) * 100))}%` }"
                ></div>
              </div>

              <!-- Card Bottom: Seated Players Previews & 加入 Button -->
              <div class="flex items-center justify-between gap-1.5 text-[10px] pt-1 border-t border-[#D8C7B0]/60">
                <div class="flex items-center gap-1 min-w-0 flex-1">
                  <template v-if="s.players.length > 0">
                    <div class="flex items-center -space-x-1 overflow-hidden shrink-0">
                      <span
                        v-for="(p, pIdx) in s.players.slice(0, 3)"
                        :key="p.id || pIdx"
                        class="w-4.5 h-4.5 rounded-full bg-[#EFE5D3] border border-white flex items-center justify-center text-[9px] shadow-xs shrink-0"
                        :title="p.name"
                      >
                        {{ p.avatar || '👑' }}
                      </span>
                    </div>
                    <span class="text-[#6B5744] text-[9px] truncate font-serif">
                      {{ s.players.map((p: any) => p.name).join('、') }}
                    </span>
                  </template>
                  <span v-else class="text-stone-400 text-[9px] font-serif truncate">
                    暂无牌友 · 虚位以待
                  </span>
                </div>

                <span
                  v-if="props.activeSceneMode === s.mode"
                  class="px-2.5 py-1 rounded-xl text-[10px] font-serif font-black text-amber-900 bg-amber-100 border border-amber-400 shrink-0 whitespace-nowrap"
                >
                  当前在座
                </span>
                <button
                  v-else
                  type="button"
                  :disabled="!s.isJoinable"
                  @click.stop="quickEnterScene(s.gameType, s.mode)"
                  class="px-2.5 py-1 rounded-xl text-[10px] font-serif font-black transition-all shrink-0 whitespace-nowrap border"
                  :class="s.isJoinable
                    ? 'bg-gradient-to-r from-[#5C4533] to-[#433022] hover:from-[#4E3929] hover:to-[#38271A] text-[#FAF4E8] border-[#7D6049] shadow-xs active:scale-95 cursor-pointer'
                    : 'bg-stone-200 text-stone-500 border-stone-300 cursor-not-allowed'"
                >
                  {{ s.isJoinable ? '加入' : (s.count >= s.max ? '已满' : '对局中') }}
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- Footer Scene Quick Stats -->
        <div class="pt-2 border-t border-[#D8C7B0] shrink-0">
          <div class="flex items-center justify-between text-[10px] text-[#6B5744] font-serif">
            <span class="flex items-center gap-1">
              <span>🍵</span>
              <span>茶馆在线牌友:</span>
              <strong class="font-mono text-[#2A1E14]">{{ lobbyPlayerCount }} 人观局</strong>
            </span>
            <span class="text-[9px] text-[#8C755E]">点击「加入」即刻入座，满员自动发牌</span>
          </div>
        </div>
      </div>
    </main>

    <!-- ======================================================== -->
    <!-- PLAYER PROFILE MODAL (牌友名帖)                           -->
    <!-- ======================================================== -->
    <!-- ======================================================== -->
    <!-- PLAYER PROFILE MODAL (牌友名帖)                           -->
    <!-- ======================================================== -->
    <Transition name="fade">
      <div
        v-if="selectedPlayerModal"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-3 sm:p-4 overflow-hidden"
        @click.self="selectedPlayerModal = null"
      >
        <div class="w-full max-w-sm max-h-[85vh] rounded-3xl bg-[#FAF4E8] border-2 border-[#C2AC92] p-4 sm:p-5 shadow-2xl flex flex-col min-h-0 overflow-hidden animate-scaleUp">
          <div class="flex items-center justify-between pb-3 border-b border-[#D8C7B0] shrink-0">
            <div class="flex items-center gap-2">
              <span class="text-2xl filter drop-shadow-xs">{{ selectedPlayerModal.avatar || '👑' }}</span>
              <div>
                <h3 class="font-black text-base text-[#2A1E14] font-serif-title">{{ selectedPlayerModal.name }}</h3>
                <span class="text-[10px] text-[#6B5744] font-mono">UID: {{ (selectedPlayerModal.id || 'P-1008').slice(-6) }}</span>
              </div>
            </div>
            <button
              type="button"
              @click="selectedPlayerModal = null"
              class="w-7 h-7 rounded-xl bg-[#EFE5D3] hover:bg-[#E5D7C2] text-[#5C4533] flex items-center justify-center cursor-pointer text-xs shrink-0 font-bold active:scale-95"
            >
              ✕
            </button>
          </div>

          <div class="flex-1 overflow-y-auto my-3 space-y-3 pr-1 min-h-0">
            <!-- Player Details -->
            <div class="p-3 rounded-2xl bg-[#EFE5D3]/60 border border-[#D8C7B0] space-y-1.5 text-xs font-serif">
              <div class="flex justify-between">
                <span class="text-[#6B5744]">🪙 钱庄筹码:</span>
                <span class="font-mono font-bold text-[#2A1E14]">{{ typeof selectedPlayerModal.coins === 'number' ? `${selectedPlayerModal.coins.toLocaleString()} 分` : '暂未公开' }}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-[#6B5744]">🎴 所在分场:</span>
                <span class="font-bold text-amber-900">{{ getPlayerSceneTag(selectedPlayerModal.gameType, selectedPlayerModal.sceneMode) }}</span>
              </div>
              <div class="flex justify-between">
                <span class="text-[#6B5744]">🏆 牌坛信誉:</span>
                <span class="font-mono font-bold text-emerald-800">100% 优良牌友</span>
              </div>
            </div>

            <!-- Action Buttons Grid -->
            <div class="grid grid-cols-2 gap-2 text-xs font-serif font-black">
              <button
                type="button"
                @click="sendPlayerDirectAction('tea', selectedPlayerModal)"
                class="py-2.5 px-3 rounded-xl bg-[#EFE5D3] hover:bg-amber-100 text-[#3C2C1E] border border-[#D8C7B0] flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all shadow-2xs"
              >
                <span>🍵</span>
                <span>向 TA 敬茶</span>
              </button>
              <button
                type="button"
                @click="sendPlayerDirectAction('salute', selectedPlayerModal)"
                class="py-2.5 px-3 rounded-xl bg-[#EFE5D3] hover:bg-amber-100 text-[#3C2C1E] border border-[#D8C7B0] flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all shadow-2xs"
              >
                <span>👏</span>
                <span>向 TA 抱拳</span>
              </button>
              <button
                v-if="selectedPlayerModal.sceneMode && selectedPlayerModal.sceneMode !== activeSceneMode"
                type="button"
                @click="followPlayerScene(selectedPlayerModal)"
                class="py-2.5 px-3 rounded-xl bg-gradient-to-r from-[#5C4533] to-[#433022] text-[#FAF4E8] flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all shadow-2xs col-span-2"
              >
                <span>👥</span>
                <span>跟着入座</span>
              </button>
              <button
                v-else
                type="button"
                @click="sendPlayerDirectAction('cheer', selectedPlayerModal)"
                class="py-2.5 px-3 rounded-xl bg-[#EFE5D3] hover:bg-amber-100 text-[#3C2C1E] border border-[#D8C7B0] flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all shadow-2xs col-span-2"
              >
                <span>🪭</span>
                <span>摇扇喝彩</span>
              </button>
            </div>
          </div>

          <div class="pt-2 border-t border-[#D8C7B0] shrink-0 text-right">
            <button
              type="button"
              @click="selectedPlayerModal = null"
              class="px-4 py-1.5 rounded-xl bg-[#EFE5D3] hover:bg-[#E5D7C2] text-[#3C2C1E] text-xs font-black border border-[#D8C7B0] cursor-pointer active:scale-95 transition-all"
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- ======================================================== -->
    <!-- CHAT SETTINGS MODAL                                      -->
    <!-- ======================================================== -->
    <Transition name="fade">
      <div
        v-if="showSettingsModal"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-4 overflow-hidden"
        @click.self="showSettingsModal = false"
      >
        <div class="w-full max-w-sm max-h-[85vh] rounded-3xl bg-[#FAF4E8] border-2 border-[#C2AC92] p-4 sm:p-5 shadow-2xl flex flex-col min-h-0 overflow-hidden space-y-3 animate-scaleUp">
          <div class="flex items-center justify-between pb-2.5 border-b border-[#D8C7B0] shrink-0">
            <div class="flex items-center gap-2">
              <span class="text-lg">⚙️</span>
              <h3 class="font-black text-base text-[#2A1E14] font-serif-title">牌友聊天室设置</h3>
            </div>
            <button
              type="button"
              @click="showSettingsModal = false"
              class="w-7 h-7 rounded-xl bg-[#EFE5D3] hover:bg-[#E5D7C2] text-[#5C4533] flex items-center justify-center cursor-pointer text-xs font-bold active:scale-95"
            >
              ✕
            </button>
          </div>

          <div class="flex-1 overflow-y-auto space-y-3 text-xs font-serif pr-1 min-h-0">
            <!-- 自动播放收到的语音广播 -->
            <label class="flex items-center justify-between p-3 rounded-2xl bg-[#EFE5D3]/60 border border-[#D8C7B0] cursor-pointer">
              <div>
                <div class="font-black text-[#2A1E14]">🔊 自动收听新语音广播</div>
                <div class="text-[10px] text-[#6B5744]">当其他牌友发送语音时自动开麦播放</div>
              </div>
              <input
                v-model="autoPlayVoice"
                type="checkbox"
                class="w-4 h-4 accent-amber-600 rounded cursor-pointer"
              />
            </label>

            <!-- 消息提示音开关 -->
            <label class="flex items-center justify-between p-3 rounded-2xl bg-[#EFE5D3]/60 border border-[#D8C7B0] cursor-pointer">
              <div>
                <div class="font-black text-[#2A1E14]">🔔 消息互动提示音</div>
                <div class="text-[10px] text-[#6B5744]">发送与接收台词、敬茶等动作时播放音效</div>
              </div>
              <input
                v-model="soundPromptEnabled"
                type="checkbox"
                class="w-4 h-4 accent-amber-600 rounded cursor-pointer"
              />
            </label>

            <!-- 清空聊天记录 -->
            <button
              type="button"
              @click="clearChatMessages"
              class="w-full py-2.5 px-3 rounded-xl bg-red-950/10 hover:bg-red-950/20 text-red-900 border border-red-300 font-black flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 transition-all"
            >
              <span>🧹</span>
              <span>清空本地聊天记录</span>
            </button>
          </div>

          <div class="pt-2 border-t border-[#D8C7B0] shrink-0 text-right">
            <button
              type="button"
              @click="showSettingsModal = false"
              class="px-4 py-1.5 rounded-xl bg-[#EFE5D3] hover:bg-[#E5D7C2] text-[#3C2C1E] text-xs font-black border border-[#D8C7B0] cursor-pointer active:scale-95 transition-all"
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </Transition>

  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';
import { UserProfile } from '../utils/storage';
import { soundFX } from '../utils/sound';
import { uploadVoiceBlob, resolveVoicePlayUrl } from '../utils/voiceUpload';
import { getSceneRequiredCoins } from '../games/common/sceneCoins';

export interface ScenePlayer {
  id: string;
  name: string;
  avatar: string;
  rating: number;
  coins: number;
  seat: number;
  isSimulated?: boolean;
}

export interface ChatMessageItem {
  id: string;
  sender: string;
  senderId?: string;
  avatar: string;
  text: string;
  timestamp: string;
  isSelf: boolean;
  channel?: 'hall' | 'scene' | 'notice';
  voice?: boolean;
  audio?: string;
  audioUrl?: string;
  duration?: number;
  phraseText?: string;
  roleId?: string;
  roleName?: string;
  roleIcon?: string;
  pitch?: number;
  rate?: number;
  isFemale?: boolean;
  action?: 'tea' | 'salute' | 'cheer' | 'challenge' | 'gift' | null;
  targetPlayerName?: string;
  gameType?: string;
  sceneMode?: string;
  sceneName?: string;
  challengeId?: string;
  challengeStatus?: 'open' | 'accepted' | 'overwritten' | 'transferred' | 'removed';
  acceptedBy?: { id: string; name: string };
  type?: 'message' | 'notice';
}

export interface VoiceRolePhrase {
  id: string;
  roleName: string;
  roleIcon: string;
  pitch: number;
  rate: number;
  isFemale: boolean;
}

const props = defineProps<{
  currentUser: UserProfile;
  ws: WebSocket | null;
  wsConnected: boolean;
  browsingGameType?: 'yansan' | 'shisanshui' | 'mahjong' | '' | string | null;
  activeGameType?: 'yansan' | 'shisanshui' | 'mahjong' | '' | string | null;
  activeSceneMode?: string | null;
  activeSceneName?: string | null;
  sceneCounts: Record<string, number>;
  onlinePlayers: any[];
  waitingPlayers?: ScenePlayer[];
  waitingRoomId?: string;
  sceneWaitingStats?: Record<string, any>;
  isFullscreen?: boolean;
}>();

const emit = defineEmits<{
  (e: 'leave'): void;
  (e: 'select-scene', gameType: string, sceneMode: string): void;
  (e: 'start-game', players: ScenePlayer[], roomId?: string, deal?: any): void;
  (e: 'toggle-fullscreen'): void;
}>();

// UI States
const messageContainerRef = ref<HTMLDivElement | null>(null);
const isStarting = ref(false);
const countdownSeconds = ref(3);
let countdownTimer: any = null;
const matchedSceneTitle = ref('');

// Channels
const currentChannel = ref<'hall' | 'scene' | 'notice'>('hall');
const unreadCountHall = ref(0);
const unreadCountScene = ref(0);
const showScrollToBottom = ref(false);

// Active Bottom Panel Popover: 'challenge' | 'phrases' | null
const activeBottomPanel = ref<'challenge' | 'phrases' | null>(null);

// Modals
const showSettingsModal = ref(false);
const selectedPlayerModal = ref<any | null>(null);

// Settings
const autoPlayVoice = ref(true);
const soundPromptEnabled = ref(true);

// Replay status tracking
const activePlayingPhraseId = ref<string | null>(null);

// Current room deal cache
const currentRoomId = ref('');
const currentRoomDeal = ref<any>(null);
const currentPlayers = ref<ScenePlayer[]>([]);

// Chat stream state (empty start, dynamically filled by Telegram BOT broadcasts or chat)
const chatMessages = ref<ChatMessageItem[]>([]);

const latestBotBroadcastText = computed(() => {
  const botMsgs = chatMessages.value.filter(m => m.type === 'notice' || m.sender.includes('BOT') || m.channel === 'notice');
  if (botMsgs.length > 0) {
    return botMsgs[botMsgs.length - 1].text;
  }
  return '';
});

function deleteBroadcastMessage(msgId: string) {
  chatMessages.value = chatMessages.value.filter(m => m.id !== msgId);
  if (soundPromptEnabled.value) soundFX.playTap();
}

function deleteLatestBotBroadcast() {
  const botMsgs = chatMessages.value.filter(m => m.type === 'notice' || m.sender.includes('BOT') || m.channel === 'notice');
  if (botMsgs.length > 0) {
    const last = botMsgs[botMsgs.length - 1];
    deleteBroadcastMessage(last.id);
  }
}

// Voice recording & broadcast state
const isRecordingVoice = ref(false);
const recordingSeconds = ref(0);
const activePlayingVoice = ref<{ sender: string; duration: number } | null>(null);
const activePlayingAudioMessageId = ref<string | null>(null);
const micErrorTip = ref('');
let voiceRecorder: MediaRecorder | null = null;
let voiceStream: MediaStream | null = null;
let recordingAudioCtx: any = null;
let voiceChunks: Blob[] = [];
let recordingInterval: any = null;
let challengeFeedbackTimer: any = null;
let activePlayingAudio: HTMLAudioElement | null = null;
let sharedVoicePlayCtx: AudioContext | null = null;
let activeVoiceSourceNode: MediaElementAudioSourceNode | null = null;
let activeVoiceGainNode: GainNode | null = null;

function pushChatMessage(msg: ChatMessageItem) {
  chatMessages.value.push(msg);
  if (chatMessages.value.length > 200) {
    chatMessages.value.splice(0, chatMessages.value.length - 200);
  }
}

const effectiveGameType = computed<'yansan' | 'shisanshui' | 'mahjong'>(() => {
  const candidate = props.browsingGameType || props.activeGameType;
  if (candidate === 'shisanshui' || candidate === 'mahjong' || candidate === 'yansan') {
    return candidate;
  }
  return 'yansan';
});

const currentGameMeta = computed(() => {
  if (effectiveGameType.value === 'shisanshui') {
    return { icon: '💎', name: '水镜十三水', panelTitle: '十三水游戏实时人数' };
  }
  if (effectiveGameType.value === 'mahjong') {
    return { icon: '🀄', name: '国标麻将', panelTitle: '麻将游戏实时人数' };
  }
  return { icon: '🔥', name: '经典烟三', panelTitle: '烟三游戏实时人数' };
});

const hasJoinedScene = computed(() => {
  return Boolean(
    props.activeSceneMode &&
    props.activeSceneMode !== 'none' &&
    props.activeSceneMode !== 'lobby' &&
    props.activeSceneMode !== '' &&
    props.activeGameType &&
    props.activeGameType !== ''
  );
});

const activeGameIcon = computed(() => {
  if (!hasJoinedScene.value) return currentGameMeta.value.icon;
  if (props.activeGameType === 'mahjong') return '🀄';
  if (props.activeGameType === 'shisanshui') return '💎';
  return '🔥';
});

const activeSceneDisplayName = computed(() => {
  if (!hasJoinedScene.value) {
    return '未加入任何游戏';
  }
  if (props.activeGameType === 'mahjong') {
    if (props.activeSceneMode === 'hongzhong-6') return '红中场六个码';
    if (props.activeSceneMode === 'hongzhong-10') return '红中场十个码';
    if (props.activeSceneMode === 'standard-10') return '普通场十个码';
    return '普通场六个码';
  }
  if (props.activeGameType === 'shisanshui') {
    if (props.activeSceneMode === 'eight-realtime') return '十三水 · 八人实时场';
    if (props.activeSceneMode === 'eight-booking') return '十三水 · 八人预约场';
    if (props.activeSceneMode === 'four-booking') return '十三水 · 四人预约场';
    return '十三水 · 四人实时场';
  }
  if (props.activeGameType === 'yansan') {
    if (props.activeSceneMode === 'yansan-50-100') return '烟三 · 50-100分场';
    if (props.activeSceneMode === 'yansan-20-40') return '烟三 · 20-40分场';
    if (props.activeSceneMode === 'yansan-10-20') return '烟三 · 10-20分场';
    return '烟三 · 5-10分场';
  }
  return props.activeSceneName || '未加入任何游戏';
});

const currentSceneMax = computed(() => {
  return (props.activeGameType === 'shisanshui' && props.activeSceneMode?.includes('eight')) ? 8 : 4;
});

const activeTableCount = computed(() => {
  if (!hasJoinedScene.value) return 0;
  if (currentPlayers.value && currentPlayers.value.length > 0) {
    return Math.min(currentSceneMax.value, currentPlayers.value.length);
  }
  if (props.waitingPlayers && props.waitingPlayers.length > 0) {
    return Math.min(currentSceneMax.value, props.waitingPlayers.length);
  }
  if (props.activeSceneMode && props.sceneWaitingStats?.[props.activeSceneMode]) {
    const w = props.sceneWaitingStats[props.activeSceneMode].waitingCount;
    if (typeof w === 'number' && w > 0) {
      return Math.min(currentSceneMax.value, w);
    }
  }
  return 1;
});

const activeSceneCount = computed(() => {
  if (!hasJoinedScene.value || !props.activeSceneMode) return 0;
  const statTotal = props.sceneWaitingStats?.[props.activeSceneMode]?.totalInScene;
  if (typeof statTotal === 'number') {
    return Math.max(activeTableCount.value, statTotal);
  }
  return Math.max(activeTableCount.value, props.sceneCounts[props.activeSceneMode] || 0);
});

function formatSceneSeatDisplay(count: number, maxP: number = 4): string {
  const clamped = Math.min(maxP, Math.max(0, count));
  if (clamped <= 0) return `0 / ${maxP} 等候中`;
  if (clamped < maxP) return `${clamped} / ${maxP} 等候中`;
  return `${maxP} / ${maxP} 满桌竞技`;
}

// Filtered chat messages based on active channel
const filteredMessages = computed(() => {
  const activeList = chatMessages.value.filter(
    (m) => m.challengeStatus !== 'overwritten' && m.challengeStatus !== 'removed'
  );
  if (currentChannel.value === 'hall') {
    return activeList.filter(m => m.channel !== 'notice' && !m.sender.includes('BOT'));
  }
  if (currentChannel.value === 'scene') {
    return activeList.filter(m => {
      return m.channel === 'scene' || (Boolean(props.activeSceneMode) && m.sceneMode === props.activeSceneMode);
    });
  }
  return activeList.filter(m => m.type === 'notice' || m.channel === 'notice' || m.action === 'challenge' || m.sender.includes('BOT'));
});

interface SceneOverviewItem {
  gameType: string;
  gameName: string;
  mode: string;
  name: string;
  max: number;
  desc: string;
}

const ALL_SCENE_DEFINITIONS: SceneOverviewItem[] = [
  // 经典烟三 (四种分场)
  { gameType: 'yansan', gameName: '经典烟三', mode: 'yansan-5-10', name: '烟三 · 5-10分场', max: 4, desc: '准入300分 · 防关博弈' },
  { gameType: 'yansan', gameName: '经典烟三', mode: 'yansan-10-20', name: '烟三 · 10-20分场', max: 4, desc: '准入300分 · 进阶切磋' },
  { gameType: 'yansan', gameName: '经典烟三', mode: 'yansan-20-40', name: '烟三 · 20-40分场', max: 4, desc: '准入500分 · 至尊对决' },
  { gameType: 'yansan', gameName: '经典烟三', mode: 'yansan-50-100', name: '烟三 · 50-100分场', max: 4, desc: '准入1000分 · 云巅豪局' },

  // 水镜十三水 (四种分场)
  { gameType: 'shisanshui', gameName: '水镜十三水', mode: 'four-realtime', name: '十三水 · 四人实时场', max: 4, desc: '准入300分 · 经典实时' },
  { gameType: 'shisanshui', gameName: '水镜十三水', mode: 'eight-realtime', name: '十三水 · 八人实时场', max: 8, desc: '准入500分 · 八门混战' },
  { gameType: 'shisanshui', gameName: '水镜十三水', mode: 'four-booking', name: '十三水 · 四人预约场', max: 4, desc: '需管理员授权 · 扣300押金·06:00用押金结算·不限50分' },
  { gameType: 'shisanshui', gameName: '水镜十三水', mode: 'eight-booking', name: '十三水 · 八人预约场', max: 8, desc: '需管理员授权 · 双副牌·扣300押金·06:00用押金结算' },

  // 国标经典麻将 (四种分场)
  { gameType: 'mahjong', gameName: '国标麻将', mode: 'hongzhong-6', name: '红中场六个码', max: 4, desc: '准入300分 · 红中赖子' },
  { gameType: 'mahjong', gameName: '国标麻将', mode: 'hongzhong-10', name: '红中场十个码', max: 4, desc: '准入300分 · 十码翻倍' },
  { gameType: 'mahjong', gameName: '国标麻将', mode: 'standard-6', name: '普通场六个码', max: 4, desc: '准入300分 · 碰杠听胡' },
  { gameType: 'mahjong', gameName: '国标麻将', mode: 'standard-10', name: '普通场十个码', max: 4, desc: '准入300分 · 十码刺激' },
];

const allSceneListWithStats = computed(() => {
  const onlineList = props.onlinePlayers || [];
  const statsMap = props.sceneWaitingStats || {};
  const hasServerStatsMap = Object.keys(statsMap).length > 0;

  return ALL_SCENE_DEFINITIONS.map((s) => {
    const st = statsMap[s.mode];
    const isEightSSS = s.gameType === 'shisanshui' && s.mode.includes('eight');
    const isBooking = s.mode.includes('booking');
    const isSelfInScene = Boolean(hasJoinedScene.value && props.activeSceneMode === s.mode);
    let rawCount = st
      ? (typeof st.waitingCount === 'number' ? st.waitingCount : (typeof st.totalInScene === 'number' ? st.totalInScene : 0))
      : (hasServerStatsMap ? 0 : (props.sceneCounts[s.mode] || 0));
    if (isSelfInScene && currentPlayers.value.length > rawCount) {
      rawCount = currentPlayers.value.length;
    }

    let isInGame = Boolean(st?.isInGame);
    // 非预约场一旦某桌满员且开局，隐藏该已开局房间，新进玩家直接看到 0/max 并可开启新房间
    const shouldHideStartedFullRoom = !isBooking && !isSelfInScene && ((isInGame && !isEightSSS) || rawCount >= s.max);
    if (shouldHideStartedFullRoom) {
      rawCount = 0;
      isInGame = false;
    }

    const count = Math.min(s.max, Math.max(0, rawCount));
    const isJoinable = isBooking
      ? true
      : shouldHideStartedFullRoom
        ? true
        : st
          ? (st.isJoinable !== false && count < s.max && (!isInGame || isEightSSS))
          : count < s.max;

    let scenePlayers: any[] = [];
    if (!shouldHideStartedFullRoom) {
      if (st) {
        scenePlayers = Array.isArray(st.waitingPlayers) ? st.waitingPlayers : [];
      } else if (!hasServerStatsMap) {
        scenePlayers = onlineList.filter((p: any) => p.sceneMode === s.mode && p.isOnline !== false);
      }
    }

    if (isSelfInScene) {
      if (currentPlayers.value.length > 0) {
        scenePlayers = currentPlayers.value;
      } else if (props.waitingPlayers && props.waitingPlayers.length > 0) {
        scenePlayers = props.waitingPlayers;
      }
    }

    let statusText = '虚位以待';
    let statusBadgeClass = 'bg-emerald-500/10 text-emerald-800 border-emerald-300';
    if (count >= s.max) {
      statusText = '已满席';
      statusBadgeClass = 'bg-red-500/15 text-red-800 border-red-300';
    } else if (isInGame && !isEightSSS) {
      statusText = '对局中';
      statusBadgeClass = 'bg-amber-500/15 text-amber-900 border-amber-300';
    } else if (count > 0) {
      statusText = isInGame && isEightSSS ? '可补位' : `差 ${s.max - count} 人`;
      statusBadgeClass = 'bg-amber-500/15 text-amber-900 border-amber-300';
    }

    return {
      ...s,
      count,
      players: scenePlayers,
      statusText,
      statusBadgeClass,
      isInGame,
      isJoinable,
    };
  });
});

const displayedSceneList = computed(() => {
  return allSceneListWithStats.value.filter((s) => s.gameType === effectiveGameType.value);
});

const currentGameTotalPlayers = computed(() => {
  return displayedSceneList.value.reduce((acc, curr) => acc + curr.count, 0);
});

const lobbyPlayerCount = computed(() => {
  const onlineList = props.onlinePlayers || [];
  return onlineList.filter(
    (p: any) => !p.sceneMode || p.sceneMode === 'hall' || p.sceneMode === 'lobby' || p.sceneMode === 'none' || p.sceneMode === ''
  ).length;
});

function quickEnterScene(gameType: string, sceneMode: string) {
  if (soundPromptEnabled.value) soundFX.playTap();
  if (!gameType && !sceneMode) {
    // 明确点击顶部横幅退出座位按钮，清理本地缓存并触发离座离场
    currentPlayers.value = [];
    currentRoomId.value = '';
    currentRoomDeal.value = null;
    isStarting.value = false;
    emit('select-scene', '', '');
    return;
  }
  if (props.activeSceneMode === sceneMode) {
    // 已经在当前场景中，无需重复处理，也不触发退出（顶部横幅已有专门的退出座位按钮）
    return;
  }
  emit('select-scene', gameType, sceneMode);
}

function getActionIcon(action?: string | null): string {
  if (action === 'tea') return '🍵';
  if (action === 'salute') return '👏';
  if (action === 'cheer') return '🪭';
  if (action === 'challenge') return '⚔️';
  if (action === 'gift') return '🧧';
  return '🏮';
}

function getPlayerSceneTag(gt?: string, mode?: string): string {
  if (!mode) return '大堂观局品茗';
  if (gt === 'mahjong' || mode.includes('hongzhong') || mode.includes('standard') || mode.includes('mahjong-')) {
    if (mode.includes('hongzhong-6')) return '红中场六个码';
    if (mode.includes('hongzhong-10')) return '红中场十个码';
    if (mode.includes('mahjong-20-40')) return '国标麻将 · 20-40分场';
    if (mode.includes('mahjong-10-20')) return '国标麻将 · 10-20分场';
    if (mode.includes('standard-10')) return '普通场十个码';
    return '普通场六个码';
  }
  if (gt === 'shisanshui' || mode.includes('four') || mode.includes('eight') || mode.includes('shisanshui-')) {
    if (mode.includes('eight-booking')) return '十三水 · 八人预约场';
    if (mode.includes('eight')) return '十三水 · 八人实时场';
    if (mode.includes('four-booking')) return '十三水 · 四人预约场';
    if (mode.includes('shisanshui-20-40')) return '十三水 · 20-40分场';
    if (mode.includes('shisanshui-10-20')) return '十三水 · 10-20分场';
    return '十三水 · 四人实时场';
  }
  if (gt === 'yansan' || mode.includes('yansan')) {
    if (mode.includes('50-100')) return '烟三 · 50-100分场';
    if (mode.includes('20-40')) return '烟三 · 20-40分场';
    if (mode.includes('10-20')) return '烟三 · 10-20分场';
    return '烟三 · 5-10分场';
  }
  return '在线组局';
}

function getSceneBadgeClass(gt?: string, mode?: string): string {
  if (!mode) return 'bg-[#EFE5D3] text-[#6B5744] border-[#D8C7B0]';
  if (mode === props.activeSceneMode) {
    return 'bg-amber-500/20 text-amber-900 border-amber-500/50 font-bold';
  }
  return 'bg-[#FAF4E8] text-[#3C2C1E] border-[#D8C7B0]';
}

function handleChatScroll() {
  if (!messageContainerRef.value) return;
  const { scrollTop, scrollHeight, clientHeight } = messageContainerRef.value;
  showScrollToBottom.value = scrollHeight - (scrollTop + clientHeight) > 120;
}

function scrollToBottom(force = false) {
  nextTick(() => {
    if (messageContainerRef.value) {
      if (force || !showScrollToBottom.value) {
        messageContainerRef.value.scrollTop = messageContainerRef.value.scrollHeight;
        showScrollToBottom.value = false;
      }
    }
  });
}

function previewPhraseVoice(phraseText: string, roleObj?: VoiceRolePhrase) {
  if (soundPromptEnabled.value) soundFX.playTap();
  const pitch = roleObj?.pitch ?? 1.0;
  const rate = roleObj?.rate ?? 1.0;
  const isFemale = roleObj?.isFemale ?? false;
  soundFX.speakVoice(phraseText, pitch, rate, isFemale);
}

function replayPhraseVoice(m: ChatMessageItem) {
  activePlayingPhraseId.value = m.id;
  const text = m.phraseText || m.text.replace(/^[\[【][^\]】]+[\]】]\s*[“"']?/, '').replace(/[”"']\s*$/, '').trim();
  soundFX.speakVoice(text, m.pitch ?? 1.0, m.rate ?? 1.0, m.isFemale ?? false);
  setTimeout(() => {
    if (activePlayingPhraseId.value === m.id) {
      activePlayingPhraseId.value = null;
    }
  }, 3000);
}

function isPhraseMessage(text?: string): boolean {
  if (!text) return false;
  return (text.startsWith('[') && text.includes('音]') && text.includes('“')) ||
         text.includes('花儿都谢了') ||
         text.includes('牌打得太好') ||
         text.includes('风水轮流转') ||
         text.includes('专心打牌') ||
         text.includes('纵横牌坛') ||
         text.includes('血战到底');
}

function sendProvocativeSpokenPhrase(phraseText: string) {
  soundFX.speakVoice(phraseText);
  sendChatMessage(phraseText);
}

function sendSpokenPhraseWithVoiceRole(phraseText: string, roleObj: VoiceRolePhrase) {
  // 1. 本地立即触发真人快捷短语语音播报
  soundFX.speakVoice(phraseText, roleObj.pitch, roleObj.rate, roleObj.isFemale);
  if (soundPromptEnabled.value) soundFX.playTap();

  const displayTitle = `[${roleObj.roleIcon} ${roleObj.roleName}] “${phraseText}”`;
  const ts = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  const msgObj: ChatMessageItem = {
    id: `m-${Date.now()}-${Math.random()}`,
    sender: props.currentUser.name || '牌友',
    senderId: props.currentUser.id,
    avatar: props.currentUser.avatar || '👑',
    text: displayTitle,
    phraseText,
    roleId: roleObj.id,
    roleName: roleObj.roleName,
    roleIcon: roleObj.roleIcon,
    pitch: roleObj.pitch,
    rate: roleObj.rate,
    isFemale: roleObj.isFemale,
    voice: true,
    timestamp: ts,
    isSelf: true,
    channel: currentChannel.value === 'scene' ? 'scene' : 'hall',
    gameType: props.activeGameType,
    sceneMode: props.activeSceneMode,
  };
  pushChatMessage(msgObj);
  scrollToBottom(true);

  if (props.ws && props.ws.readyState === WebSocket.OPEN) {
    try {
      props.ws.send(JSON.stringify({
        type: 'scene_chat',
        gameType: props.activeGameType,
        sceneMode: props.activeSceneMode,
        channel: currentChannel.value === 'scene' ? 'scene' : 'hall',
        sender: props.currentUser.name,
        senderId: props.currentUser.id,
        avatar: props.currentUser.avatar || '👑',
        text: displayTitle,
        phraseText,
        voice: true,
        roleId: roleObj.id,
        roleName: roleObj.roleName,
        pitch: roleObj.pitch,
        rate: roleObj.rate,
        isFemale: roleObj.isFemale,
      }));
    } catch {}
  }
}

function sendChallengeOption(challengeText: string) {
  const cleanChallenge = challengeText.replace(/[⚔️🍵👏\s]/g, '');
  soundFX.speakVoice(cleanChallenge, 0.82, 1.02, false);
  sendActionMessage('challenge', challengeText, undefined, undefined);
}

function openPlayerModal(p: any) {
  selectedPlayerModal.value = p;
  if (soundPromptEnabled.value) soundFX.playTap();
}

function openPlayerModalByName(senderName: string, avatar?: string) {
  const found = (props.onlinePlayers || []).find(p => p.name === senderName);
  if (found) {
    openPlayerModal(found);
  } else {
    selectedPlayerModal.value = {
      id: `P-${senderName}`,
      name: senderName,
      avatar: avatar || '👑',
      gameType: props.activeGameType,
      sceneMode: props.activeSceneMode,
    };
  }
}

function followPlayerScene(p: any) {
  if (p.gameType && p.sceneMode) {
    if (soundPromptEnabled.value) soundFX.playTap();
    selectedPlayerModal.value = null;
    emit('select-scene', p.gameType, p.sceneMode);
  }
}

function triggerChallengePost() {
  if (!hasJoinedScene.value) {
    micErrorTip.value = '⚠️ 请先点击右侧任意分场的「加入」按钮入座，再下战帖邀战！';
    if (challengeFeedbackTimer) clearTimeout(challengeFeedbackTimer);
    challengeFeedbackTimer = setTimeout(() => { micErrorTip.value = ''; }, 4000);
    if (soundPromptEnabled.value) soundFX.playTap();
    return;
  }
  micErrorTip.value = '';
  if (soundPromptEnabled.value) soundFX.playVictory();

  const sceneName = activeSceneDisplayName.value;
  const challengeText = `⚔️ 在【${sceneName}】摆下战帖：“谁敢来与我一战到底！”`;

  sendActionMessage('challenge', challengeText, undefined, undefined);
}

function triggerActionToast(actionType: 'tea' | 'salute' | 'cheer' | 'challenge') {
  if (actionType === 'challenge') {
    triggerChallengePost();
    return;
  }
  let text = '';
  if (actionType === 'tea') {
    text = `🍵 向全场牌友敬上武夷大红袍，预祝满堂牌客旗开得胜！`;
    if (soundPromptEnabled.value) soundFX.playClink();
  } else if (actionType === 'salute') {
    text = `👏 拱手抱拳致意：“各位牌友幸会，今日手气正旺，过招请多指教！”`;
    if (soundPromptEnabled.value) soundFX.playTap();
  } else if (actionType === 'cheer') {
    text = `🪭 摇动金丝折扇，为全场牌友喝彩助威，手气连连！`;
    if (soundPromptEnabled.value) soundFX.playTap();
  }

  sendActionMessage(actionType, text, undefined, undefined);
}

function sendPlayerDirectAction(actionType: 'tea' | 'salute' | 'cheer' | 'challenge', targetPlayer: any) {
  if (actionType === 'challenge') {
    if (!hasJoinedScene.value) {
      micErrorTip.value = '⚠️ 请先点击右侧分场「加入」按钮入座，再向牌友发送战帖！';
      if (challengeFeedbackTimer) clearTimeout(challengeFeedbackTimer);
      challengeFeedbackTimer = setTimeout(() => { micErrorTip.value = ''; }, 4000);
      if (soundPromptEnabled.value) soundFX.playTap();
      return;
    }
    const sceneName = activeSceneDisplayName.value;
    const text = `⚔️ 向牌友 [${targetPlayer.name}] 发下【${sceneName}】战帖：可敢来与我一战到底？`;
    if (soundPromptEnabled.value) soundFX.playVictory();
    sendActionMessage('challenge', text, targetPlayer.name, targetPlayer.id);
    selectedPlayerModal.value = null;
    return;
  }

  let text = '';
  if (actionType === 'tea') {
    text = `🍵 特向牌友 [${targetPlayer.name}] 敬上一杯龙井：“阁下慢用，预祝旗开得胜！”`;
    if (soundPromptEnabled.value) soundFX.playClink();
  } else if (actionType === 'salute') {
    text = `👏 抱拳向牌友 [${targetPlayer.name}] 致意：“牌桌见真章，愿与阁下切磋一把！”`;
    if (soundPromptEnabled.value) soundFX.playTap();
  } else if (actionType === 'cheer') {
    text = `🪭 摇扇向牌友 [${targetPlayer.name}] 喝彩，祝阁下手气通天！`;
    if (soundPromptEnabled.value) soundFX.playTap();
  }

  sendActionMessage(actionType, text, targetPlayer.name, targetPlayer.id);
  selectedPlayerModal.value = null;
}

function acceptPlayerChallenge(m: ChatMessageItem) {
  if (!m.gameType || !m.sceneMode) return;
  const isBookingTarget = m.gameType === 'shisanshui' && (m.sceneMode === 'four-booking' || m.sceneMode === 'eight-booking');
  if (isBookingTarget) {
    emit('select-scene', m.gameType, m.sceneMode);
    return;
  }
  const reqCoins = Math.max(50, getSceneRequiredCoins(m.gameType, m.sceneMode));
  const curCoins = Number(props.currentUser?.coins ?? 0);
  if (curCoins < reqCoins) {
    emit('select-scene', m.gameType, m.sceneMode);
    return;
  }
  if (soundPromptEnabled.value) soundFX.playVictory();

  // 1. Emit select-scene to join that exact game section & scene
  emit('select-scene', m.gameType, m.sceneMode);

  // 本地立即标记该战帖已被我应战
  m.challengeStatus = 'accepted';
  m.acceptedBy = { id: props.currentUser.id, name: props.currentUser.name };

  // 2. Notify server about accepting challenge
  if (props.ws && props.ws.readyState === WebSocket.OPEN) {
    try {
      props.ws.send(JSON.stringify({
        type: 'scene_accept_challenge',
        challengeId: m.challengeId || m.id,
        challengerName: m.sender,
        challengerId: m.senderId,
        acceptorName: props.currentUser.name,
        acceptorId: props.currentUser.id,
        gameType: m.gameType,
        sceneMode: m.sceneMode,
        sceneName: m.sceneName || getPlayerSceneTag(m.gameType, m.sceneMode),
      }));
    } catch {}
  }

  micErrorTip.value = `⚔️ 已成功应战！即刻与 [${m.sender}] 汇合入座【${m.sceneName || getPlayerSceneTag(m.gameType, m.sceneMode)}】！`;
  if (challengeFeedbackTimer) clearTimeout(challengeFeedbackTimer);
  challengeFeedbackTimer = setTimeout(() => { micErrorTip.value = ''; }, 4000);
}

function sendActionMessage(action: 'tea' | 'salute' | 'cheer' | 'challenge' | 'gift', text: string, targetName?: string, targetId?: string) {
  const ts = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  const isChallenge = action === 'challenge';
  const targetChannel = isChallenge ? 'hall' : (currentChannel.value === 'scene' ? 'scene' : 'hall');
  const challengeId = isChallenge ? `ch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` : undefined;

  // 如果是发新战帖：旧战帖若无人应战，必须直接清理删除，绝不标记覆盖作废，彻底防止刷屏满屏
  if (isChallenge) {
    chatMessages.value = chatMessages.value.filter((oldMsg) => {
      if (
        oldMsg.action === 'challenge' &&
        (oldMsg.sender === props.currentUser.name || oldMsg.senderId === props.currentUser.id)
      ) {
        if (oldMsg.acceptedBy) {
          // 已有牌友应战的战帖：转移给应战者继承守擂
          oldMsg.sender = oldMsg.acceptedBy.name;
          oldMsg.senderId = oldMsg.acceptedBy.id;
          oldMsg.challengeStatus = 'transferred';
          oldMsg.text = `⚔️ 在【${oldMsg.sceneName || '经典分场'}】由 [${oldMsg.acceptedBy.name}] 继承守擂：“谁来与我一战到底！”`;
          oldMsg.isSelf = false;
          return true;
        }
        // 未被应战的旧战帖：直接彻底清理删除，不显示作废，避免刷屏满屏
        return false;
      }
      return true;
    });
  }

  const msgObj: ChatMessageItem = {
    id: `m-${Date.now()}-${Math.random()}`,
    sender: props.currentUser.name || '牌友',
    senderId: props.currentUser.id,
    avatar: props.currentUser.avatar || '👑',
    text,
    timestamp: ts,
    isSelf: true,
    channel: targetChannel,
    action,
    targetPlayerName: targetName,
    gameType: props.activeGameType,
    sceneMode: props.activeSceneMode,
    sceneName: activeSceneDisplayName.value,
    challengeId,
    challengeStatus: isChallenge ? 'open' : undefined,
  };
  pushChatMessage(msgObj);
  scrollToBottom(true);

  if (props.ws && props.ws.readyState === WebSocket.OPEN) {
    try {
      props.ws.send(JSON.stringify({
        type: 'scene_chat',
        challengeId,
        gameType: props.activeGameType,
        sceneMode: props.activeSceneMode,
        sceneName: activeSceneDisplayName.value,
        channel: targetChannel, // 战帖消息固定广播至 hall 大堂频道，全服在线玩家均可接收！
        sender: props.currentUser.name,
        senderId: props.currentUser.id,
        avatar: props.currentUser.avatar || '👑',
        text,
        action,
        targetPlayerId: targetId || null,
        targetPlayerName: targetName || null,
      }));
    } catch {}
  }
}

function sendChatMessage(text: string) {
  const ts = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  const msgObj: ChatMessageItem = {
    id: `m-${Date.now()}-${Math.random()}`,
    sender: props.currentUser.name || '牌友',
    senderId: props.currentUser.id,
    avatar: props.currentUser.avatar || '👑',
    text,
    timestamp: ts,
    isSelf: true,
    channel: currentChannel.value === 'scene' ? 'scene' : 'hall',
    gameType: props.activeGameType,
    sceneMode: props.activeSceneMode,
  };
  pushChatMessage(msgObj);
  if (soundPromptEnabled.value) soundFX.playTap();
  scrollToBottom(true);

  if (props.ws && props.ws.readyState === WebSocket.OPEN) {
    try {
      props.ws.send(JSON.stringify({
        type: 'scene_chat',
        gameType: props.activeGameType,
        sceneMode: props.activeSceneMode,
        channel: currentChannel.value === 'scene' ? 'scene' : 'hall',
        sender: props.currentUser.name,
        senderId: props.currentUser.id,
        avatar: props.currentUser.avatar || '👑',
        text,
      }));
    } catch {}
  }
}

function clearChatMessages() {
  chatMessages.value = [];
  showSettingsModal.value = false;
  if (soundPromptEnabled.value) soundFX.playTap();
}

function launchGameNow(dealOverride?: any) {
  if (!hasJoinedScene.value) return;
  const dealToUse = dealOverride || currentRoomDeal.value;
  if (!dealToUse && !props.activeSceneMode?.includes('booking')) {
    return;
  }
  if (dealToUse) {
    currentRoomDeal.value = dealToUse;
  }
  if (isStarting.value && !dealOverride) return;
  isStarting.value = true;
  soundFX.playVictory();
  emit('start-game', [...currentPlayers.value], currentRoomId.value, dealToUse);
}

// Voice recording implementation
async function acquireMicrophoneMediaStream(): Promise<MediaStream> {
  if (navigator?.mediaDevices?.getUserMedia) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      return await navigator.mediaDevices.getUserMedia({ audio: true });
    }
  }
  throw new Error('当前环境不支持录音功能');
}

async function startVoiceRecording() {
  if (isRecordingVoice.value) return;
  micErrorTip.value = '';
  try {
    const stream = await acquireMicrophoneMediaStream();
    voiceStream = stream;

    let recordStream: MediaStream = stream;
    try {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioContextClass) {
        const actx = new AudioContextClass();
        if (actx.state === 'suspended') await actx.resume().catch(() => {});
        recordingAudioCtx = actx;
        const sourceNode = actx.createMediaStreamSource(stream);
        const gainNode = actx.createGain();
        gainNode.gain.value = 3.5;
        const compressor = actx.createDynamicsCompressor();
        sourceNode.connect(gainNode);
        gainNode.connect(compressor);
        const destNode = actx.createMediaStreamDestination();
        compressor.connect(destNode);
        if (destNode.stream && destNode.stream.getAudioTracks().length > 0) {
          recordStream = destNode.stream;
        }
      }
    } catch {}

    let recorder: MediaRecorder;
    try {
      let mimeType = '';
      if (typeof MediaRecorder !== 'undefined') {
        const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac'];
        for (const c of candidates) {
          if (MediaRecorder.isTypeSupported(c)) { mimeType = c; break; }
        }
      }
      recorder = mimeType ? new MediaRecorder(recordStream, { mimeType }) : new MediaRecorder(recordStream);
    } catch {
      recorder = new MediaRecorder(recordStream);
    }

    voiceRecorder = recorder;
    voiceChunks = [];
    voiceRecorder.ondataavailable = (e: any) => {
      if (e.data && e.data.size > 0) voiceChunks.push(e.data);
    };

    voiceRecorder.start(250);
    isRecordingVoice.value = true;
    recordingSeconds.value = 0;
    soundFX.startVoiceChatRecording();
    if (soundPromptEnabled.value) soundFX.playTap();

    if (recordingInterval) clearInterval(recordingInterval);
    recordingInterval = window.setInterval(() => {
      recordingSeconds.value += 1;
      if (recordingSeconds.value >= 20) {
        stopAndSendVoiceRecording();
      }
    }, 1000);
  } catch (err: any) {
    isRecordingVoice.value = false;
    soundFX.stopVoiceChatRecording();
    micErrorTip.value = '麦克风权限未开启或设备不支持';
    if (soundPromptEnabled.value) soundFX.playTap();
  }
}

function stopAndSendVoiceRecording() {
  if (!isRecordingVoice.value || !voiceRecorder) return;
  if (recordingInterval) { clearInterval(recordingInterval); recordingInterval = null; }
  const duration = Math.max(1, recordingSeconds.value);
  isRecordingVoice.value = false;
  recordingSeconds.value = 0;
  soundFX.stopVoiceChatRecording();

  const activeRecorder = voiceRecorder;
  voiceRecorder = null;

  activeRecorder.onstop = () => {
    try {
      if (voiceStream) { voiceStream.getTracks().forEach((track: any) => track.stop()); voiceStream = null; }
      if (recordingAudioCtx) { try { recordingAudioCtx.close(); } catch {} recordingAudioCtx = null; }
      if (voiceChunks.length === 0) return;
      const audioBlob = new Blob(voiceChunks, { type: activeRecorder?.mimeType || 'audio/webm' });
      voiceChunks = [];
      void uploadVoiceBlob(audioBlob).then((uploaded) => {
        if (uploaded.audioUrl || uploaded.audio) {
          sendVoiceBroadcastMessage(uploaded, duration);
        }
      });
    } catch {}
  };
  try { activeRecorder.stop(); } catch {}
  if (soundPromptEnabled.value) soundFX.playTap();
}

function cancelVoiceRecording() {
  if (recordingInterval) { clearInterval(recordingInterval); recordingInterval = null; }
  isRecordingVoice.value = false;
  recordingSeconds.value = 0;
  soundFX.stopVoiceChatRecording();
  if (voiceRecorder) { try { voiceRecorder.onstop = null; voiceRecorder.stop(); } catch {} voiceRecorder = null; }
  if (voiceStream) { try { voiceStream.getTracks().forEach((track: any) => track.stop()); } catch {} voiceStream = null; }
  if (recordingAudioCtx) { try { recordingAudioCtx.close(); } catch {} recordingAudioCtx = null; }
  voiceChunks = [];
  if (soundPromptEnabled.value) soundFX.playTap();
}

function sendVoiceBroadcastMessage(voicePayload: { audioUrl?: string; audio?: string }, duration: number) {
  const ts = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  const localRef = voicePayload.audioUrl || voicePayload.audio;
  const msgItem: ChatMessageItem = {
    id: `m-${Date.now()}-${Math.random()}`,
    sender: props.currentUser.name || '牌友',
    senderId: props.currentUser.id,
    avatar: props.currentUser.avatar || '👑',
    text: `🎤 [大堂语音广播 ${duration}s]`,
    timestamp: ts,
    isSelf: true,
    voice: true,
    audio: localRef,
    audioUrl: voicePayload.audioUrl,
    duration,
    channel: currentChannel.value === 'scene' ? 'scene' : 'hall',
    gameType: props.activeGameType,
    sceneMode: props.activeSceneMode,
  };

  pushChatMessage(msgItem);
  if (soundPromptEnabled.value) soundFX.playTap();
  scrollToBottom(true);

  if (props.ws && props.ws.readyState === WebSocket.OPEN) {
    try {
      props.ws.send(JSON.stringify({
        type: 'scene_chat',
        gameType: props.activeGameType,
        sceneMode: props.activeSceneMode,
        channel: currentChannel.value === 'scene' ? 'scene' : 'hall',
        sender: props.currentUser.name || '牌友',
        senderId: props.currentUser.id,
        avatar: props.currentUser.avatar || '👑',
        text: `🎤 [大堂语音广播 ${duration}s]`,
        voice: true,
        audioUrl: voicePayload.audioUrl,
        audio: voicePayload.audio,
        duration,
      }));
    } catch {}
  }
}

function playVoiceMessage(m: ChatMessageItem) {
  const resolved = resolveVoicePlayUrl(m.audioUrl || m.audio);
  if (!resolved) return;
  if (activePlayingAudioMessageId.value === m.id) {
    if (activePlayingAudio) {
      activePlayingAudio.pause();
      activePlayingAudio = null;
    }
    activePlayingAudioMessageId.value = null;
    activePlayingVoice.value = null;
    return;
  }
  playVoiceBroadcast(resolved, m.sender, m.duration || 2, m.id);
}

function cleanupActiveVoiceAudioNodes() {
  if (activeVoiceSourceNode) {
    try { activeVoiceSourceNode.disconnect(); } catch {}
    activeVoiceSourceNode = null;
  }
  if (activeVoiceGainNode) {
    try { activeVoiceGainNode.disconnect(); } catch {}
    activeVoiceGainNode = null;
  }
}

function playVoiceBroadcast(audioUrl: string, sender: string, duration = 2, messageId?: string) {
  try {
    if (activePlayingAudio) { try { activePlayingAudio.pause(); } catch {} activePlayingAudio = null; }
    cleanupActiveVoiceAudioNodes();
    soundFX.startVoiceChatPlayback();
    const audio = new Audio();
    if (!audioUrl.startsWith('data:') && !audioUrl.startsWith('blob:')) {
      audio.crossOrigin = 'anonymous';
    }
    audio.src = audioUrl;
    audio.volume = 1.0;
    activePlayingAudio = audio;
    activePlayingVoice.value = { sender, duration: Math.max(1, duration) };
    if (messageId) activePlayingAudioMessageId.value = messageId;

    try {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioContextClass) {
        if (!sharedVoicePlayCtx || sharedVoicePlayCtx.state === 'closed') {
          sharedVoicePlayCtx = new AudioContextClass();
        }
        if (sharedVoicePlayCtx.state === 'suspended') {
          sharedVoicePlayCtx.resume().catch(() => {});
        }
        const source = sharedVoicePlayCtx.createMediaElementSource(audio);
        const gainNode = sharedVoicePlayCtx.createGain();
        gainNode.gain.value = 2.5;
        source.connect(gainNode);
        gainNode.connect(sharedVoicePlayCtx.destination);
        activeVoiceSourceNode = source;
        activeVoiceGainNode = gainNode;
      }
    } catch {}

    let hasEnded = false;
    const finishPlayback = () => {
      if (!hasEnded) {
        hasEnded = true;
        if (activePlayingAudio === audio) {
          activePlayingVoice.value = null;
          activePlayingAudio = null;
          activePlayingAudioMessageId.value = null;
        }
        cleanupActiveVoiceAudioNodes();
        soundFX.stopVoiceChatPlayback();
      }
    };

    audio.onended = finishPlayback;
    audio.onerror = finishPlayback;
    audio.play().catch(() => {
      finishPlayback();
    });
  } catch {
    activePlayingVoice.value = null;
    activePlayingAudio = null;
    activePlayingAudioMessageId.value = null;
    cleanupActiveVoiceAudioNodes();
    soundFX.stopVoiceChatPlayback();
  }
}

function handleWsMessage(event: MessageEvent) {
  try {
    const msg = JSON.parse(event.data);
    if (msg.type === 'scene_join_ack' || msg.type === 'scene_room_update' || msg.type === 'scene_room_full' || msg.type === 'scene_room_started' || msg.type === 'game_deal') {
      if (!hasJoinedScene.value) return;
      const matchesScene = Boolean(
        msg.gameType === props.activeGameType &&
        (!msg.sceneMode || msg.sceneMode === props.activeSceneMode)
      );
      const isMyRoom = Boolean(msg.roomId && currentRoomId.value && msg.roomId === currentRoomId.value);
      if (!matchesScene && !isMyRoom) return;

      const uid = props.currentUser?.id;
      const uname = props.currentUser?.name;
      const isMeInPlayers = Array.isArray(msg.players) && msg.players.some((p: any) =>
        p &&
        ((uid && (p.id === uid || p.originalId === uid || p.userId === uid)) ||
         (uname && (p.name === uname || (p as any).originalName === uname)))
      );
      const isMeTargeted = Boolean(msg.assignedPlayerId) || (typeof msg.assignedSeat === 'number' && msg.assignedSeat >= 0);
      if (!isMyRoom && !isMeInPlayers && !isMeTargeted) return;

      if (msg.roomId) currentRoomId.value = msg.roomId;
      if (msg.deal) currentRoomDeal.value = msg.deal;
      if (Array.isArray(msg.players)) {
        const targetMax = (props.activeGameType === 'shisanshui' && props.activeSceneMode?.includes('eight')) ? 8 : 4;
        currentPlayers.value = msg.players.slice(0, targetMax);
        const hasAuthoritativeDeal = Boolean(msg.deal || currentRoomDeal.value || props.activeSceneMode?.includes('booking'));
        if (
          hasAuthoritativeDeal &&
          (msg.type === 'scene_room_full' || msg.type === 'scene_room_started' || (msg.status && msg.status !== 'waiting' && currentPlayers.value.length >= targetMax))
        ) {
          launchGameNow(msg.deal);
        }
      }
    } else if (msg.type === 'challenge_status_update') {
      if (msg.status === 'removed' || msg.status === 'overwritten') {
        // 未被应战的旧战帖：直接从消息列表中清理删除，不显示作废，彻底防止刷屏
        chatMessages.value = chatMessages.value.filter((m) => {
          if (msg.challengeId && (m.challengeId === msg.challengeId || m.id === msg.challengeId)) {
            return false;
          }
          if (
            m.action === 'challenge' &&
            (m.sender === msg.senderName || m.senderId === msg.senderId) &&
            (!msg.sceneMode || m.sceneMode === msg.sceneMode) &&
            !m.acceptedBy
          ) {
            return false;
          }
          return true;
        });
      } else {
        const match = chatMessages.value.find(
          (m) =>
            (msg.challengeId && (m.challengeId === msg.challengeId || m.id === msg.challengeId)) ||
            (m.action === 'challenge' &&
              (m.sender === msg.senderName || m.senderId === msg.senderId) &&
              m.sceneMode === msg.sceneMode)
        );
        if (match) {
          if (msg.status === 'transferred') {
            match.challengeStatus = 'transferred';
            if (msg.newSenderName) match.sender = msg.newSenderName;
            if (msg.newSenderId) match.senderId = msg.newSenderId;
            match.text =
              msg.text ||
              `⚔️ 在【${msg.sceneName || match.sceneName}】由 [${msg.newSenderName}] 继承守擂：“谁来与我一战到底！”`;
            match.isSelf = msg.newSenderId
              ? msg.newSenderId === props.currentUser.id
              : msg.newSenderName === props.currentUser.name;
          } else if (msg.status === 'accepted') {
            match.challengeStatus = 'accepted';
            if (msg.acceptedBy) match.acceptedBy = msg.acceptedBy;
          }
        }
      }
    } else if (msg.type === 'scene_chat_broadcast') {
      const isMyOwnMessage = msg.senderId
        ? msg.senderId === props.currentUser.id
        : Boolean(msg.sender && msg.sender === props.currentUser.name);
      const voiceSrc = resolveVoicePlayUrl(msg.audioUrl || msg.audio);
      
      if (voiceSrc && !isMyOwnMessage && autoPlayVoice.value) {
        playVoiceBroadcast(voiceSrc, msg.sender, msg.duration || 1);
        if (soundPromptEnabled.value) soundFX.playTap();
      }

      if (!isMyOwnMessage) {
        const ts = msg.timestamp || new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
        const newMsg: ChatMessageItem = {
          id: `m-${Date.now()}-${Math.random()}`,
          sender: msg.sender || '牌友',
          senderId: msg.senderId || undefined,
          avatar: msg.avatar || '👑',
          text: msg.text || (voiceSrc ? '🎙️ [大堂语音]' : '...'),
          timestamp: ts,
          isSelf: false,
          channel: msg.channel || 'hall',
          voice: Boolean(voiceSrc),
          audio: (msg.audioUrl || msg.audio) || undefined,
          audioUrl: msg.audioUrl || undefined,
          duration: msg.duration || undefined,
          action: msg.action || null,
          targetPlayerName: msg.targetPlayerName || undefined,
          gameType: msg.gameType,
          sceneMode: msg.sceneMode,
          sceneName: msg.sceneName || undefined,
          challengeId: msg.challengeId || undefined,
          challengeStatus: msg.action === 'challenge' ? 'open' : undefined,
        };

        pushChatMessage(newMsg);

        // Sound effect on receiving message
        if (soundPromptEnabled.value && !voiceSrc) {
          if (msg.action === 'tea') soundFX.playClink();
          else if (msg.action === 'challenge') soundFX.playVictory();
          else soundFX.playTap();
        }

        // Handle unread counts when not on this channel
        if (newMsg.channel === 'scene' && currentChannel.value !== 'scene') {
          unreadCountScene.value += 1;
        } else if (newMsg.channel === 'hall' && currentChannel.value !== 'hall') {
          unreadCountHall.value += 1;
        }

        scrollToBottom();
      }
    } else if (msg.type === 'chat_broadcast') {
      // Administrative announcement / system broadcast (overwrite previous full-server broadcast)
      const isFullServerBroadcast =
        !msg.roomId ||
        msg.roomId === 'ALL' ||
        Boolean(msg.overwrite) ||
        Boolean(msg.message?.isSystemBroadcast);
      if (!isFullServerBroadcast) return;

      chatMessages.value = chatMessages.value.filter(
        (m) =>
          m.action === 'challenge' ||
          !(
            m.type === 'notice' ||
            m.channel === 'notice' ||
            m.sender.includes('BOT') ||
            m.sender === '茶楼通告' ||
            m.sender === '系统' ||
            m.sender.includes('管理员广播')
          )
      );
      const ts = msg.message?.timestamp || new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      pushChatMessage({
        id: msg.message?.id || `notice-${Date.now()}`,
        sender: msg.message?.sender || '茶楼通告',
        avatar: msg.message?.avatar || '📢',
        text: msg.message?.text || (typeof msg.message === 'string' ? msg.message : '系统通告'),
        timestamp: ts,
        isSelf: false,
        channel: 'notice',
        type: 'notice',
      });
      scrollToBottom();
    }
  } catch {}
}

watch(() => props.ws, (newWs, oldWs) => {
  if (oldWs) {
    try { oldWs.removeEventListener('message', handleWsMessage); } catch {}
  }
  if (newWs) {
    try {
      newWs.removeEventListener('message', handleWsMessage);
      newWs.addEventListener('message', handleWsMessage);
    } catch {}
  }
});

watch(
  () => props.waitingPlayers,
  (newPlayers) => {
    if (Array.isArray(newPlayers) && newPlayers.length > 0) {
      currentPlayers.value = [...newPlayers];
    } else if (!props.activeSceneMode) {
      currentPlayers.value = [];
    }
  },
  { immediate: true, deep: true }
);

watch(
  () => props.waitingRoomId,
  (newId, oldId) => {
    if (newId) {
      currentRoomId.value = newId;
    } else if (!props.activeSceneMode || oldId) {
      currentRoomId.value = '';
    }
  },
  { immediate: true }
);

watch(
  () => props.activeSceneMode,
  (newMode, oldMode) => {
    if (newMode !== oldMode) {
      isStarting.value = false;
      currentRoomDeal.value = null;
      if (!newMode) {
        currentPlayers.value = [];
        currentRoomId.value = '';
      }
    }
  }
);

onMounted(() => {
  if (props.ws) {
    props.ws.addEventListener('message', handleWsMessage);
  }
});

onBeforeUnmount(() => {
  if (countdownTimer) clearInterval(countdownTimer);
  if (recordingInterval) clearInterval(recordingInterval);
  if (challengeFeedbackTimer) {
    clearTimeout(challengeFeedbackTimer);
    challengeFeedbackTimer = null;
  }
  if (voiceRecorder) { try { voiceRecorder.onstop = null; voiceRecorder.stop(); } catch {} voiceRecorder = null; }
  if (voiceStream) { try { voiceStream.getTracks().forEach((track: any) => track.stop()); } catch {} voiceStream = null; }
  if (recordingAudioCtx) { try { recordingAudioCtx.close(); } catch {} recordingAudioCtx = null; }
  cleanupActiveVoiceAudioNodes();
  if (sharedVoicePlayCtx) { try { sharedVoicePlayCtx.close(); } catch {} sharedVoicePlayCtx = null; }
  if (activePlayingAudio) { try { activePlayingAudio.pause(); } catch {} activePlayingAudio = null; }
  activePlayingVoice.value = null;
  activePlayingAudioMessageId.value = null;
  soundFX.stopVoiceChatPlayback();
  if (props.ws) {
    try { props.ws.removeEventListener('message', handleWsMessage); } catch {}
  }
});
</script>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

@keyframes scaleUp {
  from {
    opacity: 0;
    transform: scale(0.95);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

.animate-scaleUp {
  animation: scaleUp 0.2s cubic-bezier(0.16, 1, 0.3, 1) forwards;
}

@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.animate-fadeIn {
  animation: fadeIn 0.15s ease-out forwards;
}

.no-scrollbar::-webkit-scrollbar {
  display: none;
}
.no-scrollbar {
  -ms-overflow-style: none;
  scrollbar-width: none;
}
</style>

import { ref, onMounted, onBeforeUnmount } from 'vue';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const deferredPrompt = ref<BeforeInstallPromptEvent | null>(null);
  const isInstalled = ref(false);
  const isIOS = ref(false);
  const isWeChat = ref(false);

  let standaloneMedia: MediaQueryList | null = null;

  const updateStandaloneState = () => {
    if (typeof window === 'undefined') return;
    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    isInstalled.value = Boolean(standalone);
  };

  const handleBeforeInstallPrompt = (e: Event) => {
    e.preventDefault();
    deferredPrompt.value = e as BeforeInstallPromptEvent;
  };

  const handleAppInstalled = () => {
    isInstalled.value = true;
    deferredPrompt.value = null;
  };

  onMounted(() => {
    if (typeof window === 'undefined') return;
    updateStandaloneState();

    const ua = window.navigator.userAgent.toLowerCase();
    const isIPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    isIOS.value = /iphone|ipad|ipod/.test(ua) || isIPadOS;
    isWeChat.value = /micromessenger/.test(ua);

    if (window.matchMedia) {
      standaloneMedia = window.matchMedia('(display-mode: standalone)');
      standaloneMedia.addEventListener?.('change', updateStandaloneState);
    }

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
  });

  onBeforeUnmount(() => {
    if (typeof window === 'undefined') return;
    standaloneMedia?.removeEventListener?.('change', updateStandaloneState);
    window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.removeEventListener('appinstalled', handleAppInstalled);
  });

  const install = async (): Promise<boolean> => {
    if (!deferredPrompt.value) return false;
    try {
      await deferredPrompt.value.prompt();
      const { outcome } = await deferredPrompt.value.userChoice;
      if (outcome === 'accepted') {
        isInstalled.value = true;
        deferredPrompt.value = null;
        return true;
      }
    } catch {}
    return false;
  };

  return {
    isInstallable: deferredPrompt,
    isInstalled,
    isIOS,
    isWeChat,
    install,
  };
}

export function useOnlineStatus() {
  const isOnline = ref(typeof navigator !== 'undefined' ? navigator.onLine : true);

  const handleOnline = () => {
    isOnline.value = true;
  };
  const handleOffline = () => {
    isOnline.value = false;
  };

  onMounted(() => {
    if (typeof window === 'undefined') return;
    isOnline.value = navigator.onLine;
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
  });

  onBeforeUnmount(() => {
    if (typeof window === 'undefined') return;
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
  });

  return isOnline;
}

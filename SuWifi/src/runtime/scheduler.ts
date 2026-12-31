export interface Clock {
  now(): number;
  every(ms: number, tick: () => void): () => void;
  after(ms: number, run: () => void): () => void;
}

export const systemClock: Clock = {
  now: () => performance.now(),
  every(ms, tick) {
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  },
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

export function startPolling(
  run: (job: 'status' | 'link' | 'passiveScan' | 'periodicScan', scheduled?: boolean) => Promise<void>,
  clock: Clock = systemClock,
  onTrayChange?: (hidden: boolean) => void,
) {
  let tick = 0;
  let inTray = false;
  const page = typeof document === 'undefined' ? undefined : document;
  const isPreviewTrayLocked = () =>
    Boolean((page?.defaultView as {__SUWIFI_PREVIEW_IN_TRAY__?: boolean} | null)?.__SUWIFI_PREVIEW_IN_TRAY__);
  const resume = () => {
    if (isPreviewTrayLocked() || (page && page.visibilityState !== 'visible')) return;
    inTray = false;
    onTrayChange?.(false);
    tick = 0;
    void run('status');
    void run('link');
  };
  const onFocus = () => {
    if (isPreviewTrayLocked() || (page && page.visibilityState !== 'visible')) return;
    if (inTray) {
      resume();
      return;
    }
    onTrayChange?.(false);
  };
  const onWlanUpdated = () => {
    if (inTray || isPreviewTrayLocked() || page?.visibilityState === 'hidden') return;
    void run('passiveScan', true);
  };
  const onPeriodicScan = () => {
    if (inTray || isPreviewTrayLocked() || page?.visibilityState === 'hidden') return;
    void run('periodicScan', true);
  };
  const onPreviewHidden = () => {
    if (!inTray) {
      inTray = true;
      onTrayChange?.(true);
    }
  };
  page?.addEventListener('visibilitychange', resume);
  page?.defaultView?.addEventListener('focus', onFocus);
  page?.defaultView?.addEventListener('suwifi://wlan-updated', onWlanUpdated);
  page?.defaultView?.addEventListener('suwifi://wlan-periodic-scan', onPeriodicScan);
  page?.defaultView?.addEventListener('suwifi://preview-tray-hidden', onPreviewHidden);
  page?.defaultView?.addEventListener('suwifi://preview-tray-restored', resume);
  const stop = clock.every(3000, () => {
    if (inTray || page?.visibilityState === 'hidden') return;
    void run('status', true);
    if (++tick % 4 === 0) void run('link', true);
  });
  return {
    hide() {
      inTray = true;
      onTrayChange?.(true);
    },
    restore: onFocus,
    stop() {
      stop();
      page?.removeEventListener('visibilitychange', resume);
      page?.defaultView?.removeEventListener('focus', onFocus);
      page?.defaultView?.removeEventListener('suwifi://wlan-updated', onWlanUpdated);
      page?.defaultView?.removeEventListener('suwifi://wlan-periodic-scan', onPeriodicScan);
      page?.defaultView?.removeEventListener('suwifi://preview-tray-hidden', onPreviewHidden);
      page?.defaultView?.removeEventListener('suwifi://preview-tray-restored', resume);
    },
  };
}

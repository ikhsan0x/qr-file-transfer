/** Keeps the screen on while a transfer is running. Returns a function that ends it. */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | undefined;
  let active = true;
  const request = async () => {
    if (!active || document.visibilityState !== 'visible') return;
    try {
      lock = await navigator.wakeLock?.request('screen');
      if (!active) await lock?.release();
    } catch {
      // Low battery mode can refuse this. The transfer works without it.
    }
  };
  // The browser drops the lock whenever the page is hidden.
  document.addEventListener('visibilitychange', request);
  void request();
  return () => {
    active = false;
    document.removeEventListener('visibilitychange', request);
    void lock?.release();
  };
}

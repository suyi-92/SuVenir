export interface Clock {
  now(): number;
  every(ms: number, tick: () => void): () => void;
}

export const systemClock: Clock = {
  now: () => performance.now(),
  every(ms, tick) {
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  },
};

export function startPolling(
  run: (job: 'status' | 'link') => Promise<void>,
  clock: Clock = systemClock,
) {
  let tick = 0;
  return clock.every(3000, () => {
    void run('status');
    if (++tick % 4 === 0) void run('link');
  });
}

import type { RuntimeEvent } from './types.ts';

export interface ReplayEventSequencerOptions {
  afterSeq?: number;
  threadId?: string;
  onEvent: (event: RuntimeEvent) => void;
}

export interface ReplayEventSequencer {
  pushLive: (event: RuntimeEvent) => void;
  completeReplay: (missed: readonly RuntimeEvent[]) => void;
  failReplay: () => void;
  dispose: () => void;
}

/**
 * Buffers live push events arriving while an `afterSeq` catch-up RPC is still
 * in flight so out-of-order higher-seq live events never advance `highestSeen`
 * ahead of earlier replay frames (`streaming = false`, `TurnUpdated`, etc.).
 */
export function createReplayEventSequencer(
  options: ReplayEventSequencerOptions,
): ReplayEventSequencer {
  let highestSeen = options.afterSeq ?? 0;
  let ready = typeof options.afterSeq !== 'number';
  let disposed = false;
  const buffered: RuntimeEvent[] = [];

  function matchesThread(ev: RuntimeEvent): boolean {
    return !options.threadId || ev.threadId === options.threadId;
  }

  function deliverStrictAscending(ev: RuntimeEvent) {
    if (disposed || !matchesThread(ev)) return;
    if (ev.seq <= highestSeen) return;
    highestSeen = ev.seq;
    options.onEvent(ev);
  }

  return {
    pushLive(ev: RuntimeEvent) {
      if (disposed || !matchesThread(ev)) return;
      if (!ready) {
        buffered.push(ev);
        return;
      }
      deliverStrictAscending(ev);
    },

    completeReplay(missed: readonly RuntimeEvent[]) {
      if (disposed || ready) return;
      const merged = [...missed, ...buffered];
      buffered.length = 0;
      merged.sort((a, b) => a.seq - b.seq);
      ready = true;
      for (const ev of merged) {
        deliverStrictAscending(ev);
      }
    },

    failReplay() {
      if (disposed || ready) return;
      const pending = [...buffered];
      buffered.length = 0;
      pending.sort((a, b) => a.seq - b.seq);
      ready = true;
      for (const ev of pending) {
        deliverStrictAscending(ev);
      }
    },

    dispose() {
      disposed = true;
      buffered.length = 0;
    },
  };
}

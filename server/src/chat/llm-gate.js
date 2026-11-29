// One model, so chat goes first: background work waits here until no chat is running.

export function createLlmGate() {
  let running = 0;
  let waiters = [];
  const stats = { waits: 0, waited_ms: 0 };

  function release() {
    const w = waiters;
    waiters = [];
    for (const resolve of w) resolve();
  }

  return {
    /** Run a chat turn in the foreground; background batches wait until no chat is running. */
    async foreground(fn) {
      running++;
      try {
        return await fn();
      } finally {
        running--;
        if (running === 0) release();
      }
    },
    /** Background work: resolves at once when no chat is running, else when the last one ends. */
    async whenIdle() {
      if (running === 0) return;
      const started = Date.now();
      stats.waits++;
      await new Promise((resolve) => waiters.push(resolve));
      stats.waited_ms += Date.now() - started;
    },
    status: () => ({ chats_running: running, background_waiting: waiters.length, ...stats }),
  };
}

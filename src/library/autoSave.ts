/**
 * Saves a while after the last change. Never two writes at once; a change during a write is written
 * after it; a failing write reports once until one succeeds again.
 */
export interface AutoSaveOptions {
  delay?: number;
  /** How soon to look again while a drag or a task holds the save back. */
  retry?: number;
  isDirty: () => boolean;
  canSave: () => boolean;
  /** Writes what is open now, and clears `isDirty` only if nothing changed meanwhile. */
  write: () => Promise<void>;
  onSaving: (saving: boolean) => void;
  onError: (error: unknown) => void;
}

export function createAutoSaver(options: AutoSaveOptions) {
  const { delay = 3000, retry = 500 } = options;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<boolean> | null = null;
  let reported = false;

  const cancel = () => clearTimeout(timer);
  const arm = (ms = delay) => {
    cancel();
    timer = setTimeout(fire, ms);
  };
  const fire = () => {
    // A running write arms the next one itself.
    if (running || !options.isDirty()) return;
    if (!options.canSave()) return arm(retry);
    void run().then((ok) => {
      if (ok && options.isDirty()) arm();
    });
  };
  const run = () => {
    options.onSaving(true);
    running = (async () => {
      try {
        await options.write();
        reported = false;
        return true;
      } catch (error) {
        if (!reported) options.onError(error);
        reported = true;
        return false;
      } finally {
        running = null;
        options.onSaving(false);
      }
    })();
    return running;
  };

  return {
    /** Something changed: count the quiet time from now. */
    change: () => arm(),
    cancel,
    /**
     * Writes now (before closing, switching projects, or on 「저장」). False when it failed.
     * `force` writes even without unsaved changes.
     */
    async flush(force = false): Promise<boolean> {
      cancel();
      while (running) await running;
      if (!force && !options.isDirty()) return true;
      // Changes made during a write get one more; endless editing is left to the timer.
      for (let i = 0; i < 3; i++) {
        if (!(await run())) return false;
        if (!options.isDirty()) return true;
      }
      arm();
      return false;
    },
  };
}

/**
 * An interval that keeps its pace while the window is covered or minimized: a page's own timers are slowed to about
 * one a second there, a worker's are not. Falls back to the page's timer where there are no workers.
 */
export function steadyInterval(tick: () => void, ms: number): () => void {
  try {
    if (typeof Worker === "undefined") throw new Error("no workers");
    const url = URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${ms})`], { type: "text/javascript" }));
    const worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = tick;
    return () => {
      worker.onmessage = null;
      worker.terminate();
    };
  } catch {
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  }
}

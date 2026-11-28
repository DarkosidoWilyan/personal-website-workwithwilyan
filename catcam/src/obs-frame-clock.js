const FRAME_MS = 1000 / 30;

// Keep the app's existing render loop. Only its clock changes while OBS is live and the page is hidden.
export function installOBSFrameClock() {
  const browserRequest = window.requestAnimationFrame.bind(window);
  const browserCancel = window.cancelAnimationFrame.bind(window);
  const pending = new Map();
  let nextId = 0;
  let browserFrame;
  let worker;
  let waitingForTick = false;
  let enabled = false;
  let lastFrame = 0;

  function deliver(now) {
    lastFrame = now;
    for (const id of [...pending.keys()]) {
      const callback = pending.get(id);
      pending.delete(id);
      try { callback?.(now); }
      catch (error) { reportError(error); }
    }
  }

  function schedule() {
    if (!pending.size) return;
    if (worker) {
      if (waitingForTick) return;
      waitingForTick = true;
      // One outstanding tick keeps the worker from queueing frames when drawing runs slowly.
      worker.postMessage(Math.max(0, FRAME_MS - (performance.now() - lastFrame)));
    } else if (browserFrame === undefined) {
      browserFrame = browserRequest((now) => {
        browserFrame = undefined;
        deliver(now);
      });
    }
  }

  function releaseWorker() {
    worker?.terminate();
    worker = undefined;
    waitingForTick = false;
  }

  function updateClock() {
    if (enabled && document.hidden) {
      if (!worker) {
        const script = 'self.onmessage = ({ data }) => setTimeout(() => self.postMessage(null), data);';
        const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
        try {
          const clock = new Worker(url);
          clock.onmessage = () => {
            if (worker !== clock) return;
            waitingForTick = false;
            deliver(performance.now());
          };
          clock.onerror = () => {
            if (worker !== clock) return;
            releaseWorker();
            schedule();
          };
          worker = clock;
          if (browserFrame !== undefined) {
            browserCancel(browserFrame);
            browserFrame = undefined;
          }
        } catch (error) {
          console.warn('Cat Cam could not start the OBS background clock:', error);
        } finally {
          URL.revokeObjectURL(url);
        }
      }
    } else {
      releaseWorker();
    }
    schedule();
  }

  window.requestAnimationFrame = (callback) => {
    if (typeof callback !== 'function') throw new TypeError('A frame callback is required');
    const id = ++nextId;
    pending.set(id, callback);
    schedule();
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    pending.delete(Number(id));
    if (!pending.size && browserFrame !== undefined) {
      browserCancel(browserFrame);
      browserFrame = undefined;
    }
  };

  document.addEventListener('visibilitychange', updateClock);
  return (publishing) => {
    enabled = publishing;
    updateClock();
  };
}

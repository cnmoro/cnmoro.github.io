// Main-thread side of a module worker. A failed call drops the worker, so the next one starts clean
// (a WebAssembly instance cannot be used again after a trap).
export function workerClient(url) {
  let worker = null;
  let nextId = 0;
  const pending = new Map();

  function stop(reason) {
    worker?.terminate();
    worker = null;
    for (const p of pending.values()) p.reject(new Error(reason));
    pending.clear();
  }

  function start() {
    worker = new Worker(url, { type: 'module' });
    worker.onmessage = ({ data }) => {
      const p = pending.get(data.id);
      if (!p) return;
      if (data.progress !== undefined) return p.onProgress?.(data.progress);
      pending.delete(data.id);
      if (data.error === undefined) return p.resolve(data.result);
      p.reject(new Error(data.error));
      stop('the engine was restarted');
    };
    worker.onerror = (e) => stop(e.message || 'the engine failed to start (is this browser up to date?)');
  }

  return {
    call(message, { transfer = [], onProgress } = {}) {
      if (!worker) start();
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject, onProgress });
        worker.postMessage({ ...message, id }, transfer);
      });
    },
    stop: () => stop('cancelled'),
  };
}

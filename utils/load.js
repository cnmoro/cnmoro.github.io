// Download with progress (the models are large the first time; the browser caches them afterwards).
export async function fetchBytes(url, approxBytes, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download ${url.pathname ?? url} (HTTP ${res.status})`);
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress?.(Math.min(got / approxBytes, 0.99));
  }
  const out = new Uint8Array(got);
  let at = 0;
  for (const c of chunks) out.set(c, at), (at += c.length);
  return out;
}

// Worker side: answer {id, ...} requests one at a time with handler(request, progress).
export function serve(handler) {
  let queue = Promise.resolve();
  self.onmessage = ({ data }) => {
    queue = queue.then(async () => {
      const { id } = data;
      try {
        const progress = (info) => self.postMessage({ id, progress: info });
        const [result, transfer] = await handler(data, progress);
        self.postMessage({ id, result }, transfer ?? []);
      } catch (error) {
        self.postMessage({ id, error: String(error?.message ?? error) });
      }
    });
  };
}

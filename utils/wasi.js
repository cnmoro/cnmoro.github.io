// The few WASI calls the Rust engines use, so a wasm32-wasip1 module runs in a Worker (or in Node).
export async function instantiate(bytes) {
  let mem;
  const view = () => new DataView(mem.buffer);
  const u8 = () => new Uint8Array(mem.buffer);
  const zeroPair = (a, b) => (view().setUint32(a, 0, true), view().setUint32(b, 0, true), 0);
  const calls = {
    clock_time_get(id, _precision, out) {
      const ms = id === 0 ? Date.now() : performance.now();
      view().setBigUint64(out, BigInt(Math.round(ms * 1e6)), true);
      return 0;
    },
    random_get(ptr, len) {
      for (let i = 0; i < len; i += 65536) crypto.getRandomValues(u8().subarray(ptr + i, ptr + Math.min(len, i + 65536)));
      return 0;
    },
    environ_sizes_get: zeroPair,
    args_sizes_get: zeroPair,
    environ_get: () => 0,
    args_get: () => 0,
    fd_write(fd, iovs, count, written) {
      let text = '', total = 0;
      for (let i = 0; i < count; i++) {
        const ptr = view().getUint32(iovs + 8 * i, true), len = view().getUint32(iovs + 8 * i + 4, true);
        text += new TextDecoder().decode(u8().slice(ptr, ptr + len));
        total += len;
      }
      if (text.trim()) console.warn(text.trimEnd());
      view().setUint32(written, total, true);
      return 0;
    },
    sched_yield: () => 0,
    proc_exit(code) { throw new Error('engine exited with code ' + code); },
  };
  const module = await WebAssembly.compile(bytes);
  const imports = {};
  for (const { module: ns, name } of WebAssembly.Module.imports(module)) {
    // anything else (files, ...) answers "bad file descriptor"
    (imports[ns] ??= {})[name] = calls[name] ?? (() => 8);
  }
  const instance = await WebAssembly.instantiate(module, imports);
  mem = instance.exports.memory;
  instance.exports._initialize?.();
  return instance.exports;
}

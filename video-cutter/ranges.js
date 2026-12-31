// Pure helpers for the cut list. All times are seconds from the start of the video.

export const MIN_RANGE = 0.05;

/** Sorted by start, with overlapping or touching ranges joined. */
export function mergeRanges(ranges) {
  const sorted = ranges.map(([a, b]) => [a, b]).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1e-3) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export function totalLength(ranges) {
  return ranges.reduce((sum, [a, b]) => sum + b - a, 0);
}

/** 01:02:03.45, leaving the hours out when there are none. */
export function formatTime(t, decimals = 2) {
  const scale = 10 ** decimals;
  let units = Math.max(0, Math.round(t * scale));
  const fraction = units % scale;
  units = Math.floor(units / scale);
  const s = units % 60;
  const m = Math.floor(units / 60) % 60;
  const h = Math.floor(units / 3600);
  const two = (n) => String(n).padStart(2, '0');
  return (h ? h + ':' : '') + two(m) + ':' + two(s) + (decimals ? '.' + String(fraction).padStart(decimals, '0') : '');
}

export function formatSize(bytes) {
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(2) + ' GB';
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + ' MB';
  return Math.max(1, Math.round(bytes / 1e3)) + ' KB';
}

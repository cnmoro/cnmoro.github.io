// faster-indra writes tables as HTML inside its markdown (to keep merged cells).
// Turn them into pipe tables. Those have no merged cells: the text goes in the
// first cell of a span and the others stay empty.
const ENTITIES = { amp: '&', lt: '<', gt: '>' };

const cellText = (html) => html
  .replace(/&(amp|lt|gt);/g, (_, name) => ENTITIES[name])
  .replace(/\s+/g, ' ')
  .trim()
  .replaceAll('|', '\\|');

function pipeTable(body) {
  const grid = [];
  [...body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].forEach(([, row], r) => {
    grid[r] ??= [];
    let c = 0;
    for (const [, attrs, text] of row.matchAll(/<t[hd]([^>]*)>([\s\S]*?)<\/t[hd]>/g)) {
      while (grid[r][c] !== undefined) c++; // taken by a rowspan from above
      const rows = Number(attrs.match(/rowspan="(\d+)"/)?.[1] ?? 1);
      const cols = Number(attrs.match(/colspan="(\d+)"/)?.[1] ?? 1);
      for (let y = 0; y < rows; y++) {
        grid[r + y] ??= [];
        for (let x = 0; x < cols; x++) grid[r + y][c + x] = x || y ? '' : cellText(text);
      }
      c += cols;
    }
  });
  const width = Math.max(0, ...grid.map((row) => row.length));
  if (!width) return '';
  const line = (cells) => `| ${cells.join(' | ')} |`;
  const [head, ...rest] = grid.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? ''));
  return [head, Array(width).fill('---'), ...rest].map(line).join('\n');
}

export const pipeTables = (markdown) =>
  markdown.replace(/<table>([\s\S]*?)<\/table>/g, (_, body) => pipeTable(body));

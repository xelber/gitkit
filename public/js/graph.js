// Commit graph: assigns each commit a lane and draws the lines for one row as SVG.

export const LANE_W = 14;
export const ROW_H = 26;
const COLORS = ['#4c8dff', '#e5534b', '#57ab5a', '#c69026', '#b083f0', '#39c5cf', '#ec775c', '#e275ad', '#8ddb8c', '#f69d50'];
export const laneColor = (i) => COLORS[i % COLORS.length];

/**
 * commits: [{ sha, parents }] in display order (children before parents).
 * Returns rows: [{ col, color, before: [{sha,color}|null], parents: [{lane,color}], width }]
 */
export function computeGraph(commits) {
  let lanes = []; // { sha, color } | null
  let nextColor = 0;
  const rows = [];
  let maxWidth = 1;
  const freeSlot = () => {
    const i = lanes.indexOf(null);
    return i === -1 ? lanes.length : i;
  };
  for (const c of commits) {
    const before = lanes.slice();
    let col = lanes.findIndex((l) => l && l.sha === c.sha);
    if (col === -1) {
      col = freeSlot();
      lanes[col] = { sha: c.sha, color: nextColor++ };
    }
    const color = lanes[col].color;
    // Other lanes that were also waiting for this commit end here.
    for (let j = 0; j < lanes.length; j++) {
      if (j !== col && lanes[j] && lanes[j].sha === c.sha) lanes[j] = null;
    }
    const parents = [];
    if (!c.parents || c.parents.length === 0) {
      lanes[col] = null;
    } else {
      lanes[col] = { sha: c.parents[0], color };
      parents.push({ lane: col, color });
      for (const p of c.parents.slice(1)) {
        let k = lanes.findIndex((l) => l && l.sha === p);
        if (k === -1) {
          k = freeSlot();
          lanes[k] = { sha: p, color: nextColor++ };
        }
        parents.push({ lane: k, color: lanes[k].color });
      }
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    const width = Math.max(before.length, lanes.length, col + 1);
    maxWidth = Math.max(maxWidth, width);
    rows.push({ sha: c.sha, col, color, before, parents, after: lanes.slice(), width });
  }
  return { rows, maxWidth };
}

const x = (lane) => lane * LANE_W + LANE_W / 2;

function curve(x1, y1, x2, y2) {
  if (x1 === x2) return `M${x1} ${y1}L${x2} ${y2}`;
  const my = (y1 + y2) / 2;
  return `M${x1} ${y1}C${x1} ${my} ${x2} ${my} ${x2} ${y2}`;
}

/** SVG markup for one row. Built only from numbers, so it is safe to use as innerHTML. */
export function rowSvg(row, width, { isWorkdir = false, isHead = false, isMerge = false } = {}) {
  const H = ROW_H;
  const mid = H / 2;
  const w = Math.max(width, 1) * LANE_W + 4;
  const paths = [];
  row.before.forEach((l, j) => {
    if (!l) return;
    const c = laneColor(l.color);
    if (l.sha === row.sha) paths.push([curve(x(j), 0, x(row.col), mid), c]);
    else {
      // Pass-through lane keeps its index in "after".
      paths.push([`M${x(j)} 0L${x(j)} ${H}`, c]);
    }
  });
  for (const p of row.parents) paths.push([curve(x(row.col), mid, x(p.lane), H), laneColor(p.color)]);
  const color = laneColor(row.color);
  let dot;
  if (isWorkdir) dot = `<circle cx="${x(row.col)}" cy="${mid}" r="4.5" fill="var(--bg)" stroke="${color}" stroke-width="2" stroke-dasharray="2 2"/>`;
  else if (isHead) dot = `<circle cx="${x(row.col)}" cy="${mid}" r="5" fill="var(--bg)" stroke="${color}" stroke-width="2.5"/>`;
  else if (isMerge) dot = `<circle cx="${x(row.col)}" cy="${mid}" r="3.5" fill="${color}"/>`;
  else dot = `<circle cx="${x(row.col)}" cy="${mid}" r="4.5" fill="${color}"/>`;
  return `<svg width="${w}" height="${H}" viewBox="0 0 ${w} ${H}" aria-hidden="true">${paths
    .map(([d, c]) => `<path d="${d}" stroke="${c}" stroke-width="2" fill="none"${isWorkdir && d.startsWith(`M${x(row.col)} ${mid}`) ? ' stroke-dasharray="3 3"' : ''}/>`)
    .join('')}${dot}</svg>`;
}

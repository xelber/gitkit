// Patch building for partial stage/unstage/discard. No DOM code, so tests can import it.

/**
 * Build a patch that contains only the selected lines of the given hunks.
 * reverse=false: patch will be applied forward (stage from the unstaged diff).
 * reverse=true: patch will be applied with -R (unstage from the staged diff, or discard from the unstaged diff).
 * hunks: [{ hunk, selected: Set<number> | null }]  (null = whole hunk)
 */
export function buildPatch(file, hunks, reverse) {
  let partial = false;
  const body = [];
  for (const { hunk, selected } of hunks) {
    if (selected) partial = true;
    // A "\ No newline at end of file" marker belongs to the line before it. If only some changed
    // lines are taken, that pairing breaks and git would join two lines. Refuse; take the whole hunk.
    if (selected && hunk.lines.some((l) => l.type === '\\')) {
      const changed = hunk.lines.map((l, i) => i).filter((i) => hunk.lines[i].type === '+' || hunk.lines[i].type === '-');
      if (changed.some((i) => !selected.has(i)) && changed.some((i) => selected.has(i))) {
        throw new Error('This hunk changes the last line of a file that has no newline at the end. Use the whole hunk instead of single lines.');
      }
    }
    const lines = [];
    let oldCount = 0;
    let newCount = 0;
    let lastKept = true;
    let changes = 0;
    hunk.lines.forEach((l, i) => {
      const sel = !selected || selected.has(i);
      if (l.type === '\\') {
        if (lastKept) lines.push(l.text);
        return;
      }
      if (l.type === ' ') {
        lines.push(' ' + l.text);
        oldCount++;
        newCount++;
        lastKept = true;
      } else if (l.type === '+') {
        if (sel) {
          lines.push('+' + l.text);
          newCount++;
          changes++;
          lastKept = true;
        } else if (reverse) {
          lines.push(' ' + l.text);
          oldCount++;
          newCount++;
          lastKept = true;
        } else lastKept = false;
      } else if (l.type === '-') {
        if (sel) {
          lines.push('-' + l.text);
          oldCount++;
          changes++;
          lastKept = true;
        } else if (!reverse) {
          lines.push(' ' + l.text);
          oldCount++;
          newCount++;
          lastKept = true;
        } else lastKept = false;
      }
    });
    if (!changes) continue;
    body.push(`@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@`);
    body.push(...lines);
  }
  if (!body.length) return null;
  let header = file.header.slice();
  if (partial && file.status === 'deleted') {
    // A partial deletion is a modification, not a delete.
    header = header.filter((l) => !l.startsWith('deleted file mode'))
      .map((l) => (l === '+++ /dev/null' ? `+++ b/${file.oldPath}` : l));
  }
  return header.join('\n') + '\n' + body.join('\n') + '\n';
}


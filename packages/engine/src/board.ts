// Board rules: where pieces fit, what matches, what falls.
// These are pure functions over a Cell[]; game.ts decides when to call them.

import { randInt } from './rng';
import { BOARD_HEIGHT as H, BOARD_WIDTH as W, type Cell, type Color, type Link, type Piece } from './types';

export const MATCH_LENGTH = 4;

export const idx = (x: number, y: number): number => y * W + x;
export const inBounds = (x: number, y: number): boolean => x >= 0 && x < W && y >= 0 && y < H;

export function emptyBoard(): Cell[] {
  return new Array<Cell>(W * H).fill(null);
}

export type PlacedHalf = { x: number; y: number; c: Color; l: Link };

/** The two cells a piece covers, each with the link pointing at its partner. */
export function pieceCells(p: Piece): [PlacedHalf, PlacedHalf] {
  const { x, y, a, b } = p;
  switch (p.rot) {
    case 0: return [{ x, y, c: a, l: 'R' }, { x: x + 1, y, c: b, l: 'L' }];
    case 1: return [{ x, y, c: a, l: 'U' }, { x, y: y - 1, c: b, l: 'D' }];
    case 2: return [{ x, y, c: b, l: 'R' }, { x: x + 1, y, c: a, l: 'L' }];
    case 3: return [{ x, y, c: b, l: 'U' }, { x, y: y - 1, c: a, l: 'D' }];
  }
}

/**
 * Can the piece sit here? A half may poke above the top line (y = -1), so a
 * piece on the top row can still be stood upright; everything else must be on
 * the board and empty.
 */
export function fits(board: Cell[], p: Piece): boolean {
  if (p.k) return inBounds(p.x, p.y) && board[idx(p.x, p.y)] === null; // a bomb or drill is one cell
  return pieceCells(p).every(h => h.y < 0 ? h.y >= -1 && h.x >= 0 && h.x < W : inBounds(h.x, h.y) && board[idx(h.x, h.y)] === null);
}

/**
 * All cells that sit in a horizontal or vertical run of MATCH_LENGTH+ of one color that holds at
 * least one piece half. Bugs alone never pop, however many line up (Mike, 2026-11-19): it lets
 * Endless bring bugs in beside other bugs. A half joining such a line pops the whole run.
 */
export function findMatches(board: Cell[]): number[] {
  if (board.some(cell => cell?.t === 'half' && cell.w)) return findMatchesWild(board);
  const hit = new Set<number>();
  const scan = (cells: number[]) => {
    let start = 0;
    for (let i = 1; i <= cells.length; i++) {
      const prev = board[cells[i - 1]!];
      const cur = i < cells.length ? board[cells[i]!] : null;
      if (cur && prev && cur.c === prev.c) continue;
      if (prev && i - start >= MATCH_LENGTH && cells.slice(start, i).some(j => board[j]!.t === 'half')) {
        for (let k = start; k < i; k++) hit.add(cells[k]!);
      }
      start = i;
    }
  };
  for (let y = 0; y < H; y++) scan(Array.from({ length: W }, (_, x) => idx(x, y)));
  for (let x = 0; x < W; x++) scan(Array.from({ length: H }, (_, y) => idx(x, y)));
  return [...hit].sort((p, q) => p - q);
}

/**
 * Versus: how many separate lines of four or more would pop right now (a row and a column through
 * the same cells count as two). Wildcards count as their drawn color here; power-ups are off in versus.
 */
export function matchLines(board: Cell[]): number {
  let lines = 0;
  const scan = (cells: number[]) => {
    let start = 0;
    for (let i = 1; i <= cells.length; i++) {
      const prev = board[cells[i - 1]!];
      const cur = i < cells.length ? board[cells[i]!] : null;
      if (cur && prev && cur.c === prev.c) continue;
      if (prev && i - start >= MATCH_LENGTH && cells.slice(start, i).some(j => board[j]!.t === 'half')) lines++;
      start = i;
    }
  };
  for (let y = 0; y < H; y++) scan(Array.from({ length: W }, (_, x) => idx(x, y)));
  for (let x = 0; x < W; x++) scan(Array.from({ length: H }, (_, y) => idx(x, y)));
  return lines;
}

/** Does this cell count as color c? A wildcard half counts as every color. */
const isColor = (cell: Cell, c: Color): boolean => !!cell && (cell.c === c || (cell.t === 'half' && !!cell.w));

/**
 * findMatches for a board holding wildcard halves (power-ups only; a board without one never comes
 * here, so vanilla play is untouched). A wildcard can belong to a different color's line in each
 * direction, so each color is checked on its own: a run is every cell that is that color or wild.
 */
function findMatchesWild(board: Cell[]): number[] {
  const hit = new Set<number>();
  const colors = new Set<Color>();
  for (const cell of board) if (cell && !(cell.t === 'half' && cell.w)) colors.add(cell.c);
  if (colors.size === 0) colors.add(0); // only wildcards on the board: a line of them still pops
  const scan = (cells: number[], c: Color) => {
    let start = 0;
    for (let i = 0; i <= cells.length; i++) {
      if (i < cells.length && isColor(board[cells[i]!]!, c)) continue;
      if (i - start >= MATCH_LENGTH && cells.slice(start, i).some(j => board[j]!.t === 'half')) {
        for (let k = start; k < i; k++) hit.add(cells[k]!);
      }
      start = i + 1;
    }
  };
  for (const c of colors) {
    for (let y = 0; y < H; y++) scan(Array.from({ length: W }, (_, x) => idx(x, y)), c);
    for (let x = 0; x < W; x++) scan(Array.from({ length: H }, (_, y) => idx(x, y)), c);
  }
  return [...hit].sort((p, q) => p - q);
}

const partnerOffset: Record<Exclude<Link, null>, [number, number]> = { L: [-1, 0], R: [1, 0], U: [0, -1], D: [0, 1] };

/** Remove cells; any half whose partner was removed becomes a lone half. Returns bugs removed. */
export function removeCells(board: Cell[], cells: number[]): number {
  let bugs = 0;
  for (const i of cells) {
    const cell = board[i];
    if (!cell) continue;
    if (cell.t === 'bug') bugs++;
    else if (cell.l) {
      const [dx, dy] = partnerOffset[cell.l];
      const partner = board[i + dx + dy * W];
      if (partner && partner.t === 'half') partner.l = null;
    }
    board[i] = null;
  }
  return bugs;
}

/**
 * Drop every unsupported piece half by one row. Returns true if anything moved.
 * Bugs never fall. A sideways pair falls only if both cells below are empty.
 * Scanning from the bottom up lets a whole loose stack fall together.
 */
export function settleStep(board: Cell[]): boolean {
  let moved = false;
  const empty = (x: number, y: number) => y < H && board[idx(x, y)] === null;
  const move = (x: number, y: number) => {
    board[idx(x, y + 1)] = board[idx(x, y)]!;
    board[idx(x, y)] = null;
  };
  for (let y = H - 2; y >= 0; y--) {
    for (let x = 0; x < W; x++) {
      const cell = board[idx(x, y)];
      if (!cell || cell.t !== 'half') continue;
      if (cell.l === null && empty(x, y + 1)) { move(x, y); moved = true; }
      else if (cell.l === 'R' && empty(x, y + 1) && empty(x + 1, y + 1)) { move(x, y); move(x + 1, y); moved = true; }
      else if (cell.l === 'U' && empty(x, y + 1)) { move(x, y); move(x, y - 1); moved = true; }
      // 'L' and 'D' halves move with their partner above.
    }
  }
  return moved;
}

/** Bugs on level 1, and the most a board ever gets. */
export const FIRST_BUGS = 4, MAX_BUGS = 103;
/**
 * One more bug each level (Jeanne and Mike, 2026-12-11): 4 on level 1, 5 on level 2, and so on,
 * up to MAX_BUGS at FULL_BOARD_LEVEL (100). 103 bugs fill 103 of the 104 cells of the 13-row bug
 * area, all there from the start and packed with no line of four (Mike's pick, like Jeanne's other
 * game); the top 3 rows stay clear. Endless holds at 103.
 */
export const FULL_BOARD_LEVEL = MAX_BUGS - FIRST_BUGS + 1;
/** The classic ramp: 4 more bugs every this many levels, so 84 bugs by level 60 (Mike, 2026-11-17). */
export const LEVELS_PER_4_BUGS = 3, CLASSIC_MAX_BUGS = 84;
export const CLASSIC_FULL_BOARD_LEVEL = ((CLASSIC_MAX_BUGS - FIRST_BUGS) / 4) * LEVELS_PER_4_BUGS;

/**
 * Endless rounds arrive around the pieces already on the board, so they stop at the classic 84:
 * 103 would leave no room and take over nearly every piece.
 */
export const ENDLESS_MAX_BUGS = CLASSIC_MAX_BUGS;

export function bugCount(level: number, classic = false): number {
  if (classic) return Math.min(CLASSIC_MAX_BUGS, FIRST_BUGS + 4 * Math.floor(level / LEVELS_PER_4_BUGS));
  return Math.min(MAX_BUGS, FIRST_BUGS + Math.max(0, level - 1));
}

/**
 * Endless fly-in (config.flyIn, Mike 2026-12-11; off in our release): each Endless round still gets
 * one bug more per level past ENDLESS_MAX_BUGS, up to MOST_BUGS_LEVEL. The round's first 84 arrive as
 * usual, and the extras fly in once EXTRA_AFTER_POPS are popped, so the board never holds more than
 * 84 Endless bugs at once: 1 extra at level 82, 19 at level 100, up to 39 at level 120.
 */
export const MOST_BUGS_LEVEL = 120, EXTRA_AFTER_POPS = 40;

/** Extra Endless bugs that fly in mid-round with config.flyIn (none with the classic ramp). */
export function extraBugs(level: number, classic = false): number {
  if (classic) return 0;
  return Math.max(0, FIRST_BUGS + Math.min(level, MOST_BUGS_LEVEL) - 1 - ENDLESS_MAX_BUGS);
}

/** The bug area opens to its full 13 rows from this level on; before it, at most 12 (Mike, 2026-11-17). */
export const TALL_ZONE_LEVEL = 61;

/**
 * How many rows from the bottom may hold bugs. The area grows a row whenever the
 * bugs get crowded, to keep some wiggle room, but stays at 12 rows or fewer until
 * TALL_ZONE_LEVEL and never goes past 13.
 */
export function bugZoneRows(level: number, classic = false, classicRamp = false): number {
  const n = bugCount(level, classicRamp);
  const roomy = n >= 80 ? 13 : n >= 72 ? 12 : n >= 64 ? 11 : 10;
  const normal = level >= TALL_ZONE_LEVEL ? 13 : Math.min(12, roomy);
  if (classic) return normal;
  // Early levels keep the bugs low (Jeanne's idea, Mike 2026-11-19): the bottom third
  // on level 1, rising a row about every 8 levels, but never packed more than two-thirds
  // full, so the area is back to its normal height by the mid-40s.
  const ramp = LOW_ZONE_ROWS + Math.floor(((Math.max(1, level) - 1) * (LOW_ZONE_END_ROWS - LOW_ZONE_ROWS)) / (LOW_ZONE_END_LEVEL - 1));
  const roomEnough = Math.ceil((n * 3) / (2 * W));
  return Math.min(normal, Math.max(ramp, roomEnough));
}

/** Rows of bugs on level 1 (about a third of the board, Mike 2026-11-19), and the ramp's end point. */
export const LOW_ZONE_ROWS = 5, LOW_ZONE_END_ROWS = 11, LOW_ZONE_END_LEVEL = 50;

/**
 * Scatter bugs for a level. Colors cycle so they stay balanced, and we avoid
 * placing three of one color in a line so the opening board is fair.
 */
export function placeBugs(board: Cell[], holder: { rng: number }, level: number, colors: number, classicZone = false, classicRamp = false): number {
  const count = bugCount(level, classicRamp);
  const top = H - bugZoneRows(level, classicZone, classicRamp);
  const sameRun = (x: number, y: number, c: Color, dx: number, dy: number) => {
    let n = 0;
    for (let s = 1; s <= 2; s++) {
      const nx = x + dx * s, ny = y + dy * s;
      const cell = inBounds(nx, ny) ? board[idx(nx, ny)] : null;
      if (!cell || cell.c !== c) break;
      n++;
    }
    return n;
  };
  const wouldLine = (x: number, y: number, c: Color) =>
    sameRun(x, y, c, -1, 0) + sameRun(x, y, c, 1, 0) >= 2 || sameRun(x, y, c, 0, -1) + sameRun(x, y, c, 0, 1) >= 2;

  let placed = 0;
  for (let i = 0; i < count; i++) {
    const want = i % colors;
    for (let attempt = 0; attempt < 200; attempt++) {
      const x = randInt(holder, W);
      const y = top + randInt(holder, H - top);
      if (board[idx(x, y)] !== null) continue;
      // Try the wanted color first, then the others; relax the rule late on.
      let chosen = -1;
      for (let k = 0; k < colors; k++) {
        const c = (want + k) % colors;
        // Late on, allow three in a line, but never four: a level never opens with a line of four bugs.
        if (!wouldLine(x, y, c) || (attempt > 150 && lineThrough(board, x, y, c) < MATCH_LENGTH)) { chosen = c; break; }
      }
      if (chosen < 0) continue;
      board[idx(x, y)] = { t: 'bug', c: chosen };
      placed++;
      break;
    }
  }
  // A packed board (up to 103 bugs in 104 cells) can run out of random tries: walk every empty
  // cell left in the area instead, still never opening a line of four (a line of three only if it must).
  for (let y = top; y < H && placed < count; y++) {
    for (let x = 0; x < W && placed < count; x++) {
      if (board[idx(x, y)] !== null) continue;
      const want = placed % colors;
      let chosen = -1;
      for (let pass = 0; pass < 2 && chosen < 0; pass++) {
        for (let k = 0; k < colors; k++) {
          const c = (want + k) % colors;
          if (pass === 0 ? !wouldLine(x, y, c) : lineThrough(board, x, y, c) < MATCH_LENGTH) { chosen = c; break; }
        }
      }
      if (chosen < 0) continue;
      board[idx(x, y)] = { t: 'bug', c: chosen };
      placed++;
    }
  }
  return placed;
}

/** How many cells of color c run from (x, y) in direction (dx, dy), not counting (x, y). */
function runFrom(board: Cell[], x: number, y: number, c: Color, dx: number, dy: number, max: number): number {
  let n = 0;
  for (let s = 1; s <= max; s++) {
    const nx = x + dx * s, ny = y + dy * s;
    const cell = inBounds(nx, ny) ? board[idx(nx, ny)] : null;
    if (!isColor(cell ?? null, c)) break;
    n++;
  }
  return n;
}

/** Longest line of color c that a new cell at (x, y) would sit in. */
function lineThrough(board: Cell[], x: number, y: number, c: Color): number {
  const h = 1 + runFrom(board, x, y, c, -1, 0, 3) + runFrom(board, x, y, c, 1, 0, 3);
  const v = 1 + runFrom(board, x, y, c, 0, -1, 3) + runFrom(board, x, y, c, 0, 1, 3);
  return Math.max(h, v);
}

/** Would a bug of color c at (x, y) complete a line that pops (four or more, with a half in it)? */
function wouldPop(board: Cell[], x: number, y: number, c: Color): boolean {
  for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
    let len = 1, half = false;
    for (const sgn of [-1, 1]) {
      for (let k = 1; ; k++) {
        const nx = x + dx * k * sgn, ny = y + dy * k * sgn;
        const cell = inBounds(nx, ny) ? board[idx(nx, ny)] : null;
        if (!isColor(cell ?? null, c)) break;
        len++;
        if (cell!.t === 'half') half = true;
      }
    }
    if (len >= MATCH_LENGTH && half) return true;
  }
  return false;
}

/**
 * Continuous play: bring `count` more bugs onto a board that already has pieces on it.
 * Arrivals never complete a match. Each bug tries, in order:
 *   1. an empty cell in the bug area where it doesn't even make three in a line;
 *   2. any empty cell in the bug area where it doesn't make four in a line;
 *   3. any empty cell where it only lines up with other bugs (bugs alone never pop);
 *   4. as a last resort, it takes over a piece half of the same color (Mike, 2026-11-16).
 *      Same color means no new match can appear; the half's partner becomes a lone half.
 * If none of those work the bug doesn't come. Returns the cells that got a new bug.
 */
export function addBugs(board: Cell[], holder: { rng: number }, count: number, colors: number, zoneRows: number): { cells: number[]; replaced: number[] } {
  const top = H - zoneRows;
  const cells: number[] = [], replaced: number[] = [];
  // One shuffled list of the area's cells; each bug walks it from a random start.
  const area: number[] = [];
  for (let y = top; y < H; y++) for (let x = 0; x < W; x++) area.push(idx(x, y));
  for (let i = area.length - 1; i > 0; i--) { const j = randInt(holder, i + 1); [area[i], area[j]] = [area[j]!, area[i]!]; }

  const tryEmpty = (want: Color, ok: (x: number, y: number, c: Color) => boolean, start: number): boolean => {
    for (let k = 0; k < area.length; k++) {
      const i = area[(start + k) % area.length]!;
      if (board[i] !== null) continue;
      const x = i % W, y = Math.floor(i / W);
      for (let d = 0; d < colors; d++) {
        const c = (want + d) % colors;
        if (!ok(x, y, c)) continue;
        board[i] = { t: 'bug', c };
        cells.push(i);
        return true;
      }
    }
    return false;
  };
  const takeHalf = (want: Color, start: number): boolean => {
    for (let pass = 0; pass < 2; pass++) { // the wanted color first, then any color
      for (let k = 0; k < area.length; k++) {
        const i = area[(start + k) % area.length]!;
        const cell = board[i];
        if (!cell || cell.t !== 'half' || cell.w || (pass === 0 && cell.c !== want)) continue; // never a wildcard: a bug there could pop
        const x = i % W, y = Math.floor(i / W);
        const off = { L: [-1, 0], R: [1, 0], U: [0, -1], D: [0, 1] } as const;
        if (cell.l) {
          const [dx, dy] = off[cell.l];
          const partner = board[idx(x + dx, y + dy)];
          if (partner?.t === 'half') partner.l = null;
        }
        board[i] = { t: 'bug', c: cell.c };
        cells.push(i);
        replaced.push(i);
        return true;
      }
    }
    return false;
  };

  for (let n = 0; n < count; n++) {
    const want = n % colors, start = randInt(holder, area.length);
    if (tryEmpty(want, (x, y, c) => lineThrough(board, x, y, c) < 3, start)) continue;
    if (tryEmpty(want, (x, y, c) => lineThrough(board, x, y, c) < MATCH_LENGTH, start)) continue;
    if (tryEmpty(want, (x, y, c) => !wouldPop(board, x, y, c), start)) continue;
    if (takeHalf(want, start)) continue;
    break;
  }
  return { cells, replaced };
}

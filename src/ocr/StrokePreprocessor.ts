// Stroke preprocessing pipeline for OCR
// Transforms raw handwriting strokes into normalized, clean strokes
// that produce better OCR results when rendered to an image.
//
// IMPORTANT: This must work for BOTH print and cursive handwriting.
// Cursive strokes are long, connected flows — never merge, reorder, or
// shift them horizontally. Only apply per-stroke transforms that preserve
// the relative shape of the writing.
//
// The original strokes on the canvas remain untouched — this operates on copies.

import type { Stroke, StrokeInput } from '../types/brush';
import { StockBrush } from '../types/brush';
import type { BoundingBox } from '../types/primitives';
import { getStrokeBoundingBox } from '../types/brush';

// ── Configuration ──────────────────────────────────────────────────────────────

const OCR_STROKE_WIDTH = 4;          // Thick enough for clear rendering
const SMOOTHING_WINDOW = 3;          // Light smoothing — preserve letter shapes

// ── Public API ─────────────────────────────────────────────────────────────────

/**
 * Full preprocessing pipeline.
 * Only applies safe, shape-preserving transforms:
 *   1. Light smoothing (reduce jitter)
 *   2. Normalize width + color (uniform appearance)
 *   3. Align baseline (straighten drifting lines)
 *
 * Deliberately does NOT:
 *   - Merge/connect strokes (breaks cursive)
 *   - Resample points aggressively (can distort curves)
 *   - Normalize horizontal spacing (destroys cursive flow)
 *   - Deskew slant (cursive slant IS the letter shape)
 */
export function preprocessForOcr(strokes: Stroke[]): Stroke[] {
  if (strokes.length === 0) return [];

  let processed = deepCopyStrokes(strokes);
  processed = smoothJitter(processed);
  processed = normalizeWidth(processed);
  processed = alignBaseline(processed);
  return processed;
}

// ── Step 1: Smooth Jitter ──────────────────────────────────────────────────────

/**
 * Light moving-average smoothing on each stroke's point sequence.
 * Small window (3) preserves letter shapes while reducing noise.
 */
function smoothJitter(strokes: Stroke[]): Stroke[] {
  return strokes.map(stroke => {
    const inputs = stroke.inputs.inputs;
    if (inputs.length < SMOOTHING_WINDOW) return stroke;

    const half = Math.floor(SMOOTHING_WINDOW / 2);
    const smoothed: StrokeInput[] = inputs.map((pt, i) => {
      const start = Math.max(0, i - half);
      const end = Math.min(inputs.length - 1, i + half);
      const count = end - start + 1;

      let sx = 0, sy = 0;
      for (let j = start; j <= end; j++) {
        sx += inputs[j].x;
        sy += inputs[j].y;
      }

      return { ...pt, x: sx / count, y: sy / count };
    });

    return {
      ...stroke,
      inputs: { ...stroke.inputs, inputs: smoothed },
    };
  });
}

// ── Step 2: Normalize Width ────────────────────────────────────────────────────

/**
 * Force every stroke to uniform width and solid black.
 * Drops pressure data so rendering is consistent.
 */
function normalizeWidth(strokes: Stroke[]): Stroke[] {
  return strokes.map(stroke => ({
    ...stroke,
    brush: {
      stockBrush: StockBrush.BALLPOINT,
      color: 0xff000000,
      size: OCR_STROKE_WIDTH,
    },
    inputs: {
      ...stroke.inputs,
      inputs: stroke.inputs.inputs.map(pt => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { pressure, ...rest } = pt;
        return rest;
      }),
    },
  }));
}

// ── Step 3: Align Baseline ─────────────────────────────────────────────────────

/**
 * Detect per-line baselines and shift strokes vertically so each line
 * sits on a flat horizontal baseline. Only applies vertical shifts —
 * never moves strokes horizontally.
 */
function alignBaseline(strokes: Stroke[]): Stroke[] {
  if (strokes.length === 0) return strokes;

  const lines = groupStrokesIntoLines(strokes);
  const result: Stroke[] = [];

  for (const line of lines) {
    if (line.length < 2) {
      result.push(...line);
      continue;
    }

    // Fit a line through the bottom of each stroke's bounding box
    const points: { x: number; y: number }[] = [];
    for (const s of line) {
      const b = getStrokeBoundingBox(s);
      if (!b) continue;
      points.push({ x: (b.left + b.right) / 2, y: b.bottom });
    }

    if (points.length < 2) {
      result.push(...line);
      continue;
    }

    const { slope, intercept } = linearRegression(points);

    // Only correct if slope is noticeable
    if (Math.abs(slope) < 0.01) {
      result.push(...line);
      continue;
    }

    // Flatten the baseline: each stroke's bottom was at (cx, slope*cx + intercept).
    // Shift it so it sits at y = intercept (the horizontal baseline).
    for (const s of line) {
      const b = getStrokeBoundingBox(s);
      if (!b) {
        result.push(s);
        continue;
      }
      const cx = (b.left + b.right) / 2;
      // How far this stroke's baseline deviates from horizontal
      const dy = -(slope * cx);

      result.push({
        ...s,
        inputs: {
          ...s.inputs,
          inputs: s.inputs.inputs.map(pt => ({
            ...pt,
            y: pt.y + dy,
          })),
        },
      });
    }
  }

  return result;
}

// ── Line Grouping ──────────────────────────────────────────────────────────────

function groupStrokesIntoLines(strokes: Stroke[]): Stroke[][] {
  const items = strokes.map(s => ({ stroke: s, bounds: getStrokeBoundingBox(s) }));
  items.sort((a, b) => {
    const ay = a.bounds ? (a.bounds.top + a.bounds.bottom) / 2 : 0;
    const by = b.bounds ? (b.bounds.top + b.bounds.bottom) / 2 : 0;
    return ay - by;
  });

  const lines: Stroke[][] = [];
  const assigned = new Set<number>();

  for (let i = 0; i < items.length; i++) {
    if (assigned.has(i)) continue;
    const line: Stroke[] = [items[i].stroke];
    assigned.add(i);
    const ref = items[i].bounds;
    if (!ref) continue;

    const lineHeight = ref.bottom - ref.top;
    const lineMidY = (ref.top + ref.bottom) / 2;

    for (let j = i + 1; j < items.length; j++) {
      if (assigned.has(j)) continue;
      const b = items[j].bounds;
      if (!b) continue;
      const midY = (b.top + b.bottom) / 2;
      if (Math.abs(midY - lineMidY) < lineHeight * 0.6) {
        line.push(items[j].stroke);
        assigned.add(j);
      }
    }

    lines.push(line);
  }

  return lines;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function deepCopyStrokes(strokes: Stroke[]): Stroke[] {
  return strokes.map(s => ({
    ...s,
    brush: { ...s.brush },
    inputs: {
      ...s.inputs,
      inputs: s.inputs.inputs.map(pt => ({ ...pt })),
    },
  }));
}

function linearRegression(points: { x: number; y: number }[]): { slope: number; intercept: number } {
  const n = points.length;
  let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0;
  for (const p of points) {
    sumX += p.x;
    sumY += p.y;
    sumXY += p.x * p.y;
    sumX2 += p.x * p.x;
  }
  const denom = n * sumX2 - sumX * sumX;
  if (Math.abs(denom) < 1e-6) return { slope: 0, intercept: sumY / n };
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  return { slope, intercept };
}

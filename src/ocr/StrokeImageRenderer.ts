// Render strokes to an offscreen canvas and export as PNG blob.
// Produces a clean, high-contrast image optimized for OCR:
//   - Tight bounding box around content
//   - Generous padding for model context
//   - High-contrast black strokes on white
//   - Optional bounding box border to frame the text region

import type { Stroke } from '../types/brush';
import { getStrokeBoundingBox } from '../types/brush';
import { renderStroke } from '../canvas/StrokeRenderer';

// ── Configuration ──────────────────────────────────────────────────────────────

const OUTPUT_WIDTH = 1200;           // px – target width of rendered image
const MIN_OUTPUT_HEIGHT = 200;       // px – minimum height
const PADDING_PX = 80;              // fixed pixel padding around content
const BACKGROUND_COLOR = '#ffffff';
const BOUNDING_BOX_COLOR = '#cccccc';
const BOUNDING_BOX_WIDTH = 2;
const BOUNDING_BOX_MARGIN = 20;     // gap between content and bounding box

// ── Public API ─────────────────────────────────────────────────────────────────

export interface RenderedImage {
  blob: Blob;
  dataUrl: string;
  width: number;
  height: number;
}

export interface RenderOptions {
  /** Draw a bounding box around the text region */
  drawBoundingBox?: boolean;
}

/**
 * Render strokes to a PNG image optimized for OCR.
 */
export async function renderStrokesToImage(
  strokes: Stroke[],
  options: RenderOptions = {}
): Promise<RenderedImage> {
  if (strokes.length === 0) {
    throw new Error('No strokes to render');
  }

  const { drawBoundingBox = false } = options;

  // 1. Compute tight bounds of all strokes
  const bounds = computeBounds(strokes);
  if (!bounds) throw new Error('Cannot compute stroke bounds');

  const contentWidth = bounds.right - bounds.left;
  const contentHeight = bounds.bottom - bounds.top;
  if (contentWidth < 1 || contentHeight < 1) {
    throw new Error('Stroke content too small to render');
  }

  // 2. Compute output dimensions — fit content into OUTPUT_WIDTH with padding
  const totalPad = PADDING_PX * 2;
  const availableWidth = OUTPUT_WIDTH - totalPad;
  const scale = availableWidth / contentWidth;
  const scaledHeight = contentHeight * scale;
  const canvasWidth = OUTPUT_WIDTH;
  const canvasHeight = Math.max(MIN_OUTPUT_HEIGHT, Math.round(scaledHeight + totalPad));

  // Offset to center content with padding
  const offsetX = PADDING_PX - bounds.left * scale;
  const offsetY = (canvasHeight - scaledHeight) / 2 - bounds.top * scale;

  // 3. Create offscreen canvas
  const canvas = document.createElement('canvas');
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext('2d')!;

  // White background
  ctx.fillStyle = BACKGROUND_COLOR;
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  // 4. Draw bounding box around text region (before strokes, so it's behind)
  if (drawBoundingBox) {
    const bboxLeft = PADDING_PX - BOUNDING_BOX_MARGIN;
    const bboxTop = (canvasHeight - scaledHeight) / 2 - BOUNDING_BOX_MARGIN;
    const bboxWidth = contentWidth * scale + BOUNDING_BOX_MARGIN * 2;
    const bboxHeight = scaledHeight + BOUNDING_BOX_MARGIN * 2;

    ctx.strokeStyle = BOUNDING_BOX_COLOR;
    ctx.lineWidth = BOUNDING_BOX_WIDTH;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(bboxLeft, bboxTop, bboxWidth, bboxHeight);
    ctx.setLineDash([]);
  }

  // 5. Render strokes
  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.scale(scale, scale);

  for (const stroke of strokes) {
    renderStroke(ctx, stroke);
  }

  ctx.restore();

  // 6. Export
  const dataUrl = canvas.toDataURL('image/png');
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(b => {
      if (b) resolve(b);
      else reject(new Error('Failed to export canvas to blob'));
    }, 'image/png');
  });

  return { blob, dataUrl, width: canvasWidth, height: canvasHeight };
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function computeBounds(strokes: Stroke[]): { left: number; top: number; right: number; bottom: number } | null {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const s of strokes) {
    const b = getStrokeBoundingBox(s);
    if (!b) continue;
    left = Math.min(left, b.left);
    top = Math.min(top, b.top);
    right = Math.max(right, b.right);
    bottom = Math.max(bottom, b.bottom);
  }
  return isFinite(left) ? { left, top, right, bottom } : null;
}

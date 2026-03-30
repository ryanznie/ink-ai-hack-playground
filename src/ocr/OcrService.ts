// OCR Service client
// Two paths:
//   1. Image OCR: render strokes → PNG → backend /ocr/stream
//   2. Ink Recognition: raw strokes → ink-ai's RecognitionService (Google Handwriting API)

import { getRecognitionService } from '../recognition/RecognitionService';
import type { Stroke } from '../types/brush';

export interface OcrResult {
  text: string;
  model: string;
  processingTimeMs: number;
  enhancedImageUrl?: string;
  invoiceNumber?: string;
}

export type OcrModel = 'lighton' | 'ink';

export type OnTokenCallback = (token: string, fullText: string) => void;
export type OnEnhancedImageCallback = (dataUrl: string) => void;

// ── Ink Recognition (stroke-based, uses existing RecognitionService) ────────────

export async function ocrViaInkRecognition(strokes: Stroke[], onToken: OnTokenCallback): Promise<OcrResult> {
  const startTime = performance.now();

  // Check if recognition service is configured
  const service = getRecognitionService();
  const available = await service.isAvailable();
  if (!available) {
    throw new Error('Ink Recognition service unavailable. Set INK_RECOGNITION_API_URL in .env');
  }

  const result = await service.recognizeGoogle(strokes);
  const text = result.rawText || '';
  onToken(text, text);
  return {
    text,
    model: 'ink',
    processingTimeMs: performance.now() - startTime,
  };
}

// ── Image OCR (image-based, calls backend) ─────────────────────────────────────

export class OcrService {
  private baseUrl: string;

  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl
      || import.meta.env.INK_OCR_SERVICE_URL
      || 'http://localhost:8090';
  }

  async extractTextStreaming(
    imageBlob: Blob,
    onToken: OnTokenCallback,
    enhance: boolean = false,
    onEnhancedImage?: OnEnhancedImageCallback,
  ): Promise<OcrResult> {
    const formData = new FormData();
    formData.append('image', imageBlob, 'scan.png');
    formData.append('model', 'lighton');
    formData.append('enhance', enhance ? 'true' : 'false');

    const startTime = performance.now();

    const response = await fetch(`${this.baseUrl}/ocr/stream`, {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`OCR error (${response.status}): ${errorText}`);
    }

    const reader = response.body?.getReader();
    if (!reader) throw new Error('No response body');

    const decoder = new TextDecoder();
    let fullText = '';
    let serverTimeMs = 0;
    let enhancedImageUrl: string | undefined;
    let invoiceNumber: string | undefined;
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        try {
          const event = JSON.parse(line.slice(6));
          if (event.type === 'token' && event.text) {
            fullText += event.text;
            onToken(event.text, fullText);
          } else if (event.type === 'enhanced_image' && event.data_url) {
            enhancedImageUrl = event.data_url;
            onEnhancedImage?.(event.data_url);
          } else if (event.type === 'invoice_number' && event.invoice_number) {
            invoiceNumber = event.invoice_number;
          } else if (event.type === 'done') {
            serverTimeMs = event.processing_time_ms ?? 0;
          }
        } catch { /* skip */ }
      }
    }

    return {
      text: fullText,
      model: 'lighton',
      processingTimeMs: serverTimeMs || (performance.now() - startTime),
      enhancedImageUrl,
      invoiceNumber,
    };
  }

  async isAvailable(): Promise<boolean> {
    try {
      const r = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(3000) });
      return r.ok;
    } catch {
      return false;
    }
  }
}

let instance: OcrService | null = null;
export function getOcrService(): OcrService {
  if (!instance) instance = new OcrService();
  return instance;
}

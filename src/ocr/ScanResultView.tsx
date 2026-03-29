// ScanResultView — Two OCR paths:
//   Image OCR: strokes → image → backend OCR
//   Ink Recognition: strokes → Google Handwriting API (ink-ai's existing RecognitionService)

import { useState, useCallback, useRef, useEffect } from 'react';
import type { Stroke } from '../types/brush';
import { renderStrokesToImage, type RenderedImage } from './StrokeImageRenderer';
import { getOcrService, ocrViaInkRecognition, type OcrResult, type OcrModel } from './OcrService';

export type ScanStage = 'idle' | 'rendering' | 'ocr' | 'done' | 'error';

export interface ScanState {
  stage: ScanStage;
  canvasImage: RenderedImage | null;
  enhancedImageUrl: string | null;
  ocrResult: OcrResult | null;
  streamingText: string;
  error: string | null;
}

const INITIAL_STATE: ScanState = {
  stage: 'idle',
  canvasImage: null,
  enhancedImageUrl: null,
  ocrResult: null,
  streamingText: '',
  error: null,
};

export function useScan() {
  const [scanState, setScanState] = useState<ScanState>(INITIAL_STATE);
  const [selectedModel, setSelectedModel] = useState<OcrModel>('lighton');
  const [enhance, setEnhance] = useState(true);

  // Keep raw strokes for ink recognition + rescan
  const strokesRef = useRef<Stroke[]>([]);

  const runScan = useCallback(async (strokes: Stroke[]) => {
    if (strokes.length === 0) return;
    strokesRef.current = strokes;

    try {
      // Render image (needed for display + Image OCR)
      setScanState({ ...INITIAL_STATE, stage: 'rendering' });
      const canvasImage = await renderStrokesToImage(strokes);
      setScanState(s => ({ ...s, canvasImage, stage: 'ocr', streamingText: '' }));

      let ocrResult: OcrResult;

      if (selectedModel === 'ink') {
        // Ink Recognition — use raw strokes, skip image
        ocrResult = await ocrViaInkRecognition(strokes, (_token, fullText) => {
          setScanState(s => ({ ...s, streamingText: fullText }));
        });
      } else {
        // Image OCR — send image to backend
        const ocrService = getOcrService();
        ocrResult = await ocrService.extractTextStreaming(
          canvasImage.blob,
          (_token, fullText) => {
            setScanState(s => ({ ...s, streamingText: fullText }));
          },
          enhance,
          (enhancedUrl) => {
            setScanState(s => ({ ...s, enhancedImageUrl: enhancedUrl }));
          },
        );
      }

      setScanState(s => ({
        ...s,
        ocrResult,
        streamingText: ocrResult.text,
        enhancedImageUrl: s.enhancedImageUrl || ocrResult.enhancedImageUrl || null,
        stage: 'done',
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Scan failed';
      setScanState(s => ({ ...s, stage: 'error', error: message }));
    }
  }, [selectedModel, enhance]);

  // Track object URLs for cleanup
  const objectUrlRef = useRef<string | null>(null);

  const runScanFromFile = useCallback(async (file: File) => {
    // File upload — only Image OCR works (no strokes for ink recognition)
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const dataUrl = URL.createObjectURL(file);
    objectUrlRef.current = dataUrl;
    const blob = file as Blob;
    strokesRef.current = [];

    try {
      setScanState({
        ...INITIAL_STATE,
        stage: 'ocr',
        canvasImage: { blob, dataUrl, width: 0, height: 0 },
      });

      const ocrService = getOcrService();
      const ocrResult = await ocrService.extractTextStreaming(
        blob,
        (_token, fullText) => {
          setScanState(s => ({ ...s, streamingText: fullText }));
        },
        false,  // never enhance uploaded images
      );

      setScanState(s => ({
        ...s,
        ocrResult,
        streamingText: ocrResult.text,
        stage: 'done',
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Scan failed';
      setScanState(s => ({ ...s, stage: 'error', error: message }));
    }
  }, []);

  const rescan = useCallback(async () => {
    if (strokesRef.current.length > 0) {
      await runScan(strokesRef.current);
    } else if (scanState.canvasImage?.blob) {
      // File upload rescan — re-send same blob
      const { blob, dataUrl } = scanState.canvasImage;
      try {
        setScanState(s => ({ ...s, stage: 'ocr', streamingText: '', enhancedImageUrl: null }));
        const ocrService = getOcrService();
        const ocrResult = await ocrService.extractTextStreaming(
          blob,
          (_token, fullText) => { setScanState(s => ({ ...s, streamingText: fullText })); },
          enhance,
          (enhancedUrl) => { setScanState(s => ({ ...s, enhancedImageUrl: enhancedUrl })); },
        );
        setScanState(s => ({
          ...s, ocrResult, streamingText: ocrResult.text,
          enhancedImageUrl: s.enhancedImageUrl || ocrResult.enhancedImageUrl || null,
          stage: 'done',
        }));
      } catch (err) {
        setScanState(s => ({ ...s, stage: 'error', error: err instanceof Error ? err.message : 'Rescan failed' }));
      }
    }
  }, [scanState.canvasImage, runScan, enhance]);

  const resetScan = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    setScanState(INITIAL_STATE);
    strokesRef.current = [];
  }, []);

  return { scanState, runScan, runScanFromFile, rescan, resetScan, selectedModel, setSelectedModel, enhance, setEnhance };
}

// ── UI Component ───────────────────────────────────────────────────────────────

const MODEL_OPTIONS: { value: OcrModel; label: string; desc: string }[] = [
  { value: 'lighton', label: 'Image OCR', desc: 'Image-based text extraction' },
  { value: 'ink', label: 'Ink Recognition', desc: 'Stroke-based recognition (ink-ai)' },
];

interface ScanResultViewProps {
  scanState: ScanState;
  selectedModel: OcrModel;
  onModelChange: (model: OcrModel) => void;
  enhance: boolean;
  onEnhanceChange: (v: boolean) => void;
  onClose: () => void;
  onUpload: (file: File) => void;
  onRescan: () => void;
}

export function ScanResultView({
  scanState, selectedModel, onModelChange, enhance, onEnhanceChange, onClose, onUpload, onRescan,
}: ScanResultViewProps) {
  const { stage, canvasImage, enhancedImageUrl, ocrResult, streamingText, error } = scanState;
  const [copied, setCopied] = useState(false);
  const outputRef = useRef<HTMLPreElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (outputRef.current) outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [streamingText]);

  if (stage === 'idle') return null;

  const displayText = stage === 'done' ? (ocrResult?.text ?? '') : streamingText;
  const isStreaming = stage === 'ocr' && streamingText.length > 0;
  const modelLabel = MODEL_OPTIONS.find(m => m.value === (ocrResult?.model || selectedModel))?.label ?? selectedModel;
  const showEnhanced = enhance && enhancedImageUrl && selectedModel === 'lighton';

  const handleCopy = () => {
    const text = ocrResult?.text || streamingText;
    if (text) {
      navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div style={styles.overlay}>
      <div style={styles.panel}>
        {/* Header */}
        <div style={styles.header}>
          <h2 style={styles.title}>InkLens Scan</h2>
          <button onClick={onClose} style={styles.closeBtn}>&times;</button>
        </div>

        {/* Controls */}
        <div style={styles.controls}>
          <div style={styles.modelSelector}>
            <span style={styles.controlLabel}>Mode:</span>
            {MODEL_OPTIONS.map(opt => (
              <button
                key={opt.value}
                onClick={() => onModelChange(opt.value)}
                style={{ ...styles.modelBtn, ...(selectedModel === opt.value ? styles.modelBtnActive : {}) }}
                title={opt.desc}
                disabled={stage === 'ocr'}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div style={styles.rightControls}>
            {selectedModel === 'lighton' && (
              <label style={styles.enhanceToggle} title="Enhance image before OCR (thicken strokes, crop)">
                <input
                  type="checkbox"
                  checked={enhance}
                  onChange={e => onEnhanceChange(e.target.checked)}
                  disabled={stage === 'ocr'}
                />
                <span style={styles.controlLabel}>Enhance</span>
              </label>
            )}
            <button
              onClick={onRescan}
              style={{ ...styles.actionBtn, ...(stage === 'done' || stage === 'error' ? { color: '#53d8fb', borderColor: '#53d8fb' } : {}) }}
              disabled={stage === 'ocr' || !canvasImage}
            >
              Re-scan
            </button>
            <input ref={fileInputRef} type="file" accept="image/*"
              onChange={e => { const f = e.target.files?.[0]; if (f) onUpload(f); e.target.value = ''; }}
              style={{ display: 'none' }}
            />
            <button onClick={() => fileInputRef.current?.click()} style={styles.actionBtn} disabled={stage === 'ocr'}>
              Upload
            </button>
          </div>
        </div>

        <div style={styles.pipeline}>
          {/* Images */}
          <div style={showEnhanced ? styles.imageRow : undefined}>
            <div style={styles.imageCard}>
              <div style={styles.stageLabel}>
                <span style={styles.stageNumber}>1</span>
                {showEnhanced ? 'Original' : 'Canvas Input'}
              </div>
              {canvasImage ? (
                <img src={canvasImage.dataUrl} alt="Input" style={styles.image} />
              ) : (
                <div style={styles.imagePlaceholder}><Spinner /> Rendering...</div>
              )}
            </div>

            {showEnhanced && (
              <>
                <div style={styles.arrow}>&#8594;</div>
                <div style={styles.imageCard}>
                  <div style={styles.stageLabel}>
                    <span style={styles.stageNumber}>2</span>
                    Enhanced
                  </div>
                  <img src={enhancedImageUrl} alt="Enhanced" style={styles.image} />
                </div>
              </>
            )}
          </div>

          <div style={styles.arrow}>&#8595;</div>

          {/* Output */}
          <div style={styles.outputStage}>
            <div style={styles.outputHeader}>
              <div style={styles.stageLabel}>
                <span style={styles.stageNumber}>{showEnhanced ? '3' : '2'}</span>
                {stage === 'done'
                  ? `${modelLabel} — ${Math.round(ocrResult?.processingTimeMs ?? 0)}ms`
                  : isStreaming ? `${modelLabel} extracting...`
                  : stage === 'ocr' ? `Sending to ${modelLabel}...`
                  : stage === 'error' ? 'Error' : 'Waiting...'}
              </div>
              {displayText && (
                <button onClick={handleCopy} style={styles.copyBtn}>{copied ? 'Copied!' : 'Copy'}</button>
              )}
            </div>

            {stage === 'error' ? (
              <div style={styles.errorBox}>{error}</div>
            ) : (
              <div style={styles.outputBox}>
                <pre ref={outputRef} style={styles.outputText}>
                  {displayText || (stage === 'done' ? '(no text detected)' : '')}
                  {isStreaming && <span style={styles.cursor}>|</span>}
                </pre>
                {stage === 'ocr' && !isStreaming && (
                  <div style={styles.ocrWaiting}><Spinner /> Processing...</div>
                )}
              </div>
            )}
          </div>

          {/* Invoice Number Result — always shown when done */}
          {stage === 'done' && displayText && (
            ocrResult?.invoiceNumber ? (
              <div style={styles.invoiceCard}>
                <div style={styles.invoiceLabel}>INVOICE NUMBER DETECTED</div>
                <div style={styles.invoiceValue}>{ocrResult.invoiceNumber}</div>
              </div>
            ) : (
              <div style={styles.noInvoiceCard}>
                <span style={styles.noInvoiceText}>No invoice number detected in the text</span>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}

function Spinner() {
  return <span style={styles.spinner}>&#9696;</span>;
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const styles: Record<string, React.CSSProperties> = {
  overlay: {
    position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.5)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999,
  },
  panel: {
    background: '#1a1a2e', color: '#e0e0e0', borderRadius: 16,
    padding: 28, maxWidth: 800, width: '92vw', maxHeight: '90vh',
    overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.5)',
  },
  header: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  title: { margin: 0, fontSize: 22, fontWeight: 700, color: '#ffffff' },
  closeBtn: { background: 'none', border: 'none', color: '#888', fontSize: 28, cursor: 'pointer', padding: '0 8px', lineHeight: 1 },
  controls: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, gap: 12, flexWrap: 'wrap' as const },
  modelSelector: { display: 'flex', alignItems: 'center', gap: 6 },
  rightControls: { display: 'flex', alignItems: 'center', gap: 10 },
  controlLabel: { fontSize: 12, color: '#888', fontWeight: 600 },
  modelBtn: {
    background: '#16213e', color: '#a0a0c0', border: '1px solid #2a2a4a',
    borderRadius: 6, padding: '5px 12px', fontSize: 12, cursor: 'pointer', fontWeight: 600,
  },
  modelBtnActive: { background: '#0f3460', color: '#53d8fb', borderColor: '#53d8fb' },
  enhanceToggle: { display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' },
  actionBtn: {
    background: '#16213e', color: '#a0a0c0', border: '1px solid #2a2a4a',
    borderRadius: 6, padding: '5px 14px', fontSize: 12, cursor: 'pointer', fontWeight: 600,
  },
  pipeline: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 },
  imageRow: { display: 'flex', alignItems: 'center', gap: 12, width: '100%' },
  imageCard: { flex: 1, background: '#16213e', borderRadius: 10, padding: 12, textAlign: 'center' as const },
  stageLabel: { fontSize: 13, fontWeight: 600, marginBottom: 8, color: '#a0a0c0', display: 'flex', alignItems: 'center', gap: 8 },
  stageNumber: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    width: 22, height: 22, borderRadius: '50%', background: '#0f3460', color: '#53d8fb', fontSize: 12, fontWeight: 700,
  },
  image: { width: '100%', borderRadius: 6, border: '1px solid #2a2a4a', background: '#ffffff', maxHeight: 280, objectFit: 'contain' as const },
  imagePlaceholder: { height: 120, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, borderRadius: 6, border: '1px dashed #2a2a4a', color: '#53d8fb', fontSize: 14 },
  arrow: { fontSize: 24, color: '#53d8fb', fontWeight: 700 },
  outputStage: { width: '100%', background: '#16213e', borderRadius: 10, padding: 14 },
  outputHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
  outputBox: { position: 'relative' as const },
  outputText: {
    background: '#0a0a1a', color: '#f0f0f0', padding: 16, borderRadius: 8,
    fontFamily: 'monospace', fontSize: 15, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
    margin: 0, minHeight: 60, maxHeight: 200, overflowY: 'auto', lineHeight: 1.6,
  },
  cursor: { color: '#53d8fb', fontWeight: 700, animation: 'blink 0.8s step-end infinite' },
  copyBtn: { background: '#0f3460', color: '#53d8fb', border: 'none', borderRadius: 6, padding: '4px 12px', fontSize: 12, cursor: 'pointer', fontWeight: 600, flexShrink: 0 },
  errorBox: { background: '#3a1020', color: '#f87171', padding: 14, borderRadius: 8, fontSize: 14 },
  ocrWaiting: { display: 'flex', alignItems: 'center', gap: 10, color: '#53d8fb', fontSize: 14, padding: '10px 0' },
  spinner: { display: 'inline-block', animation: 'spin 1s linear infinite', fontSize: 18 },
  invoiceCard: {
    width: '100%', background: '#0f3460', borderRadius: 10, padding: 16,
    textAlign: 'center' as const, border: '1px solid #53d8fb',
  },
  invoiceLabel: {
    fontSize: 11, fontWeight: 700, color: '#53d8fb', letterSpacing: 2,
    marginBottom: 6, textTransform: 'uppercase' as const,
  },
  invoiceValue: {
    fontSize: 28, fontWeight: 700, color: '#ffffff', fontFamily: 'monospace',
    letterSpacing: 1,
  },
  noInvoiceCard: {
    width: '100%', background: '#16213e', borderRadius: 10, padding: 12,
    textAlign: 'center' as const, border: '1px solid #2a2a4a',
  },
  noInvoiceText: {
    fontSize: 13, color: '#666', fontStyle: 'italic' as const,
  },
};

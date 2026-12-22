import { describe, it, expect } from 'vitest';
import { deflateSync } from 'node:zlib';
import { comparePngBuffers, evaluateStageOneGate } from '../../diff/src/index.js';
import { resolveFinalVerdict, type VisionDiagnosticsInput } from './index.js';
import type { VisionFinding } from '@layoutguard/contracts';

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function makePng(width: number, height: number, drawRect?: { x: number; y: number; w: number; h: number; r: number; g: number; b: number }): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      const inside =
        drawRect &&
        x >= drawRect.x &&
        x < drawRect.x + drawRect.w &&
        y >= drawRect.y &&
        y < drawRect.y + drawRect.h;
      raw[px] = inside ? drawRect.r : 255;
      raw[px + 1] = inside ? drawRect.g : 255;
      raw[px + 2] = inside ? drawRect.b : 255;
      raw[px + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

interface GoldenFixture {
  id: string;
  expectedRegression: boolean;
  baselinePng: Buffer;
  currentPng: Buffer;
  diagnostics: VisionDiagnosticsInput;
  aiFindings: VisionFinding[];
}

const BASE_IMG = makePng(200, 200, { x: 20, y: 20, w: 60, h: 20, r: 10, g: 120, b: 220 });
const SHIFTED_IMG = makePng(200, 200, { x: 20, y: 90, w: 60, h: 20, r: 220, g: 20, b: 20 });
const MINOR_NOISE_IMG = makePng(200, 200, { x: 20, y: 20, w: 60, h: 20, r: 10, g: 121, b: 220 });
const TALLER_IMG = makePng(200, 240, { x: 20, y: 20, w: 60, h: 20, r: 10, g: 120, b: 220 });

const GOLDEN_FIXTURES: GoldenFixture[] = [
  // 10 True Regressions
  {
    id: 'reg-01-missing-cta',
    expectedRegression: true,
    baselinePng: BASE_IMG,
    currentPng: SHIFTED_IMG,
    diagnostics: { newConsoleErrors: [], criticalNetworkFailures: [], domChanges: ['dom_structure_changed'], missingCriticalSelectors: ['#checkout-btn'] },
    aiFindings: [],
  },
  {
    id: 'reg-02-500-stylesheet',
    expectedRegression: true,
    baselinePng: BASE_IMG,
    currentPng: SHIFTED_IMG,
    diagnostics: { newConsoleErrors: [], criticalNetworkFailures: ['500 stylesheet'], domChanges: [], missingCriticalSelectors: [] },
    aiFindings: [],
  },
  {
    id: 'reg-03-502-script',
    expectedRegression: true,
    baselinePng: BASE_IMG,
    currentPng: BASE_IMG,
    diagnostics: { newConsoleErrors: [], criticalNetworkFailures: ['502 script'], domChanges: [], missingCriticalSelectors: [] },
    aiFindings: [],
  },
  {
    id: 'reg-04-broken-images',
    expectedRegression: true,
    baselinePng: BASE_IMG,
    currentPng: SHIFTED_IMG,
    diagnostics: {
      newConsoleErrors: [],
      criticalNetworkFailures: [],
      domChanges: [],
      missingCriticalSelectors: [],
      layoutIssues: [{ code: 'broken_images', severity: 'critical', message: '2 broken images' }],
    },
    aiFindings: [],
  },
  {
    id: 'reg-05-clipped-cta',
    expectedRegression: true,
    baselinePng: BASE_IMG,
    currentPng: SHIFTED_IMG,
    diagnostics: {
      newConsoleErrors: [],
      criticalNetworkFailures: [],
      domChanges: [],
      missingCriticalSelectors: [],
      layoutIssues: [{ code: 'clipped_cta', severity: 'critical', message: 'CTA clipped outside viewport' }],
    },
    aiFindings: [],
  },
  {
    id: 'reg-06-horizontal-overflow',
    expectedRegression: true,
    baselinePng: BASE_IMG,
    currentPng: SHIFTED_IMG,
    diagnostics: {
      newConsoleErrors: [],
      criticalNetworkFailures: [],
      domChanges: [],
      missingCriticalSelectors: [],
      layoutIssues: [{ code: 'horizontal_overflow', severity: 'high', message: 'Horizontal overflow +42px' }],
    },
    aiFindings: [],
  },
  {
    id: 'reg-07-console-typeerror',
    expectedRegression: true,
    baselinePng: BASE_IMG,
    currentPng: BASE_IMG,
    diagnostics: { newConsoleErrors: ['TypeError: Cannot read properties of undefined'], criticalNetworkFailures: [], domChanges: [], missingCriticalSelectors: [] },
    aiFindings: [],
  },
  {
    id: 'reg-08-ai-layout-overlap',
    expectedRegression: true,
    baselinePng: BASE_IMG,
    currentPng: SHIFTED_IMG,
    diagnostics: { newConsoleErrors: [], criticalNetworkFailures: [], domChanges: ['dom_structure_changed'], missingCriticalSelectors: [] },
    aiFindings: [{ severity: 'high', category: 'overlap', isDynamicNoise: false, boundingRegion: null, humanSummary: 'Navbar overlaps hero heading', suggestedFix: 'Adjust z-index', confidence: 0.92 }],
  },
  {
    id: 'reg-09-height-expanded-blank',
    expectedRegression: true,
    baselinePng: BASE_IMG,
    currentPng: TALLER_IMG,
    diagnostics: { newConsoleErrors: [], criticalNetworkFailures: [], domChanges: ['height_changed'], missingCriticalSelectors: [] },
    aiFindings: [{ severity: 'medium', category: 'layout', isDynamicNoise: false, boundingRegion: null, humanSummary: 'Footer pushed down by 40px', suggestedFix: 'Check container height', confidence: 0.85 }],
  },
  {
    id: 'reg-10-missing-pricing-card',
    expectedRegression: true,
    baselinePng: BASE_IMG,
    currentPng: SHIFTED_IMG,
    diagnostics: { newConsoleErrors: [], criticalNetworkFailures: [], domChanges: ['dom_structure_changed'], missingCriticalSelectors: ['.pricing-pro'] },
    aiFindings: [],
  },

  // 10 Benign / Dynamic Noise Pairs (must NOT trigger regression)
  ...Array.from({ length: 10 }, (_, idx): GoldenFixture => ({
    id: `benign-${String(idx + 1).padStart(2, '0')}`,
    expectedRegression: false,
    baselinePng: BASE_IMG,
    currentPng: idx % 2 === 0 ? BASE_IMG : MINOR_NOISE_IMG,
    diagnostics: { newConsoleErrors: [], criticalNetworkFailures: [], domChanges: [], missingCriticalSelectors: [] },
    aiFindings:
      idx % 3 === 0
        ? [
            {
              severity: 'low',
              category: 'dynamic_noise',
              isDynamicNoise: true,
              boundingRegion: null,
              humanSummary: 'Rotating promotional banner / timestamp',
              suggestedFix: 'Ignore dynamic banner',
              confidence: 0.95,
            },
          ]
        : [],
  })),
];

describe('Phase 2: Golden Eval harness (20 synthetic pairs)', () => {
  it('achieves >= 90% precision and >= 90% recall across 20 fixtures', () => {
    expect(GOLDEN_FIXTURES.length).toBeGreaterThanOrEqual(20);

    let tp = 0;
    let fp = 0;
    let fn = 0;
    let tn = 0;

    for (const fx of GOLDEN_FIXTURES) {
      const diff = comparePngBuffers(fx.baselinePng, fx.currentPng);
      const gate = evaluateStageOneGate({
        pixelDiffPct: diff.pixelDiffPct,
        thresholdPct: 0.5,
        dimensionMismatch: diff.dimensionMismatch,
        heightChanged: diff.heightChanged,
        domChanged: fx.diagnostics.domChanges.length > 0,
        newConsoleErrors: fx.diagnostics.newConsoleErrors.length,
        criticalNetworkFailures: fx.diagnostics.criticalNetworkFailures.length,
        missingCriticalSelectors: fx.diagnostics.missingCriticalSelectors,
        layoutIssues: fx.diagnostics.layoutIssues ?? [],
      });

      let predictedRegression = false;
      if (gate.shouldCallVision) {
        const verdict = resolveFinalVerdict(fx.aiFindings, fx.diagnostics);
        predictedRegression = verdict.outcome === 'regression';
      }

      if (fx.expectedRegression && predictedRegression) tp += 1;
      else if (!fx.expectedRegression && predictedRegression) fp += 1;
      else if (fx.expectedRegression && !predictedRegression) fn += 1;
      else tn += 1;
    }

    const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 1;

    expect(tp).toBe(10);
    expect(fp).toBe(0);
    expect(fn).toBe(0);
    expect(tn).toBe(10);
    expect(precision).toBeGreaterThanOrEqual(0.9);
    expect(recall).toBeGreaterThanOrEqual(0.9);
  });
});

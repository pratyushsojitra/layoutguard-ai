import { describe, it, expect } from 'vitest';
import { PNG } from 'pngjs';
import {
  comparePngBuffers,
  computeDomHash,
  evaluateStageOneGate,
} from './index.js';

function makeSolidPng(width: number, height: number, r: number, g: number, b: number): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (width * y + x) << 2;
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

describe('Phase 2: detection quality', () => {
  it('pads images with differing heights instead of returning 100% diff and flags heightChanged', () => {
    const base = makeSolidPng(100, 100, 255, 255, 255);
    const taller = makeSolidPng(100, 120, 255, 255, 255);
    const res = comparePngBuffers(base, taller);
    expect(res.heightChanged).toBe(true);
    expect(res.dimensionMismatch).toBe(false);
    expect(res.pixelDiffPct).toBeLessThan(25);
  });

  it('produces stable structural DOM hash when dynamic list item divs change slightly', () => {
    const sigA = {
      tagCounts: { div: 42, span: 19, img: 3, button: 2 },
      landmarkSelectorsPresent: ['header', 'main', 'footer'],
      criticalBounds: [{ selector: '#cta', x: 100, y: 200, width: 120, height: 40 }],
      headingOutline: ['h1', 'h2', 'h2'],
      imageCount: 3,
      ctaCount: 2,
    };
    const sigB = {
      tagCounts: { div: 48, span: 23, img: 4, button: 2 },
      landmarkSelectorsPresent: ['header', 'main', 'footer'],
      criticalBounds: [{ selector: '#cta', x: 101, y: 200, width: 120, height: 40 }],
      headingOutline: ['h1', 'h2', 'h2'],
      imageCount: 4,
      ctaCount: 2,
    };
    expect(computeDomHash(sigA)).toBe(computeDomHash(sigB));
  });

  it('assigns medium severity to console error alone and critical to missing selector or clipped CTA', () => {
    const consoleOnly = evaluateStageOneGate({
      pixelDiffPct: 0,
      thresholdPct: 0.5,
      dimensionMismatch: false,
      heightChanged: false,
      domChanged: false,
      newConsoleErrors: 1,
      criticalNetworkFailures: 0,
      missingCriticalSelectors: [],
      layoutIssues: [],
    });
    expect(consoleOnly.shouldCallVision).toBe(true);
    expect(consoleOnly.hasDeterministicCriticalError).toBe(false);
    expect(consoleOnly.deterministicSeverity).toBe('medium');

    const missingSel = evaluateStageOneGate({
      pixelDiffPct: 0,
      thresholdPct: 0.5,
      dimensionMismatch: false,
      heightChanged: false,
      domChanged: false,
      newConsoleErrors: 0,
      criticalNetworkFailures: 0,
      missingCriticalSelectors: ['#checkout'],
      layoutIssues: [],
    });
    expect(missingSel.hasDeterministicCriticalError).toBe(true);
    expect(missingSel.deterministicSeverity).toBe('critical');

    const overflow = evaluateStageOneGate({
      pixelDiffPct: 0,
      thresholdPct: 0.5,
      dimensionMismatch: false,
      heightChanged: false,
      domChanged: false,
      newConsoleErrors: 0,
      criticalNetworkFailures: 0,
      missingCriticalSelectors: [],
      layoutIssues: [{ code: 'horizontal_overflow', severity: 'high', message: 'overflow' }],
    });
    expect(overflow.shouldCallVision).toBe(true);
    expect(overflow.deterministicSeverity).toBe('high');
  });
});

import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { comparePngBuffers, computeDomHash, evaluateStageOneGate } from './index.js';

function solidPng(width: number, height: number, r: number, g: number, b: number): Buffer {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

describe('diff package', () => {
  it('computes identical DOM hash within 4px sub-pixel tolerance', () => {
    const h1 = computeDomHash({
      tagCounts: { div: 10, nav: 1 },
      landmarkSelectorsPresent: ['header', 'main'],
      criticalBounds: [{ selector: 'button.cta', x: 100, y: 200, width: 120, height: 40 }],
    });
    const h2 = computeDomHash({
      tagCounts: { nav: 1, div: 10 },
      landmarkSelectorsPresent: ['main', 'header'],
      criticalBounds: [{ selector: 'button.cta', x: 101, y: 199, width: 120, height: 41 }],
    });
    expect(h1).toBe(h2);
  });

  it('detects 0% diff on identical PNGs and >0% on changed PNGs', () => {
    const a = solidPng(20, 20, 255, 255, 255);
    const b = solidPng(20, 20, 255, 255, 255);
    const c = solidPng(20, 20, 0, 0, 0);

    expect(comparePngBuffers(a, b).pixelDiffPct).toBe(0);
    expect(comparePngBuffers(a, c).pixelDiffPct).toBe(100);
  });

  it('skips Vision AI when unchanged and forces bypass on deterministic errors', () => {
    const skip = evaluateStageOneGate({
      pixelDiffPct: 0.1,
      thresholdPct: 0.5,
      dimensionMismatch: false,
      domChanged: false,
      newConsoleErrors: 0,
      criticalNetworkFailures: 0,
      missingCriticalSelectors: [],
    });
    expect(skip.shouldCallVision).toBe(false);

    const consoleBypass = evaluateStageOneGate({
      pixelDiffPct: 0.0,
      thresholdPct: 0.5,
      dimensionMismatch: false,
      domChanged: false,
      newConsoleErrors: 1,
      criticalNetworkFailures: 0,
      missingCriticalSelectors: [],
    });
    expect(consoleBypass.shouldCallVision).toBe(true);
    expect(consoleBypass.deterministicSeverity).toBe('medium');

    const criticalBypass = evaluateStageOneGate({
      pixelDiffPct: 0.0,
      thresholdPct: 0.5,
      dimensionMismatch: false,
      domChanged: false,
      newConsoleErrors: 0,
      criticalNetworkFailures: 1,
      missingCriticalSelectors: [],
    });
    expect(criticalBypass.shouldCallVision).toBe(true);
    expect(criticalBypass.hasDeterministicCriticalError).toBe(true);
  });
});

import { createHash } from 'node:crypto';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

export interface DomSignatureInput {
  tagCounts: Record<string, number>;
  landmarkSelectorsPresent: string[];
  criticalBounds: Array<{ selector: string; x: number; y: number; width: number; height: number }>;
}

export interface PixelDiffResult {
  pixelDiffPct: number;
  diffPngBuffer: Buffer | null;
  dimensionMismatch: boolean;
}

export interface StageOneGateInput {
  pixelDiffPct: number;
  thresholdPct: number;
  dimensionMismatch: boolean;
  domChanged: boolean;
  newConsoleErrors: number;
  criticalNetworkFailures: number;
  missingCriticalSelectors: string[];
}

export interface StageOneGateResult {
  shouldCallVision: boolean;
  hasDeterministicCriticalError: boolean;
  reasons: string[];
}

/**
 * Computes a deterministic SHA-256 hash of canonicalized DOM structure and critical element geometry.
 * Text values and volatile attributes are excluded so dynamic copy updates do not trigger false structural diffs.
 */
export function computeDomHash(sig: DomSignatureInput): string {
  const sortedTags = Object.keys(sig.tagCounts)
    .sort()
    .map((k) => [k, sig.tagCounts[k] ?? 0]);
  const sortedLandmarks = [...sig.landmarkSelectorsPresent].sort();
  const sortedBounds = [...sig.criticalBounds]
    .sort((a, b) => a.selector.localeCompare(b.selector))
    .map((b) => ({
      selector: b.selector,
      // Bucket geometry to 4px increments to absorb sub-pixel font rasterization variance.
      x: Math.round(b.x / 4) * 4,
      y: Math.round(b.y / 4) * 4,
      width: Math.round(b.width / 4) * 4,
      height: Math.round(b.height / 4) * 4,
    }));

  const canonical = JSON.stringify({
    tags: sortedTags,
    landmarks: sortedLandmarks,
    bounds: sortedBounds,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Compares two PNG images with pixelmatch and returns the percentage of differing pixels.
 */
export function comparePngBuffers(baselinePng: Buffer, currentPng: Buffer): PixelDiffResult {
  const img1 = PNG.sync.read(baselinePng);
  const img2 = PNG.sync.read(currentPng);

  if (img1.width !== img2.width || img1.height !== img2.height) {
    return {
      pixelDiffPct: 100,
      diffPngBuffer: null,
      dimensionMismatch: true,
    };
  }

  const diff = new PNG({ width: img1.width, height: img1.height });
  const numDiffPixels = pixelmatch(
    img1.data,
    img2.data,
    diff.data,
    img1.width,
    img1.height,
    { threshold: 0.12 },
  );

  const totalPixels = img1.width * img1.height;
  const pixelDiffPct = totalPixels > 0 ? Number(((numDiffPixels / totalPixels) * 100).toFixed(3)) : 0;

  return {
    pixelDiffPct,
    diffPngBuffer: numDiffPixels > 0 ? PNG.sync.write(diff) : null,
    dimensionMismatch: false,
  };
}

/**
 * Stage 1 deterministic gate: skips Vision AI ($0 AI cost) when the page is unchanged and error-free.
 * Critical deterministic signals (console errors, failed critical assets, missing selectors, DOM shifts)
 * bypass the pixel threshold so subtle functional breakages are never silently ignored.
 */
export function evaluateStageOneGate(input: StageOneGateInput): StageOneGateResult {
  const reasons: string[] = [];

  if (input.dimensionMismatch) reasons.push('viewport_dimension_mismatch');
  if (input.pixelDiffPct > input.thresholdPct) reasons.push('pixel_diff_exceeded');
  if (input.domChanged) reasons.push('dom_structure_changed');
  if (input.newConsoleErrors > 0) reasons.push('new_console_errors');
  if (input.criticalNetworkFailures > 0) reasons.push('critical_network_failures');
  if (input.missingCriticalSelectors.length > 0) reasons.push('missing_critical_selectors');

  const hasDeterministicCriticalError =
    input.newConsoleErrors > 0 ||
    input.criticalNetworkFailures > 0 ||
    input.missingCriticalSelectors.length > 0;

  return {
    shouldCallVision: reasons.length > 0,
    hasDeterministicCriticalError,
    reasons,
  };
}

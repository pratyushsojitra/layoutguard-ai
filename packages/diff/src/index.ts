import { createHash } from 'node:crypto';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

export interface DomSignatureInput {
  tagCounts: Record<string, number>;
  landmarkSelectorsPresent: string[];
  criticalBounds: Array<{ selector: string; x: number; y: number; width: number; height: number }>;
  headingOutline?: string[];
  imageCount?: number;
  ctaCount?: number;
}

export interface LayoutFindingInput {
  code: 'horizontal_overflow' | 'broken_images' | 'clipped_cta' | 'small_tap_target';
  severity: 'critical' | 'high' | 'medium';
  message: string;
}

export interface PixelDiffResult {
  pixelDiffPct: number;
  diffPngBuffer: Buffer | null;
  dimensionMismatch: boolean;
  heightChanged: boolean;
}

export interface StageOneGateInput {
  pixelDiffPct: number;
  thresholdPct: number;
  dimensionMismatch: boolean;
  heightChanged?: boolean;
  domChanged: boolean;
  newConsoleErrors: number;
  criticalNetworkFailures: number;
  missingCriticalSelectors: string[];
  layoutIssues?: LayoutFindingInput[];
}

export interface StageOneGateResult {
  shouldCallVision: boolean;
  hasDeterministicCriticalError: boolean;
  deterministicSeverity: 'critical' | 'high' | 'medium' | 'low';
  reasons: string[];
}

function bucketCount(n: number): string {
  if (n <= 0) return '0';
  if (n <= 4) return '1-4';
  if (n <= 19) return '5-19';
  return '20+';
}

/**
 * Computes a deterministic SHA-256 hash of structural landmarks, heading outline,
 * bucketed media/CTA counts, and critical element geometry.
 * Volatile div/span counts from dynamic lists/ads are excluded to prevent false triggers.
 */
export function computeDomHash(sig: DomSignatureInput): string {
  const sortedLandmarks = [...sig.landmarkSelectorsPresent].sort();
  const headings = sig.headingOutline ?? [];
  const imgBucket = bucketCount(sig.imageCount ?? sig.tagCounts['img'] ?? 0);
  const ctaBucket = bucketCount(sig.ctaCount ?? sig.tagCounts['button'] ?? 0);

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
    landmarks: sortedLandmarks,
    headings,
    imgBucket,
    ctaBucket,
    bounds: sortedBounds,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

function padPngToHeight(src: PNG, targetHeight: number): PNG {
  if (src.height === targetHeight) return src;
  const out = new PNG({ width: src.width, height: targetHeight });
  out.data.fill(255);
  src.data.copy(out.data, 0, 0, src.data.length);
  return out;
}

/**
 * Compares two PNG images with pixelmatch.
 * When widths match and heights differ, pads the shorter image instead of returning 100% diff,
 * and sets heightChanged=true.
 */
export function comparePngBuffers(baselinePng: Buffer, currentPng: Buffer): PixelDiffResult {
  const raw1 = PNG.sync.read(baselinePng);
  const raw2 = PNG.sync.read(currentPng);

  if (raw1.width !== raw2.width) {
    return {
      pixelDiffPct: 100,
      diffPngBuffer: null,
      dimensionMismatch: true,
      heightChanged: raw1.height !== raw2.height,
    };
  }

  const heightChanged = raw1.height !== raw2.height;
  const targetHeight = Math.max(raw1.height, raw2.height);
  const img1 = padPngToHeight(raw1, targetHeight);
  const img2 = padPngToHeight(raw2, targetHeight);

  const diff = new PNG({ width: img1.width, height: targetHeight });
  const numDiffPixels = pixelmatch(
    img1.data,
    img2.data,
    diff.data,
    img1.width,
    targetHeight,
    { threshold: 0.12 },
  );

  const totalPixels = img1.width * targetHeight;
  const pixelDiffPct = totalPixels > 0 ? Number(((numDiffPixels / totalPixels) * 100).toFixed(3)) : 0;

  return {
    pixelDiffPct,
    diffPngBuffer: numDiffPixels > 0 ? PNG.sync.write(diff) : null,
    dimensionMismatch: false,
    heightChanged,
  };
}

const SEVERITY_RANK: Record<'low' | 'medium' | 'high' | 'critical', number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

function maxSeverity(
  a: 'low' | 'medium' | 'high' | 'critical',
  b: 'low' | 'medium' | 'high' | 'critical',
): 'low' | 'medium' | 'high' | 'critical' {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

/**
 * Stage 1 deterministic gate: skips Vision AI ($0 AI cost) when the page is unchanged and error-free.
 * Assigns tiered severity to deterministic signals (missing critical selector / 5xx / broken images / clipped CTA = critical;
 * horizontal overflow / height change = high; console error alone / small tap target = medium).
 */
export function evaluateStageOneGate(input: StageOneGateInput): StageOneGateResult {
  const reasons: string[] = [];
  let deterministicSeverity: 'critical' | 'high' | 'medium' | 'low' = 'low';

  if (input.dimensionMismatch) {
    reasons.push('viewport_dimension_mismatch');
    deterministicSeverity = maxSeverity(deterministicSeverity, 'high');
  }
  if (input.heightChanged) {
    reasons.push('height_changed');
    deterministicSeverity = maxSeverity(deterministicSeverity, 'high');
  }
  if (input.pixelDiffPct > input.thresholdPct) reasons.push('pixel_diff_exceeded');
  if (input.domChanged) reasons.push('dom_structure_changed');
  if (input.newConsoleErrors > 0) {
    reasons.push('new_console_errors');
    deterministicSeverity = maxSeverity(deterministicSeverity, 'medium');
  }
  if (input.criticalNetworkFailures > 0) {
    reasons.push('critical_network_failures');
    deterministicSeverity = maxSeverity(deterministicSeverity, 'critical');
  }
  if (input.missingCriticalSelectors.length > 0) {
    reasons.push('missing_critical_selectors');
    deterministicSeverity = maxSeverity(deterministicSeverity, 'critical');
  }

  for (const issue of input.layoutIssues ?? []) {
    reasons.push(`layout:${issue.code}`);
    deterministicSeverity = maxSeverity(deterministicSeverity, issue.severity);
  }

  const hasDeterministicCriticalError = deterministicSeverity === 'critical';

  return {
    shouldCallVision: reasons.length > 0,
    hasDeterministicCriticalError,
    deterministicSeverity,
    reasons,
  };
}

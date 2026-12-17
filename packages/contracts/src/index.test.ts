import { describe, expect, it } from 'vitest';
import { createPageSchema, signupSchema, visionFindingSchema } from './index.js';

describe('contracts schemas', () => {
  it('rejects unknown keys in strict schemas', () => {
    expect(
      signupSchema.safeParse({
        email: 'a@example.com',
        password: 'longpassword123',
        displayName: 'Alice',
        role: 'owner',
      }).success,
    ).toBe(false);

    expect(
      createPageSchema.safeParse({
        url: 'https://example.com',
        authorizedTarget: false,
      }).success,
    ).toBe(false);
  });

  it('validates VisionFinding schema strictly', () => {
    const valid = visionFindingSchema.safeParse({
      severity: 'high',
      category: 'overlap',
      isDynamicNoise: false,
      boundingRegion: { x: 10, y: 20, width: 100, height: 50 },
      humanSummary: 'Primary CTA overlaps mobile navigation bar',
      suggestedFix: 'Add z-index or top margin on mobile breakpoint',
      confidence: 0.92,
    });
    expect(valid.success).toBe(true);
  });
});

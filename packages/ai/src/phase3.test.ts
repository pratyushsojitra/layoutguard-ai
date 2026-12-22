import { describe, it, expect, vi, afterEach } from 'vitest';
import { GeminiVisionAnalyzer } from './index.js';

describe('Phase 3: GeminiVisionAnalyzer retry/backoff, size limit, and token usage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('retries on 429/5xx and records token usage via analyzeWithUsage', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return new Response('rate limited', { status: 429 });
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({ findings: [] }),
                    },
                  ],
                },
              },
            ],
            usageMetadata: {
              promptTokenCount: 1200,
              candidatesTokenCount: 85,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const analyzer = new GeminiVisionAnalyzer('test-key', 'gemini-2.5-flash', 5000, {
      maxRetries: 2,
      baseBackoffMs: 1,
    });
    const res = await analyzer.analyzeWithUsage({
      baselineImage: new Uint8Array([1, 2, 3]),
      currentImage: new Uint8Array([1, 2, 3]),
      viewport: { width: 1440, height: 900 },
      diagnostics: {
        newConsoleErrors: [],
        criticalNetworkFailures: [],
        domChanges: [],
        missingCriticalSelectors: [],
      },
    });

    expect(calls).toBe(2);
    expect(res.findings).toEqual([]);
    expect(res.usage.promptTokens).toBe(1200);
    expect(res.usage.completionTokens).toBe(85);
  });

  it('rejects oversized Gemini responses (> 256 KB)', async () => {
    const huge = 'x'.repeat(300 * 1024);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(huge, { status: 200 })),
    );

    const analyzer = new GeminiVisionAnalyzer('test-key', 'gemini-2.5-flash', 5000, {
      maxRetries: 0,
      maxResponseBytes: 256 * 1024,
    });
    await expect(
      analyzer.analyze({
        baselineImage: new Uint8Array([1]),
        currentImage: new Uint8Array([2]),
        viewport: { width: 1440, height: 900 },
        diagnostics: {
          newConsoleErrors: [],
          criticalNetworkFailures: [],
          domChanges: [],
          missingCriticalSelectors: [],
        },
      }),
    ).rejects.toThrow('gemini_response_too_large');
  });
});

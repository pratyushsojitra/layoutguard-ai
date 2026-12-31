import { describe, expect, it, vi } from 'vitest';
import { ApiClient, humanizeApiError, humanizeRunFailureCode } from './api.js';

describe('ApiClient', () => {
  it('attaches X-CSRF-Token on state-changing requests and omits on GET', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ data: { ok: true } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new ApiClient('http://localhost:3001');
    client.setCsrfToken('csrf-abc');

    await client.request('/v1/workspaces', { method: 'GET' });
    const getHeaders = new Headers((fetchMock.mock.calls[0] as [string, RequestInit])[1].headers);
    expect(getHeaders.get('X-CSRF-Token')).toBeNull();

    await client.request('/v1/workspaces', { method: 'POST', body: JSON.stringify({ name: 'A', slug: 'a' }) });
    const postHeaders = new Headers((fetchMock.mock.calls[1] as [string, RequestInit])[1].headers);
    expect(postHeaders.get('X-CSRF-Token')).toBe('csrf-abc');

    vi.unstubAllGlobals();
  });

  it('throws readable errors when backend returns non-JSON 503 or network error', async () => {
    const fetchMock = vi.fn(async () =>
      new Response('<html>503 Service Unavailable</html>', {
        status: 503,
        headers: { 'Content-Type': 'text/html' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const client = new ApiClient('http://localhost:3001');
    await expect(client.request('/v1/workspaces')).rejects.toThrow(
      /waking up|temporarily busy/i,
    );

    vi.unstubAllGlobals();
  });
});

describe('humanizeApiError & humanizeRunFailureCode', () => {
  it('translates cryptic API error codes into clear guidance', () => {
    expect(humanizeApiError(401, 'invalid_credentials', 'invalid_credentials')).toMatch(
      /Email or password is incorrect/i,
    );
    expect(humanizeApiError(403, 'csrf_invalid', 'csrf_invalid')).toMatch(/security token/i);
    expect(humanizeApiError(400, 'invalid_target_url', 'SSRF blocked')).toMatch(
      /private or local network/i,
    );
    expect(humanizeApiError(400, 'validation_error', 'url: Invalid url')).toBe(
      'Website URL: must be a valid URL starting with https://',
    );
  });

  it('translates check run failure codes into human-readable explanations', () => {
    expect(humanizeRunFailureCode(null)).toMatch(/Scan could not complete/i);
    expect(humanizeRunFailureCode('browser_timeout')).toMatch(/too long to load/i);
    expect(humanizeRunFailureCode('network_unreachable')).toMatch(/DNS or connection refused/i);
    expect(humanizeRunFailureCode('target_blocked')).toMatch(/SSRF security policy/i);
    expect(humanizeRunFailureCode('artifact_missing')).toMatch(/ephemeral storage/i);
    expect(humanizeRunFailureCode('custom_reason')).toBe(
      'Scan interrupted (custom reason). Try running the check again.',
    );
  });
});

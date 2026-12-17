import { describe, expect, it, vi } from 'vitest';
import { ApiClient } from './api.js';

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
});

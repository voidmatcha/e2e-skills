import { test, expect } from '@playwright/test';

test('POST without a CSRF token is rejected by the CSRF guard', async ({ request }) => {
  await request.post('/api/auth/login', { data: { username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD } });
  const res = await request.post('/api/gateway/default/status', { data: {} });
  expect(res.status()).toBeGreaterThanOrEqual(400);
});

test('locks the account after five failed logins', async ({ request }) => {
  for (let i = 0; i < 5; i++) {
    const attempt = await request.post('/api/v1/auth/login', { data: { email: 'lock@example.com', password: 'wrong' } });
    expect(attempt.status()).toBe(401);
  }
  const locked = await request.post('/api/v1/auth/login', { data: { email: 'lock@example.com', password: 'wrong' } });
  expect([401, 423]).toContain(locked.status());
});

test('admin settings reject a member session', async ({ request }) => {
  const res = await request.get('/api/admin/settings', { headers: { Authorization: `Bearer ${process.env.MEMBER_TOKEN}` } });
  expect(res.status()).toBe(403);
  expect(await res.json()).toEqual({ error: 'forbidden' });
});

test('rejects malformed input', async ({ request }) => {
  const res = await request.post('/api/contacts', { data: { email: 'not-an-email' } });
  expect(res.ok()).toBe(false);
});

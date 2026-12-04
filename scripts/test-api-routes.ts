import http from 'node:http';
import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import app from '../backend.js';
import { localFallbackStore } from '../server/localFallbackStore.js';
import { adminRiskStore, isProtectedAdminUser } from '../server/adminRiskStore.js';
import { getSupabaseConfig, isJwtKey } from '../src/services/supabaseService.js';
import { marketEngine } from '../server/marketEngine.js';
import { marketDataProvider, MarketDataProviderService } from '../src/services/marketDataProvider.js';

async function runTests() {
  console.log('--- Starting API Route & Auth Verification Tests ---');

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind server');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  console.log(`Test server running at ${baseUrl}`);

  let createdTestUserId: string | null = null;

  try {
    // Test 1: GET /api/health returns HTTP 200 and JSON with "DevOptions Backend"
    console.log('\n[Test 1] Testing GET /api/health...');
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.strictEqual(healthRes.status, 200, `Expected 200 but got ${healthRes.status}`);
    const healthContentType = healthRes.headers.get('content-type') || '';
    assert.ok(healthContentType.includes('application/json'), `Expected JSON content-type but got ${healthContentType}`);
    const healthData = await healthRes.json();
    assert.strictEqual(healthData.status, 'ok', `Expected status ok but got ${healthData.status}`);
    assert.strictEqual(healthData.service, 'DevOptions Backend', `Expected service 'DevOptions Backend' but got ${healthData.service}`);
    console.log('✓ GET /api/health verified:', healthData);

    // Test 2: GET /api route alias
    console.log('\n[Test 2] Testing GET /api alias...');
    const apiAliasRes = await fetch(`${baseUrl}/api`);
    assert.strictEqual(apiAliasRes.status, 200);
    const apiAliasData = await apiAliasRes.json();
    assert.strictEqual(apiAliasData.service, 'DevOptions Backend');
    console.log('✓ GET /api alias verified:', apiAliasData);

    // Test 3: API requests never return React HTML page
    console.log('\n[Test 3] Testing unknown /api route returns JSON 404, never HTML...');
    const unknownRes = await fetch(`${baseUrl}/api/non-existent-route`);
    assert.strictEqual(unknownRes.status, 404, `Expected 404 but got ${unknownRes.status}`);
    const unknownContentType = unknownRes.headers.get('content-type') || '';
    assert.ok(unknownContentType.includes('application/json'), `Expected JSON content-type but got ${unknownContentType}`);
    const unknownData = await unknownRes.json();
    assert.ok(unknownData.error, 'Expected error message in JSON response');
    assert.ok(!JSON.stringify(unknownData).includes('<!DOCTYPE html>'), 'Response must not contain HTML');
    console.log('✓ Unknown /api route returned JSON 404 (not HTML):', unknownData);

    // Test 4: POST /api/auth/login reaches Express handler and validates empty body
    console.log('\n[Test 4] Testing POST /api/auth/login validation...');
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '', password: '' }),
    });
    assert.strictEqual(loginRes.status, 400, `Expected 400 validation error but got ${loginRes.status}`);
    const loginContentType = loginRes.headers.get('content-type') || '';
    assert.ok(loginContentType.includes('application/json'), `Expected JSON content-type but got ${loginContentType}`);
    const loginData = await loginRes.json();
    assert.strictEqual(loginData.error, 'Email/Phone and password are required.');
    console.log('✓ POST /api/auth/login validation verified:', loginData);

    // Test 5: POST /api/auth/register reaches Express handler and validates invalid input
    console.log('\n[Test 5] Testing POST /api/auth/register validation...');
    const registerRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'invalid-email', password: 'short' }),
    });
    assert.strictEqual(registerRes.status, 400, `Expected 400 validation error but got ${registerRes.status}`);
    const registerContentType = registerRes.headers.get('content-type') || '';
    assert.ok(registerContentType.includes('application/json'), `Expected JSON content-type but got ${registerContentType}`);
    const registerData = await registerRes.json();
    assert.ok(registerData.error, 'Expected error message from registration handler');
    console.log('✓ POST /api/auth/register validation verified:', registerData);

    // Test 6: OPTIONS preflight request preserves HTTP methods and CORS
    console.log('\n[Test 6] Testing OPTIONS preflight request...');
    const optionsRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://devoptions-preview.vercel.app',
        'Access-Control-Request-Method': 'POST',
      },
    });
    assert.strictEqual(optionsRes.status, 204, `Expected 204 No Content but got ${optionsRes.status}`);
    const allowMethods = optionsRes.headers.get('access-control-allow-methods') || '';
    assert.ok(allowMethods.includes('POST'), `Expected POST in allowed methods, got ${allowMethods}`);
    assert.ok(allowMethods.includes('GET'), `Expected GET in allowed methods, got ${allowMethods}`);
    console.log('✓ OPTIONS preflight request verified. Allowed methods:', allowMethods);

    // Test 7: Full Sign-up -> /api/auth/me -> Logout -> Login (email + local phone) flow
    console.log('\n[Test 7] Testing full sign-up, session verification, logout, and login...');
    const uniqueSuffix = Date.now().toString().slice(-7);
    const testEmail = `testtrader_${uniqueSuffix}@example.com`;
    const testLocalPhone = `071${uniqueSuffix}`;
    const testPassword = 'TestPassword2026!';

    const signupRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: testEmail,
        phone: testLocalPhone,
        password: testPassword,
        confirmPassword: testPassword,
        fullName: 'Test Trader',
        country: 'Kenya',
      }),
    });
    const signupJson = await signupRes.json();
    assert.strictEqual(
      signupRes.status,
      201,
      `Expected 201 Created but got ${signupRes.status}: ${JSON.stringify(signupJson)}`
    );
    assert.ok(signupJson.token, 'Expected session token from registration');
    assert.ok(signupJson.user?.id, 'Expected user id from registration');
    assert.strictEqual(signupJson.user.phone, `+25471${uniqueSuffix}`, 'Expected Kenyan phone normalization to E.164');
    assert.strictEqual(signupJson.user.role, 'user', 'Expected newly registered account role to be user');
    createdTestUserId = signupJson.user.id;
    console.log('✓ Sign-up succeeded:', signupJson.user.email, signupJson.user.phone);

    // Verify /api/auth/me works with Bearer token
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${signupJson.token}` },
    });
    assert.strictEqual(meRes.status, 200, `Expected 200 from /api/auth/me but got ${meRes.status}`);
    const meJson = await meRes.json();
    assert.strictEqual(meJson.user?.id, createdTestUserId);

    // Standard users must be blocked from admin endpoints
    const adminRes = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: `Bearer ${signupJson.token}` },
    });
    assert.strictEqual(adminRes.status, 403, `Expected 403 for non-admin on /api/admin/overview but got ${adminRes.status}`);

    // Logout
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${signupJson.token}` },
    });
    assert.strictEqual(logoutRes.status, 200);

    // Login by email
    const emailLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: testEmail, password: testPassword }),
    });
    assert.strictEqual(emailLoginRes.status, 200, `Expected 200 from email login but got ${emailLoginRes.status}`);
    const emailLoginJson = await emailLoginRes.json();
    assert.ok(emailLoginJson.token, 'Expected session token on email login');

    // Login by local Kenyan phone format
    const phoneLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: testLocalPhone, password: testPassword }),
    });
    assert.strictEqual(phoneLoginRes.status, 200, `Expected 200 from phone login but got ${phoneLoginRes.status}`);
    const phoneLoginJson = await phoneLoginRes.json();
    assert.ok(phoneLoginJson.token, 'Expected session token on phone login');
    console.log('✓ Full sign-up -> /me -> RBAC check -> logout -> email & phone login verified!');

    // Test 8: Proxy cookies, repeated sign-in, session survival if sessions table cleared, and logout revocation
    console.log('\n[Test 8] Testing proxy headers, HTTPS iframe cookies, session survival, and logout revocation...');
    for (let i = 0; i < 18; i++) {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.10',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ identifier: testEmail, password: testPassword }),
      });
      assert.strictEqual(r.status, 200, `Expected 200 on repeated valid sign-in #${i + 1}, got ${r.status}`);
      if (i === 0) {
        const setCookie = r.headers.get('set-cookie') || '';
        assert.ok(setCookie.includes('SameSite=None'), `Expected SameSite=None on HTTPS proxy, got: ${setCookie}`);
        assert.ok(setCookie.includes('Secure'), `Expected Secure on HTTPS proxy, got: ${setCookie}`);
      }
    }

    // Simulate local session store wipe across container restart while keeping signed token
    localFallbackStore.deleteSessionsByUser(createdTestUserId!);
    const survivedMeRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${phoneLoginJson.token}` },
    });
    assert.strictEqual(survivedMeRes.status, 200, `Expected signed session to survive session-table wipe, got ${survivedMeRes.status}`);

    // Explicit logout must permanently revoke that signed token
    const revokeLogoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${phoneLoginJson.token}`,
        'X-Forwarded-Proto': 'https',
      },
    });
    assert.strictEqual(revokeLogoutRes.status, 200);
    const clearCookie = revokeLogoutRes.headers.get('set-cookie') || '';
    assert.ok(clearCookie.includes('Max-Age=0') && clearCookie.includes('SameSite=None'), `Expected matching clear cookie, got: ${clearCookie}`);

    const afterLogoutMeRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${phoneLoginJson.token}` },
    });
    assert.strictEqual(afterLogoutMeRes.status, 401, 'Logged-out token must be rejected even if signed');

    // Signing in again right after logout must always succeed
    const reloginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: testEmail, password: testPassword }),
    });
    assert.strictEqual(reloginRes.status, 200, 'Expected re-login after logout to succeed');
    const reloginJson = await reloginRes.json();
    assert.ok(reloginJson.token && reloginJson.expiresAt, 'Expected token and expiresAt from login');
    console.log('✓ Proxy cookies, repeated sign-in, restart survival, revocation, and re-login verified!');

    // Test 9: POST /api/auth/refresh and sliding refresh on GET /api/auth/me
    console.log('\n[Test 9] Testing /api/auth/refresh and sliding /api/auth/me...');
    const freshMeRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${reloginJson.token}` },
    });
    assert.strictEqual(freshMeRes.status, 200);
    const freshMeJson = await freshMeRes.json();
    assert.strictEqual(freshMeJson.refreshed, false, 'Fresh session should not immediately rotate on /me');
    assert.ok(typeof freshMeJson.expiresAt === 'number', 'Expected expiresAt from /api/auth/me');

    const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${reloginJson.token}` },
    });
    assert.strictEqual(refreshRes.status, 200, `Expected 200 from /api/auth/refresh, got ${refreshRes.status}`);
    const refreshJson = await refreshRes.json();
    assert.ok(refreshJson.token, 'Expected rotated token from /api/auth/refresh');
    assert.notStrictEqual(refreshJson.token, reloginJson.token, 'Refreshed token must be a newly issued token');
    assert.ok(refreshJson.expiresAt >= reloginJson.expiresAt, 'Refreshed expiresAt must extend session lifetime');

    // Simulate near-expiry session (< 3.5 days remaining) to verify sliding refresh on /api/auth/me
    const nearExpirySession = localFallbackStore.findSession(refreshJson.token);
    assert.ok(nearExpirySession, 'Expected refreshed session in localFallbackStore');
    nearExpirySession!.expires_at = Date.now() + 24 * 60 * 60 * 1000; // 1 day remaining
    const slidingMeRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${refreshJson.token}` },
    });
    assert.strictEqual(slidingMeRes.status, 200);
    const slidingMeJson = await slidingMeRes.json();
    assert.strictEqual(slidingMeJson.refreshed, true, 'Near-expiry session must auto-rotate on /api/auth/me');
    assert.ok(slidingMeJson.token && slidingMeJson.token !== refreshJson.token, 'Expected rotated token on sliding /me');

    // Verify invalid token refresh returns 401
    const invalidRefreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Authorization: 'Bearer invalid.token.value' },
    });
    assert.strictEqual(invalidRefreshRes.status, 401);
    console.log('✓ /api/auth/refresh and sliding /api/auth/me verified!');

    // Test 10: AuthClient session persistence, dual-storage healing, refresh, and state-change logging
    console.log('\n[Test 10] Testing AuthClient persistence, refresh, deduplication, and logging...');
    const createMemoryStorage = (): Storage => {
      const store = new Map<string, string>();
      return {
        get length() {
          return store.size;
        },
        clear() {
          store.clear();
        },
        getItem(k: string) {
          return store.has(k) ? store.get(k)! : null;
        },
        key(index: number) {
          return Array.from(store.keys())[index] ?? null;
        },
        removeItem(k: string) {
          store.delete(k);
        },
        setItem(k: string, v: string) {
          store.set(k, String(v));
        },
      };
    };

    const origWindow = (globalThis as any).window;
    const origFetch = globalThis.fetch;
    const mockLocal = createMemoryStorage();
    const mockSession = createMemoryStorage();
    const storageListeners = new Set<(ev: any) => void>();
    let simulatedFetchOverride: ((url: string, init?: RequestInit) => Promise<Response> | null) | null = null;

    (globalThis as any).window = {
      localStorage: mockLocal,
      sessionStorage: mockSession,
      addEventListener(type: string, cb: any) {
        if (type === 'storage') storageListeners.add(cb);
      },
      removeEventListener(type: string, cb: any) {
        if (type === 'storage') storageListeners.delete(cb);
      },
    };
    globalThis.fetch = ((input: any, init?: RequestInit) => {
      const rawUrl = typeof input === 'string' ? input : input?.url || String(input);
      if (simulatedFetchOverride) {
        const overridden = simulatedFetchOverride(rawUrl, init);
        if (overridden) return overridden;
      }
      const resolvedUrl = rawUrl.startsWith('/') ? `${baseUrl}${rawUrl}` : rawUrl;
      return origFetch(resolvedUrl, init);
    }) as typeof fetch;

    const { AuthClient } = await import('../src/services/authClient');
    let clientA: InstanceType<typeof AuthClient> | null = null;
    let clientB: InstanceType<typeof AuthClient> | null = null;
    let clientC: InstanceType<typeof AuthClient> | null = null;

    try {
      clientA = new AuthClient();
      const observedStates: Array<string | null> = [];
      clientA.subscribe((u) => {
        observedStates.push(u ? u.id : null);
      });

      await clientA.login({ identifier: testEmail, password: testPassword });
      assert.ok(clientA.isAuthenticated(), 'ClientA must be authenticated after login');
      const tokenAfterLogin = clientA.getToken();
      assert.ok(tokenAfterLogin, 'Expected token after login');
      assert.strictEqual(mockLocal.getItem('devoptions_auth_token'), tokenAfterLogin, 'Token must persist in localStorage');
      assert.strictEqual(mockSession.getItem('devoptions_auth_token'), tokenAfterLogin, 'Token must persist in sessionStorage');
      assert.ok(mockLocal.getItem('devoptions_auth_expires_at'), 'Expiry timestamp must persist');

      // Simulate localStorage cleared externally while sessionStorage backup survives (navigation / browser privacy cleanup)
      mockLocal.removeItem('devoptions_auth_token');
      mockLocal.removeItem('devoptions_auth_user');
      mockLocal.removeItem('devoptions_auth_expires_at');

      // Re-instantiate AuthClient (simulating full page reload / navigation)
      clientB = new AuthClient();
      assert.ok(clientB.isAuthenticated(), 'Session must heal from sessionStorage across reload');
      assert.strictEqual(clientB.getToken(), tokenAfterLogin, 'Healed token must match login token');
      assert.strictEqual(mockLocal.getItem('devoptions_auth_token'), tokenAfterLogin, 'localStorage must be healed from sessionStorage');

      // Concurrent fetchMe calls must deduplicate cleanly and NOT emit spurious re-renders when user is unchanged
      let notifyCountBeforeFetchMe = 0;
      clientB.subscribe(() => {
        notifyCountBeforeFetchMe += 1;
      });
      const [me1, me2] = await Promise.all([clientB.fetchMe(), clientB.fetchMe()]);
      assert.strictEqual(me1?.id, createdTestUserId);
      assert.strictEqual(me2?.id, createdTestUserId);
      assert.strictEqual(notifyCountBeforeFetchMe, 0, 'Routine fetchMe sync with unchanged user must not trigger unnecessary subscriber re-renders');

      // Transient HTTP 500 error during fetchMe / refresh must preserve session
      simulatedFetchOverride = (url: string) => {
        if (url === '/api/auth/me') {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'Temporary gateway error' }), {
              status: 502,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        }
        return null;
      };
      const transientMe = await clientB.fetchMe();
      assert.ok(transientMe && clientB.isAuthenticated(), 'Transient 502 must preserve session');
      simulatedFetchOverride = null;

      // Simulate 4 days passing so the 7-day token enters its < 3.5d proactive refresh window
      const origDateNow = Date.now;
      Date.now = () => origDateNow() + 4 * 24 * 60 * 60 * 1000;
      let tokenAfterProactiveRefresh: string | null = null;
      try {
        clientC = new AuthClient();
        const tokenBeforeProactiveRefresh = clientC.getToken();
        await clientC.getTrades();
        tokenAfterProactiveRefresh = clientC.getToken();
        assert.ok(
          tokenAfterProactiveRefresh && tokenAfterProactiveRefresh !== tokenBeforeProactiveRefresh,
          'Near-expiry session must proactively refresh token before authorized API request'
        );
        assert.strictEqual(
          mockLocal.getItem('devoptions_auth_token'),
          tokenAfterProactiveRefresh,
          'Proactively refreshed token must be persisted to localStorage'
        );
      } finally {
        Date.now = origDateNow;
      }

      // Simulate unexpected 401 on an authorized API call triggering automatic refresh + retry
      let forced401Once = false;
      simulatedFetchOverride = (url: string) => {
        if (url === '/api/user/trades' && !forced401Once) {
          forced401Once = true;
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'Token rotated' }), {
              status: 401,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        }
        return null;
      };
      const retriedTrades = await clientC!.getTrades();
      simulatedFetchOverride = null;
      assert.ok(Array.isArray(retriedTrades), '401 retry after refresh must seamlessly complete getTrades()');
      assert.ok(clientC!.isAuthenticated(), 'Session must remain authenticated after successful 401 refresh-retry');

      // Verify cross-tab StorageEvent sign-out propagates cleanly to clientB
      assert.ok(clientB.isAuthenticated(), 'ClientB should still be authenticated before cross-tab sign-out');
      mockLocal.removeItem('devoptions_auth_token');
      storageListeners.forEach((cb) =>
        cb({
          key: 'devoptions_auth_token',
          newValue: null,
          storageArea: mockLocal,
        })
      );
      assert.strictEqual(clientB.isAuthenticated(), false, 'Cross-tab sign-out StorageEvent must sign out clientB');

      // Re-restore mockLocal from clientC? No, clientC shares mockLocal, so verify logs on clientC first,
      // then re-login clientC cleanly to verify explicit logout API + clearing.
      await clientC!.login({ identifier: testEmail, password: testPassword });

      // Verify comprehensive auth state change logs (with masked tokens)
      const logs = clientC!.getAuthLogs();
      const eventNames = logs.map((l) => l.event);
      assert.ok(eventNames.includes('INIT_RESTORED'), 'Expected INIT_RESTORED log entry');
      assert.ok(eventNames.includes('TOKEN_REFRESH_START'), 'Expected TOKEN_REFRESH_START log entry');
      assert.ok(eventNames.includes('TOKEN_REFRESH_SUCCESS'), 'Expected TOKEN_REFRESH_SUCCESS log entry');
      assert.ok(eventNames.includes('UNAUTHORIZED_RETRY_REFRESH'), 'Expected UNAUTHORIZED_RETRY_REFRESH log entry');
      assert.ok(eventNames.includes('AUTH_STATE_CHANGED'), 'Expected AUTH_STATE_CHANGED log entry');
      assert.ok(
        clientB.getAuthLogs().some((l) => l.event === 'STORAGE_SYNC'),
        'Expected STORAGE_SYNC log entry on cross-tab StorageEvent'
      );
      assert.ok(
        !JSON.stringify(logs).includes(tokenAfterProactiveRefresh!),
        'Full raw session token must never appear unmasked in auth logs'
      );

      // Logout clears both storages cleanly and logs transition
      await clientC!.logout();
      assert.strictEqual(clientC!.isAuthenticated(), false, 'Client must be unauthenticated after logout');
      assert.strictEqual(mockLocal.getItem('devoptions_auth_token'), null);
      assert.strictEqual(mockSession.getItem('devoptions_auth_token'), null);
      const afterLogoutEvents = clientC!.getAuthLogs().map((l) => l.event);
      assert.ok(afterLogoutEvents.includes('LOGOUT_COMPLETE'), 'Expected LOGOUT_COMPLETE log entry');
      assert.ok(afterLogoutEvents.includes('SESSION_CLEARED'), 'Expected SESSION_CLEARED log entry');
      console.log('✓ AuthClient persistence, healing, proactive/401 refresh, deduplication, and logging verified!');
    } finally {
      clientA?.dispose();
      clientB?.dispose();
      clientC?.dispose();
      globalThis.fetch = origFetch;
      (globalThis as any).window = origWindow;
    }

    // Test 11: Exclusive Protected Admin Loss Protection (3 Consecutive, 5 Total, Max Loss, Concurrency, Demo & Real, Persistence, Non-Admin Isolation)
    console.log('\n[Test 11] Testing exclusive francisgraham admin risk protection rules...');
    assert.strictEqual(
      isProtectedAdminUser({ role: 'admin', email: 'francisgraham071@gmail.com' }),
      true,
      'francisgraham071@gmail.com admin must be protected'
    );
    assert.strictEqual(
      isProtectedAdminUser({ role: 'user', email: 'francisgraham071@gmail.com' }),
      false,
      'Non-admin user must not be treated as protected admin'
    );

    const adminSuffix = Date.now().toString().slice(-6);
    const ephemeralAdminId = `adm_risk_${adminSuffix}`;
    const ephemeralAdminEmail = `francisgraham_test_${adminSuffix}@example.com`;
    const ephemeralAdminPass = 'RiskTestPass2026!';
    const ephemeralSalt = crypto.randomBytes(16).toString('hex');
    const ephemeralHash = crypto.scryptSync(ephemeralAdminPass, ephemeralSalt, 64).toString('hex');

    localFallbackStore.insertUser({
      id: ephemeralAdminId,
      email: ephemeralAdminEmail,
      phone: `+254799${adminSuffix}`,
      password_hash: ephemeralHash,
      salt: ephemeralSalt,
      role: 'admin',
      email_verified: true,
      phone_verified: true,
      demo_balance: 10000,
      real_balance: 500,
      full_name: 'Francis Graham Test',
      country: 'Kenya',
      sound_enabled: true,
      theme: 'dark',
      created_at: Date.now(),
    });

    try {
      const admLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: ephemeralAdminEmail, password: ephemeralAdminPass }),
      });
      assert.strictEqual(admLoginRes.status, 200, 'Expected ephemeral protected admin login to succeed');
      const admToken = (await admLoginRes.json()).token as string;
      const admHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${admToken}`,
      };

      const makeTrade = (id: string, mode: 'demo' | 'real', stake: number) => ({
        id,
        symbol: 'R_100',
        contractType: 'CALL',
        stake,
        payoutRate: 0.95,
        potentialPayout: Number((stake * 1.95).toFixed(2)),
        entryTime: Date.now(),
        entryPrice: 1000.25,
        status: 'active',
        profitLoss: 0,
        mode,
        durationTicks: 1,
        remainingTicks: 1,
        ticksRecorded: [1000.25],
      });

      const settleTradeReq = async (tradeId: string, status: 'won' | 'lost', stake: number) => {
        const profitLoss = status === 'won' ? Number((stake * 0.95).toFixed(2)) : -stake;
        const r = await fetch(`${baseUrl}/api/user/trades/${encodeURIComponent(tradeId)}/settle`, {
          method: 'POST',
          headers: admHeaders,
          body: JSON.stringify({
            status,
            stake,
            profitLoss,
            exitPrice: status === 'won' ? 1001.1 : 999.4,
            exitTime: Date.now(),
            ticksRecorded: [1000.25, status === 'won' ? 1001.1 : 999.4],
          }),
        });
        assert.strictEqual(r.status, 200, `Expected 200 settling ${tradeId}, got ${r.status}`);
        return r.json();
      };

      // 11A: Start bot session with Max Loss = $20 -> 3 consecutive losses ($2 each) halts trading until manual restart
      const start1 = await fetch(`${baseUrl}/api/user/risk-protection/start`, {
        method: 'POST',
        headers: admHeaders,
        body: JSON.stringify({ maxLoss: 20, mode: 'demo' }),
      });
      assert.strictEqual(start1.status, 200);

      for (let i = 1; i <= 3; i++) {
        const tid = `adm_c_${adminSuffix}_${i}`;
        const p = await fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: admHeaders,
          body: JSON.stringify({ trade: makeTrade(tid, 'demo', 2), mode: 'demo' }),
        });
        assert.strictEqual(p.status, 201, `Trade ${i} of 3 should be allowed`);
        const s = await settleTradeReq(tid, 'lost', 2);
        if (i < 3) {
          assert.strictEqual(s.riskState.halted, false);
        } else {
          assert.strictEqual(s.riskState.consecutiveLosses, 3);
          assert.strictEqual(s.riskState.totalLosses, 3);
          assert.strictEqual(s.riskState.halted, true);
          assert.strictEqual(s.riskState.haltCode, 'MAX_CONSECUTIVE_LOSSES');
        }
      }

      // 4th trade blocked in BOTH demo and real modes while halted
      const blocked4Demo = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: admHeaders,
        body: JSON.stringify({ trade: makeTrade(`adm_c4d_${adminSuffix}`, 'demo', 2), mode: 'demo' }),
      });
      assert.strictEqual(blocked4Demo.status, 403, '4th trade after 3 consecutive losses must be blocked in demo');

      const blocked4Real = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: admHeaders,
        body: JSON.stringify({ trade: makeTrade(`adm_c4r_${adminSuffix}`, 'real', 2), mode: 'real' }),
      });
      assert.strictEqual(blocked4Real.status, 403, '4th trade after 3 consecutive losses must be blocked in real mode too');

      // Reload from disk (simulate server restart/refresh) -> lock & counters must persist
      adminRiskStore.reloadFromDiskForTests();
      const afterReloadRes = await fetch(`${baseUrl}/api/user/risk-protection`, { headers: admHeaders });
      const afterReloadJson = await afterReloadRes.json();
      assert.strictEqual(afterReloadJson.riskState.halted, true, 'Halt must survive server restart');
      assert.strictEqual(afterReloadJson.riskState.consecutiveLosses, 3);
      assert.strictEqual(afterReloadJson.riskState.totalLosses, 3);

      // 11B: Manual restart clears consecutiveLosses to 0, preserves totalLosses=3 & cumulativeLoss=$6, cannot inflate maxLoss
      const restart1 = await fetch(`${baseUrl}/api/user/risk-protection/start`, {
        method: 'POST',
        headers: admHeaders,
        body: JSON.stringify({ maxLoss: 500, mode: 'demo' }), // Attempt to inflate maxLoss must be capped to 20
      });
      assert.strictEqual(restart1.status, 200);
      const restart1Json = await restart1.json();
      assert.strictEqual(restart1Json.riskState.consecutiveLosses, 0, 'Manual restart resets consecutive losses');
      assert.strictEqual(restart1Json.riskState.totalLosses, 3, 'Manual restart must preserve totalLosses in period');
      assert.strictEqual(restart1Json.riskState.configuredMaxLoss, 20, 'Mid-period maxLoss must not inflate above $20');

      // Lose #4 ($2), then WIN ($2 -> +$1.90) resets consecutiveLosses to 0 while keeping totalLosses=4
      const tid4 = `adm_t4_${adminSuffix}`;
      assert.strictEqual(
        (await fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: admHeaders,
          body: JSON.stringify({ trade: makeTrade(tid4, 'demo', 2), mode: 'demo' }),
        })).status,
        201
      );
      await settleTradeReq(tid4, 'lost', 2);

      const tidWin = `adm_win_${adminSuffix}`;
      assert.strictEqual(
        (await fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: admHeaders,
          body: JSON.stringify({ trade: makeTrade(tidWin, 'demo', 2), mode: 'demo' }),
        })).status,
        201
      );
      const winSettled = await settleTradeReq(tidWin, 'won', 2);
      assert.strictEqual(winSettled.riskState.consecutiveLosses, 0, 'Winning trade must reset consecutiveLosses');
      assert.strictEqual(winSettled.riskState.totalLosses, 4, 'Winning trade must preserve totalLosses=4');

      // Concurrent flood test when 4 total losses already recorded: only 1 trade can reserve, 2nd concurrent trade MUST be rejected
      const concA = makeTrade(`adm_concA_${adminSuffix}`, 'demo', 2);
      const concB = makeTrade(`adm_concB_${adminSuffix}`, 'demo', 2);
      const [concResA, concResB] = await Promise.all([
        fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: admHeaders,
          body: JSON.stringify({ trade: concA, mode: 'demo' }),
        }),
        fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: admHeaders,
          body: JSON.stringify({ trade: concB, mode: 'demo' }),
        }),
      ]);
      const statuses = [concResA.status, concResB.status].sort();
      assert.deepStrictEqual(statuses, [201, 409], 'Concurrent guard must permit 1 and reject 2nd to prevent >5 total losses');

      // Settle the accepted 5th losing trade -> triggers MAX_TOTAL_LOSSES lock!
      const acceptedConcId = concResA.status === 201 ? concA.id : concB.id;
      const settle5 = await settleTradeReq(acceptedConcId, 'lost', 2);
      assert.strictEqual(settle5.riskState.totalLosses, 5);
      assert.strictEqual(settle5.riskState.halted, true);
      assert.strictEqual(settle5.riskState.haltCode, 'MAX_TOTAL_LOSSES');

      // Attempting manual Start after 5 total losses MUST be blocked (403) across restarts
      adminRiskStore.reloadFromDiskForTests();
      const blockedRestart5 = await fetch(`${baseUrl}/api/user/risk-protection/start`, {
        method: 'POST',
        headers: admHeaders,
        body: JSON.stringify({ maxLoss: 20, mode: 'demo' }),
      });
      assert.strictEqual(blockedRestart5.status, 403, 'Manual start must be blocked after 5 total losses');

      // Ordinary user must get 403 calling reset-period
      const nonAdminReset = await fetch(`${baseUrl}/api/user/risk-protection/reset-period`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${reloginJson.token}`,
        },
        body: JSON.stringify({ confirmReset: true }),
      });
      assert.strictEqual(nonAdminReset.status, 403, 'Ordinary user must not reset admin risk period');

      // Authorized admin period reset clears MAX_TOTAL_LOSSES lock cleanly
      const authReset = await fetch(`${baseUrl}/api/user/risk-protection/reset-period`, {
        method: 'POST',
        headers: admHeaders,
        body: JSON.stringify({ confirmReset: true, maxLoss: 10 }),
      });
      assert.strictEqual(authReset.status, 200, 'Protected admin period reset must succeed');
      const authResetJson = await authReset.json();
      assert.strictEqual(authResetJson.riskState.totalLosses, 0);
      assert.strictEqual(authResetJson.riskState.consecutiveLosses, 0);
      assert.strictEqual(authResetJson.riskState.halted, false);
      assert.strictEqual(authResetJson.riskState.configuredMaxLoss, 10);

      // 11C: Hard Max Loss Protection ($10 max loss)
      await fetch(`${baseUrl}/api/user/risk-protection/start`, {
        method: 'POST',
        headers: admHeaders,
        body: JSON.stringify({ maxLoss: 10, mode: 'demo' }),
      });
      // Stake $11 exceeds $10 remaining allowance -> rejected (403)
      const overStakeRes = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: admHeaders,
        body: JSON.stringify({ trade: makeTrade(`adm_over_${adminSuffix}`, 'demo', 11), mode: 'demo' }),
      });
      assert.strictEqual(overStakeRes.status, 403, 'Trade stake exceeding remaining loss allowance must be rejected');

      // Compliant $10 stake allowed, loses $10 -> hits cumulativeLoss = $10 -> MAX_LOSS_REACHED halt
      const maxTradeId = `adm_max_${adminSuffix}`;
      assert.strictEqual(
        (await fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: admHeaders,
          body: JSON.stringify({ trade: makeTrade(maxTradeId, 'demo', 10), mode: 'demo' }),
        })).status,
        201
      );
      const settledMax = await settleTradeReq(maxTradeId, 'lost', 10);
      assert.strictEqual(settledMax.riskState.cumulativeLoss, 10);
      assert.strictEqual(settledMax.riskState.halted, true);
      assert.strictEqual(settledMax.riskState.haltCode, 'MAX_LOSS_REACHED');

      // Also verify direct Real-mode gate enforcement in adminRiskStore when halted and when unhalted
      const directRealBlocked = await adminRiskStore.withUserLock(ephemeralAdminId, () =>
        adminRiskStore.validateAndReserveTradeLocked(
          { id: ephemeralAdminId, email: ephemeralAdminEmail, role: 'admin' },
          { id: `adm_real_blk_${adminSuffix}`, stake: 2 },
          'real'
        )
      );
      assert.strictEqual(directRealBlocked.allowed, false, 'Real mode trade must be blocked when admin is halted');

      // Reset period and verify ordinary user is completely unaffected by admin risk limits (can lose 6 times in a row)
      const normalHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reloginJson.token}`,
      };
      const normalRiskRes = await fetch(`${baseUrl}/api/user/risk-protection`, { headers: normalHeaders });
      const normalRiskJson = await normalRiskRes.json();
      assert.strictEqual(normalRiskJson.protected, false);
      assert.strictEqual(normalRiskJson.riskState, null);
      for (let i = 1; i <= 6; i++) {
        const uid = `usr_loss_${adminSuffix}_${i}`;
        const p = await fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: normalHeaders,
          body: JSON.stringify({ trade: makeTrade(uid, 'demo', 2), mode: 'demo' }),
        });
        assert.strictEqual(p.status, 201, `Ordinary user trade #${i} must never be blocked by admin limits`);
        const s = await fetch(`${baseUrl}/api/user/trades/${encodeURIComponent(uid)}/settle`, {
          method: 'POST',
          headers: normalHeaders,
          body: JSON.stringify({
            status: 'lost',
            stake: 2,
            profitLoss: -2,
            exitPrice: 999.1,
            exitTime: Date.now(),
            ticksRecorded: [1000.25, 999.1],
          }),
        });
        assert.strictEqual(s.status, 200);
      }
      console.log('✓ Exclusive admin risk protection (3 consecutive, 5 total, max loss, concurrency, persistence, period reset, Demo/Real, non-admin isolation) verified!');
    } finally {
      localFallbackStore.deleteUser(ephemeralAdminId);
      const riskPath = path.resolve(process.cwd(), 'data', 'admin-risk.json');
      if (fs.existsSync(riskPath)) {
        try {
          const raw = JSON.parse(fs.readFileSync(riskPath, 'utf-8'));
          if (raw?.states?.[ephemeralAdminId]) {
            delete raw.states[ephemeralAdminId];
            fs.writeFileSync(riskPath, JSON.stringify(raw, null, 2));
          }
        } catch {
          // ignore cleanup failure
        }
      }
    }

    // Test 12: Verify no user-visible simulation wording remains across active frontend UI components
    console.log('\n[Test 12] Scanning frontend UI modules for forbidden simulation wording...');
    const uiFilesToCheck = [
      'src/App.tsx',
      'src/data/syntheticMarkets.ts',
      'src/components/trading/TradeWorkspace.tsx',
      'src/components/trading/SimpleBotPanel.tsx',
      'src/components/trading/DemoTrading.tsx',
      'src/components/trading/MarketSelectorBar.tsx',
      'src/components/modals/ProviderSettingsModal.tsx',
      'src/components/modals/DepositModal.tsx',
      'src/components/modals/ProfileModal.tsx',
      'src/components/account/AccountPage.tsx',
      'src/components/dashboard/Dashboard.tsx',
      'src/components/settings/SettingsPage.tsx',
      'src/components/backtesting/BacktestEngine.tsx',
      'src/components/backtesting/MonteCarloSimulation.tsx',
      'src/components/common/DisclaimerBanner.tsx',
      'src/components/help/RiskDisclosure.tsx',
      'src/components/history/TradeHistory.tsx',
      'src/components/layout/Sidebar.tsx',
    ];
    for (const relPath of uiFilesToCheck) {
      const content = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf-8');
      assert.ok(
        !/simulated|simulation account|virtual balance|virtual demo|practice demo/i.test(content),
        `Unexpected simulation/virtual/practice wording found in ${relPath}`
      );
    }
    console.log('✓ Zero forbidden simulation wording found in active UI modules!');

    // Test 13: Vercel rewrite (__path) forwarding, concurrent registration race protection, and auth security hygiene
    console.log('\n[Test 13] Testing Vercel __path rewrites, concurrent registration race, case-insensitive login & secret hygiene...');
    const vercelHealthRes = await fetch(`${baseUrl}/api/index?__path=health`);
    assert.strictEqual(vercelHealthRes.status, 200, 'Expected /api/index?__path=health -> 200');
    const vercelHealthJson = await vercelHealthRes.json();
    assert.strictEqual(vercelHealthJson.service, 'DevOptions Backend');
    assert.ok(vercelHealthJson.database && typeof vercelHealthJson.database.mode === 'string', 'Expected safe database diagnostics in /api/health');

    const vercelSnapRes = await fetch(`${baseUrl}/api/index?__path=market/snapshot&symbol=R_100`);
    assert.strictEqual(vercelSnapRes.status, 200, 'Expected /api/index?__path=market/snapshot&symbol=R_100 -> 200');
    const vercelSnapJson = await vercelSnapRes.json();
    assert.strictEqual(vercelSnapJson.symbol, 'R_100');

    const raceSuffix = `${Date.now()}`.slice(-6);
    const raceEmail = `Concurrent.Trader.${raceSuffix}@Example.com`;
    const racePhone = `0722${raceSuffix}`;
    const racePass = 'RaceSafe2026!';
    const raceBody = JSON.stringify({
      fullName: 'Concurrent Trader',
      email: raceEmail,
      phone: racePhone,
      password: racePass,
      confirmPassword: racePass,
    });

    let raceCreatedId: string | null = null;
    try {
      // Simulate double-click / simultaneous duplicate registration requests via Vercel rewrite path
      const [raceResA, raceResB] = await Promise.all([
        fetch(`${baseUrl}/api/index?__path=auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: raceBody,
        }),
        fetch(`${baseUrl}/api/index?__path=auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: raceBody,
        }),
      ]);
      const statuses = [raceResA.status, raceResB.status].sort((a, b) => a - b);
      assert.deepStrictEqual(statuses, [201, 409], `Expected one 201 and one 409 for simultaneous duplicate registrations, got ${statuses}`);

      const winnerJson = raceResA.status === 201 ? await raceResA.json() : await raceResB.json();
      raceCreatedId = winnerJson.user?.id || null;
      assert.ok(raceCreatedId, 'Expected created user ID from winning registration');
      assert.strictEqual(winnerJson.user.email, raceEmail.toLowerCase(), 'Email must normalize to lowercase');

      // Security hygiene: never expose hashes, salts, or reset tokens
      const rawWinnerStr = JSON.stringify(winnerJson);
      assert.ok(!rawWinnerStr.includes('passwordHash') && !rawWinnerStr.includes('password_hash') && !rawWinnerStr.includes('"salt"'), 'Registration response must never expose password hashes or salts');

      // Duplicate email with different casing + different phone must return 409
      const dupEmailRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Duplicate Email',
          email: raceEmail.toUpperCase(),
          phone: `0733${raceSuffix}`,
          password: racePass,
          confirmPassword: racePass,
        }),
      });
      assert.strictEqual(dupEmailRes.status, 409, 'Case-insensitive duplicate email must return 409');

      // Duplicate phone with different email must return 409
      const dupPhoneRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Duplicate Phone',
          email: `other_${raceSuffix}@example.com`,
          phone: racePhone,
          password: racePass,
          confirmPassword: racePass,
        }),
      });
      assert.strictEqual(dupPhoneRes.status, 409, 'Duplicate phone must return 409');

      // Login via Vercel rewrite with mixed-case email
      const vercelLoginRes = await fetch(`${baseUrl}/api/index?__path=auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: `  ${raceEmail.toUpperCase()}  `, password: racePass }),
      });
      assert.strictEqual(vercelLoginRes.status, 200, 'Expected mixed-case email login via Vercel rewrite to succeed');
      const vercelLoginJson = await vercelLoginRes.json();
      assert.ok(vercelLoginJson.token);
      const rawLoginStr = JSON.stringify(vercelLoginJson);
      assert.ok(!rawLoginStr.includes('passwordHash') && !rawLoginStr.includes('password_hash') && !rawLoginStr.includes('"salt"'), 'Login response must never expose password hashes or salts');

      // Expired session returns 401 SESSION_EXPIRED and clears cookie
      const sessRow = localFallbackStore.findSession(vercelLoginJson.token);
      assert.ok(sessRow, 'Expected session in store');
      sessRow!.expires_at = Date.now() - 5000;
      const expiredMeRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${vercelLoginJson.token}` },
      });
      assert.strictEqual(expiredMeRes.status, 401, 'Expired session must return 401');
      const expiredMeJson = await expiredMeRes.json();
      assert.strictEqual(expiredMeJson.code, 'SESSION_EXPIRED');
      const clearExpiredCookie = expiredMeRes.headers.get('set-cookie') || '';
      assert.ok(clearExpiredCookie.includes('Max-Age=0'), 'Expired session must clear session cookie');

      // Logout without active token still succeeds gracefully and clears cookie
      const guestLogoutRes = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST' });
      assert.strictEqual(guestLogoutRes.status, 200);
      assert.ok((guestLogoutRes.headers.get('set-cookie') || '').includes('Max-Age=0'));
    } finally {
      if (raceCreatedId) {
        localFallbackStore.deleteUser(raceCreatedId);
      }
    }
    console.log('✓ Vercel __path rewrites, concurrency safety, duplicate checks, expired session clearing & secret hygiene verified!');

    // Test 14: Supabase key format & SUPABASE_SERVICE_ROLE_KEY alias detection
    console.log('\n[Test 14] Testing Supabase opaque vs JWT key detection and env alias support...');
    assert.strictEqual(isJwtKey('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig'), true);
    assert.strictEqual(isJwtKey('sb_secret_abcdef123456'), false);
    const prevSecret = process.env.SUPABASE_SECRET_KEY;
    const prevRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevUrl = process.env.SUPABASE_URL;
    try {
      delete process.env.SUPABASE_SECRET_KEY;
      process.env.SUPABASE_URL = ' https://demo-proj.supabase.co ';
      process.env.SUPABASE_SERVICE_ROLE_KEY = ' sb_secret_alias_test ';
      const cfg = getSupabaseConfig();
      assert.strictEqual(cfg.url, 'https://demo-proj.supabase.co');
      assert.strictEqual(cfg.secretKey, 'sb_secret_alias_test');
      assert.strictEqual(cfg.keyFormat, 'opaque');
    } finally {
      if (prevSecret === undefined) delete process.env.SUPABASE_SECRET_KEY;
      else process.env.SUPABASE_SECRET_KEY = prevSecret;
      if (prevRole === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevRole;
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
    }

    // Verify serverless production refuses ephemeral /tmp fallback when Supabase is unconfigured
    const prevVercel = process.env.VERCEL;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSupaUrl = process.env.SUPABASE_URL;
    const prevSupaKey = process.env.SUPABASE_SECRET_KEY;
    try {
      process.env.VERCEL = '1';
      process.env.NODE_ENV = 'production';
      delete process.env.SUPABASE_URL;
      delete process.env.SUPABASE_SECRET_KEY;
      const failLoudRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'missing@example.com', password: 'Password123!' }),
      });
      assert.strictEqual(failLoudRes.status, 503, 'Serverless production without Supabase must return 503 instead of /tmp fallback');
      const failLoudJson = await failLoudRes.json();
      assert.strictEqual(failLoudJson.code, 'DATABASE_UNAVAILABLE');
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSupaUrl !== undefined) process.env.SUPABASE_URL = prevSupaUrl;
      if (prevSupaKey !== undefined) process.env.SUPABASE_SECRET_KEY = prevSupaKey;
    }
    console.log('✓ Supabase key format detection, env alias support & serverless fail-loud 503 guard verified!');

    // Test 15: Vercel Node ESM compilation + raw node handler invocation (regression guard for 500 FUNCTION_INVOCATION_FAILED)
    console.log('\n[Test 15] Testing compiled Vercel serverless ESM entrypoint under plain Node...');
    const tmpCompileDir = path.join('/tmp', `devoptions-vercel-esm-check-${Date.now()}`);
    try {
      const tscBin = path.resolve(process.cwd(), 'node_modules/.bin/tsc');
      execFileSync(
        tscBin,
        [
          'api/index.ts',
          'api/[...path].ts',
          '--ignoreConfig',
          '--outDir',
          tmpCompileDir,
          '--module',
          'nodenext',
          '--moduleResolution',
          'nodenext',
          '--target',
          'es2022',
          '--esModuleInterop',
          '--skipLibCheck',
        ],
        { stdio: 'pipe' }
      );
      fs.writeFileSync(path.join(tmpCompileDir, 'package.json'), JSON.stringify({ type: 'module' }));
      const nodeModulesLink = path.join(tmpCompileDir, 'node_modules');
      if (!fs.existsSync(nodeModulesLink)) {
        fs.symlinkSync(path.resolve(process.cwd(), 'node_modules'), nodeModulesLink, 'dir');
      }
      const script = [
        "import http from 'node:http';",
        "import indexHandler from './api/index.js';",
        "import catchAllHandler from './api/[...path].js';",
        'const s1 = http.createServer(indexHandler);',
        'await new Promise((r) => s1.listen(0, r));',
        'const u1 = `http://127.0.0.1:${s1.address().port}/api/index?__path=health`;',
        'const r1 = await fetch(u1);',
        'const j1 = await r1.json();',
        's1.close();',
        'const s2 = http.createServer(catchAllHandler);',
        'await new Promise((r) => s2.listen(0, r));',
        'const u2 = `http://127.0.0.1:${s2.address().port}/api/health`;',
        'const r2 = await fetch(u2);',
        'const j2 = await r2.json();',
        's2.close();',
        'if (r1.status !== 200 || r2.status !== 200) throw new Error(`Bad status ${r1.status}/${r2.status}`);',
        'if (j1.service !== "DevOptions Backend" || j2.service !== "DevOptions Backend") throw new Error("Missing service JSON");',
        'console.log(JSON.stringify({ r1: r1.status, r2: r2.status, dbMode: j1.database?.mode }));',
      ].join('\n');
      const nodeOut = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: tmpCompileDir,
        env: { ...process.env, VERCEL: '1', NODE_ENV: 'production' },
        stdio: 'pipe',
      }).toString().trim();
      const parsedOut = JSON.parse(nodeOut);
      assert.strictEqual(parsedOut.r1, 200);
      assert.strictEqual(parsedOut.r2, 200);
      console.log('✓ Compiled Vercel ESM entrypoints booted and served /api/health under plain Node:', parsedOut);
    } finally {
      fs.rmSync(tmpCompileDir, { recursive: true, force: true });
    }

    // Test 16: Continuous SSE streaming (without global loop / serverless parity), no-store snapshot headers & client stall/offline fallback
    console.log('\n[Test 16] Testing continuous market stream (serverless parity), no-store snapshot headers & client watchdog fallback...');
    marketEngine.stopLoop();
    assert.strictEqual(marketEngine.isLoopActive(), false);

    const snapHeadersRes = await fetch(`${baseUrl}/api/market/snapshot?symbol=R_100`);
    assert.strictEqual(snapHeadersRes.status, 200);
    const snapCacheControl = snapHeadersRes.headers.get('cache-control') || '';
    assert.ok(snapCacheControl.includes('no-store'), `Expected Cache-Control no-store on snapshot, got ${snapCacheControl}`);

    // Verify /api/market/stream emits init + >= 2 live tick events even when global tick loop is off
    const sseController = new AbortController();
    const sseTimeout = setTimeout(() => sseController.abort(), 4500);
    const sseRes = await fetch(`${baseUrl}/api/market/stream`, { signal: sseController.signal });
    assert.strictEqual(sseRes.status, 200);
    const sseReader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';
    let tickCount = 0;
    try {
      while (tickCount < 2) {
        const { value, done } = await sseReader.read();
        if (value) {
          sseBuffer += decoder.decode(value, { stream: true });
          const matches = sseBuffer.match(/event: tick/g);
          tickCount = matches ? matches.length : 0;
        }
        if (done) break;
      }
    } catch (err: any) {
      if (err?.name !== 'AbortError') throw err;
    } finally {
      clearTimeout(sseTimeout);
      sseController.abort();
      try {
        await sseReader.cancel();
      } catch {
        // ignore abort cancel
      }
    }
    assert.ok(sseBuffer.includes('event: init'), 'Expected SSE stream to send init event');
    assert.ok(tickCount >= 2, `Expected >= 2 live SSE tick events without global timer, got ${tickCount}`);

    // Verify client MarketDataProviderService recovers from stalled OPEN EventSource & offline snapshots
    const prevGlobalWindow = (globalThis as any).window;
    const prevGlobalEventSource = (globalThis as any).EventSource;
    const prevGlobalFetch = globalThis.fetch;
    try {
      class StalledEventSource {
        static OPEN = 1;
        static CLOSED = 2;
        readyState = 1;
        onopen: (() => void) | null = null;
        onerror: (() => void) | null = null;
        addEventListener() {}
        close() {
          this.readyState = 2;
        }
      }
      (globalThis as any).window = {
        addEventListener() {},
        removeEventListener() {},
        localStorage: undefined,
      };
      (globalThis as any).EventSource = StalledEventSource;

      // Subcase A: Stalled SSE (OPEN, 0 ticks) -> falls back to live server snapshots
      let fakeEpoch = Math.floor(Date.now() / 1000) * 1000 - 10000;
      let fakeQuote = 6124.5;
      let simulateOffline = false;
      globalThis.fetch = (async () => {
        if (simulateOffline) {
          return new Response(JSON.stringify({ error: 'offline' }), { status: 503 });
        }
        fakeEpoch += 1000;
        fakeQuote = Number((fakeQuote + 1.25).toFixed(2));
        return new Response(
          JSON.stringify({
            symbol: 'R_100',
            currentQuote: fakeQuote,
            direction: 'up',
            lastDigit: Number(fakeQuote.toFixed(2).slice(-1)),
            lastTickEpoch: fakeEpoch,
            serverTime: Date.now(),
            ticks: [
              {
                epoch: fakeEpoch,
                quote: fakeQuote,
                symbol: 'R_100',
                direction: 'up',
                lastDigit: Number(fakeQuote.toFixed(2).slice(-1)),
              },
            ],
            candles: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const provider = new MarketDataProviderService({ autoStart: false });
      const receivedQuotes: number[] = [];
      const secondaryQuotes: number[] = [];
      const candleUpdates: number[] = [];
      const lateHistoryTicks: number[] = [];

      // Observer 1 throws -> must never break Observers 2, 3, 4
      const unsubThrowing = provider.subscribeToTicks(() => {
        throw new Error('Intentional observer failure');
      });
      // Observer 2 self-unsubscribes after first tick -> sibling observers keep receiving
      let unsubSelf: () => void = () => {};
      unsubSelf = provider.subscribeToTicks((t) => {
        secondaryQuotes.push(t.quote);
        unsubSelf();
      });
      const unsubTestTick = provider.subscribeToTicks((t) => receivedQuotes.push(t.quote));
      const unsubCandles = provider.subscribeToCandles((c) => candleUpdates.push(c.length));

      await provider.runWatchdogCycle();
      await provider.runWatchdogCycle();
      assert.ok(receivedQuotes.length >= 2, `Expected stalled-SSE watchdog polling to deliver >=2 ticks, got ${receivedQuotes.length}`);
      assert.strictEqual(secondaryQuotes.length, 1, 'Self-unsubscribing observer should receive exactly 1 tick');
      assert.notStrictEqual(receivedQuotes[0], receivedQuotes[receivedQuotes.length - 1], 'Poll fallback quotes must advance');
      assert.ok(candleUpdates.length >= 2, 'Concurrent candle observers must receive live candle updates');

      // Late concurrent observer subscribing to history receives cached ticks immediately via microtask
      const unsubLateHistory = provider.subscribeToHistory((_sym, ticks) => {
        lateHistoryTicks.push(ticks.length);
      });
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(lateHistoryTicks.length >= 1 && lateHistoryTicks[0] >= 2, 'Late history observer must receive cached ticks');
      assert.ok(provider.getHealthSnapshot().observers.total >= 3, 'Health snapshot must track active concurrent observers');

      // Subcase B: Backend becomes unavailable -> local continuity keeps ticks moving after 2 cycles
      simulateOffline = true;
      const beforeOfflineCount = receivedQuotes.length;
      await provider.runWatchdogCycle(); // stale #1
      await provider.runWatchdogCycle(); // stale #2 -> engages local continuity + emits tick
      await provider.runWatchdogCycle(); // local continuity tick
      assert.ok(
        receivedQuotes.length >= beforeOfflineCount + 2,
        `Expected local continuity fallback to keep advancing ticks when server offline (got ${receivedQuotes.length - beforeOfflineCount})`
      );

      // Subcase C: Custom WebSocket stale detection closes dead socket & triggers reconnect
      const prevGlobalWebSocket = (globalThis as any).WebSocket;
      const realDateNow = Date.now;
      try {
        let wsInstances = 0;
        let closedSockets = 0;
        class MockStaleWebSocket {
          static OPEN = 1;
          static CLOSED = 3;
          readyState = 1;
          onopen: (() => void) | null = null;
          onmessage: ((e: any) => void) | null = null;
          onerror: (() => void) | null = null;
          onclose: (() => void) | null = null;
          constructor(_url: string) {
            wsInstances += 1;
            queueMicrotask(() => this.onopen?.());
          }
          send() {}
          close() {
            if (this.readyState !== 3) {
              this.readyState = 3;
              closedSockets += 1;
            }
          }
        }
        (globalThis as any).WebSocket = MockStaleWebSocket;
        provider.configureProvider({ providerType: 'custom_ws', customWsUrl: 'wss://example.test/ws', reconnectIntervalMs: 25 });
        await new Promise((r) => setTimeout(r, 10));
        assert.strictEqual(wsInstances, 1, 'Expected initial custom WebSocket connection');

        // Advance Date.now past WS_STALE_THRESHOLD_MS (6000ms) -> watchdog closes stale socket & schedules reconnect
        Date.now = () => realDateNow() + 7500;
        await provider.runWatchdogCycle();
        Date.now = realDateNow;
        assert.strictEqual(closedSockets, 1, 'Expected watchdog to close stale WebSocket socket');

        await new Promise((r) => setTimeout(r, 50));
        assert.ok(wsInstances >= 2, `Expected stale WebSocket reconnect attempt, got ${wsInstances}`);
      } finally {
        Date.now = realDateNow;
        (globalThis as any).WebSocket = prevGlobalWebSocket;
      }

      unsubThrowing();
      unsubTestTick();
      unsubCandles();
      unsubLateHistory();
      provider.disconnect();
    } finally {
      (globalThis as any).window = prevGlobalWindow;
      (globalThis as any).EventSource = prevGlobalEventSource;
      globalThis.fetch = prevGlobalFetch;
    }
    console.log('✓ Serverless-parity SSE ticks, snapshot no-store headers, concurrent observers, stale WS/SSE reconnection & offline continuity verified!');

    // Test 17: Admin balance set/add/subtract & admin instant withdrawal ("Withdraw Confirmed") vs non-admin strict validation
    console.log('\n[Test 17] Testing admin Real balance manipulation and admin Withdraw Confirmed override...');
    const t17Suffix = `${Date.now()}`.slice(-6);
    const t17AdminId = `adm_bal_${t17Suffix}`;
    const t17AdminEmail = `adm_balance_${t17Suffix}@example.com`;
    const t17AdminPass = 'AdminBalPass2026!';
    const t17Salt = crypto.randomBytes(16).toString('hex');
    const t17Hash = crypto.scryptSync(t17AdminPass, t17Salt, 64).toString('hex');

    localFallbackStore.insertUser({
      id: t17AdminId,
      email: t17AdminEmail,
      phone: `+254788${t17Suffix}`,
      password_hash: t17Hash,
      salt: t17Salt,
      role: 'admin',
      email_verified: true,
      phone_verified: true,
      demo_balance: 10000,
      real_balance: 0,
      full_name: 'Admin Balance Test',
      country: 'Kenya',
      sound_enabled: true,
      theme: 'dark',
      created_at: Date.now(),
    });

    try {
      const t17Login = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: t17AdminEmail, password: t17AdminPass }),
      });
      assert.strictEqual(t17Login.status, 200);
      const t17AdminToken = (await t17Login.json()).token as string;
      const t17AdminHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${t17AdminToken}`,
      };
      const t17UserHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reloginJson.token}`,
      };

      // 17A: Admin sets own Real account balance to exact value ($1250.50), adds ($49.50 -> $1300), subtracts ($300 -> $1000), sets to $0
      const setRes = await fetch(`${baseUrl}/api/admin/users/${encodeURIComponent(t17AdminId)}/balance`, {
        method: 'POST',
        headers: t17AdminHeaders,
        body: JSON.stringify({ accountType: 'real', amount: 1250.5, operation: 'set' }),
      });
      assert.strictEqual(setRes.status, 200, 'Expected admin set real balance to succeed');
      const setJson = await setRes.json();
      assert.strictEqual(setJson.user.realBalance, 1250.5);

      const meAfterSet = await fetch(`${baseUrl}/api/auth/me`, { headers: t17AdminHeaders });
      assert.strictEqual((await meAfterSet.json()).user.realBalance, 1250.5);

      const addRes = await fetch(`${baseUrl}/api/admin/users/${encodeURIComponent(t17AdminId)}/balance`, {
        method: 'POST',
        headers: t17AdminHeaders,
        body: JSON.stringify({ accountType: 'real', amount: 49.5, operation: 'add' }),
      });
      assert.strictEqual(addRes.status, 200);
      assert.strictEqual((await addRes.json()).user.realBalance, 1300);

      const subRes = await fetch(`${baseUrl}/api/admin/users/${encodeURIComponent(t17AdminId)}/balance`, {
        method: 'POST',
        headers: t17AdminHeaders,
        body: JSON.stringify({ accountType: 'real', amount: 300, operation: 'subtract' }),
      });
      assert.strictEqual(subRes.status, 200);
      assert.strictEqual((await subRes.json()).user.realBalance, 1000);

      const setZeroRes = await fetch(`${baseUrl}/api/admin/users/${encodeURIComponent(t17AdminId)}/balance`, {
        method: 'POST',
        headers: t17AdminHeaders,
        body: JSON.stringify({ accountType: 'real', amount: 0, operation: 'set' }),
      });
      assert.strictEqual(setZeroRes.status, 200, 'Expected setting real balance to 0 to succeed');
      assert.strictEqual((await setZeroRes.json()).user.realBalance, 0);

      // Non-admin must receive 403 calling /api/admin/users/:id/balance
      const userAttemptSet = await fetch(`${baseUrl}/api/admin/users/${encodeURIComponent(t17AdminId)}/balance`, {
        method: 'POST',
        headers: t17UserHeaders,
        body: JSON.stringify({ accountType: 'real', amount: 5000, operation: 'set' }),
      });
      assert.strictEqual(userAttemptSet.status, 403, 'Non-admin must be blocked from manipulating balances');

      // 17B: Admin withdrawal with $0 balance & unset amount/destination MUST succeed with "Withdraw Confirmed"
      const adminUnsetWd = await fetch(`${baseUrl}/api/user/withdraw`, {
        method: 'POST',
        headers: t17AdminHeaders,
        body: JSON.stringify({ method: 'mpesa', phone: '' }),
      });
      assert.strictEqual(adminUnsetWd.status, 200, 'Admin withdraw with $0 balance and unset fields must succeed');
      const adminUnsetJson = await adminUnsetWd.json();
      assert.strictEqual(adminUnsetJson.status, 'confirmed');
      assert.strictEqual(adminUnsetJson.message, 'Withdraw Confirmed');
      assert.strictEqual(adminUnsetJson.realBalance, 0, 'Real balance should clamp safely at 0');

      // Admin sets real balance to $500 and withdraws $150 -> "Withdraw Confirmed" and realBalance becomes $350
      await fetch(`${baseUrl}/api/admin/users/${encodeURIComponent(t17AdminId)}/balance`, {
        method: 'POST',
        headers: t17AdminHeaders,
        body: JSON.stringify({ accountType: 'real', amount: 500, operation: 'set' }),
      });
      const adminFundedWd = await fetch(`${baseUrl}/api/user/withdraw`, {
        method: 'POST',
        headers: t17AdminHeaders,
        body: JSON.stringify({ amountUSD: 150, method: 'bank', bankName: '', accountNumber: '' }),
      });
      assert.strictEqual(adminFundedWd.status, 200);
      const adminFundedJson = await adminFundedWd.json();
      assert.strictEqual(adminFundedJson.status, 'confirmed');
      assert.strictEqual(adminFundedJson.message, 'Withdraw Confirmed');
      assert.strictEqual(adminFundedJson.realBalance, 350);

      // 17C: Ordinary user must still be blocked on missing phone (400) and insufficient balance (409)
      const userMissingPhoneWd = await fetch(`${baseUrl}/api/user/withdraw`, {
        method: 'POST',
        headers: t17UserHeaders,
        body: JSON.stringify({ amountUSD: 25, method: 'mpesa', phone: '' }),
      });
      assert.strictEqual(userMissingPhoneWd.status, 400, 'Ordinary user without phone must get 400');

      const userInsufficientWd = await fetch(`${baseUrl}/api/user/withdraw`, {
        method: 'POST',
        headers: t17UserHeaders,
        body: JSON.stringify({ amountUSD: 50, method: 'mpesa', phone: '254712345678' }),
      });
      assert.strictEqual(userInsufficientWd.status, 409, 'Ordinary user with $0 balance must get 409');
    } finally {
      localFallbackStore.deleteUser(t17AdminId);
    }
    console.log('✓ Admin Real balance manipulation, admin Withdraw Confirmed override & non-admin protections verified!');

    // Test 18: Live (Real) Account Bot & Scanner Execution + Settlement + Risk Enforcement
    console.log('\n[Test 18] Testing live (real) account automated bot trade placement, settlement & UI readiness...');
    const t18Suffix = `${Date.now()}`.slice(-6);
    const t18AdminId = `adm_realbot_${t18Suffix}`;
    const t18AdminEmail = `francisgraham_realbot_${t18Suffix}@example.com`;
    const t18Pass = 'RealBotTest2026!';
    const t18Salt = crypto.randomBytes(16).toString('hex');
    const t18Hash = crypto.scryptSync(t18Pass, t18Salt, 64).toString('hex');

    localFallbackStore.insertUser({
      id: t18AdminId,
      email: t18AdminEmail,
      phone: `+254777${t18Suffix}`,
      password_hash: t18Hash,
      salt: t18Salt,
      role: 'admin',
      email_verified: true,
      phone_verified: true,
      demo_balance: 10000,
      real_balance: 200,
      full_name: 'Real Bot Admin',
      country: 'Kenya',
      sound_enabled: true,
      theme: 'dark',
      created_at: Date.now(),
    });

    try {
      const t18Login = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: t18AdminEmail, password: t18Pass }),
      });
      assert.strictEqual(t18Login.status, 200);
      const t18Token = (await t18Login.json()).token as string;
      const t18Headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${t18Token}`,
      };

      // Start bot risk session explicitly in real mode
      const startRealBotRes = await fetch(`${baseUrl}/api/user/risk-protection/start`, {
        method: 'POST',
        headers: t18Headers,
        body: JSON.stringify({ maxLoss: 50, mode: 'real' }),
      });
      assert.strictEqual(startRealBotRes.status, 200);
      const startRealBotJson = await startRealBotRes.json();
      assert.strictEqual(startRealBotJson.riskState.activeMode, 'real');
      assert.strictEqual(startRealBotJson.riskState.botRunning, true);

      // Place real-mode automated bot trade ($10 stake, 0.95 payout -> potentialPayout $19.50)
      const realBotWinId = `bot_real_win_${t18Suffix}`;
      const placeRealWinRes = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: t18Headers,
        body: JSON.stringify({
          mode: 'real',
          trade: {
            id: realBotWinId,
            symbol: 'R_100',
            contractType: 'CALL',
            stake: 10,
            payoutRate: 0.95,
            potentialPayout: 19.5,
            entryTime: Date.now(),
            entryPrice: 6125.4,
            status: 'active',
            profitLoss: 0,
            mode: 'real',
            durationTicks: 5,
            remainingTicks: 5,
            ticksRecorded: [6125.4],
            botId: `bot_sess_${t18Suffix}`,
          },
        }),
      });
      assert.strictEqual(placeRealWinRes.status, 201, 'Real-account bot trade placement must succeed');
      const placeRealWinJson = await placeRealWinRes.json();
      assert.strictEqual(placeRealWinJson.balances.realBalance, 190, 'Real balance must deduct $10 stake');
      assert.strictEqual(placeRealWinJson.balances.demoBalance, 10000, 'Demo balance must remain untouched');

      // Settle as WIN -> realBalance credits +$19.50 -> $209.50
      const settleRealWinRes = await fetch(`${baseUrl}/api/user/trades/${encodeURIComponent(realBotWinId)}/settle`, {
        method: 'POST',
        headers: t18Headers,
        body: JSON.stringify({
          status: 'won',
          stake: 10,
          profitLoss: 9.5,
          exitPrice: 6128.9,
          exitTime: Date.now(),
          ticksRecorded: [6125.4, 6128.9],
        }),
      });
      assert.strictEqual(settleRealWinRes.status, 200);
      const settleRealWinJson = await settleRealWinRes.json();
      assert.strictEqual(settleRealWinJson.balances.realBalance, 209.5, 'Winning real bot trade must credit payout');

      // Duplicate settlement must return 409
      const dupSettleRes = await fetch(`${baseUrl}/api/user/trades/${encodeURIComponent(realBotWinId)}/settle`, {
        method: 'POST',
        headers: t18Headers,
        body: JSON.stringify({
          status: 'won',
          stake: 10,
          profitLoss: 9.5,
          exitPrice: 6128.9,
          exitTime: Date.now(),
          ticksRecorded: [6125.4, 6128.9],
        }),
      });
      assert.strictEqual(dupSettleRes.status, 409, 'Duplicate real settlement must be rejected with 409');

      // Place & settle LOST real-mode bot trade ($15 stake) -> realBalance becomes $194.50 and risk counter tracks loss
      const realBotLossId = `bot_real_loss_${t18Suffix}`;
      const placeRealLossRes = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: t18Headers,
        body: JSON.stringify({
          mode: 'real',
          trade: {
            id: realBotLossId,
            symbol: 'R_100',
            contractType: 'PUT',
            stake: 15,
            payoutRate: 0.95,
            potentialPayout: 29.25,
            entryTime: Date.now(),
            entryPrice: 6130.0,
            status: 'active',
            profitLoss: 0,
            mode: 'real',
            durationTicks: 5,
            remainingTicks: 5,
            ticksRecorded: [6130.0],
            botId: `bot_sess_${t18Suffix}`,
          },
        }),
      });
      assert.strictEqual(placeRealLossRes.status, 201);
      assert.strictEqual((await placeRealLossRes.json()).balances.realBalance, 194.5);

      const settleRealLossRes = await fetch(`${baseUrl}/api/user/trades/${encodeURIComponent(realBotLossId)}/settle`, {
        method: 'POST',
        headers: t18Headers,
        body: JSON.stringify({
          status: 'lost',
          stake: 15,
          profitLoss: -15,
          exitPrice: 6133.2,
          exitTime: Date.now(),
          ticksRecorded: [6130.0, 6133.2],
        }),
      });
      assert.strictEqual(settleRealLossRes.status, 200);
      const settleRealLossJson = await settleRealLossRes.json();
      assert.strictEqual(settleRealLossJson.balances.realBalance, 194.5);
      assert.strictEqual(settleRealLossJson.riskState.totalLosses, 1);
      assert.strictEqual(settleRealLossJson.riskState.cumulativeLoss, 5.5);

      // Ordinary user with $0 real balance attempting real-mode trade must get 409 Insufficient balance
      const ordinaryRealFailRes = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${reloginJson.token}`,
        },
        body: JSON.stringify({
          mode: 'real',
          trade: {
            id: `usr_real_fail_${t18Suffix}`,
            symbol: 'R_100',
            contractType: 'CALL',
            stake: 10,
            payoutRate: 0.95,
            potentialPayout: 19.5,
            entryTime: Date.now(),
            entryPrice: 6125.0,
            status: 'active',
            profitLoss: 0,
            mode: 'real',
            durationTicks: 5,
            remainingTicks: 5,
            ticksRecorded: [6125.0],
          },
        }),
      });
      assert.strictEqual(ordinaryRealFailRes.status, 409, 'Real trade exceeding real_balance must return 409');

      // Verify frontend bot & workspace components no longer contain Demo-only bot restrictions
      for (const relPath of [
        'src/components/trading/SimpleBotPanel.tsx',
        'src/components/trading/TradeWorkspace.tsx',
        'src/components/bots/TradingBotsPage.tsx',
      ]) {
        const src = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf-8');
        assert.ok(
          !/Switch to Demo account to run the automated bot|Automated bots are restricted to Demo mode/i.test(src),
          `Unexpected Demo-only bot block found in ${relPath}`
        );
      }
    } finally {
      localFallbackStore.deleteUser(t18AdminId);
      const riskPath = path.resolve(process.cwd(), 'data', 'admin-risk.json');
      if (fs.existsSync(riskPath)) {
        try {
          const raw = JSON.parse(fs.readFileSync(riskPath, 'utf-8'));
          if (raw?.states?.[t18AdminId]) {
            delete raw.states[t18AdminId];
            fs.writeFileSync(riskPath, JSON.stringify(raw, null, 2));
          }
        } catch {
          // ignore cleanup failure
        }
      }
    }
    console.log('✓ Live (real) account automated bot placement, settlement, balance accounting & UI readiness verified!');

    // Test 19: 50 Trades/Day Limit, $100 Max Loss Default & Admin Max 3 Consecutive Losses
    console.log('\n[Test 19] Testing 50 trades/day cap, $100 max loss default & admin 3 back-to-back loss enforcement...');
    const t19Suffix = `${Date.now()}`.slice(-6);
    const t19AdminId = `adm_limit50_${t19Suffix}`;
    const t19AdminEmail = `francisgraham_cap_${t19Suffix}@example.com`;
    const t19UserId = `usr_limit50_${t19Suffix}`;
    const t19UserEmail = `trader_cap_${t19Suffix}@example.com`;
    const t19Pass = 'CapLimitTest2026!';
    const t19Salt = crypto.randomBytes(16).toString('hex');
    const t19Hash = crypto.scryptSync(t19Pass, t19Salt, 64).toString('hex');

    localFallbackStore.insertUser({
      id: t19AdminId,
      email: t19AdminEmail,
      phone: `+254788${t19Suffix}`,
      password_hash: t19Hash,
      salt: t19Salt,
      role: 'admin',
      email_verified: true,
      phone_verified: true,
      demo_balance: 50000,
      real_balance: 5000,
      full_name: 'Cap Limit Admin',
      country: 'Kenya',
      sound_enabled: true,
      theme: 'dark',
      created_at: Date.now(),
    });

    localFallbackStore.insertUser({
      id: t19UserId,
      email: t19UserEmail,
      phone: `+254789${t19Suffix}`,
      password_hash: t19Hash,
      salt: t19Salt,
      role: 'user',
      email_verified: true,
      phone_verified: true,
      demo_balance: 50000,
      real_balance: 0,
      full_name: 'Cap Limit Trader',
      country: 'Kenya',
      sound_enabled: true,
      theme: 'dark',
      created_at: Date.now(),
    });

    try {
      const [admLogin19, usrLogin19] = await Promise.all([
        fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: t19AdminEmail, password: t19Pass }),
        }),
        fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: t19UserEmail, password: t19Pass }),
        }),
      ]);
      assert.strictEqual(admLogin19.status, 200);
      assert.strictEqual(usrLogin19.status, 200);
      const admHeaders19 = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${(await admLogin19.json()).token}`,
      };
      const usrHeaders19 = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${(await usrLogin19.json()).token}`,
      };

      // 19A: Default configuredMaxLoss is $100 and maxDailyTrades is 50
      const initRiskRes = await fetch(`${baseUrl}/api/user/risk-protection`, { headers: admHeaders19 });
      assert.strictEqual(initRiskRes.status, 200);
      const initRiskJson = await initRiskRes.json();
      assert.strictEqual(initRiskJson.riskState.configuredMaxLoss, 100, 'Default admin maxLoss must be $100');
      assert.strictEqual(initRiskJson.riskState.maxConsecutiveLosses, 3, 'Max consecutive losses must be 3');
      assert.strictEqual(initRiskJson.riskState.maxDailyTrades, 50, 'Max daily trades must be 50');
      assert.strictEqual(initRiskJson.riskState.dailyTradesCount, 0);

      // Starting without explicit maxLoss must also default to $100
      const startDefaultRes = await fetch(`${baseUrl}/api/user/risk-protection/start`, {
        method: 'POST',
        headers: admHeaders19,
        body: JSON.stringify({ mode: 'real' }),
      });
      assert.strictEqual(startDefaultRes.status, 200);
      const startDefaultJson = await startDefaultRes.json();
      assert.strictEqual(startDefaultJson.riskState.configuredMaxLoss, 100);

      const mkTrade19 = (id: string, mode: 'demo' | 'real', stake: number) => ({
        id,
        symbol: 'R_100',
        contractType: 'CALL',
        stake,
        payoutRate: 0.95,
        potentialPayout: Number((stake * 1.95).toFixed(2)),
        entryTime: Date.now(),
        entryPrice: 1200.5,
        status: 'active',
        profitLoss: 0,
        mode,
        durationTicks: 1,
        remainingTicks: 1,
        ticksRecorded: [1200.5],
      });

      // 19B: Place & win 48 trades, verify failed placement rollback does NOT burn slot #49
      for (let i = 1; i <= 48; i++) {
        const tid = `t19_adm_${t19Suffix}_${i}`;
        const p = await fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: admHeaders19,
          body: JSON.stringify({ trade: mkTrade19(tid, 'demo', 2), mode: 'demo' }),
        });
        assert.strictEqual(p.status, 201, `Admin trade #${i} should succeed`);
        const s = await fetch(`${baseUrl}/api/user/trades/${encodeURIComponent(tid)}/settle`, {
          method: 'POST',
          headers: admHeaders19,
          body: JSON.stringify({
            status: 'won',
            stake: 2,
            profitLoss: 1.9,
            exitPrice: 1201.0,
            exitTime: Date.now(),
            ticksRecorded: [1200.5, 1201.0],
          }),
        });
        assert.strictEqual(s.status, 200);
      }

      // 19B: Place & win 48 trades, then #49, then verify failed placement rollback does NOT burn slot #50
      const failRollbackRes = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: admHeaders19,
        body: JSON.stringify({ trade: mkTrade19(`t19_fail_${t19Suffix}`, 'real', 100), mode: 'real' }),
      });
      assert.strictEqual(failRollbackRes.status, 201); // #49 succeeds
      await fetch(`${baseUrl}/api/user/trades/${encodeURIComponent(`t19_fail_${t19Suffix}`)}/settle`, {
        method: 'POST',
        headers: admHeaders19,
        body: JSON.stringify({
          status: 'won',
          stake: 100,
          profitLoss: 95,
          exitPrice: 1201.2,
          exitTime: Date.now(),
          ticksRecorded: [1200.5, 1201.2],
        }),
      });

      // Lower real_balance to $10 AFTER settling #49 so a $20 real stake hits 409 Insufficient balance & rolls back slot #50
      localFallbackStore.updateUser(t19AdminId, { real_balance: 10 });
      const failBalanceRes = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: admHeaders19,
        body: JSON.stringify({ trade: mkTrade19(`t19_bal_fail_${t19Suffix}`, 'real', 20), mode: 'real' }),
      });
      assert.strictEqual(failBalanceRes.status, 409);
      const afterFailJson = await failBalanceRes.json();
      assert.strictEqual(afterFailJson.riskState.dailyTradesCount, 49, 'Failed placement must roll back daily slot');

      // Concurrent 50th vs 51st attempt when at 49/50: exactly 1 succeeds (201), 1 rejected (403)
      const c50a = mkTrade19(`t19_c50a_${t19Suffix}`, 'demo', 2);
      const c50b = mkTrade19(`t19_c50b_${t19Suffix}`, 'demo', 2);
      const [r50a, r50b] = await Promise.all([
        fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: admHeaders19,
          body: JSON.stringify({ trade: c50a, mode: 'demo' }),
        }),
        fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: admHeaders19,
          body: JSON.stringify({ trade: c50b, mode: 'demo' }),
        }),
      ]);
      const pairStatuses = [r50a.status, r50b.status].sort();
      assert.deepStrictEqual(pairStatuses, [201, 403], '50th trade succeeds (201) and 51st concurrent rejected (403)');

      // Settle the 50th trade -> halts with DAILY_TRADE_LIMIT
      const win50Id = r50a.status === 201 ? c50a.id : c50b.id;
      const settle50 = await (await fetch(`${baseUrl}/api/user/trades/${encodeURIComponent(win50Id)}/settle`, {
        method: 'POST',
        headers: admHeaders19,
        body: JSON.stringify({
          status: 'won',
          stake: 2,
          profitLoss: 1.9,
          exitPrice: 1201.0,
          exitTime: Date.now(),
          ticksRecorded: [1200.5, 1201.0],
        }),
      })).json();
      assert.strictEqual(settle50.riskState.dailyTradesCount, 50);
      assert.strictEqual(settle50.riskState.halted, true);
      assert.strictEqual(settle50.riskState.haltCode, 'DAILY_TRADE_LIMIT');

      // Period reset must NOT bypass the 50 trades/day cap
      const resetAfter50 = await fetch(`${baseUrl}/api/user/risk-protection/reset-period`, {
        method: 'POST',
        headers: admHeaders19,
        body: JSON.stringify({ confirmReset: true }),
      });
      assert.strictEqual(resetAfter50.status, 200);
      const blockedAfterReset50 = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: admHeaders19,
        body: JSON.stringify({ trade: mkTrade19(`t19_51_${t19Suffix}`, 'demo', 2), mode: 'demo' }),
      });
      assert.strictEqual(blockedAfterReset50.status, 403, '51st trade same day must stay blocked even after period reset');

      // Simulate next UTC day rollover -> daily count resets to 0 & admin 3-consecutive-loss check still works
      const riskPath = path.resolve(process.cwd(), 'data', 'admin-risk.json');
      const diskRisk = JSON.parse(fs.readFileSync(riskPath, 'utf-8'));
      diskRisk.states[t19AdminId].dailyTradeDate = '2020-01-01';
      fs.writeFileSync(riskPath, JSON.stringify(diskRisk, null, 2));
      adminRiskStore.reloadFromDiskForTests();

      const nextDayRiskRes = await fetch(`${baseUrl}/api/user/risk-protection`, { headers: admHeaders19 });
      const nextDayRiskJson = await nextDayRiskRes.json();
      assert.strictEqual(nextDayRiskJson.riskState.dailyTradesCount, 0, 'Daily trade count must reset on new UTC day');
      assert.strictEqual(nextDayRiskJson.riskState.halted, false, 'DAILY_TRADE_LIMIT halt must clear on new UTC day');

      // Lose 3 consecutive times on admin account -> 4th back-to-back trade blocked
      for (let lossIdx = 1; lossIdx <= 3; lossIdx++) {
        const lid = `t19_loss3_${t19Suffix}_${lossIdx}`;
        const lp = await fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: admHeaders19,
          body: JSON.stringify({ trade: mkTrade19(lid, 'demo', 5), mode: 'demo' }),
        });
        assert.strictEqual(lp.status, 201);
        await fetch(`${baseUrl}/api/user/trades/${encodeURIComponent(lid)}/settle`, {
          method: 'POST',
          headers: admHeaders19,
          body: JSON.stringify({
            status: 'lost',
            stake: 5,
            profitLoss: -5,
            exitPrice: 1199.1,
            exitTime: Date.now(),
            ticksRecorded: [1200.5, 1199.1],
          }),
        });
      }
      const blocked4thLoss = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: admHeaders19,
        body: JSON.stringify({ trade: mkTrade19(`t19_loss4_${t19Suffix}`, 'demo', 5), mode: 'demo' }),
      });
      assert.strictEqual(blocked4thLoss.status, 403, 'Admin must not take more than 3 consecutive losses');

      // 19C: Ordinary user is also capped at 50 trades/day (from separate client IP)
      const usrHeaders19Cap = { ...usrHeaders19, 'X-Forwarded-For': '203.0.113.50' };
      for (let ui = 1; ui <= 50; ui++) {
        const up = await fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: usrHeaders19Cap,
          body: JSON.stringify({ trade: mkTrade19(`t19_usr_${t19Suffix}_${ui}`, 'demo', 1), mode: 'demo' }),
        });
        assert.strictEqual(up.status, 201, `Ordinary user trade #${ui} of 50 should succeed`);
      }
      const usrBlocked51 = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: usrHeaders19Cap,
        body: JSON.stringify({ trade: mkTrade19(`t19_usr_${t19Suffix}_51`, 'demo', 1), mode: 'demo' }),
      });
      assert.strictEqual(usrBlocked51.status, 403, 'Ordinary user 51st trade same day must be rejected');
      const usrBlockedJson = await usrBlocked51.json();
      assert.strictEqual(usrBlockedJson.code, 'DAILY_TRADE_LIMIT');
    } finally {
      localFallbackStore.deleteUser(t19AdminId);
      localFallbackStore.deleteUser(t19UserId);
      const riskPath = path.resolve(process.cwd(), 'data', 'admin-risk.json');
      if (fs.existsSync(riskPath)) {
        try {
          const raw = JSON.parse(fs.readFileSync(riskPath, 'utf-8'));
          if (raw?.states?.[t19AdminId]) {
            delete raw.states[t19AdminId];
            fs.writeFileSync(riskPath, JSON.stringify(raw, null, 2));
          }
        } catch {
          // ignore cleanup failure
        }
      }
    }
    console.log('✓ 50 trades/day limit, $100 default Max Loss & admin 3 back-to-back loss enforcement verified!');

    // Test 20: Admin Console Admin Guard Relocation & Editable Guard Parameters
    console.log('\n[Test 20] Testing Admin Console Admin Guard configurable parameters & dynamic enforcement...');
    const t20Suffix = `${Date.now()}`.slice(-6);
    const t20AdminId = `adm_guard_${t20Suffix}`;
    const t20AdminEmail = `francisgraham_guard_${t20Suffix}@example.com`;
    const t20Pass = 'GuardParams2026!';
    const t20Salt = crypto.randomBytes(16).toString('hex');
    const t20Hash = crypto.scryptSync(t20Pass, t20Salt, 64).toString('hex');

    localFallbackStore.insertUser({
      id: t20AdminId,
      email: t20AdminEmail,
      phone: `+254766${t20Suffix}`,
      password_hash: t20Hash,
      salt: t20Salt,
      role: 'admin',
      email_verified: true,
      phone_verified: true,
      demo_balance: 50000,
      real_balance: 5000,
      full_name: 'Guard Config Admin',
      country: 'Kenya',
      sound_enabled: true,
      theme: 'dark',
      created_at: Date.now(),
    });

    try {
      const t20Login = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: t20AdminEmail, password: t20Pass }),
      });
      assert.strictEqual(t20Login.status, 200);
      const t20Headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${(await t20Login.json()).token}`,
      };

      // Non-admin user must receive 403 on POST /api/admin/risk-protection/parameters
      const nonAdminParamRes = await fetch(`${baseUrl}/api/admin/risk-protection/parameters`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${reloginJson.token}`,
        },
        body: JSON.stringify({ maxConsecutiveLosses: 10, maxDailyTrades: 200 }),
      });
      assert.strictEqual(nonAdminParamRes.status, 403, 'Non-admin must be blocked from updating Admin Guard parameters');

      // Invalid parameter bounds must return 400
      const invalidParamRes = await fetch(`${baseUrl}/api/admin/risk-protection/parameters`, {
        method: 'POST',
        headers: t20Headers,
        body: JSON.stringify({ maxConsecutiveLosses: 0, maxDailyTrades: 50 }),
      });
      assert.strictEqual(invalidParamRes.status, 400, 'Invalid Guard parameters must return 400');

      // Customize parameters: maxConsecutiveLosses=2, maxTotalLosses=4, maxDailyTrades=3, maxLoss=40
      const updateParamRes = await fetch(`${baseUrl}/api/admin/risk-protection/parameters`, {
        method: 'POST',
        headers: t20Headers,
        body: JSON.stringify({
          maxConsecutiveLosses: 2,
          maxTotalLosses: 4,
          maxDailyTrades: 3,
          maxLoss: 40,
        }),
      });
      assert.strictEqual(updateParamRes.status, 200);
      const updateParamJson = await updateParamRes.json();
      assert.strictEqual(updateParamJson.riskState.maxConsecutiveLosses, 2);
      assert.strictEqual(updateParamJson.riskState.maxTotalLosses, 4);
      assert.strictEqual(updateParamJson.riskState.maxDailyTrades, 3);
      assert.strictEqual(updateParamJson.riskState.configuredMaxLoss, 40);

      // Reload from disk -> custom parameters must persist
      adminRiskStore.reloadFromDiskForTests();
      const reloadedParamJson = await (
        await fetch(`${baseUrl}/api/user/risk-protection`, { headers: t20Headers })
      ).json();
      assert.strictEqual(reloadedParamJson.riskState.maxConsecutiveLosses, 2);
      assert.strictEqual(reloadedParamJson.riskState.maxDailyTrades, 3);
      assert.strictEqual(reloadedParamJson.riskState.configuredMaxLoss, 40);

      const mkTrade20 = (id: string, stake: number) => ({
        id,
        symbol: 'R_100',
        contractType: 'CALL',
        stake,
        payoutRate: 0.95,
        potentialPayout: Number((stake * 1.95).toFixed(2)),
        entryTime: Date.now(),
        entryPrice: 1500.25,
        status: 'active',
        profitLoss: 0,
        mode: 'demo',
        durationTicks: 1,
        remainingTicks: 1,
        ticksRecorded: [1500.25],
      });

      // Lose 2 consecutive times -> halts immediately with MAX_CONSECUTIVE_LOSSES at custom limit 2
      for (let i = 1; i <= 2; i++) {
        const tid = `t20_loss_${t20Suffix}_${i}`;
        const pr = await fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: t20Headers,
          body: JSON.stringify({ trade: mkTrade20(tid, 5), mode: 'demo' }),
        });
        assert.strictEqual(pr.status, 201);
        const sr = await (
          await fetch(`${baseUrl}/api/user/trades/${encodeURIComponent(tid)}/settle`, {
            method: 'POST',
            headers: t20Headers,
            body: JSON.stringify({
              status: 'lost',
              stake: 5,
              profitLoss: -5,
              exitPrice: 1499.1,
              exitTime: Date.now(),
              ticksRecorded: [1500.25, 1499.1],
            }),
          })
        ).json();
        if (i === 2) {
          assert.strictEqual(sr.riskState.halted, true);
          assert.strictEqual(sr.riskState.haltCode, 'MAX_CONSECUTIVE_LOSSES');
        }
      }

      // Raise maxConsecutiveLosses to 4 -> halt clears and 3rd trade succeeds, then hits maxDailyTrades=3!
      const raiseStreakRes = await fetch(`${baseUrl}/api/admin/risk-protection/parameters`, {
        method: 'POST',
        headers: t20Headers,
        body: JSON.stringify({ maxConsecutiveLosses: 4 }),
      });
      assert.strictEqual(raiseStreakRes.status, 200);
      const raiseStreakJson = await raiseStreakRes.json();
      assert.strictEqual(raiseStreakJson.riskState.halted, false);
      assert.strictEqual(raiseStreakJson.riskState.maxConsecutiveLosses, 4);

      const thirdTid = `t20_win3_${t20Suffix}`;
      const p3 = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: t20Headers,
        body: JSON.stringify({ trade: mkTrade20(thirdTid, 5), mode: 'demo' }),
      });
      assert.strictEqual(p3.status, 201, 'Raising streak limit must unblock 3rd trade');
      const s3 = await (
        await fetch(`${baseUrl}/api/user/trades/${encodeURIComponent(thirdTid)}/settle`, {
          method: 'POST',
          headers: t20Headers,
          body: JSON.stringify({
            status: 'won',
            stake: 5,
            profitLoss: 4.75,
            exitPrice: 1501.4,
            exitTime: Date.now(),
            ticksRecorded: [1500.25, 1501.4],
          }),
        })
      ).json();
      assert.strictEqual(s3.riskState.halted, true, '3rd trade must halt on custom maxDailyTrades=3');
      assert.strictEqual(s3.riskState.haltCode, 'DAILY_TRADE_LIMIT');

      // Raise maxDailyTrades to 10 -> unblocks 4th trade!
      const raiseDailyRes = await fetch(`${baseUrl}/api/admin/risk-protection/parameters`, {
        method: 'POST',
        headers: t20Headers,
        body: JSON.stringify({ maxDailyTrades: 10 }),
      });
      assert.strictEqual(raiseDailyRes.status, 200);
      assert.strictEqual((await raiseDailyRes.json()).riskState.halted, false);

      const p4 = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: t20Headers,
        body: JSON.stringify({ trade: mkTrade20(`t20_tr4_${t20Suffix}`, 5), mode: 'demo' }),
      });
      assert.strictEqual(p4.status, 201, 'Raising maxDailyTrades to 10 must permit 4th trade');

      // Verify Admin Guard UI lives in AdminPortalModal and not SimpleBotPanel
      const adminPortalSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/modals/AdminPortalModal.tsx'),
        'utf-8'
      );
      const botPanelSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/trading/SimpleBotPanel.tsx'),
        'utf-8'
      );
      assert.ok(adminPortalSrc.includes('Admin Guard Parameters'), 'AdminPortalModal must include editable Admin Guard Parameters');
      assert.ok(adminPortalSrc.includes('Save Guard Parameters'), 'AdminPortalModal must include Save Guard Parameters action');
      assert.ok(!botPanelSrc.includes('Admin Risk Guard'), 'SimpleBotPanel must not render inline Admin Risk Guard box');
    } finally {
      localFallbackStore.deleteUser(t20AdminId);
      const riskPath = path.resolve(process.cwd(), 'data', 'admin-risk.json');
      if (fs.existsSync(riskPath)) {
        try {
          const raw = JSON.parse(fs.readFileSync(riskPath, 'utf-8'));
          if (raw?.states?.[t20AdminId]) {
            delete raw.states[t20AdminId];
            fs.writeFileSync(riskPath, JSON.stringify(raw, null, 2));
          }
        } catch {
          // ignore cleanup failure
        }
      }
    }
    console.log('✓ Admin Console Admin Guard relocation & editable guard parameters verified!');

    // Test 21: Smooth Trade Placement (Decimal Stake Rounding, 409 Balance Sync, Stale Reservation Pruning)
    console.log('\n[Test 21] Testing smooth trade placement, decimal stake rounding & stale reservation pruning...');
    const t21Suffix = `${Date.now()}`.slice(-6);
    const t21AdminId = `adm_smooth_${t21Suffix}`;
    const t21AdminEmail = `francisgraham_smooth_${t21Suffix}@example.com`;
    const t21Pass = 'SmoothTrade2026!';
    const t21Salt = crypto.randomBytes(16).toString('hex');
    const t21Hash = crypto.scryptSync(t21Pass, t21Salt, 64).toString('hex');

    localFallbackStore.insertUser({
      id: t21AdminId,
      email: t21AdminEmail,
      phone: `+254777${t21Suffix}`,
      password_hash: t21Hash,
      salt: t21Salt,
      role: 'admin',
      email_verified: true,
      phone_verified: true,
      demo_balance: 500,
      real_balance: 5,
      full_name: 'Smooth Trade Admin',
      country: 'Kenya',
      sound_enabled: true,
      theme: 'dark',
      created_at: Date.now(),
    });

    try {
      const t21Login = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: t21AdminEmail, password: t21Pass }),
      });
      assert.strictEqual(t21Login.status, 200);
      const t21Token = (await t21Login.json()).token;
      const t21Headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${t21Token}`,
        'X-Forwarded-For': '203.0.113.77',
      };

      // 21A: All tricky fractional stakes (including legacy 1-cent payout rounding drift) place & settle smoothly
      const fractionalStakes = [0.75, 1.1, 2.25, 3.5, 5.25, 6.5, 7.75];
      for (const st of fractionalStakes) {
        const legacyProfit = Number((st * 0.95).toFixed(2));
        const legacyPayout = Number((st + legacyProfit).toFixed(2));
        const expectedPayout = Number((st * 1.95).toFixed(2));
        const tid = `t21_frac_${st.toString().replace('.', '_')}_${t21Suffix}`;

        const pr = await fetch(`${baseUrl}/api/user/trades/place`, {
          method: 'POST',
          headers: t21Headers,
          body: JSON.stringify({
            trade: {
              id: tid,
              symbol: 'R_100',
              contractType: 'CALL',
              stake: st,
              payoutRate: 0.95,
              potentialPayout: legacyPayout,
              entryTime: Date.now(),
              entryPrice: 1520.42,
              status: 'active',
              profitLoss: 0,
              mode: 'demo',
              durationTicks: 1,
              remainingTicks: 1,
              ticksRecorded: [1520.42],
            },
            mode: 'demo',
          }),
        });
        assert.strictEqual(pr.status, 201, `Fractional stake $${st} (legacy payout ${legacyPayout}) must place with 201`);
        const prJson = await pr.json();
        assert.strictEqual(prJson.trade.potentialPayout, expectedPayout, 'Server must normalize potentialPayout to authoritative 2-decimal product');

        const sr = await fetch(`${baseUrl}/api/user/trades/${encodeURIComponent(tid)}/settle`, {
          method: 'POST',
          headers: t21Headers,
          body: JSON.stringify({
            status: 'won',
            stake: st,
            profitLoss: Number((expectedPayout - st).toFixed(2)),
            exitPrice: 1522.1,
            exitTime: Date.now(),
            ticksRecorded: [1520.42, 1522.1],
          }),
        });
        assert.strictEqual(sr.status, 200, `Fractional stake $${st} must settle cleanly`);
      }

      // 21B: Insufficient balance returns authoritative balances in 409 response for immediate UI resync
      const lowBalRes = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: t21Headers,
        body: JSON.stringify({
          trade: {
            id: `t21_lowbal_${t21Suffix}`,
            symbol: 'R_100',
            contractType: 'CALL',
            stake: 25,
            payoutRate: 0.95,
            potentialPayout: Number((25 * 1.95).toFixed(2)),
            entryTime: Date.now(),
            entryPrice: 1520.42,
            status: 'active',
            profitLoss: 0,
            mode: 'real',
            durationTicks: 1,
            remainingTicks: 1,
            ticksRecorded: [1520.42],
          },
          mode: 'real',
        }),
      });
      assert.strictEqual(lowBalRes.status, 409, 'Exceeding real balance must return 409');
      const lowBalJson = await lowBalRes.json();
      assert.ok(lowBalJson.balances && typeof lowBalJson.balances.realBalance === 'number', '409 response must return current balances');
      assert.strictEqual(lowBalJson.balances.realBalance, 5);

      // 21C: Stale orphaned activeTradeStakes (> 10 min old) auto-prune instead of permanently locking admin
      const riskPath = path.resolve(process.cwd(), 'data', 'admin-risk.json');
      const rawDisk = JSON.parse(fs.readFileSync(riskPath, 'utf-8'));
      const staleTime = Date.now() - 15 * 60 * 1000;
      rawDisk.states[t21AdminId].activeTradeStakes = {
        [`orphan_1_${t21Suffix}`]: { stake: 5, mode: 'demo', isBot: true, reservedAt: staleTime },
        [`orphan_2_${t21Suffix}`]: { stake: 5, mode: 'demo', isBot: true, reservedAt: staleTime },
        [`orphan_3_${t21Suffix}`]: { stake: 5, mode: 'demo', isBot: true, reservedAt: staleTime },
      };
      fs.writeFileSync(riskPath, JSON.stringify(rawDisk, null, 2));
      adminRiskStore.reloadFromDiskForTests();

      const afterPruneRes = await fetch(`${baseUrl}/api/user/trades/place`, {
        method: 'POST',
        headers: t21Headers,
        body: JSON.stringify({
          trade: {
            id: `t21_after_prune_${t21Suffix}`,
            symbol: 'R_100',
            contractType: 'PUT',
            stake: 5,
            payoutRate: 0.95,
            potentialPayout: 9.75,
            entryTime: Date.now(),
            entryPrice: 1519.0,
            status: 'active',
            profitLoss: 0,
            mode: 'demo',
            durationTicks: 1,
            remainingTicks: 1,
            ticksRecorded: [1519.0],
          },
          mode: 'demo',
        }),
      });
      assert.strictEqual(afterPruneRes.status, 201, 'Stale orphaned reservations must auto-prune and allow new trades');
      const afterPruneJson = await afterPruneRes.json();
      assert.strictEqual(afterPruneJson.riskState.activeOpenStake, 5, 'Only the fresh trade reservation should remain active');
    } finally {
      localFallbackStore.deleteUser(t21AdminId);
      const riskPath = path.resolve(process.cwd(), 'data', 'admin-risk.json');
      if (fs.existsSync(riskPath)) {
        try {
          const raw = JSON.parse(fs.readFileSync(riskPath, 'utf-8'));
          if (raw?.states?.[t21AdminId]) {
            delete raw.states[t21AdminId];
            fs.writeFileSync(riskPath, JSON.stringify(raw, null, 2));
          }
        } catch {
          // ignore cleanup failure
        }
      }
    }
    console.log('✓ Smooth trade placement, decimal rounding normalization, 409 balance sync & stale reservation pruning verified!');

    console.log('\n========================================');
    console.log('All API, Auth, Risk Protection & UI tests PASSED!');
    console.log('========================================\n');
  } finally {
    marketDataProvider.disconnect();
    if (createdTestUserId) {
      localFallbackStore.deleteUser(createdTestUserId);
    }
    server.close();
  }
}

runTests().catch((err) => {
  console.error('\n❌ Test failed:', err);
  process.exit(1);
});

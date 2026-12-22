import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { createApiRouter, validateLogoDataUrl } from '../server/api.ts';
import {
  DEFAULT_TRIAL_LOGIN_ID,
  DEFAULT_TRIAL_PASSWORD,
  runtimeConfig,
  validateSupabaseProjectUrl,
} from '../server/runtimeConfig.ts';
import { formatOwnerSeedSql } from '../shared/supabaseSetup.ts';
import {
  clearSupabaseRepoCache,
  decimalToScaledInt,
  mgToPg,
  paiseToPg,
  pgToMg,
  pgToPaise,
  probeSupabaseDatabase,
  rateScaledToPg,
  scaledIntToDecimal,
  toPgUuid,
} from '../server/supabaseRepo.ts';

const CONFIG_PATH = path.resolve(process.cwd(), '.data', 'silverdesk-runtime.json');

function startTestServer() {
  const app = express();
  app.use('/api', createApiRouter());
  return new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Unexpected server address');
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function jsonReq(baseUrl: string, p: string, init: RequestInit = {}) {
  const res = await fetch(`${baseUrl}${p}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

test('AUTH-1: validateSupabaseProjectUrl enforces HTTPS and blocks local/private hosts', () => {
  assert.equal(validateSupabaseProjectUrl('').ok, false);
  assert.equal(validateSupabaseProjectUrl('not-a-url').ok, false);
  assert.equal(validateSupabaseProjectUrl('http://abcd1234.supabase.co').ok, false);
  assert.equal(validateSupabaseProjectUrl('https://user:pass@abcd1234.supabase.co').ok, false);
  assert.equal(validateSupabaseProjectUrl('https://localhost:5432').ok, false);
  assert.equal(validateSupabaseProjectUrl('https://127.0.0.1').ok, false);
  assert.equal(validateSupabaseProjectUrl('https://10.0.0.5').ok, false);
  assert.equal(validateSupabaseProjectUrl('https://172.16.1.1').ok, false);
  assert.equal(validateSupabaseProjectUrl('https://192.168.1.10').ok, false);
  assert.equal(validateSupabaseProjectUrl('https://169.254.169.254/latest/meta-data').ok, false);

  const good = validateSupabaseProjectUrl('https://myprojectref.supabase.co///');
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.cleanUrl, 'https://myprojectref.supabase.co');
    assert.equal(good.host, 'myprojectref.supabase.co');
  }
});

test('AUTH-2: Trial login, password change validation, persistence, and Supabase disconnect guards', async () => {
  const hadExisting = fs.existsSync(CONFIG_PATH);
  const originalContent = hadExisting ? fs.readFileSync(CONFIG_PATH, 'utf8') : null;
  const { server, baseUrl } = await startTestServer();

  try {
    // 1. Fresh session advertises trial login and never exposes password
    const s0 = await jsonReq(baseUrl, '/api/session');
    assert.equal(s0.status, 200);
    assert.equal(s0.body.configured, true);
    assert.equal(s0.body.trialLoginAvailable, true);
    assert.equal(s0.body.authenticated, false);
    assert.equal('password' in s0.body, false);
    assert.equal('passwordHash' in s0.body, false);

    // 2. Wrong password rejected
    const badLogin = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ loginId: DEFAULT_TRIAL_LOGIN_ID, password: 'wrongpassword' }),
    });
    assert.equal(badLogin.status, 401);

    // 3. Default trial login succeeds
    const goodLogin = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ loginId: DEFAULT_TRIAL_LOGIN_ID, password: DEFAULT_TRIAL_PASSWORD }),
    });
    assert.equal(goodLogin.status, 200);
    assert.equal(goodLogin.body.ok, true);
    const token = String(goodLogin.body.sessionToken || '');
    assert.ok(token.length >= 32);

    const authHeaders = { Authorization: `Bearer ${token}` };

    // 4. Password change validation rules
    const shortPw = await jsonReq(baseUrl, '/api/settings/password', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        currentPassword: DEFAULT_TRIAL_PASSWORD,
        newPassword: 'short',
        confirmPassword: 'short',
      }),
    });
    assert.equal(shortPw.status, 400);

    const mismatchPw = await jsonReq(baseUrl, '/api/settings/password', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        currentPassword: DEFAULT_TRIAL_PASSWORD,
        newPassword: 'NewStrongPassword123',
        confirmPassword: 'DifferentPassword123',
      }),
    });
    assert.equal(mismatchPw.status, 400);

    const wrongCurrPw = await jsonReq(baseUrl, '/api/settings/password', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        currentPassword: 'incorrect-current',
        newPassword: 'NewStrongPassword123',
        confirmPassword: 'NewStrongPassword123',
      }),
    });
    assert.equal(wrongCurrPw.status, 401);

    // 5. Real password change updates state & clears default-password hint
    const changed = await jsonReq(baseUrl, '/api/settings/password', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        currentPassword: DEFAULT_TRIAL_PASSWORD,
        newPassword: 'MyNewPassword!2026',
        confirmPassword: 'MyNewPassword!2026',
      }),
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.ok, true);
    assert.equal(changed.body.usingDefaultPassword, false);

    // Verify session no longer exposes trialLoginId once password changed
    const sAfterPw = await jsonReq(baseUrl, '/api/session', { headers: authHeaders });
    assert.equal(sAfterPw.body.usingDefaultPassword, false);
    assert.equal(sAfterPw.body.trialLoginId, undefined);

    // Old password now fails; new password works
    const oldLogin = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ loginId: DEFAULT_TRIAL_LOGIN_ID, password: DEFAULT_TRIAL_PASSWORD }),
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ loginId: DEFAULT_TRIAL_LOGIN_ID, password: 'MyNewPassword!2026' }),
    });
    assert.equal(newLogin.status, 200);
    assert.equal(newLogin.body.ok, true);

    // 6. Save a simulated server-side connection record directly via store to verify zero-secret exposure & logout persistence
    const fakePubKey = 'sb_publishable_secret_never_return_1234567890';
    const fakeSrvKey = 'sb_service_role_secret_never_return_9876543210';
    runtimeConfig.saveSupabaseConnection({
      url: 'https://verifyref.supabase.co',
      publishableKey: fakePubKey,
      serviceKey: fakeSrvKey,
      safeHost: 'verifyref.supabase.co',
    });

    const sbStatus = await jsonReq(baseUrl, '/api/settings/supabase', { headers: authHeaders });
    assert.equal(sbStatus.status, 200);
    assert.equal(sbStatus.body.connected, true);
    assert.equal(sbStatus.body.projectHost, 'verifyref.supabase.co');
    assert.equal(sbStatus.body.publishableKeyConfigured, true);
    assert.equal(sbStatus.body.serviceRoleKeyConfigured, true);
    const serialized = JSON.stringify(sbStatus.body);
    assert.equal(serialized.includes(fakePubKey), false);
    assert.equal(serialized.includes(fakeSrvKey), false);

    // 7. Sign out clears login session but NEVER disconnects Supabase
    const logout = await jsonReq(baseUrl, '/api/auth/logout', {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(logout.status, 200);

    const afterLogoutSession = await jsonReq(baseUrl, '/api/session');
    assert.equal(afterLogoutSession.body.authenticated, false);
    assert.equal(afterLogoutSession.body.supabaseConnected, true);
    assert.equal(afterLogoutSession.body.supabaseHost, 'verifyref.supabase.co');

    // Re-login with new password
    const token2 = String(newLogin.body.sessionToken || '');
    const authHeaders2 = { Authorization: `Bearer ${token2}` };

    // 8. Disconnect requires explicit confirm: true
    const noConfirm = await jsonReq(baseUrl, '/api/settings/supabase/disconnect', {
      method: 'POST',
      headers: authHeaders2,
      body: JSON.stringify({}),
    });
    assert.equal(noConfirm.status, 400);
    assert.equal(runtimeConfig.getSavedSupabaseConnection()?.safeHost, 'verifyref.supabase.co');

    const withConfirm = await jsonReq(baseUrl, '/api/settings/supabase/disconnect', {
      method: 'POST',
      headers: authHeaders2,
      body: JSON.stringify({ confirm: true }),
    });
    assert.equal(withConfirm.status, 200);
    assert.equal(withConfirm.body.connected, false);
    assert.equal(runtimeConfig.getSavedSupabaseConnection(), null);
    assert.equal(runtimeConfig.isDisconnectedByUser(), true);

    // 9. Reject bad Supabase connect URL via HTTP
    const badConnect = await jsonReq(baseUrl, '/api/settings/supabase/connect', {
      method: 'POST',
      headers: authHeaders2,
      body: JSON.stringify({
        projectUrl: 'http://localhost:54321',
        publishableKey: 'sb_publishable_fake_key_1234567890',
      }),
    });
    assert.equal(badConnect.status, 400);
  } finally {
    server.close();
    // Restore exact original runtime config file and reload singleton state cleanly
    if (hadExisting && originalContent !== null) {
      fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true, mode: 0o700 });
      fs.writeFileSync(CONFIG_PATH, originalContent, { mode: 0o600 });
    } else if (fs.existsSync(CONFIG_PATH)) {
      fs.unlinkSync(CONFIG_PATH);
    }
  }
});

test('AUTH-3: SQL setup scripts endpoint, safe owner seed substitution, and secret-free env template', async () => {
  const hadExisting = fs.existsSync(CONFIG_PATH);
  const originalContent = hadExisting ? fs.readFileSync(CONFIG_PATH, 'utf8') : null;
  const { server, baseUrl } = await startTestServer();

  try {
    // 1. Unauthenticated request blocked
    const unauth = await jsonReq(baseUrl, '/api/settings/supabase/sql-scripts');
    assert.equal(unauth.status, 401);

    // 2. Owner login fetches all 6 SQL scripts (works both standalone and after AUTH-2)
    let login = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ loginId: DEFAULT_TRIAL_LOGIN_ID, password: DEFAULT_TRIAL_PASSWORD }),
    });
    if (login.status === 401) {
      login = await jsonReq(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ loginId: DEFAULT_TRIAL_LOGIN_ID, password: 'MyNewPassword!2026' }),
      });
    }
    assert.equal(login.status, 200);
    const token = String(login.body.sessionToken || '');

    const res = await jsonReq(baseUrl, '/api/settings/supabase/sql-scripts', {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    assert.equal(Array.isArray(res.body.scripts), true);
    assert.equal(res.body.scripts.length, 6);

    const ids = res.body.scripts.map((s: { id: string }) => s.id);
    assert.deepEqual(ids, [
      '001_schema',
      '002_rls',
      '003_rpc',
      '004_whatsapp',
      '005_storage',
      '006_owner_seed',
    ]);

    const byId = new Map<string, { sql: string }>(
      res.body.scripts.map((s: { id: string; sql: string }) => [s.id, s])
    );
    assert.match(byId.get('001_schema')!.sql, /create table if not exists public\.workspaces/i);
    assert.match(byId.get('002_rls')!.sql, /enable row level security/i);
    assert.match(byId.get('003_rpc')!.sql, /sd_next_tx_ref/i);
    assert.match(byId.get('004_whatsapp')!.sql, /whatsapp_phone_mappings/i);
    assert.match(byId.get('005_storage')!.sql, /silverdesk-logos/i);
    assert.match(byId.get('006_owner_seed')!.sql, /<OWNER_AUTH_USER_UUID>/);
    assert.match(String(res.body.combinedCoreSql || ''), /001|Schema/i);
    assert.match(String(res.body.combinedCoreSql || ''), /silverdesk-logos/i);
    assert.match(String(res.body.envTemplate || ''), /SUPABASE_PUBLISHABLE_KEY=<PASTE_YOUR_PUBLISHABLE_OR_ANON_KEY>/);
    assert.equal(String(res.body.envTemplate || '').includes('eyJ'), false);

    // 3. Owner seed formatter rejects invalid UUID and escapes single quotes safely
    const badUuid = formatOwnerSeedSql(byId.get('006_owner_seed')!.sql, {
      ownerUuid: "not-a-uuid'; drop table workspaces;--",
      ownerEmail: 'owner@test.com',
      ownerName: "Asha's Jewellers",
    });
    assert.equal(badUuid.uuidValid, false);
    assert.equal(badUuid.ready, false);
    assert.match(badUuid.sql, /<OWNER_AUTH_USER_UUID>/);
    assert.match(badUuid.sql, /Asha''s Jewellers/);

    const goodUuid = formatOwnerSeedSql(byId.get('006_owner_seed')!.sql, {
      ownerUuid: '11111111-2222-3333-4444-555555555555',
      ownerEmail: 'OWNER@Showroom.IN',
      ownerName: "D'Silva Silver",
    });
    assert.equal(goodUuid.uuidValid, true);
    assert.equal(goodUuid.ready, true);
    assert.match(goodUuid.sql, /11111111-2222-3333-4444-555555555555/);
    assert.match(goodUuid.sql, /owner@showroom\.in/);
    assert.match(goodUuid.sql, /D''Silva Silver/);
  } finally {
    server.close();
    if (hadExisting && originalContent !== null) {
      fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true, mode: 0o700 });
      fs.writeFileSync(CONFIG_PATH, originalContent, { mode: 0o600 });
    } else if (fs.existsSync(CONFIG_PATH)) {
      fs.unlinkSync(CONFIG_PATH);
    }
  }
});

test('AUTH-4: Logo upload accepts PNG/JPG/WebP, fixes mismatched MIME, rejects SVG/oversized, and supports removal', async () => {
  const LOGO_PATH = path.resolve(process.cwd(), '.data', 'silverdesk-logo.json');
  const hadLogo = fs.existsSync(LOGO_PATH);
  const origLogo = hadLogo ? fs.readFileSync(LOGO_PATH, 'utf8') : null;
  const hadExisting = fs.existsSync(CONFIG_PATH);
  const originalContent = hadExisting ? fs.readFileSync(CONFIG_PATH, 'utf8') : null;

  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const jpgB64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

  // Unit checks
  assert.equal(validateLogoDataUrl(`data:image/png;base64,${pngB64}`).ok, true);
  assert.equal(validateLogoDataUrl(`data:image/jpg;base64,${jpgB64}`).mime, 'image/jpeg');
  // Mismatched MIME (PNG bytes declared as image/jpeg) canonicalizes to image/png
  const mismatch = validateLogoDataUrl(`data:image/jpeg;base64,${pngB64}`);
  assert.equal(mismatch.ok, true);
  assert.equal(mismatch.mime, 'image/png');
  assert.equal(mismatch.normalizedDataUrl?.startsWith('data:image/png;base64,'), true);
  // Raw SVG rejected server-side to prevent XSS
  assert.equal(validateLogoDataUrl(`data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`).ok, false);
  // Fake bytes disguised as PNG rejected
  assert.equal(validateLogoDataUrl(`data:image/png;base64,${Buffer.from('not-an-image-at-all').toString('base64')}`).ok, false);

  const { server, baseUrl } = await startTestServer();
  try {
    let login = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ loginId: DEFAULT_TRIAL_LOGIN_ID, password: DEFAULT_TRIAL_PASSWORD }),
    });
    if (login.status === 401) {
      login = await jsonReq(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ loginId: DEFAULT_TRIAL_LOGIN_ID, password: 'MyNewPassword!2026' }),
      });
    }
    const token = String(login.body.sessionToken || '');
    const authHeaders = { Authorization: `Bearer ${token}` };

    const up = await jsonReq(baseUrl, '/api/settings/logo', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ dataUrl: `data:image/jpg;base64,${jpgB64}` }),
    });
    assert.equal(up.status, 200);
    assert.equal(up.body.profile.logoMime, 'image/jpeg');
    assert.equal(up.body.profile.logoDataUrl.startsWith('data:image/jpeg;base64,'), true);

    const rm = await jsonReq(baseUrl, '/api/settings/logo', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ dataUrl: null }),
    });
    assert.equal(rm.status, 200);
    assert.equal(rm.body.profile.logoDataUrl, null);
  } finally {
    server.close();
    if (hadLogo && origLogo !== null) {
      fs.writeFileSync(LOGO_PATH, origLogo, { mode: 0o600 });
    } else if (fs.existsSync(LOGO_PATH)) {
      fs.unlinkSync(LOGO_PATH);
    }
    if (hadExisting && originalContent !== null) {
      fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true, mode: 0o700 });
      fs.writeFileSync(CONFIG_PATH, originalContent, { mode: 0o600 });
    } else if (fs.existsSync(CONFIG_PATH)) {
      fs.unlinkSync(CONFIG_PATH);
    }
  }
});

test('AUTH-5: Supabase repo UUID/BigInt exact conversions and honest disconnected dbSync status', async () => {
  const hadExisting = fs.existsSync(CONFIG_PATH);
  const originalContent = hadExisting ? fs.readFileSync(CONFIG_PATH, 'utf8') : null;

  // 1. Deterministic UUID mapping
  const u1 = toPgUuid('user_owner_101');
  const u2 = toPgUuid('user_owner_101');
  assert.ok(u1 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(u1));
  assert.equal(u1, u2);
  assert.equal(
    toPgUuid('cust_11111111-2222-3333-4444-555555555555'),
    '11111111-2222-3333-4444-555555555555'
  );
  assert.equal(toPgUuid(''), null);

  // 2. Exact BigInt decimal round-trips (zero floating point drift)
  assert.equal(scaledIntToDecimal('0', 3), '0.000');
  assert.equal(scaledIntToDecimal('5', 3), '0.005');
  assert.equal(scaledIntToDecimal('-12500', 2), '-125.00');
  assert.equal(scaledIntToDecimal('98765432101234567890', 3), '98765432101234567.890');
  assert.equal(decimalToScaledInt('98765432101234567.890', 3), '98765432101234567890');
  assert.equal(decimalToScaledInt('-0.00', 2), '0');
  assert.equal(decimalToScaledInt('12.3', 4), '123000');
  assert.equal(pgToMg(mgToPg('123456789')), '123456789');
  assert.equal(pgToPaise(paiseToPg('-5000099')), '-5000099');
  assert.equal(rateScaledToPg('10250500'), '1025.0500');

  // 3. Honest probe when disconnected
  const { server, baseUrl } = await startTestServer();
  try {
    clearSupabaseRepoCache();
    const probe = await probeSupabaseDatabase();
    assert.equal(probe.dbSyncReady, false);
    assert.equal(probe.dbSyncState, 'not_connected');

    let login = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ loginId: DEFAULT_TRIAL_LOGIN_ID, password: DEFAULT_TRIAL_PASSWORD }),
    });
    if (login.status === 401) {
      login = await jsonReq(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ loginId: DEFAULT_TRIAL_LOGIN_ID, password: 'MyNewPassword!2026' }),
      });
    }
    assert.equal(login.status, 200);
    const authHeaders = { Authorization: `Bearer ${String(login.body.sessionToken || '')}` };

    const ws = await jsonReq(baseUrl, '/api/workspace', { headers: authHeaders });
    assert.equal(ws.status, 200);
    assert.equal(ws.body.dbSyncReady, false);
    assert.equal(ws.body.dbSyncState, 'not_connected');

    const sb = await jsonReq(baseUrl, '/api/settings/supabase', { headers: authHeaders });
    assert.equal(sb.status, 200);
    assert.equal(sb.body.dbSyncReady, false);
    assert.equal(sb.body.dbSyncState, 'not_connected');
    assert.equal(typeof sb.body.dbSyncMessage, 'string');
    assert.equal(sb.body.dbSyncMessage.length > 0, true);
    assert.equal('serviceRoleKey' in sb.body, false);
    assert.equal('publishableKey' in sb.body, false);
  } finally {
    server.close();
    clearSupabaseRepoCache();
    if (hadExisting && originalContent !== null) {
      fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true, mode: 0o700 });
      fs.writeFileSync(CONFIG_PATH, originalContent, { mode: 0o600 });
    } else if (fs.existsSync(CONFIG_PATH)) {
      fs.unlinkSync(CONFIG_PATH);
    }
  }
});

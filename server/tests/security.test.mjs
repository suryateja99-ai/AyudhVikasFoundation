// API security regression tests. Starts the API on a spare port with a throwaway local store.
// Run with: npm run test:api
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const PORT = 4700 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const dataFile = path.join(os.tmpdir(), `ayudh-test-${process.pid}.json`);
let child;

async function call(method, url, { token, body } = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* not json */ }
  return { status: res.status, json };
}

async function login(identifier, password) {
  const res = await call('POST', '/api/auth/login', { body: { identifier, password } });
  assert.equal(res.status, 200, `login ${identifier}: ${JSON.stringify(res.json)}`);
  return res.json.token;
}

before(async () => {
  child = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(PORT), MONGODB_URI: process.env.TEST_MONGODB_URI || '', LOCAL_DATA_FILE: dataFile, NODE_ENV: 'test', AYUDH_DEV_PROXY: '' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 400; i += 1) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('API did not start');
});

after(() => {
  child?.kill();
  fs.rmSync(dataFile, { force: true });
});

test('public registration cannot create admin or multi-role accounts', async () => {
  const admin = await call('POST', '/api/auth/register', {
    body: { role: 'admin', roles: ['admin'], fullName: 'X', email: 'x1@test.local', mobileNumber: '9000000001', password: 'Passw0rd!x', confirmPassword: 'Passw0rd!x' },
  });
  assert.equal(admin.status, 400);
  const multi = await call('POST', '/api/auth/register', {
    body: { role: 'patient', roles: ['patient', 'admin'], fullName: 'Y Test', email: 'y1@test.local', mobileNumber: '9000000002', password: 'Passw0rd!x', confirmPassword: 'Passw0rd!x', patientId: 'AVP100245' },
  });
  assert.equal(multi.status, 200, JSON.stringify(multi.json));
  assert.deepEqual(multi.json.user.roles, ['patient']);
  assert.notEqual(multi.json.user.patientId, 'AVP100245');
});

test('users cannot grant themselves roles via PATCH /api/auth/me', async () => {
  const token = await login('ramesh.kumar@example.com', 'patient123');
  const res = await call('PATCH', '/api/auth/me', { token, body: { role: 'admin', roles: ['admin'], patientId: 'OTHER', name: 'Ramesh Kumar' } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.user.roles, ['patient']);
  assert.equal(res.json.user.patientId, 'AVP100245');
  const users = await call('GET', '/api/users', { token: res.json.token });
  assert.equal(users.status, 403);
});

test('patients cannot create provider or admin-only records', async () => {
  const token = await login('ramesh.kumar@example.com', 'patient123');
  for (const collection of ['doctors', 'hospitals', 'health_camps', 'notifications', 'wallet_txns', 'auth_sessions']) {
    const res = await call('POST', `/api/records/${collection}`, { token, body: { name: 'x', verificationStatus: 'VERIFIED' } });
    assert.equal(res.status, 403, `${collection} should be 403, got ${res.status}`);
  }
});

test('non-admin roles cannot read internal or other users\' records', async () => {
  const token = await login('volunteer@ayudhvikas.org', 'volunteer123');
  for (const collection of ['auth_sessions', 'trusted_devices', 'audit_logs', 'mobile_otps']) {
    const res = await call('GET', `/api/records/${collection}`, { token });
    assert.equal(res.status, 403, collection);
  }
  for (const collection of ['patients', 'appointments', 'leads', 'visit_requests', 'ambulance_bookings']) {
    const res = await call('GET', `/api/records/${collection}`, { token });
    assert.equal(res.status, 200);
    assert.equal(res.json.items.length, 0, `${collection} leaked ${res.json.items.length} records`);
  }
  const lookup = await call('GET', '/api/patients/lookup?q=AVP100245', { token });
  assert.equal(lookup.status, 403);
});

test('admin still sees everything', async () => {
  const token = await login('admin@ayudhvikasfoundation.org', 'admin123');
  const res = await call('GET', '/api/records/patients', { token });
  assert.equal(res.status, 200);
  assert.ok(res.json.items.length > 0);
});

test('anonymous live stream does not receive private records', async () => {
  const received = [];
  const req = http.get(`${BASE}/api/stream`, (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk) => received.push(chunk));
  });
  await new Promise((r) => setTimeout(r, 300));
  const created = await call('POST', '/api/records/appointments', { body: { patientName: 'Stream Test', phone: '9000000003' } });
  assert.ok([200, 201].includes(created.status));
  await new Promise((r) => setTimeout(r, 500));
  req.destroy();
  const text = received.join('');
  assert.ok(text.includes('_hello'));
  assert.ok(!text.includes('Stream Test'), 'appointment leaked to anonymous stream');
});

test('health endpoint answers', async () => {
  const res = await call('GET', '/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
});

test('anonymous creates cannot overwrite existing ids or self-approve', async () => {
  const first = await call('POST', '/api/records/callbacks', { body: { name: 'First', phone: '9000000004' } });
  assert.ok([200, 201].includes(first.status));
  const clash = await call('POST', '/api/records/callbacks', { body: { id: first.json.item.id, name: 'Overwrite' } });
  assert.equal(clash.status, 409);
  const approved = await call('POST', '/api/records/appointments', { body: { patientName: 'Self Approve', status: 'Confirmed', createdBy: 'admin' } });
  assert.ok([200, 201].includes(approved.status));
  assert.equal(approved.json.item.status, 'Pending');
  assert.notEqual(approved.json.item.createdBy, 'admin');
});

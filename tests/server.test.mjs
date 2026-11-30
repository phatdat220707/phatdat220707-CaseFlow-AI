import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/server.mjs';

const reference = Date.parse('2026-04-15T12:00:00Z');
const at = minutes => new Date(reference + minutes * 60_000);
const newCase = {
  title: 'Gate sensor check', requester: 'Birch Loop Services', priority: 'P2_HIGH', ownerId: 'maya',
  nextAction: 'Inspect the access logs.', expectedCompletionAt: at(300).toISOString(), customerActionRequired: true,
};
const handoffPacket = {
  targetDepartment: 'Field Engineering', summary: 'Review the gate sensor logs.', nextAction: 'Verify the wiring.',
  expectedCompletionAt: at(200).toISOString(), slaMinutes: 60,
};

async function harness(t, options = {}) {
  let now = at(0);
  const server = createApp({ clock: () => now, ...options });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(path, { method = 'GET', payload, raw, headers = {} } = {}) {
    const body = raw ?? (payload === undefined ? undefined : JSON.stringify(payload));
    const response = await fetch(base + path, {
      method, body, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    });
    const result = response.headers.get('content-type')?.startsWith('application/json') ? await response.json() : await response.text();
    return { status: response.status, headers: response.headers, body: result };
  }
  return { call, setMinutes: minutes => { now = at(minutes); } };
}

test('serves health, static assets and searchable / filterable dashboard with portfolio totals', async t => {
  const { call } = await harness(t);
  const [health, page, css, js, dashboard, search, favicon] = await Promise.all([
    call('/api/health'), call('/'), call('/styles.css'), call('/app.js'),
    call('/api/dashboard'), call('/api/dashboard?search=billing'), call('/favicon.ico'),
  ]);
  assert.deepEqual(health.body, { status: 'ok' });
  assert.equal(favicon.status, 204);
  for (const response of [page, health, css, js]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  }
  assert.match(page.body, /Operations workspace/);
  assert.match(css.headers.get('content-type'), /text\/css/);
  assert.match(js.headers.get('content-type'), /text\/javascript/);
  assert.equal(dashboard.body.cases.length, 6);
  assert.equal(dashboard.body.people.length, 5);
  assert.equal(search.body.cases[0].id, 'CF-1041');
  for (const [filter, ids] of Object.entries({
    delayed: ['CF-1042'], unaccepted: ['CF-1041'], stale: ['CF-1040'],
    unavailable: ['CF-1039'], healthy: ['CF-1037', 'CF-1038'],
  })) {
    const { body } = await call(`/api/dashboard?filter=${filter}`);
    assert.deepEqual(body.cases.map(card => card.id).sort(), ids);
    assert.equal(body.metrics.totalCases, 6);
  }
});

test('posting the first update clears the queue alert and retains the SLA breach', async t => {
  const { call } = await harness(t);
  const posted = await call('/api/cases/CF-1042/updates', {
    method: 'POST', payload: { kind: 'meaningful', message: 'Confirmed the affected zones.' },
  });
  assert.equal(posted.status, 200);
  assert.equal(posted.body.timeToFirstMeaningfulUpdateMinutes, 270);
  assert.equal(posted.body.sla.firstUpdateBreached, true);
  assert.deepEqual(posted.body.riskFlags, []);
  const { body: delayed } = await call('/api/dashboard?filter=delayed');
  assert.deepEqual(delayed.cases, []);
  assert.equal(delayed.metrics.delayedFirstUpdatesCount, 0);
  assert.equal(delayed.metrics.ttfmuBreachCount, 1);
  const { body: healthy } = await call('/api/dashboard?filter=healthy');
  assert.ok(healthy.cases.some(card => card.id === 'CF-1042'));
});

test('creates, reads, updates, resolves and reopens a case using a pluggable clock', async t => {
  const { call, setMinutes } = await harness(t, { initialCases: [] });
  assert.equal((await call('/api/dashboard')).body.metrics.totalCases, 0);
  const created = await call('/api/cases', { method: 'POST', payload: newCase });
  assert.equal(created.status, 201);
  const path = created.headers.get('location');
  assert.equal(created.body.accountableOwner.id, 'maya');
  assert.deepEqual((await call(path)).body, created.body);
  setMinutes(5);
  const note = await call(`${path}/updates`, { method: 'POST', payload: { kind: 'internal', message: 'Internal queue note.' } });
  assert.equal(note.body.timeToFirstMeaningfulUpdateMinutes, null);
  setMinutes(19);
  const update = await call(`${path}/updates`, { method: 'POST', payload: { kind: 'meaningful', message: 'Confirmed sensor power.' } });
  assert.equal(update.body.timeToFirstMeaningfulUpdateMinutes, 19);
  const waiting = await call(`${path}/status`, { method: 'POST', payload: { status: 'WAITING_CUSTOMER', nextAction: 'Await access.' } });
  assert.equal(waiting.body.status, 'WAITING_CUSTOMER');
  assert.equal(waiting.body.customerActionRequired, true);
  const closed = await call(`${path}/status`, { method: 'POST', payload: { status: 'RESOLVED' } });
  assert.equal(closed.body.status, 'RESOLVED');
  assert.equal(closed.body.customerActionRequired, false);
  const reopened = await call(`${path}/status`, { method: 'POST', payload: { status: 'IN_PROGRESS', expectedCompletionAt: null } });
  assert.equal(reopened.body.status, 'IN_PROGRESS');
  assert.equal(reopened.body.expectedCompletionAt, null);
  assert.equal(reopened.body.accountableOwner.id, 'maya');
  assert.equal(reopened.body.timeline.at(-1).type, 'CASE_REOPENED');
});

test('proposes, accepts, declines and escalates handoffs while the original owner remains accountable', async t => {
  const { call } = await harness(t);
  for (const [action, expected] of [['accept', 'ACCEPTED'], ['decline', 'DECLINED'], ['escalate', 'ESCALATED']]) {
    const created = await call('/api/cases', { method: 'POST', payload: newCase });
    const path = created.headers.get('location');
    const proposed = await call(`${path}/handoffs`, { method: 'POST', payload: handoffPacket });
    assert.equal(proposed.status, 201);
    assert.equal(proposed.body.activeSpecialistDepartment, null);
    const endpoint = `${path}/handoffs/${proposed.body.pendingHandoff.id}/respond`;
    const result = await call(endpoint, { method: 'POST', payload: { action, reason: 'Queue triage decision.' } });
    assert.equal(result.status, 200);
    assert.equal(result.body.pendingHandoff, null);
    assert.equal(result.body.accountableOwner.id, 'maya');
    assert.equal(result.body.timeline.at(-1).type, `HANDOFF_${expected}`);
    assert.equal(result.body.activeSpecialistDepartment, action === 'accept' ? 'Field Engineering' : null);
    if (action === 'escalate') assert.equal(result.body.status, 'ESCALATED');
    assert.equal((await call(endpoint, { method: 'POST', payload: { action: 'accept' } })).status, 409);
  }
});

test('availability updates assigned cases, backup transfer clears the alert, and reset restores synthetic cases', async t => {
  const { call, setMinutes } = await harness(t);
  const created = await call('/api/cases', { method: 'POST', payload: newCase });
  setMinutes(20);
  const update = await call('/api/people/maya/availability', { method: 'PATCH', payload: { availability: 'UNAVAILABLE' } });
  assert.deepEqual(update.body.affectedCaseIds.sort(), ['CF-1042', created.body.id].sort());
  const flagged = await call('/api/dashboard?filter=unavailable');
  assert.equal(flagged.body.cases.length, 3);
  const affected = await call('/api/cases/CF-1042');
  assert.equal(affected.body.accountableOwner.id, 'maya');
  assert.equal(affected.body.timeline.at(-1).type, 'OWNER_AVAILABILITY_CHANGED');
  const backup = await call('/api/cases/CF-1042/owner', { method: 'POST', payload: { ownerId: 'daniel', reason: 'Backup coverage.' } });
  assert.equal(backup.body.accountableOwner.id, 'daniel');
  assert.ok(!backup.body.riskFlags.includes('UNAVAILABLE_OWNER'));
  assert.equal(backup.body.timeline.at(-1).type, 'BACKUP_OWNER_TRANSFERRED');
  const reset = await call('/api/demo/reset', { method: 'POST' });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.cases.length, 6);
  assert.equal(reset.body.metrics.unavailableOwnerAlerts, 1);
  assert.equal(reset.body.people.find(person => person.id === 'maya').availability, 'AVAILABLE');
  assert.equal((await call(created.headers.get('location'))).status, 404);
});

test('rejects malformed payloads, missing records and invalid state transitions with 400, 404 and 409', async t => {
  const { call } = await harness(t);
  const post = (path, payload) => call(path, { method: 'POST', payload });
  const requests = [
    [post('/api/cases', { ...newCase, ownerId: undefined }), 400],
    [post('/api/cases', { ...newCase, priority: 'HIGH' }), 400],
    [post('/api/cases', { ...newCase, expectedCompletionAt: '2026-02-30T12:00:00Z' }), 400],
    [post('/api/cases', { ...newCase, ownerId: 'missing' }), 404],
    [post('/api/cases', { ...newCase, ownerId: 'kenji' }), 409],
    [post('/api/cases/CF-1042/updates', { kind: 'auto_acknowledgment', message: 'Receipt.' }), 400],
    [post('/api/cases/CF-1042/status', {}), 400],
    [post('/api/cases/CF-1042/status', { customerActionRequired: 'false' }), 400],
    [post('/api/cases/CF-1042/status', { admin: true }), 400],
    [post('/api/cases/CF-1037/updates', { kind: 'internal', message: 'Closed.' }), 409],
    [post('/api/cases/CF-1041/handoffs', handoffPacket), 409],
    [post('/api/cases/CF-1042/handoffs/unknown/respond', { action: 'accept' }), 404],
    [post('/api/cases/missing/status', { status: 'RESOLVED' }), 404],
    [post('/api/cases/CF-1042/owner', { ownerId: 'maya', reason: 'No change.' }), 409],
    [call('/api/people/maya/availability', { method: 'PATCH', payload: { availability: 'AWAY' } }), 400],
    [call('/api/people/missing/availability', { method: 'PATCH', payload: { availability: 'BUSY' } }), 404],
    [call('/api/cases', { method: 'POST', raw: '{"title":' }), 400],
    [call('/api/cases', { method: 'POST', raw: '"text"' }), 400],
    [call('/api/cases', { method: 'POST', raw: ' '.repeat(16_385) }), 400],
    [call('/api/demo/reset', { method: 'POST', headers: { Origin: 'https://example.test' } }), 400],
    [call('/api/cases/%C0'), 400],
    [call('/api/dashboard?filter=unknown'), 400],
    [call('/src/server.mjs'), 404],
  ];
  const results = await Promise.all(requests.map(([request]) => request));
  for (const [index, result] of results.entries()) {
    assert.equal(result.status, requests[index][1], result.body.error);
    assert.equal(typeof result.body.error, 'string');
  }
});

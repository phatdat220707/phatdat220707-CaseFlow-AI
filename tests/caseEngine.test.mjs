import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addUpdate, buildCaseCard, changeCaseStatus, changeOwnerAvailability, computeMetrics, createCase, proposeHandoff,
  respondToHandoff, transferOwner,
} from '../src/domain/caseEngine.mjs';
import { createSeedData } from '../src/scenarios/seedData.mjs';

const reference = Date.parse('2026-04-15T12:00:00Z');
const at = minutes => new Date(reference + minutes * 60_000);
const owner = {
  id: 'ivy', name: 'Ivy Chen', department: 'Client Operations', availability: 'AVAILABLE', backupOwnerId: 'emi',
};
const backup = { id: 'emi', name: 'Emi Park', department: 'Service Coordination', availability: 'BUSY', backupOwnerId: 'ivy' };
const caseInput = { id: 'CF-1', title: 'Gate sensor inspection', requester: 'Birch Loop Services', priority: 'P1_CRITICAL', owner, nextAction: 'Review the sensor logs.' };
const packet = {
  targetDepartment: 'Field Engineering', summary: 'Inspect the gate sensor.', nextAction: 'Run a calibration check.',
  expectedCompletionAt: at(400), slaMinutes: 60,
};

test('creation requires one valid accountable owner and snapshots the owner', () => {
  for (const invalidOwner of [undefined, null, [owner, backup], { ...owner, backupOwnerId: owner.id }]) {
    assert.throws(() => createCase({ ...caseInput, owner: invalidOwner }, at(0)), { status: 400 });
  }
  const source = { ...owner };
  const record = createCase({ ...caseInput, owner: source }, at(0));
  source.availability = 'UNAVAILABLE';
  assert.deepEqual(buildCaseCard(record, at(0)).accountableOwner, owner);
  const pending = proposeHandoff(record, packet, at(1));
  assert.strictEqual(pending.accountableOwner, record.accountableOwner);
  assert.equal(buildCaseCard(pending, at(1)).activeSpecialistDepartment, null);
});

test('TTFMU starts at the first meaningful update and is never reset by later activity', () => {
  let record = createCase(caseInput, at(0));
  record = addUpdate(record, { kind: 'auto_acknowledgment', message: 'Receipt sent.' }, at(1));
  record = addUpdate(record, { kind: 'internal', message: 'Opened work log.' }, at(5));
  assert.equal(buildCaseCard(record, at(10)).timeToFirstMeaningfulUpdateMinutes, null);
  record = addUpdate(record, { kind: 'meaningful', message: 'Verified the affected entrance.' }, at(12.5));
  record = addUpdate(record, { kind: 'meaningful', message: 'Shared calibration results with the requester.' }, at(20));
  const card = buildCaseCard(record, at(30));
  assert.equal(card.timeToFirstMeaningfulUpdateMinutes, 12.5);
  assert.equal(card.firstMeaningfulUpdateAt, at(12.5).toISOString());
  assert.equal(card.lastMeaningfulUpdateAt, at(20).toISOString());
  assert.equal(card.status, 'IN_PROGRESS');
});

test('all four seeded failure modes are distinct and drive portfolio metrics', () => {
  const { cases } = createSeedData(at(0));
  assert.deepEqual(cases.map(record => buildCaseCard(record, at(0)).riskFlags), [
    ['DELAYED_FIRST_UPDATE'], ['UNACCEPTED_HANDOFF'], ['STALE_CASE'], ['UNAVAILABLE_OWNER'], [], [],
  ]);
  const metrics = computeMetrics(cases, at(0));
  assert.deepEqual({ ...metrics, departmentWorkload: undefined }, {
    totalCases: 6, openCases: 5, averageTtfmuMinutes: 15.6, p95TtfmuMinutes: 20, ttfmuBreachCount: 1,
    delayedFirstUpdatesCount: 1, unacceptedHandoffsCount: 1, staleCasesCount: 1, unavailableOwnerAlerts: 1,
    departmentWorkload: undefined,
  });
  assert.deepEqual(metrics.departmentWorkload.find(item => item.department === 'Billing & Finance'), {
    department: 'Billing & Finance', accountable: 0, activeSpecialist: 0, pendingHandoffs: 1,
  });
  assert.equal(computeMetrics([], at(0)).p95TtfmuMinutes, null);
});

test('risk thresholds trigger strictly after deadlines, including overdue ETA without a freshness breach', () => {
  let record = createCase({ ...caseInput, expectedCompletionAt: at(100) }, at(0));
  record = proposeHandoff(record, packet, at(0));
  assert.deepEqual(buildCaseCard(record, at(60)).riskFlags, []);
  assert.deepEqual(buildCaseCard(record, at(61)).riskFlags, ['DELAYED_FIRST_UPDATE', 'UNACCEPTED_HANDOFF']);
  assert.ok(!buildCaseCard(record, at(100)).riskFlags.includes('STALE_CASE'));
  assert.ok(buildCaseCard(record, at(101)).riskFlags.includes('STALE_CASE'));
  record = addUpdate(record, { kind: 'meaningful', message: 'Confirmed the revised inspection window.' }, at(102));
  const updated = buildCaseCard(record, at(103));
  assert.deepEqual(updated.riskFlags, ['UNACCEPTED_HANDOFF']);
  assert.equal(updated.timeToFirstMeaningfulUpdateMinutes, 102);
  assert.equal(updated.sla.firstUpdateBreached, true);
  assert.ok(!buildCaseCard(record, at(1542)).riskFlags.includes('STALE_CASE'));
  assert.ok(buildCaseCard(record, at(1543)).riskFlags.includes('STALE_CASE'));
});

test('handoff responses preserve accountability and only acceptance changes the active specialist', () => {
  const original = createCase(caseInput, at(0));
  const proposed = proposeHandoff(original, packet, at(1));
  const id = proposed.handoffs[0].id;
  assert.throws(() => proposeHandoff(proposed, packet, at(2)), { status: 409 });
  assert.throws(() => respondToHandoff(proposed, 'missing', { action: 'accept' }, at(2)), { status: 404 });
  const accepted = respondToHandoff(proposed, id, { action: 'accept' }, at(5));
  assert.equal(buildCaseCard(accepted, at(5)).activeSpecialistDepartment, 'Field Engineering');
  assert.equal(accepted.nextAction, packet.nextAction);
  assert.strictEqual(accepted.accountableOwner, original.accountableOwner);
  assert.throws(() => respondToHandoff(accepted, id, { action: 'escalate' }, at(6)), { status: 409 });
  const second = proposeHandoff(accepted, { ...packet, targetDepartment: 'Quality & Compliance' }, at(7));
  const secondId = second.handoffs.at(-1).id;
  const declined = respondToHandoff(second, secondId, { action: 'decline', reason: 'Outside review scope.' }, at(8));
  assert.equal(declined.handoffs.at(-1).status, 'DECLINED');
  assert.equal(buildCaseCard(declined, at(8)).activeSpecialistDepartment, 'Field Engineering');
  const escalated = respondToHandoff(second, secondId, { action: 'escalate' }, at(8));
  assert.equal(escalated.status, 'ESCALATED');
  assert.equal(escalated.handoffs.at(-1).status, 'ESCALATED');
  assert.strictEqual(escalated.accountableOwner, original.accountableOwner);
});

test('an unavailable owner retains accountability until an eligible backup receives it', () => {
  const original = createCase(caseInput, at(0));
  assert.throws(() => changeOwnerAvailability(original, backup, at(1)), { status: 409 });
  const unavailable = changeOwnerAvailability(original, { ...owner, availability: 'UNAVAILABLE' }, at(5));
  assert.equal(unavailable.accountableOwner.id, owner.id);
  assert.ok(buildCaseCard(unavailable, at(5)).riskFlags.includes('UNAVAILABLE_OWNER'));
  assert.throws(() => transferOwner(unavailable, { ...backup, availability: 'UNAVAILABLE' }, 'Coverage.', at(6)), { status: 409 });
  const transferred = transferOwner(unavailable, backup, 'Coverage during absence.', at(6));
  assert.deepEqual(transferred.accountableOwner, backup);
  assert.deepEqual(buildCaseCard(transferred, at(6)).riskFlags, []);
  assert.equal(transferred.timeline.at(-1).type, 'BACKUP_OWNER_TRANSFERRED');
});

test('events and prior timelines are immutable; resolve and reopen keep the owner and history', () => {
  const original = createCase(caseInput, at(0));
  const pending = proposeHandoff(original, packet, at(5));
  const closed = changeCaseStatus(pending, { status: 'RESOLVED' }, at(70));
  assert.equal(original.timeline.length, 1);
  assert.equal(pending.timeline.length, 2);
  assert.deepEqual(closed.timeline.map(event => event.type), ['CASE_CREATED', 'HANDOFF_PROPOSED', 'HANDOFF_DECLINED', 'CASE_RESOLVED']);
  assert.throws(() => { closed.timeline[0].ownerName = 'Changed'; }, TypeError);
  assert.throws(() => closed.timeline.push({}), TypeError);
  assert.throws(() => changeCaseStatus(closed, { status: 'RESOLVED' }, at(71)), { status: 409 });
  assert.throws(() => respondToHandoff(closed, pending.handoffs[0].id, { action: 'accept' }, at(71)), { status: 409 });
  const closedCard = buildCaseCard(closed, at(100));
  assert.deepEqual(closedCard.riskFlags, []);
  assert.equal(closedCard.sla.firstUpdateBreached, true);
  const reopened = changeCaseStatus(closed, { status: 'IN_PROGRESS' }, at(75));
  assert.strictEqual(reopened.accountableOwner, original.accountableOwner);
  assert.strictEqual(reopened.timeline[0], original.timeline[0]);
  assert.equal(reopened.timeline.at(-1).type, 'CASE_REOPENED');
  assert.throws(() => addUpdate(reopened, { kind: 'internal', message: 'Earlier event.' }, at(74)), { status: 409 });
});

import { randomUUID } from 'node:crypto';

export const FIRST_UPDATE_MINUTES = Object.freeze({
  P1_CRITICAL: 60,
  P2_HIGH: 120,
  P3_STANDARD: 240,
});
export const PRIORITIES = Object.freeze(Object.keys(FIRST_UPDATE_MINUTES));
export const STATUSES = Object.freeze(['NEW', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'ESCALATED', 'RESOLVED']);
export const AVAILABILITIES = Object.freeze(['AVAILABLE', 'BUSY', 'UNAVAILABLE']);
export const SPECIALIST_DEPARTMENTS = Object.freeze([
  'Field Engineering', 'Billing & Finance', 'Vendor Dispatch', 'Quality & Compliance',
]);
export const FRESHNESS_MINUTES = 24 * 60;

export class CaseError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireInput(condition, message) {
  if (!condition) throw new CaseError(400, message);
}

function requireState(condition, message) {
  if (!condition) throw new CaseError(409, message);
}

function timestamp(value) {
  requireInput(value instanceof Date || typeof value === 'string' || typeof value === 'number', 'Invalid date.');
  const date = new Date(value);
  requireInput(Number.isFinite(date.getTime()), 'Invalid date.');
  return date.toISOString();
}

function minutesBetween(start, end) {
  return (Date.parse(end) - Date.parse(start)) / 60_000;
}

function snapshotPerson(person) {
  requireInput(
    person && [person.id, person.name, person.department].every(value => typeof value === 'string' && value.trim())
      && AVAILABILITIES.includes(person.availability)
      && (person.backupOwnerId == null ||
        (typeof person.backupOwnerId === 'string' && person.backupOwnerId.trim() && person.backupOwnerId !== person.id)),
    'A case needs one valid accountable owner.',
  );
  const { id, name, department, availability, backupOwnerId = null } = person;
  return Object.freeze({ id, name, department, availability, backupOwnerId });
}

function append(record, type, now, details = {}) {
  const at = timestamp(now);
  const previous = record.timeline.at(-1);
  requireState(!previous || at >= previous.at, 'Event time precedes the latest timeline entry.');
  const event = Object.freeze({ id: randomUUID(), at, type, ...details });
  return Object.freeze({ ...record, timeline: Object.freeze([...record.timeline, event]) });
}

function requireOpen(record) {
  requireState(record.status !== 'RESOLVED', 'Reopen the case before making this change.');
}

function pendingHandoff(record) {
  return record.handoffs.find(handoff => handoff.status === 'PENDING_ACCEPTANCE') ?? null;
}

function requiredText(value, label) {
  requireInput(typeof value === 'string' && value.trim(), `${label} is required.`);
  return value.trim();
}

export function createCase(input, now) {
  const { id = randomUUID(), priority, owner, expectedCompletionAt = null, customerActionRequired = false } = input;
  requireInput(PRIORITIES.includes(priority), 'Invalid case priority.');
  requireInput(typeof customerActionRequired === 'boolean', 'Customer action must be a boolean.');
  const accountableOwner = snapshotPerson(owner);
  const record = {
    id: requiredText(id, 'Case ID'),
    title: requiredText(input.title, 'Title'),
    requester: requiredText(input.requester, 'Requester'),
    priority,
    status: 'NEW',
    accountableOwner,
    activeHandoffId: null,
    handoffs: Object.freeze([]),
    nextAction: requiredText(input.nextAction, 'Next action'),
    expectedCompletionAt: expectedCompletionAt === null ? null : timestamp(expectedCompletionAt),
    customerActionRequired,
    createdAt: timestamp(now),
    firstMeaningfulUpdateAt: null,
    lastMeaningfulUpdateAt: null,
    resolvedAt: null,
    timeline: [],
  };
  return append(record, 'CASE_CREATED', now, { ownerId: accountableOwner.id, ownerName: accountableOwner.name });
}

export function addUpdate(record, input, now) {
  requireOpen(record);
  const { kind } = input;
  requireInput(['meaningful', 'internal', 'auto_acknowledgment'].includes(kind), 'Invalid update kind.');
  const message = requiredText(input.message, 'Update message');
  if (kind !== 'meaningful') {
    const type = kind === 'internal' ? 'INTERNAL_NOTE_ADDED' : 'AUTO_ACKNOWLEDGMENT';
    return append(record, type, now, { message });
  }
  const at = timestamp(now);
  return append({
    ...record,
    status: record.status === 'NEW' ? 'IN_PROGRESS' : record.status,
    firstMeaningfulUpdateAt: record.firstMeaningfulUpdateAt ?? at,
    lastMeaningfulUpdateAt: at,
  }, 'MEANINGFUL_UPDATE_POSTED', at, { message });
}

export function proposeHandoff(record, packet, now) {
  requireOpen(record);
  requireState(!pendingHandoff(record), 'Respond to the pending handoff before proposing another.');
  requireInput(SPECIALIST_DEPARTMENTS.includes(packet.targetDepartment), 'Invalid specialist department.');
  requireInput(Number.isInteger(packet.slaMinutes) && packet.slaMinutes >= 1 && packet.slaMinutes <= 10_080,
    'Acceptance SLA must be between 1 and 10080 minutes.');
  const proposedAt = timestamp(now);
  const expectedCompletionAt = timestamp(packet.expectedCompletionAt);
  requireInput(expectedCompletionAt > proposedAt, 'Expected completion must be after the proposal time.');
  const handoff = Object.freeze({
    id: randomUUID(),
    targetDepartment: packet.targetDepartment,
    summary: requiredText(packet.summary, 'Handoff summary'),
    nextAction: requiredText(packet.nextAction, 'Handoff next action'),
    expectedCompletionAt,
    slaMinutes: packet.slaMinutes,
    proposedAt,
    status: 'PENDING_ACCEPTANCE',
    respondedAt: null,
    responseReason: null,
  });
  return append({ ...record, handoffs: Object.freeze([...record.handoffs, handoff]) },
    'HANDOFF_PROPOSED', proposedAt, { handoffId: handoff.id, targetDepartment: handoff.targetDepartment, message: handoff.summary });
}

export function respondToHandoff(record, handoffId, input, now) {
  const handoff = record.handoffs.find(item => item.id === handoffId);
  if (!handoff) throw new CaseError(404, 'Handoff not found.');
  requireOpen(record);
  requireState(handoff.status === 'PENDING_ACCEPTANCE', 'Only a pending handoff can receive a response.');
  const outcomes = { accept: 'ACCEPTED', decline: 'DECLINED', escalate: 'ESCALATED' };
  requireInput(Object.hasOwn(outcomes, input.action), 'Invalid handoff response.');
  const status = outcomes[input.action];
  const responseReason = input.reason === undefined ? null : requiredText(input.reason, 'Response reason');
  const updated = Object.freeze({ ...handoff, status, respondedAt: timestamp(now), responseReason });
  const next = { ...record, handoffs: Object.freeze(record.handoffs.map(item => item === handoff ? updated : item)) };
  if (status === 'ACCEPTED') {
    next.activeHandoffId = handoff.id;
    next.nextAction = handoff.nextAction;
    next.expectedCompletionAt = handoff.expectedCompletionAt;
    if (record.status === 'NEW') next.status = 'IN_PROGRESS';
  }
  if (status === 'ESCALATED') next.status = 'ESCALATED';
  return append(next, `HANDOFF_${status}`, now, {
    handoffId, targetDepartment: handoff.targetDepartment, message: responseReason,
  });
}

export function transferOwner(record, person, reason, now) {
  requireOpen(record);
  const owner = snapshotPerson(person);
  const previous = record.accountableOwner;
  requireState(owner.id !== previous.id, 'This person is already the accountable owner.');
  requireState(owner.availability !== 'UNAVAILABLE', 'Choose an owner who can take accountability.');
  const type = owner.id === previous.backupOwnerId ? 'BACKUP_OWNER_TRANSFERRED' : 'OWNER_TRANSFERRED';
  return append({ ...record, accountableOwner: owner }, type, now, {
    previousOwnerId: previous.id, previousOwnerName: previous.name, ownerId: owner.id, ownerName: owner.name,
    message: requiredText(reason, 'Transfer reason'),
  });
}

export function changeOwnerAvailability(record, person, now) {
  const owner = snapshotPerson(person);
  requireState(owner.id === record.accountableOwner.id, 'Availability changes must match the accountable owner.');
  if (owner.availability === record.accountableOwner.availability) return record;
  return append({ ...record, accountableOwner: owner }, 'OWNER_AVAILABILITY_CHANGED', now, {
    ownerId: owner.id, ownerName: owner.name,
    previousAvailability: record.accountableOwner.availability, availability: owner.availability,
  });
}

export function changeCaseStatus(record, input, now) {
  const { status = record.status, nextAction = record.nextAction,
    expectedCompletionAt = record.expectedCompletionAt, customerActionRequired = record.customerActionRequired } = input;
  requireInput(STATUSES.includes(status), 'Invalid case status.');
  requireInput(typeof customerActionRequired === 'boolean', 'Customer action must be a boolean.');
  requireState(status !== 'NEW' || record.status === 'NEW', 'Only newly created cases can have New status.');
  requireState(record.status !== 'RESOLVED' || status === 'IN_PROGRESS', 'Reopen a resolved case into In progress.');
  const at = timestamp(now);
  const next = {
    ...record,
    status,
    nextAction: requiredText(nextAction, 'Next action'),
    expectedCompletionAt: expectedCompletionAt === null ? null : timestamp(expectedCompletionAt),
    customerActionRequired,
  };
  if (status === 'RESOLVED') {
    const pending = pendingHandoff(record);
    if (pending) {
      const closed = respondToHandoff(record, pending.id, { action: 'decline', reason: 'Case resolved before acceptance.' }, at);
      next.handoffs = closed.handoffs;
      next.timeline = closed.timeline;
    }
    next.activeHandoffId = null;
    next.resolvedAt = at;
    next.customerActionRequired = false;
    return append(next, 'CASE_RESOLVED', at, { nextAction: next.nextAction });
  }
  next.resolvedAt = null;
  const type = record.status === 'RESOLVED' ? 'CASE_REOPENED' : 'CASE_STATUS_UPDATED';
  return append(next, type, at, {
    status, nextAction: next.nextAction, expectedCompletionAt: next.expectedCompletionAt, customerActionRequired,
  });
}

export function buildCaseCard(record, now) {
  const at = timestamp(now);
  const {
    handoffs, activeHandoffId, id, title, requester, priority, status, accountableOwner, nextAction,
    expectedCompletionAt, customerActionRequired, firstMeaningfulUpdateAt, lastMeaningfulUpdateAt, createdAt, resolvedAt, timeline,
  } = record;
  const pending = pendingHandoff(record);
  const active = handoffs.find(handoff => handoff.id === activeHandoffId) ?? null;
  const firstUpdateSlaMinutes = FIRST_UPDATE_MINUTES[priority];
  const timeToFirstMeaningfulUpdateMinutes = firstMeaningfulUpdateAt === null ? null : minutesBetween(createdAt, firstMeaningfulUpdateAt);
  const firstUpdateElapsed = timeToFirstMeaningfulUpdateMinutes ?? minutesBetween(createdAt, resolvedAt ?? at);
  const firstUpdateBreached = firstUpdateElapsed > firstUpdateSlaMinutes;
  const riskFlags = [];
  if (status !== 'RESOLVED') {
    if (firstMeaningfulUpdateAt === null && firstUpdateBreached) riskFlags.push('DELAYED_FIRST_UPDATE');
    if (pending && minutesBetween(pending.proposedAt, at) > pending.slaMinutes) riskFlags.push('UNACCEPTED_HANDOFF');
    if (minutesBetween(lastMeaningfulUpdateAt ?? createdAt, at) > FRESHNESS_MINUTES ||
        (expectedCompletionAt && at > expectedCompletionAt && (!lastMeaningfulUpdateAt || lastMeaningfulUpdateAt <= expectedCompletionAt))) {
      riskFlags.push('STALE_CASE');
    }
    if (accountableOwner.availability === 'UNAVAILABLE') riskFlags.push('UNAVAILABLE_OWNER');
  }
  const firstUpdateDueAt = timestamp(Date.parse(createdAt) + firstUpdateSlaMinutes * 60_000);
  const handoffAcceptanceDueAt = pending ? timestamp(Date.parse(pending.proposedAt) + pending.slaMinutes * 60_000) : null;
  return {
    id, title, requester, priority, status, accountableOwner, nextAction, expectedCompletionAt, customerActionRequired,
    createdAt, resolvedAt, firstMeaningfulUpdateAt, timeToFirstMeaningfulUpdateMinutes, lastMeaningfulUpdateAt,
    activeSpecialistDepartment: active?.targetDepartment ?? null,
    activeHandoff: active, pendingHandoff: pending, riskFlags, timeline,
    sla: { firstUpdateSlaMinutes, firstUpdateDueAt, firstUpdateBreached, handoffAcceptanceDueAt, freshnessMinutes: FRESHNESS_MINUTES },
  };
}

export function computeMetrics(cases, now) {
  const cards = cases.map(record => buildCaseCard(record, now));
  const open = cards.filter(card => card.status !== 'RESOLVED');
  const times = cards.map(card => card.timeToFirstMeaningfulUpdateMinutes)
    .filter(value => value !== null).sort((a, b) => a - b);
  const departments = new Map();
  function countDepartment(department, role) {
    if (!departments.has(department)) departments.set(department, { department, accountable: 0, activeSpecialist: 0, pendingHandoffs: 0 });
    departments.get(department)[role]++;
  }
  for (const card of open) {
    countDepartment(card.accountableOwner.department, 'accountable');
    if (card.activeSpecialistDepartment) countDepartment(card.activeSpecialistDepartment, 'activeSpecialist');
    if (card.pendingHandoff) countDepartment(card.pendingHandoff.targetDepartment, 'pendingHandoffs');
  }
  return {
    totalCases: cards.length,
    openCases: open.length,
    averageTtfmuMinutes: times.length ? times.reduce((sum, value) => sum + value, 0) / times.length : null,
    p95TtfmuMinutes: times.length ? times[Math.ceil(0.95 * times.length) - 1] : null,
    ttfmuBreachCount: cards.filter(card => card.sla.firstUpdateBreached).length,
    delayedFirstUpdatesCount: open.filter(card => card.riskFlags.includes('DELAYED_FIRST_UPDATE')).length,
    unacceptedHandoffsCount: open.filter(card => card.riskFlags.includes('UNACCEPTED_HANDOFF')).length,
    staleCasesCount: open.filter(card => card.riskFlags.includes('STALE_CASE')).length,
    unavailableOwnerAlerts: open.filter(card => card.riskFlags.includes('UNAVAILABLE_OWNER')).length,
    departmentWorkload: [...departments.values()].sort((a, b) => a.department.localeCompare(b.department)),
  };
}

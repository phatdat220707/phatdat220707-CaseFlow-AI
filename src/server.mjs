import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import {
  addUpdate, AVAILABILITIES, buildCaseCard, CaseError, changeCaseStatus, changeOwnerAvailability, computeMetrics,
  createCase, PRIORITIES, proposeHandoff, respondToHandoff, SPECIALIST_DEPARTMENTS, STATUSES, transferOwner,
} from './domain/caseEngine.mjs';
import { createSeedData } from './scenarios/seedData.mjs';

const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
]);
const filters = new Map([
  ['delayed', 'DELAYED_FIRST_UPDATE'],
  ['unaccepted', 'UNACCEPTED_HANDOFF'],
  ['stale', 'STALE_CASE'],
  ['unavailable', 'UNAVAILABLE_OWNER'],
]);
const headers = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Cache-Control': 'no-store',
};

const text = (limit = 200) => value => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
const oneOf = values => value => values.includes(value);
const boolean = value => typeof value === 'boolean';
const slaMinutes = value => Number.isInteger(value) && value >= 1 && value <= 10_080;
function dateTime(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const wallTime = new Date(`${match[1]}Z`);
  return Number.isFinite(wallTime.getTime()) && wallTime.toISOString().startsWith(match[1]);
}
const nullableDateTime = value => value === null || dateTime(value);
const schemas = {
  create: {
    required: { title: text(140), requester: text(140), priority: oneOf(PRIORITIES), ownerId: text(), nextAction: text(500) },
    optional: { expectedCompletionAt: nullableDateTime, customerActionRequired: boolean },
  },
  update: { required: { kind: oneOf(['meaningful', 'internal']), message: text(2000) } },
  handoff: {
    required: {
      targetDepartment: oneOf(SPECIALIST_DEPARTMENTS), summary: text(1000), nextAction: text(500),
      expectedCompletionAt: dateTime, slaMinutes,
    },
  },
  response: { required: { action: oneOf(['accept', 'decline', 'escalate']) }, optional: { reason: text(500) } },
  owner: { required: { ownerId: text(), reason: text(500) } },
  status: {
    optional: { status: oneOf(STATUSES), nextAction: text(500), expectedCompletionAt: nullableDateTime, customerActionRequired: boolean },
    nonempty: true,
  },
  availability: { required: { availability: oneOf(AVAILABILITIES) } },
  reset: {},
};

async function readPayload(request, { required = {}, optional = {}, nonempty = false }, allowEmpty = false) {
  const mediaType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  let payload = {};
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 16_384) chunks.push(chunk);
  }
  if (size > 16_384) throw new CaseError(400, 'JSON payload exceeds 16 KiB.');
  if (size || !allowEmpty) {
    if (mediaType !== 'application/json') throw new CaseError(400, 'Use Content-Type: application/json.');
    try {
      payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    } catch {
      throw new CaseError(400, 'Invalid JSON payload.');
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new CaseError(400, 'Payload must be a JSON object.');
  }
  const fields = Object.keys(payload);
  if (nonempty && fields.length === 0) throw new CaseError(400, 'Provide at least one field to update.');
  for (const key of fields) {
    const validator = Object.hasOwn(required, key) ? required[key] : Object.hasOwn(optional, key) ? optional[key] : null;
    if (!validator) throw new CaseError(400, `Unknown field: ${key}.`);
    if (!validator(payload[key])) throw new CaseError(400, `Invalid value for ${key}.`);
  }
  for (const key of Object.keys(required)) {
    if (!Object.hasOwn(payload, key)) throw new CaseError(400, `Missing required field: ${key}.`);
  }
  return payload;
}

function send(response, status, body, type = 'application/json; charset=utf-8') {
  response.writeHead(status, { ...headers, 'Content-Type': type });
  response.end(typeof body === 'object' && !Buffer.isBuffer(body) ? JSON.stringify(body) : body);
}

function findRecord(records, id, label) {
  const record = records.get(id);
  if (!record) throw new CaseError(404, `${label} not found.`);
  return record;
}

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const member of Object.values(value)) freeze(member);
    Object.freeze(value);
  }
  return value;
}

export function createApp({ initialCases, initialPeople, clock = () => new Date() } = {}) {
  const seed = createSeedData(clock());
  const startingCases = initialCases ?? seed.cases;
  const startingPeople = initialPeople ?? (initialCases
    ? [...new Map([...seed.people, ...startingCases.map(record => record.accountableOwner)].map(person => [person.id, person])).values()]
    : seed.people);
  let cases = new Map(startingCases.map(record => [record.id, freeze(structuredClone(record))]));
  let people = new Map(startingPeople.map(person => [person.id, { ...person }]));
  let nextCaseNumber = 1043;

  function dashboard(url, now) {
    const filter = url.searchParams.get('filter') ?? 'all';
    if (filter !== 'all' && filter !== 'healthy' && !filters.has(filter)) throw new CaseError(400, 'Unknown dashboard filter.');
    const search = (url.searchParams.get('search') ?? '').trim().toLowerCase();
    const records = [...cases.values()];
    const cards = records.map(record => buildCaseCard(record, now)).reverse().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const visible = cards.filter(card => {
      if (filter === 'healthy' && card.riskFlags.length) return false;
      if (filters.has(filter) && !card.riskFlags.includes(filters.get(filter))) return false;
      return !search || [card.id, card.title, card.requester, card.accountableOwner.name, card.accountableOwner.department,
        card.activeSpecialistDepartment, card.pendingHandoff?.targetDepartment]
        .some(value => value?.toLowerCase().includes(search));
    });
    return { metrics: computeMetrics(records, now), cases: visible, people: [...people.values()], specialistDepartments: SPECIALIST_DEPARTMENTS };
  }

  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      const { pathname } = url;
      const method = request.method;
      if ((method === 'GET' || method === 'HEAD') && pathname === '/favicon.ico') {
        response.writeHead(204, headers);
        return response.end();
      }
      if ((method === 'GET' || method === 'HEAD') && staticFiles.has(pathname)) {
        const [filename, type] = staticFiles.get(pathname);
        const content = await readFile(new URL(`../public/${filename}`, import.meta.url));
        return send(response, 200, method === 'HEAD' ? undefined : content, type);
      }
      if (method === 'GET' && pathname === '/api/health') return send(response, 200, { status: 'ok' });
      if (method === 'GET' && pathname === '/api/dashboard') return send(response, 200, dashboard(url, clock()));
      if ((method === 'POST' || method === 'PATCH') &&
          (request.headers['sec-fetch-site'] === 'cross-site' ||
           (request.headers.origin && request.headers.origin !== `http://${request.headers.host}`))) {
        throw new CaseError(400, 'Use the same origin as the application.');
      }
      if (method === 'POST' && pathname === '/api/demo/reset') {
        await readPayload(request, schemas.reset, true);
        const now = clock();
        const data = createSeedData(now);
        cases = new Map(data.cases.map(record => [record.id, record]));
        people = new Map(data.people.map(person => [person.id, person]));
        nextCaseNumber = 1043;
        return send(response, 200, dashboard(new URL('/api/dashboard', url), now));
      }
      if (method === 'POST' && pathname === '/api/cases') {
        const payload = await readPayload(request, schemas.create);
        const owner = findRecord(people, payload.ownerId, 'Person');
        if (owner.availability === 'UNAVAILABLE') throw new CaseError(409, 'Choose an owner who can take accountability.');
        while (cases.has(`CF-${nextCaseNumber}`)) nextCaseNumber++;
        const now = clock();
        const record = createCase({ ...payload, id: `CF-${nextCaseNumber}`, owner }, now);
        cases.set(record.id, record);
        nextCaseNumber++;
        response.setHeader('Location', `/api/cases/${record.id}`);
        return send(response, 201, buildCaseCard(record, now));
      }
      const availabilityRoute = /^\/api\/people\/([^/]+)\/availability$/.exec(pathname);
      if (method === 'PATCH' && availabilityRoute) {
        const id = decodeURIComponent(availabilityRoute[1]);
        const { availability } = await readPayload(request, schemas.availability);
        const person = { ...findRecord(people, id, 'Person'), availability };
        const now = clock();
        const affected = [...cases.values()].filter(record => record.accountableOwner.id === id)
          .map(record => changeOwnerAvailability(record, person, now));
        people.set(id, person);
        for (const record of affected) cases.set(record.id, record);
        return send(response, 200, { person, affectedCaseIds: affected.map(record => record.id) });
      }
      const caseRoute = /^\/api\/cases\/([^/]+)(?:\/(updates|handoffs|owner|status)|\/handoffs\/([^/]+)\/respond)?$/.exec(pathname);
      if (caseRoute) {
        const [, encodedId, action, encodedHandoffId] = caseRoute;
        const id = decodeURIComponent(encodedId);
        if (method === 'GET' && !action && !encodedHandoffId) {
          return send(response, 200, buildCaseCard(findRecord(cases, id, 'Case'), clock()));
        }
        if (method === 'POST' && (action || encodedHandoffId)) {
          const schema = { updates: 'update', handoffs: 'handoff', owner: 'owner', status: 'status' }[action] ?? 'response';
          const payload = await readPayload(request, schemas[schema]);
          const record = findRecord(cases, id, 'Case');
          const now = clock();
          let updated;
          switch (schema) {
            case 'update': updated = addUpdate(record, payload, now); break;
            case 'handoff': updated = proposeHandoff(record, payload, now); break;
            case 'owner': updated = transferOwner(record, findRecord(people, payload.ownerId, 'Person'), payload.reason, now); break;
            case 'status': updated = changeCaseStatus(record, payload, now); break;
            case 'response': updated = respondToHandoff(record, decodeURIComponent(encodedHandoffId), payload, now); break;
          }
          cases.set(id, updated);
          return send(response, schema === 'handoff' ? 201 : 200, buildCaseCard(updated, now));
        }
      }
      throw new CaseError(404, 'Route not found.');
    } catch (error) {
      if (error instanceof CaseError) return send(response, error.status, { error: error.message });
      if (error instanceof URIError) return send(response, 400, { error: 'Invalid URL encoding.' });
      console.error(error);
      return send(response, 500, { error: 'An unexpected server error occurred.' });
    }
  });
}

const el = id => document.getElementById(id);
const queue = el('queue-list');
const article = el('case-card');
const dialog = el('editor');
const form = el('editor-form');
const labels = {
  P1_CRITICAL: 'P1 Critical', P2_HIGH: 'P2 High', P3_STANDARD: 'P3 Standard',
  NEW: 'New', IN_PROGRESS: 'In progress', WAITING_CUSTOMER: 'Waiting for customer',
  ESCALATED: 'Escalated', RESOLVED: 'Resolved', PENDING_ACCEPTANCE: 'Pending acceptance',
  ACCEPTED: 'Accepted', AVAILABLE: 'Available', BUSY: 'Busy', UNAVAILABLE: 'Unavailable',
  DELAYED_FIRST_UPDATE: 'Delayed first update', UNACCEPTED_HANDOFF: 'Unaccepted handoff',
  STALE_CASE: 'Stale case', UNAVAILABLE_OWNER: 'Owner unavailable',
};
const eventLabels = {
  CASE_CREATED: 'Case created', AUTO_ACKNOWLEDGMENT: 'Automated receipt', INTERNAL_NOTE_ADDED: 'Internal note added',
  MEANINGFUL_UPDATE_POSTED: 'Meaningful update posted', HANDOFF_PROPOSED: 'Handoff proposed',
  HANDOFF_ACCEPTED: 'Handoff accepted', HANDOFF_DECLINED: 'Handoff declined', HANDOFF_ESCALATED: 'Handoff escalated',
  OWNER_AVAILABILITY_CHANGED: 'Owner availability changed', BACKUP_OWNER_TRANSFERRED: 'Transferred to backup owner',
  OWNER_TRANSFERRED: 'Accountable owner transferred', CASE_RESOLVED: 'Case resolved',
  CASE_REOPENED: 'Case reopened', CASE_STATUS_UPDATED: 'Case details updated',
};
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
let data;
let filter = 'all';
let selectedId;
let searchTimer;
let requestVersion = 0;
let submitEditor;
let mutationInProgress = false;
let editorTrigger;
let feedbackTimer;

function node(tag, className, content) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (content !== undefined && content !== null) item.textContent = content;
  return item;
}

function button(name, testId, action, className = '') {
  const control = node('button', `button ${className}`, name);
  control.type = 'button';
  control.dataset.testid = `action-${testId}`;
  control.addEventListener('click', action);
  return control;
}

function badge(value, tone) {
  return node('span', `badge ${tone}`, labels[value] ?? value);
}

function riskBadge(risk) {
  const item = badge(risk, 'risk');
  item.dataset.testid = 'risk-badge';
  item.dataset.risk = risk;
  return item;
}

function statusBadge(status) {
  const tones = { RESOLVED: 'healthy', ESCALATED: 'risk', WAITING_CUSTOMER: 'warning', NEW: 'neutral' };
  const item = badge(status, tones[status] ?? 'info');
  item.dataset.testid = 'case-status';
  return item;
}

function time(value, className) {
  if (!value) return node('span', className, '—');
  const item = node('time', className, dateFormat.format(new Date(value)));
  item.dateTime = value;
  return item;
}

const minutes = value => value === null ? '—' : `${numberFormat.format(value)} min`;

function facts(entries) {
  const list = node('dl', 'fact-grid');
  for (const [label, value, full] of entries) {
    const fact = node('div', full ? 'fact full' : 'fact');
    const description = node('dd');
    if (value instanceof Node) description.append(value);
    else description.textContent = value;
    fact.append(node('dt', '', label), description);
    list.append(fact);
  }
  return list;
}

function section(title, ...children) {
  const block = node('section', 'case-section');
  if (title) block.append(node('h3', '', title));
  block.append(...children);
  return block;
}

function setFeedback(message, error = false) {
  const target = el('feedback');
  clearTimeout(feedbackTimer);
  target.textContent = message;
  target.classList.toggle('error', error);
  if (message) feedbackTimer = setTimeout(() => setFeedback(''), 8000);
}

async function api(path, method = 'GET', payload) {
  const options = { method };
  if (payload !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(payload);
  }
  const response = await fetch(path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? 'Request failed.');
  return body;
}

async function refresh({ quiet = false, selectMatch = false } = {}) {
  const version = ++requestVersion;
  const params = new URLSearchParams({ filter, search: el('search').value });
  try {
    const next = await api(`/api/dashboard?${params}`);
    if (version !== requestVersion) return;
    const match = next.cases.find(card => card.id === selectedId);
    const selected = match ?? (selectedId && !selectMatch
      ? await api(`/api/cases/${encodeURIComponent(selectedId)}`)
      : next.cases.find(card => !selectedId && card.priority === 'P1_CRITICAL' && card.riskFlags.length) ?? next.cases[0]);
    if (version !== requestVersion) return;
    next.selected = selected;
    if (quiet && JSON.stringify(next) === JSON.stringify(data)) return;
    data = next;
    selectedId = selected?.id;
    render();
  } catch (error) {
    if (version === requestVersion) setFeedback(error.message, true);
  }
}

function render() {
  const { metrics } = data;
  const metricsCards = [
    ['open', 'Open cases', metrics.openCases, `${metrics.totalCases} total`],
    ['average-ttfmu', 'Avg. first update', minutes(metrics.averageTtfmuMinutes), 'Meaningful updates'],
    ['p95-ttfmu', 'P95 first update', minutes(metrics.p95TtfmuMinutes), 'Meaningful updates'],
    ['delayed', 'Delayed updates', metrics.delayedFirstUpdatesCount, 'Awaiting first update', true],
    ['unaccepted', 'Unaccepted handoffs', metrics.unacceptedHandoffsCount, 'Past acceptance SLA', true],
    ['stale', 'Stale cases', metrics.staleCasesCount, 'Past freshness or ETA', true],
    ['unavailable', 'Owner unavailable', metrics.unavailableOwnerAlerts, 'Open cases affected', true],
  ];
  el('metrics').replaceChildren(...metricsCards.map(([id, label, value, detail, alert]) => {
    const card = node('div', alert && value > 0 ? 'kpi alert' : 'kpi');
    card.dataset.testid = `kpi-${id}`;
    card.append(node('div', 'kpi-name', label), node('div', 'kpi-value', value), node('div', 'kpi-detail', detail));
    return card;
  }));
  el('metrics').setAttribute('aria-busy', 'false');
  el('create').disabled = false;
  el('workload').replaceChildren(...metrics.departmentWorkload.map(department => {
    const row = node('tr');
    row.append(...[department.department, department.accountable, department.activeSpecialist, department.pendingHandoffs]
      .map(value => node('td', '', value)));
    return row;
  }));
  renderQueue();
  renderCase(data.selected);
}

function renderQueue() {
  el('queue-count').textContent = `${data.cases.length} of ${data.metrics.totalCases}`;
  const empty = el('queue-empty');
  empty.textContent = data.cases.length ? '' : 'No cases match your filters.';
  empty.hidden = data.cases.length > 0;
  queue.closest('table').hidden = !data.cases.length;
  const focusedCase = document.activeElement?.dataset.caseId;
  queue.replaceChildren(...data.cases.map(card => {
    const item = node('tr');
    item.setAttribute('role', 'row');
    item.dataset.testid = 'queue-row';
    item.dataset.caseId = card.id;
    const control = node('button', 'queue-item', card.title);
    control.type = 'button';
    control.dataset.testid = 'select-case';
    control.dataset.caseId = card.id;
    control.setAttribute('aria-label', `${card.id} ${card.title}`);
    control.setAttribute('aria-controls', 'case-card');
    control.setAttribute('aria-current', String(card.id === selectedId));
    item.classList.toggle('selected', card.id === selectedId);
    control.addEventListener('click', () => {
      selectedId = card.id;
      data.selected = card;
      for (const choice of queue.querySelectorAll('button')) {
        choice.setAttribute('aria-current', String(choice === control));
        choice.closest('tr').classList.toggle('selected', choice === control);
      }
      renderCase(card);
      focusCase();
    });
    const identity = node('div', 'queue-identity');
    identity.append(node('span', 'case-id', card.id), control, badge(card.priority, card.priority === 'P1_CRITICAL' ? 'critical' : 'neutral'));
    const pending = card.pendingHandoff?.targetDepartment;
    const specialist = badge(card.activeSpecialistDepartment ?? (pending ? `${pending} · Pending` : 'Unassigned'),
      card.activeSpecialistDepartment ? 'info' : pending ? 'warning' : 'neutral');
    const risks = node('div', 'badges');
    risks.append(...(card.riskFlags.length ? card.riskFlags.map(riskBadge) : [badge('No active risk', 'healthy')]));
    for (const [label, content] of [
      ['', identity], ['Status', statusBadge(card.status)],
      ['Owner', badge(card.accountableOwner.name, card.accountableOwner.availability === 'UNAVAILABLE' ? 'warning' : 'neutral')],
      ['Specialist', specialist], ['Risk', risks],
    ]) {
      const cell = node('td');
      cell.setAttribute('role', 'cell');
      if (label) {
        const caption = node('span', 'mobile-label', label);
        caption.setAttribute('aria-hidden', 'true');
        cell.append(caption);
      }
      cell.append(content);
      item.append(cell);
    }
    return item;
  }));
  if (focusedCase) [...queue.querySelectorAll('button')].find(item => item.dataset.caseId === focusedCase)?.focus();
}

function focusCase() {
  const title = article.querySelector('.case-title');
  if (!title) return;
  title.focus({ preventScroll: true });
  if (matchMedia('(max-width: 62rem)').matches) article.scrollIntoView({ block: 'start' });
  else title.scrollIntoView({ block: 'nearest' });
}

function renderCase(card) {
  if (!card) {
    delete article.dataset.caseId;
    article.replaceChildren(node('p', 'empty', 'Select a case to view its shared case card.'));
    return;
  }
  const header = node('header', 'case-header');
  const heading = node('div', 'section-heading');
  heading.append(node('h2', '', 'Shared Case Card'), node('span', 'case-id', card.id));
  const title = node('h3', 'case-title', card.title);
  title.tabIndex = -1;
  title.dataset.testid = 'case-title';
  article.dataset.caseId = card.id;
  const status = node('div', 'badges');
  status.append(badge(card.priority, card.priority === 'P1_CRITICAL' ? 'critical' : 'info'),
    statusBadge(card.status));
  for (const risk of card.riskFlags) status.append(riskBadge(risk));
  header.append(heading, title, node('p', 'secondary', card.requester), status);

  const owner = card.accountableOwner;
  const backup = data.people.find(person => person.id === owner.backupOwnerId);
  const assignment = node('div', 'people-grid');
  const ownerBlock = node('div', 'people-block');
  const ownerName = node('p', 'owner-name', owner.name);
  ownerName.dataset.testid = 'accountable-owner';
  ownerBlock.append(node('h3', '', 'Accountable owner'), ownerName,
    node('p', 'secondary', `${owner.department} · ${owner.id}`),
    badge(owner.availability, { AVAILABLE: 'healthy', BUSY: 'warning', UNAVAILABLE: 'risk' }[owner.availability]),
    node('p', 'secondary', backup ? `Backup owner · ${backup.name} (${labels[backup.availability]})` : `Backup owner · ${owner.backupOwnerId ?? 'Unassigned'}`));
  const specialist = node('div', 'people-block');
  const specialistName = node('p', 'owner-name', card.activeSpecialistDepartment ?? 'Unassigned');
  specialistName.dataset.testid = 'active-specialist';
  specialist.append(node('h3', '', 'Active specialist'), specialistName);
  assignment.append(ownerBlock, specialist);
  const ownership = section(null, assignment);
  if (card.riskFlags.includes('UNAVAILABLE_OWNER')) {
    const prompt = node('div', 'backup');
    const canTransfer = backup && backup.availability !== 'UNAVAILABLE';
    prompt.append(node('span', '', canTransfer ? `${backup.name} can take accountability.` : 'Choose another available owner.'));
    if (canTransfer) {
      prompt.append(button('Transfer to backup', 'backup', event => {
        runMutation(`${casePath(card)}/owner`, 'POST',
          { ownerId: backup.id, reason: 'Backup escalation due to accountable owner unavailability.' },
          `Transferred to ${backup.name}.`, event.currentTarget);
      }, 'primary'));
    }
    ownership.append(prompt);
  }

  const details = section('Case progress', facts([
    ['Next action', card.nextAction, true], ['Expected completion', time(card.expectedCompletionAt)],
    ['Customer action required', card.customerActionRequired ? 'Yes' : 'No'],
    ['Opened', time(card.createdAt)], ...(card.resolvedAt ? [['Resolved', time(card.resolvedAt)]] : []),
  ]));
  const elapsed = node('span', '', minutes(card.timeToFirstMeaningfulUpdateMinutes));
  elapsed.dataset.testid = 'case-ttfmu';
  const outcome = node('span', '', card.sla.firstUpdateBreached ? 'Breached' : card.firstMeaningfulUpdateAt ? 'Met' : 'Awaiting update');
  outcome.dataset.testid = 'first-update-sla';
  const sla = section('SLA and update history', facts([
    ['First meaningful update', time(card.firstMeaningfulUpdateAt)], ['Time to first meaningful update', elapsed],
    ['Last meaningful update', time(card.lastMeaningfulUpdateAt)],
    [`First update due · ${card.sla.firstUpdateSlaMinutes} min SLA`, time(card.sla.firstUpdateDueAt)],
    ['First update SLA', outcome],
    ['Freshness window', minutes(card.sla.freshnessMinutes)],
  ]));
  const handoffs = section('Department handoffs',
    ...[card.activeHandoff, card.pendingHandoff].filter(Boolean).map(handoff => renderHandoff(card, handoff)));
  if (!card.activeHandoff && !card.pendingHandoff) handoffs.append(node('p', 'secondary', 'No active or pending handoffs.'));
  const actions = node('div', 'actions');
  if (card.status === 'RESOLVED') {
    actions.append(button('Reopen case', 'reopen', event => runMutation(`${casePath(card)}/status`, 'POST',
      { status: 'IN_PROGRESS', nextAction: 'Review the reopened case and confirm next steps.', expectedCompletionAt: null },
      'Case reopened.', event.currentTarget)));
  } else {
    actions.append(button('Post meaningful update', 'update', () => openUpdate(card), 'primary'),
      button('Add internal note', 'note', () => openUpdate(card, 'internal')),
      button('Edit case progress', 'progress', () => openProgress(card)),
      button('Transfer ownership', 'transfer', () => openTransfer(card)));
    if (!card.pendingHandoff) actions.append(button('Propose handoff', 'propose-handoff', () => openHandoff(card)));
    actions.append(button('Owner availability', 'availability', () => openAvailability(card)),
      button('Mark resolved', 'resolve', () => openEditor('resolve', 'Resolve case', [
        { name: 'nextAction', label: 'Closure note', value: 'Case complete. No further action required.', max: 500 },
      ], values => api(`${casePath(card)}/status`, 'POST', { status: 'RESOLVED', ...values }), 'Case resolved.', 'Resolve')));
  }
  article.replaceChildren(header, ownership, section('Case actions', actions), details, sla, handoffs, renderTimeline(card));
}

function renderHandoff(card, handoff) {
  const block = node('div', 'handoff-block');
  const heading = node('div', 'section-heading');
  const pending = handoff.status === 'PENDING_ACCEPTANCE';
  heading.append(node('h4', '', handoff.targetDepartment), badge(handoff.status, pending ? 'warning' : 'healthy'));
  const entries = [
    ['Next action', handoff.nextAction, true], ['Expected completion', time(handoff.expectedCompletionAt)],
    ['Proposed', time(handoff.proposedAt)], ['Acceptance SLA', minutes(handoff.slaMinutes)],
  ];
  if (pending) entries.push(['Acceptance due', time(card.sla.handoffAcceptanceDueAt)]);
  else entries.push(['Accepted', time(handoff.respondedAt)]);
  block.append(heading, node('p', 'secondary', handoff.summary), facts(entries));
  if (pending) {
    const controls = node('div', 'actions');
    for (const [label, action] of [['Accept', 'accept'], ['Decline', 'decline'], ['Escalate', 'escalate']]) {
      controls.append(button(label, action, () => openEditor(action, `${label} handoff`, [
        { name: 'reason', label: 'Reason (optional)', type: 'textarea', optional: true, omitEmpty: true, max: 500 },
      ], values => api(`${casePath(card)}/handoffs/${encodeURIComponent(handoff.id)}/respond`, 'POST', { action, ...values }),
      `Handoff ${{ accept: 'accepted', decline: 'declined', escalate: 'escalated' }[action]}.`, label),
      action === 'accept' ? 'primary' : ''));
    }
    block.append(controls);
  }
  return block;
}

function renderTimeline(card) {
  const list = node('ol', 'timeline');
  for (const event of [...card.timeline].reverse()) {
    const item = node('li');
    item.dataset.testid = 'timeline-item';
    item.dataset.event = event.type;
    const detail = [
      event.targetDepartment,
      event.previousOwnerName ? `${event.previousOwnerName} → ${event.ownerName}` : event.ownerName,
      event.availability ? `${labels[event.previousAvailability]} → ${labels[event.availability]}` : null,
      event.status ? labels[event.status] : null,
      event.nextAction, event.message,
    ].filter(Boolean).join(' · ');
    item.append(node('strong', '', eventLabels[event.type] ?? event.type), time(event.at, 'secondary'));
    if (detail) item.append(node('p', '', detail));
    list.append(item);
  }
  return section('Shared Case Timeline', list);
}

function casePath(card) {
  return `/api/cases/${encodeURIComponent(card.id)}`;
}

function localDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function choices(values) {
  return values.map(value => [value, labels[value] ?? value]);
}

function ownerChoices(exceptId) {
  return data.people.filter(person => person.id !== exceptId && person.availability !== 'UNAVAILABLE')
    .map(person => [person.id, `${person.name} · ${person.department}`]);
}

function openEditor(action, title, fields, callback, success, submitLabel = 'Save') {
  if (mutationInProgress) return;
  setFeedback('');
  editorTrigger = document.activeElement;
  form.dataset.testid = `form-${action}`;
  el('editor-submit').dataset.testid = `submit-${action}`;
  el('editor-title').textContent = title;
  el('editor-submit').textContent = submitLabel;
  el('editor-error').textContent = '';
  el('editor-fields').replaceChildren(...fields.map(field => {
    const label = node('label', field.type === 'checkbox' ? 'checkbox' : '', field.label);
    const control = node(field.options ? 'select' : field.type === 'textarea' ? 'textarea' : 'input');
    control.name = field.name;
    control.id = `editor-field-${field.name}`;
    label.htmlFor = control.id;
    if (field.options) {
      control.append(...field.options.map(([value, caption]) => new Option(caption, value)));
    } else if (field.type !== 'textarea') {
      control.type = field.type ?? 'text';
    }
    if (field.max !== undefined) {
      if (field.type === 'number') control.max = field.max;
      else control.maxLength = field.max;
    }
    if (field.min !== undefined) control.min = field.min;
    if (field.type === 'checkbox') control.checked = field.value ?? false;
    else {
      control.required = !field.optional;
      if (field.value !== undefined) control.value = field.value;
    }
    label.append(control);
    return label;
  }));
  submitEditor = () => {
    const values = {};
    for (const field of fields) {
      const control = form.elements.namedItem(field.name);
      const value = control.value.trim();
      if (!value && field.omitEmpty) continue;
      if (field.type === 'checkbox') values[field.name] = control.checked;
      else if (field.type === 'datetime-local') values[field.name] = value ? new Date(value).toISOString() : null;
      else if (field.type === 'number') values[field.name] = Number(value);
      else values[field.name] = value;
    }
    return callback(values);
  };
  form.dataset.success = success;
  dialog.showModal();
}

function openUpdate(card, kind = 'meaningful') {
  const meaningful = kind === 'meaningful';
  openEditor(meaningful ? 'update' : 'note', meaningful ? 'Post meaningful update' : 'Add internal note', [
    { name: 'message', label: meaningful ? 'Progress or customer-facing update' : 'Internal note', type: 'textarea', max: 2000 },
  ], values => api(`${casePath(card)}/updates`, 'POST', { kind, ...values }),
  meaningful ? 'Meaningful update posted.' : 'Internal note added.', 'Post');
}

function openProgress(card) {
  openEditor('progress', 'Edit case progress', [
    { name: 'status', label: 'Status', options: choices([
      ...(card.status === 'NEW' ? ['NEW'] : []), 'IN_PROGRESS', 'WAITING_CUSTOMER', 'ESCALATED',
    ]), value: card.status },
    { name: 'nextAction', label: 'Next action', type: 'textarea', value: card.nextAction, max: 500 },
    { name: 'expectedCompletionAt', label: 'Expected completion', type: 'datetime-local', optional: true, value: localDate(card.expectedCompletionAt) },
    { name: 'customerActionRequired', label: 'Customer action required', type: 'checkbox', value: card.customerActionRequired },
  ], values => api(`${casePath(card)}/status`, 'POST', values), 'Case progress updated.');
}

function openTransfer(card) {
  openEditor('transfer', 'Transfer accountable ownership', [
    { name: 'ownerId', label: 'New accountable owner', options: [['', 'Select an owner'], ...ownerChoices(card.accountableOwner.id)] },
    { name: 'reason', label: 'Transfer reason', type: 'textarea', max: 500 },
  ], values => api(`${casePath(card)}/owner`, 'POST', values), 'Accountable owner transferred.', 'Transfer');
}

function openHandoff(card) {
  openEditor('propose-handoff', 'Propose department handoff', [
    { name: 'targetDepartment', label: 'Specialist department', options: [['', 'Select a department'], ...choices(data.specialistDepartments)] },
    { name: 'summary', label: 'Handoff summary', type: 'textarea', max: 1000 },
    { name: 'nextAction', label: 'Next action', max: 500 },
    { name: 'expectedCompletionAt', label: 'Expected completion', type: 'datetime-local',
      value: localDate(Date.parse(card.expectedCompletionAt) > Date.now() ? card.expectedCompletionAt : Date.now() + 3_600_000) },
    { name: 'slaMinutes', label: 'Acceptance SLA (minutes)', type: 'number', min: 1, max: 10080, value: 60 },
  ], values => api(`${casePath(card)}/handoffs`, 'POST', values), 'Handoff proposed.', 'Propose');
}

function openAvailability(card) {
  const owner = card.accountableOwner;
  openEditor('availability', `Availability for ${owner.name}`, [
    { name: 'availability', label: 'Availability', options: choices(['AVAILABLE', 'BUSY', 'UNAVAILABLE']), value: owner.availability },
  ], values => api(`/api/people/${encodeURIComponent(owner.id)}/availability`, 'PATCH', values), 'Owner availability updated.');
}

async function runMutation(path, method, payload, success, control) {
  if (mutationInProgress) return;
  mutationInProgress = true;
  setFeedback('');
  control.disabled = true;
  try {
    await api(path, method, payload);
    await refresh();
    if (document.activeElement === document.body || document.activeElement === control) focusCase();
    setFeedback(success);
  } catch (error) {
    setFeedback(error.message, true);
  } finally {
    control.disabled = false;
    mutationInProgress = false;
  }
}

el('create').addEventListener('click', () => {
  openEditor('create', 'Create case', [
    { name: 'title', label: 'Title', max: 140 }, { name: 'requester', label: 'Requester', max: 140 },
    { name: 'priority', label: 'Priority', options: choices(['P1_CRITICAL', 'P2_HIGH', 'P3_STANDARD']), value: 'P3_STANDARD' },
    { name: 'ownerId', label: 'Accountable owner', options: [['', 'Select an owner'], ...ownerChoices()] },
    { name: 'nextAction', label: 'Next action', type: 'textarea', max: 500 },
    { name: 'expectedCompletionAt', label: 'Expected completion (optional)', type: 'datetime-local', optional: true },
    { name: 'customerActionRequired', label: 'Customer action required', type: 'checkbox' },
  ], async values => {
    const created = await api('/api/cases', 'POST', values);
    selectedId = created.id;
    resetFilters();
  }, 'Case created.', 'Create case');
});

function setFilter(value) {
  filter = value;
  for (const tab of el('filters').querySelectorAll('button')) {
    tab.setAttribute('aria-pressed', String(tab.dataset.filter === value));
  }
}

function resetFilters() {
  el('search').value = '';
  clearTimeout(searchTimer);
  setFilter('all');
}

el('reset').addEventListener('click', () => {
  openEditor('reset', 'Reset demo scenarios', [], async () => {
    await api('/api/demo/reset', 'POST', {});
    selectedId = undefined;
    resetFilters();
  }, 'Synthetic scenarios restored.', 'Reset demo');
  el('editor-fields').append(node('p', '', 'Restore all six synthetic cases and discard demo changes?'));
});
el('filters').addEventListener('click', event => {
  const tab = event.target.closest('button[data-filter]');
  if (!tab) return;
  clearTimeout(searchTimer);
  setFilter(tab.dataset.filter);
  refresh({ selectMatch: true });
});
el('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => refresh({ selectMatch: true }), 180);
});
dialog.querySelectorAll('[data-close]').forEach(control => control.addEventListener('click', () => {
  if (!mutationInProgress) dialog.close();
}));
dialog.addEventListener('cancel', event => {
  if (mutationInProgress) event.preventDefault();
});
form.addEventListener('invalid', event => {
  const control = event.target;
  el('editor-error').textContent = control.validity.valueMissing
    ? 'Complete the required fields.'
    : control.validationMessage;
}, true);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (mutationInProgress) return;
  mutationInProgress = true;
  el('editor-submit').disabled = true;
  el('editor-error').textContent = '';
  try {
    await submitEditor();
    const trigger = editorTrigger;
    dialog.close();
    await refresh();
    if (form.dataset.testid === 'form-create') focusCase();
    else if (!trigger?.isConnected && document.activeElement === document.body) {
      const replacement = [...article.querySelectorAll('button')].find(button => button.dataset.testid === trigger?.dataset.testid);
      if (replacement) replacement.focus({ preventScroll: true });
      else focusCase();
    }
    setFeedback(form.dataset.success);
  } catch (error) {
    el('editor-error').textContent = error.message;
  } finally {
    mutationInProgress = false;
    el('editor-submit').disabled = false;
  }
});

refresh();
setInterval(() => {
  if (!document.hidden && !dialog.open && !mutationInProgress && !article.contains(document.activeElement)) refresh({ quiet: true });
}, 30_000);

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../src/server.mjs';

const windowsBrowsers = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];
const timeout = 10_000;

async function until(description, probe, ms = timeout) {
  const deadline = Date.now() + ms;
  do {
    const result = await probe();
    if (result) return result;
    await delay(60);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for ' + description + '.');
}

async function browserPath() {
  const candidates = process.env.CHROME_PATH ? [process.env.CHROME_PATH] : windowsBrowsers;
  for (const path of candidates) {
    if (await access(path).then(() => true, () => false)) return path;
  }
  throw new Error('Chrome or Edge was not found. Set CHROME_PATH to the browser executable.');
}

async function connect(url, diagnostics) {
  const socket = new WebSocket(url);
  await new Promise((accept, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('Timed out connecting to Chromium DevTools.'));
    }, timeout);
    socket.addEventListener('open', () => { clearTimeout(timer); accept(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Chromium DevTools connection failed.')); }, { once: true });
  });

  const pending = new Map();
  let nextId = 0;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    const request = pending.get(message.id);
    if (request) {
      clearTimeout(request.timer);
      pending.delete(message.id);
      if (message.error) request.reject(new Error(request.method + ': ' + message.error.message));
      else request.accept(message.result);
    }
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails;
      diagnostics.add(details.exception?.description ?? details.text);
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      diagnostics.add(message.params.args.map(arg => arg.description ?? arg.value).join(' '));
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      diagnostics.add(message.params.entry.text);
    }
  });
  socket.addEventListener('close', () => {
    for (const { timer, reject } of pending.values()) {
      clearTimeout(timer);
      reject(new Error('Chromium DevTools disconnected.'));
    }
    pending.clear();
  });
  return {
    close: () => socket.close(),
    send(method, params = {}) {
      return new Promise((accept, reject) => {
        if (socket.readyState !== WebSocket.OPEN) return reject(new Error('Chromium DevTools is disconnected.'));
        const id = ++nextId;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Timed out running ' + method + '.'));
        }, timeout);
        pending.set(id, { accept, reject, timer, method });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

const selector = id => '[data-testid="' + id + '"]';
const row = id => selector('queue-row') + '[data-case-id="' + id + '"]';
const panel = selector('case-card-panel');
const risk = flag => selector('risk-badge') + '[data-risk="' + flag + '"]';
const event = type => panel + ' ' + selector('timeline-item') + '[data-event="' + type + '"]';
const panelStatus = panel + ' ' + selector('case-status');
const kpi = id => selector('kpi-' + id) + ' .kpi-value';

async function exercise(cdp, base, screenshots) {
  async function evaluate(fn, ...args) {
    const result = await cdp.send('Runtime.evaluate', {
      expression: '(' + fn + ')(...' + JSON.stringify(args) + ')',
      awaitPromise: true, returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result.value;
  }

  const content = css => evaluate(query => document.querySelector(query)?.textContent.trim(), css);
  const visibleIds = () => evaluate(query => [...document.querySelectorAll(query)].map(el => el.dataset.caseId), selector('queue-row'));
  const waitForRows = ids => until('queue rows ' + (ids.join(', ') || '(empty)'), async () =>
    JSON.stringify((await visibleIds()).sort()) === JSON.stringify([...ids].sort()));
  const waitForText = (css, expected) => until(css + ' to show "' + expected + '"', async () => await content(css) === expected);
  const shown = css => evaluate(query => Boolean(document.querySelector(query)?.getClientRects().length), css);

  async function click(css) {
    const { x, y } = await evaluate(query => {
      const el = document.querySelector(query);
      if (!el || el.disabled) throw new Error('Unavailable control: ' + query);
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }, css);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  async function fill(css, value) {
    const actual = await evaluate((query, next) => {
      const control = document.querySelector(query);
      control.value = next;
      control.dispatchEvent(new Event('input', { bubbles: true }));
      control.dispatchEvent(new Event('change', { bubbles: true }));
      return control.value;
    }, css, value);
    assert.equal(actual, value, 'Could not set ' + css);
  }

  async function key(key, code, windowsVirtualKeyCode) {
    const fields = { key, code, windowsVirtualKeyCode };
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...fields });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...fields });
  }

  async function checkAccessibleNames() {
    const active = await evaluate(() => Boolean(document.querySelector('dialog[open]')));
    const elements = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';
    const query = elements.split(', ').map(element => active
      ? 'dialog[open] ' + element
      : 'body ' + element + ':not(dialog *)').join(', ');
    const { root } = await cdp.send('DOM.getDocument');
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: query });
    const visible = await evaluate(css => [...document.querySelectorAll(css)].map(el =>
      el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'), query);
    assert.equal(nodeIds.length, visible.length);
    assert.ok(visible.some(Boolean), 'Expected visible controls to audit');
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const names = new Map(nodes.filter(node => !node.ignored && node.name?.value?.trim())
      .map(node => [node.backendDOMNodeId, node.name.value]));
    for (const [index, nodeId] of nodeIds.entries()) {
      if (!visible[index]) continue;
      const { node } = await cdp.send('DOM.describeNode', { nodeId });
      assert.ok(names.has(node.backendNodeId),
        'Missing accessible name for ' + node.nodeName + ' ' + (node.attributes?.join(' ') ?? ''));
    }
  }

  async function openEditor(id) {
    await click(selector('action-' + id));
    assert.ok(await shown('dialog[open] ' + selector('form-' + id)), 'Expected ' + id + ' form');
    await checkAccessibleNames();
  }

  async function submit(id, message) {
    await click(selector('submit-' + id));
    await until('the ' + id + ' dialog to close', async () => !await shown('dialog[open]'));
    await waitForText(selector('toast'), message);
  }

  async function selectCase(id) {
    await click(row(id) + ' ' + selector('select-case'));
    assert.equal(await evaluate(css => document.querySelector(css).dataset.caseId, panel), id);
  }

  async function viewport(width, height) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    const size = await evaluate(() => ({ page: document.scrollingElement.scrollWidth, viewport: innerWidth }));
    assert.equal(size.viewport, width);
    assert.ok(size.page <= size.viewport, 'Horizontal overflow at ' + width + 'px (' + size.page + 'px document)');
  }

  async function screenshot(filename, css) {
    if (!screenshots) return;
    const clip = css ? await evaluate(query => {
      const rect = document.querySelector(query).getBoundingClientRect();
      return { x: rect.x + scrollX, y: rect.y + scrollY, width: rect.width, height: rect.height, scale: 1 };
    }, css) : undefined;
    const result = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: Boolean(clip), clip });
    await writeFile(join(screenshots, filename), Buffer.from(result.data, 'base64'));
  }

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('DOM.enable');
  await cdp.send('Accessibility.enable');
  await cdp.send('Emulation.setLocaleOverride', { locale: 'en-US' });
  const monitorHtmlSinks = () => {
    window.htmlSinkWrites = [];
    for (const prototype of [Element.prototype, ShadowRoot.prototype]) {
      const property = ['inner', 'HTML'].join('');
      const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
      Object.defineProperty(prototype, property, {
        ...descriptor,
        set() {
          window.htmlSinkWrites.push(this.nodeName);
          throw new Error('Unsafe HTML sink used');
        },
      });
    }
  };
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + monitorHtmlSinks + ')();' });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  const navigation = await cdp.send('Page.navigate', { url: base });
  assert.equal(navigation.errorText, undefined);
  await until('the application document', async () => {
    try {
      return await evaluate(url => location.href === url, base);
    } catch (error) {
      if (!/execution context|Cannot find default context/i.test(error.message)) throw error;
      return false;
    }
  });
  const seeded = ['CF-1037', 'CF-1038', 'CF-1039', 'CF-1040', 'CF-1041', 'CF-1042'];
  await waitForRows(seeded);
  assert.equal(await evaluate(() => document.querySelectorAll('[data-testid^="kpi-"]').length), 7);
  for (const [id, value] of Object.entries({
    open: '5', 'average-ttfmu': '15.6 min', 'p95-ttfmu': '20 min',
    delayed: '1', unaccepted: '1', stale: '1', unavailable: '1',
  })) {
    await waitForText(kpi(id), value);
  }

  await checkAccessibleNames();
  await key('Tab', 'Tab', 9);
  assert.equal(await evaluate(() => document.activeElement.textContent.trim()), 'Skip to workspace');
  await key('Enter', 'Enter', 13);
  assert.equal(await evaluate(() => document.activeElement.id), 'workspace');
  await evaluate(() => { document.activeElement.blur(); window.scrollTo(0, 0); });
  await viewport(1280, 900);
  await screenshot('desktop-dashboard.png');
  await screenshot('desktop-case-card.png', panel);
  const smallTargets = await evaluate(() => [...document.querySelectorAll('a[href], button, input, select, textarea, summary')]
    .filter(el => el.getClientRects().length && getComputedStyle(el).position !== 'absolute')
    .filter(el => el.getBoundingClientRect().height < 24).map(el => el.textContent.trim()));
  assert.deepEqual(smallTargets, [], 'Interactive targets must be at least 24px tall (WCAG 2.5.8)');
  await viewport(820, 1050);
  await checkAccessibleNames();
  await viewport(390, 844);
  await checkAccessibleNames();
  assert.equal(await evaluate(css => getComputedStyle(document.querySelector(css)).display, row('CF-1042')), 'grid');
  await screenshot('mobile-queue.png', '#queue');
  await selectCase('CF-1042');
  assert.equal(await evaluate(() => document.activeElement.dataset.testid), 'case-title');
  await screenshot('mobile-card.png', panel);
  await viewport(1280, 900);

  for (const [filter, id, flag, label] of [
    ['delayed', 'CF-1042', 'DELAYED_FIRST_UPDATE', 'Delayed first update'],
    ['unaccepted', 'CF-1041', 'UNACCEPTED_HANDOFF', 'Unaccepted handoff'],
    ['stale', 'CF-1040', 'STALE_CASE', 'Stale case'],
    ['unavailable', 'CF-1039', 'UNAVAILABLE_OWNER', 'Owner unavailable'],
  ]) {
    await click(selector('filter-' + filter));
    await waitForRows([id]);
    await waitForText(row(id) + ' ' + risk(flag), label);
    assert.equal(await evaluate(css => document.querySelectorAll(css).length, row(id) + ' ' + selector('risk-badge')), 1);
  }
  await click(selector('filter-healthy'));
  await waitForRows(['CF-1037', 'CF-1038']);
  await click(selector('filter-all'));
  await waitForRows(seeded);
  await fill(selector('case-search'), 'water pressure');
  await waitForRows(['CF-1038']);
  await fill(selector('case-search'), '');
  await waitForRows(seeded);

  await openEditor('create');
  await click(selector('submit-create'));
  await waitForText(selector('editor-error'), 'Complete the required fields.');
  const field = name => 'dialog[open] [name="' + name + '"]';
  await fill(field('title'), 'Synthetic pressure sensor');
  await fill(field('requester'), 'Synthetic facilities desk');
  await fill(field('ownerId'), 'daniel');
  await fill(field('nextAction'), 'Review the reading.');
  await submit('create', 'Case created.');
  await waitForRows([...seeded, 'CF-1043']);
  await waitForText(selector('case-title'), 'Synthetic pressure sensor');

  await click(selector('filter-delayed'));
  await waitForRows(['CF-1042']);
  await waitForText(selector('case-ttfmu'), '—');
  await openEditor('update');
  await fill(field('message'), 'Confirmed which zones lost power and shared the recovery plan.');
  await submit('update', 'Meaningful update posted.');
  await waitForRows([]);
  await waitForText(selector('case-ttfmu'), '270 min');
  await waitForText(selector('first-update-sla'), 'Breached');
  assert.equal(await shown(panel + ' ' + risk('DELAYED_FIRST_UPDATE')), false);
  await waitForText(kpi('delayed'), '0');
  assert.ok(await shown(event('MEANINGFUL_UPDATE_POSTED')));

  await click(selector('filter-unaccepted'));
  await waitForRows(['CF-1041']);
  await checkAccessibleNames();
  await openEditor('accept');
  await submit('accept', 'Handoff accepted.');
  await waitForRows([]);
  await waitForText(selector('accountable-owner'), 'Daniel Ho');
  await waitForText(selector('active-specialist'), 'Billing & Finance');
  assert.ok(await shown(event('HANDOFF_ACCEPTED')));

  await click(selector('filter-all'));
  await waitForRows([...seeded, 'CF-1043']);
  await selectCase('CF-1043');
  for (const response of ['decline', 'escalate']) {
    await openEditor('propose-handoff');
    await fill(field('targetDepartment'), 'Field Engineering');
    await fill(field('summary'), 'Review the synthetic pressure reading.');
    await fill(field('nextAction'), 'Check sensor calibration.');
    await submit('propose-handoff', 'Handoff proposed.');
    await waitForText(selector('accountable-owner'), 'Daniel Ho');
    await waitForText(selector('active-specialist'), 'Unassigned');
    assert.ok(await shown(event('HANDOFF_PROPOSED')));
    await checkAccessibleNames();
    await openEditor(response);
    await fill(field('reason'), 'Synthetic exercise.');
    const outcome = response === 'decline' ? 'declined' : 'escalated';
    await submit(response, 'Handoff ' + outcome + '.');
    assert.ok(await shown(event('HANDOFF_' + outcome.toUpperCase())));
    await waitForText(selector('accountable-owner'), 'Daniel Ho');
  }
  await waitForText(panelStatus, 'Escalated');

  await click(selector('filter-unavailable'));
  await waitForRows(['CF-1039']);
  await waitForText(selector('accountable-owner'), 'Kenji Sato');
  await openEditor('availability');
  await fill(field('availability'), 'AVAILABLE');
  await submit('availability', 'Owner availability updated.');
  await waitForRows([]);
  await openEditor('availability');
  await fill(field('availability'), 'UNAVAILABLE');
  await submit('availability', 'Owner availability updated.');
  await waitForRows(['CF-1039']);
  await click(selector('action-backup'));
  await waitForText(selector('toast'), 'Transferred to Sofia Alvarez.');
  await waitForRows([]);
  await waitForText(selector('accountable-owner'), 'Sofia Alvarez');
  await waitForText(selector('active-specialist'), 'Vendor Dispatch');
  assert.ok(await shown(event('BACKUP_OWNER_TRANSFERRED')));
  assert.equal(await shown(panel + ' ' + risk('UNAVAILABLE_OWNER')), false);

  await click(selector('filter-all'));
  await waitForRows([...seeded, 'CF-1043']);
  await selectCase('CF-1043');
  await openEditor('transfer');
  await fill(field('ownerId'), 'maya');
  await fill(field('reason'), 'Synthetic coverage rotation.');
  await submit('transfer', 'Accountable owner transferred.');
  await waitForText(selector('accountable-owner'), 'Maya Lin');
  await openEditor('note');
  await click(selector('editor-cancel'));
  await openEditor('progress');
  await key('Escape', 'Escape', 27);
  assert.equal(await shown('dialog[open]'), false);
  await openEditor('resolve');
  await submit('resolve', 'Case resolved.');
  await waitForText(panelStatus, 'Resolved');
  assert.ok(await shown(event('CASE_RESOLVED')));
  await checkAccessibleNames();
  await click(selector('action-reopen'));
  await waitForText(selector('toast'), 'Case reopened.');
  await waitForText(panelStatus, 'In progress');
  await waitForText(selector('accountable-owner'), 'Maya Lin');
  assert.ok(await shown(event('CASE_REOPENED')));

  await openEditor('reset');
  await submit('reset', 'Synthetic scenarios restored.');
  await waitForRows(seeded);
  await waitForText(kpi('delayed'), '1');
  assert.deepEqual(await evaluate(() => window.htmlSinkWrites), []);
}

async function main() {
  const args = process.argv.slice(2);
  assert.ok(!args.length || (args.length === 2 && args[0] === '--screenshots' && args[1]),
    'Usage: node tests/e2e-browser.mjs [--screenshots <dir>]');
  const screenshots = args.length ? resolve(args[1]) : undefined;
  for (const asset of ['index.html', 'app.js']) {
    const source = await readFile(new URL('../public/' + asset, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\binnerHTML\b/);
  }
  const executable = await browserPath();
  const profile = await mkdtemp(join(tmpdir(), 'caseflow-browser-'));
  const demoTime = Date.now();
  const server = createApp({ clock: () => new Date(demoTime) });
  const diagnostics = new Set();
  let browser;
  let cdp;
  let startupError;
  let browserOutput = '';
  try {
    if (screenshots) await mkdir(screenshots, { recursive: true });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    browser = spawn(executable, [
      '--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
      '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', 'about:blank',
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    browser.on('error', error => { startupError = error; });
    browser.stderr.setEncoding('utf8').on('data', chunk => { browserOutput = (browserOutput + chunk).slice(-4000); });
    const port = await until('the Chromium debugging port', async () => {
      if (startupError) throw startupError;
      if (browser.exitCode !== null || browser.signalCode !== null) throw new Error('Chromium exited during startup.\n' + browserOutput);
      const contents = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return '';
      });
      return Number(contents.split('\n')[0]) || null;
    }, 20_000);
    const target = await until('a Chromium page target', async () => {
      const list = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(1500) })
        .then(response => response.json()).catch(() => []);
      return list.find(entry => entry.type === 'page' && entry.webSocketDebuggerUrl);
    });
    cdp = await connect(target.webSocketDebuggerUrl, diagnostics);
    await exercise(cdp, 'http://127.0.0.1:' + server.address().port + '/', screenshots);
    assert.deepEqual([...diagnostics], [], 'Expected zero browser console errors or page exceptions');
    console.log('CaseFlow AI browser E2E passed.');
  } finally {
    if (cdp) {
      await cdp.send('Browser.close').catch(() => {});
      cdp.close();
    }
    if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
      browser.kill();
      await until('Chromium to exit', () => browser.exitCode !== null || browser.signalCode !== null).catch(() => {});
    }
    if (server.listening) {
      await new Promise((accept, reject) => server.close(error => error ? reject(error) : accept()));
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

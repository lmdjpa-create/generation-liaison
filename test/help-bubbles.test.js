const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { browserPath, launchBrowser } = require('../entraide-independante/test/browser-driver');

const script = fs.readFileSync(path.join(__dirname, '..', 'help-bubbles.js'), 'utf8');

test('senior help uses one controller and remains open when focus enters its content', { skip: !browserPath }, async () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = app.indexOf('    function configurerExplicationsTemporisees()');
  const end = app.indexOf('    async function initApp()', start);
  assert.ok(start >= 0 && end > start);
  const legacy = app.slice(start, end);
  const server = http.createServer((req, res) => {
    if (req.url === '/help-bubbles.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end(script);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><script defer src="/help-bubbles.js"></script>
      <script>${legacy}window.addEventListener('DOMContentLoaded', configurerExplicationsTemporisees);</script></head>
      <body><button id="action">Action</button><details class="senior-explanation" data-help-for="#action">
      <summary>Explications</summary><div class="gl-help-bubble">Aide</div></details>
      <details class="senior-explanation" id="legacy-help"><summary>Autres explications</summary>
      <div class="gl-help-bubble">Autre aide <a href="#action">Action</a></div></details></body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.page(`http://127.0.0.1:${server.address().port}/`,
      "document.readyState === 'complete' && !!document.querySelector('[data-help-enhanced]')");
    await page.evaluate(`(() => {
      const details = document.querySelector('.senior-explanation');
      const summary = details.querySelector('summary');
      for (const element of [details, summary]) {
        element.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
      }
    })()`);
    await page.wait("document.querySelector('.senior-explanation').open", 5000);
    await page.evaluate("document.querySelector('.senior-explanation summary').focus(); document.querySelector('.gl-help-bubble').focus()");
    assert.equal(await page.evaluate("document.querySelector('.senior-explanation').open"), true);
    assert.equal(await page.evaluate("document.activeElement.matches('.gl-help-bubble')"), true);
    await page.evaluate(`(() => {
      const summary = document.querySelector('#legacy-help summary');
      summary.focus();
      summary.click();
      summary.click();
    })()`);
    assert.equal(await page.evaluate("document.querySelector('#legacy-help').open"), false);
    await page.evaluate("new Promise(resolve => setTimeout(resolve, 2200))");
    assert.equal(await page.evaluate("document.querySelector('#legacy-help').open"), false);
    await page.evaluate("document.querySelector('#legacy-help summary').blur(); document.querySelector('#legacy-help summary').focus()");
    await page.wait("document.querySelector('#legacy-help').open", 5000);
    await page.evaluate("document.querySelector('#legacy-help').dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }))");
    assert.equal(await page.evaluate("document.querySelector('#legacy-help').open"), true);
    await page.evaluate(`(() => {
      const details = document.querySelector('#legacy-help');
      details.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
      details.querySelector('summary').blur();
    })()`);
    assert.equal(await page.evaluate("document.querySelector('#legacy-help').open"), true);
    await page.evaluate("document.querySelector('#legacy-help').dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }))");
    assert.equal(await page.evaluate("document.querySelector('#legacy-help').open"), false);
    await page.evaluate("document.querySelector('#legacy-help summary').focus()");
    await page.wait("document.querySelector('#legacy-help').open", 5000);
    await page.evaluate(`(() => {
      const details = document.querySelector('#legacy-help');
      const summary = details.querySelector('summary');
      summary.click();
      summary.click();
      details.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
    })()`);
    assert.equal(await page.evaluate("document.querySelector('#legacy-help').open"), true);
    await page.evaluate(`(() => {
      const details = document.querySelector('#legacy-help');
      details.querySelector('summary').click();
      details.querySelector('summary').blur();
      details.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'touch' }));
    })()`);
    await page.evaluate("new Promise(resolve => setTimeout(resolve, 2200))");
    assert.equal(await page.evaluate("document.querySelector('#legacy-help').open"), false);
    await page.evaluate("document.querySelector('#legacy-help summary').focus()");
    await page.wait("document.querySelector('#legacy-help').open", 5000);
    await page.evaluate(`(() => {
      document.querySelector('#legacy-help a').focus();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    })()`);
    assert.equal(await page.evaluate("document.querySelector('#legacy-help').open"), false);
    assert.equal(await page.evaluate("document.activeElement.matches('#legacy-help summary')"), true);
    await page.evaluate("new Promise(resolve => setTimeout(resolve, 2200))");
    assert.equal(await page.evaluate("document.querySelector('#legacy-help').open"), false);
    await page.evaluate(`(() => {
      const summary = document.querySelector('#legacy-help summary');
      summary.blur();
      summary.focus();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    })()`);
    await page.evaluate("new Promise(resolve => setTimeout(resolve, 2200))");
    assert.equal(await page.evaluate("document.querySelector('#legacy-help').open"), false);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

function setup({ closedParent = false, homepage = false } = {}) {
  const timers = new Map();
  let nextTimer = 0;
  const makeNode = () => ({
    events: {}, attrs: {}, addEventListener(type, fn) { this.events[type] = fn; },
    getAttribute(name) { return this.attrs[name] || null; },
    setAttribute(name, value) { this.attrs[name] = value; },
    contains(node) { return this === node; },
    getBoundingClientRect() { return { left: 490, top: 400, bottom: 450 }; }
  });
  const button = makeNode();
  const summary = homepage ? button : makeNode();
  const bubble = {
    ...makeNode(), style: {}, offsetWidth: 200, offsetHeight: 100,
    hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  };
  const details = {
    ...makeNode(), open: false, dataset: {},
    parentElement: { closest() { return closedParent ? {} : null; } },
    querySelector(selector) { return selector === 'summary' ? summary : bubble; },
    getAttribute() { return homepage ? null : '#action'; },
    contains(node) { return node === summary || node === bubble; }
  };
  const document = {
    readyState: 'complete', activeElement: null, events: {},
    querySelectorAll(selector) {
      if (selector === '#action') return [button];
      if (selector === 'details[data-help-for], details.info-card') return [details];
      return [];
    },
    addEventListener(type, fn) { this.events[type] = fn; }
  };
  const window = { innerWidth: 600, innerHeight: 500, addEventListener() {} };
  vm.runInNewContext(script, {
    document, window, Set,
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); }
  });
  return { button, summary, bubble, details, document, timers };
}

test('a button shows its help after two seconds, closes on leave and never invokes the action', () => {
  const { button, bubble, details, timers } = setup();
  button.events.pointerenter({ pointerType: 'mouse' });
  assert.equal(details.open, false);
  assert.equal(timers.get(1).delay, 2000);
  assert.equal(button.attrs['aria-describedby'], 'gl-help-description-1');
  button.events.pointerleave({ relatedTarget: null });
  assert.equal(timers.size, 0);
  button.events.pointerenter({ pointerType: 'mouse' });
  timers.get(2).callback();
  assert.equal(details.open, true);
  assert.equal(bubble.style.left, '392px');
  assert.equal(bubble.style.top, '300px');
  button.events.pointerleave({ relatedTarget: null });
  assert.equal(details.open, false);
});

test('keyboard focus opens help and Escape dismisses it; touch uses the native help control', () => {
  const { button, summary, details, document, timers } = setup();
  button.events.pointerenter({ pointerType: 'touch' });
  assert.equal(timers.size, 0);
  document.activeElement = button;
  button.events.focus();
  assert.equal(timers.get(1).delay, 2000);
  timers.get(1).callback();
  assert.equal(details.open, true);
  document.events.keydown({ key: 'Escape' });
  assert.equal(details.open, false);
  summary.events.click();
  details.open = true;
  details.events.toggle();
  assert.equal(details.open, true);
  details.events.pointerleave({ relatedTarget: null });
  assert.equal(details.open, true);
});

test('help content can receive keyboard focus for scrolling and Escape returns focus', () => {
  const { button, bubble, details, document, timers } = setup();
  assert.equal(bubble.attrs.tabindex, '0');
  button.focus = () => {
    document.activeElement = button;
    button.events.focus();
  };
  document.activeElement = button;
  button.events.focus();
  timers.get(1).callback();
  timers.delete(1);
  document.activeElement = bubble;
  document.events.keydown({ key: 'Escape' });
  assert.equal(details.open, false);
  assert.equal(document.activeElement, button);
  assert.equal(timers.size, 0);
});

test('Escape cancels help waiting to open after focus or pointer hover', () => {
  for (const trigger of ['focus', 'pointerenter']) {
    const { button, details, document, timers } = setup();
    if (trigger === 'focus') {
      document.activeElement = button;
      button.events.focus();
    } else {
      button.events.pointerenter({ pointerType: 'mouse' });
    }
    assert.equal(timers.size, 1);
    document.events.keydown({ key: 'Enter' });
    assert.equal(timers.size, 1);
    document.events.keydown({ key: 'Escape' });
    assert.equal(timers.size, 0);
    assert.equal(details.open, false);
  }
});

test('Escape returns focus from help content to its trigger without reopening it', () => {
  const { button, bubble, details, document, timers } = setup();
  const link = {};
  bubble.contains = node => node === link;
  button.focus = () => {
    document.activeElement = button;
    button.events.focus();
  };
  document.activeElement = button;
  button.events.focus();
  timers.get(1).callback();
  timers.delete(1);
  assert.equal(details.open, true);
  document.activeElement = link;
  document.events.keydown({ key: 'Escape' });
  assert.equal(details.open, false);
  assert.equal(document.activeElement, button);
  assert.equal(timers.size, 0);
});

test('a help bubble stays open while moving into it and cannot open inside a collapsed section', () => {
  const { button, bubble, details, timers } = setup();
  button.events.pointerenter({ pointerType: 'mouse' });
  timers.get(1).callback();
  button.events.pointerleave({ relatedTarget: bubble });
  assert.equal(details.open, true);
  details.events.pointerleave({ relatedTarget: null });
  assert.equal(details.open, false);
  const collapsed = setup({ closedParent: true });
  collapsed.button.events.pointerenter({ pointerType: 'mouse' });
  assert.equal(collapsed.timers.size, 0);
});

test('a pending help bubble does not reopen a section that was collapsed during the delay', () => {
  const { button, details, timers } = setup();
  button.events.pointerenter({ pointerType: 'mouse' });
  details.parentElement.closest = () => ({});
  timers.get(1).callback();
  assert.equal(details.open, false);
});

test('help still appears when the pointer leaves a control that retains keyboard focus', () => {
  const { button, details, document, timers } = setup();
  button.events.pointerenter({ pointerType: 'mouse' });
  const timer = [...timers.keys()][0];
  document.activeElement = button;
  button.events.focus();
  assert.equal([...timers.keys()][0], timer);
  button.events.pointerleave({ type: 'pointerleave', pointerType: 'mouse', relatedTarget: null });
  assert.equal(timers.size, 1);
  [...timers.values()][0].callback();
  assert.equal(details.open, true);
});

test('help still appears when focus leaves a control that remains under the pointer', () => {
  const { button, details, document, timers } = setup();
  document.activeElement = button;
  button.events.focus();
  const timer = [...timers.keys()][0];
  button.events.pointerenter({ pointerType: 'mouse' });
  assert.equal([...timers.keys()][0], timer);
  document.activeElement = null;
  button.events.focusout({ type: 'focusout', relatedTarget: null });
  assert.equal(timers.size, 1);
  [...timers.values()][0].callback();
  assert.equal(details.open, true);
});

test('pending help is cancelled when neither focus nor pointer remains', () => {
  const { button, document, timers } = setup();
  button.events.pointerenter({ pointerType: 'mouse' });
  document.activeElement = button;
  button.events.focus();
  button.events.pointerleave({ type: 'pointerleave', pointerType: 'mouse', relatedTarget: null });
  document.activeElement = null;
  button.events.focusout({ type: 'focusout', relatedTarget: null });
  assert.equal(timers.size, 0);
});

test('automatic help remains open when focus is inside the associated control', () => {
  const { button, details, document, timers } = setup();
  const field = {};
  button.contains = node => node === button || node === field;
  button.events.pointerenter({ pointerType: 'mouse' });
  timers.get(1).callback();
  document.activeElement = field;
  button.events.pointerleave({ pointerType: 'mouse', relatedTarget: null });
  assert.equal(details.open, true);
  document.activeElement = null;
  button.events.focusout({ relatedTarget: null });
  assert.equal(details.open, false);
});

test('help remains visible when its trigger is above or below the viewport', () => {
  for (const [rect, expectedTop] of [
    [{ left: 20, top: -300, bottom: -250 }, '8px'],
    [{ left: 20, top: 900, bottom: 950 }, '392px']
  ]) {
    const { button, bubble, details, timers } = setup();
    button.getBoundingClientRect = () => rect;
    button.events.focus();
    timers.get(1).callback();
    assert.equal(details.open, true);
    assert.equal(bubble.style.top, expectedTop);
  }
});

test('homepage disclosures use the same timed help and keep their native click behavior', () => {
  const { button, details, timers } = setup({ homepage: true });
  button.events.pointerenter({ pointerType: 'mouse' });
  assert.equal(timers.get(1).delay, 2000);
  timers.get(1).callback();
  assert.equal(details.open, true);
  button.events.click();
  assert.equal(details.open, true);
});

test('help opened by a mouse click closes on mouse leave, without closing when entering the bubble', () => {
  const { summary, bubble, details, document } = setup({ homepage: true });
  summary.events.pointerdown({ pointerType: 'mouse' });
  summary.events.click({ detail: 1 });
  details.open = true;
  document.activeElement = summary;
  summary.events.pointerleave({ pointerType: 'mouse', relatedTarget: bubble });
  assert.equal(details.open, true);
  details.events.pointerleave({ pointerType: 'mouse', relatedTarget: null });
  assert.equal(details.open, false);
});

test('help opened by touch or keyboard stays open when the pointer leaves', () => {
  for (const [pointerType, detail] of [['touch', 1], ['mouse', 0]]) {
    const { summary, details } = setup({ homepage: true });
    summary.events.pointerdown({ pointerType });
    summary.events.click({ detail });
    details.open = true;
    details.events.pointerleave({ pointerType: 'mouse', relatedTarget: null });
    assert.equal(details.open, true);
  }
});

test('informational disclosures close on mouse leave without interrupting focused content', () => {
  const handlers = {};
  const summaryHandlers = {};
  const summary = { addEventListener: (type, handler) => { summaryHandlers[type] = handler; } };
  const link = {};
  const details = {
    open: false,
    querySelector: () => summary,
    contains: node => node === summary || node === link,
    addEventListener: (type, handler) => { handlers[type] = handler; }
  };
  const document = {
    readyState: 'complete', activeElement: summary,
    querySelectorAll: selector => selector === 'details.landing-disclosure, details[data-close-on-mouse-leave]' ? [details] : []
  };
  vm.runInNewContext(script, { document, window: {} });
  summaryHandlers.pointerdown({ pointerType: 'mouse' });
  summaryHandlers.click({ detail: 1 });
  details.open = true;
  handlers.pointerleave({ pointerType: 'touch', relatedTarget: null });
  assert.equal(details.open, true);
  handlers.pointerleave({ pointerType: 'mouse', relatedTarget: link });
  assert.equal(details.open, true);
  document.activeElement = link;
  handlers.pointerleave({ pointerType: 'mouse', relatedTarget: null });
  assert.equal(details.open, true);
  document.activeElement = summary;
  handlers.pointerleave({ pointerType: 'mouse', relatedTarget: null });
  assert.equal(details.open, false);
  summaryHandlers.pointerdown({ pointerType: 'touch' });
  summaryHandlers.click({ detail: 1 });
  details.open = true;
  handlers.pointerleave({ pointerType: 'mouse', relatedTarget: null });
  assert.equal(details.open, true);
  details.open = false;
  summaryHandlers.click({ detail: 0 });
  details.open = true;
  handlers.pointerleave({ pointerType: 'mouse', relatedTarget: null });
  assert.equal(details.open, true);
});

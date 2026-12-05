const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const script = fs.readFileSync(path.join(__dirname, '..', 'help-bubbles.js'), 'utf8');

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

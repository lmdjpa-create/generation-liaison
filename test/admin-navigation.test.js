const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

test('administrator can open the public outings agenda without sharing the session', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('<section id="admin-view"');
  const end = source.indexOf('<button id="refresh-button"', start);
  assert.ok(start >= 0 && end > start);
  assert.match(source.slice(start, end), /<a class="button secondary public-agenda-link" href="https:\/\/lmdjpa-create\.github\.io\/generation-liaison\/" target="_blank" rel="noopener noreferrer">Agenda des sorties<\/a>/);
});

test('administrator navigation moves focus to the selected section heading', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = source.indexOf('    (function initAdminNav() {');
  const end = source.indexOf('    })();', start) + '    })();'.length;
  assert.ok(start >= 0 && end > start);

  const heading = () => ({
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    focus() { this.focused = true; }
  });
  const panels = ['overview', 'accounts'].map(section => ({
    dataset: { section },
    hidden: false,
    heading: heading(),
    querySelector(selector) { return selector === 'h2' ? this.heading : null; }
  }));
  const items = ['overview', 'accounts'].map(target => ({
    dataset: { target },
    classList: { toggle(name, active) { this[name] = active; } },
    setAttribute(name, value) { this[name] = value; }
  }));
  const nav = {
    querySelectorAll: () => items,
    addEventListener(name, handler) { this.handler = handler; }
  };
  const stats = { hidden: true };
  const context = {
    document: {
      getElementById: id => id === 'admin-nav' ? nav : stats,
      querySelectorAll: () => panels
    },
    adminCan: () => true,
    window: { scrollTo() {} }
  };

  vm.runInNewContext(source.slice(start, end), context);
  assert.equal(panels[0].heading.focused, undefined);
  nav.handler({ target: { closest: () => items[1] } });

  assert.equal(panels[0].hidden, true);
  assert.equal(panels[1].hidden, false);
  assert.equal(panels[1].heading.attributes.tabindex, '-1');
  assert.equal(panels[1].heading.focused, true);
  assert.equal(items[1]['aria-current'], 'page');
  assert.match(source, /\.admin-content \.panel h2:focus\s*\{\s*outline: 3px solid #163b72/);
});

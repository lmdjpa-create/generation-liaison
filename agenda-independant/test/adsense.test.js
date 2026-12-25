'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { ADSENSE_SLOTS, createAdsenseManager } = require('../adsense');

function createElement(tagName) {
  return {
    tagName,
    attributes: {},
    style: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    remove() {
      this.isConnected = false;
      if (this.parentElement) {
        const index = this.parentElement.children.indexOf(this);
        if (index !== -1) this.parentElement.children.splice(index, 1);
      }
    }
  };
}

function createEnvironment(origin) {
  const scripts = [];
  const window = { adsbygoogle: [] };
  const document = {
    head: { append: script => scripts.push(script) },
    createElement
  };
  const createContainer = () => {
    const placeholder = { hidden: false };
    const children = [];
    return {
      children,
      placeholder,
      querySelector: selector => selector === '.ad-slot-placeholder' ? placeholder : null,
      append(element) {
        element.parentElement = this;
        element.isConnected = true;
        children.push(element);
      }
    };
  };
  return { window, document, location: { origin }, scripts, createContainer };
}

test('does not load AdSense outside the production site origin', () => {
  const environment = createEnvironment('https://lmdjpa-create.github.io');
  const adsense = createAdsenseManager(environment);
  const container = environment.createContainer();

  assert.equal(adsense.mount(container, ADSENSE_SLOTS.afterSearch), false);
  assert.equal(environment.scripts.length, 0);
  assert.equal(container.children.length, 0);
  assert.equal(container.placeholder.hidden, false);
});

test('loads one script and queues only connected ad slots on the production origin', () => {
  const environment = createEnvironment('https://generation-liaison.fr');
  const adsense = createAdsenseManager(environment);
  const removedContainer = environment.createContainer();
  const activeContainer = environment.createContainer();

  adsense.mount(removedContainer, ADSENSE_SLOTS.afterSearch);
  removedContainer.children[0].isConnected = false;
  adsense.mount(activeContainer, ADSENSE_SLOTS.betweenAgendas);

  assert.equal(environment.scripts.length, 1);
  assert.equal(environment.scripts[0].src,
    'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-0597328941133117');
  assert.equal(environment.scripts[0].crossOrigin, 'anonymous');
  environment.scripts[0].onload();

  assert.equal(environment.window.adsbygoogle.length, 1);
  assert.equal(activeContainer.children[0].className, 'adsbygoogle');
  assert.equal(activeContainer.children[0].attributes['data-ad-slot'], ADSENSE_SLOTS.betweenAgendas);
  assert.equal(activeContainer.placeholder.hidden, true);
});

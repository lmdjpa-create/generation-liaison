const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const browserPath = [
  process.env.ENTRAIDE_BROWSER_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome'
].filter(Boolean).find(filename => fs.existsSync(filename));

const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function launchBrowser() {
  if (!browserPath) throw new Error('Set ENTRAIDE_BROWSER_PATH to a Chromium/Edge executable.');
  const directory = fs.mkdtempSync(path.join(__dirname, 'browser-fixture-'));
  const child = spawn(browserPath, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-extensions',
    '--disable-sync', '--metrics-recording-only', '--remote-debugging-port=0',
    `--user-data-dir=${directory}`, 'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let exited = false;
  const exit = new Promise(resolve => child.once('exit', () => { exited = true; resolve(); }));
  let socket;
  async function close() {
    if (socket && socket.readyState === WebSocket.OPEN) {
      try { socket.send(JSON.stringify({ id: 999999, method: 'Browser.close' })); } catch {}
      await Promise.race([exit, pause(5000)]);
      socket.close();
    }
    if (!exited) {
      child.kill('SIGTERM');
      await Promise.race([exit, pause(5000)]);
    }
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 });
  }
  try {
    const endpoint = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('Browser startup timed out.')), 15000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('Browser exited before startup.')); });
      child.stderr.on('data', data => {
        output = (output + data.toString()).slice(-16000);
        const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/u);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
    });
    socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('Cannot connect to browser debugger.')), { once: true });
    });
    let nextId = 0;
    const pending = new Map();
    const pages = new Map();
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.id && pending.has(message.id)) {
        const entry = pending.get(message.id);
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) entry.reject(new Error(message.error.message));
        else entry.resolve(message.result);
      } else if (message.sessionId && pages.has(message.sessionId)) {
        const page = pages.get(message.sessionId);
        if (message.method === 'Page.javascriptDialogOpening') {
          send('Page.handleJavaScriptDialog', { accept: true }, message.sessionId).catch(() => {});
        }
        if (message.method === 'Network.requestWillBeSent') {
          page.requests.push({ url: message.params.request.url, method: message.params.request.method });
        }
        if (message.method === 'Runtime.exceptionThrown') page.errors.push(message.params.exceptionDetails.text);
      }
    });
    socket.addEventListener('close', () => {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error('Browser disconnected.'));
      }
      pending.clear();
    });
    function send(method, params = {}, sessionId) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Browser command timed out: ${method}`)); }, 15000);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    }
    async function page(url, readyExpression = "document.readyState === 'complete' && !!document.getElementById('service-status')") {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const result = { requests: [], errors: [] };
      pages.set(sessionId, result);
      result.evaluate = async expression => {
        const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
        return response.result.value;
      };
      result.wait = async (expression, timeout = 10000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
          if (await result.evaluate(expression)) return;
          await pause(40);
        }
        throw new Error(`UI condition timed out: ${expression}`);
      };
      result.click = async selector => {
        await send('Page.bringToFront', {}, sessionId);
        const point = await result.evaluate(`(() => {
          const element = document.querySelector(${JSON.stringify(selector)});
          if (!element) throw new Error('Missing control: ' + ${JSON.stringify(selector)});
          element.scrollIntoView({behavior:'instant',block:'center'});
          const rect = element.getBoundingClientRect();
          if (!rect.width || !rect.height || element.disabled) throw new Error('Control not available: ' + ${JSON.stringify(selector)});
          return {x:rect.x + rect.width / 2,y:rect.y + rect.height / 2};
        })()`);
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point }, sessionId);
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point }, sessionId);
      };
      result.pressKey = async (key, windowsVirtualKeyCode) => {
        await send('Page.bringToFront', {}, sessionId);
        const event = { key, code: key, windowsVirtualKeyCode };
        await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event }, sessionId);
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event }, sessionId);
      };
      result.fill = async (selector, value) => {
        await send('Page.bringToFront', {}, sessionId);
        await result.evaluate(`(() => {
          const element = document.querySelector(${JSON.stringify(selector)});
          if (!element) throw new Error('Missing input');
          element.scrollIntoView({behavior:'instant',block:'center'});
          element.focus(); element.value = '';
          element.dispatchEvent(new Event('input',{bubbles:true}));
        })()`);
        await send('Input.insertText', { text: value }, sessionId);
      };
      result.select = async (selector, value) => {
        await send('Page.bringToFront', {}, sessionId);
        return result.evaluate(`(() => {
          const element = document.querySelector(${JSON.stringify(selector)});
          element.value = ${JSON.stringify(value)};
          element.dispatchEvent(new Event('change',{bubbles:true}));
        })()`);
      };
      result.text = selector => result.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent || ''`);
      result.check = async selector => {
        if (!await result.evaluate(`document.querySelector(${JSON.stringify(selector)}).checked`)) await result.click(selector);
      };
      result.clickText = async (scope, label) => {
        const selector = await result.evaluate(`(() => {
          const parent = document.querySelector(${JSON.stringify(scope)});
          const element = [...parent.querySelectorAll('button')].find(button => button.textContent === ${JSON.stringify(label)});
          if (!element) throw new Error('Missing button: ' + ${JSON.stringify(label)});
          element.setAttribute('data-browser-action','target');
          return ${JSON.stringify(scope)} + ' [data-browser-action="target"]';
        })()`);
        await result.click(selector);
        await result.evaluate(`document.querySelector(${JSON.stringify(selector)})?.removeAttribute('data-browser-action')`);
      };
      result.viewport = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 }, sessionId);
      result.reduceMotion = (enabled = true) => send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: enabled ? 'reduce' : 'no-preference' }]
      }, sessionId);
      result.close = async () => {
        pages.delete(sessionId);
        await send('Target.closeTarget', { targetId });
      };
      await send('Page.enable', {}, sessionId);
      await send('Runtime.enable', {}, sessionId);
      await send('Network.enable', {}, sessionId);
      await send('Page.navigate', { url }, sessionId);
      await result.wait(readyExpression);
      return result;
    }
    return { page, close };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { browserPath, launchBrowser, pause };

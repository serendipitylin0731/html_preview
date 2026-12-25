const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { PreviewServer } = require('../out/server');
const { webviewHtml } = require('../out/webview');
const { startBackend } = require('./backend.cjs');
const { assertDemo, assertNetwork, assertVideo } = require('./checks.cjs');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function fixture(t, files, options = {}) {
  const root = files ? await mkdtemp(path.join(os.tmpdir(), 'html-chromium-')) : path.resolve(__dirname, '../example');
  for (const [name, content] of Object.entries(files ?? {})) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), content);
  }
  const server = await PreviewServer.start({ root, liveReload: true, ...options });
  const context = await browser.newContext({ viewport: { width: 540, height: 760 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => {
    await context.close();
    server.dispose();
    if (files) await rm(root, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  return { page, server, root };
}

test('demo, CSS, SVG, worker, animation, slider, dialog, persistence, history, download and narrow layout', async t => {
  const { page, server } = await fixture(t);
  await page.goto(server.url('index.html'));
  assert.equal(page.url(), server.origin + '/index.html');
  assert.equal(await page.evaluate(() => document.cookie), '');
  const canvas = page.locator('#orbit');
  const before = await canvas.evaluate(el => el.toDataURL());
  await page.waitForFunction(previous => document.querySelector('canvas').toDataURL() !== previous, before);
  await assertDemo(page);
  const paused = await canvas.evaluate(el => el.toDataURL());
  await page.waitForTimeout(80);
  assert.equal(await canvas.evaluate(el => el.toDataURL()), paused);
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
  assert.equal(file.suggestedFilename(), 'planets.json');
  assert.equal(JSON.parse(await readFile(await file.path(), 'utf8'))[1].period, 225);
  await page.locator('#next').click();
  await page.locator('#report p').first().filter({ hasText: '/detail/?from=lab#report' }).waitFor();
  await page.goBack();
  await page.reload();
  assert.equal(await page.locator('#name').inputValue(), '长安');
  for (const width of [320, 375, 540, 900]) {
    await page.setViewportSize({ width, height: 700 });
    assert.equal(await page.evaluate(() => document.body.scrollWidth), width);
  }
});

test('sandboxed Webview shell uses an isolated origin, works with third-party cookie partitioning and escapes its title', async t => {
  const { page, server } = await fixture(t);
  const label = '</span><script>window.bad = 1</script>';
  const parent = http.createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    .end(webviewHtml(server.url('index.html'), label, false)));
  await new Promise(resolve => parent.listen(0, '127.0.0.1', resolve));
  t.after(() => { parent.close(); parent.closeAllConnections(); });
  await page.goto('http://localhost:' + parent.address().port);
  assert.equal(await page.locator('nav span').textContent(), label);
  assert.equal(await page.evaluate(() => window.bad), undefined);
  const frame = page.frames().find(frame => frame.url().startsWith(server.origin));
  assert.ok(frame);
  await assertDemo(frame);
  assert.equal(await frame.evaluate(() => typeof acquireVsCodeApi), 'undefined');
  await frame.locator('#next').click();
  await frame.locator('#report').waitFor();
  await page.locator('button[title=Back]').click();
  await frame.locator('#orbit').waitFor();
  await page.locator('button[title=Forward]').click();
  await frame.locator('#report').waitFor();
  await page.locator('button[title="Return to start"]').click();
  await frame.locator('#orbit').waitFor();
});

test('CORS preflight + JSON POST, XHR, WebSocket, SSE, cross-origin module and script, and CORS denial', async t => {
  const { page, server } = await fixture(t, { 'index.html': '<!doctype html><p>network</p>' });
  const backend = await startBackend();
  t.after(() => backend.dispose());
  await page.goto(server.url('index.html'));
  await assertNetwork(page, backend);
  assert.equal(await page.evaluate(async url => fetch(url + '/private').then(() => 'bad', () => 'blocked'), backend.origin), 'blocked');
  assert.ok(backend.received.some(req => req.url === '/private'));
});

test('real multipart form POST to a backend with file picker, FileReader and iframe target', async t => {
  const backend = await startBackend();
  t.after(() => backend.dispose());
  const { page, server } = await fixture(t, { 'index.html': `<!doctype html>
    <form action="${backend.origin}/upload" method="post" enctype="multipart/form-data" target="result">
      <input type="file" name="attachment" required>
      <input name="note" value="反馈">
      <button>Submit</button>
    </form><iframe name="result"></iframe>` });
  await page.goto(server.url('index.html'));
  await page.locator('button').click();
  assert.equal(await page.locator('form').evaluate(el => el.checkValidity()), false);
  await page.locator('[type=file]').setInputFiles({ name: 'test.txt', mimeType: 'text/plain', buffer: Buffer.from('uploaded text') });
  assert.equal(await page.locator('[type=file]').evaluate(el => new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsText(el.files[0]);
  })), 'uploaded text');
  await page.locator('button').click();
  await page.frameLocator('[name=result]').locator('body').filter({ hasText: 'upload received' }).waitFor();
  const request = backend.received.find(req => req.url === '/upload');
  assert.equal(request.method, 'POST');
  assert.match(request.headers['content-type'], /multipart\/form-data/);
  assert.match(request.body, /filename="test.txt"/);
  assert.match(request.body, /uploaded text/);
  assert.match(request.body, /反馈/);
});

test('native form validation, keyboard, pointer, drag and drop, details, inline events and GET form navigation', async t => {
  const { page, server } = await fixture(t, {
    'index.html': `<!doctype html><title>Form</title>
      <details><summary>More</summary><b>Expanded</b></details>
      <button id="click" onclick="this.textContent++">0</button>
      <div draggable="true" id="source" ondragstart="event.dataTransfer.setData('text/plain','ok')">source</div>
      <div id="target" ondragover="event.preventDefault()" ondrop="event.preventDefault();this.textContent=event.dataTransfer.getData('text/plain')">target</div>
      <form action="搜索.html#result"><input required name="q">
        <input type="checkbox" name="ok"><input type="radio" name="r" value="green"><button>Go</button>
      </form>`,
    '搜索.html': '<!doctype html><output id="result"></output><script>document.querySelector("output").value = new URL(location).searchParams.get("q")</script>'
  });
  await page.goto(server.url('index.html'));
  await page.locator('summary').click();
  assert.ok(await page.locator('b').isVisible());
  await page.locator('#click').dblclick();
  assert.equal(await page.locator('#click').innerText(), '2');
  await page.dragAndDrop('#source', '#target');
  assert.equal(await page.locator('#target').innerText(), 'ok');
  await page.locator('[name=ok]').check();
  await page.locator('[name=r]').check();
  await page.locator('[name=q]').fill('中文 & value');
  await page.locator('[name=q]').press('Enter');
  assert.equal(await page.locator('#result').innerText(), '中文 & value');
  assert.equal(new URL(page.url()).hash, '#result');
  assert.ok(page.url().includes('ok=on&r=green'));
});

test('special paths, base URL, root assets, module imports, dynamic import, WASM, DOM and history state', async t => {
  const entry = path.join('子 目录', 'star #10%+.html');
  const { page, server } = await fixture(t, {
    [entry]: `<!doctype html><base href="/assets/"><link rel="stylesheet" href="theme.css">
    <script src="main.mjs" type="module"></script><p></p>`,
    'assets/main.mjs': 'import { n } from "./number.js"; const {default: d} = await import("/extra.js"); document.querySelector("p").textContent = n + d;',
    'assets/number.js': 'export const n = 40;',
    'extra.js': 'export default 2;',
    'assets/theme.css': 'p { color: rgb(47, 66, 77) }',
    'empty.wasm': Buffer.from([0,97,115,109,1,0,0,0])
  });
  await page.goto(server.url(entry));
  const p = page.locator('p');
  assert.equal(await p.textContent(), '42');
  assert.equal(await p.evaluate(el => getComputedStyle(el).color), 'rgb(47, 66, 77)');
  assert.equal(await page.evaluate(async () => {
    const { instance } = await WebAssembly.instantiateStreaming(fetch('/empty.wasm'));
    history.pushState({ n: 1 }, '', '/test?view=1');
    return instance instanceof WebAssembly.Instance && history.state.n === 1;
  }), true);
  assert.equal(page.url(), server.origin + '/test?view=1');
  await page.goBack();
  assert.equal(decodeURIComponent(new URL(page.url()).pathname), '/子 目录/star #10%+.html');
});

test('alert, confirm, prompt and popup navigation remain native in a top-level browser', async t => {
  const { page, server } = await fixture(t, {
    'index.html': `<button onclick="alert('hey'); if(confirm('ok?')) this.textContent=prompt('value?')">dialogs</button>
      <a href="child.html" target="_blank">new tab</a>`,
    'child.html': '<h1>Child</h1>'
  });
  const types = [];
  page.on('dialog', dialog => { types.push(dialog.type()); void dialog.accept(dialog.type() === 'prompt' ? 'accepted' : undefined); });
  await page.goto(server.url('index.html'));
  await page.locator('button').click();
  assert.deepEqual(types, ['alert', 'confirm', 'prompt']);
  assert.equal(await page.locator('button').textContent(), 'accepted');
  const [child] = await Promise.all([page.waitForEvent('popup'), page.locator('a').click()]);
  assert.equal(await child.locator('h1').textContent(), 'Child');
  await child.close();
});

test('edits reload linked resources and recover from incomplete HTML without modifying files', async t => {
  const drafts = new Map();
  const full = '<!doctype html><html><link rel="stylesheet" href="theme.css"><p>before</p>';
  const { page, server, root } = await fixture(t, {
    'index.html': full, 'theme.css': 'p{color:black}'
  }, { readBuffer: file => drafts.get(file) });
  let loads = 0;
  page.on('framenavigated', () => loads++);
  async function connected() {
    const socket = await page.waitForEvent('websocket', ws => ws.url().endsWith('/events'));
    await socket.waitForEvent('framereceived', e => e.payload === 'ready');
  }
  await Promise.all([connected(), page.goto(server.url('index.html'))]);
  const change = async (file, text) => {
    const next = connected();
    drafts.set(file, text);
    for (let i = 0; i < 4; ++i) server.changed(file, 40);
    await next;
    await page.waitForLoadState('load');
  };
  server.changed('unrelated.html', 10);
  await page.waitForTimeout(80);
  assert.equal(loads, 1);
  await change('theme.css', 'p{color:rgb(1,2,3)}');
  assert.equal(await page.locator('p').evaluate(el => getComputedStyle(el).color), 'rgb(1, 2, 3)');
  for (const partial of ['', '<h3', '<script>', '<style>', '<!--', '<textarea>']) {
    await change('index.html', '\uFEFF<!--test-->\n<!doctype html>\n' + partial);
    assert.equal(await page.evaluate(() => document.compatMode), 'CSS1Compat');
  }
  await change('index.html', '<p>after</p>');
  assert.equal(loads, 9);
  assert.equal(await page.locator('p').innerText(), 'after');
  assert.equal(await readFile(path.join(root, 'index.html'), 'utf8'), full);
  assert.equal(await page.evaluate(() => fetch('index.html').then(response => response.text())), '<p>after</p>');
});

test('nine previews share one origin without blocking resources and all receive refreshes', async t => {
  const { page, server } = await fixture(t, { 'index.html': '<p>start</p>', 'data.json': '42' });
  const tabs = [page];
  for (let i = 1; i < 9; ++i) tabs.push(await page.context().newPage());
  for (const tab of tabs) {
    await tab.goto(server.url('index.html'), { timeout: 3000 });
    assert.equal(await tab.evaluate(() => fetch('data.json').then(r => r.json())), 42);
    await tab.locator('p').evaluate(p => p.textContent = 'changed');
  }
  server.reload();
  await Promise.all(tabs.map(tab => tab.locator('p').filter({ hasText: 'start' }).waitFor({ timeout: 5000 })));
  await Promise.all(tabs.slice(1).map(tab => tab.close()));
});

test('strict script CSP remains effective and off mode leaves HTML untouched', async t => {
  const html = `<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src 'none'">
    <script>window.bad = true</script><h1>Read only</h1>`;
  for (const liveReload of [true, false]) {
    const { page, server } = await fixture(t, { 'index.html': html }, { liveReload });
    let clientLoads = 0;
    page.on('response', res => { if (res.url().endsWith('/live.js')) clientLoads++; });
    const res = await page.goto(server.url('index.html'));
    assert.equal(await page.evaluate(() => window.bad), undefined);
    assert.equal(clientLoads, 0);
    if (!liveReload) assert.equal(await res.text(), html);
  }
});

test('IndexedDB, sessionStorage, application cookies and service worker registration', async t => {
  const { page, server } = await fixture(t, {
    'index.html': '<!doctype html><title>Storage</title>',
    'sw.js': 'self.addEventListener("install", () => self.skipWaiting());'
  });
  await page.goto(server.url('index.html'));
  const state = await page.evaluate(async () => {
    document.cookie = 'test=one; Path=/; SameSite=Lax';
    sessionStorage.setItem('state', 'two');
    const result = await new Promise((resolve, reject) => {
      const open = indexedDB.open('preview', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('store');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const transaction = open.result.transaction('store', 'readwrite');
        const store = transaction.objectStore('store');
        store.put(3, 'value');
        const get = store.get('value');
        transaction.oncomplete = () => { open.result.close(); resolve(get.result); };
        transaction.onabort = () => reject(transaction.error);
      };
    });
    await navigator.serviceWorker.register('sw.js');
    const registration = await navigator.serviceWorker.ready;
    return [document.cookie, sessionStorage.getItem('state'), result, await registration.unregister()];
  });
  assert.deepEqual(state, ['test=one', 'two', 3, true]);
});

test('audio and video elements load and seek through WAV and WebM resources', async t => {
  const wav = Buffer.alloc(44 + 16000);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(16000, 40);
  const { page, server } = await fixture(t, {
    'index.html': '<audio src="sample.wav" preload="auto" controls></audio>',
    'sample.wav': wav, 'blue.webm': await readFile(path.join(__dirname, 'fixtures/blue.webm'))
  });
  await page.goto(server.url('index.html'));
  await page.waitForFunction(() => document.querySelector('audio').readyState >= 2);
  assert.equal(await page.locator('audio').evaluate(audio => audio.duration), 1);
  await page.locator('audio').evaluate(audio => { audio.currentTime = .5; });
  await page.waitForFunction(() => document.querySelector('audio').currentTime === .5 && !document.querySelector('audio').seeking);
  await assertVideo(page);
});

test('UTF-8, declared GBK and UTF-16 files render Chinese text and preserve standards mode and live reload', async t => {
  const html = '<!doctype html><p>中文</p>';
  const files = {
    'utf8.htm': html,
    'gbk.html': Buffer.concat([Buffer.from('<!doctype html><meta charset=gbk><p>'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('</p>')]),
    'utf16le.html': Buffer.from('\uFEFF' + html, 'utf16le'),
    'utf16be.html': Buffer.from('\uFEFF' + html, 'utf16le').swap16()
  };
  const { page, server } = await fixture(t, files);
  for (const name of Object.keys(files)) {
    await page.goto(server.url(name));
    assert.equal(await page.locator('p').innerText(), '中文', name);
    assert.equal(await page.evaluate(() => document.compatMode), 'CSS1Compat', name);
    await page.locator('p').evaluate(el => el.textContent = 'changed');
    server.changed(name, 50);
    await page.locator('p').filter({ hasText: '中文' }).waitFor();
  }
});

test('a stylesheet referenced before creation takes effect once it is written', async t => {
  const { page, root, server } = await fixture(t, {
    'index.html': '<!doctype html><link rel="stylesheet" href="later.css"><p>hello</p>'
  });
  await page.goto(server.url('index.html'));
  await writeFile(path.join(root, 'later.css'), 'p{color:rgb(43,32,21)}');
  server.changed('later.css', 50);
  await page.waitForFunction(() => {
    const p = document.querySelector('p');
    return p && getComputedStyle(p).color === 'rgb(43, 32, 21)';
  });
});

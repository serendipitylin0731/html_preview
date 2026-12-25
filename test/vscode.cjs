// End-to-end checks against a real VS Code window. Uses a temporary home,
// profile, extension directory and workspace. Never touches the user's editor.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright');
const { startBackend } = require('./backend.cjs');
const { assertDemo, assertNetwork, assertVideo } = require('./checks.cjs');

const executable = process.env.VSCODE_EXECUTABLE_PATH;
const vsix = process.env.VSIX_PATH;
if (!executable) throw new Error('Set VSCODE_EXECUTABLE_PATH to the VS Code desktop executable.');
const app = path.resolve(path.dirname(executable), process.platform === 'darwin' ? '../Resources/app' : 'resources/app');
const version = JSON.parse(fs.readFileSync(path.join(app, 'package.json'))).version;
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const mode = process.env.VSCODE_TEST_RELOAD ?? 'onChange';

async function until(label, condition, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const result = await condition();
    if (result) return result;
    await delay(80);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function run(engine) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'html-vscode-'));
  const workspace = path.join(root, 'preview-lab');
  const data = path.join(root, 'data');
  const file = path.join(workspace, 'index.html');
  const settings = path.join(data, 'User/settings.json');
  const externalUrl = path.join(root, 'external.json');
  const external = path.join(root, 'test-browser');
  const native = engine === 'auto' && Number(version.split('.')[1]) >= 109;
  const parameters = ['--user-data-dir=' + data, '--extensions-dir=' + path.join(root, 'extensions')];
  const env = { ...process.env, HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: path.join(root, 'config') };
  for (const key of Object.keys(env)) if (key.startsWith('VSCODE_') || key === 'ELECTRON_RUN_AS_NODE') delete env[key];
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.cpSync(path.resolve(__dirname, '../example'), workspace, { recursive: true });
  fs.copyFileSync(path.resolve(__dirname, 'fixtures/blue.webm'), path.join(workspace, 'blue.webm'));
  fs.copyFileSync(path.resolve(__dirname, 'fixtures/blue.mp4'), path.join(workspace, 'blue.mp4'));
  // Capture exactly what VS Code hands off, then open it in a clean Chromium
  // profile. Never invoke the developer's default browser in this test.
  if (process.platform === 'linux') {
    fs.writeFileSync(external, '#!/usr/bin/env node\n' +
      'require("node:fs").writeFileSync(' + JSON.stringify(externalUrl) + ', JSON.stringify(process.argv.slice(2)))\n',
      { mode: 0o700 });
  }
  fs.writeFileSync(settings, JSON.stringify({
    'security.workspace.trust.enabled': false, 'update.mode': 'none', 'telemetry.telemetryLevel': 'off',
    'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false, 'chat.disableAIFeatures': true,
    'workbench.startupEditor': 'none', 'workbench.tips.enabled': false, 'workbench.secondarySideBar.defaultVisibility': 'hidden',
    'workbench.colorTheme': 'Default Dark Modern', 'editor.minimap.enabled': false, 'editor.fontSize': 13,
    'editor.wordWrap': 'on', 'editor.unicodeHighlight.ambiguousCharacters': false, 'files.defaultLanguage': 'html',
    'workbench.externalBrowser': process.platform === 'linux' ? external : undefined,
    'htmlPreview.engine': engine, 'htmlPreview.reloadDelay': 140, 'htmlPreview.liveReload': mode
  }));
  const backend = await startBackend();
  let child, browser, ui, log = '';
  const label = 'VS Code ' + version + ' • ' + (native ? 'integrated browser' : 'Webview') + ' • ' + (vsix ? 'VSIX' : 'development');
  const report = step => console.log('✓', label, '•', step);
  try {
    if (vsix) {
      execFileSync(executable, [path.join(app, 'out/cli.js'), ...parameters, '--install-extension', path.resolve(vsix)], {
        env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 60000, stdio: 'pipe'
      });
    } else {
      parameters.push('--extensionDevelopmentPath=' + path.resolve(__dirname, '..'));
    }
    if (process.env.PREVIEW_TEST_PROXY) parameters.push('--proxy-server=' + process.env.PREVIEW_TEST_PROXY);
    child = spawn(executable, [...parameters, '--no-sandbox', '--disable-gpu', '--disable-workspace-trust',
      '--disable-updates', '--skip-welcome', '--skip-release-notes', '--disable-telemetry', '--locale=en',
      '--disable-crash-reporter', '--remote-debugging-port=0', workspace, file], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log = (log + data).slice(-16000); });
    const endpoint = await until('debug endpoint', () => {
      if (child.exitCode !== null) throw new Error('VS Code exited with code ' + child.exitCode);
      return log.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1];
    });
    browser = await chromium.connectOverCDP(endpoint);
    const pages = () => browser.contexts().flatMap(ctx => ctx.pages());
    ui = await until('workbench', () => pages().find(p => p.url().startsWith('vscode-file:')));
    ui.setDefaultTimeout(12000);
    const titleButton = ui.locator('.codicon-open-preview[aria-label*="Preview to the Side"]').first();
    await titleButton.waitFor({ timeout: 25000 });
    await titleButton.click();
    const findPreview = () => (native ? pages() : ui.frames()).find(p => /^http:\/\/127\.0\.0\.1:\d+\/index\.html$/.test(p.url()));
    const preview = await until('preview document', findPreview);
    const base = new URL(preview.url()).origin;
    const groups = await ui.locator('.editor-group-container').evaluateAll(nodes => nodes.map(e => e.getBoundingClientRect().toJSON()));
    assert.equal(groups.length, 2);
    assert.ok(groups[0].width > 200 && groups[1].width > 200 && groups[0].right <= groups[1].left + 1);
    await preview.locator('#score').filter({ hasText: '8 / 8' }).waitFor({ timeout: 10000 });
    report('HTML title command opened a split and eight page checks passed');
    if (process.env.CAPTURE_SPLIT && native) {
      await ui.locator('.monaco-editor .view-line').first().click();
      await delay(350);
      const [x, y, width, height] = await ui.evaluate(() => [screenX, screenY, outerWidth, outerHeight]);
      execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'x11grab', '-draw_mouse', '0', '-video_size', width + 'x' + height,
        '-i', process.env.DISPLAY + '+' + x + ',' + y, '-frames:v', '1', '-y', process.env.CAPTURE_SPLIT]);
    }
    await assertDemo(preview);
    await assertNetwork(preview, backend);
    if (process.env.PREVIEW_TEST_HTTPS) {
      const fetched = await preview.evaluate(async () => {
        const response = await fetch('https://api.github.com/repos/microsoft/vscode', {
          credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000)
        });
        return [response.status, response.type, (await response.json()).full_name];
      });
      assert.deepEqual(fetched, [200, 'cors', 'microsoft/vscode']);
      report('public HTTPS JSON response from the GitHub API');
    }
    await assertVideo(preview, 'blue.mp4');
    report('clicks, keyboard, modal form, persistence, H.264 video, cross-origin scripts, POST, XHR, SSE and WebSocket');
    // Some VS Code builds advertise VP8 support yet cannot demux WebM. Check
    // transport independently, then compare decoding over HTTP and in memory.
    const webm = await preview.evaluate(async () => {
      const response = await fetch('blue.webm');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const probe = async src => {
        const video = document.createElement('video');
        video.muted = true;
        video.src = src;
        try { await video.play(); video.pause(); return 'decoded'; }
        catch (e) { return video.error?.message || e.message; }
      };
      const http = await probe('blue.webm');
      const memory = await probe(url);
      URL.revokeObjectURL(url);
      return { http, memory, type: blob.type, bytes: [...new Uint8Array(await blob.arrayBuffer())] };
    });
    assert.equal(webm.type, 'video/webm');
    assert.deepEqual(Buffer.from(webm.bytes), fs.readFileSync(path.join(workspace, 'blue.webm')));
    assert.equal(webm.http, webm.memory);
    console.log('WebM playback, HTTP and Blob:', webm.http);
    await preview.locator('#next').click();
    await preview.locator('#report p').first().filter({ hasText: '/detail/?from=lab#report' }).waitFor({ timeout: 5000 });
    await preview.locator('header a').click();
    await preview.locator('#name').waitFor({ timeout: 5000 });
    assert.equal(await preview.locator('#name').inputValue(), '长安');
    report('relative navigation, index resolution, query and hash');
    const editor = ui.locator('.editor-group-container').first().locator('.tab').filter({ hasText: 'index.html' }).first();
    await editor.click();
    await ui.keyboard.press(modifier + '+End');
    await ui.keyboard.insertText('<p id="live">unsaved-buffer</p>');
    if (mode !== 'onChange') {
      await delay(650);
      assert.equal(await preview.locator('#live').count(), 0);
      if (mode === 'onSave') await ui.keyboard.press(modifier + '+s');
      else await preview.evaluate(() => location.reload());
    }
    await preview.locator('#live').waitFor({ timeout: 8000 });
    assert.equal(await preview.locator('#live').textContent(), 'unsaved-buffer');
    assert.equal(fs.readFileSync(file, 'utf8').includes('unsaved-buffer'), mode === 'onSave');
    fs.appendFileSync(path.join(workspace, 'style.css'), '\n#live {color:rgb(22, 33, 44)}\n');
    if (mode === 'off') await preview.evaluate(() => location.reload());
    await preview.waitForFunction(() => {
      const p = document.querySelector('#live');
      return p && getComputedStyle(p).color === 'rgb(22, 33, 44)';
    }, null, { timeout: 10000 });
    report('HTML and CSS refresh mode ' + mode);
    const stop = ui.locator('.statusbar-item').filter({ hasText: 'HTML Preview' }).first();
    await stop.click();
    await until('server to stop', () => fetch(base).then(() => false, () => true), 5000);
    report('status bar stopped the server and released its port');
    if (mode !== 'onChange') return;

    const documents = () => native ? pages() : ui.frames();
    await editor.click();
    await ui.keyboard.press(modifier + '+n');
    await until('untitled document', () => ui.locator('.tab.active').filter({ hasText: 'Untitled' }).count());
    await ui.keyboard.insertText('<button id="draft" onclick="this.textContent=42">Draft</button>');
    await ui.keyboard.press(modifier + '+k');
    await ui.keyboard.press('v');
    const draft = await until('untitled preview', () => documents().find(p =>
      /^http:\/\/127\.0\.0\.1:\d+\/index\.html$/.test(p.url()) && !p.url().startsWith(base + '/')));
    await draft.locator('#draft').click({ timeout: 5000 });
    assert.equal(await draft.locator('#draft').innerText(), '42');
    assert.equal(await draft.evaluate(() => fetch('style.css').then(res => res.status)), 404);
    await stop.click();
    report('keyboard shortcut and isolated untitled buffer');

    const quickInput = ui.locator('.quick-input-widget:visible input:visible').first();
    async function command(name) {
      await stop.waitFor({ state: 'hidden' });
      await editor.click();
      await ui.locator('.monaco-editor.focused').first().waitFor();
      await ui.keyboard.press('F1');
      await quickInput.fill('>HTML Preview: ' + name);
      await ui.locator('.quick-input-widget:visible .monaco-list-row.focused').filter({ hasText: name }).first().waitFor();
      await quickInput.press('Enter');
    }
    if (process.platform === 'linux' && native) {
      await command('Open in External Browser');
      await until('browser handoff', () => fs.existsSync(externalUrl) && fs.statSync(externalUrl).size);
      const url = JSON.parse(fs.readFileSync(externalUrl)).find(arg => arg.startsWith('http://127.0.0.1:'));
      assert.ok(url);
      const chromiumInstance = await chromium.launch();
      try {
        const tab = await chromiumInstance.newPage();
        await tab.goto(url);
        await assertDemo(tab);
        assert.equal(new URL(tab.url()).search, '');
      } finally {
        await chromiumInstance.close();
      }
      await stop.click();
      report('external browser handoff and interaction in a fresh Chromium profile');
    }
    await command('Preview a Server URL to the Side');
    await ui.locator('.quick-input-widget:visible input[placeholder="http://localhost:5173/"]').waitFor();
    await quickInput.fill(backend.origin + '/site');
    await quickInput.press('Enter');
    const website = await until('backend site', () => documents().find(p => p.url() === backend.origin + '/site'));
    await website.locator('button').click({ timeout: 5000 });
    assert.equal(await website.locator('button').textContent(), '2');
    report('command palette preview of a running server URL');
    await command('Open Interactive Demo');
    const demo = await until('bundled demo', () => documents().find(p =>
      /^http:\/\/127\.0\.0\.1:\d+\/index\.html$/.test(p.url()) && p !== draft && p !== preview));
    await demo.locator('#score').filter({ hasText: '8 / 8' }).waitFor({ timeout: 10000 });
    await stop.click();
    report('built-in interactive demo command');
  } catch (error) {
    const dir = path.resolve('test-results');
    fs.mkdirSync(dir, { recursive: true });
    await ui?.screenshot({ path: path.join(dir, 'workbench.png'), timeout: 3000 }).catch(() => {});
    console.error(label, log.slice(-2200));
    if (ui) {
      const active = [...browser.contexts().flatMap(ctx => ctx.pages()), ...ui.frames().slice(1)];
      for (const page of active) {
        const summary = await page.locator('body').innerText({ timeout: 800 }).catch(() => '');
        console.error(page.url().split('?')[0], summary.slice(-500));
      }
    }
    throw error;
  } finally {
    backend.dispose();
    await browser?.close().catch(() => {});
    if (child?.pid && child.exitCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await Promise.race([stopped, delay(4000, null, { ref: false })]);
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  }
}

(async () => {
  const engines = process.env.VSCODE_TEST_ENGINE ? [process.env.VSCODE_TEST_ENGINE] :
    Number(version.split('.')[1]) >= 109 ? ['auto', 'webview'] : ['auto'];
  for (const engine of engines) await run(engine);
})().catch(error => { console.error(error); process.exitCode = 1; });

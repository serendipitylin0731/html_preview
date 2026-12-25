const assert = require('node:assert/strict');

// This code runs as normal page JavaScript in Chromium and the VS Code browser.
async function requestChecks(origin) {
  const response = await fetch(origin + '/echo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Test': 'cors' },
    body: JSON.stringify({ message: '你好' })
  });
  const xhr = new Promise((resolve, reject) => {
    const req = new XMLHttpRequest();
    req.open('GET', origin + '/xhr');
    req.responseType = 'json';
    req.onload = () => resolve(req.response.url);
    req.onerror = () => reject(new Error('XHR failed'));
    req.send();
  });
  const socket = new Promise((resolve, reject) => {
    const ws = new WebSocket(origin.replace(/^http/, 'ws'));
    ws.onopen = () => ws.send('hello');
    ws.onmessage = e => { ws.close(); resolve(e.data); };
    ws.onerror = () => reject(new Error('WS failed'));
  });
  const stream = new Promise((resolve, reject) => {
    const source = new EventSource(origin + '/events');
    source.onmessage = e => { source.close(); resolve(e.data); };
    source.onerror = () => { source.close(); reject(new Error('EventSource failed')); };
  });
  const script = new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = origin + '/library.js';
    tag.onload = () => resolve(window.library);
    tag.onerror = () => reject(new Error('Script failed'));
    document.head.appendChild(tag);
  });
  return Promise.all([response.json(), xhr, socket, stream, script, import(origin + '/module.mjs').then(m => m.default)]);
}

async function assertNetwork(page, backend) {
  const values = await page.evaluate(requestChecks, backend.origin);
  assert.deepEqual(values, [
    { url: '/echo', method: 'POST', body: '{"message":"你好"}' },
    '/xhr', 'echo/hello', 'from-server', 'loaded', 17
  ]);
  assert.ok(backend.received.some(req => req.method === 'OPTIONS' && req.url === '/echo'));
}

async function assertDemo(page) {
  await page.locator('#score').filter({ hasText: '8 / 8' }).waitFor({ timeout: 10000 });
  assert.equal(await page.locator('#checks .pass').count(), 8);
  await page.locator('#again').click();
  await page.locator('#score').filter({ hasText: '8 / 8' }).waitFor({ timeout: 10000 });
  const toggle = page.locator('#toggle span');
  const initial = await toggle.innerText();
  await page.locator('#toggle').click();
  assert.notEqual(await toggle.innerText(), initial);
  await page.locator('#speed').press('ArrowRight');
  assert.equal(await page.locator('#rate').innerText(), '1.25×');
  await page.locator('#name').fill('长安');
  await page.locator('#color').selectOption('#77d7c8');
  await page.locator('#form button').click();
  assert.ok(await page.locator('dialog').isVisible());
  await page.locator('button[value=ok]').click();
  await page.locator('#saved').filter({ hasText: '长安' }).waitFor();
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('preview-lab-planet'))).color, '#77d7c8');
}
async function assertVideo(page, file = 'blue.webm') {
  const [width, height, r, g, b] = await page.evaluate(async src => {
    const video = document.createElement('video');
    video.src = src;
    video.muted = true;
    await video.play();
    video.pause();
    await new Promise((resolve, reject) => {
      video.onseeked = resolve;
      video.onerror = reject;
      video.currentTime = 0.6;
    });
    const context = document.createElement('canvas').getContext('2d');
    context.drawImage(video, 0, 0);
    return [video.videoWidth, video.videoHeight, ...context.getImageData(8, 8, 1, 1).data];
  }, file);
  assert.equal(width, 96);
  assert.equal(height, 64);
  assert.ok(b > g && g > r, 'expected the decoded blue video frame');
}
module.exports = { assertDemo, assertNetwork, assertVideo };

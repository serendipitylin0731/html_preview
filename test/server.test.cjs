const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { PreviewServer } = require('../out/server');
const { contains, parsePath, urlPath } = require('../out/files');

async function start(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'html-server-'));
  const root = path.join(dir, 'site');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'index.html'), '<p>original</p>');
  const server = await PreviewServer.start({ root, liveReload: true, ...options });
  t.after(async () => {
    server.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const login = await fetch(server.url('index.html'), { redirect: 'manual' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const request = (file, headers = {}, method = 'GET') =>
    fetch(server.origin + file, { headers: { cookie, ...headers }, method, redirect: 'manual' });
  return { root, dir, server, request, login, cookie };
}

function rawRequest(origin, pathname, headers) {
  return new Promise((resolve, reject) => {
    http.get(origin, { path: pathname, headers }, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
}

test('launch ticket, HttpOnly session, clean address and isolated ports', async t => {
  const { server, login, cookie, request } = await start(t);
  const second = await start(t);
  assert.equal(login.status, 303);
  assert.equal(login.headers.get('location'), '/index.html');
  assert.match(login.headers.get('set-cookie'), /HttpOnly/i);
  assert.equal(login.headers.get('referrer-policy'), 'no-referrer');
  assert.equal((await fetch(server.origin + '/index.html')).status, 403);
  assert.equal((await second.request('/index.html', { cookie })).status, 403);
  assert.equal(await rawRequest(server.origin, '/index.html', { cookie, host: 'other.test' }), 403);
  const res = await request('/index.html');
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(await res.text(), '<p>original</p>');
  const framed = await fetch(server.url('index.html'), { headers: { 'sec-fetch-dest': 'iframe' }, redirect: 'manual' });
  assert.match(framed.headers.get('set-cookie'), /Secure; Partitioned/);
  server.setPublicOrigin('https://preview.test');
  assert.equal(server.url('index.html', false), 'https://preview.test/index.html');
  assert.throws(() => server.setPublicOrigin('file:///etc'));
  assert.equal(await rawRequest(server.origin, '/', { cookie, host: 'preview.test' }), 200);
});

test('encoded filenames, spaces, query strings, nested directory indexes and empty files', async t => {
  const { root, server, request } = await start(t);
  const filename = '星球 #1+50%.HTM';
  await fs.writeFile(path.join(root, filename), '✅');
  await fs.mkdir(path.join(root, 'pages'));
  await fs.writeFile(path.join(root, 'pages', 'index.htm'), 'child');
  await fs.writeFile(path.join(root, 'empty.css'), '');
  const login = await fetch(server.url(filename) + '&x=2', { redirect: 'manual' });
  const location = login.headers.get('location');
  assert.equal(location, '/' + encodeURIComponent(filename) + '?x=2');
  assert.equal(await (await request(location)).text(), '✅');
  assert.equal(await (await request('/')).text(), '<p>original</p>');
  assert.equal((await request('/pages?mode=embed')).headers.get('location'), '/pages/?mode=embed');
  assert.equal(await (await request('/pages/')).text(), 'child');
  assert.equal(await (await request('/empty.css')).text(), '');
  assert.equal((await request('/empty.css/')).status, 404);
  assert.equal((await request('/missing')).status, 404);
  const post = await request('/', {}, 'POST');
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
});

test('rejects traversal, hidden files, secrets, sibling directories and escaping symlinks', async t => {
  const { root, dir, cookie, server, request } = await start(t);
  for (const name of ['.env', 'secret.key', 'id_rsa']) {
    await fs.writeFile(path.join(root, name), 'private');
    assert.equal((await request('/' + name)).status, 404);
  }
  for (const pathname of ['/../out', '/%2e%2e/out', '/%2Eenv', '/sub/%2fetc', '/x%5cfoo', '//foo', '/%00', '/%', '/C%3A/file', '/.git/HEAD']) {
    assert.equal(parsePath(pathname), undefined);
    assert.equal(await rawRequest(server.origin, pathname, { cookie }), 404);
  }
  assert.throws(() => urlPath(path.join('..', 'file')));
  assert.equal(contains(root, root + '2'), false);
  assert.equal(contains(root, path.join(root, 'file')), true);
  await assert.rejects(PreviewServer.start({ root: os.homedir(), liveReload: false }));
  await fs.mkdir(path.join(dir, 'site2'));
  await fs.writeFile(path.join(dir, 'site2', 'private.txt'), 'private');
  await fs.symlink(path.join(dir, 'site2'), path.join(root, 'alias'), 'junction');
  assert.equal((await request('/alias/private.txt')).status, 404);
  await fs.mkdir(path.join(root, 'empty'));
  assert.equal((await request('/empty/')).status, 404);
});

test('HEAD, MIME, binary data, open, suffix and unsatisfiable byte ranges', async t => {
  const { root, request } = await start(t);
  const data = Buffer.from([0, 47, 0, 191, 200, 255, 22, 13, 8, 1]);
  await fs.writeFile(path.join(root, 'clip.mp4'), data);
  const head = await request('/clip.mp4', {}, 'HEAD');
  assert.equal(head.headers.get('content-type'), 'video/mp4');
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal(head.headers.get('accept-ranges'), 'bytes');
  assert.equal(await head.text(), '');
  for (const [spec, start, end] of [['2-5', 2, 5], ['7-', 7, 9], ['-2', 8, 9], ['2-50', 2, 9]]) {
    const part = await request('/clip.mp4', { range: 'bytes=' + spec });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes ' + start + '-' + end + '/10');
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), data.subarray(start, end + 1));
  }
  for (const spec of ['11-', '5-4', '-', '-0', '0-1,4-6']) {
    const res = await request('/clip.mp4', { range: 'bytes=' + spec });
    assert.equal(res.status, 416);
    assert.equal(res.headers.get('content-range'), 'bytes */10');
  }
  for (const [suffix, type] of [['mjs', 'javascript'], ['wasm', 'application/wasm'], ['svg', 'image/svg+xml'], ['woff2', 'font/woff2'], ['css', 'text/css']]) {
    await fs.writeFile(path.join(root, 'asset.' + suffix), data);
    const res = await request('/asset.' + suffix);
    assert.ok(res.headers.get('content-type').includes(type));
  }
});

test('dirty buffers include empty strings, documents get a client but fetch and off mode stay byte-exact', async t => {
  const drafts = new Map([['index.html', '<!doctype html>\n<p>编辑</p>']]);
  const { request, root } = await start(t, { readBuffer: filename => drafts.get(filename) });
  const headers = { 'sec-fetch-dest': 'document' };
  const rendered = await request('/index.html', headers);
  const text = await rendered.text();
  assert.match(text, /^<!doctype html>\s*<script src="\/__html_preview_\w+\/live.js"><\/script><p>编辑<\/p>$/);
  assert.equal(Number(rendered.headers.get('content-length')), Buffer.byteLength(text));
  assert.equal(await (await request('/index.html')).text(), drafts.get('index.html'));
  assert.equal(await (await request('/index.html', { range: 'bytes=0-8' })).text(), '<!doctype');
  drafts.set('index.html', '');
  assert.equal(await (await request('/index.html')).text(), '');
  assert.equal(await fs.readFile(path.join(root, 'index.html'), 'utf8'), '<p>original</p>');
  const off = await start(t, { liveReload: false });
  assert.equal(await (await off.request('/index.html', headers)).text(), '<p>original</p>');
  const big = '<!doctype html><!-- comments -->' + '<b>测试</b>'.repeat(20000);
  await fs.writeFile(path.join(root, 'big.html'), big);
  assert.equal((await (await request('/big.html', headers)).text()).replace(/<script [^>]+><\/script>/, ''), big);
});

test('untitled mode exposes only the in-memory HTML file and releases its port on stop', async t => {
  const { server, request } = await start(t, {
    root: undefined, readBuffer: name => name === 'index.html' ? '<b>Draft</b>' : undefined
  });
  const origin = server.origin;
  assert.equal(await (await request('/index.html')).text(), '<b>Draft</b>');
  assert.equal((await request('/package.json')).status, 404);
  server.dispose();
  await assert.rejects(fetch(origin));
});

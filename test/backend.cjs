const http = require('node:http');
const { WebSocketServer } = require('ws');

// Real second origin for browser tests. No internet, request interception or CORS overrides.
async function startBackend() {
  const received = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const { url, method, headers } = req;
    received.push({ url, method, body, headers });
    if (url !== '/private' && /^http:\/\/127\.0\.0\.1:\d+$/.test(headers.origin ?? '')) {
      res.setHeader('Access-Control-Allow-Origin', headers.origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Test');
    }
    if (method === 'OPTIONS') { res.writeHead(204).end(); return; }
    if (url === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: from-server\n\n');
    } else if (url === '/module.mjs') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' }).end('export default 17');
    } else if (url === '/library.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' }).end('window.library = "loaded"');
    } else if (url === '/upload') {
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('upload received');
    } else if (url === '/site') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(
        '<!doctype html><title>Backend</title><button onclick="this.textContent=2">1</button>');
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ body, url, method }));
    }
  });
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', client => client.on('message', data => client.send('echo/' + data)));
  await new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    received,
    dispose() {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      server.close();
      server.closeAllConnections();
    }
  };
}
module.exports = { startBackend };

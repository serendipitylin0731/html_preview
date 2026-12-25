import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getType } from 'mime';
import { WebSocket, WebSocketServer } from 'ws';
import { htmlEncoding, liveDocument, liveScript } from './live';
import { isBroadRoot, parsePath, publicFile, urlPath } from './files';

export interface PreviewOptions {
  /** Leave unset for an untitled buffer with no access to disk. */
  root?: string;
  readBuffer?: (relative: string) => string | undefined;
  liveReload: boolean;
}

const loginParam = '__html_preview';

function mimeType(file: string): string {
  const type = getType(file) ?? 'application/octet-stream';
  return type.startsWith('text/') || type === 'application/javascript' ? type + '; charset=utf-8' : type;
}

function byteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) { return; }
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start <= end && start < size) { return { start, end }; }
}

function message(res: ServerResponse, code: number, text: string): void {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text);
}

function missing(err: unknown): boolean {
  return ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP', 'ENAMETOOLONG'].includes((err as NodeJS.ErrnoException).code ?? '');
}

export class PreviewServer {
  private readonly listener = createServer((req, res) => {
    void this.respond(req, res).catch((err: unknown) => {
      if (res.headersSent || res.destroyed) { res.destroy(); }
      else if (missing(err)) { message(res, 404, 'File not found'); }
      else { message(res, 500, 'Could not read the requested file'); }
    });
  });
  private readonly ticket = randomBytes(24).toString('hex');
  private readonly secret = randomBytes(24).toString('hex');
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: 256 });
  private readonly accessed = new Set<string>();
  private readonly hosts = new Set<string>();
  private readonly origins = new Set<string>();
  private readonly clientPath = '/__html_preview_' + randomBytes(8).toString('hex') + '/';
  private root?: string;
  private publicOrigin = '';
  private cookie = '';
  private timer?: NodeJS.Timeout;

  private constructor(private readonly options: PreviewOptions) {
    // A streaming HTTP response per page would exhaust the browser's connection
    // pool after only a few tabs. An upgraded connection leaves that pool free.
    this.listener.on('upgrade', (req, socket, head) => {
      if (!options.liveReload || req.url !== this.clientPath + 'events'
        || !this.hosts.has(req.headers.host ?? '') || !this.origins.has(req.headers.origin ?? '')
        || !this.hasSession(req)) {
        socket.destroy();
        return;
      }
      this.sockets.handleUpgrade(req, socket, head, client => {
        client.on('error', () => client.terminate());
        client.on('message', () => client.close(1008)); // server-to-page notifications only
        client.send('ready');
      });
    });
  }

  private hasSession(req: IncomingMessage): boolean {
    return !!req.headers.cookie?.split(/;\s*/).includes(this.cookie);
  }

  static async start(options: PreviewOptions): Promise<PreviewServer> {
    const preview = new PreviewServer(options);
    if (options.root) {
      preview.root = await realpath(options.root);
      if (isBroadRoot(preview.root)) { throw new Error('Choose a project folder below the filesystem root or home directory.'); }
    }
    await new Promise<void>((resolve, reject) => {
      preview.listener.once('error', reject);
      preview.listener.listen(0, '127.0.0.1', () => {
        preview.listener.off('error', reject);
        resolve();
      });
    });
    const { port } = new URL(preview.origin);
    preview.cookie = 'html_preview_' + port + '=' + preview.secret;
    preview.setPublicOrigin(preview.origin);
    return preview;
  }

  get origin(): string {
    const address = this.listener.address();
    if (!address || typeof address === 'string') { throw new Error('Preview server is not running.'); }
    return 'http://127.0.0.1:' + address.port;
  }

  /** VS Code can forward a remote workspace port to a different port on the client. */
  setPublicOrigin(value: string): void {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('Preview needs an HTTP(S) port forward at the root of a host.');
    }
    this.hosts.add(url.host);
    this.origins.add(url.origin);
    this.publicOrigin = url.origin;
  }

  url(relative: string, login = true): string {
    return this.publicOrigin + urlPath(relative) + (login ? '?' + loginParam + '=' + this.ticket : '');
  }

  /** Ignore unrelated changes, e.g. build logs and other tabs in a large project. */
  changed(relative: string, delay: number): void {
    if (!this.options.liveReload || !this.accessed.has(path.normalize(relative))) { return; }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.reload(), delay);
  }

  reload(): void {
    clearTimeout(this.timer);
    for (const client of this.sockets.clients) {
      if (client.readyState === WebSocket.OPEN) { client.send('reload'); }
    }
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const client of this.sockets.clients) { client.close(1001); }
    this.sockets.close();
    this.listener.close();
    this.listener.closeAllConnections();
  }

  private async respond(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (!this.hosts.has(req.headers.host ?? '')) { return message(res, 403, 'Invalid preview host'); }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return message(res, 405, 'Static preview supports GET and HEAD. Use a backend URL to handle form submissions.');
    }
    // Inspect the raw path before URL normalization can erase dot segments.
    const [raw, query = ''] = (req.url ?? '').split(/\?(.*)/s);
    const names = parsePath(raw ?? '');
    if (!names) { return message(res, 404, 'File not found'); }
    const params = new URLSearchParams(query);
    if (params.get(loginParam) === this.ticket) {
      params.delete(loginParam);
      // Exchange the launch ticket once per navigation. Keep it out of the page's URL,
      // scripts, relative links and referrers. A Webview needs a partitioned cookie.
      const framed = req.headers['sec-fetch-dest'] === 'iframe';
      const policy = framed ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
      const location = '/' + names.map(encodeURIComponent).join('/') + (params.size ? '?' + params.toString() : '');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.writeHead(303, { 'Set-Cookie': this.cookie + '; HttpOnly; Path=/; ' + policy, Location: location }).end();
      return;
    }
    if (!this.hasSession(req)) {
      return message(res, 403, 'Run "HTML Preview: Open in External Browser" in VS Code and allow session cookies.\n请在 VS Code 中运行“HTML Preview: 在外部浏览器中打开”，并允许会话 Cookie。');
    }
    if (this.options.liveReload && raw === this.clientPath + 'live.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(liveScript);
      return;
    }

    const root = this.root;
    // Remember requests even if the author has not created the asset yet.
    if (root && this.options.liveReload && names.length) { this.accessed.add(path.join(...names)); }
    let resource = root ? await publicFile(root, names) : undefined;
    if (resource?.info.isDirectory()) {
      if (!raw?.endsWith('/')) {
        res.writeHead(308, { Location: urlPath(path.join(...names)) + '/' + (query ? '?' + query : '') }).end();
        return;
      }
      resource = undefined;
      for (const index of ['index.html', 'index.htm']) {
        const found = await publicFile(root!, [...names, index]).catch(err => {
          if (!missing(err)) { throw err; }
          return undefined;
        });
        if (found?.info.isFile()) { names.push(index); resource = found; break; }
      }
    } else if (raw?.endsWith('/')) {
      return message(res, 404, 'File not found');
    }
    if (root && !resource) { return message(res, 404, 'File not found'); }
    const relative = path.join(...names);
    const text = this.options.readBuffer?.(relative);
    const buffer = text === undefined ? undefined : Buffer.from(text);
    if (!resource && !buffer) { return message(res, 404, 'File not found'); }
    if (this.options.liveReload) {
      this.accessed.add(relative);
      if (root && resource) { this.accessed.add(path.relative(root, resource.file)); }
    }

    const size = buffer?.length ?? resource!.info.size;
    const range = req.headers.range ? byteRange(req.headers.range, size) : undefined;
    if (req.headers.range && !range) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
      return;
    }
    // Only add a client to actual document loads. fetch(), XHR, ranges and
    // file downloads should see the original bytes, even for HTML files.
    const destination = req.headers['sec-fetch-dest'];
    const html = /\.html?$/i.test(relative);
    const encoding = html && !buffer && resource ? await htmlEncoding(resource.file) : 'utf-8';
    const inject = this.options.liveReload && !range && html
      && (destination === 'document' || destination === 'iframe');
    const client = inject ? liveDocument(this.clientPath + 'live.js', encoding) : undefined;
    const htmlType = encoding === 'auto' ? 'text/html' : 'text/html; charset=' + encoding;
    res.setHeader('Content-Type', html ? htmlType : mimeType(relative));
    res.setHeader('Accept-Ranges', 'bytes');
    if (range) { res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`); }
    res.setHeader('Content-Length', range ? range.end - range.start + 1 : size + (client?.length ?? 0));
    res.writeHead(range ? 206 : 200);
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = buffer || !size
      ? Readable.from([range ? buffer!.subarray(range.start, range.end + 1) : buffer ?? Buffer.alloc(0)])
      : createReadStream(resource!.file, range ?? { end: size - 1 });
    if (client) { await pipeline(stream, client.inject, res); }
    else { await pipeline(stream, res); }
  }
}

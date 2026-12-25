import { open } from 'node:fs/promises';

type Encoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'auto';

/** Let the browser handle legacy charset declarations, e.g. GBK. Unsaved
 * text buffers are already decoded by VS Code and always served as UTF-8. */
export async function htmlEncoding(file: string): Promise<Encoding> {
  const handle = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(1024), 0, 1024, 0);
    const bom = buffer.readUInt16BE(0);
    if (bom === 0xfffe) { return 'utf-16le'; }
    if (bom === 0xfeff) { return 'utf-16be'; }
    return /<meta\b[^>]*\bcharset\s*=/i.test(buffer.toString('latin1', 0, bytesRead)) ? 'auto' : 'utf-8';
  } finally {
    await handle.close();
  }
}

/** The browser loads this as an ordinary same-origin script, subject to the page's CSP. */
export const liveScript = `(() => {
  const script = document.currentScript;
  const endpoint = new URL('events', script.src);
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
  script.remove();
  if (window.parent !== window) {
    try { if (parent.location.origin === location.origin) return; } catch {}
  }
  let socket, retry, attempts = 0;
  function connect() {
    socket = new WebSocket(endpoint);
    socket.onmessage = e => {
      if (e.data === 'ready') attempts = 0;
      if (e.data === 'reload') { disconnect(); location.reload(); }
    };
    socket.onclose = e => {
      if (e.code === 1006 && attempts < 4) retry = setTimeout(connect, 1000 * 2 ** attempts++);
    };
  }
  function disconnect() {
    clearTimeout(retry);
    socket.onclose = null;
    socket.close();
  }
  connect();
  addEventListener('pagehide', disconnect);
  addEventListener('pageshow', e => { if (e.persisted) connect(); });
})();`;

/**
 * Place the client before potentially unfinished tags, scripts or comments so
 * another edit can always trigger a reload. Keep the doctype, charset and leading
 * policies first. Scan 8-bit encodings as latin1 to retain exact byte offsets.
 */
function insertionOffset(chunk: Buffer, encoding: Encoding): number {
  const wide = encoding === 'utf-16le' || encoding === 'utf-16be';
  const start = wide
    ? new TextDecoder(encoding, { ignoreBOM: true }).decode(chunk.subarray(0, 65536))
    : chunk.toString('latin1', 0, 65536);
  const prolog = /(?:[\t\n\r\f ]+|<!--[\s\S]*?-->|<(?:!doctype|html|head|meta)\b(?:[^>"']|"[^"]*"|'[^']*')*>)/iy;
  let offset = start.startsWith('\xef\xbb\xbf') ? 3 : start.startsWith('\ufeff') ? 1 : 0;
  prolog.lastIndex = offset;
  while (prolog.test(start)) { offset = prolog.lastIndex; }
  return wide ? offset * 2 : offset;
}

export function liveDocument(src: string, encoding: Encoding) {
  const client = Buffer.from('<script src="' + src + '"></script>', encoding.startsWith('utf-16') ? 'utf16le' : 'ascii');
  if (encoding === 'utf-16be') { client.swap16(); }
  async function* inject(source: AsyncIterable<Buffer>) {
    let first = true;
    for await (const chunk of source) {
      if (first) {
        first = false;
        const offset = insertionOffset(chunk, encoding);
        yield chunk.subarray(0, offset);
        yield client;
        yield chunk.subarray(offset);
      } else {
        yield chunk;
      }
    }
    if (first) { yield client; }
  }
  return { inject, length: client.length };
}

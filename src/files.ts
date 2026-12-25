import { homedir } from 'node:os';
import { realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';

/** The comparison must also work for Windows drive letters and UNC shares. */
export function contains(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

const secrets = /^(?:id_(?:rsa|ecdsa|ed25519|dsa)|credentials|.*\.(?:pem|key|p12|pfx|kdbx|sqlite3?|db))$/i;

function publicSegment(name: string): boolean {
  return name.length > 0 && !name.startsWith('.') && !secrets.test(name)
    && !/[/\\:\x00-\x1f\x7f]/.test(name)
    && (process.platform !== 'win32' || (!/[. ]$/.test(name) && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)));
}

/** Decode once, per component, before joining anything to the filesystem. */
export function parsePath(raw: string): string[] | undefined {
  if (!raw.startsWith('/') || raw.startsWith('//')) { return; }
  try {
    const names = raw.slice(1).split('/').map(decodeURIComponent);
    if (names.at(-1) === '') { names.pop(); }
    if (names.every(publicSegment)) { return names; }
  } catch { /* malformed percent encoding */ }
}

export function urlPath(relative: string): string {
  const names = relative.split(path.sep);
  if (!names.every(publicSegment)) { throw new Error('File is outside the public preview area.'); }
  return '/' + names.map(encodeURIComponent).join('/');
}

export function isBroadRoot(folder: string): boolean {
  return path.parse(folder).root === folder || path.relative(homedir(), folder) === '';
}

/** Also validate the resolved target. A link to another folder must not expose its files. */
export async function publicFile(root: string, names: string[]) {
  const file = await realpath(path.join(root, ...names));
  if (!contains(root, file) || (file !== root && !path.relative(root, file).split(path.sep).every(publicSegment))) {
    return;
  }
  const info = await stat(file);
  if (info.isFile() || info.isDirectory()) { return { file, info }; }
}

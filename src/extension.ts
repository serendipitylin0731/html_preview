import * as path from 'node:path';
import { realpath } from 'node:fs/promises';
import * as vscode from 'vscode';
import { contains, isBroadRoot, publicFile, urlPath } from './files';
import { PreviewServer } from './server';
import { webviewHtml } from './webview';

const nativeBrowser = 'workbench.action.browser.open';
const chinese = vscode.env.language.startsWith('zh');
const t = (en: string, zh: string) => chinese ? zh : en;
const config = (uri?: vscode.Uri) => vscode.workspace.getConfiguration('htmlPreview', uri);
type Placement = 'beside' | 'active' | 'external';
type Site = { root?: string; draft?: vscode.TextDocument; entry: string; key: string; uri: vscode.Uri };
type Running = { server: PreviewServer; disposables: vscode.Disposable[]; openInBrowser: boolean };
type Panel = { panel: vscode.WebviewPanel; url: string; label: string; site?: string };

async function siteFor(uri: vscode.Uri, demo: boolean): Promise<Site> {
  const document = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri.toString());
  if (uri.scheme === 'untitled' && document?.languageId === 'html') {
    return { draft: document, entry: 'index.html', key: uri.toString(), uri };
  }
  if (!['file', 'vscode-remote'].includes(uri.scheme) || !/\.html?$/i.test(uri.fsPath)) {
    throw new Error(t('Select an .html or .htm file, or set an untitled editor to HTML.', '请打开 .html 或 .htm 文件，也可将未命名编辑器的语言设为 HTML。'));
  }
  const folder = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
  const setting = config(uri).get<string>('root', '').trim();
  let root = path.dirname(uri.fsPath);
  if (!demo && folder && setting !== '${fileDirname}' && (!isBroadRoot(folder) || setting)) {
    const target = path.resolve(folder, setting);
    if (path.isAbsolute(setting) || !contains(folder, target) || !contains(await realpath(folder), await realpath(target))) {
      throw new Error(t('The preview root must be inside this workspace folder.', '预览根目录必须在当前工作区文件夹内。'));
    }
    root = target;
  }
  if (!contains(root, uri.fsPath)) {
    throw new Error(t('Choose a project folder containing this file in htmlPreview.root.', '请在 htmlPreview.root 中选择包含该文件的项目子目录。'));
  }
  const entry = path.relative(root, uri.fsPath);
  urlPath(entry);
  // A standalone page saved directly in a home directory may be previewed
  // without turning the entire home directory into a website.
  if (isBroadRoot(root)) {
    return { key: uri.toString(), draft: document ?? await vscode.workspace.openTextDocument(uri), entry, uri };
  }
  const file = await publicFile(await realpath(root), entry.split(path.sep));
  if (!file?.info.isFile()) {
    throw new Error(t('The file is outside the preview root or unavailable.', '文件不在预览根目录内或不可访问。'));
  }
  return { key: root, root, entry, uri };
}

function readOpenFile(root: string, relative: string): string | undefined {
  const filename = path.join(root, relative);
  return vscode.workspace.textDocuments.find(doc => doc.isDirty
    && ['file', 'vscode-remote'].includes(doc.uri.scheme)
    && path.relative(filename, doc.uri.fsPath) === '')?.getText();
}

async function canUseBrowser(uri?: vscode.Uri): Promise<boolean> {
  if (config(uri).get('engine') === 'webview' || vscode.env.uiKind !== vscode.UIKind.Desktop) { return false; }
  const [major = 0, minor = 0] = vscode.version.split('.').map(Number);
  // The integrated browser and its side-group command shipped in VS Code 1.109.
  return (major > 1 || minor >= 109) && (await vscode.commands.getCommands(true)).includes(nativeBrowser);
}

async function browserOrigin(origin: string, integrated: boolean): Promise<string> {
  if (!vscode.env.remoteName) { return origin; }
  const browser = vscode.workspace.getConfiguration('workbench.browser');
  if (integrated && browser.get('enableRemoteProxy') && browser.get('dataStorage') !== 'global') { return origin; }
  return (await vscode.env.asExternalUri(vscode.Uri.parse(origin))).toString(true);
}

class Previews {
  private readonly sites = new Map<string, Running>();
  private readonly panels = new Map<string, Panel>();
  private readonly placements = new Map<string, Placement>();
  private generation = 0;
  private readonly status = vscode.window.createStatusBarItem('htmlPreview.server', vscode.StatusBarAlignment.Right, 25);

  constructor() {
    this.status.name = 'HTML Preview';
    this.status.command = 'htmlPreview.stop';
    this.status.tooltip = t('Stop all HTML Preview servers', '停止所有 HTML 预览服务器');
  }

  private updateStatus(): void {
    if (this.sites.size === 0) { this.status.hide(); return; }
    this.status.text = '$(debug-stop) HTML Preview' + (this.sites.size > 1 ? ' (' + this.sites.size + ')' : '');
    this.status.show();
  }

  private async start(site: Site): Promise<Running | undefined> {
    const existing = this.sites.get(site.key);
    if (existing) { return existing; }
    const generation = this.generation;
    const { root, draft, uri } = site;
    const mode = config(uri).get<string>('liveReload', 'onChange');
    const server = await PreviewServer.start({
      root,
      liveReload: mode !== 'off',
      readBuffer: file => draft
        ? (file === site.entry ? draft.getText() : undefined)
        : root && mode !== 'onSave' ? readOpenFile(root, file) : undefined
    });
    // Commands can overlap while the OS allocates a port.
    if (generation !== this.generation || this.sites.has(site.key)) {
      server.dispose();
      return this.sites.get(site.key);
    }
    const running: Running = { server, disposables: [], openInBrowser: false };
    this.sites.set(site.key, running);
    this.updateStatus();
    const changed = (resource: vscode.Uri) => {
      const delay = config(uri).get<number>('reloadDelay', 350);
      if (draft && resource.toString() === uri.toString()) { server.changed(site.entry, delay); }
      else if (root && ['file', 'vscode-remote'].includes(resource.scheme) && contains(root, resource.fsPath)) {
        server.changed(path.relative(root, resource.fsPath), delay);
      }
    };
    const listeners = running.disposables;
    if (draft) {
      listeners.push(vscode.workspace.onDidCloseTextDocument(doc => {
        if (doc === draft) { this.stopSite(site.key); }
      }));
    }
    if (mode !== 'off') {
      if (mode === 'onChange' || draft) {
        listeners.push(vscode.workspace.onDidChangeTextDocument(e => {
          if (e.contentChanges.length) { changed(e.document.uri); }
        }));
      }
      if (root) {
        const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**/*'));
        listeners.push(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed),
          vscode.workspace.onDidSaveTextDocument(doc => changed(doc.uri)));
      }
    }
    return running;
  }

  async file(resource: vscode.Uri | undefined, placement: Placement, demo = false): Promise<void> {
    let uri = resource ?? vscode.window.activeTextEditor?.document.uri;
    if (!uri && placement === 'external') {
      // The integrated browser can have focus while the source remains visible.
      const editors = vscode.window.visibleTextEditors.filter(({ document }) =>
        document.languageId === 'html' || /\.html?$/i.test(document.uri.fsPath));
      if (editors.length === 1) { uri = editors[0]?.document.uri; }
    }
    if (!uri) { throw new Error(t('Open an HTML document first.', '请先打开 HTML 文件。')); }
    const site = await siteFor(uri, demo);
    if (placement === 'beside' && resource && vscode.window.activeTextEditor?.document.uri.toString() !== uri.toString()) {
      await vscode.window.showTextDocument(uri, { preview: false });
    }
    const integrated = placement !== 'external' && await canUseBrowser(uri);
    const running = await this.start(site);
    if (!running) { return; }
    const { server } = running;
    try {
      const origin = server.origin;
      server.setPublicOrigin(await browserOrigin(origin, integrated));
      if (placement === 'external') {
        // Allow the forwarded Host header, but let openExternal forward the original URI.
        const local = new URL(server.url(site.entry));
        const ok = await vscode.env.openExternal(vscode.Uri.parse(origin + local.pathname + local.search));
        if (!ok) { throw new Error(t('Could not open the browser.', '无法打开外部浏览器。')); }
        running.openInBrowser = true;
        return;
      }
      if (integrated && await this.native(server.url(site.entry), server.url(site.entry, false), placement)) {
        running.openInBrowser = true;
        return;
      }
      if (integrated) { server.setPublicOrigin(await browserOrigin(origin, false)); }
      this.webview(site.uri.toString(), server.url(site.entry), path.basename(uri.fsPath), placement, site.key);
    } catch (error) {
      this.releaseIfUnused(site.key);
      throw error;
    }
  }

  async url(): Promise<void> {
    const input = await vscode.window.showInputBox({
      prompt: t('Preview a running website or development server', '预览正在运行的网站或开发服务器'),
      placeHolder: 'http://localhost:5173/',
      validateInput: text => {
        try {
          const url = new URL(text);
          if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) { return; }
        } catch { /* show the same hint for invalid URLs */ }
        return t('Enter an HTTP or HTTPS URL without credentials.', '请输入不含登录凭据的 HTTP 或 HTTPS 地址。');
      }
    });
    if (!input) { return; }
    const target = new URL(input);
    const integrated = await canUseBrowser();
    const forwarded = async (native: boolean) => {
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)) { return target.href; }
      const result = new URL(await browserOrigin(target.origin, native));
      result.pathname = target.pathname;
      result.search = target.search;
      result.hash = target.hash;
      return result.href;
    };
    const url = await forwarded(integrated);
    if (integrated && await this.native(url, url, 'beside')) { return; }
    this.webview(input, await forwarded(false), target.host, 'beside');
  }

  private async native(url: string, reuseUrlFilter: string, placement: Placement): Promise<boolean> {
    try {
      // A tab in the active group cannot satisfy a subsequent split request.
      const reuse = this.placements.get(reuseUrlFilter) === placement;
      await vscode.commands.executeCommand(nativeBrowser, {
        url, openToSide: placement === 'beside', reuseUrlFilter: reuse ? reuseUrlFilter : undefined
      });
      this.placements.set(reuseUrlFilter, placement);
      return true;
    } catch {
      vscode.window.setStatusBarMessage(t('Integrated browser unavailable. Using Webview.', '内置浏览器不可用，已切换到 Webview。'), 5000);
      return false;
    }
  }

  private webview(key: string, url: string, label: string, placement: Placement, site?: string): void {
    const column = placement === 'beside' ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;
    const previous = this.panels.get(key);
    if (previous) { previous.panel.reveal(column, placement === 'beside'); return; }
    const panel = vscode.window.createWebviewPanel('htmlPreview.page', t('Preview · ', '预览 · ') + label,
      { viewColumn: column, preserveFocus: placement === 'beside' },
      { enableScripts: true, enableForms: true, localResourceRoots: [], retainContextWhenHidden: true });
    this.panels.set(key, { panel, url, label, site });
    panel.onDidDispose(() => {
      this.panels.delete(key);
      if (site) { this.releaseIfUnused(site); }
    });
    panel.webview.html = webviewHtml(url, label, chinese);
  }

  refresh(): void {
    for (const { panel, url, label } of this.panels.values()) {
      if (panel.active) { panel.webview.html = webviewHtml(url, label, chinese); return; }
    }
    for (const { server } of this.sites.values()) { server.reload(); }
  }

  private releaseIfUnused(key: string): void {
    // VS Code does not expose a close event for integrated or external browser tabs.
    if (!this.sites.get(key)?.openInBrowser && !Array.from(this.panels.values()).some(item => item.site === key)) {
      this.stopSite(key);
    }
  }

  private stopSite(key: string): void {
    const running = this.sites.get(key);
    if (!running) { return; }
    this.sites.delete(key);
    for (const listener of running.disposables) { listener.dispose(); }
    running.server.dispose();
    for (const item of this.panels.values()) {
      if (item.site === key) { item.panel.dispose(); }
    }
    this.updateStatus();
  }

  stop(): void {
    this.generation++;
    this.placements.clear();
    for (const key of this.sites.keys()) { this.stopSite(key); }
  }

  dispose(): void {
    this.stop();
    for (const { panel } of this.panels.values()) { panel.dispose(); }
    this.status.dispose();
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const previews = new Previews();
  context.subscriptions.push(previews);
  const register = (id: string, run: (uri?: vscode.Uri) => Promise<void> | void) => {
    context.subscriptions.push(vscode.commands.registerCommand('htmlPreview.' + id, async (uri?: vscode.Uri) => {
      if (!vscode.workspace.isTrusted) {
        void vscode.window.showWarningMessage(t('Preview requires a trusted workspace.', '请仅在受信任的工作区中运行预览。'));
        return;
      }
      try { await run(uri); }
      catch (error) {
        void vscode.window.showErrorMessage('HTML Preview · ' + (error instanceof Error ? error.message : String(error)));
      }
    }));
  };
  register('openBeside', uri => previews.file(uri, 'beside'));
  register('open', uri => previews.file(uri, 'active'));
  register('openExternal', uri => previews.file(uri, 'external'));
  register('openUrl', () => previews.url());
  register('refresh', () => previews.refresh());
  register('stop', () => previews.stop());
  register('demo', () => previews.file(vscode.Uri.joinPath(context.extensionUri, 'example', 'index.html'), 'beside', true));
}

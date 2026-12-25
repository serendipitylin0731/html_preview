import { randomBytes } from 'node:crypto';

function html(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;').replaceAll('>', '&gt;');
}

/** Keep user content in a separate origin. The shell has no extension API or message bridge. */
export function webviewHtml(url: string, title: string, chinese: boolean): string {
  const nonce = randomBytes(18).toString('base64');
  const labels = chinese ? ['后退', '前进', '返回起始页'] : ['Back', 'Forward', 'Return to start'];
  return `<!doctype html>
<html lang="${chinese ? 'zh-CN' : 'en'}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; frame-src http: https:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
* { box-sizing:border-box }
body { height:100vh; margin:0; padding:0; display:flex; flex-direction:column; overflow:hidden; font:var(--vscode-font-size) var(--vscode-font-family) }
nav { background:var(--vscode-editor-background); display:flex; gap:3px; align-items:center; padding:4px 8px; border-bottom:1px solid var(--vscode-panel-border) }
button { background:none; padding:4px; border:0; color:var(--vscode-icon-foreground); cursor:pointer; border-radius:4px }
button:hover { background:var(--vscode-toolbar-hoverBackground) }
button:focus-visible { outline:1px solid var(--vscode-focusBorder) }
svg { display:block; stroke:currentColor; stroke-width:1.5; fill:none; stroke-linejoin:round; stroke-linecap:round }
span { margin-left:6px; text-overflow:ellipsis; overflow:hidden; white-space:nowrap; color:var(--vscode-descriptionForeground) }
iframe { flex:1; width:100%; min-height:0; border:none; background:white }
</style>
</head>
<body>
<nav>
${['M8 3l-5 5 5 5M3 8h11','M8 3l5 5-5 5M13 8H2','M2 7l6-5 6 5v7H9v-4H7v4H2Z'].map((d, i) =>
  `<button title="${labels[i]}" aria-label="${labels[i]}"><svg width="16" height="16" aria-hidden="true"><path d="${d}"/></svg></button>`).join('')}
<span>${html(title)}</span>
</nav>
<iframe title="${html(title)}" sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-pointer-lock allow-popups allow-presentation" allow="fullscreen; autoplay; clipboard-read; clipboard-write" src="${html(url)}"></iframe>
<script nonce="${nonce}">
const [back, forward, home] = document.querySelectorAll('button');
const frame = document.querySelector('iframe');
back.onclick = () => history.back();
forward.onclick = () => history.forward();
home.onclick = () => { frame.src = frame.src; };
</script>
</body></html>`;
}

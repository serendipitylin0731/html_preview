# HTML Preview Live

在 VS Code 中一边写 HTML，一边操作右侧的网页。支持 JavaScript、表单、网络请求、资源加载和编辑后自动刷新。

**[下载 HTML Preview Live 1.0.0 安装包](https://github.com/serendipitylin0731/html_preview/raw/main/releases/html-preview-live-1.0.0.vsix)** · [查看兼容性实测](docs/verification.md)

![VS Code 分屏实测，左侧是 HTML 编辑器，右侧是可交互的演示页](docs/split-preview.png)

## 安装与使用

需要 **VS Code 桌面版 1.90 或更高版本**。只在信任网页及其脚本时运行预览。

1. 在扩展视图的 **…** 菜单中选择 **从 VSIX 安装…**，选择下载的 `.vsix`。已克隆仓库时也可以运行 `code --install-extension ./releases/html-preview-live-1.0.0.vsix`。
2. 打开 `.html` 或 `.htm` 文件，点击编辑器右上角的预览按钮。也可以先按 **Ctrl+K**，松开后按 **V**。macOS 使用 **⌘K** 再按 **V**。
3. 在右侧点击、输入、跳转，或在左侧修改代码。默认停止输入 350 毫秒后刷新。需要结束时，点击状态栏的 **HTML Preview** 停止服务器。

只有源码时，在项目目录运行 `npm ci` 和 `npm run package` 即可生成 VSIX。安装包已包含运行所需的依赖，使用插件无需另装 Node.js 或 Playwright。

**快速试用**　在命令面板运行 **HTML Preview: 打开交互示例**。页面会检查 8 项功能。试着暂停动画、调节速度、保存行星名称、跳转到子页面再返回。示例默认只访问本机。

## 预览方式

| 命令面板中的 HTML Preview 命令 | 用途 |
| --- | --- |
| 在侧边打开预览 · Open Preview to the Side | 分屏显示源代码和网页，也可从资源管理器右键菜单启动 |
| 打开预览 · Open Preview | 按 VS Code 当前的浏览器标签页放置设置打开 |
| 在外部浏览器中打开 · Open in External Browser | 用系统浏览器验证对弹窗、设备权限或登录环境有要求的页面 |
| 在侧边预览服务器地址… · Preview a Server URL to the Side… | 输入完整 HTTP(S) 地址，直接连接已运行的开发服务器 |
| 刷新实时预览 · Reload Live Previews | 通知已连接的页面重载。焦点在 Webview 时重新加载入口页 |
| 停止预览服务器 · Stop Preview Servers | 释放本机端口、文件监听和刷新连接 |
| 打开交互示例 · Open Interactive Demo | 运行随插件打包的示例 |

从 VS Code 1.109 起，默认优先使用[内置浏览器](https://code.visualstudio.com/docs/debugtest/integrated-browser)，可通过浏览器工具栏检查控制台和网络请求。旧版本、没有内置浏览器命令的环境或指定 `webview` 时，使用独立的 Webview 和沙盒 iframe。两种方式都加载 HTTP 页面。

未命名文档可以把语言模式设为 **HTML** 再预览。此时只提供编辑器中的页面，加载相对路径资源前请先保存到项目并重新打开预览。直接放在用户主目录或磁盘根目录下的单个页面也采用这种隔离方式。

## 设置

在 VS Code 设置中搜索 `htmlPreview`。例如，项目结构为 `public/index.html`、`public/js/app.js`，页面使用 `/js/app.js` 时，可把 `public` 设为站点根目录。

```json
{
  "htmlPreview.engine": "auto",
  "htmlPreview.liveReload": "onChange",
  "htmlPreview.reloadDelay": 350,
  "htmlPreview.root": "public"
}
```

| 设置 | 选项与默认行为 |
| --- | --- |
| `engine` | `auto` 优先使用内置浏览器。选 `webview` 可强制使用兼容模式 |
| `liveReload` | `onChange` 包含未保存的 HTML 和关联文本资源。切到 `onSave` 仅读磁盘，写入文件时刷新。选 `off` 不插入刷新脚本，使用浏览器按钮手动重载 |
| `reloadDelay` | 输入停止后的等待时间，默认 350 毫秒，可设为 50 至 5000 毫秒 |
| `root` | 默认为空，使用该文件所在的工作区文件夹。可填该文件夹内的相对路径，或填 `${fileDirname}` 使用 HTML 所在目录。未打开文件夹时使用 HTML 所在目录 |

修改根目录或刷新模式后，先停止预览服务器再重新打开。自动刷新会重载页面，未持久化的表单输入和内存状态可能重置。测试长交互流程时可切换为 `onSave` 或 `off`。同一站点下已访问过的资源发生变化时，该站点的实时预览会一起重载。

## 网络和权限边界

- 本地文件通过仅监听 `127.0.0.1` 的随机端口提供，支持 GET、HEAD、目录首页、查询参数、锚点和媒体范围请求。没有目录列表。入口使用临时凭据换取 HttpOnly 会话 Cookie，然后跳转到不含凭据的原始路径。请保留会话 Cookie。
- 页面能发出真实请求，也能读取站点目录中公开的文件，包括默认模式下已修改的文本。请把根目录尽量设为前端资源目录，避免混放密钥。服务检查请求主机、路径和符号链接目标，并拒绝隐藏路径和部分常见密钥文件。插件在 VS Code 受限模式中禁用，页面没有 VS Code 命令桥。
- 浏览器遵守 [CORS](https://developer.mozilla.org/zh-CN/docs/Web/HTTP/Guides/CORS)、页面 CSP、混合内容和权限设置。跨域接口需要由服务端允许预览来源。严格 CSP 可能阻止自动刷新脚本或连接，可关闭自动刷新后手动重载。
- 要向同源 `/api` 提交 POST、测试后端路由或使用 Vite 等构建工具，请先启动实际服务，再用 **在侧边预览服务器地址…** 打开它。静态文件服务不会执行 PHP、Node.js 或其他后端代码。
- Webview 中的跨站嵌入、弹窗、下载、第三方 Cookie 和设备权限受宿主限制。内置浏览器也可能对系统对话框、[媒体编码](https://code.visualstudio.com/api/extension-guides/webview#supported-media-formats)或硬件 API 有限制。实测 Linux 版 VS Code 可播放无声 H.264 MP4，同一环境下 VP8 WebM 需要外部浏览器。
- 跨浏览器测试时，请在 VS Code 命令面板使用 **HTML Preview: 在外部浏览器中打开**。地址栏显示的页面链接不含启动凭据，直接复制到另一个浏览器可能收到 403。
- 关闭最后一个仅用 Webview 打开的本地预览会释放对应服务。内置浏览器与外部浏览器的服务保留到手动停止或扩展退出。重启服务可能改变端口和浏览器存储来源。
- 在 WSL、SSH 或容器中，使用 VS Code 的远程浏览器代理或端口转发。需要允许 WebSocket 才能自动刷新。纯浏览器版 vscode.dev 没有本插件需要的 Node 扩展主机。

## 开发与验证

请使用 Node.js 22 或 24 构建安装包。执行 `npm ci` 后按 F5 可启动扩展开发宿主。自动化测试使用独立 Chromium 和临时的 VS Code 配置。详见[测试范围与复现方法](docs/verification.md)。

```sh
npm ci
npx playwright install chromium
npm test
npm run package
```

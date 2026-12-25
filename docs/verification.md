# HTML Preview Live 验证记录

测试使用 Linux x64、Node.js 20.20.2 和 24.22.3、Playwright 1.65.1、Chromium 159.0.8154.6 和独立的桌面版 VS Code。VS Code 运行在虚拟显示器中。每次桌面测试都会复制示例项目，使用临时用户目录和扩展目录。

## 安装包验收

| VS Code | 渲染方式 | 分屏与交互 | 网络与刷新 | 快捷键、未命名页、服务器地址、内置示例 |
| --- | --- | --- | --- | --- |
| 1.90.2 | 自动回退到 Webview | 通过 | 通过 | 通过 |
| 1.109.0 | 内置浏览器 | 通过 | 通过 | 通过 |
| 1.151.1 | 内置浏览器 | 通过 | 通过 | 通过 |
| 1.151.1 | 强制 Webview | 通过 | 通过 | 通过 |

[桌面测试](../test/vscode.cjs)通过编辑器标题按钮打开文件，检查两个编辑组的实际位置，并在网页中点击按钮、用键盘调节滑块、填写表单、确认对话框、验证本地存储和相对链接跳转。测试还会请求不同端口上的服务，编辑未保存的 HTML，写入 CSS，并确认停止命令释放端口。VS Code 1.151.1 的两种渲染方式另外检查了保存刷新和关闭自动刷新。

在 Linux 的内置浏览器测试中，外部浏览器命令交给 VS Code 的启动地址由临时配置的接收程序记录，再用独立 Chromium 打开，验证 8 项自检、点击和表单。测试不会唤起用户的默认浏览器。

## 自动化测试

`npm test` 编译扩展并运行 20 组检查。所有固定测试都使用本机临时服务，不要求连通公网。

| 范围 | 检查内容 |
| --- | --- |
| 文档与脚本 | 经典脚本、行内事件、ES 模块、动态导入、WebAssembly、Web Worker、Service Worker 注册、iframe 和 postMessage |
| 交互与导航 | 点击、双击、键盘、拖放、原生表单验证、单选/复选、GET 提交、文件读取、下载、dialog、历史前进后退、目录首页、查询参数、锚点 |
| 网络 | 跨端口 Fetch、CORS 预检和拒绝、JSON POST、XHR、外部脚本和模块、WebSocket 回显、SSE、multipart 文件提交 |
| 绘制与媒体 | CSS、SVG、Canvas 动画与暂停、窄屏布局、WAV 元数据与定位、WebM 播放与取帧、二进制字节范围请求 |
| 存储与隔离 | Cookie、localStorage、sessionStorage、IndexedDB、无凭据请求、隔离端口、隐藏文件、越界路径及目录软链接 |
| 编辑 | 未保存的内容、空文件、未闭合标签、延迟创建的 CSS、关闭注入、严格 CSP、9 个同源标签同步刷新 |
| 文件兼容 | 中文、空格、百分号、井号、UTF-8、声明为 GBK 的 HTML、带 BOM 的 UTF-16LE 和 UTF-16BE |

浏览器行为见 [browser.test.cjs](../test/browser.test.cjs)，静态服务边界见 [server.test.cjs](../test/server.test.cjs)。网络测试启动[第二个 HTTP 和 WebSocket 服务](../test/backend.cjs)，检查实际收到的方法、请求体、文件和响应。额外的公网验证在独立 Chromium、VS Code 1.151.1 内置浏览器和 Webview 中向 GitHub 公共 API 发送无凭据 HTTPS 请求，确认可读取 HTTP 200 的 JSON 响应。

## 如何复测

使用 `npm ci`、`npx playwright install chromium`、`npm test` 和 `npm run package` 完成准备。在有图形显示的 Linux 环境中，将下面的路径换成 VS Code 安装目录下的 Electron 可执行文件。测试读取相邻的 `resources/app`，因此不能使用远程 CLI 或 `bin/code` 脚本。

```sh
export VSCODE_EXECUTABLE_PATH=/opt/VSCode-linux-x64/code
export VSIX_PATH="$PWD/html-preview-live.vsix"
npm run test:vscode
VSCODE_TEST_RELOAD=onSave npm run test:vscode
VSCODE_TEST_RELOAD=off npm run test:vscode
```

不设置 `VSIX_PATH` 时加载本仓库的开发版本。可设置 `VSCODE_TEST_ENGINE=auto` 或 `VSCODE_TEST_ENGINE=webview` 单独运行一种模式。需要公网检查时设置 `PREVIEW_TEST_HTTPS=1`，有代理时可用 `PREVIEW_TEST_PROXY` 指定测试进程的代理地址。测试在临时目录中关闭工作区信任提示，只打开随仓库提供的示例。

## 适用范围

三个实测版本均可播放无声 H.264 MP4，定位至 0.6 秒并读到预期的蓝色视频帧。同一份无声 VP8 WebM 在独立 Chromium 中通过，在这些 Linux 版 VS Code 中出现 `DEMUXER_ERROR_COULD_NOT_OPEN`。测试比对过 HTTP 响应和原始文件的全部字节，改用内存 Blob 播放也出现相同错误。这和 [VS Code 的 WebM 兼容性报告](https://github.com/microsoft/vscode/issues/343345)一致。请使用插件的外部浏览器命令验证这类媒体。

独立 Chromium 验证了 alert、confirm、prompt 和新窗口等行为，VS Code 内的表单对话框使用的是 HTML `<dialog>`。不同宿主对弹窗、下载、设备访问和音视频格式的支持有差异。未实机验证摄像头、麦克风、蓝牙、真实账户登录、远程隧道、macOS 或 Windows。测试结果不能代替特定网站在目标浏览器上的验收。

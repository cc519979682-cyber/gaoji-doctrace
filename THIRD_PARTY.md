# 来源及第三方组件

## 代码来源

[evonotevil/DocDiff v2.0.2](https://github.com/evonotevil/DocDiff/tree/6a9068f7e35a6d9b026cb984c1ec4d9010bce95b) 是本项目的基础，原版权为 Copyright (c) 2026 DocDiff。仓库根目录 [LICENSE](LICENSE) 原样保留 MIT 正文。主程序已集成历史浮窗，独立页面只包含本地交互示例。

## npm 直接依赖

下表按 [package-lock.json](package-lock.json) 记录的版本和包声明列出。部分开发依赖会被打入渲染界面，开发依赖分类不能代替再分发许可检查。

| 包 | 版本 | 许可声明 |
| --- | --- | --- |
| [@fontsource/noto-sans-sc](https://www.npmjs.com/package/@fontsource/noto-sans-sc) | 5.3.0 | OFL-1.1 |
| [@fontsource/nunito](https://www.npmjs.com/package/@fontsource/nunito) | 5.3.0 | OFL-1.1 |
| [@tesseract.js-data/chi_sim](https://www.npmjs.com/package/@tesseract.js-data/chi_sim) | 1.0.0 | MIT |
| [@tesseract.js-data/eng](https://www.npmjs.com/package/@tesseract.js-data/eng) | 1.0.0 | MIT |
| [@types/react](https://www.npmjs.com/package/@types/react) | 18.3.12 | MIT |
| [@types/react-dom](https://www.npmjs.com/package/@types/react-dom) | 18.3.1 | MIT |
| [@vitejs/plugin-react](https://www.npmjs.com/package/@vitejs/plugin-react) | 4.7.0 | MIT |
| [@xmldom/xmldom](https://www.npmjs.com/package/@xmldom/xmldom) | 0.8.15 | MIT |
| [diff](https://www.npmjs.com/package/diff) | 7.0.0 | BSD-3-Clause |
| [docx](https://www.npmjs.com/package/docx) | 9.7.1 | MIT |
| [docx-preview](https://www.npmjs.com/package/docx-preview) | 0.4.0 | Apache-2.0 |
| [electron](https://www.npmjs.com/package/electron) | 42.3.0 | MIT |
| [electron-builder](https://www.npmjs.com/package/electron-builder) | 26.15.3 | MIT |
| [jszip](https://www.npmjs.com/package/jszip) | 3.10.2 | (MIT OR GPL-3.0-or-later) |
| [lucide-react](https://www.npmjs.com/package/lucide-react) | 0.468.0 | ISC |
| [pdfjs-dist](https://www.npmjs.com/package/pdfjs-dist) | 4.10.38 | Apache-2.0 |
| [pixelmatch](https://www.npmjs.com/package/pixelmatch) | 5.3.0 | ISC |
| [react](https://www.npmjs.com/package/react) | 18.3.1 | MIT |
| [react-dom](https://www.npmjs.com/package/react-dom) | 18.3.1 | MIT |
| [resedit](https://www.npmjs.com/package/resedit) | 1.7.2 | MIT |
| [tesseract.js](https://www.npmjs.com/package/tesseract.js) | 5.1.1 | Apache-2.0 |
| [typescript](https://www.npmjs.com/package/typescript) | 5.6.3 | Apache-2.0 |
| [vite](https://www.npmjs.com/package/vite) | 6.4.3 | MIT |

JSZip 本项目使用 MIT 选项。Lucide 图标包含 Feather 衍生内容，请保留所安装包内的完整声明。Noto Sans SC 和 Nunito 字体遵循 OFL 1.1。OCR 数据包自身的 npm 声明不代表其中所有模型数据的许可。PDF.js 的 CMap 和标准字体也有单独声明。

## 再分发边界

本源码仓库不含第三方运行时、字体、模型、安装程序、真实样本文档或上游发布素材。依赖由公开源安装，锁文件记录具体来源和完整性值。若另行分发打包程序，应针对实际产物整理依赖与传递依赖的 LICENSE / NOTICE，保留 Electron 与 Chromium 随附声明，并独立检查 OCR 训练数据、PDF 资源、图标及字体的要求。

Windows、Office、WPS 等名称仅用于说明兼容对象。相关软件、系统组件和账号服务不由此源码仓库提供。

锁文件略去赞助链接和弃用提示中的联系邮箱，保留下载地址、版本、完整性值及许可信息。间接依赖 boolean、glob、inflight、rimraf 有弃用提示，后续应跟进依赖链升级。本次没有向外部审计服务提交依赖树。

![稿迹 DocTrace · 找回旧稿，看清改动](assets/readme/cover.svg)

**稿迹 DocTrace** 是 Windows 本地文档版本管理工具，支持 **Word 和 Excel 差异对比**，也能在 AutoCAD 中提示当前图纸对应的留版。

### [↓ 下载 Windows x64 安装包](https://github.com/cc519979682-cyber/gaoji-doctrace/releases/download/v0.10.3/Gaoji-Setup-0.10.3-x64.exe)

**v0.10.3** · Windows 10/11 · 完整安装包<br>
无需 Node.js。安装包**未签名**，请保留系统防护。

[安装与校验](#快速上手) · [版本说明](https://github.com/cc519979682-cyber/gaoji-doctrace/releases/tag/v0.10.3) · [全部版本](https://github.com/cc519979682-cyber/gaoji-doctrace/releases) · [源码构建](#从源码运行)

![稿迹版本历史中选中书展预算表，准备比较初稿 V1 和调整布展费后的 V2，可另存副本或恢复旧版](assets/readme/history.png)

选好要监控的工作稿，照常编辑、保存。稿迹发现变化就会在本机留版。在「版本历史」中找到两版，点「比较」查看改动。想取回旧稿又保留当前文件，选 **「另存副本」**。

## Excel 预算增加了多少？

书展预算从 **8,010 元变成 8,710 元**。按 A 列编号对齐后，能看到新增的桌牌费用、三处金额调整和一处印刷规格变化。可按工作表或差异类型筛选，也可导出 Excel 报告。

![Excel 比对显示布展费用共 5 条差异，D2 增加 800 元、D3 增加 320 元、D4 减少 600 元，新增桌牌 180 元](assets/readme/excel.png)

## Word 合同改了哪一句？

验收期限从 **5 个工作日改为 8 个工作日**，验收记录也改为双方各留一份。左右两栏标出增删，右侧清单可逐处定位。

![Word 示例合同的初稿和修订稿并排显示，差异清单标出期限和验收记录的三处改动](assets/readme/word.png)

以上三图截自社区版实际渲染界面，使用模拟的版本记录、虚构预算表和内置示例合同。点击图片可放大查看。

## 这张图是第几版？

1. 在「监控设置」的工作稿区域选择 CAD 格式，添加要留版的 DWG / DXF 文件或所在文件夹。等首次扫描完成后再修改、保存。已有监控不会因升级而扩大。
2. 在「版本历史」选中图纸。每一版都显示固定的 V1、V2 等序号、留版时间、大小和备注。点击「最新优先」可反转顺序。**最新留版**指最后一次收录，当前文件的修改时间和大小另列。
3. 需要打开图纸时看到提示，请在「监控设置」单独开启 **AutoCAD 图纸版本提示**。默认关闭。切换到已收录、已保存的图纸，右下角会短暂显示「当前第2版，共2版」或「当前第1版，共2版 · 旧版」等信息。按 <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>H</kbd> 查看历史，也可从托盘进入主窗口。
4. 想取回旧图时选「另存副本」，指定一个新文件名。此操作不会覆盖原图或已有文件。

稿迹根据活动图纸的完整路径和磁盘上已保存的内容判断版本。只打开图纸不会生成新版本。未保存的修改、重复内容、尚未留版或无法唯一识别时，不会将最新版猜作当前版。需要可访问本机自动化接口的 Windows AutoCAD，多实例、弹窗或忙碌时可能无法提示。稿迹不解析、预览或比较图形。

## 快速上手

**安装社区版**　下载 [Gaoji-Setup-0.10.3-x64.exe](https://github.com/cc519979682-cyber/gaoji-doctrace/releases/download/v0.10.3/Gaoji-Setup-0.10.3-x64.exe) 后，在下载目录打开 PowerShell，运行以下命令，核对输出与 [SHA-256 校验文件](https://github.com/cc519979682-cyber/gaoji-doctrace/releases/download/v0.10.3/Gaoji-Setup-0.10.3-x64.exe.sha256) 中的值是否一致。

```powershell
(Get-FileHash -Algorithm SHA256 -LiteralPath .\Gaoji-Setup-0.10.3-x64.exe).Hash
```

安装包未做代码签名，Windows 可能提示未知发布者。校验只能确认文件内容一致。**来源不明、校验不符或系统拦截时，请停止安装并保留系统防护。**

**从 v0.10.1 升级**　先在托盘选择「退出稿迹」，备份整个 %LOCALAPPDATA% 目录下的 `DocTrace-Community` 文件夹，再卸载旧社区版。卸载程序保留社区版数据，请勿手动删除该文件夹。双击安装包，按提示为当前用户安装，再从开始菜单打开「稿迹 DocTrace 社区版」。

**已有两份文档**　点「双稿比对」，拖入两份同类型的 Word、Excel 或 PDF 文件，再点「开始比对」。也可以点「打开文档比对工作台」→「用示例合同试一下」，展开检查器，逐处查看上图中的 Word 差异。

**想从现在开始留版**　先用一份无敏感信息的练习稿。

1. 在「监控设置」→「工作稿」点「添加文件」或「添加文件夹」。文件夹会按所选格式递归扫描，首次扫描也会保存已有文件。
2. 等首次留版后，修改内容并保存，再到「版本历史」查看。连续保存相同内容可能只留一版。
3. 按 <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>H</kbd> 查看旧稿。快捷键被占用时，可在托盘选择「查看历史」，或在设置中点「打开历史浮窗」。
4. 如需在办公窗口旁显示入口，开启「WPS / Office 文档历史浮窗」。悬浮入口默认关闭，**「存一版」会要求 WPS 保存当前工作稿**。

**要核对收到的文件**　把「来稿文件夹」和工作稿分开。添加来稿文件夹后，只检查之后新增或修改的文件。稿迹会查找内容完全相同的旧稿，对 DOCX 还可提示文字相似的版本。重要结论请核对原文。

**只想试试回退**　[下载源码 ZIP](https://github.com/cc519979682-cyber/gaoji-doctrace/archive/refs/heads/main.zip)，解压后用浏览器打开 [demo/index.html](demo/index.html)。Excel 和 Word 各有 100 个虚构版本。在 V37 点「从这版继续」→「确认模拟回退」，会生成 V101，原来的 V1 至 V100 仍可查看。演示只在页面内存中运行，刷新即可重置。

## 数据与限制

> **文档的「恢复到这一版」会替换工作稿。** 请先关闭文档，核对路径，再确认「恢复到这一版」。先前的版本会保留。恢复已删除文件时，若原位置已有同名文件，操作会停止。

- **隐私**　社区版初始没有监控位置，使用独立配置目录 `%LOCALAPPDATA%\DocTrace-Community`，不会自动导入旧库。其下的 `vault` 含索引和完整副本，移除监控不会清空历史。请按敏感资料保管，勿视为加密存储。
- **可选 AI**　默认关闭。手动配置并启用后，先核对服务、模型和待发送摘录。点击「发送到 API」会将摘录等信息发给所选服务。详见[隐私与写入说明](PRIVACY.md)。
- **备份与退出**　完整副本会占用磁盘。监控约每 60 秒补查，退出、断网、文件占用或连续快速保存都可能漏掉中间稿。重要资料请另做独立备份。关闭窗口后程序可能仍在托盘运行，备份历史库前请从托盘选择「退出稿迹」。建议一次只运行一个版本，避免快捷键和监控冲突。
- **格式**　可留存 Word、Excel、PDF、演示文稿及部分 CAD 文件，详见[格式清单](electron/trace-formats.cjs)。预览和双稿比对支持范围较窄。Excel 比对每份文件上限为 48 MiB，公式采用已保存的表达式和缓存值，不会重算。旧格式如 `.xls`、`.doc` 需在本机用 LibreOffice 转换副本，也可先另存为 XLSX、DOCX。
- **验证范围**　Windows x64 的回归样例使用虚构文档和模拟 AutoCAD 状态。实际提示取决于 AutoCAD 版本、前台窗口和文件访问权限。

## 从源码运行

以下步骤供开发者使用。目标平台为 Windows x64，请准备 Node.js 24.13.0 至 24.x、npm 11 和 Windows 自带的 .NET Framework 4.x C# 编译器。在全新的本地源码目录打开 PowerShell，安装依赖和首次获取 Electron 需要联网。

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
npm.cmd run test:demo
npm.cmd start
```

- `build` 生成两份虚构 DOCX，编译三个 Windows 辅助程序，并用 Vite 构建八个界面入口。`renderer/public/samples` 和 `dist` 为专用生成目录，请勿存放个人文件。
- `test` 使用临时文件和历史库，覆盖监控、删除保护、版本接续、历史恢复、浮窗、图纸留版与模拟 AutoCAD 状态、表格比较和 AI 默认状态。恢复测试只替换临时文件，并隔离真实 Office 探测。
- `test:demo` 在隐藏的 Electron 窗口验证模拟回退、文档切换与重置。首次运行该命令或生成图标时，Electron 包会下载并校验锁定版本的运行时。
- `start` 重新构建、生成图标并启动应用。`npm.cmd run pack:win` 仅生成未签名的本地解包目录 `release/0.10.3/win-unpacked`，不会发布。二进制再分发前请核对许可和随附声明。

## 来源与许可

稿迹基于 [DocDiff v2.0.2](https://github.com/evonotevil/DocDiff/tree/6a9068f7e35a6d9b026cb984c1ec4d9010bce95b)，沿用原项目的 [MIT 许可及版权声明](LICENSE)（© 2026 DocDiff），增加了本地版本库、文件监控、来稿核对、Excel 比对和历史浮窗。源码附独立交互演示，不含早期试用程序或真实文档。第三方组件及再分发要求见[依赖说明](THIRD_PARTY.md)。

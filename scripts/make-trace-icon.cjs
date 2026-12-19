'use strict';

// node scripts/make-trace-icon.cjs
// 同一个矢量标记直接渲染每个分辨率。仅依赖项目已有的 Electron，不读取外部图片。
const fs = require('node:fs');
const path = require('node:path');
const project = path.resolve(__dirname, '..');
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256, 512];
const svg = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 64 64">',
  '  <rect x=".5" y=".5" width="63" height="63" rx="14.5" fill="#086b60"/>',
  '  <path d="M15 46a5 5 0 0 1-5-5V16a6 6 0 0 1 6-6h24a5 5 0 0 1 5 5H22a7 7 0 0 0-7 7Z" fill="#99e0ce"/>',
  '  <rect x="18" y="18" width="36" height="37" rx="5.5" fill="#fff"/>',
  '  <g stroke="#086b60" fill="none" stroke-linecap="round" stroke-linejoin="round">',
  '    <path d="M27.7 43.4A11.25 11.25 0 1 0 26 31" stroke-width="3.8"/>',
  '    <path d="M35.8 30.8v5.7l4.2 2.6" stroke-width="3"/>',
  '  </g>',
  '  <path d="M21.6 25.2q0-1.5 1.1-.5l8.6 8.2q1.1 1-.5 1.2l-8.2.4q-1 .05-1-1Z" fill="#086b60"/>',
  '  <circle cx="51.6" cy="51.6" r="5.7" fill="#ffb545" stroke="#086b60" stroke-width="2.6"/>',
  '</svg>',
  '',
].join('\n');

// Vista 及更高版本 Windows 的 ICO 允许直接嵌入带透明通道的 PNG。
function iconDirectory(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, bytes }, index) => {
    const at = 6 + 16 * index;
    header[at] = header[at + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(bytes.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += bytes.length;
  });
  return Buffer.concat([header, ...images.map(image => image.bytes)]);
}

async function render() {
  const { app, BrowserWindow } = require('electron');
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-background-networking');
  await app.whenReady();
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await window.loadURL('data:text/html,<meta charset="utf-8">');
  const url = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
  const frames = await window.webContents.executeJavaScript(
    '(' + (async function draw(source, widths) {
      const image = new Image();
      image.src = source;
      await image.decode();
      return widths.map(size => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        canvas.getContext('2d').drawImage(image, 0, 0, size, size);
        return canvas.toDataURL('image/png').split(',')[1];
      });
    }).toString() + ')(' + JSON.stringify(url) + ',' + JSON.stringify(sizes) + ')'
  );
  const images = frames.map((data, i) => ({ size: sizes[i], bytes: Buffer.from(data, 'base64') }));
  fs.mkdirSync(path.join(project, 'build'), { recursive: true });
  fs.writeFileSync(path.join(project, 'build/trace.png'), images.pop().bytes);
  fs.writeFileSync(path.join(project, 'build/trace.ico'), iconDirectory(images));
}

if (process.versions.electron) {
  const { app } = require('electron');
  render().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
} else {
  const work = path.join(project, 'work');
  fs.mkdirSync(work, { recursive: true });
  const profile = fs.mkdtempSync(path.join(work, 'icon-profile-'));
  try {
    const { spawnSync } = require('node:child_process');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawnSync(require('electron'), ['--disable-background-networking', '--user-data-dir=' + profile, __filename],
      { cwd: project, windowsHide: true, stdio: 'inherit', env, timeout: 30000 });
    if (child.error) throw child.error;
    if (child.status !== 0) throw new Error('图标渲染失败');
    console.log('512px PNG + ICO (' + sizes.slice(0, -1).join(', ') + ')');
  } finally {
    if (path.dirname(fs.realpathSync(profile)) === fs.realpathSync(work)) {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
    }
  }
}

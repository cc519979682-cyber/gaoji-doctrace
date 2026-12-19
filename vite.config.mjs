import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';
import { readFileSync, readdirSync, mkdirSync, copyFileSync, realpathSync, unlinkSync } from 'fs';

const pkgVersion = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')).version;

export default defineConfig({
  root: resolve(__dirname, 'renderer'),
  base: './',
  plugins: [react(), {
    // 字体瘦身（1.8.1）：Electron 的 Chromium 都支持 woff2，去掉 fontsource 里的 woff 回退，安装包少一半字体文件
    name: 'woff2-only',
    enforce: 'pre',
    transform(code, id) {
      if (!/@fontsource[\\/].*\.css$/.test(id)) return null;
      return { code: code.replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, ''), map: null };
    },
  }, {
    // Windows 上空目录清理有时会留下旧块。只处理本次多入口构建未输出的带哈希脚本与样式。
    name: 'prune-stale-chunks',
    apply: 'build',
    writeBundle({dir}, bundle) {
      if (!dir || resolve(dir) !== resolve(__dirname, 'dist') || !bundle['index.html']) return;
      const assets = resolve(dir, 'assets');
      if (realpathSync.native(assets) !== resolve(realpathSync.native(__dirname), 'dist/assets'))
        throw Error('构建资源目录指向其他位置');
      for (const f of readdirSync(assets, {withFileTypes: true})) {
        if (f.isFile() && /^[-\w.]+-[\w-]{8}\.(?:js|css)$/.test(f.name) && !bundle['assets/' + f.name])
          unlinkSync(resolve(assets, f.name));
      }
    },
  }, {
    // pdf.js 的字符映射表和标准字体数据：中文 PDF 常用的不嵌入 CID 字体离不开它们（1.7.4）
    name: 'copy-pdfjs-resources',
    closeBundle() {
      // Node 24.13 on Windows can abort in recursive cpSync under non-ASCII paths.
      for (const d of ['cmaps', 'standard_fonts']) {
        const src = resolve(__dirname, 'node_modules/pdfjs-dist', d);
        const dest = resolve(__dirname, 'dist/pdfjs', d);
        mkdirSync(dest, {recursive:true});
        for (const f of readdirSync(src)) copyFileSync(resolve(src, f), resolve(dest, f));
      }
    },
  }],
  define: { __APP_VERSION__: JSON.stringify(pkgVersion) },
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
    target: 'chrome120',
    chunkSizeWarningLimit: 4000,
    // 字体不内联成 data: URI（1.8.1）：按需加载的子集保持独立文件
    assetsInlineLimit: (file) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
    rollupOptions: {
      input: {
        index: resolve(__dirname, 'renderer/index.html'),
        trace: resolve(__dirname, 'renderer/trace.html'),
        sheet: resolve(__dirname, 'renderer/sheet.html'),
        render: resolve(__dirname, 'renderer/render.html'),
        peek: resolve(__dirname, 'renderer/peek.html'),
        cadTip: resolve(__dirname, 'renderer/cad-tip.html'),
        peekPill: resolve(__dirname, 'renderer/peek-pill.html'),
        peekViewer: resolve(__dirname, 'renderer/peek-viewer.html'),
      },
    },
  },
});

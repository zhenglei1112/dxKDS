/**
 * 帝星咖啡KDS系统 - Windows EXE 打包构建脚本
 * 
 * 使用 Node.js SEA (Single Executable Application) 方案
 * 
 * 流程：
 *  1. Vite 构建前端 → dist/
 *  2. esbuild 打包服务端代码 → build/server-bundle.cjs
 *  3. Node.js SEA 编译为 Windows EXE
 *  4. 拷贝 dist/ 和 db.json 到 release/ 目录
 */
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const buildDir = path.join(rootDir, 'build');
const releaseDir = path.join(rootDir, 'release');

function run(cmd, label) {
  console.log(`  > ${cmd}`);
  try {
    execSync(cmd, { cwd: rootDir, stdio: 'inherit' });
  } catch (err) {
    console.error(`\n❌ ${label} 失败`);
    process.exit(1);
  }
}

console.log('══════════════════════════════════════════════');
console.log('  帝星咖啡KDS系统 - Windows EXE 打包构建');
console.log('══════════════════════════════════════════════\n');

// 清理旧产物
if (fs.existsSync(buildDir)) fs.rmSync(buildDir, { recursive: true });
if (fs.existsSync(releaseDir)) fs.rmSync(releaseDir, { recursive: true });
fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(releaseDir, { recursive: true });

// ============================================================
// Step 1: 构建前端
// ============================================================
console.log('[1/4] 构建前端资源 (Vite)...');
run('npx vite build', '前端构建');

// ============================================================
// Step 2: 打包服务端（ESM → CJS 单文件，包含所有依赖）
// ============================================================
console.log('\n[2/4] 打包服务端代码 (esbuild)...');
// 用 esbuild JS API 调用，避免命令行引号转义问题
const esbuildScript = `
  const esbuild = require('esbuild');
  esbuild.buildSync({
    entryPoints: ['server.js'],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    outfile: 'build/server-bundle.cjs',
    external: ['vite', 'lightningcss', 'esbuild'],
    banner: {
      js: "var import_meta_url = require('url').pathToFileURL(__filename).href;"
    },
    define: {
      'import.meta.url': 'import_meta_url'
    }
  });
  console.log('  esbuild 打包完成');
`;
const esbuildTmp = path.join(buildDir, '_esbuild-run.cjs');
fs.writeFileSync(esbuildTmp, esbuildScript);
run(`node ${esbuildTmp}`, '服务端打包');

// ============================================================
// Step 3: Node.js SEA 编译
// ============================================================
console.log('\n[3/4] 编译 Windows 可执行文件 (Node.js SEA)...');

// 3a. 创建 SEA 配置
const seaConfig = {
  main: path.join(buildDir, 'server-bundle.cjs'),
  output: path.join(buildDir, 'sea-prep.blob'),
  disableExperimentalSEAWarning: true,
  useCodeCache: true
};
const seaConfigPath = path.join(buildDir, 'sea-config.json');
fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2));

// 3b. 生成 SEA blob
console.log('  生成 SEA blob...');
run(`node --experimental-sea-config "${seaConfigPath}"`, 'SEA blob 生成');

// 3c. 复制 node.exe 为目标 exe
const exePath = path.join(releaseDir, 'dx-kds.exe');
const nodeExePath = process.execPath;
console.log(`  复制 node.exe → dx-kds.exe`);
fs.copyFileSync(nodeExePath, exePath);

// 3d. 去掉签名（Windows 下 node.exe 可能有签名，注入后签名失效会导致 SmartScreen 警告）
// signtool 可能不存在，忽略错误
try {
  execSync(`signtool remove /s "${exePath}"`, { stdio: 'ignore' });
  console.log('  已移除原始签名');
} catch {
  // signtool 不存在或失败，忽略
}

// 3e. 注入 SEA blob
console.log('  注入 SEA blob 到 exe...');
const blobPath = path.join(buildDir, 'sea-prep.blob');
run(
  `npx -y postject "${exePath}" NODE_SEA_BLOB "${blobPath}" --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 --overwrite`,
  'SEA blob 注入'
);

// ============================================================
// Step 4: 拷贝资源文件
// ============================================================
console.log('\n[4/4] 拷贝资源文件...');
// 拷贝 dist/
fs.cpSync(path.join(rootDir, 'dist'), path.join(releaseDir, 'dist'), { recursive: true });
console.log('  ✓ dist/ 前端资源');
// 拷贝 db.json
fs.copyFileSync(
  path.join(rootDir, 'server', 'db.json'),
  path.join(releaseDir, 'db.json')
);
console.log('  ✓ db.json 数据文件');

// 拷贝 kds-proxy/
const proxySrc = path.join(rootDir, 'kds-proxy');
if (fs.existsSync(proxySrc)) {
  fs.cpSync(proxySrc, path.join(releaseDir, 'kds-proxy'), { recursive: true });
  console.log('  ✓ kds-proxy/ Tomcat 代理应用');
}

// 统计产物大小
const exeSize = (fs.statSync(exePath).size / 1024 / 1024).toFixed(1);

console.log('\n══════════════════════════════════════════════');
console.log('  ✅ 构建完成!');
console.log('══════════════════════════════════════════════');
console.log(`\n  发布目录: ${releaseDir}`);
console.log(`  ├── dx-kds.exe   主程序 (${exeSize} MB)`);
console.log('  ├── dist/        前端资源');
console.log('  ├── kds-proxy/   Tomcat 代理应用包');
console.log('  └── db.json      数据文件');
console.log('\n  使用方法:');
console.log('  1. 将 release/ 文件夹整体拷贝到 Windows 服务器');
console.log('  2. 双击 dx-kds.exe 启动服务');
console.log('  3. 将 kds-proxy/ 文件夹拷贝到 Tomcat 的 webapps/ 目录');
console.log('  4. 手机或浏览器访问 https://Tomcat服务器IP:Tomcat端口/kds-proxy/ ');
console.log('');

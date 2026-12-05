#!/usr/bin/env node
/**
 * web4D 单窗口启动器
 *
 * 目标：一个控制台窗口里跑起 4 个本地服务，日志带端口前缀汇总，Ctrl+C 一次全停。
 *
 * 为什么不用 `start cmd /k` 开 4 个窗口：
 *   1) 四个窗口各自一块任务栏按钮，切来切去才能看是谁报错；
 *   2) vite 启动时会清屏，两个 vite 在同一控制台会互相把对方的输出擦掉；
 *   3) 关窗口要靠人力数，经常漏掉一个，下次启动就撞端口。
 *
 * 为什么子进程不直接把输出接管道就完事：
 *   - vite 检测到非 TTY 就不着色 → 用 FORCE_COLOR 强制开启；
 *   - vite 默认 --clearScreen true 会用 ANSI 清屏，把别家的日志一起抹掉 →
 *     显式关掉；
 *   - 进度条类输出大量用 \r 原地刷新，按行切分时必须把单独的 \r 也当分隔符，
 *     否则一整屏日志会挤成一行。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = new Set(process.argv.slice(2));
const NO_OPEN = argv.has('--no-open');
const DRY = argv.has('--dry-run');
// 单入口（2026-11-16 用户拍板）：web4D 只监听两个端口，避免和同机 web3D 的
// 8000 / 5173 抢端口导致开发受阻。
//   :5180  唯一对外入口 —— React 控制台 + /engine(自研 4DGS) + /dv(4DV) + /gracia(Gracia)。
//          由 frontend/vite/single-entry.ts 在同一进程内托管，不再另起 :3001/:3002/:3003。
//   :8001  FastAPI 内部 API —— 浏览器只经 :5180 的 /api、/outputs 代理访问，不直接访问。
// --web4d 保留为兼容别名：它描述的「独立栈」如今就是默认行为，加不加都一样。
const WEB4D = argv.has('--web4d');

/** 与 backend/app/core/asset_paths.py、frontend/vite/asset-paths.ts 同一份配置。 */
function assetPaths() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'asset-paths.json'), 'utf8'));
  const fix = (v, env, def) => {
    const raw = process.env[env] || v || def;
    return path.isAbsolute(raw) ? raw : path.join(ROOT, raw);
  };
  return {
    dv: fix(cfg.dv, 'WEB4D_DV_DIR', 'models/sources/4dv'),
    gracia: fix(cfg.gracia, 'WEB4D_GRACIA_DIR', 'models/sources/gracia'),
  };
}

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  grey: '\x1b[90m',
};

// 输出被重定向到文件时（自动化验收、日志留存）不能写 ANSI 色码，
// 否则日志里全是 \x1b[36m 这种垃圾。子进程同理：非 TTY 就不强制着色。
const COLOR = process.stdout.isTTY === true;
if (!COLOR) {
  for (const k of Object.keys(C)) C[k] = '';
}

const VITE = ['node_modules/vite/bin/vite.js'];

/** @type {{name:string, port:number, cwd:string, cmd:string, args:string[], color:string, note:string, url:string}[]} */
const SERVICES = [
  {
    name: 'web4D 后端',
    port: 8001,
    cwd: 'backend',
    cmd: path.join(ROOT, '.venv', 'Scripts', 'python.exe'),
    args: ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8001'],
    color: C.blue,
    note: 'FastAPI /api/v1（仅内部）',
    url: 'http://127.0.0.1:5180/api/v1/modules',
  },
  {
    name: 'web4D 控制台',
    port: 5180,
    cwd: 'frontend',
    cmd: process.execPath,
    args: [...VITE, '--host', '127.0.0.1', '--port', '5180', '--strictPort', '--clearScreen', 'false'],
    color: C.green,
    note: '单入口：控制台+引擎+借壳',
    url: 'http://127.0.0.1:5180/',
  },
];

// 对外只暴露这一个地址；用户和文档都不需要再记任何其它端口。
const ENTRY_URL = 'http://127.0.0.1:5180/';

const pad = (s, n) => String(s).padEnd(n, ' ');
const tag = (svc) => `${svc.color}[${svc.port}]${C.reset}`;

function log(line = '') {
  process.stdout.write(line + '\n');
}

function banner() {
  log('');
  log(`  ${C.bold}web4D${C.reset} ${C.dim}· 4D Gaussian Splatting 本地环境${C.reset}`);
  log(`  ${C.dim}${'─'.repeat(58)}${C.reset}`);
}

function probe(port, timeout = 400) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1' });
    const done = (ok) => {
      sock.removeAllListeners();
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeout);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.once('timeout', () => done(false));
  });
}

const children = new Map(); // port -> child
let shuttingDown = false;

/**
 * 把子进程输出按行切开并加前缀。
 * 单独 \r 也必须当分隔符：vite 的进度刷新是 \r 覆盖式写入，不切开就整屏挤成一行。
 */
function pipeWithPrefix(child, svc) {
  const emit = (chunk) => {
    String(chunk)
      .split(/\r\n|\n|\r/)
      .filter((l) => l.trim() !== '')
      .forEach((l) => process.stdout.write(`${tag(svc)} ${l}\n`));
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', emit);
  child.stderr.on('data', emit);
}

function startService(svc) {
  const child = spawn(svc.cmd, svc.args, {
    cwd: path.join(ROOT, svc.cwd),
    env: {
      ...process.env,
      // 管道不是 TTY，vite 默认不着色；但我们只在终端里才要颜色
      FORCE_COLOR: COLOR ? '1' : '0',
      ...(svc.env || {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  children.set(svc.port, child);
  pipeWithPrefix(child, svc);

  child.on('exit', (code, signal) => {
    children.delete(svc.port);
    if (shuttingDown) return;
    const how = signal ? `信号 ${signal}` : `退出码 ${code}`;
    const paint = code === 0 ? C.dim : C.red;
    log(`${tag(svc)} ${paint}进程已结束（${how}）${C.reset}`);
    if (children.size === 0) {
      log('');
      log(`  ${C.red}所有服务都已退出${C.reset}`);
      process.exit(code === 0 ? 0 : 1);
    }
  });

  child.on('error', (err) => {
    children.delete(svc.port);
    log(`${tag(svc)} ${C.red}启动失败：${err.message}${C.reset}`);
  });
}

function openBrowser(url) {
  if (NO_OPEN || DRY) return;
  // 单窗口模式下这里不再多开窗口，只调系统默认浏览器
  spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

async function main() {
  banner();

  // ---- 预检：node 与关键文件 -------------------------------------------------
  const A = assetPaths();
  const expected = [
    // :5180 的子 Vite 以 engine 为 root，依赖从它自己的 node_modules 解析
    ['engine/node_modules/onnxruntime-web/package.json', '在 engine 里执行 npm install'],
    ['frontend/node_modules/vite/bin/vite.js', '在 frontend 里执行 npm install'],
    ['.venv/Scripts/python.exe', '缺少 .venv，先创建 web4D 独立虚拟环境'],
    [path.join(A.dv, 'serve.cjs'), '仓库不完整，缺少 4DV serve.cjs（/dv 托管目录）'],
    [path.join(A.gracia, 'serve.cjs'), '仓库不完整，缺少 Gracia serve.cjs（/gracia 托管目录）'],
  ];
  const missing = [];
  for (const [rel, hint] of expected) {
    if (!fs.existsSync(path.isAbsolute(rel) ? rel : path.join(ROOT, rel))) missing.push(`${rel}  ->  ${hint}`);
  }
  if (missing.length) {
    log(`  ${C.red}${C.bold}缺少依赖${C.reset}`);
    missing.forEach((m) => log(`    ${C.red}×${C.reset} ${m}`));
    log('');
    process.exit(1);
  }
  log(`  ${C.dim}node${C.reset} ${process.version}  ${C.dim}· ${SERVICES.length} 个端口 · 唯一对外 :5180 · 只绑定 127.0.0.1${C.reset}`);
  log(`  ${C.dim}/engine /dv /gracia 均由 :5180 进程内托管；:8001 仅内部 API${C.reset}`);
  if (WEB4D) log(`  ${C.dim}--web4d 已是默认行为，无需再传${C.reset}`);
  log('');

  // ---- 端口占用则复用，不重复起 ---------------------------------------------
  const toStart = [];
  for (const svc of SERVICES) {
    if (await probe(svc.port)) {
      log(`${tag(svc)} ${C.yellow}端口已被占用，复用正在运行的实例${C.reset}  ${C.dim}${svc.name}${C.reset}`);
    } else {
      toStart.push(svc);
    }
  }

  if (DRY) {
    log('');
    log(`  ${C.dim}--dry-run：将启动 ${toStart.length} 个服务${C.reset}`);
    toStart.forEach((s) => log(`    ${s.color}${pad(':' + s.port, 7)}${C.reset}${s.name}  ${C.dim}(${s.cwd})${C.reset}`));
    log('');
    return;
  }

  if (toStart.length) {
    log('');
    log(`  ${C.dim}启动中 …${C.reset}`);
    toStart.forEach(startService);
  }

  // ---- 等端口就绪 -----------------------------------------------------------
  const ROUNDS = 5;
  const GAP = 1500;
  let up = 0;
  for (let round = 1; round <= ROUNDS; round++) {
    await new Promise((r) => setTimeout(r, GAP));
    const states = await Promise.all(SERVICES.map((s) => probe(s.port)));
    up = states.filter(Boolean).length;
    if (up === SERVICES.length) break;
  }

  const states = await Promise.all(SERVICES.map((s) => probe(s.port)));

  log('');
  log(`  ${C.dim}${'─'.repeat(58)}${C.reset}`);
  SERVICES.forEach((svc, i) => {
    const ok = states[i];
    const mark = ok ? `${C.green}●${C.reset}` : `${C.red}●${C.reset}`;
    const when = ok ? `${C.dim}就绪${C.reset}` : `${C.red}未监听${C.reset}`;
    log(`  ${mark} ${svc.color}${pad(':' + svc.port, 7)}${C.reset}${pad(svc.name, 12)} ${when}  ${C.dim}${svc.note}${C.reset}`);
  });
  log(`  ${C.dim}${'─'.repeat(58)}${C.reset}`);
  log('');

  if (states.every(Boolean)) {
    log(`  ${C.dim}打开${C.reset} ${C.bold}${ENTRY_URL}${C.reset}`);
    SERVICES.forEach((s) => log(`    ${C.dim}${s.note.padEnd(22)}${C.reset}${s.url}`));
    log('');
    openBrowser(ENTRY_URL);
  } else {
    const down = SERVICES.filter((_, i) => !states[i]).map((s) => ':' + s.port);
    log(`  ${C.red}${down.join(' / ')} 没有起来，看上面带该端口前缀的最后几行日志。${C.reset}`);
    log('');
  }

  log(`  ${C.dim}Ctrl+C 停止全部服务。日志按端口前缀区分，滚动查看即可。${C.reset}`);
  log('');
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('');
  log(`  ${C.dim}收到 ${signal}，正在停止 ${children.size} 个服务 …${C.reset}`);
  for (const [, child] of children) {
    try {
      child.kill('SIGTERM');
    } catch {
      /* 已退出 */
    }
  }
  // 给子进程 1.5s 收尾（vite 需要释放端口），超时强杀
  setTimeout(() => {
    for (const [, child] of children) {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }
    log(`  ${C.dim}已全部停止${C.reset}`);
    process.exit(0);
  }, 1500);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main().catch((err) => {
  log(`${C.red}启动器异常：${err?.stack || err}${C.reset}`);
  process.exit(1);
});

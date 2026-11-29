#!/usr/bin/env node
/**
 * 嵌入协议 v1 · 纯逻辑验收（不需要浏览器、不需要 GPU）
 * ================================================================
 *
 * 为什么要把协议单独测：这是**宿主系统与播放器之间唯一的契约**。它一旦悄悄变形，
 * 表现不是报错，而是「宿主发出去的命令没人接，UI 永远停在 loading」——
 * 跨 iframe 的失败没有堆栈，只有超时。
 *
 * 判据分三类：
 *   A. 字面量夹具 —— 手写 JSON（不经过 encoder），钉死线上字节形状。
 *      如果哪天有人「顺手给 validate 加个字段」，A7 的键集合比对会立刻变红。
 *   B. 拒绝矩阵 —— 每一条非法输入都必须被拒，且 reason 能指认缺什么。
 *   C. 数值口径与版本 —— 两端必须算出同一个「时刻」。
 *
 * 阴性对照（E 组）：每条都验证「答错就会红」，避免写成恒真的同义反复。
 *
 * 用法：node verify/check_embed_protocol.mjs
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const VIEWER = path.join(ROOT, '4dgs-viewer');

const failures = [];
let total = 0;
function check(name, ok, detail = '') {
  total++;
  console.log(`  [${ok ? '✓' : '✗'}] ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failures.push(name);
  return ok;
}
const section = (t) => console.log(`\n${t}`);

/** 只比较键集合，用于钉死「校验器不许凭空加字段」 */
const keysOf = (o) => Object.keys(o).sort().join(',');

async function main() {
  console.log('='.repeat(78));
  console.log('web4D 嵌入协议 v1 · 纯逻辑验收');
  console.log('='.repeat(78));

  // ---- 0. 编译 ----
  section('[0] 编译 protocol.ts（零依赖，Node 直接跑）');
  const outDir = path.join(VIEWER, '.tmp-embed');
  fs.rmSync(outDir, { recursive: true, force: true });
  const tscJs = path.join(VIEWER, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!fs.existsSync(tscJs)) throw new Error(`找不到 tsc：${tscJs}（先在 4dgs-viewer 里 npm i）`);
  execFileSync(
    process.execPath,
    [
      tscJs, 'src/embed/protocol.ts',
      '--outDir', '.tmp-embed',
      '--target', 'ES2022',
      '--module', 'ESNext',
      '--moduleResolution', 'bundler',
      '--skipLibCheck',
      '--strict',
    ],
    { cwd: VIEWER, stdio: 'pipe' },
  );
  const jsPath = path.join(outDir, 'protocol.js');
  check('tsc 编译通过（说明 protocol.ts 无内部依赖）', fs.existsSync(jsPath), path.relative(ROOT, jsPath));
  const P = await import(pathToFileURL(jsPath).href);

  // ---- A. 字面量夹具 ----
  section('[A] 字面量夹具（手写 JSON，钉死线上形状）');
  const RAW_HELLO = { __web4d: 'host', v: 1, type: 'hello', requestId: 'r1', host: 'demo' };
  const hello = P.validateHostCommand(RAW_HELLO);
  check('A1 合法 hello 通过', hello.ok === true);
  check(
    'A2 hello 输出字段集合 = {__web4d,type,v,requestId,host}',
    hello.ok && keysOf(hello.value) === '__web4d,host,requestId,type,v',
    hello.ok ? keysOf(hello.value) : '',
  );
  const withJunk = P.validateHostCommand({ ...RAW_HELLO, evil: '<script>', nested: { a: 1 } });
  check(
    'A3 未知字段被丢弃（白名单拷贝，不是 ...raw）',
    withJunk.ok && !('evil' in withJunk.value) && !('nested' in withJunk.value),
  );
  const frame = P.validateHostCommand({ __web4d: 'host', v: 1, type: 'frame', t: 0.25, view: 0.5, playing: true });
  check(
    'A4 frame 无 requestId 也通过，且只留 t/view/playing',
    frame.ok && keysOf(frame.value) === '__web4d,playing,t,type,v,view',
  );
  const resize = P.validateHostCommand({ __web4d: 'host', v: 1, type: 'resize', width: 800.4, height: 600 });
  check('A5 resize 无 dpr 也通过', resize.ok, resize.ok ? `w=${resize.value.width}` : resize.reason);
  const shot = P.validateHostCommand({ __web4d: 'host', v: 1, type: 'snapshot', requestId: 'r2', scale: 10 });
  check('A6 snapshot scale 被夹到 1（宿主想要"4 倍高清"时不要给它错觉）', shot.ok && shot.value.scale === 1);

  // A7：旧版宿主（v0.8.x 的 Player.tsx）发的裸帧没有 v 字段。
  // 这条必须有：老宿主若被拒，画面会「卡住且无报错」——最难查的失败模式。
  const legacy = P.validateHostCommand({ __web4d: 'host', type: 'frame', t: 0.5, view: 0.25 });
  check('A7 缺 v 字段的旧版裸帧被接受，并补成 v1', legacy.ok === true && legacy.value.v === 1,
    legacy.ok ? `v=${legacy.value.v}` : legacy.reason);
  const legacyHello = P.validateHostCommand({ __web4d: 'host', type: 'hello' });
  check('A8 但旧版 hello 仍被拒（缺 requestId —— 兼容不等于放任）', legacyHello.ok === false, legacyHello.reason);

  // A9：ping 是 v0 宿主的探活消息，协议 v1 一度漏掉它。
  // 漏掉的后果不是报错退出，而是宿主徽章一直显示「未连接：unknown type: ping」，
  // 画面却完全正常 —— 这种"看着坏了其实没坏"的假故障最费时间。
  const ping = P.validateHostCommand({ __web4d: 'host', type: 'ping' });
  check('A9 旧版裸 ping（无 v、无 requestId）被接受', ping.ok === true && ping.value.type === 'ping',
    ping.ok ? 'type=ping' : ping.reason);
  check('A10 ping 不要求回执（探活不该产生 ack 风暴）', P.ACK_REQUIRED.ping === false);

  // ---- B. 拒绝矩阵 ----
  section('[B] 拒绝矩阵（每条非法输入都必须被拒，且 reason 指认缺什么）');
  const rejects = [
    ['B1 缺 requestId 的 hello', { __web4d: 'host', v: 1, type: 'hello' }, /requestId/],
    ['B2 seek 缺 t', { __web4d: 'host', v: 1, type: 'seek', requestId: 'r' }, /numeric t/],
    ['B3 未知 type', { __web4d: 'host', v: 1, type: 'explode', requestId: 'r' }, /unknown type/],
    ['B4 命名空间冒充 viewer', { __web4d: 'viewer', v: 1, type: 'hello', requestId: 'r' }, /namespace/],
    ['B5 null', null, /object/],
    ['B6 数组', [], /object/],
    ['B7 非法 preset', { __web4d: 'host', v: 1, type: 'setRotation', requestId: 'r', preset: 'x360' }, /preset/],
    ['B8 requestId 超长（>128）', { __web4d: 'host', v: 1, type: 'seek', t: 0, requestId: 'x'.repeat(200) }, /requestId/],
    ['B9 setView 缺 view', { __web4d: 'host', v: 1, type: 'setView', requestId: 'r' }, /numeric view/],
    ['B10 v 非数字', { __web4d: 'host', v: '1', type: 'hello', requestId: 'r' }, /numeric v/],
  ];
  for (const [name, raw, re] of rejects) {
    const r = P.validateHostCommand(raw);
    check(name, r.ok === false && re.test(r.reason), r.ok ? '未拒绝！' : r.reason);
  }

  // ---- C. 回执义务表 ----
  section('[C] 回执义务表（高频命令不许要求 ack，否则 60fps = 60 次 ack 风暴）');
  const types = Object.keys(P.ACK_REQUIRED);
  check('C1 覆盖全部 12 条命令', types.length === 12, `实际 ${types.length}`);
  const noAck = types.filter((t) => P.ACK_REQUIRED[t] === false).sort();
  // ping 由 v0 探活引入，同样免回执：它本身就要靠 ready 事件应答，再加 ack 是两条消息干一件事
  check('C2 恰好 frame / ping / resize 三条免回执', noAck.join(',') === 'frame,ping,resize', noAck.join(','));
  check('C3 isAckRequired 与表一致（seek=true / frame=false）',
    P.isAckRequired('seek') === true && P.isAckRequired('frame') === false);
  // 阴性对照：若把 frame 错标成要回执，C3 必红 —— 这里显式验证「反过来问」也给 false
  check('C4 阴性：isAckRequired("nope") = false（未知命令不能默认要求回执）', P.isAckRequired('nope') === false);

  // ---- D. 版本与数值口径 ----
  section('[D] 版本协商与数值口径');
  check('D1 v1 兼容', P.isVersionCompatible(1) === true);
  check('D2 v2 / v0 不兼容（不做宽容解析）',
    P.isVersionCompatible(2) === false && P.isVersionCompatible(0) === false);
  const tCases = [
    ['D3 normalizeTime(-0.25) = 0.75', P.normalizeTime(-0.25), 0.75],
    ['D4 normalizeTime(1.0) = 0', P.normalizeTime(1), 0],
    ['D5 normalizeTime(NaN) = 0（不抛错）', P.normalizeTime(NaN), 0],
    ['D6 normalizeTime(Infinity) = 0', P.normalizeTime(Infinity), 0],
    ['D7 clampView(-1) = 0', P.clampView(-1), 0],
    ['D8 clampView(2) = 1', P.clampView(2), 1],
    ['D9 clampView(NaN) = 0', P.clampView(NaN), 0],
    ['D10 timeToSeconds(0.5, 11) = 5.5', P.timeToSeconds(0.5, 11), 5.5],
    ['D11 timeToSeconds(0.5, 0) = 0.5（duration 非法时按 1s 兜底，不生成 NaN）', P.timeToSeconds(0.5, 0), 0.5],
  ];
  for (const [name, got, want] of tCases) {
    check(name, Object.is(got, want) || Math.abs(got - want) < 1e-12, `got=${got}`);
  }

  // ---- E. viewer 事件校验 ----
  section('[E] viewer 事件校验');
  const READY = {
    __web4d: 'viewer', v: 1, type: 'ready',
    asset: { main: '/models/a.onnx', duration: 11, name: 'a', backend: 'native4d', motion: '/a.motion.bin' },
    pointCount: 400000,
  };
  const ready = P.validateViewerEvent(READY);
  check('E1 合法 ready 通过', ready.ok === true, ready.ok ? '' : ready.reason);
  const badReady = P.validateViewerEvent({ ...READY, asset: { main: '/a.onnx' } });
  check('E2 ready 缺 duration 被拒（没有时长就没法把 t 换算成秒）', badReady.ok === false, badReady.reason);
  const badCode = P.validateViewerEvent({ __web4d: 'viewer', v: 1, type: 'error', code: 'E_WHATEVER', message: 'x' });
  check('E3 未知错误码被拒（新码必须先进 ERROR_CODES，否则宿主无法决策）', badCode.ok === false, badCode.reason);
  const badCaps = P.validateViewerEvent({
    __web4d: 'viewer', v: 1, type: 'capabilities', requestId: 'r', capabilities: { viewer: 'x' },
  });
  check('E4 capabilities 缺 protocolVersion 被拒', badCaps.ok === false, badCaps.reason);
  const prog = P.validateViewerEvent({ __web4d: 'viewer', v: 1, type: 'progress', phase: 'weird', ratio: 1.5 });
  check('E5 progress ratio 夹到 1、未知 phase 归 init', prog.ok && prog.value.ratio === 1 && prog.value.phase === 'init');
  const caps = P.validateViewerEvent({
    __web4d: 'viewer', v: 1, type: 'capabilities', requestId: 'r',
    capabilities: {
      protocolVersion: 1, viewer: 'x', webgpu: true, native4d: true, cameraControl: true,
      snapshot: true, formats: ['4dgs', 'totally-fake'], rotation: true, originPolicy: 'whatever',
    },
  });
  check(
    'E6 capabilities 过滤未知格式 + originPolicy fail-closed 成 locked',
    caps.ok && caps.value.capabilities.formats.join(',') === '4dgs' && caps.value.capabilities.originPolicy === 'locked',
    caps.ok ? JSON.stringify(caps.value.capabilities.formats) : caps.reason,
  );
  // 品牌指纹：两个方向各一条，否则「宿主看到的品牌」可能只是 SDK 写死的常量
  check('E6a capabilities 缺 brand 时给空串，不偷偷填默认品牌',
    caps.ok && caps.value.capabilities.brand === '');
  const capsBrand = P.validateViewerEvent({
    __web4d: 'viewer', v: 1, type: 'capabilities', requestId: 'r',
    capabilities: {
      protocolVersion: 1, viewer: 'x', webgpu: true, native4d: true, cameraControl: true,
      snapshot: true, formats: ['4dgs'], rotation: true, originPolicy: 'locked',
      brand: '0123456789abcdef0123456789abcdef',
    },
  });
  check('E6b capabilities 的 brand 原样透传（证明不是读常量冒充）',
    capsBrand.ok && capsBrand.value.capabilities.brand === '0123456789abcdef0123456789abcdef',
    capsBrand.ok ? capsBrand.value.capabilities.brand : capsBrand.reason);
  const disposed = P.validateViewerEvent({ __web4d: 'viewer', v: 1, type: 'disposed' });
  check('E7 disposed 通过（无 payload）', disposed.ok === true);

  // ---- F. URL 构造 ----
  section('[F] viewer URL 构造（宿主不该自己拼 query）');
  const url = P.buildViewerUrl('/embed-mock.html?mode=noack', {
    asset: '/api/a.4dgs', motion: '/api/a.motion.bin', duration: 11,
    fix: 'auto', hostOrigin: 'http://127.0.0.1:5180/engine',
  });
  const u = new URL(url);
  check('F1 embed=1', u.searchParams.get('embed') === '1');
  check('F2 asset / motion / duration 全带上',
    u.searchParams.get('asset') === '/api/a.4dgs'
    && u.searchParams.get('motion') === '/api/a.motion.bin'
    && u.searchParams.get('duration') === '11');
  check('F3 hostOrigin 进了 query（播放器靠它做 origin 白名单）',
    u.searchParams.get('hostOrigin') === 'http://127.0.0.1:5180/engine');
  check('F4 **base 原有 query 被保留**（否则 ?mode=noack 这类测试参数会被冲掉）',
    u.searchParams.get('mode') === 'noack', url);

  // ---- G. 阴性对照 ----
  section('[G] 阴性对照（证明上面的判据不是恒真）');
  // G1：把合法 hello 的 type 改坏，必须变红
  const g1 = P.validateHostCommand({ ...RAW_HELLO, type: 'hell0' });
  check('G1 改坏 type 立刻被拒（A1 不是恒真）', g1.ok === false);
  // G2：把 frame 加上 requestId 也不该因此变成"必须回执"
  const g2 = P.validateHostCommand({ __web4d: 'host', v: 1, type: 'frame', t: 0, requestId: 'x' });
  check('G2 frame 带了 requestId 仍然不算需要回执', g2.ok === true && P.isAckRequired('frame') === false);
  // G3：ready 的 pointCount 故意写成负数
  const g3 = P.validateViewerEvent({ ...READY, pointCount: -1 });
  check('G3 负点数被拒', g3.ok === false);
  // G4：duration=0 的资产不可接受（除法会炸）
  const g4 = P.validateViewerEvent({ ...READY, asset: { ...READY.asset, duration: 0 } });
  check('G4 duration=0 被拒', g4.ok === false);
  // G5：A2 的键集合比对必须真的会因为多一个字段而变红
  const keysWithJunk = '__web4d,evil,host,requestId,type,v';
  check('G5 键集合比对对多余字段敏感', keysWithJunk !== keysOf(hello.value));
  // G6 版本同源（v0.9.27）：capabilities.viewer 必须现读 package.json——
  // manifest engineVersion 已是真源现读（single-entry.ts），viewer 手写第二份会让两侧不一致。
  const bootSrc = fs.readFileSync(path.join(VIEWER, 'src', 'web4d-boot.ts'), 'utf8');
  const pkgVer = JSON.parse(fs.readFileSync(path.join(VIEWER, 'package.json'), 'utf8')).version;
  // 容忍类型注解与等号前空格：`const VIEWER_BUILD: string = '0.9.99'`、`VIEWER_BUILD = '0.9.7'` 都算手写
  // （两条手写路径分别被阴性对照实锤过：v1 正则漏类型注解、v2 漏裸空格）
  const HW_RE = /VIEWER_BUILD(?::\s*[^=]+)?\s*=\s*['"`][\d.]+['"`]/;
  const handwritten = HW_RE.test(bootSrc);
  check('G6 capabilities.viewer 现读 package.json（手写第二份版本必红）',
    !handwritten && /import\s+pkg\s+from\s+'\.\.\/package\.json'/.test(bootSrc) && pkgVer.split('.').length === 3,
    `pkg=${pkgVer} handwritten=${handwritten}`);
  // G7 阴性：G6 的手写检测正则必须对注入样例命中（否则 G6 是恒真判据）
  {
    check('G7 手写检测正则对注入样例必红（G6 非恒真）',
      HW_RE.test("const VIEWER_BUILD = '0.9.7';")
      && HW_RE.test('const VIEWER_BUILD: string = \'0.9.99\'; // NC')
      && !HW_RE.test('const VIEWER_BUILD: string = pkg.version;'));
  }
  // ---- 汇总 ----
  console.log('\n' + '='.repeat(78));
  if (failures.length) {
    console.log(`结果：${total - failures.length}/${total} 通过，${failures.length} 项失败`);
    failures.forEach((f) => console.log(`  ✗ ${f}`));
    process.exitCode = 1;
  } else {
    console.log(`结果：${total}/${total} 全部通过`);
  }
}

main().catch((e) => {
  console.error('\n验收脚本异常：', e);
  process.exitCode = 1;
});

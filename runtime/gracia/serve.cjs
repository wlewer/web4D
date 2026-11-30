/** Gracia 本地 SDK 镜像服务：静态文件 + demo 清单接口 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3003);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.mint': 'application/octet-stream', '.sog': 'application/octet-stream',
  '.wasm': 'application/wasm', '.wav': 'audio/wav', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.hdr': 'application/octet-stream',
};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
  let p = decodeURIComponent(u.pathname);
  if (p === '/api/market/api/v1/demo') p = '/demos.json';
  if (p === '/api/sources') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end('{"sources":[]}');
  }
  if (p === '/api/mint-assets') {
    let body = '{"items":[]}';
    try {
      const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'mint-assets.json'), 'utf8'));
      body = JSON.stringify({ items: list.map(a => ({
        ...a, downloaded: fs.existsSync(path.join(ROOT, a.file)),
      })) });
    } catch { /* 清单缺失给空数组 */ }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    return res.end(body);
  }
  if (p === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }

  // 复刻 Gracia 流式协议：header + chunks 全部指向本地文件
  const m = p.match(/^\/api\/v1\/streaming\/content\/([^/]+)(\/header|\/chunks)?$/);
  if (m) {
    const id = m[1], kind = m[2];
    const dir = path.join(ROOT, 'stream', id);
    if (kind === '/header') p = `/stream/${id}/header.json`;
    else if (kind === '/chunks') {
      // 只返回本地真实存在的分片，避免播放器末尾预读越界产生 404
      const indexes = (u.searchParams.get('indexes') || '0').split(',')
        .map(s => s.trim())
        .filter(i => fs.existsSync(path.join(dir, 'chunks', `${i}.bin`)));
      const origin = `http://127.0.0.1:${PORT}`;
      const body = JSON.stringify(indexes.map(i => `${origin}/stream/${id}/chunks/${i}.bin`));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      return res.end(body);
    } else p = `/stream/${id}/metadata.json`;
  }

  if (p === '/') p = '/index.html';
  const f = path.join(ROOT, p.replace(/^\/+/, ''));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    console.log('[404]', p);
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('404 ' + p);
  }
  const buf = fs.readFileSync(f);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream',
    'Content-Length': buf.length,
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : buf);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Gracia local SDK: http://127.0.0.1:${PORT}/`);
});

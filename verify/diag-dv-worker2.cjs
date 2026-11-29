const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const reqs = [], errs = [], workers = [];
  page.on('request', (r) => { const u = r.url(); if (!/__vite|\.js|\.css|\.woff|\.png|favicon/.test(u)) reqs.push(u.replace('http://127.0.0.1:5180','').slice(0,110)); });
  page.on('requestfailed', (r) => errs.push('REQFAIL ' + (r.failure()||{}).errorText + ' ' + r.url().slice(0,90)));
  page.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0,180)));
  page.on('console', (m) => { if (m.type()==='error') errs.push('CONS ' + m.text().slice(0,180)); });
  ctx.on('page', (p) => {});
  browser.on('context', (c) => c.on('page', (p) => p.on('worker', (w) => { workers.push(w.url().slice(0,60)); w.on('close', () => workers.push('CLOSED ' + w.url().slice(0,40))); })));
  ctx.on('page', (p) => p.on('worker', (w) => { workers.push(w.url().slice(0,60)); w.on('close', () => workers.push('CLOSED ' + w.url().slice(0,40))); }));
  await page.goto('http://127.0.0.1:5180/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(22000);
  console.log(JSON.stringify({ reqs: reqs.slice(0,20), errs: errs.slice(0,10), workers }, null, 2));
  await browser.close();
})();

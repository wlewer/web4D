// 给原厂所有 JS 注入 fetch/错误日志，定位 5180 卡在 loadTimelineIndexes 之后的真实原因。
const { chromium } = require('playwright');
const SNIP = `(function(){try{
var L=globalThis.__netLog=globalThis.__netLog||[];
if(!globalThis.__fw){globalThis.__fw=1;var of=globalThis.fetch;globalThis.fetch=function(u,o){
 var s=String((u&&u.url)||u);
 return of.apply(this,arguments).then(function(r){L.push('OK '+r.status+' '+s.slice(0,110));return r;},
 function(e){L.push('ERR '+s.slice(0,110)+' '+e);throw e;});};}
if(globalThis.addEventListener){addEventListener('unhandledrejection',function(e){L.push('REJ '+String(e.reason).slice(0,160));});
addEventListener('error',function(e){L.push('ERR '+String(e.message).slice(0,160));});}
}catch(e){}})();\n`;

(async () => {
  const browser = await chromium.launch({ headless: false, channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.route(/\/viewer\/js\/.*\.js(\?|$)/, async (route) => {
    const res = await route.fetch();
    let body;
    try { body = SNIP + (await res.text()); } catch (e) { body = await res.body(); }
    await route.fulfill({ response: res, body });
  });
  await page.goto('http://127.0.0.1:5180/viewer/wedding?nowheel&lang=en&showdemo=4dv&autostart=1', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(22000);
  const collect = () => (globalThis.__netLog || []);
  let log = await page.evaluate(collect);
  for (const w of page.workers()) { try { const l = await w.evaluate(collect); if (l.length) log = log.concat(['--- worker ---'], l); } catch (e) {} }
  console.log(JSON.stringify(log.slice(-40), null, 2));
  await browser.close();
})();

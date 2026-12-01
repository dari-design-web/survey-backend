// 產生「現場人員核銷手冊」用的實際畫面截圖（模擬後端，範例資料）
// 執行：node test/manual-shots.js <輸出資料夾>
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { createEnv } = require('./gas-mock');

const OUT = process.argv[2] || path.join(__dirname, 'shots/manual');
fs.mkdirSync(OUT, { recursive: true });
const WEB = path.join(__dirname, '../web');
const EXEC = 'https://script.google.com/macros/s/TEST/exec';

const env = createEnv();
const pw = env.setup().match(/密碼：(\S+)/)[1];
const ids = env.seedDemo();
const api = (method, p, body, token) => env.dispatch({ method, path: p, body, token });
const DEMO_PW = process.env.MANUAL_PW || 'demo-pass-123'; // 截圖用範例密碼（密碼欄只顯示圓點）
const T = api('POST', '/api/auth/login', { email: 'dari25420001@gmail.com', password: pw }).body.token;

// 範例資料：贈品改名＋圖片、現場人員帳號、三張券（可兌換／已使用／已逾期）
api('PUT', '/api/admin/gifts/' + ids.gift_id, { name: '範例贈品（帆布袋）', is_active: true, low_stock_alert: 5 }, T);
const img = fs.readFileSync(path.join(OUT, '..', 'gift-sample.jpg')).toString('base64');
api('POST', '/api/admin/gifts/' + ids.gift_id + '/image', { data_url: 'data:image/jpeg;base64,' + img }, T);
api('POST', '/api/admin/admin-users', { name: '文創商店', username: 'staff', password: DEMO_PW, role: 'staff' }, T);
const qs = api('GET', '/api/public/surveys/' + ids.survey_id).body.questions;
function answers() {
  return qs.filter(q => q.question_type !== 'section').map(q => {
    const o = Array.isArray(q.options) ? q.options : (q.options ? JSON.parse(q.options) : []);
    const v = q.question_type === 'rating' ? '5' : q.question_type === 'nps' ? '9' : q.question_type === 'single' ? o[0]
      : q.question_type === 'multiple' ? [o[0]] : '很好';
    return { questionId: q.id, value: v };
  });
}
function issue(dev) {
  const r = api('POST', '/api/public/survey', { surveyId: ids.survey_id, answers: answers(), deviceId: dev, clientSubmitId: 'm-' + dev });
  return r.body.coupon.coupon_code;
}
const cOk = issue('dev-ok'), cUsed = issue('dev-used'), cExp = issue('dev-exp');
api('POST', '/api/redeem', { code: cUsed }, T);
env.Store.reset();
const ce = env.Store.findOne('coupons', x => x.coupon_code === cExp);
env.Store.update('coupons', ce.id, { expires_at: '2026-01-01T00:00:00Z' });
env.SpreadsheetApp.flush && env.SpreadsheetApp.flush();

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(WEB, p);
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  let body = fs.readFileSync(f);
  if (p.endsWith('config.js')) body = Buffer.from(body.toString().replace(/window.API_BASE = "[^"]*"/, 'window.API_BASE = "' + EXEC + '"'));
  const type = p.endsWith('.html') ? 'text/html' : p.endsWith('.js') ? 'application/javascript' : p.endsWith('.css') ? 'text/css' : 'text/plain';
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
  res.end(body);
});

// 標註：紅色編號圓圈＋外框（selector → 編號）
async function mark(page, items) {
  await page.evaluate(items => {
    document.querySelectorAll('.mk').forEach(x => x.remove());
    items.forEach(([sel, n, side]) => {
      const el = typeof sel === 'string' ? document.querySelector(sel) : null;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const box = document.createElement('div');
      box.className = 'mk';
      Object.assign(box.style, { position: 'absolute', left: (r.left + scrollX - 5) + 'px', top: (r.top + scrollY - 5) + 'px',
        width: (r.width + 10) + 'px', height: (r.height + 10) + 'px', border: '3px solid #D93025', borderRadius: '14px', zIndex: 9998, pointerEvents: 'none' });
      const b = document.createElement('div');
      b.className = 'mk'; b.textContent = n;
      const left = side === 'left' ? r.left + scrollX - 20 : r.right + scrollX - 14;
      Object.assign(b.style, { position: 'absolute', left: left + 'px', top: (r.top + scrollY - 18) + 'px', width: '34px', height: '34px',
        borderRadius: '50%', background: '#D93025', color: '#fff', font: '700 20px/34px "Noto Sans CJK TC",sans-serif', textAlign: 'center',
        boxShadow: '0 2px 6px rgba(0,0,0,.3)', zIndex: 9999 });
      document.body.append(box, b);
    });
  }, items);
}

(async () => {
  await new Promise(r => server.listen(8766, r));
  const base = 'http://localhost:8766';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const NM = path.join(__dirname, 'node_modules');
  await ctx.route(/cdn\.tailwindcss\.com/, r => r.fulfill({ status: 200, contentType: 'application/javascript',
    body: 'window.tailwind={};document.head.insertAdjacentHTML("beforeend","<style>.hidden{display:none!important}</style>")' }));
  await ctx.route(/fonts\.googleapis/, r => r.fulfill({ status: 200, contentType: 'text/css', body:
    "@font-face{font-family:'Noto Sans TC';src:local('Noto Sans CJK TC')}@font-face{font-family:'Noto Serif TC';src:local('Noto Serif CJK TC')}" }));
  await ctx.route(/fonts\.gstatic|chart\.googleapis|accounts\.google\.com/, r => r.fulfill({ status: 200, body: '' }));
  await ctx.route(/cdnjs\.cloudflare\.com\/.*qrcode/, r => r.fulfill({ status: 200, contentType: 'application/javascript',
    body: fs.readFileSync(path.join(NM, 'qrcode-generator/qrcode.js'), 'utf8') }));
  await ctx.route(/cdn\.jsdelivr\.net/, r => r.request().url().endsWith('jsQR.js')
    ? r.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(path.join(NM, 'jsqr/dist/jsQR.js')) })
    : r.fulfill({ status: 404, body: '' }));
  await ctx.route(EXEC + '**', async route => {
    const req = route.request();
    if (req.method() === 'POST') {
      const out = env.doPost({ postData: { contents: req.postData() } });
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: out.text });
    }
    const u = new URL(req.url());
    const out = env.doGet({ parameter: Object.fromEntries(u.searchParams) });
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: out.text });
  });
  const page = await ctx.newPage();
  const shot = async (name) => { await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, name + '.png') }); console.log('saved', name); };

  // 0. 客人手機上的兌換券
  await page.goto(base + '/coupon.html?code=' + encodeURIComponent(cOk));
  await page.waitForSelector('#qrBox svg', { timeout: 8000 });
  await page.evaluate(() => document.getElementById('qrBox').scrollIntoView({ block: 'center' }));
  await mark(page, [['#qrBox', '', 'right']]);
  await page.evaluate(() => document.querySelectorAll('.mk').forEach((x, i) => { if (i === 1) x.remove(); }));
  await shot('0-customer-coupon');

  // 1. 登入
  await page.goto(base + '/admin/login.html');
  await page.fill('#e', 'staff'); await page.fill('#p', DEMO_PW);
  await page.evaluate(() => document.querySelector('#e').scrollIntoView({ block: 'center' }));
  await mark(page, [['#e', '1', 'right'], ['#p', '2', 'right'], ['#btn', '3', 'right']]);
  await shot('1-login');
  await page.evaluate(() => document.querySelectorAll('.mk').forEach(x => x.remove()));
  await page.click('#btn');
  await page.waitForURL(/redeem\.html/, { timeout: 8000 });

  // 2. 核銷頁
  await page.waitForSelector('#scanBtn');
  await page.evaluate(() => scrollTo(0, 0));
  await mark(page, [['#scanBtn', '1', 'right'], ['#code', '2', 'left'], ['#lookupBtn', '3', 'right']]);
  await shot('2-redeem-page');
  await page.evaluate(() => document.querySelectorAll('.mk').forEach(x => x.remove()));

  // 3. 可兌換
  await page.fill('#code', cOk); await page.click('#lookupBtn');
  await page.waitForSelector('#confirmBtn', { timeout: 8000 });
  await page.waitForTimeout(500);
  await page.evaluate(() => document.querySelector('#result').scrollIntoView({ block: 'start' }));
  await mark(page, [['#result .state-block, #result h2, #result .result-state', '1', 'right'], ['#result img', '2', 'right'], ['#confirmBtn', '3', 'right']]);
  await shot('3-can-redeem');
  await page.evaluate(() => document.querySelectorAll('.mk').forEach(x => x.remove()));

  // 4. 核銷成功
  await page.click('#confirmBtn');
  await page.waitForSelector('text=核銷成功', { timeout: 8000 });
  await page.evaluate(() => document.querySelector('#result').scrollIntoView({ block: 'start' }));
  await shot('4-success');

  // 5. 已使用 / 已逾期 / 查無此券
  for (const [c, name] of [[cUsed, '5-used'], [cExp, '6-expired'], ['NA-20260101-9999-ZZZZ', '7-notfound']]) {
    await page.evaluate(() => { document.getElementById('result').innerHTML = ''; });
    await page.fill('#code', c); await page.click('#lookupBtn');
    await page.waitForFunction(() => document.getElementById('result').innerText.trim().length > 0, null, { timeout: 8000 });
    await page.waitForTimeout(400);
    await page.evaluate(() => document.querySelector('#result').scrollIntoView({ block: 'start' }));
    await shot(name);
  }
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });

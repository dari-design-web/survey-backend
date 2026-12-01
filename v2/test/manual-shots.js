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
const T = api('POST', '/api/auth/login', { email: 'dari25420001@gmail.com', password: pw }).body.token;

// 範例資料：贈品改名＋圖片、現場人員帳號、三張券（可兌換／已使用／已逾期）
api('PUT', '/api/admin/gifts/' + ids.gift_id, { name: '範例贈品（帆布袋）', is_active: true, low_stock_alert: 5 }, T);
const img = fs.readFileSync(path.join(OUT, '..', 'gift-sample.jpg')).toString('base64');
api('POST', '/api/admin/gifts/' + ids.gift_id + '/image', { data_url: 'data:image/jpeg;base64,' + img }, T);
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
// 範例券：dev-ok 可兌換；dev-used 已兌換；dev-exp 已逾期；dev-other 屬於別的帳號
const cOk = issue('dev-ok'), cUsed = issue('dev-used'), cExp = issue('dev-exp'), cOther = issue('dev-other');
api('POST', '/api/public/coupons/' + cUsed + '/redeem', { deviceId: 'dev-used' });
env.Store.reset();
const ce = env.Store.findOne('coupons', x => x.coupon_code === cExp);
env.Store.update('coupons', ce.id, { expires_at: new Date(Date.now() - 3600000).toISOString() });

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

  const asDevice = async dev => { await page.goto(base + '/index.html'); await page.evaluate(d => { localStorage.clear(); localStorage.setItem('survey_device_id', d); }, dev); };
  const clear = () => page.evaluate(() => document.querySelectorAll('.mk').forEach(x => x.remove()));

  // 0. 我的兌換券
  await asDevice('dev-ok');
  await page.goto(base + '/my-coupons.html');
  await page.waitForSelector('.coupon-card a.btn', { timeout: 8000 });
  await page.evaluate(() => document.querySelector('.coupon-card').scrollIntoView({ block: 'start' }));
  await mark(page, [['.coupon-card a.btn', '1', 'right']]);
  await shot('0-my-coupons'); await clear();

  // 1. 兌換券
  await page.goto(base + '/coupon.html?code=' + encodeURIComponent(cOk));
  await page.waitForSelector('[data-redeem]', { timeout: 8000 });
  await page.waitForTimeout(500);
  await page.evaluate(() => document.querySelector('.ticket-head .badge').scrollIntoView({ block: 'start' }));
  await page.evaluate(() => scrollBy(0, -16));
  await mark(page, [['.ticket-head .badge', '1', 'right'], ['.ticket-gift', '2', 'right'], ['[data-redeem]', '3', 'right']]);
  await shot('1-coupon'); await clear();

  // 2. 確認視窗
  await page.click('[data-redeem]');
  await page.waitForSelector('.redeem-modal .rm-ok');
  await mark(page, [['.redeem-modal .rm-cancel', '✕', 'right'], ['.redeem-modal .rm-ok', '✓', 'right']]);
  await page.evaluate(() => { const m = document.querySelectorAll('.mk'); m[0].style.borderColor = '#9aa'; m[1].style.background = '#7d8b86'; });
  await shot('2-confirm'); await clear();

  // 3. 兌換成功
  await page.click('.redeem-modal .rm-ok');
  await page.waitForSelector('.rm-success', { timeout: 8000 });
  await page.waitForTimeout(300);
  await shot('3-success');
  await page.click('.rm-success .rm-cancel');

  // 4. 已兌換 / 已逾期 / 非本人帳號
  for (const [dev, c, name, sel] of [['dev-used', cUsed, '4-used', '.redeem-done'], ['dev-exp', cExp, '5-expired', '.redeem-done'], ['dev-ok', cOther, '6-not-owner', '.redeem-box']]) {
    await asDevice(dev);
    await page.goto(base + '/coupon.html?code=' + encodeURIComponent(c));
    await page.waitForSelector(sel, { timeout: 8000 });
    await page.waitForTimeout(400);
    await page.evaluate(() => document.querySelector('.ticket-head .badge').scrollIntoView({ block: 'start' }));
    await page.evaluate(() => scrollBy(0, -16));
    await shot(name);
  }
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });

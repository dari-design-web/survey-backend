// 端對端：真實頁面（Chromium）＋ 模擬後端（Code.gs 於 Node 執行）
// 執行：node test/e2e.js
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { createEnv } = require('./gas-mock');

const WEB = path.join(__dirname, '../web');
const EXEC = 'https://script.google.com/macros/s/TEST/exec';

const env = createEnv();
const pw = env.setup().match(/密碼：(\S+)/)[1];
const ids = env.seedDemo();

// 本機靜態伺服器（config.js 動態替換 API_BASE）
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

const results = [];
function check(name, cond, extra) { results.push([name, !!cond]); console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond ? '' : ' ' + (extra || ''))); }

(async () => {
  await new Promise(r => server.listen(8765, r));
  const base = 'http://localhost:8765';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  // 外部 CDN 在測試環境無法連線：函式庫改由本機 node_modules 提供，Tailwind 以最小樣式代替
  const NM = path.join(__dirname, 'node_modules');
  const libs = { 'chart.umd.min.js': 'chart.js/dist/chart.umd.js', 'jsQR.js': 'jsqr/dist/jsQR.js', 'Sortable.min.js': 'sortablejs/Sortable.min.js' };
  await ctx.route(/cdn\.tailwindcss\.com/, r => r.fulfill({ status: 200, contentType: 'application/javascript',
    body: 'window.tailwind={};document.head.insertAdjacentHTML("beforeend","<style>.hidden{display:none!important}</style>")' }));
  await ctx.route(/fonts\.googleapis|fonts\.gstatic|api\.qrserver|chart\.googleapis/, r => r.fulfill({ status: 200, body: '' }));
  await ctx.route(/cdnjs\.cloudflare\.com\/.*qrcode/, r => r.fulfill({ status: 200, contentType: 'application/javascript',
    body: require('fs').readFileSync(require('path').join(__dirname, 'node_modules/qrcode-generator/qrcode.js'), 'utf8') }));
  await ctx.route(/accounts\.google\.com/, r => r.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
  await ctx.route(/cdn\.jsdelivr\.net/, r => {
    const f = Object.keys(libs).find(k => r.request().url().endsWith(k));
    return f ? r.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(path.join(NM, libs[f])) }) : r.fulfill({ status: 404, body: '' });
  });
  await ctx.route(EXEC + '**', async route => {
    const req = route.request();
    if (req.method() === 'POST') {
      const out = env.doPost({ postData: { contents: req.postData() } });
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: out.text });
    }
    const u = new URL(req.url());
    const out = env.doGet({ parameter: Object.fromEntries(u.searchParams) });
    return route.fulfill({ status: 200, contentType: out.file ? 'text/csv' : 'application/json', headers: { 'access-control-allow-origin': '*' }, body: out.text });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));

  // 1. 首頁 → 問卷
  await page.goto(base + '/index.html');
  await page.waitForSelector('text=民眾滿意度調查問卷', { timeout: 8000 });
  check('首頁列出問卷', true);

  await page.goto(base + '/survey.html?id=' + ids.survey_id);
  await page.waitForSelector('.score-grid', { timeout: 8000 });
  { const tx = await page.innerText('main');
    check('評分題說明只顯示兩端（1 分 非常不滿意／5 分 非常滿意）', tx.includes('1 分 非常不滿意') && tx.includes('5 分 非常滿意') && !tx.includes('3 分 普通')); }
  await page.waitForSelector('form#f input', { timeout: 8000 });
  // 每個題組選第一個選項（radio）；評分選 5；文字題填字
  await page.evaluate(() => {
    const groups = {};
    document.querySelectorAll('form#f input[type=radio]').forEach(el => { (groups[el.name] = groups[el.name] || []).push(el); });
    Object.values(groups).forEach(list => {
      const pick = list.find(x => x.value === '5') || list.find(x => x.value === '9') || list[0];
      pick.checked = true; pick.dispatchEvent(new Event('change', { bubbles: true }));
    });
    document.querySelectorAll('form#f textarea').forEach(t => { t.value = '服務很好'; t.dispatchEvent(new Event('input', { bubbles: true })); });
  });
  await page.screenshot({ path: path.join(__dirname, 'shots/1-survey.png'), fullPage: false });
  await page.click('#submitBtn');
  await page.waitForURL(/success\.html/, { timeout: 8000 });
  await page.waitForSelector('text=/NA-\\d{8}-0001/', { timeout: 8000 });
  const code = (await page.textContent('body')).match(/NA-\d{8}-\d{4}-[0-9A-F]{4}/)[0];
  check('填答送出 → 完成頁顯示兌換券 ' + code, !!code);
  check('兌換券顯示贈品名稱', (await page.innerText('body')).includes('測試贈品'));
  check('兌換券顯示「點我兌換」按鈕、不再有 QR Code', await page.$('[data-redeem]') !== null && await page.$('#qrBox') === null);
  await page.screenshot({ path: path.join(__dirname, 'shots/2-success.png'), fullPage: true });

  // 2. 我的兌換券
  await page.goto(base + '/my-coupons.html');
  await page.waitForSelector('text=' + code, { timeout: 8000 });
  check('我的兌換券列出該券', true);

  // 3. 再填一次 → 提示已有券
  await page.goto(base + '/survey.html?id=' + ids.survey_id);
  await page.waitForSelector('text=您已有一張未使用的兌換券', { timeout: 8000 });
  check('同裝置再開問卷 → 提示已有未使用券', true);

  // 4. 後台登入
  await page.goto(base + '/admin/login.html');
  await page.fill('#e', 'dari25420001@gmail.com');
  await page.fill('input[type=password]', pw);
  await page.click('#btn');
  await page.waitForURL(/dashboard|redeem/, { timeout: 8000 });
  check('後台登入成功', true);
  await page.waitForTimeout(800);
  check('儀表板顯示填答數', (await page.textContent('body')).includes('1'));
  // G17-C1：1440 → 展開更多統計 → 375 → 1440，不可水平溢出
  {
    const sw = () => page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.waitForTimeout(400);
    await page.evaluate(() => { const d = document.getElementById('moreStats'); d.open = true; });
    await page.waitForTimeout(400);
    const wide = await page.evaluate(() => { const c = document.getElementById('monthlyChart'); return [c.getBoundingClientRect().width, c.closest('div.bg-white').getBoundingClientRect().width - 34]; });
    await page.setViewportSize({ width: 375, height: 900 }); await page.waitForTimeout(600);
    const [a1, b1] = await sw();
    const hs = await page.evaluate(() => ['npsChart','dailyChart','monthlyChart'].map(id => Math.round(document.getElementById(id).getBoundingClientRect().height)));
    check('手機寬度圖表高度足夠（NPS／每日／每月：' + hs.join('／') + 'px）', hs.every(h => h >= 150));
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.waitForTimeout(600);
    const [a2, b2] = await sw();
    const back = await page.evaluate(() => ['dailyChart','monthlyChart'].map(id => { const c = document.getElementById(id); return Math.round(c.getBoundingClientRect().width) + '/' + Math.round(c.parentElement.getBoundingClientRect().width); }));
    check('縮回桌機後圖表貼齊容器：' + back.join('、'), back.every(x => { const [w, p] = x.split('/').map(Number); return w >= p - 4; }));
    check(`儀表板縮放不溢出（375：${a1}/${b1}，1440：${a2}/${b2}；展開後月圖 ${Math.round(wide[0])}/${Math.round(wide[1])}）`, a1 <= b1 && a2 <= b2 && wide[0] >= wide[1] - 60);
    await page.setViewportSize({ width: 390, height: 844 });
  }

  // 5. 贈品庫存頁
  await page.goto(base + '/admin/gifts.html');
  await page.waitForSelector('text=測試贈品', { timeout: 8000 });
  let t = await page.textContent('#list');
  check('贈品頁：實際 20／預留 1／可發 19', /實際庫存\s*20/.test(t) && /已預留\s*1/.test(t) && /可發\s*19/.test(t), t.replace(/\s+/g, ' ').slice(0, 200));
  await page.click('text=＋ 入庫');
  await page.fill('#m_qty', '5');
  await page.click('#m_ok');
  await page.waitForFunction(() => /實際庫存\s*25/.test(document.querySelector('#list').textContent), null, { timeout: 8000 });
  check('入庫 5 → 實際 25', true);
  await page.click('text=－ 耗損');
  await page.fill('#m_qty', '1');
  await page.click('#m_ok');
  await page.waitForSelector('#m_err:has-text("原因")', { timeout: 5000 });
  check('耗損未填原因 → 顯示錯誤', true);
  await page.click('text=取消 >> nth=-1');
  await page.setInputFiles('#list input[type=file]', path.join(__dirname, 'fixture-gift.png'));
  await page.waitForSelector('#list img[data-gift-img]', { timeout: 15000 });
  const giftStored = await page.evaluate(async () => { const r = await API.get('/api/public/gift-image/1'); return r.data_url.length; });
  check('贈品圖片上傳（自動縮成正方形且 ≤120,000 字元）：' + giftStored, giftStored > 1000 && giftStored <= 120000);
  await page.screenshot({ path: path.join(__dirname, 'shots/3-gifts.png'), fullPage: true });

  // 6. 客人手機「點我兌換」
  await page.goto(base + '/coupon.html?code=' + encodeURIComponent(code));
  await page.waitForSelector('[data-redeem]', { timeout: 8000 });
  await page.click('[data-redeem]');
  await page.waitForSelector('.redeem-modal', { timeout: 5000 });
  check('確認視窗：確定要兌換嗎？', (await page.innerText('.redeem-modal')).includes('確定要兌換嗎'));
  await page.screenshot({ path: path.join(__dirname, 'shots/4a-confirm.png') });
  await page.click('.rm-cancel');
  env.Store.reset();
  check('按「下次再說」不會兌換', (await page.$('.redeem-modal')) === null && env.Store.findOne('coupons', c => c.coupon_code === code).status === 'issued');
  await page.click('[data-redeem]');
  await page.click('.rm-ok');
  await page.waitForSelector('text=兌換成功', { timeout: 8000 });
  check('點我兌換 → 兌換成功並顯示贈品', (await page.innerText('.rm-success')).includes('測試贈品'));
  await page.screenshot({ path: path.join(__dirname, 'shots/4-redeem.png') });
  await page.click('.rm-success .rm-cancel');
  check('兌換後券面顯示已兌換、按鈕消失', (await page.innerText('main')).includes('已兌換') && await page.$('[data-redeem]') === null);
  env.Store.reset();
  const s = env.giftStock(ids.gift_id);
  check('核銷後庫存：實際 24／預留 0', s.on_hand === 24 && s.reserved === 0, JSON.stringify(s));

  // 7. 問卷編輯頁：贈品下拉
  await page.goto(base + '/admin/survey-edit.html?id=' + ids.survey_id);
  await page.waitForFunction(() => document.querySelector('#f_gift') && document.querySelector('#f_gift').value !== '', null, { timeout: 8000 });
  check('問卷編輯頁顯示所選贈品', (await page.$eval('#f_gift', el => el.selectedOptions[0].textContent)).includes('測試贈品'));

  // 8. 其他後台頁可載入
  for (const p of ['surveys', 'responses', 'comments', 'coupons', 'export', 'users']) {
    await page.goto(base + '/admin/' + p + '.html');
    await page.waitForTimeout(700);
    const body = (await page.innerText('body')).replace('上次更新錯誤', '');
    const m = body.match(/.{0,30}(失敗|Error|錯誤：).{0,30}/);
    check(`後台 ${p} 頁無錯誤`, !m, m && m[0].replace(/\s+/g, ' '));
  }
  check('系統版本顯示', (await page.textContent('#sysInfo')).includes('3.5.0'));
  check('密碼頁有修改密碼、沒有新增帳號', (await page.innerText('main')).includes('修改管理者密碼') && !(await page.innerText('main')).includes('新增管理者'));
  // 後台導覽不再有「現場核銷」
  check('後台導覽沒有現場核銷', !(await page.innerText('body')).includes('現場核銷'));

  // 9. 修改密碼
  await page.fill('#pwOld', pw); await page.fill('#pwNew', 'Changed123'); await page.fill('#pwNew2', 'Changed123');
  await page.click('#pwBtn');
  await page.waitForSelector('#pwMsg:has-text("密碼已更新")', { timeout: 8000 });
  check('後台修改密碼成功', true);

  // 10. 忘記密碼
  await page.evaluate(() => API.clearToken());
  await page.goto(base + '/admin/login.html');
  await page.click('text=忘記密碼？');
  await page.click('#fpSend');
  await page.waitForSelector('#fpStep2:not(.hidden)', { timeout: 8000 });
  const mail = env.__mails[env.__mails.length - 1];
  const vcode = mail.body.match(/驗證碼：(\d{6})/)[1];
  check('驗證碼信寄到 dari25420001@gmail.com', mail.to === 'dari25420001@gmail.com');
  await page.screenshot({ path: path.join(__dirname, 'shots/5-forgot.png') });
  await page.fill('#fpCode', vcode); await page.fill('#fpPw', 'Forgot123'); await page.fill('#fpPw2', 'Forgot123');
  await page.click('#fpOk');
  await page.waitForSelector('#err:has-text("密碼已重設")', { timeout: 8000 });
  await page.fill('#p', 'Forgot123');
  await page.click('#btn');
  await page.waitForURL(/dashboard/, { timeout: 8000 });
  check('忘記密碼 → 用新密碼登入成功', true);

  check('頁面無 JavaScript 例外', errors.length === 0, errors.join(' | '));
  await browser.close();
  server.close();
  const bad = results.filter(r => !r[1]).length;
  console.log(`\n結果：${results.length - bad} 通過，${bad} 失敗`);
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); server.close(); process.exit(1); });

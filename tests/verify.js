// Harness kiểm chứng tự động cho locator-inspector (dev-only, KHÔNG ảnh hưởng file phát hành).
// Chạy: cd tests && npm install && node verify.js
// Cách hoạt động: nạp locator-inspector.js vào jsdom (runScripts: 'outside-only'),
// chèn một khối export tạm `window.__test` để truy cập các hàm nội bộ, rồi assert.
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const SRC = path.join(__dirname, '..', 'locator-inspector.js');
const raw = fs.readFileSync(SRC, 'utf8');

const exportSnippet = `
  window.__test = {
    getDurableLocators, buildSemanticCandidates, suggestTestId, setPickMode, pickElement,
    getQueryRoot, countCss, countXPath, createTabData, buildExportText, buildClassicHtml,
    buildDurableHtml, matchesBadgeHtml, serializeTab, addTab, renderUI, verifyActiveTab,
    loadHotkeys, saveHotkeys, readPanelPos, applyPanelPos, tabDisplayName, bindCopyButtons,
    isDynamic, isUtilityClass, clampPanelPos, matchHotkey, parseCustomAttrs, loadCustomAttrs,
    runTester, getFrameLocatorPrefix, getCombinedSuggestion, getAccessibleName, getLabelText,
    getImplicitRole, buildCssCandidates, buildXPathCandidates, getAnchoredXPathPath,
    isOwnUI, eventTarget, setLang, loadLang, saveLang, t, buildWarnings,
    hotkeys, state, shadow, host,
    CONST: { PANEL_ID, OVERLAY_ID, TEST_OVERLAY_ID, STATE_KEY, HOTKEYS_KEY, ATTRS_KEY, LANG_KEY, STORE_KEY, LEGACY_STORE_KEY }
  };
})();`;

function patched() {
  const idx = raw.lastIndexOf('})();');
  return raw.slice(0, idx) + exportSnippet;
}

function makeDom(html, setup) {
  const dom = new JSDOM(html, { url: 'https://example.com/app', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.WeakRef = WeakRef;
  // jsdom không implement CSS.escape (browser thật thì có) -> polyfill tối thiểu cho harness.
  if (!w.CSS || typeof w.CSS.escape !== 'function') {
    w.CSS = { escape: (s) => String(s).replace(/[^a-zA-Z0-9_\u00A0-\uFFFF-]/g, (ch) => '\\' + ch) };
  }
  if (setup) setup(w);
  w.eval(patched());
  return w;
}

const html = `<!DOCTYPE html><html><body>
  <button id="save" data-testid="save-btn">Lưu</button>
  <label for="email">Email</label><input id="email" placeholder="Nhập email">
  <div data-testid="card-1"><button>Xóa</button></div>
</body></html>`;

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? '  -> ' + extra : '')); }
}

// ---------- A. Đổi tên định danh (#9) ----------
{
  const w = makeDom(html);
  const T = w.__test;
  ok('state mới __locatorInspectorState tồn tại', !!w.__locatorInspectorState);
  ok('state cũ __masterLocatorState không tồn tại', typeof w.__masterLocatorState === 'undefined');
  ok('PANEL_ID đổi sang __locator_inspector_panel__', w.document.getElementById('__locator_inspector_panel__') === T.host);
  ok('STORE_KEY mới', T.CONST.STORE_KEY === '__locator_inspector_saved__');
  ok('overlay id mới', T.CONST.OVERLAY_ID === '__locator_inspector_overlay__');
}

// ---------- B. Cleanup xuyên phiên bản (tên cũ) ----------
{
  const w = makeDom(html, (win) => {
    const old = win.document.createElement('div');
    old.id = '__master_locator_panel__';
    win.document.documentElement.appendChild(old);
    win.__masterLocatorState = { handlers: { hover(){}, key(){}, click(){} } };
  });
  const doc = w.document;
  ok('cleanup xóa panel tên cũ', !doc.getElementById('__master_locator_panel__'));
  ok('cleanup xóa state tên cũ', typeof w.__masterLocatorState === 'undefined');
  ok('panel mới được tạo sau cleanup', !!doc.getElementById('__locator_inspector_panel__'));
}

// ---------- C. Badge XPath cho Cơ bản/Nâng cao (#3) ----------
{
  const w = makeDom(html);
  const T = w.__test;
  const doc = w.document;
  const h1 = T.buildClassicHtml('basic', { css: '#save', xpath: '//*[@id="save"]', html: '<button/>' }, {}, doc);
  ok('classic có 2 badge Unique (CSS + XPath)', (h1.match(/badge unique/g) || []).length === 2, (h1.match(/badge unique/g) || []).length);
  const h2 = T.buildClassicHtml('advanced', { css: '#save', xpath: '//button', html: '' }, {}, doc);
  ok('XPath nhiều match -> Multiple', h2.includes('badge multiple'));
  const h3 = T.buildClassicHtml('basic', { css: '#save', xpath: '//*[@id="nope"]', html: '' }, {}, doc);
  ok('XPath 0 match -> Không khớp', h3.includes('Không khớp'));
  ok('matchesBadgeHtml invalid(-1) -> Không khớp', T.matchesBadgeHtml(-1).includes('Không khớp'));
}

// ---------- D. Vị trí panel (#5) ----------
{
  const w = makeDom(html);
  const T = w.__test;
  ok('readPanelPos null khi chưa kéo', T.readPanelPos() === null);
  T.host.style.left = '123px'; T.host.style.top = '45px';
  const pos = T.readPanelPos();
  ok('readPanelPos đọc đúng', pos && pos.left === 123 && pos.top === 45, JSON.stringify(pos));
  T.applyPanelPos({ left: 300, top: 200 });
  ok('applyPanelPos set left/top', T.host.style.left === '300px' && T.host.style.top === '200px');
  // addTab() sẽ lưu phiên với vị trí hiện tại (300/200 sau applyPanelPos ở trên)
  T.addTab(w.document.getElementById('save'));
  const saved = JSON.parse(w.localStorage.getItem('__locator_inspector_saved__'));
  ok('payload phiên có panel', saved.panel && saved.panel.left === 300 && saved.panel.top === 200, JSON.stringify(saved.panel));
}

// ---------- E. Migrate localStorage từ key cũ ----------
{
  const w = makeDom('<!DOCTYPE html><html><body><button id="b">x</button></body></html>', (win) => {
    win.localStorage.setItem('__master_locator_saved__', JSON.stringify({
      version: 1, url: 'https://example.com/app',
      exportMode: 'advanced', activeTabId: 'aaa',
      tabs: [{ id: 'aaa', tag: 'button', idAttr: 'b', meta: {}, basic: {}, advanced: {}, durable: {} }]
    }));
  });
  ok('khôi phục tab từ key localStorage cũ', w.__locatorInspectorState.tabs.length === 1 && w.__locatorInspectorState.exportMode === 'durable',
    JSON.stringify(w.__locatorInspectorState.tabs.length));
}

// ---------- F. Cấu hình hotkey (#5) ----------
{
  const w = makeDom(html);
  const T = w.__test;
  w.localStorage.setItem('__locator_inspector_hotkeys__', JSON.stringify({ main: 'k', pick: 'o' }));
  T.loadHotkeys();
  ok('loadHotkeys đọc đúng', T.hotkeys.main === 'k' && T.hotkeys.pick === 'o', JSON.stringify(T.hotkeys));

  const btn = w.document.getElementById('save');
  T.state.hoveredElement = btn;
  const ev = (key) => ({ altKey: true, key, preventDefault() {}, stopPropagation() {} });
  let before = T.state.tabs.length;
  T.state.handlers.key(ev('K'));
  ok('Alt+K (hotkey cấu hình) thêm tab', T.state.tabs.length === before + 1);
  before = T.state.tabs.length;
  T.state.handlers.key(ev('L'));
  ok('Alt+L (mặc định cũ) không còn tác dụng', T.state.tabs.length === before);

  T.hotkeys.main = 'j';
  T.saveHotkeys();
  ok('saveHotkeys ghi localStorage', JSON.parse(w.localStorage.getItem('__locator_inspector_hotkeys__')).main === 'j');
}

// ---------- G. Tab: đổi tên / lọc / sắp xếp (#6) ----------
{
  const w = makeDom(html);
  const T = w.__test;
  const doc = w.document;
  T.addTab(doc.getElementById('save'));
  T.addTab(doc.querySelector('[data-testid="card-1"] button'));
  const t0 = T.state.tabs[0];
  t0.label = 'Alpha';
  ok('tabDisplayName ưu tiên label', T.tabDisplayName(t0) === 'Alpha');
  ok('tabDisplayName mặc định <tag#id>', T.tabDisplayName(T.state.tabs[1]) === '<button>', T.tabDisplayName(T.state.tabs[1]));
  ok('serializeTab giữ label', T.serializeTab(t0).label === 'Alpha');

  const tabsContainer = T.shadow.getElementById('tabs-container');
  ok('render 2 tab', tabsContainer.querySelectorAll('.tab').length === 2, tabsContainer.querySelectorAll('.tab').length);

  const search = T.shadow.getElementById('tab-search');
  search.value = 'alph';
  search.dispatchEvent(new w.Event('input'));
  ok('lọc tab theo tên -> 1 kết quả', tabsContainer.querySelectorAll('.tab').length === 1, tabsContainer.querySelectorAll('.tab').length);
  ok('bộ lọc giữ giá trị ô tìm kiếm', search.value === 'alph');
  search.value = '';
  search.dispatchEvent(new w.Event('input'));
  ok('bỏ lọc -> 2 tab', tabsContainer.querySelectorAll('.tab').length === 2);

  T.shadow.getElementById('tab-sort').dispatchEvent(new w.Event('click'));
  const names = Array.from(tabsContainer.querySelectorAll('.tab-name')).map(el => el.textContent);
  // localeCompare: '<' (60) < 'A' (65) => '<button>' đứng trước 'Alpha' khi asc
  ok('sắp xếp asc theo tên', names[0].includes('<button>') && names[1].includes('Alpha'), JSON.stringify(names));

  search.value = 'zzz';
  search.dispatchEvent(new w.Event('input'));
  ok('lọc không khớp hiện thông báo', tabsContainer.querySelector('.tab-empty') !== null);
}

// ---------- H. Hồi quy: tính năng đợt trước còn nguyên ----------
{
  const w = makeDom(html);
  const T = w.__test;
  const doc = w.document;
  const d = T.getDurableLocators(doc.getElementById('save'));
  ok('getByTestId vẫn đúng', d.semantic === `page.getByTestId('save-btn')`, d.semantic);
  const cardBtn = doc.querySelector('[data-testid="card-1"] button');
  ok('relative locator vẫn sinh', T.buildSemanticCandidates(cardBtn).some(c => c.value.includes(`page.getByTestId('card-1').getByRole('button', { name: 'Xóa' })`)));
  ok('export playwright-sem vẫn đúng', T.buildExportText('playwright-sem', T.createTabData(doc.getElementById('save'))) === `page.getByTestId('save-btn')`);
  T.setPickMode(true);
  ok('pick mode vẫn hoạt động', T.state.pickMode === true && T.host.style.display === 'block');
}

// ---------- I. Redesign UI (giảm trùng lặp) ----------
{
  const w = makeDom(html);
  const T = w.__test;
  const tab = T.createTabData(w.document.getElementById('save'));
  const copyMap = {};
  const h = T.buildDurableHtml(tab, tab.durable, copyMap);

  ok('không còn field CSS riêng (textarea #css-val)', !/id="css-val"/.test(h));
  ok('không còn field XPath riêng (textarea #xpath-val)', !/id="xpath-val"/.test(h));
  ok('không còn field semantic riêng (textarea #semantic-val)', !/id="semantic-val"/.test(h));
  ok('không còn field "Điểm độ bền" riêng', !h.includes('>Điểm độ bền<'));
  ok('có badge điểm trong header ứng viên', /score-badge/.test(h) && h.includes('Xếp hạng Locator'));
  ok('có nút Kiểm tra lại trong verify-row', /class="verify-row"[\s\S]*?id="verify-btn"/.test(h));
  ok('có BEST badge cho ứng viên tốt nhất', h.includes('cand-best'));
  // data.css chứa dấu " nên bị escapeHtml -> kiểm qua token không escape
  ok('có ứng viên CSS (data.css) trong danh sách', h.includes('save-btn'));
  ok('không còn field outerHTML', !/id="html-val"/.test(h) && !h.includes('>outerHTML<'));
  ok('không còn khối Xuất cho RPA', !/id="export-kind"/.test(h) && !h.includes('Xuất cho RPA'));
  ok('giữ phần Cảnh báo độ bền', h.includes('Cảnh báo độ bền'));
  ok('không còn field "Gợi ý định danh ổn định"', !h.includes('Gợi ý định danh ổn định') && !/id="suggest-val"/.test(h));
  ok('state vẫn tính durable.suggestedTestId', (() => {
    const t2 = T.createTabData(w.document.getElementById('email'));
    return typeof t2.durable.suggestedTestId === 'string'
      && t2.durable.suggestedTestId.length > 0
      && !T.buildDurableHtml(t2, t2.durable, {}).includes('Gợi ý định danh ổn định');
  })());
  ok('nhãn ứng viên ngữ nghĩa ghi rõ Playwright (không viết tắt PW)', !/cand-kind">(?:<span class="cand-best">BEST<\/span>)?PW<\/span>/.test(h) && /cand-kind">(?:<span class="cand-best">BEST<\/span>)?Playwright(?:<span class="cand-best">BEST<\/span>)?<\/span>/.test(h));
  // Verify button không bị gán copy (bindCopyButtons chỉ bind data-target)
  T.shadow.getElementById('content-container').innerHTML = h;
  T.bindCopyButtons(T.shadow.getElementById('content-container'), copyMap);
  ok('nút verify không có data-target nên không bị bind copy', !T.shadow.getElementById('verify-btn').hasAttribute('data-target'));
}

// ---------- I2. Cảnh báo độ bền có gợi ý locator kết hợp cụ thể ----------
{
  const w = makeDom('<!DOCTYPE html><html><body>'
    + '<svg role="img" data-icon="filter"></svg>'
    + '<svg role="img" data-icon="close"></svg>'
    + '</body></html>');
  const T = w.__test;
  const el = w.document.querySelector('svg[data-icon="filter"]');
  const d = T.getDurableLocators(el);
  const text = d.warnings.join(' | ');

  ok('cảnh báo gợi ý data-testid cụ thể', text.includes('data-testid="img"'), text);
  ok('cảnh báo gợi ý locator kết hợp cụ thể', text.includes('svg[data-icon="filter"]'), text);
  ok('không còn câu chung "nên bổ sung data-testid ở phía ứng dụng."', !text.includes('nên bổ sung data-testid ở phía ứng dụng.'));
}

// ---------- J. Bỏ tab Nâng cao + Cơ bản dạng dòng click-to-copy ----------
{
  const w = makeDom(html);
  const T = w.__test;
  const doc = w.document;

  // Mode switch chỉ còn 2 nút (durable + basic)
  const modeBtns = T.shadow.querySelectorAll('#mode-switch .mode-btn');
  ok('mode switch chỉ còn 2 nút', modeBtns.length === 2, modeBtns.length);
  ok('không còn nút Nâng cao', !Array.from(modeBtns).some(b => b.dataset.mode === 'advanced'));

  // tab không còn field advanced
  const tab = T.createTabData(doc.getElementById('save'));
  ok('createTabData không tạo field advanced', !('advanced' in tab));

  // buildClassicHtml: CSS/XPath dạng dòng click-to-copy, không còn textarea css-val/xpath-val
  const copyMap = {};
  const hc = T.buildClassicHtml('basic', tab.basic, copyMap, doc);
  ok('basic CSS là dòng .cand', /class="cand" data-target="css"/.test(hc));
  ok('basic XPath là dòng .cand', /class="cand" data-target="xpath"/.test(hc));
  ok('basic không còn textarea #css-val', !/id="css-val"/.test(hc));
  ok('basic không còn textarea #xpath-val', !/id="xpath-val"/.test(hc));
  ok('basic outerHTML là dòng .cand giống CSS/XPath', /class="cand" data-target="html"/.test(hc));
  ok('basic không còn textarea #html-val', !/id="html-val"/.test(hc));
  ok('basic dùng chung một nhãn Locator cho cả 3 dòng', (hc.match(/class="label"/g) || []).length === 1
    && hc.includes('Locator (Nhấn để copy)'));
  ok('basic không còn nhãn outerHTML riêng', !hc.includes('outerHTML (bấm dòng'));
}

// ---------- K. WeakRef hoveredElement & Cleanup mở rộng ----------
{
  let removedLoad = false;
  const w = makeDom(html, (win) => {
    const ov = win.document.createElement('div');
    ov.id = '__locator_inspector_test_overlays__';
    win.document.documentElement.appendChild(ov);
    const fn = () => {};
    win.addEventListener('load', fn);
    const origRemove = win.removeEventListener.bind(win);
    win.removeEventListener = (type, listener, opts) => {
      if (type === 'load' && listener === fn) removedLoad = true;
      return origRemove(type, listener, opts);
    };
    win.__locatorInspectorState = { handlers: { hover(){}, key(){}, click(){}, onLoad: fn } };
  });
  const T = w.__test;
  ok('cleanup gỡ listener load cũ', removedLoad);
  ok('cleanup xóa TEST_OVERLAY_ID cũ', !w.document.getElementById('__locator_inspector_test_overlays__'));
  const btn = w.document.getElementById('save');
  T.state.hoveredElement = btn;
  ok('hoveredElement getter/setter trả đúng element', T.state.hoveredElement === btn);
  T.state.hoveredElement = null;
  ok('hoveredElement reset null được', T.state.hoveredElement === null);
}

// ---------- L. Hotkey tương thích macOS e.code & chặn AltGr ----------
{
  const w = makeDom(html);
  const T = w.__test;
  ok('matchHotkey khớp e.code KeyL khi Option+L ra ký tự đặc biệt',
    T.matchHotkey({ altKey: true, ctrlKey: false, metaKey: false, key: '¬', code: 'KeyL' }, 'l'));
  ok('matchHotkey khớp e.code Digit2',
    T.matchHotkey({ altKey: true, ctrlKey: false, metaKey: false, key: '™', code: 'Digit2' }, '2'));
  ok('matchHotkey bỏ qua AltGr (ctrlKey=true)',
    !T.matchHotkey({ altKey: true, ctrlKey: true, metaKey: false, key: 'l', code: 'KeyL' }, 'l'));
}

// ---------- M. Clamp vị trí panel trong viewport ----------
{
  const w = makeDom(html);
  const T = w.__test;
  const c1 = T.clampPanelPos(-50, -30);
  ok('clampPanelPos ép tọa độ âm về >= 0', c1.left === 0 && c1.top === 0, JSON.stringify(c1));
  const c2 = T.clampPanelPos(99999, 99999);
  ok('clampPanelPos giới hạn tọa độ vượt viewport', c2.left < 99999 && c2.top < 99999 && c2.left > 0 && c2.top > 0, JSON.stringify(c2));
  const c3 = T.clampPanelPos(300, 200);
  ok('clampPanelPos giữ nguyên tọa độ hợp lệ (300, 200)', c3.left === 300 && c3.top === 200, JSON.stringify(c3));
}

// ---------- N. BEM / Tailwind filter & Combined candidates ----------
{
  const w = makeDom(`<!DOCTYPE html><html><body>
    <button class="btn--primary px-4 w-[120px] hover:bg-blue-500">Gửi</button>
    <svg role="img" data-icon="filter"></svg>
    <svg role="img" data-icon="close"></svg>
  </body></html>`);
  const T = w.__test;
  ok('isDynamic giữ BEM modifier btn--primary', !T.isDynamic('btn--primary'));
  ok('isDynamic vẫn lọc CSS custom property --primary', T.isDynamic('--primary'));
  ok('isUtilityClass lọc Tailwind px-4, w-[120px], hover:bg-blue-500',
    T.isUtilityClass('px-4') && T.isUtilityClass('w-[120px]') && T.isUtilityClass('hover:bg-blue-500'));
  ok('isUtilityClass không lọc class ngữ nghĩa btn--primary', !T.isUtilityClass('btn--primary'));

  const svg = w.document.querySelector('svg[data-icon="filter"]');
  const d = T.getDurableLocators(svg);
  ok('combined CSS vào danh sách candidates', d.candidates.some(c => c.kind === 'css' && c.strategy === 'combined' && c.value.includes('data-icon="filter"')));
  ok('combined XPath vào danh sách candidates', d.candidates.some(c => c.kind === 'xpath' && c.strategy === 'combined' && c.value.includes('@data-icon="filter"')));
}

// ---------- O. Semantic accuracy, Shadow DOM XPath, Anchored XPath & Custom Attrs ----------
{
  const w = makeDom(`<!DOCTYPE html><html><body>
    <span id="p1">Họ</span><span id="p2">Tên</span>
    <input id="fullname" aria-labelledby="p1 p2">
    <label>Quốc gia <select id="country"><option>VN</option><option>US</option></select></label>
    <input id="pw" type="password">
    <button>Save</button><button>Save &amp; Close</button>
    <div data-testid="box"><div><button>Áp dụng</button></div></div>
    <div id="shadow-host"></div>
    <button data-e2e="custom-submit">Hoàn tất</button>
  </body></html>`);
  const T = w.__test;
  const doc = w.document;

  ok('aria-labelledby nhiều ID ghép đầy đủ', T.getAccessibleName(doc.getElementById('fullname')) === 'Họ Tên');
  ok('label bọc select không gom option text', T.getLabelText(doc.getElementById('country')) === 'Quốc gia', T.getLabelText(doc.getElementById('country')));
  ok('input[type="password"] không có implicit role textbox', T.getImplicitRole(doc.getElementById('pw')) === null);

  const saveBtn = Array.from(doc.querySelectorAll('button')).find(b => b.textContent === 'Save');
  const semSave = T.buildSemanticCandidates(saveBtn);
  ok('getByRole thêm exact: true khi có xung đột substring', semSave.some(c => c.value.includes(`exact: true`)), JSON.stringify(semSave));

  const cardBtn = doc.querySelector('[data-testid="box"] button');
  const axp = T.getAnchoredXPathPath(cardBtn);
  ok('anchored XPath ưu tiên bước ngữ nghĩa thay vì div/button', axp && axp.includes('//button[normalize-space()='), axp);

  const shHost = doc.getElementById('shadow-host');
  const sr = shHost.attachShadow({ mode: 'open' });
  sr.innerHTML = '<button id="inner-btn">Trong shadow</button>';
  const innerBtn = sr.getElementById('inner-btn');
  ok('countXPath trả -1 trong ShadowRoot', T.countXPath('//button', sr) === -1);
  ok('buildXPathCandidates trả [] trong ShadowRoot', T.buildXPathCandidates(innerBtn).length === 0);

  w.localStorage.setItem('__locator_inspector_attrs__', JSON.stringify(['data-e2e']));
  T.loadCustomAttrs();
  const customBtn = doc.querySelector('[data-e2e="custom-submit"]');
  ok('custom attribute data-e2e được dùng trong CSS candidates',
    T.buildCssCandidates(customBtn).some(c => c.value === '[data-e2e="custom-submit"]'));
}

// ---------- P. Verify cập nhật candidates + re-attach, Live Tester & Toolbar Export ----------
{
  const w = makeDom(html);
  const T = w.__test;
  const doc = w.document;
  const btn = doc.getElementById('save');
  T.addTab(btn);
  const tab = T.state.tabs[0];
  // Giả lập tab restored sau F5 (elementRef = null)
  tab.elementRef = null;
  tab.restored = true;
  T.verifyActiveTab();
  ok('verifyActiveTab re-attach lại tab restored khi CSS match 1',
    tab.elementRef && tab.elementRef.deref() === btn && !tab.restored);

  // Xóa phần tử thứ hai để verify cập nhật matches trong candidates
  btn.remove();
  T.verifyActiveTab();
  ok('verifyActiveTab cập nhật matches của candidates về 0 khi element bị xóa',
    tab.durable.candidates.some(c => c.kind === 'css' && c.matches === 0));

  const testerInput = T.shadow.getElementById('tester-input');
  testerInput.value = '[data-testid="card-1"] button';
  const rCss = T.runTester(false);
  ok('Live Tester đếm CSS đúng', rCss.kind === 'css' && rCss.matches === 1, JSON.stringify(rCss));

  testerInput.value = '//button';
  const rXp = T.runTester(false);
  ok('Live Tester đếm XPath đúng', rXp.kind === 'xpath' && rXp.matches >= 1, JSON.stringify(rXp));

  ok('Nút Export JSON tồn tại trên tab-toolbar', !!T.shadow.getElementById('tab-export'));
  ok('Nút thu gọn panel tồn tại trên header', !!T.shadow.getElementById('min-btn'));
}

// ---------- Q. Sửa lỗi Alt+L không hiện dialog, cross-realm Element & dataset an toàn ----------
{
  const w = makeDom(html);
  const T = w.__test;
  const doc = w.document;

  // 1. Alt+L khi hoveredElement=null và chưa có tab -> vẫn hiện dialog và bật Pick mode
  const altLEvent = { altKey: true, ctrlKey: false, metaKey: false, key: 'l', code: 'KeyL', preventDefault() {}, stopPropagation() {} };
  T.state.hoveredElement = null;
  T.state.handlers.key(altLEvent);
  ok('Alt+L khi chưa hover element vẫn hiện dialog và bật Pick mode',
    T.host.style.display === 'block' && T.state.pickMode === true);

  // 2. Alt+L khi panel đang thu gọn -> tự mở rộng lại
  T.setPickMode(false);
  const btn = doc.getElementById('save');
  T.addTab(btn);
  T.shadow.getElementById('min-btn').click();
  ok('panel đang ở trạng thái minimized', T.shadow.querySelector('.dock').classList.contains('minimized'));
  T.state.hoveredElement = doc.getElementById('email');
  T.state.handlers.key(altLEvent);
  ok('Alt+L tự mở rộng panel khi đang bị thu gọn',
    !T.shadow.querySelector('.dock').classList.contains('minimized') && T.state.tabs.length === 2);

  // 3. Cross-realm element (nodeType=1, không phải instanceof Element của host window)
  const foreignEl = { nodeType: 1, id: '', getRootNode() { return null; }, parentElement: null };
  ok('isOwnUI nhận diện element khác realm không phải UI của tool', T.isOwnUI(foreignEl) === false);
  ok('eventTarget chấp nhận element khác realm', T.eventTarget({ target: foreignEl }) === foreignEl);

  // 4. getDurableLocators không lỗi khi element không có .dataset (dataset: undefined)
  const noDatasetBtn = doc.createElement('button');
  noDatasetBtn.setAttribute('data-testid', 'no-ds-btn');
  noDatasetBtn.textContent = 'Không dataset';
  doc.body.appendChild(noDatasetBtn);
  Object.defineProperty(noDatasetBtn, 'dataset', { get: () => undefined, configurable: true });
  const dur = T.getDurableLocators(noDatasetBtn);
  ok('getDurableLocators không lỗi và vẫn đọc data-testid khi dataset=undefined',
    dur && dur.css === '[data-testid="no-ds-btn"]', dur && dur.css);
}

// ---------- R. Song ngữ Tiếng Việt / Tiếng Anh (VI / EN) ----------
{
  const w = makeDom(html);
  const T = w.__test;
  const doc = w.document;

  ok('mặc định state.lang là vi', T.state.lang === 'vi');
  ok('nút ngôn ngữ mặc định hiển thị VI', T.shadow.getElementById('lang-btn').textContent === 'VI');

  // Thêm tab cho button thiếu định danh trước khi đổi ngôn ngữ để kiểm tra cập nhật trực tiếp
  const warnTargetEl = doc.querySelector('[data-testid="card-1"] button');
  T.addTab(warnTargetEl);
  const tab = T.state.tabs[0];

  T.setLang('en');
  ok('setLang("en") cập nhật state.lang và localStorage',
    T.state.lang === 'en' && w.localStorage.getItem(T.CONST.LANG_KEY) === 'en');
  ok('chrome cập nhật sang tiếng Anh (EN, Durable, Basic)',
    T.shadow.getElementById('lang-btn').textContent === 'EN'
    && T.shadow.getElementById('lbl-mode-durable').textContent === 'Durable'
    && T.shadow.getElementById('lbl-mode-basic').textContent === 'Basic'
    && T.shadow.getElementById('tab-search').placeholder === 'Filter tabs by name...');
  ok('matchesBadgeHtml(0) sang No match', T.matchesBadgeHtml(0).includes('No match'));

  const hc = T.buildClassicHtml('basic', tab.basic, {}, doc);
  ok('buildClassicHtml sang tiếng Anh (Locators (Click to copy), chars)',
    hc.includes('Locators (Click to copy)') && hc.includes('chars'));

  const hd = T.buildDurableHtml(tab, tab.durable, {});
  ok('buildDurableHtml sang tiếng Anh (Ranked Locators, Re-verify, Durability Warnings)',
    hd.includes('Ranked Locators (Click to copy)') && hd.includes('Re-verify') && hd.includes('Durability Warnings'));
  ok('tab.durable.warnings tự cập nhật sang tiếng Anh khi đổi ngôn ngữ',
    tab.durable.warnings.some(msg => msg.includes('Element lacks a stable identifier')),
    JSON.stringify(tab.durable.warnings));
  ok('tab.durable.grade tự cập nhật nhãn tiếng Anh',
    ['Durable', 'Medium', 'Fragile'].includes(tab.durable.grade.label),
    JSON.stringify(tab.durable.grade));

  T.verifyActiveTab();
  ok('verifyActiveTab hiển thị kết quả bằng tiếng Anh',
    T.shadow.getElementById('verify-result').textContent.includes('Verified at'));

  // Nhấn nút #lang-btn chuyển về VI
  T.shadow.getElementById('lang-btn').click();
  ok('nhấn nút #lang-btn chuyển về vi',
    T.state.lang === 'vi'
    && T.shadow.getElementById('lang-btn').textContent === 'VI'
    && T.shadow.getElementById('lbl-mode-durable').textContent === 'Bền vững'
    && T.shadow.getElementById('verify-result').textContent.includes('Đã kiểm tra lúc'));

  // Khởi tạo phiên mới với localStorage đã lưu 'en'
  const wEn = makeDom(html, (win) => {
    win.localStorage.setItem('__locator_inspector_lang__', 'en');
  });
  ok('khởi tạo tự khôi phục ngôn ngữ en từ localStorage',
    wEn.__test.state.lang === 'en' && wEn.__test.shadow.getElementById('lang-btn').textContent === 'EN');

  // Giá trị ngôn ngữ không hợp lệ rơi về mặc định 'vi'
  const wBad = makeDom(html, (win) => {
    win.localStorage.setItem('__locator_inspector_lang__', 'fr');
  });
  ok('giá trị ngôn ngữ không hợp lệ trong localStorage rơi về vi', wBad.__test.state.lang === 'vi');
}

console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
process.exit(fail === 0 ? 0 : 1);

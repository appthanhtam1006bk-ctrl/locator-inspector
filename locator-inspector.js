// ==UserScript==
// @name         locator-inspector
// @namespace    locator-inspector
// @version      2.1.0
// @description  Pick element và sinh locator bền vững (CSS / XPath / Playwright) kèm outerHTML
// @match        *://*/*
// @grant        none
// ==/UserScript==

(() => {
  // Định danh (đã thống nhất về họ "locator-inspector")
  const PANEL_ID = '__locator_inspector_panel__';
  const OVERLAY_ID = '__locator_inspector_overlay__';
  const TEST_OVERLAY_ID = '__locator_inspector_test_overlays__';
  const STATE_KEY = '__locatorInspectorState';
  const LOG_PREFIX = '[locator-inspector]';
  // Tên cũ — giữ lại để dọn listener/panel của bản inject trước (idempotent xuyên phiên bản)
  const LEGACY_STATE_KEY = '__masterLocatorState';
  const LEGACY_PANEL_ID = '__master_locator_panel__';
  const LEGACY_OVERLAY_ID = '__master_locator_overlay__';

  // Hotkey mặc định (có thể người dùng đổi, lưu ở localStorage)
  const DEFAULT_HOTKEY = 'l';      // Alt + L : thêm tab cho element đang hover
  const DEFAULT_PICK_HOTKEY = 'p'; // Alt + P : bật/tắt chế độ chọn (pick mode)
  const HOTKEYS_KEY = '__locator_inspector_hotkeys__';
  const ATTRS_KEY = '__locator_inspector_attrs__';
  const LANG_KEY = '__locator_inspector_lang__';

  // ==========================================
  // CẤU HÌNH HOTKEY & THUỘC TÍNH (localStorage)
  // ==========================================
  const hotkeys = { main: DEFAULT_HOTKEY, pick: DEFAULT_PICK_HOTKEY };
  let customTestAttrs = [];

  function parseCustomAttrs(str) {
    if (!str || typeof str !== 'string') return [];
    const seen = new Set();
    const out = [];
    str.split(',').forEach(part => {
      const name = part.trim().toLowerCase();
      if (!name || !/^[a-z][a-z0-9_-]*$/.test(name) || seen.has(name)) return;
      seen.add(name);
      if (out.length < 10) out.push(name);
    });
    return out;
  }

  function loadCustomAttrs() {
    try {
      const raw = localStorage.getItem(ATTRS_KEY);
      if (!raw) { customTestAttrs = []; return; }
      const parsed = JSON.parse(raw);
      customTestAttrs = Array.isArray(parsed) ? parseCustomAttrs(parsed.join(',')) : [];
    } catch (e) { customTestAttrs = []; }
  }

  function saveCustomAttrs() {
    try { localStorage.setItem(ATTRS_KEY, JSON.stringify(customTestAttrs)); }
    catch (e) { /* ignore */ }
  }

  function loadHotkeys() {
    try {
      const raw = localStorage.getItem(HOTKEYS_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (data && typeof data.main === 'string' && /^[a-z0-9]$/.test(data.main)) hotkeys.main = data.main;
      if (data && typeof data.pick === 'string' && /^[a-z0-9]$/.test(data.pick)) hotkeys.pick = data.pick;
    } catch (e) { /* localStorage có thể bị chặn */ }
  }

  function saveHotkeys() {
    try { localStorage.setItem(HOTKEYS_KEY, JSON.stringify({ main: hotkeys.main, pick: hotkeys.pick })); }
    catch (e) { /* ignore */ }
  }

  // ==========================================
  // DỌN DẸP STATE CŨ
  // ==========================================
  const prevState = window[STATE_KEY] || window[LEGACY_STATE_KEY];
  if (prevState && prevState.handlers) {
    const prev = prevState.handlers;
    document.removeEventListener('mouseover', prev.hover, true);
    document.removeEventListener('keydown', prev.key, true);
    window.removeEventListener('keydown', prev.key, true);
    document.removeEventListener('click', prev.click, true);
    if (prev.move) document.removeEventListener('mousemove', prev.move, true);
    // Gỡ listener đã gắn vào document của iframe cùng origin (hỗ trợ cả WeakRef lẫn Document raw)
    if (prev.frameDocs) {
      prev.frameDocs.forEach(entry => {
        const doc = entry && typeof entry.deref === 'function' ? entry.deref() : entry;
        if (!doc) return;
        try {
          doc.removeEventListener('mouseover', prev.hover, true);
          doc.removeEventListener('keydown', prev.key, true);
          doc.removeEventListener('click', prev.click, true);
          doc.removeEventListener('scroll', prev.refreshOverlay, true);
          if (prev.move) doc.removeEventListener('mousemove', prev.move, true);
          doc.__locatorInspectorAttached = false;
          doc.__masterLocatorAttached = false;
        } catch (e) { /* ignore */ }
      });
    }
    if (prev.dragMove) {
      document.removeEventListener('mousemove', prev.dragMove);
      document.removeEventListener('mouseup', prev.dragUp);
    }
    if (prev.refreshOverlay) {
      window.removeEventListener('scroll', prev.refreshOverlay, true);
      window.removeEventListener('resize', prev.refreshOverlay, true);
    }
    if (prev.onLoad) {
      window.removeEventListener('load', prev.onLoad);
    }
    [PANEL_ID, LEGACY_PANEL_ID].forEach(id => { const p = document.getElementById(id); if (p) p.remove(); });
    [OVERLAY_ID, LEGACY_OVERLAY_ID, TEST_OVERLAY_ID].forEach(id => { const o = document.getElementById(id); if (o) o.remove(); });
    try { delete window[LEGACY_STATE_KEY]; } catch (e) { /* ignore */ }
  }

  // ==========================================
  // STATE TOÀN CỤC
  // ==========================================
  let hoveredElementRef = null;
  window[STATE_KEY] = {
    tabs: [],          // { id, elementRef, tag, idAttr, label?, meta, basic, durable }
    activeTabId: null,
    get hoveredElement() { return hoveredElementRef ? (hoveredElementRef.deref() || null) : null; },
    set hoveredElement(el) { hoveredElementRef = (el && typeof el === 'object') ? new WeakRef(el) : null; },
    exportMode: 'durable', // 'basic' | 'durable' (chế độ 'advanced' đã gộp vào 'durable')
    pickMode: false,       // chế độ chọn: Nhấn/di chuyển bằng bàn phím để pick element
    lang: 'vi',            // 'vi' | 'en'
    handlers: {}
  };
  const state = window[STATE_KEY];
  loadHotkeys();
  loadCustomAttrs();
  loadLang();

  // ==========================================
  // SONG NGỮ (VI / EN)
  // ==========================================
  const I18N = {
    vi: {
      strat_id: 'ID tĩnh',
      'strat_role-name': 'role + tên',
      strat_label: 'Nhãn form',
      strat_combined: 'Kết hợp thuộc tính',
      strat_text: 'Nội dung text',
      strat_class: 'Class ổn định',
      'strat_anchored-path': 'Neo tổ tiên',
      strat_structural: 'Cấu trúc DOM',
      strat_absolute: 'XPath tuyệt đối',

      grade_high: 'Bền vững',
      grade_medium: 'Trung bình',
      grade_low: 'Dễ vỡ',

      warn_shadow: 'Element nằm trong Shadow DOM — nhiều tool RPA cần cấu hình riêng và XPath chuẩn không hỗ trợ trực tiếp bên trong Shadow DOM.',
      warn_iframe: 'Element nằm trong iframe — cần chuyển ngữ cảnh frame trước khi dùng locator.',
      warn_multi_css_combined: 'CSS khớp {n} element — gợi ý locator kết hợp: {combined} (khớp 1).',
      warn_multi_css_plain: 'CSS khớp {n} element — nên thêm điều kiện lọc.',
      warn_multi_xpath_combined: 'XPath khớp {n} element — gợi ý locator kết hợp: {combined} (khớp 1).',
      warn_multi_xpath_plain: 'XPath khớp {n} element — nên thêm điều kiện lọc.',
      warn_structural: 'Locator phụ thuộc cấu trúc DOM — dễ vỡ khi UI thay đổi.',
      warn_nth: 'Locator phụ thuộc thứ tự phần tử (nth-of-type).',
      warn_dynamic_id: 'id "{id}" có dấu hiệu động — không nên dùng làm locator.',
      warn_no_id_with_combined: 'Element thiếu thuộc tính định danh ổn định — nên bổ sung data-testid="{slug}" ở phía ứng dụng, hoặc tạm dùng locator kết hợp {combined} (khớp 1).',
      warn_no_id_plain: 'Element thiếu thuộc tính định danh ổn định — nên bổ sung data-testid="{slug}" ở phía ứng dụng.',

      tip_lang: 'Đổi ngôn ngữ (VI / EN)',
      tip_tester: 'Kiểm tra nhanh CSS / XPath',
      tip_settings: 'Cấu hình hotkey & thuộc tính',
      tip_minimize: 'Thu gọn',
      tip_expand: 'Mở rộng',
      tip_close_all: 'Đóng tất cả',
      tester_placeholder: 'Nhập CSS hoặc XPath để kiểm tra...',
      tester_prev: 'Phần tử trước',
      tester_next: 'Phần tử tiếp theo',
      tester_syntax_err: 'Cú pháp lỗi',
      lbl_hotkey_main: 'thêm tab',
      lbl_hotkey_pick: 'chế độ chọn',
      lbl_attrs: 'Ưu tiên:',
      tip_hotkey_main: 'Hotkey thêm tab',
      tip_hotkey_pick: 'Hotkey chế độ chọn',
      attrs_placeholder: 'data-e2e, data-qa-id',
      tip_attrs: 'Các thuộc tính định danh bổ sung, cách nhau bằng dấu phẩy',
      mode_durable: 'Bền vững',
      mode_basic: 'Cơ bản',
      search_placeholder: 'Lọc tab theo tên...',
      sort_name: '⇅ Tên',
      tip_sort: 'Sắp xếp tab theo tên',
      btn_export_json: '📋 JSON',
      tip_export_json: 'Copy JSON tất cả tab',

      badge_no_match: 'Không khớp',
      copy_err: 'Lỗi!',
      click_to_copy: 'Nhấn để copy',
      classic_label: 'Locator (Nhấn để copy)',
      classic_strat: 'Cơ bản',
      no_css: 'Không có CSS selector.',
      no_xpath: 'Không có XPath.',
      chars_count: '{n} ký tự',

      durable_rank_label: 'Xếp hạng Locator (Nhấn để copy)',
      score_source_semantic: 'ngữ nghĩa',
      score_from: ' · từ {source}',
      score_unit: '{score}đ',
      btn_verify: 'Kiểm tra lại',
      verify_hint: 'Nhấn "Kiểm tra lại" để đếm lại match của CSS/XPath trên DOM hiện tại.',
      verify_unknown: 'không xác định',
      verify_match: '{n} match',
      verify_result: 'Đã kiểm tra lúc {time} — CSS: {css}, XPath: {xpath}',
      verify_reattached: ' · đã kết nối lại DOM',
      verify_detached: ' · element đã rời DOM',
      no_candidates: 'Không có ứng viên locator phù hợp.',
      warnings_label: 'Cảnh báo độ bền',
      no_warnings: 'Không phát hiện rủi ro đáng kể.',

      empty_pick_title: '🎯 Chế độ chọn đang BẬT',
      empty_pick_hint: 'Di chuột để chọn · ↑↓←→ di chuyển · Enter/Click để thêm tab · Esc để thoát',
      tab_restored_prefix: 'Khôi phục từ phiên trước · ',
      tab_rename_tip: 'Nháy đúp để đổi tên',
      tab_filter_empty: 'Không có tab khớp bộ lọc.',
      tab_select_prompt: 'Chọn một tab để xem thông tin.',
      prompt_rename: 'Đổi tên tab:',

      msg_hotkey_invalid: 'Hotkey phải là 1 ký tự a-z hoặc 0-9.',
      msg_hotkey_dup: 'Hai hotkey không được trùng nhau.',
      msg_hotkey_saved: 'Đã lưu: Alt+{main} (thêm tab), Alt+{pick} (chọn).',
      msg_attrs_saved: 'Đã lưu thuộc tính ưu tiên: {attrs}',
      msg_attrs_cleared: 'Đã xóa danh sách thuộc tính ưu tiên.',

      log_restored: 'Khôi phục {n} tab từ phiên trước (không còn tham chiếu DOM).',
      log_pick_state: 'Chế độ chọn: {state}',
      log_pick_on: 'BẬT',
      log_pick_off: 'TẮT',
      log_add_tab_err: 'Lỗi khi thêm tab:',
      log_started: 'Đã bật! Rê chuột + Alt+{main} để thêm tab · Alt+{pick} để bật chế độ chọn.',
      log_current_mode: 'Chế độ hiện tại: {mode}',
      log_mode_durable: '🟣 Bền vững (Durable / RPA)',
      log_mode_basic: '🟡 Cơ bản (Chrome-like)'
    },
    en: {
      strat_id: 'Static ID',
      'strat_role-name': 'role + name',
      strat_label: 'Form label',
      strat_combined: 'Combined attrs',
      strat_text: 'Text content',
      strat_class: 'Stable class',
      'strat_anchored-path': 'Ancestor anchor',
      strat_structural: 'DOM structure',
      strat_absolute: 'Absolute XPath',

      grade_high: 'Durable',
      grade_medium: 'Medium',
      grade_low: 'Fragile',

      warn_shadow: 'Element is inside Shadow DOM — many RPA tools need extra setup and standard XPath cannot query inside Shadow DOM directly.',
      warn_iframe: 'Element is inside an iframe — switch frame context before using the locator.',
      warn_multi_css_combined: 'CSS matches {n} elements — suggested combined locator: {combined} (1 match).',
      warn_multi_css_plain: 'CSS matches {n} elements — consider adding filter conditions.',
      warn_multi_xpath_combined: 'XPath matches {n} elements — suggested combined locator: {combined} (1 match).',
      warn_multi_xpath_plain: 'XPath matches {n} elements — consider adding filter conditions.',
      warn_structural: 'Locator depends on DOM structure — fragile when UI changes.',
      warn_nth: 'Locator depends on element order (nth-of-type).',
      warn_dynamic_id: 'id "{id}" looks dynamic — avoid using it as a locator.',
      warn_no_id_with_combined: 'Element lacks a stable identifier — add data-testid="{slug}" in the app, or temporarily use combined locator {combined} (1 match).',
      warn_no_id_plain: 'Element lacks a stable identifier — add data-testid="{slug}" in the app.',

      tip_lang: 'Switch language (VI / EN)',
      tip_tester: 'Quick test CSS / XPath',
      tip_settings: 'Configure hotkeys & attributes',
      tip_minimize: 'Minimize',
      tip_expand: 'Expand',
      tip_close_all: 'Close all',
      tester_placeholder: 'Enter CSS or XPath to test...',
      tester_prev: 'Previous match',
      tester_next: 'Next match',
      tester_syntax_err: 'Invalid syntax',
      lbl_hotkey_main: 'add tab',
      lbl_hotkey_pick: 'pick mode',
      lbl_attrs: 'Priority:',
      tip_hotkey_main: 'Hotkey to add tab',
      tip_hotkey_pick: 'Hotkey to toggle pick mode',
      attrs_placeholder: 'data-e2e, data-qa-id',
      tip_attrs: 'Extra identifier attributes, comma-separated',
      mode_durable: 'Durable',
      mode_basic: 'Basic',
      search_placeholder: 'Filter tabs by name...',
      sort_name: '⇅ Name',
      tip_sort: 'Sort tabs by name',
      btn_export_json: '📋 JSON',
      tip_export_json: 'Copy all tabs as JSON',

      badge_no_match: 'No match',
      copy_err: 'Error!',
      click_to_copy: 'Click to copy',
      classic_label: 'Locators (Click to copy)',
      classic_strat: 'Basic',
      no_css: 'No CSS selector.',
      no_xpath: 'No XPath.',
      chars_count: '{n} chars',

      durable_rank_label: 'Ranked Locators (Click to copy)',
      score_source_semantic: 'semantic',
      score_from: ' · from {source}',
      score_unit: '{score}pts',
      btn_verify: 'Re-verify',
      verify_hint: 'Click "Re-verify" to recount CSS/XPath matches on the current DOM.',
      verify_unknown: 'unknown',
      verify_match: '{n} match',
      verify_result: 'Verified at {time} — CSS: {css}, XPath: {xpath}',
      verify_reattached: ' · DOM reconnected',
      verify_detached: ' · element detached',
      no_candidates: 'No suitable locator candidates.',
      warnings_label: 'Durability Warnings',
      no_warnings: 'No significant risks detected.',

      empty_pick_title: '🎯 Pick mode is ON',
      empty_pick_hint: 'Hover to highlight · ↑↓←→ navigate · Enter/Click to add tab · Esc to exit',
      tab_restored_prefix: 'Restored from previous session · ',
      tab_rename_tip: 'Double-click to rename',
      tab_filter_empty: 'No tabs match the filter.',
      tab_select_prompt: 'Select a tab to inspect.',
      prompt_rename: 'Rename tab:',

      msg_hotkey_invalid: 'Hotkey must be a single character a-z or 0-9.',
      msg_hotkey_dup: 'The two hotkeys cannot be the same.',
      msg_hotkey_saved: 'Saved: Alt+{main} (add tab), Alt+{pick} (pick).',
      msg_attrs_saved: 'Saved priority attributes: {attrs}',
      msg_attrs_cleared: 'Cleared priority attributes list.',

      log_restored: 'Restored {n} tab(s) from previous session (no DOM reference).',
      log_pick_state: 'Pick mode: {state}',
      log_pick_on: 'ON',
      log_pick_off: 'OFF',
      log_add_tab_err: 'Failed to add tab:',
      log_started: 'Active! Hover + Alt+{main} to add tab · Alt+{pick} to toggle pick mode.',
      log_current_mode: 'Current mode: {mode}',
      log_mode_durable: '🟣 Durable / RPA',
      log_mode_basic: '🟡 Basic (Chrome-like)'
    }
  };

  function t(key, vars) {
    const dict = I18N[state.lang] || I18N.vi;
    let str = dict[key] != null ? dict[key] : (I18N.vi[key] != null ? I18N.vi[key] : key);
    if (vars) {
      Object.keys(vars).forEach(k => {
        str = str.replace(new RegExp('\\{' + k + '\\}', 'g'), String(vars[k]));
      });
    }
    return str;
  }

  function loadLang() {
    try {
      const raw = localStorage.getItem(LANG_KEY);
      state.lang = raw === 'en' ? 'en' : 'vi';
    } catch (e) { state.lang = 'vi'; }
  }

  function saveLang() {
    try { localStorage.setItem(LANG_KEY, state.lang); }
    catch (e) { /* ignore */ }
  }

  function strategyLabel(strategy) {
    const key = 'strat_' + strategy;
    const dict = I18N[state.lang] || I18N.vi;
    if (dict[key] != null) return dict[key];
    if (I18N.vi[key] != null) return I18N.vi[key];
    return strategy;
  }

  function gradeLabel(grade) {
    if (!grade) return '—';
    if (grade.key === 'high' || grade.key === 'medium' || grade.key === 'low') {
      return t('grade_' + grade.key);
    }
    return grade.label || '—';
  }

  // ==========================================
  // HELPER CHUNG
  // ==========================================
  // Hỗ trợ Trusted Types CSP (vd: Google / YouTube) để không lỗi khi gán innerHTML
  const ttPolicy = (() => {
    try {
      return window.trustedTypes && window.trustedTypes.createPolicy
        ? window.trustedTypes.createPolicy('locator-inspector', { createHTML: s => s })
        : null;
    } catch (e) { return null; }
  })();

  function setHtml(el, html) {
    el.innerHTML = ttPolicy ? ttPolicy.createHTML(html) : html;
  }

  // Kiểm tra node có phải Element không — dùng nodeType thay cho instanceof Element để chạy đúng cả cross-realm (iframe)
  function isElement(node) {
    return Boolean(node && node.nodeType === 1);
  }

  // Đọc data-* an toàn (SVG/MathML/mock có thể không có .dataset)
  function getData(el, key) {
    if (!el) return '';
    if (el.dataset) return el.dataset[key] || '';
    return el.getAttribute ? (el.getAttribute('data-' + key) || '') : '';
  }

  // Bọc giá trị thành literal XPath an toàn (tự chọn " hoặc ' hoặc concat)
  function xpathLiteral(str) {
    const value = String(str);
    if (!value.includes('"')) return `"${value}"`;
    if (!value.includes("'")) return `'${value}'`;
    const parts = value.split('"').map(p => `"${p}"`);
    return `concat(${parts.join(`, '"', `)})`;
  }

  // Copy vào clipboard, có fallback cho context không bảo mật (http)
  function copyToClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise((resolve, reject) => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position: fixed; top: -9999px; left: -9999px; opacity: 0;';
      document.body.appendChild(ta);
      ta.select();
      try {
        if (document.execCommand('copy')) resolve();
        else reject(new Error('execCommand copy failed'));
      } catch (err) {
        reject(err);
      } finally {
        ta.remove();
      }
    });
  }

  // Lấy element thực sự được trỏ tới, xuyên qua Shadow DOM.
  // Ở document, e.target bị "retarget" về shadow host nên phải dùng composedPath()[0].
  function eventTarget(e) {
    if (e.composedPath) {
      const path = e.composedPath();
      if (path && path.length && isElement(path[0])) return path[0];
    }
    return isElement(e.target) ? e.target : null;
  }

  // ==========================================
  // 🟢 CHẾ ĐỘ CƠ BẢN: Mô phỏng Chrome DevTools
  // ==========================================
  // Chrome: ưu tiên ID gần nhất, sau đó đi xuống bằng tag + nth-child hoặc class
  function getBasicSelector(el) {
    if (!isElement(el)) return null;
    if (el === el.ownerDocument.body) return 'body';
    if (el === el.ownerDocument.documentElement) return 'html';

    // Nếu chính element có ID, Chrome dùng luôn #id
    if (el.id) return `#${CSS.escape(el.id)}`;

    const parent = el.parentElement;
    if (!parent) return el.tagName.toLowerCase();

    // Đếm vị trí của el trong parent (tính cả các node element)
    let index = 1;
    let sibling = el;
    while ((sibling = sibling.previousElementSibling)) {
      index++;
    }

    const tag = el.tagName.toLowerCase();
    const parentSelector = getBasicSelector(parent);

    // Chrome thường dùng class nếu có class "có vẻ ổn định", ngược lại dùng nth-child
    // Ở đây mô phỏng bằng cách: nếu có class và class đó không chứa ký tự đặc biệt -> dùng class
    const stableClass = Array.from(el.classList).find(c =>
      /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(c) && c.length < 30
    );
    if (stableClass) {
      return `${parentSelector} > ${tag}.${stableClass}`;
    }
    return `${parentSelector} > ${tag}:nth-child(${index})`;
  }

  // Chrome XPath: /html/body/div[2]/div[1]/button
  function getBasicXPath(el) {
    if (el.id) return `//*[@id=${xpathLiteral(el.id)}]`;
    if (el === el.ownerDocument.body) return '/html/body';
    if (el === el.ownerDocument.documentElement) return '/html';
    const parent = el.parentElement;
    if (!parent) return '';
    let ix = 0;
    let siblings = parent.childNodes;
    for (let i = 0; i < siblings.length; i++) {
      let sibling = siblings[i];
      if (sibling === el) {
        return getBasicXPath(parent) + '/' + el.tagName.toLowerCase() + '[' + (ix + 1) + ']';
      }
      if (sibling.nodeType === 1 && sibling.tagName === el.tagName) ix++;
    }
    return '';
  }

  // ==========================================
  // 🔵 CHẾ ĐỘ NÂNG CAO: Strategy Chain + Filter
  // ==========================================
  // Tham khảo: stable-selector, @amplitude/element-selector, @medv/finder
  // Thứ tự ưu tiên: data-testid > aria-label > role > ID tĩnh > cấu trúc nth-of-type

  // Regex phát hiện class/id động phổ biến
  const DYNAMIC_PATTERNS = [
    /^css-/,                // Emotion / CSS Modules
    /^sc-/,                 // Styled Components
    /^Mui[A-Z]/,            // Material UI
    /^ant-/,                // Ant Design
    /^el-/,                 // Element UI
    /^v-/,                  // Vue scoped
    /^swiper-/,             // Swiper
    /^radix-/,              // Radix UI
    /^:r[0-9a-z]+:/,        // React useId
    /[a-f0-9]{8,}/,         // Hash dài (Webpack, Vite)
    /^[0-9]/,               // Bắt đầu bằng số (id không hợp lệ)
    /^--/,                  // CSS custom property (giữ BEM modifier dạng btn--primary)
  ];

  // Phát hiện utility class kiểu Tailwind (dễ vỡ khi chỉnh layout/spacing)
  const UTILITY_EXACT_RE = /^(?:flex|grid|block|inline|inline-block|inline-flex|hidden|relative|absolute|fixed|sticky|static|truncate|sr-only|container|mx-auto|my-auto)$/;
  const UTILITY_PREFIX_RE = /^(?:p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|gap|space-x|space-y|w|h|min-w|max-w|min-h|max-h|text|font|leading|tracking|bg|border|rounded|shadow|opacity|z|top|right|bottom|left|inset|items|justify|self|content|place|col|row|order|grow|shrink|basis|overflow|cursor|select|pointer-events|transition|duration|ease|scale|rotate|translate|ring|outline|divide|fill|stroke)-/;

  function isUtilityClass(cls) {
    if (!cls) return false;
    if (/[:\[\]/]/.test(cls)) return true;
    return UTILITY_EXACT_RE.test(cls) || UTILITY_PREFIX_RE.test(cls);
  }

  function isDynamic(str) {
    if (!str) return true;
    return DYNAMIC_PATTERNS.some(re => re.test(str));
  }

  // Lấy selector nâng cao cho một element (không đệ quy lên cha)
  function getAdvancedSelfSelector(el) {
    const tag = el.tagName.toLowerCase();

    // 1. data-testid / data-test
    if (getData(el, 'testid')) return `[data-testid="${cssAttrValue(getData(el, 'testid'))}"]`;
    if (getData(el, 'test')) return `[data-test="${cssAttrValue(getData(el, 'test'))}"]`;

    // 2. aria-label
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel && ariaLabel.length < 60) {
      return `${tag}[aria-label="${cssAttrValue(ariaLabel)}"]`;
    }

    // 3. role (chỉ dùng nếu role cụ thể, không phải generic)
    const role = el.getAttribute('role');
    if (role && !['generic', 'presentation', 'none'].includes(role)) {
      return `${tag}[role="${cssAttrValue(role)}"]`;
    }

    // 4. name (form elements)
    if (el.name && !isDynamic(el.name)) {
      return `${tag}[name="${cssAttrValue(el.name)}"]`;
    }

    // 5. ID tĩnh
    if (el.id && !isDynamic(el.id) && !/^\d/.test(el.id)) {
      return `#${CSS.escape(el.id)}`;
    }

    // 6. Class ổn định (lọc bỏ dynamic và utility class)
    const stableClasses = Array.from(el.classList).filter(c => !isDynamic(c) && !isUtilityClass(c) && c.length < 40);
    if (stableClasses.length > 0) {
      return `${tag}.${stableClasses.map(c => CSS.escape(c)).join('.')}`;
    }

    return null; // không tự đứng một mình được
  }

  // Tạo selector nâng cao đầy đủ: thử tự đứng một mình, nếu không unique thì ghép với cha
  function getAdvancedSelector(el, maxDepth = 5) {
    // Thử selector tự thân
    const selfSel = getAdvancedSelfSelector(el);
    if (selfSel) {
      try {
        if (getQueryRoot(el).querySelectorAll(selfSel).length === 1) return selfSel;
      } catch (e) { /* invalid selector, bỏ qua */ }
    }

    // Nếu không unique, đi lên cha
    if (maxDepth <= 0 || !el.parentElement || el === el.ownerDocument.body) {
      return getFallbackStructural(el);
    }

    const parent = el.parentElement;
    const parentSel = getAdvancedSelector(parent, maxDepth - 1);
    if (!parentSel) return getFallbackStructural(el);

    // Thêm bước phân biệt anh em bằng nth-of-type
    const tag = el.tagName.toLowerCase();
    let nth = 1;
    let sib = el;
    while ((sib = sib.previousElementSibling)) {
      if (sib.tagName === el.tagName) nth++;
    }
    const childSel = nth > 1 ? `${tag}:nth-of-type(${nth})` : tag;
    const full = `${parentSel} > ${childSel}`;

    // Kiểm tra unique, nếu không thì dùng fallback cấu trúc
    try {
      if (getQueryRoot(el).querySelectorAll(full).length === 1) return full;
    } catch (e) { /* invalid */ }

    return getFallbackStructural(el);
  }

  // Fallback cuối cùng: đường dẫn cấu trúc thuần túy nhưng dùng nth-of-type
  function getFallbackStructural(el) {
    if (el === el.ownerDocument.body) return 'body';
    if (el.id && !isDynamic(el.id)) return `#${CSS.escape(el.id)}`;

    const parent = el.parentElement;
    if (!parent) return el.tagName.toLowerCase();

    const tag = el.tagName.toLowerCase();
    let nth = 1;
    let sib = el;
    while ((sib = sib.previousElementSibling)) {
      if (sib.tagName === el.tagName) nth++;
    }
    const childSel = nth > 1 ? `${tag}:nth-of-type(${nth})` : tag;
    return `${getFallbackStructural(parent)} > ${childSel}`;
  }

  // XPath nâng cao: ưu tiên data-testid, aria-label, role, ID tĩnh
  function getAdvancedXPath(el) {
    if (getData(el, 'testid')) return `//*[@data-testid=${xpathLiteral(getData(el, 'testid'))}]`;
    if (getData(el, 'test')) return `//*[@data-test=${xpathLiteral(getData(el, 'test'))}]`;
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel && ariaLabel.length < 60) {
      return `//${el.tagName.toLowerCase()}[@aria-label=${xpathLiteral(ariaLabel)}]`;
    }
    const role = el.getAttribute('role');
    if (role && !['generic', 'presentation', 'none'].includes(role)) {
      return `//${el.tagName.toLowerCase()}[@role=${xpathLiteral(role)}]`;
    }
    if (el.id && !isDynamic(el.id) && !/^\d/.test(el.id)) {
      return `//*[@id=${xpathLiteral(el.id)}]`;
    }
    // Fallback structural với nth-of-type
    return getFallbackStructuralXPath(el);
  }

  function getFallbackStructuralXPath(el) {
    if (el === el.ownerDocument.body) return '/html/body';
    if (el.id && !isDynamic(el.id)) return `//*[@id=${xpathLiteral(el.id)}]`;
    const parent = el.parentElement;
    if (!parent) return '';
    let nth = 1;
    let sib = el;
    while ((sib = sib.previousElementSibling)) {
      if (sib.tagName === el.tagName) nth++;
    }
    const tag = el.tagName.toLowerCase();
    return getFallbackStructuralXPath(parent) + '/' + tag + (nth > 1 ? `[${nth}]` : '');
  }

  // ==========================================
  // 🟣 CHẾ ĐỘ BỀN VỮNG (DURABLE) — locator tái sử dụng cho RPA
  // ==========================================
  // Sinh nhiều ứng viên locator, chấm điểm theo độ bền rồi chọn locator ít phụ
  // thuộc vào trạng thái runtime (id/class động, thứ tự DOM).
  // Tham khảo khuyến nghị của UiPath / Power Automate Desktop: ưu tiên thuộc tính
  // định danh ổn định, tránh idx / nth-child / XPath tuyệt đối.

  const GENERIC_ROLES = ['generic', 'presentation', 'none', 'null'];

  // Trọng số cơ bản theo "chiến lược" nhận diện
  const STRATEGY_WEIGHT = {
    'data-testid': 100, 'data-test': 98, 'data-qa': 98, 'data-cy': 98,
    'id': 92, 'role-name': 91, 'label': 88, 'aria-label': 86, 'combined': 85, 'name': 84, 'role': 80,
    'placeholder': 82, 'text': 68, 'class': 64, 'anchored-path': 54, 'structural': 26, 'absolute': 12
  };

  // Escape giá trị khi đặt trong attribute selector dạng "..."
  function cssAttrValue(str) {
    return String(str)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\r/g, '\\d ')
      .replace(/\n/g, '\\a ');
  }

  function normText(str) {
    return (str || '').replace(/\s+/g, ' ').trim();
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Vùng truy vấn: document, Shadow root, hoặc document của iframe cùng origin
  function getQueryRoot(el) {
    const root = el && el.getRootNode ? el.getRootNode() : null;
    if (!root) return document;
    if (root.nodeType === 11) return root;   // Shadow root
    if (root.nodeType === 9) return root;    // Document (kể cả document bên trong iframe)
    return document;
  }

  function countCss(sel, root) {
    if (!sel) return -1;
    try { return (root || document).querySelectorAll(sel).length; } catch (e) { return -1; }
  }

  function countXPath(xp, root) {
    if (!xp) return -1;
    // XPath chuẩn trình duyệt (document.evaluate) không truy vấn được bên trong ShadowRoot
    if (root && root.nodeType === 11) return -1;
    const doc = (root && root.nodeType === 9) ? root
      : (root && root.ownerDocument ? root.ownerDocument : document);
    try {
      const res = doc.evaluate(xp, doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      return res.snapshotLength;
    } catch (e) { return -1; }
  }

  // Lấy text riêng của <label>, bỏ qua nội dung bên trong form control con (vd: <option> của <select>)
  function getLabelOwnText(labelEl) {
    if (!labelEl) return '';
    const SKIP_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'OPTION']);
    let acc = '';
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) { acc += node.textContent; return; }
      if (node.nodeType === 1) {
        if (SKIP_TAGS.has(node.tagName)) return;
        for (const child of node.childNodes) walk(child);
      }
    };
    walk(labelEl);
    return normText(acc);
  }

  // Tên truy cập được (accessible name) rút gọn — dùng làm neo text
  function getAccessibleName(el) {
    const aria = normText(el.getAttribute('aria-label'));
    if (aria) return aria;

    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const root = getQueryRoot(el);
      const parts = labelledby.trim().split(/\s+/).map(id => {
        if (!id) return '';
        const ref = root.getElementById ? root.getElementById(id)
          : root.querySelector('#' + CSS.escape(id));
        return ref ? normText(ref.textContent) : '';
      }).filter(Boolean);
      if (parts.length) return parts.join(' ');
    }

    if (el.tagName === 'IMG') {
      const alt = normText(el.getAttribute('alt'));
      if (alt) return alt;
    }
    if (el.tagName === 'INPUT' && ['submit', 'button', 'reset'].includes(el.type)) {
      const val = normText(el.value);
      if (val) return val;
    }
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) {
      const lbl = getLabelText(el);
      if (lbl) return lbl;
      return '';
    }

    // Text ngắn của chính element (bỏ qua khi là text của cả cây lớn)
    const text = normText(el.textContent);
    if (text && text.length <= 40) return text;
    return '';
  }

  // Role ngầm định theo thẻ (xấp xỉ ARIA implicit role) — phục vụ getByRole
  function getImplicitRole(el) {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName;
    if (tag === 'BUTTON') return 'button';
    if (tag === 'A' && el.hasAttribute('href')) return 'link';
    if (tag === 'SELECT') return 'combobox';
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'IMG') return 'img';
    if (/^H[1-6]$/.test(tag)) return 'heading';
    if (tag === 'TR') return 'row';
    if (tag === 'TD') return 'cell';
    if (tag === 'TH') return 'columnheader';
    if (tag === 'LI') return 'listitem';
    if (tag === 'NAV') return 'navigation';
    if (tag === 'MAIN') return 'main';
    if (tag === 'DIALOG') return 'dialog';
    if (tag === 'TABLE') return 'table';
    if (tag === 'OPTION') return 'option';
    if (tag === 'INPUT') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'password' || type === 'hidden') return null;
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (['submit', 'button', 'reset', 'image'].includes(type)) return 'button';
      if (type === 'search') return 'searchbox';
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      return 'textbox';
    }
    return null;
  }

  // Nhãn form liên kết với control (label for=... hoặc label bao ngoài)
  function getLabelText(el) {
    const root = getQueryRoot(el);
    if (el.id) {
      const lbl = root.querySelector(`label[for="${cssAttrValue(el.id)}"]`);
      if (lbl) { const t = getLabelOwnText(lbl); if (t) return t; }
    }
    const wrap = el.closest('label');
    if (wrap) { const t = getLabelOwnText(wrap); if (t) return t; }
    return '';
  }

  const ROLE_SELECTOR_MAP = {
    button: 'button, input[type="button"], input[type="submit"], input[type="reset"], input[type="image"]',
    link: 'a[href]',
    textbox: 'textarea, input:not([type]), input[type="text"], input[type="email"], input[type="tel"], input[type="url"]',
    checkbox: 'input[type="checkbox"]',
    radio: 'input[type="radio"]',
    combobox: 'select',
    heading: 'h1, h2, h3, h4, h5, h6',
    img: 'img',
    searchbox: 'input[type="search"]',
    slider: 'input[type="range"]',
    spinbutton: 'input[type="number"]',
    row: 'tr',
    cell: 'td',
    columnheader: 'th',
    listitem: 'li',
    navigation: 'nav',
    main: 'main',
    dialog: 'dialog',
    table: 'table',
    option: 'option'
  };

  function getRoleCandidateNodes(root, role) {
    const r = root || document;
    const baseSel = ROLE_SELECTOR_MAP[role];
    const explicitSel = `[role="${cssAttrValue(role)}"]`;
    const sel = baseSel ? `${baseSel}, ${explicitSel}` : '*';
    try { return r.querySelectorAll(sel); } catch (e) { return r.querySelectorAll('*'); }
  }

  // Đếm element khớp role (+ tên truy cập) — dùng để tự kiểm chứng getByRole
  function countByRole(root, role, name) {
    let n = 0;
    getRoleCandidateNodes(root, role).forEach(node => {
      if (getImplicitRole(node) !== role) return;
      if (name && getAccessibleName(node) !== name) return;
      n++;
    });
    return n;
  }

  // Kiểm tra có phần tử khác cùng role chứa `name` dưới dạng substring (Playwright mặc định match substring)
  function hasRoleSubstringConflict(root, role, name) {
    if (!name) return false;
    const lower = name.toLowerCase();
    let count = 0;
    const nodes = getRoleCandidateNodes(root, role);
    for (const node of nodes) {
      if (getImplicitRole(node) !== role) continue;
      const acc = getAccessibleName(node);
      if (acc && acc.toLowerCase().includes(lower)) {
        count++;
        if (count > 1) return true;
      }
    }
    return false;
  }

  // Đếm control có nhãn form khớp — dùng để tự kiểm chứng getByLabel
  function countByLabel(root, text) {
    const r = root || document;
    let n = 0;
    r.querySelectorAll('input, textarea, select').forEach(node => {
      if (getLabelText(node) === text) n++;
    });
    return n;
  }

  // Đếm phần tử "sâu nhất" khớp đúng text (xấp xỉ hành vi getByText của Playwright).
  // Bỏ qua khi trang quá lớn để tránh quét tốn thời gian.
  function countExactText(root, text) {
    const r = root || document;
    const all = r.querySelectorAll('*');
    if (all.length > 4000) return -1;
    let n = 0;
    for (const node of all) {
      if (normText(node.textContent) !== text) continue;
      let deepest = true;
      for (const child of node.children) {
        if (normText(child.textContent) === text) { deepest = false; break; }
      }
      if (deepest) n++;
    }
    return n;
  }

  // Kiểm tra có phần tử sâu nhất nào khác chứa `text` theo kiểu substring không
  function hasTextSubstringConflict(root, text) {
    if (!text) return false;
    const r = root || document;
    const all = r.querySelectorAll('*');
    if (all.length > 4000) return false;
    const lower = text.toLowerCase();
    let n = 0;
    for (const node of all) {
      const t = normText(node.textContent);
      if (!t || !t.toLowerCase().includes(lower)) continue;
      let deepest = true;
      for (const child of node.children) {
        if (normText(child.textContent).toLowerCase().includes(lower)) { deepest = false; break; }
      }
      if (deepest) {
        n++;
        if (n > 1) return true;
      }
    }
    return false;
  }

  // Chuỗi prefix Playwright cho element nằm trong iframe cùng origin
  function getFrameLocatorPrefix(el) {
    let win = el && el.ownerDocument && el.ownerDocument.defaultView;
    const chain = [];
    while (win && win !== window && win.frameElement) {
      const fr = win.frameElement;
      let sel = 'iframe';
      if (fr.dataset && fr.dataset.testid) {
        sel = `[data-testid="${cssAttrValue(fr.dataset.testid)}"]`;
      } else if (fr.id && !isDynamic(fr.id)) {
        sel = `#${CSS.escape(fr.id)}`;
      } else if (fr.getAttribute('name') && !isDynamic(fr.getAttribute('name'))) {
        sel = `iframe[name="${cssAttrValue(fr.getAttribute('name'))}"]`;
      } else if (fr.getAttribute('title')) {
        sel = `iframe[title="${cssAttrValue(fr.getAttribute('title'))}"]`;
      }
      chain.unshift(`.frameLocator(${quoteString(sel)})`);
      win = win.parent;
    }
    return 'page' + chain.join('');
  }

  // Lấy tên & giá trị thuộc tính custom đầu tiên đang có trên element
  function getFirstCustomTestAttr(el) {
    for (const attr of customTestAttrs) {
      const val = el.getAttribute && el.getAttribute(attr);
      if (val) return { name: attr, value: val };
    }
    return null;
  }

  // Tìm tổ tiên gần nhất có định danh ổn định & duy nhất — dùng làm neo cho locator tương đối
  function findAncestorAnchor(el, maxDepth = 4) {
    const root = getQueryRoot(el);
    const docRoot = el.ownerDocument.documentElement;
    const prefix = getFrameLocatorPrefix(el);
    let node = el.parentElement;
    let depth = 0;
    while (node && node !== docRoot && depth < maxDepth) {
      if (getData(node, 'testid')) {
        const sel = `[data-testid="${cssAttrValue(getData(node, 'testid'))}"]`;
        if (countCss(sel, root) === 1) {
          return { node, expr: `${prefix}.getByTestId(${quoteString(getData(node, 'testid'))})` };
        }
      }
      const custom = getFirstCustomTestAttr(node);
      if (custom) {
        const sel = `[${custom.name}="${cssAttrValue(custom.value)}"]`;
        if (countCss(sel, root) === 1) {
          return { node, expr: `${prefix}.locator(${quoteString(sel)})` };
        }
      }
      if (node.id && !isDynamic(node.id)) {
        if (countCss(`#${CSS.escape(node.id)}`, root) === 1) {
          return { node, expr: `${prefix}.locator(${quoteString('#' + CSS.escape(node.id))})` };
        }
      }
      node = node.parentElement;
      depth++;
    }
    return null;
  }

  // Locator tương đối: neo vào tổ tiên rồi trỏ tới element con (chỉ nhận khi duy nhất trong neo)
  function buildRelativeSemanticCandidates(el) {
    const anchor = findAncestorAnchor(el);
    if (!anchor) return [];
    const node = anchor.node;
    const expr = anchor.expr;
    const out = [];
    const push = (value, strategy, matches) => {
      if (value && matches === 1 && !out.some(c => c.value === value)) {
        out.push({ value, strategy, matches });
      }
    };

    const role = getImplicitRole(el);
    const name = getAccessibleName(el);
    if (role && !GENERIC_ROLES.includes(role)) {
      if (name) {
        const exactSuffix = hasRoleSubstringConflict(node, role, name) ? ', exact: true' : '';
        push(`${expr}.getByRole(${quoteString(role)}, { name: ${quoteString(name)}${exactSuffix} })`, 'role-name', countByRole(node, role, name));
      } else {
        const roleOnly = countByRole(node, role, '');
        if (roleOnly === 1) push(`${expr}.getByRole(${quoteString(role)})`, 'role', roleOnly);
      }
    }

    const label = getLabelText(el);
    if (label && label.length <= 60) {
      push(`${expr}.getByLabel(${quoteString(label)})`, 'label', countByLabel(node, label));
    }

    const ph = el.getAttribute('placeholder');
    if (ph) {
      push(`${expr}.getByPlaceholder(${quoteString(ph)})`, 'placeholder',
        countCss(`[placeholder="${cssAttrValue(ph)}"]`, node));
    }

    if (name && name.length <= 40) {
      const exactArg = hasTextSubstringConflict(node, name) ? ', { exact: true }' : '';
      push(`${expr}.getByText(${quoteString(name)}${exactArg})`, 'text', countExactText(node, name));
    }

    return out;
  }

  // Ứng viên locator ngữ nghĩa dạng Playwright (kèm số match đã kiểm chứng)
  function buildSemanticCandidates(el) {
    const root = getQueryRoot(el);
    const prefix = getFrameLocatorPrefix(el);
    const out = [];
    const push = (value, strategy, matches) => {
      if (value && matches > 0 && !out.some(c => c.value === value)) {
        out.push({ value, strategy, matches });
      }
    };

    // getByTestId — Playwright mặc định trỏ tới data-testid
    if (getData(el, 'testid')) {
      push(`${prefix}.getByTestId(${quoteString(getData(el, 'testid'))})`, 'data-testid',
        countCss(`[data-testid="${cssAttrValue(getData(el, 'testid'))}"]`, root));
    }

    const role = getImplicitRole(el);
    const name = getAccessibleName(el);
    if (role && !GENERIC_ROLES.includes(role)) {
      if (name) {
        const exactSuffix = hasRoleSubstringConflict(root, role, name) ? ', exact: true' : '';
        push(`${prefix}.getByRole(${quoteString(role)}, { name: ${quoteString(name)}${exactSuffix} })`, 'role-name', countByRole(root, role, name));
      } else {
        const roleOnly = countByRole(root, role, '');
        if (roleOnly === 1) push(`${prefix}.getByRole(${quoteString(role)})`, 'role', roleOnly);
      }
    }

    const label = getLabelText(el);
    if (label && label.length <= 60) {
      push(`${prefix}.getByLabel(${quoteString(label)})`, 'label', countByLabel(root, label));
    }

    const ph = el.getAttribute('placeholder');
    if (ph) {
      push(`${prefix}.getByPlaceholder(${quoteString(ph)})`, 'placeholder',
        countCss(`[placeholder="${cssAttrValue(ph)}"]`, root));
    }

    if (name && name.length <= 40) {
      const exactArg = hasTextSubstringConflict(root, name) ? ', { exact: true }' : '';
      push(`${prefix}.getByText(${quoteString(name)}${exactArg})`, 'text', countExactText(root, name));
    }

    // Bổ sung locator tương đối (neo tổ tiên) — dùng khi element không tự định danh được
    buildRelativeSemanticCandidates(el).forEach(c => {
      if (!out.some(o => o.value === c.value)) out.push(c);
    });

    return out;
  }

  // Anchor CSS mạnh nhất có thể đứng một mình
  function getStrongCssAnchor(el) {
    if (getData(el, 'testid')) return `[data-testid="${cssAttrValue(getData(el, 'testid'))}"]`;
    if (getData(el, 'test')) return `[data-test="${cssAttrValue(getData(el, 'test'))}"]`;
    if (getData(el, 'qa')) return `[data-qa="${cssAttrValue(getData(el, 'qa'))}"]`;
    if (getData(el, 'cy')) return `[data-cy="${cssAttrValue(getData(el, 'cy'))}"]`;
    const custom = getFirstCustomTestAttr(el);
    if (custom) return `[${custom.name}="${cssAttrValue(custom.value)}"]`;
    if (el.id && !isDynamic(el.id)) return `#${CSS.escape(el.id)}`;
    const aria = el.getAttribute('aria-label');
    if (aria && aria.length < 60) return `${el.tagName.toLowerCase()}[aria-label="${cssAttrValue(aria)}"]`;
    return null;
  }

  // Đường dẫn CSS tương đối từ tổ tiên -> element
  function relativeCssFrom(ancestor, el) {
    if (ancestor === el) return '';
    const parent = el.parentElement;
    if (!parent) return '';
    const tag = el.tagName.toLowerCase();
    const sameTagCount = Array.from(parent.children).filter(c => c.tagName === el.tagName).length;
    let part = tag;
    if (sameTagCount > 1) {
      let nth = 1, sib = el;
      while ((sib = sib.previousElementSibling)) if (sib.tagName === el.tagName) nth++;
      part = `${tag}:nth-of-type(${nth})`;
    }
    const up = relativeCssFrom(ancestor, parent);
    return up ? `${up} > ${part}` : part;
  }

  // Neo đường dẫn CSS vào tổ tiên gần nhất có định danh ổn định & duy nhất
  function getAnchoredCssPath(el, maxDepth = 6) {
    let node = el.parentElement;
    let depth = 1;
    const docRoot = el.ownerDocument.documentElement;
    const root = getQueryRoot(el);
    const tag = el.tagName.toLowerCase();
    const selfParts = [];
    const aria = el.getAttribute('aria-label');
    if (aria && aria.length < 60) selfParts.push(`${tag}[aria-label="${cssAttrValue(aria)}"]`);
    if (el.name && !isDynamic(el.name)) selfParts.push(`${tag}[name="${cssAttrValue(el.name)}"]`);
    const ph = el.getAttribute('placeholder');
    if (ph && ph.length < 60) selfParts.push(`${tag}[placeholder="${cssAttrValue(ph)}"]`);
    const role = el.getAttribute('role');
    if (role && !GENERIC_ROLES.includes(role)) selfParts.push(`${tag}[role="${cssAttrValue(role)}"]`);
    Array.from(el.attributes || []).forEach(a => {
      if (a.name.startsWith('data-') && a.value && a.value.length < 40) {
        selfParts.push(`${tag}[${a.name}="${cssAttrValue(a.value)}"]`);
      }
    });
    const stableClasses = Array.from(el.classList).filter(c => !isDynamic(c) && !isUtilityClass(c) && c.length < 40).slice(0, 3);
    if (stableClasses.length) selfParts.push(`${tag}.${stableClasses.map(c => CSS.escape(c)).join('.')}`);

    while (node && node !== docRoot && depth <= maxDepth) {
      const anchor = getStrongCssAnchor(node);
      if (anchor && countCss(anchor, root) === 1) {
        for (const sp of selfParts) {
          const semanticDesc = `${anchor} ${sp}`;
          if (countCss(semanticDesc, root) === 1) return semanticDesc;
        }
        const rel = relativeCssFrom(node, el);
        if (rel) return `${anchor} > ${rel}`;
      }
      node = node.parentElement;
      depth++;
    }
    return null;
  }

  // Các bước XPath tương đối từ tổ tiên -> element
  function xpathStepsFrom(ancestor, el) {
    const steps = [];
    let node = el;
    while (node && node !== ancestor) {
      const parent = node.parentElement;
      if (!parent) return null;
      const tag = node.tagName.toLowerCase();
      const sameTagCount = Array.from(parent.children).filter(c => c.tagName === node.tagName).length;
      if (sameTagCount > 1) {
        let nth = 1, sib = node;
        while ((sib = sib.previousElementSibling)) if (sib.tagName === node.tagName) nth++;
        steps.unshift(`${tag}[${nth}]`);
      } else {
        steps.unshift(tag);
      }
      node = parent;
    }
    return node === ancestor ? steps.join('/') : null;
  }

  function getAnchoredXPathPath(el, maxDepth = 6) {
    const root = getQueryRoot(el);
    if (root && root.nodeType === 11) return null;
    let node = el.parentElement;
    let depth = 1;
    const docRoot = el.ownerDocument.documentElement;
    const tag = el.tagName.toLowerCase();
    const selfPreds = [];
    const aria = el.getAttribute('aria-label');
    if (aria && aria.length < 60) selfPreds.push(`//${tag}[@aria-label=${xpathLiteral(aria)}]`);
    if (el.name && !isDynamic(el.name)) selfPreds.push(`//${tag}[@name=${xpathLiteral(el.name)}]`);
    const accName = getAccessibleName(el);
    if (accName && accName.length <= 40) selfPreds.push(`//${tag}[normalize-space()=${xpathLiteral(accName)}]`);

    while (node && node !== docRoot && depth <= maxDepth) {
      let anchor = null;
      if (node.id && !isDynamic(node.id)) anchor = `//*[@id=${xpathLiteral(node.id)}]`;
      else if (getData(node, 'testid')) anchor = `//*[@data-testid=${xpathLiteral(getData(node, 'testid'))}]`;
      else if (getData(node, 'test')) anchor = `//*[@data-test=${xpathLiteral(getData(node, 'test'))}]`;
      else if (getData(node, 'qa')) anchor = `//*[@data-qa=${xpathLiteral(getData(node, 'qa'))}]`;
      else if (getData(node, 'cy')) anchor = `//*[@data-cy=${xpathLiteral(getData(node, 'cy'))}]`;
      else {
        const custom = getFirstCustomTestAttr(node);
        if (custom) anchor = `//*[@${custom.name}=${xpathLiteral(custom.value)}]`;
      }
      if (anchor && countXPath(anchor, root) === 1) {
        for (const pred of selfPreds) {
          const semanticXp = `${anchor}${pred}`;
          if (countXPath(semanticXp, root) === 1) return semanticXp;
        }
        const steps = xpathStepsFrom(node, el);
        if (steps) return `${anchor}/${steps}`;
      }
      node = node.parentElement;
      depth++;
    }
    return null;
  }

  // Danh sách ứng viên CSS (chưa chấm điểm)
  function buildCssCandidates(el) {
    const tag = el.tagName.toLowerCase();
    const out = [];
    const push = (value, strategy) => {
      if (value && !out.some(c => c.value === value)) out.push({ value, strategy });
    };

    if (getData(el, 'testid')) push(`[data-testid="${cssAttrValue(getData(el, 'testid'))}"]`, 'data-testid');
    if (getData(el, 'test')) push(`[data-test="${cssAttrValue(getData(el, 'test'))}"]`, 'data-test');
    if (getData(el, 'qa')) push(`[data-qa="${cssAttrValue(getData(el, 'qa'))}"]`, 'data-qa');
    if (getData(el, 'cy')) push(`[data-cy="${cssAttrValue(getData(el, 'cy'))}"]`, 'data-cy');
    customTestAttrs.forEach(attr => {
      const v = el.getAttribute && el.getAttribute(attr);
      if (v) push(`[${attr}="${cssAttrValue(v)}"]`, 'data-test');
    });

    const aria = el.getAttribute('aria-label');
    if (aria && aria.length < 60) push(`${tag}[aria-label="${cssAttrValue(aria)}"]`, 'aria-label');

    const role = el.getAttribute('role');
    if (role && !GENERIC_ROLES.includes(role)) push(`${tag}[role="${cssAttrValue(role)}"]`, 'role');

    if (el.name && !isDynamic(el.name)) push(`${tag}[name="${cssAttrValue(el.name)}"]`, 'name');

    if (el.id && !isDynamic(el.id)) push(`#${CSS.escape(el.id)}`, 'id');

    const stableClasses = Array.from(el.classList)
      .filter(c => !isDynamic(c) && !isUtilityClass(c) && c.length < 40)
      .slice(0, 3);
    if (stableClasses.length) push(`${tag}.${stableClasses.map(c => CSS.escape(c)).join('.')}`, 'class');

    const combinedList = getCombinedAttrList(el);
    if (combinedList) {
      push(tag + combinedList.map(a => `[${a.name}="${cssAttrValue(a.value)}"]`).join(''), 'combined');
    }

    const anchored = getAnchoredCssPath(el);
    if (anchored) push(anchored, 'anchored-path');

    const structural = getFallbackStructural(el);
    if (structural) push(structural, 'structural');

    return out;
  }

  // Danh sách ứng viên XPath (chưa chấm điểm)
  function buildXPathCandidates(el) {
    // Trong Shadow DOM, document.evaluate không truy vấn được nên bỏ qua ứng viên XPath
    if (getQueryRoot(el).nodeType === 11) return [];
    const tag = el.tagName.toLowerCase();
    const out = [];
    const push = (value, strategy) => {
      if (value && !out.some(c => c.value === value)) out.push({ value, strategy });
    };

    if (getData(el, 'testid')) push(`//*[@data-testid=${xpathLiteral(getData(el, 'testid'))}]`, 'data-testid');
    if (getData(el, 'test')) push(`//*[@data-test=${xpathLiteral(getData(el, 'test'))}]`, 'data-test');
    if (getData(el, 'qa')) push(`//*[@data-qa=${xpathLiteral(getData(el, 'qa'))}]`, 'data-qa');
    if (getData(el, 'cy')) push(`//*[@data-cy=${xpathLiteral(getData(el, 'cy'))}]`, 'data-cy');
    customTestAttrs.forEach(attr => {
      const v = el.getAttribute && el.getAttribute(attr);
      if (v) push(`//*[@${attr}=${xpathLiteral(v)}]`, 'data-test');
    });

    const aria = el.getAttribute('aria-label');
    if (aria && aria.length < 60) push(`//${tag}[@aria-label=${xpathLiteral(aria)}]`, 'aria-label');

    if (el.name && !isDynamic(el.name)) push(`//${tag}[@name=${xpathLiteral(el.name)}]`, 'name');

    if (el.id && !isDynamic(el.id)) push(`//*[@id=${xpathLiteral(el.id)}]`, 'id');

    const accessibleName = getAccessibleName(el);
    if (accessibleName && accessibleName.length <= 40) {
      push(`//${tag}[normalize-space()=${xpathLiteral(accessibleName)}]`, 'text');
    }

    const combinedList = getCombinedAttrList(el);
    if (combinedList) {
      push(`//${tag}[${combinedList.map(a => `@${a.name}=${xpathLiteral(a.value)}`).join(' and ')}]`, 'combined');
    }

    const anchoredXPath = getAnchoredXPathPath(el);
    if (anchoredXPath) push(anchoredXPath, 'anchored-path');

    const structural = getFallbackStructuralXPath(el);
    if (structural) push(structural, 'structural');

    return out;
  }

  // Chấm điểm độ bền cho một ứng viên (kèm số match thực tế trên DOM)
  // Ứng viên ngữ nghĩa (semantic) đã tính sẵn `matches`; matches = -1 nghĩa là không xác định.
  function scoreCandidate(el, cand, kind) {
    const root = getQueryRoot(el);
    const matches = typeof cand.matches === 'number'
      ? cand.matches
      : (kind === 'css' ? countCss(cand.value, root) : countXPath(cand.value, root));
    let score = STRATEGY_WEIGHT[cand.strategy] != null ? STRATEGY_WEIGHT[cand.strategy] : 50;

    if (matches === 1) score += 6;
    else if (matches > 1) score -= 25;
    else if (matches === 0) score = -1;
    else if (matches !== -1) score -= 5;

    if (/:nth-(child|of-type)\(/.test(cand.value) || /\[\d+\]/.test(cand.value)) score -= 8;
    if (cand.strategy === 'structural' || cand.strategy === 'absolute') score -= 6;

    return { kind, strategy: cand.strategy, value: cand.value, matches, score: Math.max(0, Math.min(100, score)) };
  }

  function gradeFromScore(score) {
    if (score >= 90) return { key: 'high', label: t('grade_high') };
    if (score >= 65) return { key: 'medium', label: t('grade_medium') };
    return { key: 'low', label: t('grade_low') };
  }

  // Tìm tổ hợp 1-2 thuộc tính ổn định của element khớp duy nhất 1 element trên root
  function getCombinedAttrList(el) {
    const root = getQueryRoot(el);
    const tag = el.tagName.toLowerCase();
    const attrs = [];
    const pushAttr = (name) => {
      if (attrs.some(a => a.name === name)) return;
      const value = el.getAttribute(name);
      if (!value || value.length > 40 || /[\r\n]/.test(value)) return;
      attrs.push({ name, value });
    };
    [...customTestAttrs, 'data-testid', 'data-test', 'data-qa', 'data-cy', 'data-icon', 'data-prefix', 'name', 'aria-label', 'placeholder', 'role', 'type']
      .forEach(pushAttr);
    Array.from(el.attributes || []).forEach(a => { if (a.name.startsWith('data-')) pushAttr(a.name); });

    const toSelector = (list) => tag + list
      .map(a => `[${a.name}="${cssAttrValue(a.value)}"]`).join('');

    for (const attr of attrs) {
      if (countCss(toSelector([attr]), root) === 1) return [attr];
    }
    for (let i = 0; i < attrs.length; i++) {
      for (let j = i + 1; j < attrs.length; j++) {
        if (countCss(toSelector([attrs[i], attrs[j]]), root) === 1) return [attrs[i], attrs[j]];
      }
    }
    return null;
  }

  // Gợi ý locator kết hợp cụ thể: ghép thuộc tính ổn định của element, nhận tổ hợp đầu tiên khớp duy nhất
  function getCombinedSuggestion(el) {
    const list = getCombinedAttrList(el);
    if (!list) return null;
    return el.tagName.toLowerCase() + list.map(a => `[${a.name}="${cssAttrValue(a.value)}"]`).join('');
  }

  function buildWarnings(el, bestCss, bestXPath) {
    const warnings = [];
    const combined = getCombinedSuggestion(el);
    const rootNode = el.getRootNode ? el.getRootNode() : null;
    if (rootNode && rootNode.nodeType === 11) {
      warnings.push(t('warn_shadow'));
    } else if (rootNode && rootNode.nodeType === 9 && rootNode !== document) {
      warnings.push(t('warn_iframe'));
    }
    if (bestCss && bestCss.matches > 1) {
      warnings.push(combined
        ? t('warn_multi_css_combined', { n: bestCss.matches, combined })
        : t('warn_multi_css_plain', { n: bestCss.matches }));
    }
    if (bestXPath && bestXPath.matches > 1) {
      warnings.push(combined
        ? t('warn_multi_xpath_combined', { n: bestXPath.matches, combined })
        : t('warn_multi_xpath_plain', { n: bestXPath.matches }));
    }
    if (bestCss && bestCss.strategy === 'structural') warnings.push(t('warn_structural'));
    if (bestCss && /:nth-(child|of-type)\(/.test(bestCss.value)) warnings.push(t('warn_nth'));
    if (el.id && isDynamic(el.id)) warnings.push(t('warn_dynamic_id', { id: el.id }));
    if (!getData(el, 'testid') && !getData(el, 'test') && !getFirstCustomTestAttr(el) && !el.getAttribute('aria-label') && !el.id) {
      const slug = suggestTestId(el);
      warnings.push(combined
        ? t('warn_no_id_with_combined', { slug, combined })
        : t('warn_no_id_plain', { slug }));
    }
    return warnings;
  }

  // Gợi ý thuộc tính định danh ổn định (data-testid) khi element còn thiếu
  function suggestTestId(el) {
    if (getData(el, 'testid') || getData(el, 'test') || getData(el, 'qa') || getData(el, 'cy') || getFirstCustomTestAttr(el)) return null;
    const parts = [];
    const role = getImplicitRole(el);
    if (role) parts.push(role);
    const name = normText(el.getAttribute('aria-label') || getLabelText(el) || getAccessibleName(el));
    if (name) parts.push(name.slice(0, 30));
    let slug = parts.join(' ').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!slug) slug = el.tagName.toLowerCase();
    return slug;
  }

  // Kết quả tổng hợp cho chế độ bền vững
  function getDurableLocators(el) {
    const cssRanked = buildCssCandidates(el)
      .map(c => scoreCandidate(el, c, 'css'))
      .filter(c => c.matches > 0)
      .sort((a, b) => b.score - a.score);
    const xpathRanked = buildXPathCandidates(el)
      .map(c => scoreCandidate(el, c, 'xpath'))
      .filter(c => c.matches > 0)
      .sort((a, b) => b.score - a.score);
    const semanticRanked = buildSemanticCandidates(el)
      .map(c => scoreCandidate(el, c, 'semantic'))
      .filter(c => c.matches > 0)
      .sort((a, b) => b.score - a.score);

    const bestCss = cssRanked[0] || null;
    const bestXPath = xpathRanked[0] || null;
    const bestSemantic = semanticRanked[0] || null;

    // Điểm độ bền = điểm của locator tốt nhất trong tất cả loại (CSS / XPath / ngữ nghĩa)
    const winner = [bestCss, bestXPath, bestSemantic]
      .filter(Boolean)
      .sort((a, b) => b.score - a.score)[0] || null;
    const score = winner ? winner.score : 0;

    return {
      css: bestCss ? bestCss.value : null,
      xpath: bestXPath ? bestXPath.value : null,
      semantic: bestSemantic ? bestSemantic.value : null,
      cssMatches: bestCss ? bestCss.matches : -1,
      xpathMatches: bestXPath ? bestXPath.matches : -1,
      semanticMatches: bestSemantic ? bestSemantic.matches : -1,
      score: Math.max(0, Math.min(100, score)),
      scoreKind: winner ? winner.kind : null,
      scoreStrategy: winner ? winner.strategy : null,
      grade: gradeFromScore(score),
      candidates: [...cssRanked, ...xpathRanked, ...semanticRanked].sort((a, b) => b.score - a.score).slice(0, 8),
      suggestedTestId: suggestTestId(el),
      warnings: buildWarnings(el, bestCss, bestXPath)
    };
  }

  // ==========================================
  // TẠO DỮ LIỆU CHO TAB
  // ==========================================
  function createTabData(el) {
    const durable = getDurableLocators(el);
    return {
      id: 'tab_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      // WeakRef: không giữ mạnh tham chiếu DOM => tránh rò rỉ bộ nhớ với SPA
      elementRef: new WeakRef(el),
      tag: el.tagName.toLowerCase(),
      idAttr: el.id || '',
      // Metadata phục vụ export (giữ lại để dùng được cả khi element bị GC)
      meta: {
        tag: el.tagName.toLowerCase(),
        testid: getData(el, 'testid') || getData(el, 'test') || getData(el, 'qa') || getData(el, 'cy') || '',
        role: el.getAttribute('role') ||
          (el.tagName === 'BUTTON' ? 'button' : (el.tagName === 'A' && el.hasAttribute('href') ? 'link' : '')),
        label: el.getAttribute('aria-label') || '',
        name: el.name || '',
        text: getAccessibleName(el)
      },
      basic: {
        css: getBasicSelector(el),
        xpath: getBasicXPath(el),
        html: el.outerHTML
      },
      durable: {
        css: durable.css,
        xpath: durable.xpath,
        semantic: durable.semantic,
        html: el.outerHTML,
        cssMatches: durable.cssMatches,
        xpathMatches: durable.xpathMatches,
        semanticMatches: durable.semanticMatches,
        score: durable.score,
        scoreKind: durable.scoreKind,
        scoreStrategy: durable.scoreStrategy,
        grade: durable.grade,
        strategy: durable.css
          ? ((durable.candidates.find(c => c.kind === 'css' && c.value === durable.css) || {}).strategy || null)
          : null,
        candidates: durable.candidates,
        suggestedTestId: durable.suggestedTestId,
        warnings: durable.warnings
      }
    };
  }

  function getTabElement(tab) {
    if (!tab || !tab.elementRef) return null;
    return tab.elementRef.deref() || null;
  }

  // ==========================================
  // 🟣 XUẤT LOCATOR CHO CÔNG CỤ RPA
  // ==========================================
  // Power Automate Desktop dùng CSS selector với ký hiệu `>` (đúng dạng durable CSS).
  // UiPath strict selector là "partial selector" cho element, nhận attribute `css-selector`.
  // UI "Xuất cho RPA" đã bỏ khỏi tab Bền vững; engine export giữ trong code để tái sử dụng.

  // Kết quả tự kiểm chứng gần nhất cho tab đang xem (không thuộc state công khai)
  let lastVerify = null;

  // Bọc chuỗi thành literal dùng nháy đơn (JS và Python cùng quy tắc escape)
  function quoteString(str) {
    return "'" + String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  }

  // Bọc chuỗi cho giá trị attribute XML (selector UiPath)
  function quoteXmlAttr(str) {
    return "'" + String(str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/'/g, '&apos;') + "'";
  }

  // Bỏ WeakRef để có thể serialize tab thành JSON
  function serializeTab(tab) {
    const clean = Object.assign({}, tab);
    delete clean.elementRef;
    return clean;
  }

  // Sinh chuỗi export theo đích đã chọn
  function buildExportText(kind, tab) {
    if (!tab) return '';
    const d = tab.durable || {};
    const css = d.css || '';
    const meta = tab.meta || {};
    const tag = (meta.tag || tab.tag || '').toUpperCase();

    switch (kind) {
      case 'css':
        return css;
      case 'xpath':
        return d.xpath || '';
      case 'playwright':
        return css ? `page.locator(${quoteString(css)})` : '';
      case 'playwright-sem':
        return d.semantic || (css ? `page.locator(${quoteString(css)})` : '');
      case 'selenium':
        return css ? `driver.find_element(By.CSS_SELECTOR, ${quoteString(css)})` : '';
      case 'uipath': {
        if (!css) return '';
        const attrs = [`tag=${quoteXmlAttr(tag)}`];
        if (tab.idAttr && !isDynamic(tab.idAttr)) attrs.push(`id=${quoteXmlAttr(tab.idAttr)}`);
        if (meta.text) attrs.push(`aaname=${quoteXmlAttr(meta.text)}`);
        attrs.push(`css-selector=${quoteXmlAttr(css)}`);
        return `<webctrl ${attrs.join(' ')} />`;
      }
      case 'pad':
        return css;
      case 'json-tab':
        return JSON.stringify(serializeTab(tab), null, 2);
      case 'json-all':
        return JSON.stringify(state.tabs.map(serializeTab), null, 2);
      default:
        return '';
    }
  }

  // ==========================================
  // GHI NHỚ PHIÊN (localStorage) — khôi phục tab sau F5
  // ==========================================
  // Chỉ khôi phục khi cùng origin + pathname để tránh lẫn dữ liệu giữa các trang.
  const STORE_KEY = '__locator_inspector_saved__';
  const LEGACY_STORE_KEY = '__master_locator_saved__';
  const STORE_VERSION = 1;

  function pageKey() {
    return location.origin + location.pathname;
  }

  function clampPanelPos(left, top) {
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const maxLeft = Math.max(0, vw - Math.min(host.offsetWidth || 320, 120));
    const maxTop = Math.max(0, vh - Math.min(host.offsetHeight || 120, 60));
    return {
      left: Math.max(0, Math.min(maxLeft, left)),
      top: Math.max(0, Math.min(maxTop, top))
    };
  }

  // Vị trí panel (nếu người dùng đã kéo) để khôi phục cùng phiên
  function readPanelPos() {
    if (!host || !host.style || !host.style.left) return null;
    const left = parseFloat(host.style.left);
    const top = parseFloat(host.style.top);
    if (isNaN(left) || isNaN(top)) return null;
    return { left, top };
  }

  function applyPanelPos(pos) {
    if (!pos || typeof pos.left !== 'number' || typeof pos.top !== 'number') return;
    const clamped = clampPanelPos(pos.left, pos.top);
    host.style.bottom = 'auto';
    host.style.right = 'auto';
    host.style.left = clamped.left + 'px';
    host.style.top = clamped.top + 'px';
  }

  function saveSession() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        version: STORE_VERSION,
        url: pageKey(),
        savedAt: Date.now(),
        exportMode: state.exportMode,
        activeTabId: state.activeTabId,
        panel: readPanelPos(),
        tabs: state.tabs.map(serializeTab)
      }));
    } catch (e) { /* localStorage có thể bị chặn (chế độ riêng tư / sandbox) */ }
  }

  function loadSession() {
    try {
      // Ưu tiên key mới, fallback key cũ (migrate phiên bản trước)
      const raw = localStorage.getItem(STORE_KEY) || localStorage.getItem(LEGACY_STORE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || data.version !== STORE_VERSION || data.url !== pageKey()) return null;
      if (!Array.isArray(data.tabs)) return null;
      return data;
    } catch (e) { return null; }
  }

  function restoreSession() {
    const data = loadSession();
    if (!data) return;
    applyPanelPos(data.panel);
    if (data.tabs.length === 0) return;
    // Tab khôi phục chỉ còn dữ liệu tĩnh, không giữ tham chiếu DOM
    state.tabs = data.tabs.map(t => Object.assign({}, t, { restored: true, elementRef: null }));
    state.activeTabId = state.tabs.some(t => t.id === data.activeTabId)
      ? data.activeTabId
      : (state.tabs[0] ? state.tabs[0].id : null);
    if (data.exportMode === 'basic' || data.exportMode === 'durable') state.exportMode = data.exportMode;
    else state.exportMode = 'durable'; // 'advanced' đã gộp vào 'durable'
    console.log(`${LOG_PREFIX} ${t('log_restored', { n: state.tabs.length })}`);
  }

  // ==========================================
  // QUẢN LÝ TAB & HIGHLIGHT
  // ==========================================
  // Highlight bằng overlay phủ lên element => KHÔNG sửa DOM của trang
  function ensureOverlay() {
    let overlay = document.getElementById(OVERLAY_ID);
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = OVERLAY_ID;
      overlay.style.cssText = [
        'all: initial',
        'position: fixed',
        'pointer-events: none',
        'z-index: 2147483646',
        'border: 2px solid #ff4444',
        'background: rgba(255, 68, 68, 0.12)',
        'box-sizing: border-box',
        'display: none'
      ].join(';');
      const tip = document.createElement('span');
      tip.setAttribute('data-tip', '1');
      tip.style.cssText = [
        'all: initial',
        'position: absolute',
        'left: -2px',
        'top: -22px',
        'background: #1e1e1e',
        'color: #4ade80',
        'border: 1px solid #00c853',
        'border-radius: 4px',
        'padding: 1px 6px',
        'font-family: Consolas, monospace',
        'font-size: 11px',
        'line-height: 16px',
        'white-space: nowrap',
        'pointer-events: none',
        'display: none'
      ].join(';');
      overlay.appendChild(tip);
      document.documentElement.appendChild(overlay);
    }
    return overlay;
  }

  // Multi-overlay preview cho Live Tester và hover ứng viên
  function clearPreviewOverlays() {
    const box = document.getElementById(TEST_OVERLAY_ID);
    if (box) box.remove();
  }

  function showPreviewOverlays(elements, activeIndex = -1) {
    clearPreviewOverlays();
    if (!elements || !elements.length) return;
    const container = document.createElement('div');
    container.id = TEST_OVERLAY_ID;
    container.style.cssText = 'all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483645;';
    const limit = Math.min(elements.length, 50);
    for (let i = 0; i < limit; i++) {
      const el = elements[i];
      if (!el || !el.isConnected || isOwnUI(el)) continue;
      const rect = el.getBoundingClientRect();
      const off = getFrameOffset(el);
      const isFocused = i === activeIndex;
      const item = document.createElement('div');
      item.style.cssText = [
        'all: initial',
        'position: fixed',
        'pointer-events: none',
        'box-sizing: border-box',
        `left: ${rect.left + off.x}px`,
        `top: ${rect.top + off.y}px`,
        `width: ${rect.width}px`,
        `height: ${rect.height}px`,
        isFocused
          ? 'border: 2px solid #007acc; background: rgba(0, 122, 204, 0.22); z-index: 2;'
          : 'border: 2px dashed #fbbf24; background: rgba(251, 191, 36, 0.12);'
      ].join(';');
      container.appendChild(item);
    }
    document.documentElement.appendChild(container);
  }

  // Offset của iframe chứa element (để overlay fixed của document cha bám đúng vị trí)
  function getFrameOffset(el) {
    let x = 0, y = 0;
    let win = el.ownerDocument && el.ownerDocument.defaultView;
    while (win && win.frameElement) {
      const r = win.frameElement.getBoundingClientRect();
      x += r.left; y += r.top;
      win = win.parent;
    }
    return { x, y };
  }

  function formatPickTip(el, rect) {
    const tag = el.tagName.toLowerCase();
    const idPart = el.id ? `#${el.id}` : '';
    let extra = '';
    const tipTestId = getData(el, 'testid');
    if (tipTestId) extra = ` · data-testid="${tipTestId}"`;
    else if (el.getAttribute('role')) extra = ` · role="${el.getAttribute('role')}"`;
    else if (el.getAttribute('aria-label')) extra = ` · aria-label="${el.getAttribute('aria-label').slice(0, 24)}"`;
    const dim = `${Math.round(rect.width)}×${Math.round(rect.height)}`;
    return `<${tag}${idPart}>${extra} · ${dim}`;
  }

  function updateOverlay() {
    const overlay = ensureOverlay();
    const tip = overlay.querySelector('[data-tip]');
    let el = null;
    if (state.pickMode) {
      // Pick mode: overlay bám theo element đang trỏ tới (màu xanh)
      el = state.hoveredElement;
      overlay.style.borderColor = '#00c853';
      overlay.style.background = 'rgba(0, 200, 83, 0.15)';
    } else {
      // Thường: overlay bám theo tab đang xem (màu đỏ)
      const activeTab = state.tabs.find(t => t.id === state.activeTabId);
      el = getTabElement(activeTab);
      overlay.style.borderColor = '#ff4444';
      overlay.style.background = 'rgba(255, 68, 68, 0.12)';
    }
    if (!el || !el.isConnected) {
      overlay.style.display = 'none';
      if (tip) tip.style.display = 'none';
      return;
    }
    const rect = el.getBoundingClientRect();
    const off = getFrameOffset(el);
    const topPx = rect.top + off.y;
    overlay.style.display = 'block';
    overlay.style.left = (rect.left + off.x) + 'px';
    overlay.style.top = topPx + 'px';
    overlay.style.width = rect.width + 'px';
    overlay.style.height = rect.height + 'px';
    if (tip) {
      if (state.pickMode) {
        tip.textContent = formatPickTip(el, rect);
        tip.style.display = 'block';
        tip.style.top = topPx < 26 ? `${Math.max(0, rect.height) + 2}px` : '-22px';
      } else {
        tip.style.display = 'none';
      }
    }
  }

  function hideOverlay() {
    const overlay = document.getElementById(OVERLAY_ID);
    if (overlay) overlay.style.display = 'none';
  }

  function addTab(el) {
    expandPanel();
    const existingTab = state.tabs.find(t => getTabElement(t) === el);
    if (existingTab) { switchTab(existingTab.id); return; }

    const tab = createTabData(el);
    state.tabs.push(tab);
    saveSession();
    switchTab(tab.id);
  }

  function switchTab(tabId) {
    clearPreviewOverlays();
    state.activeTabId = tabId;
    updateOverlay();
    renderUI();
  }

  // Tự kiểm chứng: đếm lại match của CSS/XPath trên DOM hiện tại cho tab đang xem (và cập nhật từng candidate)
  function verifyActiveTab() {
    const tab = state.tabs.find(t => t.id === state.activeTabId);
    if (!tab || !tab.durable) return;
    let el = getTabElement(tab);
    let reattached = false;
    if ((!el || !el.isConnected) && tab.durable.css) {
      try {
        const matched = document.querySelectorAll(tab.durable.css);
        if (matched.length === 1) {
          el = matched[0];
          tab.elementRef = new WeakRef(el);
          delete tab.restored;
          reattached = true;
          updateOverlay();
        }
      } catch (e) { /* invalid selector */ }
    }
    const root = (el && el.isConnected) ? getQueryRoot(el) : document;
    const cssCount = countCss(tab.durable.css, root);
    const xpathCount = countXPath(tab.durable.xpath, root);
    tab.durable.cssMatches = cssCount;
    tab.durable.xpathMatches = xpathCount;
    if (Array.isArray(tab.durable.candidates)) {
      tab.durable.candidates.forEach(c => {
        if (c.kind === 'css') c.matches = countCss(c.value, root);
        else if (c.kind === 'xpath') c.matches = countXPath(c.value, root);
      });
    }
    lastVerify = {
      tabId: tab.id,
      time: new Date().toLocaleTimeString(),
      cssCount,
      xpathCount,
      status: reattached ? 'reattached' : (el && el.isConnected ? 'connected' : 'detached')
    };
    saveSession();
    renderUI();
  }

  function formatVerifyInfo(info) {
    if (!info) return t('verify_hint');
    if (info.text && typeof info.cssCount !== 'number') return info.text;
    const fmt = (n) => (n < 0 ? t('verify_unknown') : t('verify_match', { n }));
    const suffix = info.status === 'reattached'
      ? t('verify_reattached')
      : (info.status === 'detached' ? t('verify_detached') : '');
    return t('verify_result', { time: info.time, css: fmt(info.cssCount), xpath: fmt(info.xpathCount) }) + suffix;
  }

  function closeTab(tabId) {
    const idx = state.tabs.findIndex(t => t.id === tabId);
    if (idx === -1) return;
    state.tabs.splice(idx, 1);

    if (state.activeTabId === tabId) {
      if (state.tabs.length > 0) {
        switchTab(state.tabs[Math.max(0, idx - 1)].id);
      } else {
        state.activeTabId = null;
        hideOverlay();
        renderUI();
      }
    } else {
      renderUI();
    }
    saveSession();
  }

  // ==========================================
  // CHẾ ĐỘ CHỌN (PICK MODE)
  // ==========================================
  // Mở rộng lại panel nếu đang ở trạng thái thu gọn
  function expandPanel() {
    const dock = shadow.querySelector('.dock');
    const btn = shadow.getElementById('min-btn');
    if (dock) dock.classList.remove('minimized');
    if (btn) { btn.textContent = '—'; btn.title = t('tip_minimize'); }
  }

  // Bật/tắt chế độ chọn: overlay bám theo con trỏ, click/Enter để pick, Esc để thoát.
  function setPickMode(on) {
    state.pickMode = !!on;
    if (state.pickMode) {
      expandPanel();
      attachFrameListeners();
      if (!state.hoveredElement || !state.hoveredElement.isConnected) {
        state.hoveredElement = document.body;
      }
    }
    host.style.display = (state.tabs.length || state.pickMode) ? 'block' : 'none';
    updateOverlay();
    renderUI();
    console.log(`${LOG_PREFIX} ${t('log_pick_state', { state: state.pickMode ? t('log_pick_on') : t('log_pick_off') })}`);
  }

  // Thêm tab cho element được chọn (bỏ qua html/body và UI của tool)
  function pickElement(el) {
    if (!el || !el.isConnected || isOwnUI(el)) return;
    const doc = el.ownerDocument;
    if (el === doc.documentElement || el === doc.body) return;
    addTab(el);
  }

  // Điều hướng bằng bàn phím trong chế độ chọn
  function navigatePick(dir) {
    let el = state.hoveredElement;
    if (!el || !el.isConnected) { state.hoveredElement = document.body; updateOverlay(); return; }
    let next = null;
    if (dir === 'up') {
      next = el.parentElement;
      if (!next) { const root = el.getRootNode(); if (root && root.host) next = root.host; }
    } else if (dir === 'down') {
      next = el.firstElementChild;
    } else if (dir === 'prev') {
      next = el.previousElementSibling;
    } else if (dir === 'next') {
      next = el.nextElementSibling;
    }
    if (next && !isOwnUI(next)) {
      state.hoveredElement = next;
      try { next.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
      updateOverlay();
    }
  }

  // ==========================================
  // SỰ KIỆN CHUỘT & BÀN PHÍM
  // ==========================================
  // Nhận diện UI của tool, có đi xuyên Shadow DOM (element bên trong panel)
  function isOwnUI(el) {
    if (!isElement(el)) return true;
    let node = el;
    while (node) {
      if (node.id === PANEL_ID || node.id === OVERLAY_ID || node.id === TEST_OVERLAY_ID) return true;
      const root = node.getRootNode ? node.getRootNode() : null;
      if (root && root.host) { node = root.host; continue; }
      node = node.parentElement || null;
    }
    return false;
  }

  // Kiểm tra hotkey tương thích cả macOS (Option+key đổi e.key) và bộ gõ Telex via e.code
  function matchHotkey(e, char) {
    if (!e.altKey || e.ctrlKey || e.metaKey || !char) return false;
    if (e.key && e.key.toLowerCase() === char) return true;
    if (/^[a-z]$/.test(char) && e.code === 'Key' + char.toUpperCase()) return true;
    if (/^[0-9]$/.test(char) && e.code === 'Digit' + char) return true;
    return false;
  }

  let lastMousePos = null;

  // Tìm element hợp lệ đang được trỏ tới (ưu tiên hoveredElement, fallback elementFromPoint xuyên Shadow DOM)
  function resolveHoveredElement() {
    const isUsable = (node) => {
      if (!isElement(node) || node.isConnected === false || isOwnUI(node)) return false;
      const doc = node.ownerDocument;
      return !doc || (node !== doc.documentElement && node !== doc.body);
    };
    const el = state.hoveredElement;
    if (isUsable(el)) return el;
    if (lastMousePos && typeof document.elementFromPoint === 'function') {
      let hit = document.elementFromPoint(lastMousePos.x, lastMousePos.y);
      while (hit && hit.shadowRoot && typeof hit.shadowRoot.elementFromPoint === 'function') {
        const inner = hit.shadowRoot.elementFromPoint(lastMousePos.x, lastMousePos.y);
        if (!inner || inner === hit) break;
        hit = inner;
      }
      if (isUsable(hit)) return hit;
    }
    return null;
  }

  state.handlers.hover = (e) => {
    // Bỏ qua khi hover vào chính panel/overlay của tool (tránh tự thêm panel làm element)
    const target = eventTarget(e);
    state.hoveredElement = isOwnUI(target) ? null : target;
    if (state.pickMode) updateOverlay();
  };
  state.handlers.move = (e) => {
    if (typeof e.clientX === 'number' && typeof e.clientY === 'number') {
      lastMousePos = { x: e.clientX, y: e.clientY };
    }
    if (!state.hoveredElement) {
      const target = eventTarget(e);
      if (target && !isOwnUI(target)) state.hoveredElement = target;
    }
  };
  state.handlers.click = (e) => {
    if (!state.pickMode) return;
    const target = eventTarget(e);
    if (isOwnUI(target)) return;
    // Chặn hành vi mặc định của trang khi đang chọn element
    e.preventDefault();
    e.stopPropagation();
    pickElement(target);
  };
  state.handlers.key = (e) => {
    if (matchHotkey(e, hotkeys.main)) {
      e.preventDefault(); e.stopPropagation();
      expandPanel();
      const el = resolveHoveredElement();
      if (el) {
        try { addTab(el); } catch (err) { console.error(`${LOG_PREFIX} ${t('log_add_tab_err')}`, err); }
      } else if (state.tabs.length > 0) {
        host.style.display = 'block';
        renderUI();
      } else {
        // Chưa trỏ vào phần tử cụ thể -> mở ngay dialog ở chế độ chọn để người dùng luôn thấy phản hồi
        setPickMode(true);
      }
      return;
    }
    if (matchHotkey(e, hotkeys.pick)) {
      e.preventDefault(); e.stopPropagation();
      setPickMode(!state.pickMode);
      return;
    }
    if (!state.pickMode) return;
    switch (e.key) {
      case 'Escape':
        e.preventDefault(); e.stopPropagation();
        setPickMode(false);
        break;
      case 'Enter':
        e.preventDefault(); e.stopPropagation();
        if (state.hoveredElement) pickElement(state.hoveredElement);
        break;
      case 'ArrowUp':
        e.preventDefault(); e.stopPropagation(); navigatePick('up');
        break;
      case 'ArrowDown':
        e.preventDefault(); e.stopPropagation(); navigatePick('down');
        break;
      case 'ArrowLeft':
        e.preventDefault(); e.stopPropagation(); navigatePick('prev');
        break;
      case 'ArrowRight':
        e.preventDefault(); e.stopPropagation(); navigatePick('next');
        break;
      default:
        break;
    }
  };
  document.addEventListener('mouseover', state.handlers.hover, true);
  document.addEventListener('mousemove', state.handlers.move, true);
  window.addEventListener('keydown', state.handlers.key, true);
  document.addEventListener('click', state.handlers.click, true);

  // Gắn cùng bộ listener vào document của các iframe cùng origin (dùng WeakRef tránh giữ leak SPA)
  function attachFrameListeners() {
    const prevDocs = state.handlers.frameDocs || [];
    const docs = prevDocs.filter(entry => {
      const doc = entry && typeof entry.deref === 'function' ? entry.deref() : entry;
      return doc && doc.defaultView && doc.documentElement && doc.documentElement.isConnected;
    }).map(entry => (typeof entry.deref === 'function' ? entry : new WeakRef(entry)));

    document.querySelectorAll('iframe').forEach(frame => {
      let doc = null;
      try { doc = frame.contentDocument; } catch (e) { doc = null; } // cross-origin -> null
      if (!doc || doc === document || doc.__locatorInspectorAttached) return;
      try {
        doc.addEventListener('mouseover', state.handlers.hover, true);
        doc.addEventListener('mousemove', state.handlers.move, true);
        doc.addEventListener('keydown', state.handlers.key, true);
        doc.addEventListener('click', state.handlers.click, true);
        doc.addEventListener('scroll', state.handlers.refreshOverlay, true);
        doc.__locatorInspectorAttached = true;
        docs.push(new WeakRef(doc));
      } catch (e) { /* bị chặn truy cập */ }
    });
    state.handlers.frameDocs = docs;
  }

  // ==========================================
  // GIAO DIỆN (UI)
  // ==========================================
  const host = document.createElement('div');
  host.id = PANEL_ID;
  host.style.cssText = `all: initial; position: fixed; bottom: 20px; right: 20px; z-index: 2147483647; display: none;`;
  const shadow = host.attachShadow({ mode: 'open' });
  document.documentElement.appendChild(host);

  setHtml(shadow, `
    <style>
      :host { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
      .dock { background: #1e1e1e; color: #d4d4d4; border-radius: 12px; width: 660px; max-width: calc(100vw - 40px); box-shadow: 0 20px 50px rgba(0,0,0,.6); border: 1px solid #3c3c3c; overflow: hidden; display: flex; flex-direction: column; animation: slideUp .2s ease-out; }
      .header { display: flex; justify-content: space-between; align-items: center; background: #252526; padding: 8px 12px; border-bottom: 1px solid #3c3c3c; cursor: move; }
      .title { font-weight: 600; color: #e0e0e0; font-size: 12px; display: flex; align-items: center; gap: 6px; text-transform: uppercase; letter-spacing: 0.5px; }
      .close-all-btn { background: none; border: none; color: #888; cursor: pointer; font-size: 14px; padding: 4px 8px; border-radius: 4px; transition: 0.2s; }
      .close-all-btn:hover { color: #ff4444; background: #3c3c3c; }
      .tabs { display: flex; background: #1e1e1e; border-bottom: 1px solid #3c3c3c; overflow-x: auto; scrollbar-width: thin; }
      .tabs::-webkit-scrollbar { height: 4px; }
      .tabs::-webkit-scrollbar-thumb { background: #555; border-radius: 2px; }
      .tab { display: flex; align-items: center; gap: 8px; padding: 8px 12px; font-size: 12px; color: #aaa; border-right: 1px solid #3c3c3c; cursor: pointer; white-space: nowrap; transition: background 0.2s; max-width: 180px; }
      .tab:hover { background: #2d2d2d; }
      .tab.active { background: #1e1e1e; color: #fff; border-top: 2px solid #007acc; padding-top: 6px; }
      .tab-name { overflow: hidden; text-overflow: ellipsis; }
      .tab-close { color: #888; font-size: 14px; border: none; background: none; cursor: pointer; padding: 0 4px; border-radius: 4px; line-height: 1; }
      .tab-close:hover { background: #444; color: #fff; }
      .mode-switch { display: flex; background: #252526; border-bottom: 1px solid #3c3c3c; }
      .mode-btn { flex: 1; padding: 8px; font-size: 12px; font-weight: 600; color: #888; background: transparent; border: none; cursor: pointer; transition: 0.2s; border-bottom: 2px solid transparent; }
      .mode-btn:hover { color: #ccc; background: #2d2d2d; }
      .mode-btn.active { color: #fff; border-bottom-color: #007acc; background: #1e1e1e; }
      .mode-btn .badge { font-size: 9px; padding: 1px 5px; border-radius: 3px; margin-left: 4px; font-weight: 700; }
      .mode-btn.active .badge.adv { background: #28a745; color: #fff; }
      .mode-btn.active .badge.bas { background: #ffc107; color: #000; }
      .content { padding: 16px; display: flex; flex-direction: column; gap: 14px; max-height: 450px; overflow-y: auto; }
      .field { display: flex; flex-direction: column; gap: 6px; }
      .label-row { display: flex; justify-content: space-between; align-items: center; }
      .label { font-size: 11px; text-transform: uppercase; color: #888; font-weight: bold; letter-spacing: 0.5px; }
      .badge { font-size: 10px; padding: 2px 6px; border-radius: 4px; font-weight: 600; }
      .badge.unique { background: #28a745; color: #fff; }
      .badge.multiple { background: #ffc107; color: #000; }
      .badge.error { background: #dc3545; color: #fff; }
      textarea { flex: 1; background: #252526; border: 1px solid #3c3c3c; color: #ce9178; padding: 8px 10px; border-radius: 6px; font-family: 'Fira Code', 'Consolas', monospace; font-size: 12px; resize: vertical; box-sizing: border-box; transition: border-color 0.2s; }
      textarea:focus { outline: none; border-color: #007acc; }
      .copy-btn { background: #0e639c; color: white; border: none; border-radius: 6px; padding: 0 16px; cursor: pointer; font-size: 12px; font-weight: 600; white-space: nowrap; transition: background 0.2s; display: flex; align-items: center; justify-content: center; }
      .copy-btn:hover { background: #1177bb; }
      .copy-btn.copied { background: #28a745; }
      .empty-state { padding: 40px; text-align: center; color: #888; font-size: 13px; }
      .score-badge { font-size: 10px; padding: 2px 8px; border-radius: 10px; font-weight: 700; }
      .score-badge.high { background: #113d22; color: #4ade80; border: 1px solid #28a745; }
      .score-badge.medium { background: #3d3411; color: #fbbf24; border: 1px solid #ffc107; }
      .score-badge.low { background: #3d1518; color: #f87171; border: 1px solid #dc3545; }
      .cand-list { display: flex; flex-direction: column; gap: 6px; }
      .cand { display: grid; grid-template-columns: 104px 96px 1fr auto; gap: 8px; align-items: center; text-align: left; background: #252526; border: 1px solid #3c3c3c; border-radius: 6px; padding: 6px 8px; cursor: pointer; color: #d4d4d4; font-size: 11px; font-family: inherit; }
      .cand:hover { border-color: #007acc; background: #2d2d2d; }
      .cand.flash { border-color: #28a745; background: #113d22; }
      .cand.best { border-color: #28a745; }
      .cand-kind { font-weight: 700; color: #007acc; display: flex; align-items: center; gap: 4px; white-space: nowrap; }
      .cand-best { background: #28a745; color: white; border-radius: 3px; padding: 1px 4px; font-size: 9px; font-weight: 700; line-height: 1.2; }
      .cand-strat { color: #888; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .cand-val { font-family: 'Fira Code', 'Consolas', monospace; color: #ce9178; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .cand-score { color: #4ade80; white-space: nowrap; }
      .verify-row { display: flex; align-items: center; gap: 8px; }
      .verify-row .hint { flex: 1; }
      .warn-list { margin: 0; padding-left: 18px; color: #fbbf24; font-size: 11px; display: flex; flex-direction: column; gap: 4px; }
      .hint { color: #888; font-size: 11px; }
      .header-right { display: flex; align-items: center; gap: 2px; }
      .settings { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 8px 12px; background: #202020; border-bottom: 1px solid #3c3c3c; font-size: 11px; color: #888; }
      .settings label { display: flex; align-items: center; gap: 4px; }
      .set-input { width: 28px; text-align: center; background: #252526; border: 1px solid #3c3c3c; color: #d4d4d4; border-radius: 4px; padding: 2px 4px; font-family: inherit; font-size: 11px; text-transform: lowercase; }
      .set-input:focus { outline: none; border-color: #007acc; }
      .set-msg { color: #fbbf24; }
      .tab-toolbar { display: flex; gap: 6px; align-items: center; padding: 6px 8px; background: #1e1e1e; border-bottom: 1px solid #3c3c3c; }
      .tab-search { flex: 1; background: #252526; border: 1px solid #3c3c3c; color: #d4d4d4; border-radius: 6px; padding: 4px 8px; font-size: 11px; box-sizing: border-box; }
      .tab-search:focus { outline: none; border-color: #007acc; }
      .tool-btn { background: #252526; border: 1px solid #3c3c3c; color: #aaa; border-radius: 6px; padding: 4px 8px; font-size: 11px; cursor: pointer; white-space: nowrap; }
      .tool-btn:hover { color: #fff; border-color: #007acc; }
      .tool-btn.active { color: #fff; border-color: #007acc; background: #0e639c; }
      .tab-empty { padding: 8px 12px; color: #888; font-size: 11px; }
      .dock.minimized .mode-switch,
      .dock.minimized .tab-toolbar,
      .dock.minimized .tabs,
      .dock.minimized .content,
      .dock.minimized .settings,
      .dock.minimized .tester { display: none !important; }
      .tester { display: flex; gap: 6px; align-items: center; padding: 8px 12px; background: #202020; border-bottom: 1px solid #3c3c3c; }
      .tester-input { flex: 1; background: #252526; border: 1px solid #3c3c3c; color: #ce9178; border-radius: 6px; padding: 4px 8px; font-family: 'Fira Code', 'Consolas', monospace; font-size: 11px; box-sizing: border-box; }
      .tester-input:focus { outline: none; border-color: #007acc; }
      .set-attrs { width: 160px; background: #252526; border: 1px solid #3c3c3c; color: #d4d4d4; border-radius: 4px; padding: 2px 6px; font-family: inherit; font-size: 11px; }
      .set-attrs:focus { outline: none; border-color: #007acc; }
      .lang-btn { font-size: 11px; font-weight: 700; min-width: 28px; color: #aaa; }
      .lang-btn:hover { color: #fff; }
      @keyframes slideUp { from { opacity: 0; transform: translateY(20px); } to { opacity: 1; transform: translateY(0); } }
    </style>
    <div class="dock">
      <div class="header" id="drag-handle">
        <span class="title">🦀 locator-inspector <span id="pick-indicator" style="display:none; color:#00c853;">● PICK</span></span>
        <div class="header-right">
          <button class="close-all-btn lang-btn" id="lang-btn" title="">VI</button>
          <button class="close-all-btn" id="tester-btn" title="">🔍</button>
          <button class="close-all-btn" id="settings-btn" title="">⚙</button>
          <button class="close-all-btn" id="min-btn" title="">—</button>
          <button class="close-all-btn" id="close-all" title="">✖</button>
        </div>
      </div>
      <div class="tester" id="tester-row" style="display:none;">
        <input class="tester-input" id="tester-input" type="text" placeholder="">
        <span id="tester-badge"><span class="badge error">0 match</span></span>
        <button class="tool-btn" id="tester-prev" title="">◀</button>
        <button class="tool-btn" id="tester-next" title="">▶</button>
      </div>
      <div class="settings" id="settings-row" style="display:none;">
        <label>Alt+<input class="set-input" id="set-hotkey" maxlength="1" title=""></label><span id="lbl-hotkey-main"></span>
        <label>Alt+<input class="set-input" id="set-pick-hotkey" maxlength="1" title=""></label><span id="lbl-hotkey-pick"></span>
        <label><span id="lbl-attrs"></span><input class="set-attrs" id="set-attrs" type="text" placeholder="" title=""></label>
        <span class="set-msg" id="set-msg"></span>
      </div>
      <div class="mode-switch" id="mode-switch">
        <button class="mode-btn active" data-mode="durable"><span id="lbl-mode-durable"></span> <span class="badge" style="background:#9c27b0;color:#fff;">RPA</span></button>
        <button class="mode-btn" data-mode="basic"><span id="lbl-mode-basic"></span> <span class="badge bas" style="background:#ffc107;color:#000;">Chrome</span></button>
      </div>
      <div class="tab-toolbar" id="tab-toolbar" style="display:none;">
        <input class="tab-search" id="tab-search" type="text" placeholder="">
        <button class="tool-btn" id="tab-sort" title=""></button>
        <button class="tool-btn" id="tab-export" title=""></button>
      </div>
      <div class="tabs" id="tabs-container"></div>
      <div class="content" id="content-container"></div>
    </div>
  `);

  function applyChromeI18n() {
    const dock = shadow.querySelector('.dock');
    const minimized = dock && dock.classList.contains('minimized');
    const langBtn = shadow.getElementById('lang-btn');
    if (langBtn) { langBtn.textContent = state.lang.toUpperCase(); langBtn.title = t('tip_lang'); }
    const testerBtnEl = shadow.getElementById('tester-btn');
    if (testerBtnEl) testerBtnEl.title = t('tip_tester');
    const settingsBtnEl = shadow.getElementById('settings-btn');
    if (settingsBtnEl) settingsBtnEl.title = t('tip_settings');
    const minBtnEl = shadow.getElementById('min-btn');
    if (minBtnEl) minBtnEl.title = minimized ? t('tip_expand') : t('tip_minimize');
    const closeAllEl = shadow.getElementById('close-all');
    if (closeAllEl) closeAllEl.title = t('tip_close_all');

    const testerInEl = shadow.getElementById('tester-input');
    if (testerInEl) testerInEl.placeholder = t('tester_placeholder');
    const testerPrevEl = shadow.getElementById('tester-prev');
    if (testerPrevEl) testerPrevEl.title = t('tester_prev');
    const testerNextEl = shadow.getElementById('tester-next');
    if (testerNextEl) testerNextEl.title = t('tester_next');

    const setHkEl = shadow.getElementById('set-hotkey');
    if (setHkEl) setHkEl.title = t('tip_hotkey_main');
    const setPickEl = shadow.getElementById('set-pick-hotkey');
    if (setPickEl) setPickEl.title = t('tip_hotkey_pick');
    const setAttrsEl = shadow.getElementById('set-attrs');
    if (setAttrsEl) { setAttrsEl.placeholder = t('attrs_placeholder'); setAttrsEl.title = t('tip_attrs'); }

    const lblMain = shadow.getElementById('lbl-hotkey-main');
    if (lblMain) lblMain.textContent = t('lbl_hotkey_main');
    const lblPick = shadow.getElementById('lbl-hotkey-pick');
    if (lblPick) lblPick.textContent = t('lbl_hotkey_pick');
    const lblAttrs = shadow.getElementById('lbl-attrs');
    if (lblAttrs) lblAttrs.textContent = t('lbl_attrs');
    const lblDur = shadow.getElementById('lbl-mode-durable');
    if (lblDur) lblDur.textContent = t('mode_durable');
    const lblBas = shadow.getElementById('lbl-mode-basic');
    if (lblBas) lblBas.textContent = t('mode_basic');

    const tabSearchEl = shadow.getElementById('tab-search');
    if (tabSearchEl) tabSearchEl.placeholder = t('search_placeholder');
    const tabSortEl = shadow.getElementById('tab-sort');
    if (tabSortEl) tabSortEl.title = t('tip_sort');
    const tabExportEl = shadow.getElementById('tab-export');
    if (tabExportEl) { tabExportEl.textContent = t('btn_export_json'); tabExportEl.title = t('tip_export_json'); }
  }

  function setLang(nextLang) {
    state.lang = nextLang === 'en' ? 'en' : 'vi';
    saveLang();
    state.tabs.forEach(tab => {
      if (!tab || !tab.durable) return;
      tab.durable.grade = gradeFromScore(tab.durable.score || 0);
      const el = getTabElement(tab);
      if (el && el.isConnected) {
        const bestCss = tab.durable.css ? { value: tab.durable.css, matches: tab.durable.cssMatches, strategy: tab.durable.strategy } : null;
        const bestXPath = tab.durable.xpath ? { value: tab.durable.xpath, matches: tab.durable.xpathMatches } : null;
        tab.durable.warnings = buildWarnings(el, bestCss, bestXPath);
      }
    });
    const setMsgEl = shadow.getElementById('set-msg');
    if (setMsgEl) setMsgEl.textContent = '';
    applyChromeI18n();
    const testerRowEl = shadow.getElementById('tester-row');
    if (testerRowEl && testerRowEl.style.display !== 'none') runTester(false);
    renderUI();
  }

  // ==========================================
  // RENDER UI
  // ==========================================
  // Badge số lượng match (dùng cho XPath; CSS classic vẫn tính riêng để giữ hành vi cũ)
  function matchesBadgeHtml(matches) {
    if (matches === 1) return '<span class="badge unique">Unique</span>';
    if (matches > 1) return `<span class="badge multiple">Multiple (${matches})</span>`;
    return `<span class="badge error">${escapeHtml(t('badge_no_match'))}</span>`;
  }

  // Gắn sự kiện copy cho các nút trong vùng nội dung
  function bindCopyButtons(container, copyMap) {
    // Chỉ bind nút copy có data-target (nút "Kiểm tra lại" dùng class copy-btn nhưng không copy)
    container.querySelectorAll('.copy-btn[data-target]').forEach(btn => {
      btn.addEventListener('click', () => {
        const text = copyMap[btn.getAttribute('data-target')] || '';
        const original = btn.textContent;
        copyToClipboard(text)
          .then(() => { btn.textContent = 'Copied!'; btn.classList.add('copied'); })
          .catch(() => { btn.textContent = t('copy_err'); })
          .then(() => setTimeout(() => {
            btn.textContent = original;
            btn.classList.remove('copied');
          }, 1500));
      });
    });
    // Ứng viên: Nhấn cả hàng để copy
    container.querySelectorAll('.cand').forEach(btn => {
      btn.addEventListener('click', () => {
        copyToClipboard(copyMap[btn.getAttribute('data-target')] || '').then(() => {
          btn.classList.add('flash');
          setTimeout(() => btn.classList.remove('flash'), 800);
        }).catch(() => {});
      });
    });
  }

  // Nội dung cho chế độ Cơ bản: CSS/XPath/outerHTML đều là dòng click-to-copy chung một nhãn
  function buildClassicHtml(mode, data, copyMap, root) {
    copyMap.css = data.css || '';
    copyMap.xpath = data.xpath || '';
    copyMap.html = data.html || '';

    const cssMatches = data.css ? countCss(data.css, root) : -1;
    const xpathMatches = data.xpath ? countXPath(data.xpath, root) : -1;
    const clickHint = t('click_to_copy');
    const basicStrat = escapeHtml(t('classic_strat'));

    const cssRow = data.css ? `
      <button class="cand" data-target="css" data-kind="css" title="${escapeHtml(`${data.css} (${clickHint})`)}">
        <span class="cand-kind">CSS</span>
        <span class="cand-strat">${basicStrat}</span>
        <span class="cand-val">${escapeHtml(data.css)}</span>
        <span class="cand-score">${matchesBadgeHtml(cssMatches)}</span>
      </button>` : `<div class="hint">${escapeHtml(t('no_css'))}</div>`;

    const xpathRow = data.xpath ? `
      <button class="cand" data-target="xpath" data-kind="xpath" title="${escapeHtml(`${data.xpath} (${clickHint})`)}">
        <span class="cand-kind">XPATH</span>
        <span class="cand-strat">${basicStrat}</span>
        <span class="cand-val">${escapeHtml(data.xpath)}</span>
        <span class="cand-score">${matchesBadgeHtml(xpathMatches)}</span>
      </button>` : `<div class="hint">${escapeHtml(t('no_xpath'))}</div>`;

    const htmlRow = `
      <button class="cand" data-target="html" title="${escapeHtml(`${(data.html || '').slice(0, 200)} (${clickHint})`)}">
        <span class="cand-kind">HTML</span>
        <span class="cand-strat">outerHTML</span>
        <span class="cand-val">${escapeHtml(data.html || '')}</span>
        <span class="cand-score">${escapeHtml(t('chars_count', { n: (data.html || '').length }))}</span>
      </button>`;

    return `
      <div class="field">
        <div class="label-row">
          <span class="label">${escapeHtml(t('classic_label'))}</span>
        </div>
        <div class="cand-list">${cssRow}${xpathRow}${htmlRow}</div>
      </div>
    `;
  }

  // Nội dung cho chế độ Bền vững: điểm, ứng viên xếp hạng, cảnh báo
  // (đã bỏ field CSS/XPath/semantic, outerHTML và khối "Xuất cho RPA")
  function buildDurableHtml(tab, data, copyMap) {
    const grade = data.grade || { key: 'low', label: '—' };
    const gradeText = gradeLabel(grade);
    const scoreSource = data.scoreKind === 'semantic' ? t('score_source_semantic')
      : (data.scoreKind === 'css' ? 'CSS' : (data.scoreKind === 'xpath' ? 'XPath' : ''));
    const clickHint = t('click_to_copy');

    const candidates = data.candidates || [];
    // Đánh dấu ứng viên tốt nhất theo từng loại (để nhận biết khi bỏ field riêng)
    const bestValues = { css: data.css, xpath: data.xpath, semantic: data.semantic };
    candidates.forEach(c => { c.best = bestValues[c.kind] === c.value; });

    const candidatesHtml = candidates.length
      ? candidates.map((c, i) => {
          const key = 'cand_' + i;
          copyMap[key] = c.value;
          const kindLabel = c.kind === 'css' ? 'CSS' : (c.kind === 'xpath' ? 'XPATH' : 'Playwright');
          const strat = strategyLabel(c.strategy);
          const matchesText = c.matches > 0 ? t('verify_match', { n: c.matches }) : '—';
          const bestBadge = c.best ? '<span class="cand-best">BEST</span>' : '';
          return `
            <button class="cand${c.best ? ' best' : ''}" data-target="${key}" data-kind="${c.kind}" title="${escapeHtml(`${c.value} (${clickHint})`)}">
              <span class="cand-kind">${bestBadge}${kindLabel}</span>
              <span class="cand-strat">${escapeHtml(strat)}</span>
              <span class="cand-val">${escapeHtml(c.value)}</span>
              <span class="cand-score">${escapeHtml(t('score_unit', { score: c.score }))} · ${escapeHtml(matchesText)}</span>
            </button>`;
        }).join('')
      : `<div class="hint">${escapeHtml(t('no_candidates'))}</div>`;

    const warnings = data.warnings || [];
    const warningsHtml = warnings.length
      ? `<ul class="warn-list">${warnings.map(w => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`
      : `<div class="hint">${escapeHtml(t('no_warnings'))}</div>`;

    const verifyInfo = (lastVerify && lastVerify.tabId === tab.id)
      ? formatVerifyInfo(lastVerify)
      : t('verify_hint');

    return `
      <div class="field">
        <div class="label-row">
          <span class="label">${escapeHtml(t('durable_rank_label'))}</span>
          <span class="score-badge ${grade.key}">${data.score}/100 · ${escapeHtml(gradeText)}${scoreSource ? escapeHtml(t('score_from', { source: scoreSource })) : ''}</span>
        </div>
        <div class="verify-row">
          <button class="copy-btn" id="verify-btn" style="padding:4px 10px;">${escapeHtml(t('btn_verify'))}</button>
          <span class="hint" id="verify-result">${escapeHtml(verifyInfo)}</span>
        </div>
        <div class="cand-list">${candidatesHtml}</div>
      </div>
      <div class="field">
        <div class="label-row">
          <span class="label">${escapeHtml(t('warnings_label'))}</span>
        </div>
        ${warningsHtml}
      </div>
    `;
  }

  // Truy vấn danh sách element theo CSS hoặc XPath (dùng chung cho Preview & Live Tester)
  function queryMatches(kind, expr, root) {
    if (!expr) return [];
    const r = root || document;
    if (kind === 'css') {
      try { return Array.from(r.querySelectorAll(expr)); } catch (e) { return null; }
    }
    if (kind === 'xpath') {
      if (r.nodeType === 11) return null;
      const doc = r.nodeType === 9 ? r : (r.ownerDocument || document);
      try {
        const res = doc.evaluate(expr, doc, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        const items = [];
        for (let i = 0; i < res.snapshotLength; i++) items.push(res.snapshotItem(i));
        return items;
      } catch (e) { return null; }
    }
    return [];
  }

  // Hover ứng viên CSS/XPath -> preview highlight tất cả phần tử khớp trên trang
  function bindCandidatePreview(container, copyMap, root) {
    container.querySelectorAll('.cand[data-kind="css"], .cand[data-kind="xpath"]').forEach(btn => {
      btn.addEventListener('mouseenter', () => {
        const kind = btn.getAttribute('data-kind');
        const expr = copyMap[btn.getAttribute('data-target')] || '';
        const list = queryMatches(kind, expr, root);
        if (list && list.length) showPreviewOverlays(list);
      });
      btn.addEventListener('mouseleave', clearPreviewOverlays);
    });
  }

  // Trạng thái tạm của thanh tab (không thuộc state công khai)
  let tabQuery = '';
  let tabSort = null; // null | 'asc' | 'desc'

  // Tên hiển thị của tab: ưu tiên tên tùy chỉnh, mặc định là <tag#id>
  function tabDisplayName(tab) {
    return tab.label || `<${tab.tag}${tab.idAttr ? '#' + tab.idAttr : ''}>`;
  }

  function renderUI() {
    clearPreviewOverlays();
    const tabsContainer = shadow.getElementById('tabs-container');
    const contentContainer = shadow.getElementById('content-container');
    const modeSwitch = shadow.getElementById('mode-switch');
    const tabToolbar = shadow.getElementById('tab-toolbar');

    // Cập nhật trạng thái nút mode
    modeSwitch.querySelectorAll('.mode-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === state.exportMode);
    });

    // Chỉ báo chế độ chọn
    const pickIndicator = shadow.getElementById('pick-indicator');
    if (pickIndicator) pickIndicator.style.display = state.pickMode ? 'inline' : 'none';

    // Thanh công cụ tab: hiện khi có ít nhất 1 tab
    tabToolbar.style.display = state.tabs.length ? 'flex' : 'none';
    const searchInput = shadow.getElementById('tab-search');
    if (searchInput.value !== tabQuery) searchInput.value = tabQuery;
    const sortBtn = shadow.getElementById('tab-sort');
    sortBtn.classList.toggle('active', tabSort !== null);
    const sortBase = t('sort_name');
    sortBtn.textContent = tabSort === 'asc' ? `${sortBase} ↑` : (tabSort === 'desc' ? `${sortBase} ↓` : sortBase);

    if (state.tabs.length === 0) {
      if (state.pickMode) {
        host.style.display = 'block';
        setHtml(tabsContainer, '');
        setHtml(contentContainer, `<div class="empty-state">${escapeHtml(t('empty_pick_title'))}<br><br>`
          + `<span class="hint">${escapeHtml(t('empty_pick_hint'))}</span></div>`);
      } else {
        host.style.display = 'none';
      }
      return;
    }
    host.style.display = 'block';

    // Lọc theo tên + sắp xếp (chỉ áp dụng cho phần hiển thị, không đổi state.tabs)
    let visibleTabs = state.tabs.filter(t =>
      !tabQuery || tabDisplayName(t).toLowerCase().includes(tabQuery.toLowerCase()));
    if (tabSort) {
      const sign = tabSort === 'asc' ? 1 : -1;
      visibleTabs = visibleTabs.slice().sort((a, b) =>
        sign * tabDisplayName(a).localeCompare(tabDisplayName(b)));
    }

    setHtml(tabsContainer, visibleTabs.length
      ? visibleTabs.map(tab => {
          const isActive = tab.id === state.activeTabId;
          const restoredMark = tab.restored ? ' ↺' : '';
          const title = (tab.restored ? t('tab_restored_prefix') : '') + t('tab_rename_tip');
          return `
            <div class="tab ${isActive ? 'active' : ''}" data-id="${tab.id}" title="${escapeHtml(title)}">
              <span class="tab-name">${escapeHtml(tabDisplayName(tab))}${restoredMark}</span>
              <button class="tab-close" data-close="${tab.id}">×</button>
            </div>
          `;
        }).join('')
      : `<div class="tab-empty">${escapeHtml(t('tab_filter_empty'))}</div>`);

    const activeTab = state.tabs.find(t => t.id === state.activeTabId);
    if (!activeTab) {
      setHtml(contentContainer, `<div class="empty-state">${escapeHtml(t('tab_select_prompt'))}</div>`);
      return;
    }

    // Lấy dữ liệu theo mode: chỉ còn 'basic' và 'durable' (advanced đã gộp)
    const mode = state.exportMode === 'basic' ? 'basic' : 'durable';
    const data = activeTab[mode] || activeTab.durable; // tab cũ có thể không có 'basic' nhưng luôn có 'durable'
    const copyMap = {};
    const activeEl = getTabElement(activeTab);
    const root = (activeEl && activeEl.isConnected) ? getQueryRoot(activeEl) : document;
    setHtml(contentContainer, mode === 'durable'
      ? buildDurableHtml(activeTab, data, copyMap)
      : buildClassicHtml(mode, data, copyMap, root));

    bindCopyButtons(contentContainer, copyMap);
    bindCandidatePreview(contentContainer, copyMap, root);

    // Nút tự kiểm chứng locator (chỉ có ở chế độ Bền vững)
    const verifyBtn = contentContainer.querySelector('#verify-btn');
    if (verifyBtn) verifyBtn.addEventListener('click', verifyActiveTab);

    // Tab click handlers
    tabsContainer.querySelectorAll('.tab').forEach(tabEl => {
      const tabId = tabEl.getAttribute('data-id');
      tabEl.addEventListener('click', (e) => {
        if (e.target.classList.contains('tab-close')) return;
        switchTab(tabId);
      });
      // Nháy đúp tên tab để đổi tên
      const nameEl = tabEl.querySelector('.tab-name');
      if (nameEl) {
        nameEl.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          const tab = state.tabs.find(t => t.id === tabId);
          if (!tab || typeof window.prompt !== 'function') return;
          const next = window.prompt(t('prompt_rename'), tabDisplayName(tab));
          if (next === null) return;
          const trimmed = next.trim();
          if (trimmed) tab.label = trimmed; else delete tab.label;
          saveSession();
          renderUI();
        });
      }
    });
    tabsContainer.querySelectorAll('.tab-close').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTab(e.target.getAttribute('data-close'));
      });
    });
  }

  // ==========================================
  // SỰ KIỆN MODE SWITCH
  // ==========================================
  shadow.getElementById('mode-switch').addEventListener('click', (e) => {
    const btn = e.target.closest('.mode-btn');
    if (!btn) return;
    state.exportMode = btn.dataset.mode;
    saveSession();
    renderUI();
  });

  // ==========================================
  // ĐÓNG TẤT CẢ & THU GỌN PANEL
  // ==========================================
  shadow.getElementById('close-all').addEventListener('click', () => {
    state.tabs = [];
    state.activeTabId = null;
    hideOverlay();
    clearPreviewOverlays();
    saveSession();
    renderUI();
  });

  const dockEl = shadow.querySelector('.dock');
  const minBtn = shadow.getElementById('min-btn');
  shadow.getElementById('lang-btn').addEventListener('click', () => {
    setLang(state.lang === 'vi' ? 'en' : 'vi');
  });
  minBtn.addEventListener('click', () => {
    const minimized = dockEl.classList.toggle('minimized');
    minBtn.textContent = minimized ? '▢' : '—';
    minBtn.title = minimized ? t('tip_expand') : t('tip_minimize');
  });

  // ==========================================
  // THANH TAB: LỌC, SẮP XẾP & EXPORT JSON
  // ==========================================
  shadow.getElementById('tab-search').addEventListener('input', (e) => {
    tabQuery = e.target.value;
    renderUI();
  });
  shadow.getElementById('tab-sort').addEventListener('click', () => {
    tabSort = tabSort === null ? 'asc' : (tabSort === 'asc' ? 'desc' : null);
    renderUI();
  });
  const tabExportBtn = shadow.getElementById('tab-export');
  tabExportBtn.addEventListener('click', () => {
    const activeTab = state.tabs.find(t => t.id === state.activeTabId) || state.tabs[0];
    const json = buildExportText('json-all', activeTab);
    const orig = tabExportBtn.textContent;
    copyToClipboard(json)
      .then(() => { tabExportBtn.textContent = 'Copied!'; tabExportBtn.classList.add('active'); })
      .catch(() => { tabExportBtn.textContent = t('copy_err'); })
      .then(() => setTimeout(() => {
        tabExportBtn.textContent = orig;
        tabExportBtn.classList.remove('active');
      }, 1500));
  });

  // ==========================================
  // LIVE LOCATOR TESTER
  // ==========================================
  const testerBtn = shadow.getElementById('tester-btn');
  const testerRow = shadow.getElementById('tester-row');
  const testerInput = shadow.getElementById('tester-input');
  const testerBadge = shadow.getElementById('tester-badge');
  const testerPrev = shadow.getElementById('tester-prev');
  const testerNext = shadow.getElementById('tester-next');
  let testerMatches = [];
  let testerIndex = -1;

  function runTester(scrollActive = false) {
    const expr = (testerInput.value || '').trim();
    if (!expr) {
      testerMatches = [];
      testerIndex = -1;
      setHtml(testerBadge, '<span class="badge error">0 match</span>');
      clearPreviewOverlays();
      return { kind: null, matches: 0 };
    }
    const kind = /^(\/|\(\/|\.\/\/)/.test(expr) ? 'xpath' : 'css';
    const activeTab = state.tabs.find(t => t.id === state.activeTabId);
    const activeEl = getTabElement(activeTab);
    const root = (activeEl && activeEl.isConnected) ? getQueryRoot(activeEl) : document;
    const found = queryMatches(kind, expr, root);
    if (found === null) {
      testerMatches = [];
      testerIndex = -1;
      setHtml(testerBadge, `<span class="badge error">${escapeHtml(t('tester_syntax_err'))}</span>`);
      clearPreviewOverlays();
      return { kind, matches: -1 };
    }
    testerMatches = found;
    testerIndex = found.length ? Math.max(0, Math.min(testerIndex < 0 ? 0 : testerIndex, found.length - 1)) : -1;
    setHtml(testerBadge, matchesBadgeHtml(found.length));
    showPreviewOverlays(testerMatches, testerIndex);
    if (scrollActive && testerIndex >= 0 && testerMatches[testerIndex]) {
      try { testerMatches[testerIndex].scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
    }
    return { kind, matches: found.length };
  }

  testerBtn.addEventListener('click', () => {
    const show = testerRow.style.display === 'none';
    testerRow.style.display = show ? 'flex' : 'none';
    testerBtn.style.color = show ? '#4ade80' : '';
    if (show) {
      testerInput.focus();
      runTester(false);
    } else {
      clearPreviewOverlays();
    }
  });
  testerInput.addEventListener('input', () => { testerIndex = 0; runTester(false); });
  testerPrev.addEventListener('click', () => {
    if (!testerMatches.length) return;
    testerIndex = (testerIndex - 1 + testerMatches.length) % testerMatches.length;
    showPreviewOverlays(testerMatches, testerIndex);
    try { testerMatches[testerIndex].scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
  });
  testerNext.addEventListener('click', () => {
    if (!testerMatches.length) return;
    testerIndex = (testerIndex + 1) % testerMatches.length;
    showPreviewOverlays(testerMatches, testerIndex);
    try { testerMatches[testerIndex].scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
  });

  // ==========================================
  // CẤU HÌNH HOTKEY & THUỘC TÍNH ƯU TIÊN
  // ==========================================
  const settingsBtn = shadow.getElementById('settings-btn');
  const settingsRow = shadow.getElementById('settings-row');
  const setHotkeyInput = shadow.getElementById('set-hotkey');
  const setPickInput = shadow.getElementById('set-pick-hotkey');
  const setAttrsInput = shadow.getElementById('set-attrs');
  const setMsg = shadow.getElementById('set-msg');

  settingsBtn.addEventListener('click', () => {
    const show = settingsRow.style.display === 'none';
    settingsRow.style.display = show ? 'flex' : 'none';
    if (show) {
      setHotkeyInput.value = hotkeys.main;
      setPickInput.value = hotkeys.pick;
      setAttrsInput.value = customTestAttrs.join(', ');
      setMsg.textContent = '';
    }
  });

  function bindHotkeyInput(input, which) {
    input.addEventListener('change', () => {
      const raw = input.value.trim().toLowerCase();
      const current = which === 'main' ? hotkeys.main : hotkeys.pick;
      if (!/^[a-z0-9]$/.test(raw)) {
        setMsg.textContent = t('msg_hotkey_invalid');
        input.value = current;
        return;
      }
      const other = which === 'main' ? hotkeys.pick : hotkeys.main;
      if (raw === other) {
        setMsg.textContent = t('msg_hotkey_dup');
        input.value = current;
        return;
      }
      if (which === 'main') hotkeys.main = raw; else hotkeys.pick = raw;
      saveHotkeys();
      setMsg.textContent = t('msg_hotkey_saved', { main: hotkeys.main.toUpperCase(), pick: hotkeys.pick.toUpperCase() });
    });
  }
  bindHotkeyInput(setHotkeyInput, 'main');
  bindHotkeyInput(setPickInput, 'pick');

  setAttrsInput.addEventListener('change', () => {
    customTestAttrs = parseCustomAttrs(setAttrsInput.value);
    setAttrsInput.value = customTestAttrs.join(', ');
    saveCustomAttrs();
    setMsg.textContent = customTestAttrs.length
      ? t('msg_attrs_saved', { attrs: customTestAttrs.join(', ') })
      : t('msg_attrs_cleared');
  });

  // ==========================================
  // KÉO THẢ PANEL
  // ==========================================
  const dragHandle = shadow.getElementById('drag-handle');
  let isDragging = false;
  let startX, startY, initialLeft, initialTop;

  function onMouseMove(e) {
    if (!isDragging) return;
    const clamped = clampPanelPos(initialLeft + e.clientX - startX, initialTop + e.clientY - startY);
    host.style.left = `${clamped.left}px`;
    host.style.top = `${clamped.top}px`;
  }

  function onMouseUp() {
    isDragging = false;
    document.removeEventListener('mousemove', state.handlers.dragMove);
    document.removeEventListener('mouseup', state.handlers.dragUp);
    // Ghi nhớ vị trí panel vào phiên
    saveSession();
  }

  // Lưu handler vào state để có thể dọn dẹp khi re-inject
  state.handlers.dragMove = onMouseMove;
  state.handlers.dragUp = onMouseUp;
  state.handlers.refreshOverlay = () => {
    updateOverlay();
    const pos = readPanelPos();
    if (pos) applyPanelPos(pos);
  };
  state.handlers.onLoad = attachFrameListeners;

  dragHandle.addEventListener('mousedown', (e) => {
    if (e.target && e.target.closest && e.target.closest('button')) return;
    isDragging = true;
    const rect = host.getBoundingClientRect();
    host.style.bottom = 'auto';
    host.style.right = 'auto';
    host.style.top = rect.top + 'px';
    host.style.left = rect.left + 'px';
    startX = e.clientX; startY = e.clientY;
    initialLeft = rect.left; initialTop = rect.top;
    document.addEventListener('mousemove', state.handlers.dragMove);
    document.addEventListener('mouseup', state.handlers.dragUp);
  });

  // Giữ overlay bám theo element khi cuộn / đổi kích thước cửa sổ
  window.addEventListener('scroll', state.handlers.refreshOverlay, true);
  window.addEventListener('resize', state.handlers.refreshOverlay, true);

  // Khởi tạo: khôi phục phiên trước (nếu cùng trang) rồi render
  restoreSession();
  attachFrameListeners();
  window.addEventListener('load', state.handlers.onLoad);
  applyChromeI18n();
  renderUI();

  console.log(`${LOG_PREFIX} ${t('log_started', { main: hotkeys.main.toUpperCase(), pick: hotkeys.pick.toUpperCase() })}`);
  const MODE_LOG = {
    durable: t('log_mode_durable'),
    basic: t('log_mode_basic')
  };
  console.log(t('log_current_mode', { mode: MODE_LOG[state.exportMode] }));
})();
# CONTRIBUTING.md — locator-inspector

> Đây là **nguồn quy tắc phát triển duy nhất (single source of truth)** của dự án.
> Mọi thay đổi code phải tuân theo file này. Khi thay đổi một bất biến, phải cập nhật file này **cùng lúc** với code.

---

## 1. Tổng quan dự án

- **locator-inspector** là công cụ dev dạng snippet chạy trực tiếp trong trình duyệt: pick element và sinh locator (CSS Selector / XPath) kèm `outerHTML`.
- Phân phối dưới dạng **một file JS duy nhất** `locator-inspector.js`, bọc trong IIFE.
- **Không build step, không dependency, không server.**
- Cách dùng: paste vào DevTools Console, hoặc cài như Tampermonkey userscript.
- Ngôn ngữ UI: hỗ trợ song ngữ **tiếng Việt / tiếng Anh** (mặc định tiếng Việt, nút chuyển `VI`/`EN`); comment code: **tiếng Việt**.

---

## 2. Triết lý thiết kế

1. **Self-contained**: một file, copy là chạy, không cần cài đặt gì.
2. **Không xâm phạm trang host**: tool không được làm thay đổi DOM/CSS/hành vi của trang đang được inspect.
3. **Idempotent**: chạy lại nhiều lần vẫn sạch, không nhân bản listener/panel.
4. **Nhẹ và rõ**: đọc hiểu trong một lần đọc file; tránh abstraction thừa.

---

## 3. TECHNICAL INVARIANTS (bất biến — KHÔNG được phá vỡ)

1. Giữ **single-file / no-build / no-dependency**: không bundler, không npm package, không CDN, không `import`.
2. Chạy được ở **cả hai** môi trường: DevTools Console (paste và paste lại) và Tampermonkey.
3. **Idempotent**: mỗi lần chạy lại phải tự dọn listener/panel/overlay cũ qua khối cleanup dựa trên `window.__locatorInspectorState.handlers`; đồng thời dọn cả state/panel/overlay của tên cũ (`__masterLocatorState` / `__master_locator_panel__` / `__master_locator_overlay__`) để nâng cấp xuyên phiên bản.
4. **Không mutate DOM của trang host**: highlight chỉ dùng overlay; không set inline style/class lên element của trang.
5. **Không giữ strong reference tới DOM node** trong state dài hạn (dùng `WeakRef`) — tránh leak với SPA.
6. **Cô lập style** bằng Shadow DOM + `all: initial`; không inject CSS global vào trang.
7. Mọi giá trị đưa vào **XPath** phải qua `xpathLiteral()`; mọi giá trị vào **CSS selector** phải qua `CSS.escape()`.
8. Tương thích Chrome/Edge/Firefox phiên bản mới; chỉ dùng API có sẵn trên browser hiện đại.
9. Mọi logic sinh locator phải trả về locator **hợp lệ và có thể kiểm chứng** bằng `document.querySelectorAll()` / `document.evaluate()`.

---

## 4. Hợp đồng công khai (Public Contract)

Các thành phần sau là "API" của tool. **Không được đổi tùy tiện**; nếu buộc phải đổi thì phải khai báo rõ ràng trước khi sửa.

| Thành phần | Giá trị / Shape |
|---|---|
| Hotkey (mặc định) | `Alt + L` (`hotkeys.main`, mặc định `'l'`) thêm tab cho element đang hover |
| Hotkey chế độ chọn (mặc định) | `Alt + P` (`hotkeys.pick`, mặc định `'p'`) bật/tắt Pick mode |
| Cấu hình hotkey | `localStorage['__locator_inspector_hotkeys__']`, shape `{ main, pick }` (mỗi giá trị là **một ký tự** `[a-z0-9]`); hai hotkey không được trùng nhau |
| Cấu hình thuộc tính ưu tiên | `localStorage['__locator_inspector_attrs__']`, mảng tên thuộc tính (tối đa 10, khớp `/^[a-z][a-z0-9_-]*$/`) |
| Ngôn ngữ giao diện | `localStorage['__locator_inspector_lang__']`, `'vi'` \| `'en'` (mặc định `'vi'`) |
| Panel host id | `__locator_inspector_panel__` |
| Overlay id | `__locator_inspector_overlay__` |
| Preview overlay id | `__locator_inspector_test_overlays__` (hiển thị nhiều match cho Live Tester và hover ứng viên) |
| Global state | `window.__locatorInspectorState` |
| State shape | `{ tabs, activeTabId, hoveredElement, exportMode, pickMode, lang, handlers }` (`hoveredElement` được bọc qua getter/setter dùng `WeakRef` nội bộ để tránh giữ strong reference) |
| `exportMode` | `'basic'` \| `'durable'` (mặc định `'durable'`); chế độ `'advanced'` đã bị gộp vào `'durable'` (phiên cũ có `advanced` sẽ ép về `'durable'`) |
| `pickMode` | `boolean` — chế độ chọn: overlay bám con trỏ kèm tooltip nổi, click/`Enter` pick, `Esc` thoát |
| Tab shape | `{ id, elementRef: WeakRef<Element>, tag, idAttr, label?, meta{tag,testid,role,label,name,text}, basic{css,xpath,html}, durable{css,xpath,semantic,html,cssMatches,xpathMatches,semanticMatches,score,scoreKind,scoreStrategy,grade,strategy,candidates,suggestedTestId,warnings}, restored? }` (field `advanced` đã bỏ) |
| `tab.label` | Tên hiển thị tự đặt cho tab (đổi tên bằng nháy đúp); khi trống dùng mặc định `<tag#idAttr>` |
| `durable.scoreKind` | `'css'` \| `'xpath'` \| `'semantic'` — loại locator mang điểm cao nhất |
| `durable.semantic` | Biểu thức Playwright; có thể là locator tuyệt đối `page.getBy*`, **tương đối** dạng `page.locator('<neo>').getBy*` / `page.getByTestId('<neo>').getBy*`, hoặc có prefix `page.frameLocator('...')` khi nằm trong iframe cùng origin |
| `durable.suggestedTestId` | Chuỗi slug gợi ý `data-testid` khi element thiếu định danh ổn định; `null` nếu đã có. Chỉ nằm trong state — UI **không** hiển thị field gợi ý |
| `candidates[].kind` | `'css'` \| `'xpath'` \| `'semantic'` (semantic = locator Playwright `getBy*`; UI hiển thị nhãn đầy đủ `Playwright`); `strategy` hỗ trợ thêm `'combined'` (kết hợp 1–2 thuộc tính ổn định) |
| `tab.restored` | `true` nếu tab được khôi phục từ phiên trước (không còn `elementRef`) |
| Lưu phiên | `localStorage['__locator_inspector_saved__']`, shape `{ version:1, url, savedAt, exportMode, activeTabId, panel, tabs[] }` với `panel = { left, top }`; chỉ khôi phục khi `url === origin + pathname` |
| Console log prefix | `[locator-inspector]` |

> Migrate: các key localStorage của bản cũ (`__master_locator_saved__`) vẫn được đọc làm fallback khi key mới chưa có.

---

## 5. Bản đồ kiến trúc (theo tên hàm, không theo số dòng)

| Khối | Thành phần chính | Vai trò |
|---|---|---|
| Cleanup | khối đầu IIFE, dựa trên `state.handlers` | Gỡ listener/panel/overlay (`PANEL_ID`, `OVERLAY_ID`, `TEST_OVERLAY_ID`, `onLoad`, `frameDocs` dạng `WeakRef`/raw) của lần inject trước |
| State | `window.__locatorInspectorState`, biến `state` | Nguồn dữ liệu duy nhất của tool (`hoveredElement` dùng `WeakRef` nội bộ, `lang` mặc định `'vi'`) |
| Song ngữ (i18n) | `I18N`, `t`, `loadLang`, `saveLang`, `setLang`, `applyChromeI18n`, `strategyLabel`, `gradeLabel`, `formatVerifyInfo` | Từ điển VI/EN, nút chuyển `VI`/`EN` trên header, lưu `localStorage`, cập nhật trực tiếp UI/cảnh báo/kết quả kiểm tra lại |
| Helper | `xpathLiteral`, `cssAttrValue`, `copyToClipboard`, `eventTarget`, `matchHotkey` | Tiện ích dùng chung (`eventTarget` xuyên Shadow DOM qua `composedPath`; `matchHotkey` hỗ trợ `e.code` trên macOS/Telex và chặn AltGr) |
| Engine cơ bản | `getBasicSelector`, `getBasicXPath` | Mô phỏng locator kiểu Chrome DevTools |
| Engine nâng cao | `DYNAMIC_PATTERNS`, `isDynamic`, `isUtilityClass`, `getAdvancedSelfSelector`, `getAdvancedSelector`, `getAdvancedXPath` | Sinh locator ổn định, lọc class/id động (giữ BEM modifier `--`) và utility class kiểu Tailwind. **Lưu ý**: chế độ UI "Nâng cao" đã gộp vào Bền vững; engine này giữ lại trong code (có thể tái sử dụng) nhưng không còn tab riêng |
| Engine bền vững | `buildCssCandidates`, `buildXPathCandidates`, `buildSemanticCandidates`, `scoreCandidate`, `getDurableLocators`, `getStrongCssAnchor`, `getAnchoredCssPath`, `getAnchoredXPathPath`, `getCombinedAttrList`, `getCombinedSuggestion`, `buildWarnings` | Sinh nhiều ứng viên locator (CSS/XPath/ngữ nghĩa + `combined`), chấm điểm độ bền, neo tổ tiên ưu tiên bước ngữ nghĩa, gợi ý locator kết hợp cụ thể, cảnh báo rủi ro |
| Locator ngữ nghĩa | `getImplicitRole`, `getLabelOwnText`, `getLabelText`, `getAccessibleName`, `getRoleCandidateNodes`, `countByRole`, `hasRoleSubstringConflict`, `countByLabel`, `countExactText`, `hasTextSubstringConflict`, `getFrameLocatorPrefix`, `findAncestorAnchor`, `buildRelativeSemanticCandidates`, `buildSemanticCandidates` | Sinh locator Playwright `getBy*` (tuyệt đối, tương đối theo neo, `frameLocator` cho iframe, tự thêm `exact: true` khi có xung đột substring) và tự kiểm chứng bằng truy vấn DOM tương đương |
| Gợi ý định danh | `suggestTestId` | Sinh slug `data-testid` gợi ý cho dev khi element thiếu định danh ổn định |
| Export RPA | `buildExportText`, `quoteString`, `quoteXmlAttr`, `serializeTab` | Engine xuất locator cho CSS/XPath/Playwright/Selenium/UiPath/PAD/JSON; nút `📋 JSON` trên `tab-toolbar` gọi nhanh `json-all` |
| Lưu phiên | `saveSession`, `loadSession`, `restoreSession`, `pageKey`, `clampPanelPos`, `readPanelPos`, `applyPanelPos` | Ghi/khôi phục tab, mode và **vị trí panel** (đã clamp trong viewport) qua `localStorage` theo `origin + pathname` |
| Cấu hình | `hotkeys`, `loadHotkeys`, `saveHotkeys`, `bindHotkeyInput`, `customTestAttrs`, `parseCustomAttrs`, `loadCustomAttrs`, `saveCustomAttrs` | Đọc/ghi hotkey và danh sách thuộc tính định danh ưu tiên (`__locator_inspector_attrs__`) từ `localStorage` |
| Công cụ tab | `tabDisplayName`, `tabQuery`, `tabSort` | Hiển thị tên tab (label hoặc mặc định), tìm kiếm/lọc, sắp xếp tab và copy JSON tất cả tab |
| Tự kiểm chứng & Live Tester | `verifyActiveTab`, `lastVerify`, `queryMatches`, `runTester` | Đếm lại match CSS/XPath cho từng candidate, re-attach tab `restored` nếu CSS khớp 1; thanh Live Tester (`🔍`) kiểm tra realtime và duyệt từng match (`◀`/`▶`) |
| Fallback | `getFallbackStructural`, `getFallbackStructuralXPath` | Đường dẫn cấu trúc `nth-of-type` |
| Tab | `createTabData`, `getTabElement`, `addTab`, `switchTab`, `closeTab` | Quản lý tab |
| Highlight | `ensureOverlay`, `updateOverlay`, `hideOverlay`, `formatPickTip`, `showPreviewOverlays`, `clearPreviewOverlays`, `getFrameOffset` | Overlay highlight (không mutate DOM trang); tooltip nổi khi Pick mode; multi-overlay preview khi hover candidate hoặc dùng Live Tester; bù offset cho iframe |
| Chế độ chọn | `setPickMode`, `pickElement`, `navigatePick` | Bật/tắt Pick mode (tự gắn listener iframe mới), pick element, điều hướng bàn phím |
| Sự kiện | `state.handlers.hover/click/key/onLoad`, `isOwnUI`, `attachFrameListeners` | Hover + hotkey + click, bỏ qua UI của chính tool (xuyên Shadow DOM); gắn listener vào iframe cùng origin bằng `WeakRef` |
| UI | `host`, `shadow`, `renderUI`, `buildClassicHtml`, `buildDurableHtml`, `bindCopyButtons`, `bindCandidatePreview`, `matchesBadgeHtml`, `settings-row`, `tester-row`, `tab-toolbar` | Panel Shadow DOM (hỗ trợ thu gọn `—`/`▢`), tabs, thanh công cụ tab, Live Tester, hàng cấu hình hotkey & thuộc tính, mode switch, copy, hover preview |
| Kéo thả | `onMouseMove`, `onMouseUp`, `state.handlers.dragMove/dragUp` | Di chuyển panel (clamp trong viewport, bỏ qua click nút trên header), có dọn listener |

**Thứ tự ưu tiên engine nâng cao**: `data-testid` > `data-test` > `aria-label` > `role` > `name` > `id` tĩnh > `class` ổn định > fallback cấu trúc.

**Trọng số engine bền vững** (`STRATEGY_WEIGHT`): `data-testid` 100 > `data-test`/`data-qa`/`data-cy` 98 > `id` 92 > `role + tên` 91 > `label` 88 > `aria-label` 86 > `combined` 85 > `name` 84 > `placeholder` 82 > `role` 80 > `text` 68 > `class` 64 > `anchored-path` 54 > `structural` 26 > `absolute` 12. Điểm cuối chuẩn hóa về `0..100`; xếp hạng `>=90` "Bền vững", `>=65` "Trung bình", còn lại "Dễ vỡ".

**Điểm độ bền** = điểm của ứng viên cao nhất trong **tất cả** loại (CSS / XPath / ngữ nghĩa); `durable.scoreKind` cho biết loại đang dẫn điểm. Ứng viên ngữ nghĩa (`getByTestId/getByRole/getByLabel/getByPlaceholder/getByText`) được kiểm chứng bằng truy vấn DOM tương đương (`matches` tính sẵn); ứng viên không xác định được số match (`matches === -1`) bị loại khỏi xếp hạng.

**Lưu ý invariant 9**: chỉ CSS/XPath mới kiểm chứng được bằng `querySelectorAll()`/`document.evaluate()` và do đó mới được nút "Kiểm tra lại" đếm lại. Locator ngữ nghĩa là biểu thức Playwright native (`page.getBy*`), không chạy được trực tiếp trong trang — đây là ngoại lệ có chủ đích, không tính vào invariant 9. Ngoài ra, trong `ShadowRoot` (`nodeType === 11`), `document.evaluate()` không truy vấn được nên `countXPath` trả `-1` và `buildXPathCandidates` trả `[]` để tránh báo match sai.

**Locator tương đối**: khi element không tự định danh được nhưng có tổ tiên gần nhất mang `data-testid`/`id` tĩnh duy nhất, tool sinh thêm locator neo dạng `page.getByTestId('<neo>').getBy*` hoặc `page.locator('#<neo>').getBy*`; số match được đếm **trong phạm vi neo** và chỉ nhận khi duy nhất.

**Shadow DOM / iframe khi pick**: `eventTarget` dùng `composedPath()` để lấy element thật bên trong shadow root; `getQueryRoot` trả về ShadowRoot (nodeType 11) hoặc document của iframe (nodeType 9) để đếm match đúng ngữ cảnh. Listener được gắn thêm vào document của các iframe **cùng origin** (qua `attachFrameListeners`); iframe khác origin không truy cập được (giới hạn bảo mật trình duyệt) và sẽ hiện cảnh báo.

---

## 6. Coding style

- 2 spaces indent, dấu `;`, arrow function, `const/let`.
- Comment **tiếng Việt**; phân tách khối bằng banner `// ====== TÊN KHỐI ======`.
- Hàm nhỏ, một nhiệm vụ, tên dạng `verb + Noun` (`getAdvancedSelector`, `updateOverlay`, `addTab`).
- UI render tập trung qua `renderUI()` + event delegation; không để listener rò rỉ giữa các lần render.
- Ưu tiên sửa/mở rộng hàm sẵn có hơn là thêm abstraction mới.
- Không dùng `innerHTML` để render dữ liệu lấy từ trang host mà chưa escape (XSS/HTML vỡ layout).

---

## 7. Quy trình làm việc

1. **ĐỌC HIỂU TRƯỚC**: đọc `CONTRIBUTING.md` và `locator-inspector.js`, xác định đúng hàm/bất biến liên quan trước khi viết code.
2. **TUÂN THỦ KIẾN TRÚC**: mọi thay đổi phải thỏa mục 3 (TECHNICAL INVARIANTS).
3. **TỐI THIỂU HÓA RỦI RO**: không refactor/xóa phần không liên quan; thay đổi nhỏ, tập trung, dễ revert.
4. **MINH BẠCH THAY ĐỔI**: nếu ảnh hưởng hợp đồng công khai (mục 4) hoặc hành vi người dùng → nêu rõ trước khi sửa.
5. **KHÔNG OVER-ENGINEER**: chỉ làm đúng yêu cầu.
6. **WEB SEARCH** khi cần độ chính xác: chuẩn XPath/CSS, API browser, hành vi DevTools/Tampermonkey.

---

## 8. Kiểm chứng (Definition of Done)

Mọi thay đổi phải đảm bảo:

1. `node --check locator-inspector.js` → pass.
2. Paste lại script lần thứ 2 → không có panel/overlay/listener trùng, không lỗi console.
3. Không có lỗi trong DevTools Console khi thao tác: hover, `Alt+L`, `Alt+P`, chuyển tab, đổi mode (Cơ bản/Bền vững), copy, bấm ứng viên, kéo panel, đóng tất cả.
4. Các case locator đặc biệt vẫn đúng:
   - `id` chứa `"` hoặc `'` → XPath sinh ra vẫn hợp lệ (`xpathLiteral`).
   - `id`/`class` động (`css-*`, `sc-*`, `Mui*`, hash dài...) → engine nâng cao không dùng.
   - Element bị remove khỏi DOM (SPA) → không lỗi, tab vẫn xem được dữ liệu đã lưu.
5. Trang host không bị thay đổi: element được inspect không xuất hiện inline style/class mới do tool thêm vào.
6. Chế độ Bền vững: điểm độ bền luôn trong `0..100`; locator hiển thị khớp đúng 1 element (badge `Unique`); mục **Cảnh báo độ bền** đưa gợi ý cụ thể — `data-testid="<slug>"` (từ `suggestTestId`) và/hoặc locator kết hợp `tag[attr="value"]` khớp đúng 1 element (từ `getCombinedSuggestion`) — khi ứng viên khớp nhiều element hoặc element thiếu định danh.
7. Locator ngữ nghĩa: chỉ sinh khi tự kiểm chứng được (`matches > 0`); `page.getBy*` không trùng lặp; đích "Playwright (ngữ nghĩa)" trả về locator ngữ nghĩa tốt nhất.
8. Lưu phiên: thêm/đóng tab, đổi mode → `localStorage` được cập nhật; F5 cùng `origin + pathname` → tab khôi phục với cờ `restored` và **không** giữ `elementRef`; khác pathname → không khôi phục.
9. Nút "Kiểm tra lại": đếm lại match CSS/XPath trên DOM hiện tại, cập nhật badge và hiện dòng kết quả; hoạt động cả khi element đã rời DOM.
10. Pick mode (`Alt+P`): overlay chuyển màu xanh và bám con trỏ; click/`Enter` thêm tab; `↑↓←→` di chuyển (cha/con/anh em, xuyên shadow host); `Esc` thoát; panel vẫn hiện khi chưa có tab.
11. Shadow DOM / iframe: element trong shadow root pick được (`getQueryRoot` trả ShadowRoot, badge match đúng); element trong iframe cùng origin pick được và có cảnh báo; iframe khác origin không lỗi.
12. Locator tương đối: element không tự định danh nhưng có neo tổ tiên duy nhất → sinh `page.getByTestId('<neo>').getBy*` (chỉ khi match trong neo = 1).
13. Gợi ý định danh: `durable.suggestedTestId` vẫn được **tính trong state** (hợp đồng dữ liệu), nhưng **UI không hiển thị field "Gợi ý định danh ổn định"** (đã bỏ khỏi chế độ Bền vững); element đã có testid → `null`.
14. Badge uniqueness XPath ở chế độ Cơ bản: XPath khớp 1 element → `Unique`; khớp nhiều → `Multiple`; 0 match → `Không khớp` (tương tự badge CSS).
15. Vị trí panel: kéo panel → vị trí được lưu vào phiên; F5 cùng `origin + pathname` → panel khôi phục đúng `left/top`; khi chưa kéo thì dùng vị trí mặc định.
16. Cấu hình hotkey: mở ⚙, đổi hotkey main/pick (mỗi ô 1 ký tự `[a-z0-9]`), chống trùng hai hotkey, lưu `localStorage`; hotkey mới thêm tab / bật Pick mode đúng, hotkey mặc định cũ hết tác dụng.
17. Công cụ tab: ô tìm kiếm lọc tab theo tên hiển thị (label hoặc mặc định) và giữ nguyên giá trị khi render lại; nút sắp xếp chạy vòng `null → asc → desc → null`; nháy đúp tên tab mở prompt đổi tên, lưu vào `label` và phiên; lọc không khớp hiện thông báo rỗng.
18. Đổi tên định danh (đợt 4): state/panel/overlay/log dùng họ `locator-inspector`; inject đè lên bản cũ (`__masterLocatorState`) không để lại panel/listener trùng; vẫn đọc được phiên cũ từ key `__master_locator_saved__`.

19. Chế độ hiển thị: chỉ còn 2 mode (Cơ bản / Bền vững); chế độ Nâng cao đã gộp vào Bền vững (phiên cũ `exportMode='advanced'` ép về `'durable'`, field `advanced` trong tab bỏ). Chế độ Cơ bản: CSS/XPath/`outerHTML` là **dòng click-to-copy dưới một nhãn chung** "Locator (Nhấn để copy)" (dòng `outerHTML` kèm số ký tự). Chế độ Bền vững hiển thị **Xếp hạng Locator (Nhấn để copy)** và **Cảnh báo độ bền** — đã bỏ field `outerHTML` và khối "Xuất cho RPA" khỏi UI (engine export + `durable.html` vẫn giữ trong state/code; nút `📋 JSON` trên `tab-toolbar` hỗ trợ copy JSON toàn bộ tab).
20. Các nâng cấp độ bền & UX (đợt 5): `WeakRef` cho `hoveredElement` và `frameDocs` + gỡ `onLoad`/`TEST_OVERLAY_ID` khi cleanup; `matchHotkey` dùng `e.code` (macOS/Telex) và chặn AltGr; `clampPanelPos` giữ panel trong viewport; lọc Tailwind (`isUtilityClass`) mà vẫn giữ BEM `--`; đưa strategy `combined` vào `candidates`; Shadow DOM trả `countXPath === -1` và không sinh XPath sai; hỗ trợ `exact: true` khi xung đột substring, `aria-labelledby` nhiều ID, `<label>` bọc `<select>`, `frameLocator`, thuộc tính ưu tiên tùy chỉnh (`__locator_inspector_attrs__`), `verifyActiveTab` cập nhật `candidates` + re-attach tab `restored`, Live Tester (`🔍`), hover preview multi-overlay, tooltip Pick mode và nút thu gọn (`—`).
21. Song ngữ VI/EN: mặc định `'vi'`; bấm nút `VI`/`EN` hoặc gọi `setLang('en')` chuyển toàn bộ UI, chiến lược, xếp hạng, cảnh báo và kết quả kiểm tra lại sang tiếng Anh (và ngược lại), lưu ở `localStorage['__locator_inspector_lang__']`, tự khôi phục khi tải lại trang và fallback về `'vi'` nếu giá trị lưu không hợp lệ.

**Harness tự động (dev-only, không thuộc file phát hành)**: `tests/verify.js` chạy các case trên trong jsdom. Chạy: `cd tests && npm install && npm run test` (yêu cầu Node.js + jsdom; jsdom không có `CSS.escape` nên harness tự polyfill).

---

## 9. Lộ trình / Backlog

1. ~~Xuyên **iframe / Shadow DOM** của trang: pick element bên trong iframe và shadow root.~~ ✅ Đã có (shadow DOM qua `composedPath`; iframe **cùng origin** qua `attachFrameListeners`; iframe khác origin hiện cảnh báo).
2. ~~Chế độ **Pick mode** (khóa element), điều hướng bằng bàn phím, Esc để thoát.~~ ✅ Đã có (`Alt+P`, `↑↓←→`, `Enter`/click, `Esc`).
3. ~~Badge **uniqueness cho XPath** trong chế độ Cơ bản / Nâng cao (chế độ Bền vững đã có).~~ ✅ Đã có (badge Unique/Multiple/Không khớp cho cả CSS và XPath).
4. ~~Export nhiều locator (JSON / copy-all) cho toàn bộ tab.~~ ✅ Đã có trong "Xuất cho RPA" (engine còn trong code; UI đã bỏ khỏi tab Bền vững).
5. ~~Cấu hình hotkey; ghi nhớ vị trí panel & tab (localStorage).~~ ✅ Đã có: ghi nhớ **tab + mode + vị trí panel** theo `origin + pathname`; **cấu hình hotkey** qua ⚙ (ô 1 ký tự, chống trùng) lưu ở `__locator_inspector_hotkeys__`.
6. ~~Tìm kiếm / lọc / đổi tên / sắp xếp tab.~~ ✅ Đã có (thanh công cụ tab: ô tìm kiếm, sắp xếp vòng asc/desc, nháy đúp đổi tên).
7. ~~Sinh locator cho Playwright / Selenium.~~ ✅ Đã có (kèm UiPath / Power Automate Desktop; engine còn trong code, UI "Xuất cho RPA" đã bỏ).
8. ~~Chấm điểm độ ổn định của selector.~~ ✅ Đã có trong chế độ Bền vững.
9. ~~Thống nhất tên gọi: `locator-inspector` (UI) vs `Master Locator` (state/ID/log).~~ ✅ Đã có: state `__locatorInspectorState`, panel/overlay `__locator_inspector_*`, log `[locator-inspector]`; có dọn + migrate từ tên cũ.
10. ~~Bổ sung **relative locator / anchor** dạng ngữ nghĩa (ví dụ Playwright `getByRole`, `getByLabel`) khi element đủ thông tin.~~ ✅ Đã có (semantic locator + engine export "Playwright (ngữ nghĩa)").
11. ~~Bổ sung **relative locator theo quan hệ** (Playwright `getByRole(..., { name })`) cho element không có định danh riêng.~~ ✅ Đã có (`findAncestorAnchor` + `buildRelativeSemanticCandidates`: `page.locator('<neo>').getBy*`).
12. Gợi ý patch `data-testid` cho element thiếu định danh. ✅ Đã có (`suggestTestId` + field "Gợi ý định danh ổn định").

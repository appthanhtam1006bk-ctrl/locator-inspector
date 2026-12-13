# Locator Inspector (v2.1.0)

Interactive browser UserScript & QA automation helper that lets you pick any DOM element on a web page and generate resilient **CSS**, **XPath**, and **Playwright** locators with live highlight overlays and `outerHTML` inspection.

*Công cụ UserScript hỗ trợ QA / Automation Engineer chọn phần tử trực tiếp trên trang web và sinh bộ định vị (CSS / XPath / Playwright) bền vững kèm xem nhanh `outerHTML`.*

---

## Features / Tính năng chính

- **Interactive Element Picker (`Alt + P`)**: Hover and click any element on live web apps (including complex dynamic DOMs) with visual highlight overlays.
- **Multi-Tab Locator Inspector (`Alt + L`)**: Pin multiple inspected elements into tabs to compare attributes and selectors side by side.
- **Resilient Selector Generation**: Automatically prioritizes stable attributes (`data-testid`, `data-test`, `id`, `aria-label`, `name`, semantic roles) and outputs ready-to-copy **CSS**, **XPath**, and **Playwright** locators.
- **Custom Test Attributes**: Configure up to 10 custom priority test attributes persisted in `localStorage`.
- **Live Selector Verification**: Test generated CSS/XPath locators directly on the page with matching-element overlay previews.
- **Automated Test Suite**: Includes verification tests under `tests/verify.js`.

## Quick Start / Cài đặt nhanh

1. Install **Tampermonkey** or **Violentmonkey** in Chrome/Edge/Firefox.
2. Create a new UserScript and paste the contents of `locator-inspector.js` (or copy-paste into DevTools Console for quick one-off inspection).
3. Press **`Alt + P`** to toggle Pick Mode, or **`Alt + L`** to add a tab for the hovered element.

## Repository Structure

```text
locator-inspector/
├── locator-inspector.js   # Core UserScript (v2.1.0)
├── CONTRIBUTING.md        # Contribution & architecture guidelines
└── tests/
    ├── package.json
    └── verify.js          # Automated verification suite
```

## Related Project

- **[PenAutoWeb](https://github.com/appthanhtam1006bk-ctrl/PenAutoWeb)** — Visual RPA & Web Automation Chrome Extension (Manifest V3) with Designer, IDE, Workbook, JS/TS/App Runner, and DOM/CDP adapters ([Packaged Release & Docs on Gumroad](https://thanhtam27.gumroad.com/l/uwkydg)).

## Contact & Custom Automation Support

Available for remote QA automation, Playwright/RPA scripting, Chrome Extensions, and Full-Stack development (`Python`, `TypeScript`, `React`, `Node.js`):
- Email: `app.thanhtam1006bk@gmail.com`
- GitHub: [@appthanhtam1006bk-ctrl](https://github.com/appthanhtam1006bk-ctrl)
- Digital Products & Templates: [Locator Inspector $5 Kit](https://thanhtam27.gumroad.com/l/zmhccu) | [PenAutoWeb Bundle](https://thanhtam27.gumroad.com/l/uwkydg) | [VietPOS Starter](https://thanhtam27.gumroad.com/l/xpxrer)

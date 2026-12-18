# 401(k) Nondiscrimination Testing Workbench (2026)

Free, browser-local 401(k) nondiscrimination testing workbench. Load an employee census (CSV or XLSX) and get HCE (§414(q)) and key-employee (§416(i)) screening, ADP and ACP tests to the nearest 0.01 percentage point, the Notice 97-2 two-step leveling to the cent, §414(v) catch-up recharacterization (with the SECURE 2.0 §603 Roth catch-up flag), the top-heavy 60% test and 3% minimum, §410(b) coverage ratio, §402(g) / §415(c) exceptions, the 3/15 · 6/30 (EACA) · 12/31 correction calendar with the §4979 excise and Form 5330 worksheet, and a refund / QNEC / safe harbor comparison.

Live: https://loodatools.com/401k-ndt-workbench/

## Privacy
Everything runs in the browser tab. SSN and employee-name columns are dropped at parse time; DOB is converted to age at 12/31 and discarded; no network request carries census data. All data rendering uses `textContent` (no `innerHTML` with data).

## Files
- `index.html` — page, SEO meta, FAQ JSON-LD (14 Q&As, identical to the visible `<details>`), GA4 (`G-T49T0RE5WC`), AdSense (`ca-pub-7997746626451818`), 2 hidden `.ad-slot` placeholders, `<details class="basis">`, ltb quickbar, update log
- `engine.js` — pure calculation engine (browser, QuickJS): limits, HCE/key classification, ADR/ACR, ADP/ACP, leveling, catch-up, top-heavy, coverage, 402(g)/415(c), deadlines/excise, fix options, validation
- `census-parser.js` — shared census CSV/XLSX parser, header auto-mapping, privacy filter (SSN/name/DOB), age computation — reused by the §125 NDT workbench and office workbook generators
- `sample-data.js` — the 25-employee sample company (`Load Sample Company CSV (25 Employees)`)
- `app.js` — UI: 6 tabs, column mapping, live re-run, downloads (correction schedule CSV, Form 5330 CSV, notices CSV, results JSON), print report, mobile sticky verdict bar
- `vendor/xlsx.full.min.js` — SheetJS 0.20.3 (vendored locally for XLSX import; no CDN call)
- `style.css`, `og.png`, `robots.txt`, `sitemap.xml`, `404.html`

## Tests (from `work/401k-ndt-workbench/`)
```
python3 run_tests_quickjs.py       # 421 engine + parser assertions (QuickJS)
python3 tests/crosscheck.py        # independent Fraction-based Python recomputation, 35,378 comparisons, 0 mismatches
python3 tests/verify_browser.py    # Playwright desktop 1280×800 + mobile 390×844, 186 checks
python3 tests/verify_live.py       # live check after deploy
```

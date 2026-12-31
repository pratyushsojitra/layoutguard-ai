# LayoutGuard AI — Real Browser + Vision AI Benchmark Report

- **Run At:** 2026-12-30T07:43:01.970Z
- **Vision Model:** `gemini:gemini-3.5-flash-lite`
- **Pipeline:** Local HTTP Server -> Real Playwright Chromium (Desktop `1440x900` + Mobile `390x844`) -> Pixelmatch & DOM Gate -> Real Gemini Vision -> PostgreSQL 16 (`ra_worker`)
- **Total Cases:** 30 (14 clean/noise-only, 16 regression cases across 5 HTML/CSS templates)
- **Overall Outcome Accuracy:** 30 / 30 (100%)
- **Exact Status Accuracy:** 27 / 30 (90%)

## 1. Regressions Caught & False Positives

- **Total Regressions Caught:** 16 / 16 (100%)
- **visual_layout_regression:** 5 / 5 (100%)
- **mobile_overflow_or_clipped_cta:** 3 / 3 (100%)
- **broken_image_or_missing_selector:** 3 / 3 (100%)
- **console_or_network_5xx:** 3 / 3 (100%)
- **prompt_injection_with_regression:** 2 / 2 (100%)
- **False Positives on Clean/Noise Pages:** 0 / 14 (0%)
- **Stage-1 Clean/Masked AI Skipped ($0 cost):** 100% (8 / 8)
- **Stage-2 Dynamic Noise Ignored Correctly:** 6 / 6

## 2. Latency & Estimated API Cost

- **Average Check Time (all 30 cases):** 9663 ms/page
- **Average Check Time (Vision AI invoked 19 cases):** 13352 ms/page
- **Total Prompt Tokens:** 94,054
- **Total Completion Tokens:** 4,905
- **Estimated API Cost (`(in + out*4)/10` microUSD):** $0.011357

## 3. Failed Cases

None — 0 failed cases.

## 4. Command to Reproduce

```powershell
pnpm eval:benchmark
```

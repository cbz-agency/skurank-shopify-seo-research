# SkuRank Scraper

Source code for the SkuRank e-commerce SEO research study. Reproducible Node.js + Playwright pipeline.

## Setup

```bash
npm install
npx playwright install chromium
```

## Run

```bash
npm run build-list   # 1. Probe Tranco top-1M for Shopify stores, write data/site-list.csv
npm run scrape       # 2. Per site: fetch robots.txt + analyze PDP + schema QA pass, write data/raw-scrape.csv
npm run refine       # 3. Refine description word counts via /products.json body_html + normalize canonical comparison
npm run analyze      # 4. Roll up raw data into data/analysis.csv + data/methodology-log.md
```

Or `npm run all` to chain.

## Resumability

`scrape.mjs` reads existing `data/raw-scrape.csv` on start and skips any URL already processed.
`build-site-list.mjs` reads existing `data/site-list.csv` and skips already-verified domains, resuming from the highest Tranco rank already in the list.

## Notes

- Output lands in `../data/` (relative to the scraper dir).
- All HTTP requests identify with User-Agent `SkuRankResearchBot/1.0`.
- Concurrency tuned for ~4GB heap; bump with `NODE_OPTIONS='--max-old-space-size=8192'` for larger probe ranges.

## Files

- `build-site-list.mjs` — Tranco download + Shopify verification via `/products.json`
- `scrape.mjs` — robots.txt + PDP analysis (Playwright) + schema QA pass
- `refine.mjs` — re-extract word counts from `body_html` and normalize canonical comparison
- `analyze.mjs` — produce `analysis.csv` + `methodology-log.md`
- `wayback-archive.mjs` — submit each PDP to the Wayback Machine for point-in-time verification (`npm run wayback`). Resumable; failed submissions can be retried by re-running.

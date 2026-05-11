# SkuRank E-Commerce SEO Research — 283 Shopify Stores

Public dataset and source code for the research study **"Why ChatGPT Doesn't Recommend Your Products: An Analysis of 283 Shopify Stores"** published by [SkuRank](https://sku-rank.com).

The pillar article and live data appendix live at [sku-rank.com](https://sku-rank.com).

## What's in this repo

- [`scraper/`](./scraper) — the full Node.js + Playwright source code we used to collect the data. Reproducible: anyone can clone this and re-run.
- [`data/site-list.csv`](./data/site-list.csv) — the 283 verified Shopify stores in the sample, with their Tranco traffic rank and product counts.
- [`data/raw-scrape.csv`](./data/raw-scrape.csv) — every measurement captured per store: schema presence, alt text, canonical tags, description word counts, robots.txt rules.
- [`data/analysis.csv`](./data/analysis.csv) — the rolled-up stat targets (numerator, denominator, percentage, methodology note per stat).
- [`data/methodology-log.md`](./data/methodology-log.md) — what we actually did: sample, source, date, tools, limitations.

## Methodology summary

- **Source:** the [Tranco research-grade top-1M traffic-ranked domain list](https://tranco-list.eu/), probed in rank order.
- **Sample:** the first 283 domains that responded as Shopify stores (verified via the public `/products.json` endpoint returning ≥10 products).
- **Date of collection:** 2026-05-10 to 2026-05-11.
- **Tools:** Node 22, Playwright headless Chromium, native `fetch`. Full source in [`scraper/`](./scraper).
- **Schema detection:** two-pass — initial scan, then re-check every "no schema" flag with extended wait + consent banner dismissal.
- **Word count source:** Shopify's authoritative `body_html` field via `/products.json` (not DOM scraping), for accuracy.

Full detail: [`data/methodology-log.md`](./data/methodology-log.md).

## How to reproduce

```bash
cd scraper
npm install
npx playwright install chromium
npm run build-list   # ~1 hr: probe Tranco for Shopify stores
npm run scrape       # ~3-4 hr: per-site PDP + robots.txt + schema QA
npm run analyze      # ~5 sec: roll up into analysis.csv + methodology-log.md
```

Tested on Node 22 / macOS. Should run on Linux without changes.

## How to verify any stat in the published article

Pick any store URL from [`data/site-list.csv`](./data/site-list.csv), then:

1. Open [Google's Rich Results Test](https://search.google.com/test/rich-results)
2. Paste the product URL from `data/raw-scrape.csv` (column `pdp_url`)
3. Inspect the schema findings

Our row in `raw-scrape.csv` should match what Google's tool reports. If you find a discrepancy, please open an issue — we want the data to be defensible.

## Removal policy

If your store appears in this sample and you'd prefer to be removed from named examples in the article body, email `research@sku-rank.com`. We'll redact your store name from the published article and republish. Aggregate statistics are preserved (your data point continues to contribute to the 283-store sample without your name attached).

## License

- **Code** (`scraper/`): [MIT License](./LICENSE-CODE)
- **Data** (`data/`): [Creative Commons Attribution 4.0 International (CC BY 4.0)](./LICENSE-DATA)

Cite as:

> SkuRank Research Team (2026). *Why ChatGPT Doesn't Recommend Your Products: An Analysis of 283 Shopify Stores.* Dataset and source code, v1.0. https://github.com/[org]/skurank-shopify-seo-research

## Limitations (read before citing)

- **Sample skews to higher-traffic stores.** The Tranco top 200K is not representative of brand-new stores or very long-tail e-commerce.
- **Single-platform.** Findings apply to Shopify and do not generalize to WooCommerce, Magento, BigCommerce, or custom builds.
- **Snapshot in time.** `robots.txt` and schema can change. The data reflects what we observed on the collection dates above.
- **Theme detection is partial.** Many stores don't expose theme metadata, so theme-sliced findings cover a subset of the sample.

## Tranco attribution

This work uses the Tranco list, available at https://tranco-list.eu/, generated on [date used].

> Le Pochat, Victor, et al. "Tranco: A research-oriented top sites ranking hardened against manipulation." Proceedings of NDSS 2019.

## Contact

`research@sku-rank.com`

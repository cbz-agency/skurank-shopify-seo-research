# Methodology Log — SkuRank Tier 2 Study

**Generated:** 2026-05-11T12:48:32.467Z

## Sample

- Total sites attempted: 321
- Successful (ok): 283
- Excluded (no_pdp): 10
- Excluded (errors): 7

## Top themes detected (top 10 by count)

- unknown: 155
- main: 3
- wyze.com-storefront-prod\/main: 2
- production: 2
- prod theme: 2
- warehouse: 2
- production | acn: 1
- shoppers-nad\/main-live- 5\/07\/2026: 1
- rr_shopify_template\/shopify-online-1217-backup: 1
- os-prd: 1

## Headline numbers (post-QA)

- AI bot blocking — GPTBot blocked in robots.txt: 2.2% (n=278)
- AI bot blocking — ClaudeBot blocked: 0.7% (n=278)
- AI bot blocking — PerplexityBot blocked: 0% (n=278)
- AI bot blocking — Google-Extended blocked: 1.4% (n=278)
- AI bot blocking — at least one major AI bot blocked: 2.1% (n=283)
- PDPs missing Product schema (post-QA): 36% (n=283)
- PDPs missing AggregateRating despite displaying review widget: 80.8% (n=120)
- PDPs missing Offer.availability flag: 41.7% (n=283)
- PDPs missing breadcrumb schema: 78.4% (n=283)
- PDPs with FAQ schema (rare/underused): 1.1% (n=283)

## Notes

- Sample sourced from the Tranco research-grade top-1M traffic-ranked domain list (https://tranco-list.eu), probed in rank order until 283 verified Shopify stores were collected.
- Verified as Shopify via `/products.json` endpoint returning ≥10 products.
- Product descriptions extracted from Shopify's authoritative `body_html` field via `/products.json` (not DOM scraping) for accurate word counts.
- Schema detection used a second-pass QA with 12s extended wait + consent banner dismissal on every site flagged "no Product schema" in pass 1.
- Robots.txt parsed with strict per-User-agent group logic; we count only Disallow: / appearing under the named bot's group, with no Allow: / override.
- Canonical validity normalized for trailing slashes, www prefix, and locale path segments before comparison.
- All scrapes used headless Chromium with a desktop user agent.

## Limitations

- Sample skews toward higher-traffic stores (Tranco top 200K) — not representative of brand-new stores.
- Single-platform sample (Shopify only) — findings do not generalize to WooCommerce, Magento, BigCommerce.
- Snapshot in time — robots.txt and schema can change.
- Theme homogeneity may concentrate certain failures in one theme (see top themes above).
- Description word count extraction depends on common Shopify selectors; some custom themes may not be captured cleanly.

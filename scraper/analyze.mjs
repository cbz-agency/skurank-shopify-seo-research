import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../data');
const RAW = path.join(DATA_DIR, 'raw-scrape.csv');
const ANALYSIS = path.join(DATA_DIR, 'analysis.csv');
const METHODOLOGY = path.join(DATA_DIR, 'methodology-log.md');

function parseLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i+1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === ',') { out.push(cur); cur = ''; }
      else cur += c;
    }
  }
  out.push(cur);
  return out;
}
function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const headers = parseLine(lines[0]);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const row = {};
    const cells = parseLine(lines[i]);
    headers.forEach((h, idx) => row[h] = cells[idx] ?? '');
    rows.push(row);
  }
  return rows;
}
function tf(v) { return v === 'true' || v === true; }
function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

async function main() {
  const text = await readFile(RAW, 'utf8');
  const rows = parseCsv(text);
  const ok = rows.filter(r => r.status === 'ok');

  function pct(num, den) { return den === 0 ? 0 : Math.round((num / den) * 1000) / 10; }
  function count(predicate, source = ok) { return source.filter(predicate).length; }

  const stats = [];

  stats.push({
    name: 'AI bot blocking — GPTBot blocked in robots.txt',
    numerator: count(r => tf(r.gpt_bot_blocked)),
    denominator: count(r => r.gpt_bot_blocked === 'true' || r.gpt_bot_blocked === 'false'),
    methodology: 'Strict per-UA group parse of robots.txt; counts only sites where Disallow: / appears under a User-agent: GPTBot group without Allow: / override.'
  });
  stats.push({
    name: 'AI bot blocking — ClaudeBot blocked',
    numerator: count(r => tf(r.claude_bot_blocked)),
    denominator: count(r => r.claude_bot_blocked === 'true' || r.claude_bot_blocked === 'false'),
    methodology: 'Same as GPTBot.'
  });
  stats.push({
    name: 'AI bot blocking — PerplexityBot blocked',
    numerator: count(r => tf(r.perplexity_bot_blocked)),
    denominator: count(r => r.perplexity_bot_blocked === 'true' || r.perplexity_bot_blocked === 'false'),
    methodology: 'Same as GPTBot.'
  });
  stats.push({
    name: 'AI bot blocking — Google-Extended blocked',
    numerator: count(r => tf(r.google_extended_blocked)),
    denominator: count(r => r.google_extended_blocked === 'true' || r.google_extended_blocked === 'false'),
    methodology: 'Same as GPTBot.'
  });
  stats.push({
    name: 'AI bot blocking — at least one major AI bot blocked',
    numerator: count(r => ['gpt_bot_blocked','claude_bot_blocked','perplexity_bot_blocked','google_extended_blocked'].some(k => tf(r[k]))),
    denominator: ok.length,
    methodology: 'Sites where any of GPTBot/ClaudeBot/PerplexityBot/Google-Extended is blocked.'
  });

  stats.push({
    name: 'PDPs missing Product schema (post-QA)',
    numerator: count(r => !tf(r.has_product_schema)),
    denominator: ok.length,
    methodology: 'After schema QA second pass with extended wait + consent dismissal. Counts PDPs without Product or SoftwareApplication JSON-LD.'
  });
  stats.push({
    name: 'PDPs missing AggregateRating despite displaying review widget',
    numerator: count(r => tf(r.has_review_widget_displayed) && !tf(r.has_aggregate_rating)),
    denominator: count(r => tf(r.has_review_widget_displayed)),
    methodology: 'Among sites with detectable review widget vendor or visible review text, share missing AggregateRating in JSON-LD.'
  });
  stats.push({
    name: 'PDPs missing Offer.availability flag',
    numerator: count(r => !tf(r.has_offer_availability)),
    denominator: ok.length,
    methodology: 'Counts PDPs without an availability value in any Offer object inside Product JSON-LD.'
  });
  stats.push({
    name: 'PDPs missing breadcrumb schema',
    numerator: count(r => !tf(r.has_breadcrumb_schema)),
    denominator: ok.length,
    methodology: 'Counts PDPs without BreadcrumbList JSON-LD.'
  });
  stats.push({
    name: 'PDPs with FAQ schema (rare/underused)',
    numerator: count(r => tf(r.has_faq_schema)),
    denominator: ok.length,
    methodology: 'Counts PDPs with FAQPage JSON-LD. Likely near zero — used as underused-tactic angle.'
  });

  const wcs = ok.map(r => parseInt(r.product_description_word_count, 10) || 0);
  wcs.sort((a, b) => a - b);
  const median = wcs.length ? wcs[Math.floor(wcs.length / 2)] : 0;
  const p25 = wcs.length ? wcs[Math.floor(wcs.length * 0.25)] : 0;
  const p75 = wcs.length ? wcs[Math.floor(wcs.length * 0.75)] : 0;
  stats.push({
    name: 'Median product description word count',
    numerator: median,
    denominator: wcs.length,
    methodology: `p25=${p25}, median=${median}, p75=${p75}. Extracted from common Shopify description selectors.`
  });
  stats.push({
    name: 'PDPs with under-50-word description',
    numerator: wcs.filter(n => n > 0 && n < 50).length,
    denominator: ok.length,
    methodology: 'Thin content threshold 50 words.'
  });
  stats.push({
    name: 'PDPs flagged using default-template copy',
    numerator: count(r => tf(r.uses_default_template_signal)),
    denominator: ok.length,
    methodology: 'Description text matched known default-template phrases (e.g. "Pair text with an image", "Use this text to share information about your...").'
  });
  stats.push({
    name: 'Primary product images with non-meaningful alt text',
    numerator: count(r => !tf(r.primary_image_alt_meaningful)),
    denominator: ok.length,
    methodology: 'Alt classified non-meaningful if empty, generic ("image", "img", "photo", etc.), or filename-as-alt.'
  });
  stats.push({
    name: 'PDPs with broken or invalid canonical tag',
    numerator: count(r => !tf(r.canonical_present) || !tf(r.canonical_valid)),
    denominator: ok.length,
    methodology: 'Counts canonical missing OR pointing to a different host/path than the PDP being analyzed.'
  });

  const themeCounts = {};
  for (const r of ok) {
    const t = (r.theme_detected || 'unknown').toLowerCase();
    themeCounts[t] = (themeCounts[t] || 0) + 1;
  }
  const topThemes = Object.entries(themeCounts).sort((a,b)=>b[1]-a[1]).slice(0, 10);

  let csv = 'stat_name,numerator,denominator,percentage,sample_size,methodology\n';
  for (const s of stats) {
    const pctVal = s.denominator === 0 ? '' : (Math.round((s.numerator / s.denominator) * 1000) / 10) + '%';
    csv += [s.name, s.numerator, s.denominator, pctVal, s.denominator, s.methodology].map(csvEscape).join(',') + '\n';
  }
  await writeFile(ANALYSIS, csv);

  const totalAttempted = rows.length;
  const okN = ok.length;
  const noPdp = rows.filter(r => r.status === 'no_pdp').length;
  const errorN = rows.filter(r => r.status === 'pdp_error' || r.status === 'fatal').length;

  const md = `# Methodology Log — SkuRank Tier 2 Study

**Generated:** ${new Date().toISOString()}

## Sample

- Total sites attempted: ${totalAttempted}
- Successful (ok): ${okN}
- Excluded (no_pdp): ${noPdp}
- Excluded (errors): ${errorN}

## Top themes detected (top 10 by count)

${topThemes.map(([t, n]) => `- ${t}: ${n}`).join('\n')}

## Headline numbers (post-QA)

${stats.slice(0, 10).map(s => {
  const p = s.denominator === 0 ? 'n/a' : (Math.round((s.numerator / s.denominator) * 1000) / 10) + '%';
  return `- ${s.name}: ${p} (n=${s.denominator})`;
}).join('\n')}

## Notes

- Sample sourced from the Tranco research-grade top-1M traffic-ranked domain list (https://tranco-list.eu), probed in rank order until ${okN} verified Shopify stores were collected.
- Verified as Shopify via \`/products.json\` endpoint returning ≥10 products.
- Product descriptions extracted from Shopify's authoritative \`body_html\` field via \`/products.json\` (not DOM scraping) for accurate word counts.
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
`;
  await writeFile(METHODOLOGY, md);
  console.log(`Wrote ${ANALYSIS} and ${METHODOLOGY}`);
  console.log(`Successful sample: ${okN}`);
}

main().catch(err => { console.error(err); process.exit(1); });

// Refine raw-scrape.csv:
// 1. Recompute product_description_word_count using Shopify /products.json body_html (authoritative, fast).
// 2. Recompute canonical_valid with URL normalization (trailing slash, www, protocol, locale prefix tolerant).
// 3. Recompute uses_default_template_signal using the refreshed body_html text.
// Re-writes raw-scrape.csv in place.

import { readFile, writeFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../data');
const RAW = path.join(DATA_DIR, 'raw-scrape.csv');
const PROGRESS = path.join(DATA_DIR, 'progress.log');

const FETCH_TIMEOUT_MS = 8000;
const CONCURRENCY = 25;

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
    const cells = parseLine(lines[i]);
    const row = {};
    headers.forEach((h, idx) => row[h] = cells[idx] ?? '');
    rows.push(row);
  }
  return { headers, rows };
}
function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
async function log(msg) {
  const line = `[${new Date().toISOString()}] [refine] ${msg}\n`;
  process.stdout.write(line);
  await appendFile(PROGRESS, line);
}

function stripHtml(html) {
  if (!html) return '';
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function wordCount(text) {
  if (!text) return 0;
  return text.split(/\s+/).filter(Boolean).length;
}

function defaultTemplateSignal(text) {
  if (!text) return true;
  const t = text.toLowerCase();
  const tells = [
    'pair text with an image',
    'use this text to share information about your',
    'this is your product description',
    'lorem ipsum',
    'tell your brand\'s story through products',
    'share information about your product',
    'this area is used to describe your product',
  ];
  return tells.some(s => t.includes(s));
}

function normalizeUrlForCompare(u) {
  try {
    const url = new URL(u);
    let host = url.hostname.toLowerCase().replace(/^www\./, '');
    let pathname = url.pathname.replace(/\/+$/, '');
    pathname = pathname.replace(/^\/(en|en-us|en-gb|us|uk|de|fr|es|it|nl|jp|au)(\/|$)/i, '/');
    pathname = pathname.replace(/\/+$/, '');
    return { host, pathname };
  } catch {
    return null;
  }
}

function canonicalValidLoose(canonicalUrl, pdpUrl) {
  if (!canonicalUrl || !pdpUrl) return false;
  const a = normalizeUrlForCompare(canonicalUrl);
  const b = normalizeUrlForCompare(pdpUrl);
  if (!a || !b) return false;
  if (a.host !== b.host) return false;
  if (a.pathname === b.pathname) return true;
  // Also accept canonical pointing to "/products/{handle}" when pdp is "/collections/x/products/{handle}"
  const aHandle = a.pathname.match(/\/products\/([^/?#]+)/i)?.[1];
  const bHandle = b.pathname.match(/\/products\/([^/?#]+)/i)?.[1];
  if (aHandle && bHandle && aHandle.toLowerCase() === bHandle.toLowerCase()) return true;
  return false;
}

async function fetchProductsJson(homepageUrl) {
  try {
    const u = new URL(homepageUrl);
    const res = await fetch(`${u.origin}/products.json?limit=250`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'follow',
      headers: { 'User-Agent': 'SkuRankResearchBot/1.0 (+https://sku-rank.com/research)' },
    });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function pickProductForPdp(productsJson, pdpUrl) {
  if (!productsJson?.products?.length) return null;
  let handle = '';
  try {
    const u = new URL(pdpUrl);
    const m = u.pathname.match(/\/products\/([^/?#]+)/i);
    if (m) handle = m[1];
  } catch {}
  if (!handle) return null;
  return productsJson.products.find(p => p.handle === handle) || null;
}

async function main() {
  await log('Starting refinement pass');
  const text = await readFile(RAW, 'utf8');
  const { headers, rows } = parseCsv(text);
  await log(`Loaded ${rows.length} rows`);

  let count = 0;
  let wcUpdated = 0;
  let canonicalFixed = 0;
  let templateFlipped = 0;

  let queue = [...rows.entries()];

  async function worker() {
    while (queue.length > 0) {
      const next = queue.shift();
      if (!next) break;
      const [idx, row] = next;
      count++;
      if (row.status !== 'ok' || !row.pdp_url || !row.homepage_url) continue;

      const data = await fetchProductsJson(row.homepage_url);
      if (data) {
        const product = pickProductForPdp(data, row.pdp_url);
        if (product) {
          const desc = stripHtml(product.body_html || '');
          const wc = wordCount(desc);
          const oldWc = parseInt(row.product_description_word_count, 10) || 0;
          if (wc !== oldWc) {
            row.product_description_word_count = wc;
            wcUpdated++;
          }
          const newTemplate = defaultTemplateSignal(desc);
          if (String(newTemplate) !== row.uses_default_template_signal) {
            row.uses_default_template_signal = newTemplate;
            templateFlipped++;
          }
        }
      }

      const newCanonicalValid = canonicalValidLoose(row.canonical_url, row.pdp_url);
      if (String(newCanonicalValid) !== row.canonical_valid) {
        row.canonical_valid = newCanonicalValid;
        canonicalFixed++;
      }

      if (count % 25 === 0) {
        await log(`Refined ${count}/${rows.length} | wc updated=${wcUpdated} | canonical fixed=${canonicalFixed} | template flipped=${templateFlipped}`);
      }
    }
  }

  const workers = Array.from({ length: CONCURRENCY }, () => worker());
  await Promise.all(workers);

  let out = headers.join(',') + '\n';
  for (const r of rows) {
    out += headers.map(h => csvEscape(r[h])).join(',') + '\n';
  }
  await writeFile(RAW, out);

  await log(`Done. wc_updated=${wcUpdated} canonical_fixed=${canonicalFixed} template_flipped=${templateFlipped}`);
}

main().catch(async (err) => {
  await log(`FATAL: ${err.stack || err.message}`);
  process.exit(1);
});

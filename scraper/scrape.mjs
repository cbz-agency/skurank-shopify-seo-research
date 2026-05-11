import { chromium } from 'playwright';
import { writeFile, appendFile, readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../data');
const SITE_LIST = path.join(DATA_DIR, 'site-list.csv');
const RAW = path.join(DATA_DIR, 'raw-scrape.csv');
const PROGRESS = path.join(DATA_DIR, 'progress.log');

const RAW_HEADERS = [
  'company_name','homepage_url','status','theme_detected',
  'gpt_bot_blocked','claude_bot_blocked','perplexity_bot_blocked','google_extended_blocked','common_crawl_blocked',
  'pdp_url','has_product_schema','has_aggregate_rating','has_offer','has_offer_availability','availability_value','has_breadcrumb_schema','has_faq_schema',
  'has_review_widget_displayed','review_widget_vendor',
  'product_description_word_count','uses_default_template_signal',
  'primary_image_alt_text','primary_image_alt_meaningful',
  'canonical_present','canonical_valid','canonical_url',
  'has_starting_price_displayed',
  'schema_qa_pass','error_note'
];

function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
function csvRow(obj) {
  return RAW_HEADERS.map(h => csvEscape(obj[h])).join(',') + '\n';
}
async function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  process.stdout.write(line);
  await appendFile(PROGRESS, line);
}

function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const headers = lines[0].split(',');
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const row = {};
    const cells = parseLine(lines[i]);
    headers.forEach((h, idx) => row[h] = cells[idx]);
    rows.push(row);
  }
  return rows;
}
function parseLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i+1] === '"') { cur += '"'; i++; }
      else if (c === '"') { inQ = false; }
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

async function fetchRobots(homepageUrl) {
  try {
    const u = new URL(homepageUrl);
    const res = await fetch(`${u.origin}/robots.txt`, {
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'SkuRankResearchBot/1.0' },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

function isBotBlocked(robotsTxt, botName) {
  if (!robotsTxt) return null;
  const lines = robotsTxt.split(/\r?\n/);
  let active = false;
  for (const raw of lines) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    if (/^user-agent\s*:/i.test(line)) {
      const ua = line.split(':')[1].trim().toLowerCase();
      active = ua === botName.toLowerCase() || ua === '*' && active;
      if (ua === botName.toLowerCase()) active = true;
      else if (ua !== '*') active = false;
    } else if (active && /^disallow\s*:/i.test(line)) {
      const path = line.split(':').slice(1).join(':').trim();
      if (path === '/') return true;
    }
  }
  return false;
}

function isBotBlockedStrict(robotsTxt, botName) {
  if (!robotsTxt) return null;
  const lines = robotsTxt.split(/\r?\n/);
  const groups = [];
  let current = null;
  for (const raw of lines) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const directive = m[1].toLowerCase();
    const value = m[2].trim();
    if (directive === 'user-agent') {
      if (!current || current.disallows.length || current.allows.length) {
        current = { uas: [value.toLowerCase()], disallows: [], allows: [] };
        groups.push(current);
      } else {
        current.uas.push(value.toLowerCase());
      }
    } else if (directive === 'disallow' && current) {
      current.disallows.push(value);
    } else if (directive === 'allow' && current) {
      current.allows.push(value);
    }
  }
  const target = botName.toLowerCase();
  const targetGroup = groups.find(g => g.uas.includes(target));
  if (targetGroup) {
    return targetGroup.disallows.includes('/') && !targetGroup.allows.includes('/');
  }
  const wild = groups.find(g => g.uas.includes('*'));
  if (wild) {
    return wild.disallows.includes('/') && !wild.allows.includes('/');
  }
  return false;
}

async function pickPdp(homepageUrl) {
  try {
    const u = new URL(homepageUrl);
    const res = await fetch(`${u.origin}/products.json?limit=50`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.products?.length) return null;
    const candidates = data.products.filter(p => p.published_at && p.handle);
    if (!candidates.length) return null;
    const pick = candidates[Math.floor(candidates.length / 2)];
    return `${u.origin}/products/${pick.handle}`;
  } catch {
    return null;
  }
}

async function analyzePage(page, url, opts = {}) {
  const waitMs = opts.waitMs || 4000;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (opts.dismissConsent) {
    try {
      const consentSelectors = [
        'button:has-text("Accept")','button:has-text("Accept all")','button:has-text("I agree")',
        'button:has-text("Got it")','button:has-text("OK")','#onetrust-accept-btn-handler',
      ];
      for (const sel of consentSelectors) {
        const btn = page.locator(sel).first();
        if (await btn.count() > 0) { await btn.click({ timeout: 1500 }).catch(()=>{}); break; }
      }
    } catch {}
  }
  await page.waitForTimeout(waitMs);

  const data = await page.evaluate(() => {
    const out = {};
    const ldNodes = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
    const schemas = [];
    for (const node of ldNodes) {
      try {
        const text = node.textContent?.trim();
        if (!text) continue;
        const parsed = JSON.parse(text);
        const items = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of items) {
          if (item && item['@graph'] && Array.isArray(item['@graph'])) {
            for (const g of item['@graph']) schemas.push(g);
          } else {
            schemas.push(item);
          }
        }
      } catch {}
    }
    const types = schemas.map(s => Array.isArray(s?.['@type']) ? s['@type'] : [s?.['@type']]).flat().filter(Boolean);
    out.types = types;
    out.has_product_schema = types.some(t => t === 'Product' || t === 'SoftwareApplication');
    const productNode = schemas.find(s => {
      const t = Array.isArray(s?.['@type']) ? s['@type'] : [s?.['@type']];
      return t.includes('Product');
    });
    out.has_aggregate_rating = !!(productNode?.aggregateRating);
    const offer = productNode?.offers;
    const offers = Array.isArray(offer) ? offer : (offer ? [offer] : []);
    out.has_offer = offers.length > 0;
    let availability = '';
    for (const o of offers) {
      if (o?.availability) { availability = String(o.availability); break; }
    }
    out.availability_value = availability;
    out.has_offer_availability = !!availability;
    out.has_breadcrumb_schema = types.includes('BreadcrumbList');
    out.has_faq_schema = types.includes('FAQPage');

    const reviewVendors = [
      ['judge.me', 'judgeme'],['loox', 'loox'],['stamped', 'stamped'],['yotpo', 'yotpo'],
      ['okendo', 'okendo'],['shopify-product-reviews', 'shopify-default'],['junip', 'junip'],
      ['reviews.io', 'reviews-io'],['trustpilot', 'trustpilot-widget'],
    ];
    let widget = '';
    const html = document.documentElement.outerHTML.toLowerCase();
    for (const [needle, label] of reviewVendors) {
      if (html.includes(needle)) { widget = label; break; }
    }
    out.review_widget_vendor = widget;
    const visibleReviewText = !!document.body.innerText.match(/(based on \d+ reviews|\d+ reviews|customer reviews)/i);
    out.has_review_widget_displayed = !!widget || visibleReviewText;

    const can = document.querySelector('link[rel="canonical"]');
    out.canonical_present = !!can;
    out.canonical_url = can ? can.href : '';

    const descSelectors = [
      '.product-single__description','.product__description','.product-description','#ProductDescription',
      '[data-product-description]','.rte','[itemprop="description"]',
    ];
    let descText = '';
    for (const sel of descSelectors) {
      const el = document.querySelector(sel);
      if (el && el.textContent && el.textContent.trim().length > descText.length) descText = el.textContent.trim();
    }
    out.product_description_text = descText.slice(0, 4000);
    out.product_description_word_count = descText ? descText.split(/\s+/).filter(Boolean).length : 0;

    const imgSelectors = [
      '.product__media img','.product-single__photo img','[data-product-image] img',
      '.product-image img','main img[alt]','.product img',
    ];
    let primaryAlt = '';
    for (const sel of imgSelectors) {
      const img = document.querySelector(sel);
      if (img) { primaryAlt = img.getAttribute('alt') || ''; break; }
    }
    out.primary_image_alt_text = primaryAlt;

    let theme = '';
    const themeMatches = html.match(/shopify\.theme\s*=\s*\{[^}]*?"name"\s*:\s*"([^"]+)"/i);
    if (themeMatches) theme = themeMatches[1];
    if (!theme) {
      const m2 = html.match(/"theme_name"\s*:\s*"([^"]+)"/i);
      if (m2) theme = m2[1];
    }
    out.theme_detected = theme;

    const priceSel = ['.price','[data-product-price]','.product__price','.price-item--regular','[itemprop="price"]'];
    let priceFound = false;
    for (const sel of priceSel) {
      const el = document.querySelector(sel);
      if (el && el.textContent && /[\d.,]/.test(el.textContent)) { priceFound = true; break; }
    }
    out.has_starting_price_displayed = priceFound;

    return out;
  });

  return data;
}

function altMeaningful(alt) {
  if (!alt) return false;
  const a = alt.trim().toLowerCase();
  if (a.length < 3) return false;
  if (/^(image|img|photo|picture|product|untitled|default|dsc[_\s]?\d+|img[_\s]?\d+)$/i.test(a)) return false;
  if (/\.(jpe?g|png|webp|gif|avif)$/i.test(a)) return false;
  return true;
}
function defaultTemplateSignal(text) {
  if (!text) return true;
  const t = text.toLowerCase();
  const tells = [
    'pair text with an image',
    'use this text to share information about your',
    'this is your product description',
    'lorem ipsum',
  ];
  return tells.some(s => t.includes(s));
}
function canonicalValid(canonicalUrl, pdpUrl) {
  if (!canonicalUrl) return false;
  try {
    const a = new URL(canonicalUrl);
    const b = new URL(pdpUrl);
    if (a.hostname !== b.hostname) return false;
    return a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '');
  } catch { return false; }
}

async function loadProcessed() {
  if (!existsSync(RAW)) return new Set();
  const text = await readFile(RAW, 'utf8');
  const rows = parseCsv(text);
  return new Set(rows.map(r => r.homepage_url));
}

async function main() {
  if (!existsSync(DATA_DIR)) await mkdir(DATA_DIR, { recursive: true });
  const siteListText = await readFile(SITE_LIST, 'utf8');
  const sites = parseCsv(siteListText);
  await log(`Loaded ${sites.length} sites from list`);

  const processed = await loadProcessed();
  if (processed.size === 0) await writeFile(RAW, RAW_HEADERS.join(',') + '\n');
  await log(`Resuming. Already processed: ${processed.size}`);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 900 },
    javaScriptEnabled: true,
  });

  const start = Date.now();
  let count = 0;
  const flaggedNoSchema = [];

  for (const site of sites) {
    if (processed.has(site.homepage_url)) continue;
    count++;
    const t0 = Date.now();
    const row = { ...Object.fromEntries(RAW_HEADERS.map(h => [h, ''])) };
    row.company_name = site.company_name;
    row.homepage_url = site.homepage_url;

    try {
      const robots = await fetchRobots(site.homepage_url);
      row.gpt_bot_blocked = robots == null ? '' : isBotBlockedStrict(robots, 'GPTBot');
      row.claude_bot_blocked = robots == null ? '' : isBotBlockedStrict(robots, 'ClaudeBot');
      row.perplexity_bot_blocked = robots == null ? '' : isBotBlockedStrict(robots, 'PerplexityBot');
      row.google_extended_blocked = robots == null ? '' : isBotBlockedStrict(robots, 'Google-Extended');
      row.common_crawl_blocked = robots == null ? '' : isBotBlockedStrict(robots, 'CCBot');

      const pdpUrl = await pickPdp(site.homepage_url);
      if (!pdpUrl) {
        row.status = 'no_pdp';
        row.error_note = 'could not select PDP from /products.json';
        await appendFile(RAW, csvRow(row));
        if (count % 5 === 0) await log(`Processed ${count} | ${site.homepage_url} | no PDP`);
        continue;
      }
      row.pdp_url = pdpUrl;

      const page = await context.newPage();
      try {
        const data = await analyzePage(page, pdpUrl, { waitMs: 4000 });
        row.theme_detected = data.theme_detected;
        row.has_product_schema = data.has_product_schema;
        row.has_aggregate_rating = data.has_aggregate_rating;
        row.has_offer = data.has_offer;
        row.has_offer_availability = data.has_offer_availability;
        row.availability_value = data.availability_value;
        row.has_breadcrumb_schema = data.has_breadcrumb_schema;
        row.has_faq_schema = data.has_faq_schema;
        row.has_review_widget_displayed = data.has_review_widget_displayed;
        row.review_widget_vendor = data.review_widget_vendor;
        row.product_description_word_count = data.product_description_word_count;
        row.uses_default_template_signal = defaultTemplateSignal(data.product_description_text);
        row.primary_image_alt_text = data.primary_image_alt_text;
        row.primary_image_alt_meaningful = altMeaningful(data.primary_image_alt_text);
        row.canonical_present = data.canonical_present;
        row.canonical_url = data.canonical_url;
        row.canonical_valid = canonicalValid(data.canonical_url, pdpUrl);
        row.has_starting_price_displayed = data.has_starting_price_displayed;
        row.status = 'ok';

        if (!data.has_product_schema) flaggedNoSchema.push({ url: pdpUrl, idx: sites.indexOf(site) });
      } catch (err) {
        row.status = 'pdp_error';
        row.error_note = String(err.message || err).slice(0, 300);
      } finally {
        await page.close().catch(()=>{});
      }
    } catch (err) {
      row.status = 'fatal';
      row.error_note = String(err.message || err).slice(0, 300);
    }

    await appendFile(RAW, csvRow(row));
    const elapsed = Math.round((Date.now() - start) / 1000);
    if (count % 5 === 0) {
      await log(`Processed ${count} | last: ${site.homepage_url} | site_ms=${Date.now()-t0} | elapsed=${elapsed}s`);
    }
  }

  await log(`Pass 1 complete. Sites processed this run: ${count}. Flagged no-schema for QA: ${flaggedNoSchema.length}`);

  if (flaggedNoSchema.length > 0) {
    await log(`Starting schema QA second pass on ${flaggedNoSchema.length} sites`);
    const allText = await readFile(RAW, 'utf8');
    const allRows = parseCsv(allText);
    const byUrl = new Map(allRows.map(r => [r.pdp_url, r]));

    let qaCount = 0;
    for (const { url } of flaggedNoSchema) {
      qaCount++;
      const page = await context.newPage();
      try {
        const data = await analyzePage(page, url, { waitMs: 12000, dismissConsent: true });
        const row = byUrl.get(url);
        if (row) {
          if (data.has_product_schema) {
            row.has_product_schema = true;
            row.has_aggregate_rating = data.has_aggregate_rating;
            row.has_offer = data.has_offer;
            row.has_offer_availability = data.has_offer_availability;
            row.availability_value = data.availability_value;
            row.schema_qa_pass = 'flipped_to_present';
          } else {
            row.schema_qa_pass = 'confirmed_missing';
          }
        }
      } catch (err) {
        const row = byUrl.get(url);
        if (row) row.schema_qa_pass = `qa_error:${String(err.message || err).slice(0, 80)}`;
      } finally {
        await page.close().catch(()=>{});
      }
      if (qaCount % 10 === 0) await log(`QA pass ${qaCount}/${flaggedNoSchema.length}`);
    }

    let out = RAW_HEADERS.join(',') + '\n';
    for (const r of allRows) out += csvRow(r);
    await writeFile(RAW, out);
    await log('QA pass written back to raw-scrape.csv');
  }

  await browser.close();
  await log('Scrape complete');
}

main().catch(async (err) => {
  await log(`FATAL: ${err.stack || err.message}`);
  process.exit(1);
});

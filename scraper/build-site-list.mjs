import { writeFile, appendFile, mkdir, readFile } from 'node:fs/promises';
import { existsSync, createWriteStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../data');
const SITE_LIST = path.join(DATA_DIR, 'site-list.csv');
const PROGRESS = path.join(DATA_DIR, 'progress.log');
const TRANCO_ZIP = path.join(DATA_DIR, 'tranco-top1m.csv.zip');
const TRANCO_CSV = path.join(DATA_DIR, 'tranco-top1m.csv');

const TARGET_N = 300;
const PROBE_LIMIT = 200000;
const PROBE_TIMEOUT_MS = 6000;
const PROBE_CONCURRENCY = 40;

function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
async function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  process.stdout.write(line);
  await appendFile(PROGRESS, line);
}

async function downloadTranco() {
  if (existsSync(TRANCO_CSV)) {
    await log('Tranco CSV already present, skipping download');
    return;
  }
  await log('Downloading Tranco top-1M list');
  execFileSync('curl', ['-L', '-s', '-o', TRANCO_ZIP, 'https://tranco-list.eu/top-1m.csv.zip'], { stdio: 'inherit' });
  await log('Unzipping Tranco list');
  execFileSync('unzip', ['-o', '-d', DATA_DIR, TRANCO_ZIP], { stdio: 'inherit' });
  // The unzipped file is named "top-1m.csv"
  const unzipped = path.join(DATA_DIR, 'top-1m.csv');
  if (existsSync(unzipped)) {
    execFileSync('mv', [unzipped, TRANCO_CSV]);
  }
  await log('Tranco ready');
}

async function loadDomains(limit) {
  const text = await readFile(TRANCO_CSV, 'utf8');
  const lines = text.trim().split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length && out.length < limit; i++) {
    const [rank, domain] = lines[i].split(',');
    if (!domain) continue;
    out.push({ rank: parseInt(rank, 10), domain: domain.trim() });
  }
  return out;
}

async function probeShopify(domain) {
  for (const proto of ['https://', 'http://']) {
    try {
      const url = `${proto}${domain}/products.json?limit=1`;
      const res = await fetch(url, {
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        redirect: 'follow',
        headers: { 'User-Agent': 'SkuRankResearchBot/1.0 (+https://sku-rank.com/research)' },
      });
      if (!res.ok) continue;
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json')) continue;
      const data = await res.json();
      if (!data || !Array.isArray(data.products)) continue;
      // Now grab full count
      const url2 = `${proto}${domain}/products.json?limit=250`;
      try {
        const res2 = await fetch(url2, {
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
          redirect: 'follow',
          headers: { 'User-Agent': 'SkuRankResearchBot/1.0 (+https://sku-rank.com/research)' },
        });
        if (res2.ok) {
          const d2 = await res2.json();
          if (d2 && Array.isArray(d2.products)) {
            return { isShopify: true, productCount: d2.products.length, homepageUrl: `${proto}${domain}` };
          }
        }
      } catch {}
      return { isShopify: true, productCount: data.products.length, homepageUrl: `${proto}${domain}` };
    } catch {}
  }
  return null;
}

async function main() {
  if (!existsSync(DATA_DIR)) await mkdir(DATA_DIR, { recursive: true });
  await log('Starting site list build (Tranco source)');

  await downloadTranco();
  const domains = await loadDomains(PROBE_LIMIT);
  await log(`Loaded ${domains.length} domains from Tranco. Probing for Shopify...`);

  // Resume support: load existing site list to skip already-verified domains
  // and start probing from the highest tranco_rank already in the list.
  let alreadyVerified = new Set();
  let resumeFromRank = 0;
  if (existsSync(SITE_LIST)) {
    const text = await readFile(SITE_LIST, 'utf8');
    const lines = text.trim().split(/\r?\n/);
    for (let i = 1; i < lines.length; i++) {
      const cells = lines[i].split(',');
      if (cells.length >= 4) {
        alreadyVerified.add(cells[0]);
        const r = parseInt(cells[3], 10);
        if (Number.isFinite(r) && r > resumeFromRank) resumeFromRank = r;
      }
    }
    await log(`Resume: ${alreadyVerified.size} already verified, last rank ${resumeFromRank}`);
  } else {
    await writeFile(
      SITE_LIST,
      'company_name,homepage_url,source,tranco_rank,shopify_verified,product_count\n'
    );
  }

  let probed = 0;
  let verified = alreadyVerified.size;
  // Skip domains we've already verified, and skip ranks at or below where we left off.
  let queue = domains.filter(d => d.rank > resumeFromRank && !alreadyVerified.has(d.domain));
  await log(`Queue size after resume filter: ${queue.length}`);
  let stopRequested = false;

  async function worker() {
    while (!stopRequested && queue.length > 0 && verified < TARGET_N) {
      const item = queue.shift();
      if (!item) break;
      probed++;
      const result = await probeShopify(item.domain);
      if (result && result.isShopify && result.productCount >= 10) {
        verified++;
        const row = [
          item.domain,
          result.homepageUrl,
          'tranco',
          item.rank,
          'y',
          result.productCount,
        ].map(csvEscape).join(',') + '\n';
        await appendFile(SITE_LIST, row);
      }
      if (probed % 500 === 0) {
        await log(`Probed ${probed}/${domains.length} | verified ${verified}/${TARGET_N}`);
      }
      if (verified >= TARGET_N) stopRequested = true;
    }
  }

  const workers = Array.from({ length: PROBE_CONCURRENCY }, () => worker());
  await Promise.all(workers);

  await log(`Done. Verified ${verified} Shopify stores from ${probed} candidates probed.`);
}

main().catch(async (err) => {
  await log(`FATAL: ${err.stack || err.message}`);
  process.exit(1);
});

// Submit each analyzed PDP to the Wayback Machine and record the resulting archive URL.
// Output: data/wayback-archives.csv with pdp_url, archive_url, status, timestamp.

import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../data');
const RAW = path.join(DATA_DIR, 'raw-scrape.csv');
const OUT = path.join(DATA_DIR, 'wayback-archives.csv');
const PROGRESS = path.join(DATA_DIR, 'progress.log');

const RATE_DELAY_MS = 5000;
const REQ_TIMEOUT_MS = 90000;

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
function csvEscape(v) {
  if (v == null) return '';
  const s = String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
async function log(msg) {
  const line = `[${new Date().toISOString()}] [wayback] ${msg}\n`;
  process.stdout.write(line);
  await appendFile(PROGRESS, line);
}

async function archiveOne(url) {
  const saveUrl = `https://web.archive.org/save/${url}`;
  try {
    const res = await fetch(saveUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(REQ_TIMEOUT_MS),
      headers: { 'User-Agent': 'SkuRankResearchBot/1.0 (+https://sku-rank.com/research)' },
    });
    // Wayback returns either 200 with content or redirects via Location/Content-Location.
    const location = res.headers.get('content-location') || res.headers.get('location') || '';
    let archiveUrl = '';
    if (location.startsWith('/web/')) archiveUrl = `https://web.archive.org${location}`;
    else if (location.startsWith('https://web.archive.org/')) archiveUrl = location;
    return { ok: res.ok || res.status >= 200 && res.status < 400, status: res.status, archive_url: archiveUrl };
  } catch (err) {
    return { ok: false, status: 0, error: String(err.message || err) };
  }
}

async function main() {
  const text = await readFile(RAW, 'utf8');
  const lines = text.trim().split(/\r?\n/);
  const headers = parseLine(lines[0]);
  const pdpIdx = headers.indexOf('pdp_url');
  const statusIdx = headers.indexOf('status');
  const homepageIdx = headers.indexOf('homepage_url');

  const urls = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = parseLine(lines[i]);
    if (cells[statusIdx] !== 'ok') continue;
    const pdp = cells[pdpIdx];
    if (pdp) urls.push({ homepage: cells[homepageIdx], pdp });
  }
  await log(`Archiving ${urls.length} PDPs to Wayback Machine, ~${Math.round(urls.length * RATE_DELAY_MS / 1000 / 60)} min`);

  // Resume support: skip URLs already archived
  let processed = new Set();
  if (existsSync(OUT)) {
    const existing = await readFile(OUT, 'utf8');
    for (const line of existing.split(/\r?\n/).slice(1)) {
      const cells = parseLine(line);
      if (cells[0]) processed.add(cells[0]);
    }
    await log(`Resume: ${processed.size} already archived`);
  } else {
    await writeFile(OUT, 'pdp_url,archive_url,status,error,timestamp\n');
  }

  let count = 0;
  let success = 0;
  let fail = 0;
  for (const { pdp } of urls) {
    if (processed.has(pdp)) continue;
    count++;
    const result = await archiveOne(pdp);
    const row = [
      pdp,
      result.archive_url || '',
      result.ok ? 'ok' : 'fail',
      result.error || `http_${result.status}`,
      new Date().toISOString(),
    ].map(csvEscape).join(',') + '\n';
    await appendFile(OUT, row);
    if (result.ok) success++; else fail++;
    if (count % 10 === 0) {
      await log(`Archived ${count}/${urls.length - processed.size} | ok=${success} fail=${fail}`);
    }
    await new Promise(r => setTimeout(r, RATE_DELAY_MS));
  }

  await log(`Done. Archived ok=${success} fail=${fail}`);
}

main().catch(async (err) => {
  await log(`FATAL: ${err.stack || err.message}`);
  process.exit(1);
});

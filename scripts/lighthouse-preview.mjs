#!/usr/bin/env node
/**
 * Mobile Lighthouse against a Netlify deploy preview.
 *
 * Waits until https://deploy-preview-<PR>--mellow-stardust-1b26e1.netlify.app
 * is serving the home page, /gallery/, and one service page, then writes HTML
 * and JSON reports plus a PR comment body. Scores are reported only. A low
 * score does not fail the run. The run fails if the preview never comes up
 * or Lighthouse itself cannot finish.
 *
 *   PR_NUMBER                 pull request number (required unless PREVIEW_URL is set)
 *   PREVIEW_URL               override the preview origin
 *   PREVIEW_TIMEOUT_SECONDS   how long to wait for the preview (default 720)
 *   REPORT_DIR                where reports and comment.md go (default lighthouse-reports)
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SITE = 'mellow-stardust-1b26e1.netlify.app';
const PAGES = [
  { slug: 'home', name: 'Home', path: '/' },
  { slug: 'gallery', name: 'Gallery', path: '/gallery/' },
  { slug: 'kitchen-remodels', name: 'Kitchen remodels', path: '/services/kitchen-remodels/' },
];
const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];
const CATEGORY_LABELS = {
  performance: 'Performance',
  accessibility: 'Accessibility',
  'best-practices': 'Best practices',
  seo: 'SEO',
};

const pr = process.env.PR_NUMBER || '';
const origin = (
  process.env.PREVIEW_URL ||
  (pr ? `https://deploy-preview-${pr}--${SITE}` : '')
).replace(/\/$/, '');
const timeoutMs = Number(process.env.PREVIEW_TIMEOUT_SECONDS || 720) * 1000;
const reportDir = process.env.REPORT_DIR || 'lighthouse-reports';
const pollMs = 20_000;

if (!origin) {
  console.error('Set PR_NUMBER or PREVIEW_URL so the deploy preview can be found.');
  process.exit(1);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Fetch one preview URL. Redirects are not followed: a 301 is not "ready". */
async function probe(url) {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(25_000) });
    const body = Buffer.from(await res.arrayBuffer());
    const text = body.toString('utf8');
    const ready = res.status === 200 && text.includes('Haggerty');
    const hash = `${res.headers.get('etag') || ''}:${body.length}:${text.slice(0, 240)}`;
    return { status: res.status, ready, hash };
  } catch (err) {
    return { status: 0, ready: false, hash: '', error: err.message };
  }
}

function fingerprint(results) {
  return results.map((result) => `${result.status}:${result.hash}`).join('|');
}

async function waitForPreview() {
  const started = Date.now();
  let initial = null;
  console.log(`Preview ${origin}`);

  while (true) {
    const results = await Promise.all(PAGES.map((page) => probe(origin + page.path)));
    const summary = PAGES.map((page, i) => `${page.path} ${results[i].status || 'error'}`).join(', ');
    const allReady = results.every((result) => result.ready);
    const stamp = fingerprint(results);
    if (!initial) initial = stamp;
    const changed = stamp !== initial;
    console.log(`  ${summary}${changed ? ' (content changed)' : ''}`);

    // A non-200 that becomes 200, or a 200 whose body changed, means this
    // deploy replaced whatever was there. Any of the three pages counts.
    if (allReady && changed) {
      console.log('Deploy preview is up.');
      return { fresh: true };
    }

    if (Date.now() - started >= timeoutMs) {
      if (allReady) {
        console.log('Preview stayed up and its content did not change before the timeout. Measuring what is published.');
        return { fresh: false };
      }
      throw new Error(
        `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for the deploy preview at ${origin}. Last response: ${summary}.`
      );
    }
    await sleep(pollMs);
  }
}

function runLighthouse(url, outputPath) {
  const args = [
    '--yes',
    '--package',
    'lighthouse@12',
    '--',
    'lighthouse',
    url,
    '--form-factor=mobile',
    '--only-categories=performance',
    '--only-categories=accessibility',
    '--only-categories=best-practices',
    '--only-categories=seo',
    '--output=html',
    '--output=json',
    `--output-path=${outputPath}`,
    '--chrome-flags=--headless=new --no-sandbox --disable-dev-shm-usage',
  ];
  const result = spawnSync('npx', args, { stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(`Lighthouse failed for ${url} (exit ${result.status ?? 'signal'})`);
  }
}

function readScores(slug) {
  const dir = reportDir;
  const names = readdirSync(dir);
  const jsonName = names.find((name) => name.startsWith(slug) && name.endsWith('.json'));
  if (!jsonName) throw new Error(`No Lighthouse JSON report for ${slug} in ${dir}`);
  const report = JSON.parse(readFileSync(join(dir, jsonName), 'utf8'));
  const scores = {};
  for (const id of CATEGORIES) {
    const raw = report.categories?.[id]?.score;
    scores[id] = typeof raw === 'number' ? Math.round(raw * 100) : null;
  }
  return scores;
}

function commentBody(rows, fresh) {
  const head = CATEGORIES.map((id) => CATEGORY_LABELS[id]).join(' | ');
  const align = CATEGORIES.map(() => '---:').join(' | ');
  const lines = rows.map((row) => {
    const cells = CATEGORIES.map((id) => (row.scores[id] == null ? '—' : String(row.scores[id])));
    return `| [${row.name}](${row.url}) | ${cells.join(' | ')} |`;
  });
  const run = process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : '';
  const measured = fresh
    ? 'The preview came up (or its content changed) before these runs.'
    : 'The preview was already responding and its content did not change during the wait, so these scores are for the deploy that was published when the wait ended.';
  return [
    '<!-- lighthouse-preview -->',
    '## Lighthouse (mobile)',
    '',
    `Measured [${origin}](${origin}). ${measured}`,
    '',
    'Scores are informational. This check does not fail on a threshold.',
    '',
    `| Page | ${head} |`,
    `| --- | ${align} |`,
    ...lines,
    '',
    run
      ? `HTML and JSON reports are on [this run](${run}) as the \`lighthouse-mobile\` artifact.`
      : 'HTML and JSON reports were written next to this comment file.',
    '',
  ].join('\n');
}

mkdirSync(reportDir, { recursive: true });
const { fresh } = await waitForPreview();
const rows = [];
for (const page of PAGES) {
  const url = origin + page.path;
  console.log(`\nLighthouse (mobile) ${url}`);
  runLighthouse(url, join(reportDir, page.slug));
  rows.push({ name: page.name, url, scores: readScores(page.slug) });
}

const body = commentBody(rows, fresh);
writeFileSync(join(reportDir, 'comment.md'), body);
console.log('\n' + body);

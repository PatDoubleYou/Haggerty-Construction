#!/usr/bin/env node
/**
 * Build-time guardrails. Runs against ./public after `npm run build`.
 *
 * Context: on 2026-07-21 a forced apex -> www rule was added to src/_redirects.
 * Netlify's Domain management already redirected www -> apex, so the two formed
 * an infinite loop and the entire site served ERR_TOO_MANY_REDIRECTS for five
 * weeks before anyone noticed. Separately, src/pages/success.html had no
 * `permalink`, so it built to /pages/success/ while the contact form posted to
 * /success/ — every submission 404'd and no conversion event ever fired.
 *
 * These checks catch that class of mistake before it merges. They CANNOT see
 * Netlify's dashboard settings, so they cannot prove the live site resolves —
 * that is what scripts/smoke.mjs does against production.
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const PUBLIC = 'public';
const CANONICAL_HOST = JSON.parse(readFileSync('src/_data/client.json', 'utf8')).domain;
const GA_ID = 'G-JCE28PJHNE';

const failures = [];
const fail = (check, msg) => failures.push({ check, msg });

/* ------------------------------------------------------------------ */
/* Collect built pages                                                 */
/* ------------------------------------------------------------------ */
function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (entry.endsWith('.html')) out.push(full);
  }
  return out;
}
const pages = walk(PUBLIC).filter((p) => !p.includes(`${PUBLIC}/admin/`));
if (pages.length === 0) fail('build', 'No HTML found in public/ — did the build run?');

/* ------------------------------------------------------------------ */
/* Parse _redirects                                                    */
/* ------------------------------------------------------------------ */
const redirectLines = existsSync('src/_redirects')
  ? readFileSync('src/_redirects', 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
  : [];

const rules = redirectLines.map((line) => {
  const [from, to, status] = line.split(/\s+/);
  return { from, to, status, line };
});

/* 1. No rule may send the canonical host somewhere else, and no rule may point
 *    at a host that is not the canonical host. Either direction is how you end
 *    up fighting Netlify's primary-domain redirect and looping. */
for (const { from, to, line } of rules) {
  const fromHost = from?.startsWith('http') ? new URL(from.replace('/*', '/')).host : null;
  const toHost = to?.startsWith('http') ? new URL(to.replace(/\/:splat$/, '/')).host : null;

  if (fromHost === CANONICAL_HOST && toHost && toHost !== CANONICAL_HOST) {
    fail(
      'redirect-loop',
      `Rule redirects the canonical host away from itself — this is what took the site down in July.\n` +
        `    ${line}\n` +
        `    canonical host is ${CANONICAL_HOST} (src/_data/client.json)`
    );
  }
  if (toHost && toHost !== CANONICAL_HOST) {
    fail(
      'redirect-loop',
      `Rule sends traffic to ${toHost}, which is not the canonical host ${CANONICAL_HOST}.\n    ${line}`
    );
  }
}

/* 2. Wildcard rules must not shadow more specific rules above them. */
const seenWildcards = [];
for (const { from, line } of rules) {
  const prefix = from?.endsWith('/*') ? from.slice(0, -1) : null;
  const shadowed = seenWildcards.find((w) => from?.startsWith(w.prefix));
  if (shadowed) {
    fail(
      'redirect-order',
      `Rule is unreachable — an earlier wildcard already matches it (Netlify uses first match wins).\n` +
        `    unreachable: ${line}\n    shadowed by: ${shadowed.line}`
    );
  }
  if (prefix) seenWildcards.push({ prefix, line });
}

/* ------------------------------------------------------------------ */
/* Per-page checks                                                     */
/* ------------------------------------------------------------------ */
const redirectSources = new Set(rules.map((r) => r.from));
const matchesRedirect = (url) =>
  redirectSources.has(url) ||
  rules.some((r) => r.from?.endsWith('/*') && url.startsWith(r.from.slice(0, -1)));

/** Does an internal URL path exist in the build output? */
function resolves(urlPath) {
  const clean = urlPath.split('#')[0].split('?')[0];
  if (clean === '' || clean === '/') return existsSync(join(PUBLIC, 'index.html'));
  const candidates = [
    join(PUBLIC, clean),
    join(PUBLIC, clean, 'index.html'),
    join(PUBLIC, `${clean}.html`),
  ];
  return candidates.some((c) => existsSync(c));
}

for (const file of pages) {
  const html = readFileSync(file, 'utf8');
  const url = '/' + relative(PUBLIC, file).replace(/index\.html$/, '').replace(/\.html$/, '');

  /* 3. Exactly one canonical, absolute, on the canonical host. */
  const canonicals = [...html.matchAll(/<link\s+rel="canonical"\s+href="([^"]+)"/g)].map((m) => m[1]);
  if (canonicals.length !== 1) {
    fail('canonical', `${url} has ${canonicals.length} canonical tags (expected exactly 1)`);
  } else {
    const href = canonicals[0];
    if (!href.startsWith('https://')) fail('canonical', `${url} canonical is not absolute https: ${href}`);
    else if (new URL(href).host !== CANONICAL_HOST)
      fail('canonical', `${url} canonical points at ${new URL(href).host}, expected ${CANONICAL_HOST}`);
  }

  /* 4. Analytics must be present on every page. Losing the tag silently is how
   *    you end up staring at "No data received" and not knowing why. */
  if (!html.includes(GA_ID)) fail('analytics', `${url} is missing the GA4 tag ${GA_ID}`);

  /* 5. Every form action must resolve to a real built page. This is the
   *    /success/ bug: the conversion events live on the action target, so a
   *    404 there means conversions are never recorded. */
  for (const m of html.matchAll(/<form[^>]+action="([^"]+)"/g)) {
    const action = m[1];
    if (action.startsWith('/') && !resolves(action) && !matchesRedirect(action)) {
      fail('form-action', `${url} posts to ${action}, which does not exist in the build`);
    }
  }

  /* 6. Internal links must resolve. */
  for (const m of html.matchAll(/\shref="(\/[^"]*)"/g)) {
    const href = m[1];
    if (href.startsWith('//')) continue;
    if (!resolves(href) && !matchesRedirect(href.split('#')[0].split('?')[0])) {
      fail('broken-link', `${url} links to ${href}, which does not exist in the build`);
    }
  }
}

/* 6b. Every image a page asks for must exist, and srcset URLs must not
 *     contain spaces. Generated /images/*-850w.webp files only exist if some
 *     template runs that source through {% image %}, so hand-written references
 *     to them broke silently (the About page hero 404'd on the live site). */
for (const file of pages) {
  const html = readFileSync(file, 'utf8');
  const url = '/' + relative(PUBLIC, file).replace(/index\.html$/, '').replace(/\.html$/, '');
  const wanted = new Set();
  for (const m of html.matchAll(/<(?:img|source)\b[^>]*?\ssrc="(\/[^"]+)"/g)) wanted.add(m[1]);
  for (const m of html.matchAll(/<link\b[^>]*rel="preload"[^>]*href="(\/[^"]+)"/g)) wanted.add(m[1]);
  for (const m of html.matchAll(/\ssrcset="([^"]+)"/g)) {
    for (const candidate of m[1].split(',')) {
      const parts = candidate.trim().split(/\s+/);
      if (parts.length > 2) {
        fail('image', `${url} has a srcset URL with a space in it (browsers drop it): ${candidate.trim()}`);
        continue;
      }
      if (parts[0].startsWith('/')) wanted.add(parts[0]);
    }
  }
  for (const src of wanted) {
    if (!resolves(decodeURI(src))) fail('image', `${url} loads ${src}, which does not exist in the build`);
  }
}

/* 7. The conversion page must exist. Named explicitly so the failure message is
 *    obvious rather than buried in a link report. */
if (!existsSync(join(PUBLIC, 'success', 'index.html'))) {
  fail('conversion-page', '/success/ is missing — form submissions will 404 and no conversion will fire');
}

/* 8. Structured data parses, the business is described once, and it does not
 *    claim a street address or self-serving reviews. Breadcrumbs are JSON-LD
 *    on service and project pages. */
const titles = new Map();
const descriptions = new Map();
for (const file of pages) {
  const html = readFileSync(file, 'utf8');
  const url = '/' + relative(PUBLIC, file).replace(/index\.html$/, '').replace(/\.html$/, '');

  const titleTags = [...html.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1].trim());
  if (titleTags.length !== 1 || !titleTags[0]) {
    fail('seo', `${url} has ${titleTags.length} title(s); expected one non-empty title`);
  } else {
    const prior = titles.get(titleTags[0]);
    if (prior) fail('seo', `${url} reuses the title of ${prior}: ${titleTags[0]}`);
    else titles.set(titleTags[0], url);
  }

  const h1s = html.match(/<h1[\s>]/g) || [];
  if (h1s.length !== 1) fail('seo', `${url} has ${h1s.length} H1s; expected exactly one`);

  const metas = [...html.matchAll(/<meta\s+name="description"\s+content="([^"]*)"/g)].map((m) => m[1].trim());
  if (metas.length !== 1 || !metas[0]) {
    fail('seo', `${url} has ${metas.length} meta description(s); expected one non-empty description`);
  } else {
    const prior = descriptions.get(metas[0]);
    if (prior) fail('seo', `${url} reuses the meta description of ${prior}`);
    else descriptions.set(metas[0], url);
  }

  for (const m of html.matchAll(/<img\b[^>]*>/g)) {
    if (!/\balt=/.test(m[0])) fail('seo', `${url} has an image with no alt attribute: ${m[0].slice(0, 120)}`);
  }

  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  let business = 0;
  for (const block of blocks) {
    let data;
    try {
      data = JSON.parse(block);
    } catch (err) {
      fail('jsonld', `${url} has JSON-LD that does not parse: ${err.message}`);
      continue;
    }
    const raw = JSON.stringify(data);
    if (/"streetAddress"|"aggregateRating"|"reviewCount"|"@type":"Review"|"@type":"PostalAddress"/.test(raw)) {
      fail('jsonld', `${url} JSON-LD includes a street address or review markup`);
    }
    const types = [].concat(data['@type'] || []);
    if (types.includes('HomeAndConstructionBusiness') || types.includes('GeneralContractor')) business += 1;
  }
  if (business !== 1) fail('jsonld', `${url} has ${business} business entities; expected exactly one`);

  const wantsCrumbs = url === '/services' || url.startsWith('/services/') || url === '/projects' || url.startsWith('/projects/');
  if (wantsCrumbs && !html.includes('"@type": "BreadcrumbList"')) {
    fail('jsonld', `${url} is missing a BreadcrumbList`);
  }
}

/* 9. Estimate-form leads are one event, on the thank-you page only. Phone and
 *    email taps share one contact_click listener. */
const successHtml = existsSync(join(PUBLIC, 'success', 'index.html'))
  ? readFileSync(join(PUBLIC, 'success', 'index.html'), 'utf8')
  : '';
const leadHits = successHtml.split("gtag('event', 'generate_lead'").length - 1;
if (leadHits !== 1) fail('analytics', `/success/ fires generate_lead ${leadHits} time(s); expected 1`);
for (const retired of ["gtag('event', 'form_submit'", "gtag('event', 'form_submission'", "gtag('event', 'phone_call_click'"]) {
  if (successHtml.includes(retired)) fail('analytics', `/success/ still fires a retired event: ${retired}`);
}
for (const file of pages) {
  const html = readFileSync(file, 'utf8');
  const url = '/' + relative(PUBLIC, file).replace(/index\.html$/, '').replace(/\.html$/, '');
  const clicks = html.split("gtag('event', 'contact_click'").length - 1;
  if (clicks !== 1) fail('analytics', `${url} has ${clicks} contact_click listeners; expected 1`);
  if (url !== '/success/' && html.includes("gtag('event', 'generate_lead'")) {
    fail('analytics', `${url} fires generate_lead; that event belongs only on /success/`);
  }
  if (html.includes('netlify-honeypot') && !html.includes('name="website"')) {
    fail('form', `${url} sets netlify-honeypot but has no matching website field`);
  }
}

/* ------------------------------------------------------------------ */
/* Report                                                              */
/* ------------------------------------------------------------------ */
if (failures.length === 0) {
  console.log(`✓ build checks passed — ${pages.length} pages, ${rules.length} redirect rules, canonical host ${CANONICAL_HOST}`);
  process.exit(0);
}
const byCheck = failures.reduce((acc, f) => ((acc[f.check] ??= []).push(f.msg), acc), {});
console.error(`\n✗ ${failures.length} build check failure(s):\n`);
for (const [check, msgs] of Object.entries(byCheck)) {
  console.error(`  [${check}]`);
  for (const m of msgs) console.error(`    - ${m}`);
  console.error('');
}
process.exit(1);

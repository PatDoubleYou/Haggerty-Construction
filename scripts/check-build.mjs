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
 *
 * They also keep three quieter SEO mistakes from coming back: /contact and
 * /contact-us must 301 to the homepage estimate form, sitemap lastmod must be
 * the page's last edit rather than the build time, and a project room page
 * with fewer than two stories must stay reachable but noindex and out of the
 * sitemap.
 */
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const require = createRequire(import.meta.url);
const contentDates = require('./content-dates.cjs');

const PUBLIC = 'public';
const CANONICAL_HOST = JSON.parse(readFileSync('src/_data/client.json', 'utf8')).domain;
const GA_ID = 'G-JCE28PJHNE';

const failures = [];
const fail = (check, msg) => failures.push({ check, msg });

const ATTRIBUTION_FIELDS = [
  'first_source',
  'first_medium',
  'first_campaign',
  'first_term',
  'gclid',
  'landing_page',
  'referrer',
  'last_source',
  'last_medium',
  'ga_client_id',
];

/* Built file → the path visitors request. index.html is the directory URL. */
function outputPath(file) {
  const rel = relative(PUBLIC, file).split('\\').join('/');
  if (rel === 'index.html') return '/';
  if (rel.endsWith('/index.html')) return `/${rel.slice(0, -'index.html'.length)}`;
  return `/${rel}`;
}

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

function builtFile(urlPath) {
  const clean = (urlPath || '/').split('#')[0].split('?')[0];
  if (clean === '' || clean === '/') return join(PUBLIC, 'index.html');
  const candidates = [
    join(PUBLIC, clean, 'index.html'),
    join(PUBLIC, `${clean.replace(/^\//, '')}.html`),
    join(PUBLIC, clean.replace(/^\//, '')),
  ];
  return candidates.find((candidate) => existsSync(candidate)) || null;
}

/* Old /contact and /contact-us URLs from analytics. The estimate form is the
 * homepage anchor, not a page of its own. */
const REQUIRED_REDIRECTS = [
  ['/contact-us/', '/#contact', '301'],
  ['/contact-us', '/#contact', '301'],
  ['/contact/', '/#contact', '301'],
  ['/contact', '/#contact', '301'],
];
for (const [from, to, status] of REQUIRED_REDIRECTS) {
  if (!rules.some((rule) => rule.from === from && rule.to === to && rule.status === status)) {
    fail('redirect', `Missing ${status} from ${from} to ${to} (homepage estimate form)`);
  }
}

/* A redirect onto an anchor that is not in the built page dumps the visitor
 * at the top of the wrong screen. */
for (const { to, line } of rules) {
  if (!to || to.startsWith('http') || !to.includes('#')) continue;
  const [path, hash] = to.split('#');
  if (!hash) continue;
  const file = builtFile(path || '/');
  if (!file) {
    fail('redirect-target', `Rule points at ${to}, and ${path || '/'} is not in the build.\n    ${line}`);
    continue;
  }
  const html = readFileSync(file, 'utf8');
  if (!html.includes(`id="${hash}"`) && !html.includes(`id='${hash}'`)) {
    fail('redirect-target', `Rule points at #${hash}, which is not an id on ${path || '/'}.\n    ${line}`);
  }
}

for (const file of pages) {
  const html = readFileSync(file, 'utf8');
  const url = '/' + relative(PUBLIC, file).replace(/index\.html$/, '').replace(/\.html$/, '');

  /* 3. Exactly one canonical: https://<canonical host><path>, no query or hash.
   *    A Business Profile URL with ?utm_* must not be a second indexed page. */
  const canonicals = [...html.matchAll(/<link\s+rel="canonical"\s+href="([^"]+)"/g)].map((m) => m[1]);
  const expectedCanonical = `https://${CANONICAL_HOST}${outputPath(file)}`;
  if (canonicals.length !== 1) {
    fail('canonical', `${url} has ${canonicals.length} canonical tags (expected exactly 1)`);
  } else if (canonicals[0] !== expectedCanonical) {
    fail('canonical', `${url} canonical is ${canonicals[0]}, expected ${expectedCanonical} with no query string`);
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

  /* 5b. Netlify only registers inputs that are in the built HTML. The
   *     attribution fields have to be there even though JavaScript fills them. */
  for (const m of html.matchAll(/<form\b[^>]*\bdata-netlify="true"[^>]*>[\s\S]*?<\/form>/gi)) {
    for (const name of ATTRIBUTION_FIELDS) {
      if (!m[0].includes(`name="${name}"`)) {
        fail('form', `${url} Netlify form is missing hidden field ${name}`);
      }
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

/* 9. Estimate-form leads are one event, on the thank-you page only, and only
 *    after an on-site submit set the session flag. Phone and email taps share
 *    one contact_click listener. Attribution and the other events live in
 *    analytics.js, loaded once on every page. */
const successHtml = existsSync(join(PUBLIC, 'success', 'index.html'))
  ? readFileSync(join(PUBLIC, 'success', 'index.html'), 'utf8')
  : '';
const leadHits = successHtml.split("gtag('event', 'generate_lead'").length - 1;
if (leadHits !== 1) fail('analytics', `/success/ fires generate_lead ${leadHits} time(s); expected 1`);
if (!successHtml.includes("sessionStorage.getItem('hc_form_submit')")) {
  fail('analytics', '/success/ must read the form-submit flag before generate_lead');
}
if (!successHtml.includes("sessionStorage.removeItem('hc_form_submit')")) {
  fail('analytics', '/success/ must clear the form-submit flag so a reload does not count again');
}
if (!successHtml.includes("data.form_name !== 'request-quote'")) {
  fail('analytics', '/success/ must only count a request-quote submit');
}
for (const retired of ["gtag('event', 'form_submit'", "gtag('event', 'form_submission'", "gtag('event', 'phone_call_click'"]) {
  if (successHtml.includes(retired)) fail('analytics', `/success/ still fires a retired event: ${retired}`);
}
const analyticsPath = join(PUBLIC, 'assets', 'js', 'analytics.js');
if (!existsSync(analyticsPath)) {
  fail('analytics', 'public/assets/js/analytics.js is missing');
} else {
  const analytics = readFileSync(analyticsPath, 'utf8');
  for (const piece of [
    'hc_first_touch',
    'hc_last_touch',
    'hc_form_submit',
    'cta_click',
    'form_start',
    'photo_view',
    'scroll_depth',
    '25, 50, 75, 90',
    'first_source',
    'ga_client_id',
    'sticky_bottom_bar',
    'service_card',
  ]) {
    if (!analytics.includes(piece)) fail('analytics', `analytics.js is missing ${piece}`);
  }
}
for (const file of pages) {
  const html = readFileSync(file, 'utf8');
  const url = '/' + relative(PUBLIC, file).replace(/index\.html$/, '').replace(/\.html$/, '');
  const clicks = html.split("gtag('event', 'contact_click'").length - 1;
  if (clicks !== 1) fail('analytics', `${url} has ${clicks} contact_click listeners; expected 1`);
  if (url !== '/success/' && html.includes("gtag('event', 'generate_lead'")) {
    fail('analytics', `${url} fires generate_lead; that event belongs only on /success/`);
  }
  const scriptHits = html.split('/assets/js/analytics.js').length - 1;
  if (scriptHits !== 1) fail('analytics', `${url} loads analytics.js ${scriptHits} time(s); expected 1`);
  const internalSet = html.indexOf("gtag('set', { traffic_type: 'internal' })");
  const gaConfig = html.indexOf("gtag('config', 'G-JCE28PJHNE')");
  if (internalSet === -1 || !html.includes('hc_internal') || !html.includes('replaceState')) {
    fail('analytics', `${url} is missing the internal-traffic opt-out (?internal=1)`);
  } else if (gaConfig !== -1 && internalSet > gaConfig) {
    fail('analytics', `${url} sets traffic_type after the GA4 config`);
  }
  if (html.includes('netlify-honeypot') && !html.includes('name="website"')) {
    fail('form', `${url} sets netlify-honeypot but has no matching website field`);
  }
}

/* 8. Sitemap lastmod is the last edit, and thin room pages stay out of it. */
if (contentDates.isShallowRepository()) {
  fail(
    'sitemap',
    'Git history is shallow, so lastmod cannot be the real edit date. Check out the full history (CI uses fetch-depth: 0).'
  );
}

const sitemapPath = join(PUBLIC, 'sitemap.xml');
const sitemapXml = existsSync(sitemapPath) ? readFileSync(sitemapPath, 'utf8') : '';
if (!sitemapXml) {
  fail('sitemap', 'public/sitemap.xml is missing');
} else {
  const entries = sitemapXml
    .split('<url>')
    .slice(1)
    .map((block) => {
      const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1] || '';
      const lastmod = block.match(/<lastmod>([^<]*)<\/lastmod>/)?.[1] || '';
      let path = loc;
      try {
        path = new URL(loc).pathname;
      } catch { /* leave loc as-is */ }
      return { loc, path, lastmod };
    });

  const byPath = new Map(entries.map((entry) => [entry.path, entry]));

  for (const entry of entries) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.lastmod)) {
      fail('sitemap', `${entry.path || entry.loc} lastmod should be YYYY-MM-DD, got ${entry.lastmod || '(missing)'}`);
    }
  }

  /* Direct `git log -1`, not the full-log map the build uses, so a parser
   * bug or a return to page.date (build time) fails here. */
  const fileLastmod = (file) => {
    const explicit = contentDates.explicitDates(file);
    return explicit.updated || contentDates.gitCommitDate(file) || explicit.date || '';
  };
  const expectFile = (urlPath, file) => {
    const entry = byPath.get(urlPath);
    const expected = fileLastmod(file);
    if (!entry) {
      fail('sitemap', `${urlPath} is missing from the sitemap`);
      return;
    }
    if (entry.lastmod !== expected) {
      fail('sitemap', `${urlPath} lastmod is ${entry.lastmod || '(missing)'}, expected ${expected} from ${file}`);
    }
  };
  expectFile('/about/', 'src/pages/about.html');
  expectFile('/services/kitchen-remodels/', 'src/services/kitchen-remodels.md');
  const alder = contentDates.publishedStories().find((story) => story.file.endsWith('knotted-alder-island-remodel.md'));
  if (!alder?.projectSlug) fail('sitemap', 'knotted-alder-island-remodel.md is not a published story');
  else expectFile(`/projects/${alder.projectSlug}/`, alder.file);

  /* A room page's lastmod is the latest edit among the template, the
   * vocabulary, and the stories on it — not the template alone. */
  if (contentDates.storyCount('built-ins') >= 2) {
    const builtInsStories = contentDates
      .publishedStories()
      .filter((story) => story.tags.includes('built-ins'))
      .map((story) => story.file);
    const builtInsExpected = [
      fileLastmod('src/pages/project-type.njk'),
      fileLastmod('src/_data/projectTypes.json'),
      ...builtInsStories.map(fileLastmod),
    ]
      .filter(Boolean)
      .sort()
      .at(-1) || '';
    const builtIns = byPath.get('/projects/built-ins/');
    if (!builtIns) fail('sitemap', '/projects/built-ins/ is missing from the sitemap');
    else if (builtIns.lastmod !== builtInsExpected) {
      fail(
        'sitemap',
        `/projects/built-ins/ lastmod is ${builtIns.lastmod}, expected ${builtInsExpected} (latest edit of the template and its stories)`
      );
    }
  }

  for (const type of contentDates.projectTypes) {
    const count = contentDates.storyCount(type.slug);
    const url = `/projects/${type.slug}/`;
    const file = join(PUBLIC, 'projects', type.slug, 'index.html');
    const listed = byPath.has(url);
    if (count === 0) {
      if (existsSync(file)) fail('thin-tag', `${url} has no published stories but was built`);
      if (listed) fail('thin-tag', `${url} has no published stories but is in the sitemap`);
      continue;
    }
    if (!existsSync(file)) {
      fail('thin-tag', `${url} has ${count} published ${count === 1 ? 'story' : 'stories'} but was not built`);
      continue;
    }
    const html = readFileSync(file, 'utf8');
    const robots = [...html.matchAll(/<meta\s+name="robots"\s+content="([^"]*)"/gi)].map((match) => match[1]);
    if (count < 2) {
      if (robots.join(' ') !== 'noindex,follow') {
        fail('thin-tag', `${url} has ${count} published story and robots ${robots.join(' ') || '(none)'}; expected noindex,follow`);
      }
      if (listed) fail('thin-tag', `${url} has ${count} published story and is still in the sitemap`);
    } else {
      if (robots.some((value) => /noindex/i.test(value))) {
        fail('thin-tag', `${url} has ${count} published stories and should be indexed, but robots is ${robots.join(' ')}`);
      }
      if (!listed) fail('thin-tag', `${url} has ${count} published stories and is missing from the sitemap`);
    }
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

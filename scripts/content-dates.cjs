/**
 * Last-edit dates and thin project-room pages.
 *
 * Sitemap lastmod is the page's real last edit, never the time the site was
 * built. Precedence for a source file: front matter `updated`, then the git
 * commit date, then front matter `date`.
 *
 * A /projects/<room>/ page with fewer than two published stories is thin:
 * visitors can still open it, but it is noindex,follow and stays out of the
 * sitemap. At two stories it is indexed on the next build.
 */
const { execFileSync } = require('child_process');
const { readFileSync, readdirSync, existsSync } = require('fs');
const { join } = require('path');

const projectTypes = require('../src/_data/projectTypes.json');
const TYPE_SLUGS = new Set(projectTypes.map((type) => type.slug));

const SITEMAP_EXCLUDED = new Set(['/admin/', '/index-original/', '/pages/success/']);

let gitDatesCache;
let storiesCache;

function repoRoot() {
  return process.cwd();
}

function normalize(file) {
  if (!file) return '';
  return String(file).replace(/^\.\//, '').replace(/\\/g, '/');
}

function isShallowRepository() {
  try {
    return (
      execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
        cwd: repoRoot(),
        encoding: 'utf8',
      }).trim() === 'true'
    );
  } catch {
    return false;
  }
}

/** Newest commit date per path, from one `git log` walk. YYYY-MM-DD. */
function gitDates() {
  if (gitDatesCache) return gitDatesCache;
  const dates = new Map();
  gitDatesCache = dates;
  let out = '';
  try {
    out = execFileSync(
      'git',
      ['log', '--pretty=format:%cs', '--name-only', '--no-renames', '--diff-filter=ACMR'],
      { cwd: repoRoot(), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
    );
  } catch (err) {
    console.warn('content-dates: git log failed; lastmod will fall back to front matter.', err.message);
    return dates;
  }
  let current = null;
  for (const line of out.split('\n')) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(line)) current = line;
    else if (line && current && !dates.has(line)) dates.set(line, current);
  }
  return dates;
}

/** `git log -1` for one file. A second path from the full-log map, used by the build check. */
function gitCommitDate(file) {
  try {
    return execFileSync('git', ['log', '-1', '--format=%cs', '--', normalize(file)], {
      cwd: repoRoot(),
      encoding: 'utf8',
    }).trim();
  } catch {
    return '';
  }
}

function frontMatter(text) {
  if (!text.startsWith('---')) return '';
  const end = text.indexOf('\n---', 3);
  if (end === -1) return '';
  return text.slice(text.indexOf('\n') + 1, end);
}

function fmValue(fm, key) {
  const match = fm.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'));
  if (!match) return null;
  return match[1].trim().replace(/^['"]|['"]$/g, '');
}

function fmDate(fm, key) {
  const value = fmValue(fm, key);
  const match = value && value.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function fmTags(fm) {
  const lines = fm.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const inline = lines[i].match(/^tags:\s*(.+)$/);
    if (/^tags:\s*$/.test(lines[i])) {
      const tags = [];
      for (let j = i + 1; j < lines.length; j++) {
        const item = lines[j].match(/^\s+-\s+(.+)$/);
        if (!item) break;
        tags.push(item[1].trim().replace(/^['"]|['"]$/g, ''));
      }
      return tags;
    }
    if (inline) {
      const rest = inline[1].trim();
      if (rest.startsWith('[')) {
        return rest
          .slice(1, rest.endsWith(']') ? -1 : undefined)
          .split(',')
          .map((part) => part.trim().replace(/^['"]|['"]$/g, ''))
          .filter(Boolean);
      }
      return [rest.replace(/^['"]|['"]$/g, '')];
    }
  }
  return [];
}

function explicitDates(file) {
  const rel = normalize(file);
  const abs = join(repoRoot(), rel);
  if (!rel || !existsSync(abs)) return { updated: null, date: null };
  const fm = frontMatter(readFileSync(abs, 'utf8'));
  return { updated: fmDate(fm, 'updated'), date: fmDate(fm, 'date') };
}

/** Last edit of one source file. Empty string when nothing is known. */
function lastmodOfFile(file) {
  const rel = normalize(file);
  if (!rel) return '';
  const explicit = explicitDates(rel);
  if (explicit.updated) return explicit.updated;
  const git = gitDates().get(rel);
  if (git) return git;
  if (explicit.date) return explicit.date;
  return '';
}

function latest(dates) {
  return dates.filter(Boolean).sort().at(-1) || '';
}

/** Published stories in src/projects. Drafts, permalink: false, and stories
 * without permission_confirmed: true stay out. */
function publishedStories() {
  if (storiesCache) return storiesCache;
  const dir = join(repoRoot(), 'src/projects');
  const stories = [];
  if (existsSync(dir)) {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.md')) continue;
      const file = `src/projects/${name}`;
      const fm = frontMatter(readFileSync(join(repoRoot(), file), 'utf8'));
      if (fmValue(fm, 'draft') === 'true') continue;
      if (fmValue(fm, 'permalink') === 'false') continue;
      if (fmValue(fm, 'permission_confirmed') !== 'true') continue;
      stories.push({
        file,
        tags: fmTags(fm),
        projectSlug: fmValue(fm, 'projectSlug'),
      });
    }
  }
  storiesCache = stories;
  return stories;
}

function typeSlug(url) {
  const match = typeof url === 'string' && url.match(/^\/projects\/([^/]+)\/$/);
  if (!match || !TYPE_SLUGS.has(match[1])) return null;
  return match[1];
}

function storyCount(slug) {
  return publishedStories().filter((story) => story.tags.includes(slug)).length;
}

function isThinProjectPage(url) {
  const slug = typeSlug(url);
  if (!slug) return false;
  return storyCount(slug) < 2;
}

function inSitemap(page) {
  const url = page && page.url;
  if (!url || SITEMAP_EXCLUDED.has(url)) return false;
  if (isThinProjectPage(url)) return false;
  return true;
}

/**
 * Last edit of a built page. Room pages and /projects/ take the latest date
 * among the template, the room vocabulary, and the stories on that page.
 */
function contentLastmod(page) {
  if (!page || !page.url) return '';
  const dates = [lastmodOfFile(page.inputPath)];
  // Publishing a job is an edit of jobs.json. The page and any open posting
  // take that date, the same way a story edit updates its room page.
  if (
    typeof page.url === 'string' &&
    /^\/work-with-us\/(?:[^/]+\/)?$/.test(page.url) &&
    page.url !== '/work-with-us/thanks/'
  ) {
    dates.push(lastmodOfFile('src/_data/jobs.json'));
  }
  const slug = typeSlug(page.url);
  if (slug || page.url === '/projects/') {
    dates.push(lastmodOfFile('src/_data/projectTypes.json'));
    for (const story of publishedStories()) {
      if (slug && !story.tags.includes(slug)) continue;
      dates.push(lastmodOfFile(story.file));
    }
  }
  return latest(dates);
}

module.exports = {
  TYPE_SLUGS,
  projectTypes,
  isShallowRepository,
  gitDates,
  gitCommitDate,
  explicitDates,
  lastmodOfFile,
  latest,
  publishedStories,
  typeSlug,
  storyCount,
  isThinProjectPage,
  inSitemap,
  contentLastmod,
};

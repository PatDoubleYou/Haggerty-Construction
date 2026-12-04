#!/usr/bin/env node
/**
 * Turn approved story copy and a folder of photos into a project page.
 *
 *   npm run new-project -- story.json ./photos
 *   npm run new-project -- story.json ./photos --gallery
 *
 * Photos are copied into src/assets/images/projects/<slug>/ with location
 * data removed, then run through the same responsive image pipeline as
 * {% image %}. The markdown is written with permission_confirmed false
 * unless the JSON sets it to true, so a new story stays off the site
 * until someone confirms the homeowner agreed.
 *
 * --gallery appends the photos to src/_data/gallery.json.
 */
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const { makeResponsive, readDimensions } = require('./image-pipeline.cjs');
const projectTypes = require('../src/_data/projectTypes.json');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GALLERY_CATEGORIES = new Set(['kitchens', 'bathrooms', 'built-ins', 'on-the-job']);
const TYPE_SLUGS = new Set(projectTypes.map((type) => type.slug));
const BANNED_KEYS = new Set([
  'price', 'prices', 'cost', 'address', 'street', 'client', 'clientname',
  'city', 'brand', 'vendor',
]);
const CITY_PATTERNS = [
  [/\bst\.?\s+george\b/i, 'St. George'],
  [/\bhurricane\b/i, 'Hurricane'],
  [/\bivins\b/i, 'Ivins'],
  [/\bsanta clara\b/i, 'Santa Clara'],
  [/\blaverkin\b/i, 'LaVerkin'],
  [/\bleeds\b/i, 'Leeds'],
  [/\btoquerville\b/i, 'Toquerville'],
  [/\bwashington\b(?!\s+county)/i, 'Washington'],
];

function fail(message) {
  console.error(`\n${message}\n`);
  console.error('Usage: npm run new-project -- <copy.json> <images-folder> [--gallery]');
  process.exit(1);
}

function slugify(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function yamlScalar(value) {
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const text = String(value);
  if (text.includes('\n')) {
    const lines = text.replace(/\s+$/, '').split('\n').map((line) => (line.length ? `  ${line}` : ''));
    return `|\n${lines.join('\n')}`;
  }
  return JSON.stringify(text);
}

function walk(value, onKey, onString) {
  if (Array.isArray(value)) {
    value.forEach((item) => walk(item, onKey, onString));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      onKey(key);
      walk(child, onKey, onString);
    }
    return;
  }
  if (typeof value === 'string') onString(value);
}

function insideFolder(dir, file) {
  const base = path.resolve(dir);
  const full = path.resolve(base, file);
  if (full !== base && !full.startsWith(base + path.sep)) {
    fail(`Image "${file}" is outside the images folder.`);
  }
  if (!existsSync(full) || !statSync(full).isFile()) {
    fail(`Missing image: ${file}`);
  }
  return full;
}

async function stripMetadata(src, dest) {
  const image = sharp(src).rotate();
  const ext = path.extname(dest).toLowerCase();
  if (ext === '.png') await image.png().toFile(dest);
  else if (ext === '.webp') await image.webp({ quality: 92 }).toFile(dest);
  else await image.jpeg({ quality: 92, mozjpeg: true }).toFile(dest);
}

const args = process.argv.slice(2);
const addToGallery = args.includes('--gallery');
const positional = args.filter((arg) => arg !== '--gallery');
if (positional.length !== 2) fail('Give the copy JSON and the folder of photos.');

const [copyArg, imagesArg] = positional;
const copyPath = path.resolve(copyArg);
const imagesDir = path.resolve(imagesArg);
if (!existsSync(copyPath)) fail(`Can't find the copy file: ${copyPath}`);
if (!existsSync(imagesDir) || !statSync(imagesDir).isDirectory()) {
  fail(`Images folder is not a directory: ${imagesDir}`);
}

let copy;
try {
  copy = JSON.parse(readFileSync(copyPath, 'utf8'));
} catch (error) {
  fail(`The copy file is not valid JSON.\n${error.message}`);
}

const problems = [];
walk(
  copy,
  (key) => {
    if (BANNED_KEYS.has(key.toLowerCase())) {
      problems.push(`Remove "${key}". A story can't carry a price, a brand, a homeowner's name, or an address.`);
    }
  },
  (text) => {
    if (/\$\s?\d/.test(text)) problems.push('The copy includes a price. Take it out.');
    if (/\b\d{1,6}\s+\w+\s+(st|street|ave|avenue|rd|road|dr|drive|ln|lane|way|ct|court|blvd|circle|cir)\b/i.test(text)) {
      problems.push('The copy includes what looks like a street address. Use the county only.');
    }
    for (const [pattern, name] of CITY_PATTERNS) {
      if (pattern.test(text)) problems.push(`The copy names ${name}. Use the county only.`);
    }
  },
);
if (!copy.title) problems.push('Add a title.');
if (!copy.summary) problems.push('Add a summary. One line, for the card.');
if (!/^\d{4}-\d{2}-\d{2}$/.test(copy.date || '')) problems.push('Add a date as YYYY-MM-DD.');
if (!copy.county || /\d/.test(copy.county)) problems.push('Add a county, with no street number. Example: "Washington County".');
if (!Array.isArray(copy.tags) || copy.tags.length === 0) problems.push('Add tags. Use a slug from src/_data/projectTypes.json.');
const unknownTags = (copy.tags || []).filter((tag) => !TYPE_SLUGS.has(tag));
if (unknownTags.length) {
  problems.push(`Unknown tag${unknownTags.length > 1 ? 's' : ''}: ${unknownTags.join(', ')}. Use ${[...TYPE_SLUGS].join(', ')}.`);
}
if (!Array.isArray(copy.scope) || copy.scope.length === 0) problems.push('Add scope: a few short bullets of what the job included.');
if (!copy.problem) problems.push('Add "problem": what was wrong, in plain sentences.');
if (!copy.whatWeDid) problems.push('Add "whatWeDid": what we did, in plain sentences.');
if (copy.beforeAfter == null) problems.push('Add "beforeAfter". Use an empty string if the photos say it.');
if (!copy.hero || !copy.hero.file || !copy.hero.alt) problems.push('Add hero.file and hero.alt.');
if (copy.photos && !Array.isArray(copy.photos)) problems.push('photos must be a list.');
for (const item of copy.scope || []) {
  if (typeof item !== 'string' || !item.trim()) problems.push('Each scope bullet needs to be a short sentence.');
}
for (const photo of copy.photos || []) {
  if (!photo.file || !photo.alt) problems.push('Every photo needs a file and an alt.');
}
const roomTagsForCheck = (copy.tags || []).filter((tag) => TYPE_SLUGS.has(tag));
const firstTypeForCheck = projectTypes.find((type) => type.slug === roomTagsForCheck[0]);
if (addToGallery && firstTypeForCheck) {
  for (const item of [copy.hero, ...(copy.photos || [])].filter(Boolean)) {
    if (!item || item.gallery === false) continue;
    const category = item.category || firstTypeForCheck.gallery;
    if (!category || !GALLERY_CATEGORIES.has(category)) {
      problems.push(
        `Can't add ${item.file || 'a photo'} to the gallery. Set "category" to one of ${[...GALLERY_CATEGORIES].join(', ')}.`,
      );
    }
  }
}
if (problems.length) fail([...new Set(problems)].join('\n'));

const slug = slugify(copy.projectSlug || copy.slug || copy.title);
if (!slug) fail('The title did not make a usable file name.');
if (TYPE_SLUGS.has(slug)) {
  fail(`"${slug}" is a room page (/projects/${slug}/). Pick a different projectSlug so the story and the room page don't collide.`);
}

const storyFile = path.join(root, 'src/projects', `${slug}.md`);
if (existsSync(storyFile)) fail(`A story already exists at src/projects/${slug}.md. This script will not overwrite it.`);

const permission = copy.permission_confirmed === true;
const roomTags = copy.tags.filter((tag) => TYPE_SLUGS.has(tag));
const firstType = projectTypes.find((type) => type.slug === roomTags[0]);
const photoDir = path.join(root, 'src/assets/images/projects', slug);
mkdirSync(photoDir, { recursive: true });

const usedNames = new Set();
function outputName(file) {
  const ext = path.extname(file).toLowerCase().replace(/^\.jpeg$/, '.jpg');
  if (!['.jpg', '.png', '.webp'].includes(ext)) fail(`Unsupported photo type: ${file}. Use jpg, png, or webp.`);
  let base = slugify(path.basename(file, path.extname(file))) || 'photo';
  let name = `${base}${ext}`;
  let n = 2;
  while (usedNames.has(name)) {
    name = `${base}-${n}${ext}`;
    n += 1;
  }
  usedNames.add(name);
  return name;
}

async function place(file) {
  const source = insideFolder(imagesDir, file);
  const name = outputName(file);
  const dest = path.join(photoDir, name);
  await stripMetadata(source, dest);
  await makeResponsive(dest, { outputDir: path.join(root, 'public/images') });
  const size = readDimensions(dest);
  if (!size) fail(`Couldn't read the size of ${name}. The photo may be damaged.`);
  const sitePath = `/assets/images/projects/${slug}/${name}`;
  return { sitePath, diskPath: dest, ...size };
}

const hero = { ...copy.hero, ...(await place(copy.hero.file)) };
const photos = [];
for (const photo of copy.photos || []) {
  photos.push({ ...photo, ...(await place(photo.file)) });
}

const county = String(copy.county).replace(/,?\s*utah$/i, '').trim();
const lines = [
  '---',
  `title: ${yamlScalar(copy.title)}`,
];
if (copy.subtitle) lines.push(`subtitle: ${yamlScalar(copy.subtitle)}`);
lines.push(
  `projectSlug: ${slug}`,
  `eyebrow: ${yamlScalar(copy.eyebrow || `${firstType.label} · ${county}, Utah`)}`,
  `date: ${copy.date}`,
  `county: ${yamlScalar(county)}`,
  `permission_confirmed: ${permission}`,
);
if (copy.when) lines.push(`when: ${yamlScalar(copy.when)}`);
lines.push(
  `heroImage: ${hero.sitePath}`,
  `heroImageAlt: ${yamlScalar(copy.hero.alt)}`,
  `summary: ${yamlScalar(copy.summary)}`,
  'scope:',
);
for (const item of copy.scope) lines.push(`  - ${yamlScalar(item)}`);
if (photos.length) {
  lines.push('photos:');
  for (const photo of photos) {
    lines.push(`  - src: ${photo.sitePath}`);
    lines.push(`    alt: ${yamlScalar(photo.alt)}`);
    if (photo.caption) lines.push(`    caption: ${yamlScalar(photo.caption)}`);
  }
}
lines.push(
  'tags:',
  '  - project',
  ...roomTags.map((tag) => `  - ${tag}`),
  `problem: ${yamlScalar(copy.problem)}`,
  `whatWeDid: ${yamlScalar(copy.whatWeDid)}`,
  `beforeAfter: ${yamlScalar(copy.beforeAfter)}`,
  '---',
  '',
);
writeFileSync(storyFile, lines.join('\n'));

if (addToGallery) {
  const galleryFile = path.join(root, 'src/_data/gallery.json');
  const gallery = JSON.parse(readFileSync(galleryFile, 'utf8'));
  const known = new Set(gallery.map((item) => item.path));
  const incoming = [
    { file: copy.hero, placed: hero, gallery: copy.hero.gallery },
    ...photos.map((photo) => ({ file: photo, placed: photo, gallery: photo.gallery })),
  ];
  let added = 0;
  for (const item of incoming) {
    if (item.gallery === false) continue;
    const category = item.file.category || firstType.gallery;
    if (!category || !GALLERY_CATEGORIES.has(category)) {
      fail(
        `Can't add ${item.file.file} to the gallery. Set "category" to one of ${[...GALLERY_CATEGORIES].join(', ')}, ` +
        `or tag the story with a room that already maps to a gallery group.`,
      );
    }
    const disk = path.relative(root, item.placed.diskPath);
    if (known.has(disk)) {
      console.log(`gallery already has ${disk}`);
      continue;
    }
    gallery.push({
      path: disk,
      alt: item.file.alt,
      caption: item.file.caption || item.file.alt,
      category,
      width: item.placed.width,
      height: item.placed.height,
    });
    known.add(disk);
    added += 1;
  }
  writeFileSync(galleryFile, `${JSON.stringify(gallery, null, 2)}\n`);
  console.log(`Added ${added} photo${added === 1 ? '' : 's'} to src/_data/gallery.json`);
}

console.log(`Wrote src/projects/${slug}.md`);
console.log(`Photos are in src/assets/images/projects/${slug}/, with location data removed.`);
if (permission) {
  console.log('permission_confirmed is true, so this story will be on the site at the next deploy.');
} else {
  console.log('permission_confirmed is false, so this story stays off the site until you set it to true.');
}

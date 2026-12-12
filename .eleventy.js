// imports for the various eleventy plugins (navigation & image)
const eleventyNavigationPlugin = require('@11ty/eleventy-navigation');
const { DateTime } = require('luxon');
const { makeResponsive, readDimensions, escapeAttr } = require('./scripts/image-pipeline.cjs');
const projectTypes = require('./src/_data/projectTypes.json');
const client = require('./src/_data/client.json');
const contentDates = require('./scripts/content-dates.cjs');
const { jobPostingJson, employmentLabel } = require('./scripts/job-posting.cjs');

const PROJECT_TYPE_SLUGS = new Set(projectTypes.map((type) => type.slug));

// Room/type slugs only. The "project" tag marks a story for the collection
// and is not a filter.
function roomTagsOf(tags) {
  const list = Array.isArray(tags) ? tags : tags ? [tags] : [];
  return list.filter((tag) => PROJECT_TYPE_SLUGS.has(String(tag)));
}

// Published stories in src/projects/*.md. A story stays off /projects/, the
// room pages, the gallery links, and the sitemap unless the homeowner has
// agreed (permission_confirmed: true) and it is not a draft. Permalink false
// also drops the URL, the same way a draft does.
function isPublishedStory(data) {
  return data.permission_confirmed === true && data.draft !== true;
}

function publishedProjects(collectionApi) {
  return collectionApi
    .getFilteredByGlob('./src/projects/*.md')
    .filter((item) => isPublishedStory(item.data) && item.url)
    .sort((a, b) => b.date - a.date);
}

function isoDate(value) {
  if (!value) return undefined;
  if (value instanceof Date) return DateTime.fromJSDate(value, { zone: 'utc' }).toISODate();
  const match = String(value).match(/\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : undefined;
}

function imageObject(src, description) {
  if (!src) return null;
  const path = src.startsWith('/') ? src : `/${src.replace(/^\.?\//, '')}`;
  const sitePath = path.startsWith('/src/') ? path.slice(4) : path;
  const size = readDimensions(src.startsWith('/') ? src : sitePath);
  const image = {
    '@type': 'ImageObject',
    contentUrl: `https://${client.domain}${sitePath}`,
  };
  if (description) image.description = description;
  if (size) {
    image.width = size.width;
    image.height = size.height;
  }
  return image;
}

// Article + one ImageObject per photo. Location is the county only:
// no street, no city, no homeowner.
function articleJson(story) {
  const data = story || {};
  const county = String(data.county || 'Washington County').replace(/,?\s*utah$/i, '').trim();
  const images = [];
  const seen = new Set();
  const add = (src, description) => {
    if (!src || seen.has(src)) return;
    seen.add(src);
    const image = imageObject(src, description);
    if (image) images.push(image);
  };
  add(data.heroImage, data.heroImageAlt);
  for (const photo of data.photos || []) add(photo.src, photo.alt || photo.caption);
  const article = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: data.title,
    description: data.summary,
    author: {
      '@type': 'Organization',
      name: client.name,
      url: `https://${client.domain}`,
    },
    publisher: {
      '@type': 'Organization',
      name: client.name,
      url: `https://${client.domain}`,
    },
    contentLocation: {
      '@type': 'AdministrativeArea',
      name: `${county}, Utah`,
    },
    image: images,
  };
  const published = isoDate(data.date);
  if (published) article.datePublished = published;
  if (data.url) article.mainEntityOfPage = `https://${client.domain}${data.url}`;
  return JSON.stringify(article);
}

// allows the use of {% image... %} to create responsive, optimised images
// CHANGE DEFAULT MEDIA QUERIES AND WIDTHS
//   src       './src/…' file path, or a site URL like '/assets/images/…' (what
//             front matter uses) — URLs are resolved to their source under src/
//   imgClass  classes for the <img> itself (className goes on <picture>)
//   loading   'lazy', or 'eager' for above-the-fold heroes (also sets fetchpriority)
async function imageShortcode(src, alt, className, loading, sizes = '(max-width: 600px) 400px, 850px', imgClass = '') {
  // don't pass an alt? chuck it out. passing an empty string is okay though
  if (alt === undefined) {
    throw new Error(`Missing \`alt\` on responsiveimage from: ${src}`);
  }
  if (src.startsWith('/')) src = `./src${src}`;

  // create the metadata for an optimised image
  let metadata = await makeResponsive(src);

  // get the smallest and biggest image for picture/image attributes
  let lowsrc = metadata.jpeg[0];
  let highsrc = metadata.jpeg[metadata.jpeg.length - 1];

  // when {% image ... %} is used, this is what's returned
  return `<picture class="${className}">
    ${Object.values(metadata)
      .map((imageFormat) => {
        return `  <source type="${imageFormat[0].sourceType}" srcset="${imageFormat
          .map((entry) => entry.srcset)
          .join(', ')}" sizes="${sizes}">`;
      })
      .join('\n')}
      <img${imgClass ? ` class="${imgClass}"` : ''}
        src="${lowsrc.url}"
        width="${highsrc.width}"
        height="${highsrc.height}"
        alt="${escapeAttr(alt)}"
        loading="${loading}"${loading === 'eager' ? '\n        fetchpriority="high"' : ''}
        decoding="async">
    </picture>`;
}

module.exports = function (eleventyConfig) {
  // adds the navigation plugin for easy navs
  eleventyConfig.addPlugin(eleventyNavigationPlugin);

  // allows css, assets, robots.txt and CMS config files to be passed into /public
  eleventyConfig.addPassthroughCopy('./src/css/**/*.css');
  eleventyConfig.addPassthroughCopy('./src/assets');
  eleventyConfig.addPassthroughCopy('./src/admin');
  eleventyConfig.addPassthroughCopy('./src/_redirects');
  eleventyConfig.addPassthroughCopy({ './src/images': '/images' });
  eleventyConfig.addPassthroughCopy({ './src/robots.txt': '/robots.txt' });
  // Source must be src/, not public/ — public/ is the build OUTPUT and is
  // gitignored, so this silently copied nothing on a clean checkout and
  // /favicon.ico 404'd on every page.
  eleventyConfig.addPassthroughCopy({ './src/assets/favicons/favicon.ico': '/favicon.ico' });

  // `npm start` serves the site with live reload. CSS is passthrough-copied,
  // so watch it explicitly to reload on stylesheet edits.
  eleventyConfig.addWatchTarget('./src/css/');

  // allows the {% image %} shortcode to be used for optimised iamges (in webp if possible)
  eleventyConfig.addNunjucksAsyncShortcode('image', imageShortcode);

  eleventyConfig.addFilter('roomTags', roomTagsOf);
  eleventyConfig.addFilter('primaryService', (tags) => {
    for (const slug of roomTagsOf(tags)) {
      const type = projectTypes.find((item) => item.slug === slug && item.serviceHref);
      if (type) return { href: type.serviceHref, text: type.serviceText };
    }
    return null;
  });
  // Plain paragraphs for story sections. Copy is text, not HTML.
  eleventyConfig.addFilter('paragraphs', (value) => {
    const text = String(value || '').trim();
    if (!text) return '';
    const escape = (part) => part
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\s+/g, ' ')
      .trim();
    return text.split(/\n\s*\n/).filter(Boolean).map((part) => `<p>${escape(part)}</p>`).join('\n');
  });
  eleventyConfig.addFilter('hasText', (value) => String(value || '').replace(/<[^>]*>/g, '').trim().length > 0);
  eleventyConfig.addFilter('articleJson', (story) => articleJson(story));
  eleventyConfig.addFilter('jobPostingJson', (job) => jobPostingJson(job, client));
  eleventyConfig.addFilter('employmentLabel', employmentLabel);
  eleventyConfig.addFilter('jobDate', (value) => {
    const match = String(value || '').match(/\d{4}-\d{2}-\d{2}/);
    if (!match) return '';
    const formatted = DateTime.fromISO(match[0], { zone: 'utc' });
    return formatted.isValid ? formatted.toLocaleString(DateTime.DATE_FULL) : '';
  });
  eleventyConfig.addFilter('isThinProjectPage', (url) => contentDates.isThinProjectPage(url));
  eleventyConfig.addFilter('inSitemap', (page) => contentDates.inSitemap(page));
  eleventyConfig.addFilter('contentLastmod', (page) => contentDates.contentLastmod(page));
  // Absolute canonical with the path only. Query strings (Business Profile
  // UTMs and the like) must not become a second indexed URL.
  eleventyConfig.addFilter('canonicalUrl', (url) => {
    const pathOnly = String(url == null || url === '' ? '/' : url).split('?')[0].split('#')[0];
    const path = pathOnly.startsWith('/') ? pathOnly : `/${pathOnly}`;
    return `https://${client.domain}${path}`;
  });
  eleventyConfig.addFilter('projectsWithTag', (projects, slug) => {
    return (projects || []).filter((item) => roomTagsOf(item.data && item.data.tags).includes(slug));
  });
  // Any of the given room slugs, in the published-project order, once each.
  // An unknown slug matches nothing, so a service with no stories renders no block.
  eleventyConfig.addFilter('projectsWithTags', (projects, slugs) => {
    const wanted = new Set((Array.isArray(slugs) ? slugs : slugs ? [slugs] : []).map(String));
    const seen = new Set();
    return (projects || []).filter((item) => {
      if (!item || seen.has(item.url)) return false;
      const rooms = roomTagsOf(item.data && item.data.tags);
      if (!rooms.some((slug) => wanted.has(slug))) return false;
      seen.add(item.url);
      return true;
    });
  });

  eleventyConfig.addCollection('projects', publishedProjects);
  // One entry per room type that has at least one published story, in
  // vocabulary order. Tag pages are paginated from this, so an empty type
  // does not get a thin URL.
  eleventyConfig.addCollection('projectTypePages', (collectionApi) => {
    const projects = publishedProjects(collectionApi);
    return projectTypes.filter((type) =>
      projects.some((item) => roomTagsOf(item.data.tags).includes(type.slug))
    );
  });

  // normally, 11ty will render dates on blog posts in full JSDate format (Fri Dec 02 18:00:00 GMT-0600). That's ugly
  // this filter allows dates to be converted into a normal, locale format. view the docs to learn more (https://moment.github.io/luxon/api-docs/index.html#datetime)
  eleventyConfig.addFilter('postDate', (dateObj) => {
    return DateTime.fromJSDate(dateObj).toLocaleString(DateTime.DATE_MED);
  });

  return {
    dir: {
      input: 'src',
      includes: '_includes',
      layouts: "_layouts",
      output: 'public',
    },
    // allows .html files to contain nunjucks templating language
    htmlTemplateEngine: 'njk',
  };
};

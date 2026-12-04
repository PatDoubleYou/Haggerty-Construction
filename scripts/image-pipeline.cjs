/**
 * The one image pipeline. Eleventy's {% image %} shortcode and
 * scripts/new-project.mjs both use these sizes, so a photo gets the same
 * responsive files either way.
 */
const path = require('path');
const { readFileSync } = require('fs');
const Image = require('@11ty/eleventy-img').default;
const { imageSize } = require('image-size');

function filenameFormat(id, src, width, format) {
  const extension = path.extname(src);
  // Spaces would break srcset (a space separates the URL from its width
  // descriptor), so the browser would fall back to the tiny src image.
  const name = path.basename(src, extension).trim().replace(/\s+/g, '-');
  return `${name}-${width}w.${format}`;
}

const imageOptions = {
  widths: [200, 400, 850, 1920, 2500],
  formats: ['webp', 'jpeg'],
  urlPath: '/images/',
  outputDir: './public/images',
  filenameFormat,
};

function makeResponsive(src, overrides = {}) {
  return Image(src, { ...imageOptions, ...overrides });
}

/** A site path (`/assets/...` or `src/assets/...`) or an absolute file path. */
function sourceFile(src) {
  if (!src) return null;
  if (path.isAbsolute(src)) return src;
  if (src.startsWith('/')) return path.join('src', src.slice(1));
  return src;
}

function readDimensions(src) {
  const file = sourceFile(src);
  if (!file) return null;
  try {
    const { width, height } = imageSize(readFileSync(file));
    if (!width || !height) return null;
    return { width, height };
  } catch {
    return null;
  }
}

function escapeAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;');
}

module.exports = {
  imageOptions,
  makeResponsive,
  readDimensions,
  escapeAttr,
  filenameFormat,
};

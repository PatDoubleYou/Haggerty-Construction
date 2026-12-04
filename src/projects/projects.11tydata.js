// Permalink has to be a real boolean false. A template that prints the
// word "false" is a URL, and Eleventy tries to write public/false.
function slugify(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function isPrivate(data) {
  return data.permission_confirmed !== true || data.draft === true;
}

module.exports = {
  eleventyComputed: {
    permalink(data) {
      if (isPrivate(data)) return false;
      const slug = data.projectSlug || slugify(data.title);
      return `/projects/${slug}/index.html`;
    },
    eleventyExcludeFromCollections(data) {
      return isPrivate(data);
    },
  },
};

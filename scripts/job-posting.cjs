/**
 * schema.org JobPosting for a row in src/_data/jobs.json.
 * Location is Washington County only: no street, no city, no pay.
 * The built page emits this only when published is true.
 */
const EMPLOYMENT_LABELS = {
  FULL_TIME: 'Full time',
  PART_TIME: 'Part time',
  CONTRACTOR: 'Contract',
  TEMPORARY: 'Temporary',
  INTERN: 'Internship',
  VOLUNTEER: 'Volunteer',
  PER_DIEM: 'Per day',
  OTHER: 'Other',
};

const EMPLOYMENT_TYPES = new Set(Object.keys(EMPLOYMENT_LABELS));

function employmentLabel(value) {
  return EMPLOYMENT_LABELS[value] || '';
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function jobDescriptionHtml(job) {
  const place = `The work is in Washington County, Utah. ${employmentLabel(job.employmentType)}.`;
  const parts = [job.summary, place].concat(Array.isArray(job.description) ? job.description : []);
  return parts
    .filter((part) => String(part || '').trim())
    .map((part) => `<p>${escapeHtml(part)}</p>`)
    .join('');
}

function jobPosting(job, client) {
  const domain = client.domain;
  const slug = String(job.slug || '').trim();
  return {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: job.title,
    description: jobDescriptionHtml(job),
    datePosted: job.datePosted,
    validThrough: job.validThrough,
    employmentType: job.employmentType,
    url: `https://${domain}/work-with-us/${slug}/`,
    directApply: true,
    identifier: {
      '@type': 'PropertyValue',
      name: client.name,
      value: slug,
    },
    hiringOrganization: {
      '@type': 'Organization',
      name: client.name,
      sameAs: `https://${domain}/`,
      logo: `https://${domain}/assets/images/FullName500pxDarkBlue.png`,
    },
    jobLocation: {
      '@type': 'Place',
      name: 'Washington County, Utah',
      address: {
        '@type': 'PostalAddress',
        addressLocality: 'Washington County',
        addressRegion: 'UT',
        addressCountry: 'US',
      },
    },
  };
}

/** JSON for a script tag. Angle brackets are escaped so a description cannot close the script. */
function jobPostingJson(job, client) {
  return JSON.stringify(jobPosting(job, client)).replace(/</g, '\\u003c');
}

function validateJobPosting(data) {
  const errors = [];
  if (!data || data['@type'] !== 'JobPosting') errors.push('type');
  if (data && data['@context'] !== 'https://schema.org') errors.push('context');
  for (const key of ['title', 'description', 'datePosted', 'validThrough', 'employmentType', 'url']) {
    if (!data || !data[key]) errors.push(`missing ${key}`);
  }
  if (data && data.employmentType && !EMPLOYMENT_TYPES.has(data.employmentType)) {
    errors.push(`employmentType ${data.employmentType}`);
  }
  if (data && !/^\d{4}-\d{2}-\d{2}$/.test(data.datePosted || '')) errors.push('datePosted format');
  if (data && !/^\d{4}-\d{2}-\d{2}$/.test(String(data.validThrough || '').slice(0, 10))) {
    errors.push('validThrough format');
  }
  if (data && data.datePosted && data.validThrough && String(data.validThrough) < String(data.datePosted)) {
    errors.push('validThrough is before datePosted');
  }
  const org = (data && data.hiringOrganization) || {};
  if (!org.name || !org.sameAs || !org.logo || org['@type'] !== 'Organization') errors.push('hiringOrganization');
  const address = data && data.jobLocation && data.jobLocation.address;
  if (!address || address['@type'] !== 'PostalAddress') errors.push('jobLocation');
  if (address && address.addressLocality !== 'Washington County') errors.push('addressLocality');
  if (address && address.addressRegion !== 'UT') errors.push('addressRegion');
  if (address && address.addressCountry !== 'US') errors.push('addressCountry');
  if (address && address.streetAddress) errors.push('streetAddress');
  const raw = JSON.stringify(data || {});
  if (/"streetAddress"/.test(raw)) errors.push('streetAddress');
  if (/\$\s?\d/.test(raw)) errors.push('price');
  return errors;
}

module.exports = {
  EMPLOYMENT_LABELS,
  EMPLOYMENT_TYPES,
  employmentLabel,
  jobPosting,
  jobPostingJson,
  validateJobPosting,
};

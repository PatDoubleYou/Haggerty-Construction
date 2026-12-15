// Jobs that render. published must be the boolean true. Anything else stays off
// the site, including the string "true". See OPERATIONS.md, Jobs.
const jobs = require('./jobs.json');

module.exports = jobs.filter((job) => job && job.published === true);

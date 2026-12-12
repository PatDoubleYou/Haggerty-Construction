# Operations

Page wording, and what we never publish, is in [AGENTS.md](AGENTS.md).

## What happened in July 2026

On 2026-07-21, commit `030a210` added forced `apex -> www` rules to
`src/_redirects`. Netlify's Domain management already had the apex
(`haggertyutah.com`) set as the **primary domain**, so Netlify was redirecting
`www -> apex` at the domain layer, before `_redirects` is consulted.

The two redirects pointed at each other:

```
https://www.haggertyutah.com/  ->  301  ->  https://haggertyutah.com/
https://haggertyutah.com/      ->  301  ->  https://www.haggertyutah.com/
```

Every URL on the site returned `ERR_TOO_MANY_REDIRECTS`. It stayed that way for
**five weeks**. Nobody noticed, because nothing was checking. Google Analytics
showed "No data received" — correctly, since no page ever rendered — and that
was read as an analytics problem rather than an outage.

A second, older bug surfaced during the same investigation: `src/pages/success.html`
had no `permalink`, so Eleventy built it to `/pages/success/` while the contact
form posted to `/success/`. Every form submission landed on a 404, and the
Google Ads and GA4 conversion events that live on that page never fired.

## The invariants

Three rules. Breaking any of them takes the site or the lead pipeline down
silently, which is the dangerous kind.

1. **One source of truth for the canonical host.** `src/_data/client.json`
   → `domain` feeds the canonical tag, `og:url`, the sitemap, and the schema
   block. It must match Netlify's **primary domain** setting. If you want to
   switch between apex and www, change *both*, or neither. Changing one
   recreates the outage. The tag is that host plus the page path, with no
   query string (`{{ page.url | canonicalUrl }}` in the base layout). A
   Business Profile link such as
   `/?utm_source=gbp&utm_medium=organic&utm_campaign=local-listing` still
   canonicalizes to `https://haggertyutah.com/`.

2. **`_redirects` must never redirect the canonical host away from itself.**
   Netlify already handles the non-canonical host. Adding your own rule for it
   is how you get a loop.

3. **`/success/` must exist.** It is the `action` target of the contact form
   and the only place the estimate form fires `generate_lead`. The event
   fires only after an on-site submit set a session flag. A direct hit does
   not count. If the page 404s, leads still reach the Netlify forms inbox
   but you are flying blind on where they came from.

## The checks

| Command | What it does | Where it runs |
| --- | --- | --- |
| `npm run verify` | Lint, build, then check the output | Locally, before you push |
| `npm run lint` | Source conventions (below) — no build needed | CI, on every PR, first step |
| `npm run check` | Build-output checks only | CI, on every PR (`.github/workflows/ci.yml`) |
| `npm run smoke` | Hits the **live site** and fails if it is broken | Every 15 min (`.github/workflows/uptime.yml`) |
| Lighthouse | Mobile scores for the home page, `/gallery/`, and `/services/kitchen-remodels/` on the Netlify deploy preview. Reports are artifacts; the scores are a PR comment. A low score does not fail the check. | On pull requests (`.github/workflows/lighthouse.yml`) |

`npm run check` (`scripts/check-build.mjs`) catches: redirect rules that fight
the canonical host, unreachable rules shadowed by an earlier wildcard, missing
or wrong-host canonical tags, pages missing the GA4 tag, form actions pointing
at pages the build does not produce, broken internal links, images that do
not exist in the build, `srcset` URLs containing spaces (browsers drop them
and fall back to the smallest image), `/contact` and `/contact-us` missing
their 301 to the homepage estimate form (`/#contact`), a redirect onto an
anchor that is not on the destination page, sitemap `lastmod` values that are
not the page's last edit, and a project room page with fewer than two stories
that is indexable or listed in the sitemap. It also checks that every page has
one title, one meta description, and one H1, that JSON-LD parses, that the
business schema does not include a street address or review markup, that
service and project pages have a breadcrumb list, and that `/success/` fires
`generate_lead` once, only after a real submit, and not the old form events.
It also checks that every page's canonical is the path with no query string,
that every Netlify form includes the attribution fields, and that
`traffic_type` is set before the GA4 config. It checks that `/work-with-us/`
is in the sitemap, that the trade, supplier, and job forms post to
`/work-with-us/thanks/` and fire `partner_form_submit` only after a real
submit (never `generate_lead`), and that a job emits JobPosting markup only
when `published` is true.

`npm run smoke` (`scripts/smoke.mjs`) is the one that would have caught the
July outage. The bug existed only in the interaction between this repo and a
Netlify dashboard setting — nothing you can build or lint locally can see it.
Only asking the real internet for a real page can. It checks both hosts for
loops, requires HTTP 200 on the key pages, and verifies the GA4 tag is actually
present in the served HTML.

On failure the uptime workflow opens a single issue labelled `outage` (it will
not file duplicates) and closes it automatically when the site recovers.

## Conventions

`npm run lint` (`scripts/check-conventions.mjs`) enforces these on the source.
Each one is there because breaking it already cost something in this repo.

| Rule | What it means | Why |
| --- | --- | --- |
| `colors-in-tokens` | A raw color (`#hex`, `rgb()`) may only appear as the value of a `--token` in CSS. Everything else uses `var(--token)`. | A theme should be one block of tokens. Light mode meant hunting down hardcoded colors across 1,000+ lines. |
| `theme-utilities` | No `text-white`, `text-light`, `bg-dark`, etc. in templates. Text inherits the theme; use `.text-strong` for emphasis. | ~50 of these had to be removed before any page could go light. |
| `inline-colors` | No colors in `style=""`. Use a class (`.icon-accent`, `.panel`, …). | Same as above, in the markup. |
| `image-shortcode` | Never link to generated `/images/<name>-850w.webp` files. Point at the original in `/assets/images/` and render it with `{% image %}`. | Those files exist only if some *other* template happens to generate them. The About page hero 404'd on the live site because of this. |
| `unused-file` | Every stylesheet in `src/css/` is loaded by a template, and there are no `.less`/`.scss` files. | Twelve `.less` files sat here for years; nothing compiled them, so editing them did nothing. |
| `build-output` | Nothing under `public/` is committed. | `public/` is regenerated; committed files there get deleted by a clean build. |
| `photo-location` | No photo under `src/` contains GPS coordinates. Run `npm run strip-photo-metadata` before committing new photos. | Phone photos record where they were taken, usually a client's home. 64 published originals exposed those coordinates until 2026-10-01. |

Only what visitors can reach is checked: published pages, the layouts those
pages actually use, includes, and the stylesheets any of them load. Pages
switched off with `permalink: false`, and layouts or stylesheets only they use
(the blog's `blog-post.html` and `blog.css`; `reviews.css`; `projects.css`),
are skipped. Switch one back on, or add a blog post, and its stylesheet has to
pass, so it gets moved onto the tokens at the moment it goes live.

## Analytics events

`src/assets/js/analytics.js` loads on every page from the base layout. It stores attribution, fills the hidden form fields, and sends the behavior events below. If `gtag` is missing or blocked, the script still stores attribution and the events are skipped. Nothing on the page throws.

Mark `generate_lead` and `contact_click` as key events in GA4 (Admin → Data display → Events → Mark as key event). Do not also mark the old names. Those were removed because they counted the same lead twice, or only some of the links. Do not mark the behavior events below as key events. They describe the path. They are not leads.

| Event | When it fires | Parameters |
| --- | --- | --- |
| `generate_lead` | On `/success/`, only when this browser just submitted the estimate form. The script sets `sessionStorage` key `hc_form_submit` on submit and `/success/` reads it, then deletes it. A direct hit, a reload, or the back button does not fire it. It does not fire when they press the button. The honeypot does not set the flag. | `form_id` and `form_name` are `request-quote`. `form_location` is the path of the page with the form. `page_location` is the full thank-you URL. |
| `contact_click` | Once per tap on any `tel:` or `mailto:` link. One listener in the base layout covers the header, footer, call bar, and the form. | `method` is `phone` or `email`. `page_location` is the full URL of the page they were on. |
| `cta_click` | A tap on a main call to action. Phone and email taps also fire `contact_click`. | `cta_location` is where it sat: `hero`, `sticky_bottom_bar`, `header`, `service_card`, `spotlight` (the featured project), `closing` (the dark band), `footer`, `form` (the phone link under the estimate form), `thank_you`. `cta_type` is `call`, `email`, `quote_form`, or `link`. |
| `form_start` | The first time someone focuses a Netlify form on that page. | `form_name` (`request-quote`, `lead-magnet`, `trade-partner`, `supplier`, or `job-interest`). `page_path` is the path. |
| `partner_form_submit` | On `/work-with-us/thanks/`, only when this browser just submitted a trade, supplier, or job note. The script sets `sessionStorage` key `hc_partner_submit` on submit and the thanks page reads it, then deletes it. A direct hit, a reload, or the back button does not fire it. The honeypot does not set the flag. It does not set `hc_form_submit` and it does not fire `generate_lead`. Do not mark it as a key event. It is not a customer lead. | `form_type` and `form_name` are the form name: `trade-partner`, `supplier`, or `job-interest`. `form_location` is the path of the page with the form. `page_location` is the full thank-you URL. |
| `photo_view` | A click on a gallery tile, a home-page bento photo, a service gallery, before-and-after, plan, or feature photo, or a project story photo. Once per photo per page. There is no lightbox. The click is the view. | `image_name` is the alt text, or the file name. `page_path` is the path. |
| `scroll_depth` | The first time that page view reaches 25%, 50%, 75%, and 90% of the scrollable page. A short page that does not scroll does not fire. | `percent_scrolled` is `25`, `50`, `75`, or `90`. |

`page_view` already covers opening a project or a service. Do not add `project_view` or `service_view`.

`form_field_complete` still fires as someone moves through the estimate form. It sends the field name and the step number only, never what they typed. It shows where people drop off. Do not mark it as a key event.

`lead_magnet_submit` still fires on `/plan-sent/` when someone asks for the example plan. That is a different form. It is not `generate_lead`.

Removed: `form_submit`, `form_submission`, and `phone_call_click`. The Google Ads tag loads with the real `generate_lead`, not on a bare view of `/success/`. Point that conversion at `generate_lead`, not at `form_submit`.

The estimate form keeps Netlify's built-in spam filter on, plus the honeypot (`netlify-honeypot="website"`). Do not add a captcha.

### First touch and last touch

On the first landing, if nothing is stored yet, the script saves one record in `localStorage` under `hc_first_touch`. If `localStorage` is blocked, it uses a cookie of the same name. It does not overwrite that record.

The record is `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `gclid`, the landing page path (no query string), `document.referrer`, and an ISO timestamp.

`hc_last_touch` holds the latest source, medium, and `gclid`. It updates when this landing has a campaign tag, a `gclid`, or a referrer from another site. Moving between our own pages does not replace it. A later direct visit leaves the previous last touch in place. The first visit with nothing stored is `(direct)` / `(none)`.

When the URL has no UTM tags:

| What we see | Source | Medium |
| --- | --- | --- |
| `gclid` and no source or medium | `google` | `cpc` |
| Google, Bing, Yahoo, DuckDuckGo, Ecosia, Baidu, Yandex | that site | `organic` |
| Facebook, Instagram, X, LinkedIn, Pinterest, YouTube, TikTok, Nextdoor | that site | `social` |
| Any other outside site | the hostname | `referral` |
| No outside referrer | `(direct)` | `(none)` |

UTM tags win over the referrer. A `gclid` with no medium is `cpc`.

### Hidden form fields

Every Netlify form (`request-quote`, `lead-magnet`, `trade-partner`, `supplier`, and `job-interest`) includes these inputs in the HTML, so Netlify's form detection registers them. The script fills them on load and again on submit. `ga_client_id` comes from the `_ga` cookie, or from `gtag('get', 'G-JCE28PJHNE', 'client_id')` when that cookie is not there yet. On a deploy preview the real tag does not load, so the client id stays empty unless a `_ga` cookie is already present.

| Field | Value |
| --- | --- |
| `first_source` | First-touch source |
| `first_medium` | First-touch medium |
| `first_campaign` | First-touch campaign |
| `first_term` | First-touch term |
| `gclid` | The latest Google click id, or the first-touch one |
| `landing_page` | Path of the first landing |
| `referrer` | `document.referrer` on that first landing |
| `last_source` | Last-touch source |
| `last_medium` | Last-touch medium |
| `ga_client_id` | GA4 client id |

`utm_content` is stored on the first touch. It is not a form field.

### Internal traffic

Share this link with the owner and the crew, once per browser:

[https://haggertyutah.com/?internal=1](https://haggertyutah.com/?internal=1)

Any page works. `https://haggertyutah.com/gallery/?internal=1` does the same thing. The visit sets a first-party cookie `hc_internal` and a `localStorage` value of the same name for about two years (a browser may keep the cookie for about 400 days; each later visit from that browser refreshes both). From then on, the page calls `gtag('set', { traffic_type: 'internal' })` before `gtag('config', ...)`, and the config itself includes `traffic_type: 'internal'`. Later events on that page inherit it. In GA4, add an internal-traffic data filter on `traffic_type` equals `internal` (Admin → Data collection and modification → Data filters) so those hits stay out of reports.

To turn it off on that browser, open [https://haggertyutah.com/?internal=0](https://haggertyutah.com/?internal=0).

The script removes `internal` from the address bar with `history.replaceState` and leaves any other query parameters in place. The canonical tag is still the path only, so `?internal=1` is not a second indexed URL.

## Recommended, not yet done

- **Branch protection on `main`:** require the `Build and check` status check
  to pass before merging. Settings → Branches → Add rule. Without this, CI can
  fail and the merge button still works.
- **An external uptime monitor.** GitHub disables scheduled workflows after 60
  days of repo inactivity and delays them under load. A free UptimeRobot or
  Better Stack monitor on `https://haggertyutah.com/` with SMS alerts is a
  better primary alarm; treat the workflow as the backup.
- **Netlify deploy notifications** to email or SMS, so a failed build is
  visible without opening the dashboard.

## Project stories

`/projects/` lists every published story, and each room that has one gets
its own page (`/projects/kitchen/` and so on). The cards are not typed in by
hand. A new `src/projects/*.md` shows up on its own once it is allowed on
the site.

The list is `collections.projects`: every `src/projects/*.md` that publishes.
A story publishes only when `permission_confirmed` is `true` and `draft` is
not `true`. Anything else stays off `/projects/`, the room pages, gallery
links, and the sitemap. `src/projects/projects.11tydata.js` returns a real
boolean `permalink: false` for those files. Printing the word `false` from a
template is a URL, and the build will try to write `public/false`.
The old switched-off template at `src/pages/projects.html` is not a story and
is not listed.

When `AGENTS.md` is on main, add a one-line pointer to this section.

### Front matter

| Field | Required | What a generator must emit |
| --- | --- | --- |
| `title` | yes | Story headline. |
| `summary` | yes | One line. Used on the card and, via the layout, as the meta description. |
| `date` | yes | ISO date (`2026-01-15`). Newest first. Also the sitemap fallback when the file has no `updated` and git has no commit date. |
| `updated` | no | ISO date. When set, sitemap `lastmod` uses this instead of the git commit date. |
| `heroImage` | yes | Lead image. A site path, `/assets/images/...`. Templates render it with `{% image %}`. Do not point at a generated `/images/...-850w.webp`. |
| `heroImageAlt` | yes | What is in the photo. |
| `tags` | yes | Room or type. One or more slugs from `src/_data/projectTypes.json`: `kitchen`, `bathroom`, `whole-home`, `built-ins`, `mudroom`, `outdoor`, `basement`, `commercial`, `rental-turnover`. Also include `project` (the collection tag `src/projects/projects.json` adds it too). A slug that is not in that file is ignored by the filters and does not get a page. Add the slug there first. A type with no published story does not get a URL. The first room tag is the related service link. |
| `county` | yes | County only, such as `Washington County`. No city and no street. Shown beside the story and used as the only place in the article schema. |
| `permission_confirmed` | yes | `true` or `false`. Anything other than `true` keeps the story unpublished. The three stories already on the site are `true`. |
| `scope` | yes | Short plain bullets of what the job included. |
| `problem` | yes | What was wrong, in plain sentences. |
| `whatWeDid` | yes | What we did, in plain sentences. |
| `beforeAfter` | yes | What changed. The photos sit under this heading. An empty string is allowed when the photos say it. |
| `photos` | no | `[{ src, alt, caption }]`. Shown under "Before and after". `caption` is optional. |
| `draft` | no | `true` keeps the file off the public site even if permission is confirmed. |
| `projectSlug` | no | URL segment under `/projects/`. Defaults to a slug of the title. Do not reuse a room slug (`kitchen`, `built-ins`, …) or the story and the room page collide. |
| `subtitle`, `eyebrow`, `when`, `facts` | no | Story page only. `facts` is `{ label, value }`. `when` is plain text such as `Spring 2021`. |

The story layout always ends with the same call to action: a free estimate, then the contact form.

### Add a story from approved copy

```sh
npm run new-project -- path/to/story.json path/to/photos
npm run new-project -- path/to/story.json path/to/photos --gallery
```

`story.json` is the approved copy. `photos` is a folder of image files named by that JSON. The script:

1. Refuses prices, street addresses, homeowner names, and city names. County only.
2. Copies each photo into `src/assets/images/projects/<slug>/`, strips EXIF and GPS, and writes the same responsive sizes `{% image %}` uses (`scripts/image-pipeline.cjs`).
3. Writes `src/projects/<slug>.md` with the fields above. `permission_confirmed` is `false` unless the JSON sets it to `true`.
4. With `--gallery`, appends those photos to `src/_data/gallery.json` (path, plain alt, caption, category, width, height).

It will not overwrite a story that already exists. A story with `permission_confirmed: false` is in the repo and off the site. Set it to `true` after the homeowner has agreed, then run `npm run verify`.

```json
{
  "title": "White Oak Mudroom",
  "date": "2025-11-20",
  "county": "Washington County",
  "tags": ["mudroom"],
  "summary": "One line for the card.",
  "scope": ["A bench with two deep drawers", "Hooks and cubbies"],
  "problem": "What was wrong.",
  "whatWeDid": "What we did.",
  "beforeAfter": "What changed.",
  "hero": { "file": "after.jpg", "alt": "The finished mudroom, straight on" },
  "photos": [
    { "file": "before.jpg", "alt": "The empty wall", "caption": "Before.", "category": "built-ins" }
  ]
}
```

`category`, when you pass `--gallery`, is `kitchens`, `bathrooms`, `built-ins`, or `on-the-job`. If you leave it off, the script uses the room's gallery group from `projectTypes.json`. `whole-home` has no gallery group, so those photos need a category.

`src/projects/projects.json` sets the layout and the `project` tag for the
whole folder. Room pages are generated only for slugs that at least one
published story uses, so an empty room does not get a URL. A room with one
published story is still built and linked, so a visitor can open it. That
page is `noindex,follow` and is left out of the sitemap. A second published
story with that tag drops the robots tag and adds the page to the sitemap on
the next build. The chips on
`/projects/` link to those pages. A small script (`src/assets/js/project-filters.js`)
also filters the cards in place and records the room in the hash
(`/projects/#kitchen`) or accepts `?type=kitchen`. With JavaScript off, the
chips are ordinary links and every card is in the HTML.

### Gallery photos

Gallery tiles are a separate list, `src/_data/gallery.json`. Each entry is
`{ path, alt, caption, category, width, height }`. `path` is the original
under `src/` (the gallery template runs it through `{% image %}`, which
writes `width` and `height` on the image). `caption` is one plain sentence
under the photo. `category` is one of `kitchens`, `bathrooms`, `built-ins`,
`on-the-job`. That vocabulary is not the project room slugs. A feed that
fills both should write each shape as it is, and map rooms across, rather
than inventing a third one.

A gallery group links to its story when that room has one published story,
and to the room page (`/projects/built-ins/` and so on) when it has more
than one. A group with no published story has no link. Photo filenames
should not contain spaces. `npm run new-project` already slugifies them.

### Privacy

Story front matter, story body, photo captions, and gallery `alt` text must
not include a client name, a street address, a city more specific than
Washington County, a price, or a vendor or brand name.

### Later, from the ops app

Do not hand-build a sync. When the internal app can emit files, it should
write `src/projects/<slug>.md` in the front matter above and, for the photo
grid, append to `src/_data/gallery.json`. The site already turns those files
into pages. Until that exists, the markdown and the JSON are the source.

## Jobs

`/work-with-us/` is for trade partners, suppliers, and people looking for a job. It is linked from the footer. It is not in the top nav. The three notes are separate Netlify forms (`trade-partner`, `supplier`, `job-interest`). They post to `/work-with-us/thanks/` and fire `partner_form_submit`. They are not estimate requests and they do not fire `generate_lead`.

The page does not state pay timing, insurance minimums, supplier payment terms, pay, hours, or benefits. Those facts are not invented. Comments marked `TODO(owner)` in `src/pages/work-with-us.njk` are the spots to add them after the owner writes the real answer. The sample job's `ownerNote` is the same kind of note. It is never rendered.

After this deploys, the three new forms show up under
[Netlify Forms](https://app.netlify.com/projects/mellow-stardust-1b26e1/forms).
Add a notification email there if these notes should reach the inbox. Form
detection is already on for the estimate form. A new form is picked up on the
next production deploy.

### Publish or unpublish a job

One edit, in `src/_data/jobs.json`.

Set `"published": true` to put the posting on `/work-with-us/` and at
`/work-with-us/<slug>/`, with schema.org `JobPosting` markup. Set it back to
`false` to take the posting and the markup off the site. `false` is the
boolean, not the word in quotes. Anything other than `true` stays unpublished.
When no row is published, the jobs section says there are no openings and the
build emits no `JobPosting` markup.

Before you set `published` to `true` on a row, rewrite it. The carpenter row
is a sample. Change `title`, `summary`, `description`, `datePosted`,
`validThrough`, and `employmentType`. `validThrough` has to be today or later
or the build check fails, because Google will not show an expired posting.
`datePosted` and `validThrough` are `YYYY-MM-DD`. `employmentType` is one of
`FULL_TIME`, `PART_TIME`, `CONTRACTOR`, `TEMPORARY`, `INTERN`, `VOLUNTEER`,
`PER_DIEM`, `OTHER`.

`slug` is the URL segment. Lowercase letters, numbers, and hyphens. Do not use
`thanks` (that URL is the form receipt). Do not reuse a slug. `ownerNote` is
for you. It is not shown on the site.

The posting's place is Washington County, Utah. Do not add a street, a city,
a pay rate, or a benefit. `description` is a list of plain sentences.

Then run `npm run verify`.

## Gotchas

- `public/` is the build output and is gitignored; nothing in it is committed.
  The site editor at `/admin` (Decap/Netlify CMS) saves uploads to
  `src/assets/images/uploads/`, so they go through the image optimizer like
  every other photo.
- Netlify `_redirects` is **first match wins**. Specific rules must appear above
  wildcards. `npm run check` enforces this.
- Sitemap `lastmod` is the page's last edit: front matter `updated` if it is
  set, otherwise the git commit date of the source file, otherwise front
  matter `date`. It is not the time the site was built. `/projects/` and a
  room page use the latest of those dates across the template, the room
  vocabulary, and the stories on the page. CI checks out full git history
  (without old image blobs) so that date is real. A shallow clone fails
  `npm run check`.

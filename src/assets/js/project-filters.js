// Filter chips on /projects/. Without this script the chips are ordinary
// links to /projects/<room>/, which already list that room. With it, a click
// stays on this page, hides the other cards, and writes the room into the
// hash so /projects/#kitchen is a linkable view. ?type=kitchen works too.
(function () {
  var root = document.querySelector('[data-project-index]');
  if (!root) return;

  var cards = Array.prototype.slice.call(root.querySelectorAll('[data-project-tags]'));
  var chips = Array.prototype.slice.call(root.querySelectorAll('a[data-filter]'));
  var empty = root.querySelector('[data-filter-empty]');
  var status = root.querySelector('[data-filter-status]');
  var known = chips
    .map(function (chip) { return chip.getAttribute('data-filter') || ''; })
    .filter(Boolean);

  function tagFromLocation() {
    var candidates = [];
    var hash = decodeURIComponent((location.hash || '').replace(/^#/, '')).trim().toLowerCase();
    if (hash) candidates.push(hash);
    var params = new URLSearchParams(location.search);
    var query = params.get('type') || params.get('tag');
    if (query) candidates.push(query.trim().toLowerCase());
    for (var i = 0; i < candidates.length; i++) {
      if (known.indexOf(candidates[i]) !== -1) return candidates[i];
    }
    return '';
  }

  function apply(tag, announce) {
    var shown = 0;
    cards.forEach(function (card) {
      var tags = (card.getAttribute('data-project-tags') || '').split(/\s+/).filter(Boolean);
      var match = !tag || tags.indexOf(tag) !== -1;
      card.hidden = !match;
      if (match) shown++;
    });
    chips.forEach(function (chip) {
      var on = (chip.getAttribute('data-filter') || '') === tag;
      if (on) chip.setAttribute('aria-current', 'page');
      else chip.removeAttribute('aria-current');
    });
    if (empty) empty.hidden = shown !== 0;
    if (announce && status) {
      var noun = shown === 1 ? ' project' : ' projects';
      var message = tag ? 'Showing ' + shown + noun : 'Showing all ' + shown + noun;
      if (status.textContent !== message) status.textContent = message;
    }
  }

  root.addEventListener('click', function (event) {
    var chip = event.target.closest('a[data-filter]');
    if (!chip || !root.contains(chip)) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    var tag = chip.getAttribute('data-filter') || '';
    apply(tag, true);
    history.pushState({ projectFilter: tag }, '', tag ? '#' + tag : location.pathname);
  });

  window.addEventListener('hashchange', function () {
    apply(tagFromLocation(), true);
  });
  window.addEventListener('popstate', function () {
    apply(tagFromLocation(), true);
  });

  var initial = tagFromLocation();
  if (initial) apply(initial, true);
})();

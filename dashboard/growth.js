'use strict';

(function () {
  const MS = 86_400_000;
  const DAYS = { month: 30, halfyear: 183, year: 365, all: Infinity };
  function growth(model, period, now = Date.now()) {
    const cutoff = now - (DAYS[period] ?? DAYS.month) * MS;
    let first, previous, latest;
    for (const point of model.favoritesHistory ?? []) {
      const t = Date.parse(point.date);
      if (!Number.isFinite(t) || t > now || !Number.isSafeInteger(point.value) || point.value < 0) continue;
      const p = { t, v: point.value };
      if (!first || t < first.t) first = p;
      if (t <= cutoff && (!previous || t > previous.t)) previous = p;
      if (!latest || t >= latest.t) latest = p;
    }
    const start = previous || first;
    if (!start || latest.t < cutoff || start.t >= latest.t) return null;
    return latest.v - start.v;
  }
  if (typeof module !== 'undefined') module.exports = growth;
  else window.favoriteGrowth = growth;
}());

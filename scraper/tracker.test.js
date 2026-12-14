'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { readCatalog, readCount, createReader } = require('./source');
const { recordCount, mergeCatalog, processSection } = require('./scraper');
const growth = require('../dashboard/growth');
const DAY = 86_400_000;
const now = Date.parse('2026-12-14T03:00:00Z');
const iso = (days = 0) => new Date(now + days * DAY).toISOString();
const point = (day, value) => ({ date: iso(day), value });
const html = (path, data) => '<html><script id="ng-state" type="application/json">' + JSON.stringify({
  record: { u: 'https://3ddd.ru' + path, b: { status: 200, data }, s: 200 },
}) + '</script></html>';
const catalog = slug => html('/api/models', { page: 1, models: [{ slug, title: 'Model', price: 0 }] });
const detail = n => html('/api/bookmark/model/count', { count: n });
const section = { id: 'm', cat: 'furniture', name: 'Furniture', icon: 'M' };

test('only reads valid, matching catalog snapshots', () => {
  assert.deepEqual(readCatalog(catalog('chair')).map(x => x.slug), ['chair']);
  assert.throws(() => readCatalog(catalog('chair'), 2), /номер/);
  assert.throws(() => readCatalog('<html/>'), /ng-state/);
});

test('zero is valid; missing, blank or negative counts are not', () => {
  assert.equal(readCount(detail(0)), 0);
  for (const n of [null, '', -1, 0.1]) assert.throws(() => readCount(detail(n)), /счётчик/);
});

test('rate limit stops the run, without retrying', async () => {
  let calls = 0;
  const read = createReader(async () => { calls++; return { ok: false, status: 429 }; }, 0);
  await assert.rejects(() => read('/3dmodels/furniture'), { stop: true });
  assert.equal(calls, 1);
});

test('same-day duplicates are replaced, unchanged next-day snapshots are retained', () => {
  const initial = { favorites: 4, favoritesHistory: [point(-2, 4), point(0, 4)] };
  const n = recordCount(initial, 0, iso());
  assert.deepEqual(n.favoritesHistory, [point(-2, 4), point(0, 0)]);
  assert.deepEqual(recordCount(n, 0, iso(1)).favoritesHistory, [point(-2, 4), point(0, 0), point(1, 0)]);
  assert.equal(initial.favoritesHistory[1].value, 4);
});

test('catalog updates preserve observed counts, preview, and prior models', () => {
  const old = { chair: { slug: 'chair', favorites: 21, preview: 'cached', favoritesHistory: [point(-2, 21)] },
    table: { slug: 'table', favorites: 3 } };
  const n = mergeCatalog(old, [{ slug: 'chair', images: [{ web_path: 'new' }] }], iso());
  assert.equal(n.chair.preview, 'cached');
  assert.equal(n.chair.favorites, 21);
  assert.deepEqual(n.chair.favoritesHistory, [point(-2, 21)]);
  assert.equal(n.table.favorites, 3);
});

test('failed detail retains old data; successful zero participates in the top', async () => {
  const existing = { models: {
    chair: { slug: 'chair', favorites: 9, favoritesHistory: [point(-1, 9)] },
    table: { slug: 'table', favorites: 3, favoritesHistory: [point(-1, 3)] },
  } };
  const read = async url => url.endsWith('/chair') ? detail(null) : url.endsWith('/table') ? detail(0) : catalog('chair');
  const result = await processSection(read, section, existing, { now: iso });
  assert.equal(result.sampledToday, 1);
  assert.equal(result.models.chair.favorites, 9);
  assert.equal(result.models.table.favorites, 0);
  assert.deepEqual(result.topByFavorites, ['chair', 'table']);
});

test('empty catalogs and runs without a count are rejected', async () => {
  await assert.rejects(() => processSection(async () => html('/api/models', { page: 1, models: [] }), section, null), /пустой/);
  await assert.rejects(() => processSection(async url => url.includes('/show/') ? detail(null) : catalog('chair'), section, null), /ни один/);
});

test('growth is net observed change, not total; no fake change for sparse/stale records', () => {
  const evalGrowth = (...points) => growth({ favorites: 999, favoritesHistory: points }, 'month', now);
  assert.equal(evalGrowth(point(-40, 100), point(-30, 110), point(0, 150)), 40);
  assert.equal(evalGrowth(point(-10, 4), point(0, 0)), -4);
  assert.equal(evalGrowth(point(-3, 5), point(0, 5)), 0);
  assert.equal(evalGrowth(point(0, 15)), null);
  assert.equal(evalGrowth(point(-40, 6), point(-35, 40)), null);
  assert.equal(evalGrowth(point(-5, 10), point(0, 12), point(1, 900)), 2);
});

test('dashboard scripts load and Growth ranks comparable models only', () => {
  const index = fs.readFileSync(require.resolve('../dashboard/index.html'), 'utf8');
  const script = index.match(/<script>([\s\S]*)<\/script>/)[1].replace(/\binit\(\);\s*$/, '');
  const context = vm.createContext({ window: { DASHBOARD_CONFIG: {}, favoriteGrowth: (m, period) => growth(m, period, now) },
    IntersectionObserver: class {} });
  vm.runInContext(script, context);
  context.models = [
    { slug: 'high-total', favorites: 500, favoritesHistory: [point(-1, 499), point(0, 500)] },
    { slug: 'fast', favorites: 40, favoritesHistory: [point(-1, 10), point(0, 40)] },
    { slug: 'unknown', favorites: 900, favoritesHistory: [point(0, 900)] },
  ];
  const result = vm.runInContext("state.mode = 'growth'; filterAndSort(models).map(m => m.slug).join(',')", context);
  assert.equal(result, 'fast,high-total');
});

#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { createReader, readCatalog, readCount } = require('./source');

const OUTPUT = path.resolve(__dirname, '../dashboard/data');
const FEATURED = 2;
const DAILY_PER_SECTION = 5;

const SECTIONS = [
  { id: 'furniture', name: 'Мебель',        cat: 'furniture',           icon: '🛋️' },
  { id: 'lighting',  name: 'Освещение',     cat: 'lighting',               icon: '💡' },
  { id: 'decor',     name: 'Декор',         cat: 'decor',               icon: '🖼️' },
  { id: 'bathroom',  name: 'Санузел',       cat: 'bathroom',            icon: '🚿' },
  { id: 'kitchen',   name: 'Кухня',         cat: 'kitchen',             icon: '🍳' },
  { id: 'plants',    name: 'Растения',      cat: 'plants',              icon: '🌿' },
  { id: 'tech',      name: 'Техника',       cat: 'technology',                icon: '📱' },
  { id: 'exterior',  name: 'Экстерьер',     cat: 'exterior',            icon: '🏠' },
  { id: 'children',  name: 'Детская',       cat: 'children-room',            icon: '🧸' },
  { id: 'transport', name: 'Транспорт',     cat: 'transport',           icon: '🚗' },
  { id: 'materials', name: 'Материалы',     cat: 'materials',           icon: '🎨' },
  { id: 'textures',  name: 'Текстуры',      cat: 'textures',            icon: '🖼️' },
  { id: 'other',     name: 'Другие модели', cat: 'miscellaneous-models', icon: '📦' },
];

function loadExisting(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

const slugPattern = /^[a-z0-9][a-z0-9_-]*$/i;
function mergeCatalog(existing, rows, observedAt) {
  const models = Object.assign(Object.create(null), existing);
  for (const row of rows) {
    if (typeof row?.slug !== 'string' || !slugPattern.test(row.slug)) continue;
    const old = models[row.slug] || {};
    const image = row.images?.[0]?.web_path;
    const price = Number(row.price);
    models[row.slug] = {
      ...old, slug: row.slug, url: `https://3ddd.ru/3dmodels/show/${row.slug}`,
      name: row.title || row.title_en || old.name || row.slug,
      preview: old.preview || (image ? `https://b6.3ddd.ru/media/cache/models-list-webp/${image}` : null),
      price: Number.isFinite(price) ? price : (old.price ?? 0),
      isPro: row.model_type === 'pro',
      isFree: row.model_type === 'free' || row.price === 0 || row.price === '0',
      subcat: row.category?.slug ?? old.subcat ?? null,
      subcatName: row.category?.title ?? old.subcatName ?? null,
      firstSeenAt: old.firstSeenAt || (old.slug ? null : observedAt),
    };
  }
  return models;
}

function scanOrder(models, featured, limit = DAILY_PER_SECTION) {
  const pinned = [...new Set(featured)].filter(slug => Object.hasOwn(models, slug)).slice(0, FEATURED);
  const known = Object.values(models).filter(m => slugPattern.test(m.slug || '') && !pinned.includes(m.slug));
  const order = (a, b) => (a.scannedAt || '').localeCompare(b.scannedAt || '');
  const old = known.filter(m => Number.isSafeInteger(m.favorites)).sort(order);
  const fresh = known.filter(m => !Number.isSafeInteger(m.favorites)).sort(order);
  const pool = [old.shift(), fresh.shift(), ...old, ...fresh].filter(Boolean);
  return [...pinned, ...pool.map(m => m.slug)].slice(0, limit);
}

function recordCount(model, count, date) {
  const day = date.slice(0, 10);
  const history = (model.favoritesHistory || []).filter(p => !p.date.startsWith(day));
  history.push({ date, value: count });
  history.sort((a, b) => a.date.localeCompare(b.date));
  return { ...model, favorites: count, scannedAt: date, favoritesHistory: history };
}

async function processSection(readPage, section, existing, { smoke = false, now = () => new Date().toISOString() } = {}) {
  const base = `/3dmodels/${section.cat}`;
  const popular = readCatalog(await readPage(`${base}?order=sell_rating`));
  if (!popular.some(m => typeof m?.slug === 'string' && slugPattern.test(m.slug))) {
    throw new Error(`${section.id}: пустой каталог, старые данные сохранены`);
  }
  const newest = smoke ? [] : readCatalog(await readPage(base));
  if (!smoke && !newest.some(m => typeof m?.slug === 'string' && slugPattern.test(m.slug))) {
    throw new Error(`${section.id}: пустой каталог новых моделей`);
  }
  const allModels = mergeCatalog(existing?.models, [...popular, ...newest], now());
  const selected = scanOrder(allModels, popular.map(m => m.slug), smoke ? 1 : DAILY_PER_SECTION);
  let measured = 0;
  for (const slug of selected) {
    try {
      const count = readCount(await readPage(`/3dmodels/show/${slug}`));
      allModels[slug] = recordCount(allModels[slug], count, now());
      measured++;
    } catch (err) {
      if (smoke || err.stop) throw err;
      console.warn(`${slug}: ${err.message}; прежнее значение сохранено`);
    }
  }
  if (!measured) throw new Error(`${section.id}: не получен ни один счётчик`);

  const topByFavorites = Object.values(allModels)
    .filter(m => m.favorites != null)
    .sort((a, b) => b.favorites - a.favorites)
    .map(m => m.slug);

  const subcatStats = {};
  for (const m of Object.values(allModels)) {
    if (!m.subcat) continue;
    if (!subcatStats[m.subcat]) subcatStats[m.subcat] = { id: m.subcat, name: m.subcatName || m.subcat, totalFavorites: 0, modelCount: 0, topFavorites: 0, topSlug: null };
    subcatStats[m.subcat].modelCount++;
    if (m.favorites) {
      subcatStats[m.subcat].totalFavorites += m.favorites;
      if (m.favorites > subcatStats[m.subcat].topFavorites) {
        subcatStats[m.subcat].topFavorites = m.favorites;
        subcatStats[m.subcat].topSlug = m.slug;
      }
    }
  }

  const output = {
    id: section.id, name: section.name, icon: section.icon,
    updatedAt: now(),
    totalModels: Object.keys(allModels).length,
    totalWithFavorites: topByFavorites.length,
    topByFavorites, subcatStats, models: allModels,
  };
  output.sampledToday = measured;
  console.log(`${section.id}: каталог ${popular.length} + ${newest.length}; измерено ${measured}/${selected.length}`);
  return output;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args[0] !== '--smoke' || args.length > 2)) throw new Error('Использование: node scraper/scraper.js [--smoke [section]]');
  const smoke = args[0] === '--smoke';
  const sections = smoke ? SECTIONS.filter(s => s.id === (args[1] || 'furniture')) : SECTIONS;
  if (!sections.length) throw new Error('Неизвестный раздел');
  const readPage = createReader();
  const results = [];
  for (const section of sections) {
    const file = path.join(OUTPUT, section.id + '.json');
    const existing = smoke ? null : loadExisting(file);
    try {
      results.push(await processSection(readPage, section, existing, { smoke }));
    } catch (err) {
      if (smoke || err.stop) throw err;
      console.warn(`${section.id}: ${err.message}; раздел не обновлён`);
    }
  }
  if (smoke) {
    const model = Object.values(results[0].models).find(m => m.favorites != null);
    console.log(`Проверка: ${model.slug}, ❤️ ${model.favorites}; файлы не изменены`);
    return;
  }
  if (!results.length) throw new Error('Нет успешных разделов; данные не изменены');
  const metaFile = path.join(OUTPUT, 'meta.json');
  const previous = loadExisting(metaFile) || {};
  const meta = {
    ...previous, finishedAt: new Date().toISOString(),
    sections_list: SECTIONS.map(({ id, name, icon }) => ({ id, name, icon })),
    sections: { ...previous.sections },
    refreshedSections: results.map(d => d.id),
  };
  for (const d of results) {
    const top = d.models[d.topByFavorites[0]];
    meta.sections[d.id] = {
      name: d.name, icon: d.icon, totalModels: d.totalModels,
      totalFavorites: Object.values(d.models).reduce((sum, m) => sum + (m.favorites ?? 0), 0),
      updatedAt: d.updatedAt, sampledToday: d.sampledToday, topModel: top?.name, topFavorites: top?.favorites,
    };
  }
  fs.mkdirSync(OUTPUT, { recursive: true });
  for (const d of results) writeJson(path.join(OUTPUT, d.id + '.json'), d);
  writeJson(metaFile, meta);
}

if (require.main === module) main().catch(err => { console.error(err.message); process.exitCode = 1; });
module.exports = { mergeCatalog, scanOrder, recordCount, processSection };

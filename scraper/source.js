'use strict';

const ORIGIN = 'https://3ddd.ru';
function embeddedData(html, endpoint) {
  const match = html.match(/<script\b[^>]*\bid=["']ng-state["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) throw new Error('В HTML нет публичного блока ng-state');
  const records = Object.values(JSON.parse(match[1]));
  const record = records.find(r => typeof r?.u === 'string' && new URL(r.u, ORIGIN).pathname === endpoint);
  if (!record) throw new Error('В странице нет данных ' + endpoint);
  if (record.s !== 200 || record.b?.status !== 200) throw new Error(endpoint + ': статус ' + (record.s !== 200 ? record.s : record.b?.status));
  return record.b.data;
}

function readCatalog(html, page = 1) {
  const data = embeddedData(html, '/api/models');
  if (!Array.isArray(data?.models) || Number(data.page) !== page) throw new Error('Неожиданный формат или номер страницы каталога');
  return data.models;
}

function readCount(html) {
  const n = embeddedData(html, '/api/bookmark/model/count')?.count;
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('Некорректный счётчик избранного');
  return n;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function createReader(fetchPage = fetch, gap = 2200) {
  let next = 0;
  return async pathname => {
    await wait(Math.max(0, next - Date.now()));
    const url = new URL(pathname, ORIGIN);
    if (url.origin !== ORIGIN) throw new Error('Неверный адрес источника');
    try {
      const response = await fetchPage(url, { signal: AbortSignal.timeout(25000), headers: { Accept: 'text/html' } });
      console.log(`${url.pathname}${url.search}: HTTP ${response.status}`);
      if (!response.ok) {
        const err = new Error(`${url.pathname}: HTTP ${response.status}`);
        err.stop = [401, 403, 429, 503].includes(response.status);
        throw err;
      }
      if (new URL(response.url || url).origin !== ORIGIN) throw new Error('Неожиданное перенаправление');
      return await response.text();
    } finally { next = Date.now() + gap; }
  };
}

module.exports = { createReader, readCatalog, readCount };

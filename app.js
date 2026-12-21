// 保存済みJSON（data/commute.json / data/weather.json）だけを表示する。
// 天気・運行情報のAPIをブラウザから直接取得することはしない。
'use strict';

const SCHEDULE_JST = [6, 7, 18]; // 定時処理の時刻（日本時間）
const STALE_MS = 13 * 60 * 60 * 1000; // 最大の更新間隔（18時→翌6時）を超えたら古いとみなす

function nextRunLabel(now = new Date()) {
  const jst = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Tokyo' }));
  for (const h of SCHEDULE_JST) {
    if (jst.getHours() < h) return `次回更新 ${h}:00`;
  }
  return `次回更新 明日${SCHEDULE_JST[0]}:00`;
}

function ageLabel(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  const stale = ms > STALE_MS;
  return { stale, text: stale ? 'データが古い可能性があります' : '' };
}

async function loadJson(path) {
  const res = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

async function renderCommute() {
  const meta = document.getElementById('commute-meta');
  const headline = document.getElementById('commute-headline');
  const rows = document.getElementById('commute-rows');
  const note = document.getElementById('commute-note');
  try {
    const d = await loadJson('data/commute.json');
    meta.textContent = `${d.checkedAtJst} 時点 / ${nextRunLabel()}`;
    headline.replaceChildren(
      el('span', `dot ${d.overall.status}`),
      document.createTextNode(d.overall.label),
    );
    rows.replaceChildren(
      ...d.routes.map((r) => {
        const li = el('li');
        const left = el('span', 'name', `${r.name}（${r.section}）`);
        left.append(el('span', 'detail', r.detail));
        li.append(left, el('span', `badge ${r.status}`, r.label));
        return li;
      }),
    );
    const age = ageLabel(d.checkedAt);
    note.textContent = age.text;
    note.className = age.stale ? 'note stale' : 'note';
  } catch {
    meta.textContent = nextRunLabel();
    headline.replaceChildren(el('span', 'dot unknown'), document.createTextNode('確認できず'));
    rows.replaceChildren();
    note.textContent = 'データを読み込めませんでした。公式ページで確認してください。';
    note.className = 'note stale';
  }
}

async function renderWeather() {
  const meta = document.getElementById('weather-meta');
  const headline = document.getElementById('weather-headline');
  const rows = document.getElementById('weather-rows');
  const note = document.getElementById('weather-note');
  try {
    const d = await loadJson('data/weather.json');
    if (!d.umbrella || !d.clothing) throw new Error('no weather data yet');
    meta.textContent = `${d.processedAtJst} 処理 / ${nextRunLabel()}`;
    headline.replaceChildren(
      el('span', `dot ${d.umbrella.level}`),
      document.createTextNode(d.umbrella.label),
    );
    const items = [
      ['降水確率', `朝 最大${d.umbrella.morningMaxProb}%・帰り 最大${d.umbrella.eveningMaxProb}%（合計${d.umbrella.totalPrecipMm}mm）`],
      ['服装指数', `${d.clothing.index} / 100`],
      ['服装の提案', d.clothing.outfit],
      ['上着', d.clothing.coatNeeded ? 'いる' : 'いらない'],
      ['最高／最低', `${d.high}℃ / ${d.low}℃`],
      ['明日の予告', `${d.tomorrow.high}℃/${d.tomorrow.low}℃・${d.tomorrow.umbrellaLabel}（朝 最大${d.tomorrow.morningMaxProb}%）`],
    ];
    rows.replaceChildren(
      ...items.map(([name, value]) => {
        const li = el('li');
        li.append(el('span', 'name', name), el('span', null, value));
        return li;
      }),
    );
    const age = ageLabel(d.processedAt);
    note.textContent = age.stale ? age.text : d.umbrella.reason;
    note.className = age.stale ? 'note stale' : 'note';
  } catch {
    meta.textContent = nextRunLabel();
    headline.replaceChildren(el('span', 'dot unknown'), document.createTextNode('確認できず'));
    rows.replaceChildren();
    note.textContent = 'データを読み込めませんでした。';
    note.className = 'note stale';
  }
}

renderCommute();
renderWeather();

// 茨木市（大阪）の天気を Open-Meteo から取得し、固定ルールで傘判定・服装指数を計算して
// data/weather.json に保存する。判定はすべて時間別データの同じ時間窓から計算し、
// 日別集計で狭い時間窓の判定を決めることはしない。Node標準ライブラリのみ。
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LAT = 34.816;
const LON = 135.568;
const PLACE = '茨木市';

const API_URL =
  'https://api.open-meteo.com/v1/forecast' +
  `?latitude=${LAT}&longitude=${LON}` +
  '&hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code,wind_speed_10m' +
  '&timezone=Asia%2FTokyo&forecast_days=3';

const round1 = (n) => Math.round(n * 10) / 10;
const maxProb = (rs) => (rs.length ? Math.max(...rs.map((r) => r.prob)) : 0);
const totalPrecip = (rs) => rs.reduce((s, r) => s + r.precip, 0);
export const windowRows = (rows, date, from, to) =>
  rows.filter((r) => r.date === date && r.hour >= from && r.hour <= to);

// 傘判定: 朝（6-9時）と帰り（17-20時）の時間窓だけで決める
export function umbrellaJudgement(morning, evening) {
  const both = [...morning, ...evening];
  const prob = Math.max(maxProb(morning), maxProb(evening));
  const total = totalPrecip(both);
  const hourlyMax = both.length ? Math.max(...both.map((r) => r.precip)) : 0;
  let level, label;
  if (prob >= 70 || total >= 5 || hourlyMax >= 2) {
    level = 'long';
    label = '傘、持っていって';
  } else if (prob >= 30 || total >= 0.5) {
    level = 'folding';
    label = '折りたたみ傘があると安心';
  } else {
    level = 'none';
    label = '傘はいりません';
  }
  return {
    level,
    label,
    morningMaxProb: maxProb(morning),
    eveningMaxProb: maxProb(evening),
    totalPrecipMm: round1(total),
    reason: `朝の降水確率 最大${maxProb(morning)}%・帰り 最大${maxProb(evening)}%、朝と帰りの降水量 合計${round1(total)}mm`,
  };
}

// 服装指数 0-100（0=真冬の厚着、100=真夏の薄着）。日中（9-18時）の体感温度平均から算出。
export function clothing(daytime, morning) {
  const avgApparent = daytime.reduce((s, r) => s + r.apparent, 0) / daytime.length;
  const index = Math.max(0, Math.min(100, Math.round((avgApparent + 10) * 1.8)));
  const bands = [
    [0, 'ダウンコート・マフラー・手袋'],
    [5, '厚手コート＋セーター'],
    [10, 'コート＋セーター'],
    [15, '薄手コート／ジャケット＋長袖'],
    [20, '長袖＋薄手の羽織り'],
    [25, '半袖＋薄手の羽織り'],
    [30, '半袖'],
    [Infinity, '半袖・通気性のいい服'],
  ];
  const outfit = bands.find(([limit]) => avgApparent < limit)[1];
  const morningMinApparent = Math.min(...morning.map((r) => r.apparent));
  return {
    index,
    outfit,
    avgApparent: round1(avgApparent),
    coatNeeded: morningMinApparent < 18,
    reason: `日中の体感温度 平均${round1(avgApparent)}℃、朝の体感 最低${round1(morningMinApparent)}℃`,
  };
}

async function fetchForecast() {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(API_URL, { signal: AbortSignal.timeout(20000) });
      if (res.ok) return await res.json();
      lastError = new Error(`Open-Meteo HTTP ${res.status}`);
      if (res.status !== 429 && res.status < 500) break;
    } catch (e) {
      lastError = e;
    }
    await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
  }
  throw lastError;
}

async function main() {
  const data = await fetchForecast();
  const h = data.hourly;
  if (!h || !Array.isArray(h.time)) throw new Error('unexpected Open-Meteo shape');

  // time は Asia/Tokyo のローカル時刻文字列 "YYYY-MM-DDTHH:00"
  const rows = h.time.map((t, i) => ({
    date: t.slice(0, 10),
    hour: Number(t.slice(11, 13)),
    temp: h.temperature_2m[i],
    apparent: h.apparent_temperature[i],
    prob: h.precipitation_probability[i] ?? 0,
    precip: h.precipitation[i] ?? 0,
    code: h.weather_code[i],
    wind: h.wind_speed_10m[i],
  }));

  const now = new Date();
  const jstDate = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' });
  const todayJst = jstDate(now);
  const tomorrowJst = jstDate(new Date(now.getTime() + 24 * 3600 * 1000));

  const morning = windowRows(rows, todayJst, 6, 9);
  const evening = windowRows(rows, todayJst, 17, 20);
  const daytime = windowRows(rows, todayJst, 9, 18);
  const todayAll = windowRows(rows, todayJst, 0, 23);
  const tomorrowMorning = windowRows(rows, tomorrowJst, 6, 9);
  const tomorrowEvening = windowRows(rows, tomorrowJst, 17, 20);
  const tomorrowAll = windowRows(rows, tomorrowJst, 0, 23);
  if (!morning.length || !daytime.length || !tomorrowAll.length) {
    throw new Error('hourly rows missing for required windows');
  }

  const umbrella = umbrellaJudgement(morning, evening);
  const tomorrowUmbrella = umbrellaJudgement(tomorrowMorning, tomorrowEvening);

  const out = {
    processedAt: now.toISOString(),
    processedAtJst: now.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour12: false }),
    place: PLACE,
    date: todayJst,
    umbrella,
    clothing: clothing(daytime, morning),
    high: round1(Math.max(...todayAll.map((r) => r.temp))),
    low: round1(Math.min(...todayAll.map((r) => r.temp))),
    tomorrow: {
      date: tomorrowJst,
      high: round1(Math.max(...tomorrowAll.map((r) => r.temp))),
      low: round1(Math.min(...tomorrowAll.map((r) => r.temp))),
      umbrellaLabel: tomorrowUmbrella.label,
      morningMaxProb: tomorrowUmbrella.morningMaxProb,
      eveningMaxProb: tomorrowUmbrella.eveningMaxProb,
      totalPrecipMm: tomorrowUmbrella.totalPrecipMm,
    },
    source: 'https://open-meteo.com/',
  };

  await mkdir(join(ROOT, 'data'), { recursive: true });
  await writeFile(join(ROOT, 'data', 'weather.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(
    'weather:',
    umbrella.label,
    `朝${umbrella.morningMaxProb}% 帰り${umbrella.eveningMaxProb}% ${umbrella.totalPrecipMm}mm`,
    `服装指数${out.clothing.index} ${out.high}°/${out.low}°`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

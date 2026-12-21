// 通勤3ルートの運行状況を公式情報から取得し、固定ルールで判定して data/commute.json に保存する。
// Node標準ライブラリのみ。取得・解析できない路線は「確認できず」とし、平常とは推測しない。
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UA = { 'user-agent': 'Mozilla/5.0 (compatible; independent-morning-apps/1.0)' };

const SOURCES = {
  jr: 'https://trafficinfo.westjr.co.jp/kinki.html',
  jrApi: 'https://www.train-guide.westjr.co.jp/api/v3/area_kinki_trafficinfo.json',
  metro: 'https://subway.osakametro.co.jp/guide/subway_information.php',
  hankyu: 'https://www.hankyu.co.jp/railinfo/index.html',
  hankyuFragment: 'https://www.hankyu.co.jp/railinfo/include/page_railinfo.html',
};

async function fetchText(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// JR西日本: trafficinfo JSON。平常時は lines が空。異常時は路線キーごとにお知らせが入る。
async function checkJR() {
  const text = await fetchText(SOURCES.jrApi);
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || !('lines' in data)) {
    throw new Error('unexpected JSON shape');
  }
  const lines = data.lines || {};
  const entry =
    lines.kyoto ||
    Object.values(lines).find(
      (v) => v && typeof v === 'object' && JSON.stringify(v).includes('京都線'),
    );
  if (!entry) {
    return { status: 'normal', label: '平常運転', detail: '遅れのお知らせなし' };
  }
  // フィールド名に依存せず、文字列値を集めてキーワードで判定する
  const strings = [];
  (function collect(v) {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') Object.values(v).forEach(collect);
  })(entry);
  const joined = strings.filter((s) => s.length > 1).join(' ');
  const suspended = /運転見合わせ|運転取り止め|運休/.test(joined);
  return {
    status: suspended ? 'suspended' : 'delayed',
    label: suspended ? '運転見合わせ・取り止め' : '遅れあり',
    detail: joined.slice(0, 200) || '公式ページで詳細を確認してください',
  };
}

// Osaka Metro: 路線別アイコンの alt（例: アイコン通常運転）が路線名画像の直前に並ぶ。
async function checkMetro() {
  const html = await fetchText(SOURCES.metro);
  const result = {};
  for (const lineName of ['御堂筋線', '四つ橋線']) {
    // 路線名 alt の直前にあるステータスアイコンを探す
    const re = new RegExp(
      'icon_operation_[a-z_]+\\.svg" alt="アイコン([^"]*)"[\\s\\S]{0,400}?alt="' + lineName + '"',
    );
    const m = html.match(re);
    if (!m) throw new Error(`status icon for ${lineName} not found`);
    result[lineName] = m[1];
  }
  const bad = Object.entries(result).filter(([, s]) => s !== '通常運転');
  if (bad.length === 0) {
    return {
      status: 'normal',
      label: '通常運転',
      detail: '御堂筋線・四つ橋線とも通常運転',
    };
  }
  const suspended = bad.some(([, s]) => s.includes('見合わせ'));
  return {
    status: suspended ? 'suspended' : 'delayed',
    label: bad.map(([l, s]) => `${l}: ${s}`).join(' / '),
    detail: '公式ページで詳細を確認してください',
  };
}

// 阪急: 運行情報フラグメント。京都線の見出し直後の状態テキストを読む。
// 阪急は20分以上の遅れのみ掲載するため、平常表示でもその旨を明記する。
async function checkHankyu() {
  const html = await fetchText(SOURCES.hankyuFragment);
  const m = html.match(/<span>京都線<\/span>[\s\S]{0,300}?<p[^>]*>([\s\S]*?)<\/p>/);
  if (!m) throw new Error('Kyoto line status not found');
  const label = stripTags(m[1]);
  if (label === '平常運転') {
    return { status: 'normal', label: '平常運転', detail: '20分以上の遅れ情報なし' };
  }
  const notice = stripTags(html).match(/現在、[^。]*。?/);
  return {
    status: label.includes('見合わせ') ? 'suspended' : 'delayed',
    label,
    detail: notice ? notice[0].slice(0, 200) : '公式ページで詳細を確認してください',
  };
}

const ROUTES = [
  {
    id: 'jr-kyoto',
    name: 'JR京都線',
    section: '総持寺 → 大阪',
    source: SOURCES.jr,
    check: checkJR,
  },
  {
    id: 'osaka-metro',
    name: '大阪メトロ',
    section: '西梅田／梅田 → 本町',
    source: SOURCES.metro,
    check: checkMetro,
  },
  {
    id: 'hankyu-kyoto',
    name: '阪急京都線',
    section: '茨木市 → 大阪梅田',
    source: SOURCES.hankyu,
    check: checkHankyu,
  },
];

const now = new Date();
const routes = [];
for (const route of ROUTES) {
  try {
    const r = await route.check();
    routes.push({ id: route.id, name: route.name, section: route.section, source: route.source, ...r });
  } catch (e) {
    routes.push({
      id: route.id,
      name: route.name,
      section: route.section,
      source: route.source,
      status: 'unknown',
      label: '確認できず',
      detail: `公式情報を取得できませんでした（${e.message}）`,
    });
  }
}

const overall = routes.some((r) => r.status === 'suspended')
  ? { status: 'suspended', label: '運転見合わせあり' }
  : routes.some((r) => r.status === 'delayed')
    ? { status: 'delayed', label: '遅れあり' }
    : routes.some((r) => r.status === 'unknown')
      ? { status: 'unknown', label: '一部確認できず' }
      : { status: 'normal', label: '平常通り' };

const out = {
  checkedAt: now.toISOString(),
  checkedAtJst: now.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour12: false }),
  overall,
  routes,
};

await mkdir(join(ROOT, 'data'), { recursive: true });
await writeFile(join(ROOT, 'data', 'commute.json'), JSON.stringify(out, null, 2) + '\n');
console.log('commute:', overall.label, routes.map((r) => `${r.name}=${r.label}`).join(', '));

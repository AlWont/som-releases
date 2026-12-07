// Som — главный процесс: окно, свой протокол som://app и ядро som-core рядом.
// Окно не держит ключей: всё шифрование, сеть и хранение — в ядре (Rust).
'use strict';

const { app, BrowserWindow, ipcMain, protocol, clipboard, Menu, nativeImage, shell, dialog, powerMonitor, desktopCapturer, screen, Tray, Notification, globalShortcut } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const { spawn, execFile } = require('node:child_process');

const VERSION = require('./package.json').version;
const updater = require('./updater.cjs');
const radio = require('./radio.cjs');
const library = require('./library.cjs');
const gamesMod = require('./games.cjs');
const applock = require('./applock.cjs');
const guard = require('./guard.cjs');
const gamelibMod = require('./gamelib.cjs');
let gamelib = null;
const SCHEME = 'som';
const ORIGIN = `${SCHEME}://app`;
const RENDERER_DIR = path.join(__dirname, 'renderer');

// ---------- Профиль: для проверки вдвоём на одном ПК запускается второй с --profile=b ----------
const profileArg = process.argv.find((a) => a.startsWith('--profile='));
const PROFILE = profileArg && /^[a-z0-9]{1,16}$/.test(profileArg.slice(10)) ? profileArg.slice(10) : 'main';
if (PROFILE !== 'main') app.setPath('userData', `${app.getPath('userData')}-${PROFILE}`);
const PORT_OF = { main: 47810, b: 47811, c: 47812, d: 47813 };
const PORT = PORT_OF[PROFILE] ?? 47811;

// У каждого профиля — своя копия программы; вторая копия того же профиля просто показывает окно.
if (!app.requestSingleInstanceLock()) { app.quit(); }

protocol.registerSchemesAsPrivileged([{
  scheme: SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}, {
  // Радио: живой поток станции идёт через главный процесс (см. radio.cjs).
  scheme: radio.SCHEME,
  // corsEnabled — чтобы окно могло читать звук для визуализатора (<audio crossorigin>).
  privileges: { standard: true, secure: true, stream: true, corsEnabled: true },
}, {
  // Свои стикеры и звуки (library.cjs).
  scheme: library.SCHEME,
  privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true },
}]);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm',
};
const CSP = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self' blob:", "style-src 'self'", "img-src 'self' data: blob: somlib:",
  "media-src 'self' blob: mediastream: somradio: somlib:", "connect-src 'self' blob: somlib:", "font-src 'self'", "object-src 'none'",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');

function isOurUrl(url) {
  try { const u = new URL(url); return u.protocol === `${SCHEME}:` && u.host === 'app'; } catch { return false; }
}

async function serveFile(request) {
  const url = new URL(request.url);
  if (url.host !== 'app') return new Response('Not found', { status: 404 });
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.normalize(path.join(RENDERER_DIR, rel));
  if (!full.startsWith(RENDERER_DIR + path.sep)) return new Response('Forbidden', { status: 403 });
  try {
    const body = await fs.readFile(full);
    const headers = { 'content-type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' };
    if (full.endsWith('.html')) headers['content-security-policy'] = CSP;
    return new Response(body, { status: 200, headers });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

// ---------- Адрес узла: Radmin (26.x.x.x), иначе домашняя сеть ----------
let testAddr = null; // только для автотестов: подменить найденный адрес
function pickAddress() {
  if (testAddr) return testAddr;
  const all = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      all.push({ name, address: a.address, radmin: a.address.startsWith('26.') || /radmin/i.test(name) });
    }
  }
  const radmin = all.find((a) => a.radmin);
  const lan = all.find((a) => /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))\./.test(a.address)) || all[0];
  const pick = radmin || lan || null;
  return { address: pick?.address || null, radmin: Boolean(radmin), all };
}

/** Куда слать поиск по коду: широковещательный адрес каждой сети (Radmin — 26.255.255.255), общий и этот же ПК (другие профили). */
function findTargets() {
  const out = new Set(['255.255.255.255', '127.0.0.1']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || !a.netmask) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      if (ip.length !== 4 || mask.length !== 4 || ip.some(Number.isNaN) || mask.some(Number.isNaN)) continue;
      out.add(ip.map((x, i) => (x & mask[i]) | (~mask[i] & 255)).join('.'));
    }
  }
  return [...out].slice(0, 16);
}

// ---------- Ядро ----------
const core = {
  proc: null,
  ready: null,
  pending: new Map(),
  nextId: 1,
  err: '', // последние строки, которые ядро написало в stderr (паника Rust — там)
  exits: [], // когда ядро падало в этом запуске: { at, code, err }
  addr: null,
};

function corePath() {
  return path.join(__dirname, 'core', 'bin', process.platform === 'win32' ? 'som-core.exe' : 'som-core');
}

function sendToWindows(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && w !== overlay.win) w.webContents.send(channel, payload);
}

// ---------- Превью ссылок ----------
const linkCache = new Map();
function privateHost(host) {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (!app.isPackaged && process.env.SOM_LINK_TEST_HOST === h) return false; // только для проверок
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.lan') || !h.includes('.') && !h.includes(':')) return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || a === 0 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || a === 26 || (a === 100 && b >= 64 && b <= 127);
  }
  return h.includes(':'); // IPv6-адреса напрямую не открываем
}
async function readLimited(res, max) {
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    n += value.length;
    if (n >= max) { reader.cancel().catch(() => {}); break; }
  }
  return Buffer.concat(chunks).subarray(0, max);
}
function decodeEntities(t) {
  return t.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|laquo|raquo|mdash|ndash|hellip);/gi, (_, e) => {
    const k = e.toLowerCase();
    if (k.startsWith('#x')) return String.fromCodePoint(parseInt(k.slice(2), 16) || 32);
    if (k.startsWith('#')) return String.fromCodePoint(Number(k.slice(1)) || 32);
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', mdash: '—', ndash: '–', hellip: '…' }[k] || '';
  }).replace(/\s+/g, ' ').trim();
}
async function fetchLimited(url, max, accept) {
  const { net } = require('electron');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await net.fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { accept, 'accept-language': 'ru,en;q=0.8', 'user-agent': SB_UA } });
    if (!res.ok) return null;
    const finalUrl = res.url || url;
    if (privateHost(new URL(finalUrl).hostname)) return null;
    return { buf: await readLimited(res, max), type: res.headers.get('content-type') || '', url: finalUrl };
  } catch { return null; } finally { clearTimeout(timer); }
}
/** Картинка для превью: маленький JPEG (до 24 КБ — столько пропустит ядро), base64. */
async function previewImage(abs, maxW = 480) {
  if (!/^https?:/.test(abs) || privateHost(new URL(abs).hostname)) return null;
  const pic = await fetchLimited(abs, 3 * 1024 * 1024, 'image/*');
  if (!pic || !/^image\/(jpeg|png|webp|gif|bmp)/i.test(pic.type)) return null;
  let im = nativeImage.createFromBuffer(pic.buf);
  if (im.isEmpty()) return null;
  if (im.getSize().width > maxW) im = im.resize({ width: maxW, quality: 'good' });
  for (const q of [78, 66, 55, 45]) { const j = im.toJPEG(q); if (j.length <= 24000) return j.toString('base64'); }
  const j = im.resize({ width: Math.round(maxW / 2), quality: 'good' }).toJPEG(60);
  return j.length <= 24000 ? j.toString('base64') : null;
}

// Игра в Steam — карточка как в самом Steam: обложка, цена и скидка, отзывы, дата выхода, жанры.
// Данные берёт компьютер отправителя у открытого API магазина; другу приходит готовая карточка.
const STEAM_APP_RE = /^https?:\/\/(?:store\.steampowered\.com\/(?:agecheck\/)?app\/|steamcommunity\.com\/app\/|s\.team\/a\/)(\d{1,9})(?=[/?#]|$)/i;
const STEAM_KIND = { dlc: 'Дополнение', demo: 'Демо', music: 'Саундтрек', video: 'Видео', mod: 'Мод' };
const stripHtml = (t) => decodeEntities(String(t || '').replace(/<[^>]*>/g, ' '));
async function steamPreview(url, appid) {
  const STORE = (!app.isPackaged && process.env.SOM_STEAM_API) || 'https://store.steampowered.com'; // подмена — только для проверок
  const res = await fetchLimited(`${STORE}/api/appdetails?appids=${appid}&l=russian`, 2 * 1024 * 1024, 'application/json');
  let d = null;
  try { d = JSON.parse(res.buf.toString('utf8'))?.[appid]; } catch { return null; }
  if (!d?.success || !d.data?.name) return null;
  const g = d.data;
  // Отзывы: новый IUserReviewsService (старый /appreviews Steam объявил устаревшим); не ответил — пробуем старый.
  const API = (!app.isPackaged && process.env.SOM_STEAM_API) || 'https://api.steampowered.com';
  const q = encodeURIComponent(JSON.stringify({ appid, languages: ['all'], purchase_type: 1, filter: 1, num_per_page: 1, display_language: 'russian' }));
  let rev = null;
  const r = await fetchLimited(`${API}/IUserReviewsService/GetAppReviews/v1/?input_json=${q}`, 256 * 1024, 'application/json');
  try { const j = JSON.parse(r.buf.toString('utf8')); rev = j?.response?.query_summary || j?.query_summary || null; } catch { rev = null; }
  if (!Number(rev?.total_reviews)) {
    const o = await fetchLimited(`${STORE}/appreviews/${appid}?json=1&language=all&purchase_type=all&num_per_page=1`, 256 * 1024, 'application/json');
    try { rev = JSON.parse(o.buf.toString('utf8'))?.query_summary || rev; } catch { /* без отзывов */ }
  }
  let img = null;
  try { img = g.header_image ? await previewImage(String(g.header_image), 460) : null; } catch { img = null; }
  const po = g.price_overview || null;
  const total = Number(rev?.total_reviews) || 0;
  const steam = {
    app: appid,
    kind: STEAM_KIND[g.type] || '',
    free: Boolean(g.is_free),
    price: po ? String(po.final_formatted || '').trim() : '',
    old: po && po.discount_percent > 0 ? String(po.initial_formatted || '').trim() : '',
    discount: po ? Number(po.discount_percent) || 0 : 0,
    release: String(g.release_date?.date || '').trim(),
    soon: Boolean(g.release_date?.coming_soon),
    genres: (g.genres || []).map((x) => String(x.description || '').trim()).filter(Boolean).slice(0, 4),
    dev: (g.developers || []).slice(0, 2).join(', '),
    score: total ? Number(rev.review_score) || 0 : 0,
    pct: total ? Math.round((Number(rev.total_positive) || 0) / total * 100) : 0,
    reviews: total,
    parent: g.type === 'dlc' ? String(g.fullgame?.name || '') : '',
  };
  return { url, title: String(g.name).slice(0, 200), desc: stripHtml(g.short_description).slice(0, 300), site: 'Steam', img, steam };
}
let steamHere = null;
/** Steam установлен на этом ПК? (тогда кнопки открывают сам Steam, а не браузер) */
function steamInstalled() {
  if (steamHere) return steamHere;
  steamHere = new Promise((resolve) => {
    if (!app.isPackaged && process.env.SOM_TEST_STEAM) { resolve(process.env.SOM_TEST_STEAM === '1'); return; }
    if (process.platform !== 'win32') { resolve(false); return; }
    require('node:child_process').execFile('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamExe'], { windowsHide: true, timeout: 4000 }, (err, out) => resolve(!err && /SteamExe/i.test(String(out))));
  });
  return steamHere;
}

async function linkPreview(url) {
  if (typeof url !== 'string' || url.length > 2000) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || privateHost(u.hostname)) return null;
  const hit = linkCache.get(url);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.v;
  let v = null;
  const sm = STEAM_APP_RE.exec(url);
  if (sm) {
    v = await steamPreview(url, Number(sm[1])).catch(() => null);
    if (v) { linkCache.set(url, { at: Date.now(), v }); return v; }
  }
  const page = await fetchLimited(url, 600 * 1024, 'text/html,application/xhtml+xml');
  if (page && /html/i.test(page.type)) {
    const cs = (/charset=([\w-]+)/i.exec(page.type) || /<meta[^>]+charset=["']?([\w-]+)/i.exec(page.buf.subarray(0, 4096).toString('latin1')) || [])[1] || 'utf-8';
    let html;
    try { html = new TextDecoder(cs.toLowerCase()).decode(page.buf); } catch { html = page.buf.toString('utf8'); }
    const head = html.slice(0, 300000);
    const meta = (names) => {
      for (const n of names) {
        const re = new RegExp(`<meta[^>]+(?:property|name)=["']${n}["'][^>]*>`, 'i');
        const tag = re.exec(head)?.[0];
        const c = tag && /content=(["'])([\s\S]*?)\1/i.exec(tag)?.[2];
        if (c) return decodeEntities(c);
      }
      return '';
    };
    const title = meta(['og:title', 'twitter:title']) || decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] || '');
    const desc = meta(['og:description', 'twitter:description', 'description']);
    const site = meta(['og:site_name']) || new URL(page.url).hostname.replace(/^www\./, '');
    let img = null;
    const imgUrl = meta(['og:image', 'og:image:url', 'twitter:image']);
    if (imgUrl) {
      try { img = await previewImage(new URL(imgUrl, page.url).toString()); } catch { /* без картинки */ }
    }
    if (title || desc || img) v = { url, title: title.slice(0, 200), desc: desc.slice(0, 300), site: site.slice(0, 80), img };
  }
  linkCache.set(url, { at: Date.now(), v });
  if (linkCache.size > 200) linkCache.delete(linkCache.keys().next().value);
  return v;
}

// ---------- Оверлей поверх игры ----------
// Отдельное прозрачное окно поверх всех, клики проходят сквозь него, программы записи (и наша демка) его не видят.
// Внутрь игры ничего не внедряем — античитам не на что ругаться; в эксклюзивном полноэкранном режиме его не видно.
const overlay = { win: null, state: null, toastUntil: 0, testUntil: 0, timer: 0 };

// ---------- Общий браузер ----------
// Отдельный раздел без «persist:» — память, не диск: вкладки, куки и вход никуда не сохраняются
// и стираются при закрытии. Подпись браузера — обычный Chrome, без Som и Electron.
const SB_PARTITION = 'som-shared-anon';
const SB_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${(process.versions.chrome || '120').split('.')[0]}.0.0.0 Safari/537.36`;
// Подпись по умолчанию для всех запросов Som наружу: обычный Chrome. Иначе Electron добавляет «Som/<версия> Electron/…»
// и любой сайт (обложки игр, Steam, превью) узнаёт, что пришёл Som.
app.userAgentFallback = SB_UA;
const SB_PRELOAD = path.join(__dirname, 'sb-guest.cjs');
let sbSession = null;
function sbSetup() {
  if (sbSession) return sbSession;
  const ses = require('electron').session.fromPartition(SB_PARTITION);
  ses.setUserAgent(SB_UA);
  // Сайтам в общем браузере — ничего: ни камеры, ни микрофона, ни геолокации, ни уведомлений.
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDisplayMediaRequestHandler((_r, cb) => { try { cb(null); } catch { /* уже */ } });
  sbSession = ses;
  return ses;
}
async function sbClear() {
  if (!sbSession) return;
  try { await sbSession.clearStorageData(); await sbSession.clearCache(); await sbSession.clearAuthCache(); } catch { /* не страшно */ }
}

// ---------- Личный браузер ----------
// Только для вас: Som никому ничего о нём не шлёт. «Запоминать» — раздел на диске (вход на сайтах сохраняется, как
// в обычном браузере; стирается кнопкой и экстренным удалением вместе с папкой Som), иначе — только в памяти.
// Сайтам — ни камеры, ни микрофона, ни геолокации, ни уведомлений; адреса в Radmin и домашней сети через WebRTC не видны.
const OB_KEEP = 'persist:som-own';
const OB_TEMP = 'som-own-temp';
const obSessions = new Set();

// Блокировщик рекламы: отсекаем запросы к рекламным и следящим доменам (как uBlock/Brave). Список доменов —
// app/adblock-hosts.txt (едет с обновлением). Саму страницу вкладки (mainFrame) не трогаем никогда — закрываем
// только врезки, картинки-пиксели, скрипты счётчиков и прочее с рекламных доменов. Выбор «блокировать ли»
// хранит ядро (переезжает с профилем); окно сообщает его сюда через ob:setblock.
let obBlockOn = true;
let obBlocked = 0;
const AD_HOSTS = (() => {
  try {
    const txt = fsSync.readFileSync(path.join(__dirname, 'adblock-hosts.txt'), 'utf8');
    const set = new Set();
    for (const line of txt.split('\n')) { const d = line.trim().toLowerCase(); if (d && !d.startsWith('#')) set.add(d); }
    return set;
  } catch { return new Set(); }
})();
/** Рекламный ли домен: сам или любой его родитель в списке (a.ads.example → ads.example → example). */
function isAdHost(hostname) {
  if (AD_HOSTS.has(hostname)) return true;
  let h = hostname;
  let i = h.indexOf('.');
  while (i !== -1) {
    h = h.slice(i + 1);
    if (AD_HOSTS.has(h)) return true;
    i = h.indexOf('.');
  }
  return false;
}
function obBlockSetup(ses) {
  if (!AD_HOSTS.size) return;
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
    if (!obBlockOn || details.resourceType === 'mainFrame') { cb({}); return; }
    let hostname = '';
    try { hostname = new URL(details.url).hostname.toLowerCase(); } catch { cb({}); return; }
    if (hostname && isAdHost(hostname)) { obBlocked += 1; cb({ cancel: true }); return; }
    cb({});
  });
}

function obSetup(partition) {
  const ses = require('electron').session.fromPartition(partition);
  if (obSessions.has(ses)) return ses;
  ses.setUserAgent(SB_UA);
  const ok = (p) => p === 'fullscreen' || p === 'clipboard-sanitized-write';
  ses.setPermissionRequestHandler((_wc, p, cb) => cb(ok(p)));
  ses.setPermissionCheckHandler((_wc, p) => ok(p));
  ses.setDisplayMediaRequestHandler((_r, cb) => { try { cb(null); } catch { /* уже */ } });
  obBlockSetup(ses);
  obSessions.add(ses);
  return ses;
}
const isOb = (contents) => obSessions.has(contents.session);
async function obClear() {
  for (const p of [OB_KEEP, OB_TEMP]) {
    const ses = require('electron').session.fromPartition(p);
    try { await ses.clearStorageData(); await ses.clearCache(); await ses.clearAuthCache(); } catch { /* не страшно */ }
  }
  return true;
}
/** Правая кнопка на странице личного браузера. */
function obMenu(contents, p) {
  const host = contents.hostWebContents;
  const web = (u) => typeof u === 'string' && /^https?:\/\//i.test(u) && u.length < 4000;
  const T = [];
  if (web(p.linkURL)) {
    T.push({ label: 'Открыть в новой вкладке', click: () => host?.send('ob:open', p.linkURL) });
    T.push({ label: 'Копировать адрес ссылки', click: () => clipboard.writeText(p.linkURL) });
    T.push({ type: 'separator' });
  }
  if (p.hasImageContents && web(p.srcURL)) {
    T.push({ label: 'Сохранить картинку как…', click: () => contents.downloadURL(p.srcURL) });
    T.push({ label: 'Копировать картинку', click: () => contents.copyImageAt(p.x, p.y) });
    T.push({ type: 'separator' });
  }
  if (p.isEditable) {
    T.push({ label: 'Вырезать', role: 'cut', enabled: p.editFlags.canCut });
    T.push({ label: 'Копировать', role: 'copy', enabled: p.editFlags.canCopy });
    T.push({ label: 'Вставить', role: 'paste', enabled: p.editFlags.canPaste });
    T.push({ label: 'Выделить всё', role: 'selectAll' });
  } else if (p.selectionText) {
    T.push({ label: 'Копировать', role: 'copy' });
    const q = p.selectionText.trim().slice(0, 300);
    if (q) T.push({ label: `Найти «${q.length > 30 ? `${q.slice(0, 30)}…` : q}»`, click: () => host?.send('ob:open', `https://duckduckgo.com/?q=${encodeURIComponent(q)}`) });
  } else {
    T.push({ label: 'Назад', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() });
    T.push({ label: 'Вперёд', enabled: contents.navigationHistory.canGoForward(), click: () => contents.navigationHistory.goForward() });
    T.push({ label: 'Обновить', click: () => contents.reload() });
  }
  while (T.length && T[T.length - 1].type === 'separator') T.pop();
  if (T.length) Menu.buildFromTemplate(T).popup();
}
const OV_W = 320;
const OV_H = 460;
function overlayWanted() {
  const st = overlay.state;
  const cfg = st?.cfg;
  if (!cfg || !mainWindow || mainWindow.isDestroyed()) return false;
  if (Date.now() < overlay.testUntil) return true;
  if (cfg.mode === 'off') return false;
  const busy = Boolean(st.call) || Date.now() < overlay.toastUntil;
  if (!busy) return false;
  if (cfg.mode === 'always') return true;
  return Boolean(games?.state().current);
}
function overlayPlace() {
  const { screen } = require('electron');
  const cfg = overlay.state?.cfg || {};
  const area = screen.getPrimaryDisplay().workArea;
  const right = cfg.corner === 'tr' || cfg.corner === 'br';
  const bottom = cfg.corner === 'bl' || cfg.corner === 'br';
  const x = right ? area.x + area.width - OV_W - 8 : area.x + 8;
  const y = bottom ? area.y + area.height - OV_H - 8 : area.y + 8;
  overlay.win.setBounds({ x: Math.round(x), y: Math.round(y), width: OV_W, height: OV_H });
}
function overlayEnsure() {
  if (overlay.win && !overlay.win.isDestroyed()) return overlay.win;
  const w = new BrowserWindow({
    width: OV_W, height: OV_H, show: false, frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false, focusable: false, skipTaskbar: true, hasShadow: false, alwaysOnTop: true,
    title: 'Som — оверлей',
    webPreferences: {
      preload: path.join(__dirname, 'overlay-preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false, backgroundThrottling: false,
    },
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setIgnoreMouseEvents(true);
  w.setContentProtection(true);
  w.loadURL(`${ORIGIN}/overlay.html`);
  w.webContents.once('did-finish-load', () => { if (overlay.state) w.webContents.send('overlay:state', overlay.state); });
  overlay.win = w;
  return w;
}
function overlayUpdate() {
  clearTimeout(overlay.timer);
  const want = overlayWanted();
  if (!want) { if (overlay.win && !overlay.win.isDestroyed() && overlay.win.isVisible()) overlay.win.hide(); return; }
  const w = overlayEnsure();
  overlayPlace();
  if (!w.webContents.isLoading()) w.webContents.send('overlay:state', overlay.state);
  if (!w.isVisible()) w.showInactive();
  // Уведомление без звонка — спрячем окно, когда оно погаснет.
  if (!overlay.state?.call && (overlay.toastUntil || overlay.testUntil)) overlay.timer = setTimeout(overlayUpdate, Math.max(50, Math.max(overlay.toastUntil, overlay.testUntil) - Date.now() + 50));
}

function startCore() {
  if (core.ready) return core.ready;
  core.ready = new Promise((resolve) => {
    let announced = false;
    const proc = spawn(corePath(), [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    core.proc = proc;
    let buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.ready && !announced) { announced = true; resolve({ ok: true }); continue; }
        if (msg.event) {
          // Профиль перенесли с другого ПК — стикеры и звуки на диске уже другие.
          if (msg.event === 'backup' && msg.stage === 'import' && msg.ok) library.reset();
          sendToWindows('core:event', msg);
          continue;
        }
        const p = core.pending.get(msg.id);
        if (p) { core.pending.delete(msg.id); p(msg); }
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => { core.err = (core.err + chunk).slice(-4000); });
    proc.on('error', (err) => { if (!announced) resolve({ ok: false, error: err.message }); });
    proc.on('exit', (code) => {
      if (!quitting) core.exits = [...core.exits, { at: Date.now(), code, err: core.err.slice(-1500) }].slice(-3);
      core.err = '';
      core.proc = null;
      core.ready = null;
      G.opened = null; // профиль закрыт вместе с ядром — откроем снова ключом этой сессии
      for (const [, p] of core.pending) p({ ok: false, error: `ядро завершилось (${code})` });
      core.pending.clear();
      if (!announced) resolve({ ok: false, error: `ядро не запустилось (${code})` });
      sendToWindows('core:event', { event: 'core-exit', code });
    });
  });
  return core.ready;
}

async function callCore(cmd, args, timeoutMs = 30000) {
  const r = await startCore();
  if (!r.ok) return r;
  const id = core.nextId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { core.pending.delete(id); resolve({ ok: false, error: 'ядро не ответило' }); }, timeoutMs);
    core.pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    core.proc.stdin.write(`${JSON.stringify({ id, cmd, args: args || {} })}\n`);
  });
}

// Команды, которые окну можно вызывать. Папку профиля и адрес задаёт главный процесс.
const ALLOWED = new Set(['browser', 'browser_set', 'me', 'find_code', 'peek', 'schedule_add', 'schedule_list', 'schedule_update', 'schedule_cancel', 'schedule_now', 'set_frame', 'set_birthday', 'group_delete', 'backup_size', 'create_profile', 'set_name', 'friends', 'check_invite', 'add_friend', 'accept', 'decline', 'remove',
  'history', 'read', 'send', 'version', 'typing', 'file_download', 'file_data', 'thumb', 'call_signal', 'diag', 'bulk_rate', 'edit', 'delete', 'react', 'search', 'set_profile', 'set_presence', 'avatar', 'set_note', 'set_privacy', 'media', 'ptt', 'pin', 'saved', 'saved_add', 'saved_delete', 'groups', 'group_create', 'group_add', 'group_remove', 'group_rename', 'group_set_avatar', 'group_leave', 'gcall_signal', 'sb_signal']);

// ---------- Файлы ----------
const MIME_BY_EXT = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.opus': 'audio/opus',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.zip': 'application/zip', '.7z': 'application/x-7z-compressed', '.rar': 'application/vnd.rar',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.json': 'application/json',
};
// Картинки, которые умеет читать nativeImage, — для них делаем превью.
const THUMBABLE = new Set(['.png', '.jpg', '.jpeg', '.bmp']);
// Такие файлы от друга не открываем двойным щелчком — только «Сохранить как…».
const RISKY = new Set(['.exe', '.com', '.bat', '.cmd', '.msi', '.msp', '.scr', '.pif', '.lnk', '.url', '.ps1', '.psm1', '.vbs', '.vbe',
  '.js', '.jse', '.wsf', '.wsh', '.hta', '.jar', '.reg', '.cpl', '.dll', '.sys', '.appx', '.msix', '.application', '.gadget', '.inf', '.scf']);

function cleanName(name) {
  const base = path.basename(String(name || '')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
  return base.slice(0, 150) || 'файл';
}

function makeThumb(img) {
  if (img.isEmpty()) return null;
  const { width, height } = img.getSize();
  for (const box of [360, 280, 200]) {
    const scale = Math.min(1, box / Math.max(width, height));
    const small = scale < 1 ? img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' }) : img;
    for (const q of [72, 55]) {
      const jpg = small.toJPEG(q);
      if (jpg.length <= 24000) return { thumb: jpg.toString('base64'), w: width, h: height };
    }
  }
  return { thumb: null, w: width, h: height };
}

// Убирать ли из фото геолокацию, модель камеры и даты (настройка в окне, по умолчанию да).
let cleanMeta = true;
async function sendFilePath(id, file, nameOverride) {
  const ext = path.extname(nameOverride || file).toLowerCase();
  const args = { id, path: file, name: nameOverride || path.basename(file), mime: MIME_BY_EXT[ext] || 'application/octet-stream', clean: cleanMeta };
  if (THUMBABLE.has(ext)) {
    try {
      const t = makeThumb(nativeImage.createFromPath(file));
      if (t) Object.assign(args, t);
    } catch { /* без превью */ }
  }
  return callCore('send_file', args);
}

function tmpDir() {
  return path.join(app.getPath('userData'), 'core', 'tmp');
}

// ---------- Окно ----------
let mainWindow = null;
let games = null;
let backupPicked = ''; // архив переноса, выбранный в окне «Открыть»
let backupSaved = ''; // куда сохранили архив — показать в проводнике

// Перезапуск ради обновления: запоминаем окно (размер, свёрнуто ли), чтобы вернуть его таким же.
// auto — Som перезапустился сам, пока человека нет у экрана: без заставки и не перехватывая фокус.
const restartFile = () => path.join(app.getPath('userData'), 'restart.json');
const LAUNCH = { quiet: false };
// Запуск вместе с Windows: без заставки и сразу в трей.
const AUTOSTART = process.argv.includes('--autostart');
function saveRestart(auto) {
  const w = mainWindow;
  if (!w || w.isDestroyed()) return;
  const st = { at: Date.now(), auto, hidden: !w.isVisible(), min: w.isMinimized(), max: w.isMaximized(), focused: w.isFocused(), bounds: w.getNormalBounds() };
  try { fsSync.writeFileSync(restartFile(), JSON.stringify(st)); } catch { /* вернём окно по умолчанию */ }
}
function takeRestart() {
  try {
    const st = JSON.parse(fsSync.readFileSync(restartFile(), 'utf8'));
    fsSync.rmSync(restartFile(), { force: true });
    return Date.now() - st.at < 5 * 60_000 ? st : null;
  } catch { return null; }
}
/** Прежние размеры окна, если они ещё помещаются на каком-то экране. */
function fitBounds(b) {
  if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return null;
  const area = screen.getDisplayMatching(b).workArea;
  const w = Math.max(900, Math.min(b.width, area.width));
  const h = Math.max(600, Math.min(b.height, area.height));
  const visible = b.x < area.x + area.width - 80 && b.x + w > area.x + 80 && b.y >= area.y - 10 && b.y < area.y + area.height - 80;
  return visible ? { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(w), height: Math.round(h) } : null;
}

function createWindow() {
  const R = takeRestart();
  // SOM_NO_INTRO — только для автотестов: без заставки.
  LAUNCH.quiet = Boolean(R?.auto) || AUTOSTART || process.env.SOM_NO_INTRO === '1';
  const bounds = fitBounds(R?.bounds);
  mainWindow = new BrowserWindow({
    width: 1200, height: 800, minWidth: 900, minHeight: 600,
    ...(bounds || {}), // прежние размер и место окна после перезапуска
    title: PROFILE === 'main' ? 'Som' : `Som — профиль ${PROFILE}`,
    backgroundColor: '#15181b',
    // В Windows берём .ico: в нём для 16–32 px нарисован упрощённый сом, а не уменьшенная картинка.
    icon: nativeImage.createFromPath(path.join(RENDERER_DIR, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png')),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false,
      // Вне звонка окно в фоне засыпает, как обычная вкладка: не рисует и редко будит таймеры.
      // На время звонка окно само просит не усыплять его (app:busy) — иначе встанет звук и push-to-talk.
      backgroundThrottling: true,
      // FaceDetector для кнопки «По лицу» в редакторе фото (в Windows работает на встроенном распознавании).
      enableBlinkFeatures: 'ShapeDetection',
      // Общий браузер показывает страницы в <webview> с отдельной, закрытой сессией.
      webviewTag: true,
    },
  });
  mainWindow.once('ready-to-show', () => {
    // Было спрятано в трей (или Som запустился вместе с Windows) — так и остаётся в трее.
    if ((R?.hidden || (AUTOSTART && !R)) && tray) return;
    if (AUTOSTART && !R) { mainWindow.minimize(); return; }
    // Свёрнутое (или открытое без фокуса, пока вас не было) — открываем свёрнутым и не отнимаем фокус у других программ.
    if (R && (R.min || (R.auto && !R.focused))) {
      mainWindow.minimize();
      if (R.max) mainWindow.once('restore', () => mainWindow.maximize());
    } else if (R?.max) mainWindow.maximize();
    else mainWindow.show();
  });
  // Крестик: по настройке — спрятать в трей (Som работает дальше) или закрыть полностью.
  mainWindow.on('close', (e) => {
    if (quitting || WINPREFS.close !== 'tray' || !tray) return;
    e.preventDefault();
    mainWindow.hide();
    if (!WINPREFS.trayHinted) {
      WINPREFS.trayHinted = true;
      saveWinPrefs();
      if (process.platform === 'win32') {
        tray.displayBalloon({
          iconType: 'info', title: 'Som работает в трее',
          content: 'Сообщения и звонки приходят как обычно. Открыть — щелчок по сому у часов, выйти — правой кнопкой → «Выйти из Som». Поменять — в настройках, «Уведомления».',
        });
      }
    }
  });
  // Выход из Windows или выключение — не держим окно, иначе Windows скажет «приложение мешает выключению».
  mainWindow.on('query-session-end', () => { quitting = true; });
  // Непрочитанные — в подсказку и точку на значке в трее (окно пишет их в заголовок: «(3) Som»).
  mainWindow.on('page-title-updated', (_e, title) => updateTray(title));
  // Свёрнуто или спрятано — окну незачем перерисовывать звонок (звук и сеть работают как прежде).
  const shown = (on) => { if (!mainWindow.isDestroyed()) mainWindow.webContents.send('app:shown', on); };
  mainWindow.on('minimize', () => { shown(false); if (appLock?.get('onMinimize')) lockApp('minimize'); });
  mainWindow.on('hide', () => { shown(false); if (appLock?.get('onMinimize')) lockApp('minimize'); });
  mainWindow.on('restore', () => { ringShown = false; shown(true); });
  mainWindow.on('focus', () => { ringShown = false; });
  mainWindow.on('show', () => shown(!mainWindow.isMinimized()));
  mainWindow.on('closed', () => { if (overlay.win && !overlay.win.isDestroyed()) overlay.win.destroy(); overlay.win = null; });
  mainWindow.loadURL(`${ORIGIN}/index.html`);
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const dev = input.key === 'F12' || (input.control && input.shift && /^[ijc]$/i.test(input.key));
    // Пока Som заблокирован, инструментами разработчика блокировку не обойти.
    if (dev && appLock?.isLocked()) { event.preventDefault(); return; }
    if (input.key === 'F12') { mainWindow.webContents.toggleDevTools(); event.preventDefault(); }
  });
  mainWindow.webContents.on('devtools-opened', () => { if (appLock?.isLocked()) mainWindow.webContents.closeDevTools(); });
}

ipcMain.on('app:launch', (event) => { event.returnValue = { quiet: LAUNCH.quiet }; });

// ---------- Ссылки som://add/… из браузера и мессенджеров ----------
// Windows запускает Som с ссылкой в командной строке (или передаёт её уже запущенной копии).
// Ссылка только открывает окно «Добавить друга» с подставленным приглашением — решает человек.
const INVITE_RE = /^som:\/\/add\/[A-Za-z0-9_-]{20,4000}\/?$/;
function findInvite(argv) {
  const hit = (argv || []).find((a) => typeof a === 'string' && INVITE_RE.test(a));
  return hit ? hit.replace(/\/$/, '') : null;
}
let pendingInvite = findInvite(process.argv);
function deliverInvite(inv) {
  if (!inv) return;
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) mainWindow.webContents.send('app:invite', inv);
  else pendingInvite = inv;
}

app.on('second-instance', (_e, argv) => {
  showWindow();
  deliverInvite(findInvite(argv));
});

// ---------- Уведомления Windows ----------
// Windows показывает уведомления приложения, у которого есть ярлык в «Пуске» с тем же AppUserModelID.
const AUMID = PROFILE === 'main' ? 'AlWont.Som' : `AlWont.Som.${PROFILE}`;
function ensureStartShortcut() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', PROFILE === 'main' ? 'Som.lnk' : `Som (${PROFILE}).lnk`);
    const want = { target: process.execPath, args: PROFILE === 'main' ? '' : `--profile=${PROFILE}`, appUserModelId: AUMID, description: 'Som — мессенджер для своих', icon: process.execPath, iconIndex: 0 };
    let cur = null;
    try { cur = shell.readShortcutLink(lnk); } catch { cur = null; }
    if (!cur || cur.target !== want.target || cur.appUserModelId !== AUMID) shell.writeShortcutLink(lnk, cur ? 'replace' : 'create', want);
  } catch { /* без ярлыка уведомления могут не показываться — не страшно */ }
}
const live = new Set(); // держим ссылки, иначе щелчок по уведомлению потеряется
/** Пока Som заблокирован, уведомления — как выбрано в настройках блокировки. */
function lockedView({ title, body, kind, icon }) {
  if (!appLock?.isLocked()) return { title, body, icon };
  if (kind === 'call' || kind === 'room') {
    const c = appLock.get('calls');
    if (c === 'mute') return null;
    return c === 'anon' ? { title: 'Som', body: kind === 'room' ? 'Зовут в голосовую комнату' : 'Входящий звонок' } : { title, body, icon };
  }
  const n = appLock.get('notif');
  if (n === 'none') return null;
  if (n === 'anon') return { title: 'Som', body: 'Новое сообщение' };
  if (n === 'noText') return { title, body: 'Новое сообщение', icon };
  return { title, body, icon };
}
function notify({ title, body, chat, icon, kind } = {}) {
  if (!Notification.isSupported()) return false;
  const lv = lockedView({ title, body, kind, icon });
  if (!lv) return false;
  ({ title, body, icon } = lv);
  // Окно перед глазами — уведомление ни к чему (кроме блокировки: переписки за ней не видно).
  const w = mainWindow;
  if (!appLock?.isLocked() && w && !w.isDestroyed() && w.isVisible() && !w.isMinimized() && w.isFocused()) return false;
  let img;
  if (typeof icon === 'string' && icon.length < 400_000) {
    try { img = nativeImage.createFromBuffer(Buffer.from(icon, 'base64')); if (img.isEmpty()) img = undefined; } catch { img = undefined; }
  }
  const n = new Notification({
    title: String(title || 'Som').slice(0, 120), body: String(body || '').slice(0, 300), icon: img, silent: true,
    urgency: kind === 'call' ? 'critical' : 'normal', timeoutType: kind === 'call' ? 'never' : 'default',
  });
  live.add(n);
  const drop = () => live.delete(n);
  n.on('close', drop);
  n.on('failed', drop);
  n.on('click', () => {
    drop();
    showWindow();
    if (chat && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:open-chat', String(chat));
  });
  n.show();
  if (live.size > 20) { const first = live.values().next().value; first.close(); live.delete(first); }
  return true;
}

// ---------- Автозапуск ----------
function autostartState() {
  if (process.platform !== 'win32' || !app.isPackaged || PROFILE !== 'main') return { supported: false, on: false };
  const st = app.getLoginItemSettings({ path: process.execPath, args: ['--autostart'] });
  return { supported: true, on: Boolean(st.openAtLogin) };
}
function setAutostart(on) {
  if (!autostartState().supported) return autostartState();
  app.setLoginItemSettings({ openAtLogin: Boolean(on), path: process.execPath, args: ['--autostart'] });
  return autostartState();
}

// ---------- Клавиши в звонке (из любой программы) ----------
// Сочетания действуют только во время звонка: в остальное время клавиши свободны для других программ.
const HOTKEYS = { mute: '', deafen: '', active: false, bad: [] };
function applyHotkeys() {
  globalShortcut.unregisterAll();
  HOTKEYS.bad = [];
  // «Заблокировать Som» из любой программы — всегда, если задан пароль и клавиша.
  const lk = appLock?.has() ? appLock.get('globalHotkey') : '';
  HOTKEYS.lockBad = false;
  if (lk) { try { HOTKEYS.lockBad = !globalShortcut.register(lk, () => lockApp('hotkey')); } catch { HOTKEYS.lockBad = true; } }
  if (!HOTKEYS.active) return;
  for (const action of ['mute', 'deafen']) {
    const acc = HOTKEYS[action];
    if (!acc) continue;
    let ok = false;
    try { ok = globalShortcut.register(acc, () => sendToWindows('hotkey', action)); } catch { ok = false; }
    if (!ok) HOTKEYS.bad.push(action); // занято другой программой
  }
}
// ---------- Ключ хранилища и выданные под ключ копии ----------
// mode: local — без шифрования (пароль, если есть, только запирает окно); pass — ключ хранилища под паролем;
// prov — копия, выданная под ключ («Som Ключ»), или профиль, который был под таким ключом.
const G = { prov: null, mode: 'local', vs: null, opened: null, waiters: [], pass: null, waitUntil: 0, wiping: false, cleanup: null, ready: null };
const coreDir = () => path.join(app.getPath('userData'), 'core');
const provFile = () => (app.isPackaged ? path.join(process.resourcesPath, guard.PROV_FILE) : process.env.SOM_PROVISION || null);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
/** Файлы программы не меняли? В сборке — по описи; при разработке — только если тест дал свою опись. */
function programCheck() {
  if (app.isPackaged) return guard.verifyProgram({ resources: process.resourcesPath, boot: global.somBoot });
  if (process.env.SOM_FILES_TEST) return guard.verifyProgram({ resources: process.env.SOM_FILES_TEST, boot: null });
  return { ok: true, bad: [] };
}
/** Как набран ключ или пароль: ключ выдачи — без пробелов и дефисов, заглавными; пароль — как есть (NFC). */
const normPass = (pw) => (G.mode === 'prov' ? guard.normKey(pw) : String(pw || '').normalize('NFC')).slice(0, 128);

function openCore(pass, policy = {}) {
  const net = core.addr || pickAddress();
  core.addr = net;
  const bind = net.address ? `${net.address}:${PORT}` : null;
  return callCore('init', { dir: coreDir(), bind, ...(pass ? { pass } : {}), ...policy }, 60000);
}
function waitOpen() { return new Promise((resolve) => { G.waiters.push(resolve); }); }
/**
 * Остался ли на этом ПК профиль старого ядра (до 0.40): его данные лежат в папке ядра рядом с v2/ нового.
 * Окно тогда объясняет «новое начало». Старые файлы не трогаем. wasPass — переписка была под своим паролем.
 */
function legacyProfile() {
  try {
    const names = fsSync.readdirSync(coreDir()).filter((n) => n !== 'v2' && n !== 'tmp');
    return names.length ? { wasPass: names.includes('key.pw') } : null;
  } catch { return null; }
}

// Адрес узла мог смениться, пока Som работает: Radmin VPN включился позже Som (например, при автозапуске Windows),
// сменился IP в домашней сети, сеть появилась после запуска. Тогда ядро слушает новый адрес и сообщает его друзьям —
// перезапускать Som не нужно.
let netTimer = null;
async function checkAddress() {
  if (!core.proc || !core.addr) return;
  const net = pickAddress();
  const prev = core.addr;
  if (!net.address || (net.address === prev.address && net.radmin === prev.radmin)) return;
  core.addr = net;
  if (net.address !== prev.address) {
    const r = await callCore('rebind', { bind: `${net.address}:${PORT}` });
    if (!r.ok) { core.addr = prev; return; }
  }
  sendToWindows('net:changed', { address: net.address, radmin: net.radmin, port: PORT });
}
function watchAddress() {
  if (netTimer) return;
  netTimer = setInterval(checkAddress, 15000);
  netTimer.unref?.();
  if (!app.isPackaged && process.env.SOM_TEST_HOOKS === '1') global.somTestAddr = async (a) => { testAddr = a; await checkAddress(); };
}
function opened(r) {
  G.opened = r;
  for (const w of G.waiters.splice(0)) w(r);
}

/** При запуске: что за копия, что в хранилище, не трогали ли файлы. Нужно ли спрашивать ключ. */
async function vaultSetup() {
  const pf = provFile();
  G.prov = pf ? guard.loadProvision(pf) : null;
  const st = await callCore('vault_state', { dir: coreDir() });
  const vs = st.ok ? st.result : { mode: 'new', fails: 0, wipe: 0, prov: '', tamper: false };
  G.vs = vs;
  const prov = G.prov && !G.prov.broken ? G.prov : null;
  const issued = Boolean(prov || (vs.mode === 'pass' && vs.prov));
  if (issued) {
    const why = [];
    if (G.prov?.broken) why.push('файл выдачи испорчен');
    else if (!G.prov && vs.prov) why.push('файл выдачи удалён');
    if (prov && vs.mode === 'missing') why.push('удалён ключ хранилища');
    if (prov && vs.mode === 'pass' && vs.prov && vs.prov !== prov.id) why.push('файл выдачи подменён');
    if (prov && vs.mode === 'pass' && vs.prov === prov.id && (vs.wipe !== prov.attempts || vs.tamper !== prov.tamper)) why.push('правила выдачи изменены');
    if (prov?.tamper) { const v = programCheck(); if (!v.ok) why.push(`изменены файлы программы (${v.bad[0]})`); }
    const tamperOn = prov ? prov.tamper : vs.tamper;
    if (why.length && tamperOn) { await wipeAll(`вмешательство в файлы: ${why[0]}`); return; }
  }
  // Свой пароль на хранилище (не выданная копия) главнее файла выдачи: этот профиль открывается своим паролем.
  if (vs.mode === 'pass' && !vs.prov) G.mode = 'pass';
  else if (issued) G.mode = 'prov';
  else G.mode = 'local';
  const info = prov ? { by: prov.by, for: prov.for, attempts: prov.attempts, tamper: prov.tamper } : vs.prov ? { by: '', for: '', attempts: vs.wipe, tamper: vs.tamper } : null;
  appLock.setVault({ mode: G.mode === 'local' ? 'none' : G.mode, wipe: G.mode === 'prov' ? (prov ? prov.attempts : vs.wipe) : vs.wipe || 0, prov: G.mode === 'prov' ? info : null });
  if (G.mode !== 'local') appLock.forceLock('start');
}

/** Попытка открыть: пароль или ключ. Ядро считает неверные попытки; дошли до предела — удаляем всё. */
async function unlockAttempt(raw) {
  if (G.wiping) return { ok: false, wiped: true };
  if (!appLock.isLocked()) return { ok: true };
  if (G.mode === 'local') {
    const r = appLock.unlock(typeof raw === 'string' ? raw.slice(0, 128) : '');
    if (!r.ok) await sleep(600);
    return r;
  }
  const now = Date.now();
  if (G.waitUntil > now) return { ok: false, wait: G.waitUntil };
  const pass = normPass(raw);
  if (!pass) return { ok: false, fails: 0 };
  let res;
  if (!G.opened) {
    const fresh = G.vs && G.vs.mode !== 'pass' && G.prov && !G.prov.broken;
    if (fresh) {
      // Выданная копия запускается впервые (или ключ ставят на уже живой профиль): ключ сверяем с файлом выдачи.
      if (!guard.checkProvKey(G.prov, pass)) {
        res = { ok: false, fails: appLock.bumpProvFails(), wipe: G.prov.attempts };
      } else {
        const policy = { wipe: G.prov.attempts, prov: G.prov.id, tamper: G.prov.tamper };
        const r = await openCore(pass, policy);
        if (!r.ok) return { ok: false, error: r.error };
        if (r.result?.locked) return { ok: false, error: 'хранилище закрыто другим паролем' };
        if (G.vs.mode === 'dpapi') {
          const c = await callCore('vault_pass', { next: pass, ...policy }, 60000);
          if (!c.ok || !c.result?.ok) return { ok: false, error: c.error || 'не получилось закрыть профиль ключом' };
        }
        G.vs = { ...G.vs, mode: 'pass', prov: G.prov.id };
        appLock.resetProvFails();
        opened(r);
        res = { ok: true };
      }
    } else {
      const r = await openCore(pass);
      if (!r.ok) return { ok: false, error: r.error };
      if (r.result?.locked) res = { ok: false, fails: r.result.fails, wipe: r.result.wipe };
      else { opened(r); res = { ok: true }; }
    }
  } else {
    const r = await callCore('vault_check', { pass }, 60000);
    if (!r.ok) return { ok: false, error: r.error };
    res = r.result;
  }
  if (res.ok) {
    G.pass = pass;
    G.waitUntil = 0;
    appLock.markUnlocked();
    return { ok: true };
  }
  if (res.wipe > 0 && res.fails >= res.wipe) {
    wipeAll(`${res.fails} ${res.fails === 1 ? 'неверная попытка' : res.fails < 5 ? 'неверные попытки' : 'неверных попыток'} подряд`);
    return { ok: false, wiped: true };
  }
  // Без «удалить после N» — пауза после 5 неверных, как у простого замка.
  if (!res.wipe && res.fails >= 5) G.waitUntil = Date.now() + Math.min(300, 30 * 2 ** (res.fails - 5)) * 1000;
  await sleep(600);
  return { ok: false, fails: res.fails, left: res.wipe ? res.wipe - res.fails : null, wait: G.waitUntil > Date.now() ? G.waitUntil : 0 };
}

/** Затереть ключ файла без остатка (до удаления папки). */
function eraseKeyFile(file) {
  try { const n = fsSync.statSync(file).size; fsSync.writeFileSync(file, Buffer.alloc(n)); fsSync.rmSync(file, { force: true }); } catch { /* нет файла */ }
}
/**
 * Удалить всё, что связано с Som на этом ПК: сразу — ключи хранилищ (без них переписка — шум),
 * после выхода — папки данных всех профилей, обновления и саму программу (только файлы из описи сборки).
 */
async function wipeAll(reason) {
  if (G.wiping) return;
  G.wiping = true;
  appLock.forceLock('wipe');
  sendToWindows('lock:wiped', { reason });
  await callCore('vault_erase', { dir: coreDir() }, 8000).catch(() => null);
  try { core.proc?.kill(); } catch { /* уже */ }
  const dirs = guard.dataDirs(app.getPath('appData'));
  if (!dirs.includes(app.getPath('userData'))) dirs.push(app.getPath('userData'));
  // Ключи старого ядра (key.pw, key.bin) и нового (v2/vault.json) — во всех профилях.
  for (const d of dirs) for (const f of ['key.pw', 'key.bin', path.join('v2', 'vault.json')]) eraseKeyFile(path.join(d, 'core', f));
  try { if (process.platform === 'win32' && app.isPackaged) app.setLoginItemSettings({ openAtLogin: false, path: process.execPath, args: ['--autostart'] }); } catch { /* не страшно */ }
  let installDir = null;
  let top = [];
  let shortcut = null;
  if (app.isPackaged) {
    try {
      top = JSON.parse(fsSync.readFileSync(path.join(process.resourcesPath, guard.FILES_FILE), 'utf8')).top || [];
      installDir = path.dirname(process.execPath);
    } catch { installDir = null; }
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', PROFILE === 'main' ? 'Som.lnk' : `Som (${PROFILE}).lnk`);
    try { if (shell.readShortcutLink(lnk).target === process.execPath) shortcut = lnk; } catch { /* нет ярлыка */ }
  }
  G.cleanup = { dirs, installDir, top, shortcut };
  const w = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (w) { showWindow(); }
  const box = {
    type: 'warning', title: 'Som', buttons: ['Закрыть'],
    message: 'Som удалил все свои данные с этого компьютера',
    detail: `Причина: ${reason}. Переписка, ключи и сама программа удалены — открыть их больше нельзя.`,
  };
  (w ? dialog.showMessageBox(w, box) : dialog.showMessageBox(box)).catch(() => {}).finally(() => { quitting = true; app.quit(); });
  setTimeout(() => { quitting = true; app.quit(); }, 12000).unref?.();
}
/** После выхода: удалить папки и программу. В Windows — отдельным процессом (свои файлы, пока работаешь, не удалить). */
function runCleanup() {
  const c = G.cleanup;
  if (!c) return;
  G.cleanup = null;
  if (process.platform === 'win32') {
    const script = guard.cleanupScript({ pid: process.pid, ...c });
    try {
      spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } catch { /* ключи уже стёрты — переписку не открыть и так */ }
  } else {
    // Не Windows (проверки): ждём, пока Som выйдет совсем (Chromium пишет в папку до последнего), и удаляем.
    try {
      spawn('sh', ['-c', 'while kill -0 "$0" 2>/dev/null; do sleep 0.3; done; rm -rf -- "$@"', String(process.pid), ...c.dirs], { detached: true, stdio: 'ignore' }).unref();
    } catch { /* best effort */ }
  }
}

// ---------- Блокировка Som ----------
let appLock = null;
function lockApp(why) {
  if (!appLock?.lock(why)) return false;
  return true;
}
/** Блокировку включили или сняли: окну — сообщить, инструменты разработчика — закрыть, трей — обновить. */
function onLockChange(what) {
  const locked = appLock.isLocked();
  if (what === 'locked' && mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.webContents.isDevToolsOpened()) mainWindow.webContents.closeDevTools();
    if (appLock.get('hideOnLock') && mainWindow.isVisible() && tray) mainWindow.hide();
  }
  sendToWindows('lock:changed', { locked, why: what });
  trayMenu();
  applyHotkeys();
}
const ACCEL = /^((Ctrl|Alt|Shift|Super)\+){0,3}([A-Z0-9]|F([1-9]|1[0-9]|2[0-4])|num[0-9]|numadd|numsub|nummult|numdiv|numdec|Insert|Delete|Home|End|PageUp|PageDown|Pause|Scrolllock|Space|Up|Down|Left|Right|Plus|-|=|,|\.|\/|;|'|\[|\]|\\|`)$/;

// ---------- Трей ----------
// Настройки окна живут здесь, а не в окне: крестик нажимают, когда окно уже может не отвечать.
const winPrefsFile = () => path.join(app.getPath('userData'), 'window.json');
const WINPREFS = { close: 'tray', trayHinted: false };
try { Object.assign(WINPREFS, JSON.parse(fsSync.readFileSync(winPrefsFile(), 'utf8'))); } catch { /* по умолчанию */ }
if (WINPREFS.close !== 'quit') WINPREFS.close = 'tray';
function saveWinPrefs() { try { fsSync.writeFileSync(winPrefsFile(), JSON.stringify(WINPREFS)); } catch { /* не страшно */ } }

// ---------- Ресурсы ПК ----------
// Настройки здесь, а не в окне: аппаратное ускорение включается до запуска окна, приоритет и память — главным процессом.
// cpuCores — сколько ядер выделено Som (0 — все), memLimit — сколько памяти Som держать (МБ, 0 — сколько нужно),
// callFree — на время звонка снимать оба ограничения, чтобы голос и демка не заикались.
const RES_DEF = { gpu: true, prio: 'game', gameFx: true, gameQuiet: false, upCap: 0, upCapGame: true, trim: true, cpuCores: 0, memLimit: 0, callFree: true };
const MEM_STEPS = [0, 200, 300, 400, 500, 600, 800, 1000, 1200, 1500, 2000, 3000];
const RES = { ...RES_DEF, ...(WINPREFS.res && typeof WINPREFS.res === 'object' ? WINPREFS.res : {}) };
// Без видеокарты — только со следующего запуска (Chromium решает это до первого окна).
if (RES.gpu === false) app.disableHardwareAcceleration();
if (!MEM_STEPS.includes(RES.memLimit)) RES.memLimit = 0;
const RT = { gaming: '', inCall: false, hiddenAt: 0, trimAt: 0, prio: null, gpuNow: RES.gpu !== false, aff: null, memTrims: 0, cpuPrev: null };
/** Процессы Som, которыми можно управлять: окна, видеокарта, звук, сеть и ядро. Главный процесс — нет:
 *  всё, что Som запускает (браузер, Steam, игры), наследует его приоритет и ядра, а им ограничения ни к чему. */
function somPids() {
  const pids = new Set(app.getAppMetrics().map((m) => m.pid));
  if (core.proc?.pid) pids.add(core.proc.pid);
  pids.delete(process.pid);
  return [...pids];
}
const logicalCores = () => Math.max(1, Math.min(64, os.cpus().length || 1));
/** Сколько ядер у Som сейчас: выделенные или все (ограничение снято на звонок). */
function coresNow() {
  const all = logicalCores();
  const n = RES.cpuCores > 0 && RES.cpuCores < all ? RES.cpuCores : all;
  return RES.callFree && RT.inCall ? all : n;
}
/** Маска «последних» N ядер: первые чаще заняты системой и главным потоком игры. */
function coreMask(n) {
  const all = logicalCores();
  if (n >= all) return 0n;
  return ((1n << BigInt(n)) - 1n) << BigInt(all - n);
}
/** Выделенные ядра. Ничего не ограничивали — ничего не трогаем. */
function applyAffinity(reapply = false) {
  const n = coresNow();
  const want = n >= logicalCores() ? 'all' : String(coreMask(n));
  if (want === 'all' && (RT.aff == null || RT.aff === 'all')) return; // не ограничивали или уже вернули все ядра
  if (want === RT.aff && !reapply) return;
  RT.aff = want;
  const pids = somPids();
  if (process.platform === 'win32') {
    callCore('set_affinity', { pids, mask: want === 'all' ? '0' : want }, 5000).catch?.(() => {});
  } else if (process.platform === 'linux') {
    const hex = (want === 'all' ? (1n << BigInt(logicalCores())) - 1n : BigInt(want)).toString(16);
    for (const pid of pids) execFile('taskset', ['-p', hex, String(pid)], { windowsHide: true }, () => {});
  }
}
/** Som ест больше памяти, чем ему выделено, — отдаём лишнее Windows (не чаще раза в 20 секунд; в звонке — если не сняли ограничение). */
function memLimitNow() { return RES.callFree && RT.inCall ? 0 : RES.memLimit; }
function somWorkingSetMb() { return app.getAppMetrics().reduce((n, m) => n + (m.memory?.workingSetSize || 0), 0) / 1024; }
function enforceMemLimit() {
  const lim = memLimitNow();
  if (!lim || Date.now() - RT.trimAt < 20_000) return;
  if (somWorkingSetMb() > lim) { RT.memTrims += 1; trimNow(); }
}
/** Приоритет Windows: «ниже обычного» уступает процессор игре. Во время звонка — всегда обычный, чтобы голос не заикался. */
function applyPriority(reapply = false) {
  const LOW = os.constants.priority.PRIORITY_BELOW_NORMAL;
  const low = !RT.inCall && (RES.prio === 'low' || (RES.prio === 'game' && Boolean(RT.gaming)));
  // Ничего не понижали — ничего и не трогаем (свои приоритеты Chromium, например у звука, остаются как есть).
  if (!low && RT.prio !== LOW) return;
  if (low && RT.prio === LOW && !reapply) return;
  const want = low ? LOW : os.constants.priority.PRIORITY_NORMAL;
  RT.prio = want;
  for (const pid of somPids()) { try { os.setPriority(pid, want); } catch { /* процесс уже ушёл */ } }
}
/** Потолок отдачи файлов: всегда или только пока идёт игра. */
function applyUpCap() {
  const on = RES.upCap > 0 && (!RES.upCapGame || Boolean(RT.gaming));
  callCore('bulk_cap', { rate: on ? Math.round(RES.upCap * 1024 * 1024) : 0 }).catch?.(() => {});
}
function resState() {
  let gpuComp = '';
  try { gpuComp = String(app.getGPUFeatureStatus()?.gpu_compositing || ''); } catch { /* неизвестно */ }
  // Рисует ли видеокарта на самом деле: без неё (старый драйвер, удалённый рабочий стол) движение фона дорого для процессора.
  return { ...RES, gpuNow: RT.gpuNow, gpuComp: gpuComp.startsWith('enabled'), gaming: RT.gaming, inCall: RT.inCall, trimSupported: process.platform === 'win32', cores: logicalCores(), memSteps: MEM_STEPS, totalMb: Math.round(os.totalmem() / 1048576) };
}
function applyResources(force = false) {
  applyPriority(force);
  applyAffinity(force);
  applyUpCap();
  sendToWindows('res:state', resState());
}
/** Som в трее: через минуту отдаём Windows память, которую Som не трогает; потом — раз в 15 минут. */
async function trimNow() {
  RT.trimAt = Date.now();
  const before = app.getAppMetrics().reduce((n, m) => n + (m.memory?.workingSetSize || 0), 0);
  await callCore('trim_memory', { pids: [process.pid, ...somPids()] }, 5000).catch(() => null); // память главного процесса тоже — её не наследуют
  await sleep(300);
  const after = app.getAppMetrics().reduce((n, m) => n + (m.memory?.workingSetSize || 0), 0);
  return { before: Math.round(before / 1024), after: Math.round(after / 1024) };
}
setInterval(() => {
  if (!app.isReady()) return;
  if (RT.prio === os.constants.priority.PRIORITY_BELOW_NORMAL) applyPriority(true); // новые процессы окна тоже
  if (RT.aff && RT.aff !== 'all') applyAffinity(true);
  const w = mainWindow;
  const hidden = w && !w.isDestroyed() && (!w.isVisible() || w.isMinimized());
  if (!hidden) { RT.hiddenAt = 0; return; }
  if (!RT.hiddenAt) RT.hiddenAt = Date.now();
  if (RES.trim && !RT.inCall && Date.now() - RT.hiddenAt > 60_000 && Date.now() - RT.trimAt > 15 * 60_000) trimNow();
}, 30_000).unref?.();
setInterval(() => { if (app.isReady() && RES.memLimit) enforceMemLimit(); }, 10_000).unref?.();
// Новое окно или общий браузер — новый процесс: через пару секунд и ему выделенные ядра и приоритет, не ждём 30 секунд.
app.on('web-contents-created', () => {
  setTimeout(() => {
    if (RT.aff && RT.aff !== 'all') applyAffinity(true);
    if (RT.prio === os.constants.priority.PRIORITY_BELOW_NORMAL) applyPriority(true);
  }, 2000).unref?.();
});

let tray = null;
let quitting = false;
let trayUnread = -1;
let ringShown = false; // окно показали из трея ради входящего звонка
app.on('before-quit', () => { quitting = true; });

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  ringShown = false;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}
const trayIcon = (dot) => nativeImage.createFromPath(path.join(RENDERER_DIR, 'assets', dot ? 'tray-dot.png' : 'tray.png'));
const appTitle = () => (PROFILE === 'main' ? 'Som' : `Som — профиль ${PROFILE}`);
function createTray() {
  try {
    tray = new Tray(trayIcon(false));
  } catch { tray = null; return; } // нет области уведомлений — крестик просто закрывает
  tray.setToolTip(appTitle());
  trayMenu();
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  tray.on('balloon-click', showWindow);
  if (process.env.SOM_TEST_HOOKS === '1') global.somTray = tray; // только для автотестов
}
function trayMenu() {
  if (!tray || tray.isDestroyed()) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Открыть Som', click: showWindow },
    ...(appLock?.has() ? [{ label: appLock.isLocked() ? 'Som заблокирован' : 'Заблокировать Som', enabled: !appLock.isLocked(), click: () => lockApp('tray') }] : []),
    { type: 'separator' },
    { label: 'Выйти из Som', click: () => { quitting = true; app.quit(); } },
  ]));
}
function updateTray(title) {
  if (!tray || tray.isDestroyed()) return;
  const n = Number((/^\((\d+)\)/.exec(title || '') || [])[1] || 0);
  if (n === trayUnread) return;
  trayUnread = n;
  tray.setImage(trayIcon(n > 0));
  tray.setToolTip(n ? `${appTitle()} — непрочитанных: ${n}` : appTitle());
}

app.on('web-contents-created', (_e, contents) => {
  const type = contents.getType();
  if (type === 'webview') {
    // Гостевая страница общего браузера: новые окна/вкладки открываем в том же месте (чтобы синхронизация их видела).
    // Личного — в новой вкладке личного браузера.
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url) && url.length < 4000 && !contents.isDestroyed()) {
        if (isOb(contents)) contents.hostWebContents?.send('ob:open', url);
        else contents.loadURL(url).catch(() => {});
      }
      return { action: 'deny' };
    });
    contents.on('context-menu', (_e, p) => { if (isOb(contents)) obMenu(contents, p); });
    // Не даём IP утечь мимо соединения (WebRTC) — для анонимности.
    try { contents.setWebRTCIPHandlingPolicy('default_public_interface_only'); } catch { /* не критично */ }
    contents.setAudioMuted(false);
    return;
  }
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => { if (!isOurUrl(url)) event.preventDefault(); });
  // Разрешаем прикрепить только наши <webview>: общий браузер (закрытый раздел, свой preload) и личный (свой раздел,
  // без preload). Всё — в песочнице, без Node.
  contents.on('will-attach-webview', (event, prefs, params) => {
    const preload = String(params.preload || prefs.preload || '');
    const okPreload = /(^|[/\\])sb-guest\.cjs$/.test(preload.replace(/^file:\/+/, ''));
    const ob = (params.partition === OB_KEEP || params.partition === OB_TEMP) && !preload;
    if (!ob && (params.partition !== SB_PARTITION || !okPreload)) { event.preventDefault(); return; }
    prefs.nodeIntegration = false;
    prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.webSecurity = true;
    prefs.allowRunningInsecureContent = false;
    prefs.enableBlinkFeatures = '';
    prefs.webviewTag = false;
    if (ob) { delete prefs.preload; obSetup(params.partition); } else sbSetup();
  });
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  appLock = applock.create({ file: path.join(app.getPath('userData'), 'lock.json'), accel: ACCEL, onChange: (what) => onLockChange(what) });
  G.ready = vaultSetup().catch((err) => { G.mode = 'local'; console.error('vault setup', err); });
  gamelib = gamelibMod.create({ userData: app.getPath('userData'), isPackaged: app.isPackaged, nativeImage, net: require('electron').net, shell, getFileIcon: (p, o) => app.getFileIcon(p, o) });
  library.setCoverProvider((name) => gamelib.cover(name));
  // Нет вас N минут — блокируем (время бездействия всей системы: мышь и клавиатура).
  setInterval(() => {
    const m = appLock.get('idleMin');
    if (m > 0 && appLock.has() && !appLock.isLocked() && powerMonitor.getSystemIdleTime() >= m * 60) lockApp('idle');
  }, 15000);
  protocol.handle(SCHEME, serveFile);
  protocol.handle(radio.SCHEME, (req) => radio.serve(req));
  protocol.handle(library.SCHEME, (req) => library.serve(req));
  radio.init({ version: VERSION, meta: (m) => sendToWindows('radio:meta', m) });
  const ses = require('electron').session.defaultSession;
  // Окну Som можно: микрофон и камеру (кружки), показ экрана, выбор колонок и запись в буфер обмена.
  ses.setPermissionRequestHandler((_wc, permission, cb, details) => {
    if (!isOurUrl(details.requestingUrl || '')) return cb(false);
    if (permission === 'media') {
      const types = details.mediaTypes || [];
      // Показ экрана (getDisplayMedia) приходит как media без типов — разрешаем, только когда окно само выбрало, что показывать.
      if (!types.length) return cb(Boolean(pendingCapture));
      return cb(types.every((t) => t === 'audio' || t === 'video'));
    }
    cb(['clipboard-sanitized-write', 'speaker-selection', 'display-capture', 'fullscreen'].includes(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => isOurUrl(origin || '') && ['media', 'speaker-selection', 'clipboard-sanitized-write', 'display-capture'].includes(permission));
  // Демонстрация экрана: окно сначала выбирает источник в своём списке, потом вызывает getDisplayMedia.
  let pendingCapture = null;
  // Почему захват не начался — окно покажет понятную причину и запишет её в отчёт.
  let captureError = null;
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    const want = pendingCapture;
    pendingCapture = null;
    captureError = null;
    const fail = (reason, detail = '') => { captureError = { reason, detail: String(detail).slice(0, 300) }; try { callback(null); } catch { /* уже ответили */ } };
    try {
      if (!want) { fail('no-choice'); return; }
      if (!isOurUrl(request.frame?.url || `${ORIGIN}/`)) { fail('not-ours', request.frame?.url); return; }
      // Свёрнутое окно Windows не отдаёт в список — подождём и поищем тот же идентификатор ещё раз.
      let source = null;
      let names = [];
      for (let i = 0; i < 3 && !source; i += 1) {
        if (i) await new Promise((r) => setTimeout(r, 400));
        const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
        names = sources.map((x) => x.name);
        source = sources.find((x) => x.id === want.sourceId);
      }
      if (!source) { fail('gone', `${want.sourceId} «${want.name || ''}»; доступно: ${names.length}`); return; }
      const result = { video: source };
      // Звук системы есть только в Windows; restrictOwnAudio из окна убирает из него звук самого Som (голос друга).
      if (request.audioRequested && want.audio && process.platform === 'win32') {
        if (source.id.startsWith('screen:')) result.audio = 'loopback';
        else {
          // Electron 44 передаёт id аудиоустройства напрямую в Chromium 152.
          // applicationLoopback включает только выбранный процесс Windows и его потомков.
          const match = /^window:(\d+):0$/.exec(source.id);
          const hwnd = match && Number(match[1]);
          if (Number.isSafeInteger(hwnd) && hwnd > 0) {
            const owner = await callCore('window_pid', { hwnd }, 3000);
            const pid = owner.result?.pid;
            if (owner.ok && Number.isInteger(pid) && pid > 4 && pid <= 0xffffffff && pid !== process.pid) {
              result.audio = { id: `applicationLoopback:${pid}`, name: 'Звук приложения' };
            }
          }
          // При недоступном звуке всё равно разрешаем картинку; общий микс сюда не подставляем.
        }
      }
      callback(result);
    } catch (err) { fail('error', err?.message || err); }
  }, { useSystemPicker: false });
  ipcMain.handle('screen:last-error', (event) => (isOurUrl(event.senderFrame.url) ? captureError : null));
  ipcMain.handle('screen:sources', async (event) => {
    if (!isOurUrl(event.senderFrame.url)) return [];
    const list = () => desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: true });
    let sources = await list();
    if (!sources.length) { await new Promise((r) => setTimeout(r, 600)); sources = await list(); }
    const me = new Set(BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId()));
    const screens = sources.filter((y) => y.id.startsWith('screen:')).length;
    let n = 0;
    return sources
      .filter((x) => !me.has(x.id) && (x.id.startsWith('screen:') || x.name.trim()))
      .map((x) => ({
        id: x.id, screen: x.id.startsWith('screen:'),
        name: x.id.startsWith('screen:') ? (screens > 1 ? `Экран ${++n}` : 'Весь экран') : x.name,
        thumb: x.thumbnail.isEmpty() ? null : x.thumbnail.toDataURL(),
        icon: x.appIcon && !x.appIcon.isEmpty() ? x.appIcon.toDataURL() : null,
      }));
  });
  ipcMain.handle('screen:prepare', (event, opts) => {
    if (!isOurUrl(event.senderFrame.url) || typeof opts?.sourceId !== 'string') return false;
    pendingCapture = { sourceId: opts.sourceId, audio: Boolean(opts.audio), name: typeof opts.name === 'string' ? opts.name.slice(0, 300) : '' };
    return true;
  });

  const own = (event) => isOurUrl(event.senderFrame.url);
  // Блокировка: состояние нужно окну сразу, до первой отрисовки (иначе мелькнёт переписка).
  ipcMain.on('lock:state-sync', (event) => { event.returnValue = own(event) && appLock ? appLock.state() : { has: false, locked: false, settings: {} }; });
  ipcMain.handle('lock:state', (event) => (own(event) ? { ...appLock.state(), globalBad: Boolean(HOTKEYS.lockBad) } : null));
  ipcMain.handle('lock:password', async (event, o) => {
    if (!own(event)) return { ok: false };
    const q = o && typeof o === 'object' ? o : {};
    if (G.mode === 'prov') return { ok: false, error: 'Ключ этой копии задан при выдаче — его не поменять' };
    if (G.mode !== 'pass') return appLock.setPassword(q);
    // Переписка зашифрована паролем: меняем ключ в ядре, затем замок окна.
    if (appLock.isLocked()) return { ok: false, error: 'Som заблокирован' };
    const cur = String(q.current || '').normalize('NFC').slice(0, 128);
    if (appLock.hasLocal() && !appLock.checkLocal(cur)) { await sleep(600); return { ok: false, error: 'Текущий пароль не подходит' }; }
    const next = typeof q.next === 'string' ? q.next.normalize('NFC') : '';
    const r = await callCore('vault_pass', { current: cur, next, wipe: appLock.vault().wipe || 0 }, 60000);
    if (!r.ok || !r.result?.ok) return { ok: false, error: r.error || 'Текущий пароль не подходит' };
    if (!next) { G.mode = 'local'; G.pass = null; appLock.setVault({ mode: 'none', wipe: 0, prov: null }); } else G.pass = next;
    return appLock.setPassword({ ...q, trusted: true });
  });
  ipcMain.handle('lock:settings', (event, patch) => {
    if (!own(event)) return { ok: false };
    const r = appLock.setSettings(patch || {});
    return r.ok ? { ...r, state: { ...appLock.state(), globalBad: Boolean(HOTKEYS.lockBad) } } : r;
  });
  ipcMain.handle('lock:lock', (event) => (own(event) ? lockApp('button') : false));
  ipcMain.handle('lock:unlock', async (event, pw) => {
    if (!own(event)) return { ok: false };
    // Чуть подождать при неверном пароле — перебор становится бессмысленным.
    return unlockAttempt(typeof pw === 'string' ? pw : '');
  });
  // Шифровать переписку паролем блокировки (или перестать). Нужен текущий пароль.
  ipcMain.handle('lock:encrypt', async (event, o) => {
    if (!own(event) || !o || typeof o !== 'object') return { ok: false };
    if (appLock.isLocked()) return { ok: false, error: 'Som заблокирован' };
    if (G.mode === 'prov') return { ok: false, error: 'Защита этой копии задана при выдаче — её не поменять' };
    const cur = String(o.current || '').normalize('NFC').slice(0, 128);
    if (appLock.hasLocal() && !appLock.checkLocal(cur)) { await sleep(600); return { ok: false, error: 'Пароль не подходит' }; }
    if (o.on) {
      if (G.mode === 'pass') return { ok: true };
      if (!appLock.hasLocal()) return { ok: false, error: 'Сначала задайте пароль' };
      const r = await callCore('vault_pass', { next: cur, wipe: 0 }, 60000);
      if (!r.ok || !r.result?.ok) return { ok: false, error: r.error || 'Не получилось' };
      G.mode = 'pass';
      G.pass = cur;
      appLock.setVault({ mode: 'pass', wipe: 0, prov: null });
    } else {
      if (G.mode !== 'pass') return { ok: true };
      const r = await callCore('vault_pass', { current: cur, next: '' }, 60000);
      if (!r.ok || !r.result?.ok) return { ok: false, error: r.error || 'Пароль не подходит' };
      G.mode = 'local';
      G.pass = null;
      appLock.setVault({ mode: 'none', wipe: 0, prov: null });
    }
    return { ok: true, state: { ...appLock.state(), globalBad: Boolean(HOTKEYS.lockBad) } };
  });
  // Сколько неверных попыток до удаления всего (0 — не удалять). Только при шифровании паролем.
  ipcMain.handle('lock:wipe', async (event, n) => {
    if (!own(event)) return { ok: false };
    if (appLock.isLocked() || G.mode !== 'pass') return { ok: false, error: G.mode === 'prov' ? 'Правила этой копии заданы при выдаче' : 'Сначала включите шифрование паролем' };
    const wipe = [0, 3, 5, 10].includes(n) ? n : 0;
    const r = await callCore('vault_wipe', { wipe });
    if (!r.ok) return { ok: false, error: r.error };
    appLock.setVault({ wipe });
    return { ok: true, state: { ...appLock.state(), globalBad: Boolean(HOTKEYS.lockBad) } };
  });
  ipcMain.handle('core:init', async (event) => {
    if (!own(event)) return { ok: false };
    const net = pickAddress();
    core.addr = net;
    await G.ready;
    const extra = { net: { address: net.address, radmin: net.radmin, port: PORT }, profile: PROFILE, legacy: legacyProfile() };
    if (G.wiping) return { ok: false, wiped: true, error: 'Som удалил свои данные с этого компьютера.', ...extra };
    let r;
    if (G.mode === 'local') {
      r = await openCore();
      // Ключ хранилища оказался под паролем (поставили, пока Som работал в другом окне) — спросим пароль.
      if (r.ok && r.result?.locked) {
        G.mode = r.result.prov ? 'prov' : 'pass';
        appLock.setVault({ mode: G.mode, wipe: r.result.wipe, prov: r.result.prov ? { by: '', for: '', attempts: r.result.wipe, tamper: r.result.tamper } : null });
        appLock.forceLock('start');
        r = await waitOpen();
      }
    } else if (G.opened) {
      r = G.opened;
    } else if (G.pass && !appLock.isLocked()) {
      // Ядро перезапустилось — открываем ключом этой сессии, не спрашивая снова.
      r = await openCore(G.pass);
      if (r.ok && r.result?.locked) { G.pass = null; appLock.forceLock('start'); r = await waitOpen(); } else if (r.ok) opened(r);
    } else {
      r = await waitOpen();
    }
    if (G.wiping) return { ok: false, wiped: true, error: 'Som удалил свои данные с этого компьютера.', ...extra };
    // Окно открылось и ядро ответило — эта версия рабочая, откатывать её не нужно.
    if (r.ok) { updater.markGood(); games?.start(); games?.resend(); applyResources(true); watchAddress(); }
    return { ...r, ...extra };
  });
  ipcMain.handle('core:call', (event, cmd, args) => {
    if (!own(event) || !ALLOWED.has(cmd)) return { ok: false, error: 'команда не разрешена' };
    const a = args && typeof args === 'object' ? args : {};
    // Поиск по коду: куда рассылать запрос, решает главный процесс (окно сеть не знает).
    if (cmd === 'find_code') return callCore(cmd, { code: String(a.code || '').slice(0, 20), targets: findTargets(), ports: Object.values(PORT_OF) });
    return callCore(cmd, a);
  });
  // В Electron 44 буфер обмена асинхронный: readText/writeText возвращают Promise.
  ipcMain.handle('clip:write', async (event, text) => {
    if (!own(event) || typeof text !== 'string') return false;
    await clipboard.writeText(text.slice(0, 20000));
    return true;
  });
  ipcMain.handle('clip:read', async (event) => (own(event) ? String(await clipboard.readText() || '').slice(0, 20000) : ''));
  // Второй профиль на этом же ПК — чтобы проверить друзей и переписку без второго компьютера.
  ipcMain.handle('app:second-profile', (event) => {
    if (!own(event) || PROFILE !== 'main') return false;
    const args = process.defaultApp ? [process.argv[1], '--profile=b'] : ['--profile=b'];
    spawn(process.execPath, args, { detached: true, stdio: 'ignore' }).unref();
    return true;
  });
  ipcMain.handle('app:busy', (event, on) => {
    if (!own(event) || event.sender !== mainWindow?.webContents) return false;
    event.sender.setBackgroundThrottling(!on);
    if (RT.inCall !== Boolean(on)) { RT.inCall = Boolean(on); applyResources(); }
    return true;
  });
  // ---------- Ресурсы ПК ----------
  ipcMain.handle('res:get', (event) => (own(event) ? resState() : null));
  ipcMain.handle('res:set', (event, patch) => {
    if (!own(event) || !patch || typeof patch !== 'object') return null;
    if (typeof patch.gpu === 'boolean') RES.gpu = patch.gpu;
    if (['normal', 'game', 'low'].includes(patch.prio)) RES.prio = patch.prio;
    for (const k of ['gameFx', 'gameQuiet', 'upCapGame', 'trim']) if (typeof patch[k] === 'boolean') RES[k] = patch[k];
    if ([0, 1, 2, 5, 10, 20].includes(patch.upCap)) RES.upCap = patch.upCap;
    if (typeof patch.callFree === 'boolean') RES.callFree = patch.callFree;
    if (Number.isInteger(patch.cpuCores) && patch.cpuCores >= 0) RES.cpuCores = patch.cpuCores >= logicalCores() ? 0 : patch.cpuCores;
    if (MEM_STEPS.includes(patch.memLimit)) RES.memLimit = patch.memLimit;
    WINPREFS.res = { ...RES };
    saveWinPrefs();
    applyResources(true);
    if ('memLimit' in patch) { RT.trimAt = 0; enforceMemLimit(); }
    return resState();
  });
  // Сколько Som ест прямо сейчас: процессор (доля одного ядра) и память — по частям.
  ipcMain.handle('res:usage', (event) => {
    if (!own(event)) return null;
    const label = new Map();
    for (const wc of require('electron').webContents.getAllWebContents()) {
      try {
        const pid = wc.getOSProcessId();
        const kind = wc === mainWindow?.webContents ? 'Окно Som' : wc === overlay.win?.webContents ? 'Оверлей' : wc.getType() === 'webview' ? 'Общий браузер' : 'Окно Som';
        if (!label.has(pid)) label.set(pid, kind);
      } catch { /* закрылось */ }
    }
    const parts = new Map();
    let cpu = 0;
    let mem = 0;
    for (const m of app.getAppMetrics()) {
      const name = m.type === 'Browser' ? 'Главный процесс' : m.type === 'GPU' ? 'Графика (видеокарта)' : m.type === 'Tab' ? (label.get(m.pid) || 'Окно Som')
        : m.type === 'Utility' ? (/audio/i.test(m.name || m.serviceName || '') ? 'Звук' : /network/i.test(m.name || m.serviceName || '') ? 'Сеть' : 'Службы Chromium') : 'Службы Chromium';
      const c = m.cpu?.percentCPUUsage || 0;
      // Сколько занято в оперативной памяти (рабочий набор) — именно это Som отдаёт Windows, когда ужимается.
      const kb = m.memory?.workingSetSize || 0;
      cpu += c;
      mem += kb;
      const p = parts.get(name) || { name, cpu: 0, mb: 0 };
      p.cpu += c;
      p.mb += kb / 1024;
      parts.set(name, p);
    }
    // Весь ПК: процессор — по разнице времён ядер с прошлого замера, память — занято из всей.
    const t = os.cpus().reduce((a, c) => { const tot = c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle; a.tot += tot; a.idle += c.times.idle; return a; }, { tot: 0, idle: 0 });
    const prev = RT.cpuPrev;
    RT.cpuPrev = t;
    const sysCpu = prev && t.tot > prev.tot ? Math.max(0, Math.min(100, 100 * (1 - (t.idle - prev.idle) / (t.tot - prev.tot)))) : null;
    const total = os.totalmem() / 1048576;
    const free = os.freemem() / 1048576;
    return {
      cpu, mb: mem / 1024, cores: logicalCores(), allocCores: coresNow(), cpuCores: RES.cpuCores, sysCpu,
      memLimit: memLimitNow(), memLimitSet: RES.memLimit, sysMemTotal: total, sysMemFree: free, memTrims: RT.memTrims,
      parts: [...parts.values()].sort((a, b) => b.mb - a.mb), gaming: RT.gaming, inCall: RT.inCall, callFree: RES.callFree,
      prio: RT.prio === os.constants.priority.PRIORITY_BELOW_NORMAL ? 'low' : 'normal',
    };
  });
  ipcMain.handle('res:trim', async (event) => (own(event) ? trimNow() : null));
  if (!app.isPackaged && process.env.SOM_TEST_HOOKS === '1') global.somTestGaming = (name) => { RT.gaming = name || ''; applyResources(); };
  // Только для автотестов: «играю в …» без настоящей игры — проверить, как это видят друзья.
  if (!app.isPackaged && process.env.SOM_TEST_HOOKS === '1') global.somTestActivity = (game, since) => callCore('set_activity', game ? { game, since } : { game: '' });
  ipcMain.handle('res:relaunch', (event) => { if (!own(event)) return false; quitting = true; app.relaunch(); app.quit(); return true; });
  sbSetup();
  ipcMain.handle('sb:config', (event) => (own(event) ? { partition: SB_PARTITION, preload: `file://${SB_PRELOAD}`, ua: SB_UA } : null));
  ipcMain.handle('sb:clear', (event) => (own(event) ? sbClear() : null));
  ipcMain.handle('ob:config', (event) => (own(event) ? { keep: OB_KEEP, temp: OB_TEMP, ua: SB_UA } : null));
  ipcMain.handle('ob:clear', (event) => (own(event) ? obClear() : null));
  ipcMain.handle('ob:setblock', (event, on) => { if (!own(event)) return null; obBlockOn = Boolean(on); return obBlocked; });
  ipcMain.handle('ob:blocked', (event) => (own(event) ? obBlocked : null));
  ipcMain.handle('app:zoom', (event, f) => {
    if (!own(event) || typeof f !== 'number' || !(f >= 0.5 && f <= 2)) return false;
    event.sender.setZoomFactor(f);
    return true;
  });
  // Перенос профиля на другой ПК: путь к архиву выбирает только сам человек в окне Windows.
  const libDirs = () => [{ name: 'stickers', dir: path.join(app.getPath('userData'), 'stickers') }, { name: 'sounds', dir: path.join(app.getPath('userData'), 'sounds') }, { name: 'decor', dir: path.join(app.getPath('userData'), 'decor') }];
  ipcMain.handle('backup:export', async (event, o) => {
    if (!own(event) || !o || typeof o.password !== 'string') return { ok: false, error: 'нет пароля' };
    const win = BrowserWindow.fromWebContents(event.sender);
    const name = cleanName(String(o.name || 'профиль')).slice(0, 40) || 'профиль';
    const day = new Date().toISOString().slice(0, 10);
    const r = await dialog.showSaveDialog(win, {
      title: 'Сохранить профиль для переноса', defaultPath: path.join(app.getPath('documents'), `Som — ${name} — ${day}.sombackup`),
      filters: [{ name: 'Перенос профиля Som', extensions: ['sombackup'] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    const file = r.filePath.toLowerCase().endsWith('.sombackup') ? r.filePath : `${r.filePath}.sombackup`;
    const prefs = o.prefs && typeof o.prefs === 'object' && JSON.stringify(o.prefs).length < 256 * 1024 ? o.prefs : {};
    const res = await callCore('backup_export', { path: file, password: o.password, files: o.files !== false, extra: o.extras === false ? [] : libDirs(), prefs });
    if (res.ok) backupSaved = file;
    return res.ok ? { ok: true, file: path.basename(file) } : res;
  });
  ipcMain.handle('backup:pick', async (event) => {
    if (!own(event)) return null;
    const win = BrowserWindow.fromWebContents(event.sender);
    const r = await dialog.showOpenDialog(win, { title: 'Файл переноса профиля', properties: ['openFile'], filters: [{ name: 'Перенос профиля Som', extensions: ['sombackup'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    backupPicked = r.filePaths[0];
    return { name: path.basename(backupPicked), size: (await fs.stat(backupPicked)).size };
  });
  ipcMain.handle('backup:import', async (event, password) => {
    if (!own(event) || !backupPicked || typeof password !== 'string') return { ok: false, error: 'сначала выберите файл' };
    const extra = Object.fromEntries(libDirs().map((d) => [d.name, d.dir]));
    return callCore('backup_import', { path: backupPicked, password, extra });
  });
  ipcMain.handle('backup:show', (event) => { if (own(event) && backupSaved) shell.showItemInFolder(backupSaved); return true; });
  ipcMain.handle('files:clean-meta', (event, on) => { if (own(event)) cleanMeta = on !== false; return cleanMeta; });
  ipcMain.handle('file:pick', async (event, id) => {
    if (!own(event) || typeof id !== 'string') return [];
    const win = BrowserWindow.fromWebContents(event.sender);
    const r = await dialog.showOpenDialog(win, { title: 'Отправить файлы', properties: ['openFile', 'multiSelections'] });
    if (r.canceled) return [];
    const out = [];
    for (const f of r.filePaths.slice(0, 20)) out.push(await sendFilePath(id, f));
    return out;
  });
  ipcMain.handle('file:send-paths', async (event, id, paths) => {
    if (!own(event) || typeof id !== 'string' || !Array.isArray(paths)) return [];
    const out = [];
    for (const f of paths.slice(0, 20)) if (typeof f === 'string' && path.isAbsolute(f)) out.push(await sendFilePath(id, f));
    return out;
  });
  // Картинка из буфера обмена (снимок экрана): сохраняем во временный PNG и отправляем как файл.
  ipcMain.handle('file:paste-image', async (event, id) => {
    if (!own(event) || typeof id !== 'string') return null;
    let png = null;
    for (const item of await clipboard.read()) {
      const type = item.types.find((t) => t === 'image/png') || item.types.find((t) => t.startsWith('image/'));
      if (!type) continue;
      const raw = Buffer.from(await (await item.getType(type)).arrayBuffer());
      // Любой формат картинки приводим к PNG — так у неё будет и превью.
      png = type === 'image/png' ? raw : nativeImage.createFromBuffer(raw).toPNG();
      break;
    }
    if (!png || !png.length) return null;
    await fs.mkdir(tmpDir(), { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const file = path.join(tmpDir(), `Снимок ${stamp}.png`);
    await fs.writeFile(file, png);
    return sendFilePath(id, file);
  });
  ipcMain.handle('music:send', async (event, id, name, bytes) => {
    if (!own(event) || typeof id !== 'string' || typeof name !== 'string' || !(bytes instanceof Uint8Array) ||
        bytes.length < 12 || bytes.length > 64 * 1024 * 1024 || Buffer.from(bytes.subarray(0, 8)).toString() !== 'SOMMUS1\n') {
      return { ok: false, error: 'Неверный файл плейлиста' };
    }
    await fs.mkdir(tmpDir(), { recursive: true });
    const file = path.join(tmpDir(), require('node:crypto').randomUUID() + '.sommusic');
    await fs.writeFile(file, bytes);
    return sendFilePath(id, file, cleanName(name).slice(0, 100) + '.sommusic');
  });
  // Голосовое: окно записало звук, сохраняем во временный файл и отправляем как файл с пометкой voice.
  // Голосовое (Ogg Opus или WebM) и видео-кружок (WebM) — записаны в окне, сюда приходят байтами.
  ipcMain.handle('file:send-voice', async (event, id, bytes, dur, wave, meta) => {
    if (!own(event) || typeof id !== 'string' || !(bytes instanceof Uint8Array) || bytes.length > 30 * 1024 * 1024) return { ok: false, error: 'неверная запись' };
    await fs.mkdir(tmpDir(), { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const circle = meta?.circle === true;
    const mime = circle ? 'video/webm' : meta?.mime === 'audio/ogg' ? 'audio/ogg' : 'audio/webm';
    const ext = mime === 'audio/ogg' ? 'ogg' : 'webm';
    const name = `${circle ? 'Кружок' : 'Голосовое'} ${stamp}.${ext}`;
    const file = path.join(tmpDir(), name);
    await fs.writeFile(file, bytes);
    const w = Array.isArray(wave) ? wave.slice(0, 64).map((x) => Math.max(0, Math.min(255, Math.round(Number(x) || 0)))) : [];
    const voice = { dur: Number(dur) || 0, wave: w };
    if (circle) voice.circle = true;
    return callCore('send_file', { id, path: file, name, mime, voice });
  });
  ipcMain.handle('file:open', async (event, id, mid, name) => {
    if (!own(event)) return { ok: false };
    const clean = cleanName(name);
    if (RISKY.has(path.extname(clean).toLowerCase())) return { ok: false, error: 'Такой файл может запустить программу. Сохраните его и проверьте антивирусом.' };
    const dest = path.join(app.getPath('userData'), 'core', 'open', String(mid).replace(/[^a-z0-9]/gi, '').slice(0, 32), clean);
    const r = await callCore('file_export', { id, mid, dest }, 600000);
    if (!r.ok) return r;
    const err = await shell.openPath(dest);
    return err ? { ok: false, error: err } : { ok: true };
  });
  ipcMain.handle('file:save', async (event, id, mid, name) => {
    if (!own(event)) return { ok: false };
    const win = BrowserWindow.fromWebContents(event.sender);
    const r = await dialog.showSaveDialog(win, { title: 'Сохранить файл', defaultPath: path.join(app.getPath('downloads'), cleanName(name)) });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    const res = await callCore('file_export', { id, mid, dest: r.filePath }, 600000);
    if (res.ok) shell.showItemInFolder(r.filePath);
    return res;
  });
  // Входящий звонок: мигаем кнопкой на панели задач, пока окно не в фокусе.
  ipcMain.handle('app:attention', (event, on) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!own(event) || !win) return false;
    if (on && !win.isVisible()) { ringShown = true; win.minimize(); } // из трея — свёрнутым, без кражи фокуса
    else if (!on && ringShown) { ringShown = false; win.hide(); } // звонок кончился, окно так и не открыли — обратно в трей
    win.flashFrame(Boolean(on) && !win.isFocused());
    return true;
  });
  ipcMain.handle('app:open-firewall-help', () => { shell.openExternal('ms-settings:windowsdefender'); return true; });

  // Временные копии прошлых сеансов (снимки из буфера, открытые файлы) больше не нужны.
  for (const d of [tmpDir(), path.join(app.getPath('userData'), 'core', 'open')]) {
    try { fsSync.rmSync(d, { recursive: true, force: true }); } catch { /* файл открыт в другой программе */ }
  }
  // Регистрируем som:// за основным профилем (HKCU, без прав администратора). Перезаписываем при каждом
  // запуске: если папку с Som перенесли, ссылки поведут на новое место.
  if (PROFILE === 'main' && app.isPackaged) {
    try { app.setAsDefaultProtocolClient('som'); } catch { /* не страшно — приглашение можно вставить вручную */ }
  }
  ipcMain.handle('app:idle', (event) => (own(event) ? powerMonitor.getSystemIdleTime() : 0));
  // Блокировка экрана — сразу «отошёл».
  powerMonitor.on('lock-screen', () => { sendToWindows('app:lock', true); if (appLock?.get('onSystem')) lockApp('system'); });
  powerMonitor.on('suspend', () => { if (appLock?.get('onSystem')) lockApp('system'); });
  powerMonitor.on('unlock-screen', () => sendToWindows('app:lock', false));
  // Игры: определяет главный процесс, ядро рассылает друзьям.
  games = gamesMod.create(path.join(app.getPath('userData'), 'games.json'), (cur) => {
    callCore('set_activity', cur ? { game: cur.game, since: cur.since } : { game: '' }).catch?.(() => {});
    if (RT.gaming !== (cur?.game || '')) { RT.gaming = cur?.game || ''; applyResources(); }
    sendToWindows('games:state', games.state());
    overlayUpdate();
  }, async (withWindows) => {
    const r = await callCore('procs', { windows: Boolean(withWindows) }, 5000);
    return r.ok ? r.result : null;
  });
  // Превью ссылки собирает отправитель: страницу открывает его компьютер, друг сайт не открывает вовсе.
  ipcMain.handle('link:preview', async (event, url) => (own(event) ? linkPreview(url) : null));
  ipcMain.handle('link:open', (event, url) => {
    if (!own(event) || typeof url !== 'string' || !/^https?:\/\//i.test(url) || url.length > 4000) return false;
    shell.openExternal(url);
    return true;
  });
  ipcMain.handle('overlay:state', (event, st) => {
    if (!own(event) || event.sender === overlay.win?.webContents) return false;
    overlay.state = st && typeof st === 'object' ? st : null;
    overlayUpdate();
    return overlayWanted();
  });
  ipcMain.handle('overlay:toast', (event, t) => {
    if (!own(event) || !t || typeof t !== 'object' || (!overlay.state?.cfg?.messages && !t.test)) return false;
    // Пока Som заблокирован — как настроено: без текста, без имени или совсем без всплывашек.
    if (!t.test) {
      const lv = lockedView({ title: t.title, body: t.text, kind: t.kind });
      if (!lv) return false;
      t = { ...t, title: lv.title, text: lv.body };
    }
    if (t.test) overlay.testUntil = Date.now() + 5400; else overlay.toastUntil = Date.now() + 5400;
    overlayUpdate();
    if (!overlayWanted()) return false;
    const send = () => overlay.win.webContents.send('overlay:toast', { id: String(t.id || Date.now()), title: String(t.title || '').slice(0, 80), text: String(t.text || '').slice(0, 200), kind: t.kind === 'call' ? 'call' : '' });
    if (overlay.win.webContents.isLoading()) overlay.win.webContents.once('did-finish-load', send); else send();
    return true;
  });
  ipcMain.handle('games:get', (event) => (own(event) ? games.state() : null));
  ipcMain.handle('games:set', (event, next) => (own(event) && next && typeof next === 'object' ? games.set(next) : null));
  ipcMain.handle('games:running', (event) => (own(event) ? games.running() : []));
  ipcMain.handle('games:known', (event) => {
    if (!own(event)) return [];
    const names = new Set([...Object.values(gamesMod.KNOWN), ...(games.state()?.custom || []).map((c) => c.name)]);
    return [...names].sort((a, b) => a.localeCompare(b, 'ru')).map((name) => ({ name, steam: gamesMod.STEAM[name] || null }));
  });
  ipcMain.handle('games:steam-run', (event, id) => {
    if (!own(event) || !Number.isInteger(id) || id <= 0 || id >= 1e8) return false;
    shell.openExternal(`steam://rungameid/${id}`).catch(() => {});
    return true;
  });
  ipcMain.handle('games:steam-installed', (event) => (own(event) ? steamInstalled() : false));
  // ---------- Мои игры ----------
  const gid = (id) => typeof id === 'string' && /^[a-z]+-[a-z0-9]{1,24}$/.test(id);
  ipcMain.handle('gamelib:list', (event, o) => (own(event) ? gamelib.list(o && typeof o === 'object' ? { refresh: Boolean(o.refresh), hidden: Boolean(o.hidden) } : {}) : null));
  ipcMain.handle('gamelib:launch', (event, id) => (own(event) && gid(id) ? gamelib.launch(id) : { ok: false }));
  ipcMain.handle('gamelib:open-dir', (event, id) => (own(event) && gid(id) ? gamelib.openDir(id) : false));
  ipcMain.handle('gamelib:rename', (event, id, name) => (own(event) && gid(id) ? gamelib.setName(id, name) : false));
  ipcMain.handle('gamelib:hide', (event, id, on) => (own(event) && gid(id) ? gamelib.setHidden(id, Boolean(on)) : false));
  ipcMain.handle('gamelib:add', async (event) => {
    if (!own(event)) return { ok: false };
    const r = await dialog.showOpenDialog(mainWindow, { title: 'Добавить игру', properties: ['openFile'], filters: [{ name: 'Игра или ярлык', extensions: ['exe', 'lnk', 'url'] }] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    return gamelib.addFile(r.filePaths[0]);
  });
  ipcMain.handle('gamelib:cover', async (event, id) => {
    if (!own(event) || !gid(id)) return false;
    const r = await dialog.showOpenDialog(mainWindow, { title: 'Обложка игры', properties: ['openFile'], filters: [{ name: 'Картинка', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }] });
    if (r.canceled || !r.filePaths[0]) return false;
    return gamelib.setCover(id, r.filePaths[0]);
  });
  // Страница игры: в самом Steam, если он есть, иначе в браузере.
  ipcMain.handle('games:steam-store', async (event, id) => {
    if (!own(event) || !Number.isInteger(id) || id <= 0 || id >= 1e8) return false;
    const url = (await steamInstalled()) ? `steam://store/${id}` : `https://store.steampowered.com/app/${id}/`;
    shell.openExternal(url).catch(() => shell.openExternal(`https://store.steampowered.com/app/${id}/`).catch(() => {}));
    return true;
  });
  // Профиль: анимация и баннер приходят байтами — кладём во временные файлы и отдаём ядру путь.
  ipcMain.handle('profile:save', async (event, p) => {
    if (!own(event) || !p || typeof p !== 'object') return { ok: false, error: 'неверные данные' };
    const args = { ...p };
    await fs.mkdir(tmpDir(), { recursive: true });
    const ext = { banner: 'jpg', music: 'ogg' };
    // Музыка своим полем — только с новым ядром; нет поля — ядро её не трогает.
    if (!('music' in p)) delete args.music;
    else if (p.music !== null && !(p.music instanceof Uint8Array)) args.music = 'keep';
    for (const kind of ['anim', 'banner', 'banner_anim', 'music']) {
      const v = p[kind];
      if (kind === 'music' && !('music' in p)) continue;
      if (v instanceof Uint8Array) {
        if (v.length > 8 * 1024 * 1024) return { ok: false, error: 'файл профиля больше 8 МБ' };
        const file = path.join(tmpDir(), `${kind}-${Date.now()}.${ext[kind] || 'webm'}`);
        await fs.writeFile(file, v);
        args[kind] = file;
      } else if (v !== null && v !== 'keep') {
        args[kind] = 'keep';
      }
    }
    return callCore('set_profile', args, 60000);
  });
  ipcMain.handle('app:info', (event) => {
    if (!own(event)) return {};
    const cpus = os.cpus();
    const addrs = pickAddress().all.map((a) => `${a.name} ${a.address}`).join(', ');
    return {
      version: VERSION, platform: process.platform === 'win32' ? 'Windows' : process.platform, os: os.release(), arch: process.arch, electron: process.versions.electron,
      cpu: cpus[0]?.model?.trim() || '?', cores: cpus.length, ramGb: Math.round(os.totalmem() / 1073741824), addrs,
      coreExits: core.exits,
    };
  });
  ipcMain.handle('update:state', (event) => (own(event) ? updater.state() : null));
  ipcMain.handle('update:check', (event) => (own(event) ? updater.check(true) : null));
  ipcMain.handle('update:restart', (event, opts) => {
    if (!own(event)) return false;
    saveRestart(Boolean(opts?.auto));
    updater.restart();
    return true;
  });
  // Радио: каталог станций, логотипы, поток.
  ipcMain.handle('radio:search', (event, q) => (own(event) ? radio.search(q || {}) : []));
  ipcMain.handle('radio:catalog', (event) => (own(event) ? radio.catalog() : []));
  ipcMain.handle('radio:world-down', (event) => (own(event) ? radio.worldDown() : ''));
  ipcMain.handle('radio:logo', (event, url) => (own(event) ? radio.logo(url) : null));
  ipcMain.handle('radio:play', (event, st) => {
    if (!own(event)) return null;
    // Станцию включил друг (радио вместе): в домашнюю сеть и на этот ПК не ходим.
    if (st?.shared && [st.url, ...(Array.isArray(st.urls) ? st.urls : [])].some((u) => { try { return privateHost(new URL(String(u)).hostname); } catch { return true; } })) return null;
    const src = radio.prepare(st);
    radio.click(st?.id);
    return src;
  });
  ipcMain.handle('radio:stop', (event) => { if (own(event)) radio.stop(); return true; });
  // Стикеры и звуки.
  const lib = (name, fn) => ipcMain.handle(name, async (event, ...args) => { if (!own(event)) return null; try { return { ok: true, result: await fn(...args) }; } catch (err) { return { ok: false, error: err.message }; } });
  lib('lib:stickers', () => library.stickers());
  lib('lib:sticker-add', (packId, packName, items) => library.addStickers(packId, packName, items));
  lib('lib:sticker-remove', (packId, id) => library.removeSticker(packId, id));
  lib('lib:pack-new', (name) => library.newPack(name));
  lib('lib:pack-rename', (packId, name) => library.renamePack(packId, name));
  lib('lib:pack-delete', (packId) => library.deletePack(packId));
  lib('lib:pack-import', (bytes) => library.importPack(bytes));
  lib('lib:sticker-send', async (chat, packId, id) => {
    const f = library.stickerFile(packId, id);
    if (!f || typeof chat !== 'string') throw new Error('стикер не найден');
    const r = await callCore('send_file', { id: chat, path: f.file, name: `Стикер.${path.extname(f.file).slice(1)}`, mime: f.mime, w: f.w || undefined, h: f.h || undefined, sticker: true, clean: false });
    if (!r.ok) throw new Error(r.error);
    library.touchRecent(packId, id).catch(() => {});
    return r.result;
  });
  lib('lib:pack-send', async (chat, packId) => {
    const p = await library.packFile(packId, tmpDir());
    const r = await callCore('send_file', { id: chat, path: p.file, name: p.name, mime: 'application/x-som-stickers', clean: false });
    if (!r.ok) throw new Error(r.error);
    return r.result;
  });
  lib('lib:bg-set', (bytes, mime) => library.setBg(bytes, mime));
  lib('lib:sounds', () => library.sounds());
  lib('lib:sound-add', (s) => library.addSound(s || {}));
  lib('lib:sound-edit', (id, patch) => library.editSound(id, patch));
  ipcMain.handle('app:notify', (event, n) => (own(event) ? notify(n || {}) : false));
  ipcMain.handle('app:autostart', (event, on) => {
    if (!own(event)) return { supported: false, on: false };
    return typeof on === 'boolean' ? setAutostart(on) : autostartState();
  });
  ipcMain.handle('hotkeys:set', (event, cfg) => {
    if (!own(event) || !cfg || typeof cfg !== 'object') return { bad: [] };
    for (const k of ['mute', 'deafen']) if (k in cfg) HOTKEYS[k] = typeof cfg[k] === 'string' && ACCEL.test(cfg[k]) ? cfg[k] : '';
    if ('active' in cfg) HOTKEYS.active = Boolean(cfg.active);
    applyHotkeys();
    return { bad: HOTKEYS.bad };
  });
  ipcMain.handle('win:prefs', (event) => (own(event) ? { close: WINPREFS.close, tray: Boolean(tray) } : null));
  ipcMain.handle('win:set-close', (event, mode) => {
    if (!own(event) || (mode !== 'tray' && mode !== 'quit')) return false;
    WINPREFS.close = mode;
    saveWinPrefs();
    return true;
  });
  ipcMain.handle('app:is-shown', (event) => (own(event) ? Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) : false));
  ipcMain.handle('app:take-invite', (event) => {
    if (!own(event)) return null;
    const inv = pendingInvite;
    pendingInvite = null;
    return inv;
  });
  // Обновления проверяет только основной профиль (второй профиль — для проверки на одном ПК).
  if (PROFILE === 'main' && (app.isPackaged || process.env.SOM_UPDATE_URL)) updater.start(VERSION, (st) => sendToWindows('update:state', st));
  if (process.platform === 'win32') app.setAppUserModelId(AUMID);
  ensureStartShortcut();
  startCore();
  createTray();
  setTimeout(() => library.dropPetFiles(), 5000); // модели убранного 3D-персонажа
  createWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (core.proc) { try { core.proc.stdin.end(); } catch { /* уже */ } }
  runCleanup();
});

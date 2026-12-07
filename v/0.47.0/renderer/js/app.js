import { showMenu, showPicker, showEmoji, showEmojiPicker, closePopup, voiceEl, fmtSec, makeWave, showPanel } from './msgtools.js';
import { startCircle, cameraError, CIRCLE_MAX } from './circle.js';
import { startCapture, encodeOgg, waveOf } from './voice.js';
import { openAvatarEditor } from './avatar-editor.js';
import { THEMES } from './themes.js';
import { initGroupCall, onSignal as onGroupSignal, current as groupCall, leave as leaveGroupCall, roomOf, roomPeople, join as joinGroupCall, ICON_MUTE, ICON_DEAF, overlayPeople, active as gcallActive, sendGroupData } from './gcall.js';
import { initMediaView, openMedia, refreshMedia, viewerMid, mediaBar, registerMedia } from './mediaview.js';
import { initSharedBrowser, onSignal as onSbSignal, onChatChange as sbChatChange, current as sbCurrent, close as sbClose, active as sbActive } from './sharedbrowser.js';
import { initLock, isLocked, quietRing, renderLockSettings } from './lock.js';
import { initGameLib, installedNames } from './gamelib.js';
import { initOwnBrowser, hideOwnBrowser } from './ownbrowser.js';
import { initSchedule, refresh as schedRefresh, onScheduled } from './schedule.js';
import { initResources, renderRes, startResUsage, stopResUsage, gameQuiet } from './resources.js';
import { renderCodecs } from './codecs.js';
import { initCall, startCall, onSignal, onPresence, render as renderCall, audioPrefs, openMic, levelDb, applyDevices, micError, sinkFor, RINGS, ringId, previewRing, setPtt, armPtt, holdMic, camPrefs, camConstraints, callState, pttIsDown, applyVolumes, screenPrefs, activeMic, sendCallData, decline as declineCall } from './call.js';
import { play as playSound, soundPrefs, SOUND_KINDS, keyFromEvent } from './sounds.js';
import { playIntro, introPrefs } from './intro.js';
import { initStickers, openStickerPicker, stickerMsgEl, saveSticker, packCardEl } from './stickers.js';
import { initMusic, receiveSong, receivePlaylist, updateCall as updateMusicCall } from './music-center.js';
import { initSoundboard, openSoundboard } from './soundboard.js';
import { initGameInvite, openGameInvite, gameCardEl, isAnswer, newAnswers } from './gameinvite.js';
import { initBackup, onBackupEvent } from './backup.js';
import { FRAMES, PATTERNS, EFFECTS, putFrame, patternUrl, decorPrefs, applyDecor, initDecor, burstFor } from './decor.js';
import { initHome, showHome, refreshHome, rememberNews } from './home.js';
import { pack as packMusic, unpack as unpackMusic, carrierJpeg, prepareMusic, musicRow, initProfileMusic, stopProfileMusic, fmtDur as fmtMusic } from './pmusic.js';
import { initRadio, duck as radioDuck, holdForRecording, applyOutput as radioOutput, radioReport, onTogether, radioPeerJoined, radioPeerLeft, radioCallEnded, radioPlaying } from './radio.js';

// Som — окно. Ключей здесь нет: всё шифрование, сеть и хранение в ядре.
// Любой текст от друзей выводится только через textContent.

const $ = (id) => document.getElementById(id);

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

// ---------- Состояние ----------
const S = {
  compose: null, // { mode: 'reply' | 'edit', m }
  me: null,
  net: null,
  profile: 'main',
  friends: [],
  current: null,
  history: new Map(), // id друга → сообщения
  sending: false,
  typing: new Map(), // id друга → до какого времени показывать «печатает…»
  typingSent: 0,
  groups: [], // групповые чаты (из ядра)
};

// ---------- Вызовы ядра ----------
async function call(cmd, args) {
  const r = await window.som.call(cmd, args);
  if (!r || !r.ok) throw new Error(r?.error || 'ядро не ответило');
  return r.result;
}

// ---------- Тема ----------
function readTheme() {
  try { return localStorage.getItem('som.theme') || 'graphite'; } catch { return 'graphite'; }
}
function applyTheme(t) {
  const th = THEMES.find((x) => x.id === t) || THEMES[0];
  document.documentElement.dataset.theme = th.id;
  document.documentElement.dataset.scheme = th.scheme;
  try { localStorage.setItem('som.theme', th.id); } catch { /* без памяти — не страшно */ }
  for (const b of document.querySelectorAll('[data-theme-pick]')) b.setAttribute('aria-pressed', String(b.dataset.themePick === th.id));
  // Рисунок фона берёт цвет из темы.
  if (document.getElementById('messages')) { applyDecor(); if ($('settingsDlg')?.open) renderDecor(); }
}
// ---------- Оформление: «Графон» или «Строгое» ----------
const UI_HINT = {
  rich: 'За окном медленно гуляют блики света сквозь воду в цвет темы, панели объёмные, кнопки и выбранное подсвечиваются. Вода стоит, когда Som свёрнут, идёт игра или открыто окно поверх.',
  plain: 'Спокойное плоское оформление без фона и свечения — как раньше.',
};
function applyUiMode(mode) {
  const m = mode === 'plain' ? 'plain' : 'rich';
  document.documentElement.dataset.ui = m;
  try { localStorage.setItem('som.ui', m); } catch { /* без памяти — не страшно */ }
  for (const b of document.querySelectorAll('#uiMode button')) b.setAttribute('aria-pressed', String(b.dataset.ui === m));
  if ($('uiModeHint')) $('uiModeHint').textContent = UI_HINT[m];
}
function renderThemeGrid() {
  const cur = readTheme();
  $('themeGrid').replaceChildren(...THEMES.map((th) => {
    const prev = h('div', { class: 'theme-prev', 'aria-hidden': 'true' },
      h('i', { class: 'tp-side' }), h('i', { class: 'tp-main' }, h('i', { class: 'tp-b1' }), h('i', { class: 'tp-b2' }), h('i', { class: 'tp-acc' })));
    prev.style.background = th.bg;
    prev.querySelector('.tp-side').style.background = th.side;
    prev.querySelector('.tp-b1').style.background = th.theirs;
    prev.querySelector('.tp-b2').style.background = th.mine;
    prev.querySelector('.tp-acc').style.background = th.accent;
    return h('button', { type: 'button', class: 'theme-card', dataset: { themePick: th.id }, 'aria-pressed': String(th.id === cur), title: th.scheme === 'light' ? 'Светлая' : 'Тёмная', onclick: () => applyTheme(th.id) },
      prev, h('span', { text: th.name }));
  }));
}
// Масштаб интерфейса — для больших экранов (2K, 4K), где всё мелкое.
const ZOOMS = [80, 90, 100, 110, 125, 150];
function readZoom() {
  try { const z = Number(localStorage.getItem('som.zoom')); return ZOOMS.includes(z) ? z : 100; } catch { return 100; }
}
function applyZoom(z) {
  const v = ZOOMS.includes(z) ? z : 100;
  try { localStorage.setItem('som.zoom', String(v)); } catch { /* не страшно */ }
  window.som.setZoom?.(v / 100);
  for (const b of document.querySelectorAll('[data-zoom]')) b.setAttribute('aria-pressed', String(Number(b.dataset.zoom) === v));
}

// ---------- Мелочи ----------
const PALETTE = ['#c9b38a', '#9fb7a4', '#a9b6c8', '#c7a3a0', '#b7aacb', '#c4bd8e', '#9ec1c4', '#c8a98a'];
function colorFor(id) {
  let n = 0;
  for (const ch of String(id)) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[n % PALETTE.length];
}
function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  const s = parts.length > 1 ? parts[0][0] + parts[1][0] : [...(parts[0] || '?')][0];
  return s.toUpperCase();
}
// Фото друзей и своё: грузим из ядра один раз на версию.
const avatarCache = new Map();
function avatarUrl(key, v) {
  const k = `${key}:${v}`;
  if (!avatarCache.has(k)) {
    avatarCache.set(k, call('avatar', { id: key }).then((r) => (r.data ? blobUrl(r.data, 'image/jpeg') : null)).catch(() => null));
  }
  return avatarCache.get(k);
}
// Анимация и баннер: тоже из ядра, ключ — id файла (меняется при каждой замене).
const mediaCache = new Map();
function mediaUrl(key, kind, fid) {
  const k = `${key}:${kind}:${fid}`;
  if (!mediaCache.has(k)) {
    mediaCache.set(k, call('media', { id: key, kind }).then((r) => (r.data ? blobUrl(r.data, r.mime || 'application/octet-stream') : null)).catch(() => null));
  }
  return mediaCache.get(k);
}
// Баннер может нести музыку профиля (см. pmusic.js): разбираем файл один раз на версию.
// → { url: картинка или null (подложка), music: { url, name, dur } или null, jpeg, audio, meta } — байты для редактора.
const bannerCache = new Map();
function bannerParts(key, fid) {
  const k = `${key}:${fid}`;
  if (!bannerCache.has(k)) {
    bannerCache.set(k, call('media', { id: key, kind: 'banner' }).then((r) => {
      if (!r.data) return null;
      const bin = atob(r.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const u = unpackMusic(bytes);
      const carrier = Boolean(u.meta?.carrier);
      return {
        url: carrier ? null : URL.createObjectURL(new Blob([u.jpeg], { type: 'image/jpeg' })),
        music: u.audio ? { url: URL.createObjectURL(new Blob([u.audio], { type: 'audio/ogg' })), name: u.meta.name, dur: u.meta.dur } : null,
        jpeg: carrier ? null : u.jpeg, audio: u.audio, meta: u.meta,
      };
    }).catch(() => null));
  }
  return bannerCache.get(k);
}
// Музыка профиля своим полем (новое ядро): файл `music` (Ogg Opus), название и длительность — в профиле.
// Старый вид — внутри баннера (bannerParts) — по-прежнему читается.
const musicCache = new Map();
const hasMusicField = (p) => Boolean(p) && Object.hasOwn(p, 'music');
function fieldMusic(key, p) {
  if (!p?.music) return Promise.resolve(null);
  const k = `${key}:${p.music}`;
  if (!musicCache.has(k)) {
    musicCache.set(k, call('media', { id: key, kind: 'music' }).then((r) => {
      if (!r.data) { musicCache.delete(k); return null; }
      const bin = atob(r.data);
      const audio = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) audio[i] = bin.charCodeAt(i);
      const name = String(p.musicName || 'Музыка').replace(/[\u0000-\u001f]/g, '').slice(0, 80) || 'Музыка';
      const dur = Math.max(0, Math.min(305, Number(p.musicDur) || 0));
      return { url: URL.createObjectURL(new Blob([audio], { type: 'audio/ogg' })), name, dur, audio };
    }).catch(() => { musicCache.delete(k); return null; }));
  }
  return musicCache.get(k);
}
function noAnim() {
  try { return localStorage.getItem('som.noAnim') === '1'; } catch { return false; }
}
function startAnim(el) {
  const a = el?._anim;
  if (!a || el.querySelector('video')) return;
  const v = h('video', { 'aria-hidden': 'true' });
  v.muted = true;
  v.loop = true;
  v.playsInline = true;
  // У WebM из MediaRecorder нет длительности — подстрахуем повтор вручную.
  v.addEventListener('ended', () => { v.currentTime = 0; v.play().catch(() => {}); });
  const dot = el.querySelector('.dot');
  el.insertBefore(v, dot);
  (a.url ? Promise.resolve(a.url) : mediaUrl(a.key, 'anim', a.fid)).then((u) => {
    if (!u || !v.isConnected) { v.remove(); return; }
    v.src = u;
    v.play().catch(() => {});
  });
}
function stopAnim(el) {
  if (el?._anim && !el._anim.always && !el._anim.talking) el.querySelector('video')?.remove();
}
// В звонке гифка-аватар оживает, пока человек говорит (плитки помечают это атрибутом data-talk).
const talkAnimOn = () => { try { return localStorage.getItem('som.talkAnim') !== '0'; } catch { return true; } };
function watchTalk() {
  const apply = (tile) => {
    const on = tile.dataset.talk === '1' && talkAnimOn();
    for (const av of tile.querySelectorAll('.avatar')) {
      if (!av._anim) continue;
      av._anim.talking = on;
      if (on) startAnim(av); else stopAnim(av);
    }
  };
  new MutationObserver((list) => { for (const m of list) apply(m.target); })
    .observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-talk'] });
}
/** Наведение на строку целиком тоже оживляет аватар. */
function hoverAnim(host, av) {
  if (!av._anim) return;
  host.addEventListener('mouseenter', () => startAnim(av));
  host.addEventListener('mouseleave', () => stopAnim(av));
}
function avatar(id, name, { size = '', online = null, presence, avatarV = 0, color = '', self = false, img = null, anim = null, animUrl = null, always = false, frame = '' } = {}) {
  const el = h('div', { class: `avatar ${size}`.trim(), 'aria-hidden': 'true', text: initials(name) });
  putFrame(el, frame);
  el.style.background = color || colorFor(id); // стили через CSSOM разрешены политикой
  const put = (u) => { if (u) { const im = h('img', { alt: '' }); im.src = u; el.insertBefore(im, el.querySelector('video, .dot')); } };
  if (img) put(img);
  else if (avatarV > 0) avatarUrl(self ? 'me' : id, avatarV).then(put);
  const p = presence ?? (online === null ? null : online ? 'online' : 'offline');
  if (p) el.append(h('span', { class: 'dot', dataset: { p } }));
  if ((anim || animUrl) && !noAnim()) {
    el._anim = { key: self ? 'me' : id, fid: anim, url: animUrl, always };
    el.dataset.anim = '1';
    if (always) startAnim(el);
    else { el.addEventListener('mouseenter', () => startAnim(el)); el.addEventListener('mouseleave', () => stopAnim(el)); }
  }
  return el;
}
function friendAvatar(f, size = '') {
  // Фото и рамка — и у тех, кто ещё не друг (их присылают с заявкой и в группах); анимация — только у друзей.
  return avatar(f.id, f.name, { size, presence: f.state === 'friend' ? f.presence : null, avatarV: f.avatarV, color: f.color, anim: f.state === 'friend' ? f.anim : null, frame: f.frame || '' });
}
function meAvatar(size = '', withDot = true) {
  const me = S.me || {};
  return avatar(me.id || 'me', me.name, { size, presence: withDot ? me.effective : null, avatarV: me.avatarV, color: me.color, self: true, anim: me.anim, frame: me.frame });
}
const PRESENCE = { online: 'в сети', away: 'не на месте', dnd: 'не беспокоить', invisible: 'невидимка', offline: 'не в сети' };

const fmtTime = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const fmtDay = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });
const fmtDayYear = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
function dayLabel(ms) {
  const d = new Date(ms);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const that = new Date(d); that.setHours(0, 0, 0, 0);
  const diff = Math.round((today - that) / 86400000);
  if (diff === 0) return 'Сегодня';
  if (diff === 1) return 'Вчера';
  return (d.getFullYear() === today.getFullYear() ? fmtDay : fmtDayYear).format(d);
}
function shortWhen(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return dayLabel(ms) === 'Сегодня' ? fmtTime.format(d) : dayLabel(ms);
}
/** Свой статус со значком; истёкший не показываем. */
function statusOf(p) {
  if (p.statusUntil && p.statusUntil <= Date.now()) return '';
  return [p.statusEmoji, p.statusText].filter(Boolean).join(' ');
}
function fmtDur(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 1) return 'только начал';
  if (m < 60) return `${m} мин`;
  return `${Math.floor(m / 60)} ч ${m % 60} мин`;
}
const gameOf = (f) => (f.online && f.activity?.game ? f.activity.game : '');
/** «Был в сети» — с точностью до часа. */
function seenAgo(ms) {
  const d = Date.now() - ms;
  if (d < 3600000) return 'меньше часа назад';
  if (d < 12 * 3600000) return `${Math.floor(d / 3600000)} ч назад`;
  const day = dayLabel(ms);
  return day === 'Сегодня' ? `сегодня около ${new Date(ms).getHours()} ч` : day === 'Вчера' ? 'вчера' : day;
}
function seenText(f) {
  const st = statusOf(f);
  if (f.online) {
    const g = gameOf(f);
    const p = g ? `играет в ${g}` : PRESENCE[f.presence] || 'в сети';
    return st ? `${p} · ${st}` : p;
  }
  if (!f.lastSeen) return 'не в сети';
  return `последний раз в сети ${seenAgo(f.lastSeen)}`;
}
const STATUS = { queued: 'в очереди', sent: 'отправлено', delivered: 'доставлено', read: 'прочитано', failed: 'не отправлено' };
const STATUS_ORDER = { queued: 0, sent: 1, delivered: 2, read: 3 };
// Статус может прийти раньше ответа на send (ядро печатает события из других потоков между ответами) —
// тогда сообщения ещё нет в истории: запоминаем статус и ставим, когда сообщение появится.
const lateStatus = new Map();
function noteLateStatus(id, status) {
  const was = lateStatus.get(id);
  if (!was || status === 'failed' || (STATUS_ORDER[status] ?? 0) > (STATUS_ORDER[was] ?? 0)) lateStatus.set(id, status);
  while (lateStatus.size > 200) lateStatus.delete(lateStatus.keys().next().value);
}
function withLateStatus(m) {
  const s = m && lateStatus.get(m.id);
  if (!s) return m;
  lateStatus.delete(m.id);
  if (s === 'failed' || (STATUS_ORDER[s] ?? 0) > (STATUS_ORDER[m.status] ?? 0)) m.status = s;
  return m;
}
const isTyping = (id) => (S.typing.get(id) || 0) > Date.now();

function fmtSize(n) {
  if (n < 1024) return `${n} Б`;
  const units = ['КБ', 'МБ', 'ГБ'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v < 10 ? v.toFixed(1).replace('.', ',') : Math.round(v)} ${units[i]}`;
}
function msgPreview(m) {
  if (m.deleted) return 'Сообщение удалено';
  if (m.game) return `🎮 Приглашение в «${m.game.name}»`;
  if (m.file?.voice?.circle) return 'Видеосообщение';
  if (m.file?.voice) return 'Голосовое сообщение';
  if (m.file?.sticker) return 'Стикер';
  if (m.file && /\.sompack$/i.test(m.file.name)) return `Набор стикеров «${m.file.name.slice(0, -8)}»`;
  if (m.file) return m.file.mime.startsWith('image/') ? 'Фото' : `Файл: ${m.file.name}`;
  return m.text;
}

// ---------- Сведения для отчёта (на этом ПК; переписки и ключей здесь нет) ----------
const DIAG = (() => {
  try { const d = JSON.parse(localStorage.getItem('som.diag') || '{}'); return { calls: d.calls || [], ns: d.ns || null, errors: d.errors || [] }; } catch { return { calls: [], ns: null, errors: [] }; }
})();
function saveDiag() {
  try { localStorage.setItem('som.diag', JSON.stringify(DIAG)); } catch { /* без памяти — отчёт будет короче */ }
}
function diagError(text) {
  DIAG.errors.push({ at: Date.now(), text: String(text).slice(0, 300) });
  if (DIAG.errors.length > 30) DIAG.errors.splice(0, DIAG.errors.length - 30);
  saveDiag();
}
window.addEventListener('error', (e) => diagError(`окно: ${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})`));
window.addEventListener('unhandledrejection', (e) => diagError(`окно: ${e.reason?.message || e.reason}`));

function toast(text, kind = '', ms = 0) {
  const life = ms || (kind === 'bad' ? 7000 : 4500);
  // Та же подсказка уже на экране (щёлкнули несколько раз) — не копим стопку, а продлеваем её.
  const same = [...$('toasts').children].find((x) => x.textContent === text && x.dataset.kind === kind);
  if (same) { clearTimeout(same._t); same._t = setTimeout(() => same.remove(), life); return; }
  if (kind === 'bad') diagError(text);
  const el = h('div', { class: 'toast', dataset: { kind }, text });
  $('toasts').append(el);
  el._t = setTimeout(() => el.remove(), life);
}

function show(id) {
  for (const v of ['boot', 'welcome', 'shell']) $(v).hidden = v !== id;
}

// ---------- Знакомство ----------
function setupWelcome() {
  $('welcomeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('welcomeName').value.trim();
    if (!name) return;
    $('welcomeGo').disabled = true;
    $('welcomeError').hidden = true;
    try {
      S.me = await call('create_profile', { name });
      $('welcomeCode').textContent = S.me.code;
      $('welcomeStart').hidden = true;
      $('welcomeDone').hidden = false;
      $('welcomeEnter').focus();
    } catch (err) {
      $('welcomeError').textContent = `Не получилось: ${err.message}`;
      $('welcomeError').hidden = false;
    } finally {
      $('welcomeGo').disabled = false;
    }
  });
  $('welcomeInvite').addEventListener('click', openInvite);
  $('welcomeEnter').addEventListener('click', enterShell);
  initBackup({
    toast, call,
    me: () => S.me,
    // Профиль перенесён с другого ПК: сразу в Som, настройки (тема, размер) — как были там.
    onRestored: async (me) => {
      S.me = me;
      applyTheme(readTheme());
      applyZoom(readZoom());
      await enterShell();
      toast(`Профиль «${me?.name || ''}» перенесён. Устройства звука и камеры выберите заново в настройках — они у этого ПК свои.`, 'ok', 9000);
    },
  });
}

// ---------- Основное окно ----------
async function enterShell() {
  show('shell');
  renderMe();
  renderBanner();
  S.friends = await call('friends').catch(() => []);
  S.history.set(SAVED.id, await call('saved').catch(() => []));
  S.groups = await call('groups').catch(() => []);
  renderFriends();
  renderChat();
  birthdayReminders();
  // Som открыли щелчком по ссылке som://add/… — сразу показываем, кого добавляем.
  const inv = S.pendingInvite || await window.som.takeInvite();
  S.pendingInvite = null;
  if (inv) openAdd(inv);
}

function renderMe() {
  const me = S.me;
  if (!me?.hasProfile) return;
  if (!S.current) refreshHome();
  $('meAvatar').replaceChildren(meAvatar('small'));
  $('meName').textContent = me.name;
  const st = statusOf(me);
  $('meCode').textContent = st || (me.effective && me.effective !== 'online' ? PRESENCE[me.effective] : me.code);
  $('meCode').classList.toggle('code', !st && (!me.effective || me.effective === 'online'));
}

function renderBanner() {
  const b = $('banner');
  const n = S.net;
  let text = '';
  if (!n?.address) text = 'Нет сети: Som не нашёл ни Radmin VPN, ни домашней сети. Друзья не смогут до вас достучаться. Как только сеть появится, Som подключится сам.';
  else if (!n.radmin) text = `Radmin VPN не найден. Som работает только внутри домашней сети (${n.address}). Чтобы друзья из других мест могли подключиться, включите Radmin VPN — Som переключится на него сам.`;
  else if (S.me && S.me.hasProfile && !S.me.listening) text = 'Som не может принимать подключения. Проверьте, разрешён ли он в брандмауэре Windows.';
  b.textContent = text;
  b.hidden = !text;
}

function friendRow(f) {
  const cur = S.current === f.id;
  const sub = f.state === 'outgoing' ? (f.requestDelivered ? 'заявка доставлена' : 'заявка ждёт отправки')
    : isTyping(f.id) ? 'печатает…'
    : f.last ? (f.last.dir === 'out' ? `Вы: ${f.last.text}` : f.last.text) : seenText(f);
  const side = h('div', { class: 'row-side' },
    f.last ? h('span', { class: 'row-time', text: shortWhen(f.last.at) }) : null,
    f.unread ? h('span', { class: 'badge', text: f.unread > 99 ? '99+' : String(f.unread) }) : null,
  );
  const av = friendAvatar(f);
  const row = h('button', { class: 'row', type: 'button', 'aria-current': cur ? 'true' : 'false', onclick: () => selectFriend(f.id), oncontextmenu: (e) => { e.preventDefault(); friendMenu(f, e.clientX, e.clientY); } },
    av,
    h('div', { class: 'row-main' }, h('div', { class: 'row-name', text: f.state === 'friend' && isBirthdayToday(f.birthday) ? `${f.name} 🎂` : f.name, title: f.state === 'friend' && isBirthdayToday(f.birthday) ? 'Сегодня день рождения' : null }), h('div', { class: 'row-sub', text: sub })),
    side,
  );
  hoverAnim(row, av);
  return row;
}

function requestCard(f) {
  const st = statusOf(f);
  return h('div', { class: 'req' },
    h('button', { class: 'req-top', type: 'button', title: `Профиль: ${f.name}`, onclick: () => openPerson(f) },
      friendAvatar(f),
      h('div', { class: 'row-main' }, h('div', { class: 'row-name', text: f.name }), h('div', { class: 'row-sub', text: st || `код ${f.code}` })),
    ),
    h('div', { class: 'req-actions' },
      h('button', { class: 'btn small primary', type: 'button', text: 'Принять', onclick: (e) => acceptRequest(f, e.currentTarget) }),
      h('button', { class: 'btn small', type: 'button', text: 'Отклонить', onclick: () => declineRequest(f) }),
    ),
  );
}

function renderFriends() {
  const list = $('friendList');
  const incoming = S.friends.filter((f) => f.state === 'incoming');
  const outgoing = S.friends.filter((f) => f.state === 'outgoing');
  const friends = S.friends.filter((f) => f.state === 'friend')
    .sort((a, b) => (b.last?.at || b.lastSeen || 0) - (a.last?.at || a.lastSeen || 0));
  renderFolders();
  const cur = FOLD.cur;
  const folder = FOLD.list.find((x) => x.id === cur);
  const inFolder = folder ? new Set(folder.members || []) : null;
  const archivedIds = new Set(FOLD.archived);
  const shown = friends.filter((f) => !inFolder || inFolder.has(f.id));
  const active = shown.filter((f) => !archivedIds.has(f.id));
  const groupsAll = [...S.groups].sort((a, b) => (b.last?.at || b.created || 0) - (a.last?.at || a.created || 0));
  const groupsShown = groupsAll.filter((g) => !inFolder || inFolder.has(`g:${g.id}`));
  const groupsActive = groupsShown.filter((g) => !archivedIds.has(`g:${g.id}`));
  const groupsArch = groupsShown.filter((g) => archivedIds.has(`g:${g.id}`));
  const archived = shown.filter((f) => archivedIds.has(f.id));
  const online = active.filter((f) => f.online);
  const offline = active.filter((f) => !f.online);
  const parts = [];
  if (!folder) parts.push(savedRow());
  if (incoming.length && !folder) parts.push(h('div', { class: 'group-title', text: `Заявки — ${incoming.length}` }), ...incoming.map(requestCard));
  if (groupsActive.length) parts.push(h('div', { class: 'group-title', text: `Группы — ${groupsActive.length}` }), ...groupsActive.flatMap(groupRow));
  if (online.length) parts.push(h('div', { class: 'group-title', text: `В сети — ${online.length}` }), ...online.map(friendRow));
  if (offline.length) parts.push(h('div', { class: 'group-title', text: `Не в сети — ${offline.length}` }), ...offline.map(friendRow));
  if (outgoing.length && !folder) parts.push(h('div', { class: 'group-title', text: 'Ждут ответа' }), ...outgoing.map(friendRow));
  if (archived.length || groupsArch.length) {
    const unreadA = archived.reduce((n, f) => n + (f.unread || 0), 0) + groupsArch.reduce((n, g) => n + (g.unread || 0), 0);
    const open = FOLD.archOpen;
    parts.push(h('button', { type: 'button', class: 'group-title arch-title', 'aria-expanded': String(open), onclick: () => { FOLD.archOpen = !open; renderFriends(); } },
      `${open ? '▾' : '▸'} Архив — ${archived.length + groupsArch.length}`, unreadA ? h('span', { class: 'badge', text: String(unreadA) }) : null));
    if (open) parts.push(...groupsArch.flatMap(groupRow), ...archived.map(friendRow));
  }
  if (folder && !shown.length && !groupsShown.length) parts.push(h('div', { class: 'side-empty', text: 'В этой папке пока никого. Правый щелчок по другу → «Папка…», или правый щелчок по названию папки.' }));
  if (!friends.length && !incoming.length && !outgoing.length) parts.push(h('div', { class: 'side-empty', text: 'Друзей пока нет. Нажмите «+», чтобы добавить.' }));
  list.replaceChildren(...parts);
  if (!S.current) refreshHome();
  const unread = friends.reduce((n, f) => n + (f.unread || 0), 0) + incoming.length + S.groups.reduce((n, g) => n + (g.unread || 0), 0);
  document.title = unread ? `(${unread}) Som` : (S.profile === 'main' ? 'Som' : `Som — профиль ${S.profile}`);
}

// «Избранное» — чат с самим собой: заметки и сохранённые сообщения, только на этом ПК.
const SAVED = { id: 'saved', name: 'Избранное', state: 'saved', color: '#7fa0a8' };
function currentFriend() {
  if (S.current === SAVED.id) return SAVED;
  if (S.current?.startsWith('g:')) {
    const g = S.groups.find((x) => `g:${x.id}` === S.current);
    return g ? groupView(g) : null;
  }
  return S.friends.find((f) => f.id === S.current) || null;
}
// ---------- Групповые чаты ----------
function groupView(g) {
  return {
    id: `g:${g.id}`, gid: g.id, state: 'group', name: g.name, avatarV: g.avatarV || 0, color: colorFor(g.id), members: g.members || [], isOwner: g.isOwner,
    unread: g.unread, pinned: g.pinned || [], last: g.last, groupState: g.state, invites: g.invites || [], online: (g.online || 0) > 0, onlineCount: g.online || 0,
  };
}
const groupById = (id) => S.groups.find((g) => `g:${g.id}` === id || g.id === id) || null;
function memberName(gid, id) {
  if (id === S.me?.id) return S.me?.name || 'Вы';
  return groupById(gid)?.members.find((m) => m.id === id)?.name || S.friends.find((f) => f.id === id)?.name || 'Участник';
}
function groupAvatar(g, size = '') {
  const gid = g.gid || g.id;
  const el = avatar(`g:${gid}`, g.name, { size, avatarV: g.avatarV, color: colorFor(gid) });
  el.classList.add('group-av');
  return el;
}
function plural(n, one, few, many) {
  const a = n % 10;
  const b = n % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
}
function groupStatus(gv) {
  if (gv.groupState === 'left') return 'Вы вышли из группы';
  if (gv.groupState === 'removed') return 'Вас удалили из группы';
  if (gv.groupState === 'deleted') return 'Группу удалил создатель';
  const typers = gv.members.filter((m) => !m.me && isTyping(`${gv.id}|${m.id}`)).map((m) => m.name);
  if (typers.length) return `${typers.join(', ')} ${typers.length > 1 ? 'печатают' : 'печатает'}…`;
  const n = gv.members.length;
  return `${n} ${plural(n, 'участник', 'участника', 'участников')} · ${gv.onlineCount + 1} в сети`;
}
function flagIc(deaf) {
  const i = h('span', { class: 'rp-flag', title: deaf ? 'Звук выключен' : 'Микрофон выключен' });
  i.innerHTML = deaf ? ICON_DEAF : ICON_MUTE; // постоянная разметка значка
  return i;
}
function groupRow(g) {
  const gv = groupView(g);
  const typers = gv.members.filter((m) => !m.me && isTyping(`${gv.id}|${m.id}`));
  const room = gv.groupState ? null : roomOf(gv.gid);
  const inCall = groupCall()?.gid === gv.gid;
  const sub = gv.groupState ? groupStatus(gv)
    : inCall ? 'Вы в голосовой'
    : room ? `🔊 В голосовой · ${room.people.size} ${plural(room.people.size, 'человек', 'человека', 'человек')}`
    : typers.length ? `${typers[0].name} печатает…`
    : gv.last ? `${gv.last.dir === 'out' ? 'Вы' : gv.last.from || ''}: ${gv.last.text}` : `${gv.members.length} ${plural(gv.members.length, 'участник', 'участника', 'участников')}`;
  const people = gv.groupState ? [] : roomPeople(gv.gid);
  // Голосовая комната: кто в ней — прямо под группой, как в Discord. Щелчок — зайти.
  const roomEl = people.length ? h('div', { class: 'room-people', role: 'group', 'aria-label': `Голосовая комната «${gv.name}»` }, people.map((p) => {
    const f = S.friends.find((x) => x.id === p.id);
    const mem = gv.members.find((m) => m.id === p.id);
    const name = p.me ? (S.me?.name || 'Вы') : (f?.name || mem?.name || 'Участник');
    const av = p.me ? meAvatar('', false) : f ? avatar(f.id, f.name, { avatarV: f.avatarV, color: f.color, frame: f.frame }) : avatar(p.id, name, { color: mem?.color, avatarV: mem?.avatarV, frame: mem?.frame });
    return h('button', {
      type: 'button', class: `room-person${p.me ? ' me' : ''}`, dataset: { gid: gv.gid, id: p.id, talk: '0' },
      title: inCall ? `${name} в голосовой` : `${name} в голосовой — зайти`,
      onclick: () => { if (inCall) selectFriend(gv.id); else joinGroupCall(gv.gid); },
    }, av, h('span', { class: 'rp-name', text: name }), p.deafened || p.muted ? flagIc(p.deafened) : null);
  })) : null;
  const row = h('button', { class: `row group-row${gv.groupState ? ' gone' : ''}`, type: 'button', 'aria-current': S.current === gv.id ? 'true' : 'false', onclick: () => selectFriend(gv.id), oncontextmenu: (e) => { e.preventDefault(); friendMenu(gv, e.clientX, e.clientY); } },
    groupAvatar(gv),
    h('div', { class: 'row-main' }, h('div', { class: 'row-name', text: gv.name }), h('div', { class: `row-sub${room || inCall ? ' in-call' : ''}`, text: sub })),
    h('div', { class: 'row-side' },
      gv.last ? h('span', { class: 'row-time', text: shortWhen(gv.last.at) }) : null,
      gv.unread ? h('span', { class: 'badge', text: gv.unread > 99 ? '99+' : String(gv.unread) }) : null));
  return roomEl ? [row, roomEl] : [row];
}
function friendChecks(box, exclude = []) {
  const friends = S.friends.filter((f) => f.state === 'friend' && !exclude.includes(f.id)).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  box.replaceChildren(...(friends.length ? friends.map((f) => {
    const c = h('input', { type: 'checkbox', value: f.id });
    return h('label', { class: 'check fdlg-row' }, c, friendAvatar(f, 'small'), h('span', { text: f.name }));
  }) : [h('p', { class: 'hint', text: 'Некого добавить: все друзья уже здесь или друзей пока нет.' })]));
}
let newGroupPhoto = null;
function clearNewGroupPhoto() {
  if (newGroupPhoto) URL.revokeObjectURL(newGroupPhoto.url);
  newGroupPhoto = null;
  renderNewGroupPhoto();
}
function renderNewGroupPhoto() {
  const preview = avatar('', $('ngName').value, { size: 'big', img: newGroupPhoto?.url });
  preview.classList.add('group-av');
  $('ngAvatarPreview').replaceChildren(preview);
  $('ngAvatarRemove').hidden = !newGroupPhoto;
  $('ngAvatarPick').textContent = newGroupPhoto ? 'Заменить аватар' : 'Выбрать аватар';
}
async function setGroupPhoto(gid, data) {
  try { await call('group_set_avatar', { gid, avatar: data }); }
  catch (err) { toast(err.message, 'bad'); }
}
function wireGroupPhoto(prefix, dlg) {
  const fileInput = $(prefix + 'AvatarFile');
  $(prefix + 'AvatarPick').addEventListener('click', () => fileInput.click());
  $(prefix + 'AvatarRemove').addEventListener('click', () => {
    if (prefix === 'ng') clearNewGroupPhoto();
    else setGroupPhoto(dlg.dataset.gid, '');
  });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    const gid = dlg.dataset.gid;
    try {
      const photo = await openAvatarEditor(file, 'group');
      if (!photo) return;
      if (prefix === 'ng' && dlg.open) {
        if (newGroupPhoto) URL.revokeObjectURL(newGroupPhoto.url);
        newGroupPhoto = photo;
        renderNewGroupPhoto();
      } else {
        URL.revokeObjectURL(photo.url);
        if (dlg.open && gid && dlg.dataset.gid === gid) await setGroupPhoto(gid, photo.b64);
      }
    } catch (err) { toast(err.message, 'bad'); }
  });
}
function openNewGroup() {
  $('ngName').value = '';
  clearNewGroupPhoto();
  friendChecks($('ngList'));
  $('ngNote').hidden = true;
  $('newGroupDlg').showModal();
  $('ngName').focus();
}
async function createGroup() {
  if ($('ngCreate').disabled) return;
  const name = $('ngName').value.trim();
  const members = [...$('ngList').querySelectorAll('input:checked')].map((b) => b.value);
  const note = (t) => { $('ngNote').textContent = t; $('ngNote').dataset.kind = 'bad'; $('ngNote').hidden = false; };
  if (!name) { note('Назовите группу.'); $('ngName').focus(); return; }
  if (!members.length) { note('Отметьте хотя бы одного друга.'); return; }
  $('ngCreate').disabled = true;
  try {
    const g = await call('group_create', { name, members, avatar: newGroupPhoto?.b64 || '' });
    S.groups = [...S.groups.filter((x) => x.id !== g.id), g];
    $('newGroupDlg').close();
    selectFriend(`g:${g.id}`);
    toast('Группа создана. Друзья войдут в неё, как только будут в сети.', 'ok');
  } catch (err) { note(err.message); } finally { $('ngCreate').disabled = false; }
}
function openGroupInfo() {
  const gv = currentFriend();
  if (gv?.state !== 'group') return;
  const dlg = $('groupDlg');
  dlg.dataset.gid = gv.gid;
  fillGroupAdd(gv);
  renderGroupInfo();
  dlg.showModal();
}
function renderGroupInfo() {
  const dlg = $('groupDlg');
  const g = groupById(dlg.dataset.gid);
  if (!g) { if (dlg.open) dlg.close(); return; }
  const gv = groupView(g);
  const active = !gv.groupState;
  $('gdTitle').textContent = gv.name;
  $('gdSub').textContent = groupStatus(gv);
  $('gdAvatarPreview').replaceChildren(groupAvatar(gv, 'big'));
  $('gdAvatarPick').hidden = !gv.isOwner || !active;
  $('gdAvatarPick').textContent = gv.avatarV ? 'Заменить аватар' : 'Выбрать аватар';
  $('gdAvatarRemove').hidden = !gv.isOwner || !active || !gv.avatarV;
  $('gdRenameRow').hidden = !gv.isOwner || !active;
  if (document.activeElement !== $('gdName')) $('gdName').value = gv.name;
  $('gdMembers').replaceChildren(...gv.members.map((m) => {
    const f = S.friends.find((x) => x.id === m.id);
    const av = m.me ? meAvatar('small') : f ? friendAvatar(f, 'small') : avatar(m.id, m.name, { size: 'small', presence: m.online ? 'online' : 'offline', color: m.color, avatarV: m.avatarV, frame: m.frame });
    // Щелчок по участнику — его профиль (и у тех, кто не в друзьях).
    if (!m.me) { av.classList.add('clickable'); av.title = `Профиль: ${m.name}`; av.addEventListener('click', () => (f?.state === 'friend' ? openPerson(f) : openPerson(f && f.state !== 'member' ? f : memberPerson(m)))); }
    return h('div', { class: 'gd-member' }, av,
      h('div', { class: 'row-main' }, h('div', { class: 'row-name', text: m.me ? `${m.name} (вы)` : m.name }),
        h('div', { class: 'row-sub', text: [m.owner ? 'создатель' : '', m.me ? '' : m.online ? 'в сети' : 'не в сети', !m.me && !m.friend ? 'не в друзьях' : ''].filter(Boolean).join(' · ') })),
      gv.isOwner && !m.me && active ? h('button', { type: 'button', class: 'btn small ghost', text: 'Убрать', onclick: () => groupRemove(gv.gid, m) }) : null);
  }));
  $('gdInvites').hidden = !gv.invites.length;
  $('gdInvites').textContent = gv.invites.length ? `Приглашены, войдут, когда будут в сети: ${gv.invites.join(', ')}` : '';
  $('gdAddSec').hidden = !gv.isOwner || !active;
  $('gdLeave').textContent = active ? 'Выйти из группы' : 'Убрать из списка';
  $('gdDelete').hidden = !(gv.isOwner && active);
  $('gdOwnerHint').hidden = !(gv.isOwner && active);
}
function fillGroupAdd(gv) {
  friendChecks($('gdAddList'), gv.members.map((m) => m.id));
  $('gdAddBtn').hidden = !$('gdAddList').querySelector('input');
}
async function groupRemove(gid, m) {
  try { await call('group_remove', { gid, member: m.id }); toast(`${m.name} больше не в группе.`); } catch (err) { toast(err.message, 'bad'); }
}
async function groupAddMembers() {
  const gid = $('groupDlg').dataset.gid;
  const members = [...$('gdAddList').querySelectorAll('input:checked')].map((b) => b.value);
  if (!members.length) return;
  try {
    const r = await call('group_add', { gid, members });
    toast(r.invited ? 'Приглашения отправлены — друзья войдут, как только будут в сети.' : 'Эти друзья уже в группе.', 'ok');
    const g = groupById(gid);
    if (g) fillGroupAdd(groupView(g));
  } catch (err) { toast(err.message, 'bad'); }
}
async function groupRename() {
  const gid = $('groupDlg').dataset.gid;
  try { await call('group_rename', { gid, name: $('gdName').value.trim() }); toast('Группа переименована.', 'ok'); } catch (err) { toast(err.message, 'bad'); }
}
async function groupLeave() {
  const gid = $('groupDlg').dataset.gid;
  const g = groupById(gid);
  if (!g) return;
  const active = !g.state;
  const sure = active ? await confirmBox(`Выйти из группы «${g.name}»?`, 'Переписка останется у остальных. Вернуть вас сможет только создатель группы.', 'Выйти') : true;
  if (!sure) return;
  try {
    await call('group_leave', { gid });
    $('groupDlg').close();
    if (!active) { S.groups = S.groups.filter((x) => x.id !== gid); if (S.current === `g:${gid}`) S.current = null; renderFriends(); renderChat(); }
  } catch (err) { toast(err.message, 'bad'); }
}
/** Создатель удаляет группу у всех. */
async function groupDelete(gid) {
  const g = groupById(gid);
  if (!g) return;
  const sure = await confirmBox(`Удалить группу «${g.name}» у всех?`, 'Переписка группы пропадёт у вас. У остальных группа останется в списке с пометкой «Группу удалил создатель» — писать в неё будет нельзя. Кто сейчас не в сети, узнает, когда появится.', 'Удалить группу');
  if (!sure) return;
  try {
    if (groupCall()?.gid === gid) leaveGroupCall();
    await call('group_delete', { gid });
    if ($('groupDlg').open) $('groupDlg').close();
    S.groups = S.groups.filter((x) => x.id !== gid);
    if (S.current === `g:${gid}`) S.current = null;
    renderFriends();
    renderChat();
    toast(`Группа «${g.name}» удалена.`, 'ok');
  } catch (err) { toast(err.message, 'bad'); }
}
/** Простое окно подтверждения. */
function confirmBox(title, text, ok) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'confirm-dlg' },
      h('h2', { text: title }), h('p', { class: 'hint', text }),
      h('div', { class: 'dlg-actions' },
        h('button', { type: 'button', class: 'btn', text: 'Отмена', onclick: () => done(false) }),
        h('button', { type: 'button', class: 'btn primary danger-fill', text: ok, onclick: () => done(true) })));
    const done = (v) => { try { dlg.close(); } catch { /* уже */ } dlg.remove(); resolve(v); };
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(false); });
    document.body.append(dlg);
    dlg.showModal();
  });
}
function addMenu() {
  const r = $('addFriendBtn').getBoundingClientRect();
  showMenu(r.left, r.bottom + 4, [
    { label: 'Добавить друга', onclick: () => openAdd() },
    { label: 'Новая группа', onclick: () => openNewGroup() },
  ]);
}
function savedAvatar(size = '') {
  const el = h('div', { class: `avatar ${size} saved-av`.trim(), 'aria-hidden': 'true' });
  el.innerHTML = '<svg class="ic" viewBox="0 0 24 24"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>';
  return el;
}

/** На главную: закрыть переписку (по значку Som слева вверху). */
function goHome() {
  hideOwnBrowser();
  if (S.compose) cancelCompose();
  closeSearch();
  closePopup();
  voiceLeaveChat();
  S.current = null;
  markHome(true);
  renderFriends();
  renderChat();
}
/** Значок Som слева отмечен выбранным, только когда на него нажали (и пока не открыли переписку). */
function markHome(on) {
  if (on) $('homeBtn').setAttribute('aria-current', 'true'); else $('homeBtn').removeAttribute('aria-current');
}

async function selectFriend(id) {
  hideOwnBrowser();
  markHome(false);
  if (S.current !== id) {
    if (S.compose) cancelCompose();
    closeSearch();
    closePopup();
    voiceLeaveChat();
  }
  S.current = id;
  renderFriends();
  const f = currentFriend();
  if (f?.state === 'friend') {
    try { S.history.set(id, await call('history', { id, limit: 500 })); } catch (err) { toast(`История: ${err.message}`, 'bad'); }
    if (f.unread && !isLocked()) call('read', { id }).catch(() => {});
  } else if (f?.state === 'saved') {
    try { S.history.set(SAVED.id, await call('saved')); } catch (err) { toast(`Избранное: ${err.message}`, 'bad'); }
  } else if (f?.state === 'group') {
    try { S.history.set(id, await call('history', { id, limit: 500 })); } catch (err) { toast(`История: ${err.message}`, 'bad'); }
    if (f.unread && !isLocked()) call('read', { id }).catch(() => {});
  }
  renderChat({ scroll: true });
  if (f?.state === 'friend' || f?.state === 'saved' || (f?.state === 'group' && !f.groupState)) $('composerInput').focus();
}

function renderChat({ scroll = false } = {}) {
  const f = currentFriend();
  if (!f) {
    S.current = null;
    $('chatView').hidden = true;
    showHome(true);
    renderCall();
    return;
  }
  showHome(false);
  $('chatView').hidden = false;
  const isSaved = f.state === 'saved';
  const isGroup = f.state === 'group';
  $('chatView').classList.toggle('is-saved', isSaved);
  $('chatView').classList.toggle('is-group', isGroup);
  $('chatAvatar').replaceChildren(isSaved ? savedAvatar('big') : isGroup ? groupAvatar(f, 'big') : friendAvatar(f, 'big'));
  $('chatName').textContent = f.name;
  const status = $('chatStatus');
  status.dataset.on = f.online ? '1' : '0';
  status.textContent = isSaved ? 'Заметки себе и сохранённые сообщения. Хранятся только на этом компьютере.'
    : isGroup ? groupStatus(f)
    : f.state === 'friend' ? (isTyping(f.id) ? 'печатает…' : seenText(f)) : f.state === 'outgoing' ? (f.requestDelivered ? 'заявка доставлена' : 'заявка ждёт отправки') : 'заявка в друзья';
  renderPinBar();
  const verify = $('chatVerify');
  verify.replaceChildren();
  if (f.groupCode) verify.append('Код чата', h('br'), h('b', { class: 'code', text: f.groupCode }));

  const isFriend = f.state === 'friend' || isSaved || isGroup;
  $('messages').hidden = !isFriend;
  $('composer').hidden = !isFriend || (isGroup && Boolean(f.groupState));
  showVoiceUi();
  $('composerNote').hidden = !isFriend;
  $('pendingPane').hidden = isFriend;
  if (S.schedFor !== f.id) { S.schedFor = f.id; schedRefresh(); }
  $('sendLaterBtn').hidden = isSaved;
  if (isFriend) {
    // Ленту перерисовываем целиком только при смене чата: иначе прервётся играющая музыка или видео.
    if (scroll || S.renderedFor !== f.id) renderMessages(f, scroll);
    $('composerNote').textContent = isSaved ? 'Видно только вам — друзьям отсюда ничего не уходит. Enter — сохранить.'
      : isGroup ? (f.groupState ? 'Писать в эту группу больше нельзя. В сведениях о группе её можно убрать из списка.' : f.onlineCount ? 'Сквозное шифрование. Enter — отправить.' : 'Сейчас никого из группы нет в сети — сообщения уйдут, как только кто-то появится.')
      : f.online ? 'Сквозное шифрование. Enter — отправить, Shift+Enter — новая строка.'
      : `${f.name} не в сети. Сообщения подождут и уйдут, как только ${f.name} появится в сети.`;
  } else {
    renderPending(f);
  }
  renderCall();
  sbChatChange();
}

function renderPending(f) {
  const actions = $('pendingActions');
  if (f.state === 'outgoing') {
    $('pendingTitle').textContent = `Заявка для ${f.name}`;
    $('pendingText').textContent = f.requestDelivered
      ? `Заявка доставлена. Как только ${f.name} её примет, здесь откроется чат. Код друга: ${f.code}.`
      : `Som стучится по адресу ${f.addr}. Заявка уйдёт, как только ${f.name} появится в сети, — держите Som открытым. Код друга: ${f.code}.`;
    actions.replaceChildren(h('button', { class: 'btn', type: 'button', text: 'Отменить заявку', onclick: () => declineRequest(f) }));
  } else {
    $('pendingTitle').textContent = `Заявка в друзья: ${f.name}`;
    $('pendingText').textContent = `Код друга: ${f.code}. Если сомневаетесь — спросите у него этот код голосом или в другом мессенджере.`;
    actions.replaceChildren(
      h('button', { class: 'btn primary', type: 'button', text: 'Принять', onclick: (e) => acceptRequest(f, e.currentTarget) }),
      h('button', { class: 'btn', type: 'button', text: 'Отклонить', onclick: () => declineRequest(f) }),
    );
  }
}

// ---------- Ссылки, упоминания, превью ----------
const URL_RE = /\bhttps?:\/\/[^\s<>"'«»]+/gi;
const trimUrl = (u) => u.replace(/[.,!?;:)\]}»…]+$/, '');
const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function mentions(text, name) {
  return Boolean(text && name && text.toLowerCase().includes(`@${name.toLowerCase()}`));
}
/** Текст сообщения: ссылки — кликабельные (открываются в браузере), @имя — подсвечено. Только textContent, без HTML. */
function richText(text) {
  const out = [];
  const cf = currentFriend();
  const names = [S.me?.name, ...(cf?.state === 'friend' ? [cf.name] : cf?.state === 'group' ? cf.members.filter((m) => !m.me).map((m) => m.name) : [])].filter(Boolean);
  const mentionRe = names.length ? new RegExp(`@(?:${names.map(escRe).join('|')})`, 'gi') : null;
  const plain = (t) => {
    if (!mentionRe || !t.includes('@')) { out.push(t); return; }
    let last = 0;
    for (const m of t.matchAll(mentionRe)) {
      if (m.index > last) out.push(t.slice(last, m.index));
      const me = S.me?.name && m[0].slice(1).toLowerCase() === S.me.name.toLowerCase();
      out.push(h('span', { class: `mention${me ? ' me' : ''}`, text: m[0] }));
      last = m.index + m[0].length;
    }
    if (last < t.length) out.push(t.slice(last));
  };
  let last = 0;
  for (const m of String(text || '').matchAll(URL_RE)) {
    const url = trimUrl(m[0]);
    if (m.index > last) plain(text.slice(last, m.index));
    out.push(h('a', { class: 'lnk', href: url, title: `${url}\nОткроется в браузере`, text: url, onclick: (e) => { e.preventDefault(); e.stopPropagation(); window.som.openLink(url); } }));
    last = m.index + url.length;
  }
  if (last < String(text || '').length) plain(text.slice(last));
  return out;
}
// ---------- Карточка игры из Steam ----------
const STEAM_SCORE = ['', 'Крайне отрицательные', 'Очень отрицательные', 'Отрицательные', 'В основном отрицательные', 'Смешанные', 'В основном положительные', 'Положительные', 'Очень положительные', 'Крайне положительные'];
let steamHere = null;
const hasSteam = () => (steamHere ??= window.som.games.steamInstalled().catch(() => false));
const GAMEPAD = () => { const i = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); i.setAttribute('viewBox', '0 0 24 24'); i.setAttribute('class', 'ic'); i.setAttribute('aria-hidden', 'true'); i.innerHTML = '<path d="M6 11h4M8 9v4"/><circle cx="15.5" cy="10.5" r="0.9"/><circle cx="17.5" cy="13" r="0.9"/><path d="M7.5 6h9a5 5 0 0 1 4.9 6l-.8 4a2.6 2.6 0 0 1-4.6 1.1L14.5 15h-5l-1.5 2.1A2.6 2.6 0 0 1 3.4 16l-.8-4a5 5 0 0 1 4.9-6z"/>'; return i; };
function steamCard(l) {
  const g = l.steam;
  const open = (e) => { e.stopPropagation(); window.som.games.steamStore(g.app); };
  const rev = g.reviews >= 10 && g.score ? h('span', { class: 'sc-rev', dataset: { tone: g.score >= 6 ? 'good' : g.score === 5 ? 'mixed' : 'bad' }, title: `${g.reviews.toLocaleString('ru-RU')} обзоров в Steam`, text: `${STEAM_SCORE[g.score]} · ${g.pct}%` })
    : g.reviews ? h('span', { class: 'sc-rev', text: `${g.reviews} ${plural(g.reviews, 'обзор', 'обзора', 'обзоров')}` }) : null;
  const date = g.soon ? h('span', { class: 'sc-date', text: /\d/.test(g.release || '') ? `Выйдет: ${g.release}` : 'Скоро выйдет' }) : g.release ? h('span', { class: 'sc-date', text: g.release }) : null;
  const price = g.free ? h('span', { class: 'sc-price' }, h('b', { text: 'Бесплатно' }))
    : g.price ? h('span', { class: 'sc-price' },
      g.discount ? h('span', { class: 'sc-off', text: `−${g.discount}%` }) : null,
      g.old ? h('s', { text: g.old }) : null,
      h('b', { text: g.price }))
    : g.soon ? null : h('span', { class: 'sc-price sc-na', text: 'Цены нет в вашем регионе' });
  const play = h('button', { type: 'button', class: 'btn small sc-play', hidden: true, text: 'Играть', title: 'Запустить в Steam (если игры нет — Steam предложит установить или купить)', onclick: (e) => { e.stopPropagation(); window.som.games.steamRun(g.app); } });
  hasSteam().then((yes) => { play.hidden = !yes || g.kind === 'Саундтрек' || g.kind === 'Видео'; });
  const kind = g.kind ? (g.parent ? `${g.kind} к «${g.parent}»` : g.kind) : '';
  return h('div', { class: 'steam-card', title: `${l.url}` },
    l.img ? h('button', { type: 'button', class: 'sc-cover', onclick: open, title: 'Открыть в Steam' }, h('img', { alt: '', src: `data:image/jpeg;base64,${l.img}` })) : null,
    h('div', { class: 'sc-body' },
      h('div', { class: 'sc-top' }, h('span', { class: 'sc-logo' }, GAMEPAD(), 'Steam'), kind ? h('span', { class: 'sc-kind', text: kind }) : null),
      h('button', { type: 'button', class: 'sc-title', onclick: open, text: l.title }),
      l.desc ? h('span', { class: 'sc-desc', text: l.desc }) : null,
      rev || date ? h('div', { class: 'sc-meta' }, rev, date) : null,
      g.genres?.length || g.dev ? h('div', { class: 'sc-genres', text: [g.genres.join(', '), g.dev].filter(Boolean).join(' · ') }) : null,
      h('div', { class: 'sc-buy' }, price,
        h('span', { class: 'sc-btns' },
          h('button', { type: 'button', class: 'btn small primary', text: 'Открыть в Steam', onclick: open }),
          play))));
}
function linkCard(l) {
  if (l.steam?.app) return steamCard(l);
  const card = h('button', { type: 'button', class: 'link-card', title: `${l.url}\nОткроется в браузере`, onclick: (e) => { e.stopPropagation(); window.som.openLink(l.url); } },
    l.img ? h('img', { alt: '', src: `data:image/jpeg;base64,${l.img}` }) : null,
    h('div', { class: 'lc-text' },
      l.site ? h('span', { class: 'lc-site', text: l.site }) : null,
      l.title ? h('b', { text: l.title }) : null,
      l.desc ? h('span', { class: 'lc-desc', text: l.desc }) : null));
  return card;
}
function linkPreviewOn() {
  try { return localStorage.getItem('som.linkPreview') !== '0'; } catch { return true; }
}
const LINK = { url: '', data: null, dismissed: '', seq: 0, timer: 0 };
function clearLinkBar() {
  LINK.url = '';
  LINK.data = null;
  LINK.dismissed = '';
  LINK.seq += 1;
  $('linkBar').hidden = true;
}
function showLinkBar(title, sub) {
  $('lbTitle').textContent = title || '';
  $('lbSite').textContent = sub || '';
  $('linkBar').hidden = false;
}
async function checkLink() {
  const text = $('composerInput').value;
  const m = text.match(URL_RE);
  const url = m ? trimUrl(m[0]) : '';
  if (!url) { if (LINK.url) clearLinkBar(); return; }
  if (!linkPreviewOn() || url === LINK.dismissed || url === LINK.url) return;
  LINK.url = url;
  LINK.data = null;
  const seq = ++LINK.seq;
  showLinkBar('Загружаю превью…', url);
  LINK.pending = window.som.linkPreview(url).catch(() => null);
  const v = await LINK.pending;
  if (seq !== LINK.seq) return;
  LINK.pending = null;
  LINK.data = v;
  const sub = v?.steam ? ['Steam', v.steam.free ? 'бесплатно' : v.steam.price, v.steam.reviews >= 10 && v.steam.score ? `${v.steam.pct}% положительных` : ''].filter(Boolean).join(' · ') : v?.site && v?.title ? v.site : url;
  if (v) showLinkBar(v.title || v.site, sub); else $('linkBar').hidden = true;
}
/** Отправляют сразу после вставки ссылки — подождать превью (не дольше 4 секунд). */
async function waitLinkPreview(text) {
  if (!linkPreviewOn()) return;
  const m = text.match(URL_RE);
  const url = m ? trimUrl(m[0]) : '';
  if (!url || url === LINK.dismissed || (LINK.url === url && !LINK.pending)) return;
  clearTimeout(LINK.timer);
  if (LINK.url !== url) checkLink();
  if (LINK.pending) await Promise.race([LINK.pending, new Promise((r) => { setTimeout(r, 4000); })]);
  await new Promise((r) => { setTimeout(r, 0); });
}
function linkForSend(text) {
  const d = LINK.data;
  return d && text.includes(d.url) && LINK.dismissed !== d.url ? d : undefined;
}

// @упоминания: подсказка имени, пока пишешь.
let mentionAt = -1;
function mentionCandidates() {
  const f = currentFriend();
  if (f?.state === 'group') return f.members.filter((m) => !m.me).map((m) => m.name);
  return f?.state === 'friend' ? [f.name] : [];
}
function checkMention() {
  const input = $('composerInput');
  const pop = $('mentionPop');
  const upto = input.value.slice(0, input.selectionStart);
  const m = /(^|\s)@([^\s@]{0,24})$/.exec(upto);
  const list = m ? mentionCandidates().filter((n) => n.toLowerCase().startsWith(m[2].toLowerCase())) : [];
  if (!list.length) { pop.hidden = true; mentionAt = -1; return; }
  mentionAt = upto.length - m[2].length - 1;
  pop.replaceChildren(...list.map((n, i) => h('button', { type: 'button', class: i === 0 ? 'on' : '', text: `@${n}`, onmousedown: (e) => { e.preventDefault(); pickMention(n); } })));
  pop.hidden = false;
}
function pickMention(name) {
  const input = $('composerInput');
  if (mentionAt < 0) return;
  const caret = input.selectionStart;
  input.value = `${input.value.slice(0, mentionAt)}@${name} ${input.value.slice(caret)}`;
  const pos = mentionAt + name.length + 2;
  input.setSelectionRange(pos, pos);
  $('mentionPop').hidden = true;
  mentionAt = -1;
  input.focus();
}

// ---------- Закреплённые и «Избранное» ----------
let pinIdx = 0;
function renderPinBar() {
  const f = currentFriend();
  const pins = f?.state === 'friend' ? f.pinned || [] : [];
  $('pinBar').hidden = !pins.length;
  if (!pins.length) return;
  if (pinIdx >= pins.length) pinIdx = 0;
  const p = pins[pinIdx];
  $('pinCount').textContent = pins.length > 1 ? `Закреплено · ${pinIdx + 1} из ${pins.length}` : 'Закреплено';
  $('pinText').textContent = p.text || '';
  $('pinBar').dataset.mid = p.id;
}
async function pinMsg(f, mid, on) {
  try {
    f.pinned = await call('pin', { id: f.id, mid, on });
    pinIdx = 0;
    renderPinBar();
    toast(on ? 'Закреплено — видно вам обоим.' : 'Откреплено.');
  } catch (err) { toast(err.message, 'bad'); }
}
function addSaved(m) {
  const list = S.history.get(SAVED.id) || [];
  S.history.set(SAVED.id, list);
  if (list.some((x) => x.id === m.id)) return;
  list.push(m);
  if (S.current === SAVED.id) appendMessage(SAVED, m);
  renderFriends();
}
async function saveToFavorites(f, m) {
  try {
    addSaved(await call('saved_add', { from: { id: f.id, mid: m.id } }));
    toast('Сохранено в «Избранное».', 'ok');
  } catch (err) { toast(err.message, 'bad'); }
}

// ---------- Громкость друга (правый щелчок по аватару) ----------
function volumePanel(f, x, y) {
  if (!f || f.state !== 'friend') return;
  const row = (label, get, set) => {
    const out = h('output', { text: `${get()}%` });
    const r = h('input', { type: 'range', min: '0', max: '200', step: '5', value: String(get()), 'aria-label': `${label}: ${f.name}` });
    r.addEventListener('input', () => { set(Number(r.value)); out.textContent = `${r.value}%`; applyVolumes(f.id); });
    return { node: h('label', { class: 'vp-row' }, h('span', { text: label }), r, out), r, out };
  };
  const voice = row('Голос', () => audioPrefs.vol(f.id), (v) => audioPrefs.setVol(f.id, v));
  const demo = row('Демка', () => screenPrefs.vol(f.id), (v) => screenPrefs.setVol(f.id, v));
  const reset = h('button', { type: 'button', class: 'btn small', text: 'Сбросить на 100%', onclick: () => {
    audioPrefs.setVol(f.id, 100); screenPrefs.setVol(f.id, 100);
    for (const x of [voice, demo]) { x.r.value = '100'; x.out.textContent = '100%'; }
    applyVolumes(f.id);
  } });
  const node = h('div', { class: 'pop-volume', role: 'dialog', 'aria-label': `Громкость ${f.name}` },
    h('b', { text: f.name }), voice.node, demo.node,
    h('div', { class: 'vp-foot' }, h('span', { class: 'hint', text: 'Слышите только вы. Запоминается для этого друга.' }), reset));
  showPanel(x, y, node);
  setTimeout(() => voice.r.focus(), 0);
}

// ---------- Папки и архив (только на этом ПК) ----------
function readJSON(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } }
function writeJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* не страшно */ } }
const FOLD = {
  get list() { const l = readJSON('som.folders', []); return Array.isArray(l) ? l : []; },
  set list(v) { writeJSON('som.folders', v); },
  get cur() { const c = readJSON('som.folder', 'all'); return c === 'all' || this.list.some((x) => x.id === c) ? c : 'all'; },
  set cur(v) { writeJSON('som.folder', v); },
  get archived() { const a = readJSON('som.archived', []); return Array.isArray(a) ? a : []; },
  set archived(v) { writeJSON('som.archived', v); },
  get archOpen() { return readJSON('som.archOpen', false) === true; },
  set archOpen(v) { writeJSON('som.archOpen', Boolean(v)); },
};
function renderFolders() {
  const list = FOLD.list;
  const cur = FOLD.cur;
  const friends = S.friends.filter((f) => f.state === 'friend');
  const unreadIn = (ids) => friends.filter((f) => ids.includes(f.id)).reduce((n, f) => n + (f.unread || 0), 0);
  const chip = (id, label, unread, onctx) => h('button', {
    type: 'button', class: 'folder-chip', 'aria-pressed': String(cur === id), title: id === 'all' ? 'Все чаты' : `Папка «${label}». Правый щелчок — изменить`,
    onclick: () => { FOLD.cur = id; renderFriends(); }, oncontextmenu: onctx,
  }, label, unread ? h('span', { class: 'badge', text: String(unread) }) : null);
  $('folderTabs').replaceChildren(
    chip('all', 'Все', 0, null),
    ...list.map((fo) => chip(fo.id, fo.name, unreadIn(fo.members || []), (e) => { e.preventDefault(); openFolderDlg(fo); })),
    h('button', { type: 'button', class: 'folder-chip add', title: 'Новая папка', 'aria-label': 'Новая папка', text: '+', onclick: () => openFolderDlg(null) }),
  );
}
function openFolderDlg(folder, preselect) {
  const dlg = $('folderDlg');
  dlg.dataset.id = folder?.id || '';
  $('fdlgTitle').textContent = folder ? 'Папка' : 'Новая папка';
  $('fdlgName').value = folder?.name || '';
  const members = new Set(folder?.members || (preselect ? [preselect] : []));
  const friends = S.friends.filter((f) => f.state === 'friend').sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  const groups = S.groups.filter((g) => !g.state).map(groupView);
  const items = [...groups.map((g) => [g.id, groupAvatar(g, 'small'), `${g.name} · группа`]), ...friends.map((f) => [f.id, friendAvatar(f, 'small'), f.name])];
  $('fdlgList').replaceChildren(...(items.length ? items.map(([id, av, name]) => {
    const box = h('input', { type: 'checkbox', value: id });
    box.checked = members.has(id);
    return h('label', { class: 'check fdlg-row' }, box, av, h('span', { text: name }));
  }) : [h('p', { class: 'hint', text: 'Друзей пока нет.' })]));
  $('fdlgDelete').hidden = !folder;
  dlg.showModal();
  $('fdlgName').focus();
}
function saveFolder() {
  const dlg = $('folderDlg');
  const name = $('fdlgName').value.trim().slice(0, 24);
  if (!name) { $('fdlgName').focus(); return; }
  const members = [...$('fdlgList').querySelectorAll('input:checked')].map((b) => b.value);
  const list = FOLD.list;
  const id = dlg.dataset.id || `f${Date.now().toString(36)}`;
  const i = list.findIndex((x) => x.id === id);
  const item = { id, name, members };
  if (i >= 0) list[i] = item; else list.push(item);
  FOLD.list = list;
  FOLD.cur = id;
  dlg.close();
  renderFriends();
}
function deleteFolder() {
  const id = $('folderDlg').dataset.id;
  FOLD.list = FOLD.list.filter((x) => x.id !== id);
  if (FOLD.cur === id) FOLD.cur = 'all';
  $('folderDlg').close();
  renderFriends();
}
function toggleInFolder(fid, folderId) {
  FOLD.list = FOLD.list.map((fo) => (fo.id !== folderId ? fo : { ...fo, members: (fo.members || []).includes(fid) ? fo.members.filter((x) => x !== fid) : [...(fo.members || []), fid] }));
  renderFriends();
}
function setArchived(fid, on) {
  const a = new Set(FOLD.archived);
  if (on) a.add(fid); else a.delete(fid);
  FOLD.archived = [...a];
  renderFriends();
  toast(on ? 'Чат в архиве — внизу списка. Сообщения продолжают приходить.' : 'Чат вернулся в список.');
}
function friendMenu(f, x, y) {
  if (f.state !== 'friend' && f.state !== 'group') return;
  const archived = FOLD.archived.includes(f.id);
  showMenu(x, y, [
    ...FOLD.list.map((fo) => ({ label: `${(fo.members || []).includes(f.id) ? '✓' : '\u2003'} Папка «${fo.name}»`, onclick: () => toggleInFolder(f.id, fo.id) })),
    f.state === 'friend' ? { label: '\u2003Громкость…', onclick: () => volumePanel(f, x, y) } : { label: '\u2003О группе…', onclick: () => { selectFriend(f.id).then(openGroupInfo); } },
    !f.groupState ? { label: '\u2003Позвать в игру…', onclick: () => { selectFriend(f.id).then(() => openGameInvite($('gameBtn'))); } } : null,
    f.state === 'group' && f.isOwner && !f.groupState ? { label: '\u2003Удалить группу…', danger: true, onclick: () => groupDelete(f.gid) } : null,
    { label: '\u2003Новая папка…', onclick: () => openFolderDlg(null, f.id) },
    { label: archived ? '\u2003Вернуть из архива' : '\u2003В архив', onclick: () => setArchived(f.id, !archived) },
  ]);
}
function savedRow() {
  const list = S.history.get(SAVED.id) || [];
  const last = list[list.length - 1];
  return h('button', { class: 'row saved-row', type: 'button', 'aria-current': S.current === SAVED.id ? 'true' : 'false', onclick: () => selectFriend(SAVED.id) },
    savedAvatar(),
    h('div', { class: 'row-main' }, h('div', { class: 'row-name', text: 'Избранное' }), h('div', { class: 'row-sub', text: last ? msgPreview(last) : 'заметки себе' })));
}

// ---------- Позвать в игру ----------
const GI_SEEN = new Map(); // mid → последнее известное сообщение (ответы)
/** Друг ответил на моё приглашение — сообщаем, даже если вы уже в игре (оверлей). */
function gameAnswers(chat, msg) {
  if (!msg?.game || msg.dir !== 'out' || msg.deleted) return;
  const before = S.history.get(chat)?.find((x) => x.id === msg.id) || GI_SEEN.get(msg.id) || null;
  GI_SEEN.set(msg.id, msg);
  const gid = chat.startsWith('g:') ? chat.slice(2) : '';
  const f = S.friends.find((x) => x.id === chat);
  const fresh = newAnswers(before, msg, (by) => (by === 'peer' ? f?.name || 'Друг' : memberName(gid, by)));
  for (const n of fresh) {
    const text = `${n.a.one.replace('{}', n.name)} · ${msg.game.name}`;
    toast(`${n.a.e} ${text}`, n.a.e === '❌' ? '' : 'ok');
    window.som.overlayToast?.({ id: `gi-${msg.id}-${n.by}`, title: `${n.a.e} ${msg.game.name}`, text }).catch?.(() => {});
    notifyOS({ title: `${n.a.e} ${msg.game.name}`, text, chat, from: f || S.friends.find((x) => x.id === n.by) || null });
  }
}
async function sendGameInvite(chat, text, game) {
  const m = withLateStatus(await call('send', { id: chat, text, game }));
  const list = S.history.get(chat) || [];
  S.history.set(chat, list);
  if (!list.some((x) => x.id === m.id)) { list.push(m); if (S.current === chat) appendMessage(currentFriend(), m); }
  renderFriends();
  return m;
}

// Что ядро убрало из отправленного фото — показываем отправителю под картинкой.
const CLEANED = new Map();
function cleanOn() {
  try { return localStorage.getItem('som.cleanMeta') !== '0'; } catch { return true; }
}
function cleanedEl(mid) {
  const r = CLEANED.get(mid);
  return r?.length ? h('div', { class: 'clean-note', title: 'Друг получит фото без этих данных', text: `Убрано из фото: ${r.join(', ')}` }) : null;
}
function messageEl(m, prev) {
  const same = prev && prev.dir === m.dir && (prev.from || '') === (m.from || '') && m.at - prev.at < 5 * 60 * 1000;
  const inGroup = S.current?.startsWith('g:');
  const meta = h('div', { class: 'meta' }, fmtTime.format(new Date(m.at)));
  if (m.edited && !m.deleted) meta.append(' · изменено');
  if (m.dir === 'out' && !m.deleted && m.status !== 'saved') meta.append(' · ', h('span', { class: 'st', dataset: { st: m.status }, text: STATUS[m.status] || m.status }));
  let body;
  if (m.deleted) body = h('div', { class: 'bubble deleted', text: 'Сообщение удалено' });
  else if (m.file) body = attachmentEl(m);
  else if (m.game) body = gameCardEl(m, inGroup ? memberName(S.current.slice(2), m.from) : (currentFriend()?.name || 'Друг'));
  else body = h('div', { class: 'bubble' }, m.reply ? quoteEl(m.reply) : null, h('span', { class: 'txt' }, richText(m.text)), m.link ? linkCard(m.link) : null);
  const origin = m.origin ? h('div', { class: 'origin', text: `${m.origin.name} · ${dayLabel(m.origin.at).toLowerCase()}, ${fmtTime.format(new Date(m.origin.at))}` }) : null;
  const mentionsMe = m.dir === 'in' && !m.deleted && mentions(m.text, S.me?.name);
  let author = null;
  if (inGroup && m.dir === 'in' && !same && m.from) {
    author = h('div', { class: 'author', text: memberName(S.current.slice(2), m.from) });
    author.style.color = `color-mix(in srgb, ${colorFor(m.from)} 75%, var(--text))`;
  }
  const wrap = h('div', { class: `msg ${m.dir}${same && !origin ? ' same' : ''}${mentionsMe ? ' mentions-me' : ''}${m.file?.sticker && !m.deleted ? ' is-sticker' : ''}${m.game && !m.deleted ? ' is-game' : ''}`, dataset: { mid: m.id } },
    m.deleted ? null : actionsEl(m), author, origin, body, reactionsEl(m), cleanedEl(m.id), meta);
  wrap.addEventListener('contextmenu', (e) => { e.preventDefault(); msgMenu(m, e.clientX, e.clientY); });
  return wrap;
}

function quoteEl(r) {
  let who = r.mine ? 'Вы' : (currentFriend()?.name || 'Друг');
  if (!r.mine && S.current?.startsWith('g:')) {
    const t = (S.history.get(S.current) || []).find((x) => x.id === r.id);
    who = t ? (t.dir === 'out' ? 'Вы' : memberName(S.current.slice(2), t.from)) : 'Ответ';
  }
  return h('button', { class: 'quote', type: 'button', title: 'Перейти к сообщению', onclick: (e) => { e.stopPropagation(); jumpTo(r.id); } },
    h('b', { text: who }), h('span', { class: r.text ? '' : 'gone', text: r.text || 'Сообщение удалено' }));
}

function actionsEl(m) {
  const b = (label, title, fn) => h('button', { type: 'button', title, 'aria-label': title, text: label, onclick: (e) => { e.stopPropagation(); fn(e.currentTarget); } });
  const mine = m.dir === 'out';
  const myReact = (m.reactions || []).find((r) => r.by === 'me')?.e;
  if (S.current === SAVED.id) {
    return h('div', { class: 'msg-actions' }, b('⋯', 'Ещё', (btn) => { const r = btn.getBoundingClientRect(); msgMenu(m, r.left, r.bottom + 4); }));
  }
  return h('div', { class: 'msg-actions' },
    b('↩', 'Ответить', () => startReply(m)),
    b('☺', 'Реакция', (btn) => showPicker(btn, myReact, (e, on) => reactTo(m, e, on))),
    mine && !m.file && !m.game ? b('✎', 'Изменить', () => startEdit(m)) : null,
    b('⋯', 'Ещё', (btn) => { const r = btn.getBoundingClientRect(); msgMenu(m, r.left, r.bottom + 4); }),
  );
}

function reactionsEl(m) {
  // Ответы на приглашение в игру показывает сама карточка.
  const list = (m.reactions || []).filter((r) => !m.game || !isAnswer(r.e));
  if (!list.length || m.deleted) return null;
  const groups = new Map();
  for (const r of list) groups.set(r.e, [...(groups.get(r.e) || []), r.by]);
  return h('div', { class: 'reacts' }, [...groups].map(([e, by]) => {
    const mine = by.includes('me');
    const names = S.current?.startsWith('g:') ? by.map((x) => (x === 'me' ? 'вы' : memberName(S.current.slice(2), x))).join(', ') : '';
    return h('button', { type: 'button', class: mine ? 'mine' : '', title: `${mine ? 'Убрать свою реакцию' : 'Поставить такую же'}${names ? ` · ${names}` : ''}`, onclick: () => reactTo(m, e, !mine) },
      e, by.length > 1 ? h('span', { text: String(by.length) }) : null);
  }));
}

function msgMenu(m, x, y) {
  const f = currentFriend();
  if (!f) return;
  const mine = m.dir === 'out';
  if (f.state === 'saved') {
    showMenu(x, y, [
      m.text ? { label: 'Копировать текст', onclick: () => window.som.copy(m.text).then(() => toast('Текст скопирован.')) } : null,
      { label: 'Удалить из избранного', danger: true, onclick: () => call('saved_delete', { sid: m.id }).then(() => { removeMsg(SAVED.id, m.id); renderFriends(); }).catch((err) => toast(err.message, 'bad')) },
    ]);
    return;
  }
  const isPinned = (f.pinned || []).some((p) => p.id === m.id);
  const confirmDelete = (everyone) => showMenu(x, y, [
    { label: everyone ? 'Да, удалить у обоих' : 'Да, удалить у меня', danger: true, onclick: () => deleteMsg(m, everyone) },
    { label: 'Отмена', onclick: () => {} },
  ]);
  showMenu(x, y, m.deleted ? [
    { label: 'Убрать у меня', onclick: () => deleteMsg(m, false) },
  ] : [
    { label: 'Ответить', onclick: () => startReply(m) },
    m.file?.sticker && available(m.file) ? { label: 'Добавить в мои стикеры', onclick: () => saveSticker(m, () => fullUrl(S.current, m)) } : null,
    m.text ? { label: 'Копировать текст', onclick: () => window.som.copy(m.text).then(() => toast('Текст скопирован.')) } : null,
    { label: 'В избранное', onclick: () => saveToFavorites(f, m) },
    { label: isPinned ? 'Открепить' : 'Закрепить для обоих', onclick: () => pinMsg(f, m.id, !isPinned) },
    mine && !m.file && !m.game ? { label: 'Изменить', hint: '↑', onclick: () => startEdit(m) } : null,
    { label: 'Удалить у меня…', onclick: () => confirmDelete(false) },
    mine ? { label: 'Удалить у обоих…', danger: true, onclick: () => confirmDelete(true) } : null,
  ]);
}

async function reactTo(m, e, on) {
  const f = currentFriend();
  if (!f) return;
  try { applyMsg(f.id, await call('react', { id: f.id, mid: m.id, e, on })); } catch (err) { toast(err.message, 'bad'); }
}

async function deleteMsg(m, everyone) {
  const f = currentFriend();
  if (!f) return;
  try {
    await call('delete', { id: f.id, mid: m.id, everyone });
    if (S.compose?.m?.id === m.id) cancelCompose();
  } catch (err) { toast(err.message, 'bad'); }
}

function removeMsg(friend, mid) {
  const list = S.history.get(friend);
  if (list) { const i = list.findIndex((x) => x.id === mid); if (i >= 0) list.splice(i, 1); }
  if (S.current === friend) { const f = currentFriend(); if (f) renderMessages(f, false); }
}

// ---------- Ответ и правка ----------
function startReply(m) {
  S.compose = { mode: 'reply', m };
  renderComposeBar();
  $('composerInput').focus();
}
function startEdit(m) {
  S.compose = { mode: 'edit', m };
  const input = $('composerInput');
  input.value = m.text;
  autosize();
  renderComposeBar();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}
function cancelCompose() {
  if (S.compose?.mode === 'edit') { $('composerInput').value = ''; autosize(); }
  S.compose = null;
  renderComposeBar();
}
function renderComposeBar() {
  const c = S.compose;
  $('composeBar').hidden = !c;
  if (!c) return;
  const f = currentFriend();
  $('composeBar').dataset.mode = c.mode;
  $('cbTitle').textContent = c.mode === 'edit' ? 'Изменение сообщения' : `Ответ ${c.m.dir === 'out' ? 'себе' : `для ${f?.name || 'друга'}`}`;
  $('cbBody').textContent = msgPreview(c.m) || '';
}

async function jumpTo(mid) {
  const f = currentFriend();
  if (!f) return;
  let node = document.querySelector(`.msg[data-mid="${CSS.escape(mid)}"]`);
  if (!node) {
    try { S.history.set(f.id, await call('history', { id: f.id, limit: 5000 })); } catch { /* ниже скажем */ }
    renderMessages(f, false);
    node = document.querySelector(`.msg[data-mid="${CSS.escape(mid)}"]`);
  }
  if (!node) { toast('Этого сообщения уже нет в истории.'); return; }
  node.scrollIntoView({ block: 'center', behavior: 'smooth' });
  node.classList.remove('flash');
  void node.offsetWidth;
  node.classList.add('flash');
}

// ---------- Поиск ----------
let searchSeq = 0;
function openSearch() {
  if (!['friend', 'group'].includes(currentFriend()?.state)) return;
  $('searchBar').hidden = false;
  $('searchInput').focus();
  $('searchInput').select();
}
function closeSearch() {
  $('searchBar').hidden = true;
  $('searchResults').hidden = true;
  $('searchInput').value = '';
  $('searchCount').textContent = '';
}
async function runSearch() {
  const f = currentFriend();
  const q = $('searchInput').value.trim();
  const box = $('searchResults');
  const seq = ++searchSeq;
  if (!f || q.length < 2) { box.hidden = true; $('searchCount').textContent = ''; return; }
  let hits = [];
  try { hits = await call('search', { id: f.id, q, limit: 100 }); } catch { hits = []; }
  if (seq !== searchSeq) return;
  $('searchCount').textContent = hits.length ? `${hits.length}${hits.length >= 100 ? '+' : ''}` : 'ничего';
  const lower = q.toLowerCase();
  const mark = (text) => {
    const i = text.toLowerCase().indexOf(lower);
    if (i < 0) return [text.slice(0, 140)];
    const from = Math.max(0, i - 40);
    return [from ? '…' : '', text.slice(from, i), h('mark', { text: text.slice(i, i + q.length) }), text.slice(i + q.length, i + q.length + 90)];
  };
  box.replaceChildren(...hits.map((hit) => {
    const m = hit.msg;
    const text = m.file ? m.file.name : m.text;
    return h('button', { type: 'button', class: 'sr', onclick: () => { box.hidden = true; jumpTo(m.id); } },
      h('span', { class: 'sr-who', text: `${m.dir === 'out' ? 'Вы' : f.name} · ${dayLabel(m.at)}, ${fmtTime.format(new Date(m.at))}` }),
      h('span', { class: 'sr-text' }, mark(text)));
  }));
  box.hidden = !hits.length;
}

// ---------- Голосовые ----------
const DRAFTS = new Map(); // id друга → черновик { pcm, rate, a, b, pos } (a, b, pos — доли длины)
let REC = null; // { friend, mode: 'hold' | 'lock', cap, zone }
let VD = null; // открытый черновик и его проигрыватель
const alwaysDraft = () => { try { return localStorage.getItem('som.voiceDraft') === '1'; } catch { return false; } };
const SPEEDS = [1, 1.5, 2];
const voiceSpeed = () => { try { const v = Number(localStorage.getItem('som.vspeed')); return SPEEDS.includes(v) ? v : 1; } catch { return 1; } };
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

/** Можно ли сюда прикрепить файл, голосовое или кружок: личная переписка с другом или группа, где вы участник. */
const canAttach = (f) => Boolean(f && (f.state === 'friend' || (f.state === 'group' && !f.groupState)));

/** Какая полоса видна: запись, черновик или обычное поле ввода. */
function showVoiceUi() {
  const f = currentFriend();
  const isFriend = canAttach(f); // личная переписка или группа — черновики голосовых и кружков есть в обеих
  const rec = Boolean(REC && REC.friend === f?.id);
  $('recBar').hidden = !rec;
  if (rec) {
    $('recBar').dataset.mode = REC.mode;
    $('recBar').dataset.zone = REC.zone || '';
    $('recBar').dataset.paused = REC.cap?.paused ? '1' : '0';
    $('recHint').textContent = REC.zone === 'cancel' ? 'Отпустите — запись удалится' : '← влево — отмена · ↑ вверх — на замок';
    $('recPause').textContent = REC.cap?.paused ? 'Продолжить' : 'Пауза';
  }
  const draft = isFriend && !rec && DRAFTS.has(f.id);
  $('voiceDraft').hidden = !draft;
  // Кружок
  const crec = Boolean(CREC && CREC.friend === f?.id);
  const cdraft = isFriend && !crec && CDRAFTS.has(f.id);
  const box = $('circleRec');
  box.hidden = !(crec || cdraft);
  const cv = $('circleVideo');
  if (crec) {
    box.dataset.mode = CREC.mode === 'hold' ? 'hold' : 'rec';
    box.dataset.zone = CREC.zone || '';
    box.dataset.paused = CREC.cap?.paused ? '1' : '0';
    $('circleHint').textContent = CREC.zone === 'cancel' ? 'Отпустите — запись удалится' : '← влево — отмена · ↑ вверх — на замок';
    $('circlePause').textContent = CREC.cap?.paused ? 'Продолжить' : 'Пауза';
    if (CREC.cap && cv.srcObject !== CREC.cap.preview) { cv.removeAttribute('src'); cv.srcObject = CREC.cap.preview; cv.muted = true; cv.loop = false; cv.play().catch(() => {}); }
  } else if (cdraft) {
    const d = CDRAFTS.get(f.id);
    box.dataset.mode = 'draft';
    $('circleTime').textContent = fmtSec(d.dur);
    $('circleLeft').textContent = 'щёлкните — звук';
    if (cv.dataset.url !== d.url) { cv.srcObject = null; cv.src = d.url; cv.dataset.url = d.url; cv.muted = true; cv.loop = true; cv.play().catch(() => {}); }
  } else if (cv.srcObject || cv.dataset.url) {
    cv.pause();
    cv.srcObject = null;
    cv.removeAttribute('src');
    delete cv.dataset.url;
  }
  if (isFriend) $('composer').hidden = (rec && REC.mode === 'lock') || draft || (crec && CREC.mode === 'lock') || cdraft;
  $('circleBtn').dataset.rec = crec ? '1' : '0';
  $('voiceBtn').dataset.rec = rec ? '1' : '0';
  if (draft) openDraft(f.id); else closeDraftPlayer();
}

function drawRecWave() {
  const cv = $('recWave');
  const lv = REC?.cap?.levels;
  if (!lv || cv.offsetParent === null) return;
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth;
  const hgt = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr); }
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, hgt);
  c.fillStyle = cssVar('--good');
  const n = Math.floor(w / 3);
  const from = Math.max(0, lv.length - n);
  for (let i = from; i < lv.length; i += 1) {
    const v = Math.max(0.08, Math.min(1, (lv[i] + 55) / 50));
    const bh = Math.max(2, v * hgt);
    c.fillRect((i - from) * 3, (hgt - bh) / 2, 2, bh);
  }
}

async function startRec(mode) {
  const f = currentFriend();
  if (!canAttach(f) || REC) return;
  const me = { friend: f.id, mode, cap: null, zone: '' };
  REC = me;
  $('recTime').textContent = '0:00';
  showVoiceUi();
  try {
    const cap = await startCapture(openMic, (_db, sec) => {
      if (REC !== me) return;
      $('recTime').textContent = fmtSec(sec);
      drawRecWave();
    });
    if (REC !== me) { cap.cancel(); return; }
    me.cap = cap;
    holdMic(true);
    holdForRecording(true); // радио — на паузу, чтобы не попало в запись
    if (cap.note) toast(cap.note, 'bad');
    cap.full.then(() => { if (REC === me) stopRec(me.mode === 'hold' && !alwaysDraft() ? 'send' : 'draft'); });
    showVoiceUi();
    if (me.mode === 'lock') $('recStop').focus();
  } catch (err) {
    if (REC === me) REC = null;
    showVoiceUi();
    toast(micError(err), 'bad');
  }
}

/** action: 'send' — сразу отправить, 'draft' — в черновик, 'cancel' — выбросить. */
async function stopRec(action) {
  const r = REC;
  if (!r) return;
  REC = null;
  holdMic(false);
  holdForRecording(false);
  if (!r.cap) { showVoiceUi(); return; } // микрофон ещё открывался — startRec сам его закроет
  if (action === 'cancel') { r.cap.cancel(); showVoiceUi(); return; }
  const { pcm, rate } = r.cap.stop();
  if (pcm.length < rate * 0.6) { showVoiceUi(); toast('Слишком короткое голосовое — не отправлено.'); return; }
  if (action === 'draft') DRAFTS.set(r.friend, { pcm, rate, a: 0, b: 1, pos: 0 });
  showVoiceUi();
  if (action === 'send') await sendPcm(r.friend, pcm, rate);
}

async function sendPcm(friend, pcm, rate) {
  try {
    const blob = await encodeOgg(pcm, rate);
    const res = await window.som.sendVoice(friend, new Uint8Array(await blob.arrayBuffer()), pcm.length / rate, waveOf(pcm, 48), { mime: 'audio/ogg' });
    sendFilesResult(friend, [res]);
  } catch (err) {
    toast(`Голосовое: ${err.message}`, 'bad');
  }
}

/** Ушли в другой чат: запись на замке становится черновиком, удержание — отменяется. */
function voiceLeaveChat() {
  if (REC) stopRec(REC.mode === 'lock' && REC.cap ? 'draft' : 'cancel');
  if (CREC) stopCircle(CREC.mode === 'lock' && CREC.cap ? 'draft' : 'cancel');
  closeDraftPlayer();
}

// ---------- Видео-кружки ----------
const CDRAFTS = new Map(); // id друга → { blob, url, dur, wave }
let CREC = null; // { friend, mode: 'hold' | 'lock', cap, zone, timer }

async function startCircleRec(mode) {
  const f = currentFriend();
  if (!canAttach(f) || CREC || REC) return;
  const me = { friend: f.id, mode, cap: null, zone: '', timer: 0 };
  CREC = me;
  $('circleTime').textContent = '0:00';
  $('circleLeft').textContent = '';
  showVoiceUi();
  try {
    const cap = await startCircle(openMic, levelDb);
    if (CREC !== me) { cap.cancel(); return; }
    me.cap = cap;
    holdMic(true);
    holdForRecording(true); // радио — на паузу, чтобы не попало в запись
    if (cap.note) toast(cap.note, 'bad');
    cap.full.then(() => { if (CREC === me) stopCircle(me.mode === 'hold' ? 'send' : 'draft'); });
    me.timer = setInterval(() => {
      if (CREC !== me) return;
      $('circleTime').textContent = fmtSec(cap.seconds);
      $('circleLeft').textContent = `осталось ${fmtSec(Math.max(0, CIRCLE_MAX - cap.seconds))}`;
    }, 250);
    showVoiceUi();
  } catch (err) {
    if (CREC === me) CREC = null;
    showVoiceUi();
    toast(cameraError(err), 'bad');
  }
}

async function stopCircle(action) {
  const r = CREC;
  if (!r) return;
  CREC = null;
  clearInterval(r.timer);
  holdMic(false);
  holdForRecording(false);
  if (!r.cap) { showVoiceUi(); return; }
  if (action === 'cancel') { r.cap.cancel(); showVoiceUi(); return; }
  const { blob, dur, levels } = await r.cap.stop();
  if (dur < 1) { showVoiceUi(); toast('Слишком короткий кружок — не отправлен.'); return; }
  const d = { blob, url: URL.createObjectURL(blob), dur, wave: makeWave(levels, 48) };
  if (action === 'draft') { CDRAFTS.set(r.friend, d); showVoiceUi(); return; }
  showVoiceUi();
  await sendCircle(r.friend, d);
}

async function sendCircle(friend, d) {
  try {
    const res = await window.som.sendVoice(friend, new Uint8Array(await d.blob.arrayBuffer()), d.dur, d.wave, { circle: true });
    sendFilesResult(friend, [res]);
  } catch (err) {
    toast(`Кружок: ${err.message}`, 'bad');
  }
}

function initCircle() {
  const btn = $('circleBtn');
  let press = null;
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || CREC) return;
    e.preventDefault();
    btn.setPointerCapture(e.pointerId);
    press = { x: e.clientX, y: e.clientY, t: Date.now() };
    startCircleRec('hold');
  });
  btn.addEventListener('pointermove', (e) => {
    if (!press || CREC?.mode !== 'hold') return;
    const dx = e.clientX - press.x;
    const dy = e.clientY - press.y;
    if (dy < -60) { CREC.mode = 'lock'; press = null; showVoiceUi(); $('circleStop').focus(); return; }
    const zone = dx < -90 ? 'cancel' : '';
    if (zone !== CREC.zone) { CREC.zone = zone; showVoiceUi(); }
  });
  btn.addEventListener('pointerup', () => {
    if (!press) return;
    const quick = Date.now() - press.t < 350;
    press = null;
    if (CREC?.mode !== 'hold') return;
    if (quick) { CREC.mode = 'lock'; showVoiceUi(); $('circleStop').focus(); return; }
    stopCircle(CREC.zone === 'cancel' ? 'cancel' : 'send');
  });
  btn.addEventListener('pointercancel', () => { press = null; if (CREC?.mode === 'hold') stopCircle('cancel'); });
  btn.addEventListener('click', (e) => { if (e.detail === 0) startCircleRec('lock'); });
  $('circlePause').addEventListener('click', () => {
    const cap = CREC?.cap;
    if (!cap) return;
    if (cap.paused) cap.resume(); else cap.pause();
    showVoiceUi();
  });
  $('circleCancel').addEventListener('click', () => stopCircle('cancel'));
  $('circleStop').addEventListener('click', () => stopCircle('draft'));
  const cur = () => { const f = currentFriend(); return f && CDRAFTS.get(f.id) ? f.id : null; };
  $('circleDelete').addEventListener('click', () => { const id = cur(); if (id) { URL.revokeObjectURL(CDRAFTS.get(id).url); CDRAFTS.delete(id); showVoiceUi(); } });
  $('circleRedo').addEventListener('click', () => { const id = cur(); if (id) { URL.revokeObjectURL(CDRAFTS.get(id).url); CDRAFTS.delete(id); showVoiceUi(); startCircleRec('lock'); } });
  $('circleSend').addEventListener('click', () => {
    const id = cur();
    if (!id) return;
    const d = CDRAFTS.get(id);
    CDRAFTS.delete(id);
    showVoiceUi();
    sendCircle(id, d).finally(() => URL.revokeObjectURL(d.url));
  });
  // В черновике щелчок по кружку — звук с начала, ещё щелчок — пауза.
  const v = $('circleVideo');
  v.addEventListener('click', () => {
    if ($('circleRec').dataset.mode !== 'draft') return;
    if (v.muted) { v.muted = false; v.currentTime = 0; v.play().catch(() => {}); } else if (v.paused) v.play().catch(() => {}); else v.pause();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && CREC && !document.querySelector('dialog[open]')) { e.preventDefault(); stopCircle('cancel'); }
  });
}

/** Кружок в переписке: играет сам без звука по кругу; щелчок — со звуком с начала, ещё — пауза. */
function circleEl(m) {
  const f = m.file;
  const v = h('video', { playsinline: '' });
  v.muted = true;
  v.loop = true;
  const snd = h('span', { class: 'circle-snd', 'aria-hidden': 'true' });
  snd.innerHTML = '<svg viewBox="0 0 24 24"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';
  const box = h('div', { class: 'circle-box', title: 'Щёлкните — со звуком', role: 'button', tabindex: '0', 'aria-label': `Видеосообщение, ${fmtSec(f.voice.dur)}` },
    v, h('span', { class: 'circle-dur', text: fmtSec(f.voice.dur) }), snd);
  if (available(f)) {
    fullUrl(S.current, m).then((u) => { v.src = u; v.play().catch(() => {}); }).catch(() => {});
  } else {
    box.append(h('span', { class: 'circle-wait', text: fileStateText(m) || 'Загружается…' }));
  }
  // У WebM из MediaRecorder нет длительности — повтор подстрахуем вручную.
  v.addEventListener('ended', () => {
    if (!v.muted) { v.muted = true; box.classList.remove('sound'); }
    v.currentTime = 0;
    v.play().catch(() => {});
  });
  const toggle = () => {
    if (v.muted) { v.muted = false; v.loop = false; v.currentTime = 0; v.play().catch(() => {}); box.classList.add('sound'); } else if (v.paused) v.play().catch(() => {}); else v.pause();
  };
  box.addEventListener('click', toggle);
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  // Вернулся в «без звука» после полного прослушивания — снова по кругу.
  v.addEventListener('play', () => { if (v.muted) v.loop = true; });
  return box;
}

// ---------- Черновик голосового ----------
function openDraft(friend) {
  if (VD?.friend === friend) { drawDraft(); return; }
  closeDraftPlayer();
  VD = { friend, d: DRAFTS.get(friend), playing: false, drag: null };
  $('vdSpeed').textContent = `${String(voiceSpeed()).replace('.', ',')}×`;
  drawDraft();
}
function closeDraftPlayer() {
  if (!VD) return;
  stopDraftPlay();
  VD.ctx?.close().catch(() => {});
  VD = null;
}
function draftBars(d, n) {
  if (d.bars?.length !== n) {
    const per = Math.max(1, Math.floor(d.pcm.length / n));
    d.bars = [];
    for (let i = 0; i < n; i += 1) {
      let peak = 0;
      for (let j = i * per, e = Math.min(d.pcm.length, j + per); j < e; j += 4) peak = Math.max(peak, Math.abs(d.pcm[j]));
      d.bars.push(Math.max(0.06, Math.min(1, (20 * Math.log10(Math.max(1e-5, peak)) + 55) / 50)));
    }
  }
  return d.bars;
}
function drawDraft() {
  if (!VD) return;
  const { d } = VD;
  const cv = $('vdWave');
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth;
  const hgt = cv.clientHeight;
  if (!w) return;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr); }
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, hgt);
  const n = Math.floor(w / 3);
  const bars = draftBars(d, n);
  const accent = cssVar('--accent');
  const faint = cssVar('--faint');
  for (let i = 0; i < n; i += 1) {
    const f = i / n;
    const inside = f >= d.a && f <= d.b;
    c.globalAlpha = inside ? 1 : 0.3;
    c.fillStyle = inside && f <= d.pos ? accent : faint;
    const bh = bars[i] * (hgt - 8);
    c.fillRect(i * 3, (hgt - bh) / 2, 2, bh);
  }
  c.globalAlpha = 1;
  c.fillStyle = accent;
  for (const f of [d.a, d.b]) {
    const x = Math.min(w - 3, Math.max(0, f * w - 1.5));
    c.fillRect(x, 0, 3, hgt);
    c.fillRect(x - 3, 0, 9, 4);
    c.fillRect(x - 3, hgt - 4, 9, 4);
  }
  const dur = d.pcm.length / d.rate;
  const cut = (d.b - d.a) * dur;
  $('vdTime').textContent = VD.playing ? `${fmtSec((d.pos - d.a) * dur)} / ${fmtSec(cut)}` : (d.a > 0 || d.b < 1 ? `${fmtSec(cut)} из ${fmtSec(dur)}` : fmtSec(dur));
  $('voiceDraft').classList.toggle('playing', VD.playing);
  $('vdPlay').classList.toggle('playing', VD.playing);
}
function playDraft() {
  if (!VD) return;
  const { d } = VD;
  stopDraftPlay();
  if (!VD.ctx) {
    VD.ctx = new AudioContext({ sampleRate: d.rate });
    if (typeof VD.ctx.setSinkId === 'function') VD.ctx.setSinkId(sinkFor(audioPrefs.out)).catch(() => {});
    VD.buf = VD.ctx.createBuffer(1, d.pcm.length, d.rate);
    VD.buf.copyToChannel(d.pcm, 0);
  }
  const ctx = VD.ctx;
  if (ctx.state !== 'running') ctx.resume();
  const dur = d.pcm.length / d.rate;
  const from = d.pos < d.a || d.pos >= d.b - 0.002 ? d.a : d.pos;
  const speed = voiceSpeed();
  const src = ctx.createBufferSource();
  src.buffer = VD.buf;
  src.playbackRate.value = speed;
  src.connect(ctx.destination);
  src.start(0, from * dur, (d.b - from) * dur);
  const t0 = ctx.currentTime;
  const v = VD;
  v.src = src;
  v.playing = true;
  src.onended = () => { if (v.src === src) { v.playing = false; v.src = null; d.pos = d.a; drawDraft(); } };
  const tick = () => {
    if (v.src !== src || !v.playing) return;
    d.pos = Math.min(d.b, from + ((ctx.currentTime - t0) * speed) / dur);
    drawDraft();
    v.raf = requestAnimationFrame(tick);
  };
  tick();
}
function stopDraftPlay() {
  if (!VD?.src) return;
  const src = VD.src;
  VD.src = null;
  VD.playing = false;
  cancelAnimationFrame(VD.raf);
  try { src.stop(); } catch { /* уже */ }
  drawDraft();
}

function initVoice() {
  const vb = $('voiceBtn');
  let press = null;
  vb.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || REC) return;
    e.preventDefault();
    vb.setPointerCapture(e.pointerId);
    press = { x: e.clientX, y: e.clientY, t: Date.now() };
    startRec('hold');
  });
  vb.addEventListener('pointermove', (e) => {
    if (!press || REC?.mode !== 'hold') return;
    const dx = e.clientX - press.x;
    const dy = e.clientY - press.y;
    if (dy < -60) { REC.mode = 'lock'; press = null; showVoiceUi(); $('recStop').focus(); return; }
    const zone = dx < -90 ? 'cancel' : '';
    if (zone !== REC.zone) { REC.zone = zone; showVoiceUi(); }
  });
  vb.addEventListener('pointerup', () => {
    if (!press) return;
    const quick = Date.now() - press.t < 350;
    press = null;
    if (REC?.mode !== 'hold') return;
    // Короткий щелчок — запись «на замке»: говорите, сколько нужно, потом «Стоп».
    if (quick) { REC.mode = 'lock'; showVoiceUi(); $('recStop').focus(); return; }
    stopRec(REC.zone === 'cancel' ? 'cancel' : alwaysDraft() ? 'draft' : 'send');
  });
  vb.addEventListener('pointercancel', () => { press = null; if (REC?.mode === 'hold') stopRec('cancel'); });
  vb.addEventListener('click', (e) => { if (e.detail === 0) startRec('lock'); }); // с клавиатуры
  $('recPause').addEventListener('click', () => {
    const cap = REC?.cap;
    if (!cap) return;
    if (cap.paused) cap.resume(); else cap.pause();
    showVoiceUi();
  });
  $('recCancel').addEventListener('click', () => stopRec('cancel'));
  $('recStop').addEventListener('click', () => stopRec('draft'));
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyR') {
      e.preventDefault();
      if (REC) stopRec(REC.mode === 'lock' ? 'draft' : 'cancel'); else if (!$('composer').hidden) startRec('lock');
    } else if (e.key === 'Escape' && REC && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      stopRec('cancel');
    }
  });
  // Черновик
  $('vdPlay').addEventListener('click', () => { if (VD?.playing) stopDraftPlay(); else playDraft(); });
  $('vdSpeed').addEventListener('click', () => {
    const next = SPEEDS[(SPEEDS.indexOf(voiceSpeed()) + 1) % SPEEDS.length];
    try { localStorage.setItem('som.vspeed', String(next)); } catch { /* не страшно */ }
    $('vdSpeed').textContent = `${String(next).replace('.', ',')}×`;
    if (VD?.playing) playDraft();
  });
  $('vdDelete').addEventListener('click', () => { if (VD) { DRAFTS.delete(VD.friend); showVoiceUi(); $('composerInput').focus(); } });
  $('vdRedo').addEventListener('click', () => { if (VD) { DRAFTS.delete(VD.friend); showVoiceUi(); startRec('lock'); } });
  $('vdSend').addEventListener('click', () => {
    if (!VD) return;
    const { friend, d } = VD;
    const a = Math.floor(d.a * d.pcm.length);
    const b = Math.floor(d.b * d.pcm.length);
    DRAFTS.delete(friend);
    showVoiceUi();
    sendPcm(friend, d.pcm.slice(a, b), d.rate);
    $('composerInput').focus();
  });
  const wave = $('vdWave');
  const fracAt = (e) => { const r = wave.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
  wave.addEventListener('pointerdown', (e) => {
    if (!VD) return;
    const { d } = VD;
    const f = fracAt(e);
    const w = wave.clientWidth;
    wave.setPointerCapture(e.pointerId);
    if (Math.abs(f - d.a) * w < 10) VD.drag = 'a';
    else if (Math.abs(f - d.b) * w < 10) VD.drag = 'b';
    else {
      VD.drag = null;
      d.pos = Math.max(d.a, Math.min(d.b, f));
      if (VD.playing) playDraft(); else drawDraft();
      return;
    }
    stopDraftPlay();
  });
  wave.addEventListener('pointermove', (e) => {
    if (!VD?.drag) return;
    const { d } = VD;
    const min = (0.6 * d.rate) / d.pcm.length;
    const f = fracAt(e);
    if (VD.drag === 'a') d.a = Math.max(0, Math.min(d.b - min, f)); else d.b = Math.min(1, Math.max(d.a + min, f));
    d.pos = d.a;
    drawDraft();
  });
  wave.addEventListener('pointerup', () => { if (VD) VD.drag = null; });
  window.addEventListener('resize', () => { drawDraft(); drawRecWave(); });
  const box = $('setVoiceDraft');
  box.checked = alwaysDraft();
  box.addEventListener('change', () => { try { localStorage.setItem('som.voiceDraft', box.checked ? '1' : '0'); } catch { /* не страшно */ } });
}

// ---------- Вложения ----------
const thumbCache = new Map(); // fid → Promise<url|null>
const fullCache = new Map(); // fid → Promise<url|null>

function blobUrl(b64, mime) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}
function thumbUrl(fid) {
  if (!thumbCache.has(fid)) {
    thumbCache.set(fid, call('thumb', { fid }).then((r) => (r.data ? blobUrl(r.data, 'image/jpeg') : null)).catch(() => null));
  }
  return thumbCache.get(fid);
}
function fullUrl(friend, m) {
  const fid = m.file.fid;
  if (!fullCache.has(fid)) {
    const p = call('file_data', { id: friend, mid: m.id }).then((r) => blobUrl(r.data, m.file.mime)).catch((err) => { fullCache.delete(fid); throw err; });
    fullCache.set(fid, p);
  }
  return fullCache.get(fid);
}

// Программы и сценарии от друга не открываем одним щелчком — только сохранить (то же правило есть в главном процессе).
const RISKY_EXT = /\.(exe|com|bat|cmd|msi|msp|scr|pif|lnk|url|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|jar|reg|cpl|dll|sys|appx|msix|application|gadget|inf|scf)$/i;
const PLAYABLE = /^(audio\/(mpeg|ogg|wav|flac|opus|mp4|aac|webm)|video\/(mp4|webm))$/;
const mediaEls = new Map(); // fid → плеер аудиофайла (<audio> + панель), переживает перерисовку ленты
const isVideo = (f) => /^video\/(mp4|webm)$/.test(f.mime);
const isAudio = (f) => PLAYABLE.test(f.mime) && f.mime.startsWith('audio/');
/** Плеер аудиофайла в карточке: невидимый <audio> и своя тёмная панель. */
function mediaFor(m) {
  const f = m.file;
  if (mediaEls.has(f.fid)) return mediaEls.get(f.fid);
  const el = registerMedia(h('audio', { preload: 'metadata', class: 'att-media' }));
  const wrap = h('div', { class: 'att-audio-player' }, el, mediaBar(el));
  wrap.media = el;
  const sync = () => {
    for (const b of document.querySelectorAll(`.att-play[data-fid="${CSS.escape(f.fid)}"]`)) {
      b.classList.toggle('playing', !el.paused);
      b.setAttribute('aria-label', el.paused ? 'Слушать' : 'Пауза');
      b.title = b.getAttribute('aria-label');
    }
  };
  for (const ev of ['play', 'pause', 'ended']) el.addEventListener(ev, sync);
  fullUrl(S.current, m).then((u) => { el.src = u; el.play().catch(() => {}); }).catch((err) => toast(err.message, 'bad'));
  mediaEls.set(f.fid, wrap);
  return wrap;
}
/** Кнопка ▶ на месте значка файла: первое нажатие — загрузить и играть, дальше — пауза/играть. */
function audioToggle(m, btn) {
  const f = m.file;
  const had = mediaEls.has(f.fid);
  const wrap = mediaFor(m);
  if (!had) {
    const card = btn.closest('.att-file');
    card?.classList.add('has-media');
    card?.querySelector('.att-player')?.replaceChildren(wrap);
    return;
  }
  if (wrap.media.paused) wrap.media.play().catch(() => {}); else wrap.media.pause();
}
// Кадр из просмотренного видео — показываем в карточке, чтобы было видно, что за ролик.
const posterCache = new Map(); // fid → data: URL
function savePoster(fid, video) {
  try {
    if (!video.videoWidth || posterCache.has(fid)) return;
    const w = 480;
    const hgt = Math.round((video.videoHeight / video.videoWidth) * w) || 270;
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = hgt;
    cv.getContext('2d').drawImage(video, 0, 0, w, hgt);
    const url = cv.toDataURL('image/jpeg', 0.7);
    posterCache.set(fid, url);
    for (const box of document.querySelectorAll(`.att-vprev[data-fid="${CSS.escape(fid)}"]`)) {
      const im = box.querySelector('img') || box.insertBefore(h('img', { alt: '' }), box.firstChild);
      im.src = url;
      box.classList.add('has-poster');
    }
  } catch { /* кадр не обязателен */ }
}
const available = (file) => file.state === 'local' || file.state === 'done';
const VIEWABLE = /^image\/(png|jpeg|gif|webp|bmp|svg\+xml)$/;

function fileStateText(m) {
  const f = m.file;
  const pct = f.total ? Math.floor((f.got / f.total) * 100) : 0;
  switch (f.state) {
    case 'preparing': return 'шифрую…';
    case 'waiting': return 'не скачан';
    case 'downloading': return `скачиваю: ${pct}%`;
    case 'failed': return m.dir === 'out' ? 'не отправлен' : 'не скачался';
    default: return '';
  }
}

function fileActions(m, { inViewer = false } = {}) {
  const f = m.file;
  const friend = S.current;
  const btn = (text, onclick, cls = 'btn small') => h('button', { class: cls, type: 'button', text, onclick: (e) => { e.stopPropagation(); onclick(e.currentTarget); } });
  if (available(f)) {
    const loadAudioFile = async () => {
      const r = await call('file_data', { id: friend, mid: m.id });
      return new Blob([Uint8Array.fromBase64(r.data)], { type: f.mime });
    };
    if (/\.sommusic$/i.test(f.name)) return [
      btn('Открыть плейлист', (b) => {
        b.disabled = true;
        receivePlaylist(friend + '/' + m.id, loadAudioFile).finally(() => { b.disabled = false; });
      }, 'btn small primary'),
    ];
    const risky = m.dir === 'in' && RISKY_EXT.test(f.name);
    const watch = !inViewer && isVideo(f) && f.size <= 64 * 1024 * 1024;
    return [
      /\.(mp3|m4a|ogg|opus|flac|wav|aac)$/i.test(f.name) && f.size <= 64 * 1024 * 1024 ? btn('В музыкальный центр', (b) => {
        b.disabled = true;
        receiveSong(f.name, loadAudioFile).finally(() => { b.disabled = false; });
      }) : null,
      watch ? btn('Смотреть', () => openMedia(m), 'btn small primary') : null,
      risky ? null : btn('Открыть', async (b) => { b.disabled = true; const r = await window.som.openFile(friend, m.id, f.name); b.disabled = false; if (!r.ok && !r.canceled) toast(r.error || 'Не открылся', 'bad'); }),
      btn('Сохранить', async () => { const r = await window.som.saveFile(friend, m.id, f.name); if (!r.ok && !r.canceled) toast(r.error || 'Не сохранился', 'bad'); }),
    ];
  }
  if (m.dir === 'in' && (f.state === 'waiting' || f.state === 'failed')) {
    return [btn(f.state === 'failed' ? 'Скачать заново' : `Скачать · ${fmtSize(f.size)}`, async (b) => {
      b.disabled = true;
      try { applyMsg(friend, await call('file_download', { id: friend, mid: m.id })); } catch (err) { toast(err.message, 'bad'); b.disabled = false; }
    }, 'btn small primary')];
  }
  return [];
}

function progressEl(m) {
  const f = m.file;
  if (f.state !== 'downloading' && f.state !== 'preparing') return null;
  const bar = h('div', { class: 'prog' }, h('span'));
  const pct = f.state === 'preparing' ? 100 : (f.total ? (f.got / f.total) * 100 : 0);
  bar.firstChild.style.width = `${pct.toFixed(1)}%`;
  if (f.state === 'preparing') bar.classList.add('busy');
  return bar;
}

function attachmentEl(m) {
  const f = m.file;
  if (f.voice?.circle) return circleEl(m);
  if (f.sticker) return stickerMsgEl(m, available(f), () => fullUrl(S.current, m));
  if (/\.sompack$/i.test(f.name)) return packCardEl(m, available(f), () => fullUrl(S.current, m));
  if (f.voice) {
    const v = voiceEl(f.voice, available(f), () => fullUrl(S.current, m));
    const st = fileStateText(m);
    return h('div', { class: 'bubble voice-bubble' }, v, st && !available(f) ? h('span', { class: 'att-sub', text: st }) : null);
  }
  const isImage = VIEWABLE.test(f.mime);
  const inline = isImage && (f.thumb || (available(f) && f.size <= 15 * 1024 * 1024));
  if (inline) {
    const img = h('img', { alt: f.name, draggable: 'false' });
    if (f.w && f.h) {
      const scale = Math.min(1, 320 / f.w, 280 / f.h);
      img.width = Math.max(48, Math.round(f.w * scale));
      img.height = Math.max(48, Math.round(f.h * scale));
    }
    const src = f.thumb ? thumbUrl(f.fid) : fullUrl(S.current, m);
    src.then((u) => { if (u) img.src = u; }).catch(() => {});
    const state = fileStateText(m);
    return h('button', { class: 'att att-img', type: 'button', title: f.name, onclick: () => openMedia(m) },
      img,
      progressEl(m),
      state ? h('span', { class: 'att-badge', text: state }) : null,
    );
  }
  const ext = (f.name.includes('.') ? f.name.split('.').pop() : 'файл').slice(0, 4).toUpperCase();
  const state = fileStateText(m);
  const ready = available(f) && f.size <= 64 * 1024 * 1024;
  const audio = isAudio(f) && ready;
  const video = isVideo(f);
  const playing = audio && mediaEls.has(f.fid) && !mediaEls.get(f.fid).media.paused;
  const icon = audio
    ? h('button', { class: `att-icon att-play${playing ? ' playing' : ''}`, type: 'button', dataset: { fid: f.fid }, title: playing ? 'Пауза' : 'Слушать', 'aria-label': playing ? 'Пауза' : 'Слушать', onclick: (e) => { e.stopPropagation(); audioToggle(m, e.currentTarget); } })
    : h('div', { class: 'att-icon', text: ext });
  // Видео: окошко с кадром (если уже смотрели) и большой кнопкой — открывается крупно.
  const preview = video ? h('button', {
    class: `att-vprev${posterCache.has(f.fid) ? ' has-poster' : ''}`, type: 'button', dataset: { fid: f.fid },
    disabled: !ready, title: ready ? 'Смотреть' : (f.size > 64 * 1024 * 1024 ? 'Большое видео — откройте кнопкой «Открыть»' : 'Сначала скачайте'),
    'aria-label': 'Смотреть видео', onclick: (e) => { e.stopPropagation(); if (ready) openMedia(m); },
  }, posterCache.has(f.fid) ? h('img', { alt: '', src: posterCache.get(f.fid) }) : null, h('span', { class: 'att-vplay', 'aria-hidden': 'true' })) : null;
  return h('div', { class: `att att-file${mediaEls.has(f.fid) ? ' has-media' : ''}${video ? ' is-video' : ''}` },
    icon,
    h('div', { class: 'att-main' },
      h('div', { class: 'att-name', text: f.name, title: f.name }),
      h('div', { class: 'att-sub', text: state ? `${fmtSize(f.size)} · ${state}` : fmtSize(f.size) }),
      progressEl(m),
      preview,
      h('div', { class: 'att-player' }, audio && mediaEls.has(f.fid) ? mediaEls.get(f.fid) : null),
      h('div', { class: 'att-actions' }, fileActions(m)),
    ),
  );
}

/** Новое состояние сообщения от ядра: обновляем историю и только его элемент. */
function applyMsg(friend, view) {
  const list = S.history.get(friend);
  if (!list) return;
  withLateStatus(view);
  const i = list.findIndex((x) => x.id === view.id && x.dir === view.dir);
  if (i >= 0) {
    const old = list[i];
    if ((STATUS_ORDER[old.status] ?? -1) > (STATUS_ORDER[view.status] ?? -1)) view.status = old.status;
    list[i] = view;
  } else {
    list.push(view);
  }
  if (S.current !== friend) return;
  const el = document.querySelector(`.msg[data-mid="${CSS.escape(view.id)}"]`);
  if (!el || i < 0) { const f = currentFriend(); if (f) appendMessage(f, i < 0 ? list[list.length - 1] : view); return; }
  const prev = list[i - 1] && dayLabel(list[i - 1].at) === dayLabel(view.at) ? list[i - 1] : null;
  el.replaceWith(messageEl(view, prev));
  if (viewerMid() === view.id) refreshMedia(view);
}

async function sendFilesResult(friend, results) {
  for (const r of results || []) {
    if (!r) continue;
    if (r.ok) applyMsg(friend, r.result);
    else toast(`Файл не отправлен: ${r.error}`, 'bad');
  }
}

function renderMessages(f, scroll) {
  const box = $('messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const list = S.history.get(f.id) || [];
  const parts = [];
  let lastDay = '';
  let prev = null;
  for (const m of list) {
    const d = dayLabel(m.at);
    if (d !== lastDay) { parts.push(h('div', { class: 'day', text: d })); lastDay = d; prev = null; }
    parts.push(messageEl(m, prev));
    prev = m;
  }
  if (!list.length) {
    parts.push(h('div', { class: 'day', text: f.state === 'saved'
      ? 'Пока пусто. Пишите сюда заметки себе или сохраняйте сообщения из чатов: «⋯» у сообщения → «В избранное».'
      : f.state === 'group' ? `Это начало группы «${f.name}». Новые участники видят переписку с момента, как вошли.`
      : `Это начало переписки с ${f.name}. Сверьте код чата — он должен совпасть у вас обоих.` }));
  }
  box.replaceChildren(...parts);
  S.renderedFor = f.id;
  if (scroll || nearBottom) box.scrollTop = box.scrollHeight;
}

/** Дописать одно новое сообщение в конец ленты, не трогая остальные. */
function appendMessage(f, m) {
  const list = S.history.get(f.id) || [];
  const idx = list.indexOf(m);
  if (S.renderedFor !== f.id || idx <= 0) { renderMessages(f, true); return; }
  const box = $('messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  const prev = list[idx - 1];
  const sameDay = dayLabel(prev.at) === dayLabel(m.at);
  if (!sameDay) box.append(h('div', { class: 'day', text: dayLabel(m.at) }));
  const el = messageEl(m, sameDay ? prev : null);
  el.classList.add('arrive'); // новое — выплывает (в «Графоне»)
  box.append(el);
  // Долгий разговор: не держим в ленте больше ~800 сообщений — старые убираем (история остаётся в ядре).
  if (list.length > 1000 && nearBottom) {
    list.splice(0, list.length - 800);
    const msgs = box.querySelectorAll(':scope > .msg');
    const extra = msgs.length - 800;
    if (extra > 0) {
      const stop = msgs[extra];
      while (box.firstChild && box.firstChild !== stop) box.firstChild.remove();
    }
  }
  if (nearBottom || m.dir === 'out') box.scrollTop = box.scrollHeight;
}

// ---------- Действия ----------
async function acceptRequest(f, btn) {
  if (btn) btn.disabled = true;
  try {
    await call('accept', { id: f.id });
    toast(`Вы с ${f.name} теперь друзья. Отправляю подтверждение.`, 'ok');
    S.current = f.id;
    S.friends = await call('friends');
    await selectFriend(f.id);
  } catch (err) {
    toast(`Не получилось принять: ${err.message}`, 'bad');
    if (btn) btn.disabled = false;
  }
}

async function declineRequest(f) {
  try {
    await call('decline', { id: f.id });
    if (S.current === f.id) S.current = null;
    S.history.delete(f.id);
  } catch (err) { toast(err.message, 'bad'); }
}

async function sendMessage() {
  const input = $('composerInput');
  const text = input.value.trim();
  const f = currentFriend();
  if (!text || !f || S.sending) return;
  S.sending = true;
  try {
    if (S.compose?.mode === 'edit') {
      applyMsg(f.id, await call('edit', { id: f.id, mid: S.compose.m.id, text }));
      input.value = '';
      cancelCompose();
      autosize();
      return;
    }
    await waitLinkPreview(text);
    const link = linkForSend(text);
    // Пока ждали превью, человек мог дописать — стираем поле, только если в нём всё ещё отправленный текст.
    const clearInput = () => { if (input.value.trim() === text) input.value = ''; };
    if (f.state === 'saved') {
      const m = await call('saved_add', { text, link });
      clearInput();
      clearLinkBar();
      autosize();
      addSaved(m);
      return;
    }
    const args = { id: f.id, text, link };
    if (S.compose?.mode === 'reply') args.reply = S.compose.m.id;
    const m = withLateStatus(await call('send', args));
    clearInput();
    clearLinkBar();
    if (S.compose) cancelCompose();
    autosize();
    const list = S.history.get(f.id) || [];
    S.history.set(f.id, list);
    if (!list.some((x) => x.id === m.id)) { list.push(m); appendMessage(f, m); }
    burstFor(text);
  } catch (err) {
    toast(`Не отправлено: ${err.message}`, 'bad');
  } finally {
    S.sending = false;
  }
}

function autosize() {
  const t = $('composerInput');
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight + 2, 180)}px`;
}

// ---------- Диалоги ----------
function openInvite() {
  const me = S.me;
  if (!me?.hasProfile) return;
  $('invName').textContent = me.name;
  $('invCode').textContent = me.code;
  $('invAddr').textContent = me.addr || 'нет';
  $('invLink').value = me.invite;
  const warn = $('invWarn');
  if (!S.net?.address) { warn.textContent = 'У вас нет адреса в сети — друг не сможет подключиться по этой ссылке.'; warn.hidden = false; }
  else if (!S.net.radmin) { warn.textContent = 'В ссылке адрес домашней сети: она сработает только у тех, кто подключён к той же сети. Для друзей издалека включите Radmin VPN.'; warn.hidden = false; }
  else warn.hidden = true;
  $('inviteDlg').showModal();
  $('invLink').select();
}

let checkSeq = 0;
// ---------- Добавить друга: по коду или по приглашению ----------
// Ответы ядра на поиск по коду и «покажи профиль» приходят событиями — ждём их по номеру запроса.
const WAIT = new Map();
function waitEvent(key, ms) {
  return new Promise((resolve) => {
    const t = setTimeout(() => { WAIT.delete(key); resolve(null); }, ms);
    WAIT.set(key, (ev) => { clearTimeout(t); WAIT.delete(key); resolve(ev); });
  });
}
const looksLikeCode = (t) => !/^som:/i.test(t) && /^[0-9a-z]{4}[\s-]?[0-9a-z]{4}$/i.test(t.trim());
/** Предпросмотр найденного: фото, имя, статус, «о себе», код и адрес. card — визитка (может ещё не прийти). */
function foundEl(r, card) {
  const img = card?.avatar ? `data:image/jpeg;base64,${card.avatar}` : null;
  const st = card ? [card.emoji, card.status].filter(Boolean).join(' ') : '';
  return h('div', { class: 'add-card' },
    avatar(r.id, card?.name || r.name, { size: 'big', img, color: card?.color, frame: card?.frame || '' }),
    h('div', { class: 'add-card-main' },
      h('div', { class: 'row-name', text: card?.name || r.name }),
      st ? h('div', { class: 'add-card-status', text: st }) : null,
      card?.about ? h('div', { class: 'add-card-about', text: card.about }) : null,
      h('div', { class: 'row-sub' }, 'Код: ', h('b', { class: 'code', text: r.code }), r.addr ? ` · ${r.addr}` : ''),
      card === undefined ? h('div', { class: 'row-sub muted', text: 'Загружаю профиль…' }) : null));
}
async function findByCode(text, seq) {
  const box = $('addPreview');
  const go = $('addGo');
  box.replaceChildren(h('div', { class: 'add-searching' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), `Ищу ${text.toUpperCase()} в вашей сети…`));
  box.hidden = false;
  let q;
  try { q = await call('find_code', { code: text }); } catch (err) { if (seq === checkSeq) box.replaceChildren(h('div', { class: 'bad', text: err.message })); return; }
  const ev = await waitEvent(`found:${q.qid}`, 6000);
  if (seq !== checkSeq) return;
  const list = ev?.results || [];
  if (!list.length) {
    box.replaceChildren(h('div', { class: 'add-none' },
      h('b', { text: `Не нашёл ${q.code} в сети.` }),
      h('p', { text: 'Человек должен быть в Som прямо сейчас и в той же сети Radmin VPN, что и вы (или в той же домашней сети). Проверьте код. Если вы в разных сетях — попросите у него ссылку-приглашение («Моё приглашение») и вставьте её сюда.' })));
    return;
  }
  const r = list[0];
  const known = { me: 'Это ваш собственный код.', friend: `${r.name} уже у вас в друзьях.`, incoming: `${r.name} уже отправил(а) вам заявку — примите её в списке слева.`, outgoing: `Заявка для ${r.name} уже отправлена. Можно отправить ещё раз.` }[r.known];
  const note = () => (known ? [h('p', { class: 'add-known', text: known })] : []);
  box.replaceChildren(foundEl(r, undefined), ...note());
  if (!r.known || r.known === 'outgoing' || r.known === 'member') { S.addInvite = r.invite; go.disabled = false; }
  // Профиль — прямо у найденного: подключаемся и просим визитку.
  if (r.known === 'me') return;
  call('peek', { invite: r.invite, qid: `a${seq}` }).catch(() => {});
  const c = await waitEvent(`card:a${seq}`, 9000);
  if (seq !== checkSeq) return;
  box.replaceChildren(foundEl(r, c?.card || null), ...note());
}
async function checkInvite() {
  const text = $('addInput').value.trim();
  const box = $('addPreview');
  const go = $('addGo');
  go.disabled = true;
  S.addInvite = null;
  S.addMember = null;
  if (!text) { box.hidden = true; return; }
  const seq = ++checkSeq;
  if (looksLikeCode(text)) { await findByCode(text, seq); return; }
  try {
    const inv = await call('check_invite', { invite: text });
    if (seq !== checkSeq) return;
    const r = { id: inv.code, name: inv.name, code: inv.code, addr: inv.addr };
    box.replaceChildren(foundEl(r, undefined));
    box.hidden = false;
    S.addInvite = text;
    go.disabled = false;
    // Если человек сейчас в сети — покажем его фото и профиль.
    call('peek', { invite: text, qid: `a${seq}` }).catch(() => {});
    const c = await waitEvent(`card:a${seq}`, 9000);
    if (seq === checkSeq) box.replaceChildren(foundEl(r, c?.card || null));
  } catch (err) {
    if (seq !== checkSeq) return;
    box.replaceChildren(h('div', { class: 'bad', text: `Приглашение не подходит: ${err.message}` }));
  }
  box.hidden = false;
}

// ---------- Человек, который не в друзьях: заявка, участник группы ----------
function openPerson(p) {
  if (!p) return;
  const f = S.friends.find((x) => x.id === p.id);
  if (f?.state === 'friend') { selectFriend(f.id).then(openFriendInfo); return; }
  const who = f || p;
  const dlg = $('personDlg');
  dlg.dataset.id = who.id;
  fillPerson(who);
  if (!dlg.open) dlg.showModal();
}
function fillPerson(p) {
  $('pdCard').replaceChildren(...cardEl({ ...p, presence: null, state: p.state }, { autoplayMusic: true }));
  $('pdCode').textContent = p.code || '—';
  const btn = (text, cls, onclick) => h('button', { class: `btn ${cls}`, type: 'button', text, onclick });
  const close = () => $('personDlg').close();
  let hint = '';
  const acts = [];
  if (p.state === 'incoming') {
    hint = 'Хочет добавить вас в друзья. Сверьте код с тем, что он(а) вам назвал(а).';
    acts.push(btn('Отклонить', 'danger', () => { close(); declineRequest(p); }), h('span', { class: 'spacer' }), btn('Принять', 'primary', (e) => { close(); acceptRequest(p, e.currentTarget); }));
  } else if (p.state === 'outgoing') {
    hint = p.requestDelivered ? 'Заявка доставлена — ждём ответа.' : 'Заявка ждёт отправки: Som отправит её, как только достучится.';
    acts.push(h('span', { class: 'spacer' }), btn('Закрыть', 'primary', close));
  } else {
    hint = 'Участник общей группы, не в друзьях. Видно то, что он(а) показывает всем.';
    acts.push(h('span', { class: 'spacer' }), btn('Закрыть', '', close), btn('Добавить в друзья', 'primary', async (e) => {
      e.currentTarget.disabled = true;
      try { const r = await call('add_friend', { id: p.id }); close(); toast(`Заявка для ${r.name} готова. Som отправит её, как только достучится.`, 'ok'); } catch (err) { toast(err.message, 'bad'); e.currentTarget.disabled = false; }
    }));
  }
  $('pdHint').textContent = hint;
  $('pdActions').replaceChildren(...acts);
}
/** Друг или участник поменял профиль — открытые окна с ним обновляются сразу. */
function refreshOpenCards() {
  const fd = $('friendDlg');
  if (fd.open) {
    const f = S.friends.find((x) => x.id === fd.dataset.friend);
    if (f) { $('fdCard').replaceChildren(...cardEl(f, { autoplayMusic: true })); $('fdSeen').textContent = f.online ? 'сейчас' : (f.lastSeen ? seenAgo(f.lastSeen) : (f.hideSeen ? 'скрыто' : 'ещё не встречались')); $('fdCall').disabled = !f.online; }
  }
  const pd = $('personDlg');
  if (pd.open) {
    const id = pd.dataset.id;
    const f = S.friends.find((x) => x.id === id);
    const m = !f ? S.groups.flatMap((g) => g.members || []).find((x) => x.id === id) : null;
    if (f?.state === 'friend') pd.close(); else if (f || m) fillPerson(f || memberPerson(m));
  }
  if ($('groupDlg').open) renderGroupInfo();
}
/** Участник группы как «человек»: для карточки и окна профиля. */
const memberPerson = (m) => ({ id: m.id, name: m.name, color: m.color, frame: m.frame, avatarV: m.avatarV, statusText: m.statusText, statusEmoji: m.statusEmoji, statusUntil: m.statusUntil, about: m.about, code: m.code, state: 'member' });

function openAdd(prefill = '') {
  $('addInput').value = prefill;
  $('addPreview').hidden = true;
  $('addGo').disabled = true;
  $('addDlg').showModal();
  $('addInput').focus();
  if (prefill) checkInvite();
}

async function addFriend() {
  const go = $('addGo');
  go.disabled = true;
  try {
    const r = await call('add_friend', S.addMember ? { id: S.addMember } : { invite: S.addInvite || $('addInput').value.trim() });
    $('addDlg').close();
    toast(`Заявка для ${r.name} готова. Som отправит её, как только достучится.`, 'ok');
    S.friends = await call('friends');
    await selectFriend(r.id);
  } catch (err) {
    toast(err.message, 'bad');
    go.disabled = false;
  }
}

// ---------- Профили ----------
/** Карточка человека: полоса цвета, фото, имя, статус, «О себе». p — друг или я. */
// music: undefined — взять из баннера, null — без музыки, { url, name, dur } — эта (предпросмотр в редакторе).
// autoplayMusic — чужая карточка: песня включается сама (если человек это не выключил).
function cardEl(p, { self = false, img = null, animUrl = null, bannerUrl = null, bannerAnimUrl = null, music, autoplayMusic = false } = {}) {
  const color = p.color || colorFor(p.id || 'me');
  const banner = h('div', { class: 'pc-banner' });
  banner.style.background = color;
  const key = self ? 'me' : p.id;
  const putBanner = (u) => { if (!u) return; const im = h('img', { alt: '' }); im.src = u; banner.prepend(im); banner.classList.add('has-img'); };
  // Анимированный баннер — поверх обложки; при «Не анимировать» остаётся только обложка.
  const putBannerAnim = (u) => {
    if (!u || noAnim()) return;
    const v = h('video', { 'aria-hidden': 'true' });
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.addEventListener('ended', () => { v.currentTime = 0; v.play().catch(() => {}); });
    v.addEventListener('playing', () => v.classList.add('on'), { once: true });
    v.src = u;
    banner.append(v);
    banner.classList.add('has-img');
    v.play().catch(() => {});
  };
  const musicBox = h('div', { class: 'pc-music-box' });
  const putMusic = (m) => { if (m?.url) musicBox.replaceChildren(musicRow(m, { autoplay: autoplayMusic && !self, self })); };
  if (bannerUrl) putBanner(bannerUrl);
  else if (p.banner) {
    banner.classList.add('has-img');
    bannerParts(key, p.banner).then((b) => {
      if (b?.url) putBanner(b.url);
      else if (!banner.querySelector('video')) banner.classList.remove('has-img');
      if (music === undefined && !p.music) putMusic(b?.music);
    });
  }
  if (music) putMusic(music);
  else if (music === undefined && p.music) fieldMusic(key, p).then(putMusic);
  if (bannerAnimUrl) putBannerAnim(bannerAnimUrl);
  else if (p.bannerAnim && !noAnim()) mediaUrl(key, 'banner_anim', p.bannerAnim).then(putBannerAnim);
  const av = avatar(p.id || 'me', p.name, {
    size: 'huge', presence: self ? p.effective : (p.state === 'friend' ? p.presence : null), avatarV: img ? 0 : p.avatarV, color: p.color, self, img,
    anim: animUrl ? null : p.anim, animUrl, always: true, frame: p.frame || '',
  });
  const bday = birthdayText(p.birthday);
  const pres = self ? p.effective : p.presence;
  const line = [PRESENCE[pres] || '', statusOf(p)].filter(Boolean).join(' · ');
  const game = self ? (p.activity?.game && p.effective !== 'invisible' ? p.activity.game : '') : gameOf(p);
  return [
    banner,
    h('div', { class: 'pc-head' }, av),
    h('div', { class: 'pc-main' },
      h('div', { class: 'pc-name', text: p.name || '—' }),
      line ? h('div', { class: 'pc-status', dataset: { p: pres || '' }, text: line }) : null,
      musicBox,
      game ? h('div', { class: 'pc-activity' }, h('span', { 'aria-hidden': 'true', text: '🎮' }),
        h('span', {}, 'Играет в ', h('b', { text: game })),
        p.activity?.since ? h('span', { class: 'muted', text: `· ${fmtDur(Date.now() - p.activity.since)}` }) : null) : null,
      p.about ? h('div', { class: 'pc-about' }, h('b', { text: 'О себе' }), h('p', { text: p.about })) : null,
      bday ? h('div', { class: 'pc-about pc-bday' }, h('b', { text: 'День рождения' }), h('p', { text: bday })) : null),
  ];
}

// ---------- День рождения ----------
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
/** «ГГГГ-ММ-ДД» или «--ММ-ДД» → { y, m, d } (y = 0, если год не указан). */
function parseBday(b) {
  const m = /^(\d{4}|-)-(\d{2})-(\d{2})$/.exec(b || '');
  return m ? { y: m[1] === '-' ? 0 : Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
}
function isBirthdayToday(b) {
  const p = parseBday(b);
  const t = new Date();
  return Boolean(p) && p.m === t.getMonth() + 1 && p.d === t.getDate();
}
function birthdayText(b) {
  const p = parseBday(b);
  if (!p) return '';
  let s = `${p.d} ${MONTHS[p.m - 1]}`;
  if (p.y) {
    const t = new Date();
    let age = t.getFullYear() - p.y;
    if (t.getMonth() + 1 < p.m || (t.getMonth() + 1 === p.m && t.getDate() < p.d)) age -= 1;
    s += ` ${p.y} · ${age} ${plural(age, 'год', 'года', 'лет')}`;
  }
  return isBirthdayToday(b) ? `🎂 ${s} — сегодня!` : `🎂 ${s}`;
}
/** У друга сегодня день рождения — напоминаем один раз за день. */
function birthdayReminders() {
  const today = new Date().toISOString().slice(0, 10);
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem('som.bday.seen') || '{}'); } catch { seen = {}; }
  let changed = false;
  for (const f of S.friends) {
    if (f.state !== 'friend' || !isBirthdayToday(f.birthday) || seen[f.id] === today) continue;
    seen[f.id] = today;
    changed = true;
    toast(`🎂 Сегодня день рождения: ${f.name}! Поздравьте — откройте чат.`, 'ok', 9000);
    notifyOS({ title: `🎂 День рождения: ${f.name}`, text: 'Сегодня! Поздравьте друга.', chat: f.id, from: f, kind: 'note' });
  }
  if (changed) { try { localStorage.setItem('som.bday.seen', JSON.stringify(seen)); } catch { /* не страшно */ } }
}

let noteTimer = 0;
function openFriendInfo() {
  const f = currentFriend();
  if (f?.state === 'group') { openGroupInfo(); return; }
  if (!f || f.state === 'saved') return;
  $('fdCard').replaceChildren(...cardEl(f, { autoplayMusic: true }));
  $('fdNote').value = f.note || '';
  $('fdCode').textContent = f.code;
  $('fdGroup').textContent = f.groupCode || '—';
  $('fdAddr').textContent = f.addr;
  $('fdSeen').textContent = f.online ? 'сейчас' : (f.lastSeen ? seenAgo(f.lastSeen) : (f.hideSeen ? 'скрыто' : 'ещё не встречались'));
  $('fdRemove').textContent = f.state === 'friend' ? 'Удалить из друзей' : 'Удалить заявку';
  $('fdCall').hidden = f.state !== 'friend';
  $('fdCall').disabled = !f.online;
  $('friendDlg').dataset.friend = f.id;
  $('friendDlg').showModal();
}

// Мой профиль: редактор с предпросмотром.
const COLORS = ['', '#c9b38a', '#c48a5a', '#c7a3a0', '#b7aacb', '#a9b6c8', '#7fa0a8', '#9fb7a4', '#5f7f6a'];
// music: 'keep' — как сейчас, null — убрать, { audio, url, name, dur } — новая. cur — что сейчас в баннере (картинка и музыка).
const PF = { avatar: 'keep', url: null, color: '', anim: 'keep', animUrl: null, banner: 'keep', bannerUrl: null, bannerAnim: 'keep', bannerAnimUrl: null, emoji: '', src: null, bannerSrc: null, auto: false, music: 'keep', cur: null, curMusic: null, musicBusy: false };
/** Музыка, которая будет в профиле после сохранения: { url, name, dur, audio } или null. */
function pfMusic() {
  if (PF.music === 'keep') {
    if (PF.curMusic) return { ...PF.curMusic };
    return PF.cur?.music ? { ...PF.cur.music, audio: PF.cur.audio } : null;
  }
  return PF.music;
}
function pfValues() {
  const me = S.me || {};
  return {
    id: me.id, name: $('pfName').value.trim() || me.name, statusText: $('pfStatus').value.trim(), statusEmoji: PF.emoji, about: $('pfAbout').value.trim(),
    color: PF.color, effective: me.effective, avatarV: PF.avatar === null ? 0 : me.avatarV, activity: me.activity,
    anim: PF.anim === 'keep' ? me.anim : null, banner: PF.banner === 'keep' ? me.banner : null,
    bannerAnim: PF.bannerAnim === 'keep' ? me.bannerAnim : null,
    frame: me.frame, birthday: pfBirthday(),
  };
}
/** Дата из полей редактора: «ГГГГ-ММ-ДД», «--ММ-ДД», "" — не указана, null — заполнено не до конца. */
function pfBirthday() {
  const d = Number($('pfBdDay').value);
  const m = Number($('pfBdMonth').value);
  const yRaw = $('pfBdYear').value.trim();
  if (!d && !m && !yRaw) return '';
  if (!d || !m) return null;
  const y = Number(yRaw);
  if (yRaw && !(y >= 1900 && y <= new Date().getFullYear())) return null;
  const mm = String(m).padStart(2, '0');
  const dd = String(d).padStart(2, '0');
  return y ? `${y}-${mm}-${dd}` : `--${mm}-${dd}`;
}
function renderPf() {
  const v = pfValues();
  const img = typeof PF.avatar === 'string' && PF.avatar !== 'keep' ? PF.url : null;
  const animUrl = PF.anim instanceof Uint8Array ? PF.animUrl : null;
  const bannerUrl = PF.banner instanceof Uint8Array ? PF.bannerUrl : null;
  const bannerAnimUrl = PF.bannerAnim instanceof Uint8Array ? PF.bannerAnimUrl : null;
  const music = pfMusic();
  $('pfPreview').replaceChildren(...cardEl(v, { self: true, img, animUrl, bannerUrl, bannerAnimUrl, music: music ? { url: music.url, name: music.name, dur: music.dur } : null }));
  $('pfAvatar').replaceChildren(avatar(v.id || 'me', v.name, { size: 'huge', avatarV: img ? 0 : v.avatarV, color: v.color, self: true, img, anim: animUrl ? null : v.anim, animUrl, always: true }));
  $('pfAboutCount').textContent = `${$('pfAbout').value.length}/190`;
  $('pfPhotoRemove').hidden = !(img || v.avatarV);
  $('pfPhotoRedo').hidden = !PF.src;
  // Подложка под музыку — не баннер: её не показываем и «Убрать» не предлагаем.
  const hasBanner = Boolean(bannerUrl || (v.banner && !(PF.banner === 'keep' && PF.cur && !PF.cur.url)));
  $('pfBannerRemove').hidden = !hasBanner;
  $('pfBanner').textContent = hasBanner ? 'Заменить…' : 'Выбрать картинку…';
  $('pfMusic').textContent = PF.musicBusy ? 'Готовлю…' : music ? 'Заменить…' : 'Выбрать музыку…';
  $('pfMusic').disabled = PF.musicBusy;
  $('pfMusicRemove').hidden = !music || PF.musicBusy;
  $('pfMusicName').hidden = !music && !PF.musicBusy;
  $('pfMusicName').textContent = PF.musicBusy ? 'Перевожу песню в формат профиля — это несколько секунд.'
    : music ? `${music.name} · ${fmtMusic(music.dur)} · ${(music.audio?.length / 1048576 || 0).toFixed(1).replace('.', ',')} МБ` : '';
  $('pfEmoji').textContent = PF.emoji || '🙂';
  $('pfEmoji').classList.toggle('empty', !PF.emoji);
  const preset = COLORS.includes(PF.color);
  for (const b of $('pfColors').querySelectorAll('[data-c]')) b.setAttribute('aria-pressed', String(!PF.auto && b.dataset.c === PF.color));
  const own = $('pfColors').querySelector('.sw.custom');
  if (own) {
    own.setAttribute('aria-pressed', String(!PF.auto && !preset));
    own.style.setProperty('--own', !preset && PF.color ? PF.color : 'transparent');
    own.querySelector('input').value = PF.color || '#7fa0a8';
  }
  $('pfColors').querySelector('.sw-auto')?.setAttribute('aria-pressed', String(PF.auto));
}
// «Авто»: цвет профиля из фото (или баннера) — спокойный, в тон самой картинке.
async function pickAutoColor() {
  const me = S.me || {};
  const urls = [];
  if (typeof PF.avatar === 'string' && PF.avatar !== 'keep' && PF.url) urls.push(PF.url);
  else if (PF.avatar !== null && me.avatarV) urls.push(await avatarUrl('me', me.avatarV));
  if (PF.banner instanceof Uint8Array && PF.bannerUrl) urls.push(PF.bannerUrl);
  else if (PF.banner === 'keep' && me.banner) urls.push((await bannerParts('me', me.banner))?.url);
  for (const u of urls.filter(Boolean)) {
    const c = await toneOf(u).catch(() => null);
    if (c) return c;
  }
  return '';
}
async function toneOf(url) {
  const bmp = await createImageBitmap(await (await fetch(url)).blob());
  const cv = document.createElement('canvas');
  cv.width = 48;
  cv.height = 48;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, 48, 48);
  bmp.close();
  const d = ctx.getImageData(0, 0, 48, 48).data;
  // Гистограмма оттенков: насыщенные и не слишком тёмные/светлые точки весят больше.
  const bins = Array.from({ length: 24 }, () => ({ w: 0, x: 0, y: 0, s: 0, l: 0 }));
  let grey = 0;
  let greyL = 0;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i] / 255; const g = d[i + 1] / 255; const b = d[i + 2] / 255;
    const max = Math.max(r, g, b); const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
    if (s < 0.12) { grey += 1; greyL += l; continue; }
    let hh = max === r ? ((g - b) / (max - min)) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4;
    hh = ((hh * 60) + 360) % 360;
    const w = s * (1 - Math.abs(l - 0.5) * 1.6);
    if (w <= 0) continue;
    const bin = bins[Math.floor(hh / 15) % 24];
    bin.w += w; bin.x += Math.cos((hh * Math.PI) / 180) * w; bin.y += Math.sin((hh * Math.PI) / 180) * w; bin.s += s * w; bin.l += l * w;
  }
  const best = bins.reduce((a, b) => (b.w > a.w ? b : a));
  const hsl = (hh, ss, ll) => {
    const k = (n) => (n + hh / 30) % 12;
    const a = ss * Math.min(ll, 1 - ll);
    const f = (n) => Math.round(255 * (ll - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
    return `#${[f(0), f(8), f(4)].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  };
  if (best.w < 2) return hsl(200, 0.08, Math.max(0.42, Math.min(0.62, grey ? greyL / grey : 0.55))); // почти серая картинка
  const hh = ((Math.atan2(best.y, best.x) * 180) / Math.PI + 360) % 360;
  return hsl(hh, Math.max(0.22, Math.min(0.42, best.s / best.w)), Math.max(0.52, Math.min(0.66, best.l / best.w)));
}
async function setAutoColor() {
  PF.auto = true;
  try { localStorage.setItem('som.colorAuto', '1'); } catch { /* не страшно */ }
  const c = await pickAutoColor();
  if (!PF.auto) return;
  PF.color = c;
  renderPf();
  if (!c) { $('pfNote').textContent = 'Чтобы подобрать цвет, поставьте фото или баннер.'; $('pfNote').dataset.kind = ''; $('pfNote').hidden = false; }
}
function setColor(c) {
  PF.auto = false;
  try { localStorage.setItem('som.colorAuto', '0'); } catch { /* не страшно */ }
  PF.color = c;
  renderPf();
}
function untilValue() {
  const v = $('pfUntil').value;
  if (v === 'keep') return S.me?.statusUntil || 0;
  if (v === 'today') { const d = new Date(); d.setHours(23, 59, 59, 0); return d.getTime(); }
  const m = Number(v) || 0;
  return m ? Date.now() + m * 60000 : 0;
}
async function editPhoto(file, mode) {
  try {
    $('pfNote').hidden = true;
    const r = await openAvatarEditor(file, mode);
    if (!r) return;
    if (mode === 'banner') { PF.banner = r.banner; PF.bannerUrl = r.url; PF.bannerAnim = r.anim || null; PF.bannerAnimUrl = r.animUrl || null; PF.bannerSrc = file; } else {
      PF.avatar = r.b64;
      PF.url = r.url;
      PF.anim = r.anim || null;
      PF.animUrl = r.animUrl;
      PF.src = file;
    }
    renderPf();
    if (PF.auto) setAutoColor();
  } catch (err) {
    $('pfNote').textContent = `${mode === 'banner' ? 'Баннер' : 'Фото'}: ${err.message}`;
    $('pfNote').dataset.kind = 'bad';
    $('pfNote').hidden = false;
  }
}
function openProfile(focus) {
  const me = S.me;
  if (!me) return;
  Object.assign(PF, { avatar: 'keep', url: null, anim: 'keep', animUrl: null, banner: 'keep', bannerUrl: null, bannerAnim: 'keep', bannerAnimUrl: null, src: null, bannerSrc: null, music: 'keep', cur: null, curMusic: null, musicBusy: false });
  if (me.music) {
    const mv = me.music;
    fieldMusic('me', me).then((m) => { if (S.me?.music === mv && m) { PF.curMusic = m; if ($('profileDlg').open) renderPf(); } });
  }
  // Что сейчас в баннере: картинка или подложка, есть ли музыка — нужно, чтобы сохранить одно, не потеряв другое.
  if (me.banner) {
    const fid = me.banner;
    bannerParts('me', fid).then((b) => { if (S.me?.banner === fid && !PF.cur) { PF.cur = b || { url: null, music: null, jpeg: null, audio: null, failed: true }; if ($('profileDlg').open) renderPf(); } });
  }
  PF.color = me.color || '';
  try { PF.auto = localStorage.getItem('som.colorAuto') === '1'; } catch { PF.auto = false; }
  PF.emoji = statusOf(me) ? me.statusEmoji || '' : '';
  $('pfName').value = me.name || '';
  $('pfStatus').value = statusOf(me) ? me.statusText || '' : '';
  const until = $('pfUntil');
  until.querySelector('option[value="keep"]')?.remove();
  if (me.statusUntil > Date.now() && statusOf(me)) {
    until.prepend(h('option', { value: 'keep', text: `До ${fmtTime.format(new Date(me.statusUntil))}` }));
    until.value = 'keep';
  } else until.value = '0';
  $('pfAbout').value = me.about || '';
  const bd = parseBday(me.birthday);
  $('pfBdDay').value = bd ? String(bd.d) : '';
  $('pfBdMonth').value = bd ? String(bd.m) : '';
  $('pfBdYear').value = bd?.y ? String(bd.y) : '';
  $('pfNote').hidden = true;
  const ownInput = h('input', { type: 'color', 'aria-label': 'Свой цвет' });
  ownInput.addEventListener('input', () => setColor(ownInput.value));
  $('pfColors').replaceChildren(...COLORS.map((c) => {
    const b = h('button', { type: 'button', class: c ? 'sw' : 'sw none', dataset: { c }, title: c ? c : 'Без цвета', 'aria-label': c ? `Цвет ${c}` : 'Без цвета', onclick: () => setColor(c) });
    if (c) b.style.background = c;
    return b;
  }),
  h('label', { class: 'sw custom', title: 'Свой цвет — любой' }, ownInput),
  h('button', { type: 'button', class: 'btn small sw-auto', title: 'Подобрать цвет по фото или баннеру', onclick: () => setAutoColor() }, 'Авто'));
  renderPf();
  $('profileDlg').showModal();
  (focus === 'status' ? $('pfStatus') : $('pfName')).focus();
}

/**
 * Что отдать ядру как баннер. Музыка живёт внутри файла баннера, поэтому меняется одно — пересобираем файл:
 * картинка (новая, прежняя или подложка цвета профиля) + музыка (новая или прежняя).
 */
async function pfBannerToSave() {
  const me = S.me || {};
  if (me.banner && (!PF.cur || PF.cur.failed)) PF.cur = await bannerParts('me', me.banner); // ещё не дочитали
  if (me.banner && !PF.cur) {
    // Баннер не прочитался: если музыку не трогаем, сохраняем как раньше, иначе можно потерять картинку.
    if (PF.music === 'keep') return PF.banner;
    throw new Error('не получилось прочитать нынешний баннер — закройте профиль и откройте снова');
  }
  const hadMusic = Boolean(me.banner && PF.cur?.music);
  if (PF.music === 'keep' && !(hadMusic && PF.banner !== 'keep')) return PF.banner; // музыку не трогали — как раньше
  const music = pfMusic();
  let jpeg = null;
  if (PF.banner instanceof Uint8Array) jpeg = PF.banner;
  else if (PF.banner === 'keep') jpeg = PF.cur?.jpeg || null;
  if (!music) return jpeg; // музыку убрали: остаётся картинка (или ничего)
  const carrier = !jpeg;
  return packMusic(carrier ? await carrierJpeg(PF.color) : jpeg, music.audio, { name: music.name, dur: music.dur, carrier });
}

/**
 * С новым ядром у музыки своё поле: баннер — только картинка. Если в баннере ещё сидит музыка старого вида,
 * картинку отделяем (подложку убираем), а музыку переносим в поле, если её там нет.
 * → { banner, music: Uint8Array | null | 'keep', music_name, music_dur }
 */
async function pfFieldsToSave() {
  const me = S.me || {};
  if (me.banner && (!PF.cur || PF.cur.failed)) PF.cur = await bannerParts('me', me.banner);
  const legacy = Boolean(me.banner && PF.cur?.meta);
  let banner = PF.banner;
  if (banner === 'keep' && legacy) banner = PF.cur.jpeg ? PF.cur.jpeg.slice() : null;
  let music = 'keep';
  if (PF.music === null) music = null;
  else if (PF.music && PF.music !== 'keep') music = PF.music;
  else if (legacy && !me.music && PF.cur.audio) music = { audio: PF.cur.audio, name: PF.cur.meta.name, dur: PF.cur.meta.dur };
  if (!music || music === 'keep') return { banner, music };
  return { banner, music: music.audio.slice(), music_name: music.name, music_dur: music.dur };
}

async function saveProfile() {
  const btn = $('pfSave');
  btn.disabled = true;
  try {
    const v = pfValues();
    if (!v.name) throw new Error('введите имя');
    if (v.birthday === null) throw new Error('день рождения: выберите и день, и месяц (год — по желанию, четыре цифры)');
    if (PF.musicBusy) throw new Error('подождите, песня ещё готовится');
    const media = hasMusicField(S.me) ? await pfFieldsToSave() : { banner: await pfBannerToSave() };
    const r = await window.som.saveProfile({
      name: v.name, status: v.statusText, emoji: PF.emoji, until: untilValue(), about: v.about, color: PF.color,
      avatar: PF.avatar, anim: PF.anim, banner_anim: PF.bannerAnim, ...media,
    });
    if (!r || !r.ok) throw new Error(r?.error || 'ядро не ответило');
    S.me = { ...S.me, ...r.result };
    if ((S.me.birthday || '') !== v.birthday) S.me = await call('set_birthday', { birthday: v.birthday });
    renderMe();
    $('profileDlg').close();
    toast('Профиль сохранён. Друзья в сети увидят его сразу, остальные — когда появятся.', 'ok');
  } catch (err) {
    $('pfNote').textContent = err.message;
    $('pfNote').dataset.kind = 'bad';
    $('pfNote').hidden = false;
  } finally {
    btn.disabled = false;
  }
}

// ---------- Мой профиль: щелчок по себе ----------
const MP = { emoji: '', dirty: false, saving: null };
function mpUntilValue() {
  const v = $('mpUntil').value;
  if (v === 'keep') return S.me?.statusUntil || 0;
  if (v === 'today') { const d = new Date(); d.setHours(23, 59, 59, 0); return d.getTime(); }
  const m = Number(v) || 0;
  return m ? Date.now() + m * 60000 : 0;
}
function renderMePop() {
  const me = S.me;
  if (!me) return;
  $('mpCard').replaceChildren(...cardEl(me, { self: true }));
  const cur = me.presence || 'online';
  for (const b of $('mePop').querySelectorAll('.mp-presence [data-p]')) b.setAttribute('aria-checked', String(b.dataset.p === cur));
  if (!MP.dirty) {
    MP.emoji = statusOf(me) ? me.statusEmoji || '' : '';
    $('mpStatus').value = statusOf(me) ? me.statusText || '' : '';
    const until = $('mpUntil');
    until.querySelector('option[value="keep"]')?.remove();
    if (me.statusUntil > Date.now() && statusOf(me)) {
      until.prepend(h('option', { value: 'keep', text: `до ${fmtTime.format(new Date(me.statusUntil))}` }));
      until.value = 'keep';
    } else until.value = '0';
  }
  $('mpEmoji').textContent = MP.emoji || '🙂';
  $('mpEmoji').classList.toggle('empty', !MP.emoji);
  $('mpClear').hidden = !($('mpStatus').value || MP.emoji);
  $('mpCode').textContent = `Код друга: ${me.code || ''}`;
}
/** Сохранить только статус: имя, фото и остальное — как есть. */
async function saveMyStatus() {
  const me = S.me;
  if (!me || MP.saving) return MP.saving;
  MP.saving = (async () => {
    try {
      const r = await window.som.saveProfile({
        name: me.name, status: $('mpStatus').value.trim(), emoji: MP.emoji, until: mpUntilValue(),
        about: me.about || '', color: me.color || '', avatar: 'keep',
      });
      if (!r?.ok) throw new Error(r?.error || 'ядро не ответило');
      S.me = { ...S.me, ...r.result };
      MP.dirty = false;
      renderMe();
      if ($('mePop').matches(':popover-open')) renderMePop();
      $('mpSaved').textContent = 'Сохранено';
      setTimeout(() => { $('mpSaved').textContent = ''; }, 1500);
    } catch (err) { toast(`Статус: ${err.message}`, 'bad'); } finally { MP.saving = null; }
  })();
  return MP.saving;
}
function initMePop() {
  const pop = $('mePop');
  pop.addEventListener('beforetoggle', (e) => {
    if (e.newState === 'open') {
      MP.dirty = false;
      renderMePop();
      const r = $('meBtn').getBoundingClientRect();
      pop.style.left = `${Math.max(8, r.left - 4)}px`;
      pop.style.bottom = `${Math.max(8, window.innerHeight - r.top + 8)}px`;
    } else if (MP.dirty) saveMyStatus();
  });
  pop.addEventListener('toggle', (e) => { if (e.newState === 'open') pop.querySelector('[aria-checked="true"]')?.focus(); });
  for (const b of pop.querySelectorAll('.mp-presence [data-p]')) {
    b.addEventListener('click', async () => {
      try { S.me = { ...S.me, ...(await call('set_presence', { chosen: b.dataset.p })) }; renderMe(); renderMePop(); } catch (err) { toast(err.message, 'bad'); }
    });
  }
  $('mpStatus').addEventListener('input', () => { MP.dirty = true; $('mpClear').hidden = !($('mpStatus').value || MP.emoji); });
  $('mpStatus').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveMyStatus(); } });
  $('mpUntil').addEventListener('change', () => { MP.dirty = true; saveMyStatus(); });
  $('mpEmoji').addEventListener('click', (e) => showEmoji(e.currentTarget, (em) => { MP.emoji = em; MP.dirty = true; renderMePop(); saveMyStatus(); }));
  $('mpClear').addEventListener('click', () => { $('mpStatus').value = ''; MP.emoji = ''; $('mpUntil').value = '0'; MP.dirty = true; saveMyStatus(); });
  $('mpEdit').addEventListener('click', () => { pop.hidePopover(); openProfile(); });
  $('mpSettings').addEventListener('click', () => { pop.hidePopover(); openSettings(); });
  $('mpCode').addEventListener('click', () => window.som.copy(S.me.code).then(() => toast('Код друга скопирован.')));
}

// ---------- Оверлей поверх игры ----------
const OV_DEF = { mode: 'games', corner: 'tl', size: 'm', opacity: 0.85, compact: false, messages: true };
function ovCfg() {
  try { return { ...OV_DEF, ...JSON.parse(localStorage.getItem('som.overlay') || '{}') }; } catch { return { ...OV_DEF }; }
}
function setOvCfg(patch) {
  const next = { ...ovCfg(), ...patch };
  try { localStorage.setItem('som.overlay', JSON.stringify(next)); } catch { /* не страшно */ }
  renderOvSettings();
  ovPush(true);
}
// Фото для оверлея — data:-адресом: blob-ссылки этого окна в другом окне не откроются.
const ovImgs = new Map();
function ovImg(id, v) {
  if (!v) return null;
  const k = `${id}:${v}`;
  if (ovImgs.has(k)) return ovImgs.get(k);
  ovImgs.set(k, null);
  call('avatar', { id }).then((r) => { if (r.data) { ovImgs.set(k, `data:image/jpeg;base64,${r.data}`); ovPush(true); } }).catch(() => {});
  return null;
}
let ovLast = '';
let ovRang = '';
function ovPush(force = false) {
  const c = callState();
  const cfg = ovCfg();
  let callView = null;
  if (c && c.state === 'incoming' && ovRang !== c.callId) {
    ovRang = c.callId;
    const f = S.friends.find((x) => x.id === c.friend);
    window.som.overlayToast({ id: `call-${c.callId}`, kind: 'call', title: 'Входящий звонок', text: `${f?.name || 'Друг'} звонит — ответить можно в окне Som` }).catch(() => {});
  }
  if (c && c.state !== 'incoming') {
    const f = S.friends.find((x) => x.id === c.friend) || { id: c.friend, name: 'Друг' };
    const me = S.me || {};
    const ptt = audioPrefs.mode === 'ptt';
    const myFlag = c.deafened ? ['звук выкл', ''] : c.muted ? ['микрофон выкл', ''] : ptt ? [pttIsDown() ? 'говорю' : `говорить: ${audioPrefs.pttKey.label}`, 'ptt'] : ['', ''];
    const peerFlag = c.state !== 'active' ? ['соединяю…', 'ptt'] : c.peerDeafened ? ['звук выкл', ''] : c.peerMuted ? ['микрофон выкл', ''] : ['', ''];
    callView = { people: [
      { name: f.name, initials: initials(f.name), color: f.color || colorFor(f.id), img: ovImg(f.id, f.avatarV), talking: Boolean(c.talk?.peer), flag: peerFlag[0], flagKind: peerFlag[1] },
      { name: me.name || 'Вы', initials: initials(me.name), color: me.color || colorFor(me.id || 'me'), img: ovImg('me', me.avatarV), talking: Boolean(c.talk?.me) && !c.muted, flag: myFlag[0], flagKind: myFlag[1] },
    ] };
  }
  const gp = !callView ? overlayPeople() : null;
  if (gp) {
    const ptt = audioPrefs.mode === 'ptt';
    callView = { people: gp.people.map((p) => {
      const f = p.me ? (S.me || {}) : S.friends.find((x) => x.id === p.id);
      const name = p.me ? (S.me?.name || 'Вы') : memberName(gp.gid, p.id);
      const flag = p.connecting ? ['соединяю…', 'ptt'] : p.deafened ? ['звук выкл', ''] : p.muted ? ['микрофон выкл', '']
        : p.me && ptt ? [pttIsDown() ? 'говорю' : `говорить: ${audioPrefs.pttKey.label}`, 'ptt'] : ['', ''];
      return { name, initials: initials(name), color: f?.color || colorFor(p.id), img: ovImg(p.me ? 'me' : p.id, f?.avatarV), talking: p.talking, flag: flag[0], flagKind: flag[1] };
    }) };
    // Свой ряд — последним, как в личном звонке.
    callView.people.push(callView.people.shift());
  }
  const st = { cfg, call: callView };
  const j = JSON.stringify(st);
  if (j === ovLast && !force) return;
  ovLast = j;
  window.som.overlayState(st).catch(() => {});
}
function renderOvSettings() {
  const cfg = ovCfg();
  for (const [attr, key] of [['ovmode', 'mode'], ['ovcorner', 'corner'], ['ovsize', 'size']]) {
    for (const b of document.querySelectorAll(`[data-${attr}]`)) b.setAttribute('aria-pressed', String(b.dataset[attr] === cfg[key]));
  }
  $('ovOpacity').value = String(Math.round(cfg.opacity * 100));
  $('ovOpacityText').textContent = `${Math.round(cfg.opacity * 100)}%`;
  $('ovCompact').checked = cfg.compact;
  $('ovMessages').checked = cfg.messages;
  $('ovOpts').hidden = cfg.mode === 'off';
}
function initOverlay() {
  for (const [attr, key] of [['ovmode', 'mode'], ['ovcorner', 'corner'], ['ovsize', 'size']]) {
    for (const b of document.querySelectorAll(`[data-${attr}]`)) b.addEventListener('click', () => setOvCfg({ [key]: b.dataset[attr] }));
  }
  $('ovOpacity').addEventListener('input', (e) => setOvCfg({ opacity: Number(e.target.value) / 100 }));
  $('ovCompact').addEventListener('change', (e) => setOvCfg({ compact: e.target.checked }));
  $('ovMessages').addEventListener('change', (e) => setOvCfg({ messages: e.target.checked }));
  $('ovTest').addEventListener('click', () => {
    window.som.overlayToast({ id: `test-${Date.now()}`, test: true, title: 'Так выглядит оверлей', text: 'Уведомление поверх игры. Клики проходят сквозь него.' }).catch(() => {});
  });
  renderOvSettings();
  ovPush(true);
}

// ---------- Игры ----------
let GAMES = null;
function renderGames() {
  const g = GAMES;
  if (!g) return;
  $('setGames').checked = g.enabled;
  const cur = g.current?.game;
  const invisible = S.me?.effective === 'invisible';
  $('gamesNow').textContent = g.platform !== 'win32' ? 'Игры Som узнаёт только в Windows.'
    : !g.enabled ? 'Друзья не видят, во что вы играете.'
    : cur ? `Сейчас: ${cur}${invisible ? ' — но вы невидимка, друзья этого не видят' : ' — друзья видят «Играет в …»'}.`
    : 'Сейчас игр не видно. Som проверяет запущенные программы раз в 20 секунд.';
  $('gamesHide').hidden = !cur;
  $('gamesCustom').replaceChildren(...g.custom.map((c) => h('div', { class: 'g' },
    h('span', {}, h('b', { text: c.name }), ` · ${c.exe}`),
    h('button', { type: 'button', class: 'btn small ghost', text: 'Убрать', onclick: () => setGames({ custom: g.custom.filter((x) => x !== c) }) }))));
  $('gamesHidden').replaceChildren(...g.hidden.map((name) => h('div', { class: 'g' },
    h('span', { text: `Скрыта: ${name}` }),
    h('button', { type: 'button', class: 'btn small ghost', text: 'Показывать', onclick: () => setGames({ hidden: g.hidden.filter((x) => x !== name) }) }))));
}
async function setGames(next) {
  GAMES = await window.som.games.set(next).catch(() => GAMES);
  renderGames();
}
async function showRunning() {
  const box = $('gamesRunning');
  box.hidden = false;
  box.replaceChildren(h('p', { class: 'hint', text: 'Смотрю, какие программы открыты…' }));
  const list = await window.som.games.running().catch(() => []);
  if (!list.length) { box.replaceChildren(h('p', { class: 'hint', text: 'Не нашёл открытых программ. Запустите игру и нажмите ещё раз.' })); return; }
  box.replaceChildren(h('p', { class: 'hint', text: 'Запустите игру, найдите её здесь и дайте ей имя:' }), ...list.slice(0, 20).map((w) => {
    const name = h('input', { type: 'text', maxlength: '60', value: w.title.slice(0, 60), 'aria-label': `Название для ${w.exe}` });
    return h('div', { class: 'g' }, h('span', { class: 'faint', text: w.exe }), name,
      h('button', { type: 'button', class: 'btn small', text: 'Это игра', onclick: () => {
        const n = name.value.trim();
        if (!n) { name.focus(); return; }
        setGames({ custom: [...GAMES.custom.filter((c) => c.exe !== w.exe), { exe: w.exe, name: n }] });
        box.hidden = true;
      } }));
  }));
}
function initGames() {
  window.som.games.get().then((g) => { GAMES = g; renderGames(); }).catch(() => {});
  window.som.games.onState((g) => { GAMES = g; renderGames(); });
  $('setGames').addEventListener('change', (e) => setGames({ enabled: e.target.checked }));
  $('gamesHide').addEventListener('click', () => { const cur = GAMES?.current?.game; if (cur) setGames({ hidden: [...GAMES.hidden, cur] }); });
  $('gamesAdd').addEventListener('click', showRunning);
}

/** Звук события; в «Не беспокоить» молчим. */
function sound(name) {
  if (S.me?.effective === 'dnd' && name !== 'muteOn' && name !== 'muteOff' && name !== 'pttOn' && name !== 'pttOff') return;
  playSound(name, audioPrefs.out);
}

function renderMicMode() {
  const mode = audioPrefs.mode;
  for (const b of document.querySelectorAll('[data-mm]')) b.setAttribute('aria-pressed', String(b.dataset.mm === mode));
  $('pttRow').hidden = mode !== 'ptt';
  $('pttKeyBtn').textContent = `Клавиша: ${audioPrefs.pttKey.label}`;
  $('pttHint').textContent = window.som.platform === 'win32'
    ? 'Работает и поверх игры, и когда Som свёрнут. Отпускание — с задержкой 0,2 с.'
    : 'В этой системе клавиша работает, только когда окно Som в фокусе.';
}
function initSoundsAndPtt() {
  for (const b of document.querySelectorAll('[data-mm]')) {
    b.addEventListener('click', () => { audioPrefs.mode = b.dataset.mm; renderMicMode(); armPtt(); });
  }
  const btn = $('pttKeyBtn');
  btn.addEventListener('click', () => {
    if (btn.dataset.listening === '1') return;
    btn.dataset.listening = '1';
    btn.textContent = 'Нажмите клавишу или кнопку мыши… (Esc — отмена)';
    const stop = () => {
      btn.dataset.listening = '0';
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onMouse, true);
      renderMicMode();
    };
    const take = (k) => { if (k) { audioPrefs.pttKey = k; armPtt(); } stop(); };
    const onKey = (e) => { e.preventDefault(); e.stopPropagation(); if (e.key === 'Escape') { stop(); return; } take(keyFromEvent(e)); };
    // Левую и правую кнопки не берём — ими пользуются всё время.
    const onMouse = (e) => { if (e.button === 0 || e.button === 2) return; e.preventDefault(); e.stopPropagation(); take(keyFromEvent(e)); };
    setTimeout(() => { window.addEventListener('keydown', onKey, true); window.addEventListener('mousedown', onMouse, true); }, 0);
  });
  $('soundList').replaceChildren(...Object.entries(SOUND_KINDS).map(([kind, label]) => {
    const box = h('input', { type: 'checkbox' });
    box.checked = soundPrefs.on(kind);
    box.addEventListener('change', () => { soundPrefs.set(kind, box.checked); if (box.checked) playSound(SAMPLE[kind], audioPrefs.out, true); });
    return h('div', { class: 'snd' }, h('label', { class: 'check' }, box, h('span', { text: label })),
      h('button', { type: 'button', class: 'btn small ghost', text: '▶', title: 'Послушать', 'aria-label': `Послушать: ${label}`, onclick: () => playSound(SAMPLE[kind], audioPrefs.out, true) }));
  }));
  const vol = $('soundVol');
  vol.value = String(soundPrefs.volume);
  $('soundVolText').textContent = `${soundPrefs.volume}%`;
  vol.addEventListener('input', () => { soundPrefs.volume = Number(vol.value); $('soundVolText').textContent = `${vol.value}%`; });
  vol.addEventListener('change', () => playSound('message', audioPrefs.out, true));
}
const SAMPLE = { message: 'message', online: 'online', call: 'join', mute: 'muteOn' };

const SET_TABS = ['profile', 'look', 'sound', 'video', 'notify', 'games', 'res', 'privacy', 'about'];
function selectSetTab(tab, remember = false) {
  const t = SET_TABS.includes(tab) ? tab : 'profile';
  const prev = document.querySelector('.set-tab[aria-selected="true"]')?.dataset.tab;
  for (const b of document.querySelectorAll('.set-tab')) {
    const on = b.dataset.tab === t;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  for (const p of document.querySelectorAll('.set-pane')) p.hidden = p.dataset.pane !== t;
  // Ушли с вкладки — выключаем проверку камеры и микрофона, чтобы не работали впустую.
  if (prev && prev !== t) { if (prev === 'video') stopCamTest(); if (prev === 'sound') stopMicTest(); if (prev === 'res') stopResUsage(); }
  if (t === 'res') { renderRes(); startResUsage(); }
  if (t === 'video') renderCodecs();
  document.querySelector('.settings-body')?.scrollTo(0, 0);
  if (remember) { try { localStorage.setItem('som.setTab', t); } catch { /* не страшно */ } }
}
async function openSettings(tab) {
  let last = 'profile';
  try { last = localStorage.getItem('som.setTab') || 'profile'; } catch { /* по умолчанию */ }
  selectSetTab(typeof tab === 'string' ? tab : last);
  $('setName').value = S.me?.name || '';
  renderThemeGrid();
  applyUiMode(document.documentElement.dataset.ui);
  renderDecor();
  renderMicMode();
  $('setShowSeen').checked = !S.me?.hideSeen;
  $('setShowCard').checked = S.me?.showCard !== false;
  $('setFindable').checked = S.me?.findable !== false;
  $('setNoAnim').checked = noAnim();
  $('setTalkAnim').checked = talkAnimOn();
  $('setTalkAnim').disabled = noAnim();
  $('setRadioFx').checked = document.documentElement.dataset.radioFx !== '0';
  $('setIntro').checked = introPrefs.on;
  $('setIntroSound').checked = introPrefs.sound;
  $('setIntroSound').disabled = !introPrefs.on;
  $('setAutoUpd').checked = autoUpdOn();
  $('setOsNotify').checked = osNotifyOn();
  $('setOsNotifyText').checked = osNotifyText();
  $('setOsNotifyText').disabled = !osNotifyOn();
  renderHotkeys();
  renderLockSettings();
  window.som.autostart().then((st) => { $('autostartGroup').hidden = !st?.supported; $('setAutostart').checked = Boolean(st?.on); }).catch(() => { $('autostartGroup').hidden = true; });
  renderClosePick();
  $('setCleanMeta').checked = cleanOn();
  $('setAutoWatch').checked = screenPrefs.autoWatch;
  $('setLinkPreview').checked = linkPreviewOn();
  $('gamesRunning').hidden = true;
  renderGames();
  applyTheme(readTheme());
  const about = $('aboutList');
  about.replaceChildren();
  const add = (k, v) => about.append(h('dt', { text: k }), h('dd', { text: v }));
  add('Som', (await window.som.appInfo().catch(() => ({}))).version || '?');
  try {
    const v = await call('version');
    add('Ядро', v.openmls ? `${v.core} · OpenMLS ${v.openmls}` : v.core);
    add('Сеть', v.noise);
  } catch { add('Ядро', 'не отвечает'); }
  add('Адрес', S.me?.addr || 'нет');
  add('Профиль', S.profile === 'main' ? 'основной' : S.profile);
  add('Ключи', S.me?.protection || '—');
  fillDevices();
  markNs();
  window.som.updateState().then((st) => st && renderUpdate(st)).catch(() => {});
  $('settingsDlg').showModal();
}

async function fillDevices() {
  let devices = [];
  try { devices = await navigator.mediaDevices.enumerateDevices(); } catch { /* нет доступа */ }
  const fill = (select, kind, current) => {
    const list = devices.filter((d) => d.kind === kind && d.deviceId !== 'communications');
    const opts = list.length ? list : [{ deviceId: 'default', label: '' }];
    select.replaceChildren(...opts.map((d, i) => {
      let label = d.label || (kind === 'audioinput' ? `Микрофон ${i + 1}` : `Устройство ${i + 1}`);
      if (d.deviceId === 'default') label = `По умолчанию${d.label ? ` — ${d.label.replace(/^(Default|По умолчанию)\s*-\s*/i, '')}` : ''}`;
      return h('option', { value: d.deviceId, text: label });
    }));
    select.value = opts.some((d) => d.deviceId === current) ? current : opts[0].deviceId;
  };
  fill($('setMic'), 'audioinput', audioPrefs.mic);
  fill($('setOut'), 'audiooutput', audioPrefs.out);
  const cams = devices.filter((d) => d.kind === 'videoinput');
  $('setCam').replaceChildren(h('option', { value: 'default', text: 'По умолчанию' }),
    ...cams.map((d, i) => h('option', { value: d.deviceId, text: d.label || `Камера ${i + 1}` })));
  $('setCam').value = cams.some((d) => d.deviceId === camPrefs.cam) ? camPrefs.cam : 'default';
  $('setCamNote').textContent = cams.length ? '' : 'Камер не найдено. Подключите камеру и откройте настройки заново.';
  for (const b of document.querySelectorAll('[data-camq]')) b.setAttribute('aria-pressed', String(b.dataset.camq === camPrefs.quality));
}

let camTest = null;
function stopCamTest() {
  camTest?.getTracks().forEach((t) => t.stop());
  camTest = null;
  $('camPreview').srcObject = null;
  $('camPreview').hidden = true;
  $('camTest').textContent = 'Проверить камеру';
}
async function toggleCamTest() {
  if (camTest) { stopCamTest(); return; }
  try {
    camTest = await navigator.mediaDevices.getUserMedia({ video: camConstraints(), audio: false });
    $('camPreview').srcObject = camTest;
    $('camPreview').hidden = false;
    $('camPreview').play().catch(() => {});
    $('camTest').textContent = 'Выключить';
    const s = camTest.getVideoTracks()[0].getSettings();
    $('setCamNote').textContent = s.width ? `Камера даёт ${s.width}×${s.height}${s.frameRate ? `, ${Math.round(s.frameRate)} к/с` : ''}.` : '';
  } catch (err) { $('setCamNote').textContent = cameraError(err); }
}

function markNs() {
  for (const b of document.querySelectorAll('[data-ns]')) b.setAttribute('aria-pressed', String(b.dataset.ns === audioPrefs.ns));
}

// ---------- Проверка шумодава: запись 6 с двумя дорожками — «как есть» и «с шумодавом» ----------
const NS_NAMES = { rnnoise: 'RNNoise', speex: 'Speex', chromium: 'стандартным', off: 'без шумодава' };
const micTestState = { mic: null, raf: 0, recs: [], urls: [], player: null, timer: 0 };

function stopPlayer() {
  if (micTestState.player) { micTestState.player.pause(); micTestState.player = null; }
}
function stopMicTest() {
  cancelAnimationFrame(micTestState.raf);
  clearTimeout(micTestState.timer);
  for (const r of micTestState.recs) { try { if (r.state !== 'inactive') r.stop(); } catch { /* уже */ } }
  micTestState.recs = [];
  micTestState.mic?.close();
  micTestState.mic = null;
  stopPlayer();
  $('micMeter').style.width = '0';
  $('micTest').textContent = 'Проверить шумодав';
  $('micTest').disabled = false;
}

function pct(list, q) {
  if (!list.length) return -100;
  const a = [...list].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(q * a.length))];
}
const fmtDbv = (v) => `${Math.round(v)} дБ`.replace('-', '−');

function nsVerdict(mic, raw, proc) {
  const floorRaw = pct(raw, 0.1);
  const floorProc = pct(proc, 0.1);
  const voice = pct(raw, 0.95);
  const cut = Math.round(floorRaw - floorProc); // сравниваем то же число, что показываем
  const nums = `фон без голоса: как есть ${fmtDbv(floorRaw)}, после ${fmtDbv(floorProc)}`;
  if (voice < -50) return { kind: 'bad', text: `Голоса почти не слышно (${fmtDbv(voice)}). Проверьте, тот ли микрофон выбран и не выключен ли он.` };
  if (mic.mode === 'off') return { kind: '', text: `Шумодав выключен — обе записи одинаковые (${nums}).` };
  if (mic.mode === 'chromium') return { kind: '', text: 'Стандартный шумодав работает внутри Chromium ещё до этой проверки, поэтому «как есть» тоже уже очищено. Чтобы услышать разницу, выберите RNNoise или Speex.' };
  if (!mic.nsActive) return { kind: 'bad', text: mic.note || 'Шумодав не загрузился — голос идёт без него.' };
  if (cut >= 10) return { kind: 'ok', text: `${NS_NAMES[mic.mode]} работает: фон тише на ${Math.round(cut)} дБ (${nums}).` };
  if (floorRaw < -58) return { kind: '', text: `В комнате и так тихо (${nums}) — шумодаву почти нечего убирать. Разница будет слышна при вентиляторе, клавиатуре или улице.` };
  if (cut >= 3) return { kind: '', text: `${NS_NAMES[mic.mode]} убирает немного: фон тише на ${Math.round(cut)} дБ (${nums}).` };
  return { kind: '', text: `Разницы почти нет (${nums}). Похоже, шум уже убирает драйвер микрофона, гарнитура или программа вроде NVIDIA Broadcast — тогда шумодав Som можно выключить.` };
}

async function toggleMicTest() {
  if (micTestState.mic) { stopMicTest(); return; }
  const note = $('micTestNote');
  const play = $('micPlay');
  play.hidden = true;
  stopPlayer();
  for (const u of micTestState.urls) URL.revokeObjectURL(u);
  micTestState.urls = [];
  note.hidden = false;
  note.dataset.kind = '';
  try {
    const mic = await openMic({ raw: true });
    micTestState.mic = mic;
    note.textContent = `${mic.label}. Запись 6 секунд: скажите пару фраз, а последние 2 секунды помолчите — так видно фон.`;
    $('micTest').textContent = 'Остановить';
    const type = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
    const chunks = { raw: [], proc: [] };
    const mk = (stream, key) => {
      const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      r.ondataavailable = (e) => { if (e.data.size) chunks[key].push(e.data); };
      r.start();
      return r;
    };
    const recs = [mk(mic.rawStream, 'raw'), mk(mic.stream, 'proc')];
    micTestState.recs = recs;
    const levels = { raw: [], proc: [] };
    const buf = new Float32Array(1024);
    const t0 = performance.now();
    let last = 0;
    const loop = () => {
      if (micTestState.mic !== mic) return;
      const now = performance.now();
      const db = levelDb(mic.analyser, buf);
      if (now - last >= 50) { last = now; levels.raw.push(levelDb(mic.rawAnalyser, buf)); levels.proc.push(db); }
      $('micMeter').style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100)).toFixed(0)}%`;
      if (now - t0 < 6000) micTestState.raf = requestAnimationFrame(loop);
    };
    loop();
    await new Promise((resolve) => { micTestState.timer = setTimeout(resolve, 6000); });
    if (micTestState.mic !== mic) return;
    await Promise.all(recs.map((r) => new Promise((res) => { r.onstop = res; r.stop(); })));
    micTestState.recs = [];
    const verdict = nsVerdict(mic, levels.raw.slice(4), levels.proc.slice(4));
    DIAG.ns = {
      at: Date.now(), mode: mic.mode, active: mic.nsActive, mic: mic.label,
      floorRaw: pct(levels.raw.slice(4), 0.1), floorProc: pct(levels.proc.slice(4), 0.1), voice: pct(levels.raw.slice(4), 0.95),
      settings: mic.settings, text: verdict.text,
    };
    saveDiag();
    micTestState.mic = null;
    mic.close();
    $('micMeter').style.width = '0';
    $('micTest').textContent = 'Проверить ещё раз';
    note.textContent = verdict.text;
    note.dataset.kind = verdict.kind;
    const raw = URL.createObjectURL(new Blob(chunks.raw, { type: type || 'audio/webm' }));
    const proc = URL.createObjectURL(new Blob(chunks.proc, { type: type || 'audio/webm' }));
    micTestState.urls = [raw, proc];
    $('micPlayProc').textContent = `▶ С шумодавом (${NS_NAMES[mic.mode]})`;
    $('micPlayRaw').onclick = () => playTest(raw);
    $('micPlayProc').onclick = () => playTest(proc);
    play.hidden = false;
    fillDevices(); // после разрешения появятся названия устройств
  } catch (err) {
    stopMicTest();
    note.textContent = micError(err);
    note.dataset.kind = 'bad';
  }
}

function playTest(url) {
  stopPlayer();
  const a = new Audio(url);
  if (typeof a.setSinkId === 'function') a.setSinkId(sinkFor(audioPrefs.out)).catch(() => {});
  a.play().catch(() => {});
  micTestState.player = a;
}

// ---------- Клавиши в звонке ----------
const HK = { mute: '', deafen: '', active: false, bad: [] };
try { Object.assign(HK, JSON.parse(localStorage.getItem('som.hotkeys') || '{}'), { active: false, bad: [] }); } catch { /* по умолчанию */ }
const HK_CODES = {
  NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec',
  Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Pause: 'Pause', ScrollLock: 'Scrolllock',
  Space: 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Minus: '-', Equal: '=', Comma: ',', Period: '.',
  Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`',
};
/** Нажатие → сочетание для Windows («Ctrl+Shift+M»). Одиночные буквы не берём — они перестали бы печататься. */
function accelFrom(e) {
  const c = e.code;
  let k = '';
  if (/^Key[A-Z]$/.test(c)) k = c.slice(3);
  else if (/^Digit\d$/.test(c)) k = c.slice(5);
  else if (/^F([1-9]|1\d|2[0-4])$/.test(c)) k = c;
  else if (/^Numpad\d$/.test(c)) k = `num${c.slice(6)}`;
  else k = HK_CODES[c] || '';
  if (!k) return null; // пока только Ctrl/Alt/Shift — ждём основную клавишу
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
  const free = /^(F\d+|num.+|Insert|Delete|Home|End|PageUp|PageDown|Pause|Scrolllock)$/.test(k);
  const weak = !mods.length || (mods.length === 1 && mods[0] === 'Shift');
  if (weak && !free) return { error: 'Добавьте Ctrl или Alt — иначе клавиша перестанет печататься в других программах.' };
  return { acc: [...mods, k].join('+') };
}
function saveHotkeys() {
  try { localStorage.setItem('som.hotkeys', JSON.stringify({ mute: HK.mute, deafen: HK.deafen })); } catch { /* не страшно */ }
  pushHotkeys();
}
async function pushHotkeys() {
  const r = await window.som.hotkeys({ mute: HK.mute, deafen: HK.deafen, active: HK.active }).catch(() => null);
  HK.bad = r?.bad || [];
  renderHotkeys();
}
function renderHotkeys() {
  for (const [id, k] of [['hkMute', 'mute'], ['hkDeafen', 'deafen']]) {
    const b = $(id);
    if (!b || b.dataset.capturing) continue;
    b.textContent = HK[k] || 'Назначить…';
    b.classList.toggle('bad', HK.bad.includes(k));
    b.title = HK.bad.includes(k) ? 'Это сочетание занято другой программой — выберите другое' : '';
  }
  for (const x of document.querySelectorAll('[data-hk-clear]')) x.hidden = !HK[x.dataset.hkClear];
  const hint = $('hkHint');
  hint.dataset.def ??= hint.textContent;
  hint.dataset.kind = HK.bad.length ? 'bad' : '';
  hint.textContent = HK.bad.length ? 'Сочетание занято другой программой (например, игрой или Discord) — выберите другое.' : hint.dataset.def;
}
function captureHotkey(btn) {
  const k = btn.dataset.hk;
  btn.dataset.capturing = '1';
  btn.textContent = 'Нажмите сочетание… (Esc — отмена)';
  const done = () => { delete btn.dataset.capturing; window.removeEventListener('keydown', onKey, true); renderHotkeys(); };
  const onKey = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { done(); return; }
    const r = accelFrom(e);
    if (!r) return;
    if (r.error) { $('hkHint').dataset.def ??= $('hkHint').textContent; $('hkHint').textContent = r.error; $('hkHint').dataset.kind = 'bad'; return; }
    HK[k] = r.acc;
    if (HK.mute && HK.mute === HK.deafen) HK[k === 'mute' ? 'deafen' : 'mute'] = '';
    done();
    saveHotkeys();
  };
  window.addEventListener('keydown', onKey, true);
}

// ---------- Уведомления Windows ----------
const osPref = (k, def) => { try { return (localStorage.getItem(k) ?? def) === '1'; } catch { return def === '1'; } };
const osNotifyOn = () => osPref('som.osNotify', '1');
// Человек смотрит в окно Som: оно в фокусе и не спрятано в трей / не свёрнуто.
// За экраном блокировки переписки не видно — значит, не смотрит (уведомления по настройкам блокировки, «прочитано» не ставим).
const looking = () => document.hasFocus() && document.documentElement.dataset.bg !== '1' && !isLocked();
const osNotifyText = () => osPref('som.osNotifyText', '1');
const notifIcons = new Map();
function notifIcon(id, v) {
  if (!v) return Promise.resolve(null);
  const k = `${id}:${v}`;
  if (!notifIcons.has(k)) notifIcons.set(k, call('avatar', { id }).then((r) => r.data || null).catch(() => null));
  return notifIcons.get(k);
}
/** Уведомление у часов — только когда окно Som не перед глазами. */
async function notifyOS({ title, text, chat, from, kind = 'msg' }) {
  if (!osNotifyOn() || looking()) return;
  const icon = from ? await notifIcon(from.id, from.avatarV) : null;
  window.som.notify({ title, body: kind === 'msg' && !osNotifyText() ? 'Новое сообщение' : text, chat, icon, kind }).catch(() => {});
}

// ---------- Украшения: рамка, фон, эффекты ----------
function renderDecor() {
  const me = S.me || {};
  $('frameGrid').replaceChildren(...FRAMES.map((fr) => h('button', {
    type: 'button', class: 'frame-card', 'aria-pressed': String((me.frame || '') === fr.id), title: fr.name,
    onclick: () => setFrame(fr.id),
  }, avatar(me.id || 'me', me.name, { size: 'big', avatarV: me.avatarV, color: me.color, self: true, frame: fr.id }), h('span', { text: fr.name }))));
  const bg = decorPrefs.bg;
  $('bgGrid').replaceChildren(...PATTERNS.map((p) => {
    const sw = h('div', { class: 'bg-swatch' });
    if (p.id === 'image') {
      if (decorPrefs.bgImage) sw.style.backgroundImage = `url("somlib://bg/${encodeURIComponent(decorPrefs.bgImage)}")`;
      else sw.textContent = '＋';
    } else if (p.id !== 'none') { sw.style.backgroundImage = patternUrl(p.id, 0.35); sw.style.backgroundSize = `${p.size >= 200 ? p.size / 2 : p.size}px`; }
    return h('button', {
      type: 'button', class: 'bg-card', dataset: { bg: p.id }, 'aria-pressed': String(bg === p.id), title: p.id === 'image' ? 'Выбрать картинку с компьютера' : p.name,
      onclick: () => (p.id === 'image' ? pickBgImage(bg === 'image') : setBg(p.id)),
    }, sw, h('span', { text: p.id === 'image' && decorPrefs.bgImage && bg === 'image' ? 'Другая картинка…' : p.name }));
  }));
  $('bgOpRow').hidden = bg === 'none' || bg === 'image';
  $('bgDimRow').hidden = bg !== 'image';
  $('bgOpacity').value = String(decorPrefs.bgOpacity);
  $('bgOpOut').textContent = `${decorPrefs.bgOpacity}%`;
  $('bgDim').value = String(decorPrefs.bgDim);
  $('bgDimOut').textContent = `${decorPrefs.bgDim}%`;
  const fx = decorPrefs.fx;
  $('fxGrid').replaceChildren(...EFFECTS.map((e) => h('button', {
    type: 'button', class: 'fx-card', 'aria-pressed': String(fx === e.id), onclick: () => { decorPrefs.fx = e.id; applyDecor(); renderDecor(); },
  }, h('span', { class: 'fx-emo', 'aria-hidden': 'true', text: e.emoji }), h('span', { text: e.name }))));
  for (const b of $('fxDensity').querySelectorAll('button')) { b.setAttribute('aria-pressed', String(b.dataset.n === decorPrefs.fxDensity)); b.disabled = fx === 'none'; }
  $('setFxMsg').checked = decorPrefs.fxMsg;
}
async function setFrame(frame) {
  try {
    S.me = await call('set_frame', { frame });
    renderMe();
    renderDecor();
    renderFriends();
    renderChat();
    renderCall();
  } catch (err) { toast(`Рамка не сохранилась: ${err.message}`, 'bad'); }
}
function setBg(id) {
  decorPrefs.bg = id;
  applyDecor();
  renderDecor();
}
/** Своя картинка: уменьшаем до 2560 px по длинной стороне и храним на этом ПК. */
function pickBgImage(again) {
  if (!again && decorPrefs.bgImage) { setBg('image'); return; }
  const inp = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/bmp', hidden: true });
  document.body.append(inp);
  inp.addEventListener('cancel', () => inp.remove());
  inp.addEventListener('change', async () => {
    const f = inp.files?.[0];
    inp.remove();
    if (!f) return;
    try {
      const bmp = await createImageBitmap(f);
      const k = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(bmp.width * k);
      cv.height = Math.round(bmp.height * k);
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      bmp.close();
      const blob = await new Promise((r) => cv.toBlob(r, 'image/webp', 0.88));
      if (!blob) throw new Error('не сжалась');
      const r = await window.som.lib.setBg(new Uint8Array(await blob.arrayBuffer()), 'image/webp');
      if (!r?.ok) throw new Error(r?.error || 'не сохранилась');
      decorPrefs.bgImage = r.result;
      setBg('image');
    } catch (err) { toast(`Картинка не подошла: ${err.message}`, 'bad'); }
  });
  inp.click();
}
function initDecorSettings() {
  document.documentElement.dataset.noAnim = noAnim() ? '1' : '0';
  initDecor();
  // 3D-персонаж убран: подчищаем его настройки.
  try { for (const k of Object.keys(localStorage)) if (k.startsWith('som.pet')) localStorage.removeItem(k); } catch { /* не страшно */ }
  $('bgOpacity').addEventListener('input', (e) => { decorPrefs.bgOpacity = Number(e.target.value); $('bgOpOut').textContent = `${e.target.value}%`; applyDecor(); });
  $('bgDim').addEventListener('input', (e) => { decorPrefs.bgDim = Number(e.target.value); $('bgDimOut').textContent = `${e.target.value}%`; applyDecor(); });
  for (const b of $('fxDensity').querySelectorAll('button')) b.addEventListener('click', () => { decorPrefs.fxDensity = b.dataset.n; applyDecor(); renderDecor(); });
  $('setFxMsg').addEventListener('change', (e) => { decorPrefs.fxMsg = e.target.checked; if (e.target.checked) burstFor('🎉'); });
}

// ---------- События ядра ----------
function onCoreEvent(ev) {
  switch (ev.event) {
    case 'friends':
      S.friends = ev.friends || [];
      if (S.current && !currentFriend()) S.current = null;
      if (!$('shell').hidden) { renderFriends(); renderChat(); renderCall(); birthdayReminders(); refreshOpenCards(); }
      break;
    case 'message': {
      const list = S.history.get(ev.friend);
      if (list && !list.some((m) => m.id === ev.msg.id && m.dir === 'in')) list.push(ev.msg);
      S.typing.delete(ev.friend);
      const f = S.friends.find((x) => x.id === ev.friend);
      if (S.current === ev.friend && looking()) call('read', { id: ev.friend }).catch(() => {});
      else if (f) {
        // Упоминание пробивается и через «Не беспокоить» — но без звука.
        const ment = mentions(ev.msg.text, S.me?.name);
        const dnd = S.me?.effective === 'dnd' || gameQuiet();
        if (!dnd || ment) {
          toast(`${f.name}${ment ? ' упоминает вас' : ''}: ${msgPreview(ev.msg).slice(0, 120)}`);
          if (!dnd) sound('message');
          if (!document.hasFocus()) window.som.overlayToast({ id: ev.msg.id, title: ment ? `${f.name} · упоминание` : f.name, text: msgPreview(ev.msg).slice(0, 140) }).catch(() => {});
          notifyOS({ title: ment ? `${f.name} · упоминание` : f.name, text: msgPreview(ev.msg).slice(0, 200), chat: ev.friend, from: f });
        }
      }
      if (S.current === ev.friend && f) $('chatStatus').textContent = seenText(f);
      if (S.current === ev.friend && f && list) appendMessage(f, list.find((m) => m.id === ev.msg.id && m.dir === 'in'));
      if (S.current === ev.friend && !ev.msg.file) burstFor(ev.msg.text);
      break;
    }
    case 'msgstatus': {
      const m = S.history.get(ev.friend)?.find((x) => x.id === ev.id);
      if (m) {
        if (ev.status === 'failed' || (STATUS_ORDER[ev.status] ?? 0) >= (STATUS_ORDER[m.status] ?? 0)) m.status = ev.status;
      } else noteLateStatus(ev.id, ev.status);
      const st = document.querySelector(`.msg[data-mid="${CSS.escape(ev.id)}"] .st`);
      if (st && m) { st.dataset.st = m.status; st.textContent = STATUS[m.status] || m.status; }
      break;
    }
    case 'scheduled': {
      if (ev.sent && ev.msg) {
        applyMsg(ev.chat, ev.msg);
        if (ev.late) toast('Отложенное сообщение ушло с опозданием: Som был выключен в назначенное время.', '', 6000);
      }
      onScheduled(ev);
      break;
    }
    // «Файл докачался» и «сообщение изменилось» обрабатываются одинаково.
    case 'file':
    case 'msgupdate':
      gameAnswers(ev.friend, ev.msg);
      applyMsg(ev.friend, ev.msg);
      if (S.compose?.m?.id === ev.msg.id && ev.msg.deleted) cancelCompose();
      break;
    case 'backup':
      onBackupEvent(ev);
      break;
    case 'msgremoved':
      removeMsg(ev.friend, ev.id);
      break;
    case 'saved':
      addSaved(ev.msg);
      break;
    case 'pins': {
      const f = S.friends.find((x) => x.id === ev.friend);
      if (f) f.pinned = ev.pinned || [];
      if (S.current === ev.friend) renderPinBar();
      break;
    }
    case 'cleaned': {
      CLEANED.set(ev.mid, ev.removed || []);
      const node = document.querySelector(`.msg[data-mid="${CSS.escape(ev.mid)}"]`);
      const note = cleanedEl(ev.mid);
      if (node && note && !node.querySelector('.clean-note')) node.querySelector('.meta')?.before(note);
      break;
    }
    case 'typing': {
      S.typing.set(ev.friend, Date.now() + 6000);
      const redraw = () => {
        if ($('shell').hidden) return;
        renderFriends();
        const f = currentFriend();
        if (f?.id === ev.friend && f.state === 'friend') $('chatStatus').textContent = isTyping(f.id) ? 'печатает…' : seenText(f);
      };
      redraw();
      setTimeout(redraw, 6100);
      break;
    }
    case 'request': {
      // Заявка — заметно: звук, уведомление Windows (если окно не перед глазами), всплывашка поверх игры.
      toast(`Заявка в друзья: ${ev.name} (код ${ev.code}). Принять — на главной или в списке слева.`, 'ok', 8000);
      if (S.me?.effective !== 'dnd' && !gameQuiet()) sound('message');
      if (!document.hasFocus()) window.som.overlayToast({ id: `req-${ev.friend}`, title: 'Заявка в друзья', text: `${ev.name} хочет добавить вас в друзья` }).catch(() => {});
      notifyOS({ title: 'Заявка в друзья', text: `${ev.name} хочет добавить вас в друзья (код ${ev.code})`, from: { id: ev.friend, avatarV: ev.avatarV || 0 }, kind: 'note' });
      break;
    }
    case 'found':
    case 'card':
      WAIT.get(`${ev.event}:${ev.qid}`)?.(ev);
      break;
    case 'groups': {
      S.groups = ev.groups || [];
      const gc = groupCall();
      if (gc) { const g = groupById(gc.gid); if (!g || g.state) leaveGroupCall('Звонок завершён: вы больше не в этой группе.'); }
      const sbg = sbCurrent();
      if (sbg && sbg.id.startsWith('g:')) { const g = groupById(sbg.id); if (!g || g.state) sbClose(true); }
      if (S.current?.startsWith('g:') && !currentFriend()) S.current = null;
      if (!$('shell').hidden) { renderFriends(); renderChat(); refreshOpenCards(); }
      break;
    }
    case 'gmessage': {
      const key = `g:${ev.gid}`;
      const list = S.history.get(key);
      if (list && !list.some((m) => m.id === ev.msg.id)) list.push(ev.msg);
      S.typing.delete(`${key}|${ev.msg.from}`);
      const g = groupById(ev.gid);
      if (S.current === key && looking()) call('read', { id: key }).catch(() => {});
      else if (g) {
        const ment = mentions(ev.msg.text, S.me?.name);
        const dnd = S.me?.effective === 'dnd' || gameQuiet();
        if (!dnd || ment) {
          toast(`${ev.fromName} · ${g.name}${ment ? ' (упоминание)' : ''}: ${msgPreview(ev.msg).slice(0, 120)}`);
          if (!dnd) sound('message');
          if (!document.hasFocus()) window.som.overlayToast({ id: ev.msg.id, title: `${ev.fromName} · ${g.name}`, text: msgPreview(ev.msg).slice(0, 140) }).catch(() => {});
          notifyOS({ title: `${ev.fromName} · ${g.name}${ment ? ' (упоминание)' : ''}`, text: msgPreview(ev.msg).slice(0, 200), chat: key, from: S.friends.find((x) => x.id === ev.msg.from) || null });
        }
      }
      if (S.current === key && list) appendMessage(currentFriend(), list.find((m) => m.id === ev.msg.id));
      if (S.current === key && !ev.msg.file) burstFor(ev.msg.text);
      break;
    }
    case 'gmsgupdate':
    case 'gfile':
      gameAnswers(`g:${ev.gid}`, ev.msg);
      applyMsg(`g:${ev.gid}`, ev.msg);
      break;
    case 'gmsgremoved':
      removeMsg(`g:${ev.gid}`, ev.id);
      break;
    case 'gmsgstatus': {
      const m = S.history.get(`g:${ev.gid}`)?.find((x) => x.id === ev.id);
      if (m) m.status = ev.status;
      else noteLateStatus(ev.id, ev.status);
      const st = document.querySelector(`.msg[data-mid="${CSS.escape(ev.id)}"] .st`);
      if (st && m) { st.dataset.st = m.status; st.textContent = STATUS[m.status] || m.status; }
      break;
    }
    case 'gtyping': {
      const key = `g:${ev.gid}|${ev.from}`;
      S.typing.set(key, Date.now() + 6000);
      const redraw = () => {
        if ($('shell').hidden) return;
        renderFriends();
        const f = currentFriend();
        if (f?.id === `g:${ev.gid}`) $('chatStatus').textContent = groupStatus(f);
      };
      redraw();
      setTimeout(redraw, 6100);
      break;
    }
    case 'gnotice':
      if (S.current === `g:${ev.gid}`) toast(ev.text);
      break;
    case 'presence':
      if (typeof ev.online === 'boolean') {
        const was = S.friends.find((x) => x.id === ev.friend);
        if (ev.online && was && was.state === 'friend' && !was.online) sound('online');
        onPresence(ev.friend, ev.online); // список обновится событием friends
      }
      break;
    case 'ptt':
      setPtt(Boolean(ev.down));
      break;
    case 'call':
      onSignal(ev.friend, ev.data);
      break;
    case 'gcall':
      onGroupSignal(ev.gid, ev.from, ev.data);
      break;
    case 'sb':
      onSbSignal(ev.id, ev.data);
      break;
    case 'toast':
      toast(ev.text, ev.kind);
      break;
    case 'me':
      S.me = { ...S.me, ...ev };
      renderMe();
      renderBanner();
      break;
    case 'core-exit': {
      const b = $('banner');
      b.replaceChildren('Ядро Som остановилось. ', h('button', { class: 'btn small', type: 'button', text: 'Перезапустить', onclick: () => location.reload() }));
      b.hidden = false;
      break;
    }
    default:
  }
}

// ---------- Старт ----------
function wire() {
  setupWelcome();
  $('addFriendBtn').addEventListener('click', addMenu);
  wireGroupPhoto('ng', $('newGroupDlg'));
  wireGroupPhoto('gd', $('groupDlg'));
  $('ngName').addEventListener('input', renderNewGroupPhoto);
  $('newGroupDlg').addEventListener('close', clearNewGroupPhoto);
  $('ngCreate').addEventListener('click', createGroup);
  $('ngName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); createGroup(); } });
  $('gdRename').addEventListener('click', groupRename);
  $('gdAddBtn').addEventListener('click', groupAddMembers);
  $('gdLeave').addEventListener('click', groupLeave);
  $('gdDelete').addEventListener('click', () => groupDelete($('groupDlg').dataset.gid));
  // День рождения в редакторе профиля: числа месяца и годы.
  $('pfBdDay').replaceChildren(h('option', { value: '', text: 'день' }), ...Array.from({ length: 31 }, (_, i) => h('option', { value: String(i + 1), text: String(i + 1) })));
  $('pfBdMonth').replaceChildren(h('option', { value: '', text: 'месяц' }), ...MONTHS.map((m, i) => h('option', { value: String(i + 1), text: m })));
  for (const id of ['pfBdDay', 'pfBdMonth', 'pfBdYear']) $(id).addEventListener('input', renderPf);
  $('pfBdClear').addEventListener('click', () => { $('pfBdDay').value = ''; $('pfBdMonth').value = ''; $('pfBdYear').value = ''; renderPf(); });
  $('inviteBtn').addEventListener('click', openInvite);
  $('homeBtn').addEventListener('click', goHome);
  $('settingsBtn').addEventListener('click', openSettings);
  $('chatMenu').addEventListener('click', openFriendInfo);
  $('chatAvatar').addEventListener('click', openFriendInfo);
  $('chatAvatar').addEventListener('contextmenu', (e) => { e.preventDefault(); volumePanel(currentFriend(), e.clientX, e.clientY); });
  for (const id of ['tilePeer', 'tilePeerScreen']) {
    $(id).addEventListener('contextmenu', (e) => { e.preventDefault(); const c = callState(); volumePanel(c && S.friends.find((x) => x.id === c.friend), e.clientX, e.clientY); });
  }
  $('chatName').addEventListener('click', openFriendInfo);
  initMePop();
  watchTalk();
  $('fdNote').addEventListener('input', () => {
    clearTimeout(noteTimer);
    const id = $('friendDlg').dataset.friend;
    const note = $('fdNote').value;
    noteTimer = setTimeout(() => call('set_note', { id, note }).catch(() => {}), 400);
  });
  $('fdCall').addEventListener('click', () => { $('friendDlg').close(); $('callBtn').click(); });
  for (const id of ['pfName', 'pfStatus', 'pfAbout']) $(id).addEventListener('input', renderPf);
  $('pfPhoto').addEventListener('click', () => $('pfFile').click());
  $('pfPhotoRedo').addEventListener('click', () => { if (PF.src) editPhoto(PF.src, 'avatar'); });
  $('pfPhotoRemove').addEventListener('click', () => { PF.avatar = null; PF.url = null; PF.anim = null; PF.animUrl = null; PF.src = null; renderPf(); });
  $('pfFile').addEventListener('change', () => {
    const file = $('pfFile').files[0];
    $('pfFile').value = '';
    if (file) editPhoto(file, 'avatar');
  });
  $('pfBanner').addEventListener('click', () => $('pfBannerFile').click());
  $('pfBannerRemove').addEventListener('click', () => { PF.banner = null; PF.bannerUrl = null; PF.bannerAnim = null; PF.bannerAnimUrl = null; PF.bannerSrc = null; renderPf(); if (PF.auto) setAutoColor(); });
  // Музыка профиля: песня с диска → Ogg Opus прямо здесь, в окне; в ядро уходит вместе с баннером при «Сохранить».
  $('pfMusic').addEventListener('click', () => $('pfMusicFile').click());
  $('pfMusicFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    $('pfNote').hidden = true;
    PF.musicBusy = true;
    renderPf();
    try {
      const m = await prepareMusic(file);
      if (PF.music?.url) URL.revokeObjectURL(PF.music.url);
      PF.music = { ...m, url: URL.createObjectURL(new Blob([m.audio], { type: 'audio/ogg' })) };
    } catch (err) {
      $('pfNote').textContent = `Музыка: ${err.message}`;
      $('pfNote').dataset.kind = 'bad';
      $('pfNote').hidden = false;
    } finally {
      PF.musicBusy = false;
      renderPf();
    }
  });
  $('pfMusicRemove').addEventListener('click', () => { stopProfileMusic(); PF.music = null; renderPf(); });
  for (const id of ['profileDlg', 'friendDlg', 'personDlg']) $(id).addEventListener('close', stopProfileMusic);
  initProfileMusic({ out: () => audioPrefs.out, radioHold: holdForRecording, toast, diag: diagError });
  $('pfBannerFile').addEventListener('change', () => {
    const file = $('pfBannerFile').files[0];
    $('pfBannerFile').value = '';
    if (file) editPhoto(file, 'banner');
  });
  $('pfEmoji').addEventListener('click', (e) => showEmoji(e.currentTarget, (em) => { PF.emoji = em; renderPf(); }));
  initStickers({
    toast,
    chat: () => S.current,
    canSend: () => { const f = currentFriend(); return Boolean(f && (f.state === 'friend' || (f.state === 'group' && !f.groupState))); },
    sent: (chat, msg) => applyMsg(chat, msg),
  });
  $('stickerBtn').addEventListener('click', (e) => openStickerPicker(e.currentTarget));
  initDecorSettings();
  initGameInvite({
    toast,
    chat: () => S.current,
    canSend: () => { const f = currentFriend(); return Boolean(f && (f.state === 'friend' || (f.state === 'group' && !f.groupState))); },
    isGroup: () => Boolean(S.current?.startsWith('g:')),
    peerName: () => currentFriend()?.name || 'Друг',
    memberName: (id) => (S.current?.startsWith('g:') ? memberName(S.current.slice(2), id) : id),
    myGame: () => S.me?.activity?.game || '',
    send: sendGameInvite,
    react: (m, e, on) => reactTo(m, e, on),
    richText,
    installed: () => installedNames(),
  });
  $('gameBtn').addEventListener('click', (e) => openGameInvite(e.currentTarget));
  initResources({ toast });
  initSchedule({
    call, toast, menu: showMenu, panel: showPanel, closePopup,
    chat: () => (currentFriend()?.state === 'saved' ? null : S.current),
    editing: () => S.compose?.mode === 'edit',
    canSend: () => { const f = currentFriend(); return Boolean(f && S.compose?.mode !== 'edit' && (f.state === 'friend' || (f.state === 'group' && !f.groupState))); },
    beforeSend: async (text) => {
      await waitLinkPreview(text);
      const link = linkForSend(text);
      return { ...(link ? { link } : {}), ...(S.compose?.mode === 'reply' ? { reply: S.compose.m.id } : {}) };
    },
    afterSchedule: () => { $('composerInput').value = ''; clearLinkBar(); if (S.compose) cancelCompose(); autosize(); },
    toComposer: (text) => { const i = $('composerInput'); i.value = i.value.trim() ? `${i.value}\n${text}` : text; autosize(); i.focus(); },
  });
  initGameLib({
    toast,
    menu: showMenu,
    canInvite: () => { const f = currentFriend(); return Boolean(f && (f.state === 'friend' || (f.state === 'group' && !f.groupState))); },
    invite: (preset) => openGameInvite($('gameBtn'), preset),
  });
  initOwnBrowser({ call, toast, onShow: (on) => { if (on) { markHome(false); closePopup(); } } });
  initMusic({
    toast, mic: activeMic, output: () => audioPrefs.out,
    session: () => groupCall() || (callState()?.state === 'active' ? callState() : null),
    deafened: () => Boolean(callState()?.deafened || groupCall()?.deafened),
    profiles: () => [S.me, ...S.friends.filter((p) => p.state === 'friend')].filter((p) => p?.music).map((p) => ({
      id: p.id + ':' + p.music, name: (p.musicName || 'Музыка') + ' · ' + p.name,
      load: async () => {
        const m = await fieldMusic(p === S.me ? 'me' : p.id, p);
        if (!m) throw new Error('Песня профиля ещё не загружена');
        return new Blob([m.audio], { type: 'audio/ogg' });
      },
    })),
    current: () => S.current,
    chats: () => [...S.friends.filter((p) => p.state === 'friend'), ...S.groups.filter((g) => !g.state).map(groupView)],
    send: async (id, name, bytes) => {
      const r = await window.som.sendPlaylist(id, name, bytes);
      if (!r?.ok) throw new Error(r?.error || 'Плейлист не отправлен');
      applyMsg(id, r.result);
    },
  });
  initSoundboard({
    activeMic, toast,
    deafened: () => Boolean(callState()?.deafened || groupCall()?.deafened),
    out: () => audioPrefs.out,
  });
  $('callSounds').addEventListener('click', (e) => openSoundboard(e.currentTarget));
  // Смайлик в сообщение — туда, где стоит курсор.
  $('emojiBtn').addEventListener('click', (e) => {
    const t = $('composerInput');
    const at = [t.selectionStart ?? t.value.length, t.selectionEnd ?? t.value.length];
    showEmojiPicker(e.currentTarget, {
      onPick: (em) => {
        if (!em) return;
        t.setRangeText(em, at[0], at[1], 'end');
        t.dispatchEvent(new Event('input', { bubbles: true }));
        t.focus();
      },
    });
  });
  $('setShowSeen').addEventListener('change', async (e) => {
    try { S.me = { ...S.me, ...(await call('set_privacy', { hideSeen: !e.target.checked })) }; } catch (err) { toast(err.message, 'bad'); }
  });
  for (const [id, key] of [['setShowCard', 'showCard'], ['setFindable', 'findable']]) {
    $(id).addEventListener('change', async (e) => {
      try { S.me = { ...S.me, ...(await call('set_privacy', { [key]: e.target.checked })) }; } catch (err) { toast(err.message, 'bad'); e.target.checked = !e.target.checked; }
    });
  }
  $('setTalkAnim').addEventListener('change', (e) => {
    try { localStorage.setItem('som.talkAnim', e.target.checked ? '1' : '0'); } catch { /* не страшно */ }
    for (const t of document.querySelectorAll('[data-talk]')) t.setAttribute('data-talk', t.dataset.talk); // применить сразу
  });
  $('setNoAnim').addEventListener('change', (e) => {
    $('setTalkAnim').disabled = e.target.checked;
    try { localStorage.setItem('som.noAnim', e.target.checked ? '1' : '0'); } catch { /* не страшно */ }
    document.documentElement.dataset.noAnim = e.target.checked ? '1' : '0';
    renderMe(); renderFriends(); renderChat();
  });
  $('setRadioFx').addEventListener('change', (e) => {
    try { localStorage.setItem('som.radio.fx', e.target.checked ? '1' : '0'); } catch { /* не страшно */ }
    document.documentElement.dataset.radioFx = e.target.checked ? '1' : '0';
  });
  $('setIntro').addEventListener('change', (e) => { introPrefs.on = e.target.checked; $('setIntroSound').disabled = !e.target.checked; });
  $('setIntroSound').addEventListener('change', (e) => { introPrefs.sound = e.target.checked; });
  for (const b of document.querySelectorAll('#uiMode button')) b.addEventListener('click', () => applyUiMode(b.dataset.ui));
  $('introReplay').addEventListener('click', async () => {
    $('settingsDlg').close();
    await playIntro({ out: audioPrefs.out });
    openSettings('look');
  });
  for (const b of document.querySelectorAll('#closePick [data-close]')) {
    b.addEventListener('click', async () => { await window.som.setCloseMode(b.dataset.close).catch(() => {}); renderClosePick(); });
  }
  $('setOsNotify').addEventListener('change', (e) => {
    try { localStorage.setItem('som.osNotify', e.target.checked ? '1' : '0'); } catch { /* не страшно */ }
    $('setOsNotifyText').disabled = !e.target.checked;
  });
  $('setOsNotifyText').addEventListener('change', (e) => { try { localStorage.setItem('som.osNotifyText', e.target.checked ? '1' : '0'); } catch { /* не страшно */ } });
  $('setAutostart').addEventListener('change', async (e) => {
    const st = await window.som.autostart(e.target.checked).catch(() => null);
    e.target.checked = Boolean(st?.on);
  });
  for (const b of document.querySelectorAll('[data-hk]')) b.addEventListener('click', () => captureHotkey(b));
  for (const b of document.querySelectorAll('[data-hk-clear]')) b.addEventListener('click', () => { HK[b.dataset.hkClear] = ''; saveHotkeys(); });
  window.som.onHotkey((action) => { if (action === 'mute') $('callMute').click(); else if (action === 'deafen') $('callDeafen').click(); });
  window.som.onOpenChat((id) => { if (S.friends.some((f) => f.id === id) || groupById(id)) selectFriend(id); });
  pushHotkeys();
  $('setAutoUpd').addEventListener('change', (e) => {
    try { localStorage.setItem('som.autoUpd', e.target.checked ? '1' : '0'); } catch { /* не страшно */ }
    renderUpdate();
    autoUpdateTick();
  });
  initGames();
  window.som.setCleanMeta(cleanOn()).catch(() => {});
  $('setAutoWatch').addEventListener('change', (e) => { screenPrefs.autoWatch = e.target.checked; });
  $('setCleanMeta').addEventListener('change', (e) => {
    try { localStorage.setItem('som.cleanMeta', e.target.checked ? '1' : '0'); } catch { /* не страшно */ }
    window.som.setCleanMeta(e.target.checked).catch(() => {});
  });
  $('pfSave').addEventListener('click', saveProfile);
  // «Не на месте»: 10 минут без мыши и клавиатуры или заблокирован экран.
  let wasAway = false;
  let locked = false;
  const checkAway = async () => {
    if (!S.me?.hasProfile) return;
    const idle = locked ? 0 : await window.som.idleTime().catch(() => 0);
    const away = locked || idle >= 600;
    if (away !== wasAway) {
      wasAway = away;
      try { S.me = { ...S.me, ...(await call('set_presence', { away })) }; renderMe(); } catch { /* не страшно */ }
    }
  };
  setInterval(checkAway, 30000);
  window.som.onLock((on) => { locked = !!on; checkAway(); });
  // Вкладки настроек: щелчок, стрелки вверх/вниз, запоминаем последнюю.
  for (const b of document.querySelectorAll('.set-tab')) b.addEventListener('click', () => selectSetTab(b.dataset.tab, true));
  $('settingsDlg').querySelector('.settings-nav').addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const tabs = [...document.querySelectorAll('.set-tab')];
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + tabs.length) % tabs.length;
    selectSetTab(tabs[j].dataset.tab, true);
    tabs[j].focus();
  });

  $('addInput').addEventListener('input', () => { clearTimeout(checkInvite.t); checkInvite.t = setTimeout(checkInvite, 150); });
  $('addPaste').addEventListener('click', async () => { $('addInput').value = (await window.som.paste()).trim(); checkInvite(); });
  $('addGo').addEventListener('click', addFriend);
  $('invCopy').addEventListener('click', async () => {
    await window.som.copy(S.me.invite);
    $('invCopy').textContent = 'Скопировано';
    setTimeout(() => { $('invCopy').textContent = 'Скопировать ссылку'; }, 1500);
  });
  $('fdRemove').addEventListener('click', async () => {
    const f = currentFriend();
    if (!f) return;
    $('friendDlg').close();
    await declineRequest(f);
    toast(`${f.name} удалён из списка.`);
  });
  $('setNameGo').addEventListener('click', async () => {
    try { S.me = { ...S.me, ...(await call('set_name', { name: $('setName').value })) }; renderMe(); toast('Имя сохранено. Друзья в сети увидят его сразу.', 'ok'); } catch (err) { toast(err.message, 'bad'); }
  });
  for (const b of document.querySelectorAll('[data-zoom]')) b.addEventListener('click', () => applyZoom(Number(b.dataset.zoom)));
  applyZoom(readZoom());
  // Ctrl+колесо и Ctrl +/−/0 — тоже масштаб.
  window.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || e.altKey) return;
    const i = ZOOMS.indexOf(readZoom());
    if (e.key === '=' || e.key === '+') { e.preventDefault(); applyZoom(ZOOMS[Math.min(ZOOMS.length - 1, i + 1)]); }
    else if (e.key === '-') { e.preventDefault(); applyZoom(ZOOMS[Math.max(0, i - 1)]); }
    else if (e.key === '0') { e.preventDefault(); applyZoom(100); }
  });
  $('setMic').addEventListener('change', (e) => { audioPrefs.mic = e.target.value; stopMicTest(); applyDevices(); });
  $('setOut').addEventListener('change', (e) => { audioPrefs.out = e.target.value; applyDevices(); radioOutput(); updateMusicCall(); });
  $('setCam').addEventListener('change', (e) => { camPrefs.cam = e.target.value; if (camTest) { stopCamTest(); toggleCamTest(); } });
  for (const b of document.querySelectorAll('[data-camq]')) b.addEventListener('click', () => { camPrefs.quality = b.dataset.camq; fillDevices(); });
  $('camTest').addEventListener('click', toggleCamTest);
  $('settingsDlg').addEventListener('close', stopCamTest);
  $('settingsDlg').addEventListener('close', stopResUsage);
  for (const b of document.querySelectorAll('[data-ns]')) {
    b.addEventListener('click', () => {
      audioPrefs.ns = b.dataset.ns;
      markNs();
      stopMicTest();
      $('micPlay').hidden = true;
      $('micTestNote').hidden = true;
      applyDevices();
    });
  }
  $('micTest').addEventListener('click', toggleMicTest);
  initSoundsAndPtt();
  // Мелодия входящего звонка: щелчок выбирает и сразу проигрывает.
  let stopRing = null;
  const markRing = () => { for (const b of document.querySelectorAll('[data-ring]')) b.setAttribute('aria-pressed', String(b.dataset.ring === ringId())); };
  $('ringPick').replaceChildren(...Object.entries(RINGS).map(([id, r]) => h('button', { type: 'button', dataset: { ring: id }, text: r.name, onclick: () => {
    audioPrefs.ring = id;
    markRing();
    stopRing?.();
    stopRing = previewRing(id);
  } })));
  markRing();
  $('settingsDlg').addEventListener('close', () => { stopRing?.(); stopRing = null; });
  $('settingsDlg').addEventListener('close', stopMicTest);
  $('reportCopy').addEventListener('click', async () => {
    const btn = $('reportCopy');
    btn.disabled = true;
    try {
      const text = await buildReport();
      await window.som.copy(text);
      btn.textContent = 'Скопировано';
      $('reportNote').textContent = `Отчёт в буфере обмена (${text.split('\n').length} строк). Вставьте его в чат с Claude.`;
    } catch (err) {
      $('reportNote').textContent = `Не получилось: ${err.message}`;
    } finally {
      setTimeout(() => { btn.textContent = 'Скопировать отчёт'; btn.disabled = false; }, 1500);
    }
  });
  // Пока идёт звонок, окно не должно засыпать в фоне; без звонка — пусть спит и не тратит ПК.
  let busyNow = null;
  const setBusy = (on) => {
    if (!on && busyNow) radioCallEnded(); // звонок кончился — общее радио тоже
    radioDuck(on); // в звонке (и пока звонят) радио тише
    if (HK.active !== Boolean(on)) { HK.active = Boolean(on); if (HK.mute || HK.deafen) pushHotkeys(); }
    if (on !== busyNow) { busyNow = on; window.som.setBusy?.(on).catch?.(() => {}); }
  };
  initHome({
    me: () => S.me, friends: () => S.friends, groups: () => S.groups,
    avatar: (f, size) => friendAvatar(f, size), groupAvatar: (g, size) => groupAvatar(g, size), hoverAnim,
    gameOf, statusOf, fmtDur, seenAgo, when: shortWhen, isBirthday: isBirthdayToday, presence: (f) => PRESENCE[f.presence] || 'в сети',
    open: async (id, text) => {
      await selectFriend(id);
      if (text && S.current === id) { const c = $('composerInput'); c.value = text; c.dispatchEvent(new Event('input', { bubbles: true })); c.focus(); }
    },
    call: async (f) => { await selectFriend(f.id); if (S.current === f.id) startCall(f.id); },
    accept: (f, btn) => acceptRequest(f, btn), decline: (f) => declineRequest(f), person: (f) => openPerson(f),
    addFriend: () => openAdd(), invite: () => openInvite(),
  });
  initRadio({
    toast, out: () => audioPrefs.out,
    // Радио вместе: идёт разговор — личный (уже соединились) или групповой.
    inCall: () => (callState()?.state === 'active' ? '1:1' : groupCall() ? 'group' : null),
    sendTogether: (data, to) => (callState()?.state === 'active' ? sendCallData(data) : groupCall() ? sendGroupData(data, to) : Promise.resolve(false)),
    name: (id) => (groupCall() ? memberName(groupCall().gid, id) : S.friends.find((f) => f.id === id)?.name || 'Друг'),
    onChange: () => { if (!S.current) refreshHome(); },
  });
  window.som.onShown?.((on) => {
    document.documentElement.dataset.bg = on ? '0' : '1';
    if (on) renderCall();
  });
  initCall({
    musicChanged: updateMusicCall, busy: setBusy,
    menu: showMenu,
    onIncoming: (f) => notifyOS({ title: 'Входящий звонок', text: `${f.name} звонит — щёлкните, чтобы ответить`, chat: f.id, from: f, kind: 'call' }),
    avatarFor: (id, size) => (id === 'me' ? meAvatar(size, false) : friendAvatar(S.friends.find((f) => f.id === id) || { id, name: '?' }, size)),
    onCallEnd: (sum) => { DIAG.calls.push(sum); if (DIAG.calls.length > 10) DIAG.calls.shift(); saveDiag(); },
    onData: (friend, data) => onTogether(friend, data),
    onPeerJoin: (friend) => radioPeerJoined(friend),
    call, toast, avatar, selectFriend, currentFriend,
    friendById: (id) => S.friends.find((f) => f.id === id) || null,
    me: () => S.me,
    sound,
    cameraError,
    diagError,
    colorFor,
    onLive: () => ovPush(),
    quietRing,
  });
  initGroupCall({
    musicChanged: updateMusicCall,
    call, toast, sound, selectFriend, currentFriend, groupById, memberName, colorFor, volumePanel, diagError, cameraError,
    onData: (from, data) => onTogether(from, data),
    onPeerJoin: (id) => radioPeerJoined(id),
    onPeerLeft: (id) => radioPeerLeft(id),
    notifyRing: (gid, from, text) => { const g = groupById(gid); notifyOS({ title: `Голосовая «${g?.name || 'группа'}»`, text, chat: `g:${gid}`, from: S.friends.find((x) => x.id === from) || null, kind: 'room' }); },
    me: () => S.me,
    friendById: (id) => S.friends.find((f) => f.id === id) || null,
    oneToOneActive: () => Boolean(callState()),
    rerender: () => { if (!$('shell').hidden) { renderFriends(); renderCall(); } },
    avatarForMember: (id, name) => {
      if (id === S.me?.id) return meAvatar('huge', false);
      const f = S.friends.find((x) => x.id === id);
      return f ? friendAvatar(f, 'huge') : avatar(id, name, { size: 'huge' });
    },
    onLive: () => ovPush(),
    quietRing,
  });
  initOverlay();
  initSharedBrowser({
    call, toast, sound, currentFriend,
    onSbOpen: () => { renderCall(); },
  });

  const input = $('composerInput');
  input.addEventListener('input', () => {
    autosize();
    const f = currentFriend();
    if (f?.online && input.value.trim() && Date.now() - S.typingSent > 3000) {
      S.typingSent = Date.now();
      call('typing', { id: f.id }).catch(() => {});
    }
  });
  $('cbClose').addEventListener('click', cancelCompose);
  $('searchBtn').addEventListener('click', () => ($('searchBar').hidden ? openSearch() : closeSearch()));
  $('searchClose').addEventListener('click', closeSearch);
  $('searchInput').addEventListener('input', () => { clearTimeout(runSearch.t); runSearch.t = setTimeout(runSearch, 180); });
  $('searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); $('composerInput').focus(); }
    if (e.key === 'Enter') { e.preventDefault(); $('searchResults').querySelector('.sr')?.click(); }
  });
  $('searchInput').addEventListener('focus', () => { if ($('searchResults').childElementCount) $('searchResults').hidden = false; });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'а' || e.code === 'KeyF') && !$('shell').hidden && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      openSearch();
    }
  });
  initVoice();
  initCircle();
  $('attachBtn').addEventListener('click', async () => {
    const f = currentFriend();
    if (canAttach(f)) sendFilesResult(f.id, await window.som.pickFiles(f.id));
  });
  // Ctrl+V: файлы из проводника — как файлы, картинка из буфера (снимок экрана) — как PNG.
  input.addEventListener('paste', async (e) => {
    const f = currentFriend();
    if (!canAttach(f)) return;
    const dt = e.clipboardData;
    if (dt.files.length) {
      e.preventDefault();
      const res = await window.som.sendFiles(f.id, dt.files);
      if (res.length) sendFilesResult(f.id, res);
      else sendFilesResult(f.id, [await window.som.pasteImage(f.id)]);
    }
  });
  const view = $('chatView');
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  view.addEventListener('dragenter', (e) => { if (!hasFiles(e) || !canAttach(currentFriend())) return; dragDepth += 1; view.classList.add('dropping'); });
  view.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) view.classList.remove('dropping'); });
  view.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  view.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    view.classList.remove('dropping');
    const f = currentFriend();
    if (canAttach(f) && e.dataTransfer.files.length) sendFilesResult(f.id, await window.som.sendFiles(f.id, e.dataTransfer.files));
  });
  // Файл, брошенный мимо чата, не должен открываться вместо окна Som.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
  initMediaView({
    history: () => S.history.get(S.current) || [],
    fullUrl: (m) => fullUrl(S.current, m),
    thumbUrl, fileActions, fmtSize, fileStateText, available, toast, savePoster,
    VIEWABLE, isVideo: (f) => isVideo(f),
  });
  input.addEventListener('input', () => {
    checkMention();
    clearTimeout(LINK.timer);
    LINK.timer = setTimeout(checkLink, 600);
  });
  input.addEventListener('blur', () => setTimeout(() => { $('mentionPop').hidden = true; }, 150));
  $('lbClose').addEventListener('click', () => { LINK.dismissed = LINK.url; LINK.data = null; LINK.seq += 1; $('linkBar').hidden = true; input.focus(); });
  $('pinMain').addEventListener('click', () => {
    const f = currentFriend();
    const pins = f?.pinned || [];
    if (!pins.length) return;
    jumpTo(pins[pinIdx % pins.length].id);
    pinIdx = (pinIdx + 1) % pins.length;
    renderPinBar();
  });
  $('pinClose').addEventListener('click', () => { const f = currentFriend(); const mid = $('pinBar').dataset.mid; if (f && mid) pinMsg(f, mid, false); });
  $('fdlgSave').addEventListener('click', saveFolder);
  $('fdlgDelete').addEventListener('click', deleteFolder);
  $('fdlgName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveFolder(); } });
  $('setLinkPreview').addEventListener('change', (e) => {
    try { localStorage.setItem('som.linkPreview', e.target.checked ? '1' : '0'); } catch { /* не страшно */ }
    if (!e.target.checked) clearLinkBar();
  });
  input.addEventListener('keydown', (e) => {
    if (!$('mentionPop').hidden && (e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
      e.preventDefault();
      const first = $('mentionPop').querySelector('button');
      if (first) pickMention(first.textContent.slice(1));
      return;
    }
    if (e.key === 'Escape' && !$('mentionPop').hidden) { e.preventDefault(); $('mentionPop').hidden = true; return; }
    if (e.key === 'Escape' && S.compose) { e.preventDefault(); cancelCompose(); return; }
    if (e.key === 'ArrowUp' && !input.value && !S.compose) {
      const f = currentFriend();
      const last = [...(S.history.get(f?.id) || [])].reverse().find((m) => m.dir === 'out' && !m.deleted && !m.file);
      if (last) { e.preventDefault(); startEdit(last); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); }
  });
  $('composer').addEventListener('submit', (e) => { e.preventDefault(); sendMessage(); });
  // Фон «Графона» двигается, только пока окно Som в фокусе.
  const focusMark = () => { document.documentElement.dataset.focus = document.hasFocus() ? '1' : '0'; };
  window.addEventListener('blur', focusMark);
  window.addEventListener('focus', focusMark);
  focusMark();
  window.addEventListener('focus', () => {
    const f = currentFriend();
    if (f?.unread && !isLocked()) call('read', { id: f.id }).catch(() => {});
  });
  // Обновляем «был в сети» и подписи времени раз в минуту.
  setInterval(() => { if (!$('shell').hidden) { renderFriends(); if (currentFriend()?.state !== 'friend') renderChat(); else $('chatStatus').textContent = seenText(currentFriend()); } }, 60000);
}

// ---------- Крестик окна: трей или выход ----------
const CLOSE_HINT = {
  tray: 'Som остаётся в трее у часов: приходят сообщения и звонки, друзья видят вас в сети. Открыть — щелчок по сому в трее, выйти совсем — правой кнопкой → «Выйти из Som».',
  quit: 'Som закрывается полностью: сообщения и звонки не приходят, друзья видят вас не в сети, пока не запустите Som снова.',
};
async function renderClosePick() {
  const st = await window.som.winPrefs().catch(() => null);
  const mode = st?.close === 'quit' ? 'quit' : 'tray';
  for (const b of document.querySelectorAll('#closePick [data-close]')) {
    b.setAttribute('aria-pressed', String(b.dataset.close === mode));
    if (b.dataset.close === 'tray') b.disabled = st ? !st.tray : false;
  }
  $('closeHint').textContent = st && !st.tray ? 'Трей недоступен в этой системе — крестик закрывает Som.' : CLOSE_HINT[mode];
}

// ---------- Обновления ----------
let UPD = null;
const autoUpdOn = () => { try { return localStorage.getItem('som.autoUpd') === '1'; } catch { return false; } };
/** Сейчас ничего не прервётся, если Som перезапустится? */
function quietForUpdate() {
  if (callState() || gcallActive() || sbActive()) return false; // звонок (в том числе входящий) или общий браузер
  if (REC || CREC || DRAFTS.size || CDRAFTS.size) return false; // запись или неотправленное голосовое/кружок
  if ($('composerInput').value.trim()) return false; // недописанное сообщение
  if (document.querySelector('dialog[open]')) return false; // открыто окно (настройки, просмотр, заявка…)
  if (GAMES?.current?.game) return false; // идёт игра — не дёргаем компьютер
  if ([...document.querySelectorAll('audio, video')].some((m) => !m.paused)) return false;
  for (const list of S.history.values()) {
    if (list.some((m) => m.file && (m.file.state === 'downloading' || m.file.state === 'preparing'))) return false;
  }
  return true;
}
// Раз в минуту: обновление скачано, галочка стоит, вас нет 5 минут и ничего не идёт — перезапускаемся сами.
async function autoUpdateTick() {
  if (!autoUpdOn() || UPD?.status !== 'ready' || !S.me?.hasProfile) return;
  const idle = await window.som.idleTime().catch(() => 0);
  if (idle < 300 || !quietForUpdate()) return;
  window.som.updateRestart({ auto: true });
}
setInterval(autoUpdateTick, 60_000);
/** Что нового — запомнить до перезапуска и показать уже в новой версии. */
function rememberNotes(st) {
  try { localStorage.setItem('som.updNotes', JSON.stringify({ v: st.ready, notes: st.notes || '' })); } catch { /* не страшно */ }
}
async function showUpdatedNotes() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('som.updNotes') || 'null'); } catch { saved = null; }
  if (!saved?.v) return;
  const running = (await window.som.appInfo().catch(() => ({}))).version;
  if (!running) return;
  if (running === saved.v) { toast(`Som обновился до ${saved.v}. Что нового — на главной.`, 'ok', 6000); rememberNews(saved.v, saved.notes); refreshHome(); }
  if (running === saved.v || cmpVer(running, saved.v) > 0) { try { localStorage.removeItem('som.updNotes'); } catch { /* не страшно */ } }
}
function cmpVer(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}
function renderUpdate(st) {
  if (st) UPD = st;
  const u = UPD;
  if (!u) return;
  const bar = $('updateBar');
  const go = $('updateGo');
  if (u.status === 'ready') {
    $('updateText').textContent = `Обновление ${u.ready} готово`;
    go.hidden = false;
    bar.hidden = false;
  } else if (u.status === 'manual') {
    $('updateText').textContent = `Вышла ${u.latest}: её нужно скачать полной сборкой`;
    go.hidden = true;
    bar.hidden = false;
  } else if (u.status === 'downloading') {
    $('updateText').textContent = `Скачиваю ${u.latest}: ${Math.round((u.progress || 0) * 100)}%`;
    go.hidden = true;
    bar.hidden = false;
  } else {
    bar.hidden = true;
  }
  const when = u.checkedAt ? new Date(u.checkedAt).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'ещё не проверял';
  const TEXT = {
    idle: 'проверю через минуту после запуска',
    checking: 'проверяю…',
    uptodate: 'это последняя версия',
    downloading: `скачиваю ${u.latest} (${Math.round((u.progress || 0) * 100)}%)`,
    ready: autoUpdOn() ? `версия ${u.ready} скачана — Som перезапустится сам, когда вы отойдёте от компьютера` : `версия ${u.ready} скачана — перезапустите Som`,
    manual: `вышла ${u.latest}, но ей нужна новая основа Electron — скачайте полную сборку`,
    error: `не получилось: ${u.error}`,
  };
  const said = TEXT[u.status] || u.status;
  $('updInfo').textContent = `Сейчас ${u.running}. ${said.charAt(0).toUpperCase()}${said.slice(1)}. Проверка: ${when}.${u.notes && u.status === 'ready' ? ` Что нового: ${u.notes}` : ''}`;
}

// ---------- Отчёт ----------
async function buildReport() {
  const pad = (n) => String(n).padStart(2, '0');
  const ts = (ms) => { const d = new Date(ms); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const num = (v, digits = 0) => (v == null || Number.isNaN(v) ? '—' : Number(v).toFixed(digits).replace('.', ','));
  const mb = (b) => `${num(b / 1048576, b < 10485760 ? 1 : 0)} МБ`;
  const dur = (s) => `${Math.floor(s / 60)}:${pad(s % 60)}`;
  const L = [];
  const info = await window.som.appInfo().catch(() => ({}));
  const d = await call('diag').catch((e) => ({ error: e.message }));
  L.push(`SOM — ОТЧЁТ ${info.version || ''} · ${ts(Date.now())}`);
  L.push(`Профиль: ${S.me?.name || '—'} (${S.me?.code || '—'}) · ${S.profile === 'main' ? 'основной' : `профиль ${S.profile}`}`);
  L.push(`Система: ${info.platform || '?'} ${info.os || '?'} ${info.arch || ''} · ${info.cpu || '?'} · ОЗУ ${info.ramGb || '?'} ГБ · Electron ${info.electron || '?'}`);
  L.push(`Сеть: адрес ${d.bind || 'нет'} · Radmin ${S.net?.radmin ? 'да' : 'НЕТ'} · приём подключений ${d.listening ? 'да' : 'НЕТ'} · соединений ${d.conns ?? '—'}`);
  if (info.addrs) L.push(`Интерфейсы: ${info.addrs}`);
  L.push(`Ядро: ${d.core || '?'} · работает ${d.uptime != null ? dur(d.uptime) : '—'} · ключи: ${d.protection || '—'}`);
  if (d.error) L.push(`Ядро не ответило: ${d.error}`);
  for (const x of info.coreExits || []) L.push(`Ядро останавливалось ${ts(x.at)} (код ${x.code ?? '—'})${x.err ? `: ${x.err.trim().split('\n').slice(-6).join(' | ')}` : ''}`);

  L.push('', 'ДРУЗЬЯ');
  const STATE = { friend: 'друг', incoming: 'заявка ко мне', outgoing: 'моя заявка' };
  for (const f of d.friends || []) {
    const conn = f.conn ? `соединение ${f.conn.initiator ? 'исходящее к' : 'входящее от'} ${f.conn.peer}` : `не в сети${f.lastSeen ? ` (был(а) ${ts(f.lastSeen)})` : ''}`;
    L.push(`- ${f.name} · ${STATE[f.state] || f.state} · адрес ${f.addr} · ${conn} · пинг канала ${f.rtt != null ? `${f.rtt} мс` : '—'}`);
    L.push(`  сообщений ${f.history} (файлов ${f.files}) · в очереди ${f.queued} (всего кадров ${f.outbox}) · качается ${f.downloading} · код чата ${f.groupCode || '—'} · эпоха ${f.epoch ?? '—'}`);
  }
  if (!(d.friends || []).length) L.push('- нет');

  L.push('', 'ПЕРЕДАЧИ ФАЙЛОВ (за этот запуск)');
  for (const t of d.transfers || []) {
    const bytes = Math.max(0, t.size - (t.from || 0) * 49152);
    const speed = t.ms > 0 ? `${num(bytes / 1048576 / (t.ms / 1000), 1)} МБ/с` : '—';
    L.push(`- ${ts(t.at)} ${t.dir === 'in' ? '← получен' : '→ отдан'} «${t.name}» ${mb(t.size)} · ${num(t.ms / 1000, 1)} с · ${speed}${t.from ? ` · докачка с куска ${t.from}` : ''}${t.error ? ` · ОШИБКА: ${t.error}` : ''}`);
  }
  if (!(d.transfers || []).length) L.push('- не было');

  L.push('', 'ЗВОНКИ (последние)');
  for (const c of DIAG.calls.slice(-5)) {
    if (!c.connected) { L.push(`- ${ts(c.at)} · ${c.friend} · ${c.role} · не соединился: ${c.result}`); continue; }
    L.push(`- ${ts(c.at)} · ${c.friend} · ${c.role} · ${dur(c.durS)} · соединение за ${num(c.connectMs)} мс · ${c.result}${c.endedBy ? ` (положил ${c.endedBy})` : ''}`);
    L.push(`  путь ${c.path || '—'} · ${c.codec || '—'} · пинг ср ${num(c.rttAvg)} / макс ${num(c.rttMax)} мс · джиттер ${num(c.jitterAvg, 1)} мс`);
    L.push(`  потери ${num(c.lossPct, 2)}% · заплатки ${num(c.concealedPct, 2)}% · приём ${num(c.kbpsIn)} кбит/с · отдача ${num(c.kbpsOut)} кбит/с · восстановлений ${c.restarts ?? 0} · притормаживал файлы ${c.slowed ?? 0} раз`);
    const ms = c.micSettings || {};
    L.push(`  микрофон «${c.mic || '—'}» · шумодав ${c.ns}${c.nsActive === false && c.ns !== 'off' && c.ns !== 'chromium' ? ' (НЕ ЗАГРУЗИЛСЯ)' : ''} · эхоподавление ${ms.echoCancellation ?? '—'} · автоусиление ${ms.autoGainControl ?? '—'} · ${ms.sampleRate || '—'} Гц`);
  }
  if (!DIAG.calls.length) L.push('- не было');

  L.push('', 'ШУМОДАВ (проверка в настройках)');
  if (DIAG.ns) {
    const n = DIAG.ns;
    L.push(`- ${ts(n.at)} · ${n.mode}${!n.active && (n.mode === 'rnnoise' || n.mode === 'speex') ? ' (НЕ ЗАГРУЗИЛСЯ)' : ''} · фон ${num(n.floorRaw)} → ${num(n.floorProc)} дБ · голос ${num(n.voice)} дБ · «${n.mic}»`);
  } else L.push('- не проверялся');
  L.push(`Сейчас выбрано: микрофон ${audioPrefs.mic === 'default' ? 'по умолчанию' : 'выбранный'}, вывод ${audioPrefs.out === 'default' ? 'по умолчанию' : 'выбранный'}, шумодав ${audioPrefs.ns}`);

  L.push('', 'РАДИО');
  for (const line of await radioReport().catch(() => [])) L.push(`- ${line}`);

  L.push('', 'ОШИБКИ');
  const errs = [...(d.errors || []).map((e) => ({ ...e, src: 'ядро' })), ...DIAG.errors.map((e) => ({ ...e, src: 'окно' }))]
    .sort((a, b) => a.at - b.at).slice(-15);
  for (const e of errs) L.push(`- ${ts(e.at)} [${e.src}] ${e.text}`);
  if (!errs.length) L.push('- нет');
  return L.join('\n');
}

async function start() {
  applyTheme(readTheme());
  wire();
  initLock({
    toast, closePopups: closePopup, openSettings, accelFrom, introDone,
    me: () => (S.me?.hasProfile === false ? null : S.me),
    avatar: () => (S.me?.name ? meAvatar('huge', false) : null),
    incoming: () => { const c = callState(); return c?.state === 'incoming' ? { name: S.friends.find((f) => f.id === c.friend)?.name || 'Друг' } : null; },
    decline: () => declineCall(),
    onChange: (locked) => {
      const f = currentFriend();
      if (!locked && f?.unread && looking()) call('read', { id: f.id }).catch(() => {});
      // Включили или выключили шифрование паролем — «Ключи» в «О программе» должны показать новое.
      if (!locked && S.me?.hasProfile) call('me').then((m) => { if (m?.hasProfile) S.me = { ...S.me, ...m }; }).catch(() => {});
    },
  });
  window.som.onEvent(onCoreEvent);
  window.som.onUpdate((st) => {
    const was = UPD?.status;
    renderUpdate(st);
    if (st.status === 'ready') rememberNotes(st);
    if (st.status === 'ready' && was !== 'ready') {
      toast(autoUpdOn()
        ? `Скачано обновление Som ${st.ready}. Som поставит его сам, когда вы отойдёте от компьютера, — или нажмите «Перезапустить» внизу слева.`
        : `Скачано обновление Som ${st.ready}. Нажмите «Перезапустить» внизу слева, когда будет удобно.`, 'ok', 7000);
    }
  });
  window.som.updateState().then((st) => { if (!st) return; renderUpdate(st); if (st.status === 'ready') rememberNotes(st); }).catch(() => {});
  introDone.then(showUpdatedNotes);
  $('updateGo').addEventListener('click', () => window.som.updateRestart());
  $('updCheck').addEventListener('click', async () => {
    $('updCheck').disabled = true;
    try { renderUpdate(await window.som.updateCheck()); } finally { $('updCheck').disabled = false; }
  });
  window.som.onInvite((inv) => {
    if ($('shell').hidden) { S.pendingInvite = inv; return; } // профиля ещё нет — откроем после знакомства
    if ($('addDlg').open) $('addDlg').close();
    openAdd(inv);
  });
  // Адрес сменился на ходу (включили Radmin VPN, сменился IP) — Som уже слушает новый, обновляем плашку.
  window.som.onNet?.((n) => {
    const was = S.net;
    S.net = { ...(S.net || {}), ...n };
    renderBanner();
    if (n.radmin && !was?.radmin) toast(`Radmin VPN подключён (${n.address}) — друзья снова могут до вас достучаться.`, 'ok', 6000);
  });
  const r = await window.som.init();
  S.net = r.net;
  S.profile = r.profile || 'main';
  if (!r.ok) {
    $('boot').textContent = r.wiped ? r.error : `Ядро не запустилось: ${r.error || 'неизвестная ошибка'}`;
    return;
  }
  S.me = r.result;
  if (S.me.hasProfile) await enterShell();
  else {
    // Был профиль старого ядра — объясняем чистый старт.
    $('welcomeNew').hidden = !r.legacy;
    $('welcomeStart').querySelector('.steps').hidden = Boolean(r.legacy); // Som уже знаком — без шагов для новичка
    $('welcomeNewPass').hidden = !r.legacy?.wasPass;
    show('welcome');
    $('welcomeName').focus();
  }
}

// Заставка идёт поверх, пока Som запускается под ней.
const introDone = document.documentElement.dataset.intro ? playIntro({ out: audioPrefs.out }) : Promise.resolve();
start();

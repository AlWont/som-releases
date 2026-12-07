import { equalizer } from './equalizer.js';
import { readLists, saveList, deleteList, newList, audioFile, packList, unpackList, track } from './music-library.js';

const $ = (id) => document.getElementById(id);
const eq = equalizer('som.mc.eq');
const FRIENDS = 'profiles';
let X, lists = [], selected = '', queue = [], current, playingList = '', request = 0, url;
let context, monitor, bus, sharedCall, bridge, targetMic, output;
let mutations = Promise.resolve();
const player = () => $('mcPlayer');
const list = () => lists.find((item) => item.id === selected);
const error = (e) => X.toast(e.message || 'Ошибка музыкального центра', 'bad');
function change(action) {
  const result = mutations.then(action);
  mutations = result.catch(error);
  return mutations;
}
async function initialize() {
  lists = await readLists();
  if (!lists.length) {
    const first = newList('Моя музыка');
    await saveList(first);
    lists.push(first);
  }
  if (!lists.some((x) => x.id === selected) && selected !== FRIENDS) selected = lists[0].id;
}
function button(label, title, action) {
  const el = document.createElement('button');
  el.type = 'button'; el.className = 'btn small';
  el.textContent = label; el.title = title; el.setAttribute('aria-label', title);
  el.onclick = action;
  return el;
}
function render() {
  const personal = list();
  const chooser = $('mcList');
  const mine = document.createElement('optgroup'); mine.label = 'Мои плейлисты';
  mine.append(...lists.map((l) => new Option(l.name, l.id)));
  const profiles = document.createElement('optgroup'); profiles.label = 'Друзья и я';
  profiles.append(new Option('Музыка профилей', FRIENDS));
  chooser.replaceChildren(mine, profiles);
  chooser.value = selected;
  $('mcAdd').hidden = !personal;
  $('mcListTitle').textContent = personal?.name || 'Музыка профилей';
  $('mcRename').hidden = !personal;
  $('mcDelete').hidden = !personal;
  $('mcShareBox').hidden = !personal;
  const items = personal?.tracks || X.profiles();
  const rows = items.map((song, i) => {
    const row = document.createElement('div');
    row.className = 'mc-row';
    const play = button(song.name, 'Слушать «' + song.name + '»', () => start(items, song, selected));
    play.classList.add('mc-song');
    play.setAttribute('aria-current', String(current?.id === song.id));
    row.append(play);
    if (personal) {
      const up = button('↑', 'Переместить выше', () => edit(personal.id, (l) => {
        const pos = l.tracks.findIndex((t) => t.id === song.id);
        if (pos > 0) [l.tracks[pos - 1], l.tracks[pos]] = [l.tracks[pos], l.tracks[pos - 1]];
      }));
      up.disabled = i === 0;
      row.append(up, button('×', 'Убрать из плейлиста', () => edit(personal.id, (l) => { l.tracks = l.tracks.filter((t) => t.id !== song.id); })));
    } else {
      row.append(button('+', 'Сохранить в выбранный плейлист', () => {
        const dst = $('mcSaveTo').value;
        return edit(dst, async (l) => { l.tracks.push(track(song.name, await song.load())); });
      }));
    }
    return row;
  });
  $('mcTracks').replaceChildren(...rows);
  $('mcEmpty').hidden = Boolean(rows.length);
  $('mcEmpty').textContent = personal ? 'Добавьте аудиофайлы в плейлист.' : 'Здесь появятся песни, которые вы и друзья поставили в профиль.';
  $('mcSaveBox').hidden = Boolean(personal);
  const target = $('mcSaveTo'), old = target.value;
  target.replaceChildren(...lists.map((l) => new Option(l.name, l.id)));
  if (lists.some((l) => l.id === old)) target.value = old;
  $('mcNow').textContent = current?.name || 'Выберите трек';
  $('mcPrev').disabled = $('mcNext').disabled = queue.length < 2;
  updateCall();
}
function edit(id, mutate) {
  return change(async () => {
    const original = lists.find((l) => l.id === id);
    if (!original) return;
    const updated = { ...original, tracks: [...original.tracks] };
    await mutate(updated);
    await saveList(updated);
    lists = lists.map((l) => l.id === id ? updated : l);
    if (playingList === id) {
      if (!updated.tracks.some((t) => t.id === current?.id)) stop();
      else queue = updated.tracks;
    }
    render();
  });
}
function clearSource() {
  const audio = player();
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  if (url) URL.revokeObjectURL(url);
  url = null;
}
function stop() {
  request++;
  clearSource();
  current = null; queue = []; playingList = '';
  sharedCall = null;
  render();
}
function graph() {
  if (!context) {
    context = new AudioContext();
    const source = context.createMediaElementSource(player());
    monitor = context.createGain();
    const filtered = eq.connect(source).output;
    filtered.connect(monitor).connect(context.destination);
    bus = context.createMediaStreamDestination();
    filtered.connect(bus);
  }
  updateCall();
  return context.resume();
}
export function updateCall() {
  if (!X) return;
  const session = X.session();
  if (sharedCall !== session) sharedCall = null;
  const mic = sharedCall ? X.mic() : null;
  if (mic !== targetMic) {
    bridge?.disconnect();
    bridge = null; targetMic = mic;
    if (mic?.fx && bus) {
      bridge = mic.ctx.createMediaStreamSource(bus.stream);
      bridge.connect(mic.fx);
    }
  }
  if (monitor) {
    monitor.gain.value = X.deafened() ? 0 : 1;
    const device = X.output() || 'default';
    if (output !== device && context.setSinkId) {
      output = device;
      context.setSinkId(device === 'default' ? '' : device).catch(() => { if (output === device) output = null; });
    }
  }
  const b = $('mcAudience');
  b.disabled = !session || !X.mic()?.fx || !current;
  $('mcListenState').textContent = sharedCall ? 'Слышат участники звонка' : 'Только мне';
  b.textContent = sharedCall ? 'Слушать только мне' : 'Включить всем в звонке';
  b.setAttribute('aria-pressed', String(Boolean(sharedCall)));
  b.title = !session ? 'Общее прослушивание доступно в звонке' : sharedCall ? 'Переключить на личное прослушивание' : 'Включить всем участникам звонка';
  $('mcBtn').classList.toggle('mc-live', Boolean(sharedCall));
}
async function start(items, song, id) {
  if (!song) return;
  const generation = ++request;
  clearSource();
  current = song; playingList = id; queue = [...items];
  render();
  try {
    await graph();
    const blob = song.blob || await song.load();
    if (generation !== request) return;
    url = URL.createObjectURL(blob);
    player().src = url;
    await player().play();
  } catch (e) {
    if (generation === request) { stop(); error(e); }
  }
}
function skip(step, automatic = false) {
  const pos = queue.findIndex((t) => t.id === current?.id);
  if (pos < 0) return;
  if (automatic && pos + 1 >= queue.length) { stop(); return; }
  start(queue, queue[(pos + step + queue.length) % queue.length], playingList);
}
function recipients() {
  const select = $('mcRecipient');
  const chats = X.chats();
  select.replaceChildren(new Option('Выберите чат', ''), ...chats.map((c) => new Option(c.name, c.id)));
  if (chats.some((c) => c.id === X.current())) select.value = X.current();
}
export function openMusic() {
  return change(async () => {
    await initialize();
    render(); recipients();
    if (!$('mcDlg').open) $('mcDlg').showModal();
  });
}
export function receiveSong(name, load) {
  return change(async () => {
    await initialize();
    const l = list() || lists[0];
    const blob = await load();
    const updated = { ...l, tracks: [...l.tracks, audioFile(new File([blob], name, { type: blob.type }))] };
    await saveList(updated);
    selected = l.id; await initialize();
    if (playingList === l.id) queue = updated.tracks;
    render(); recipients();
    if (!$('mcDlg').open) $('mcDlg').showModal();
    X.toast('Трек добавлен в «' + l.name + '»', 'ok');
  });
}
export function receivePlaylist(sourceId, load) {
  return change(async () => {
    const existing = (await readLists()).find((l) => l.source === sourceId);
    if (existing) selected = existing.id;
    else {
      const imported = await unpackList(await load());
      imported.source = sourceId;
      await saveList(imported);
      selected = imported.id;
    }
    await initialize();
    render(); recipients();
    if (!$('mcDlg').open) $('mcDlg').showModal();
  });
}
export function initMusic(deps) {
  X = deps;
  $('mcBtn').onclick = openMusic;
  $('mcClose').onclick = () => $('mcDlg').close();
  $('mcEq').replaceChildren(eq.controls());
  let renameId = null;
  const form = $('mcNameForm');
  function editName(id) {
    renameId = id;
    form.hidden = false;
    $('mcNameLabel').textContent = id ? 'Новое название' : 'Название плейлиста';
    $('mcNew').textContent = id ? 'Сохранить' : 'Создать';
    $('mcName').value = id ? list().name : '';
    $('mcName').focus(); $('mcName').select();
  }
  $('mcCreateList').onclick = () => editName(null);
  $('mcRename').onclick = () => editName(selected);
  $('mcCancelName').onclick = () => { form.hidden = true; };
  $('mcDlg').addEventListener('close', () => { form.hidden = true; });
  $('mcList').onchange = (e) => { selected = e.target.value; form.hidden = true; render(); };
  $('mcName').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('mcNew').click(); } };
  $('mcNew').onclick = () => {
    const name = $('mcName').value.trim();
    if (!name) { $('mcName').focus(); return; }
    const id = renameId;
    form.hidden = true;
    if (id) edit(id, (l) => { l.name = name; });
    else change(async () => {
      const l = newList(name); await saveList(l); lists.push(l); selected = l.id; render();
    });
  };
  $('mcDelete').onclick = () => {
    const l = list();
    if (!l || !window.confirm('Удалить плейлист «' + l.name + '» с этого компьютера?')) return;
    change(async () => { await deleteList(l.id); if (playingList === l.id) stop(); await initialize(); render(); });
  };
  $('mcAdd').onclick = () => $('mcFiles').click();
  $('mcFiles').onchange = (e) => {
    const files = Array.from(e.target.files); e.target.value = '';
    if (files.length) edit(selected, (l) => { l.tracks.push(...files.map(audioFile)); });
  };
  $('mcShare').onclick = async () => {
    const chat = $('mcRecipient').value, l = list();
    if (!chat) { $('mcRecipient').focus(); return; }
    if (!l) return;
    $('mcShare').disabled = true;
    try {
      const bytes = new Uint8Array(await packList(l).arrayBuffer());
      await X.send(chat, l.name, bytes);
      X.toast('Плейлист отправлен', 'ok');
    } catch (e) { error(e); } finally { $('mcShare').disabled = false; }
  };
  $('mcAudience').onclick = () => {
    if (sharedCall) sharedCall = null;
    else if (bus && current && X.mic()?.fx) sharedCall = X.session();
    updateCall();
  };
  $('mcPrev').onclick = () => skip(-1);
  $('mcNext').onclick = () => skip(1);
  $('mcStop').onclick = stop;
  player().onended = () => skip(1, true);
}

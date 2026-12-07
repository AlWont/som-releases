// У панели звуков и музыкального центра свои настройки и свои аудиоцепочки.
const bands = [
  { hz: 80, label: '80 Гц', type: 'lowshelf' },
  { hz: 250, label: '250 Гц', type: 'peaking' },
  { hz: 1000, label: '1 кГц', type: 'peaking' },
  { hz: 4000, label: '4 кГц', type: 'peaking' },
  { hz: 10000, label: '10 кГц', type: 'highshelf' },
];
const presets = { 'Ровно': [0, 0, 0, 0, 0], 'Больше баса': [5, 3, 0, 0, 0], 'Чётче голос': [-3, -2, 2, 4, 0] };
const clamp = (n) => Math.max(-12, Math.min(12, Math.round(n)));

export function equalizer(key) {
  let values = [...presets['Ровно']];
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved) && saved.length === bands.length && saved.every(Number.isFinite)) values = saved.map(clamp);
  } catch { /* используем ровную настройку */ }
  const chains = new Set();
  function set(next) {
    values = next;
    try { localStorage.setItem(key, JSON.stringify(values)); } catch { /* работает и без сохранения */ }
    for (const filters of chains) filters.forEach((f, i) => f.gain.setTargetAtTime(values[i], f.context.currentTime, 0.012));
  }
  function connect(source) {
    let output = source;
    const filters = bands.map((band, i) => {
      const f = source.context.createBiquadFilter();
      f.type = band.type;
      f.frequency.value = Math.min(band.hz, source.context.sampleRate * 0.47);
      f.Q.value = 0.8;
      f.gain.value = values[i];
      output.connect(f);
      output = f;
      return f;
    });
    chains.add(filters);
    return { output, close() {
      chains.delete(filters);
      source.disconnect(filters[0]);
      filters.forEach((f) => f.disconnect());
    } };
  }
  function controls() {
    const box = document.createElement('details');
    box.className = 'audio-eq';
    box.innerHTML = '<summary>Эквалайзер</summary><div class="eq-presets"></div><div class="eq-bands"></div>';
    const sliders = [], labels = [], buttons = [];
    function sync() {
      values.forEach((v, i) => {
        sliders[i].value = String(v);
        const db = (v > 0 ? '+' : '') + v + ' дБ';
        labels[i].textContent = db;
        sliders[i].setAttribute('aria-valuetext', db);
      });
      buttons.forEach(([b, gains]) => b.setAttribute('aria-pressed', String(gains.every((v, i) => values[i] === v))));
    }
    for (const [name, gains] of Object.entries(presets)) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn small'; b.textContent = name;
      b.onclick = () => { set([...gains]); sync(); };
      buttons.push([b, gains]); box.querySelector('.eq-presets').append(b);
    }
    bands.forEach((band, i) => {
      const label = document.createElement('label');
      const slider = document.createElement('input'), value = document.createElement('span');
      slider.type = 'range'; slider.min = '-12'; slider.max = '12'; slider.step = '1';
      slider.setAttribute('aria-label', band.label);
      slider.oninput = () => { const next = [...values]; next[i] = Number(slider.value); set(next); sync(); };
      label.append(band.label, slider, value); sliders.push(slider); labels.push(value);
      box.querySelector('.eq-bands').append(label);
    });
    sync();
    return box;
  }
  return { connect, controls };
}

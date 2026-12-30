const socket = io({
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 400,
  reconnectionDelayMax: 2000,
  timeout: 20000,
});
const app = document.getElementById('app');

let state = null;
let info = null;
let timers = [];
let ticker = null;

const ROW_H = 84;

// Сцена 1600×900 подгоняется под любое окно: ничего не обрезается и не «уезжает».
function fitStage() {
  const s = Math.min(innerWidth / 1600, innerHeight / 900);
  const w = innerWidth / s;
  const h = innerHeight / s;
  app.style.width = `${w}px`;
  app.style.height = `${h}px`;
  app.style.transform = `scale(${s})`;
  document.body.style.setProperty('--vw', `${w / 100}px`);
  document.body.style.setProperty('--vh', `${h / 100}px`);
  fitScreen();
}

// Нижний край последнего блока должен остаться внутри окна, а не под доком.
function fitScreen() {
  const screen = app.querySelector('.screen');
  if (!screen) return;
  screen.style.zoom = '1';
  const nodes = screen.querySelectorAll('.opt, .qtext, h1, .block');
  if (!nodes.length) return;
  const limit = innerHeight - 16;
  let need = 0;
  nodes.forEach((el) => { need = Math.max(need, el.getBoundingClientRect().bottom); });
  if (need > limit) {
    const top = screen.getBoundingClientRect().top;
    screen.style.zoom = String(Math.max(0.5, (limit - top) / Math.max(need - top, 1)));
  }
}
fitStage();
addEventListener('resize', fitStage);
const VISIBLE_ROWS = 5;

fetch('/api/info').then((r) => r.json()).then((i) => {
  info = i;
  if (state && state.phase === 'lobby') render();
});

let hostPing = false;

function wakeHost() {
  if (document.visibilityState === 'hidden') return;
  if (!socket.connected) {
    socket.connect();
    return;
  }
  if (hostPing) return;
  hostPing = true;
  socket.timeout(2000).emit('host:hello', (err) => {
    hostPing = false;
    if (err) {
      socket.disconnect();
      socket.connect();
    }
  });
}

socket.on('connect', () => socket.emit('host:hello'));
document.addEventListener('visibilitychange', wakeHost);
window.addEventListener('pageshow', wakeHost);
window.addEventListener('online', wakeHost);
window.addEventListener('focus', wakeHost);
setInterval(wakeHost, 2500);

socket.on('state', (s) => {
  const prev = state;
  state = s;
  if (!prev || prev.phase !== s.phase || prev.qi !== s.qi) render();
  else if (s.phase === 'lobby') patchLobby();
  else patchCount();
});

socket.on('count', (c) => {
  if (!state) return;
  state.answered = c.answered;
  state.online = c.online;
  patchCount();
});

decorate();

// Листает настоящие экраны вперёд и не трогает очки. Кнопка «Дальше» и пробел как были.
const skipBtn = document.createElement('button');
skipBtn.type = 'button';
skipBtn.className = 'dbg-next';
skipBtn.title = 'Дальше по тексту, без ответа';
skipBtn.textContent = '▶';
skipBtn.onclick = (e) => {
  e.stopPropagation();
  socket.emit('host:skip');
};
document.body.append(skipBtn);

// Браузер включает звук только после действия пользователя — ловим первое нажатие.
function unlockSound() {
  if (sound.unlocked) return false;
  sound.unlock();
  document.querySelector('.soundhint')?.remove();
  if (state && state.phase === 'reveal' && state.reveal && state.reveal.clip) playSong(state.reveal.clip);
  return true;
}
document.addEventListener('pointerdown', unlockSound);

const muteBtn = document.createElement('button');
muteBtn.className = 'mute';
muteBtn.title = 'Звук (M)';
muteBtn.textContent = sound.muted ? '🔇' : '🔊';
muteBtn.onclick = (e) => {
  e.stopPropagation();
  unlockSound();
  const muted = sound.toggleMute();
  muteBtn.textContent = muted ? '🔇' : '🔊';
  if (muted) stopSong();
  else if (state && state.phase === 'reveal' && state.reveal && state.reveal.clip) playSong(state.reveal.clip);
};

const hint = document.createElement('div');
hint.className = 'soundhint';
hint.textContent = '🔊 Нажми любую клавишу, чтобы включить звук';

document.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  // самое первое нажатие только включает звук, а не стартует игру
  if (unlockSound() && state && state.phase === 'lobby') return;
  if (e.code === 'KeyM') {
    muteBtn.click();
  } else if (['Space', 'Enter', 'ArrowRight'].includes(e.code)) {
    e.preventDefault();
    socket.emit('host:next');
  }
});

function later(fn, ms) {
  timers.push(setTimeout(fn, ms));
}

// Припев правильного ответа: локальный файл, 15 секунд с нужной секунды.
let song = null;
let songTimer = null;

function stopSong() {
  clearTimeout(songTimer);
  songTimer = null;
  if (!song) return;
  if (typeof song.pause === 'function') song.pause();
  song.remove();
  song = null;
}

function playYoutube(clip) {
  stopSong();
  const start = Math.max(0, Math.round(Number(clip.start) || 0));
  const end = start + (Number(clip.seconds) || 15);
  const q = new URLSearchParams({
    autoplay: '1',
    start: String(start),
    end: String(end),
    controls: '0',
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
    fs: '0',
    disablekb: '1',
    iv_load_policy: '3',
  });
  const frame = document.createElement('iframe');
  frame.id = 'chorus';
  frame.title = 'Припев';
  frame.allow = 'autoplay; encrypted-media; picture-in-picture';
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  frame.src = `https://www.youtube.com/embed/${clip.youtube}?${q}`;
  document.body.appendChild(frame);
  song = frame;
  songTimer = setTimeout(() => {
    if (song === frame) stopSong();
  }, (end - start) * 1000 + 400);
}

function playSong(clip) {
  if (!clip || sound.muted || !sound.unlocked) return;
  if (typeof clip.file === 'string' && /^[a-z0-9][a-z0-9.-]*\.(mp3|m4a|ogg|wav)$/i.test(clip.file)) {
    playFile(clip);
    return;
  }
  if (typeof clip.youtube === 'string' && /^[\w-]{11}$/.test(clip.youtube)) playYoutube(clip);
}

function playFile(clip) {
  stopSong();
  const audio = new Audio(`/clips/${clip.file}`);
  audio.id = 'chorus';
  audio.hidden = true;
  document.body.appendChild(audio);
  song = audio;
  audio.volume = 1;
  const begin = () => {
    if (song !== audio) return;
    const start = Math.max(0, Number(clip.start) || 0);
    if (start > 0 && Number.isFinite(audio.duration) && start < audio.duration) audio.currentTime = start;
    audio.play().catch(() => {});
  };
  audio.addEventListener('playing', () => {
    if (song !== audio) return;
    clearTimeout(songTimer);
    songTimer = setTimeout(() => {
      if (song === audio) stopSong();
    }, (Number(clip.seconds) || 15) * 1000);
  }, { once: true });
  audio.addEventListener('error', () => {
    if (song === audio) stopSong();
  }, { once: true });
  if (audio.readyState >= 1) begin();
  else audio.addEventListener('loadedmetadata', begin, { once: true });
}

function render() {
  timers.forEach(clearTimeout);
  timers = [];
  clearInterval(ticker);
  document.getElementById('confetti')?.remove();
  const willPlay = state.phase === 'reveal' && state.reveal && state.reveal.clip;
  if (!willPlay) stopSong();

  document.body.classList.toggle('by-flag', state.theme && state.theme.backdrop === 'by-flag');
  const views = { lobby, theme, intro, answering, reveal, board, final };
  const music = { lobby: 'lobby', answering: 'question' };
  sound.music(music[state.phase] || null);
  app.innerHTML = '';
  views[state.phase]();

  const fab = document.createElement('div');
  fab.className = 'fab';
  fab.innerHTML = `<button class="btn" id="next"></button><span class="hint">или Пробел</span>`;
  fab.append(muteBtn);
  if (!sound.unlocked && !sound.muted) fab.append(hint);
  app.appendChild(fab);
  updateFab();
  fab.querySelector('button').onclick = () => socket.emit('host:next');
  fitScreen();
  later(() => fitScreen(), 420);
}

function updateFab() {
  const btn = document.getElementById('next');
  if (!btn) return;
  const last = state.qi === state.totalQ - 1;
  const labels = {
    lobby: 'Старт ▶',
    theme: 'К вопросам ▶',
    intro: 'Пропустить',
    answering: 'Закончить',
    reveal: 'Дальше ▶',
    board: last ? 'Итоги 🏆' : 'Дальше ▶',
    final: 'Играть снова',
  };
  btn.textContent = labels[state.phase];
  const someone = state.players.some((p) => p.connected);
  btn.disabled = state.phase === 'lobby' && !someone;
}

function screen(cls, html) {
  const el = document.createElement('div');
  el.className = `screen ${cls}`;
  el.innerHTML = html;
  app.appendChild(el);
  return el;
}

// ---------- лобби ----------

function lobby() {
  const el = screen('lobby', `
    <h1>🎄 ${esc(state.title)} 🎄</h1>
    <div class="join-card">
      ${info ? `<img src="${info.qr}" alt="QR">` : ''}
      <div>
        <div class="label">Отсканируй QR или открой в браузере телефона</div>
        <div class="url">${info ? esc(info.url.replace('http://', '')) : '…'}</div>
        <div class="label">Телефон должен быть в той же Wi-Fi сети</div>
      </div>
    </div>
    <div class="count-pill" id="pcount"></div>
    <div class="chips" id="chips"></div>
  `);
  patchLobby();
  return el;
}

function patchLobby() {
  const chips = document.getElementById('chips');
  if (!chips) return;
  const names = new Set(state.players.map((p) => p.name));
  for (const chip of [...chips.children]) if (!names.has(chip.dataset.name)) chip.remove();
  for (const p of state.players) {
    let chip = [...chips.children].find((c) => c.dataset.name === p.name);
    if (!chip) {
      chip = document.createElement('div');
      chip.className = 'chip';
      chip.dataset.name = p.name;
      chip.textContent = p.name;
      chips.appendChild(chip);
      sound.sfx.pop();
    }
    chip.classList.toggle('off', !p.connected);
  }
  const n = state.players.length;
  const online = state.players.filter((p) => p.connected).length;
  chips.classList.toggle('dense', n > 14);
  document.getElementById('pcount').textContent = !n
    ? 'Ждём игроков…'
    : online === n ? `👥 ${n}` : `👥 ${online} из ${n}`;
  updateFab();
}

// ---------- вопрос ----------

function ruQuestions(n) {
  const n10 = n % 10;
  const n100 = n % 100;
  const word = n10 === 1 && n100 !== 11 ? 'вопрос'
    : n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14) ? 'вопроса'
    : 'вопросов';
  return `${n} ${word}`;
}

function qHeading() {
  if (!state.theme) return `Вопрос ${state.qi + 1} из ${state.totalQ}`;
  return `${esc(state.theme.name)} · ${state.theme.n} из ${state.theme.size}`;
}

function theme() {
  sound.sfx.question();
  const t = state.theme;
  screen('theme', `
    <div class="kicker">Блок ${t.index + 1} из ${t.count}</div>
    <h1>${esc(t.name)}</h1>
    ${t.note ? `<div class="note">${esc(t.note)}</div>` : ''}
    <div class="sub">${ruQuestions(t.size)} · общий счёт</div>
  `);
}

function intro() {
  sound.sfx.question();
  screen('intro', `
    <div class="timerbar" style="animation-duration:${state.q.remainingMs}ms"></div>
    <div class="qno">${qHeading()}</div>
    <div class="qtext">${esc(state.q.text)}</div>
    ${state.q.image ? `<img src="${esc(state.q.image)}" style="max-height:calc(var(--vh) * 30);margin-top:24px;border-radius:14px">` : ''}
  `);
}

function optionsHtml(reveal) {
  const counts = reveal ? reveal.counts : null;
  const max = counts ? Math.max(1, ...counts) : 0;
  return state.q.options.map((o, i) => {
    const right = reveal && i === reveal.correct;
    const cls = ['opt', `c-${COLORS[i]}`, reveal ? (right ? 'right' : 'dim') : ''].join(' ');
    const tail = reveal ? `<span class="cnt">${counts[i]}</span>${right ? '<span class="tick">✔</span>' : ''}` : '';
    const fill = reveal ? `<div class="fill" data-w="${(counts[i] / max) * 100}"></div>` : '';
    return `<div class="${cls}" style="animation-delay:${i * 70}ms">${fill}<span class="shape">${SHAPES[i]}</span><span class="txt">${esc(o)}</span>${tail}</div>`;
  }).join('');
}

function imageHtml() {
  return state.q.image ? `<img src="${esc(state.q.image)}" style="max-height:calc(var(--vh) * 28);border-radius:12px">` : '';
}

function answering() {
  const hold = !!state.q.hold;
  const deadline = Date.now() + state.q.remainingMs;
  const meta = state.theme ? `<div class="qmeta">${qHeading()}</div>` : '';
  screen('play', `
    <div class="timerbar" style="${hold ? 'animation:none' : `animation-duration:${state.q.remainingMs}ms`}"></div>
    <div class="qtext">${meta}${esc(state.q.text)}</div>
    <div class="mid">
      <div class="dial" id="dial"></div>
      ${imageHtml()}
      <div class="answered-box"><b id="cnt"></b>ответили</div>
    </div>
    <div class="opts">${optionsHtml(null)}</div>
  `);
  const dial = document.getElementById('dial');
  if (hold) {
    dial.textContent = Math.ceil(state.q.remainingMs / 1000);
    patchCount();
    return;
  }
  let lastSec = null;
  const update = () => {
    const sec = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    dial.textContent = sec;
    dial.classList.toggle('low', sec <= 5 && sec > 0);
    if (sec !== lastSec && lastSec !== null) {
      if (sec === 0) sound.sfx.timeUp();
      else if (sec <= 5) sound.sfx.tick(sec <= 3);
    }
    lastSec = sec;
  };
  update();
  ticker = setInterval(update, 200);
  patchCount();
}

function patchCount() {
  const cnt = document.getElementById('cnt');
  if (cnt) cnt.textContent = `${state.answered} / ${state.online}`;
}

function reveal() {
  const { correct, counts } = state.reveal;
  const total = counts.reduce((a, b) => a + b, 0);
  const el = screen('play', `
    <div class="qtext">${esc(state.q.text)}</div>
    <div class="mid">
      <div class="answered-box"><b>${counts[correct]} из ${total}</b>ответили верно</div>
    </div>
    <div class="opts">${optionsHtml(state.reveal)}</div>
  `);
  if (state.reveal.clip) playSong(state.reveal.clip);
  else sound.sfx.reveal();
  later(() => el.querySelectorAll('.fill').forEach((f) => (f.style.width = `${f.dataset.w}%`)), 100);
}

// ---------- таблица лидеров ----------

function board() {
  const list = state.board;
  const shown = list.filter((p) => p.rank <= VISIBLE_ROWS || p.prevRank <= VISIBLE_ROWS);
  const height = Math.min(VISIBLE_ROWS, list.length) * ROW_H;
  const y = (rank) => (Math.min(rank, VISIBLE_ROWS + 1) - 1) * ROW_H;

  const el = screen('board', `
    <h1>Таблица лидеров</h1>
    <div class="board-list" style="height:${height}px"></div>
  `);
  const box = el.querySelector('.board-list');

  const rows = shown.map((p) => {
    const row = document.createElement('div');
    row.className = 'row';
    row.style.transform = `translateY(${y(p.prevRank)}px)`;
    row.style.opacity = p.prevRank > VISIBLE_ROWS ? 0 : 1;
    row.innerHTML = `
      <span class="rank">${p.prevRank}</span>
      <span class="name">${esc(p.name)}</span>
      ${p.streak >= 2 ? `<span class="streak">🔥${p.streak}</span>` : ''}
      ${p.gained ? `<span class="gain">+${p.gained}</span>` : ''}
      <span class="pts">${p.prevScore.toLocaleString('ru-RU')}</span>`;
    box.appendChild(row);
    return { p, row };
  });

  // Сначала виден старый порядок, затем строки плавно «переезжают» на новые места.
  later(() => {
    sound.sfx.rise();
    for (const { p, row } of rows) {
      row.style.transform = `translateY(${y(p.rank)}px)`;
      row.style.opacity = p.rank > VISIBLE_ROWS ? 0 : 1;
      row.querySelector('.rank').textContent = p.rank;
      row.classList.toggle('first', p.rank === 1);
      countUp(row.querySelector('.pts'), p.prevScore, p.score, 1200);
    }
  }, 1200);
  later(() => rows.forEach(({ row }) => row.querySelector('.gain') && (row.querySelector('.gain').style.opacity = 0)), 3200);
}

// ---------- финал ----------

function final() {
  const list = state.board;
  const top = list.slice(0, 3);
  const order = [top[1], top[0], top[2]].filter(Boolean);
  const heights = { 1: 'calc(var(--vh) * 38)', 2: 'calc(var(--vh) * 28)', 3: 'calc(var(--vh) * 20)' };

  const el = screen('final', `
    <h1>🎅 Итоги 🏆</h1>
    <div class="podium">
      ${order.map((p) => `
        <div class="pcol p${p.rank}" data-rank="${p.rank}">
          <div class="who"><div class="n">${esc(p.name)}</div><div class="s">${p.score.toLocaleString('ru-RU')}</div></div>
          <div class="block" style="--h:${heights[p.rank]}">${p.rank}</div>
        </div>`).join('')}
    </div>
    <div class="rest">${list.slice(3).map((p) => `<span>${p.rank}. ${esc(p.name)} — ${p.score.toLocaleString('ru-RU')}</span>`).join('')}</div>
  `);

  // Места открываются от последнего к первому, как в Kahoot.
  const reveal = [...top].reverse();
  reveal.forEach((p, i) => {
    const isWinner = p.rank === 1;
    const delay = 800 + i * 1800 + (isWinner ? 1500 : 0);
    if (isWinner) later(() => sound.sfx.drumroll(1.5), delay - 1500);
    later(() => {
      el.querySelector(`.pcol[data-rank="${p.rank}"]`).classList.add('show');
      sound.sfx.thud();
    }, delay);
    if (isWinner) {
      later(() => { sound.sfx.fanfare(); confetti(5000); }, delay + 500);
      later(() => sound.music('final'), delay + 2800);
    }
  });
  later(() => el.querySelector('.rest').classList.add('show'), 800 + reveal.length * 1800 + 3500);
}

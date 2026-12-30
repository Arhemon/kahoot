const socket = io({
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 400,
  reconnectionDelayMax: 2000,
  timeout: 20000,
});
decorate();
const app = document.getElementById('app');

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* приватный режим */ } },
};

let state = null;
let joined = false;
let ticker = null;

function uid() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

let myId = store.get('kq_id');
if (!myId) {
  myId = uid();
  store.set('kq_id', myId);
}

let seating = false;
let lastOk = 0;

function join(name, onError) {
  if (!socket.connected) {
    socket.connect();
    if (onError) onError('Нет связи с игрой. Подожди пару секунд и нажми ещё раз.');
    return;
  }
  if (seating) return;
  seating = true;
  socket.timeout(2000).emit('join', { name, id: myId }, (err, res) => {
    seating = false;
    if (err || !res) {
      // Сокет после блокировки часто числится подключённым, но пакеты уже не ходят.
      socket.disconnect();
      socket.connect();
      if (onError) onError('Связь оборвалась, подключаюсь снова…');
      return;
    }
    if (res.ok) {
      joined = true;
      lastOk = Date.now();
      myId = res.id;
      store.set('kq_id', myId);
      store.set('kq_name', name);
      return;
    }
    if (onError) onError(res.error);
    else showJoin(res.error);
  });
}

function resume() {
  if (document.visibilityState === 'hidden') return;
  const name = store.get('kq_name');
  if (!name) {
    if (!joined) showJoin();
    return;
  }
  if (socket.connected) socket.disconnect();
  socket.connect();
}

socket.on('connect', () => {
  const name = store.get('kq_name');
  if (name) join(name);
  else if (!joined) showJoin();
});

document.addEventListener('visibilitychange', resume);
window.addEventListener('pageshow', resume);
window.addEventListener('online', resume);
window.addEventListener('focus', resume);

setInterval(() => {
  if (document.visibilityState === 'hidden') return;
  const name = store.get('kq_name');
  if (!name) return;
  if (socket.connected && Date.now() - lastOk < 4000) return;
  if (!socket.connected) socket.connect();
  else join(name);
}, 2000);

socket.on('connect_error', () => {
  if (!joined) showJoin('Нет связи с игрой. Проверь интернет и обнови страницу.');
});

socket.on('state', (s) => {
  const prev = state;
  state = s;
  if (!joined) return;
  if (!prev || prev.phase !== s.phase || prev.qi !== s.qi || s.answered !== prev.answered) render(prev);
  else if (s.phase === 'lobby') render(prev);
});

function screen(cls, html) {
  clearInterval(ticker);
  document.getElementById('confetti')?.remove();
  document.documentElement.classList.toggle('joining', cls.split(/\s+/).includes('join'));
  app.innerHTML = `<div class="screen ${cls}">${html}</div>`;
  return app.firstElementChild;
}

function showJoin(error = '') {
  const existing = document.getElementById('name');
  if (existing) {
    const err = existing.closest('.screen')?.querySelector('.err');
    if (err) err.textContent = error;
    return;
  }
  const el = screen('join', `
    <form class="join-form" action=".">
      <div class="logo">🎄 Квиз</div>
      <input id="name" type="text" name="player" maxlength="16" placeholder="Твоё имя" autocomplete="given-name" enterkeyhint="go" autocapitalize="words" autocorrect="off" spellcheck="false" inputmode="text" value="${esc(store.get('kq_name') || '')}">
      <button class="btn" id="go" type="submit">Играть</button>
      <div class="err">${esc(error)}</div>
    </form>
  `);
  const go = () => {
    const name = el.querySelector('#name').value.trim();
    if (!name) return;
    if (!socket.connected) {
      el.querySelector('.err').textContent = 'Нет связи с игрой. Подожди пару секунд и нажми ещё раз.';
      return;
    }
    join(name, (e) => (el.querySelector('.err').textContent = e));
  };
  el.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    go();
  };
}

showJoin();

function render() {
  document.body.classList.toggle('by-flag', state.theme && state.theme.backdrop === 'by-flag');
  const views = { lobby, theme, intro, answering, reveal, board, final };
  views[state.phase]();
}

function lobby() {
  screen('', `
    <div class="logo">🎅 Ты в игре!</div>
    <div class="pname">${esc(state.name)}</div>
    <p>Смотри на экран — скоро начнём</p>
  `);
}

function ruQuestions(n) {
  const n10 = n % 10;
  const n100 = n % 100;
  const word = n10 === 1 && n100 !== 11 ? 'вопрос'
    : n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14) ? 'вопроса'
    : 'вопросов';
  return `${n} ${word}`;
}

function theme() {
  const t = state.theme;
  screen('theme', `
    <p>Блок ${t.index + 1} из ${t.count}</p>
    <h2>${esc(t.name)}</h2>
    ${t.note ? `<p>${esc(t.note)}</p>` : ''}
    <p>${ruQuestions(t.size)}</p>
    <div class="rankcard"><div>${state.score.toLocaleString('ru-RU')} очков</div></div>
  `);
}

function intro() {
  const label = state.theme
    ? `${esc(state.theme.name)} · ${state.theme.n} из ${state.theme.size}`
    : `Вопрос ${state.qi + 1} из ${state.totalQ}`;
  screen('', `
    <h2>${label}</h2>
    <div class="spinner" style="margin-top:24px"></div>
    <p>Приготовься…</p>
  `);
}

function answering() {
  if (state.answered !== null) {
    const i = state.answered;
    screen(`c-${COLORS[i]}`, `
      <div class="spinner"></div>
      <h2>Ответ принят</h2>
      <p>Ждём остальных…</p>
    `);
    return;
  }
  const n = state.q.options.length;
  const el = screen('answering', `
    ${state.q.hold ? '' : `<div class="timerbar" style="animation-duration:${state.q.remainingMs}ms"></div>`}
    <div class="pad ${n === 2 ? 'two' : ''}">
      ${state.q.options.map((o, i) => `
        <button class="pbtn c-${COLORS[i]}" type="button" data-i="${i}">
          <span class="shape">${SHAPES[i]}</span><span class="t">${esc(o)}</span>
        </button>`).join('')}
    </div>
  `);
  el.querySelectorAll('.pbtn').forEach((b) => {
    const pick = (e) => {
      if (b.dataset.sent || state.answered !== null) return;
      b.dataset.sent = '1';
      if (e && e.cancelable && e.type !== 'click') e.preventDefault();
      const choice = Number(b.dataset.i);
      state.answered = choice;
      socket.emit('answer', choice);
      answering();
    };
    // На айфоне click часто не доходит: палец «съезжает» с кнопки. pointerup срабатывает сразу.
    b.addEventListener('pointerup', pick);
    b.addEventListener('click', pick);
  });
}

function rankCard() {
  const gap = state.gap
    ? `<p>${state.gap.diff.toLocaleString('ru-RU')} до ${esc(state.gap.name)}</p>`
    : '<p>Ты впереди всех! 👑</p>';
  return `
    <div class="rankcard">
      <div class="r">#${state.rank}</div>
      <div>${state.score.toLocaleString('ru-RU')} очков</div>
      ${gap}
    </div>`;
}

function reveal() {
  const r = state.result;
  const total = r.points + r.bonus;
  if (r.correct) {
    navigator.vibrate?.(120);
    screen('good', `
      <div class="big-ico">✔</div>
      <h2>Верно!</h2>
      <div class="pts-big">+${total}</div>
      ${r.bonus ? `<div class="badge">🔥 Серия ×${r.streak}: +${r.bonus}</div>` : r.streak > 1 ? `<div class="badge">🔥 Серия ×${r.streak}</div>` : ''}
      ${rankCard()}
    `);
  } else {
    navigator.vibrate?.([80, 60, 80]);
    const right = state.q.options[state.correct];
    screen(r.answered ? 'bad' : 'late', `
      <div class="big-ico">${r.answered ? '✘' : '⏰'}</div>
      <h2>${r.answered ? 'Неверно' : 'Время вышло'}</h2>
      <p>Правильно: <b>${esc(right)}</b></p>
      ${rankCard()}
    `);
  }
}

function board() {
  screen('', `
    <h2>Таблица лидеров</h2>
    <p>Смотри на экран</p>
    ${rankCard()}
  `);
}

function final() {
  const top = state.rank <= 3;
  const medal = ['🥇', '🥈', '🥉'][state.rank - 1] || '🎮';
  screen('', `
    <div class="medal">${medal}</div>
    <h2>Ты на ${state.rank}-м месте</h2>
    <p>${state.score.toLocaleString('ru-RU')} очков · верных ответов: ${state.correctCount} из ${state.totalQ}</p>
  `);
  if (top) setTimeout(() => confetti(4000), 300);
}

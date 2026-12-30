const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const QUESTIONS_FILE = process.env.QUESTIONS_FILE || path.join(__dirname, 'questions.json');
const NEXT_DEBOUNCE_MS = 300; // защита от двойного нажатия «Дальше»
const ANSWER_GRACE_MS = 400; // запас на сетевую задержку после окончания таймера
const MAX_NAME = 16;
const STREAK_STEP = 100;
const STREAK_MAX_STEPS = 5;

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  // Телефон мог погасить экран: не рвём сокет сразу, даём время проснуться.
  pingInterval: 10000,
  pingTimeout: 30000,
});

// ---------- состояние игры ----------

let game;

function normalizeQuestion(q, i) {
  const n = i + 1;
  if (!q || typeof q.text !== 'string' || !q.text.trim()) {
    throw new Error(`Вопрос ${n}: нужен текст`);
  }
  if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 4) {
    throw new Error(`Вопрос ${n}: нужно от 2 до 4 вариантов ответа`);
  }
  if (!Number.isInteger(q.correct) || q.correct < 0 || q.correct >= q.options.length) {
    throw new Error(`Вопрос ${n}: "correct" должен быть индексом варианта (с нуля)`);
  }
  return { time: 30, points: 1000, ...q };
}

// Плоский список `questions` или темы-блоки `themes`. В теме может быть любое
// число вопросов (у нас по 5). Очки между темами не обнуляются — это один общий счёт.
function loadQuestions() {
  const data = JSON.parse(fs.readFileSync(QUESTIONS_FILE, 'utf8'));
  const settings = { introSeconds: 4, streakBonus: true, ...data.settings };
  let questions;
  let themeCount = 0;

  if (Array.isArray(data.themes)) {
    if (data.themes.length === 0) throw new Error('Список тем пуст');
    questions = [];
    data.themes.forEach((theme, ti) => {
      const name = String((theme && theme.name) || '').trim();
      if (!name) throw new Error(`Тема ${ti + 1}: нужно название`);
      if (!theme || !Array.isArray(theme.questions) || theme.questions.length === 0) {
        throw new Error(`Тема «${name}»: нет вопросов`);
      }
      theme.questions.forEach((q, qi) => {
        questions.push({
          ...normalizeQuestion(q, questions.length),
          theme: name,
          themeNote: String((theme && theme.note) || '').trim(),
          themeBackdrop: theme && theme.backdrop === 'by-flag' ? 'by-flag' : '',
          themeIndex: ti,
          themeN: qi + 1,
          themeSize: theme.questions.length,
        });
      });
    });
    themeCount = data.themes.length;
  } else if (Array.isArray(data.questions)) {
    questions = data.questions.map((q, i) => normalizeQuestion(q, i));
  } else {
    throw new Error('Нужен список "questions" или "themes"');
  }

  return { title: data.title || 'Квиз', settings, questions, themeCount };
}

function newGame(prevPlayers) {
  const { title, settings, questions, themeCount } = loadQuestions();
  game = {
    title,
    settings,
    questions,
    themeCount,
    phase: 'lobby', // lobby | theme | intro | answering | reveal | board | final
    qi: -1,
    q: null,
    players: new Map(),
    timer: null,
    phaseAt: 0,
  };
  if (prevPlayers) {
    for (const p of prevPlayers.values()) game.players.set(p.id, resetPlayer(p));
    ranking();
  }
}

function makePlayer(id, name) {
  return resetPlayer({ id, name, socketId: null, connected: false });
}

function resetPlayer(p) {
  return {
    ...p,
    score: 0,
    prevScore: 0,
    streak: 0,
    totalTime: 0,
    correctCount: 0,
    rank: game.players.size + 1,
    prevRank: game.players.size + 1,
    last: null,
  };
}

// Места: больше очков → выше; при равенстве выигрывает тот, кто отвечал быстрее.
function ranking() {
  const list = [...game.players.values()].sort(
    (a, b) => b.score - a.score || a.totalTime - b.totalTime || a.name.localeCompare(b.name)
  );
  list.forEach((p, i) => (p.rank = i + 1));
  return list;
}

// ---------- ход игры ----------

function startGame() {
  if (game.phase !== 'lobby' || game.players.size === 0) return;
  ranking();
  startQuestion();
}

function startQuestion(opts = {}) {
  game.qi += 1;
  if (game.qi >= game.questions.length) return finishGame();
  const q = game.questions[game.qi];
  game.q = { ...q, answers: new Map(), introEndsAt: 0, startedAt: 0, hold: false };
  const prev = game.qi > 0 ? game.questions[game.qi - 1] : null;
  const newTheme = q.theme && (!prev || prev.themeIndex !== q.themeIndex);
  if (newTheme) {
    clearTimeout(game.timer);
    game.phase = 'theme';
    broadcast();
    return;
  }
  if (opts.hold) return showHeldQuestion();
  openIntro();
}

function openIntro() {
  if (!game.q) return;
  game.q.hold = false;
  game.phase = 'intro';
  game.q.introEndsAt = Date.now() + game.settings.introSeconds * 1000;
  clearTimeout(game.timer);
  game.timer = setTimeout(openAnswers, game.settings.introSeconds * 1000);
  broadcast();
}

// Экран вопроса без таймера и без очков: хост листает формулировки стрелкой.
function showHeldQuestion() {
  if (!game.q) return;
  clearTimeout(game.timer);
  game.q.hold = true;
  game.phase = 'answering';
  game.q.startedAt = Date.now();
  broadcast();
}

function openAnswers() {
  if (game.phase !== 'intro') return;
  clearTimeout(game.timer);
  game.q.hold = false;
  game.phase = 'answering';
  game.q.startedAt = Date.now();
  game.timer = setTimeout(closeQuestion, game.q.time * 1000 + ANSWER_GRACE_MS);
  broadcast();
}

function connectedPlayers() {
  return [...game.players.values()].filter((p) => p.connected);
}

function checkAllAnswered() {
  if (game.phase !== 'answering' || game.q.hold) return;
  const online = connectedPlayers();
  if (online.length > 0 && online.every((p) => game.q.answers.has(p.id))) closeQuestion();
}

// Формула Kahoot: очки = (1 - (время ответа / время вопроса) / 2) * максимум.
// Мгновенный ответ → 100%, ответ в последнюю секунду → 50%.
function speedPoints(timeMs, q) {
  const ratio = Math.min(timeMs / (q.time * 1000), 1);
  return Math.round((1 - ratio / 2) * q.points);
}

function closeQuestion() {
  if (game.phase !== 'answering') return;
  clearTimeout(game.timer);
  const q = game.q;

  for (const p of ranking()) {
    p.prevRank = p.rank;
    p.prevScore = p.score;
  }

  for (const p of game.players.values()) {
    const a = q.answers.get(p.id);
    const correct = !!a && a.choice === q.correct;
    let points = 0;
    let bonus = 0;
    if (correct) {
      p.streak += 1;
      points = speedPoints(a.time, q);
      if (game.settings.streakBonus) bonus = Math.min(p.streak - 1, STREAK_MAX_STEPS) * STREAK_STEP;
      p.score += points + bonus;
      p.totalTime += a.time;
      p.correctCount += 1;
    } else {
      p.streak = 0;
    }
    p.last = {
      answered: !!a,
      choice: a ? a.choice : null,
      correct,
      points,
      bonus,
      streak: p.streak,
    };
  }
  ranking();
  game.phase = 'reveal';
  broadcast();
}

function showBoard() {
  if (game.phase !== 'reveal') return;
  game.phase = 'board';
  broadcast();
}

function finishGame() {
  clearTimeout(game.timer);
  game.phase = 'final';
  game.q = null;
  ranking();
  broadcast();
}

function hostSkip() {
  if (Date.now() - game.phaseAt < NEXT_DEBOUNCE_MS) return;
  clearTimeout(game.timer);
  switch (game.phase) {
    case 'lobby':
      ranking();
      return startQuestion({ hold: true });
    case 'theme':
      return showHeldQuestion();
    case 'intro':
    case 'answering':
    case 'reveal':
    case 'board':
      return startQuestion({ hold: true });
    case 'final':
      return restart();
  }
}

function hostNext() {
  if (Date.now() - game.phaseAt < NEXT_DEBOUNCE_MS) return;
  switch (game.phase) {
    case 'lobby':
      return startGame();
    case 'theme':
      return openIntro();
    case 'intro':
      return openAnswers();
    case 'answering':
      return closeQuestion();
    case 'reveal':
      return showBoard();
    case 'board':
      return startQuestion();
    case 'final':
      return restart();
  }
}

function restart() {
  clearTimeout(game.timer);
  newGame(game.players);
  broadcast();
}

// ---------- что видит каждый клиент ----------

function remaining(until) {
  return Math.max(0, until - Date.now());
}

function themeView() {
  const q = game.q;
  if (!q || !q.theme) return null;
  return {
    name: q.theme,
    note: q.themeNote || '',
    backdrop: q.themeBackdrop || '',
    index: q.themeIndex,
    count: game.themeCount,
    n: q.themeN,
    size: q.themeSize,
  };
}

const CLIP_FILE = /^[a-z0-9][a-z0-9.-]{0,80}\.(mp3|m4a|ogg|wav)$/i;
const CLIP_YOUTUBE = /^[\w-]{11}$/;

// 15 секунд припева. Свой файл, если он лежит в public/clips, иначе ролик.
function clipView(q) {
  const clip = q && q.clip;
  if (!clip) return null;
  const start = Number.isFinite(clip.start) ? Math.max(0, Math.round(clip.start)) : 0;
  if (typeof clip.file === 'string' && CLIP_FILE.test(clip.file)
    && fs.existsSync(path.join(__dirname, 'public', 'clips', clip.file))) {
    return { file: clip.file, start, seconds: 15 };
  }
  const youtubeStart = Number.isFinite(clip.youtubeStart) ? Math.max(0, Math.round(clip.youtubeStart)) : start;
  if (typeof clip.youtube === 'string' && CLIP_YOUTUBE.test(clip.youtube)) {
    return { youtube: clip.youtube, start: youtubeStart, seconds: 15 };
  }
  return null;
}

function questionView() {
  const q = game.q;
  if (!q || game.phase === 'theme') return null;
  const view = { text: q.text, time: q.time, image: q.image || null };
  if (game.phase === 'intro') view.remainingMs = remaining(q.introEndsAt);
  else view.options = q.options;
  if (game.phase === 'answering') {
    view.hold = !!q.hold;
    view.remainingMs = q.hold ? q.time * 1000 : remaining(q.startedAt + q.time * 1000);
  }
  return view;
}

function boardView() {
  return ranking().map((p) => ({
    id: p.id,
    name: p.name,
    score: p.score,
    prevScore: p.prevScore,
    rank: p.rank,
    prevRank: p.prevRank,
    gained: p.last ? p.last.points + p.last.bonus : 0,
    streak: p.streak,
    correctCount: p.correctCount,
  }));
}

function baseView() {
  return {
    phase: game.phase,
    title: game.title,
    qi: game.qi,
    totalQ: game.questions.length,
    theme: themeView(),
    q: questionView(),
  };
}

function hostView() {
  const view = {
    ...baseView(),
    players: [...game.players.values()].map((p) => ({ name: p.name, connected: p.connected })),
    answered: game.q ? game.q.answers.size : 0,
    online: connectedPlayers().length,
  };
  if (game.phase === 'reveal' || game.phase === 'board') {
    const counts = game.q.options.map(() => 0);
    for (const a of game.q.answers.values()) counts[a.choice] += 1;
    view.reveal = { correct: game.q.correct, counts };
    // Ролик правильного ответа слышит только экран ведущего и только на разборе.
    if (game.phase === 'reveal') {
      const clip = clipView(game.q);
      if (clip) view.reveal.clip = clip;
    }
  }
  if (game.phase === 'board' || game.phase === 'final') view.board = boardView();
  return view;
}

function playerView(p) {
  const view = {
    ...baseView(),
    name: p.name,
    score: p.score,
    rank: p.rank,
    playerCount: game.players.size,
    streak: p.streak,
    answered: game.q && game.q.answers.has(p.id) ? game.q.answers.get(p.id).choice : null,
  };
  if (game.phase === 'reveal' || game.phase === 'board') {
    view.result = p.last;
    view.correct = game.q.correct;
    const ahead = ranking().find((o) => o.rank === p.rank - 1);
    view.gap = ahead ? { name: ahead.name, diff: ahead.score - p.score } : null;
  }
  if (game.phase === 'final') view.correctCount = p.correctCount;
  return view;
}

function broadcast() {
  const key = `${game.phase}:${game.qi}`;
  if (key !== game.phaseKey) {
    game.phaseKey = key;
    game.phaseAt = Date.now();
  }
  for (const socket of io.sockets.sockets.values()) sendState(socket);
}

function sendState(socket) {
  if (socket.data.role === 'host') {
    socket.emit('state', hostView());
  } else if (socket.data.playerId) {
    const p = game.players.get(socket.data.playerId);
    if (p) socket.emit('state', playerView(p));
  }
}

function emitCount() {
  io.to('host').emit('count', { answered: game.q ? game.q.answers.size : 0, online: connectedPlayers().length });
}

// ---------- сокеты ----------

io.on('connection', (socket) => {
  socket.on('host:hello', (ack) => {
    socket.data.role = 'host';
    socket.join('host');
    sendState(socket);
    if (typeof ack === 'function') ack();
  });

  socket.on('join', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const name = String((payload && payload.name) || '').trim().slice(0, MAX_NAME);
    const id = String((payload && payload.id) || '').slice(0, 40);
    if (!name) return reply({ ok: false, error: 'Введи имя' });

    let player = id && game.players.get(id);
    if (!player) {
      const clash = [...game.players.values()].find((p) => p.name.toLowerCase() === name.toLowerCase());
      if (clash && clash.connected) return reply({ ok: false, error: 'Это имя уже занято' });
      // имя игрока, который отвалился, можно забрать обратно (например, после смены браузера)
      player = clash || makePlayer(id || Math.random().toString(36).slice(2), name);
      game.players.set(player.id, player);
    }
    const prevId = player.socketId;
    const already = prevId === socket.id && player.connected && player.name === name;
    player.name = name;
    player.socketId = socket.id;
    player.connected = true;
    socket.data.playerId = player.id;
    if (prevId && prevId !== socket.id) {
      const old = io.sockets.sockets.get(prevId);
      if (old) {
        old.data.playerId = null;
        old.disconnect(true);
      }
    }
    reply({ ok: true, id: player.id });
    if (!already) broadcast();
  });

  socket.on('answer', (choice) => {
    const p = game.players.get(socket.data.playerId);
    if (!p || game.phase !== 'answering') return;
    if (!Number.isInteger(choice) || choice < 0 || choice >= game.q.options.length) return;
    if (game.q.answers.has(p.id)) return;
    const time = Math.min(Date.now() - game.q.startedAt, game.q.time * 1000);
    game.q.answers.set(p.id, { choice, time });
    socket.emit('state', playerView(p));
    emitCount();
    checkAllAnswered();
  });

  socket.on('host:next', () => socket.data.role === 'host' && hostNext());
  socket.on('host:skip', () => socket.data.role === 'host' && hostSkip());

  socket.on('disconnect', () => {
    const p = game.players.get(socket.data.playerId);
    if (p && p.socketId === socket.id) {
      // Имя остаётся на экране. Блокировка телефона — это не выход из игры.
      p.connected = false;
      broadcast();
      emitCount();
      checkAllAnswered();
    }
  });
});

// ---------- HTTP ----------

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address)) {
        return i.address;
      }
    }
  }
  return 'localhost';
}

function publicUrl() {
  const explicit = (process.env.PUBLIC_URL || '').trim();
  if (explicit) return explicit.replace(/\/$/, '');
  // Railway подставляет домен сервиса, когда у него включена публичная ссылка.
  const domain = (process.env.RAILWAY_PUBLIC_DOMAIN || '').trim();
  if (domain) return `https://${domain}`;
  const host = lanAddress();
  return `http://${host}:${PORT}`;
}

const joinUrl = publicUrl();

app.get('/api/info', async (req, res) => {
  res.json({ url: joinUrl, qr: await QRCode.toDataURL(joinUrl, { margin: 1, width: 400 }) });
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'play.html')));
app.get('/host', (req, res) => res.sendFile(path.join(__dirname, 'public', 'host.html')));
app.use(express.static(path.join(__dirname, 'public'), { index: false }));

newGame();

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`\n  ${game.title}`);
    console.log(`  Экран для ТВ:   ${joinUrl}/host`);
    console.log(`  Для телефонов:  ${joinUrl}\n`);
  });
}

module.exports = { server, io, newGame, speedPoints, loadQuestions };

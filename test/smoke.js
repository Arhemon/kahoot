// Сквозной тест: хост + 3 «телефона» проходят мини-игру через реальные сокеты.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const file = path.join(os.tmpdir(), `kq-test-${process.pid}.json`);
fs.writeFileSync(file, JSON.stringify({
  title: 'T',
  settings: { introSeconds: 0.1, streakBonus: true },
  themes: [
    { name: 'Первая', questions: [
      { text: 'q1', options: ['a', 'b', 'c', 'd'], correct: 1, time: 4 },
    ] },
    { name: 'Вторая', questions: [
      { text: 'q2', options: ['a', 'b'], correct: 0, time: 4 },
    ] },
  ],
}));
process.env.QUESTIONS_FILE = file;

const { server, speedPoints } = require('../server.js');
const { io } = require('socket.io-client');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const next = async (host) => { await sleep(350); host.emit('host:next'); };
const until = async (fn, label) => {
  for (let i = 0; i < 100; i++) { if (fn()) return; await sleep(50); }
  throw new Error('timeout: ' + label);
};

function client(role, name) {
  const s = io(`http://localhost:${server.address().port}`);
  s.last = null;
  s.on('state', (st) => (s.last = st));
  s.on('connect', () => (role === 'host' ? s.emit('host:hello') : s.emit('join', { name, id: name }, (r) => assert(r.ok))));
  return s;
}

(async () => {
  assert.strictEqual(speedPoints(0, { time: 20, points: 1000 }), 1000);
  assert.strictEqual(speedPoints(20000, { time: 20, points: 1000 }), 500);
  assert.strictEqual(speedPoints(10000, { time: 20, points: 1000 }), 750);

  await new Promise((r) => server.listen(0, r));
  const host = client('host');
  const [a, b, c] = ['anna', 'boris', 'vika'].map((n) => client('p', n));
  await until(() => host.last && host.last.players.length === 3, 'lobby');

  await next(host);
  await until(() => host.last.phase === 'theme' && host.last.theme.name === 'Первая', 'theme 1');
  assert.strictEqual(host.last.q, null, 'текст вопроса на заставке темы скрыт');
  assert.strictEqual(a.last.score, 0);

  await next(host);
  await until(() => a.last.phase === 'answering', 'q1 open');
  assert.strictEqual(a.last.answered, null);

  a.emit('answer', 1);               // быстро и верно
  await sleep(1000);
  b.emit('answer', 1);               // позже, тоже верно
  c.emit('answer', 3);               // неверно
  await until(() => host.last.phase === 'reveal', 'q1 reveal (все ответили → закрылся досрочно)');
  assert.deepStrictEqual(host.last.reveal.counts, [0, 2, 0, 1]);

  assert.strictEqual(a.last.result.correct, true);
  assert(a.last.result.points > b.last.result.points, 'быстрее → больше очков');
  assert(a.last.result.points > 950 && b.last.result.points < 900);
  assert.strictEqual(c.last.result.points, 0);
  assert.strictEqual(a.last.rank, 1);
  assert.strictEqual(c.last.rank, 3);

  await next(host);            // → таблица лидеров
  await until(() => host.last.phase === 'board', 'board');
  assert.strictEqual(host.last.board[0].name, 'anna');

  const scoreAfterFirst = a.last.score;
  await next(host);            // → тема 2, очки не обнуляются
  await until(() => host.last.phase === 'theme' && host.last.theme.name === 'Вторая', 'theme 2');
  assert.strictEqual(a.last.score, scoreAfterFirst, 'общий счёт переходит в следующий блок');

  await next(host);            // → вопрос 2
  await until(() => a.last.phase === 'answering', 'q2 open');
  a.emit('answer', 0); b.emit('answer', 1);   // c не отвечает
  await next(host);            // хост закрывает вопрос досрочно
  await until(() => host.last.phase === 'reveal', 'q2 reveal');
  assert.strictEqual(a.last.result.streak, 2);
  assert.strictEqual(a.last.result.bonus, 100, 'серия из 2 → +100');
  assert.strictEqual(b.last.result.streak, 0);
  assert.strictEqual(c.last.result.answered, false);

  await next(host); await until(() => host.last.phase === 'board', 'board 2');
  await next(host); await until(() => host.last.phase === 'final', 'final');
  assert.deepStrictEqual(host.last.board.map((p) => p.name), ['anna', 'boris', 'vika']);
  assert.strictEqual(a.last.rank, 1);

  // переподключение: тот же id возвращает игрока со счётом
  const a2 = client('p', 'anna');
  await until(() => a2.last && a2.last.phase === 'final', 'rejoin');
  assert.strictEqual(a2.last.score, a.last.score);

  await next(host);            // «играть снова» — очки обнуляются, игроки остаются
  await until(() => host.last.phase === 'lobby' && host.last.players.length === 3, 'restart');

  console.log('OK — все проверки пройдены');
  process.exit(0);
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });

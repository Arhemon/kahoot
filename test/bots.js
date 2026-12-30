// Боты для ручной проверки: node test/bots.js [порт] [количество]
const { io } = require('socket.io-client');
const port = process.argv[2] || 3000;
const n = Number(process.argv[3] || 5);
const names = ['Витя', 'Аня', 'Борис', 'Лена', 'Макс', 'Оля', 'Денис', 'Катя'].slice(0, n);
for (const name of names) {
  const s = io(`http://localhost:${port}`);
  s.on('connect', () => s.emit('join', { name, id: 'bot-' + name }, () => {}));
  let answeredQ = -1;
  s.on('state', (st) => {
    if (st.phase === 'answering' && answeredQ !== st.qi && st.answered === null) {
      answeredQ = st.qi;
      setTimeout(() => s.emit('answer', Math.floor(Math.random() * st.q.options.length)), 500 + Math.random() * 4000);
    }
  });
}

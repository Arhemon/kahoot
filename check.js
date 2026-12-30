// Проверка questions.json перед игрой: npm run check
const { loadQuestions } = require('./server');

try {
  const { title, questions, themeCount } = loadQuestions();
  const themes = themeCount ? `, тем: ${themeCount}` : '';
  console.log(`\n  «${title}» — вопросов: ${questions.length}${themes}\n`);
  let warnings = 0;
  let lastTheme = null;
  questions.forEach((q, i) => {
    if (q.theme && q.theme !== lastTheme) {
      lastTheme = q.theme;
      console.log(`  ── ${q.theme} (${q.themeSize})`);
    }
    const warn = (msg) => { warnings++; console.log(`  ⚠ Вопрос ${i + 1}: ${msg}`); };
    if (q.text.length > 110) warn('очень длинный текст, на ТВ может не поместиться');
    if (q.options.some((o) => o.length > 40)) warn('длинный вариант ответа — на телефоне будет мелко');
    if (new Set(q.options).size !== q.options.length) warn('есть одинаковые варианты ответа');
    if (/впиши|\(впиши\)/i.test(q.text + q.options.join(' '))) warn('остался текст шаблона — впиши свой вопрос/ответы');
    if (q.time < 5) warn('меньше 5 секунд на ответ');
    console.log(`  ${String(i + 1).padStart(2)}. ${q.text}  → «${q.options[q.correct]}» (${q.time} c)`);
  });
  console.log(warnings ? `\n  Предупреждений: ${warnings}\n` : '\n  Всё в порядке ✔\n');
  process.exit(0);
} catch (e) {
  console.error(`\n  ✘ Ошибка в questions.json: ${e.message}\n`);
  process.exit(1);
}

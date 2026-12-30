const COLORS = ['red', 'blue', 'yellow', 'green'];
const SHAPES = ['▲', '◆', '●', '■'];

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Плавный счётчик очков: from → to за ms миллисекунд.
function countUp(el, from, to, ms) {
  const start = performance.now();
  const ease = (t) => 1 - Math.pow(1 - t, 3);
  function tick(now) {
    const t = Math.min((now - start) / ms, 1);
    el.textContent = Math.round(from + (to - from) * ease(t)).toLocaleString('ru-RU');
    if (t < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function confetti(duration = 4000) {
  let canvas = document.getElementById('confetti');
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.id = 'confetti';
    document.body.appendChild(canvas);
  }
  const ctx = canvas.getContext('2d');
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const palette = ['#e21b3c', '#1368ce', '#ffa602', '#26cf0c', '#ffd23f', '#ffffff'];
  const pieces = Array.from({ length: 220 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 200,
    y: innerHeight * 0.6,
    vx: (Math.random() - 0.5) * 22,
    vy: -Math.random() * 22 - 6,
    w: 8 + Math.random() * 8,
    h: 5 + Math.random() * 7,
    rot: Math.random() * 6,
    vr: (Math.random() - 0.5) * 0.4,
    color: palette[(Math.random() * palette.length) | 0],
  }));
  const end = performance.now() + duration;
  (function frame(now) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of pieces) {
      p.vy += 0.45;
      p.vx *= 0.995;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vr;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.globalAlpha = Math.max(0, Math.min(1, (end - now) / 800));
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (now < end) requestAnimationFrame(frame);
    else canvas.remove();
  })(performance.now());
}

// Рождественское оформление: падающий снег и мигающая гирлянда сверху.
function decorate() {
  const small = innerWidth < 700;

  const garland = document.createElement('div');
  garland.className = 'garland';
  const lights = ['#ff3b4e', '#ffd23f', '#35d46a', '#3aa0ff', '#ff8a3b'];
  const count = Math.ceil(innerWidth / (small ? 30 : 56));
  for (let i = 0; i < count; i++) {
    const b = document.createElement('span');
    b.className = 'bulb';
    b.style.setProperty('--c', lights[i % lights.length]);
    b.style.setProperty('--d', `${(i * 0.37) % 1.6}s`);
    garland.appendChild(b);
  }
  document.body.appendChild(garland);

  if (document.body.classList.contains('phone')) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.createElement('canvas');
  canvas.id = 'snow';
  document.body.prepend(canvas);
  const ctx = canvas.getContext('2d');
  const resize = () => { canvas.width = innerWidth; canvas.height = innerHeight; };
  resize();
  addEventListener('resize', resize);

  const flakes = Array.from({ length: small ? 45 : 130 }, () => ({
    x: Math.random() * innerWidth,
    y: Math.random() * innerHeight,
    r: 1 + Math.random() * 3.2,
    vy: 0.4 + Math.random() * 1.1,
    sway: Math.random() * Math.PI * 2,
  }));
  (function frame() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(255,255,255,.8)';
    for (const f of flakes) {
      f.y += f.vy * (f.r / 2.2 + 0.4);
      f.sway += 0.015;
      f.x += Math.sin(f.sway) * 0.5;
      if (f.y > canvas.height + 5) { f.y = -5; f.x = Math.random() * canvas.width; }
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, 6.283);
      ctx.fill();
    }
    requestAnimationFrame(frame);
  })();
}

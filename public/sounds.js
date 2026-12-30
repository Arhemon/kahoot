// Все звуки синтезируются в браузере (WebAudio) — файлов не нужно.
// Браузер разрешает звук только после первого клика/нажатия клавиши, поэтому есть unlock().
const sound = (() => {
  let ctx = null;
  let master = null;
  let unlocked = false;
  let muted = false;
  let wanted = null; // какой трек должен играть, когда звук разблокируется
  let current = null; // { name, bus }
  let loopTimer = null;
  let nextStart = 0;

  try { muted = localStorage.getItem('kq_muted') === '1'; } catch { /* ignore */ }

  const hz = (midi) => 440 * Math.pow(2, (midi - 69) / 12);
  const ready = () => ctx && unlocked && !muted;

  function tone({ midi, freq, t = 0, dur = 0.3, type = 'sine', vol = 0.2, bus = master, bell = false }) {
    const f = freq || hz(midi);
    const start = ctx.currentTime + t;
    const g = ctx.createGain();
    g.connect(bus);
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(vol, start + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = f;
    o.connect(g);
    o.start(start);
    o.stop(start + dur + 0.05);
    if (bell) {
      // обертон делает звук «колокольчиковым»
      const o2 = ctx.createOscillator();
      const g2 = ctx.createGain();
      o2.frequency.value = f * 2.01;
      g2.gain.value = 0.35;
      o2.connect(g2);
      g2.connect(g);
      o2.start(start);
      o2.stop(start + dur + 0.05);
    }
  }

  function noise({ t = 0, dur = 0.3, vol = 0.1, from = 400, to = 4000 }) {
    const start = ctx.currentTime + t;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(from, start);
    filter.frequency.exponentialRampToValueAtTime(to, start + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(vol, start + dur * 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(master);
    src.start(start);
  }

  // ---------- эффекты ----------

  const sfx = {
    pop() {
      if (!ready()) return;
      tone({ midi: 84, dur: 0.14, vol: 0.16, bell: true });
      tone({ midi: 91, t: 0.07, dur: 0.18, vol: 0.12, bell: true });
    },
    question() {
      if (!ready()) return;
      noise({ dur: 0.45, vol: 0.12, from: 300, to: 3500 });
      [72, 76, 79].forEach((m, i) => tone({ midi: m, t: 0.1 + i * 0.09, dur: 0.35, vol: 0.14, bell: true }));
    },
    tick(urgent) {
      if (!ready()) return;
      tone({ freq: urgent ? 1500 : 1000, dur: 0.07, type: 'square', vol: urgent ? 0.07 : 0.045 });
    },
    timeUp() {
      if (!ready()) return;
      tone({ midi: 55, dur: 0.5, type: 'sawtooth', vol: 0.12 });
      tone({ midi: 48, t: 0.12, dur: 0.6, type: 'sawtooth', vol: 0.12 });
    },
    reveal() {
      if (!ready()) return;
      tone({ midi: 48, dur: 0.25, vol: 0.3 });
      [72, 76, 79, 84].forEach((m, i) => tone({ midi: m, t: 0.08 + i * 0.07, dur: 0.5, vol: 0.12, bell: true }));
    },
    rise() {
      if (!ready()) return;
      [60, 62, 64, 65, 67, 69, 71, 72, 76].forEach((m, i) => tone({ midi: m, t: i * 0.07, dur: 0.18, type: 'triangle', vol: 0.1 }));
    },
    thud() {
      if (!ready()) return;
      const start = ctx.currentTime;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.setValueAtTime(140, start);
      o.frequency.exponentialRampToValueAtTime(40, start + 0.3);
      g.gain.setValueAtTime(0.5, start);
      g.gain.exponentialRampToValueAtTime(0.0001, start + 0.35);
      o.connect(g);
      g.connect(master);
      o.start(start);
      o.stop(start + 0.4);
    },
    drumroll(seconds) {
      if (!ready()) return;
      const hits = Math.floor(seconds / 0.055);
      for (let i = 0; i < hits; i++) {
        noise({ t: i * 0.055, dur: 0.05, vol: 0.04 + 0.14 * (i / hits), from: 200, to: 900 });
      }
    },
    fanfare() {
      if (!ready()) return;
      const chords = [[60, 64, 67, 0], [65, 69, 72, 0.22], [67, 71, 74, 0.44], [72, 76, 79, 0.7], [84, 88, 91, 0.7]];
      chords.forEach(([a, b, c, t], i) => {
        const long = i >= 3;
        [a, b, c].forEach((m) => tone({ midi: m, t, dur: long ? 1.6 : 0.3, type: 'triangle', vol: 0.12, bell: true }));
      });
    },
  };

  // ---------- музыка ----------

  const song = (notes, bpm, opts) => ({ notes, bpm, ...opts });

  const jingle = [
    [64, 1], [64, 1], [64, 2], [64, 1], [64, 1], [64, 2],
    [64, 1], [67, 1], [60, 1.5], [62, 0.5], [64, 4],
    [65, 1], [65, 1], [65, 1.5], [65, 0.5], [65, 1], [64, 1], [64, 1], [64, 0.5], [64, 0.5],
    [64, 1], [62, 1], [62, 1], [64, 1], [62, 2], [67, 2], [null, 2],
  ];

  const wishYou = [
    [62, 1], [67, 1], [67, 0.5], [69, 0.5], [67, 0.5], [66, 0.5],
    [64, 1], [64, 1], [64, 1],
    [69, 1], [69, 0.5], [71, 0.5], [69, 0.5], [67, 0.5],
    [66, 1], [62, 1], [62, 1],
    [71, 1], [71, 0.5], [72, 0.5], [71, 0.5], [69, 0.5],
    [67, 1], [64, 1], [62, 0.5], [62, 0.5],
    [64, 1], [69, 1], [66, 1],
    [67, 3], [null, 1],
  ];

  // фоновая «шкатулка» на время вопроса: аккорды C – Am – F – G
  const arpeggio = [60, 57, 53, 55].flatMap((root) => [0, 7, 12, 7, 0, 7, 12, 7].map((p) => [root + p, 0.5]));

  const tracks = {
    lobby: song(jingle, 150, { vol: 0.16, type: 'triangle', bell: true }),
    question: song(arpeggio, 124, { vol: 0.06, type: 'triangle', bell: false }),
    final: song(wishYou, 150, { vol: 0.16, type: 'triangle', bell: true }),
  };

  function scheduleLoop(track) {
    const beat = 60 / track.bpm;
    let t = Math.max(nextStart, ctx.currentTime + 0.05);
    for (const [midi, beats] of track.notes) {
      if (midi !== null) {
        tone({
          midi, t: t - ctx.currentTime, dur: beats * beat * 0.95, type: track.type,
          vol: track.vol, bus: current.bus, bell: track.bell,
        });
      }
      t += beats * beat;
    }
    nextStart = t;
    // следующий круг планируем с запасом — фоновые вкладки таймеры замедляют
    loopTimer = setTimeout(() => current && scheduleLoop(track), Math.max(200, (t - ctx.currentTime - 1.2) * 1000));
  }

  function stopTrack() {
    clearTimeout(loopTimer);
    if (current) {
      const { bus } = current;
      bus.gain.cancelScheduledValues(ctx.currentTime);
      bus.gain.setTargetAtTime(0, ctx.currentTime, 0.1);
      setTimeout(() => bus.disconnect(), 800);
      current = null;
    }
  }

  function startTrack(name) {
    if (current && current.name === name) return;
    stopTrack();
    if (!name || !tracks[name]) return;
    current = { name, bus: ctx.createGain() };
    current.bus.connect(master);
    nextStart = 0;
    scheduleLoop(tracks[name]);
  }

  return {
    sfx,
    get unlocked() { return unlocked; },
    get muted() { return muted; },
    unlock() {
      if (unlocked) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.9;
      master.connect(ctx.destination);
      unlocked = true;
      if (ctx.state === 'suspended') ctx.resume();
      if (wanted) startTrack(wanted);
    },
    music(name) {
      wanted = name;
      if (!unlocked) return;
      if (muted) return;
      startTrack(name);
    },
    toggleMute() {
      muted = !muted;
      try { localStorage.setItem('kq_muted', muted ? '1' : '0'); } catch { /* ignore */ }
      if (!unlocked) return muted;
      master.gain.setTargetAtTime(muted ? 0 : 0.9, ctx.currentTime, 0.05);
      if (muted) stopTrack();
      else if (wanted) startTrack(wanted);
      return muted;
    },
  };
})();

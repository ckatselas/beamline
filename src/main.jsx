import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

/* ------------------------------------------------------------------ */
/*  BEAMLINE — a lane-hopping beam shooter in the spirit of the 1984   */
/*  classic. Original art and code. Plays fully offline.               */
/* ------------------------------------------------------------------ */

const LANES = 5;
const KILLS_PER_SECTOR = 15;
const rand = (a, b) => a + Math.random() * (b - a);
const randi = (a, b) => Math.floor(rand(a, b + 1));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* 3x5 pixel font */
const FONT = {
  A:'010101111101101',B:'110101110101110',C:'011100100100011',D:'110101101101110',E:'111100110100111',
  F:'111100110100100',G:'011100101101011',H:'101101111101101',I:'111010010010111',J:'001001001101010',
  K:'101101110101101',L:'100100100100111',M:'1000111011101011000110001',N:'1000111001101011001110001',O:'010101101101010',
  P:'110101110100100',Q:'010101101110011',R:'110101110101101',S:'011100010001110',T:'111010010010010',
  U:'101101101101111',V:'101101101101010',W:'1000110001101011101110001',X:'101101010101101',Y:'101101010010010',
  Z:'111001010100111','0':'111101101101111','1':'010110010010111','2':'110001010100111','3':'110001010001110',
  '4':'101101111001001','5':'111100110001110','6':'011100111101111','7':'111001010010010','8':'111101111101111',
  '9':'111101111001110','!':'010010010000010','.':'000000000000010',':':'000010000010000','-':'000000111000000',
  "'":'010010000000000',' ':'000000000000000',
};
function pixelText(ctx, str, x, y, sc, color, align = 'left', shadow = '#000000') {
  str = String(str).toUpperCase();
  const gw = (ch) => (FONT[ch] && FONT[ch].length === 25 ? 5 : 3);
  let w = -sc;
  for (const ch of str) w += (gw(ch) + 1) * sc;
  let x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  x0 = Math.round(x0); y = Math.round(y);
  const pass = (col, off) => {
    ctx.fillStyle = col;
    let cx = x0;
    for (let k = 0; k < str.length; k++) {
      const gph = FONT[str[k]] || FONT[' '];
      const cw = gw(str[k]);
      for (let i = 0; i < gph.length; i++) if (gph.charCodeAt(i) === 49)
        ctx.fillRect(cx + (i % cw) * sc + off, y + Math.floor(i / cw) * sc + off, sc, sc);
      cx += (cw + 1) * sc;
    }
  };
  if (shadow) pass(shadow, Math.max(1, sc >> 1));
  pass(color, 0);
}
/* ordered-dither posterize to a 64-colour palette */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v / 16 - 0.47) * 0.55);
function posterize(ctx, w, h) {
  const im = ctx.getImageData(0, 0, w, h);
  const d = im.data;
  const step = 85;
  for (let y = 0; y < h; y++) {
    const by = (y & 3) << 2;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) << 2;
      const t = BAYER[by | (x & 3)] * step;
      for (let c = 0; c < 3; c++) {
        let v = Math.round((d[i + c] + t) / step) * step;
        d[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
  }
  ctx.putImageData(im, 0, 0);
}

/* ---------------------------- audio -------------------------------- */
/*  A tiny SID-style synth: pulse (variable width), triangle, saw and
    pitched noise voices, ADSR envelopes, pitch tables stepped at the
    50 Hz PAL frame rate, then a small-TV-speaker filter chain.          */
let actx = null, out = null, noiseBuf = null;
const pulses = {};
let muted = false;
try { muted = localStorage.getItem('beamline-muted') === '1'; } catch (e) {}
const FRAME = 0.02;
const mtof = (n) => 440 * Math.pow(2, (n - 69) / 12);

function buildChain() {
  out = actx.createGain();
  out.gain.value = muted ? 0 : 0.5;
  // gritty 5-bit-ish output stage with soft clipping
  const crush = actx.createWaveShaper();
  const n = 4096, c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const y = Math.tanh(x * 1.8) / Math.tanh(1.8);
    c[i] = Math.round(y * 24) / 24;
  }
  crush.curve = c;
  // small TV speaker: no lows, rolled-off highs, a boxy mid bump
  const hp = actx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 150; hp.Q.value = 0.8;
  const hp2 = actx.createBiquadFilter(); hp2.type = 'highpass'; hp2.frequency.value = 90;
  const lp = actx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4800; lp.Q.value = 1.1;
  const box = actx.createBiquadFilter(); box.type = 'peaking'; box.frequency.value = 1600; box.Q.value = 1.4; box.gain.value = 5;
  const box2 = actx.createBiquadFilter(); box2.type = 'peaking'; box2.frequency.value = 420; box2.Q.value = 2; box2.gain.value = 3;
  out.connect(crush).connect(box).connect(box2).connect(lp).connect(hp).connect(hp2).connect(actx.destination);

  // band-limited pulse waves at a few SID-ish duty cycles
  for (const d of [0.125, 0.25, 0.375, 0.5]) {
    const H = 48, re = new Float32Array(H), im = new Float32Array(H);
    for (let k = 1; k < H; k++) {
      re[k] = Math.sin(2 * Math.PI * k * d) / (k * Math.PI);
      im[k] = (1 - Math.cos(2 * Math.PI * k * d)) / (k * Math.PI);
    }
    pulses[d] = actx.createPeriodicWave(re, im);
  }
  // LFSR-style noise: 8-bit values held for 4 samples, pitched by playbackRate
  const len = actx.sampleRate;
  noiseBuf = actx.createBuffer(1, len, actx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  let lfsr = 0x7ffff8, v = 0;
  for (let i = 0; i < len; i++) {
    if ((i & 3) === 0) {
      const bit = ((lfsr >> 22) ^ (lfsr >> 17)) & 1;
      lfsr = ((lfsr << 1) | bit) & 0x7fffff;
      v = ((lfsr >> 4) & 0xff) / 127.5 - 1;
    }
    d[i] = v;
  }
}

// iOS: a tiny silent looping <audio> clip moves the page into the "playback"
// audio session so sound plays even with the ring/silent switch on (pre-iOS 17).
let silentEl = null;
function silentWavURL() {
  const n = 800, buf = new ArrayBuffer(44 + n), v = new DataView(buf);
  const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  w(36, 'data'); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}
function initAudio() {
  try {
    // iOS 17+: ask for media playback so the silent switch doesn't mute us
    if (navigator.audioSession && navigator.audioSession.type !== 'playback') navigator.audioSession.type = 'playback';
  } catch (e) {}
  try {
    if (!actx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      actx = new AC();
      buildChain();
    }
    if (actx.state !== 'running') actx.resume().catch(() => {});
    // play a one-sample silent buffer inside the tap: unlocks output on older iOS
    if (!actx.__unlocked) {
      const b = actx.createBuffer(1, 1, 22050);
      const src = actx.createBufferSource();
      src.buffer = b; src.connect(actx.destination); src.start(0);
      actx.__unlocked = true;
    }
  } catch (e) {}
  try {
    if (!navigator.audioSession && !silentEl && /iPhone|iPad|iPod/.test(navigator.userAgent)) {
      silentEl = document.createElement('audio');
      silentEl.setAttribute('playsinline', '');
      silentEl.setAttribute('x-webkit-airplay', 'deny');
      silentEl.loop = true;
      silentEl.src = silentWavURL();
      const pr = silentEl.play();
      if (pr && pr.catch) pr.catch(() => { silentEl = null; });
    }
  } catch (e) {}
}
// any tap or key unlocks/resumes audio (touchend and click count as user gestures on iOS)
['touchend', 'click', 'keydown'].forEach((ev) => document.addEventListener(ev, () => initAudio(), { passive: true, capture: true }));
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && actx && actx.state !== 'running') { try { actx.resume().catch(() => {}); } catch (e) {} }
});
function setMuted(m) {
  muted = m;
  if (out) out.gain.setTargetAtTime(m ? 0 : 0.5, actx.currentTime, 0.02);
}

// one SID voice. steps: array of per-frame frequencies (Hz) or, for noise, playback rates.
function voice({ wave = 'pulse', pw = 0.5, steps, frame = FRAME, a = 0.002, d = 0.2, s = 0, r = 0.06, vol = 0.25, at = 0, len }) {
  if (!actx || muted) return null;
  const t0 = actx.currentTime + 0.005 + at;
  let src, param;
  if (wave === 'noise') {
    src = actx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
    src.loopStart = Math.random() * 0.5;
    param = src.playbackRate;
  } else {
    src = actx.createOscillator();
    if (wave === 'pulse') src.setPeriodicWave(pulses[pw] || pulses[0.5]); else src.type = wave;
    param = src.frequency;
  }
  steps.forEach((v, i) => param.setValueAtTime(Math.max(0.001, v), t0 + i * frame));
  const dur = len != null ? len : steps.length * frame;
  const g = actx.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + a);
  g.gain.setTargetAtTime(vol * s, t0 + a, Math.max(0.005, d / 3));
  g.gain.setTargetAtTime(0, t0 + dur, Math.max(0.005, r / 3));
  src.connect(g).connect(out);
  src.start(t0);
  src.stop(t0 + dur + r * 2 + 0.05);
  return src;
}
const sweep = (from, to, frames, curve = 1) =>
  Array.from({ length: frames }, (_, i) => from + (to - from) * Math.pow(i / Math.max(1, frames - 1), curve));
const expSweep = (from, to, frames) =>
  Array.from({ length: frames }, (_, i) => from * Math.pow(to / from, i / Math.max(1, frames - 1)));
// SID-style arpeggio: cycle chord notes once per frame
const arp = (root, chord, frames) => Array.from({ length: frames }, (_, i) => mtof(root + chord[i % chord.length]));

let hum = null;
const sfx = {
  laser: () => {
    voice({ wave: 'pulse', pw: 0.25, steps: expSweep(2600, 520, 9), d: 0.18, vol: 0.2 });
    voice({ wave: 'noise', steps: [1.4, 0.9], d: 0.04, vol: 0.08 });
  },
  torp: () => {
    voice({ wave: 'triangle', steps: expSweep(110, 880, 10), a: 0.01, d: 0.25, s: 0.6, r: 0.08, vol: 0.32 });
    voice({ wave: 'pulse', pw: 0.125, steps: expSweep(880, 180, 14), at: 0.2, d: 0.3, vol: 0.16 });
  },
  hit: () => {
    voice({ wave: 'noise', steps: expSweep(1.3, 0.08, 18), d: 0.36, vol: 0.42 });
    voice({ wave: 'pulse', pw: 0.5, steps: expSweep(320, 60, 10), d: 0.18, vol: 0.14 });
  },
  boom: () => {
    voice({ wave: 'noise', steps: expSweep(0.9, 0.025, 60), a: 0.004, d: 1.2, s: 0.0, r: 0.3, vol: 0.6 });
    voice({ wave: 'sawtooth', steps: expSweep(140, 30, 40), d: 0.8, vol: 0.22 });
    voice({ wave: 'pulse', pw: 0.5, steps: arp(52, [0, -1, -2], 24).map((f, i) => f * Math.pow(0.93, i)), d: 0.5, vol: 0.1 });
  },
  thud: () => voice({ wave: 'pulse', pw: 0.5, steps: expSweep(160, 70, 4), d: 0.08, vol: 0.1 }),
  boing: () => voice({ wave: 'pulse', pw: 0.25, steps: expSweep(180, 720, 6), d: 0.12, vol: 0.1 }),
  blip: () => voice({ wave: 'triangle', steps: [900, 900], d: 0.04, vol: 0.06 }),
  zig: () => voice({ wave: 'pulse', pw: 0.125, steps: Array.from({ length: 10 }, (_, i) => (i % 2 ? 700 : 1100) - i * 30), d: 0.2, vol: 0.09 }),
  ping: () => voice({ wave: 'triangle', steps: [2400, 2400, 2400], d: 0.06, vol: 0.05 }),
  move: () => voice({ wave: 'triangle', steps: [1400, 1000], d: 0.03, vol: 0.09 }),
  eshot: () => voice({ wave: 'pulse', pw: 0.5, steps: [520, 640, 760, 600, 470, 380, 300], d: 0.12, vol: 0.11 }),
  clink: () => {
    voice({ wave: 'pulse', pw: 0.125, steps: [3300, 3300, 2500, 2500], d: 0.06, vol: 0.1 });
    voice({ wave: 'noise', steps: [2, 2], d: 0.02, vol: 0.05 });
  },
  empty: () => voice({ wave: 'pulse', pw: 0.5, steps: [180, 150], d: 0.08, vol: 0.12 }),
  bonus: () => {
    voice({ wave: 'pulse', pw: 0.25, steps: [...arp(84, [0, 4, 7], 9), ...arp(88, [0, 3, 8], 9), ...arp(91, [0, 5, 9], 12)], d: 0.7, s: 0.3, vol: 0.14 });
  },
  chirp: () => {
    for (let k = 0; k < 3; k++)
      voice({ wave: 'pulse', pw: 0.25, steps: expSweep(1800, 3600, 4), at: k * 0.11, d: 0.06, vol: 0.06 });
  },
  orb: () => voice({ wave: 'triangle', steps: arp(96, [0, 7, 12, 7], 16), d: 0.4, s: 0.2, vol: 0.12 }),
  life: () => {
    const mel = [72, 76, 79, 84, 88];
    mel.forEach((n, i) => voice({ wave: 'pulse', pw: 0.5, steps: arp(n, [0, 12], 5), at: i * 0.09, d: 0.12, s: 0.3, vol: 0.13 }));
    voice({ wave: 'triangle', steps: [mtof(48)], len: 0.5, a: 0.01, d: 0.4, s: 0.4, vol: 0.2 });
  },
  sector: () => {
    // original 4-bar sting: lead pulse with arpeggiated pad and triangle bass
    const lead = [[67, 4], [72, 4], [76, 4], [74, 4], [79, 14]];
    let t = 0;
    for (const [n, f] of lead) {
      voice({ wave: 'pulse', pw: 0.25, steps: [mtof(n)], len: f * FRAME * 0.9, at: t, a: 0.004, d: 0.1, s: 0.6, r: 0.05, vol: 0.14 });
      t += f * FRAME;
    }
    voice({ wave: 'pulse', pw: 0.375, steps: arp(55, [0, 4, 7], 30), at: 0, d: 0.9, s: 0.3, vol: 0.07 });
    voice({ wave: 'triangle', steps: [mtof(43), mtof(43), mtof(48)], frame: 0.24, a: 0.005, d: 0.3, s: 0.5, vol: 0.26 });
  },
  start: () => {
    voice({ wave: 'pulse', pw: 0.5, steps: expSweep(200, 1600, 16), d: 0.3, s: 0.4, vol: 0.12 });
    voice({ wave: 'pulse', pw: 0.25, steps: arp(72, [0, 4, 7, 12], 24), at: 0.3, d: 0.5, s: 0.3, vol: 0.12 });
    voice({ wave: 'triangle', steps: [mtof(36)], at: 0.3, len: 0.45, a: 0.005, d: 0.4, s: 0.5, vol: 0.25 });
  },
  over: () => {
    const mel = [72, 70, 67, 63, 60, 55];
    mel.forEach((n, i) => {
      const f = mtof(n);
      // little vibrato per note, stepped per frame like a SID driver
      const st = Array.from({ length: 9 }, (_, k) => f * (1 + (k % 2 ? 0.012 : -0.012)));
      voice({ wave: 'pulse', pw: 0.5, steps: st, at: i * 0.2, a: 0.004, d: 0.15, s: 0.5, r: 0.08, vol: 0.13 });
    });
    voice({ wave: 'triangle', steps: [mtof(36)], at: 1.0, len: 0.8, a: 0.01, d: 0.6, s: 0.3, vol: 0.25 });
  },
  // continuous mothership drone while it crosses
  bossHum: (on) => {
    if (on && !hum && actx && !muted) {
      const t = actx.currentTime;
      const o = actx.createOscillator(); o.setPeriodicWave(pulses[0.375]); o.frequency.value = 92;
      const lfo = actx.createOscillator(); lfo.type = 'square'; lfo.frequency.value = 7;
      const lg = actx.createGain(); lg.gain.value = 18;
      lfo.connect(lg).connect(o.frequency);
      const n = actx.createBufferSource(); n.buffer = noiseBuf; n.loop = true; n.playbackRate.value = 0.05;
      const ng = actx.createGain(); ng.gain.value = 0.05;
      const g = actx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.12, t + 0.3);
      o.connect(g); n.connect(ng).connect(g); g.connect(out);
      o.start(); lfo.start(); n.start();
      hum = { o, lfo, n, g };
    } else if (!on && hum) {
      const h = hum; hum = null;
      try {
        const t = actx.currentTime;
        h.g.gain.setTargetAtTime(0, t, 0.05);
        h.o.stop(t + 0.3); h.lfo.stop(t + 0.3); h.n.stop(t + 0.3);
      } catch (e) {}
    }
  },
};

/* --------------------------- projection ---------------------------- */
function layout(W, H) {
  const hy = H * 0.15;
  const by = H * 0.88;
  const spread = Math.min(W * 0.185, H * 0.22);
  return { W, H, hy, by, spread };
}
function proj(L, x, z) {
  const t = z * z * 0.8 + z * 0.2;
  const y = L.hy + (L.by - L.hy) * t;
  const s = 0.05 + 0.95 * t;
  return { x: L.W / 2 + (x - 2) * L.spread * s, y, s };
}

/* ----------------------------- game -------------------------------- */
const NEW_AT = { 2: 'ROCKS', 4: 'BONUS SHIPS', 6: 'BLOCKERS', 8: 'BOUNCERS', 10: 'CHARGERS', 12: 'TRACKERS', 14: 'ZIG BOMBS', 16: 'MINES' };
const sectorSub = (n) => (NEW_AT[n] ? 'NEW: ' + NEW_AT[n] : 'DESTROY 15 SAUCERS');
const HAZARDS = new Set(['rock', 'chaser', 'bouncer', 'charger', 'tracker', 'zig', 'mine', 'shard']);
function sectorState(n) {
  return {
    torps: 3,
    remaining: KILLS_PER_SECTOR,
    phase: 'wave',
    phaseT: 0,
    spawnT: 1.8,
    rockT: n >= 2 ? rand(4, 7) : 1e9,
    bonusT: n >= 4 ? rand(7, 14) : 1e9,
    chaserT: n >= 6 ? rand(6, 10) : 1e9,
    bounceT: n >= 8 ? rand(8, 12) : 1e9,
    chargeT: n >= 10 ? rand(7, 11) : 1e9,
    trackT: n >= 12 ? rand(9, 13) : 1e9,
    zigT: n >= 14 ? rand(8, 12) : 1e9,
    mineT: n >= 16 ? rand(10, 14) : 1e9,
    orbT: Math.random() < 0.6 ? rand(12, 30) : 1e9,
    boss: null,
  };
}
function newGame() {
  return {
    mode: 'play',
    score: 0,
    lives: 3,
    sector: 1,
    ...sectorState(1),
    t: 0,
    scroll: 0,
    shake: 0,
    flash: 0,
    player: { lane: 2, x: 2, dead: 0, inv: 1.5 },
    shots: [],
    eshots: [],
    enemies: [],
    parts: [],
    pops: [],
    msg: { text: 'SECTOR 1', sub: 'DESTROY 15 SAUCERS', t: 2.4 },
  };
}

function burst(g, L, x, z, color, n = 18, power = 1) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = rand(40, 180) * power;
    g.parts.push({ x, z, ox: 0, oy: 0, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: rand(0.4, 0.9), max: 0.9, color });
  }
}
function pop(g, x, z, text, color = '#fff') {
  g.pops.push({ x, z, text, color, t: 1.1 });
}

function speedFactor(g) { return 1 + (g.sector - 1) * 0.09; }

function spawnSaucer(g) {
  const lane = randi(0, 4);
  g.enemies.push({
    type: 'saucer', x: lane, tl: lane, z: 0, tz: rand(0.22, 0.55),
    state: 'enter', moveT: rand(0.4, 1.2), fireT: rand(1.2, 2.6) / speedFactor(g),
    wob: Math.random() * 6,
  });
}

function playerMove(g, dir) {
  if (g.mode !== 'play' || g.player.dead > 0) return;
  const nl = clamp(g.player.lane + dir, 0, LANES - 1);
  if (nl !== g.player.lane) { g.player.lane = nl; sfx.move(); }
}
function playerFire(g) {
  if (g.mode !== 'play' || g.player.dead > 0) return;
  const lasers = g.shots.filter(s => s.kind === 'laser').length;
  if (lasers >= 2) return;
  g.shots.push({ kind: 'laser', lane: g.player.lane, z: 0.97, pz: 0.97 });
  sfx.laser();
}
function playerTorp(g) {
  if (g.mode !== 'play' || g.player.dead > 0) return;
  if (g.torps <= 0 || g.shots.some(s => s.kind === 'torp')) { if (g.torps <= 0) sfx.empty(); return; }
  g.torps--;
  g.shots.push({ kind: 'torp', lane: g.player.lane, z: 0.97, pz: 0.97 });
  sfx.torp();
}

function killPlayer(g, L) {
  const p = g.player;
  if (p.dead > 0 || p.inv > 0) return;
  p.dead = 2.2;
  g.lives--;
  g.shake = 0.6;
  g.flash = 0.25;
  burst(g, L, p.x, 1, '#5ef2ff', 40, 1.6);
  burst(g, L, p.x, 1, '#ffffff', 20, 1);
  sfx.boom();
  if (navigator.vibrate) try { navigator.vibrate(200); } catch (e) {}
}

function update(g, dt, L) {
  g.t += dt;
  const sf = speedFactor(g);
  g.scroll = (g.scroll + dt * (0.55 + 0.05 * g.sector)) % 1;
  g.shake = Math.max(0, g.shake - dt);
  g.flash = Math.max(0, g.flash - dt);
  if (g.msg) { g.msg.t -= dt; if (g.msg.t <= 0) g.msg = null; }

  const p = g.player;
  // smooth lane glide
  const d = p.lane - p.x;
  p.x += Math.sign(d) * Math.min(Math.abs(d), dt * 16);
  p.inv = Math.max(0, p.inv - dt);
  if (p.dead > 0) {
    p.dead -= dt;
    if (p.dead <= 0) {
      if (g.lives <= 0) { g.mode = 'over'; sfx.bossHum(false); sfx.over(); return; }
      p.inv = 2.2;
      p.lane = 2; p.x = 2;
      g.eshots = [];
      g.enemies = g.enemies.filter(e => e.z < 0.7 || e.type === 'boss');
    }
  }

  /* ---- player shots ---- */
  for (const s of g.shots) {
    s.pz = s.z;
    s.z -= dt * (s.kind === 'laser' ? 1.9 : 1.25);
  }

  /* ---- enemies ---- */
  for (const e of g.enemies) {
    e.pz = e.z;
    switch (e.type) {
      case 'saucer': {
        e.wob += dt * 5;
        if (e.state === 'enter') {
          e.z += dt * 0.32 * sf;
          if (e.z >= e.tz) { e.z = e.tz; e.state = 'hover'; }
        } else if (e.state === 'hover') {
          e.moveT -= dt;
          if (e.moveT <= 0) {
            const r = Math.random();
            if (r < 0.15 + 0.03 * g.sector && g.phase === 'wave') {
              e.state = 'dive'; e.tl = p.lane; e.tz = 0.97;
            } else {
              e.tl = clamp(e.tl + (Math.random() < 0.5 ? -1 : 1) * randi(1, 2), 0, 4);
              e.tz = clamp(e.tz + rand(-0.12, 0.12), 0.18, 0.62);
            }
            e.moveT = rand(0.5, 1.4) / sf;
          }
          e.z += (e.tz - e.z) * Math.min(1, dt * 2);
          e.fireT -= dt;
          if (e.fireT <= 0 && Math.abs(e.x - e.tl) < 0.08 && p.dead <= 0) {
            g.eshots.push({ lane: Math.round(e.x), z: e.z + 0.02, sp: (0.5 + 0.05 * g.sector) });
            sfx.eshot();
            e.fireT = rand(1.4, 3.2) / sf;
          }
        } else if (e.state === 'dive') {
          e.z += dt * 0.5 * sf;
          if (e.z >= 0.97) { e.state = 'return'; e.tz = rand(0.25, 0.5); }
        } else if (e.state === 'return') {
          e.z -= dt * 0.45 * sf;
          if (e.z <= e.tz) { e.z = e.tz; e.state = 'hover'; e.moveT = rand(0.4, 1); }
        }
        const dx = e.tl - e.x;
        e.x += Math.sign(dx) * Math.min(Math.abs(dx), dt * 3.2 * sf);
        if (g.phase !== 'wave' && e.state !== 'flee') { e.state = 'flee'; }
        if (e.state === 'flee') { e.z -= dt * 0.6; if (e.z < -0.05) e.dead = true; }
        break;
      }
      case 'rock':
      case 'shard':
        e.z += dt * e.sp;
        e.spin = (e.spin || 0) + dt * 3;
        if (e.z > 1.1) e.dead = true;
        break;
      case 'orb':
        e.z += dt * 0.28;
        e.spin = (e.spin || 0) + dt * 4;
        if (e.z > 1.1) e.dead = true;
        break;
      case 'bonus':
        e.x += e.vx * dt;
        e.wob += dt * 10;
        if (e.x < -1.5 || e.x > 5.5) e.dead = true;
        break;
      case 'chaser': {
        // slides along a high row toward your beam, then dives down it
        if (e.state === 'slide') {
          e.slideT -= dt;
          const tx = p.lane;
          const dx = tx - e.x;
          e.x += Math.sign(dx) * Math.min(Math.abs(dx), dt * e.vx);
          if ((Math.abs(dx) < 0.02 && e.x >= 0 && e.x <= 4) || e.slideT <= 0) {
            e.x = clamp(Math.round(e.x), 0, 4);
            e.state = 'aim'; e.aimT = 0.28;
            sfx.thud();
          }
        } else if (e.state === 'aim') {
          e.aimT -= dt;
          if (e.aimT <= 0) e.state = 'dive';
        } else {
          // committed: keeps going down this beam even if you move away
          e.z += dt * e.sp;
          if (e.z > 1.15) e.dead = true;
        }
        break;
      }
      case 'bouncer': {
        // bounces between far away and your row while crossing the beams
        e.ph += dt * e.rate;
        const f = e.ph % 1;
        e.z = 0.98 - 0.63 * Math.abs(1 - 2 * f);
        e.x += e.vx * dt;
        if ((e.x > 4.3 && e.vx > 0) || (e.x < -0.3 && e.vx < 0)) {
          e.passes++;
          if (e.passes < 2) { e.vx = -e.vx; sfx.boing(); }
        }
        if (e.x < -1.5 || e.x > 5.5) e.dead = true;
        // where it will next touch down
        const tb = (((0.5 - f) % 1) + 1) % 1 / e.rate;
        e.mark = tb < 0.7 ? Math.round(e.x + e.vx * tb) : -9;
        break;
      }
      case 'charger':
        if (e.state === 'drop') {
          e.z += dt * e.sp;
          if (e.z >= 0.97) { e.z = 0.97; e.state = 'sit'; sfx.thud(); }
        } else if (e.state === 'sit') {
          e.sit -= dt;
          if (e.sit <= 0) e.state = 'fall';
        } else {
          e.z += dt * 0.6;
          if (e.z > 1.15) e.dead = true;
        }
        break;
      case 'tracker':
        e.z += dt * e.sp;
        if (!e.locked) {
          e.stepT -= dt;
          if (e.stepT <= 0) {
            const dir = Math.sign(p.lane - Math.round(e.x));
            e.tl = clamp(Math.round(e.x) + dir, 0, 4);
            e.stepT = rand(0.45, 0.7) / sf;
            if (dir) sfx.blip();
          }
          if (e.z > 0.72) { e.locked = true; e.tl = Math.round(e.x); }
        }
        if (e.tl !== undefined) { const dx = e.tl - e.x; e.x += Math.sign(dx) * Math.min(Math.abs(dx), dt * 6); }
        if (e.z > 1.12) e.dead = true;
        break;
      case 'zig':
        // diagonal zig-zag hops toward your beam
        e.p += dt / e.segT;
        e.x = e.from + (e.to - e.from) * Math.min(1, e.p);
        e.z = e.zf + (e.zt - e.zf) * Math.min(1, e.p);
        if (e.p >= 1) {
          e.from = e.to; e.zf = e.zt; e.p = 0;
          if (e.z >= 0.97) { e.dead = true; burst(g, L, e.x, e.z, '#ff5555', 10, 0.5); break; }
          const toward = Math.sign(p.lane - e.from);
          let nx = e.from + (toward || e.flip);
          if (Math.random() < 0.35) nx = e.from - (toward || e.flip);
          e.flip = -e.flip;
          e.to = clamp(nx, 0, 4);
          e.zt = Math.min(0.97, e.zf + 0.1);
        }
        break;
      case 'mine': {
        e.z += dt * e.sp;
        if (e.z > 0.25) {
          const dx = p.x - e.x;
          e.x += Math.sign(dx) * Math.min(Math.abs(dx), dt * e.pull);
        }
        e.ping -= dt;
        if (e.ping <= 0) { sfx.ping(); e.ping = 0.9; }
        if (e.z > 1.12) e.dead = true;
        break;
      }
      case 'guard':
        if (e.boss.dead) { e.dead = true; break; }
        e.x = e.boss.x + Math.sin(g.t * 2.2 + e.off) * 0.9;
        e.z = 0.17;
        break;
      case 'boss': {
        e.x += e.vx * dt;
        e.dropT -= dt;
        if (e.dropT <= 0 && e.x > -0.2 && e.x < 4.2) {
          g.enemies.push({ type: 'rock', x: Math.round(clamp(e.x, 0, 4)), z: e.z + 0.02, sp: 0.42 * sf });
          e.dropT = rand(0.9, 1.6);
        }
        if ((e.vx > 0 && e.x > 5.6) || (e.vx < 0 && e.x < -1.6)) { e.dead = true; e.escaped = true; }
        break;
      }
    }
  }

  /* ---- shot vs enemy collisions ---- */
  for (const s of g.shots) {
    if (s.dead) continue;
    for (const e of g.enemies) {
      if (e.dead || s.dead) continue;
      const laneTol = e.type === 'boss' ? 0.5 : 0.4;
      if (Math.abs(e.x - s.lane) > laneTol) continue;
      const ez = e.z;
      if (!(ez >= s.z - 0.035 && ez <= s.pz + 0.035)) continue;
      const isT = s.kind === 'torp';
      switch (e.type) {
        case 'saucer':
          if (e.state === 'flee') break;
          e.dead = true; s.dead = true;
          g.remaining = Math.max(0, g.remaining - 1);
          const pts = isT ? 100 : 50 + 10 * g.sector;
          g.score += pts;
          burst(g, L, e.x, e.z, '#ffffff', 22);
          pop(g, e.x, e.z, String(pts));
          sfx.hit();
          break;
        case 'rock':
        case 'shard':
          if (isT) {
            e.dead = true; s.dead = true;
            g.score += 75; pop(g, e.x, e.z, '75', '#ffb35c');
            burst(g, L, e.x, e.z, '#ffb35c', 20); sfx.hit();
          } else {
            s.dead = true; sfx.clink();
            burst(g, L, e.x, e.z, '#ffe6b0', 5, 0.4);
          }
          break;
        case 'orb':
          // shooting a life orb turns it hostile
          s.dead = true;
          e.type = 'shard'; e.sp = 0.7 * sf;
          burst(g, L, e.x, e.z, '#7dff9b', 12, 0.6);
          sfx.clink();
          break;
        case 'bonus': {
          e.dead = true; s.dead = true;
          const b = 300 + 100 * g.sector;
          g.score += b; pop(g, e.x, e.z, String(b), '#ffe94d');
          burst(g, L, e.x, e.z, '#ffe94d', 26); sfx.bonus();
          break;
        }
        case 'chaser':
          if (isT) {
            e.dead = true; s.dead = true;
            g.score += 200; pop(g, e.x, e.z, '200', '#6dff8e');
            burst(g, L, e.x, e.z, '#6dff8e', 24); sfx.hit();
          } else { s.dead = true; sfx.clink(); }
          break;
        case 'bouncer':
        case 'tracker':
        case 'mine':
        case 'guard':
          if (isT) {
            const v = { bouncer: 200, tracker: 200, mine: 150, guard: 250 }[e.type];
            e.dead = true; s.dead = true; g.score += v;
            const col = { bouncer: '#55ff55', tracker: '#ffaa55', mine: '#cc77ff', guard: '#ff77cc' }[e.type];
            pop(g, e.x, e.z, String(v), col); burst(g, L, e.x, e.z, col, 22); sfx.hit();
          } else { s.dead = true; sfx.clink(); }
          break;
        case 'charger':
          s.dead = true;
          if (isT) {
            e.dead = true; g.score += 150; pop(g, e.x, e.z, '150', '#55aaff');
            burst(g, L, e.x, e.z, '#55aaff', 22); sfx.hit();
          } else {
            // lasers knock it back up the beam
            e.z = Math.max(0.25, e.z - 0.2); e.state = 'drop'; g.score += 20; sfx.clink();
          }
          break;
        case 'zig': {
          e.dead = true; s.dead = true;
          const v = 100 + 10 * g.sector;
          g.score += v; pop(g, e.x, e.z, String(v), '#ff5555');
          burst(g, L, e.x, e.z, '#ff5555', 18); sfx.hit();
          break;
        }
        case 'boss':
          if (isT) {
            e.dead = true; s.dead = true; e.killed = true;
            const b = 1000 + 500 * g.sector;
            g.score += b; pop(g, e.x, e.z + 0.06, String(b), '#ff5cf0');
            burst(g, L, e.x, e.z, '#ff5cf0', 50, 1.4);
            burst(g, L, e.x, e.z, '#ffffff', 30, 1);
            g.flash = 0.3; sfx.boom(); sfx.bonus();
          } else { s.dead = true; sfx.clink(); }
          break;
      }
    }
  }

  /* ---- enemy shots ---- */
  for (const es of g.eshots) {
    es.z += dt * es.sp;
    if (es.z > 1.08) es.dead = true;
    if (!es.dead && es.z >= 0.95 && es.z <= 1.02 && Math.abs(es.lane - p.x) < 0.45 && p.dead <= 0 && p.inv <= 0) {
      es.dead = true; killPlayer(g, L);
    }
  }
  // lasers can cancel enemy shots
  for (const s of g.shots) {
    if (s.dead || s.kind !== 'laser') continue;
    for (const es of g.eshots) {
      if (es.dead || es.lane !== s.lane) continue;
      if (es.z >= s.z - 0.03 && es.z <= s.pz + 0.03) {
        es.dead = true; s.dead = true; g.score += 10;
        burst(g, L, es.lane, es.z, '#ff7b7b', 6, 0.5);
      }
    }
  }

  /* ---- enemies touching player ---- */
  if (p.dead <= 0) {
    for (const e of g.enemies) {
      if (e.dead) continue;
      if (e.z < 0.93 || e.z > 1.04 || Math.abs(e.x - p.x) > 0.45) continue;
      if (e.type === 'orb') {
        e.dead = true;
        g.lives = Math.min(9, g.lives + 1);
        pop(g, e.x, 0.9, '1UP', '#7dff9b'); sfx.life();
        continue;
      }
      if (e.type === 'bonus' || e.type === 'boss') continue;
      if (p.inv > 0) continue;
      e.dead = e.type !== 'chaser';
      killPlayer(g, L);
      break;
    }
  }

  /* ---- spawning / phases ---- */
  if (g.phase === 'wave') {
    const active = g.enemies.filter(e => e.type === 'saucer' && e.state !== 'flee').length;
    const maxS = Math.min(2 + Math.floor(g.sector / 2), 5);
    g.spawnT -= dt;
    if (g.spawnT <= 0 && active < maxS && active < g.remaining && p.dead <= 0) {
      spawnSaucer(g); g.spawnT = rand(0.7, 1.8) / sf;
    }
    const hazards = g.enemies.filter(e => HAZARDS.has(e.type)).length;
    const room = hazards < Math.min(2 + Math.floor(g.sector / 5), 5);
    const tick = (key, fn, lo, hi) => {
      g[key] -= dt;
      if (g[key] <= 0) {
        if (room && p.dead <= 0) { fn(); g[key] = rand(lo, hi) / sf; } else g[key] = 0.5;
      }
    };
    tick('rockT', () => g.enemies.push({ type: 'rock', x: randi(0, 4), z: 0, sp: rand(0.28, 0.38) * sf }), 2.5, 5.5);
    tick('chaserT', () => {
      const left = Math.random() < 0.5;
      g.enemies.push({ type: 'chaser', x: left ? -1 : 5, z: rand(0.3, 0.4), state: 'slide',
        vx: 2.0 * Math.sqrt(sf), sp: 0.85 * sf, slideT: 5 });
    }, 10, 16);
    tick('bounceT', () => {
      const left = Math.random() < 0.5;
      g.enemies.push({ type: 'bouncer', x: left ? -0.8 : 4.8, z: 0.35, ph: 0, rate: 0.9 * Math.sqrt(sf),
        vx: (left ? 1 : -1) * 1.5 * Math.sqrt(sf), passes: 0 });
      sfx.boing();
    }, 11, 17);
    tick('chargeT', () => {
      g.enemies.push({ type: 'charger', x: p.lane, z: 0, state: 'drop', sp: 0.55 * sf, sit: rand(1.8, 2.8) });
    }, 9, 14);
    tick('trackT', () => {
      g.enemies.push({ type: 'tracker', x: randi(0, 4), tl: 0, z: 0, sp: 0.2 * sf, stepT: 0.5, locked: false });
    }, 10, 15);
    tick('zigT', () => {
      const left = Math.random() < 0.5;
      g.enemies.push({ type: 'zig', x: left ? -0.6 : 4.6, from: left ? -0.6 : 4.6, to: left ? 0 : 4, z: 0.4, zf: 0.4, zt: 0.5, p: 0, segT: 0.32 / Math.sqrt(sf), flip: 1 });
      sfx.zig();
    }, 9, 14);
    tick('mineT', () => {
      g.enemies.push({ type: 'mine', x: randi(0, 4), z: 0, sp: 0.16 * sf, pull: 0.8, ping: 0 });
    }, 11, 16);
    g.bonusT -= dt;
    if (g.bonusT <= 0) {
      const left = Math.random() < 0.5;
      sfx.chirp();
      g.enemies.push({ type: 'bonus', x: left ? -1.2 : 5.2, z: rand(0.3, 0.55), vx: (left ? 1 : -1) * rand(1.4, 2.0) * sf, wob: 0 });
      g.bonusT = rand(12, 20);
    }
    g.orbT -= dt;
    if (g.orbT <= 0) {
      g.enemies.push({ type: 'orb', x: randi(0, 4), z: 0 });
      sfx.orb();
      g.orbT = 1e9;
    }
    if (g.remaining <= 0) {
      g.phase = 'boss'; g.phaseT = 1.5;
      g.msg = { text: 'SENTINEL APPROACHING', sub: 'TORPEDOES ONLY', t: 2 };
    }
  } else if (g.phase === 'boss') {
    if (!g.boss) {
      g.phaseT -= dt;
      if (g.phaseT <= 0) {
        const left = Math.random() < 0.5;
        sfx.bossHum(true);
        g.boss = { type: 'boss', x: left ? -1.5 : 5.5, z: 0.06, vx: (left ? 1 : -1) * (1.0 + 0.08 * g.sector), dropT: 1 };
        g.enemies.push(g.boss);
        if (g.sector >= 2) {
          const n = g.sector >= 8 ? 2 : 1;
          for (let i = 0; i < n; i++) g.enemies.push({ type: 'guard', x: g.boss.x, z: 0.17, off: i * Math.PI, boss: g.boss });
        }
      }
    } else if (g.boss.dead) {
      sfx.bossHum(false);
      g.phase = 'clear'; g.phaseT = 3;
      const bonus = g.torps * 100 * g.sector;
      g.score += bonus;
      g.msg = {
        text: g.boss.killed ? 'SENTINEL DESTROYED' : 'SECTOR ' + g.sector + ' CLEARED',
        sub: bonus ? 'TORPEDO BONUS ' + bonus : '', t: 2.8,
      };
      sfx.sector();
    }
  } else if (g.phase === 'clear') {
    g.phaseT -= dt;
    if (g.phaseT <= 0 && p.dead <= 0) {
      g.sector++;
      Object.assign(g, sectorState(g.sector));
      g.enemies = g.enemies.filter(e => e.type !== 'saucer');
      g.msg = { text: 'SECTOR ' + g.sector, sub: sectorSub(g.sector), t: 2.6 };
    }
  }

  /* ---- particles & cleanup ---- */
  for (const pa of g.parts) {
    pa.life -= dt; pa.ox += pa.vx * dt; pa.oy += pa.vy * dt; pa.vx *= 0.96; pa.vy *= 0.96;
  }
  for (const po of g.pops) po.t -= dt;
  g.shots = g.shots.filter(s => !s.dead && s.z > -0.02);
  g.eshots = g.eshots.filter(s => !s.dead);
  g.enemies = g.enemies.filter(e => !e.dead);
  g.parts = g.parts.filter(pa => pa.life > 0);
  g.pops = g.pops.filter(po => po.t > 0);
}

/* ---------------------------- drawing ------------------------------ */
const STARS = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), b: Math.random() }));

function glow() {}

function drawPlayer(ctx, x, y, sz, t, inv) {
  if (inv > 0 && Math.floor(t * 12) % 2 === 0) return;
  ctx.save();
  ctx.translate(x, y);
  glow(ctx, '#29e7ff', 16);
  // hull
  ctx.fillStyle = '#0b3b4a';
  ctx.strokeStyle = '#5ef2ff';
  ctx.lineWidth = Math.max(1.5, sz * 0.06);
  ctx.beginPath();
  ctx.moveTo(0, -sz * 0.95);
  ctx.lineTo(sz * 0.28, -sz * 0.15);
  ctx.lineTo(sz * 0.95, sz * 0.35);
  ctx.lineTo(sz * 0.55, sz * 0.5);
  ctx.lineTo(sz * 0.2, sz * 0.3);
  ctx.lineTo(0, sz * 0.5);
  ctx.lineTo(-sz * 0.2, sz * 0.3);
  ctx.lineTo(-sz * 0.55, sz * 0.5);
  ctx.lineTo(-sz * 0.95, sz * 0.35);
  ctx.lineTo(-sz * 0.28, -sz * 0.15);
  ctx.closePath();
  ctx.fill(); ctx.stroke();
  // canopy
  ctx.fillStyle = '#e8ffff';
  ctx.beginPath();
  ctx.ellipse(0, -sz * 0.2, sz * 0.09, sz * 0.26, 0, 0, Math.PI * 2);
  ctx.fill();
  // engines
  const f = 0.6 + Math.sin(t * 40) * 0.4;
  glow(ctx, '#ff9a3c', 14);
  ctx.fillStyle = '#ffb25c';
  ctx.beginPath(); ctx.ellipse(-sz * 0.38, sz * 0.52, sz * 0.08, sz * 0.12 * (1 + f), 0, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.ellipse(sz * 0.38, sz * 0.52, sz * 0.08, sz * 0.12 * (1 + f), 0, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function drawSaucer(ctx, x, y, sz, t) {
  ctx.save(); ctx.translate(x, y);
  glow(ctx, '#ffffff', 12);
  ctx.fillStyle = '#d9e2ff';
  ctx.beginPath(); ctx.ellipse(0, 0, sz, sz * 0.32, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#8fa6ff';
  ctx.beginPath(); ctx.ellipse(0, -sz * 0.15, sz * 0.45, sz * 0.35, 0, Math.PI, 0); ctx.fill();
  ctx.shadowBlur = 0;
  for (let i = 0; i < 5; i++) {
    const on = (Math.floor(t * 8) + i) % 3 === 0;
    ctx.fillStyle = on ? '#ff4d6d' : '#3a3f66';
    ctx.beginPath(); ctx.arc((i - 2) * sz * 0.36, sz * 0.05, Math.max(1, sz * 0.08), 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

function drawRock(ctx, x, y, sz, spin, color = '#c9853f', edge = '#ffcf8a') {
  ctx.save(); ctx.translate(x, y); ctx.rotate(spin);
  glow(ctx, color, 8);
  ctx.fillStyle = color; ctx.strokeStyle = edge; ctx.lineWidth = Math.max(1, sz * 0.08);
  ctx.beginPath();
  const pts = [1, 0.75, 0.95, 0.7, 1, 0.8, 0.9];
  pts.forEach((r, i) => {
    const a = (i / pts.length) * Math.PI * 2;
    const px = Math.cos(a) * sz * r, py = Math.sin(a) * sz * r;
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  });
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.restore();
}

function drawOrb(ctx, x, y, sz, spin) {
  ctx.save(); ctx.translate(x, y);
  glow(ctx, '#7dff9b', 18);
  ctx.strokeStyle = '#7dff9b'; ctx.lineWidth = Math.max(1.5, sz * 0.12);
  ctx.beginPath(); ctx.arc(0, 0, sz, 0, Math.PI * 2); ctx.stroke();
  ctx.rotate(spin);
  ctx.fillStyle = '#d6ffe0';
  ctx.fillRect(-sz * 0.15, -sz * 0.55, sz * 0.3, sz * 1.1);
  ctx.fillRect(-sz * 0.55, -sz * 0.15, sz * 1.1, sz * 0.3);
  ctx.restore();
}

function drawBonus(ctx, x, y, sz, wob) {
  ctx.save(); ctx.translate(x, y + Math.sin(wob) * sz * 0.2);
  glow(ctx, '#ffe94d', 16);
  ctx.fillStyle = '#ffe94d';
  ctx.beginPath();
  ctx.moveTo(-sz, 0); ctx.lineTo(-sz * 0.3, -sz * 0.35); ctx.lineTo(sz * 0.3, -sz * 0.35);
  ctx.lineTo(sz, 0); ctx.lineTo(sz * 0.3, sz * 0.35); ctx.lineTo(-sz * 0.3, sz * 0.35); ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#4a3a00';
  ctx.beginPath(); ctx.arc(0, 0, sz * 0.18, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function drawChaser(ctx, x, y, sz, t) {
  ctx.save(); ctx.translate(x, y);
  glow(ctx, '#3dff6e', 14);
  ctx.strokeStyle = '#6dff8e'; ctx.fillStyle = '#0d3a1a'; ctx.lineWidth = Math.max(1.5, sz * 0.1);
  ctx.beginPath();
  ctx.rect(-sz * 0.7, -sz * 0.45, sz * 1.4, sz * 0.9);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#6dff8e';
  const eye = Math.sin(t * 6) * sz * 0.3;
  ctx.fillRect(eye - sz * 0.15, -sz * 0.12, sz * 0.3, sz * 0.24);
  ctx.restore();
}

function drawBouncer(ctx, x, y, sz, t) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(t * 4);
  ctx.fillStyle = '#115511'; ctx.strokeStyle = '#55ff55'; ctx.lineWidth = Math.max(1, sz * 0.12);
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 ? sz * 0.45 : sz;
    const a = (i / 8) * Math.PI * 2;
    i ? ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r) : ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.restore();
}
function drawCharger(ctx, x, y, sz, sitting) {
  ctx.save(); ctx.translate(x, y);
  ctx.fillStyle = sitting ? '#5555ff' : '#2222aa'; ctx.strokeStyle = '#aaccff'; ctx.lineWidth = Math.max(1, sz * 0.1);
  ctx.beginPath();
  ctx.moveTo(-sz, -sz * 0.6); ctx.lineTo(sz, -sz * 0.6); ctx.lineTo(sz * 0.6, sz * 0.2);
  ctx.lineTo(0, sz * 0.8); ctx.lineTo(-sz * 0.6, sz * 0.2); ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(-sz * 0.5, -sz * 0.25, sz * 0.3, sz * 0.25); ctx.fillRect(sz * 0.2, -sz * 0.25, sz * 0.3, sz * 0.25);
  ctx.restore();
}
function drawTracker(ctx, x, y, sz, locked, dir) {
  ctx.save(); ctx.translate(x, y);
  const col = locked ? '#ff5555' : '#ffaa55';
  ctx.fillStyle = '#442200'; ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, sz * 0.14);
  ctx.beginPath(); ctx.arc(0, 0, sz, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = col;
  ctx.beginPath(); ctx.arc(dir * sz * 0.35, sz * 0.15, sz * 0.38, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}
function drawZig(ctx, x, y, sz) {
  ctx.save(); ctx.translate(x, y);
  ctx.fillStyle = '#ff5555'; ctx.strokeStyle = '#ffaaaa'; ctx.lineWidth = Math.max(1, sz * 0.1);
  ctx.beginPath();
  ctx.moveTo(-sz * 0.3, -sz); ctx.lineTo(sz * 0.6, -sz * 0.2); ctx.lineTo(0, -sz * 0.1);
  ctx.lineTo(sz * 0.4, sz); ctx.lineTo(-sz * 0.6, 0); ctx.lineTo(0, -sz * 0.05); ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.restore();
}
function drawMine(ctx, x, y, sz, t) {
  ctx.save(); ctx.translate(x, y);
  const on = Math.floor(t * 4) % 2 === 0;
  ctx.strokeStyle = '#cc77ff'; ctx.lineWidth = Math.max(1, sz * 0.14);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + t;
    ctx.beginPath(); ctx.moveTo(Math.cos(a) * sz * 0.6, Math.sin(a) * sz * 0.6); ctx.lineTo(Math.cos(a) * sz * 1.1, Math.sin(a) * sz * 1.1); ctx.stroke();
  }
  ctx.fillStyle = on ? '#ff77ff' : '#551177';
  ctx.beginPath(); ctx.arc(0, 0, sz * 0.62, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}
function drawGuard(ctx, x, y, sz) {
  ctx.save(); ctx.translate(x, y);
  ctx.fillStyle = '#ff77cc'; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(-sz, -sz * 0.4); ctx.lineTo(sz, -sz * 0.4); ctx.lineTo(0, sz * 0.7); ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.restore();
}

function drawBoss(ctx, x, y, sz, t) {
  ctx.save(); ctx.translate(x, y);
  glow(ctx, '#ff5cf0', 22);
  ctx.fillStyle = '#3a0a3a'; ctx.strokeStyle = '#ff5cf0'; ctx.lineWidth = Math.max(2, sz * 0.05);
  ctx.beginPath();
  ctx.moveTo(-sz * 1.6, sz * 0.1);
  ctx.quadraticCurveTo(-sz * 0.8, -sz * 0.7, 0, -sz * 0.55);
  ctx.quadraticCurveTo(sz * 0.8, -sz * 0.7, sz * 1.6, sz * 0.1);
  ctx.lineTo(sz * 0.9, sz * 0.35);
  ctx.lineTo(sz * 0.4, sz * 0.15);
  ctx.lineTo(0, sz * 0.4);
  ctx.lineTo(-sz * 0.4, sz * 0.15);
  ctx.lineTo(-sz * 0.9, sz * 0.35);
  ctx.closePath();
  ctx.fill(); ctx.stroke();
  const pulse = 0.5 + 0.5 * Math.sin(t * 8);
  ctx.fillStyle = `rgba(255,${150 + pulse * 100},255,1)`;
  ctx.beginPath(); ctx.arc(0, -sz * 0.15, sz * 0.18, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function draw(ctx, g, L, dpr) {
  const { W, H, hy, by } = L;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.shadowBlur = 0;
  // background
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#000000');
  bg.addColorStop(0.6, '#000000');
  bg.addColorStop(1, '#000018');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

  ctx.save();
  if (g.shake > 0) ctx.translate(Math.round(rand(-1, 1) * g.shake * 5), Math.round(rand(-1, 1) * g.shake * 5));

  // stars
  for (const s of STARS) {
    const tw = 0.4 + 0.6 * Math.abs(Math.sin(g.t * (0.5 + s.b) + s.x * 10));
    ctx.fillStyle = `rgba(200,210,255,${0.25 + 0.5 * tw * s.b})`;
    ctx.fillRect(Math.round(s.x * W), Math.round(s.y * hy * 1.05), 1, 1);
  }
  // horizon glow
  const hg = ctx.createRadialGradient(W / 2, hy, 0, W / 2, hy, W * 0.6);
  hg.addColorStop(0, 'rgba(85,0,170,0.45)');
  hg.addColorStop(1, 'rgba(120,60,255,0)');
  ctx.fillStyle = hg; ctx.fillRect(0, 0, W, H);

  // horizontal scrolling lines
  const N = 9;
  for (let i = 0; i < N; i++) {
    const z = (i + g.scroll) / N;
    const a = proj(L, -0.6, z), b = proj(L, 4.6, z);
    ctx.strokeStyle = z > 0.55 ? '#5500aa' : z > 0.25 ? '#330066' : '#1a0033';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  // beams
  for (let l = 0; l < LANES; l++) {
    const top = proj(L, l, 0), bot = proj(L, l, 1.12);
    const active = l === g.player.lane && g.player.dead <= 0;
    glow(ctx, active ? '#9f8bff' : '#5a3dff', active ? 10 : 6);
    ctx.strokeStyle = active ? '#aaaaff' : '#5555ff';
    ctx.lineWidth = active ? 1.6 : 1;
    ctx.beginPath(); ctx.moveTo(top.x, top.y); ctx.lineTo(bot.x, bot.y); ctx.stroke();
  }
  ctx.shadowBlur = 0;

  // sort by depth so near things draw last
  const ents = [...g.enemies].sort((a, b) => a.z - b.z);
  for (const e of ents) {
    const pr = proj(L, e.x, clamp(e.z, 0, 1.1));
    const base = L.spread * 0.42 * pr.s;
    switch (e.type) {
      case 'saucer': drawSaucer(ctx, pr.x, pr.y, base * 1.0, g.t + e.wob); break;
      case 'rock': drawRock(ctx, pr.x, pr.y, base * 0.7, e.spin || 0); break;
      case 'shard': drawRock(ctx, pr.x, pr.y, base * 0.6, e.spin || 0, '#2fbf55', '#b6ffc8'); break;
      case 'orb': drawOrb(ctx, pr.x, pr.y, base * 0.6, e.spin || 0); break;
      case 'bonus': drawBonus(ctx, pr.x, pr.y, base * 0.9, e.wob); break;
      case 'chaser': {
        if (e.state !== 'slide' && Math.floor(g.t * 10) % 2 === 0) {
          const m = proj(L, e.x, 1);
          ctx.fillStyle = '#55ff55';
          const mx = Math.round(m.x), my = Math.round(m.y) + 3;
          ctx.fillRect(mx - 4, my, 9, 1);
          ctx.fillRect(mx - 3, my - 1, 1, 1); ctx.fillRect(mx + 3, my - 1, 1, 1);
        }
        if (e.state === 'aim' && Math.floor(g.t * 16) % 2) break;
        drawChaser(ctx, pr.x, pr.y - base * 0.2, base * 0.8, g.t); break;
      }
      case 'bouncer':
        if (e.mark >= 0 && e.mark <= 4 && Math.floor(g.t * 10) % 2 === 0) {
          const m = proj(L, e.mark, 1);
          ctx.fillStyle = '#55ff55';
          ctx.fillRect(Math.round(m.x) - 4, Math.round(m.y) + 3, 9, 1);
        }
        drawBouncer(ctx, pr.x, pr.y, base * 0.75, g.t); break;
      case 'charger': drawCharger(ctx, pr.x, pr.y, base * 0.7, e.state === 'sit'); break;
      case 'tracker': drawTracker(ctx, pr.x, pr.y, base * 0.6, e.locked, Math.sign(g.player.x - e.x)); break;
      case 'zig': drawZig(ctx, pr.x, pr.y, base * 0.65); break;
      case 'mine': drawMine(ctx, pr.x, pr.y, base * 0.6, g.t); break;
      case 'guard': drawGuard(ctx, pr.x, pr.y, Math.max(4, L.spread * 0.13)); break;
      case 'boss': {
        const bs = Math.max(6, L.spread * 0.2);
        drawBoss(ctx, pr.x, pr.y + bs * 0.1, bs, g.t);
        // marker on the beam it is crossing
        const ml = Math.round(e.x);
        if (ml >= 0 && ml <= 4 && Math.floor(g.t * 6) % 2 === 0) {
          const m = proj(L, ml, e.z + 0.07);
          ctx.fillStyle = '#ff5cf0';
          ctx.fillRect(Math.round(m.x) - 2, Math.round(m.y), 5, 1);
          ctx.fillRect(Math.round(m.x) - 1, Math.round(m.y) + 1, 3, 1);
          ctx.fillRect(Math.round(m.x), Math.round(m.y) + 2, 1, 1);
        }
        break;
      }
    }
  }

  // enemy shots
  for (const es of g.eshots) {
    const pr = proj(L, es.lane, es.z);
    const r = Math.max(2, L.spread * 0.09 * pr.s);
    glow(ctx, '#ff4d4d', 12);
    ctx.fillStyle = '#ff8080';
    ctx.beginPath(); ctx.arc(pr.x, pr.y, r, 0, Math.PI * 2); ctx.fill();
  }
  // player shots
  for (const s of g.shots) {
    const a = proj(L, s.lane, Math.max(0, s.z));
    const b = proj(L, s.lane, Math.min(1, s.z + 0.07));
    if (s.kind === 'laser') {
      glow(ctx, '#5ef2ff', 12);
      ctx.strokeStyle = '#d8ffff'; ctx.lineWidth = Math.max(1.5, 4 * a.s);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    } else {
      glow(ctx, '#ff9a3c', 18);
      ctx.fillStyle = '#ffd08a';
      const r = Math.max(2.5, L.spread * 0.12 * a.s);
      ctx.beginPath(); ctx.arc(a.x, a.y, r, 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.shadowBlur = 0;

  // player
  const pp = proj(L, g.player.x, 1);
  if (g.player.dead <= 0) drawPlayer(ctx, pp.x, by - L.spread * 0.12, L.spread * 0.42, g.t, g.player.inv);

  // particles
  for (const pa of g.parts) {
    const pr = proj(L, pa.x, clamp(pa.z, 0, 1));
    ctx.globalAlpha = clamp(pa.life / pa.max, 0, 1);
    ctx.fillStyle = pa.color;
    const sz = Math.max(1, Math.round(2 * pr.s + 0.3));
    ctx.fillRect(Math.round(pr.x + pa.ox * pr.s * 0.5), Math.round(pr.y + pa.oy * pr.s * 0.5), sz, sz);
  }
  ctx.globalAlpha = 1;

  // score pops
  ctx.textAlign = 'center';
  for (const po of g.pops) {
    const pr = proj(L, po.x, clamp(po.z, 0, 1));
    ctx.globalAlpha = clamp(po.t, 0, 1);
    pixelText(ctx, po.text, pr.x, pr.y - 10 * (1.1 - po.t) - 8, 1, po.color, 'center');
  }
  ctx.globalAlpha = 1;
  ctx.restore();

  if (g.flash > 0) { ctx.fillStyle = `rgba(255,255,255,${g.flash * 1.6})`; ctx.fillRect(0, 0, W, H); }

  // HUD
  const hs = W >= 150 ? 2 : 1;
  pixelText(ctx, String(g.score).padStart(6, '0'), 3, 3, hs, '#ffffff');
  pixelText(ctx, g.phase === 'wave' ? 'ENEMY ' + String(g.remaining).padStart(2, '0') : 'SENTINEL', W - 3, 3, hs,
    g.phase === 'wave' ? '#ffffff' : '#ff55ff', 'right');
  const y2 = 5 + 6 * hs;
  ctx.globalAlpha = 1;
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = i < g.torps ? '#ffaa55' : '#332255';
    ctx.fillRect(3 + i * 5, y2, 3, 3);
  }
  pixelText(ctx, 'SECTOR ' + g.sector, W / 2, y2 - 1, 1, '#aa99ff', 'center');
  ctx.fillStyle = '#55ffff';
  for (let i = 0; i < Math.min(g.lives, 6); i++) {
    const lx = W - 7 - i * 7;
    ctx.fillRect(lx + 2, y2, 1, 1);
    ctx.fillRect(lx + 1, y2 + 1, 3, 1);
    ctx.fillRect(lx, y2 + 2, 5, 1);
  }

  // center message
  if (g.msg) {
    if (g.msg.t > 0.3 || Math.floor(g.msg.t * 20) % 2 === 0) {
      const ms = clamp(Math.floor((W * 0.92) / (g.msg.text.length * 4)), 1, 3);
      pixelText(ctx, g.msg.text, W / 2, Math.round(H * 0.38), ms, '#ffffff', 'center', '#5533cc');
      if (g.msg.sub) {
        const ss = clamp(Math.floor((W * 0.92) / (g.msg.sub.length * 4)), 1, Math.max(1, ms - 1));
        pixelText(ctx, g.msg.sub, W / 2, Math.round(H * 0.38) + ms * 7, ss, '#ffcc77', 'center');
      }
    }
  }
}

/* ----------------------------- React ------------------------------- */
function useHi() {
  const [hi, setHi] = useState(() => { try { return +localStorage.getItem('beamline-hi') || 0; } catch (e) { return 0; } });
  const save = (v) => { setHi(v); try { localStorage.setItem('beamline-hi', String(v)); } catch (e) {} };
  return [hi, save];
}

function PixelLabel({ text, px = 6, color = '#ffffff', shadow = '#5533cc' }) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current;
    const units = [...text.toUpperCase()].reduce((a, ch) => a + (FONT[ch] && FONT[ch].length === 25 ? 6 : 4), 0);
    c.width = units * 2 + 1; c.height = 11;
    const x = c.getContext('2d');
    x.clearRect(0, 0, c.width, c.height);
    pixelText(x, text, 0, 0, 2, color, 'left', shadow);
  }, [text, color, shadow]);
  return <canvas ref={ref} className="plabel" style={{ width: `min(${text.length * 4.3 * px}px, 90vw)` }} />;
}

function HoldButton({ onPress, onRelease, className, children, label }) {
  const down = (e) => { e.preventDefault(); try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {} onPress(); };
  const up = (e) => { e.preventDefault(); onRelease && onRelease(); };
  return (
    <button aria-label={label} className={className}
      onPointerDown={down} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}
      onContextMenu={(e) => e.preventDefault()}>
      {children}
    </button>
  );
}

function App() {
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const gameRef = useRef(null);
  const holds = useRef({ left: null, right: null, fire: null });
  const [mode, setMode] = useState('title'); // title | play | paused | over
  const modeRef = useRef('title');
  const [hi, saveHi] = useHi();
  const hiRef = useRef(hi);
  hiRef.current = hi;
  const [final, setFinal] = useState({ score: 0, sector: 1, newHi: false });
  const [mute, setMute] = useState(muted);

  const setM = (m) => { modeRef.current = m; setMode(m); };

  const start = () => {
    initAudio();
    sfx.bossHum(false);
    gameRef.current = newGame();
    sfx.start();
    setM('play');
  };

  // hold-to-repeat
  const press = (key) => {
    initAudio();
    const g = gameRef.current;
    if (!g || modeRef.current !== 'play') return;
    const act = { left: () => playerMove(g, -1), right: () => playerMove(g, 1), fire: () => playerFire(g) }[key];
    act();
    holds.current[key] = { t: key === 'fire' ? 0.2 : 0.26, rep: key === 'fire' ? 0.2 : 0.13, act };
  };
  const release = (key) => { holds.current[key] = null; };

  // keyboard
  useEffect(() => {
    const kd = (e) => {
      if (e.repeat) return;
      const k = e.key;
      if (modeRef.current === 'title' || modeRef.current === 'over') {
        if (k === 'Enter' || k === ' ') { e.preventDefault(); start(); }
        return;
      }
      if (k === 'p' || k === 'P' || k === 'Escape') { togglePause(); return; }
      if (k === 'ArrowLeft' || k === 'a' || k === 'A') { e.preventDefault(); press('left'); }
      else if (k === 'ArrowRight' || k === 'd' || k === 'D') { e.preventDefault(); press('right'); }
      else if (k === ' ' || k === 'z' || k === 'Z') { e.preventDefault(); press('fire'); }
      else if (k === 'ArrowUp' || k === 'x' || k === 'X' || k === 'w' || k === 'W') {
        e.preventDefault(); initAudio(); if (gameRef.current && modeRef.current === 'play') playerTorp(gameRef.current);
      }
    };
    const ku = (e) => {
      const k = e.key;
      if (k === 'ArrowLeft' || k === 'a' || k === 'A') release('left');
      else if (k === 'ArrowRight' || k === 'd' || k === 'D') release('right');
      else if (k === ' ' || k === 'z' || k === 'Z') release('fire');
    };
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); };
  }, []);

  const togglePause = () => {
    if (modeRef.current === 'play') { setM('paused'); sfx.bossHum(false); }
    else if (modeRef.current === 'paused') {
      initAudio(); setM('play');
      const g = gameRef.current; if (g && g.boss && !g.boss.dead) sfx.bossHum(true);
    }
  };

  // auto-pause when app is backgrounded
  useEffect(() => {
    const vis = () => { if (document.hidden && modeRef.current === 'play') { setM('paused'); sfx.bossHum(false); } };
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, []);

  // main loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    const low = document.createElement('canvas');
    const lctx = low.getContext('2d', { willReadFrequently: true });
    let L = null, dpr = 1, raf = 0, last = performance.now();
    let scale = 2, lw = 1, lh = 1, scan = null, vign = null;
    let demo = newGame(); demo.msg = null; demo.player.inv = 0;

    const resize = () => {
      const r = wrapRef.current.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
      canvas.style.width = r.width + 'px';
      canvas.style.height = r.height + 'px';
      scale = Math.max(2, Math.floor(Math.min(r.width, r.height) / 180));
      lw = Math.max(1, Math.ceil(r.width / scale));
      lh = Math.max(1, Math.ceil(r.height / scale));
      low.width = lw; low.height = lh;
      L = layout(lw, lh);
      const pc = document.createElement('canvas');
      const ph = Math.max(2, Math.round(scale * dpr));
      pc.width = 1; pc.height = ph;
      const pctx = pc.getContext('2d');
      pctx.fillStyle = 'rgba(0,0,0,0.38)';
      const dark = Math.max(1, Math.round(ph * 0.4));
      pctx.fillRect(0, ph - dark, 1, dark);
      scan = ctx.createPattern(pc, 'repeat');
      vign = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, Math.min(canvas.width, canvas.height) * 0.35,
        canvas.width / 2, canvas.height / 2, Math.max(canvas.width, canvas.height) * 0.75);
      vign.addColorStop(0, 'rgba(0,0,0,0)');
      vign.addColorStop(1, 'rgba(0,0,0,0.55)');
    };
    const render = (g) => {
      draw(lctx, g, L, 1);
      posterize(lctx, lw, lh);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(low, 0, 0, lw * scale * dpr, lh * scale * dpr);
      ctx.fillStyle = scan; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = vign; ctx.fillRect(0, 0, canvas.width, canvas.height);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrapRef.current);
    window.addEventListener('orientationchange', resize);

    const frame = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const m = modeRef.current;
      if (m === 'play' && gameRef.current) {
        const g = gameRef.current;
        for (const k of ['left', 'right', 'fire']) {
          const h = holds.current[k];
          if (h) { h.t -= dt; if (h.t <= 0) { h.act(); h.t = h.rep; } }
        }
        update(g, dt, L);
        if (g.mode === 'over') {
          const newHi = g.score > hiRef.current;
          if (newHi) saveHi(g.score);
          setFinal({ score: g.score, sector: g.sector, newHi });
          setM('over');
        }
        render(g);
      } else if (m === 'paused' || m === 'over') {
        if (gameRef.current) render(gameRef.current);
      } else {
        // attract-mode background: scroll the beams with drifting saucers
        demo.t += dt; demo.scroll = (demo.scroll + dt * 0.5) % 1;
        if (demo.enemies.length < 3 && Math.random() < dt) spawnSaucer(demo);
        for (const e of demo.enemies) {
          e.wob += dt * 5;
          if (e.z < e.tz) e.z += dt * 0.25;
          e.moveT -= dt;
          if (e.moveT <= 0) { e.tl = randi(0, 4); e.moveT = rand(0.8, 2); }
          e.x += Math.sign(e.tl - e.x) * Math.min(Math.abs(e.tl - e.x), dt * 2.5);
        }
        demo.player.dead = 1; // hide ship behind the title
        render(demo);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); window.removeEventListener('orientationchange', resize); };
  }, []);

  const toggleMute = () => {
    setMuted(!muted); setMute(muted); if (muted) sfx.bossHum(false);
    try { localStorage.setItem('beamline-muted', muted ? '1' : '0'); } catch (e) {}
    initAudio();
  };

  const torp = () => { initAudio(); if (gameRef.current && modeRef.current === 'play') playerTorp(gameRef.current); };

  return (
    <div className="app">
      <div className="stage" ref={wrapRef}>
        <canvas ref={canvasRef} />
        {(mode === 'play' || mode === 'paused') && (
          <div className="topbtns">
            <button className="icon" onClick={toggleMute} aria-label="Sound">{mute ? '🔇' : '🔊'}</button>
            <button className="icon" onClick={togglePause} aria-label="Pause">{mode === 'paused' ? '▶' : '❚❚'}</button>
          </div>
        )}
        {mode === 'title' && (
          <div className="overlay" onClick={start}>
            <PixelLabel text="BEAMLINE" px={9} color="#55ffff" />
            <p className="tag">Hold the five beams. Clear the sector.</p>
            <ul className="how">
              <li><b className="c">◀ ▶</b> hop between beams</li>
              <li><b className="c">FIRE</b> lasers stop saucers (hold to auto-fire)</li>
              <li><b className="o">TORP</b> 3 per sector, they destroy anything</li>
              <li>Destroy <b>15 saucers</b>, then torpedo the <b className="m">Sentinel</b></li>
              <li>Rocks and green blockers shrug off lasers: dodge them</li>
              <li>Catch the <b className="g">green orb</b> for a life (don't shoot it)</li>
              <li>A new enemy joins every other sector, up to sector 16</li>
            </ul>
            <div className="cta">TAP TO START</div>
            <div className="hi">HIGH SCORE {String(hi).padStart(6, '0')}</div>
            <div className="keys">Keyboard: ← → move · Space fire · ↑ torpedo · P pause</div>
          </div>
        )}
        {mode === 'paused' && (
          <div className="overlay" onClick={togglePause}>
            <PixelLabel text="PAUSED" px={8} />
            <div className="cta">TAP TO RESUME</div>
          </div>
        )}
        {mode === 'over' && (
          <div className="overlay">
            <PixelLabel text="GAME OVER" px={7} color="#ff5555" shadow="#550000" />
            <PixelLabel text={String(final.score).padStart(6, '0')} px={7} color="#ffffff" />
            <p className="tag">Reached sector {final.sector}</p>
            {final.newHi && <p className="newhi">NEW HIGH SCORE!</p>}
            <button className="again" onClick={start}>PLAY AGAIN</button>
            <div className="hi">HIGH SCORE {String(Math.max(hi, final.score)).padStart(6, '0')}</div>
          </div>
        )}
      </div>
      <div className="pad">
        <div className="dir">
          <HoldButton label="Left" className="btn mv" onPress={() => press('left')} onRelease={() => release('left')}>◀</HoldButton>
          <HoldButton label="Right" className="btn mv" onPress={() => press('right')} onRelease={() => release('right')}>▶</HoldButton>
        </div>
        <div className="act">
          <HoldButton label="Torpedo" className="btn torp" onPress={torp}>TORP</HoldButton>
          <HoldButton label="Fire" className="btn fire" onPress={() => press('fire')} onRelease={() => release('fire')}>FIRE</HoldButton>
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);

/* --------------------------- offline ------------------------------- */
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => {
    try { navigator.serviceWorker.register('sw.js').catch(() => {}); } catch (e) {}
  });
}

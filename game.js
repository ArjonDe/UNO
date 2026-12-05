/* =====================================================================
   game.js – Stadtbaron Lüdenscheid: Spiellogik & Oberfläche
   ---------------------------------------------------------------------
   1. Konstanten & Hilfsfunktionen
   2. Soundeffekte (Web Audio API, keine Audiodateien)
   3. Avatare (Inline-SVG) & clientseitige Bildkomprimierung (Canvas)
   4. Deck & Regel-Engine (läuft nur beim Host, autoritativ)
   5. Karten-Rendering (Inline-SVG/CSS, keine Bilddateien)
   6. App: Screens, Lobby, Spieltisch, Animationen, Modals
   7. Start
   ===================================================================== */
'use strict';

/* =====================================================================
   1. KONSTANTEN & HILFSFUNKTIONEN
   ===================================================================== */
const COLORS = ['red', 'yellow', 'green', 'blue'];
const VALUES = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'skip', 'reverse', 'draw2', 'wild', 'wild4'];
const COLOR_DE = { red: 'Rot', yellow: 'Gelb', green: 'Grün', blue: 'Blau' };
const COLOR_HEX = { red: '#ff4757', yellow: '#ffc312', green: '#20bf6b', blue: '#2e86ff' };
const VALUE_DE = { skip: 'Aussetzen', reverse: 'Richtungswechsel', draw2: '+2', wild: 'Farbwahl', wild4: '+4 Farbwahl' };
const EVENT_GAP_MS = 230;

const $ = (sel, root = document) => root.querySelector(sel);

/** Erzeugt ein Element. Text wird immer per textContent gesetzt (XSS-sicher). */
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/** Kryptografisch guter Zufall für faires Mischen. */
function randInt(n) {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] % n;
}

/** Fisher-Yates-Mischen. */
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const isNumberValue = v => /^\d$/.test(v);
const cardPoints = c => (isNumberValue(c.value) ? Number(c.value) : (c.color === 'wild' ? 50 : 20));

function cardLabel(c) {
  const v = isNumberValue(c.value) ? c.value : (VALUE_DE[c.value] || '?');
  return c.color === 'wild' ? v : `${COLOR_DE[c.color] || ''} ${v}`;
}

/** Sortierung der Hand: nach Farbe, dann nach Wert. */
function cmpCards(a, b) {
  const order = [...COLORS, 'wild'];
  return (order.indexOf(a.color) - order.indexOf(b.color)) ||
    (VALUES.indexOf(a.value) - VALUES.indexOf(b.value)) ||
    (a.id - b.id);
}

/* =====================================================================
   2. SOUNDEFFEKTE – synthetisiert mit der Web Audio API
   ===================================================================== */
const Sfx = {
  ctx: null,
  master: null,
  noiseBuf: null,
  muted: false,

  /** AudioContext erst nach einer Nutzerinteraktion erzeugen (Browser-Autoplay-Regeln). */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      this.master.connect(this.ctx.destination);
      const len = Math.floor(this.ctx.sampleRate * 0.5);
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  },

  /** Einzelner Ton mit Hüllkurve und optionalem Pitch-Slide. */
  tone(freq, at, dur, type = 'sine', vol = 0.2, slideTo = null) {
    const c = this.ctx;
    const t = c.currentTime + at;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  },

  /** Gefiltertes Rauschen (Karten-Wischen, Mischen, Aufprall). */
  noise(at, dur, freq = 2000, vol = 0.2, sweepTo = null, filterType = 'bandpass') {
    const c = this.ctx;
    const t = c.currentTime + at;
    const src = c.createBufferSource();
    const f = c.createBiquadFilter();
    const g = c.createGain();
    src.buffer = this.noiseBuf;
    f.type = filterType;
    f.Q.value = 0.9;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t);
    src.stop(t + dur + 0.05);
  },

  play(name) {
    if (this.muted) return;
    try { this.unlock(); } catch (e) { return; }
    if (!this.ctx) return;
    switch (name) {
      case 'play':
        this.noise(0, 0.14, 3200, 0.22, 700);
        this.tone(520, 0.03, 0.09, 'triangle', 0.12);
        break;
      case 'wild':
        this.noise(0, 0.14, 3200, 0.2, 700);
        [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.04 + i * 0.06, 0.18, 'triangle', 0.12));
        break;
      case 'draw':
        this.noise(0, 0.1, 1600, 0.18, 3000);
        this.tone(300, 0, 0.08, 'triangle', 0.08, 460);
        break;
      case 'penalty':
        this.tone(240, 0, 0.16, 'sawtooth', 0.07);
        this.tone(170, 0.13, 0.28, 'sawtooth', 0.07, 120);
        this.noise(0.05, 0.2, 900, 0.12);
        break;
      case 'shuffle':
        for (let i = 0; i < 7; i++) this.noise(i * 0.05, 0.06, 1800 + i * 200, 0.14);
        break;
      case 'skip':
        this.tone(460, 0, 0.12, 'square', 0.06);
        this.tone(320, 0.1, 0.2, 'square', 0.06);
        break;
      case 'reverse':
        this.tone(300, 0, 0.26, 'sine', 0.16, 640);
        this.tone(640, 0.14, 0.26, 'sine', 0.12, 300);
        break;
      case 'uno':
        [523, 659, 784].forEach(f => this.tone(f, 0, 0.45, 'triangle', 0.12));
        this.tone(1047, 0.12, 0.4, 'sine', 0.1);
        break;
      case 'catch':
        this.tone(880, 0, 0.08, 'square', 0.07);
        this.tone(660, 0.08, 0.08, 'square', 0.07);
        this.tone(440, 0.16, 0.24, 'square', 0.07);
        break;
      case 'win':
        [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(f, i * 0.11, 0.3, 'triangle', 0.13));
        [523, 784, 1047].forEach(f => this.tone(f, 0.6, 0.9, 'sine', 0.09));
        break;
      case 'lose':
        [494, 440, 392, 330].forEach((f, i) => this.tone(f, i * 0.14, 0.26, 'triangle', 0.1));
        break;
      case 'error':
        this.tone(150, 0, 0.18, 'square', 0.07);
        break;
      case 'turn':
        this.tone(880, 0, 0.16, 'sine', 0.14);
        this.tone(1320, 0.09, 0.24, 'sine', 0.11);
        break;
      case 'join':
        this.tone(660, 0, 0.1, 'sine', 0.12);
        this.tone(990, 0.08, 0.16, 'sine', 0.12);
        break;
      case 'leave':
        this.tone(520, 0, 0.14, 'triangle', 0.1, 300);
        break;
      case 'click':
        this.tone(1300, 0, 0.035, 'square', 0.035);
        break;
      case 'whoosh':
        // Ausholen der Siegerkarte: aufsteigendes Rauschen
        this.noise(0, 0.5, 400, 0.16, 2600);
        break;
      case 'slam':
        // Tiefer Bass-Thump (Tischplatte) …
        this.tone(150, 0, 0.5, 'sine', 0.95, 36);
        this.tone(75, 0, 0.4, 'triangle', 0.55, 30);
        // … plus kurzer, harter Slap-Impuls (Hand/Karte auf Holz) …
        this.noise(0, 0.045, 2400, 0.95, null, 'highpass');
        this.noise(0, 0.14, 1100, 0.7, 300, 'lowpass');
        // … und nachklingendes Holz-Scheppern
        this.noise(0.03, 0.3, 320, 0.3, 140, 'bandpass');
        this.tone(220, 0.02, 0.18, 'square', 0.05, 110);
        break;
      case 'toss':
        // Karte verlässt die Hand: kurzes Luft-Wischen
        this.noise(0, 0.16, 1400, 0.14, 4200);
        break;
      case 'land':
        // Karte landet auf dem Stapel: weicher Klatsch + kurzes Rutschen
        this.noise(0, 0.035, 2600, 0.42, null, 'highpass');
        this.noise(0.005, 0.09, 900, 0.22, 400, 'lowpass');
        this.noise(0.04, 0.12, 3000, 0.06, 1800);
        break;
      case 'riffle':
        // Casino-Riffle: viele schnelle Karten-Klicks, die sich verdichten
        for (let i = 0; i < 26; i++) {
          const t = 0.42 * Math.pow(i / 25, 0.85);
          this.noise(t, 0.022, 2800 + (i % 5) * 300, 0.13, null, 'highpass');
        }
        break;
      case 'cut':
        this.noise(0, 0.08, 1200, 0.16, 2400);
        break;
      case 'bridge':
        // Brücke/Kaskade: schnurrendes Rauschen
        for (let i = 0; i < 14; i++) this.noise(i * 0.022, 0.03, 2000 + i * 60, 0.08, null, 'highpass');
        this.noise(0, 0.36, 700, 0.08, 2200);
        break;
      case 'deal':
        // Karte wird ausgeteilt: kurzes Schnippen
        this.noise(0, 0.05, 3400, 0.12, 1600);
        this.noise(0.03, 0.025, 2200, 0.08, null, 'highpass');
        break;
      default:
        break;
    }
  }
};



/* =====================================================================
   3. AVATARE & BILD-UPLOAD
   ===================================================================== */
const AVATAR_PRESETS = [
  { bg: ['#ff8a8a', '#e8435a'], face: '#ffe0c2', ears: 'cat', eyes: 'round', mouth: 'smile' },
  { bg: ['#ffd36e', '#f59f00'], face: '#fff1d6', ears: 'bear', eyes: 'happy', mouth: 'open' },
  { bg: ['#7ee8a6', '#1fa463'], face: '#e8fff0', ears: 'bunny', eyes: 'round', mouth: 'tongue' },
  { bg: ['#7cc4ff', '#2e6fe0'], face: '#dff0ff', ears: 'antenna', eyes: 'big', mouth: 'smile' },
  { bg: ['#c59bff', '#7b3fe4'], face: '#f2e8ff', ears: 'horns', eyes: 'sleepy', mouth: 'flat' },
  { bg: ['#ff9de2', '#d63fa6'], face: '#ffe6f6', ears: 'cat', eyes: 'happy', mouth: 'open' },
  { bg: ['#9ef0ee', '#14a3a0'], face: '#e3fffe', ears: 'none', eyes: 'big', mouth: 'tongue' },
  { bg: ['#ffb38a', '#ea6a2a'], face: '#fff0e6', ears: 'bear', eyes: 'sleepy', mouth: 'smile' },
  { bg: ['#b7c4ff', '#4a5be0'], face: '#eef0ff', ears: 'antenna', eyes: 'round', mouth: 'open' },
  { bg: ['#d4f57a', '#7cb518'], face: '#f6ffe0', ears: 'horns', eyes: 'happy', mouth: 'tongue' },
  { bg: ['#ff8fb1', '#e0245e'], face: '#ffffff', ears: 'bunny', eyes: 'big', mouth: 'flat' },
  { bg: ['#a0a8c0', '#4b5370'], face: '#eef1f8', ears: 'none', eyes: 'round', mouth: 'smile' }
];

/** Baut ein kleines, freundliches Monster-Gesicht als SVG. */
function avatarSVG(p, i) {
  const ink = '#2a2440';
  const ears = {
    cat: `<path d="M17 32 L21 9 L35 22 Z" fill="${p.face}"/><path d="M63 32 L59 9 L45 22 Z" fill="${p.face}"/><path d="M21 24 L23 14 L29 21 Z" fill="#ff9fb4"/><path d="M59 24 L57 14 L51 21 Z" fill="#ff9fb4"/>`,
    bear: `<circle cx="19" cy="24" r="9" fill="${p.face}"/><circle cx="61" cy="24" r="9" fill="${p.face}"/><circle cx="19" cy="24" r="4.5" fill="#ffb3c1"/><circle cx="61" cy="24" r="4.5" fill="#ffb3c1"/>`,
    bunny: `<ellipse cx="28" cy="14" rx="6" ry="15" fill="${p.face}"/><ellipse cx="52" cy="14" rx="6" ry="15" fill="${p.face}"/><ellipse cx="28" cy="15" rx="2.6" ry="10" fill="#ffb3c1"/><ellipse cx="52" cy="15" rx="2.6" ry="10" fill="#ffb3c1"/>`,
    antenna: `<line x1="40" y1="22" x2="40" y2="8" stroke="${p.face}" stroke-width="3"/><circle cx="40" cy="7" r="4.5" fill="#fff"/>`,
    horns: `<path d="M24 27 Q16 10 28 7 Q25 17 33 22 Z" fill="#fff6d0"/><path d="M56 27 Q64 10 52 7 Q55 17 47 22 Z" fill="#fff6d0"/>`,
    none: ''
  }[p.ears] || '';
  const eyes = {
    round: `<circle cx="31" cy="43" r="4" fill="${ink}"/><circle cx="49" cy="43" r="4" fill="${ink}"/><circle cx="32.4" cy="41.6" r="1.3" fill="#fff"/><circle cx="50.4" cy="41.6" r="1.3" fill="#fff"/>`,
    happy: `<path d="M26 44 Q31 37 36 44" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"/><path d="M44 44 Q49 37 54 44" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"/>`,
    sleepy: `<path d="M26 43 Q31 47 36 43" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"/><path d="M44 43 Q49 47 54 43" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"/>`,
    big: `<circle cx="31" cy="42" r="6.5" fill="#fff" stroke="${ink}" stroke-width="1.5"/><circle cx="49" cy="42" r="6.5" fill="#fff" stroke="${ink}" stroke-width="1.5"/><circle cx="32" cy="43" r="3.2" fill="${ink}"/><circle cx="50" cy="43" r="3.2" fill="${ink}"/>`
  }[p.eyes] || '';
  const mouth = {
    smile: `<path d="M33 54 Q40 61 47 54" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"/>`,
    open: `<ellipse cx="40" cy="56" rx="6" ry="4.5" fill="${ink}"/><ellipse cx="40" cy="58" rx="3.5" ry="2" fill="#ff7a8a"/>`,
    flat: `<path d="M34 56 H46" stroke="${ink}" stroke-width="3" stroke-linecap="round"/>`,
    tongue: `<path d="M33 54 Q40 61 47 54" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"/><path d="M38 57.5 Q40 63 42 57.5 Z" fill="#ff6b81"/>`
  }[p.mouth] || '';
  const gid = `ag${i}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.bg[0]}"/><stop offset="1" stop-color="${p.bg[1]}"/></linearGradient></defs><rect width="80" height="80" fill="url(#${gid})"/>${ears}<circle cx="40" cy="47" r="24" fill="${p.face}"/><circle cx="25" cy="51" r="4" fill="#ff7a9a" opacity=".45"/><circle cx="55" cy="51" r="4" fill="#ff7a9a" opacity=".45"/>${eyes}${mouth}</svg>`;
}

const AVATAR_URLS = AVATAR_PRESETS.map((p, i) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(avatarSVG(p, i)));

/**
 * Komprimiert ein hochgeladenes Bild clientseitig auf 128×128 px (mittig
 * zugeschnitten) und liefert eine kleine JPEG-Data-URL für die Übertragung.
 * Das Bild verlässt den Browser nur per WebRTC an die Mitspieler.
 */
function compressImage(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) {
      reject(new Error('Bitte wähle eine Bilddatei aus.'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const size = 128;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#1c1a36';
        ctx.fillRect(0, 0, size, size);
        const s = Math.min(img.naturalWidth, img.naturalHeight);
        const sx = (img.naturalWidth - s) / 2;
        const sy = (img.naturalHeight - s) / 2;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, sx, sy, s, s, 0, 0, size, size);
        let quality = 0.82;
        let data = canvas.toDataURL('image/jpeg', quality);
        while (data.length > 40000 && quality > 0.35) {
          quality -= 0.1;
          data = canvas.toDataURL('image/jpeg', quality);
        }
        resolve(data);
      } catch (e) {
        reject(new Error('Das Bild konnte nicht verarbeitet werden.'));
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Das Bild konnte nicht gelesen werden.'));
    };
    img.src = url;
  });
}

/* =====================================================================
   4. DECK & REGEL-ENGINE (nur beim Host aktiv)
   ===================================================================== */

/** Vollständiges 108-Karten-Deck. */
function buildDeck() {
  const deck = [];
  let id = 0;
  for (const color of COLORS) {
    deck.push({ id: id++, color, value: '0' });
    for (let n = 1; n <= 9; n++) {
      deck.push({ id: id++, color, value: String(n) });
      deck.push({ id: id++, color, value: String(n) });
    }
    for (const v of ['skip', 'reverse', 'draw2']) {
      deck.push({ id: id++, color, value: v });
      deck.push({ id: id++, color, value: v });
    }
  }
  for (let k = 0; k < 4; k++) {
    deck.push({ id: id++, color: 'wild', value: 'wild' });
    deck.push({ id: id++, color: 'wild', value: 'wild4' });
  }
  return deck; // 4 × 25 + 8 = 108 Karten
}

const ok = () => ({ ok: true });
const fail = msg => ({ ok: false, error: msg });

/** Standard-Hausregeln (alle aus = offizielle Regeln). */
const DEFAULT_RULES = { stack2: false, stack4: false, drawUntil: false, freeWild4: false, handSize: 7 };
const HAND_SIZES = [5, 7, 10];

/** Nur bekannte Regeln mit gültigen Werten übernehmen. */
function sanitizeRules(r) {
  const src = r && typeof r === 'object' ? r : {};
  return {
    stack2: !!src.stack2,
    stack4: !!src.stack4,
    drawUntil: !!src.drawUntil,
    freeWild4: !!src.freeWild4,
    handSize: HAND_SIZES.includes(Number(src.handSize)) ? Number(src.handSize) : DEFAULT_RULES.handSize
  };
}

class Engine {
  /**
   * @param {Array<{id:string,name:string}>} players Spieler in Sitzreihenfolge
   * @param {Object} scores Gesamtpunkte (nur RAM), wird über Runden fortgeführt
   * @param {Object} rules  Hausregeln (siehe DEFAULT_RULES)
   */
  constructor(players, scores, rules) {
    this.players = players.map(p => ({ id: p.id, name: p.name, hand: [], called: false }));
    this.scores = scores;
    this.rules = sanitizeRules(rules);
    this.players.forEach(p => { if (!(p.id in this.scores)) this.scores[p.id] = 0; });
    this.gameId = Math.random().toString(36).slice(2, 10);
    this.round = 0;
    this.seq = 0;
    this.events = [];
    this.startRound();
  }

  /** Ereignisprotokoll für Animationen & Sounds bei allen Clients. */
  log(ev) {
    ev.seq = ++this.seq;
    this.events.push(ev);
    if (this.events.length > 24) this.events.shift();
  }

  get current() { return this.players[this.turn]; }
  get top() { return this.discard[this.discard.length - 1]; }
  player(id) { return this.players.find(p => p.id === id); }

  startRound() {
    this.round++;
    this.drawPile = shuffle(buildDeck());
    this.discard = [];
    this.players.forEach(p => { p.hand = []; p.called = false; });
    this.turn = (this.round - 1) % this.players.length; // Startspieler rotiert jede Runde
    // Austeilen wie am echten Tisch: reihum, beginnend beim Startspieler
    const n = this.players.length;
    for (let i = 0; i < this.rules.handSize; i++) {
      for (let k = 0; k < n; k++) this.players[(this.turn + k) % n].hand.push(this.drawPile.pop());
    }
    // Startkarte: so lange aufdecken, bis eine Zahlenkarte liegt.
    let start = this.drawPile.pop();
    while (!isNumberValue(start.value)) {
      this.drawPile.unshift(start);
      start = this.drawPile.pop();
    }
    this.discard.push(start);
    this.color = start.color;
    this.dir = 1;
    this.drawn = null;       // ID der in diesem Zug gezogenen, spielbaren Karte
    this.vulnerable = null;  // Spieler mit 1 Karte, der nicht „Letzte!“ gerufen hat
    this.pending = 0;        // aufgestapelte Strafkarten (Hausregel „Stapeln“)
    this.pendingKind = null; // 'draw2' | 'wild4' – zuletzt gestapelte Ziehkarte
    this.phase = 'playing';
    this.winnerId = null;
    this.results = null;
    this.log({ kind: 'deal', round: this.round, actor: this.current.id, handSize: this.rules.handSize });
  }

  nextIndex(steps = 1) {
    const n = this.players.length;
    return (((this.turn + this.dir * steps) % n) + n) % n;
  }

  advance(steps = 1) {
    this.turn = this.nextIndex(steps);
    this.drawn = null;
  }

  /** Zieht eine Karte; mischt bei Bedarf den Ablagestapel neu. */
  drawOne() {
    if (!this.drawPile.length) {
      if (this.discard.length <= 1) return null;
      const top = this.discard.pop();
      this.drawPile = shuffle(this.discard);
      this.discard = [top];
      this.log({ kind: 'shuffle' });
    }
    return this.drawPile.pop();
  }

  giveCards(p, n) {
    let got = 0;
    for (let i = 0; i < n; i++) {
      const c = this.drawOne();
      if (!c) break;
      p.hand.push(c);
      got++;
    }
    if (got) {
      p.called = false;
      if (this.vulnerable === p.id) this.vulnerable = null;
    }
    return got;
  }

  /** Darf diese Ziehkarte auf die aufgestapelten Strafkarten gelegt werden? */
  canStack(card) {
    if (this.pending <= 0) return false;
    if (card.value === 'draw2') return this.rules.stack2 && this.pendingKind === 'draw2';
    if (card.value === 'wild4') return this.rules.stack4; // +4 auf +2 oder +4
    return false;
  }

  /** Kann der nächste Spieler auf diese Ziehkarte überhaupt reagieren? (sonst sofort ziehen) */
  chainable(card) {
    if (card.value === 'draw2') return this.rules.stack2 || this.rules.stack4;
    if (card.value === 'wild4') return this.rules.stack4;
    return false;
  }

  /** Liefert null, wenn die Karte gespielt werden darf, sonst eine Begründung. */
  checkPlay(p, card) {
    if (this.pending > 0) {
      if (this.canStack(card)) return null;
      return `Du musst ${this.pending} Karten ziehen – oder eine passende Ziehkarte drauflegen.`;
    }
    if (this.drawn !== null && card.id !== this.drawn) return 'Nach dem Ziehen darfst du nur die gezogene Karte spielen.';
    if (card.value === 'wild4' && !this.rules.freeWild4 && p.hand.some(c => c.id !== card.id && c.color === this.color)) {
      return `+4 ist nur erlaubt, wenn du keine Karte der Farbe ${COLOR_DE[this.color]} hast.`;
    }
    if (card.color === 'wild') return null;
    if (card.color === this.color || card.value === this.top.value) return null;
    return `Passt nicht: Lege ${COLOR_DE[this.color]} oder dasselbe Symbol.`;
  }

  /** Zentrale, validierte Aktionsverarbeitung. */
  act(pid, a) {
    const p = this.player(pid);
    if (!p) return fail('Du bist nicht in diesem Spiel.');
    if (!a || typeof a.type !== 'string') return fail('Ungültige Aktion.');
    if (this.phase !== 'playing') return fail('Die Runde ist bereits beendet.');
    switch (a.type) {
      case 'play': return this.play(p, a.cardId, a.color);
      case 'draw': return this.drawAction(p);
      case 'pass': return this.pass(p);
      case 'uno': return this.callLast(p);
      case 'catch': return this.catchPlayer(p, a.target);
      default: return fail('Unbekannte Aktion.');
    }
  }

  play(p, cardId, chosen) {
    if (this.current !== p) return fail('Du bist nicht am Zug.');
    const idx = p.hand.findIndex(c => c.id === cardId);
    if (idx < 0) return fail('Diese Karte hast du nicht.');
    const card = p.hand[idx];
    const problem = this.checkPlay(p, card);
    if (problem) return fail(problem);
    if (card.color === 'wild' && !COLORS.includes(chosen)) return fail('Bitte wähle eine Farbe.');

    // Wer zieht oder spielt, beendet das „Erwischen“-Fenster eines anderen Spielers.
    if (this.vulnerable && this.vulnerable !== p.id) this.vulnerable = null;

    p.hand.splice(idx, 1);
    this.discard.push(card);
    this.color = card.color === 'wild' ? chosen : card.color;
    this.drawn = null;
    // final = letzte Karte → Clients zeigen die Slam-Animation
    this.log({ kind: 'play', actor: p.id, card: { ...card }, color: this.color, final: p.hand.length === 0 });
    if (card.color === 'wild') this.log({ kind: 'color', actor: p.id, color: this.color });
    if (p.hand.length === 1 && !p.called) this.vulnerable = p.id;

    let steps = 1;
    const n = this.players.length;
    switch (card.value) {
      case 'skip': {
        const victim = this.players[this.nextIndex(1)];
        this.log({ kind: 'skip', actor: p.id, target: victim.id });
        steps = 2;
        break;
      }
      case 'reverse':
        this.dir *= -1;
        this.log({ kind: 'reverse', actor: p.id, dir: this.dir });
        if (n === 2) steps = 2; // Bei 2 Spielern wirkt Richtungswechsel wie Aussetzen
        break;
      case 'draw2':
      case 'wild4': {
        const amount = card.value === 'draw2' ? 2 : 4;
        if (this.chainable(card)) {
          // Hausregel Stapeln: Strafe wandert weiter, der Nächste darf nachlegen
          this.pending += amount;
          this.pendingKind = card.value;
          const next = this.players[this.nextIndex(1)];
          this.log({ kind: 'stack', actor: p.id, target: next.id, total: this.pending });
        } else {
          const victim = this.players[this.nextIndex(1)];
          const got = this.giveCards(victim, amount);
          this.log({ kind: 'draw', actor: victim.id, count: got, penalty: true });
          steps = 2;
        }
        break;
      }
      default:
        break;
    }

    if (p.hand.length === 0) {
      // Offene Stapel-Strafe trifft trotzdem noch den nächsten Spieler
      if (this.pending > 0) {
        const victim = this.players[this.nextIndex(1)];
        const got = this.giveCards(victim, this.pending);
        this.log({ kind: 'draw', actor: victim.id, count: got, penalty: true });
        this.pending = 0;
        this.pendingKind = null;
      }
      this.endRound(p);
      return ok();
    }
    this.advance(steps);
    return ok();
  }

  drawAction(p) {
    if (this.current !== p) return fail('Du bist nicht am Zug.');
    if (this.drawn !== null) return fail('Du hast bereits gezogen.');
    if (this.vulnerable && this.vulnerable !== p.id) this.vulnerable = null;

    // Aufgestapelte Strafe kassieren – danach ist der Zug vorbei
    if (this.pending > 0) {
      const got = this.giveCards(p, this.pending);
      this.log({ kind: 'draw', actor: p.id, count: got, penalty: true });
      this.pending = 0;
      this.pendingKind = null;
      this.advance(1);
      return ok();
    }

    // Normal: 1 Karte – mit Hausregel „Ziehen bis passt“ so lange, bis eine passt
    const limit = this.rules.drawUntil ? 40 : 1;
    let got = 0;
    let card = null;
    for (let i = 0; i < limit; i++) {
      if (!this.giveCards(p, 1)) break;
      got++;
      card = p.hand[p.hand.length - 1];
      this.drawn = card.id;
      if (!this.checkPlay(p, card)) break;
    }
    this.log({ kind: 'draw', actor: p.id, count: got });
    if (!got) {
      this.advance(1);
      return ok();
    }
    this.drawn = card.id;
    // Ist die gezogene Karte nicht spielbar, ist der nächste Spieler dran.
    if (this.checkPlay(p, card)) this.advance(1);
    return ok();
  }

  pass(p) {
    if (this.current !== p) return fail('Du bist nicht am Zug.');
    if (this.drawn === null) return fail('Du musst zuerst eine Karte spielen oder ziehen.');
    this.log({ kind: 'pass', actor: p.id });
    this.advance(1);
    return ok();
  }

  /** „Letzte!“ ist nur mit genau einer Karte auf der Hand erlaubt. */
  callLast(p) {
    if (p.hand.length !== 1) return fail('„Letzte!“ kannst du nur rufen, wenn du genau 1 Karte hast.');
    if (p.called) return fail('Du hast bereits gerufen.');
    p.called = true;
    if (this.vulnerable === p.id) this.vulnerable = null;
    this.log({ kind: 'uno', actor: p.id });
    return ok();
  }

  catchPlayer(p, targetId) {
    const t = this.player(String(targetId || ''));
    if (!t || t === p) return fail('Ungültiges Ziel.');
    if (this.vulnerable !== t.id || t.hand.length !== 1 || t.called) return fail('Zu spät – da gibt es nichts mehr zu erwischen.');
    const got = this.giveCards(t, 2);
    this.vulnerable = null;
    this.log({ kind: 'catch', actor: p.id, target: t.id, count: got });
    return ok();
  }

  endRound(winner) {
    this.phase = 'roundOver';
    this.winnerId = winner.id;
    this.vulnerable = null;
    this.drawn = null;
    const points = this.players.reduce((sum, pl) => sum + pl.hand.reduce((s, c) => s + cardPoints(c), 0), 0);
    this.scores[winner.id] = (this.scores[winner.id] || 0) + points;
    this.results = this.players.map(pl => ({
      id: pl.id,
      name: pl.name,
      cards: pl.hand.length,
      points: pl.hand.reduce((s, c) => s + cardPoints(c), 0)
    }));
    this.log({ kind: 'win', actor: winner.id, points });
  }

  nextRound() {
    if (this.phase === 'roundOver') this.startRound();
  }

  /** Spieler verlässt das Spiel: Karten zurück ins Deck, Zugreihenfolge reparieren. */
  removePlayer(pid) {
    const idx = this.players.findIndex(p => p.id === pid);
    if (idx === -1) return this.players.length;
    const [p] = this.players.splice(idx, 1);
    delete this.scores[pid];
    this.drawPile.push(...p.hand);
    shuffle(this.drawPile);
    if (this.vulnerable === pid) this.vulnerable = null;
    const n = this.players.length;
    if (n === 0) return 0;

    if (idx < this.turn) {
      this.turn -= 1;
    } else if (idx === this.turn) {
      this.drawn = null;
      this.turn = this.dir === 1 ? idx % n : (idx - 1 + n) % n;
    }
    if (this.turn >= n) this.turn = 0;
    if (this.results) this.results = this.results.filter(r => r.id !== pid);
    this.log({ kind: 'leave', actor: pid, name: p.name });
    return n;
  }

  /** Persönliche Sicht eines Spielers – fremde Handkarten bleiben geheim. */
  view(pid) {
    const me = this.player(pid);
    const cur = this.current;
    const myTurn = this.phase === 'playing' && cur && me && cur.id === pid;
    return {
      gameId: this.gameId,
      round: this.round,
      phase: this.phase,
      rules: { ...this.rules },
      hand: me ? me.hand.map(c => ({ ...c })) : [],
      players: this.players.map(p => ({
        id: p.id,
        name: p.name,
        count: p.hand.length,
        called: p.called,
        score: this.scores[p.id] || 0
      })),
      turnId: cur ? cur.id : null,
      discardTop: this.discard.slice(-4).map(c => ({ ...c })),
      color: this.color,
      dir: this.dir,
      drawCount: this.drawPile.length,
      drawn: myTurn ? this.drawn : null,
      pending: this.pending,
      playable: myTurn ? me.hand.filter(c => !this.checkPlay(me, c)).map(c => c.id) : [],
      vulnerable: this.vulnerable,
      winnerId: this.winnerId,
      results: this.results,
      events: this.events.map(e => ({ ...e }))
    };
  }
}

/* =====================================================================
   5. KARTEN-RENDERING
   ===================================================================== */
const SYM = {
  skip: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.2" fill="none" stroke="currentColor" stroke-width="3"/><line x1="6.4" y1="17.6" x2="17.6" y2="6.4" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>',
  reverse: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8.5h13.5"/><path d="M14 4.5l4 4-4 4"/><path d="M20 15.5H6.5"/><path d="M10 11.5l-4 4 4 4"/></svg>',
  wheel: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12V2.5A9.5 9.5 0 0 1 21.5 12z" fill="#ff4757"/><path d="M12 12h9.5A9.5 9.5 0 0 1 12 21.5z" fill="#2e86ff"/><path d="M12 12v9.5A9.5 9.5 0 0 1 2.5 12z" fill="#20bf6b"/><path d="M12 12H2.5A9.5 9.5 0 0 1 12 2.5z" fill="#ffc312"/><circle cx="12" cy="12" r="3" fill="#fff"/></svg>'
};

function symbolHTML(value) {
  if (isNumberValue(value)) return `<span class="num${value === '6' || value === '9' ? ' ul' : ''}">${value}</span>`;
  switch (value) {
    case 'skip': return SYM.skip;
    case 'reverse': return SYM.reverse;
    case 'draw2': return '<span class="num plus">+2</span>';
    case 'wild4': return '<span class="num plus">+4</span>';
    case 'wild': return SYM.wheel;
    default: return '<span class="num">?</span>';
  }
}

/** Vorderseite – alle Werte werden über Whitelists geführt (keine fremden HTML-Inhalte). */
function cardFrontHTML(card) {
  const color = COLORS.includes(card.color) ? card.color : 'wild';
  const value = VALUES.includes(card.value) ? card.value : '0';
  const sym = symbolHTML(value);
  const corner = value === 'wild4' ? '<span class="num plus">+4</span>' : sym;
  return `<div class="card-face card-front c-${color} v-${value}">
    <div class="card-frame"></div>
    <span class="corner tl">${corner}</span>
    <div class="emblem"><div class="emblem-gem"></div><div class="emblem-sym">${sym}</div></div>
    <span class="corner br">${corner}</span>
    <div class="gloss"></div>
    <div class="shade"></div>
  </div>`;
}

const CARD_BACK_HTML = '<div class="card-face card-back"><div class="back-crest crest"></div><div class="back-text">STADTBARON</div><div class="gloss"></div></div>';

/** Erzeugt eine 3D-Karte mit Vorder- und Rückseite. card = null → unbekannte (verdeckte) Karte. */
function makeCard(card, faceDown = false) {
  const c = el('div', 'card' + (faceDown ? ' face-down' : ''));
  const inner = el('div', 'card-inner');
  inner.innerHTML = (card ? cardFrontHTML(card) : '<div class="card-face card-front c-wild"></div>') + CARD_BACK_HTML;
  c.appendChild(inner);
  if (card) {
    c.dataset.id = String(Number(card.id));
    c.setAttribute('aria-label', cardLabel(card));
  }
  return c;
}

/* =====================================================================
   6. APP – Oberfläche & Ablauf
   ===================================================================== */
const App = {
  profile: { name: '', avatar: AVATAR_URLS[randInt(AVATAR_URLS.length)] },
  screen: 'setup',
  view: null,
  lastSeq: 0,
  avatars: new Map(),
  lobbyPlayers: [],
  lobbyIds: new Set(),
  engine: null,      // nur Host
  scores: {},        // nur Host
  pending: false,
  pendingTimer: null,
  wildCardId: null,
  selectedId: null,
  seatEls: new Map(),
  resultShownFor: null,
  inviteLobby: null,
  busy: false,
  dealing: false,    // Misch-/Austeil-Animation läuft → Eingaben gesperrt
  dealToken: 0,
  dealCounts: null,  // sichtbare Kartenzahl der Mitspieler während des Austeilens
  queuedState: null, // während des Austeilens eingetroffener Zustand
  touch: window.matchMedia('(hover: none)').matches,

  /* ---------------- Initialisierung ---------------- */
  init() {
    Net.on({
      lobby: (players, info) => this.onLobby(players, info),
      state: v => this.onState(v),
      error: msg => this.onRemoteError(msg),
      closed: reason => this.onClosed(reason),
      status: msg => this.toast(msg, 'warn'),
      hostAction: (pid, a) => this.hostAction(pid, a),
      playerLeft: p => this.onPlayerLeft(p)
    });

    document.addEventListener('pointerdown', () => {
      if (!Sfx.muted) Sfx.unlock();
    }, { passive: true });
    window.addEventListener('resize', () => {
      this.layoutHand();
      if (this.view && this.screen === 'game') this.renderSeats(this.view);
    });

    this.initSetup();
    this.initLobby();
    this.initGame();
  },

  initSetup() {
    const grid = $('#avatar-grid');
    AVATAR_URLS.forEach((url, i) => {
      const b = el('button', 'avatar-opt');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-label', `Avatar ${i + 1}`);
      const img = el('img');
      img.src = url;
      img.alt = '';
      b.appendChild(img);
      if (url === this.profile.avatar) b.classList.add('selected');
      b.addEventListener('click', () => this.selectAvatar(b, url));
      grid.appendChild(b);
    });
    // Kachel für das eigene, hochgeladene Bild
    const up = el('button', 'avatar-opt hidden');
    up.type = 'button';
    up.id = 'upload-tile';
    up.setAttribute('aria-label', 'Eigenes Bild');
    up.appendChild(el('img'));
    grid.appendChild(up);

    $('#avatar-upload').addEventListener('change', async e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const data = await compressImage(file);
        up.querySelector('img').src = data;
        up.classList.remove('hidden');
        up.onclick = () => this.selectAvatar(up, data);
        this.selectAvatar(up, data);
        this.toast('Bild übernommen (128×128 px).', 'good');
      } catch (err) {
        this.toast(err.message, 'error');
      }
    });

    $('#btn-create').addEventListener('click', () => this.create());
    $('#btn-join').addEventListener('click', () => this.join());
    $('#name-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') (this.inviteLobby ? this.join() : this.create());
    });
    const lobbyInput = $('#lobby-input');
    lobbyInput.addEventListener('input', () => { lobbyInput.value = Net.normalizeLobbyId(lobbyInput.value); });
    lobbyInput.addEventListener('keydown', e => { if (e.key === 'Enter') this.join(); });

    // Einladungslink: ?lobby=ABC123
    const param = new URLSearchParams(location.search).get('lobby');
    const id = Net.normalizeLobbyId(param);
    if (id.length === 6) {
      this.inviteLobby = id;
      lobbyInput.value = id;
      $('#invite-code').textContent = id;
      $('#invite-banner').classList.remove('hidden');
      const join = $('#btn-join');
      join.classList.add('btn-primary');
      join.textContent = `Lobby ${id} beitreten`;
      const create = $('#btn-create');
      create.classList.remove('btn-primary');
      create.classList.add('btn-ghost');
      create.textContent = 'Stattdessen eigene Lobby erstellen';
    }
    setTimeout(() => $('#name-input').focus(), 300);
  },

  initLobby() {
    $('#btn-copy-code').addEventListener('click', () => this.copy(Net.lobbyId, 'Lobby-ID kopiert!'));
    $('#btn-copy-link').addEventListener('click', () => this.copy(Net.inviteLink(), 'Einladungslink kopiert!', $('#invite-link')));
    if (navigator.share) {
      const share = $('#btn-share-link');
      share.classList.remove('hidden');
      share.addEventListener('click', () => {
        navigator.share({ title: 'Stadtbaron Lüdenscheid – spiel mit!', text: `Tritt meiner Stadtbaron-Lobby ${Net.lobbyId} bei:`, url: Net.inviteLink() }).catch(() => {});
      });
    }
    $('#btn-start').addEventListener('click', () => this.startGame());
    document.querySelectorAll('#house-rules [data-rule]').forEach(inp => {
      inp.addEventListener('change', () => this.onRuleChange());
    });
    $('#btn-leave-lobby').addEventListener('click', () => this.leave(false));
  },

  initGame() {
    const drawPile = $('#draw-pile');
    drawPile.addEventListener('click', () => this.tryDraw());
    drawPile.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') this.tryDraw(); });
    $('#btn-draw').addEventListener('click', () => this.tryDraw());
    $('#btn-pass').addEventListener('click', () => this.send({ type: 'pass' }));
    $('#btn-uno').addEventListener('click', () => this.send({ type: 'uno' }));
    $('#btn-mute').addEventListener('click', () => {
      Sfx.muted = !Sfx.muted;
      $('#btn-mute').classList.toggle('muted', Sfx.muted);
      $('#btn-mute').setAttribute('aria-label', Sfx.muted ? 'Ton an' : 'Ton aus');
    });
    $('#btn-leave').addEventListener('click', () => this.leave(true));

    document.querySelectorAll('#modal-color .color-btn').forEach(b => {
      b.addEventListener('click', () => {
        const color = b.dataset.color;
        this.hideModal('#modal-color');
        if (this.wildCardId !== null) this.send({ type: 'play', cardId: this.wildCardId, color });
        this.wildCardId = null;
      });
    });
    $('#color-cancel').addEventListener('click', () => {
      this.wildCardId = null;
      this.hideModal('#modal-color');
    });
  },

  /* ---------------- Setup ---------------- */
  selectAvatar(btn, url) {
    document.querySelectorAll('.avatar-opt').forEach(b => {
      b.classList.toggle('selected', b === btn);
      b.setAttribute('aria-checked', b === btn ? 'true' : 'false');
    });
    this.profile.avatar = url;
    Sfx.play('click');
  },

  readProfile() {
    const input = $('#name-input');
    const name = input.value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
    if (!name) {
      input.classList.remove('shake');
      void input.offsetWidth;
      input.classList.add('shake');
      input.focus();
      this.toast('Bitte gib zuerst deinen Namen ein.', 'warn');
      Sfx.play('error');
      return null;
    }
    this.profile.name = name;
    return { name, avatar: this.profile.avatar };
  },

  setBusy(busy, text = '') {
    this.busy = busy;
    $('#btn-create').disabled = busy;
    $('#btn-join').disabled = busy;
    $('#setup-status').textContent = text;
  },

  create() {
    if (this.busy) return;
    const p = this.readProfile();
    if (!p) return;
    this.setBusy(true, 'Lobby wird erstellt …');
    Net.createLobby(p)
      .then(() => {
        this.setBusy(false);
        Net.setRules(DEFAULT_RULES);
      })
      .catch(err => {
        this.setBusy(false);
        this.toast(err.message, 'error');
        Sfx.play('error');
      });
  },

  join() {
    if (this.busy) return;
    const p = this.readProfile();
    if (!p) return;
    const id = Net.normalizeLobbyId($('#lobby-input').value);
    if (id.length !== 6) {
      this.toast('Bitte gib eine gültige Lobby-ID (6 Zeichen) ein.', 'warn');
      $('#lobby-input').focus();
      Sfx.play('error');
      return;
    }
    this.setBusy(true, `Verbinde mit Lobby ${id} …`);
    Net.joinLobby(id, p)
      .then(() => this.setBusy(false))
      .catch(err => {
        this.setBusy(false);
        this.toast(err.message, 'error');
        Sfx.play('error');
      });
  },

  /* ---------------- Screens & Modals ---------------- */
  showScreen(name) {
    if (this.screen === name) return;
    this.screen = name;
    ['setup', 'lobby', 'game'].forEach(s => $(`#screen-${s}`).classList.toggle('active', s === name));
    if (name === 'game') requestAnimationFrame(() => this.layoutHand());
  },

  showModal(sel) { $(sel).classList.remove('hidden'); },
  hideModal(sel) { $(sel).classList.add('hidden'); },

  showInfo(title, text, onOk) {
    $('#info-title').textContent = title;
    $('#info-text').textContent = text;
    this.showModal('#modal-info');
    $('#info-ok').onclick = () => {
      this.hideModal('#modal-info');
      if (onOk) onOk();
    };
  },

  toast(msg, type = 'info', color = null) {
    const box = $('#toasts');
    const t = el('div', `toast toast-${type}`);
    if (color && COLOR_HEX[color]) {
      const dot = el('span', 'dot');
      dot.style.background = COLOR_HEX[color];
      dot.style.boxShadow = `0 0 10px ${COLOR_HEX[color]}`;
      t.appendChild(dot);
    }
    t.appendChild(document.createTextNode(msg));
    box.appendChild(t);
    while (box.children.length > 4) box.firstElementChild.remove();
    setTimeout(() => {
      t.classList.add('out');
      setTimeout(() => t.remove(), 320);
    }, 3000);
  },

  copy(text, okMsg, input) {
    const done = () => { this.toast(okMsg, 'good'); Sfx.play('click'); };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done).catch(() => this.copyFallback(text, done, input));
    } else {
      this.copyFallback(text, done, input);
    }
  },

  copyFallback(text, done, input) {
    const field = input || el('input');
    if (!input) {
      field.value = text;
      document.body.appendChild(field);
    }
    field.select();
    try {
      document.execCommand('copy');
      done();
    } catch (e) {
      this.toast('Kopieren nicht möglich – bitte manuell markieren.', 'warn');
    }
    if (!input) field.remove();
  },

  avatarOf(id) {
    const a = this.avatars.get(id);
    if (a) return a;
    let h = 0;
    for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return AVATAR_URLS[h % AVATAR_URLS.length];
  },

  /* ---------------- Lobby ---------------- */
  onLobby(players, info) {
    this.lobbyPlayers = players;
    players.forEach(p => { if (p.avatar) this.avatars.set(p.id, p.avatar); });

    // Beitritte/Abgänge im Warteraum melden
    const ids = new Set(players.map(p => p.id));
    if (this.screen === 'lobby' && !info.inGame) {
      players.forEach(p => {
        if (!this.lobbyIds.has(p.id) && p.id !== Net.myId) {
          this.toast(`${p.name} ist beigetreten.`, 'good');
          Sfx.play('join');
        }
      });
      if ([...this.lobbyIds].some(id => !ids.has(id))) Sfx.play('leave');
    }
    this.lobbyIds = ids;

    if (!info.inGame) {
      if (this.screen === 'game') {
        this.view = null;
        this.clearTable();
        this.hideModal('#modal-result');
        this.hideModal('#modal-color');
      }
      this.showScreen('lobby');
      this.renderLobby();
    } else if (this.screen === 'game' && this.view) {
      this.renderGame();
    }
  },

  renderLobby() {
    const players = this.lobbyPlayers;
    $('#lobby-code').textContent = Net.lobbyId || '';
    $('#invite-link').value = Net.inviteLink();
    const list = $('#lobby-players');
    list.textContent = '';
    for (let i = 0; i < Net.MAX_PLAYERS; i++) {
      const p = players[i];
      const li = el('li', 'lobby-slot' + (p ? ' filled' : ''));
      if (p) {
        const img = el('img');
        img.src = this.avatarOf(p.id);
        img.alt = '';
        li.append(img, el('span', 'lp-name', p.name));
        if (p.isHost) li.append(el('span', 'tag', 'Host'));
        if (p.id === Net.myId) li.append(el('span', 'tag tag-me', 'Du'));
      } else {
        li.append(el('span', 'lp-empty', 'Freier Platz …'));
      }
      list.appendChild(li);
    }
    const start = $('#btn-start');
    start.classList.toggle('hidden', !Net.isHost);
    start.disabled = players.length < 2;
    $('#lobby-hint').textContent = Net.isHost
      ? (players.length < 2 ? 'Teile den Link oder die ID – ab 2 Spielern kannst du starten.' : `${players.length} Spieler bereit – los geht’s!`)
      : 'Warte, bis der Host das Spiel startet …';
    this.renderRules(Net.rules);
  },

  /** Hausregeln anzeigen – nur der Host darf sie ändern. */
  renderRules(raw) {
    const rules = sanitizeRules(raw);
    document.querySelectorAll('#house-rules [data-rule]').forEach(inp => {
      const key = inp.dataset.rule;
      if (inp.type === 'checkbox') inp.checked = !!rules[key];
      else inp.value = String(rules[key]);
      inp.disabled = !Net.isHost;
    });
    $('#house-rules').classList.toggle('readonly', !Net.isHost);
    $('#rules-note').textContent = Net.isHost
      ? 'Du bist Host: Wähle, mit welchen Regeln gespielt wird.'
      : 'Der Host legt die Hausregeln fest.';
  },

  onRuleChange() {
    if (!Net.isHost) return;
    const r = {};
    document.querySelectorAll('#house-rules [data-rule]').forEach(inp => {
      r[inp.dataset.rule] = inp.type === 'checkbox' ? inp.checked : Number(inp.value);
    });
    Net.setRules(sanitizeRules(r));
    Sfx.play('click');
  },

  startGame() {
    if (!Net.isHost) return;
    const players = Net.players;
    if (players.length < 2) return;
    this.scores = {};
    this.engine = new Engine(players.map(p => ({ id: p.id, name: p.name })), this.scores, sanitizeRules(Net.rules));
    Net.setInGame(true);
    this.sync();
  },

  leave(confirmFirst) {
    if (confirmFirst) {
      const msg = Net.isHost
        ? 'Spiel wirklich verlassen? Als Host beendest du damit die Lobby für alle.'
        : 'Spiel wirklich verlassen?';
      if (!window.confirm(msg)) return;
    }
    Net.leave();
    this.resetToSetup();
  },

  onClosed(reason) {
    this.resetToSetup();
    Sfx.play('leave');
    this.showInfo('Verbindung beendet', reason);
  },

  resetToSetup() {
    this.engine = null;
    this.view = null;
    this.lobbyIds = new Set();
    this.clearTable();
    ['#modal-color', '#modal-result'].forEach(s => this.hideModal(s));
    this.showScreen('setup');
    this.setBusy(false);
  },

  clearTable() {
    this.abortDeal();
    this.seatEls.forEach(s => s.remove());
    this.seatEls.clear();
    $('#hand').textContent = '';
    $('#discard-stack').textContent = '';
    $('#discard-stack').dataset.key = '';
    $('#draw-pile').textContent = '';
    $('#draw-pile').dataset.layers = '';
    this.lastSeq = 0;
    this.resultShownFor = null;
    this.selectedId = null;
  },

  /* ---------------- Host-Logik ---------------- */
  sync() {
    if (!this.engine) return;
    const engine = this.engine;
    Net.syncState(engine.players.map(p => p.id), id => engine.view(id));
  },

  /** Host verarbeitet und validiert jede Aktion (auch die eigenen). */
  hostAction(pid, raw) {
    if (!this.engine || !raw || typeof raw !== 'object') return;
    const a = {
      type: String(raw.type || ''),
      cardId: Number(raw.cardId),
      color: String(raw.color || ''),
      target: String(raw.target || '')
    };
    if (a.type === 'nextRound' || a.type === 'toLobby') {
      if (pid !== Net.myId) return;
      if (a.type === 'nextRound') {
        this.engine.nextRound();
        this.sync();
      } else {
        this.engine = null;
        Net.setInGame(false);
      }
      return;
    }
    const res = this.engine.act(pid, a);
    if (!res.ok) Net.sendError(pid, res.error);
    else this.sync();
  },

  onPlayerLeft(p) {
    if (!this.engine) return;
    const remaining = this.engine.removePlayer(p.id);
    if (remaining < 2) {
      this.engine = null;
      Net.setInGame(false);
      this.toast('Zu wenige Spieler – zurück im Warteraum.', 'warn');
    } else {
      this.sync();
    }
  },

  /* ---------------- Aktionen senden ---------------- */
  send(action) {
    if (this.dealing) return;
    if (this.pending && action.type !== 'uno' && action.type !== 'catch') return;
    this.pending = true;
    clearTimeout(this.pendingTimer);
    this.pendingTimer = setTimeout(() => { this.pending = false; }, 2500);
    Net.sendAction(action);
  },

  onRemoteError(msg) {
    this.pending = false;
    this.toast(msg, 'error');
    Sfx.play('error');
  },

  tryDraw() {
    const v = this.view;
    if (!v || v.phase !== 'playing' || this.dealing) return;
    if (v.turnId !== Net.myId) {
      this.toast('Du bist nicht am Zug.', 'warn');
      Sfx.play('error');
      return;
    }
    if (v.drawn !== null) {
      this.toast('Du hast bereits gezogen – spiele die Karte oder behalte sie.', 'warn');
      return;
    }
    this.send({ type: 'draw' });
  },

  onHandCardClick(id) {
    const v = this.view;
    if (!v || v.phase !== 'playing' || this.dealing) return;
    const cardEl = $(`#hand .card[data-id="${id}"]`);
    if (v.turnId !== Net.myId) {
      if (this.touch) { this.selectedId = this.selectedId === id ? null : id; this.updateSelection(); return; }
      this.toast('Du bist nicht am Zug.', 'warn');
      Sfx.play('error');
      return;
    }
    const card = v.hand.find(c => c.id === id);
    if (!card) return;
    if (!v.playable.includes(id)) {
      this.toast(this.explainInvalid(card), 'warn');
      Sfx.play('error');
      if (cardEl) {
        cardEl.classList.remove('wiggle');
        void cardEl.offsetWidth;
        cardEl.classList.add('wiggle');
      }
      return;
    }
    // Touch: erstes Tippen hebt die Karte an, zweites Tippen spielt sie.
    if (this.touch && this.selectedId !== id) {
      this.selectedId = id;
      this.updateSelection();
      Sfx.play('click');
      return;
    }
    this.selectedId = null;
    this.updateSelection();
    if (card.color === 'wild') {
      this.wildCardId = id;
      this.showModal('#modal-color');
      return;
    }
    this.send({ type: 'play', cardId: id });
  },

  explainInvalid(card) {
    const v = this.view;
    if (v.pending > 0) return `Du musst ${v.pending} Karten ziehen – oder eine passende Ziehkarte drauflegen.`;
    if (v.drawn !== null && card.id !== v.drawn) return 'Nach dem Ziehen darfst du nur die gezogene Karte spielen.';
    if (card.value === 'wild4' && !(v.rules && v.rules.freeWild4)) return `+4 ist nur erlaubt, wenn du keine Karte der Farbe ${COLOR_DE[v.color]} hast.`;
    return `Passt nicht: Lege ${COLOR_DE[v.color] || ''} oder dasselbe Symbol.`;
  },

  updateSelection() {
    document.querySelectorAll('#hand .card').forEach(c => c.classList.toggle('selected', Number(c.dataset.id) === this.selectedId));
  },

  /* ---------------- Zustand empfangen ---------------- */
  onState(v) {
    this.pending = false;
    clearTimeout(this.pendingTimer);
    if (!v || !Array.isArray(v.players) || !Array.isArray(v.hand)) return;
    v.events = Array.isArray(v.events) ? v.events : [];
    v.playable = Array.isArray(v.playable) ? v.playable : [];
    v.discardTop = Array.isArray(v.discardTop) ? v.discardTop : [];
    v.pending = Math.max(0, Number(v.pending) || 0);

    // Während Mischen & Austeilen wird nichts dazwischengezeichnet – der neueste Zustand wartet.
    if (this.dealing) {
      this.queuedState = v;
      return;
    }

    const prev = this.view;
    const sameGame = prev && prev.gameId === v.gameId;
    const sameRound = sameGame && prev.round === v.round;
    if (!sameGame) this.lastSeq = 0;
    if (!sameRound) {
      $('#hand').textContent = '';
      this.selectedId = null;
    }

    let fresh = v.events.filter(e => e && e.seq > this.lastSeq);
    if (!sameGame) fresh = fresh.filter(e => e.kind === 'deal').slice(-1);

    // Positionen eigener ausgespielter Karten merken, bevor sie aus der Hand verschwinden
    const handRects = new Map();
    fresh.forEach(e => {
      if (e.kind === 'play' && e.actor === Net.myId && e.card) {
        const c = $(`#hand .card[data-id="${Number(e.card.id)}"]`);
        if (c) handRects.set(e.card.id, c.getBoundingClientRect());
      }
    });

    const wasMyTurn = !!(prev && sameRound && prev.phase === 'playing' && prev.turnId === Net.myId);
    const prevHand = sameRound ? new Set(prev.hand.map(c => c.id)) : null;
    this.view = v;
    if (v.events.length) this.lastSeq = Math.max(this.lastSeq, ...v.events.map(e => e.seq || 0));

    // Neue Runde: erst mischen, dann austeilen (nur wenn seit dem Austeilen noch nichts passiert ist)
    const dealEv = !sameRound && fresh.length && fresh[fresh.length - 1].kind === 'deal' ? fresh[fresh.length - 1] : null;
    const animateDeal = !!dealEv && v.phase === 'playing' && v.hand.length === Number(dealEv.handSize)
      && v.players.every(p => p.count === Number(dealEv.handSize));
    if (animateDeal) {
      this.dealing = true;
      this.dealCounts = new Map(v.players.map(p => [p.id, 0]));
    }

    this.showScreen('game');
    try {
      this.renderGame(prevHand);
    } catch (e) {
      this.toast('Darstellungsfehler – Zustand wird beim nächsten Zug aktualisiert.', 'error');
    }

    if (animateDeal) {
      this.hideModal('#modal-result');
      this.dealSequence(v, dealEv);
      return;
    }

    fresh.forEach((e, i) => setTimeout(() => this.playEvent(e, handRects), i * EVENT_GAP_MS));

    const myTurn = v.phase === 'playing' && v.turnId === Net.myId;
    if (myTurn && !wasMyTurn) setTimeout(() => this.showTurnBanner(), fresh.length * EVENT_GAP_MS + 250);

    if (v.phase === 'roundOver') {
      // Sieger-Overlay erst nach der Slam-Animation (Start des Events + 1,1 s Animation)
      const finalIdx = fresh.findIndex(e => e.kind === 'play' && e.final);
      const hasWin = fresh.some(e => e.kind === 'win');
      const delay = finalIdx >= 0 ? finalIdx * EVENT_GAP_MS + 1250 : (hasWin ? 600 : 0);
      setTimeout(() => this.showResults(), delay);
    } else {
      this.hideModal('#modal-result');
    }
  },

  /* ---------------- Rendering ---------------- */
  renderGame(prevHand = undefined) {
    const v = this.view;
    if (!v) return;
    const me = Net.myId;
    const myTurn = v.phase === 'playing' && v.turnId === me;
    const cur = v.players.find(p => p.id === v.turnId);

    $('#tb-code').textContent = Net.lobbyId || '';
    $('#tb-round').textContent = `Runde ${v.round}`;
    $('#tb-status').textContent = v.phase !== 'playing'
      ? 'Runde beendet'
      : this.dealing ? 'Es wird ausgeteilt …' : (myTurn ? 'Du bist am Zug!' : `${cur ? cur.name : '…'} ist am Zug`);

    this.renderSeats(v);
    this.renderMe(v, myTurn, cur);
    this.renderPiles(v, myTurn);
    this.renderHand(v, myTurn, prevHand);
    this.renderButtons(v, myTurn);
  },

  renderSeats(v) {
    const meIdx = v.players.findIndex(p => p.id === Net.myId);
    const others = [];
    for (let k = 1; k < v.players.length; k++) others.push(v.players[(Math.max(meIdx, 0) + k) % v.players.length]);
    const ids = new Set(others.map(o => o.id));
    for (const [id, seat] of this.seatEls) {
      if (!ids.has(id)) {
        seat.remove();
        this.seatEls.delete(id);
      }
    }
    const n = others.length;
    others.forEach((p, i) => {
      let seat = this.seatEls.get(p.id);
      if (!seat) {
        seat = this.createSeat(p.id);
        this.seatEls.set(p.id, seat);
        $('#seats').appendChild(seat);
      }
      // Sitzverteilung im Uhrzeigersinn: links → oben → rechts.
      // Auf schmalen (Hochformat-)Bildschirmen rücken die Sitze stärker nach oben.
      const range = window.innerWidth < 760 ? 120 : 150;
      const angle = n === 1 ? 90 : 90 + range / 2 - (range * i) / (n - 1);
      const rad = (angle * Math.PI) / 180;
      // clamp() hält die Sitze immer vollständig im sichtbaren Bereich
      seat.style.left = `clamp(calc(var(--seat-w) / 2 + 4px), ${50 + 44 * Math.cos(rad)}%, calc(100% - var(--seat-w) / 2 - 4px))`;
      seat.style.top = `${56 - 42 * Math.sin(rad)}%`;

      seat.classList.toggle('active', v.phase === 'playing' && v.turnId === p.id);
      seat.classList.toggle('called', !!p.called && p.count <= 2);
      const img = seat.querySelector('.avatar-wrap img');
      const src = this.avatarOf(p.id);
      if (img.getAttribute('src') !== src) img.src = src;
      seat.querySelector('.seat-name').textContent = p.name;
      seat.querySelector('.seat-score').textContent = `★ ${p.score}`;
      seat.querySelector('.btn-catch').classList.toggle('hidden', !(v.phase === 'playing' && v.vulnerable === p.id));

      // Während des Austeilens zeigt der Fächer nur die bereits zugeworfenen Karten
      const shown = this.dealCounts ? (this.dealCounts.get(p.id) || 0) : p.count;
      seat.querySelector('.seat-count').textContent = shown === 1 ? '1 Karte' : `${shown} Karten`;
      const fan = seat.querySelector('.seat-cards');
      if (fan.dataset.count !== String(shown)) {
        fan.dataset.count = String(shown);
        fan.textContent = '';
        const m = Math.min(shown, 12);
        for (let j = 0; j < m; j++) {
          const t = m > 1 ? j / (m - 1) - 0.5 : 0;
          const mini = el('div', 'mini-back');
          mini.style.setProperty('--r', `${t * Math.min(70, m * 9)}deg`);
          mini.style.setProperty('--x', `${t * m * 2.2}px`);
          fan.appendChild(mini);
        }
      }
    });
  },

  createSeat(id) {
    const seat = el('div', 'seat');
    seat.dataset.id = id;
    seat.appendChild(el('div', 'seat-floor'));
    const wrap = el('div', 'avatar-wrap');
    const img = el('img');
    img.alt = '';
    wrap.appendChild(img);
    seat.appendChild(wrap);
    seat.appendChild(el('div', 'seat-badge', 'LETZTE!'));
    seat.appendChild(el('div', 'seat-name'));
    const meta = el('div', 'seat-meta');
    meta.append(el('span', 'seat-count'), el('span', 'seat-score'));
    seat.appendChild(meta);
    seat.appendChild(el('div', 'seat-cards'));
    const catchBtn = el('button', 'btn btn-catch hidden', 'Erwischt! +2');
    catchBtn.type = 'button';
    catchBtn.addEventListener('click', () => this.send({ type: 'catch', target: id }));
    seat.appendChild(catchBtn);
    return seat;
  },

  renderMe(v, myTurn, cur) {
    const meP = v.players.find(p => p.id === Net.myId);
    const img = $('#me-avatar');
    const src = this.avatarOf(Net.myId);
    if (img.getAttribute('src') !== src) img.src = src;
    $('#me-name').textContent = meP ? meP.name : this.profile.name;
    $('#me-score').textContent = meP ? `★ ${meP.score}` : '';
    $('#me-panel').classList.toggle('active', myTurn);
    let hint = '';
    if (v.phase !== 'playing') hint = 'Runde beendet';
    else if (this.dealing) hint = 'Der Dealer teilt aus …';
    else if (myTurn && v.pending > 0) hint = `+${v.pending}: Ziehkarte drauflegen oder ziehen`;
    else if (myTurn) hint = v.drawn !== null ? 'Gezogene Karte spielen oder behalten' : 'Passende Karte spielen oder ziehen';
    else hint = `Warte auf ${cur ? cur.name : '…'}`;
    $('#turn-hint').textContent = hint;
  },

  renderPiles(v, myTurn) {
    const dp = $('#draw-pile');
    const layers = v.drawCount > 0 ? Math.max(1, Math.min(6, Math.ceil(v.drawCount / 14))) : 0;
    if (dp.dataset.layers !== String(layers)) {
      dp.textContent = '';
      for (let i = 0; i < layers; i++) {
        const c = makeCard(null, true);
        c.style.setProperty('--i', i);
        dp.appendChild(c);
      }
      dp.dataset.layers = String(layers);
    }
    $('#draw-count').textContent = String(Number(v.drawCount) || 0);
    dp.classList.toggle('can-draw', myTurn && v.drawn === null && !this.dealing);

    // Aufgestapelte Strafkarten (Hausregel „Stapeln“)
    const badge = $('#pending-badge');
    const pend = v.phase === 'playing' ? v.pending : 0;
    badge.classList.toggle('hidden', !pend);
    if (pend) badge.textContent = `+${pend}`;

    const stack = $('#discard-stack');
    const key = v.discardTop.map(c => c.id).join(',');
    if (stack.dataset.key !== key) {
      stack.textContent = '';
      v.discardTop.forEach((c, i) => {
        const ce = makeCard(c);
        ce.style.setProperty('--rot', `${((Number(c.id) * 47) % 31) - 15}deg`);
        ce.style.setProperty('--i', i);
        stack.appendChild(ce);
      });
      stack.dataset.key = key;
    }
    const hex = COLOR_HEX[v.color] || '#ffffff';
    $('#discard-pile').style.setProperty('--cur', hex);
    $('#color-dot').style.setProperty('--cur', hex);
    $('#color-label').textContent = COLOR_DE[v.color] || '';
    $('#direction-ring').classList.toggle('ccw', v.dir === -1);
  },

  renderHand(v, myTurn, prevHand) {
    const hand = $('#hand');
    hand.classList.toggle('my-turn', myTurn);
    const cards = [...v.hand].filter(c => c && Number.isInteger(c.id)).sort(cmpCards);
    const playable = new Set(v.playable);
    const existing = new Map([...hand.querySelectorAll('.card')].map(c => [Number(c.dataset.id), c]));
    const keep = new Set(cards.map(c => c.id));
    existing.forEach((c, id) => { if (!keep.has(id)) c.remove(); });

    const fullDeal = prevHand === null;
    let newCount = 0;
    cards.forEach((card, i) => {
      let c = existing.get(card.id);
      if (!c) {
        c = makeCard(card);
        this.bindHandCard(c, card.id);
        if (fullDeal && this.dealing) {
          // wird erst sichtbar, wenn der Dealer sie zugeworfen hat
          c.classList.add('undealt');
        } else if (fullDeal || (prevHand && !prevHand.has(card.id))) {
          const delay = fullDeal ? newCount * 80 : 380 + newCount * 110;
          newCount++;
          c.classList.add('flip-in');
          c.style.setProperty('--delay', `${delay}ms`);
          c.addEventListener('animationend', e => {
            if (e.animationName === 'flipIn') c.classList.remove('flip-in');
          });
        }
      }
      if (hand.children[i] !== c) hand.insertBefore(c, hand.children[i] || null);
      c.classList.toggle('playable', myTurn && playable.has(card.id));
      c.classList.toggle('dim', myTurn && !playable.has(card.id));
      c.classList.toggle('drawn', myTurn && v.drawn === card.id);
    });
    if (!keep.has(this.selectedId)) this.selectedId = null;
    this.updateSelection();
    this.layoutHand();
  },

  bindHandCard(c, id) {
    // 3D-Neigung zur Maus + mitwandernder Glanzpunkt
    c.addEventListener('mousemove', e => {
      const r = c.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width - 0.5;
      const py = (e.clientY - r.top) / r.height - 0.5;
      c.style.setProperty('--ry', `${px * 24}deg`);
      c.style.setProperty('--rx', `${-py * 18}deg`);
      c.style.setProperty('--mx', `${(px + 0.5) * 100}%`);
      c.style.setProperty('--my', `${(py + 0.5) * 100}%`);
    });
    c.addEventListener('mouseleave', () => {
      c.style.setProperty('--ry', '0deg');
      c.style.setProperty('--rx', '0deg');
    });
    c.addEventListener('click', () => this.onHandCardClick(id));
  },

  /** Fächerförmige Anordnung der Handkarten. */
  layoutHand() {
    const hand = $('#hand');
    const cards = [...hand.children];
    const n = cards.length;
    if (!n) return;
    const cw = parseFloat(getComputedStyle(hand).getPropertyValue('--cw')) || 92;
    const width = hand.clientWidth || window.innerWidth;
    // Platz für die Rotation der äußeren Karten einplanen, damit nichts abgeschnitten wird
    const step = n > 1 ? Math.min(cw * 0.72, Math.max(4, (width - cw * 1.7) / (n - 1))) : 0;
    const spread = Math.min(42, n * 4.5);
    const lift = Math.min(28, n * 3);
    cards.forEach((c, i) => {
      const t = n > 1 ? i / (n - 1) - 0.5 : 0;
      c.style.setProperty('--x', `${(i - (n - 1) / 2) * step}px`);
      // Bogenform: die mittleren Karten liegen höher als die äußeren
      c.style.setProperty('--y', `${(4 * t * t - 1) * lift}px`);
      c.style.setProperty('--r', `${t * spread}deg`);
      c.style.zIndex = String(i + 1);
    });
  },

  renderButtons(v, myTurn) {
    const meP = v.players.find(p => p.id === Net.myId);
    const draw = $('#btn-draw');
    draw.disabled = !(myTurn && v.drawn === null) || this.dealing;
    draw.textContent = myTurn && v.pending > 0 ? `+${v.pending} ziehen` : 'Karte ziehen';
    draw.classList.toggle('btn-danger', myTurn && v.pending > 0);
    $('#btn-pass').classList.toggle('hidden', !(myTurn && v.drawn !== null));
    // „LETZTE!“ nur mit genau einer Karte auf der Hand
    const canCall = v.phase === 'playing' && !this.dealing && !!meP && meP.count === 1 && !meP.called;
    const call = $('#btn-uno');
    call.disabled = !canCall;
    call.classList.toggle('urgent', canCall);
  },

  /* ---------------- Ereignisse: Animationen & Sounds ---------------- */
  nameOf(id) {
    if (id === Net.myId) return 'Du';
    const p = (this.view && this.view.players.find(x => x.id === id)) || this.lobbyPlayers.find(x => x.id === id);
    return p ? p.name : 'Jemand';
  },

  seatRect(id) {
    if (id === Net.myId) return $('#me-wrap').getBoundingClientRect();
    const seat = this.seatEls.get(id);
    return seat ? seat.querySelector('.avatar-wrap').getBoundingClientRect() : null;
  },

  handTargetRect() {
    const r = $('#hand').getBoundingClientRect();
    const cw = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--cw')) || 92;
    return { left: r.left + r.width / 2 - cw / 2, top: r.bottom - cw * 1.5 - 12, width: cw, height: cw * 1.5 };
  },

  playEvent(e, handRects) {
    if (!this.view) return;
    const me = Net.myId;
    const isMe = e.actor === me;
    switch (e.kind) {
      case 'deal':
        Sfx.play('shuffle');
        this.toast(`Runde ${e.round}: ${isMe ? 'Du beginnst' : `${this.nameOf(e.actor)} beginnt`}!`, 'good');
        break;

      case 'play': {
        if (!e.card) break;
        if (e.final) {
          this.slam(e);
          break;
        }
        if (e.card.color === 'wild') Sfx.play('wild');
        const fromEl = isMe ? null : this.seatEls.get(e.actor);
        const from = isMe ? handRects.get(e.card.id) : this.seatRect(e.actor);
        const top = $('#discard-stack').lastElementChild;
        const isTop = top && Number(top.dataset.id) === Number(e.card.id);
        if (from && isTop) top.classList.add('arriving');
        // Echter Wurf: Bogen, Drall, Aufsetzen auf dem schrägen Tisch, kurzes Nachrutschen
        this.throwCard(e.card, from, this.pileRect(), {
          flip: !isMe,
          startRot: isMe ? 0 : (fromEl ? -8 : 0),
          endRot: ((Number(e.card.id) * 47) % 31) - 15,
          tilt: this.tableTilt()
        }).then(() => {
          if (isTop) top.classList.remove('arriving');
        });
        break;
      }

      case 'stack': {
        Sfx.play('penalty');
        const total = Number(e.total) || 0;
        this.toast(
          e.target === me
            ? `+${total} auf dich! Leg eine Ziehkarte drauf – oder zieh ${total}.`
            : `${this.nameOf(e.target)} steht bei +${total} – nachlegen oder ziehen!`,
          'warn'
        );
        const badge = $('#pending-badge');
        badge.classList.remove('bump');
        void badge.offsetWidth;
        badge.classList.add('bump');
        this.hitSeat(e.target);
        break;
      }

      case 'draw': {
        if (!e.count) {
          this.toast('Keine Karten mehr zum Ziehen – weiter geht’s.', 'warn');
          break;
        }
        Sfx.play(e.penalty ? 'penalty' : 'draw');
        const from = $('#draw-pile').getBoundingClientRect();
        const to = isMe ? this.handTargetRect() : this.seatRect(e.actor);
        for (let k = 0; k < Math.min(e.count, 4); k++) {
          this.flyCard(null, from, to, { faceDown: true, delay: k * 110 });
        }
        if (e.penalty) {
          this.toast(isMe ? `Du ziehst ${e.count} Karten!` : `${this.nameOf(e.actor)} zieht ${e.count} Karten!`, 'warn');
          this.hitSeat(e.actor);
        }
        break;
      }

      case 'skip':
        Sfx.play('skip');
        this.toast(e.target === me ? 'Du musst aussetzen!' : `${this.nameOf(e.target)} muss aussetzen!`, 'warn');
        this.hitSeat(e.target);
        break;

      case 'reverse': {
        Sfx.play('reverse');
        this.toast('Richtungswechsel!', 'info');
        const ring = $('#direction-ring');
        ring.classList.remove('pulse');
        void ring.offsetWidth;
        ring.classList.add('pulse');
        break;
      }

      case 'color':
        this.toast(isMe ? `Du wählst ${COLOR_DE[e.color] || ''}.` : `${this.nameOf(e.actor)} wählt ${COLOR_DE[e.color] || ''}.`, 'info', e.color);
        break;

      case 'uno':
        Sfx.play('uno');
        this.bubble(e.actor, 'LETZTE!');
        break;

      case 'catch':
        Sfx.play('catch');
        this.bubble(e.target, 'ERWISCHT!', true);
        this.toast(
          e.target === me
            ? `${this.nameOf(e.actor)} hat dich erwischt! +${e.count}`
            : `${isMe ? 'Du hast' : `${this.nameOf(e.actor)} hat`} ${this.nameOf(e.target)} erwischt! +${e.count}`,
          'warn'
        );
        break;

      case 'pass':
        Sfx.play('click');
        break;

      case 'shuffle':
        Sfx.play('shuffle');
        this.toast('Ablagestapel wurde neu gemischt.', 'info');
        break;

      case 'win':
        // Sieg-Sound und Konfetti kommen zusammen mit dem Sieger-Overlay (nach dem Slam).
        break;

      case 'leave':
        Sfx.play('leave');
        this.toast(`${String(e.name || 'Ein Spieler')} hat das Spiel verlassen – seine Karten wurden entfernt.`, 'warn');
        break;

      default:
        break;
    }
  },

  /** Fliegende 3D-Karte (Ausspielen mit Flip / Ziehen verdeckt). */
  flyCard(card, fromRect, toRect, opts = {}) {
    if (!fromRect || !toRect) return Promise.resolve();
    const { flip = false, faceDown = false, delay = 0 } = opts;
    const W = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--cw')) || 92;
    const H = W * 1.5;
    const c = makeCard(card, faceDown);
    c.classList.add('fly-card');
    const tx = toRect.left + toRect.width / 2 - W / 2;
    const ty = toRect.top + toRect.height / 2 - H / 2;
    c.style.left = `${tx}px`;
    c.style.top = `${ty}px`;
    document.body.appendChild(c);

    const dx = fromRect.left + fromRect.width / 2 - (tx + W / 2);
    const dy = fromRect.top + fromRect.height / 2 - (ty + H / 2);
    const s0 = Math.max(0.3, Math.min(1.2, fromRect.width / W));
    const s1 = Math.max(0.3, Math.min(1.2, toRect.width / W));
    const rot = (Math.random() * 20 - 10).toFixed(1);
    const anim = c.animate([
      { transform: `translate(${dx}px, ${dy}px) scale(${s0}) rotate(-8deg)`, opacity: 0.85 },
      { transform: `translate(${dx * 0.4}px, ${dy * 0.4 - 70}px) scale(${((s0 + s1) / 2) * 1.18}) rotate(6deg)`, opacity: 1, offset: 0.45 },
      { transform: `translate(0, 0) scale(${s1}) rotate(${rot}deg)`, opacity: 1 }
    ], { duration: 560, delay, easing: 'cubic-bezier(.25,.8,.25,1)', fill: 'both' });

    if (flip) {
      c.querySelector('.card-inner').animate([
        { transform: 'perspective(700px) rotateY(180deg)' },
        { transform: 'perspective(700px) rotateY(0deg)' }
      ], { duration: 560, delay, easing: 'ease-in-out', fill: 'both' });
    }
    return anim.finished.then(() => c.remove(), () => c.remove());
  },

  showTurnBanner() {
    const banner = $('#turn-banner');
    banner.classList.remove('show');
    void banner.offsetWidth;
    banner.classList.add('show');
    Sfx.play('turn');
    if (navigator.vibrate) navigator.vibrate(60);
  },

  pileRect() { return $('#discard-pile').getBoundingClientRect(); },

  /** Neigung des Spieltischs (muss zu .table in style.css passen). */
  tableTilt() { return window.innerWidth <= 760 ? 30 : 34; },

  /** Kartenmaß der Stapel in px (Breite der Karten auf dem Tisch). */
  pileCardWidth() {
    return parseFloat(getComputedStyle($('.piles')).getPropertyValue('--cw')) || 86;
  },

  /**
   * Wirft eine Karte wie am echten Tisch: Sie verlässt die Hand mit Drall,
   * fliegt im Bogen, kippt in die Tischebene, setzt auf und rutscht kurz nach.
   * opts.tilt > 0 → landet flach auf dem schrägen Tisch, sonst aufrecht (z. B. Hand).
   */
  throwCard(card, fromRect, toRect, opts = {}) {
    if (!fromRect || !toRect) return Promise.resolve();
    const {
      flip = false, faceDown = false, delay = 0, duration = 640, tilt = 0,
      startRot = Math.random() * 30 - 15, endRot = Math.random() * 16 - 8,
      endScale = null, fade = false, sound = true, spin = 1
    } = opts;
    const W = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--cw')) || 92;
    const H = W * 1.5;
    const c = makeCard(card, faceDown || flip);
    c.classList.add('fly-card', 'thrown');
    const tx = toRect.left + toRect.width / 2 - W / 2;
    const ty = toRect.top + toRect.height / 2 - H / 2;
    c.style.left = `${tx}px`;
    c.style.top = `${ty}px`;
    document.body.appendChild(c);

    const dx = fromRect.left + fromRect.width / 2 - (tx + W / 2);
    const dy = fromRect.top + fromRect.height / 2 - (ty + H / 2);
    const s0 = Math.max(0.25, Math.min(1.3, fromRect.width / W));
    const s1 = endScale || Math.max(0.25, Math.min(1.3, (tilt ? this.pileCardWidth() * 1.02 : toRect.width) / W));
    const dist = Math.hypot(dx, dy) || 1;
    const arc = Math.min(140, 40 + dist * 0.22);
    // Drall: Richtung hängt von der Wurfrichtung ab, wie aus dem Handgelenk geschnippt
    const dirSign = dx === 0 ? 1 : -Math.sign(dx);
    const spinDeg = dirSign * spin * (150 + Math.random() * 120);
    // Nachrutschen in Flugrichtung
    const slideX = (-dx / dist) * 12;
    const slideY = (-dy / dist) * 12;
    const T = (x, y, rx, rz, s) =>
      `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) perspective(800px) rotateX(${rx.toFixed(1)}deg) rotateZ(${rz.toFixed(1)}deg) scale(${s.toFixed(3)})`;

    const frames = [
      { transform: T(dx, dy, 0, startRot, s0), opacity: 1, easing: 'cubic-bezier(.25,.75,.45,1)' },
      { transform: T(dx * 0.42, dy * 0.42 - arc, tilt * 0.35, endRot - spinDeg * 0.45, Math.max(s0, s1) * 1.22), opacity: 1, offset: 0.48, easing: 'cubic-bezier(.55,0,.85,.45)' },
      // Aufsetzen kurz vor dem Ziel → Karte schlittert noch ein Stück und kommt zur Ruhe
      { transform: T(-slideX, -slideY, tilt, endRot + dirSign * 9, s1 * 1.02), opacity: 1, offset: 0.82, easing: 'cubic-bezier(.2,.7,.3,1)' },
      { transform: T(0, 0, tilt, endRot, s1), opacity: fade ? 0 : 1 }
    ];
    const anim = c.animate(frames, { duration, delay, fill: 'both' });

    if (flip) {
      // verdeckt geworfen, dreht sich in der Luft um
      c.querySelector('.card-inner').animate([
        { transform: 'rotateY(180deg)' },
        { transform: 'rotateY(180deg)', offset: 0.15 },
        { transform: 'rotateY(0deg)', offset: 0.7 },
        { transform: 'rotateY(0deg)' }
      ], { duration, delay, easing: 'ease-in-out', fill: 'both' });
    }
    if (sound) {
      setTimeout(() => Sfx.play('toss'), delay);
      setTimeout(() => Sfx.play('land'), delay + duration * 0.8);
    }
    return anim.finished.then(() => c.remove(), () => c.remove());
  },

  /* ---------------- Mischen & Austeilen ---------------- */

  /** Bricht eine laufende Misch-/Austeil-Animation ab (z. B. beim Verlassen). */
  abortDeal() {
    this.dealToken++;
    this.dealing = false;
    this.dealCounts = null;
    this.queuedState = null;
    document.querySelectorAll('.shuffle-rig, .fly-card').forEach(n => n.remove());
    $('#draw-pile').classList.remove('lifted');
    $('#discard-stack').classList.remove('undealt');
  },

  /**
   * Casino-Mischen am Nachziehstapel: abheben, zweimal riffeln (die Hälften
   * fallen abwechselnd ineinander), dann eine Brücke. Dauer ≈ 2,4 s.
   */
  shuffleDeck() {
    const D = 2420;
    const pile = $('#draw-pile');
    const r = pile.getBoundingClientRect();
    const W = this.pileCardWidth();
    const H = W * 1.5;
    const N = 14;
    const rig = el('div', 'shuffle-rig');
    rig.style.left = `${r.left + r.width / 2}px`;
    rig.style.top = `${r.top + r.height / 2}px`;
    rig.style.setProperty('--cw', `${W}px`);
    rig.style.setProperty('--ch', `${H}px`);
    rig.style.setProperty('--tilt', `${Math.round(this.tableTilt() * 0.75)}deg`);

    const frames = Array.from({ length: N }, () => []);
    let rank = Array.from({ length: N }, (_, i) => i);
    const stacked = (rk, rz = 0) => ({ x: 0, y: -rk * 0.9, ry: 0, rz, z: rk });
    rank.forEach((rk, i) => frames[i].push({ t: 0, ...stacked(rk) }));

    const riffle = (tHold, tCut, tStart, tEnd) => {
      const half = N / 2;
      const held = [];
      const left = [];
      const right = [];
      rank.forEach((rk, i) => {
        const side = rk < half ? -1 : 1;
        const hr = side < 0 ? rk : rk - half;
        // Abheben: zwei Hälften, leicht gebogen (rotateY) wie unter dem Daumen
        held[i] = { x: side * W * 0.64, y: -hr * 0.9 - 8, ry: side * -22, rz: side * 8, z: 100 + hr };
        frames[i].push({ t: tHold, ...stacked(rk) });
        frames[i].push({ t: tCut, ...held[i] });
        (side < 0 ? left : right).push({ i, hr });
      });
      left.sort((a, b) => a.hr - b.hr);
      right.sort((a, b) => a.hr - b.hr);
      // Ineinanderfallen: abwechselnd 1–2 Karten von jeder Seite, unten zuerst
      const merged = [];
      let fromLeft = Math.random() < 0.5;
      while (left.length || right.length) {
        const src = (fromLeft && left.length) || !right.length ? left : right;
        const take = 1 + (Math.random() < 0.3 ? 1 : 0);
        for (let k = 0; k < take && src.length; k++) merged.push(src.shift().i);
        fromLeft = !fromLeft;
      }
      const gap = (tEnd - tStart - 110) / N;
      const next = [];
      merged.forEach((i, newRank) => {
        const tf = tStart + newRank * gap;
        frames[i].push({ t: tf, ...held[i] });
        frames[i].push({ t: tf + 110, ...stacked(newRank, Math.random() * 6 - 3) });
        next[i] = newRank;
      });
      rank = next;
    };

    riffle(0, 280, 320, 940);
    // zusammenschieben
    rank.forEach((rk, i) => frames[i].push({ t: 1060, ...stacked(rk) }));
    riffle(1080, 1300, 1340, 1920);
    // Brücke: die Karten wölben sich von oben nach unten auf und fallen zurück
    rank.forEach((rk, i) => {
      const tb = 1940 + (N - 1 - rk) * 16;
      frames[i].push({ t: tb, ...stacked(rk) });
      frames[i].push({ t: tb + 120, x: 0, y: -rk * 0.9 - 26 - (rk % 3) * 3, ry: 0, rz: 0, z: rk });
      frames[i].push({ t: tb + 250, ...stacked(rk) });
      frames[i].push({ t: D, ...stacked(rk) });
    });

    const cards = [];
    frames.forEach(list => {
      const c = makeCard(null, true);
      c.classList.add('rig-card');
      rig.appendChild(c);
      let last = -1;
      const kf = list.map(f => {
        const t = Math.max(f.t, last + 0.5);
        last = t;
        return {
          offset: Math.min(1, t / D),
          zIndex: String(Math.round(f.z)),
          transform: `translate(-50%, -50%) translate(${f.x.toFixed(1)}px, ${f.y.toFixed(1)}px) rotateY(${f.ry}deg) rotateZ(${f.rz.toFixed(1)}deg)`
        };
      });
      kf[kf.length - 1].offset = 1;
      cards.push({ c, kf });
    });
    document.body.appendChild(rig);
    pile.classList.add('lifted');
    // Das ganze Paket wird angehoben und am Ende wieder abgelegt
    rig.animate([
      { transform: 'translate(-50%, -50%) perspective(900px) rotateX(var(--tilt)) scale(1)', opacity: 0.4 },
      { transform: 'translate(-50%, -50%) perspective(900px) rotateX(var(--tilt)) translateY(-14px) scale(1.28)', opacity: 1, offset: 0.08 },
      { transform: 'translate(-50%, -50%) perspective(900px) rotateX(var(--tilt)) translateY(-14px) scale(1.28)', opacity: 1, offset: 0.92 },
      { transform: 'translate(-50%, -50%) perspective(900px) rotateX(var(--tilt)) scale(1)', opacity: 1 }
    ], { duration: D, easing: 'ease-in-out', fill: 'both' });
    const anims = cards.map(({ c, kf }) => c.animate(kf, { duration: D, easing: 'ease-in-out', fill: 'both' }));

    [['cut', 0], ['riffle', 320], ['cut', 1080], ['riffle', 1340], ['bridge', 1940]].forEach(([s, t]) => setTimeout(() => Sfx.play(s), t));
    const done = () => {
      rig.remove();
      pile.classList.remove('lifted');
    };
    return Promise.all(anims.map(a => a.finished)).then(done, done);
  },

  /**
   * Komplette Rundeneröffnung aus Sicht dieses Spielers: Der Dealer in der
   * Tischmitte mischt, wirft jedem reihum verdeckt eine Karte zu und deckt
   * zum Schluss die Startkarte auf.
   */
  dealSequence(v, ev) {
    const token = this.dealToken;
    const alive = () => token === this.dealToken;
    const wait = ms => new Promise(res => setTimeout(res, ms));
    $('#discard-stack').classList.add('undealt');

    (async () => {
      await wait(380);
      if (!alive()) return;
      this.toast(`Runde ${v.round}: Der Dealer mischt …`, 'info');
      await this.shuffleDeck();
      if (!alive()) return;

      const n = v.players.length;
      const startIdx = Math.max(0, v.players.findIndex(p => p.id === ev.actor));
      const size = Number(ev.handSize) || v.hand.length;
      const gap = Math.max(45, Math.min(110, Math.round(1800 / (size * n))));
      const from = $('#draw-pile').getBoundingClientRect();
      const jobs = [];
      let t = 0;
      for (let rd = 0; rd < size; rd++) {
        for (let k = 0; k < n; k++) {
          const p = v.players[(startIdx + k) % n];
          jobs.push(this.dealOne(p.id, rd, v, from, t * gap, token));
          t++;
        }
      }
      await Promise.all(jobs);
      if (!alive()) return;
      await wait(260);
      if (!alive()) return;

      // Startkarte vom Stapel aufdecken
      const start = v.discardTop[v.discardTop.length - 1];
      if (start) {
        await this.throwCard(start, from, this.pileRect(), {
          flip: true, duration: 560, startRot: 0, spin: 0.4,
          endRot: ((Number(start.id) * 47) % 31) - 15, tilt: this.tableTilt()
        });
      }
      if (!alive()) return;
      $('#discard-stack').classList.remove('undealt');
      this.finishDeal(v, ev);
    })();
  },

  /** Eine Karte vom Dealer zu einem Spieler werfen. */
  dealOne(pid, rd, v, from, delay, token) {
    setTimeout(() => { if (token === this.dealToken) Sfx.play('deal'); }, delay);
    if (pid === Net.myId) {
      const card = v.hand[rd];
      const cEl = card ? $(`#hand .card[data-id="${Number(card.id)}"]`) : null;
      const to = cEl ? cEl.getBoundingClientRect() : this.handTargetRect();
      return this.throwCard(null, from, to, {
        faceDown: true, delay, duration: 430, sound: false, spin: 0.6,
        startRot: 0, endRot: cEl ? parseFloat(cEl.style.getPropertyValue('--r')) || 0 : 0
      }).then(() => {
        if (token !== this.dealToken || !cEl) return;
        // Karte in der Hand umdrehen
        cEl.classList.remove('undealt');
        cEl.style.setProperty('--delay', '0ms');
        cEl.classList.add('flip-in', 'from-deal');
        cEl.addEventListener('animationend', e => {
          if (e.animationName === 'flipIn') cEl.classList.remove('flip-in', 'from-deal');
        });
      });
    }
    const to = this.seatRect(pid);
    return this.throwCard(null, from, to, {
      faceDown: true, delay, duration: 430, sound: false, spin: 0.6,
      endScale: 0.3, fade: true
    }).then(() => {
      if (token !== this.dealToken || !this.dealCounts) return;
      this.dealCounts.set(pid, (this.dealCounts.get(pid) || 0) + 1);
      this.renderSeats(this.view);
    });
  },

  finishDeal(v, ev) {
    this.dealing = false;
    this.dealCounts = null;
    this.renderGame();
    const starter = ev.actor === Net.myId ? 'Du beginnst' : `${this.nameOf(ev.actor)} beginnt`;
    this.toast(`Runde ${v.round}: ${starter}!`, 'good');
    if (v.phase === 'playing' && v.turnId === Net.myId) this.showTurnBanner();
    const queued = this.queuedState;
    this.queuedState = null;
    if (queued) this.onState(queued);
  },

  /**
   * Finisher: Die Siegerkarte wird hoch über den Tisch gehoben und auf den
   * Ablagestapel geklatscht. Der Aufprall liegt bei 78 % von 1100 ms.
   */
  slam(e) {
    const SLAM_MS = 1100;
    const IMPACT_MS = Math.round(SLAM_MS * 0.78);
    const top = $('#discard-stack').lastElementChild;
    if (top && Number(top.dataset.id) === Number(e.card.id)) {
      top.classList.remove('slam', 'landed', 'arriving');
      void top.offsetWidth;
      top.classList.add('slam');
      setTimeout(() => top.classList.remove('slam'), SLAM_MS + 50);
    }
    Sfx.play('whoosh');
    setTimeout(() => this.slamImpact(COLOR_HEX[e.color] || '#ffffff'), IMPACT_MS);
  },

  slamImpact(color) {
    Sfx.play('slam');
    if (navigator.vibrate) navigator.vibrate([90, 40, 60]);

    // Tisch-Beben
    const scene = $('.table-scene');
    scene.classList.remove('shake');
    void scene.offsetWidth;
    scene.classList.add('shake');
    setTimeout(() => scene.classList.remove('shake'), 600);

    // Schockwelle: Lichtblitz + zwei Ringe in der Farbe der Siegerkarte
    const pile = $('#discard-pile');
    [['shockwave fill', 0], ['shockwave', 0], ['shockwave', 140]].forEach(([cls, delay]) => {
      const w = el('div', cls);
      w.style.setProperty('--wave', color);
      w.style.setProperty('--delay', `${delay}ms`);
      pile.appendChild(w);
      setTimeout(() => w.remove(), 1200);
    });
  },

  hitSeat(id) {
    const seat = this.seatEls.get(id);
    if (!seat) return;
    seat.classList.remove('hit');
    void seat.offsetWidth;
    seat.classList.add('hit');
  },

  bubble(id, text, yellow = false) {
    const r = this.seatRect(id);
    if (!r) return;
    const b = el('div', 'bubble' + (yellow ? ' yellow' : ''), text);
    b.style.left = `${r.left + r.width / 2}px`;
    b.style.top = `${r.top}px`;
    document.body.appendChild(b);
    setTimeout(() => b.remove(), 1800);
  },

  confetti() {
    const colors = Object.values(COLOR_HEX).concat(['#ffffff', '#8b6cff']);
    for (let i = 0; i < 90; i++) {
      const p = el('div', 'confetti');
      p.style.left = `${Math.random() * 100}vw`;
      p.style.background = colors[i % colors.length];
      p.style.setProperty('--dx', `${Math.random() * 200 - 100}px`);
      p.style.setProperty('--rot', `${Math.random() * 1080 - 540}deg`);
      p.style.setProperty('--dur', `${2.4 + Math.random() * 1.8}s`);
      p.style.setProperty('--delay', `${Math.random() * 0.6}s`);
      document.body.appendChild(p);
      setTimeout(() => p.remove(), 5200);
    }
  },

  /* ---------------- Rundenende ---------------- */
  showResults() {
    const v = this.view;
    if (!v || v.phase !== 'roundOver' || !Array.isArray(v.results)) return;
    const key = `${v.gameId}:${v.round}`;
    if (this.resultShownFor === key) return;
    this.resultShownFor = key;

    const winner = v.players.find(p => p.id === v.winnerId);
    const gained = v.results.reduce((s, r) => s + (Number(r.points) || 0), 0);
    const head = $('#result-head');
    head.textContent = '';
    const wrap = el('div', 'avatar-wrap');
    const img = el('img');
    img.src = this.avatarOf(v.winnerId);
    img.alt = '';
    wrap.appendChild(img);
    head.append(
      wrap,
      el('div', 'result-title', v.winnerId === Net.myId ? 'Du hast gewonnen!' : `${winner ? winner.name : 'Jemand'} gewinnt die Runde!`),
      el('div', 'result-sub', `+${gained} Punkte`)
    );

    const body = $('#result-body');
    body.textContent = '';
    const rows = v.players
      .map(p => ({ ...p, res: v.results.find(r => r.id === p.id) || { cards: 0, points: 0 } }))
      .sort((a, b) => b.score - a.score);
    rows.forEach(p => {
      const tr = el('tr', p.id === v.winnerId ? 'winner' : '');
      const tdImg = el('td');
      const im = el('img');
      im.src = this.avatarOf(p.id);
      im.alt = '';
      tdImg.appendChild(im);
      tr.append(
        tdImg,
        el('td', '', p.id === Net.myId ? `${p.name} (Du)` : p.name),
        el('td', '', String(p.res.cards)),
        el('td', '', String(p.res.points)),
        el('td', '', String(p.score))
      );
      body.appendChild(tr);
    });

    const actions = $('#result-actions');
    actions.textContent = '';
    if (Net.isHost) {
      const next = el('button', 'btn btn-primary', 'Nächste Runde');
      next.type = 'button';
      next.addEventListener('click', () => {
        this.hideModal('#modal-result');
        this.send({ type: 'nextRound' });
      });
      const lobby = el('button', 'btn btn-ghost', 'Zurück zum Warteraum');
      lobby.type = 'button';
      lobby.addEventListener('click', () => {
        this.hideModal('#modal-result');
        this.send({ type: 'toLobby' });
      });
      actions.append(next, lobby);
    } else {
      actions.appendChild(el('p', 'result-wait', 'Warte, bis der Host die nächste Runde startet …'));
      const leave = el('button', 'btn btn-ghost', 'Spiel verlassen');
      leave.type = 'button';
      leave.addEventListener('click', () => this.leave(true));
      actions.appendChild(leave);
    }
    this.showModal('#modal-result');
    const iWon = v.winnerId === Net.myId;
    Sfx.play(iWon ? 'win' : 'lose');
    if (iWon) this.confetti();
  }
};

/* =====================================================================
   7. START
   ===================================================================== */
document.addEventListener('DOMContentLoaded', () => App.init());

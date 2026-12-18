// Geluidseffecten met de Web Audio API: alles live gesynthetiseerd, geen geluidsbestanden.
// Twee geluidswerelden:
// 1. Broekhuis-autootje: ronkende motoren, schakelen, parkeersensoren, pneumatische slagmoersleutel, claxons, bandenpiep, hefbrug en wasstraat.
// 2. Claude-poppetje: zachte pentatonische robotbliepjes en cartoon-geluidjes.
let ctx: AudioContext | null = null;
let uit: GainNode | null = null;
let ruisBuffer: AudioBuffer | null = null;

const audio = () => {
  if (!ctx) {
    ctx = new AudioContext();
    uit = ctx.createGain();
    uit.gain.value = 0.15;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 4800;
    uit.connect(filter).connect(ctx.destination);
  }
  void ctx.resume();
  return { ctx, uit: uit! };
};

const getRuisBuffer = (c: AudioContext) => {
  if (!ruisBuffer || ruisBuffer.sampleRate !== c.sampleRate) {
    const lengte = c.sampleRate * 1.5;
    ruisBuffer = c.createBuffer(1, lengte, c.sampleRate);
    const kanaal = ruisBuffer.getChannelData(0);
    for (let i = 0; i < lengte; i++) {
      kanaal[i] = Math.random() * 2 - 1;
    }
  }
  return ruisBuffer;
};

const willekeurig = (min: number, max: number) => min + Math.random() * (max - min);
const kies = <T,>(lijst: T[]) => lijst[Math.floor(Math.random() * lijst.length)];

// C-majeur pentatonisch, rond C6: hoog en vrolijk (voor Claude).
const NOTEN = [784, 880, 1047, 1175, 1319, 1568, 1760];

type Piep = { freq: number; naar?: number; start: number; duur: number; volume?: number; vibrato?: number };

/** Een zacht toontje: sinus plus een stille octaaf erboven voor een iets 'stemmiger' klank. */
const piep = ({ freq, naar, start, duur, volume = 1, vibrato = 0 }: Piep) => {
  const { ctx: c, uit: o } = audio();
  const t = c.currentTime + start;
  const gain = c.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.linearRampToValueAtTime(volume, t + Math.min(0.02, duur / 3));
  gain.gain.exponentialRampToValueAtTime(0.001, t + duur);
  gain.connect(o);

  [1, 2].forEach((boventoon) => {
    const osc = c.createOscillator();
    const niveau = c.createGain();
    osc.type = 'sine';
    niveau.gain.value = boventoon === 1 ? 1 : 0.15;
    osc.frequency.setValueAtTime(Math.max(20, freq * boventoon), t);
    if (naar) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, naar * boventoon), t + duur * 0.85);
    }
    if (vibrato) {
      const lfo = c.createOscillator();
      const diepte = c.createGain();
      lfo.frequency.value = 18;
      diepte.gain.value = freq * boventoon * vibrato;
      lfo.connect(diepte).connect(osc.frequency);
      lfo.start(t);
      lfo.stop(t + duur + 0.02);
    }
    osc.connect(niveau).connect(gain);
    osc.start(t);
    osc.stop(t + duur + 0.02);
  });
};

type Golf = {
  type: OscillatorType;
  freq: number;
  naar?: number;
  start?: number;
  duur: number;
  volume?: number;
  filterFreq?: number;
  lfoFreq?: number;
  lfoDiepte?: number;
};

/** Oscillator met instelbare golfvorm en lowpass-filter (voor motoren, claxons, sirenes en bassen). */
const golf = ({ type, freq, naar, start = 0, duur, volume = 0.6, filterFreq = 1800, lfoFreq = 0, lfoDiepte = 0 }: Golf) => {
  const { ctx: c, uit: o } = audio();
  const t = c.currentTime + start;
  const osc = c.createOscillator();
  const filter = c.createBiquadFilter();
  const gain = c.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(18, freq), t);
  if (naar) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(18, naar), t + duur * 0.88);
  }
  if (lfoFreq > 0 && lfoDiepte > 0) {
    const lfo = c.createOscillator();
    const lfoGain = c.createGain();
    lfo.frequency.value = lfoFreq;
    lfoGain.gain.value = lfoDiepte;
    lfo.connect(lfoGain).connect(osc.frequency);
    lfo.start(t);
    lfo.stop(t + duur + 0.03);
  }

  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(filterFreq, t);

  gain.gain.setValueAtTime(0.001, t);
  gain.gain.linearRampToValueAtTime(volume, t + Math.min(0.025, duur / 4));
  gain.gain.exponentialRampToValueAtTime(0.001, t + duur);

  osc.connect(filter).connect(gain).connect(o);
  osc.start(t);
  osc.stop(t + duur + 0.03);
};

type Ruis = {
  start?: number;
  duur: number;
  volume?: number;
  filterType?: BiquadFilterType;
  freq?: number;
  naar?: number;
  q?: number;
};

/** Gefilterde witte ruis (voor perslucht, bandengegier, uitlaatknal, wasstraatwater en ratelsleutel). */
const ruis = ({ start = 0, duur, volume = 0.5, filterType = 'bandpass', freq = 1200, naar, q = 2.5 }: Ruis) => {
  const { ctx: c, uit: o } = audio();
  const t = c.currentTime + start;
  const src = c.createBufferSource();
  src.buffer = getRuisBuffer(c);

  const filter = c.createBiquadFilter();
  filter.type = filterType;
  filter.Q.value = q;
  filter.frequency.setValueAtTime(Math.max(40, freq), t);
  if (naar) {
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, naar), t + duur * 0.9);
  }

  const gain = c.createGain();
  gain.gain.setValueAtTime(0.001, t);
  gain.gain.linearRampToValueAtTime(volume, t + Math.min(0.02, duur / 4));
  gain.gain.exponentialRampToValueAtTime(0.001, t + duur);

  src.connect(filter).connect(gain).connect(o);
  src.start(t);
  src.stop(t + duur + 0.02);
};

// ============================================================================
// CLAUDE-POPPETJE GELUIDEN (robot & cartoon)
// ============================================================================

/** Een zinnetje van 3 tot 7 bliepjes; soms eindigt het vragend omhoog. */
export const brabbel = () => {
  let t = 0;
  const lettergrepen = 3 + Math.floor(Math.random() * 5);
  const vragend = Math.random() < 0.3;
  for (let i = 0; i < lettergrepen; i++) {
    const laatste = i === lettergrepen - 1;
    const freq = kies(NOTEN);
    const duur = laatste ? willekeurig(0.12, 0.18) : willekeurig(0.06, 0.1);
    piep({
      freq: freq * 0.92,
      naar: laatste && vragend ? freq * 1.3 : freq,
      start: t,
      duur,
      volume: 0.7,
      vibrato: laatste ? 0.02 : 0,
    });
    t += duur + willekeurig(0.03, 0.06);
  }
};

export const giechel = () => {
  [1319, 1568, 1319, 1760].forEach((freq, i) => piep({ freq, naar: freq * 1.1, start: i * 0.08, duur: 0.07, volume: 0.8 }));
};

export const boos = () => {
  [0, 0.22, 0.44].forEach((start) => {
    piep({ freq: 660, naar: 440, start, duur: 0.16, volume: 0.9, vibrato: 0.04 });
  });
};

export const ontploffing = () => {
  piep({ freq: 523, naar: 1568, start: 0, duur: 0.72, volume: 0.5, vibrato: 0.03 });
  piep({ freq: 220, naar: 60, start: 0.72, duur: 0.18, volume: 1.2 });
  piep({ freq: 1760, naar: 330, start: 0.8, duur: 0.9, volume: 0.5, vibrato: 0.015 });
};

export const klaar = () => {
  [1047, 1319, 1568, 2093].forEach((freq, i) => piep({ freq, start: i * 0.09, duur: 0.14, volume: 0.7 }));
  piep({ freq: 1319, naar: 1760, start: 1.0, duur: 0.1, volume: 0.6 });
  piep({ freq: 1760, naar: 1175, start: 1.13, duur: 0.14, volume: 0.6 });
};

export const fout = () => {
  piep({ freq: 1175, naar: 1047, start: 0, duur: 0.14, volume: 0.8 });
  piep({ freq: 880, naar: 660, start: 0.18, duur: 0.3, volume: 0.8, vibrato: 0.02 });
};

export const wakker = () => {
  piep({ freq: 880, naar: 2093, start: 0, duur: 0.1 });
  piep({ freq: 1760, start: 0.13, duur: 0.08, volume: 0.6 });
};

export const slaap = () => {
  piep({ freq: 523, naar: 440, start: 0, duur: 0.7, volume: 0.4, vibrato: 0.01 });
  piep({ freq: 494, naar: 392, start: 0.9, duur: 0.9, volume: 0.3, vibrato: 0.01 });
};

export const vraag = () => {
  piep({ freq: 1047, start: 0, duur: 0.09, volume: 0.7 });
  piep({ freq: 1047, naar: 1568, start: 0.13, duur: 0.2, volume: 0.7 });
};

export const scheet = () => {
  const duur = 0.28 + Math.random() * 0.18;
  golf({ type: 'sawtooth', freq: 140, naar: 52, duur, volume: 0.75, filterFreq: 600, lfoFreq: 34, lfoDiepte: 28 });
};

export const struikel = () => {
  piep({ freq: 620, naar: 2100, start: 0, duur: 0.16, volume: 0.8 });
  piep({ freq: 190, naar: 55, start: 0.17, duur: 0.16, volume: 1.1 });
};

export const slurp = () => {
  piep({ freq: 340, naar: 980, start: 0, duur: 0.14, volume: 0.5, vibrato: 0.05 });
  piep({ freq: 880, naar: 1320, start: 0.16, duur: 0.08, volume: 0.6 });
};

export const springVeer = () => {
  piep({ freq: 280, naar: 1320, start: 0, duur: 0.28, volume: 0.7, vibrato: 0.06 });
};

export const krik = () => {
  [330, 415, 523, 659].forEach((freq, i) => piep({ freq, naar: freq * 1.12, start: i * 0.11, duur: 0.09, volume: 0.65 }));
};

// ============================================================================
// BROEKHUIS-AUTOOTJE GELUIDEN (auto, werkplaats & showroom)
// ============================================================================

/** Rustig stationair pruttelend motortje of richtingaanwijzer tussendoor (vervangt robotgebrabbel). */
export const stationair = () => {
  const rol = Math.random();
  if (rol < 0.38) {
    // Kort vriendelijk gasdotje (stationair -> klein revje)
    golf({ type: 'sawtooth', freq: 68, naar: 135, start: 0, duur: 0.18, volume: 0.32, filterFreq: 480, lfoFreq: 26, lfoDiepte: 6 });
    golf({ type: 'sawtooth', freq: 130, naar: 72, start: 0.16, duur: 0.22, volume: 0.26, filterFreq: 420, lfoFreq: 22, lfoDiepte: 5 });
  } else if (rol < 0.72) {
    // Richtingaanwijzer relais: tik-tak, tik-tak
    [0, 0.34].forEach((s) => {
      piep({ freq: 1150, naar: 780, start: s, duur: 0.022, volume: 0.45 });
      piep({ freq: 820, naar: 560, start: s + 0.16, duur: 0.022, volume: 0.38 });
    });
  } else {
    // Kort vrolijk begroetings-toetje
    claxonAkkoord(0, 0.085, 0.48);
  }
};

const claxonAkkoord = (start: number, duur: number, volume = 0.6) => {
  // Echte tweestemmige Europese autoclaxon (F4 + A4, warme koperklank)
  golf({ type: 'sawtooth', freq: 349.2, start, duur, volume, filterFreq: 1650 });
  golf({ type: 'sawtooth', freq: 440, start, duur, volume: volume * 0.88, filterFreq: 1650 });
};

/** Tweestemmige Broekhuis-autoclaxon: TOET TOET! */
export const toeter = () => {
  claxonAkkoord(0, 0.12, 0.62);
  claxonAkkoord(0.17, 0.16, 0.66);
};

/** Sportief optrekkend motorblok met schakelmoment (1e -> 2e versnelling: VROEM-vroemmm!). */
export const vroem = () => {
  golf({ type: 'sawtooth', freq: 72, naar: 245, start: 0, duur: 0.24, volume: 0.55, filterFreq: 950, lfoFreq: 30, lfoDiepte: 8 });
  golf({ type: 'triangle', freq: 144, naar: 490, start: 0, duur: 0.24, volume: 0.28, filterFreq: 1200 });
  // Schakelmoment + doortrekken in 2e versnelling
  ruis({ start: 0.23, duur: 0.05, volume: 0.22, filterType: 'bandpass', freq: 2200 });
  golf({ type: 'sawtooth', freq: 150, naar: 310, start: 0.26, duur: 0.3, volume: 0.52, filterFreq: 1100, lfoFreq: 34, lfoDiepte: 9 });
  golf({ type: 'sawtooth', freq: 290, naar: 110, start: 0.54, duur: 0.18, volume: 0.35, filterFreq: 750 });
};

/** Dikke V8-wheelie met hoog klimmende toeren en knetterende vonken op het asfalt. */
export const wheelieMotor = () => {
  golf({ type: 'sawtooth', freq: 62, naar: 340, start: 0, duur: 0.46, volume: 0.62, filterFreq: 1350, lfoFreq: 38, lfoDiepte: 12 });
  golf({ type: 'square', freq: 93, naar: 510, start: 0.02, duur: 0.44, volume: 0.22, filterFreq: 1100 });
  ruis({ start: 0.14, duur: 0.34, volume: 0.35, filterType: 'highpass', freq: 2600, q: 1.4 });
};

/** Fluitende turbospoel + knallende uitlaat-backfire (BANG-pop-pop!). */
export const backfire = () => {
  // Turbo spool-up fluitje + blow-off psssh
  piep({ freq: 900, naar: 2600, start: 0, duur: 0.2, volume: 0.38 });
  ruis({ start: 0.19, duur: 0.12, volume: 0.65, filterType: 'lowpass', freq: 900, naar: 180, q: 1 });
  golf({ type: 'sawtooth', freq: 150, naar: 42, start: 0.19, duur: 0.13, volume: 0.85, filterFreq: 700 });
  // Twee kleine na-plofjes uit de uitlaat
  ruis({ start: 0.34, duur: 0.06, volume: 0.42, filterType: 'bandpass', freq: 380, q: 2 });
  ruis({ start: 0.43, duur: 0.05, volume: 0.34, filterType: 'bandpass', freq: 320, q: 2 });
};

/** Gierende autobanden in een driftbocht (SKRRRRRT!). */
export const piepBanden = () => {
  ruis({ start: 0, duur: 0.46, volume: 0.42, filterType: 'bandpass', freq: 1650, naar: 1250, q: 7 });
  golf({ type: 'sawtooth', freq: 1520, naar: 1220, start: 0, duur: 0.25, volume: 0.28, filterFreq: 2600, lfoFreq: 42, lfoDiepte: 35 });
  golf({ type: 'sawtooth', freq: 1320, naar: 1680, start: 0.23, duur: 0.23, volume: 0.25, filterFreq: 2600, lfoFreq: 46, lfoDiepte: 40 });
};

/** Rondspinnende donut-burnout: ritmisch gierende banden + rev-limiter. */
export const donutSpin = () => {
  [0, 0.16, 0.32].forEach((s, i) => {
    golf({ type: 'sawtooth', freq: 180 + i * 25, naar: 250 + i * 25, start: s, duur: 0.13, volume: 0.45, filterFreq: 1050 });
    ruis({ start: s + 0.03, duur: 0.12, volume: 0.3, filterType: 'bandpass', freq: 1700, q: 6 });
  });
};

/** Achteruitrij-parkeersensor (PDC) die steeds sneller piept tot bijna tegen het paaltje! */
export const parkeersensor = () => {
  [0, 0.18, 0.32, 0.43].forEach((s) => piep({ freq: 2050, start: s, duur: 0.055, volume: 0.62 }));
  piep({ freq: 2050, start: 0.52, duur: 0.24, volume: 0.68 });
};

/** Verkeersdrempel: vering-veer + hydraulische schokdemper bij het neerkomen. */
export const verkeersdrempel = () => {
  golf({ type: 'triangle', freq: 150, naar: 580, start: 0, duur: 0.2, volume: 0.58, filterFreq: 1500, lfoFreq: 24, lfoDiepte: 30 });
  golf({ type: 'sine', freq: 125, naar: 45, start: 0.24, duur: 0.14, volume: 0.85, filterFreq: 400 });
  ruis({ start: 0.25, duur: 0.1, volume: 0.32, filterType: 'bandpass', freq: 1900, naar: 900, q: 2 });
};

/** Vrolijke meerstemmige showroom-fanfare op de autoclaxon! */
export const showroomTune = () => {
  const melodie: [number, number, number][] = [
    [523.3, 0, 0.09],
    [523.3, 0.11, 0.09],
    [523.3, 0.22, 0.09],
    [659.3, 0.33, 0.16],
    [784.0, 0.52, 0.2],
  ];
  for (const [f, s, d] of melodie) {
    golf({ type: 'sawtooth', freq: f, start: s, duur: d, volume: 0.45, filterFreq: 1900 });
    golf({ type: 'sawtooth', freq: f * 1.25, start: s, duur: d, volume: 0.32, filterFreq: 1900 });
  }
};

/** Spoedklus / pechhulp-zwaailicht: tweetonige hulpdienst-hoorn + snelle paniektoeter. */
export const sirene = () => {
  [0, 0.26].forEach((s) => {
    golf({ type: 'sawtooth', freq: 440, start: s, duur: 0.12, volume: 0.5, filterFreq: 1700 });
    golf({ type: 'sawtooth', freq: 587.3, start: s + 0.13, duur: 0.12, volume: 0.5, filterFreq: 1700 });
  });
};

/** F1-pitstop winterbandenwissel: pneumatische slagmoersleutel (BZZZZT-pssh!). */
export const pitstop = () => {
  [0, 0.25].forEach((s) => {
    golf({ type: 'sawtooth', freq: 290, naar: 420, start: s, duur: 0.16, volume: 0.48, filterFreq: 1800, lfoFreq: 55, lfoDiepte: 65 });
    ruis({ start: s, duur: 0.16, volume: 0.38, filterType: 'bandpass', freq: 2400, q: 2.2 });
    ruis({ start: s + 0.16, duur: 0.06, volume: 0.28, filterType: 'highpass', freq: 3000, q: 1 });
  });
};

/** Uitglijden over olievlek + omvallende pion/spatbord! */
export const slipCrash = () => {
  piepBanden();
  golf({ type: 'triangle', freq: 210, naar: 58, start: 0.26, duur: 0.18, volume: 0.85, filterFreq: 650 });
  ruis({ start: 0.26, duur: 0.15, volume: 0.5, filterType: 'bandpass', freq: 950, naar: 350, q: 1.8 });
  piep({ freq: 620, naar: 410, start: 0.42, duur: 0.12, volume: 0.45 });
};

/** 300kW EV-snellader: oplopende elektrische inverter-zoem + '100% vol'-gong! */
export const snellader = () => {
  golf({ type: 'sine', freq: 260, naar: 1040, start: 0, duur: 0.34, volume: 0.45, filterFreq: 2500 });
  golf({ type: 'triangle', freq: 520, naar: 2080, start: 0, duur: 0.34, volume: 0.2, filterFreq: 3000 });
  piep({ freq: 1318.5, start: 0.36, duur: 0.18, volume: 0.7 });
  piep({ freq: 1760, start: 0.46, duur: 0.24, volume: 0.75 });
};

/** Bandenpomp / airbag-test: 3× perslucht bijpompen en POEF! */
export const bandenPomp = () => {
  [0, 0.13, 0.26].forEach((s, i) => {
    ruis({ start: s, duur: 0.08, volume: 0.35 + i * 0.08, filterType: 'highpass', freq: 2200, q: 1.2 });
    piep({ freq: 260 + i * 90, naar: 340 + i * 110, start: s, duur: 0.08, volume: 0.35 });
  });
  golf({ type: 'sine', freq: 190, naar: 48, start: 0.4, duur: 0.18, volume: 0.9, filterFreq: 450 });
  ruis({ start: 0.4, duur: 0.14, volume: 0.55, filterType: 'lowpass', freq: 800, naar: 200, q: 1 });
};

/** Dakdrager-helikopter: ritmisch zoevende rotorbladen (woep-woep-woep-woep). */
export const helikopterRotor = () => {
  for (let i = 0; i < 6; i++) {
    ruis({ start: i * 0.09, duur: 0.065, volume: 0.45, filterType: 'bandpass', freq: 380 + i * 25, q: 2.2 });
    golf({ type: 'triangle', freq: 95 + i * 6, start: i * 0.09, duur: 0.06, volume: 0.32, filterFreq: 420 });
  }
};

/** Lowrider luchtvering + dikke subwoofer-bass! */
export const lowrider = () => {
  [0, 0.24].forEach((s) => {
    ruis({ start: s, duur: 0.07, volume: 0.38, filterType: 'highpass', freq: 2800, q: 1.5 });
    golf({ type: 'sine', freq: 115, naar: 42, start: s + 0.06, duur: 0.16, volume: 0.9, filterFreq: 320 });
  });
};

/** Bubbelend sop en zoevende borstels in de VIP-wasstraat. */
export const wasstraat = () => {
  ruis({ start: 0, duur: 0.48, volume: 0.34, filterType: 'bandpass', freq: 1100, naar: 1800, q: 1.8 });
  [660, 880, 1175, 988, 1319, 1568].forEach((freq, i) =>
    piep({ freq, naar: freq * 1.24, start: i * 0.065, duur: 0.075, volume: 0.5, vibrato: 0.03 }),
  );
};

/** Dubbele flitspaal-flits op de A28 gevolgd door vol piepend in de ankers! */
export const flitspaal = () => {
  [0, 0.1].forEach((s) => {
    ruis({ start: s, duur: 0.03, volume: 0.55, filterType: 'highpass', freq: 2500 });
    piep({ freq: 2500, naar: 1750, start: s, duur: 0.05, volume: 0.8 });
  });
  ruis({ start: 0.21, duur: 0.28, volume: 0.42, filterType: 'bandpass', freq: 1550, naar: 1100, q: 6.5 });
  golf({ type: 'sawtooth', freq: 1450, naar: 960, start: 0.21, duur: 0.26, volume: 0.32, filterFreq: 2400 });
};

/** Elektro-hydraulische werkplaats-hefbrug met veiligheidsratel (zoemmm-klik-klik-KLAK). */
export const hefbrug = () => {
  golf({ type: 'sawtooth', freq: 135, naar: 185, start: 0, duur: 0.46, volume: 0.36, filterFreq: 680 });
  [0.12, 0.24, 0.36, 0.47].forEach((s, i) => {
    piep({ freq: 920 + i * 70, naar: 640, start: s, duur: 0.025, volume: 0.55 });
  });
};

/** Bash-tool: OBD2-diagnosescanner / RDW-kentekencheck datablipjes. */
export const obdScanner = () => {
  [1240, 1480, 1180, 1660, 1980].forEach((f, i) => piep({ freq: f, start: i * 0.045, duur: 0.035, volume: 0.48 }));
};

/** Edit-tool: metalen dopsleutel-ratel in de werkplaats (krik-krik-krik-tik!). */
export const ratelSleutel = () => {
  [0, 0.055, 0.11, 0.165, 0.28, 0.335].forEach((s, i) => {
    ruis({ start: s, duur: 0.022, volume: 0.45, filterType: 'bandpass', freq: 2800 + (i % 2) * 400, q: 4 });
    piep({ freq: 1400 + (i % 3) * 180, naar: 900, start: s, duur: 0.022, volume: 0.4 });
  });
};

/** Read/Grep-tool: APK-keuringslampje & goedkeurings-dubbelpiep. */
export const apkKeuring = () => {
  piep({ freq: 980, naar: 720, start: 0, duur: 0.025, volume: 0.42 });
  piep({ freq: 760, naar: 540, start: 0.14, duur: 0.025, volume: 0.38 });
  piep({ freq: 1320, start: 0.28, duur: 0.07, volume: 0.5 });
};

/** Wakker worden: centrale deurvergrendeling *tsjirp-tsjirp* + startmotor die aanslaat! */
export const startMotor = () => {
  piep({ freq: 2200, naar: 2450, start: 0, duur: 0.045, volume: 0.55 });
  piep({ freq: 2200, naar: 2450, start: 0.075, duur: 0.045, volume: 0.58 });
  golf({ type: 'sawtooth', freq: 55, naar: 210, start: 0.16, duur: 0.26, volume: 0.5, filterFreq: 950, lfoFreq: 28, lfoDiepte: 10 });
};

/** Slaap / parkeerstand: motor zakt terug in toeren en centrale vergrendeling klikt op slot. */
export const motorUit = () => {
  golf({ type: 'sawtooth', freq: 135, naar: 34, start: 0, duur: 0.45, volume: 0.42, filterFreq: 550 });
  piep({ freq: 1950, start: 0.52, duur: 0.055, volume: 0.5 });
};

/** Wacht op toestemming / vraag: zachte Broekhuis-dashboardgong (ding-dong). */
export const dashboardGong = () => {
  piep({ freq: 987.8, start: 0, duur: 0.22, volume: 0.65 });
  piep({ freq: 784, start: 0.18, duur: 0.34, volume: 0.6 });
};

/** Klaar / afgeleverd: vrolijke 'shave-and-a-haircut' claxon-groet bij aflevering! */
export const autoKlaar = () => {
  const noten: [number, number, number][] = [
    [523.3, 0, 0.11],
    [392.0, 0.14, 0.07],
    [392.0, 0.23, 0.07],
    [440.0, 0.33, 0.12],
    [392.0, 0.48, 0.12],
    [493.9, 0.74, 0.11],
    [523.3, 0.88, 0.22],
  ];
  for (const [f, s, d] of noten) {
    golf({ type: 'sawtooth', freq: f, start: s, duur: d, volume: 0.46, filterFreq: 1850 });
    golf({ type: 'triangle', freq: f * 1.25, start: s, duur: d, volume: 0.28, filterFreq: 1850 });
  }
};

/** Tool-fout (pech onderweg): pruttelend afslaande motor + sissend lek bandje. */
export const motorStottert = () => {
  [0, 0.11, 0.23].forEach((s, i) => {
    golf({ type: 'sawtooth', freq: 115 - i * 25, naar: 45, start: s, duur: 0.09, volume: 0.55, filterFreq: 600 });
  });
  ruis({ start: 0.34, duur: 0.32, volume: 0.35, filterType: 'highpass', freq: 2400, q: 1.2 });
};

/** 5× klikken (motor kookt!): boos claxonneren + kokende radiatorstoom! */
export const autoBoos = () => {
  claxonAkkoord(0, 0.1, 0.72);
  claxonAkkoord(0.13, 0.1, 0.72);
  claxonAkkoord(0.26, 0.26, 0.8);
  ruis({ start: 0.3, duur: 0.38, volume: 0.42, filterType: 'highpass', freq: 2600, q: 1.5 });
};

/** Stop (total loss!): gierende remmen, klap en loeiend autoalarm! */
export const autoTotalLoss = () => {
  ruis({ start: 0, duur: 0.45, volume: 0.45, filterType: 'bandpass', freq: 1650, naar: 1050, q: 6 });
  golf({ type: 'sawtooth', freq: 1500, naar: 900, start: 0, duur: 0.45, volume: 0.32, filterFreq: 2400 });
  // Botsing op t = 0.70 (valt samen met de SVG-flits op 0.72s)
  golf({ type: 'sine', freq: 180, naar: 36, start: 0.7, duur: 0.28, volume: 1.0, filterFreq: 450 });
  ruis({ start: 0.7, duur: 0.26, volume: 0.75, filterType: 'bandpass', freq: 750, naar: 220, q: 1.2 });
  // Autoalarm na de klap: wee-ooo wee-ooo!
  [0.98, 1.28, 1.58].forEach((s) => {
    piep({ freq: 1180, naar: 1620, start: s, duur: 0.13, volume: 0.52 });
    piep({ freq: 1620, naar: 1180, start: s + 0.13, duur: 0.13, volume: 0.48 });
  });
};

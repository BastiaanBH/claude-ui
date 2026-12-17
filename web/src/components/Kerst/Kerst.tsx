import { CSSProperties, useEffect, useRef, useState } from 'react';
import type { Effort } from '../../../../shared/protocol';
import { useApp, useStore } from '../../store';
import * as geluid from '../Poppetje/geluid';
import { Figuur, Ontploffing } from '../Poppetje/Poppetje';
import styles from './Kerst.module.scss';

type Vlok = { x: number; y: number; r: number; snelheid: number; zwaai: number; fase: number };

/** Kleur van de sneeuw (--sneeuw, "r g b") volgt licht/donker: wit is onzichtbaar op de lichte achtergrond. */
const sneeuwKleur = () => getComputedStyle(document.documentElement).getPropertyValue('--sneeuw').trim() || '255 255 255';

/** Hoe harder Claude nadenkt, hoe harder het sneeuwt: factor op aantal en valsnelheid. Null = standaard van Claude Code. */
const HEVIGHEID: Record<Effort, number> = { low: 0.4, medium: 1, high: 1.8, xhigh: 2.8, max: 4 };

const Sneeuw = ({ hevigheid }: { hevigheid: number }) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const factor = useRef(hevigheid);
  factor.current = hevigheid;

  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext('2d')!;
    let kleur = sneeuwKleur();
    let vlokken: Vlok[] = [];
    let frame = 0;

    const maak = (y: number): Vlok => ({
      x: Math.random() * el.width,
      y,
      r: 1 + Math.random() * 3.2,
      snelheid: 0.3 + Math.random() * 0.9,
      zwaai: 0.3 + Math.random() * 0.8,
      fase: Math.random() * Math.PI * 2,
    });

    const gewenst = () => Math.round(((el.width * el.height) / 5000) * factor.current);

    const schaal = () => {
      el.width = window.innerWidth;
      el.height = window.innerHeight;
      vlokken = Array.from({ length: gewenst() }, () => maak(Math.random() * el.height));
    };

    const teken = () => {
      ctx.clearRect(0, 0, el.width, el.height);
      // Bij een ander denkniveau groeit of krimpt de bui geleidelijk: nieuwe vlokken komen van boven.
      const doel = gewenst();
      if (vlokken.length < doel) {
        vlokken.push(...Array.from({ length: Math.min(20, doel - vlokken.length) }, () => maak(-5 - Math.random() * el.height * 0.3)));
      } else if (vlokken.length > doel) {
        vlokken.splice(doel);
      }
      const snelheid = 0.6 + factor.current * 0.4;
      for (const v of vlokken) {
        v.fase += 0.01;
        v.y += v.snelheid * snelheid;
        v.x += Math.sin(v.fase) * v.zwaai * 0.5;
        if (v.y > el.height + 5) {
          Object.assign(v, maak(-5));
        }
        ctx.beginPath();
        ctx.arc(v.x, v.y, v.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgb(${kleur} / ${0.45 + v.r / 8})`;
        ctx.fill();
      }
      // Geen sneeuw achter de berichten: de tekst heeft geen eigen vlak, dus vlokken tussen de letters zie je anders gewoon.
      const kolom = [...document.querySelectorAll('[data-chatkolom]')].map((k) => k.getBoundingClientRect()).find((r) => r.width > 0);
      if (kolom) {
        ctx.clearRect(kolom.left, 0, kolom.width, el.height);
      }
      frame = requestAnimationFrame(teken);
    };

    const opThema = () => {
      kleur = sneeuwKleur();
    };
    const media = window.matchMedia('(prefers-color-scheme: dark)');

    schaal();
    teken();
    window.addEventListener('resize', schaal);
    window.addEventListener('thema', opThema);
    media.addEventListener('change', opThema);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schaal);
      window.removeEventListener('thema', opThema);
      media.removeEventListener('change', opThema);
    };
  }, []);

  return <canvas ref={canvas} className={styles.sneeuw} aria-hidden />;
};

const LAMPJES = ['#ffd23f', '#ff4d4d', '#4dc3ff', '#ffd23f', '#ff4d4d', '#7cff6b', '#4dc3ff'];

const Kerstboom = ({ className }: { className: string }) => (
  <svg className={`${styles.boom} ${className}`} viewBox="0 0 64 84" aria-hidden>
    <rect x="28" y="70" width="8" height="12" rx="1" fill="#6b4226" />
    <polygon points="32,10 52,38 12,38" fill="#1f7a3d" />
    <polygon points="32,24 56,54 8,54" fill="#1a6b35" />
    <polygon points="32,38 60,72 4,72" fill="#155c2d" />
    <polygon points="32,2 34.4,7.4 40,7.6 35.6,11 37.2,16.4 32,13.2 26.8,16.4 28.4,11 24,7.6 29.6,7.4" fill="#ffd23f" />
    {[
      [26, 32],
      [38, 34],
      [20, 48],
      [34, 46],
      [44, 50],
      [16, 64],
      [30, 62],
      [48, 66],
    ].map(([cx, cy], i) => (
      <circle
        key={i}
        cx={cx}
        cy={cy}
        r="2.4"
        fill={LAMPJES[i % LAMPJES.length]}
        className={styles.lampje}
        style={{ animationDelay: `${(i * 0.37) % 1.6}s` }}
      />
    ))}
  </svg>
);

const Rendier = ({ x }: { x: number }) => (
  <g transform={`translate(${x} 0)`}>
    <ellipse cx="14" cy="26" rx="11" ry="6" fill="#8b5a2b" />
    <rect x="5" y="29" width="2.5" height="10" fill="#8b5a2b" className={styles.poot} />
    <rect x="20" y="29" width="2.5" height="10" fill="#8b5a2b" className={styles.pootAchter} />
    <path d="M23 24 L29 14 L32 16 L27 26 Z" fill="#8b5a2b" />
    <circle cx="31" cy="13" r="4" fill="#8b5a2b" />
    <path d="M29 9 L27 2 M27 5 L24 3 M32 9 L34 2 M34 5 L37 3" stroke="#5a3a1a" strokeWidth="1.4" fill="none" strokeLinecap="round" />
    <circle cx="35" cy="14" r="1.6" fill={x === 0 ? '#ff3b3b' : '#3a2412'} />
  </g>
);

const SNOER = ['#ff4d4d', '#ffd23f', '#4dc3ff', '#7cff6b', '#ff7ad9'];

/** Lichtsnoer net onder de tabbalk; het aantal lampjes volgt de breedte van het venster. */
const Lichtsnoer = () => {
  const [aantal, setAantal] = useState(() => Math.ceil(window.innerWidth / 38));
  useEffect(() => {
    const schaal = () => setAantal(Math.ceil(window.innerWidth / 38));
    window.addEventListener('resize', schaal);
    return () => window.removeEventListener('resize', schaal);
  }, []);
  return (
    <div className={styles.snoer}>
      {Array.from({ length: aantal }, (_, i) => (
        <span
          key={i}
          className={styles.lamp}
          style={{ '--lamp': SNOER[i % SNOER.length], animationDelay: `${(i % 4) * 0.4}s` } as CSSProperties}
        />
      ))}
    </div>
  );
};

const Cadeau = ({ x, kleur, lint }: { x: number; kleur: string; lint: string }) => (
  <g transform={`translate(${x} 0)`}>
    <rect x="0" y="8" width="22" height="18" rx="1.5" fill={kleur} />
    <rect x="-1" y="4" width="24" height="6" rx="1.5" fill={kleur} />
    <rect x="9" y="4" width="4" height="22" fill={lint} />
    <path d="M11 4 Q4 -3 3 3 Q6 5 11 4 Q18 -3 19 3 Q16 5 11 4" fill={lint} />
  </g>
);

const Cadeaus = ({ className }: { className: string }) => (
  <svg className={`${styles.cadeaus} ${className}`} viewBox="0 0 80 28" aria-hidden>
    <Cadeau x={2} kleur="#c8232c" lint="#ffd23f" />
    <Cadeau x={30} kleur="#2f8f4e" lint="#ffffff" />
    <Cadeau x={56} kleur="#2f6fed" lint="#ff4d4d" />
  </svg>
);

const Sneeuwpop = ({ className }: { className: string }) => (
  <svg className={`${styles.sneeuwpop} ${className}`} viewBox="0 0 60 84" aria-hidden>
    <circle cx="30" cy="62" r="20" fill="#f4f8fb" />
    <circle cx="30" cy="34" r="14" fill="#f4f8fb" />
    <circle cx="30" cy="56" r="2" fill="#2a2a2a" />
    <circle cx="30" cy="64" r="2" fill="#2a2a2a" />
    <circle cx="25" cy="31" r="1.8" fill="#2a2a2a" />
    <circle cx="35" cy="31" r="1.8" fill="#2a2a2a" />
    <path d="M30 35 L40 37 L30 38 Z" fill="#ff8a1f" />
    <path d="M17 44 Q30 50 43 44 L43 48 Q30 54 17 48 Z" fill="#c8232c" />
    <rect x="36" y="46" width="5" height="12" rx="1" fill="#c8232c" />
    <rect x="18" y="20" width="24" height="3" rx="1" fill="#1d1d1d" />
    <rect x="22" y="6" width="16" height="15" rx="1.5" fill="#1d1d1d" />
    <rect x="22" y="16" width="16" height="3" fill="#c8232c" />
    <path d="M12 52 L2 42 M44 52 L56 40" stroke="#6b4226" strokeWidth="2.4" strokeLinecap="round" />
  </svg>
);

/** Sneeuwhoop in een hoek: het hoogst tegen de rand, aflopend naar de chat. Gespiegeld voor rechts. */
const Sneeuwhoop = ({ className }: { className: string }) => (
  <svg className={`${styles.hoop} ${className}`} viewBox="0 0 300 100" preserveAspectRatio="none" aria-hidden>
    <path d="M0 100 L0 6 Q30 -2 70 10 Q120 26 160 52 Q220 88 300 100 Z" fill="rgb(var(--sneeuw) / 0.92)" />
    <path d="M0 22 Q40 14 80 24 Q120 36 150 52" stroke="rgb(var(--sneeuw) / 0.5)" strokeWidth="3" fill="none" />
  </svg>
);

type Pakketje = { id: number; x: number; y: number; val: number };

/** Een Claude-poppetje dat uit de slee valt en bij de landing ontploft (met geluid als dat aan staat). */
const Vallend = ({ pakketje, onKlaar }: { pakketje: Pakketje; onKlaar: (id: number) => void }) => {
  const [boem, setBoem] = useState(false);
  const geluidAan = useApp((s) => s.geluid);

  useEffect(() => {
    if (!boem) {
      return;
    }
    const knal = setTimeout(() => geluidAan && geluid.ontploffing(), 700);
    const weg = setTimeout(() => onKlaar(pakketje.id), 2600);
    return () => {
      clearTimeout(knal);
      clearTimeout(weg);
    };
  }, [boem]);

  return (
    <div
      className={boem ? styles.geland : styles.valt}
      style={{ left: pakketje.x - 37, top: pakketje.y, '--val': `${pakketje.val}px` } as CSSProperties}
      onAnimationEnd={(e) => e.target === e.currentTarget && setBoem(true)}
    >
      {boem ? <Ontploffing /> : <Figuur stand="salto" muts klein />}
    </div>
  );
};

const Kerstman = ({ onKlaar, onLaatVallen }: { onKlaar: () => void; onLaatVallen: (x: number, y: number) => void }) => {
  const slee = useRef<HTMLDivElement>(null);
  // Eén hoogte per vlucht; anders springt hij bij elke render (dus bij elk gevallen poppetje) naar een nieuwe hoogte.
  const [top] = useState(() => `${8 + Math.random() * 30}%`);

  // Heel af en toe (1 op de 10 vluchten) laat hij één poppetje vallen, ergens halverwege het scherm.
  useEffect(() => {
    if (Math.random() >= 0.1) {
      return;
    }
    const timer = setTimeout(() => {
      const rect = slee.current?.getBoundingClientRect();
      if (rect && rect.left > 0 && rect.left + 90 < window.innerWidth) {
        onLaatVallen(rect.left + 90, rect.top + 30);
      }
    }, 3000 + Math.random() * 5000);
    return () => clearTimeout(timer);
  }, []);

  return (
  <div ref={slee} className={styles.vlucht} style={{ top }} onAnimationEnd={(e) => e.target === e.currentTarget && onKlaar()} aria-hidden>
    <span className={styles.hoho}>Ho ho ho!</span>
    <svg className={styles.slee} viewBox="0 0 230 60">
      <path d="M118 28 L150 24 M118 32 L190 24" stroke="#c9a227" strokeWidth="1.2" />
      <g>
        <path d="M60 46 Q60 54 70 54 L120 54" stroke="#c9a227" strokeWidth="3" fill="none" strokeLinecap="round" />
        <path d="M66 26 L118 26 L114 46 L72 46 Q64 46 64 38 Z" fill="#c8232c" />
        <path d="M66 26 L118 26" stroke="#ffd23f" strokeWidth="2" />
        <circle cx="96" cy="20" r="10" fill="#c8232c" />
        <circle cx="96" cy="12" r="6" fill="#f2c9a5" />
        <path d="M90 15 Q96 24 102 15 Z" fill="#ffffff" />
        <path d="M89 10 L96 0 L103 9 Z" fill="#c8232c" />
        <circle cx="96" cy="0" r="2.4" fill="#ffffff" />
        <rect x="89" y="8.5" width="14" height="3" rx="1.5" fill="#ffffff" />
        <rect x="70" y="14" width="14" height="12" rx="2" fill="#2f8f4e" />
        <rect x="76" y="14" width="2" height="12" fill="#ffd23f" />
      </g>
      <Rendier x={150} />
      <Rendier x={190} />
    </svg>
  </div>
  );
};

/** Kerstdecoratie en sneeuw over de app heen (alles klikt erdoorheen). */
const Kerst = ({ kerst, sneeuw }: { kerst: boolean; sneeuw: boolean }) => {
  const effort = useStore((s) => s.effort);
  const context = useStore((s) => s.context?.percentage ?? 0);
  const [vlucht, setVlucht] = useState(0);
  const [vliegt, setVliegt] = useState(false);
  const [pakketjes, setPakketjes] = useState<Pakketje[]>([]);
  const volgnummer = useRef(0);

  const laatVallen = (x: number, y: number) =>
    setPakketjes((lijst) => [
      ...lijst,
      { id: ++volgnummer.current, x, y, val: Math.max(80, window.innerHeight * (0.45 + Math.random() * 0.35) - y) },
    ]);
  const weg = (id: number) => setPakketjes((lijst) => lijst.filter((p) => p.id !== id));

  useEffect(() => {
    if (!kerst) {
      setVliegt(false);
      setPakketjes([]);
      return;
    }
    if (vliegt) {
      return;
    }
    const timer = setTimeout(
      () => {
        setVlucht((n) => n + 1);
        setVliegt(true);
      },
      vlucht === 0 ? 4000 : 120000 + Math.random() * 180000,
    );
    return () => clearTimeout(timer);
  }, [kerst, vliegt, vlucht]);

  return (
    // --hoop: hoogte van de sneeuwhopen naast de chat; groeit met de context (0% = geen sneeuw), bomen en sneeuwpop staan erop.
    <div className={styles.kerst} style={{ '--hoop': sneeuw ? `${Math.min(100, context) * 1.6}px` : '0px' } as CSSProperties}>
      {sneeuw && (
        <>
          <Sneeuw hevigheid={HEVIGHEID[effort ?? 'medium']} />
          <Sneeuwhoop className={styles.hoopLinks} />
          <Sneeuwhoop className={styles.hoopRechts} />
        </>
      )}
      {kerst && (
        <>
          <Lichtsnoer />
          <Kerstboom className={styles.links} />
          <Cadeaus className={styles.cadeausLinks} />
          <Kerstboom className={styles.rechts} />
          <Sneeuwpop className={styles.sneeuwpopRechts} />
          {vliegt && <Kerstman key={vlucht} onKlaar={() => setVliegt(false)} onLaatVallen={laatVallen} />}
          {pakketjes.map((p) => (
            <Vallend key={p.id} pakketje={p} onKlaar={weg} />
          ))}
        </>
      )}
    </div>
  );
};

export default Kerst;

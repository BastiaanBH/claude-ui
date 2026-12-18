import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { PoppetjeStijl } from '../../../../shared/protocol';
import { closePoppetjeShowcase, setPoppetjeStijl, useApp, useTabState } from '../../store';
import { Segmentbalk } from '../../vertex';
import Dialog from '../ui/Dialog';
import * as geluid from './geluid';
import styles from './Poppetje.module.scss';

const ACTIES = [
  'breakdance',
  'moonwalk',
  'salto',
  'disco',
  'paniek',
  'jongleren',
  'struikelen',
  'koffie',
  'scheet',
  'opblazen',
  'helicopter',
  'tong',
  'twerken',
  'rennen',
  'wheelie',
  'drift',
  'wasstraat',
  'flits',
  'krik',
] as const;

type Actie = (typeof ACTIES)[number];

/** Banen waarin hij over de volle breedte van de chat schiet. */
const BREDE_BAAN = new Set<string>(['rennen', 'paniek', 'moonwalk', 'drift']);

/** Korte momenten die voorgaan op wat hij aan het doen is; daarna weer terug naar normaal (of weg als Claude klaar is). */
type Moment = 'ontploft' | 'boos' | 'fout' | 'klaar' | 'wakker' | 'giechel';
const DUUR: Record<Moment, number> = { ontploft: 2600, boos: 2000, fout: 1600, klaar: 2400, wakker: 800, giechel: 700 };

const CLAUDE_STAND_GELUID: Record<string, () => void> = {
  ontploft: geluid.ontploffing,
  boos: geluid.boos,
  fout: geluid.fout,
  klaar: geluid.klaar,
  wakker: geluid.wakker,
  giechel: geluid.giechel,
  toestemming: geluid.vraag,
  slaapt: geluid.slaap,
  scheet: geluid.scheet,
  struikelen: geluid.struikel,
  koffie: geluid.slurp,
  salto: geluid.springVeer,
  wheelie: geluid.springVeer,
  drift: geluid.piepBanden,
  wasstraat: geluid.wasstraat,
  flits: geluid.flitspaal,
  krik: geluid.krik,
};

const BROEKHUIS_STAND_GELUID: Record<string, () => void> = {
  ontploft: geluid.autoTotalLoss,
  boos: geluid.autoBoos,
  fout: geluid.motorStottert,
  klaar: geluid.autoKlaar,
  wakker: geluid.startMotor,
  giechel: geluid.toeter,
  toestemming: geluid.dashboardGong,
  slaapt: geluid.motorUit,
  rennen: geluid.vroem,
  wheelie: geluid.wheelieMotor,
  scheet: geluid.backfire,
  drift: geluid.piepBanden,
  breakdance: geluid.donutSpin,
  moonwalk: geluid.parkeersensor,
  salto: geluid.verkeersdrempel,
  disco: geluid.showroomTune,
  paniek: geluid.sirene,
  jongleren: geluid.pitstop,
  struikelen: geluid.slipCrash,
  koffie: geluid.snellader,
  opblazen: geluid.bandenPomp,
  helicopter: geluid.helikopterRotor,
  tong: geluid.toeter,
  twerken: geluid.lowrider,
  wasstraat: geluid.wasstraat,
  flits: geluid.flitspaal,
  krik: geluid.hefbrug,
  typen: geluid.obdScanner,
  timmeren: geluid.ratelSleutel,
  zoeken: geluid.apkKeuring,
};

const CLAUDE_KRETEN: Partial<Record<string, string[]>> = {
  rennen: ['TURBO!', 'ZOEFFF!', 'UIT DE WEG!'],
  paniek: ['AAAAH!', 'HELP!', 'BRAND?!', 'PANIEK!'],
  disco: ['YEAAAH!', 'BOOGIE!', 'FUNKY!'],
  koffie: ['MEER KOFFIE!', 'SLURP!', 'ESPRESSO!'],
  scheet: ['oeps...', 'dat was ik niet', 'pfrrt'],
  struikelen: ['AUW!', 'WIE LEGT DAT DAAR?!', 'BANAAN!'],
  breakdance: ['SPIN!', 'DROPPEN!', 'YO!'],
  moonwalk: ['HEE-HEE!', 'SMOOTH!'],
  salto: ['HOPPA!', '10/10!', 'WHOOO!'],
  jongleren: ['KIJK MAMA!', 'GEEN HANDEN!', 'OEI OEI'],
  helicopter: ['WRRRRR!', 'OPSTIJGEN!', 'MAYDAY!'],
  tong: ['BLEHHH!', 'NANANA!', 'PFFFFT!'],
  twerken: ['SHAKE IT!', 'WORK IT!'],
  opblazen: ['HNGGG!', 'POEF?'],
  wheelie: ['WHEELIE!', 'OP TWEE POTEN!', 'KIJK DAN!'],
  drift: ['SKRRRRT!', 'DRIFT KING!', 'DWARS DOOR DE BOCHT!'],
  wasstraat: ['SOPPEN!', 'SCHUIMFEEST!', 'BLINKEND SCHOON!'],
  flits: ['FLITS?!', 'PAPARAZZI!', 'IK DEED NIKS!'],
  krik: ['150 KILO!', 'LEG DAY!', 'HNGGG!'],
  typen: ['RAMMEN!', '300 WPM!', 'KLAKKLAK!'],
  timmeren: ['BAM BAM!', 'EVEN FIXEN!', 'SLOPEN!'],
  zoeken: ['HMM...', 'AHA?!', 'WAAR IS IE?!'],
};

const BROEKHUIS_KRETEN: Partial<Record<string, string[]>> = {
  rennen: ['BEWEEGT MENSEN!', 'PROEFRITJE!', 'VOL GAS!', 'EEN BROEKHUIS AUTO!'],
  paniek: ['SPOEDKLUS!', 'WAAR ZIJN DE SLEUTELS?!', 'FILE OP DE A28!', 'TOET TOET!'],
  disco: ['OCCASION VAN DE WEEK!', 'SHOWROOM SHINE!', '90+ VESTIGINGEN!'],
  koffie: ['SHOWROOM-ESPRESSO!', 'SNELLADEN 300KW!', '100% ELEKTRISCH!'],
  scheet: ['NITRO TURBO!', 'ROETFILTER VOL!', 'BACKFIRE!'],
  struikelen: ['OLIEVLEK!', 'APK AFGEKEURD!', 'LEKKE BAND!'],
  breakdance: ['DONUTS DRAAIEN!', 'OP Z’N DAK!', 'DRIFTEN!'],
  moonwalk: ['ACHTERUIT INPARKEREN!', 'PARKEERSENSOR PIEPT!', 'SPIEGELEN!'],
  salto: ['VERKEERSDREMPEL!', '4X4 TERREINPROEF!', 'VLIEGENDE START!'],
  jongleren: ['WINTERBANDENWISSEL!', '4 VELGEN TEGELIJK!', 'PITSTOP 1.9s!'],
  helicopter: ['CAMPER & FIETS & AUTO!', 'VLIEGENDE LEENFIETS!', 'MOBILITEITSPARTNER!'],
  tong: ['TOET TOET!', 'KENTEKEN: BRH-1932!', 'SINDS 1932!'],
  twerken: ['LOWRIDER HYDRAULICS!', 'SUBWOOFER TEST!', 'LUCHTVERING!'],
  opblazen: ['AIRBAG TEST!', '3.5 BAR OP DE BANDEN!', 'OVERVERHIT!'],
  wheelie: ['WHEELIE!', '400 PK KOPPEL!', 'VOL OP HET GAS!'],
  drift: ['SKRRRRT!', 'VERSE BANDJES NODIG!', 'DRIFTEN OP HET CIRCUIT!'],
  wasstraat: ['VIP WASPROGRAMMA!', 'HOTWAX & SCHUIM!', 'SHOWROOM-GLANS!'],
  flits: ['GEFLITST OP DE A28!', 'OEPS, CJIB-POST!', 'VOL IN DE ANKERS!'],
  krik: ['OP DE HEFBRUG!', 'APK ONDERZIJDE-CHECK!', 'CARTERPAN OKÉ!'],
  typen: ['OBD2 UITLEZEN...', 'RDW KENTEKENCHECK!', 'LEASEOFFERTE TIKKEN!'],
  timmeren: ['GROTE BEURT!', 'UITDEUKEN!', 'SLEUTELEN!'],
  zoeken: ['CHASSISNUMMER ZOEKEN...', 'APK-KEURING!', 'ONDER DE MOTORKAP!'],
};

const SLAAP_NA_MS = 90_000;
const TOOL_MINIMAAL_MS = 1500;
const BOOS_NA_KLIKKEN = 5;

const GEREEDSCHAP: Record<string, 'typen' | 'zoeken' | 'timmeren'> = {
  Bash: 'typen',
  BashOutput: 'typen',
  run_command: 'typen',
  Read: 'zoeken',
  read_file: 'zoeken',
  Grep: 'zoeken',
  Glob: 'zoeken',
  WebFetch: 'zoeken',
  WebSearch: 'zoeken',
  search_web: 'zoeken',
  ToolSearch: 'zoeken',
  Edit: 'timmeren',
  MultiEdit: 'timmeren',
  Write: 'timmeren',
  NotebookEdit: 'timmeren',
  FileChange: 'timmeren',
  edit_file: 'timmeren',
  write_file: 'timmeren',
};

const isSubagent = (name: string) => name === 'Agent' || name === 'Task' || name === 'invoke_subagent';

const willekeurig = (behalve?: string): Actie => {
  const keuze = ACTIES.filter((a) => a !== behalve);
  return keuze[Math.floor(Math.random() * keuze.length)];
};

const useWillekeurigeActie = () => {
  const [actie, setActie] = useState<Actie>(() => willekeurig());
  useEffect(() => {
    const timer = setInterval(() => setActie((huidig) => willekeurig(huidig)), 3400);
    return () => clearInterval(timer);
  }, []);
  return actie;
};

const OGEN = ['4,2', '4,3', '11,2', '11,3'];

/** De losse pixels van het poppetje, voor de ontploffing. */
const PIXELS: [number, number][] = [
  ...Array.from({ length: 12 * 8 }, (_, i): [number, number] => [2 + (i % 12), Math.floor(i / 12)]).filter(
    ([x, y]) => !OGEN.includes(`${x},${y}`),
  ),
  ...[0, 1, 14, 15].flatMap((x): [number, number][] => [[x, 4], [x, 5]]),
  ...[3, 5, 10, 12].flatMap((x): [number, number][] => [[x, 8], [x, 9]]),
];

// Ruimte rond het lijf voor muts, propellor, jongleerballen, scheetwolk en banaan/olievlek.
const VIEWBOX = '-5 -9 26 21';
const BREEDTE = 74;
const HOOGTE = 60;

const broekhuisScherfKleur = (x: number, y: number): string | undefined => {
  if (y >= 8) return '#1e293b';
  if (y === 0 && x >= 7 && x <= 9) return '#f18a00';
  if (y >= 1 && y <= 2 && x >= 4 && x <= 11) return '#e1f1fe';
  if (y === 5 && (x <= 3 || x >= 12)) return '#fef08a';
  if (y >= 6 && y <= 7 && x >= 5 && x <= 10) return '#facc15';
  return undefined;
};

export const Ontploffing = ({ stijl }: { stijl?: PoppetjeStijl }) => {
  const actiefStijl = useApp((s) => s.poppetjeStijl);
  const broekhuis = (stijl ?? actiefStijl) === 'broekhuis';
  const scherven = useMemo(
    () =>
      PIXELS.map(([x, y]) => {
        const hoek = Math.atan2(y - 4.5, x - 8) + (Math.random() - 0.5);
        const afstand = 10 + Math.random() * 22;
        return {
          x,
          y,
          kleur: broekhuisScherfKleur(x, y),
          stijl: {
            '--dx': `${Math.cos(hoek) * afstand}px`,
            '--dy': `${Math.sin(hoek) * afstand - 4}px`,
            '--r': `${(Math.random() - 0.5) * 720}deg`,
          } as CSSProperties,
        };
      }),
    [],
  );
  return (
    <svg
      className={`${styles.poppetje} ${broekhuis ? styles.broekhuis : ''} ${styles.ontploft}`}
      shapeRendering="crispEdges"
      viewBox={VIEWBOX}
      width={BREEDTE}
      height={HOOGTE}
    >
      <circle className={styles.ontplofFlits} cx="8" cy="4.5" r="5" />
      {scherven.map(({ x, y, kleur, stijl: s }) => (
        <rect key={`${x},${y}`} className={styles.scherf} x={x} y={y} width="1.1" height="1.1" fill={broekhuis ? kleur : undefined} style={s} />
      ))}
    </svg>
  );
};

const EMBLEEM_DRIEHOEKEN: [number, number][][] = [
  [[14.1, 0], [81.8, -39.1], [81.8, -43.7], [6.2, 0], [81.8, 43.6], [81.8, 39]],
  [[-7, 0], [-82.6, -43.7], [-82.6, 43.6]],
  [[-3.7, -5.7], [-3.7, -93], [-79.3, -49.4]],
  [[2.9, -93], [2.9, -5.7], [78.5, -49.4]],
  [[2.9, 5.7], [2.9, 93], [78.5, 49.3]],
  [[-3.7, 5.7], [-79.3, 49.3], [-3.7, 93]],
];

/** Officieel 6-driehoeken kompas-embleem van Broekhuis, direct in viewBox-coördinaten (zonder geneste SVG-transform op .lijf). */
const BroekhuisEmbleem = ({ cx, cy, r }: { cx: number; cy: number; r: number }) => {
  const s = r / 113;
  const d = EMBLEEM_DRIEHOEKEN.map(
    (punten) => `M${punten.map(([x, y]) => `${(cx + x * s).toFixed(3)},${(cy + y * s).toFixed(3)}`).join('L')}Z`,
  ).join('');
  return (
    <>
      <circle cx={cx} cy={cy} r={r} fill="#ffffff" />
      <path fill="#0072CE" d={d} />
    </>
  );
};

type FiguurProps = { stand: string; muts?: boolean; klein?: boolean; stijl?: PoppetjeStijl };

/**
 * Broekhuis-autootje: Broekhuis-blauw (#0072CE) carrosserie, voorruit met ogen, koplampen met lichtbundels,
 * geel Nederlands kenteken + "Een Broekhuis auto"-houder, Broekhuis-embleem op de grill, oranje (#F18A00) zwaailicht,
 * zijspiegels als armpjes, autobanden als voetjes en garage-gereedschap (steeksleutel, laadstekker, winterbanden).
 */
const BroekhuisFiguur = ({ stand, muts, klein }: Omit<FiguurProps, 'stijl'>) => (
  <svg
    className={`${styles.poppetje} ${styles.broekhuis} ${styles[stand] ?? ''} ${klein ? styles.klein : ''}`}
    viewBox={VIEWBOX}
    width={klein ? BREEDTE * 0.55 : BREEDTE}
    height={klein ? HOOGTE * 0.55 : HOOGTE}
  >
    {/* Olieplas + oranje garagepion bij een uitglijder */}
    <g className={styles.banaan}>
      <ellipse cx="-2" cy="9.5" rx="2.7" ry="0.7" fill="#1e293b" />
      <polygon points="-4.6,9.5 -3.6,6.1 -2.6,9.5" fill="#f18a00" />
      <rect x="-4.3" y="7.6" width="1.4" height="0.5" fill="#fff" />
    </g>
    {/* Dubbele zwarte remsporen + dikke bandenrook bij driften */}
    <g className={styles.remsporen}>
      <path d="M-4.5 9.6 Q1 8.8 6 9.7 M-4.5 10.4 Q1 9.6 6 10.5" stroke="rgb(15 23 42 / 45%)" strokeWidth="0.7" fill="none" strokeLinecap="round" />
    </g>
    <g className={styles.bandenRook}>
      <circle cx="-1.6" cy="8.5" r="1.5" fill="rgb(203 213 225 / 80%)" />
      <circle cx="-3.4" cy="7.4" r="2" fill="rgb(226 232 240 / 65%)" />
      <circle cx="0.2" cy="9.1" r="1.2" fill="rgb(148 163 184 / 70%)" />
    </g>
    {/* Oranje vonkenregen onder de achterwielen bij een wheelie */}
    <g className={styles.vonken}>
      <path d="M1.5 9.5 L-1.8 8.2 M1.2 9.8 L-2.6 9.6 M1.8 9.2 L-0.8 7.1" stroke="#facc15" strokeWidth="0.45" strokeLinecap="round" />
      <circle cx="-2.2" cy="8.4" r="0.45" fill="#f18a00" />
      <circle cx="-1.2" cy="7.2" r="0.35" fill="#fef08a" />
    </g>
    {/* Garage-hefbrug die het autootje omhoog takelt */}
    <g className={styles.hefbrug}>
      <rect x="-1.2" y="-1" width="1.1" height="11.2" rx="0.25" fill="#05223e" />
      <rect x="16.1" y="-1" width="1.1" height="11.2" rx="0.25" fill="#05223e" />
      <rect className={styles.hefbrugBalk} x="-0.4" y="9.4" width="16.8" height="0.9" rx="0.2" fill="#f18a00" />
    </g>
    {/* Uitlaatrook & oranje nitro-vlam bij turbo/scheet */}
    <g className={styles.scheetWolk}>
      <path d="M1.2 7.2 L-2.4 5.9 L-1.3 7.3 L-3 8.3 L1.2 8 Z" fill="#f18a00" />
      <circle cx="-2.4" cy="5.8" r="1.3" fill="rgb(148 163 184 / 75%)" />
      <circle cx="-4" cy="4.8" r="1.7" fill="rgb(148 163 184 / 55%)" />
    </g>
    {/* Wasstraat: draaiende blauw-oranje borstels + zeepbellen */}
    <g className={styles.wasBorstels}>
      <g className={styles.borstelLinks}>
        <circle cx="-1.6" cy="4.8" r="2.7" fill="#3199f9" opacity="0.85" />
        <path d="M-1.6 1.8 v6 M-4.6 4.8 h6 M-3.7 2.7 l4.2 4.2 M-3.7 6.9 l4.2 -4.2" stroke="#0072ce" strokeWidth="0.55" strokeLinecap="round" />
        <circle cx="-1.6" cy="4.8" r="0.8" fill="#f18a00" />
      </g>
      <g className={styles.borstelRechts}>
        <circle cx="17.6" cy="4.8" r="2.7" fill="#3199f9" opacity="0.85" />
        <path d="M17.6 1.8 v6 M14.6 4.8 h6 M15.5 2.7 l4.2 4.2 M15.5 6.9 l4.2 -4.2" stroke="#0072ce" strokeWidth="0.55" strokeLinecap="round" />
        <circle cx="17.6" cy="4.8" r="0.8" fill="#f18a00" />
      </g>
      <g className={styles.zeepbellen}>
        <circle cx="4" cy="-1.5" r="0.95" fill="rgb(225 241 254 / 85%)" stroke="#3199f9" strokeWidth="0.25" />
        <circle cx="8.5" cy="-3.2" r="1.2" fill="rgb(225 241 254 / 85%)" stroke="#3199f9" strokeWidth="0.25" />
        <circle cx="12.2" cy="-1.2" r="0.8" fill="rgb(225 241 254 / 85%)" stroke="#3199f9" strokeWidth="0.25" />
      </g>
    </g>
    {/* Nederlandse flitspaal + felle flits */}
    <g className={styles.flitspaal}>
      <rect x="18.1" y="2.2" width="0.8" height="8" fill="#64748b" />
      <rect x="16.9" y="-1.1" width="3.2" height="3.6" rx="0.4" fill="#334155" stroke="#cbd5e1" strokeWidth="0.25" />
      <circle cx="18.5" cy="0.3" r="0.85" fill="#0f172a" stroke="#f18a00" strokeWidth="0.25" />
      <circle cx="18.5" cy="1.7" r="0.4" fill="#facc15" />
      <circle className={styles.flitsLicht} cx="17.5" cy="0.3" r="7" fill="#fff" />
    </g>
    <g className={styles.lijf}>
      {/* Koplampbundels */}
      <g className={styles.lichtbundels}>
        <polygon points="2.7,5.8 -3.5,4.2 -3.5,7.4" fill="rgb(254 240 138 / 38%)" />
        <polygon points="13.3,5.8 19.5,4.2 19.5,7.4" fill="rgb(254 240 138 / 38%)" />
      </g>
      {/* Dak / cabine + motorkap / carrosserie */}
      <path className={styles.carrosserie} d="M3.2 0.2 h9.6 l1.4 3.4 h-12.4 z" />
      <rect className={styles.carrosserie} x="1.2" y="3.3" width="13.6" height="4.8" rx="1.2" />
      {/* Lichtblauwe voorruit */}
      <path className={styles.voorruit} d="M3.7 0.7 h8.6 l1 2.6 h-10.6 z" fill="#e1f1fe" />
      {/* Standaard ogen achter de voorruit + ruitenwisser-oogleden */}
      <circle className={styles.standaardOog} cx="5.4" cy="2.1" r="0.7" fill="#05223e" />
      <circle className={styles.standaardOog} cx="10.6" cy="2.1" r="0.7" fill="#05223e" />
      <rect className={styles.ooglid} x="4.5" y="1.3" width="1.8" height="1.6" />
      <rect className={styles.ooglid} x="9.7" y="1.3" width="1.8" height="1.6" />
      {/* Gekke schele ogen */}
      <g className={styles.gekkeOgen}>
        <circle cx="5.4" cy="2" r="1.25" fill="#fff" stroke="#05223e" strokeWidth="0.25" />
        <circle cx="10.6" cy="2" r="1.25" fill="#fff" stroke="#05223e" strokeWidth="0.25" />
        <circle className={styles.pupilLinks} cx="5.8" cy="1.7" r="0.52" fill="#05223e" />
        <circle className={styles.pupilRechts} cx="10.2" cy="2.3" r="0.52" fill="#05223e" />
      </g>
      <path className={styles.kruisOgen} d="M4.6 1.3l1.5 1.5M6.1 1.3l-1.5 1.5M9.9 1.3l1.5 1.5M11.4 1.3l-1.5 1.5" />
      <path className={styles.wenkbrauwen} d="M4.2 0.7l2.2 0.8M11.8 0.7l-2.2 0.8" />
      {/* Aviator race-zonnebril */}
      <g className={styles.zonnebril}>
        <rect x="3.8" y="1.1" width="3.5" height="1.9" rx="0.4" fill="#05223e" />
        <rect x="8.7" y="1.1" width="3.5" height="1.9" rx="0.4" fill="#05223e" />
        <rect x="7.1" y="1.5" width="1.8" height="0.45" fill="#05223e" />
        <path d="M4.3 1.5h1.1M9.2 1.5h1.1" stroke="#58b4fa" strokeWidth="0.3" strokeLinecap="round" />
      </g>
      {/* Koplampen + donkere grill met echt Broekhuis-embleem */}
      <circle className={styles.koplamp} cx="2.7" cy="5.2" r="0.85" fill="#fef08a" stroke="#f18a00" strokeWidth="0.25" />
      <circle className={styles.koplamp} cx="13.3" cy="5.2" r="0.85" fill="#fef08a" stroke="#f18a00" strokeWidth="0.25" />
      <rect x="4.5" y="4.3" width="7" height="1.8" rx="0.5" fill="#05223e" />
      <BroekhuisEmbleem cx={8} cy={5.2} r={0.95} />
      {/* NL Kentekenplaat met blauwe EU-strip en "Een Broekhuis auto"-plaathouder */}
      <rect x="4.6" y="6.35" width="6.8" height="1.45" rx="0.2" fill="#05223e" />
      <rect x="4.8" y="6.48" width="6.4" height="1.05" rx="0.12" fill="#facc15" />
      <rect x="4.8" y="6.48" width="0.85" height="1.05" fill="#003399" />
      <path d="M6.1 7h3.2M9.8 7h0.9" stroke="#111" strokeWidth="0.35" strokeLinecap="round" />
      {/* Tong / toeter uit de grill */}
      <path className={styles.tongUit} d="M6.7 6.1 h2.6 v1.7 a1.3 1.3 0 0 1 -2.6 0 z" />
      <ellipse className={styles.zweetdruppel} cx="13.4" cy="1.5" rx="0.55" ry="0.9" />
      {/* Kokende radiatorstoom wanneer hij woedend is */}
      <path className={styles.boosStoom} d="M4.2 -0.6 q-0.7 -1.4 0.3 -2.6 M8 -0.8 q0.6 -1.6 -0.2 -2.9 M11.8 -0.6 q0.7 -1.4 -0.3 -2.6" />
      {/* Oranje pechhulp-/werkplaats-zwaailicht op het dak */}
      <g className={styles.zwaailicht}>
        <rect x="6.9" y="-1.1" width="2.2" height="1.3" rx="0.45" fill="#f18a00" />
        <rect x="6.6" y="-0.1" width="2.8" height="0.4" rx="0.15" fill="#05223e" />
        <path className={styles.zwaaiStraal} d="M5.5 -1.4 L3.5 -2.6 M10.5 -1.4 L12.5 -2.6 M8 -1.6 L8 -3.3" stroke="#f18a00" strokeWidth="0.45" strokeLinecap="round" />
      </g>
      {/* Zijspiegels als armpjes */}
      <rect className={styles.armLinks} x="-0.4" y="3.5" width="1.9" height="1.4" rx="0.45" />
      <g className={styles.armRechts}>
        <rect x="14.5" y="3.5" width="1.9" height="1.4" rx="0.45" />
        {/* Edit-tool: steeksleutel (moersleutel) in plaats van hamer */}
        <g className={styles.hamer}>
          <rect x="15.3" y="0.3" width="0.75" height="3.8" rx="0.2" fill="#94a3b8" />
          <path d="M14.5 -0.6 a1.2 1.2 0 1 0 2.3 0 l-0.55 0.7 h-1.2 z" fill="#cbd5e1" />
        </g>
        {/* Read/Grep-tool: APK-zaklamp / loep */}
        <g className={styles.vergrootglas}>
          <path className={styles.handvat} d="M15.6 4l1-1.3" />
          <circle className={styles.lens} cx="17.4" cy="1.8" r="1.35" />
        </g>
        {/* Koffie / EV-snellader: oranje Broekhuis-mok met bliksemschicht */}
        <g className={styles.koffieMok}>
          <rect x="15.3" y="1.8" width="2.8" height="3.2" rx="0.35" fill="#f18a00" />
          <polygon points="16.9,2.3 16.1,3.5 16.7,3.5 16.4,4.6 17.4,3.3 16.8,3.3" fill="#fff" />
          <path d="M18.1 2.4 h0.7 a0.65 0.65 0 0 1 0 1.3 h-0.7" fill="none" stroke="#f18a00" strokeWidth="0.45" />
          <path className={styles.stoom} d="M16.1 1.4 q0.3 -0.7 0 -1.3 M17.3 1.4 q0.3 -0.7 0 -1.3" />
        </g>
      </g>
      {/* Bash-tool: blauwe OBD2-diagnoselaptop */}
      <g className={styles.toetsenbord}>
        <rect x="1" y="6.6" width="14" height="0.9" rx="0.2" fill="#05223e" />
        <rect x="6.5" y="6.85" width="3" height="0.4" rx="0.1" fill="#3199f9" />
      </g>
      {/* Helikopter / Mobiliteit: dakdrager met oranje Broekhuis-propellor */}
      <g className={styles.propellor}>
        <rect x="4.5" y="-0.3" width="7" height="0.45" rx="0.15" fill="#05223e" />
        <rect x="7.6" y="-2.3" width="0.8" height="2.2" fill="#64748b" />
        <ellipse className={styles.blad} cx="8" cy="-2.4" rx="4.8" ry="0.55" fill="#f18a00" />
        <circle cx="8" cy="-2.4" r="0.65" fill="#0072ce" />
      </g>
      {muts && (
        <g className={styles.muts}>
          <path className={styles.mutsRood} d="M4 0.3L12.5 -4.9L12.8 0.3z" />
          <rect className={styles.mutsWit} x="3.4" y="-0.6" width="10" height="1.2" rx="0.6" />
          <circle className={styles.mutsWit} cx="12.7" cy="-5" r="0.9" />
        </g>
      )}
    </g>
    {/* Jongleren met 3 autobanden/lichtmetalen velgen (bandenwissel!) */}
    <g className={styles.ballen}>
      <g className={styles.bal1}>
        <circle cx="3" cy="-2" r="1.25" fill="#1e293b" />
        <circle cx="3" cy="-2" r="0.55" fill="#e2e8f0" />
      </g>
      <g className={styles.bal2}>
        <circle cx="8" cy="-5.2" r="1.25" fill="#1e293b" />
        <circle cx="8" cy="-5.2" r="0.55" fill="#f18a00" />
      </g>
      <g className={styles.bal3}>
        <circle cx="13" cy="-2" r="1.25" fill="#1e293b" />
        <circle cx="13" cy="-2" r="0.55" fill="#3199f9" />
      </g>
    </g>
    <g className={styles.sterretjes}>
      <text x="4" y="-2.5">★</text>
      <text x="12" y="-3.5">⚙</text>
    </g>
    {/* Autobanden met lichtmetalen velgen als voetjes */}
    <g className={styles.poot}>
      <rect x="2.1" y="7.7" width="2.2" height="2.3" rx="0.6" fill="#1e293b" />
      <circle cx="3.2" cy="8.85" r="0.55" fill="#cbd5e1" />
    </g>
    <g className={`${styles.poot} ${styles.pootAnders}`}>
      <rect x="4.8" y="7.7" width="1.9" height="2.2" rx="0.55" fill="#1e293b" />
      <circle cx="5.75" cy="8.8" r="0.45" fill="#cbd5e1" />
    </g>
    <g className={styles.poot}>
      <rect x="9.3" y="7.7" width="1.9" height="2.2" rx="0.55" fill="#1e293b" />
      <circle cx="10.25" cy="8.8" r="0.45" fill="#cbd5e1" />
    </g>
    <g className={`${styles.poot} ${styles.pootAnders} ${styles.pootLaatst}`}>
      <rect x="11.7" y="7.7" width="2.2" height="2.3" rx="0.6" fill="#1e293b" />
      <circle cx="12.8" cy="8.85" r="0.55" fill="#cbd5e1" />
    </g>
    <text className={styles.vraag} x="8" y="-5.6">?</text>
    <g className={styles.zzz}>
      <text x="12" y="-2">z</text>
      <text x="14" y="-4">z</text>
      <text x="16" y="-6">z</text>
    </g>
    <text className={styles.hihi} x="13" y="-2.5">toet!</text>
  </svg>
);

/** Klassiek oranje Claude-poppetje (16 x 10 pixelraster) met alle gekke attributen. */
const ClaudeFiguur = ({ stand, muts, klein }: Omit<FiguurProps, 'stijl'>) => (
  <svg
    className={`${styles.poppetje} ${styles[stand] ?? ''} ${klein ? styles.klein : ''}`}
    viewBox={VIEWBOX}
    width={klein ? BREEDTE * 0.55 : BREEDTE}
    height={klein ? HOOGTE * 0.55 : HOOGTE}
  >
    <g className={styles.banaan}>
      <path d="M-3.5 9.6 Q-1.5 7.4 1.2 9.4 Q-1.2 10.4 -3.5 9.6 Z" fill="#ffd23f" />
      <path d="M-1.5 8.3 L-1.2 7.5" stroke="#8b5a2b" strokeWidth="0.4" strokeLinecap="round" />
    </g>
    <g className={styles.remsporen}>
      <path d="M-4.5 9.8 Q1 9 6 9.9" stroke="rgb(15 23 42 / 38%)" strokeWidth="0.8" fill="none" strokeLinecap="round" />
    </g>
    <g className={styles.bandenRook}>
      <circle cx="-1.6" cy="8.5" r="1.4" fill="rgb(203 213 225 / 80%)" />
      <circle cx="-3.3" cy="7.4" r="1.9" fill="rgb(226 232 240 / 65%)" />
    </g>
    <g className={styles.vonken}>
      <path d="M2 9.5 L-1.6 8.2 M1.6 9.8 L-2.4 9.6 M2.2 9.2 L-0.6 7.1" stroke="#ffd23f" strokeWidth="0.45" strokeLinecap="round" />
      <circle cx="-2" cy="8.4" r="0.45" fill="#f18a00" />
    </g>
    <g className={styles.scheetWolk}>
      <circle cx="-1.5" cy="6.5" r="1.4" />
      <circle cx="-3" cy="5.5" r="1.8" />
      <circle cx="-2.4" cy="7.5" r="1.2" />
    </g>
    <g className={styles.wasBorstels}>
      <g className={styles.borstelLinks}>
        <circle cx="-1.6" cy="4.8" r="2.6" fill="#60a5fa" opacity="0.85" />
        <path d="M-1.6 2 v5.6 M-4.4 4.8 h5.6 M-3.6 2.8 l4 4 M-3.6 6.8 l4 -4" stroke="#2563eb" strokeWidth="0.5" strokeLinecap="round" />
      </g>
      <g className={styles.borstelRechts}>
        <circle cx="17.6" cy="4.8" r="2.6" fill="#60a5fa" opacity="0.85" />
        <path d="M17.6 2 v5.6 M14.8 4.8 h5.6 M15.6 2.8 l4 4 M15.6 6.8 l4 -4" stroke="#2563eb" strokeWidth="0.5" strokeLinecap="round" />
      </g>
      <g className={styles.zeepbellen}>
        <circle cx="4" cy="-1.5" r="0.95" fill="rgb(225 241 254 / 85%)" stroke="#60a5fa" strokeWidth="0.25" />
        <circle cx="8.5" cy="-3.2" r="1.2" fill="rgb(225 241 254 / 85%)" stroke="#60a5fa" strokeWidth="0.25" />
        <circle cx="12.2" cy="-1.2" r="0.8" fill="rgb(225 241 254 / 85%)" stroke="#60a5fa" strokeWidth="0.25" />
      </g>
    </g>
    <g className={styles.flitspaal}>
      <rect x="18.1" y="2.2" width="0.8" height="8" fill="#64748b" />
      <rect x="16.9" y="-1.1" width="3.2" height="3.6" rx="0.4" fill="#334155" stroke="#cbd5e1" strokeWidth="0.25" />
      <circle cx="18.5" cy="0.3" r="0.85" fill="#0f172a" stroke="#ffd23f" strokeWidth="0.25" />
      <circle className={styles.flitsLicht} cx="17.5" cy="0.3" r="7" fill="#fff" />
    </g>
    <g className={styles.lijf}>
      {/* Zware halter voor gewichtheffen */}
      <g className={styles.halter}>
        <path d="M-1.8 -2.2 Q8 -3.4 17.8 -2.2" stroke="#94a3b8" strokeWidth="0.6" fill="none" strokeLinecap="round" />
        <rect x="-3" y="-4.3" width="1.5" height="4.2" rx="0.35" fill="#1e293b" />
        <rect x="-1.4" y="-3.7" width="1" height="3" rx="0.25" fill="#475569" />
        <rect x="17.5" y="-4.3" width="1.5" height="4.2" rx="0.35" fill="#1e293b" />
        <rect x="16.4" y="-3.7" width="1" height="3" rx="0.25" fill="#475569" />
      </g>
      <path fillRule="evenodd" d="M2 0h12v8H2z M4 2h1v2H4z M11 2h1v2h-1z" />
      <rect className={styles.ooglid} x="4" y="2" width="1" height="2" />
      <rect className={styles.ooglid} x="11" y="2" width="1" height="2" />
      <g className={styles.gekkeOgen}>
        <circle cx="4.5" cy="3" r="1.35" fill="#fff" />
        <circle cx="11.5" cy="3" r="1.35" fill="#fff" />
        <circle className={styles.pupilLinks} cx="4.9" cy="2.6" r="0.55" fill="#111" />
        <circle className={styles.pupilRechts} cx="11.1" cy="3.4" r="0.55" fill="#111" />
      </g>
      <path className={styles.kruisOgen} d="M3.7 2.2l1.6 1.6M5.3 2.2l-1.6 1.6M10.7 2.2l1.6 1.6M12.3 2.2l-1.6 1.6" />
      <path className={styles.wenkbrauwen} d="M3.4 0.8l2.4 0.9M12.6 0.8l-2.4 0.9" />
      <g className={styles.zonnebril}>
        <rect x="2.6" y="1.7" width="4.1" height="2.4" rx="0.4" fill="#111" />
        <rect x="9.3" y="1.7" width="4.1" height="2.4" rx="0.4" fill="#111" />
        <rect x="6.5" y="2.2" width="3" height="0.6" fill="#111" />
        <path d="M3.2 2.2h1.3M9.9 2.2h1.3" stroke="#fff" strokeWidth="0.35" strokeLinecap="round" />
      </g>
      <path className={styles.tongUit} d="M6.6 5.6 h2.8 v1.8 a1.4 1.4 0 0 1 -2.8 0 z" />
      <ellipse className={styles.zweetdruppel} cx="13.2" cy="1.6" rx="0.55" ry="0.9" />
      <path className={styles.boosStoom} d="M4.2 -0.6 q-0.7 -1.4 0.3 -2.6 M8 -0.8 q0.6 -1.6 -0.2 -2.9 M11.8 -0.6 q0.7 -1.4 -0.3 -2.6" />
      <rect className={styles.armLinks} x="0" y="4" width="2.05" height="2" />
      <g className={styles.armRechts}>
        <rect x="13.95" y="4" width="2.05" height="2" />
        <g className={styles.hamer}>
          <rect className={styles.steel} x="15.2" y="0.6" width="0.7" height="4" />
          <rect className={styles.kop} x="14.2" y="-0.2" width="2.7" height="1.3" />
        </g>
        <g className={styles.vergrootglas}>
          <path className={styles.handvat} d="M15.6 4.4l1-1.3" />
          <circle className={styles.lens} cx="17.4" cy="2.1" r="1.3" />
        </g>
        <g className={styles.koffieMok}>
          <rect x="15.2" y="2.2" width="2.8" height="3.1" rx="0.35" fill="#fff" />
          <rect x="15.5" y="2.6" width="2.2" height="1" fill="#5c3a21" />
          <path d="M18 2.8 h0.8 a0.7 0.7 0 0 1 0 1.4 h-0.8" fill="none" stroke="#fff" strokeWidth="0.45" />
          <path className={styles.stoom} d="M16 1.8 q0.3 -0.7 0 -1.3 M17.2 1.8 q0.3 -0.7 0 -1.3" />
        </g>
      </g>
      <rect className={styles.toetsenbord} x="1" y="6.6" width="14" height="0.9" rx="0.2" />
      <g className={styles.propellor}>
        <rect x="7.6" y="-2.2" width="0.8" height="2.2" fill="#888" />
        <ellipse className={styles.blad} cx="8" cy="-2.3" rx="4.4" ry="0.55" fill="#3b82f6" />
        <circle cx="8" cy="-2.3" r="0.65" fill="#ffd23f" />
      </g>
      {muts && (
        <g className={styles.muts}>
          <path className={styles.mutsRood} d="M3 0L12.5 -5.2L13 0z" />
          <rect className={styles.mutsWit} x="2.4" y="-0.9" width="11.2" height="1.3" rx="0.6" />
          <circle className={styles.mutsWit} cx="12.7" cy="-5.3" r="0.9" />
        </g>
      )}
    </g>
    <g className={styles.ballen}>
      <circle className={styles.bal1} cx="3" cy="-2" r="1.1" fill="#ef4444" />
      <circle className={styles.bal2} cx="8" cy="-5" r="1.1" fill="#eab308" />
      <circle className={styles.bal3} cx="13" cy="-2" r="1.1" fill="#22c55e" />
    </g>
    <g className={styles.sterretjes}>
      <text x="4" y="-2.5">★</text>
      <text x="12" y="-3.5">✦</text>
    </g>
    <rect className={styles.poot} x="3" y="7.95" width="1" height="2.05" />
    <rect className={`${styles.poot} ${styles.pootAnders}`} x="5" y="7.95" width="1" height="2.05" />
    <rect className={styles.poot} x="10" y="7.95" width="1" height="2.05" />
    <rect className={`${styles.poot} ${styles.pootAnders} ${styles.pootLaatst}`} x="12" y="7.95" width="1" height="2.05" />
    <text className={styles.vraag} x="8" y="-5.6">?</text>
    <g className={styles.zzz}>
      <text x="12" y="-2">z</text>
      <text x="14" y="-4">z</text>
      <text x="16" y="-6">z</text>
    </g>
    <text className={styles.hihi} x="13" y="-2.5">hihi</text>
  </svg>
);

export const Figuur = ({ stand, muts, klein, stijl }: FiguurProps) => {
  const actiefStijl = useApp((s) => s.poppetjeStijl);
  return (stijl ?? actiefStijl) === 'broekhuis' ? (
    <BroekhuisFiguur stand={stand} muts={muts} klein={klein} />
  ) : (
    <ClaudeFiguur stand={stand} muts={muts} klein={klein} />
  );
};

/**
 * Het poppetje onderaan de chat (Broekhuis-autootje of Claude-robot): haalt allerlei gekke capriolen uit zolang Claude bezig is.
 * Alleen het poppetje van het actieve tabblad maakt geluid; de andere tabbladen zijn ook gemount.
 */
const Poppetje = ({ tabId, actief: actiefTab }: { tabId: number; actief: boolean }) => {
  const actief = useApp((s) => s.geluid) && actiefTab;
  const kerst = useApp((s) => s.kerst);
  const poppetjeStijl = useApp((s) => s.poppetjeStijl);
  const isBroekhuis = poppetjeStijl === 'broekhuis';
  const running = useTabState(tabId, (s) => s.running);
  const gestopt = useTabState(tabId, (s) => s.gestopt);
  const items = useTabState(tabId, (s) => s.items);
  const wacht = useTabState(tabId, (s) => s.permissions.length > 0 || s.questions.length > 0);
  const context = useTabState(tabId, (s) => s.context?.percentage ?? 0);
  const voorbereiding = useTabState(tabId, (s) => s.voorbereiding);
  const [recenteTool, setRecenteTool] = useState<string | null>(null);
  const willekeurigeActie = useWillekeurigeActie();
  const [geforceerdeActie, setGeforceerdeActie] = useState<Actie | null>(null);
  const [kreet, setKreet] = useState<string | null>(null);
  const [moment, setMoment] = useState<Moment | null>(null);
  const [slaapt, setSlaapt] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const actieTimer = useRef<number | undefined>(undefined);
  const klikken = useRef<number[]>([]);

  const actiefRef = useRef(actief);
  actiefRef.current = actief;

  const toon = useCallback((m: Moment) => {
    window.clearTimeout(timer.current);
    setMoment(m);
    timer.current = window.setTimeout(() => setMoment(null), DUUR[m]);
    if (actiefRef.current) {
      const map = useApp.getState().poppetjeStijl === 'broekhuis' ? BROEKHUIS_STAND_GELUID : CLAUDE_STAND_GELUID;
      map[m]?.();
    }
  }, []);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      window.clearTimeout(actieTimer.current);
    },
    [],
  );

  // Tussendoor pruttelt het autootje stationair (of brabbelt het robotje) af en toe wat.
  const brabbelt = actief && running && !moment && !slaapt && !wacht;
  useEffect(() => {
    if (!brabbelt) {
      return undefined;
    }
    const speel = () => {
      if (useApp.getState().poppetjeStijl === 'broekhuis') {
        geluid.stationair();
      } else {
        geluid.brabbel();
      }
    };
    let volgende: number;
    const plan = () => {
      volgende = window.setTimeout(() => {
        speel();
        plan();
      }, 3000 + Math.random() * 5000);
    };
    speel();
    plan();
    return () => window.clearTimeout(volgende);
  }, [brabbelt, isBroekhuis]);

  useEffect(() => {
    if (actief && running && wacht) {
      if (isBroekhuis) {
        geluid.dashboardGong();
      } else {
        geluid.vraag();
      }
    }
  }, [actief, running, wacht, isBroekhuis]);

  useEffect(() => {
    if (actief && slaapt) {
      if (isBroekhuis) {
        geluid.motorUit();
      } else {
        geluid.slaap();
      }
    }
  }, [actief, slaapt, isBroekhuis]);

  let bezigMet: string | null = null;
  let subagent = false;
  let laatsteFout: string | null = null;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind !== 'tool') {
      continue;
    }
    if (!item.done && isSubagent(item.name)) {
      subagent = true;
    } else if (!item.done && bezigMet === null) {
      bezigMet = item.name;
    }
    if (item.isError && laatsteFout === null) {
      laatsteFout = item.id;
    }
  }

  const huidigeTool = bezigMet ?? voorbereiding;
  const vasthouden = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!huidigeTool || isSubagent(huidigeTool)) {
      return;
    }
    setRecenteTool(huidigeTool);
    window.clearTimeout(vasthouden.current);
    vasthouden.current = window.setTimeout(() => setRecenteTool(null), TOOL_MINIMAAL_MS);
  }, [huidigeTool]);
  useEffect(() => () => window.clearTimeout(vasthouden.current), []);

  useEffect(() => {
    if (gestopt) {
      toon('ontploft');
    }
  }, [gestopt, toon]);

  const vorigeFout = useRef(laatsteFout);
  useEffect(() => {
    if (laatsteFout && laatsteFout !== vorigeFout.current && running) {
      toon('fout');
    }
    vorigeFout.current = laatsteFout;
  }, [laatsteFout, running, toon]);

  const vorigeRunning = useRef(running);
  useEffect(() => {
    if (vorigeRunning.current && !running && Date.now() - gestopt > DUUR.ontploft) {
      toon('klaar');
    }
    vorigeRunning.current = running;
  }, [running, gestopt, toon]);

  const slaaptNu = useRef(false);
  useEffect(() => {
    if (slaaptNu.current) {
      slaaptNu.current = false;
      setSlaapt(false);
      if (running) {
        toon('wakker');
      }
    }
    if (!running) {
      return undefined;
    }
    const slaapTimer = window.setTimeout(() => {
      slaaptNu.current = true;
      setSlaapt(true);
    }, SLAAP_NA_MS);
    return () => window.clearTimeout(slaapTimer);
  }, [items, running, toon]);

  const actieveActie = geforceerdeActie ?? willekeurigeActie;
  const stand =
    moment ??
    (wacht
      ? 'toestemming'
      : slaapt
        ? 'slaapt'
        : geforceerdeActie ?? (GEREEDSCHAP[huidigeTool ?? recenteTool ?? ''] || actieveActie));

  const actieGeluiden = isBroekhuis ? BROEKHUIS_STAND_GELUID : CLAUDE_STAND_GELUID;
  const kretenMap = isBroekhuis ? BROEKHUIS_KRETEN : CLAUDE_KRETEN;

  useEffect(() => {
    if (!running || moment || slaapt || wacht) {
      setKreet(null);
      return undefined;
    }
    const fn = actieGeluiden[stand];
    if (actiefRef.current && fn) {
      fn();
    }
    const opties = kretenMap[stand];
    if (opties && (geforceerdeActie || Math.random() < 0.7)) {
      setKreet(opties[Math.floor(Math.random() * opties.length)]);
      const t = window.setTimeout(() => setKreet(null), 2300);
      return () => window.clearTimeout(t);
    }
    setKreet(null);
    return undefined;
  }, [stand, running, moment, slaapt, wacht, geforceerdeActie, isBroekhuis]);

  const klik = () => {
    const nu = Date.now();
    klikken.current = [...klikken.current.filter((t) => nu - t < 2000), nu];
    if (klikken.current.length >= BOOS_NA_KLIKKEN) {
      klikken.current = [];
      setGeforceerdeActie(null);
      toon('boos');
    } else if (moment !== 'boos') {
      const volgende = willekeurig(stand);
      setGeforceerdeActie(volgende);
      window.clearTimeout(actieTimer.current);
      actieTimer.current = window.setTimeout(() => setGeforceerdeActie(null), 3500);
      if (actiefRef.current && !actieGeluiden[volgende]) {
        if (isBroekhuis) {
          geluid.toeter();
        } else {
          geluid.giechel();
        }
      }
    }
  };

  if (!running && moment === null) {
    return null;
  }

  const datum = new Date();
  const mutsOp = kerst && datum.getMonth() === 11;
  const april = datum.getMonth() === 3 && datum.getDate() === 1;
  const breed = BREDE_BAAN.has(stand);

  return (
    <button
      type="button"
      className={`${styles.baan} ${april ? styles.april : ''} ${breed ? styles.rent : ''}`}
      onClick={klik}
      title="Klik voor een gekke stunt!"
      aria-label={moment === 'ontploft' ? 'Claude is gestopt' : running ? 'Claude is bezig' : 'Claude is klaar'}
      style={{ '--buik': 1 + Math.min(context, 100) / 250 } as CSSProperties}
    >
      <span className={`${styles.rijder} ${breed ? (styles[`baan_${stand}`] ?? '') : ''}`}>
        {kreet && moment === null && <span className={styles.kreet}>{kreet}</span>}
        <span className={styles.buik}>
          {moment === 'ontploft' ? <Ontploffing /> : <Figuur stand={stand} muts={mutsOp} />}
        </span>
      </span>
      {subagent && moment !== 'ontploft' && <Figuur stand={willekeurig(stand)} muts={mutsOp} klein />}
    </button>
  );
};

/** Klein poppetje voor de tabbalk, op tabbladen waar Claude bezig is. Volgt ook het Broekhuis/Claude-thema. */
export const PoppetjeIcoon = () => {
  const broekhuis = useApp((s) => s.poppetjeStijl) === 'broekhuis';
  if (broekhuis) {
    return (
      <svg className={`${styles.icoon} ${styles.broekhuisIcoon}`} viewBox="0 0 16 10" width="16" height="10" aria-hidden>
        <path d="M3 0.5h10l1.5 3h-13z" fill="#0072ce" />
        <rect x="1" y="3" width="14" height="4.8" rx="1.2" fill="#0072ce" />
        <path d="M3.8 1.1h8.4l0.9 2.1H2.9z" fill="#e1f1fe" />
        <circle cx="2.6" cy="5.2" r="0.9" fill="#fef08a" />
        <circle cx="13.4" cy="5.2" r="0.9" fill="#fef08a" />
        <rect x="5.2" y="5.8" width="5.6" height="1.2" rx="0.2" fill="#facc15" />
        <rect className={styles.poot} x="2.2" y="7.8" width="2.2" height="2.2" rx="0.6" fill="#1e293b" />
        <rect className={`${styles.poot} ${styles.pootAnders}`} x="11.6" y="7.8" width="2.2" height="2.2" rx="0.6" fill="#1e293b" />
      </svg>
    );
  }
  return (
    <svg className={styles.icoon} viewBox="0 0 16 10" width="16" height="10" aria-hidden>
      <path fillRule="evenodd" d="M2 0h12v8H2z M4 2h1v2H4z M11 2h1v2h-1z M0 4h2v2H0z M14 4h2v2h-2z" />
      <rect className={styles.poot} x="3" y="8" width="1" height="2" />
      <rect className={`${styles.poot} ${styles.pootAnders}`} x="5" y="8" width="1" height="2" />
      <rect className={styles.poot} x="10" y="8" width="1" height="2" />
      <rect className={`${styles.poot} ${styles.pootAnders}`} x="12" y="8" width="1" height="2" />
    </svg>
  );
};

const EENMALIG = new Set(['ontploft', 'fout', 'klaar']);

const SHOWCASE_ITEMS: {
  stand: string;
  labelClaude: string;
  labelBroekhuis: string;
  kreetClaude?: string;
  kreetBroekhuis?: string;
}[] = [
  { stand: 'rennen', labelClaude: 'Turbo-sprint', labelBroekhuis: 'Proefrit ("Beweegt mensen!")', kreetClaude: 'TURBO!', kreetBroekhuis: 'BEWEEGT MENSEN!' },
  { stand: 'drift', labelClaude: 'Tornado-drift', labelBroekhuis: 'Burnout & driften', kreetClaude: 'SKRRRRT!', kreetBroekhuis: 'SKRRRRT!' },
  { stand: 'wheelie', labelClaude: 'Steigeren', labelBroekhuis: 'Wheelie + vonkenregen', kreetClaude: 'WHEELIE!', kreetBroekhuis: '400 PK KOPPEL!' },
  { stand: 'wasstraat', labelClaude: 'Schuimbad', labelBroekhuis: 'VIP Wasstraat', kreetClaude: 'SCHUIMFEEST!', kreetBroekhuis: 'SHOWROOM-GLANS!' },
  { stand: 'flits', labelClaude: 'Paparazzi!', labelBroekhuis: 'Geflitst op de A28!', kreetClaude: 'PAPARAZZI!', kreetBroekhuis: 'OEPS, CJIB-POST!' },
  { stand: 'krik', labelClaude: 'Gewichtheffen', labelBroekhuis: 'Op de garage-hefbrug', kreetClaude: '150 KILO!', kreetBroekhuis: 'OP DE HEFBRUG!' },
  { stand: 'breakdance', labelClaude: 'Breakdance', labelBroekhuis: 'Donuts op z’n dak', kreetClaude: 'SPIN!', kreetBroekhuis: 'DONUTS DRAAIEN!' },
  { stand: 'moonwalk', labelClaude: 'Moonwalk', labelBroekhuis: 'Achteruit inparkeren', kreetClaude: 'HEE-HEE!', kreetBroekhuis: 'PARKEERSENSOR PIEPT!' },
  { stand: 'salto', labelClaude: 'Salto', labelBroekhuis: 'Verkeersdrempel-sprong', kreetClaude: '10/10!', kreetBroekhuis: 'VERKEERSDREMPEL!' },
  { stand: 'disco', labelClaude: 'Disco', labelBroekhuis: 'Occasion van de week', kreetClaude: 'FUNKY!', kreetBroekhuis: 'SHOWROOM SHINE!' },
  { stand: 'paniek', labelClaude: 'Paniek', labelBroekhuis: 'Spoedklus + zwaailicht', kreetClaude: 'AAAAH!', kreetBroekhuis: 'FILE OP DE A28!' },
  { stand: 'jongleren', labelClaude: 'Jongleren', labelBroekhuis: 'Winterbandenwissel', kreetClaude: 'GEEN HANDEN!', kreetBroekhuis: 'PITSTOP 1.9s!' },
  { stand: 'struikelen', labelClaude: 'Bananenschil', labelBroekhuis: 'Olievlek & garagepion', kreetClaude: 'AUW!', kreetBroekhuis: 'APK AFGEKEURD!' },
  { stand: 'koffie', labelClaude: 'Koffie-overdosis', labelBroekhuis: '300kW Snelladen / Espresso', kreetClaude: 'MEER KOFFIE!', kreetBroekhuis: 'SNELLADEN 300KW!' },
  { stand: 'scheet', labelClaude: 'Scheet-raket', labelBroekhuis: 'Nitro-backfire', kreetClaude: 'oeps...', kreetBroekhuis: 'NITRO TURBO!' },
  { stand: 'opblazen', labelClaude: 'Kogelvis', labelBroekhuis: 'Airbag / 3.5 bar test', kreetClaude: 'HNGGG!', kreetBroekhuis: 'AIRBAG TEST!' },
  { stand: 'helicopter', labelClaude: 'Propellorpet', labelBroekhuis: 'Dakdrager-helikopter', kreetClaude: 'WRRRRR!', kreetBroekhuis: 'MOBILITEITSPARTNER!' },
  { stand: 'tong', labelClaude: 'Gekke bek', labelBroekhuis: 'Claxon & gekke koplampen', kreetClaude: 'BLEHHH!', kreetBroekhuis: 'TOET TOET!' },
  { stand: 'twerken', labelClaude: 'Twerken', labelBroekhuis: 'Lowrider luchtvering', kreetClaude: 'SHAKE IT!', kreetBroekhuis: 'LOWRIDER HYDRAULICS!' },
  { stand: 'typen', labelClaude: 'Bash (rammen)', labelBroekhuis: 'Bash (OBD2 / RDW-check)', kreetClaude: '300 WPM!', kreetBroekhuis: 'OBD2 UITLEZEN...' },
  { stand: 'timmeren', labelClaude: 'Edit (slopen)', labelBroekhuis: 'Edit (grote beurt sleutelen)', kreetClaude: 'BAM BAM!', kreetBroekhuis: 'GROTE BEURT!' },
  { stand: 'zoeken', labelClaude: 'Read/Grep (speuren)', labelBroekhuis: 'Read/Grep (APK-keuring)', kreetClaude: 'WAAR IS IE?!', kreetBroekhuis: 'APK-KEURING!' },
  { stand: 'toestemming', labelClaude: 'Wacht op antwoord', labelBroekhuis: 'Wacht bij slagboom' },
  { stand: 'slaapt', labelClaude: 'In slaap gevallen', labelBroekhuis: 'Motor uit (parkeerstand)' },
  { stand: 'klaar', labelClaude: 'Klaar-salto!', labelBroekhuis: 'Afgeleverd! (klik)' },
  { stand: 'boos', labelClaude: '5× klikken (woedend)', labelBroekhuis: '5× klikken (motor kookt!)' },
  { stand: 'fout', labelClaude: 'Tool fout (klik)', labelBroekhuis: 'Tool fout (pech onderweg)' },
  { stand: 'ontploft', labelClaude: 'Stop (ontploft)', labelBroekhuis: 'Stop (total loss!)' },
];

export const PoppetjeShowcase = () => {
  const kerst = useApp((s) => s.kerst);
  const poppetjeStijl = useApp((s) => s.poppetjeStijl);
  const isBroekhuis = poppetjeStijl === 'broekhuis';
  const [herstart, setHerstart] = useState(0);
  const muts = kerst && new Date().getMonth() === 11;

  const speelGeluid = (stand: string) => {
    const map = isBroekhuis ? BROEKHUIS_STAND_GELUID : CLAUDE_STAND_GELUID;
    const fn = map[stand];
    if (fn) {
      fn();
    } else if (isBroekhuis) {
      geluid.toeter();
    } else {
      geluid.giechel();
    }
  };

  return (
    <Dialog
      wide
      onClose={closePoppetjeShowcase}
      title={
        <div className={styles.showcaseHeader}>
          <span>{isBroekhuis ? 'Broekhuis-autootje — alle moves' : 'Claude-poppetje — alle moves'}</span>
          <Segmentbalk
            label="Poppetje-stijl"
            opties={[
              { waarde: 'broekhuis', label: 'Broekhuis' },
              { waarde: 'claude', label: 'Claude' },
            ]}
            waarde={poppetjeStijl}
            onKies={(waarde) => setPoppetjeStijl(waarde as PoppetjeStijl)}
          />
        </div>
      }
    >
      <div className={styles.showcaseGrid}>
        {SHOWCASE_ITEMS.map(({ stand, labelClaude, labelBroekhuis, kreetClaude, kreetBroekhuis }) => {
          const breed = BREDE_BAAN.has(stand);
          const label = isBroekhuis ? labelBroekhuis : labelClaude;
          const kreet = isBroekhuis ? kreetBroekhuis : kreetClaude;
          return (
            <button
              key={stand}
              type="button"
              className={`${styles.showcaseKaart} ${breed ? styles.showcaseBreed : ''}`}
              onClick={() => {
                speelGeluid(stand);
                if (EENMALIG.has(stand)) {
                  setHerstart((n) => n + 1);
                }
              }}
            >
              <div className={styles.showcasePodium}>
                <span className={`${styles.rijder} ${breed ? (styles[`baan_${stand}`] ?? '') : ''}`}>
                  {kreet && <span className={styles.kreet}>{kreet}</span>}
                  <span className={styles.buik}>
                    {stand === 'ontploft' ? (
                      <Ontploffing key={`${poppetjeStijl}-${herstart}`} stijl={poppetjeStijl} />
                    ) : (
                      <Figuur key={`${poppetjeStijl}-${EENMALIG.has(stand) ? herstart : stand}`} stand={stand} muts={muts} stijl={poppetjeStijl} />
                    )}
                  </span>
                </span>
              </div>
              <span className={styles.showcaseLabel}>{label}</span>
            </button>
          );
        })}
      </div>
    </Dialog>
  );
};

export default Poppetje;

import { ButtonHTMLAttributes, CSSProperties, InputHTMLAttributes, ReactNode } from 'react';
import styles from './knoppen.module.scss';

/*
 * Standaardbediening van de app in de stijl van het invoerveld (composer): plat, dunne lijnen, kale knoppen.
 * Zelfde namen en props als de Vertex-componenten in ../../vertex, zodat die het design system blijven
 * en de app hier één plek heeft voor de rustigere variant. Chip en Schakelaar komen ongewijzigd uit Vertex.
 */
export { Chip, Schakelaar } from '../../vertex';

const klassen = (...namen: (string | false | undefined)[]) => namen.filter(Boolean).join(' ');

type KnopProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** Primair (effen accent), secundair (dunne lijn), tertiair (alleen tekst), destructief (rode tekst). */
  variant?: 'primair' | 'secundair' | 'tertiair' | 'destructief';
  maat?: 'l' | 'm' | 's';
  href?: string;
  /** Icoon vooraan, bijvoorbeeld <Upload />. */
  icoon?: ReactNode;
};

export const Knop = ({ variant = 'secundair', maat = 'm', href, icoon, children, className, ...rest }: KnopProps) => {
  const klas = klassen(styles.knop, styles[variant], styles[maat], className);
  const inhoud = (
    <>
      {icoon && <span className={styles.icoon}>{icoon}</span>}
      {children}
    </>
  );
  return href ? (
    <a className={klas} href={href} title={rest.title}>
      {inhoud}
    </a>
  ) : (
    <button className={klas} type="button" {...rest}>
      {inhoud}
    </button>
  );
};

type IcoonknopProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** Standaard (kaal), getint (kaal in accentkleur) of primair (effen accent). */
  stijl?: 'standaard' | 'getint' | 'primair';
  /** Vertex-maten; in composer-stijl iets compacter (40 → 32, 32 → 28). */
  maat?: 40 | 32;
  href?: string;
  'aria-label': string;
  children: ReactNode;
};

export const Icoonknop = ({ stijl = 'standaard', maat = 40, href, children, className, style, ...rest }: IcoonknopProps) => {
  const klas = klassen(styles.ik, stijl === 'getint' && styles.getint, stijl === 'primair' && styles.ikPrimair, className);
  const stijlMaat = { ...style, '--maat': `${maat === 40 ? 32 : 28}px` } as CSSProperties;
  return href ? (
    <a className={klas} style={stijlMaat} href={href} aria-label={rest['aria-label']} title={rest.title}>
      {children}
    </a>
  ) : (
    <button className={klas} style={stijlMaat} type="button" {...rest}>
      {children}
    </button>
  );
};

type ZoekveldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { icoon?: ReactNode; label?: string };

export const Zoekveld = ({ icoon, label = 'Zoeken', className, ...rest }: ZoekveldProps) => (
  <label className={klassen(styles.zoekveld, className)}>
    {icoon && <span className={styles.icoon}>{icoon}</span>}
    <span className={styles.alleenSchermlezer}>{label}</span>
    <input type="search" {...rest} />
  </label>
);

type Optie = { waarde: string; label: string; teller?: number | string | null };
type SegmentbalkProps = {
  opties: Optie[];
  waarde: string;
  onKies?: (waarde: string) => void;
  /** Alleen voor API-gelijkheid met Vertex; in composer-stijl is er één uiterlijk. */
  achtergrond?: 'standaard' | 'gradient';
  label?: string;
  /** Alle opties even breed over de volle breedte. */
  vol?: boolean;
};

export const Segmentbalk = ({ opties, waarde, onKies, label, vol = false }: SegmentbalkProps) => (
  <div className={klassen(styles.balk, vol && styles.vol)} role="group" aria-label={label}>
    {opties.map((o) => (
      <button
        key={o.waarde}
        type="button"
        className={klassen(styles.optie, waarde === o.waarde && styles.actief)}
        aria-pressed={waarde === o.waarde}
        onClick={() => onKies?.(o.waarde)}
      >
        {o.label}
        {o.teller != null && o.teller !== '' && <span className={styles.teller}>{o.teller}</span>}
      </button>
    ))}
  </div>
);

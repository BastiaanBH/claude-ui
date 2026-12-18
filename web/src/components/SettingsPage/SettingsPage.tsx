import { Check, LogIn, Pencil, Plus, Settings, Trash2, X } from 'lucide-react';
import type { CSSProperties, FormEvent } from 'react';
import { useEffect, useState } from 'react';
import { native } from '../../native';
import { assignShortcut, comboFromEvent, formatCombo, shortcutCombo, ShortcutId, SHORTCUTS } from '../../shortcuts';
import { MODELS, SpeechLanguage, SpeechModel } from '../../speech/dictation';
import { addAccount, closeSettings, openAuth, removeAccount, send, setAccent, setAccount, setAllesKerst, setAutoCompact, setChrome, setGeluid, setKerst, setKerstKleuren, setMeldingen, setOpacity, setPoppetjeStijl, setPromptSuggestions, setSneeuw, setSpeech, setThema, updateAccount, useApp, useStore } from '../../store';
import type { PoppetjeStijl, Thema } from '../../../../shared/protocol';
import { Knop, Schakelaar, Segmentbalk } from '../../vertex';
import Dialog from '../ui/Dialog';
import { UpdateActies, updateTekst } from '../UpdateMelding/UpdateMelding';
import styles from './SettingsPage.module.scss';

const STANDAARD_ACCENT = '#6a55dc';
const KLEUREN = [
  { naam: 'Paars (standaard)', hex: STANDAARD_ACCENT },
  { naam: 'Blauw', hex: '#2f6fed' },
  { naam: 'Turquoise', hex: '#0ea5a4' },
  { naam: 'Groen', hex: '#1f9d6b' },
  { naam: 'Oranje', hex: '#e0701f' },
  { naam: 'Roze', hex: '#d6409f' },
  { naam: 'Rood', hex: '#d64545' },
];

export const Row = ({ label, hint, fout, children }: { label: string; hint?: string; fout?: string; children?: React.ReactNode }) => (
  <div className={styles.row}>
    <div className={styles.rowText}>
      <span className={styles.label}>{label}</span>
      {hint && <span className={styles.hint}>{hint}</span>}
      {fout && <span className={styles.fout}>{fout}</span>}
    </div>
    {children && <div className={styles.control}>{children}</div>}
  </div>
);

const Updates = () => {
  const update = useApp((s) => s.update);
  const [version, setVersion] = useState('');
  useEffect(() => {
    void native?.updates.version().then(setVersion);
  }, []);
  if (!native || !update) {
    return null;
  }
  return (
    <section className={styles.section}>
      <h3 className={styles.heading}>Updates</h3>
      <Row label={`Claude UI ${version}`} hint={updateTekst(update)}>
        <UpdateActies update={update} />
      </Row>
    </section>
  );
};

const Sneltoetsen = () => {
  const shortcuts = useApp((s) => s.shortcuts);
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  const [fout, setFout] = useState<{ id: ShortcutId; tekst: string } | null>(null);

  const assign = (id: ShortcutId, combo: string | null) => {
    const melding = assignShortcut(id, combo);
    setFout(melding ? { id, tekst: melding } : null);
  };

  useEffect(() => {
    if (!recording) {
      return undefined;
    }
    // In de capture-fase en gestopt, zodat de toets niet ook zijn huidige actie uitvoert of het venster sluit.
    const handleKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const combo = comboFromEvent(event);
      if (event.key === 'Escape') {
        setRecording(null);
      } else if (combo) {
        assign(recording, combo);
        setRecording(null);
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [recording]);

  return (
    <section className={styles.section}>
      <h3 className={styles.heading}>Sneltoetsen</h3>
      {SHORTCUTS.map((shortcut) => (
        <Row
          key={shortcut.id}
          label={shortcut.label}
          hint={recording === shortcut.id ? 'Druk de nieuwe combinatie in; Esc annuleert.' : undefined}
          fout={fout?.id === shortcut.id ? fout.tekst : undefined}
        >
          <kbd className={styles.toets}>{formatCombo(shortcutCombo(shortcut.id, shortcuts))}</kbd>
          <Knop
            variant="secundair"
            maat="s"
            onClick={() => {
              setFout(null);
              setRecording(shortcut.id);
            }}
          >
            {recording === shortcut.id ? 'Opnemen…' : 'Wijzigen'}
          </Knop>
          <Knop variant="tertiair" maat="s" disabled={!shortcuts[shortcut.id]} onClick={() => assign(shortcut.id, null)}>
            Standaard
          </Knop>
        </Row>
      ))}
    </section>
  );
};

const isDefaultClaudePath = (dir: string) => /[\\/]\.claude$/.test(dir.replace(/[\\/]+$/, ''));

const Accounts = () => {
  const accounts = useApp((s) => s.accounts);
  const activeAccountId = useStore((s) => s.accountId);
  const [name, setName] = useState('');
  const [configDir, setConfigDir] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDir, setEditDir] = useState('');
  const [moveFiles, setMoveFiles] = useState(false);

  const startEdit = (account: { id: string; name: string; configDir: string }) => {
    setEditingId(account.id);
    setEditName(account.name);
    setEditDir(account.configDir);
    setMoveFiles(false);
  };

  const saveEdit = (event: FormEvent, account: { id: string; configDir: string }) => {
    event.preventDefault();
    if (!editName.trim()) {
      return;
    }
    const dirChanged = editDir.trim() !== '' && editDir.trim() !== account.configDir;
    updateAccount(account.id, editName.trim(), editDir.trim() || undefined, dirChanged && moveFiles && !isDefaultClaudePath(account.configDir));
    setEditingId(null);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      return;
    }
    addAccount(name.trim(), configDir.trim() || undefined);
    setName('');
    setConfigDir('');
  };

  return (
    <section className={styles.section}>
      <h3 className={styles.heading}>Claude-accounts</h3>
      {accounts.map((account) => {
        if (editingId === account.id) {
          const dirChanged = editDir.trim() !== '' && editDir.trim() !== account.configDir;
          const canMove = !isDefaultClaudePath(account.configDir);
          return (
            <div key={account.id} className={styles.row}>
              <form className={styles.accountEditForm} onSubmit={(event) => saveEdit(event, account)}>
                <div className={styles.accountEditInputs}>
                  <input
                    className={styles.accountInput}
                    value={editName}
                    onChange={(event) => setEditName(event.target.value)}
                    placeholder="Naam"
                    aria-label="Naam van account"
                    autoFocus
                  />
                  <input
                    className={styles.accountInput}
                    value={editDir}
                    onChange={(event) => setEditDir(event.target.value)}
                    placeholder="Configuratiemap"
                    aria-label="Configuratiemap van account"
                  />
                  <Knop variant="primair" maat="s" icoon={<Check size={14} />} type="submit" disabled={!editName.trim()}>
                    Opslaan
                  </Knop>
                  <Knop variant="tertiair" maat="s" icoon={<X size={14} />} onClick={() => setEditingId(null)}>
                    Annuleren
                  </Knop>
                </div>
                {dirChanged && (
                  <div className={styles.accountDirNotice}>
                    {canMove && (
                      <label className={styles.accountMoveToggle}>
                        <input
                          type="checkbox"
                          checked={moveFiles}
                          onChange={(event) => setMoveFiles(event.target.checked)}
                        />
                        <span>Huidige map op schijf meeverhuizen naar het nieuwe pad</span>
                      </label>
                    )}
                    <span className={styles.hint}>
                      {canMove && moveFiles
                        ? 'Bestaande login, instellingen en chats verhuizen mee naar de nieuwe map (alleen als de doelmap nog niet bestaat of leeg is).'
                        : 'De huidige map blijft ongewijzigd op schijf staan; dit profiel gebruikt voortaan de login, instellingen en chats uit de nieuwe map.'}
                    </span>
                  </div>
                )}
              </form>
            </div>
          );
        }
        return (
          <Row key={account.id} label={account.name} hint={account.configDir}>
            {account.id !== activeAccountId && (
              <Knop variant="secundair" maat="s" onClick={() => setAccount(account.id)}>
                Gebruiken
              </Knop>
            )}
            <Knop
              variant="secundair"
              maat="s"
              icoon={<LogIn size={13} />}
              onClick={() => {
                closeSettings();
                openAuth(account.id);
              }}
            >
              Inloggen
            </Knop>
            <Knop
              variant="tertiair"
              maat="s"
              icoon={<Pencil size={13} />}
              aria-label={`${account.name} bewerken`}
              onClick={() => startEdit(account)}
            >
              Bewerken
            </Knop>
            {account.id !== 'default' && (
              <Knop variant="tertiair" maat="s" icoon={<Trash2 size={13} />} aria-label={`${account.name} verwijderen`} onClick={() => removeAccount(account.id)}>
                Verwijderen
              </Knop>
            )}
          </Row>
        );
      })}
      <form className={styles.accountForm} onSubmit={submit}>
        <input
          className={styles.accountInput}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Naam (bijv. Privé)"
          aria-label="Naam nieuw account"
        />
        <input
          className={styles.accountInput}
          value={configDir}
          onChange={(event) => setConfigDir(event.target.value)}
          placeholder="Map (optioneel, bijv. ~/.claude-prive)"
          aria-label="Configuratiemap nieuw account"
        />
        <Knop variant="primair" maat="s" icoon={<Plus size={14} />} type="submit" disabled={!name.trim()}>
          Toevoegen
        </Knop>
      </form>
    </section>
  );
};

const Postvak = () => {
  const inbox = useApp((s) => s.inbox);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  if (!inbox) {
    return null;
  }
  const link = draft ?? inbox.link;
  const apply = async (event: FormEvent) => {
    event.preventDefault();
    const message = await native?.inbox.setEnabled(inbox.enabled, link.trim());
    setError(message ?? '');
    if (!message) {
      setDraft(null);
    }
  };
  return (
    <section className={styles.section}>
      <h3 className={styles.heading}>Inbox</h3>
      <Row label="Artifact van het postvak" hint="Leeg = het standaardpostvak" fout={error}>
        <form className={styles.linkForm} onSubmit={(event) => void apply(event)}>
          <input className={styles.linkInput} value={link} placeholder={inbox.defaultLink} onChange={(event) => setDraft(event.target.value)} aria-label="Link van het postvak-artifact" />
          {draft !== null && draft !== inbox.link && (
            <Knop maat="s" type="submit">
              Toepassen
            </Knop>
          )}
        </form>
      </Row>
    </section>
  );
};

const SettingsPage = () => {
  const thema = useApp((s) => s.thema);
  const opacity = useApp((s) => s.opacity);
  const meldingen = useApp((s) => s.meldingen);
  const accent = useApp((s) => s.accent);
  const speechLanguage = useApp((s) => s.speechLanguage);
  const speechModel = useApp((s) => s.speechModel);
  const promptSuggestions = useApp((s) => s.promptSuggestions);
  const autoCompact = useApp((s) => s.autoCompact);
  const chrome = useApp((s) => s.chrome);
  const geluid = useApp((s) => s.geluid);
  const kerst = useApp((s) => s.kerst);
  const kerstKleuren = useApp((s) => s.kerstKleuren);
  const sneeuw = useApp((s) => s.sneeuw);
  const poppetjeStijl = useApp((s) => s.poppetjeStijl);
  const providers = useApp((s) => s.providers);
  const huidig = (accent ?? STANDAARD_ACCENT).toLowerCase();
  const eigen = !KLEUREN.some((kleur) => kleur.hex === huidig);

  return (
    <Dialog
      onClose={closeSettings}
      title={
        <>
          <Settings size={20} />
          Instellingen
        </>
      }
    >
      <section className={styles.section}>
        <h3 className={styles.heading}>Weergave</h3>
        <Row label="Thema" hint="Systeem volgt het thema van je computer.">
          <Segmentbalk
            label="Thema"
            opties={[
              { waarde: 'systeem', label: 'Systeem' },
              { waarde: 'licht', label: 'Licht' },
              { waarde: 'donker', label: 'Donker' },
            ]}
            waarde={thema}
            onKies={(waarde) => setThema(waarde as Thema)}
          />
        </Row>
        <Row label="Kerst (alles)" hint="Zet kerstkleuren, kerstversiering, kerstmuts en sneeuw in één keer aan of uit.">
          <Schakelaar aria-label="Kerst (alles)" aan={kerst || kerstKleuren || sneeuw} onChange={(event) => setAllesKerst(event.target.checked)} />
        </Row>
        <Row label="Kerstkleuren" hint="Dennengroene achtergrond en kerstrode accenten.">
          <Schakelaar aria-label="Kerstkleuren" aan={kerstKleuren} onChange={(event) => setKerstKleuren(event.target.checked)} />
        </Row>
        <Row label="Kerstversiering" hint="Kerstbomen, lichtsnoer, kerstmuts en af en toe de kerstman.">
          <Schakelaar aria-label="Kerstversiering" aan={kerst} onChange={(event) => setKerst(event.target.checked)} />
        </Row>
        <Row label="Sneeuw" hint="Vallende sneeuw en sneeuwhopen naast de chat.">
          <Schakelaar aria-label="Sneeuw" aan={sneeuw} onChange={(event) => setSneeuw(event.target.checked)} />
        </Row>
        <Row label="Accentkleur" hint={kerstKleuren ? 'Zet kerstkleuren uit om een eigen accentkleur te gebruiken.' : 'De kleur van knoppen, links en markeringen.'}>
          <div className={styles.swatches} role="radiogroup" aria-label="Accentkleur">
            {KLEUREN.map((kleur) => (
              <button
                key={kleur.hex}
                type="button"
                role="radio"
                aria-checked={huidig === kleur.hex}
                aria-label={kleur.naam}
                title={kleur.naam}
                className={huidig === kleur.hex ? `${styles.swatch} ${styles.swatchActive}` : styles.swatch}
                style={{ '--swatch': kleur.hex } as CSSProperties}
                onClick={() => setAccent(kleur.hex === STANDAARD_ACCENT ? null : kleur.hex)}
              />
            ))}
            <label
              className={eigen ? `${styles.swatch} ${styles.custom} ${styles.swatchActive}` : `${styles.swatch} ${styles.custom}`}
              style={{ '--swatch': eigen ? huidig : 'transparent' } as CSSProperties}
              title={eigen ? `Eigen kleur (${huidig.toUpperCase()})` : 'Eigen kleur kiezen'}
            >
              <input type="color" aria-label="Eigen kleur kiezen" value={huidig} onChange={(event) => setAccent(event.target.value)} />
            </label>
          </div>
        </Row>
        <Row label="Achtergrond" hint="Hoe doorzichtig het venster is; alleen zichtbaar als de app dat toelaat.">
          <input
            type="range"
            className={styles.range}
            aria-label="Dekking van de achtergrond"
            min={30}
            max={100}
            step={5}
            value={opacity}
            onChange={(event) => setOpacity(Number(event.target.value))}
          />
          <span className={styles.value}>{opacity}%</span>
        </Row>
        <Row label="Poppetje" hint="Broekhuis-autootje ('Beweegt mensen!') of het klassieke oranje Claude-poppetje. Typ /poppetje voor alle moves.">
          <Segmentbalk
            label="Poppetje"
            opties={[
              { waarde: 'broekhuis', label: 'Broekhuis' },
              { waarde: 'claude', label: 'Claude' },
            ]}
            waarde={poppetjeStijl}
            onKies={(waarde) => setPoppetjeStijl(waarde as PoppetjeStijl)}
          />
        </Row>
        <Row label="Geluid" hint="De geluidjes van het poppetje onderaan de chat.">
          <Schakelaar aria-label="Geluid" aan={geluid} onChange={(event) => setGeluid(event.target.checked)} />
        </Row>
      </section>
      <section className={styles.section}>
        <h3 className={styles.heading}>Dicteren</h3>
        <Row label="Taal" hint="De taal waarin je praat. Automatisch herkent het zelf de taal, maar vergist zich sneller bij korte zinnen.">
          <Segmentbalk
            label="Taal van het dicteren"
            opties={[
              { waarde: 'nl', label: 'Nederlands' },
              { waarde: 'en', label: 'English' },
              { waarde: 'auto', label: 'Automatisch' },
            ]}
            waarde={speechLanguage}
            onKies={(waarde) => setSpeech({ speechLanguage: waarde as SpeechLanguage })}
          />
        </Row>
        <Row label="Spraakmodel" hint="Wordt lokaal op je computer uitgevoerd; niets gaat naar internet behalve de eerste download van het model.">
          <Segmentbalk
            label="Spraakmodel"
            opties={(Object.keys(MODELS) as SpeechModel[]).map((sleutel) => ({ waarde: sleutel, label: `${MODELS[sleutel].label} ${MODELS[sleutel].size}` }))}
            waarde={speechModel}
            onKies={(waarde) => setSpeech({ speechModel: waarde as SpeechModel })}
          />
        </Row>
      </section>
      <section className={styles.section}>
        <h3 className={styles.heading}>Claude</h3>
        <Row label="Suggesties voor je volgende bericht" hint="Na elk antwoord een voorstel in het lege invoerveld (Tab neemt het over). Kost per beurt een extra modelaanroep (grotendeels uit de cache). Geldt vanaf de volgende chat.">
          <Schakelaar
            aria-label="Suggesties voor je volgende bericht"
            aan={promptSuggestions}
            onChange={(event) => setPromptSuggestions(event.target.checked)}
          />
        </Row>
        <Row label="Auto-compact" hint="Vat lange gesprekken automatisch samen zodra de context volloopt. Opgeslagen in ~/.claude/settings.json (gedeeld met de CLI).">
          <Schakelaar
            aria-label="Auto-compact"
            aan={autoCompact.enabled}
            onChange={(event) => setAutoCompact({ ...autoCompact, enabled: event.target.checked })}
          />
        </Row>
        {autoCompact.enabled && (
          <Row label="Auto-compact-venster" hint="Aantal tokens waarna auto-compact start; Automatisch volgt de standaard van de CLI (400k). Geldt vanaf de volgende chat.">
            <Segmentbalk
              label="Auto-compact-venster"
              opties={[
                { waarde: 'auto', label: 'Automatisch (400k)' },
                { waarde: '200000', label: '200k' },
                { waarde: '400000', label: '400k' },
                { waarde: '600000', label: '600k' },
                { waarde: '1000000', label: '1M' },
              ]}
              waarde={String(autoCompact.window)}
              onKies={(waarde) => setAutoCompact({ ...autoCompact, window: waarde === 'auto' ? 'auto' : Number(waarde) })}
            />
          </Row>
        )}
        <Row label="Claude in Chrome" hint="Verbindt sessies met de Claude in Chrome-browserextensie (--chrome), zoals /chrome in de CLI.">
          <Schakelaar
            aria-label="Claude in Chrome"
            aan={chrome}
            onChange={(event) => setChrome(event.target.checked)}
          />
        </Row>
      </section>
      <Accounts />
      <section className={styles.section}>
        <h3 className={styles.heading}>AI-providers</h3>
        {providers.map((provider) => (
          <Row
            key={provider.id}
            label={provider.label}
            hint={provider.reason ?? 'Auto mag deze provider kiezen (nooit een duur model). Zet je er maar één aan, dan werkt Auto alleen daarmee.'}
          >
            <Schakelaar
              aria-label={provider.label}
              aan={provider.enabled && provider.installed}
              disabled={!provider.installed}
              onChange={(event) => send({ type: 'set_provider', provider: provider.id, enabled: event.target.checked })}
            />
          </Row>
        ))}
      </section>
      {native && (
        <section className={styles.section}>
          <h3 className={styles.heading}>Meldingen</h3>
          <Row label="Systeemmeldingen" hint="Als Claude klaar is, een vraag heeft of toestemming nodig heeft in een chat waar je niet zit.">
            <Schakelaar aria-label="Systeemmeldingen" aan={meldingen} onChange={(event) => setMeldingen(event.target.checked)} />
          </Row>
        </section>
      )}
      <Sneltoetsen />
      <Postvak />
      <Updates />
    </Dialog>
  );
};

export default SettingsPage;

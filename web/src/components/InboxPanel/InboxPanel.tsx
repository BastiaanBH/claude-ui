import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Inbox, ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import { native, type InboxItem, type InboxPeer, type InboxState, type PeerTrust } from '../../native';
import { closeInbox, startPeerSession, useApp } from '../../store';
import Dialog from '../ui/Dialog';
import { Icoonknop, Knop, Schakelaar } from '../../vertex';
import { Row } from '../SettingsPage/SettingsPage';
import styles from './InboxPanel.module.scss';

const TRUST: Record<PeerTrust, { text: string; icon: React.ReactNode; className: string }> = {
  verified: { text: 'Geverifieerd', icon: <ShieldCheck size={14} />, className: styles.verified },
  known: { text: 'Niet geverifieerd', icon: <ShieldQuestion size={14} />, className: styles.known },
  changed: { text: 'Sleutel veranderd', icon: <ShieldAlert size={14} />, className: styles.changed },
};

const PAGE_SIZE = 5;

const when = (ts: number) => {
  const date = new Date(ts * 1000);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString('nl-NL', today ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
};

const Receive = ({ inbox }: { inbox: InboxState }) => (
  <Row label="Berichten ontvangen" hint={inbox.enabled ? inbox.statusText : 'Uit: je ontvangt en verstuurt geen berichten'}>
    {inbox.status === 'login' && (
      <Knop variant="primair" maat="s" onClick={() => void native?.inbox.login()}>
        Inloggen
      </Knop>
    )}
    {(inbox.status === 'denied' || inbox.status === 'error') && (
      <Knop maat="s" onClick={() => void native?.inbox.retry()}>
        Opnieuw proberen
      </Knop>
    )}
    <Schakelaar aria-label="Berichten ontvangen" aan={inbox.enabled} onChange={(event) => void native?.inbox.setEnabled(event.target.checked)} />
  </Row>
);

const Message = ({ item, open, onToggle }: { item: InboxItem; open: boolean; onToggle: () => void }) => {
  const preview = item.body.split(/\s+/).join(' ');
  return (
    <li className={item.read ? styles.message : `${styles.message} ${styles.unread}`}>
      <button type="button" className={styles.messageHead} aria-expanded={open} onClick={onToggle}>
        <span className={styles.dot} aria-label={item.read ? undefined : 'Ongelezen'} />
        <span className={styles.messageText}>
          <span className={styles.from}>{item.from}</span>
          <span className={styles.meta}>
            {when(item.ts)}
            {item.trust !== 'verified' && ' · niet geverifieerd'}
          </span>
          {!open && <span className={styles.preview}>{preview}</span>}
        </span>
      </button>
      {open && (
        <div className={styles.messageBody}>
          <p className={styles.body}>{item.body}</p>
          <div className={styles.actions}>
            <Knop variant="primair" maat="s" title="Claude vraagt eerst wat ermee moet" onClick={() => startPeerSession(item)}>
              Als nieuwe sessie
            </Knop>
            <Knop variant="tertiair" maat="s" onClick={() => void native?.inbox.mark([item.id], false)}>
              Markeren als ongelezen
            </Knop>
            <Knop variant="destructief" maat="s" onClick={() => void native?.inbox.remove([item.id])}>
              Verwijderen
            </Knop>
          </div>
        </div>
      )}
    </li>
  );
};

const Messages = ({ items }: { items: InboxItem[] }) => {
  const focus = useApp((s) => s.inboxFocus);
  const sorted = [...items].sort((a, b) => b.ts - a.ts);
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const [opened, setOpened] = useState<Set<string>>(() => new Set(focus ? [focus] : []));
  const [page, setPage] = useState(0);
  const current = Math.min(page, pages - 1);
  useEffect(() => {
    if (focus) {
      setOpened((s) => new Set(s).add(focus));
      const index = sorted.findIndex((i) => i.id === focus);
      if (index >= 0) {
        setPage(Math.floor(index / PAGE_SIZE));
      }
    }
  }, [focus]);
  const toggle = (item: InboxItem) => {
    const next = new Set(opened);
    if (next.delete(item.id)) {
      setOpened(next);
      return;
    }
    setOpened(next.add(item.id));
    if (!item.read) {
      void native?.inbox.mark([item.id], true);
    }
  };
  const unread = items.filter((i) => !i.read).length;
  const first = current * PAGE_SIZE;
  const shown = sorted.slice(first, first + PAGE_SIZE);
  return (
    <section className={styles.section}>
      <div className={styles.sectionHead}>
        <h3 className={styles.heading}>
          {items.length} bericht{items.length === 1 ? '' : 'en'} · {unread ? `${unread} ongelezen` : 'alles gelezen'}
        </h3>
        <Knop variant="tertiair" maat="s" disabled={!unread} onClick={() => void native?.inbox.mark(items.map((i) => i.id), true)}>
          Alles gelezen
        </Knop>
        <Knop
          variant="tertiair"
          maat="s"
          onClick={() => window.confirm(`Alle berichten (${items.length}) van deze computer verwijderen?`) && void native?.inbox.remove(items.map((i) => i.id))}
        >
          Alles verwijderen
        </Knop>
      </div>
      <ul className={styles.list}>
        {shown.map((item) => (
          <Message key={item.id} item={item} open={opened.has(item.id)} onToggle={() => toggle(item)} />
        ))}
      </ul>
      {pages > 1 && (
        <nav className={styles.pager} aria-label="Pagina's met berichten">
          <Icoonknop maat={32} aria-label="Vorige pagina" title="Vorige pagina" disabled={current === 0} onClick={() => setPage(current - 1)}>
            <ChevronLeft size={16} />
          </Icoonknop>
          <span className={styles.pageInfo} aria-live="polite">
            {first + 1}–{first + shown.length} van {sorted.length}
          </span>
          <Icoonknop maat={32} aria-label="Volgende pagina" title="Volgende pagina" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
            <ChevronRight size={16} />
          </Icoonknop>
        </nav>
      )}
    </section>
  );
};

const Verify = ({ peer, onDone }: { peer: InboxPeer; onDone: () => void }) => {
  const [code, setCode] = useState('');
  useEffect(() => {
    void native?.inbox.safetyCode(peer.id).then((c) => setCode(c ?? ''));
  }, [peer.id]);
  const decide = async (verified: boolean) => {
    await native?.inbox.trust(peer.id, verified);
    onDone();
  };
  return (
    <div className={styles.verify}>
      {peer.trust === 'changed' && (
        <p className={styles.warning}>
          De sleutel van {peer.account} is veranderd sinds jullie eerste contact. Dat kan een nieuwe installatie zijn, maar ook iemand die zich
          voordoet als je collega. Vertrouw de nieuwe sleutel pas als de code gelijk is.
        </p>
      )}
      <p className={styles.hint}>
        Deze code hoort bij jou en {peer.account} samen; {peer.account} ziet dezelfde code bij jouw naam. Vergelijk ze naast elkaar, via bellen of in een andere chat.
      </p>
      <div className={styles.code}>{code}</div>
      <div className={styles.actions}>
        {peer.trust === 'verified' ? (
          <Knop maat="s" onClick={() => void decide(false)}>
            Niet meer geverifieerd
          </Knop>
        ) : (
          <Knop variant="primair" maat="s" onClick={() => void decide(true)}>
            Code is gelijk
          </Knop>
        )}
        <Knop variant="tertiair" maat="s" onClick={onDone}>
          Annuleren
        </Knop>
      </div>
    </div>
  );
};

const Peers = ({ peers }: { peers: InboxPeer[] }) => {
  const [checking, setChecking] = useState<string | null>(null);
  return (
    <section className={styles.section}>
      <h3 className={styles.heading}>Collega's</h3>
      {peers.length === 0 ? (
        <Row label="Niemand gevonden" hint="Collega's verschijnen hier zodra zij met het postvak verbonden zijn." />
      ) : (
        <ul className={styles.list}>
          {peers.map((peer) => {
            const state = TRUST[peer.trust];
            return (
              <li key={peer.id} className={styles.peer}>
                <div className={styles.peerRow}>
                  <span className={styles.messageText}>
                    <span className={styles.from}>{peer.account}</span>
                    <span className={styles.meta}>{peer.host}</span>
                  </span>
                  <span className={`${styles.trust} ${state.className}`}>
                    {state.icon}
                    {state.text}
                  </span>
                  <Knop variant="tertiair" maat="s" onClick={() => setChecking(checking === peer.id ? null : peer.id)}>
                    Controleren
                  </Knop>
                </div>
                {checking === peer.id && <Verify peer={peer} onDone={() => setChecking(null)} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};

const InboxPanel = () => {
  const inbox = useApp((s) => s.inbox);
  const title = (
    <>
      <Inbox size={20} />
      Inbox
    </>
  );
  if (!native || !inbox) {
    return (
      <Dialog onClose={closeInbox} title={title}>
        <p className={styles.hint}>Berichten van collega's werken alleen in de desktop-app.</p>
      </Dialog>
    );
  }
  if (!inbox.enabled && !inbox.items.length) {
    return (
      <Dialog onClose={closeInbox} title={title}>
        <div className={styles.intro}>
          <h3 className={styles.introTitle}>Berichten van collega's</h3>
          <p className={styles.hint}>
            Ontvang en stuur versleutelde berichten met collega's. Daarvoor log je één keer in bij claude.ai. Collega's in het
            postvak zien daarna je naam en de naam van je computer.
          </p>
          <Knop variant="primair" onClick={() => void native?.inbox.setEnabled(true)}>
            Berichten ontvangen aanzetten
          </Knop>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog onClose={closeInbox} title={title} wide>
      <section className={styles.section}>
        <Receive inbox={inbox} />
      </section>
      {inbox.items.length ? (
        <Messages items={inbox.items} />
      ) : (
        <section className={styles.section}>
          <Row label="Nog geen berichten" hint="Berichten van collega's komen hier te staan. Vraag Claude in een chat om er zelf een te sturen." />
        </section>
      )}
      {inbox.enabled && <Peers peers={inbox.peers} />}
    </Dialog>
  );
};

export default InboxPanel;

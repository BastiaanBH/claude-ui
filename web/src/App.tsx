import { TriangleAlert } from 'lucide-react';
import styles from './App.module.scss';
import AuthPanel from './components/AuthPanel/AuthPanel';
import { ChatArea } from './components/ChatView/ChatView';
import Composer from './components/Composer/Composer';
import ConfigPanel from './components/ConfigPanel/ConfigPanel';
import InboxPanel from './components/InboxPanel/InboxPanel';
import ManagePanel from './components/ManagePanel/ManagePanel';
import TerminalDialog from './components/TerminalDialog/TerminalDialog';
import Notices from './components/Notices/Notices';
import PermissionPopup from './components/PermissionPopup/PermissionPopup';
import ProjectPicker from './components/ProjectPicker/ProjectPicker';
import SessionSidebar from './components/SessionSidebar/SessionSidebar';
import StatusBar from './components/StatusBar/StatusBar';
import { TasksDrawer } from './components/TasksPanel/TasksPanel';
import SettingsPage from './components/SettingsPage/SettingsPage';
import { PoppetjeShowcase } from './components/Poppetje/Poppetje';
import UsagePanel from './components/UsagePanel/UsagePanel';
import TabBar from './components/TabBar/TabBar';
import UpdateMelding from './components/UpdateMelding/UpdateMelding';
import Kerst from './components/Kerst/Kerst';
import { useApp, useStore } from './store';

const App = () => {
  const apiKeyPresent = useStore((s) => s.apiKeyPresent);
  const apiKeySource = useStore((s) => s.apiKeySource);
  const picker = useStore((s) => s.picker);
  const manageOpen = useStore((s) => s.manageOpen);
  const usageOpen = useStore((s) => s.usageOpen);
  const authOpen = useStore((s) => s.authOpen);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const inboxOpen = useApp((s) => s.inboxOpen);
  const poppetjeShowcase = useApp((s) => s.poppetjeShowcase);
  const configOpen = useStore((s) => s.configOpen);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const terminalDocked = useStore((s) => s.terminals.length > 0 && s.terminalMinimized && !s.terminalHidden);
  const dockSide = useStore((s) => s.dockSide);
  const hasPermission = useStore((s) => s.permissions.length > 0);
  const kerst = useApp((s) => s.kerst);
  const sneeuw = useApp((s) => s.sneeuw);
  const apiKeyInUse = apiKeySource !== null && apiKeySource !== 'none';

  return (
    <div className={styles.app}>
      <TabBar />
      <div className={terminalDocked ? `${styles.body} ${dockSide === 'left' ? styles.withDockLeft : styles.withDock}` : styles.body}>
        {sidebarOpen && <SessionSidebar />}
        <main className={styles.main}>
          {(apiKeyPresent || apiKeyInUse) && (
            <div className={styles.warning} role="alert">
              <TriangleAlert size={14} />
              {apiKeyInUse
                ? `Claude Code gebruikt een API-key (${apiKeySource}) in plaats van je abonnement; dit wordt per token afgerekend.`
                : 'ANTHROPIC_API_KEY stond in de omgeving van de backend. De app negeert hem en gebruikt je abonnement; haal hem weg uit je omgeving.'}
            </div>
          )}
          <UpdateMelding />
          <ChatArea />
          <Composer />
          {hasPermission && <PermissionPopup />}
        </main>
        <TasksDrawer />
        <TerminalDialog />
      </div>
      <StatusBar />
      {picker && <ProjectPicker mode={picker} />}
      {manageOpen && <ManagePanel />}
      {configOpen && <ConfigPanel />}
      {usageOpen && <UsagePanel />}
      {authOpen && <AuthPanel />}
      {settingsOpen && <SettingsPage />}
      {inboxOpen && <InboxPanel />}
      {poppetjeShowcase && <PoppetjeShowcase />}
      <Notices />
      {(kerst || sneeuw) && <Kerst kerst={kerst} sneeuw={sneeuw} />}
    </div>
  );
};

export default App;

import { IconLayoutSidebar } from "@tabler/icons-react";
import { useEffect } from "react";
import { Button } from "./components/ui/button";
import { Conversation } from "./components/shell/conversation";
import { LoginDialog } from "./components/login/login-dialog";
import { SidePane } from "./components/shell/side-pane";
import { Sidebar } from "./components/shell/sidebar";
import { ExtensionsPage } from "./components/extensions/extensions-page";
import { useLayout } from "./stores/layout";
import { usePi } from "./stores/pi";
import { useAgents } from "./stores/agents";
import { useSessions } from "./stores/sessions";
import { useTerminals } from "./stores/terminals";

/** Beside the traffic lights, as in Claude Code, so it stays put whether the sidebar is open or not. */
function SidebarToggle() {
  const toggleSidebar = useLayout((s) => s.toggleSidebar);
  return (
    <div className="app-drag fixed top-[10px] left-[78px] z-20">
      <Button variant="ghost" size="icon-sm" aria-label="Toggle sidebar" title="Toggle sidebar" onClick={toggleSidebar}>
        <IconLayoutSidebar />
      </Button>
    </div>
  );
}

export function App() {
  const { sidebar, side, sideExpanded, view } = useLayout();
  const check = usePi((s) => s.check);
  useEffect(() => {
    void check();
  }, [check]);
  useEffect(() => {
    const { load, receive } = useSessions.getState();
    void load();
    // The main process watches the session directory; focus also refreshes in case watching is not possible yet.
    const unsubscribe = window.radian.sessions.onChanged(receive);
    const unsubscribeAgents = window.radian.agents.onEvents(useAgents.getState().receive);
    // A new session's terminals start under its agent id and follow it once pi has written the
    // file, whether or not the session is shown then.
    const unsubscribeRekey = useAgents.subscribe(({ agents }) => {
      const { tabs, rekey } = useTerminals.getState();
      for (const [agentId, agent] of Object.entries(agents)) {
        if (agent.sessionFile && tabs[agentId]) rekey(agentId, agent.sessionFile);
      }
    });
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      unsubscribe();
      unsubscribeAgents();
      unsubscribeRekey();
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  return (
    <div className="flex h-full">
      {sidebar && <Sidebar />}
      {/* Conversation stays mounted so a pending send in the composer survives a visit to Extensions,
          and while the side pane is expanded over it. */}
      <div className={view === "chat" && !(side && sideExpanded) ? "contents" : "hidden"}>
        <Conversation />
      </div>
      {view === "extensions" && <ExtensionsPage />}
      {/* Kept mounted (hidden) outside a chat, so terminals keep running. */}
      <SidePane visible={view === "chat"} />
      {/* Last, so it stays clickable: Electron applies drag regions in document order, and the
          title bars beneath it are drag regions. */}
      <SidebarToggle />
      <LoginDialog />
    </div>
  );
}

import { useEffect } from "react";
import { Conversation } from "./components/shell/conversation";
import { LoginDialog } from "./components/login/login-dialog";
import { Inspector } from "./components/shell/inspector";
import { Sidebar } from "./components/shell/sidebar";
import { ExtensionsPage } from "./components/extensions/extensions-page";
import { useLayout } from "./stores/layout";
import { usePi } from "./stores/pi";
import { useAgents } from "./stores/agents";
import { useSessions } from "./stores/sessions";

export function App() {
  const { sidebar, inspector, view } = useLayout();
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
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      unsubscribe();
      unsubscribeAgents();
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  return (
    <div className="flex h-full">
      {sidebar && <Sidebar />}
      {/* Conversation stays mounted so a pending send in the composer survives a visit to Extensions. */}
      <div className={view === "chat" ? "contents" : "hidden"}>
        <Conversation />
      </div>
      {view === "extensions" && <ExtensionsPage />}
      {inspector && view === "chat" && <Inspector />}
      <LoginDialog />
    </div>
  );
}

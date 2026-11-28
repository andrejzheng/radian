import { useEffect } from "react";
import { Conversation } from "./components/shell/conversation";
import { Inspector } from "./components/shell/inspector";
import { Sidebar } from "./components/shell/sidebar";
import { useLayout } from "./stores/layout";
import { usePi } from "./stores/pi";

export function App() {
  const { sidebar, inspector } = useLayout();
  const check = usePi((s) => s.check);
  useEffect(() => {
    void check();
  }, [check]);
  return (
    <div className="flex h-full">
      {sidebar && <Sidebar />}
      <Conversation />
      {inspector && <Inspector />}
    </div>
  );
}

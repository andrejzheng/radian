import { useEffect, useRef } from "react";
import { MAX_SHELL_TERMINALS } from "../../../shared/contracts";
import { newSessionFolder, useActiveAgent, useAgents } from "@/stores/agents";
import { useLayout } from "@/stores/layout";
import { useSessions } from "@/stores/sessions";
import { terminalScope, useTerminals, type TerminalTab } from "@/stores/terminals";
import { cn } from "@/utils/cn";
import { mountXterm } from "./xterm";

/** At most 16K UTF-16 units each (under 64 KiB of UTF-8), never splitting a surrogate pair. */
function inputChunks(data: string): string[] {
  const size = 16 * 1024;
  if (data.length <= size) return [data];
  const chunks: string[] = [];
  for (let start = 0; start < data.length; ) {
    let end = Math.min(start + size, data.length);
    const last = data.charCodeAt(end - 1);
    if (end < data.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    chunks.push(data.slice(start, end));
    start = end;
  }
  return chunks;
}

/**
 * One shell. It starts when mounted and ends when unmounted, so it stays alive, output and
 * scrollback included, while hidden behind another tab or session.
 */
function ShellTerminal({ scope, tab, visible }: { scope: string; tab: TerminalTab; visible: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const focus = useRef<() => void>(undefined);
  // A new session's tabs move to its file once pi writes one; the shell must not restart for that.
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let terminalId: string | undefined;
    let disposed = false;
    const { terminal, dispose } = mountXterm(element, (cols, rows) => {
      if (terminalId) void window.radian.terminals.resize({ terminalId, cols, rows });
    });
    focus.current = () => terminal.focus();
    const unsubscribe = window.radian.terminals.onEvent((event) => {
      if (event.terminalId !== terminalId) return;
      if (event.type === "data") terminal.write(event.data);
      else {
        terminal.options.disableStdin = true;
        terminal.options.cursorBlink = false;
        terminal.write("\r\n\x1b[2m[Process exited]\x1b[0m\r\n");
        useTerminals.getState().markExited(scopeRef.current, tab.key);
      }
    });
    // In order, and in pieces the main process accepts (64 KiB each), so a long paste arrives whole.
    let writes = Promise.resolve();
    const input = terminal.onData((data) => {
      const id = terminalId;
      if (!id) return;
      for (const chunk of inputChunks(data)) {
        writes = writes.then(() => window.radian.terminals.write({ terminalId: id, data: chunk })).then(() => {}, () => {});
      }
    });
    void window.radian.terminals.create({ cwd: tab.cwd, cols: terminal.cols, rows: terminal.rows }).then((result) => {
      // Unmounted while the shell started (React remounts in development, or the tab closed).
      if (disposed) {
        if (result.ok) void window.radian.terminals.close({ terminalId: result.data.terminalId });
        return;
      }
      if (!result.ok) {
        terminal.write(`\x1b[31m${result.error.message}\x1b[0m\r\n`);
        useTerminals.getState().markExited(scopeRef.current, tab.key);
        return;
      }
      terminalId = result.data.terminalId;
      if (element.offsetParent) terminal.focus();
    });
    return () => {
      disposed = true;
      focus.current = undefined;
      input.dispose();
      unsubscribe();
      if (terminalId) void window.radian.terminals.close({ terminalId });
      dispose();
    };
    // A tab's shell is fixed for its life: its cwd never changes.
  }, [tab.key, tab.cwd]);

  useEffect(() => {
    if (visible) focus.current?.();
  }, [visible]);

  return <div ref={host} className={cn("absolute inset-0 py-1.5 pr-2 pl-3", !visible && "invisible")} />;
}

/**
 * Every session's shells, filling the side pane below its tabs. All stay mounted, hidden unless they
 * are the shown session's selected tab, so switching back finds them as they were.
 * `current` is where terminals open now (see useTerminalPlace). With no tab to show, the side pane puts its launcher over this.
 */
export function TerminalView({ current, shown }: { current?: { scope: string; cwd: string }; shown: boolean }) {
  const { tabs, selected } = useTerminals();
  const active = current ? selected[current.scope] : undefined;
  return (
    <div className="relative min-h-0 flex-1">
      {Object.entries(tabs).flatMap(([scope, scopeTabs]) =>
        scopeTabs.map((tab) => (
          <ShellTerminal key={tab.key} scope={scope} tab={tab} visible={shown && scope === current?.scope && tab.key === active} />
        )),
      )}
    </div>
  );
}

/** The New screen's terminals, apart from every session's. */
const NEW_SCREEN_SCOPE = "new";

/**
 * Where a terminal opens now: the shown session's folder, or on the New screen the folder chosen
 * there (the home folder for No folder). Undefined while a session is opening.
 */
export function useTerminalPlace(): { scope: string; cwd: string } | undefined {
  const view = useActiveAgent();
  const opening = useAgents((s) => s.opening);
  const choice = useAgents((s) => s.newFolder);
  const home = useSessions((s) => s.home);
  // The default folder is the most recent project, so follow the session list too.
  useSessions((s) => s.sessions);
  if (view) return { scope: terminalScope(view), cwd: view.cwd };
  if (opening) return undefined;
  const cwd = newSessionFolder(choice) ?? home;
  return cwd ? { scope: NEW_SCREEN_SCOPE, cwd } : undefined;
}

/** Whether another shell may start: the main process allows MAX_SHELL_TERMINALS across all sessions. */
export function useTerminalRoom(): boolean {
  return useTerminals((s) => Object.values(s.tabs).reduce((n, l) => n + l.length, 0) < MAX_SHELL_TERMINALS);
}

/** Opens the side pane on the shown session's terminal, starting one if it has none; closes it when open. */
export function toggleTerminal(current?: { scope: string; cwd: string }) {
  const layout = useLayout.getState();
  if (layout.side) return layout.toggleSide();
  if (current) useTerminals.getState().ensureTab(current.scope, current.cwd);
  layout.showSide();
}

/** ⌘J toggles the terminal, as in Claude Code. */
export function useTerminalShortcut(current?: { scope: string; cwd: string }) {
  const ref = useRef(current);
  ref.current = current;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.code !== "KeyJ") return;
      event.preventDefault();
      event.stopPropagation();
      toggleTerminal(ref.current);
    };
    // Capture, so the shortcut works while a terminal has focus.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

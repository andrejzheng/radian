import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import type { LoginMethod } from "../../../shared/contracts";

/** Reads the app's colors so the terminal matches light and dark mode. */
function theme() {
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(name).trim();
  return {
    background: color("--panel") || color("--background"),
    foreground: color("--foreground"),
    cursor: color("--foreground"),
    selectionBackground: color("--muted"),
  };
}

/**
 * The terminal `pi auth login` runs in. It starts the login once it knows its size, so pi's prompts
 * wrap correctly, and ends it when it unmounts.
 */
export function LoginTerminal({
  provider,
  method,
  onExit,
  onError,
}: {
  provider: string;
  method: LoginMethod;
  onExit: (exitCode: number | null) => void;
  onError: (message: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  // Callbacks change every render; the terminal session must not restart because of that.
  const callbacks = useRef({ onExit, onError });
  callbacks.current = { onExit, onError };

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const terminal = new Terminal({
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace",
      fontSize: 12.5,
      cursorBlink: true,
      convertEol: false,
      theme: theme(),
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(element);
    fit.fit();

    let terminalId: string | undefined;
    let disposed = false;
    const unsubscribe = window.radian.login.onTerminal((event) => {
      if (event.terminalId !== terminalId) return;
      if (event.type === "data") terminal.write(event.data);
      else {
        // The output stays readable; there is nothing left to type into.
        terminal.options.disableStdin = true;
        terminal.options.cursorBlink = false;
        callbacks.current.onExit(event.exitCode);
      }
    });
    const input = terminal.onData((data) => {
      if (terminalId) void window.radian.login.write({ terminalId, data });
    });
    const resize = new ResizeObserver(() => {
      fit.fit();
      if (terminalId) void window.radian.login.resize({ terminalId, cols: terminal.cols, rows: terminal.rows });
    });
    resize.observe(element);
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const retheme = () => (terminal.options.theme = theme());
    media.addEventListener("change", retheme);

    void window.radian.login
      .start({ provider, method, cols: terminal.cols, rows: terminal.rows })
      .then((result) => {
        // Unmounted before pi started (React remounts in development, or the dialog closed): a newer
        // start replaces this one, so neither report its outcome nor leave the process running.
        if (disposed) {
          if (result.ok) void window.radian.login.stop({ terminalId: result.data.terminalId });
          return;
        }
        if (!result.ok) return callbacks.current.onError(result.error.message);
        terminalId = result.data.terminalId;
        terminal.focus();
      });

    return () => {
      disposed = true;
      media.removeEventListener("change", retheme);
      resize.disconnect();
      input.dispose();
      unsubscribe();
      if (terminalId) void window.radian.login.stop({ terminalId });
      terminal.dispose();
    };
  }, [provider, method]);

  return <div ref={host} className="h-72 overflow-hidden rounded-lg border border-border bg-panel p-2" />;
}

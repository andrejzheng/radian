import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

/** Reads the app's colors so a terminal matches light and dark mode. */
function theme() {
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(name).trim();
  return {
    background: color("--panel") || color("--background"),
    foreground: color("--foreground"),
    cursor: color("--foreground"),
    cursorAccent: color("--panel") || color("--background"),
    selectionBackground: color("--muted"),
  };
}

/**
 * An xterm.js terminal in `element` that follows the element's size and the system color scheme.
 * `onResize` reports each new size; a hidden element keeps the last one, so a terminal kept mounted
 * out of sight does not shrink to nothing.
 */
export function mountXterm(element: HTMLElement, onResize: (cols: number, rows: number) => void) {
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
  const refit = () => {
    if (!element.clientWidth || !element.clientHeight) return;
    const { cols, rows } = terminal;
    fit.fit();
    if (terminal.cols !== cols || terminal.rows !== rows) onResize(terminal.cols, terminal.rows);
  };
  refit();
  const resize = new ResizeObserver(refit);
  resize.observe(element);
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const retheme = () => (terminal.options.theme = theme());
  media.addEventListener("change", retheme);
  return {
    terminal,
    dispose() {
      media.removeEventListener("change", retheme);
      resize.disconnect();
      terminal.dispose();
    },
  };
}

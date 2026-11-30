import { IconFile, IconFolder } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { mentionAt, mentionText } from "@/agents/mentions";
import { useAgents } from "@/stores/agents";
import type { FileSuggestion } from "../../../shared/contracts";
import { useSuggestions } from "./suggestion-list";

/** Waits for a pause in typing before asking for files. */
const SEARCH_DELAY_MS = 60;

/**
 * The `@` menu: files and folders under `cwd` matching the `@` token before the caret, found the
 * way pi's editor finds them. Picking one replaces the token; a folder keeps the menu going inside it.
 */
export function useMentionMenu({
  text,
  caret,
  cwd,
  onReplace,
}: {
  text: string;
  caret: number | undefined;
  /** The folder pi works in; without one (No folder before it exists) there is nothing to mention. */
  cwd: string | undefined;
  onReplace: (start: number, end: number, value: string) => void;
}) {
  const mention = caret === undefined || !cwd ? undefined : mentionAt(text.slice(0, caret));
  const query = mention?.query;
  const [found, setFound] = useState<{ cwd: string; query: string; files: FileSuggestion[] }>();
  const [dismissedAt, setDismissedAt] = useState<number>();

  useEffect(() => {
    if (query === undefined || !cwd) return;
    let current = true;
    const timer = setTimeout(async () => {
      const result = await window.radian.files.search({ cwd, query }).catch((error: unknown) => ({
        ok: false as const,
        error: { message: error instanceof Error ? error.message : String(error) },
      }));
      if (!current) return;
      if (result.ok) setFound({ cwd, query, files: result.data });
      else {
        setFound({ cwd, query, files: [] });
        useAgents.setState({ error: result.error.message });
      }
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, cwd]);

  const start = mention?.start;
  useEffect(() => {
    if (start === undefined) setDismissedAt(undefined);
  }, [start]);

  const visible = !!mention && dismissedAt !== mention.start;
  // Only results for exactly this text: an older list could put the wrong path in.
  const current = visible && !!found && found.cwd === cwd && found.query === query;
  const shown = current && found ? found.files : [];
  const items = shown.map((file) => {
    const name = file.path.split("/").at(-1) ?? file.path;
    return {
      ...file,
      key: file.path,
      icon: file.isDirectory ? <IconFolder /> : <IconFile />,
      label: file.isDirectory ? `${name}/` : name,
      detail: file.path,
    };
  });

  return useSuggestions(
    items,
    (file) => mention && caret !== undefined && onReplace(mention.start, caret, mentionText(file.path, file.isDirectory, mention.quoted)),
    () => mention && setDismissedAt(mention.start),
    query,
    visible && !current ? "Searching…" : undefined,
  );
}

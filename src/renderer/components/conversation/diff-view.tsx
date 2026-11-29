import { File, MultiFileDiff, PatchDiff, type FileDiffOptions, type FileOptions } from "@pierre/diffs/react";
import { useMemo, type CSSProperties } from "react";
import type { FileChange } from "@/agents/file-changes";

// Same Shiki themes as code blocks in messages, following the system appearance.
const shared = {
  theme: { light: "github-light", dark: "github-dark" },
  themeType: "system",
  overflow: "wrap",
  // The step row above already names the file.
  disableFileHeader: true,
} as const;
const fileOptions: FileOptions<undefined, undefined> = shared;
const options: FileDiffOptions<undefined, undefined> = {
  ...shared,
  diffStyle: "unified",
  hunkSeparators: "line-info-basic",
};

// Custom properties reach into the component's shadow root.
const style = {
  "--diffs-font-size": "12px",
  "--diffs-font-family": "var(--font-mono)",
} as CSSProperties;

const editOptions: FileDiffOptions<undefined, undefined> = { ...options, disableLineNumbers: true };

/** One requested replacement. Inputs stay stable so a re-render (a timer elsewhere) does not rediff. */
function EditDiff({ path, oldText, newText }: { path: string; oldText: string; newText: string }) {
  const oldFile = useMemo(() => ({ name: path, contents: oldText }), [path, oldText]);
  const newFile = useMemo(() => ({ name: path, contents: newText }), [path, newText]);
  return <MultiFileDiff oldFile={oldFile} newFile={newFile} options={editOptions} style={style} />;
}

function Written({ path, contents }: { path: string; contents: string }) {
  // A final newline would show as an empty last line.
  const file = useMemo(() => ({ name: path, contents: contents.replace(/\n$/, "") }), [path, contents]);
  return <File file={file} options={fileOptions} style={style} />;
}

/**
 * Loaded on demand: the diff renderer and its highlighting are only needed once a file change is opened.
 * A finished edit shows pi's patch with real line numbers; a running or failed edit shows the
 * replacements it asked for; a write shows the content it wrote.
 */
export default function DiffView({ change }: { change: FileChange }) {
  return (
    <>
      {/* Steps are labeled by file name only; two files can share one. */}
      <p className="truncate border-b border-border px-3 py-1.5 font-mono text-[11.5px] text-muted-foreground" title={change.path}>
        {change.path}
      </p>
      {change.kind === "patch" && <PatchDiff patch={change.patch} options={options} style={style} />}
      {change.kind === "edits" && (
        <div className="flex flex-col divide-y divide-border">
          {change.edits.map((edit, i) => (
            <EditDiff key={i} path={change.path} oldText={edit.oldText} newText={edit.newText} />
          ))}
        </div>
      )}
      {change.kind === "write" && <Written path={change.path} contents={change.contents} />}
    </>
  );
}

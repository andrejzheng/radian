import { IconAlertTriangle, IconCheck, IconCopy, IconRefresh } from "@tabler/icons-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { usePi } from "@/stores/pi";

const INSTALL = "npm install -g @earendil-works/pi-coding-agent";

function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 font-mono text-[12.5px]">
      <span className="flex-1 select-all">{text}</span>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Copy command"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          });
        }}
      >
        {copied ? <IconCheck /> : <IconCopy />}
      </Button>
    </div>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  const check = usePi((s) => s.check);
  return (
    <div className="w-full max-w-lg rounded-xl border border-border bg-panel p-5">
      <div className="flex items-center gap-2 text-[15px] font-medium">
        <IconAlertTriangle className="size-4.5 text-warning" />
        {title}
      </div>
      <div className="mt-3 space-y-3 text-[13.5px] leading-relaxed text-muted-foreground">
        {children}
      </div>
      <Button variant="outline" size="sm" className="mt-4" onClick={() => void check()}>
        <IconRefresh />
        Check again
      </Button>
    </div>
  );
}

/** Blocks the transcript area until a usable pi is found. */
export function PiGate() {
  const state = usePi();
  if (state.phase === "checking")
    return <p className="text-[13px] text-muted-foreground">Looking for pi…</p>;
  if (state.phase === "failed")
    return (
      <Notice title="Could not check pi">
        <p className="font-mono text-xs">{state.message}</p>
      </Notice>
    );
  const { status } = state;
  switch (status.state) {
    case "missing":
      return (
        <Notice title="pi is not installed">
          <p>
            Radian runs the pi you install yourself, so it shares sessions, settings and
            extensions with the pi terminal app. Install it, then check again.
          </p>
          <Command text={INSTALL} />
        </Notice>
      );
    case "outdated":
      return (
        <Notice title={`pi ${status.version} is too old`}>
          <p>
            Radian needs pi {status.minimum} or newer. Update the pi found at{" "}
            <span className="font-mono text-xs break-all text-foreground">{status.path}</span>{" "}
            the same way you installed it (Homebrew, npm, Nix…), then check again.
          </p>
        </Notice>
      );
    case "unrecognized":
      return (
        <Notice title="Unrecognized pi version">
          <p>
            <span className="font-mono text-xs">{status.path} --version</span> printed:
          </p>
          <pre className="rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap">
            {status.output || "(nothing)"}
          </pre>
        </Notice>
      );
    case "ready":
      return (
        <div className="text-center">
          <p className="text-[22px] font-medium tracking-tight">What should pi work on?</p>
          <p className="mt-2 text-[13px] text-muted-foreground">
            Conversations arrive in phase 1.
          </p>
        </div>
      );
  }
}

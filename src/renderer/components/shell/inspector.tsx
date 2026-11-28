import { IconTerminal2 } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { usePi } from "@/stores/pi";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-border px-4 py-4 last:border-b-0">
      <h2 className="mb-2.5 text-[12px] font-medium text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

function PiRow() {
  const pi = usePi();
  if (pi.phase !== "done") return <span className="text-muted-foreground">—</span>;
  const s = pi.status;
  if (s.state === "missing") return <span className="text-warning">Not found</span>;
  return (
    <div className="min-w-0">
      <div>{"version" in s ? `pi ${s.version}` : "pi (unknown version)"}</div>
      <div className="truncate font-mono text-[11px] text-muted-foreground" title={s.path}>
        {s.path}
      </div>
    </div>
  );
}

export function Inspector() {
  return (
    <aside className="flex w-72 shrink-0 flex-col border-l border-border bg-panel text-[13px]">
      <div className="app-drag h-12 shrink-0 border-b border-border" />
      <Section title="Environment">
        <div className="flex items-start gap-2.5">
          <IconTerminal2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <PiRow />
        </div>
      </Section>
      <Section title="Context">
        <p className="text-muted-foreground">Token usage and cost appear when a session is open.</p>
      </Section>
    </aside>
  );
}

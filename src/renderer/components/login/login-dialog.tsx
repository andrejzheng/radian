import { IconAlertTriangle, IconCircleCheck, IconLoader2, IconSearch } from "@tabler/icons-react";
import { useEffect, useMemo, useState } from "react";
import type { LoginMethod, LoginProvider } from "../../../shared/contracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useLogin } from "@/stores/login";
import { LoginTerminal } from "./login-terminal";

interface Outcome {
  ok: boolean;
  /** Why pi never started; when it ran, the terminal above shows what happened. */
  message?: string;
}

type Step =
  | { kind: "pick" }
  /** The terminal stays on screen after pi exits, so its output explains the outcome. */
  | { kind: "terminal"; provider: LoginProvider; method: LoginMethod; run: number; outcome?: Outcome };

// pi's login also points the Radius MCP server in ~/.pi/agent/mcp.json at it, without asking as /login does.
const RADIUS = "radius";

function ProviderRow({ provider, onStart }: { provider: LoginProvider; onStart: (method: "account" | "apiKey") => void }) {
  return (
    <div className="flex items-center gap-3 rounded-md px-2 py-2 hover:bg-muted/60">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px]">{provider.name}</div>
        <div className="truncate text-[12px] text-muted-foreground">
          {provider.id}
          {provider.configured && <span className="text-diff-added"> · signed in{provider.source ? ` (${provider.source})` : ""}</span>}
        </div>
        {provider.id === RADIUS && (
          <div className="text-[12px] text-muted-foreground">Signing in also sets up the Radius MCP server in ~/.pi/agent/mcp.json.</div>
        )}
      </div>
      {provider.methods.includes("account") && (
        <Button size="sm" variant={provider.configured ? "outline" : "default"} onClick={() => onStart("account")}>
          Sign in
        </Button>
      )}
      {provider.methods.includes("apiKey") && (
        <Button size="sm" variant="outline" onClick={() => onStart("apiKey")}>
          API key
        </Button>
      )}
    </div>
  );
}

/**
 * pi's extension API cannot list every provider `pi auth login` knows (a gateway configured in models.json
 * may have no models until its first sign-in), so any provider ID can also be typed in.
 */
function OtherProvider({ onStart }: { onStart: (id: string, method: "account" | "apiKey") => void }) {
  const [id, setId] = useState("");
  const valid = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id.trim());
  return (
    <div className="flex items-center gap-2 border-t border-border pt-3">
      <span className="shrink-0 text-[12.5px] text-muted-foreground">Not listed?</span>
      <input
        value={id}
        onChange={(e) => setId(e.target.value)}
        placeholder="Provider ID, as in pi auth login <provider>"
        className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 text-[13px] outline-none focus:border-input"
      />
      <Button size="sm" variant="outline" disabled={!valid} onClick={() => onStart(id.trim(), "account")}>
        Sign in
      </Button>
      <Button size="sm" variant="outline" disabled={!valid} onClick={() => onStart(id.trim(), "apiKey")}>
        API key
      </Button>
    </div>
  );
}

/**
 * Signing in to a provider, the way `/login` does it in the pi terminal app: pick a provider, then pi's
 * own `pi auth login` runs in a terminal here. pi opens the browser and stores the credentials itself.
 */
export function LoginDialog() {
  const { open, setOpen, providers, loading, error, load } = useLogin();
  const [step, setStep] = useState<Step>({ kind: "pick" });
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) return;
    setStep({ kind: "pick" });
    setQuery("");
    void load();
  }, [open, load]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = providers ?? [];
    return q ? list.filter((p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)) : list;
  }, [providers, query]);

  function start(provider: LoginProvider, method: LoginMethod) {
    setStep({ kind: "terminal", provider, method, run: Date.now() });
  }

  function finish(outcome: Outcome) {
    setStep((current) => (current.kind === "terminal" ? { ...current, outcome } : current));
    // The model picker asks pi again when it opens, so only the provider list needs reloading here.
    if (outcome.ok) void load();
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-xl">
        <div className="flex flex-col gap-1 pr-8">
          <DialogTitle>{step.kind === "pick" ? "Sign in to a provider" : `Sign in to ${step.provider.name}`}</DialogTitle>
          <DialogDescription>
            {step.kind === "pick"
              ? "pi signs in and stores the credentials, as pi auth login does; Radian never sees them."
              : step.method === "apiKey"
                ? "Paste your API key into the terminal and press Return."
                : step.method === "noBrowser"
                  ? "Follow the steps below to sign in with a code on any device."
                  : "Follow the steps below. pi opens your browser to sign in."}
          </DialogDescription>
        </div>

        {step.kind === "pick" && (
          <>
            <label className="flex h-9 items-center gap-2 rounded-md border border-border px-2.5 focus-within:border-input">
              <IconSearch className="size-4 text-muted-foreground" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search providers"
                className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-muted-foreground"
              />
            </label>
            <div className="-mx-2 max-h-[50vh] min-h-24 overflow-y-auto">
              {loading && !providers && (
                <p className="flex items-center gap-2 px-2 text-[13px] text-muted-foreground">
                  <IconLoader2 className="size-4 animate-spin" /> Asking pi for providers…
                </p>
              )}
              {error && (
                <p className="flex items-start gap-2 px-2 text-[13px] text-destructive">
                  <IconAlertTriangle className="mt-0.5 size-4 shrink-0" />
                  {error}
                </p>
              )}
              {providers && shown.length === 0 && <p className="px-2 text-[13px] text-muted-foreground">No provider matches.</p>}
              {shown.map((provider) => (
                <ProviderRow key={provider.id} provider={provider} onStart={(method) => start(provider, method)} />
              ))}
            </div>
            <OtherProvider onStart={(id, method) => start({ id, name: id, methods: [method], configured: false }, method)} />
          </>
        )}

        {step.kind === "terminal" && (
          <>
            <LoginTerminal
              key={step.run}
              provider={step.provider.id}
              method={step.method}
              onExit={(code) => finish({ ok: code === 0 })}
              onError={(message) => finish({ ok: false, message })}
            />
            {step.outcome?.ok && (
              <p className="flex items-center gap-2 text-[13.5px]">
                <IconCircleCheck className="size-5 shrink-0 text-diff-added" />
                pi saved your sign-in to {step.provider.name}.
              </p>
            )}
            {step.outcome && !step.outcome.ok && (
              <p className="flex items-start gap-2 text-[13.5px] text-destructive">
                <IconAlertTriangle className="mt-0.5 size-4 shrink-0" />
                {step.outcome.message ?? "Sign-in did not finish. The terminal above shows why."}
              </p>
            )}
            <div className="flex items-center justify-end gap-2">
              {step.method === "account" && !step.outcome?.ok && (
                <Button variant="ghost" size="sm" className="mr-auto" onClick={() => start(step.provider, "noBrowser")}>
                  Sign in with a code instead
                </Button>
              )}
              {!step.outcome ? (
                <Button variant="outline" size="sm" onClick={() => setStep({ kind: "pick" })}>
                  Cancel
                </Button>
              ) : (
                <>
                  {!step.outcome.ok && (
                    <Button variant="outline" size="sm" onClick={() => start(step.provider, step.method)}>
                      Try again
                    </Button>
                  )}
                  <Button variant="outline" size="sm" onClick={() => setStep({ kind: "pick" })}>
                    Other providers
                  </Button>
                  <Button size="sm" onClick={() => setOpen(false)}>
                    Done
                  </Button>
                </>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

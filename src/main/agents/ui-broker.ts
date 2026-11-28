import type { ExtensionUi, HostEvent, UiAnswer, UiDialog, UiDialogClosedReason, UiWidget } from "../../shared/contracts";
import type { ExtensionUiRequest, RpcClient } from "./rpc-client";

export interface UiClock {
  now(): number;
  setTimeout(callback: () => void, delay: number): NodeJS.Timeout;
  clearTimeout(timer: NodeJS.Timeout | undefined): void;
}

interface PendingDialog {
  dialog: UiDialog;
  timer?: NodeJS.Timeout;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function readDialog(request: ExtensionUiRequest): UiDialog | undefined {
  const { id, method, title, options, message, placeholder, prefill } = request;
  if (typeof title !== "string") return;
  const base = { id, title };
  switch (method) {
    case "select":
      if (isStringArray(options)) return { ...base, method, options };
      break;
    case "confirm":
      if (message === undefined || typeof message === "string") return { ...base, method, message };
      break;
    case "input":
      if (placeholder === undefined || typeof placeholder === "string") return { ...base, method, placeholder };
      break;
    case "editor":
      if (prefill === undefined || typeof prefill === "string") return { ...base, method, prefill };
      break;
  }
}

function sendAnswer(rpc: RpcClient, id: string, answer: UiAnswer): Promise<void> {
  return rpc.send({ ...answer, type: "extension_ui_response", id });
}

function cancelDialog(rpc: RpcClient, id: string): void {
  void sendAnswer(rpc, id, { cancelled: true }).catch((error) =>
    console.warn("[agents] could not cancel pi dialog:", error),
  );
}

export class UiBroker {
  private readonly dialogs = new Map<string, PendingDialog>();
  private readonly statuses = new Map<string, string>();
  private readonly widgets = new Map<string, UiWidget>();
  /** Set while a Stop is in flight: dialogs that open meanwhile are cancelled instead of shown. */
  cancelNew = false;

  constructor(
    private readonly clock: UiClock,
    private readonly emit: (event: HostEvent) => void,
    private readonly dialogsChanged: () => void,
  ) {}

  get hasDialogs(): boolean {
    return this.dialogs.size > 0;
  }

  findDialog(id: string): UiDialog | undefined {
    return this.dialogs.get(id)?.dialog;
  }

  snapshot(): ExtensionUi {
    return {
      dialogs: Array.from(this.dialogs.values(), ({ dialog }) => dialog),
      statuses: Object.fromEntries(this.statuses),
      widgets: Object.fromEntries(this.widgets),
    };
  }

  receive(request: ExtensionUiRequest, rpc: RpcClient): void {
    const { method, message, notifyType, statusKey, statusText, widgetKey, widgetLines, widgetPlacement, text } = request;
    switch (method) {
      case "select":
      case "confirm":
      case "input":
      case "editor":
        this.openDialog(request, rpc);
        break;
      case "notify":
        if (typeof message === "string") {
          const level = notifyType === "warning" || notifyType === "error" ? notifyType : "info";
          this.emit({ type: "host_ui_notify", message, level });
        }
        break;
      case "setStatus":
        if (typeof statusKey === "string") this.setStatus(statusKey, statusText);
        break;
      case "setWidget":
        if (typeof widgetKey === "string") this.setWidget(widgetKey, widgetLines, widgetPlacement);
        break;
      case "set_editor_text":
        if (typeof text === "string") this.emit({ type: "host_ui_editor_text", text });
        break;
    }
  }

  answer(rpc: RpcClient, dialog: UiDialog, answer: UiAnswer): Promise<void> {
    if (!("cancelled" in answer && answer.cancelled === true)) {
      if (dialog.method === "confirm") {
        if (!("confirmed" in answer) || typeof answer.confirmed !== "boolean")
          throw new Error("This dialog needs a boolean confirmation");
      } else {
        if (!("value" in answer) || typeof answer.value !== "string")
          throw new Error("This dialog needs a string value");
        if (dialog.method === "select" && !dialog.options.includes(answer.value))
          throw new Error("This dialog needs a value from its options");
      }
    }
    this.closeDialog(dialog.id, "answered");
    return sendAnswer(rpc, dialog.id, answer);
  }

  cancelPending(rpc: RpcClient): void {
    const ids = [...this.dialogs.keys()];
    for (const id of ids) this.closeDialog(id, "aborted");
    for (const id of ids) cancelDialog(rpc, id);
  }

  clear(): void {
    for (const { timer } of this.dialogs.values()) this.clock.clearTimeout(timer);
    this.dialogs.clear();
    this.cancelNew = false;
    this.statuses.clear();
    this.widgets.clear();
  }

  private openDialog(request: ExtensionUiRequest, rpc: RpcClient): void {
    const { id, method, timeout } = request;
    if (this.dialogs.has(id)) return;
    if (this.cancelNew) {
      cancelDialog(rpc, id);
      return;
    }
    const dialog = readDialog(request);
    if (!dialog) {
      console.warn("[agents] cancelling malformed pi dialog:", method, id);
      cancelDialog(rpc, id);
      return;
    }

    // pi does not signal when an extension aborts its own dialog. Without a deadline the dialog
    // stays visible until dismissed, and keeps idle reclamation and external reloads on hold.
    let timer: NodeJS.Timeout | undefined;
    if (typeof timeout === "number" && Number.isFinite(timeout) && timeout > 0) {
      dialog.deadline = this.clock.now() + timeout;
      timer = this.clock.setTimeout(() => this.closeDialog(id, "expired"), timeout);
    }
    this.dialogs.set(id, { dialog, timer });
    this.emit({ type: "host_dialog_opened", dialog });
    this.dialogsChanged();
  }

  private closeDialog(id: string, reason: UiDialogClosedReason): void {
    const pending = this.dialogs.get(id);
    if (!pending) return;
    this.clock.clearTimeout(pending.timer);
    this.dialogs.delete(id);
    this.emit({ type: "host_dialog_closed", id, reason });
    this.dialogsChanged();
  }

  private setStatus(key: string, value: unknown): void {
    const text = typeof value === "string" ? value : undefined;
    if (text === undefined) this.statuses.delete(key);
    else this.statuses.set(key, text);
    this.emit({ type: "host_ui_status", key, text });
  }

  private setWidget(key: string, lines: unknown, placement: unknown): void {
    if (lines === undefined) {
      this.widgets.delete(key);
      this.emit({ type: "host_ui_widget", key });
    } else if (isStringArray(lines)) {
      const widget: UiWidget = { lines, placement: placement === "belowEditor" ? placement : "aboveEditor" };
      this.widgets.set(key, widget);
      this.emit({ type: "host_ui_widget", key, widget });
    }
  }
}

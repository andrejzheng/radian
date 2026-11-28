/** Oldest pi release whose RPC protocol Radian was written against. */
export const MIN_PI_VERSION = "1.5.2";

export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string } };

export type PiStatus =
  | { state: "ready"; path: string; version: string }
  | { state: "outdated"; path: string; version: string; minimum: string }
  | { state: "unrecognized"; path: string; output: string; minimum: string }
  | { state: "missing"; minimum: string };

export const IPC = {
  piStatus: "pi:status",
} as const;

export interface RadianApi {
  pi: {
    status(): Promise<Result<PiStatus>>;
  };
}

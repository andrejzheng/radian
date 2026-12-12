import { isAbsolute } from "node:path";
import {
  MAX_PROMPT_IMAGE_LENGTH,
  MAX_PROMPT_IMAGES,
  PROMPT_IMAGE_TYPES,
  type PromptImage,
  type RadianApi,
  type UiAnswer,
} from "../shared/contracts";
import { isValidNpmPackageName } from "./pi/packages";

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function readImages(value: unknown): PromptImage[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > MAX_PROMPT_IMAGES)
    throw new Error(`"images" must be an array of at most ${MAX_PROMPT_IMAGES} images`);
  return value.map((image) => {
    const record = readObject(image, ["data", "mimeType"]);
    const { data, mimeType } = record;
    if (!PROMPT_IMAGE_TYPES.includes(mimeType as PromptImage["mimeType"]))
      throw new Error(`Image type must be one of ${PROMPT_IMAGE_TYPES.join(", ")}`);
    if (typeof data !== "string" || !data || data.length % 4 !== 0 || !BASE64.test(data))
      throw new Error("Image data must be base64");
    if (data.length > MAX_PROMPT_IMAGE_LENGTH) throw new Error("Image is too large");
    return { data, mimeType: mimeType as PromptImage["mimeType"] };
  });
}

function readObject(input: unknown, fields: string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Agent command input must be an object");
  if (Object.keys(input).some((key) => !fields.includes(key)))
    throw new Error("Agent command input contains an unexpected field");
  return input as Record<string, unknown>;
}

function readString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || !value.trim())
    throw new Error(`"${key}" must be a non-empty string`);
  return value;
}

function readStrings<Key extends string>(input: unknown, ...keys: Key[]): Record<Key, string> {
  const record = readObject(input, keys);
  return Object.fromEntries(keys.map((key) => [key, readString(record, key)])) as Record<Key, string>;
}

function readAbsoluteCwd(record: Record<string, unknown>): string {
  const cwd = readString(record, "cwd");
  if (!isAbsolute(cwd)) throw new Error('"cwd" must be an absolute path');
  return cwd;
}

type CreateAgentInput = { cwd?: string; worktree?: undefined } | { cwd: string; worktree: { hint: string } };

function readUiAnswer(input: unknown): UiAnswer {
  const record = readObject(input, ["value", "confirmed", "cancelled"]);
  const keys = Reflect.ownKeys(record);
  if (keys.length === 1) {
    if (keys[0] === "value" && typeof record.value === "string") return { value: record.value };
    if (keys[0] === "confirmed" && typeof record.confirmed === "boolean") return { confirmed: record.confirmed };
    if (keys[0] === "cancelled" && record.cancelled === true) return { cancelled: true };
  }
  throw new Error('"answer" must contain exactly one of a string "value", a boolean "confirmed", or "cancelled: true"');
}

export const agentInput = {
  open: (input: unknown) => readStrings(input, "file"),
  renameSession: (input: unknown) => readStrings(input, "file", "name"),
  deleteSession(input: unknown): Parameters<RadianApi["sessions"]["delete"]>[0] {
    const record = readObject(input, ["file", "removeWorktree"]);
    const { removeWorktree } = record;
    if (removeWorktree !== undefined && typeof removeWorktree !== "boolean")
      throw new Error('"removeWorktree" must be a boolean');
    return { file: readString(record, "file"), ...(removeWorktree !== undefined ? { removeWorktree } : {}) };
  },
  create(input: unknown): CreateAgentInput {
    const record = readObject(input, ["cwd", "worktree"]);
    if (record.worktree === undefined)
      return record.cwd === undefined ? {} : { cwd: readString(record, "cwd") };
    const { hint } = readObject(record.worktree, ["hint"]);
    if (typeof hint !== "string" || hint.length > 2000)
      throw new Error('"hint" must be a string of at most 2000 characters');
    return { cwd: readAbsoluteCwd(record), worktree: { hint } };
  },
  agent: (input: unknown) => readStrings(input, "agentId"),
  setModel: (input: unknown) => readStrings(input, "agentId", "provider", "modelId"),
  setThinkingLevel: (input: unknown) => readStrings(input, "agentId", "level"),
  setSessionName: (input: unknown) => readStrings(input, "agentId", "name"),
  searchFiles(input: unknown): { cwd: string; query: string } {
    const record = readObject(input, ["cwd", "query"]);
    const cwd = readAbsoluteCwd(record);
    if (typeof record.query !== "string" || record.query.length > 1000) throw new Error('"query" must be a string');
    return { cwd, query: record.query };
  },
  compact(input: unknown): { agentId: string; instructions?: string } {
    const record = readObject(input, ["agentId", "instructions"]);
    const { instructions } = record;
    if (instructions !== undefined && typeof instructions !== "string")
      throw new Error('"instructions" must be a string');
    return { agentId: readString(record, "agentId"), ...(instructions?.trim() ? { instructions } : {}) };
  },
  navigate(input: unknown): Parameters<RadianApi["agents"]["navigate"]>[0] {
    const record = readObject(input, ["agentId", "targetId", "summarize", "instructions"]);
    const { summarize, instructions } = record;
    if (summarize !== undefined && typeof summarize !== "boolean")
      throw new Error('"summarize" must be a boolean');
    if (instructions !== undefined && typeof instructions !== "string")
      throw new Error('"instructions" must be a string');
    return {
      agentId: readString(record, "agentId"),
      targetId: readString(record, "targetId"),
      ...(summarize !== undefined ? { summarize } : {}),
      ...(instructions?.trim() ? { instructions } : {}),
    };
  },
  answerDialog(input: unknown): Parameters<RadianApi["agents"]["answerDialog"]>[0] {
    const record = readObject(input, ["agentId", "dialogId", "answer"]);
    return {
      agentId: readString(record, "agentId"),
      dialogId: readString(record, "dialogId"),
      answer: readUiAnswer(record.answer),
    };
  },
  prompt(input: unknown): Parameters<RadianApi["agents"]["prompt"]>[0] {
    const record = readObject(input, ["agentId", "message", "streamingBehavior", "images"]);
    const { streamingBehavior } = record;
    if (streamingBehavior !== undefined && streamingBehavior !== "steer" && streamingBehavior !== "followUp")
      throw new Error('"streamingBehavior" must be "steer" or "followUp"');
    const images = readImages(record.images);
    // An image on its own is a complete message.
    const message = images?.length && record.message === "" ? "" : readString(record, "message");
    return { agentId: readString(record, "agentId"), message, streamingBehavior, ...(images ? { images } : {}) };
  },
  /** For commands that take no input. */
  none(input: unknown): void {
    if (input !== undefined) throw new Error("This command does not take any input");
  },
};

export const gitInput = {
  inspect(input: unknown): Parameters<RadianApi["git"]["inspect"]>[0] {
    return { cwd: readAbsoluteCwd(readObject(input, ["cwd"])) };
  },
};

export const packageInput = {
  setEnabled(input: unknown): { source: string; enabled: boolean } {
    const record = readObject(input, ["source", "enabled"]);
    if (typeof record.enabled !== "boolean") throw new Error('"enabled" must be a boolean');
    return { source: readString(record, "source"), enabled: record.enabled };
  },
  install(input: unknown): { name: string } {
    const { name } = readStrings(input, "name");
    if (!isValidNpmPackageName(name)) throw new Error('"name" must be a valid npm package name');
    return { name };
  },
  remove: (input: unknown) => readStrings(input, "source"),
  update: (input: unknown) => readStrings(input, "source"),
  search(input: unknown): { query: string; from: number } {
    const { query, from } = readObject(input, ["query", "from"]);
    if (typeof query !== "string" || query.length > 200) throw new Error('"query" must be a string of at most 200 characters');
    if (typeof from !== "number" || !Number.isInteger(from) || from < 0 || from > 10_000)
      throw new Error('"from" must be a whole number between 0 and 10000');
    return { query, from };
  },
};


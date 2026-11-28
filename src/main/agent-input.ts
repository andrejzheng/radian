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

export const agentInput = {
  open: (input: unknown) => readStrings(input, "file"),
  create: (input: unknown) => readStrings(input, "cwd"),
  agent: (input: unknown) => readStrings(input, "agentId"),
  setModel: (input: unknown) => readStrings(input, "agentId", "provider", "modelId"),
  setThinkingLevel: (input: unknown) => readStrings(input, "agentId", "level"),
  prompt(input: unknown): Parameters<RadianApi["agents"]["prompt"]>[0] {
    const record = readObject(input, ["agentId", "message", "streamingBehavior"]);
    const { streamingBehavior } = record;
    if (streamingBehavior !== undefined && streamingBehavior !== "steer" && streamingBehavior !== "followUp")
      throw new Error('"streamingBehavior" must be "steer" or "followUp"');
    return {
      agentId: readString(record, "agentId"),
      message: readString(record, "message"),
      streamingBehavior,
    };
  },
  pickDirectory(input: unknown): void {
    if (input !== undefined) throw new Error("The directory picker does not take any input");
  },
};
import type { RadianApi } from "../shared/contracts";


import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSnapshot } from "../../shared/contracts";
import { fromSnapshot } from "../agents/reduce";
import { NEW_DRAFT, useAgents, type Attachment } from "./agents";
import { useSessions } from "./sessions";

const api = {
  create: vi.fn(),
  setModel: vi.fn(),
  setThinkingLevel: vi.fn(),
  models: vi.fn(),
  prompt: vi.fn(),
  abort: vi.fn(),
  dequeue: vi.fn(),
  navigate: vi.fn(),
  tree: vi.fn(),
};
vi.stubGlobal("window", { radian: { agents: api } });

const snapshot: AgentSnapshot = {
  agentId: "a", cwd: "/p", status: "running", messages: [],
  ui: { dialogs: [], statuses: {}, widgets: {} },
};
const image = (id: string): Attachment => ({ id, name: `${id}.png`, data: "aGk=", mimeType: "image/png" });

describe("agents store", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useAgents.setState({
      agents: { a: fromSnapshot(snapshot) }, active: "a", error: undefined,
      drafts: {}, attachments: {}, reading: {}, queuedImages: {}, trees: {}, editing: {},
    });
  });

  describe("New screen", () => {
    const started = (agentId: string, cwd: string): AgentSnapshot => ({ ...snapshot, agentId, cwd, status: "idle" });
    beforeEach(() => {
      useAgents.setState({ active: undefined, opening: undefined, newFolder: undefined });
      useSessions.setState({
        scratchRoot: "/data/scratch",
        sessions: [
          { id: "1", file: "/s/1.jsonl", cwd: "/data/scratch/scratch-2026-11-29-abcdef", createdAt: "", updatedAt: 3, supported: true },
          { id: "2", file: "/s/2.jsonl", cwd: "/recent", createdAt: "", updatedAt: 2, supported: true },
        ],
      });
    });

    it("starts pi in the most recent project by default and hands it the draft taken when Send was pressed", async () => {
      let resolve!: (value: unknown) => void;
      api.create.mockReturnValue(new Promise((r) => (resolve = r)));
      useAgents.setState({ drafts: { [NEW_DRAFT]: "fix it" }, attachments: { [NEW_DRAFT]: [image("one")] } });
      const starting = useAgents.getState().startSession();
      // A New screen opened while pi starts is empty and keeps its own draft.
      useAgents.getState().startNew();
      useAgents.setState((s) => ({ drafts: { ...s.drafts, [NEW_DRAFT]: "other task" }, attachments: { ...s.attachments, [NEW_DRAFT]: [image("two")] } }));
      resolve({ ok: true, data: started("b", "/recent") });
      expect(await starting).toBe("b");
      expect(api.create).toHaveBeenCalledWith({ cwd: "/recent" });
      expect(useAgents.getState()).toMatchObject({
        active: undefined,
        drafts: { [NEW_DRAFT]: "other task", b: "fix it" },
        attachments: { [NEW_DRAFT]: [image("two")], b: [image("one")] },
      });
    });

    it("starts with pi's own defaults, and applies only what the user picked before the session appears", async () => {
      api.create.mockResolvedValue({ ok: true, data: started("b1", "/recent") });
      await useAgents.getState().startSession();
      expect(api.setModel).not.toHaveBeenCalled();
      expect(api.setThinkingLevel).not.toHaveBeenCalled();

      api.setModel.mockResolvedValue({ ok: true, data: null });
      api.setThinkingLevel.mockResolvedValue({ ok: true, data: null });
      const current = { id: "b", name: "B", provider: "p", reasoning: true, contextWindow: 1, input: ["text"] };
      api.models.mockResolvedValue({ ok: true, data: { models: [current], current, thinkingLevel: "low", thinkingLevels: ["low"] } });
      useAgents.getState().startNew();
      useAgents.getState().chooseModel("p", "b");
      api.create.mockResolvedValue({ ok: true, data: started("b2", "/recent") });
      expect(await useAgents.getState().startSession()).toBe("b2");
      expect(api.setModel).toHaveBeenCalledWith({ agentId: "b2", provider: "p", modelId: "b" });
      // pi applies its own level for the model; Radian only sets one the user picked.
      expect(api.setThinkingLevel).not.toHaveBeenCalled();
      // The session is on screen while the model is applied, and blocked from sending until it is.
      expect(useAgents.getState()).toMatchObject({ active: "b2", firstMessage: { b2: "sending" }, choices: { b2: { thinkingLevel: "low" } } });

      useAgents.getState().chooseThinking("high");
      api.create.mockResolvedValue({ ok: true, data: started("b3", "/recent") });
      await useAgents.getState().startSession();
      expect(api.setThinkingLevel).toHaveBeenCalledWith({ agentId: "b3", level: "high" });
    });

    it("sends nothing when the chosen model cannot be applied, keeping the draft in front of the user", async () => {
      useAgents.setState({ newModel: { provider: "p", id: "gone" }, drafts: { [NEW_DRAFT]: "fix it" } });
      api.create.mockResolvedValue({ ok: true, data: started("b", "/recent") });
      api.setModel.mockResolvedValue({ ok: false, error: { code: "INTERNAL", message: "no credentials" } });
      expect(await useAgents.getState().startSession()).toBeUndefined();
      expect(useAgents.getState()).toMatchObject({
        active: "b", drafts: { b: "fix it" }, error: "Could not switch to the chosen model: no credentials",
      });
    });

    it("puts an unsent first message back on the New screen with its folder once the user has moved on", async () => {
      useAgents.setState((s) => ({
        active: "elsewhere", newFolder: "/other", firstMessage: { b: "sending" },
        agents: { ...s.agents, b: { ...fromSnapshot(started("b", "/project")) } },
        drafts: { b: "fix it", [NEW_DRAFT]: "" }, attachments: { b: [image("one")], [NEW_DRAFT]: [] },
      }));
      useAgents.getState().recoverFirstMessage("b");
      expect(useAgents.getState()).toMatchObject({
        newFolder: "/project", drafts: { b: "", [NEW_DRAFT]: "fix it" }, attachments: { b: [], [NEW_DRAFT]: [image("one")] },
      });
    });

    it("keeps unsent messages apart from a draft for another folder until the user restores each", async () => {
      useAgents.setState((s) => ({
        active: "elsewhere", newFolder: "/other", unsent: [],
        agents: { ...s.agents, b: fromSnapshot(started("b", "/data/scratch/scratch-2026-11-29-abcdef")), c: fromSnapshot(started("c", "/p")) },
        firstMessage: { b: "sending", c: "sending" },
        drafts: { b: "fix it", c: "and this", [NEW_DRAFT]: "newer" }, attachments: { b: [], c: [], [NEW_DRAFT]: [] },
      }));
      useAgents.getState().recoverFirstMessage("b");
      useAgents.getState().recoverFirstMessage("c");
      const { unsent } = useAgents.getState();
      expect(useAgents.getState()).toMatchObject({ newFolder: "/other", drafts: { [NEW_DRAFT]: "newer" } });
      expect(unsent.map((u) => [u.text, u.folder])).toEqual([["fix it", null], ["and this", "/p"]]);
      useAgents.getState().restoreUnsent(unsent[0].id);
      expect(useAgents.getState().unsent).toHaveLength(2);
      useAgents.setState((s) => ({ drafts: { ...s.drafts, [NEW_DRAFT]: "" } }));
      useAgents.getState().restoreUnsent(unsent[0].id);
      expect(useAgents.getState()).toMatchObject({ newFolder: null, drafts: { [NEW_DRAFT]: "fix it" } });
      expect(useAgents.getState().unsent.map((u) => u.text)).toEqual(["and this"]);
    });

    it("brings an unsent first message back to New when the user leaves, but never one being sent or a saved session's", async () => {
      const leaveFrom = (firstMessage: "sending" | "unsent" | undefined) => {
        useAgents.setState((s) => ({
          active: "b", newFolder: "/other", unsent: [], firstMessage: { b: firstMessage },
          agents: { ...s.agents, b: fromSnapshot(started("b", "/project")) },
          drafts: { b: "look", [NEW_DRAFT]: "" }, attachments: { b: [image("one")], [NEW_DRAFT]: [] },
        }));
        useAgents.getState().startNew();
        return useAgents.getState();
      };
      expect(leaveFrom("unsent")).toMatchObject({
        active: undefined, newFolder: "/project", drafts: { b: "", [NEW_DRAFT]: "look" }, attachments: { [NEW_DRAFT]: [image("one")] },
      });
      expect(leaveFrom("sending")).toMatchObject({ drafts: { b: "look", [NEW_DRAFT]: "" }, attachments: { b: [image("one")] } });
      expect(leaveFrom(undefined)).toMatchObject({ drafts: { b: "look", [NEW_DRAFT]: "" } });
    });

    it("treats a session started from New as saved once pi has taken its first message", async () => {
      api.prompt.mockResolvedValue({ ok: true, data: { disposition: "started" } });
      useAgents.setState((s) => ({ agents: { ...s.agents, b: fromSnapshot(started("b", "/p")) }, firstMessage: { b: "sending" } }));
      await useAgents.getState().prompt("b", "hello");
      expect(useAgents.getState().firstMessage.b).toBeUndefined();
    });

    it("asks for a new folder for No folder and keeps the draft when pi cannot start", async () => {
      api.create.mockResolvedValue({ ok: false, error: { code: "INTERNAL", message: "pi was not found" } });
      useAgents.getState().startNew(null);
      useAgents.setState({ drafts: { [NEW_DRAFT]: "hello" } });
      await useAgents.getState().startSession();
      expect(api.create).toHaveBeenCalledWith({});
      expect(api.prompt).not.toHaveBeenCalled();
      expect(useAgents.getState()).toMatchObject({
        active: undefined, opening: undefined, error: "pi was not found", drafts: { [NEW_DRAFT]: "hello" },
      });
    });
  });

  it("always tells pi how to queue, so a send right after another is never rejected", async () => {
    api.prompt.mockResolvedValue({ ok: true, data: { disposition: "started" } });
    useAgents.setState((s) => ({ agents: { a: { ...s.agents.a, status: "idle" } } }));
    await useAgents.getState().prompt("a", "hello");
    await useAgents.getState().prompt("a", "later", "followUp");
    expect(api.prompt.mock.calls.map(([input]) => input.streamingBehavior)).toEqual(["steer", "followUp"]);
  });

  it("keeps the images of queued messages and restores them with the text on Stop", async () => {
    api.prompt.mockResolvedValue({ ok: true, data: { disposition: "queued" } });
    useAgents.setState({ attachments: { a: [image("one")] }, drafts: { a: "look at this" } });
    await useAgents.getState().prompt("a", "look at this", "followUp");
    expect(useAgents.getState()).toMatchObject({ drafts: { a: "" }, attachments: { a: [] } });

    useAgents.setState({ drafts: { a: "typing" } });
    api.abort.mockResolvedValue({ ok: true, data: { queued: { steering: [], followUp: ["look at this"] }, error: "abort failed" } });
    await useAgents.getState().abort("a");
    expect(useAgents.getState()).toMatchObject({
      drafts: { a: "look at this\n\ntyping" },
      attachments: { a: [image("one")] },
      queuedImages: { a: [] },
      error: "pi did not stop: abort failed",
    });
  });

  it("forgets kept images once the run that delivered them settles", async () => {
    api.prompt.mockResolvedValue({ ok: true, data: { disposition: "queued" } });
    useAgents.setState({ attachments: { a: [image("one")] } });
    await useAgents.getState().prompt("a", "steer with image");
    useAgents.getState().receive({ agentId: "a", events: [{ type: "queue_update", steering: [], followUp: [] }] });
    expect(useAgents.getState().queuedImages.a).toHaveLength(1);
    useAgents.getState().receive({ agentId: "a", events: [{ type: "agent_settled", aborted: false }] });
    expect(useAgents.getState().queuedImages.a).toEqual([]);
  });
  it("brings an edited message back with its images and can cancel back to where the user was", async () => {
    useAgents.setState((s) => ({
      agents: { a: { ...s.agents.a, status: "idle" } },
      trees: { a: { tree: { leafId: "reply", entries: [] }, revision: 0 } },
      attachments: { a: [image("mine")] },
    }));
    api.navigate.mockResolvedValueOnce({
      ok: true, data: { editorText: "first try", editorImages: [{ data: "aGk=", mimeType: "image/png" }] },
    });
    await useAgents.getState().navigate("a", "user-1");
    const state = useAgents.getState();
    expect(state.drafts.a).toBe("first try");
    expect(state.attachments.a.map((a) => a.id)).toContain("mine");
    expect(state.attachments.a).toHaveLength(2);
    expect(state.editing.a).toMatchObject({ returnTo: "reply", text: "first try" });

    api.navigate.mockResolvedValueOnce({ ok: true, data: {} });
    await useAgents.getState().cancelEdit("a");
    expect(api.navigate).toHaveBeenLastCalledWith({ agentId: "a", targetId: "reply" });
    expect(useAgents.getState()).toMatchObject({ drafts: { a: "" }, attachments: { a: [image("mine")] }, editing: { a: undefined } });
  });
});

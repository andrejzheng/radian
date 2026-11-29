import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSnapshot } from "../../shared/contracts";
import { fromSnapshot } from "../agents/reduce";
import { useAgents, type Attachment } from "./agents";

const api = {
  prompt: vi.fn(),
  abort: vi.fn(),
  dequeue: vi.fn(),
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
      drafts: {}, attachments: {}, reading: {}, queuedImages: {},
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
});

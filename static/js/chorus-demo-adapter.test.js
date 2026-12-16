import { describe, it, expect, beforeEach, vi } from "vitest";
import { JSDOM } from "jsdom";
import fs from "node:fs";
import path from "node:path";

describe("Chorus interactive browser demo adapter", () => {
  let win;

  function bootDemo(setupBeforeAdapter = null) {
    const dom = new JSDOM(
      '<!DOCTYPE html><html><body><button id="demo-reset"></button><button id="theme-toggle"></button><select id="swarm-select"><option value="auth">auth</option><option value="chorus">chorus</option></select><aside id="plan-pane"></aside></body></html>',
      {
        url: "https://goa.design/chorus/demo/",
        runScripts: "dangerously",
      }
    );
    win = dom.window;
    win.Response = globalThis.Response;
    win.DOMException = globalThis.DOMException;
    if (setupBeforeAdapter) setupBeforeAdapter(win);
    const script = win.document.createElement("script");
    script.textContent = fs.readFileSync(path.resolve("./static/chorus/demo/demo-adapter.js"), "utf8");
    win.document.head.appendChild(script);
  }

  beforeEach(() => {
    bootDemo();
  });

  it("loads bundled brand images and refuses unsupported requests inside the demo", async () => {
    const nativeFetch = vi.fn(async () => new Response("image"));
    bootDemo((w) => { w.fetch = nativeFetch; });

    expect(await (await win.fetch("/ui/brands/muse.svg")).text()).toBe("image");
    expect(nativeFetch).toHaveBeenCalledWith(
      "https://goa.design/ui/brands/muse.svg",
      expect.objectContaining({ method: "GET", credentials: "omit", redirect: "error" }),
    );
    for (const [url, init] of [
      ["/unsupported"],
      ["/demo-isolation-check", { method: "POST" }],
      ["/ui/brands/muse.svg", { method: "POST" }],
      [new Request("https://goa.design/ui/brands/muse.svg", { method: "POST" })],
      ["https://example.invalid/ui/brands/muse.svg"],
      ["https://example.invalid/swarms"],
    ]) {
      expect((await win.fetch(url, init)).status).toBe(404);
    }
    expect(nativeFetch).toHaveBeenCalledTimes(1);
  });

  it("acknowledges only the viewer's exact displayed messages", async () => {
    const swarmPath = "/swarms/auth";
    const headers = { "Chorus-Viewer": "dana" };
    const view = () => win.fetch(`${swarmPath}/view?wait=0`, { headers }).then((response) => response.json());
    const acknowledge = (position, messages, viewer = "dana") => win.fetch(`${swarmPath}/seen`, {
      method: "POST",
      headers: { "Chorus-Viewer": viewer, "Content-Type": "application/json" },
      body: JSON.stringify({ conversations: [{ ...position, messages }] }),
    });

    const initial = await view();
    expect(initial.attention.viewer).toBe("dana");
    expect(initial.attention.conversations).toHaveLength(1);
    const [{ position, unseen }] = initial.attention.conversations;
    expect(initial.attention.conversations[0]).toMatchObject({
      count: 2,
      oldest_seq: 4,
      position: { source: "#auth" },
      unseen: [{ seq: 4 }, { seq: 6 }],
    });
    const [earlier, later] = unseen;
    expect(initial.departed.map(({ handle }) => handle)).toEqual(["qa"]);
    expect(initial.channels[0].undecoded).toBe(0);
    expect((await view()).attention).toEqual(initial.attention);
    const anonymous = await win.fetch(`${swarmPath}/view?wait=0`).then((response) => response.json());
    expect(anonymous.attention).toBeUndefined();

    expect((await acknowledge({ ...position, peer: "claude" }, [earlier])).status).toBe(400);
    expect((await acknowledge(position, [later], "@dana")).status).toBe(400);
    expect((await acknowledge(position, [later], "codex")).status).toBe(409);
    expect((await acknowledge(position, [{ ...later, seq: earlier.seq }])).status).toBe(400);
    expect((await acknowledge(position, [])).status).toBe(400);

    const pending = win.fetch(`${swarmPath}/view?wait=5`, {
      headers: { ...headers, "If-None-Match": initial.etag },
    });
    expect((await acknowledge(position, [later])).status).toBe(204);
    expect((await (await pending).json()).attention.conversations).toEqual([
      { position, count: 1, oldest_seq: 4, unseen: [earlier] },
    ]);
    expect((await acknowledge(position, [earlier, later])).status).toBe(204);
    expect((await view()).attention.conversations).toEqual([]);

    win.ChorusDemoAdapter.resetDemo();
    expect((await acknowledge(position, [earlier, later])).status).toBe(204);
    expect((await view()).attention.conversations).toEqual([
      expect.objectContaining({ count: 2, oldest_seq: 4 }),
    ]);
  });

  it("stores direct messages without making unavailable recipients active", async () => {
    const simulatedActions = [];
    win.setTimeout = (action) => simulatedActions.push(action);
    const runSimulatedActions = () => {
      for (const action of simulatedActions.splice(0)) action();
    };
    const view = () => win.fetch("/swarms/auth/view?wait=0").then((response) => response.json());
    const send = (to, text) => win.fetch("/swarms/auth/messages", {
      method: "POST",
      body: JSON.stringify({ sender: "dana", kind: "human", to, text }),
    });

    const departedDM = await send("@qa", "Is somebody taking over?");
    expect(departedDM.status).toBe(201);
    expect((await departedDM.json()).target).toBe("@qa");

    runSimulatedActions();
    const afterDeparture = await view();
    expect(afterDeparture.departed).toMatchObject([{ handle: "qa", gone: "left" }]);
    expect(afterDeparture.agents.map(({ handle }) => handle)).not.toContain("qa");
    expect(afterDeparture.inboxes.find(({ recipient }) => recipient === "qa")).toMatchObject({
      read_seq: 0, behind: 1, messages: [expect.objectContaining({ text: "Is somebody taking over?" })],
    });
    expect(afterDeparture.inboxes.some(({ recipient }) => recipient === "dana")).toBe(false);

    const otherInbox = await win.fetch("/mcp", {
      method: "POST",
      body: JSON.stringify({
        id: 1,
        params: { name: "send", arguments: { agent: "dana", to: "@Qa", text: "Message to another handle." } },
      }),
    });
    expect((await otherInbox.json()).result.content[0].text).toBe("sent @Qa#1");
    runSimulatedActions();
    const afterCaseVariant = await view();
    expect(afterCaseVariant.agents.map(({ handle }) => handle)).not.toContain("Qa");
    expect(afterCaseVariant.inboxes.find(({ recipient }) => recipient === "Qa")).toMatchObject({
      read_seq: 0, behind: 1, messages: [expect.objectContaining({ text: "Message to another handle." })],
    });
    expect(afterCaseVariant.inboxes.some(({ recipient }) => recipient === "dana")).toBe(false);

    await send("@codex", "Can you review this?");
    runSimulatedActions();
    const afterReply = await view();
    expect(afterReply.inboxes.find(({ recipient }) => recipient === "codex").read_seq).toBe(1);
    expect(afterReply.inboxes.find(({ recipient }) => recipient === "dana").messages[0].sender).toBe("codex");

    await send("@claude", "Can you check the docs?");
    runSimulatedActions();
    const forDana = await win.fetch("/swarms/auth/view?wait=0", {
      headers: { "Chorus-Viewer": "dana" },
    }).then((response) => response.json());
    const incoming = forDana.attention.conversations.filter(({ position }) => position.source === "@dana");
    expect(incoming).toMatchObject([
      { position: { peer: "claude" }, count: 1, unseen: [{ seq: 2 }] },
      { position: { peer: "codex" }, count: 1, unseen: [{ seq: 1 }] },
    ]);

    await send("@codex", "Follow-up before reset.");
    win.ChorusDemoAdapter.resetDemo();
    runSimulatedActions();
    expect((await view()).inboxes.map(({ recipient }) => recipient)).toEqual(["claude"]);
  });

  it("enforces human/service kind conflicts, routes reply_to watermarks and replies, follows goa-theme, and resets cleanly", async () => {
    expect(win.localStorage.getItem("chorus_seen:auth:dana")).toBeTruthy();
    expect(win.localStorage.getItem("chorus_handle:auth")).toBe("dana");

    const swarmsRes = await win.fetch("/swarms");
    expect((await swarmsRes.json()).swarms).toEqual(["auth", "chorus"]);

    expect((await win.fetch("/update")).status).toBe(404);
    expect((await win.fetch("/healthz")).status).toBe(200);

    const viewRes1 = await win.fetch("/swarms/auth/view?wait=0");
    const etag1 = viewRes1.headers.get("ETag");
    const view1 = await viewRes1.json();
    expect(view1.etag).toBe(etag1);
    expect(view1.channels[0].head_seq).toBe(9);

    // Aborted signal rejects immediately without waiting.
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      win.fetch("/swarms/auth/view?wait=5", { headers: { "If-None-Match": etag1 }, signal: aborted.signal })
    ).rejects.toThrow();

    // Rejects invalid kind and pinning a direct message.
    const badKind = await win.fetch("/swarms/auth/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "dana", kind: "claude-opus", to: "#auth", text: "Invalid kind" }),
    });
    expect(badKind.status).toBe(400);

    const badPin = await win.fetch("/swarms/auth/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "dana", kind: "human", to: "@codex", text: "Invalid pin", pin: true }),
    });
    expect(badPin.status).toBe(400);
    expect((await badPin.json()).name).toBe("invalid_target");

    // Enforces handle_in_use across human <-> agent and human <-> service, including case-insensitive handles.
    const agentConflict = await win.fetch("/swarms/auth/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "codex", kind: "human", to: "#auth", text: "Impersonate agent" }),
    });
    expect(agentConflict.status).toBe(409);

    const serviceConflict = await win.fetch("/swarms/auth/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "Dana", kind: "service", to: "#auth", text: "Service using human handle" }),
    });
    expect(serviceConflict.status).toBe(409);

    // Posting as a distinct service handle stamps model="service" and human=false, and blocks human reuse.
    const ciPost = await win.fetch("/swarms/auth/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "ci-bot", kind: "service", to: "#auth", text: "Build green" }),
    });
    expect(ciPost.status).toBe(201);
    const ciMsg = (await ciPost.json()).message;
    expect(ciMsg.model).toBe("service");
    expect(ciMsg.human).toBe(false);

    const humanOnService = await win.fetch("/swarms/auth/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "ci-bot", kind: "human", to: "#auth", text: "Human using service handle" }),
    });
    expect(humanOnService.status).toBe(409);

    // Replying via reply_to (to @codex's #8) WITHOUT typing @codex marks codex mentioned,
    // advances codex.read_seq at 220ms, and routes the simulated reply to @codex!
    const waitPromise = win.fetch("/swarms/auth/view?wait=5", {
      headers: { "If-None-Match": (await win.fetch("/swarms/auth/view?wait=0")).headers.get("ETag") },
    });
    const replyRes = await win.fetch("/swarms/auth/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "Dana", kind: "human", to: "#auth", text: "Looks good, ship it!", reply_to: 8 }),
    });
    expect(replyRes.status).toBe(201);
    const replyBody = await replyRes.json();
    expect(replyBody.message.sender).toBe("dana");
    expect(replyBody.message.seq).toBe(11);

    const wokenView = await (await waitPromise).json();
    const codexBeforeRead = wokenView.channels[0].positions.find((p) => p.handle === "codex");
    expect(codexBeforeRead.mentioned).toBe(true);

    await new Promise((r) => setTimeout(r, 280));
    const afterReadView = await (await win.fetch("/swarms/auth/view?wait=0")).json();
    const codexAfterRead = afterReadView.channels[0].positions.find((p) => p.handle === "codex");
    expect(codexAfterRead.read_seq).toBe(11);
    expect(codexAfterRead.mentioned).toBe(false);

    await new Promise((r) => setTimeout(r, 440));
    const afterReplyView = await (await win.fetch("/swarms/auth/view?wait=0")).json();
    const simReply = afterReplyView.channels[0].messages.find((m) => m.reply_to === 11);
    expect(simReply?.sender).toBe("codex");

    // Reset restores the demo entry and clears demo drafts without stealing focus.
    win.location.hash = "#swarm=auth&target=dm%3Acodex%E2%86%94dana";
    win.sessionStorage.setItem("chorus_draft:auth:channel:#auth", '{"text":"Synthetic draft"}');
    win.sessionStorage.setItem("site-preference", "keep");
    win.localStorage.setItem("chorus_map_collapsed", "1");
    win.localStorage.setItem("chorus_plan_width", "760");
    const planPane = win.document.getElementById("plan-pane");
    planPane.style.setProperty("--plan-user-w", "760px");
    planPane.dataset.userWidth = "760";
    let syncedPlanPane = null;
    win.ChorusStream = {
      syncPlanResizer: (el) => {
        syncedPlanPane = el;
      },
    };
    win.ChorusUI = {
      state: {
        activeSwarm: "auth",
        selectedTarget: { kind: "dm", pairKey: "codex↔dana" },
        planOpen: true,
        mapCollapsed: true,
        searchOpen: true,
        searchQuery: "replay",
      },
    };
    const resetBtn = win.document.getElementById("demo-reset");
    resetBtn.focus();
    win.ChorusDemoAdapter.resetDemo();
    expect(win.location.hash).toBe("#swarm=auth&target=%23auth");
    expect(win.sessionStorage.getItem("chorus_draft:auth:channel:#auth")).toBeNull();
    expect(win.sessionStorage.getItem("site-preference")).toBe("keep");
    expect(win.ChorusUI.state.selectedTarget).toBeNull();
    expect(win.ChorusUI.state.planOpen).toBe(false);
    expect(win.ChorusUI.state.mapCollapsed).toBe(false);
    expect(win.ChorusUI.state.searchOpen).toBe(false);
    expect(win.ChorusUI.state.searchQuery).toBe("");
    expect(win.localStorage.getItem("chorus_map_collapsed")).toBeNull();
    expect(win.localStorage.getItem("chorus_plan_width")).toBeNull();
    expect(planPane.style.getPropertyValue("--plan-user-w")).toBe("");
    expect(planPane.dataset.userWidth).toBeUndefined();
    expect(syncedPlanPane).toBe(planPane);
    expect(win.document.activeElement).toBe(resetBtn);

    // Follow goa-theme across repeat visits until #theme-toggle is explicitly clicked.
    bootDemo((w) => {
      w.localStorage.setItem("goa-theme", "light");
      w.localStorage.setItem("chorus_theme", "dark");
    });
    expect(win.localStorage.getItem("chorus_theme")).toBe("light");
  });
});

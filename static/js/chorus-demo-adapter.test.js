import { describe, it, expect, beforeEach } from "vitest";
import { JSDOM } from "jsdom";
import fs from "node:fs";
import path from "node:path";

describe("Chorus v1.3.0 interactive browser demo adapter", () => {
  let win;

  beforeEach(() => {
    const dom = new JSDOM(
      '<!DOCTYPE html><html><body><button id="demo-reset"></button></body></html>',
      {
        url: "https://goa.design/chorus/demo/",
        runScripts: "dangerously",
      }
    );
    win = dom.window;
    win.Response = globalThis.Response;
    win.DOMException = globalThis.DOMException;
    const script = win.document.createElement("script");
    script.textContent = fs.readFileSync(path.resolve("./static/chorus/demo/demo-adapter.js"), "utf8");
    win.document.head.appendChild(script);
  });

  it("seeds chorus_seen, serves SwarmView ETag long-polls, handles HTTP message posts, and cancels replies on reset", async () => {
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

    // Rejects pinning a direct message with 400 invalid_target.
    const badPin = await win.fetch("/swarms/auth/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "dana", kind: "human", to: "@codex", text: "Invalid pin", pin: true }),
    });
    expect(badPin.status).toBe(400);
    expect((await badPin.json()).name).toBe("invalid_target");

    // Rejects claiming an active agent handle as human with 409 handle_in_use.
    const conflictRes = await win.fetch("/swarms/auth/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "codex", kind: "human", to: "#auth", text: "Impersonate agent" }),
    });
    expect(conflictRes.status).toBe(409);

    // Long-poll wakes immediately when POST /swarms/auth/messages appends a human post.
    const waitPromise = win.fetch("/swarms/auth/view?wait=5", {
      headers: { "If-None-Match": etag1 },
    });
    const postRes = await win.fetch("/swarms/auth/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "dana", kind: "human", to: "#auth", text: "@codex looks good!" }),
    });
    expect(postRes.status).toBe(201);
    const posted = await postRes.json();
    expect(posted.target).toBe("#auth");
    expect(posted.message.seq).toBe(10);
    expect(posted.message.human).toBe(true);

    const wokenRes = await waitPromise;
    expect(wokenRes.status).toBe(200);
    expect((await wokenRes.json()).channels[0].head_seq).toBe(10);

    // Responder advances read_seq before posting the simulated reply.
    await new Promise((r) => setTimeout(r, 280));
    const readView = await (await win.fetch("/swarms/auth/view?wait=0")).json();
    const codexPos = readView.channels[0].positions.find((p) => p.handle === "codex");
    expect(codexPos.read_seq).toBe(10);

    // Direct message send populates recipient inbox.
    const dmRes = await win.fetch("/swarms/auth/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sender: "dana", kind: "human", to: "@codex", text: "Quick DM test" }),
    });
    expect(dmRes.status).toBe(201);
    expect((await dmRes.json()).message.seq).toBe(1);

    // Resetting within 650ms invalidates pending simulated replies so state returns to 9.
    win.ChorusDemoAdapter.resetDemo();
    await new Promise((r) => setTimeout(r, 720));
    const resetView = await (await win.fetch("/swarms/auth/view?wait=0")).json();
    expect(resetView.channels[0].head_seq).toBe(9);
  });
});

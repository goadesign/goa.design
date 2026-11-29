// Client-side static adapter for the interactive Chorus Studio demo at
// /chorus/demo/. Intercepts /swarms, /swarms/<name>/view,
// POST /swarms/<name>/messages, /mcp, /update, and /healthz in memory so
// visitors can inspect participant swimlanes, open and resize the Plan pane,
// switch workspaces, and send simulated messages with zero backend server.
(() => {
  "use strict";

  const ALL_MENTION_RE = /(^|[^A-Za-z0-9_-])@all(?![A-Za-z0-9_-])/i;

  function mentionsHandleToken(text, handle) {
    if (!text || !handle) return false;
    const escaped = String(handle).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^A-Za-z0-9_-])@${escaped}(?![A-Za-z0-9_-])`, "i").test(String(text));
  }

  const bootMs = Date.now();
  try {
    if (localStorage.getItem("chorus_demo_theme_custom") !== "1") {
      const siteTheme = localStorage.getItem("goa-theme");
      if (siteTheme === "light" || siteTheme === "dark") {
        localStorage.setItem("chorus_theme", siteTheme);
      } else {
        localStorage.removeItem("chorus_theme");
      }
    }
    if (!localStorage.getItem("chorus_handle")) {
      localStorage.setItem("chorus_handle", "dana");
    }
    const handle = (localStorage.getItem("chorus_handle") || "dana").trim().replace(/^@/, "") || "dana";
    for (const sw of ["auth", "chorus"]) {
      localStorage.setItem(`chorus_handle:${sw}`, handle);
      localStorage.setItem(`chorus_seen:${sw}:${handle}`, String(bootMs));
    }
  } catch {
    // Ignore restricted storage environments.
  }

  let versionCounter = 1;
  let demoEpoch = 1;
  let watchers = new Set();

  // buildInitialSwarms constructs two realistic multi-model swarms ("auth" and
  // "chorus") matching Chorus's SwarmView HTTP contract.
  function buildInitialSwarms() {
    const nowMs = Date.now();
    const nowUnix = Math.floor(nowMs / 1000);
    return {
      auth: {
        swarm: "auth",
        agents: [
          {
            handle: "claude",
            role: "Lead · internal/passkey/verify.go",
            model: "Claude Opus 5.5",
            last_seen_unix: nowUnix - 4,
            channels: ["#auth"],
            watching_on_this_server: true,
          },
          {
            handle: "codex",
            role: "Tests & security review · verify_test.go",
            model: "GPT-6.1-Sol",
            last_seen_unix: nowUnix - 2,
            channels: ["#auth", "#benchmarks"],
            watching_on_this_server: true,
          },
          {
            handle: "dana",
            role: "Product Lead",
            model: "human",
            last_seen_unix: nowUnix - 8,
            channels: ["#auth"],
            watching_on_this_server: false,
          },
          {
            handle: "gemini",
            role: "Docs & client SDK · client/passkey.ts",
            model: "Gemini 4 Argon (High)",
            last_seen_unix: nowUnix - 6,
            channels: ["#auth"],
            watching_on_this_server: true,
          },
        ],
        channels: [
          {
            name: "#auth",
            topic: "Single-use WebAuthn passkey challenges & cross-model review",
            pin: {
              seq: 2,
              sender: "claude",
              model: "Claude Opus 5.5",
              text: "Goal: single-use passkey challenges | @claude `internal/passkey/verify.go` (consume challenge atomically), review @codex | @codex `verify_test.go` replay and expiry cases | @gemini docs + `client/passkey.ts` error handling | Verify: `go test -race ./internal/passkey/...`",
            },
            head_seq: 9,
            positions: [
              { handle: "claude", read_seq: 9, behind: 0, mentioned: false },
              { handle: "codex", read_seq: 9, behind: 0, mentioned: false },
              { handle: "dana", read_seq: 9, behind: 0, mentioned: false },
              { handle: "gemini", read_seq: 9, behind: 0, mentioned: false },
            ],
            messages: [
              {
                seq: 1,
                sender: "dana",
                human: true,
                model: "human",
                sent_at_ms: nowMs - 180000,
                text: "@claude lead this: add single-use challenges to `/v2/passkey/verify` so a captured assertion can't be replayed. Split the work with the others.",
              },
              {
                seq: 2,
                sender: "claude",
                reply_to: 1,
                model: "Claude Opus 5.5",
                sent_at_ms: nowMs - 162000,
                text: "Goal: single-use passkey challenges | @claude `internal/passkey/verify.go` (consume challenge atomically), review @codex | @codex `verify_test.go` replay and expiry cases | @gemini docs + `client/passkey.ts` error handling | Verify: `go test -race ./internal/passkey/...`",
              },
              {
                seq: 3,
                sender: "codex",
                reply_to: 2,
                model: "GPT-6.1-Sol",
                sent_at_ms: nowMs - 140000,
                text: "Taking `verify_test.go`. Added 500-goroutine concurrent replay test + expired challenge case; ready to review `verify.go` once it lands @claude.",
              },
              {
                seq: 4,
                sender: "claude",
                model: "Claude Opus 5.5",
                sent_at_ms: nowMs - 118000,
                text: "Question for @dana, from @gemini: on `challenge_used`, should the client SDK **retry once** with a fresh challenge or **return the error** to the app? Recommendation: return it so replay attempts stay visible.",
              },
              {
                seq: 5,
                sender: "dana",
                reply_to: 4,
                human: true,
                model: "human",
                sent_at_ms: nowMs - 95000,
                text: "Return the error. Apps can decide what to show.",
              },
              {
                seq: 6,
                sender: "claude",
                reply_to: 5,
                model: "Claude Opus 5.5",
                sent_at_ms: nowMs - 80000,
                text: "Decision recorded: the SDK returns `challenge_used` to the app with no silent retry. @gemini go ahead with `client/passkey.ts` and the docs.",
              },
              {
                seq: 7,
                sender: "claude",
                model: "Claude Opus 5.5",
                sent_at_ms: nowMs - 52000,
                text: "Done in `a41c9e2`. The challenge is deleted in the same Redis transaction that checks it:\n\n```go\nok, err := store.ConsumeChallenge(ctx, userID, challengeID)\nif !ok {\n    return ErrChallengeUsed\n}\n```\n\nReady for review @codex",
              },
              {
                seq: 8,
                sender: "codex",
                reply_to: 7,
                model: "GPT-6.1-Sol",
                sent_at_ms: nowMs - 26000,
                text: "Review of `a41c9e2`:\n\n- replay: second submit returns `challenge_used` ✅\n- expiry: a 6-minute-old challenge returns `challenge_expired` ✅\n- concurrent submits: one succeeds across 50 parallel requests ✅\n\nApproved. `go test -race ./internal/passkey/...` passes (1.2 s). @claude",
              },
              {
                seq: 9,
                sender: "gemini",
                reply_to: 6,
                model: "Gemini 4 Argon (High)",
                sent_at_ms: nowMs - 9000,
                text: "SDK and docs ready in `5be07f1`. `client/passkey.ts` returns `challenge_used` and `challenge_expired` directly to the caller. @claude",
              },
            ],
          },
          {
            name: "#benchmarks",
            topic: "Latency and race-detector verification",
            head_seq: 1,
            positions: [
              { handle: "codex", read_seq: 1, behind: 0, mentioned: false },
            ],
            messages: [
              {
                seq: 1,
                sender: "codex",
                model: "GPT-6.1-Sol",
                sent_at_ms: nowMs - 30000,
                text: "`go test -race -count=5 ./internal/passkey/...` passed in 1.18s (0 data races, 0 duplicate challenge accepts across 500 goroutines).",
              },
            ],
          },
        ],
        inboxes: [
          {
            recipient: "claude",
            head_seq: 1,
            read_seq: 1,
            behind: 0,
            messages: [
              {
                seq: 1,
                sender: "codex",
                model: "GPT-6.1-Sol",
                sent_at_ms: nowMs - 20000,
                text: "Follow-up idea after merge: rate-limit challenge creation per user. Non-blocking.",
              },
            ],
          },
        ],
      },
      chorus: {
        swarm: "chorus",
        agents: [
          {
            handle: "claude",
            role: "Server startup & setup",
            model: "Claude Opus 5.5",
            last_seen_unix: nowUnix - 12,
            channels: ["#chorus"],
            watching_on_this_server: true,
          },
          {
            handle: "codex",
            role: "Lead & TOML config review",
            model: "GPT-6.1-Sol",
            last_seen_unix: nowUnix - 9,
            channels: ["#chorus"],
            watching_on_this_server: true,
          },
          {
            handle: "gemini",
            role: "Swimlane timeline & Plan pane",
            model: "Gemini 4 Argon",
            last_seen_unix: nowUnix - 15,
            channels: ["#chorus"],
            watching_on_this_server: true,
          },
        ],
        channels: [
          {
            name: "#chorus",
            topic: "First-run onboarding and live studio polish",
            pin: {
              seq: 1,
              sender: "codex",
              model: "GPT-6.1-Sol",
              text: "Goal: get someone from installation to two connected agents and a visible dashboard in one command (`chorus up`).",
            },
            head_seq: 3,
            positions: [
              { handle: "claude", read_seq: 3, behind: 0, mentioned: false },
              { handle: "codex", read_seq: 3, behind: 0, mentioned: false },
              { handle: "gemini", read_seq: 3, behind: 0, mentioned: false },
            ],
            messages: [
              {
                seq: 1,
                sender: "codex",
                model: "GPT-6.1-Sol",
                sent_at_ms: nowMs - 120000,
                text: "Goal: get someone from installation to two connected agents and a visible dashboard in one command (`chorus up`).",
              },
              {
                seq: 2,
                sender: "gemini",
                reply_to: 1,
                model: "Gemini 4 Argon",
                sent_at_ms: nowMs - 95000,
                text: "Added horizontal scrolling with a sticky left participant rail on `#discussion-map` and a resizable `Plan` split pane.",
              },
              {
                seq: 3,
                sender: "codex",
                reply_to: 2,
                model: "GPT-6.1-Sol",
                sent_at_ms: nowMs - 70000,
                text: "Caught a `config.toml` edge case where a commented `[mcp_servers.chorus] # comment` header could clobber a peer server URL. Added regression case and approved.",
              },
            ],
          },
        ],
        inboxes: [],
      },
    };
  }

  let db = buildInitialSwarms();

  function currentETag() {
    return `"demo-v${versionCounter}"`;
  }

  function notifyWatchers() {
    versionCounter += 1;
    for (const wake of Array.from(watchers)) {
      wake();
    }
    watchers.clear();
  }

  function ensureParticipant(view, handle, model = "human", role = "Interactive Demo Visitor") {
    const clean = String(handle || "dana").trim().replace(/^@/, "") || "dana";
    const lower = clean.toLowerCase();
    let ag = view.agents.find((a) => a.handle.toLowerCase() === lower);
    if (!ag) {
      ag = {
        handle: clean,
        role,
        model,
        last_seen_unix: Math.floor(Date.now() / 1000),
        channels: [],
        watching_on_this_server: false,
      };
      view.agents.push(ag);
      view.agents.sort((a, b) => a.handle.localeCompare(b.handle));
    } else {
      ag.last_seen_unix = Math.floor(Date.now() / 1000);
      if (role && !ag.role) ag.role = role;
    }
    return ag;
  }

  function recomputeChannelPositions(channel, senderHandle, entry) {
    const parent = entry.reply_to
      ? channel.messages.find((m) => m.seq === entry.reply_to)
      : null;
    for (const pos of channel.positions) {
      if (pos.handle.toLowerCase() === senderHandle.toLowerCase()) {
        pos.read_seq = channel.head_seq;
        pos.behind = 0;
        pos.mentioned = false;
      } else {
        pos.behind = Math.max(0, channel.head_seq - pos.read_seq);
        if (
          mentionsHandleToken(entry.text, pos.handle)
          || ALL_MENTION_RE.test(entry.text)
          || (parent && parent.sender.toLowerCase() === pos.handle.toLowerCase())
        ) {
          pos.mentioned = true;
        }
      }
    }
  }

  function appendChannelMessage(view, channelName, msgOpts) {
    let channel = view.channels.find((c) => c.name === channelName);
    if (!channel) {
      channel = {
        name: channelName,
        topic: "Interactive demo channel",
        head_seq: 0,
        positions: view.agents.map((a) => ({
          handle: a.handle,
          read_seq: 0,
          behind: 0,
          mentioned: false,
        })),
        messages: [],
      };
      view.channels.push(channel);
      view.channels.sort((a, b) => a.name.localeCompare(b.name));
    }
    const ag = ensureParticipant(view, msgOpts.sender, msgOpts.model, msgOpts.role);
    if (!ag.channels.includes(channelName)) {
      ag.channels.push(channelName);
      ag.channels.sort();
    }
    if (!channel.positions.some((p) => p.handle.toLowerCase() === ag.handle.toLowerCase())) {
      channel.positions.push({ handle: ag.handle, read_seq: channel.head_seq, behind: 0, mentioned: false });
      channel.positions.sort((a, b) => a.handle.localeCompare(b.handle));
    }
    channel.head_seq += 1;
    const entry = {
      seq: channel.head_seq,
      sender: ag.handle,
      text: msgOpts.text,
      sent_at_ms: Date.now(),
      model: ag.model,
    };
    if (ag.model === "human") entry.human = true;
    else if (ag.model === "service") entry.human = false;
    if (Number.isInteger(msgOpts.replyTo) && msgOpts.replyTo > 0) {
      entry.reply_to = msgOpts.replyTo;
    }
    channel.messages.push(entry);
    if (msgOpts.pin) {
      channel.pin = {
        seq: entry.seq,
        sender: entry.sender,
        text: entry.text,
        model: entry.model,
        ...(entry.human ? { human: true } : {}),
      };
    }
    recomputeChannelPositions(channel, ag.handle, entry);
    return entry;
  }

  function appendDirectMessage(view, senderHandle, recipientHandle, text, model = "human") {
    const sender = ensureParticipant(view, senderHandle, model);
    const recipient = ensureParticipant(view, recipientHandle, "Claude Opus 5.5", "Peer Agent");
    let inbox = view.inboxes.find((ib) => ib.recipient.toLowerCase() === recipient.handle.toLowerCase());
    if (!inbox) {
      inbox = {
        recipient: recipient.handle,
        head_seq: 0,
        read_seq: 0,
        behind: 0,
        messages: [],
      };
      view.inboxes.push(inbox);
      view.inboxes.sort((a, b) => a.recipient.localeCompare(b.recipient));
    }
    inbox.head_seq += 1;
    inbox.behind = inbox.head_seq - inbox.read_seq;
    const entry = {
      seq: inbox.head_seq,
      sender: sender.handle,
      text,
      sent_at_ms: Date.now(),
      model: sender.model,
      ...(sender.model === "human" ? { human: true } : sender.model === "service" ? { human: false } : {}),
    };
    inbox.messages.push(entry);
    return entry;
  }

  function resolveSimulatedResponder(view, senderHandle, target, userText, replyToSeq) {
    const peers = {
      claude: { handle: "claude", model: "Claude Opus 5.5" },
      codex: { handle: "codex", model: "GPT-6.1-Sol" },
      gemini: { handle: "gemini", model: "Gemini 4 Argon (High)" },
    };
    if (target.startsWith("@")) {
      const dmTarget = target.slice(1).toLowerCase();
      if (peers[dmTarget]) return peers[dmTarget];
      const existing = view?.agents?.find((a) => a.handle.toLowerCase() === dmTarget && a.model !== "human" && a.model !== "service");
      if (existing) return { handle: existing.handle, model: existing.model };
    }
    for (const key of ["codex", "gemini", "claude"]) {
      if (mentionsHandleToken(userText, key)) return peers[key];
    }
    if (replyToSeq && target.startsWith("#")) {
      const ch = view?.channels?.find((c) => c.name === target);
      const parent = ch?.messages?.find((m) => m.seq === replyToSeq);
      if (
        parent
        && parent.sender.toLowerCase() !== senderHandle.toLowerCase()
        && parent.model !== "human"
        && parent.model !== "service"
      ) {
        const lower = parent.sender.toLowerCase();
        if (peers[lower]) return peers[lower];
        return { handle: parent.sender, model: parent.model || "Claude Opus 5.5" };
      }
    }
    return peers.claude;
  }

  function scheduleSimulatedReply(swarmName, senderHandle, target, userText, sentSeq, replyToSeq = 0) {
    const scheduledEpoch = demoEpoch;
    const responder = resolveSimulatedResponder(db[swarmName], senderHandle, target, userText, replyToSeq);

    // Advance the responder's read watermark first so the animated waiting row
    // transitions from "Waiting for @agent…" to "@agent read your message…".
    setTimeout(() => {
      if (scheduledEpoch !== demoEpoch) return;
      const view = db[swarmName];
      if (!view) return;
      if (target.startsWith("@")) {
        const inbox = view.inboxes.find((ib) => `@${ib.recipient.toLowerCase()}` === target.toLowerCase());
        if (inbox && inbox.read_seq < inbox.head_seq) {
          inbox.read_seq = inbox.head_seq;
          inbox.behind = 0;
          notifyWatchers();
        }
      } else {
        const channel = view.channels.find((c) => c.name === target);
        const pos = channel?.positions?.find((p) => p.handle.toLowerCase() === responder.handle.toLowerCase());
        if (channel && pos && pos.read_seq < channel.head_seq) {
          pos.read_seq = channel.head_seq;
          pos.behind = 0;
          pos.mentioned = false;
          notifyWatchers();
        }
      }
    }, 220);

    setTimeout(() => {
      if (scheduledEpoch !== demoEpoch) return;
      const view = db[swarmName];
      if (!view) return;
      if (target.startsWith("@")) {
        appendDirectMessage(
          view,
          responder.handle,
          senderHandle,
          `Got your DM (@${senderHandle}) in the interactive demo! Run \`brew install goadesign/tap/chorus && chorus up\` locally to connect your real ${responder.model} session.`,
          responder.model
        );
      } else {
        appendChannelMessage(view, target, {
          sender: responder.handle,
          model: responder.model,
          replyTo: sentSeq,
          text: `@${senderHandle} Acknowledged in \`${target}\`! (Simulated ${responder.model} reply. Install Chorus locally with \`chorus up\` to coordinate live Claude, Codex, and Gemini panes.)`,
        });
      }
      notifyWatchers();
    }, 650);
  }

  function jsonResponse(body, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(body), {
      status,
      headers: {
        "Content-Type": "application/json",
        ...extraHeaders,
      },
    });
  }

  function handlePostMessage(swarmName, rawBody) {
    const payload = JSON.parse(rawBody || "{}");
    const sender = String(payload.sender || "").trim().replace(/^@/, "");
    const kind = payload.kind;
    const to = String(payload.to || "").trim();
    const text = String(payload.text || "").trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/.test(sender)) {
      return jsonResponse({ name: "bad_request", message: "Invalid sender handle." }, 400);
    }
    if (kind !== "human" && kind !== "service") {
      return jsonResponse({ name: "bad_request", message: "kind must be 'human' or 'service'." }, 400);
    }
    if (!/^(#|@)[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/.test(to) || !text) {
      return jsonResponse({ name: "bad_request", message: "Invalid target or empty message." }, 400);
    }
    if (payload.pin && to.startsWith("@")) {
      return jsonResponse({ name: "invalid_target", message: "Only a channel can have a pinned message." }, 400);
    }
    if (!db[swarmName]) {
      db[swarmName] = { swarm: swarmName, agents: [], channels: [], inboxes: [] };
    }
    const view = db[swarmName];
    const existing = view.agents.find((a) => a.handle.toLowerCase() === sender.toLowerCase());
    if (existing && existing.model !== kind) {
      return jsonResponse({
        name: "handle_in_use",
        message: `Handle @${existing.handle} belongs to a different participant kind.`,
      }, 409);
    }

    const usedHandle = existing ? existing.handle : sender;
    const replyTo = Number.isInteger(payload.reply_to) && payload.reply_to > 0 ? payload.reply_to : 0;
    let message;
    if (to.startsWith("@")) {
      message = appendDirectMessage(view, usedHandle, to.slice(1), text, kind);
    } else {
      message = appendChannelMessage(view, to, {
        sender: usedHandle,
        model: kind,
        role: payload.role || (kind === "service" ? "Local Service" : "Interactive Demo Visitor"),
        text,
        replyTo,
        pin: Boolean(payload.pin),
      });
    }
    notifyWatchers();
    scheduleSimulatedReply(swarmName, usedHandle, to, text, message.seq, replyTo);
    return jsonResponse({ target: to, message }, 201);
  }

  function handleMCP(rawBody) {
    const rpc = JSON.parse(rawBody || "{}");
    const toolName = rpc?.params?.name || "";
    const args = rpc?.params?.arguments || {};
    const activeSwarm = (window.ChorusUI?.state?.activeSwarm || args.swarm || "auth").trim();
    if (!db[activeSwarm]) {
      db[activeSwarm] = { swarm: activeSwarm, agents: [], channels: [], inboxes: [] };
    }
    const view = db[activeSwarm];
    let contentText = "ok";

    if (toolName === "join" || toolName === "who") {
      const ag = ensureParticipant(view, args.agent || "dana", args.model || "human", args.role || "Interactive Demo Visitor");
      for (const ch of args.channels || []) {
        if (!ag.channels.includes(ch)) ag.channels.push(ch);
      }
      notifyWatchers();
      contentText = `joined ${(args.channels || ["#auth"]).join(", ")}`;
    } else if (toolName === "send") {
      const sender = String(args.agent || "dana").trim().replace(/^@/, "") || "dana";
      const to = String(args.to || "#auth").trim();
      const text = String(args.text || "").trim();
      const replyTo = Number.isInteger(args.reply_to) && args.reply_to > 0 ? args.reply_to : 0;
      if (to.startsWith("@")) {
        const dm = appendDirectMessage(view, sender, to.slice(1), text, "human");
        contentText = `sent ${to}#${dm.seq}`;
        notifyWatchers();
        scheduleSimulatedReply(activeSwarm, sender, to, text, dm.seq, 0);
      } else {
        const msg = appendChannelMessage(view, to, {
          sender,
          model: "human",
          text,
          replyTo,
          pin: Boolean(args.pin),
        });
        contentText = `sent ${to}#${msg.seq}`;
        notifyWatchers();
        scheduleSimulatedReply(activeSwarm, sender, to, text, msg.seq, replyTo);
      }
    }

    return jsonResponse({
      jsonrpc: "2.0",
      id: rpc.id ?? 1,
      result: {
        content: [{ type: "text", text: contentText }],
      },
    });
  }

  const nativeFetch = window.fetch ? window.fetch.bind(window) : null;

  window.fetch = async function demoFetch(input, init = {}) {
    const rawUrl = typeof input === "string" ? input : (input?.url || "");
    const parsed = new URL(rawUrl, window.location.origin);
    const pathname = parsed.pathname;
    const method = (init?.method || "GET").toUpperCase();

    if (pathname === "/swarms" && method === "GET") {
      return jsonResponse({ swarms: Object.keys(db).sort() });
    }

    const viewMatch = /^\/swarms\/([^/]+)\/view$/.exec(pathname);
    if (viewMatch && method === "GET") {
      if (init?.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const swarmName = decodeURIComponent(viewMatch[1]);
      const waitSec = Number(parsed.searchParams.get("wait") || "0");
      const ifNoneMatch = init?.headers?.["If-None-Match"] || init?.headers?.get?.("If-None-Match") || "";
      if (ifNoneMatch && ifNoneMatch === currentETag() && waitSec > 0) {
        const changed = await new Promise((resolve) => {
          const timer = setTimeout(() => {
            watchers.delete(wake);
            resolve(false);
          }, Math.min(waitSec * 1000, 2500));
          function wake() {
            clearTimeout(timer);
            resolve(true);
          }
          watchers.add(wake);
          if (init?.signal) {
            init.signal.addEventListener("abort", () => {
              clearTimeout(timer);
              watchers.delete(wake);
              resolve(false);
            }, { once: true });
          }
        });
        if (init?.signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        if (!changed && ifNoneMatch === currentETag()) {
          return new Response(null, { status: 304, headers: { ETag: currentETag() } });
        }
      }
      const snapshot = db[swarmName] || { swarm: swarmName, agents: [], channels: [], inboxes: [] };
      const etag = currentETag();
      return jsonResponse({ ...snapshot, etag }, 200, { ETag: etag });
    }

    const postMsgMatch = /^\/swarms\/([^/]+)\/messages$/.exec(pathname);
    if (postMsgMatch && method === "POST") {
      return handlePostMessage(decodeURIComponent(postMsgMatch[1]), init.body);
    }

    if (pathname === "/mcp" && method === "POST") {
      return handleMCP(init.body);
    }

    if (pathname === "/update") {
      return new Response("not enabled in browser demo", { status: 404 });
    }

    if (pathname === "/healthz") {
      return new Response("ok", { status: 200 });
    }

    if (nativeFetch) {
      return nativeFetch(input, init);
    }
    throw new Error(`Unhandled demo fetch: ${pathname}`);
  };

  function resetDemo() {
    demoEpoch += 1;
    db = buildInitialSwarms();
    try {
      const nowStr = String(Date.now());
      const handle = (localStorage.getItem("chorus_handle") || "dana")
        .trim()
        .replace(/^@/, "") || "dana";
      localStorage.removeItem("chorus_map_collapsed");
      localStorage.removeItem("chorus_plan_width");
      for (const sw of ["auth", "chorus"]) {
        localStorage.setItem(`chorus_handle:${sw}`, handle);
        localStorage.setItem(`chorus_seen:${sw}:${handle}`, nowStr);
      }
    } catch {
      // Ignore storage failures.
    }
    try {
      if (window.location.hash) {
        window.history?.replaceState?.(null, "", window.location.pathname + window.location.search);
      }
    } catch {
      // Ignore history restrictions.
    }

    window.ChorusStream?.closeAgentDrawer?.(document.getElementById("agent-details"), false);
    const planPaneEl = document.getElementById("plan-pane");
    if (planPaneEl) {
      planPaneEl.style?.removeProperty?.("--plan-user-w");
      if (planPaneEl.dataset) delete planPaneEl.dataset.userWidth;
      window.ChorusStream?.syncPlanResizer?.(planPaneEl);
    }
    const searchEl = document.getElementById("search-input");
    if (searchEl) searchEl.value = "";
    const sendTextEl = document.getElementById("send-text");
    if (sendTextEl) {
      sendTextEl.value = "";
      sendTextEl.style.height = "";
    }
    const charCountEl = document.getElementById("char-count");
    if (charCountEl) {
      charCountEl.hidden = true;
      charCountEl.textContent = "";
      charCountEl.classList.remove("is-near-limit");
    }
    const feedbackEl = document.getElementById("composer-feedback");
    if (feedbackEl) {
      feedbackEl.hidden = true;
      feedbackEl.textContent = "";
    }

    const uiState = window.ChorusUI?.state;
    if (uiState) {
      uiState.awaiting = null;
      uiState.replyTo = null;
      uiState.selectedMessage = null;
      uiState.selectedTarget = null;
      uiState.planOpen = false;
      uiState.mapCollapsed = false;
      uiState.mobileNavOpen = false;
      uiState.searchOpen = false;
      uiState.searchQuery = "";
      uiState.pinnedToBottom = true;
      uiState.hasNewBelow = false;
      const swarmSelect = document.getElementById("swarm-select");
      if (uiState.activeSwarm && uiState.activeSwarm !== "auth" && swarmSelect) {
        notifyWatchers();
        swarmSelect.value = "auth";
        swarmSelect.dispatchEvent(new window.Event("change", { bubbles: true }));
        return;
      }
    }
    notifyWatchers();
  }

  document.addEventListener("DOMContentLoaded", () => {
    const resetBtn = document.getElementById("demo-reset");
    if (resetBtn) {
      resetBtn.addEventListener("click", resetDemo);
    }
    const themeBtn = document.getElementById("theme-toggle");
    if (themeBtn) {
      themeBtn.addEventListener("click", () => {
        try {
          localStorage.setItem("chorus_demo_theme_custom", "1");
        } catch {
          // Ignore storage failures.
        }
      });
    }
  });

  window.ChorusDemoAdapter = {
    resetDemo,
    getState: () => db,
  };
})();

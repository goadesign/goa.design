// Chorus Workspace Controller (State, ETag Long-Polling, Left Rail,
// Attention Routing, Plan Split Pane, and Context-Locked Composer).
(() => {
  "use strict";

  const { computeAttention: rawComputeAttention, matchesMember, mentionedHandles, mentionsHandle } = window.ChorusStream;
  // SWARM_HASH_RE validates workspace identifiers in URL location hashes.
  const SWARM_HASH_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
  const conversationFilters = { all: "All", channels: "Channels", mine: "My DMs", team: "Team DMs" };
  // TARGET_HASH_RE validates conversation target identifiers in URL location hashes.
  const TARGET_HASH_RE = /^(?:#[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}|@[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}|dm:[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}↔[a-zA-Z0-9][a-zA-Z0-9_-]{0,31})$/;
  // CHAR_COUNTER_THRESHOLD is the Unicode rune count where #char-count becomes visible.
  const CHAR_COUNTER_THRESHOLD = 12000;
  // MAX_MESSAGE_CHARS matches MaxLength(16000) in design/design.go (UTF-8 runes).
  const MAX_MESSAGE_CHARS = 16000;
  // HANDLE_RE validates 1..32-character participant handles.
  const HANDLE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;
  // BOTTOM_PIN_THRESHOLD_PX is the scroll distance from the bottom within which
  // #message-stream stays auto-pinned to incoming messages.
  const BOTTOM_PIN_THRESHOLD_PX = 32;

  // smoothBottomScroll tracks an in-flight programmatic smooth scroll to the
  // bottom of #message-stream so intermediate scroll frames do not falsely unpin
  // state.pinnedToBottom or flash #btn-jump-latest, while any upward user scroll
  // cancels the animation lock immediately.
  const smoothBottomScroll = {
    active: false,
    token: 0,
    lastTop: 0,
    targetMax: 0,
    cleanup: null,
  };

  // lastStreamScrollTop records #message-stream's scrollTop after each scroll
  // event or programmatic bottom pin so updateJumpLatestButton unpins only when
  // the reader actually scrolls upward, never when layout grows or the viewport
  // shrinks beneath an unchanged scrollTop (Timeline expand, Plan slide, rewrap).
  let lastStreamScrollTop = 0;
  // composerEdits gives every edit in this tab a newer number, including when
  // someone deletes text and types the same text again during a send.
  let composerEdits = 0;
  // composerDraft binds the shared text box and reply to the conversation last
  // drawn. Navigation may already have changed state.selectedTarget when it saves them.
  const composerDraft = { key: "", edit: 0 };
  // A pending send belongs to its conversation, even after navigating away.
  const sending = new Set();
  // mapFollowFrame is the animation frame already asked for to bring the
  // timeline in step with the stream, so a burst of scroll events updates
  // the timeline once per frame; 0 when none is pending.
  let mapFollowFrame = 0;

  // state holds all mutable UI and long-poll state for the active browser tab.
  const state = {
    swarms: [],
    activeSwarm: "",
    view: null,
    pairedDMs: [],
    etag: "",
    connectionState: "connecting", // "live" | "connecting" | "error"
    retryCountdownSec: 0,
    userHandle: "",
    // selectedTarget:
    //   { kind: "channel", name: "#passkeys" }
    //   { kind: "dm", pairKey: "claude↔codex", a: "claude", b: "codex" }
    //   { kind: "workspace" }
    selectedTarget: null,
    // composeDestination holds the explicit recipient chosen in multi-conversation
    // views; cross-context navigation clears it so no stale recipient lingers.
    composeDestination: null,
    conversationFilter: "all",
    overviewGrouped: false,
    // The sender filter belongs to this workspace in the current browser tab.
    memberFilter: "",
    selectedMessage: null, // null | { target, seq }
    planOpen: false,
    terminalHandle: "",
    mapCollapsed: false,
    mobileNavOpen: false,
    departedTeamOpen: false,
    teamConversationsOpen: false,
    earlierDMsOpen: false,
    searchOpen: false,
    searchQuery: "",
    // replyTo is the message the box answers. A question from an agent to the
    // person carries question: true, its stream key, and its full text.
    replyTo: null, // null | { target, seq, sender, human, model, excerpt, question?, key?, text? }
    // handledQuestions holds the keys (see questionKey) of questions the
    // person put away with "Not now" or Escape. They stay unanswered in the
    // stream, conversation markers, and header chooser, and return only on
    // explicit recall rather than passive composer auto-docking.
    handledQuestions: new Set(),
    // acceptedAnswers holds minimal facts ({ target, sender, seq, sentAtMs, ... })
    // for human posts the server accepted while state.view has not yet caught up,
    // without storing extra copies of message text.
    acceptedAnswers: [],
    awaiting: null, // null | { swarm, handle, sentKey, sentAtMs }
    pinnedToBottom: true,
    hasNewBelow: false,
    lastTailKey: "",
    pollAbort: null,
  };

  // SVG_NS is the XML namespace for inline SVG icons.
  const SVG_NS = "http://www.w3.org/2000/svg";
  // ICON_PATHS maps icon names to 24x24 stroke path definitions.
  const ICON_PATHS = {
    close: ["M18 6 6 18", "m6 6 12 12"],
    reply: ["M9 17 4 12l5-5", "M20 18v-2a4 4 0 0 0-4-4H4"],
    sun: ["M12 3v2", "M12 19v2", "M3 12h2", "M19 12h2", "m5.6 5.6 1.4 1.4", "m17 17 1.4 1.4", "m5.6 18.4 1.4-1.4", "m17 7 1.4-1.4", "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0"],
    moon: ["M20.9 13.3A9 9 0 0 1 10.7 3.1 9 9 0 1 0 20.9 13.3Z"],
    pin: ["M12 17v5", "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 1-1V4a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v1a1 1 0 0 0 1 1 1 1 0 0 1 1 1z"],
    check: ["M20 6 9 17l-5-5"],
    copy: ["M8 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-2", "M16 4h2a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"],
    hash: ["M4 9h16", "M4 15h16", "M10 3 8 21", "M16 3l-2 18"],
    chevronRight: ["m9 18 6-6-6-6"],
    direct: ["M20 11a8 8 0 0 1-8 8H9l-5 3 1-6a8 8 0 1 1 15-5Z", "M9 11h6"],
    team: ["M15 9a5 5 0 0 1-5 5H7l-4 2 1-4a6 6 0 1 1 11-3Z", "M17 9a6 6 0 0 1 3 9l1 4-4-2h-3a5 5 0 0 1-5-4"],
    question: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z", "M9.2 9a2.9 2.9 0 0 1 5.6 1c0 1.9-2.8 2.4-2.8 4", "M12 17.2h.01"],
  };

  // brandIconCache caches embedded brand icons as data: URIs so Cache-Control:
  // no-store on /ui/* never causes blank icon flashes when rebuilding sheets or popovers.
  const brandIconCache = new Map();

  // brandIconUrl returns the cached data: URI for url when preloaded, or url itself.
  function brandIconUrl(url) {
    return brandIconCache.get(url) || url;
  }

  // preloadBrandIcons fetches same-origin provider icons once into brandIconCache.
  async function preloadBrandIcons() {
    if (typeof btoa !== "function") return;
    const assets = [
      ["/ui/brands/claude.svg", "image/svg+xml"],
      ["/ui/brands/openai.svg", "image/svg+xml"],
      ["/ui/brands/gemini.png", "image/png"],
      ["/ui/brands/muse.svg", "image/svg+xml"],
    ];
    let loadedAny = false;
    await Promise.all(assets.map(async ([url, mime]) => {
      try {
        const res = await fetch(url);
        if (!res.ok || typeof res.arrayBuffer !== "function") return;
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.length === 0) return;
        let binary = "";
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        brandIconCache.set(url, `data:${mime};base64,${btoa(binary)}`);
        loadedAny = true;
      } catch {
        // Keep standard same-origin URL when running in synthetic unit-test harnesses.
      }
    }));
    if (loadedAny && state.view) renderAll();
  }

  // svgIcon builds an aria-hidden 24x24 SVG element for the named icon.
  function svgIcon(name, className = "icon") {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", className);
    svg.setAttribute("aria-hidden", "true");
    for (const d of ICON_PATHS[name] || ICON_PATHS.close) {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    }
    return svg;
  }

  // agentColorClass hashes a participant handle deterministically onto one of 8
  // theme-adapted accent classes (or agent-human for human participants).
  function agentColorClass(handle, model) {
    if (model === "human") return "agent-human";
    const h = String(handle || "").toLowerCase();
    let hash = 2166136261;
    for (let i = 0; i < h.length; i++) {
      hash ^= h.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return `agent-c${Math.abs(hash) % 8}`;
  }

  // isDarkThemeActive reports whether dark theme is active via override or OS preference.
  function isDarkThemeActive() {
    const attr = document.documentElement.dataset?.theme;
    if (attr === "dark") return true;
    if (attr === "light") return false;
    return Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  }

  // declaredModel looks up the participant's declared model from explicit argument,
  // live registration, or retained message/pin history.
  function declaredModel(handle, model) {
    if (model != null && model !== "") return String(model);
    const reg = (state.view?.agents || []).find((a) => a.handle === handle);
    if (reg?.model) return reg.model;
    let latestMs = -1;
    let latestModel = "";
    for (const ch of state.view?.channels || []) {
      for (const m of ch.messages || []) {
        if (m.sender === handle && m.model && m.sent_at_ms >= latestMs) {
          latestMs = m.sent_at_ms;
          latestModel = m.model;
        }
      }
      if (!latestModel && ch.pin?.sender === handle && ch.pin.model) {
        latestModel = ch.pin.model;
      }
    }
    for (const ib of state.view?.inboxes || []) {
      for (const m of ib.messages || []) {
        if (m.sender === handle && m.model && m.sent_at_ms >= latestMs) {
          latestMs = m.sent_at_ms;
          latestModel = m.model;
        }
      }
    }
    return latestModel;
  }

  // isKnownParticipant reports whether handle appears in live presence or retained messages.
  function isKnownParticipant(handle) {
    if (!handle || !state.view) return false;
    if ((state.view.agents || []).some((a) => a.handle === handle)) return true;
    if ((state.view.inboxes || []).some((ib) => ib.recipient === handle || (ib.messages || []).some((m) => m.sender === handle))) return true;
    return (state.view.channels || []).some((ch) => (ch.messages || []).some((m) => m.sender === handle));
  }

  // resolveIdentity maps a participant handle and model string onto its provider
  // brand icon from the declared model. Handles never establish a provider.
  function resolveIdentity(handle, model, isHuman = false) {
    const raw = String(handle || "");
    const known = isKnownParticipant(raw);
    if (isHuman) {
      return { handle: raw, label: `@${raw}`, model: "human", provider: "human", iconUrl: null, avatarUrl: null, known };
    }
    const mod = declaredModel(raw, model);
    const m = mod.trim().toLowerCase();
    if (m === "human") {
      return { handle: raw, label: `@${raw}`, model: mod, provider: "human", iconUrl: null, avatarUrl: null, known };
    }
    const cloudPrefix = /^(?:arn:aws(?:-cn|-us-gov)?:bedrock:[a-z0-9-]*:[0-9]*:(?:foundation-model|inference-profile|application-inference-profile|provisioned-model)\/|projects\/[a-z0-9._-]+\/locations\/[a-z0-9._-]+\/publishers\/(?:anthropic|google|openai)\/models\/|(?:anthropic|openai|google|models|vertex_ai)[/.:])?(?:(?:us|eu|ap|apac|global)\.)?(?:(?:anthropic|openai|google)\.)?/;
    const qualifier = /^(?:none|minimal|low|medium|high|xhigh|extra[- ]high|max|ultra|[0-9]+[km](?:\s+context)?|no\s+zdr)$/;
    const stripBracket = (s) => s.replace(/\[[^[\]]+\]$/, "").trim();
    let stripped = stripBracket(m);
    const candidates = [];
    while (true) {
      const paren = /^(.*?)\s*\(([^()]+)\)$/.exec(stripped);
      if (!paren) break;
      const inner = stripBracket(paren[2].trim());
      if (/^[a-z0-9]+[-._:@][a-z0-9._:@-]+$/.test(inner)) {
        candidates.push(inner);
      }
      if (!qualifier.test(inner)) break;
      stripped = stripBracket(paren[1].trim());
    }
    candidates.unshift(stripped);
    for (const candidate of candidates) {
      const leaf = candidate.replace(cloudPrefix, "").replace(/\s+/g, "-");
      if (/^claude(?:$|[-._:@][a-z0-9._:@-]+)$/.test(leaf)) {
        const icon = brandIconUrl("/ui/brands/claude.svg");
        return { handle: raw, label: `@${raw}`, model: mod, provider: "claude", iconUrl: icon, avatarUrl: icon, known };
      }
      if (/^(?:gpt(?:$|[-._:@][a-z0-9._:@-]+)|chatgpt-[a-z0-9._:@-]+|codex(?:$|[-._:@][a-z0-9._:@-]+)|sol(?:$|[-._:@][a-z0-9._:@-]+)|o[134](?:$|-(?:mini|pro|preview|[0-9][a-z0-9._:@-]*)))$/.test(leaf)) {
        const icon = brandIconUrl("/ui/brands/openai.svg");
        return { handle: raw, label: `@${raw}`, model: mod, provider: "openai", iconUrl: icon, avatarUrl: icon, known };
      }
      if (/^gemini(?:$|[-._:@][a-z0-9._:@-]+)$/.test(leaf)) {
        const icon = brandIconUrl("/ui/brands/gemini.png");
        return { handle: raw, label: `@${raw}`, model: mod, provider: "gemini", iconUrl: icon, avatarUrl: icon, known };
      }
      if (/^(?:muse|ember)(?:$|[-._:@][a-z0-9._:@-]+)$/.test(leaf)) {
        const icon = brandIconUrl("/ui/brands/muse.svg");
        return { handle: raw, label: `@${raw}`, model: mod, provider: "muse", iconUrl: icon, avatarUrl: icon, known };
      }
    }
    return { handle: raw, label: `@${raw}`, model: mod, provider: null, iconUrl: null, avatarUrl: null, known };
  }

  // handleBadge builds an inline @handle element with its provider mark when known.
  function handleBadge(handle, model = "", extraClass = "", isHuman = false) {
    const raw = String(handle || "");
    const identity = resolveIdentity(raw, model, isHuman);
    const span = document.createElement("span");
    span.className = `handle-with-logo ${extraClass}`.trim();
    span.title = identity.model && identity.model !== "human" ? `@${raw} · ${identity.model}` : `@${raw}`;
    if (identity.iconUrl) {
      const img = document.createElement("img");
      img.className = `inline-brand-logo provider-${identity.provider}`.trim();
      img.dataset.provider = identity.provider || "";
      img.src = identity.iconUrl;
      img.alt = "";
      img.setAttribute("aria-hidden", "true");
      img.addEventListener("error", () => img.remove());
      span.appendChild(img);
    }
    span.appendChild(document.createTextNode(`@${raw}`));
    return span;
  }

  // el builds dashboard elements from attributes, event listeners, and children.
  // Set textContent for labels so the browser inserts them as text directly.
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "className") {
        node.className = v;
      } else if (k === "textContent") {
        node.textContent = String(v);
      } else if (k === "dataset") {
        for (const [dk, dv] of Object.entries(v)) {
          node.dataset[dk] = dv;
        }
      } else if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v === true) {
        node.setAttribute(k, "");
      } else {
        node.setAttribute(k, String(v));
      }
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      if (typeof child === "string" || typeof child === "number") {
        node.appendChild(document.createTextNode(String(child)));
      } else if (typeof child === "object" && child instanceof Node) {
        node.appendChild(child);
      }
    }
    return node;
  }

  // isClaimedByNonHuman reports whether handle is registered to an MCP/service participant in view.
  function isClaimedByNonHuman(view, handle) {
    if (!view || !handle) return false;
    const lower = handle.toLowerCase();
    return (view.agents || []).some((a) => a.handle.toLowerCase() === lower && a.model !== "human");
  }

  // isValidHumanCandidate reports whether handle is syntactically valid, not the
  // reserved @all broadcast token, and not claimed by a non-human participant in view.
  function isValidHumanCandidate(view, handle) {
    return HANDLE_RE.test(handle)
      && handle.toLowerCase() !== "all"
      && !isClaimedByNonHuman(view, handle);
  }

  // handleAppearsInView reports whether handle participates in or is mentioned
  // in view. A participant, sender, or inbox must match handle exactly, because
  // Sam and sam are different people; a mention in text matches in any case,
  // as Chorus delivers it.
  function handleAppearsInView(view, handle) {
    if (!view || !handle) return false;
    if ((view.agents || []).some((a) => a.handle === handle)) return true;
    for (const ch of view.channels || []) {
      for (const m of ch.messages || []) {
        if (m.sender === handle || mentionsHandle(m, handle)) return true;
      }
    }
    for (const ib of view.inboxes || []) {
      if (ib.recipient === handle) return true;
      for (const m of ib.messages || []) {
        if (m.sender === handle || mentionsHandle(m, handle)) return true;
      }
    }
    return false;
  }

  // discoverViewHumanHandle finds the single or most-recent human participant
  // in view. Handles that differ only by case count as two people.
  function discoverViewHumanHandle(view) {
    if (!view) return { count: 0, handle: "" };
    const seen = new Map();
    for (const a of view.agents || []) {
      if (a.model === "human" && isValidHumanCandidate(view, a.handle)) {
        seen.set(a.handle, { handle: a.handle, ts: (a.last_seen_unix || 0) * 1000 });
      }
    }
    for (const ch of view.channels || []) {
      for (const m of ch.messages || []) {
        if (m.human === true && isValidHumanCandidate(view, m.sender)) {
          const prev = seen.get(m.sender);
          if (!prev || (m.sent_at_ms || 0) >= prev.ts) {
            seen.set(m.sender, { handle: m.sender, ts: m.sent_at_ms || 0 });
          }
        }
      }
    }
    for (const ib of view.inboxes || []) {
      for (const m of ib.messages || []) {
        if (m.human === true && isValidHumanCandidate(view, m.sender)) {
          const prev = seen.get(m.sender);
          if (!prev || (m.sent_at_ms || 0) >= prev.ts) {
            seen.set(m.sender, { handle: m.sender, ts: m.sent_at_ms || 0 });
          }
        }
      }
    }
    let best = null;
    for (const entry of seen.values()) {
      if (!best || entry.ts > best.ts) best = entry;
    }
    return { count: seen.size, handle: best ? best.handle : "" };
  }

  // shortHash6 computes a deterministic 6-character base-36 FNV-1a hash of text.
  function shortHash6(text) {
    const raw = String(text || "");
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36).padStart(6, "0").slice(0, 6);
  }

  // scopedHumanHandle derives a workspace-scoped fallback handle ("you-<swarm>")
  // within 32 characters, hashing >28-character workspace names so shared prefixes
  // never collide.
  function scopedHumanHandle(swarm) {
    const raw = String(swarm || "local");
    const cleaned = raw
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "local";
    if (cleaned.length <= 28) {
      return `you-${cleaned}`;
    }
    const prefix = cleaned.slice(0, 21).replace(/-+$/, "") || "local";
    return `you-${prefix}-${shortHash6(raw)}`;
  }

  // suffixedHumanHandle appends "-<index>" within the 32-character handle limit.
  function suffixedHumanHandle(base, index) {
    const suffix = `-${index}`;
    const head = String(base || "you").slice(0, Math.max(1, 32 - suffix.length)).replace(/-+$/, "") || "you";
    return `${head}${suffix}`;
  }

  // resolvePersonHandle derives the local person's handle automatically for
  // (view, swarm) without requiring a handle-picker bar in the UI.
  function resolvePersonHandle(view = state.view, swarm = state.activeSwarm) {
    const clean = (v) => String(v || "").trim().replace(/^@/, "");
    const savedSwarm = swarm ? clean(localStorage.getItem(`chorus_handle:${swarm}`)) : "";
    if (isValidHumanCandidate(view, savedSwarm)) {
      return savedSwarm;
    }
    const savedGlobal = clean(state.userHandle || localStorage.getItem("chorus_handle"));
    const discovered = discoverViewHumanHandle(view);
    if (isValidHumanCandidate(view, savedGlobal)) {
      if (!view || discovered.count !== 1 || handleAppearsInView(view, savedGlobal)) {
        return savedGlobal;
      }
    }
    if (discovered.handle) {
      return discovered.handle;
    }
    const scopedBase = scopedHumanHandle(swarm);
    const fallbacks = [
      "you",
      "person",
      scopedBase,
      ...Array.from({ length: 8 }, (_, i) => suffixedHumanHandle(scopedBase, i + 2)),
    ];
    for (const candidate of fallbacks) {
      if (isValidHumanCandidate(view, candidate)) return candidate;
    }
    return "";
  }

  // currentUserHandle returns the active human handle for composer sending and mentions.
  function currentUserHandle() {
    return resolvePersonHandle(state.view, state.activeSwarm);
  }

  // effectivePersonHandle returns currentUserHandle() when unclaimed by non-human agents.
  function effectivePersonHandle() {
    const h = resolvePersonHandle(state.view, state.activeSwarm);
    return isValidHumanCandidate(state.view, h) ? h : "";
  }

  // buildPairedDMs merges directional @recipient inboxes into bidirectional
  // conversation pairs sorted chronologically.
  function buildPairedDMs(inboxes) {
    const pairMap = new Map();
    const inboxByRecipient = new Map();
    for (const ib of inboxes || []) {
      inboxByRecipient.set(ib.recipient, ib);
    }

    for (const ib of inboxes || []) {
      const recipient = ib.recipient;
      for (const m of ib.messages || []) {
        const sender = m.sender;
        const [a, b] = sender <= recipient ? [sender, recipient] : [recipient, sender];
        const pairKey = `${a}↔${b}`;
        let pair = pairMap.get(pairKey);
        if (!pair) {
          pair = {
            pairKey,
            a,
            b,
            messages: [],
          };
          pairMap.set(pairKey, pair);
        }
        pair.messages.push({
          ...m,
          recipient,
          target: `@${recipient}`,
          coord: `@${recipient}#${m.seq}`,
        });
      }
    }

    const pairs = Array.from(pairMap.values());
    for (const pair of pairs) {
      pair.messages.sort((x, y) => {
        if (x.recipient === y.recipient && x.seq !== y.seq) return x.seq - y.seq;
        if (x.sent_at_ms !== y.sent_at_ms) return x.sent_at_ms - y.sent_at_ms;
        if (x.seq !== y.seq) return x.seq - y.seq;
        return x.recipient.localeCompare(y.recipient);
      });
      pair.inboxA = inboxByRecipient.get(pair.a) || null;
      pair.inboxB = inboxByRecipient.get(pair.b) || null;
    }
    // Every pair contains at least one message. Break timestamp ties by the
    // exact pair name so a refresh cannot reshuffle simultaneous posts.
    pairs.sort((x, y) => y.messages.at(-1).sent_at_ms - x.messages.at(-1).sent_at_ms
      || x.pairKey.localeCompare(y.pairKey));
    return pairs;
  }

  // matchesSearch reports whether message matches the active text/sender search query.
  function matchesSearch(target, message, query) {
    if (!query) return true;
    return `${target} @${message.sender} #${message.seq} ${message.text}`
      .toLowerCase()
      .includes(String(query).toLowerCase());
  }

  // readHashState parses validated swarm and target parameters from location.hash.
  function readHashState() {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const rawSwarm = params.get("swarm") || "";
    const rawTarget = params.get("target") || "";
    return {
      swarm: SWARM_HASH_RE.test(rawSwarm) ? rawSwarm : "",
      target: TARGET_HASH_RE.test(rawTarget) || rawTarget === "conversations" ? rawTarget : "",
      filter: Object.hasOwn(conversationFilters, params.get("filter")) ? params.get("filter") : "all",
    };
  }

  // hashForTarget formats a canonical location.hash for swarm and target.
  function hashForTarget(swarm, target, filter = "all") {
    const params = new URLSearchParams();
    if (swarm) params.set("swarm", swarm);
    if (target?.kind === "channel") params.set("target", target.name);
    else if (target?.kind === "dm") params.set("target", `dm:${target.pairKey}`);
    else if (target?.kind === "conversations") {
      params.set("target", "conversations");
      if (filter !== "all") params.set("filter", filter);
    }
    return params.toString() ? `#${params.toString()}` : "";
  }

  // writeHashState synchronizes location.hash with activeSwarm and selectedTarget.
  function writeHashState() {
    const nextHash = hashForTarget(state.activeSwarm, state.selectedTarget, state.conversationFilter);
    if (nextHash && window.location.hash !== nextHash) {
      history.replaceState(null, "", nextHash);
    }
  }

  // pairForHandles returns a canonical sorted DM target descriptor for h1 and h2.
  function pairForHandles(h1, h2) {
    const [a, b] = h1 <= h2 ? [h1, h2] : [h2, h1];
    return { kind: "dm", pairKey: `${a}↔${b}`, a, b };
  }

  // dmPeer returns the other participant's address when handle takes part in
  // the conversation, and "" when it does not. Only the exact spelling takes
  // part: as sam, the peer in Sam ↔ sam is Sam, and Sam ↔ codex is not sam's
  // conversation.
  function dmPeer({ a, b }, handle) {
    if (a === handle) return b;
    if (b === handle) return a;
    return "";
  }

  // isPeerOnlyDM reports whether target is a direct conversation between two
  // other participants, which the person can read but not write to.
  function isPeerOnlyDM(target) {
    return target?.kind === "dm" && !dmPeer(target, currentUserHandle());
  }

  // The overview and its timeline use the same audience for every thread.
  function conversationGroup(target, handle) {
    if (target.kind === "channel") return "channels";
    return dmPeer(target, handle) ? "mine" : "team";
  }

  // Direct links always win. When channels and DMs coexist, show both kinds
  // on arrival. A single audience keeps its question or plan in reach.
  function resolveTarget(hashTarget, channels, pairedDMs, attention) {
    if (!hashTarget && channels.length && pairedDMs.length) return { kind: "conversations" };
    if (hashTarget === "conversations" && (channels.length || pairedDMs.length)) {
      state.conversationFilter = readHashState().filter;
      return { kind: "conversations" };
    }
    if (hashTarget?.startsWith("dm:")) {
      const pairKey = hashTarget.slice(3);
      const found = pairedDMs.find((p) => p.pairKey === pairKey);
      if (found) return { kind: "dm", pairKey: found.pairKey, a: found.a, b: found.b };
      const parts = pairKey.split("↔");
      if (parts.length === 2 && parts[0] && parts[1]) {
        return pairForHandles(parts[0], parts[1]);
      }
    }
    if (hashTarget?.startsWith("@")) {
      const peer = hashTarget.slice(1);
      const me = currentUserHandle() || "you";
      return pairForHandles(me, peer);
    }
    if (hashTarget?.startsWith("#") && channels.some((c) => c.name === hashTarget)) {
      return { kind: "channel", name: hashTarget };
    }

    // 1. Channel with the newest unanswered message addressed to the user.
    if (attention && attention.byChannel.size > 0) {
      let bestName = "";
      let bestMs = -1;
      for (const [name, newestMs] of attention.byChannel) {
        if (newestMs > bestMs) {
          bestMs = newestMs;
          bestName = name;
        }
      }
      if (bestName) return { kind: "channel", name: bestName };
    }

    // 2. DM with an unanswered message to the user.
    if (attention && attention.byDMPair.size > 0) {
      let best = null;
      for (const info of attention.byDMPair.values()) {
        if (!best || info.newestMs > best.newestMs) best = info;
      }
      if (best) return { kind: "dm", pairKey: `${best.a}↔${best.b}`, a: best.a, b: best.b };
    }

    // 3. Channel with an active pinned plan (newest message tie-breaker).
    const pinnedChannels = channels.filter((c) => Boolean(c.pin));
    if (pinnedChannels.length > 0) {
      pinnedChannels.sort((a, b) => latestMsgMs(b.messages) - latestMsgMs(a.messages) || a.name.localeCompare(b.name));
      return { kind: "channel", name: pinnedChannels[0].name };
    }

    // 4. Most recently active channel, then DM, else workspace cold-start state.
    if (channels.length > 0) {
      const byRecent = [...channels].sort((a, b) => latestMsgMs(b.messages) - latestMsgMs(a.messages) || a.name.localeCompare(b.name));
      return { kind: "channel", name: byRecent[0].name };
    }
    if (pairedDMs.length > 0) {
      const p = pairedDMs[0];
      return { kind: "dm", pairKey: p.pairKey, a: p.a, b: p.b };
    }
    return { kind: "workspace" };
  }

  // latestMsgMs returns the sent_at_ms timestamp of the newest message in messages.
  function latestMsgMs(messages) {
    if (!messages || messages.length === 0) return 0;
    return messages.at(-1)?.sent_at_ms || 0;
  }

  // A workspace can start without a channel. The channel its first post will
  // create stays reachable while the person has it open or has text for it,
  // also when an agent creates a different channel or a direct message
  // arrives first. It is a navigation choice only, with no messages or
  // timeline, and it is marked as a draft only while it holds text.
  function navigationChannels() {
    const channels = state.view?.channels || [];
    if (!state.view) return channels;
    const name = workspaceChannel();
    if (channels.some((channel) => channel.name === name)) return channels;
    const key = `chorus_draft:${targetSigFor(state.activeSwarm, { kind: "channel", name })}`;
    const text = composerDraft.key === key
      ? document.getElementById("send-text").value : readComposerDraft(key)?.text;
    const open = state.selectedTarget?.kind === "channel" && state.selectedTarget.name === name;
    return text || open ? [{ name, draft: Boolean(text) }, ...channels] : channels;
  }

  // reconcileSelectedTarget preserves a valid user-chosen conversation across
  // live polls, or selects the highest-priority target on initial load.
  function reconcileSelectedTarget(view, pairedDMs, attention) {
    if (!view) return;
    const channels = navigationChannels();
    const hashTarget = readHashState().target;

    if (channels[0]?.draft && (state.selectedTarget?.kind === "workspace" || (!state.selectedTarget && !hashTarget))) {
      state.selectedTarget = { kind: "channel", name: channels[0].name };
      writeHashState();
    }
    if (state.selectedTarget) {
      if (state.selectedTarget.kind === "conversations" && (channels.length || pairedDMs.length)) return;
      if (state.selectedTarget.kind === "channel") {
        const activeCh = channels.find((c) => c.name === state.selectedTarget.name);
        if (activeCh) {
          if (!activeCh.pin) state.planOpen = false;
          return;
        }
      }
      if (state.selectedTarget.kind === "dm") {
        // Keep an explicitly selected DM conversation even before its first message is sent.
        return;
      }
    }
    state.selectedTarget = resolveTarget(hashTarget, channels, pairedDMs, attention);
    const selectedCh = state.selectedTarget.kind === "channel"
      ? channels.find((c) => c.name === state.selectedTarget.name)
      : null;
    if (!selectedCh?.pin) {
      state.planOpen = false;
    }
    writeHashState();
  }

  // readComposerDraft loads an unsent message from this tab, including on reload.
  function readComposerDraft(key) {
    try {
      return JSON.parse(sessionStorage.getItem(key));
    } catch {
      return null;
    }
  }

  // saveComposerDraft keeps unsent messages in the browser tab. Storage being
  // unavailable must not prevent editing or sending the visible draft.
  function saveComposerDraft(key, draft) {
    if (!key) return;
    try {
      if (draft?.text || draft?.reply) sessionStorage.setItem(key, JSON.stringify(draft));
      else sessionStorage.removeItem(key);
    } catch {
      // The box remains usable with storage blocked or full.
    }
  }

  // currentComposerDraft captures the text, reply and edit that a send can clear.
  function currentComposerDraft(textarea) {
    const error = document.getElementById("composer-feedback").textContent;
    return { text: textarea.value, reply: state.replyTo, edit: composerDraft.edit, error };
  }

  // sendtoMenu holds transient open/filter/highlight state for #sendto-popover,
  // tracking the highlighted option by its canonical address ("#channel" or
  // "@handle") and freezing renderedItems so keyboard Enter always matches the
  // options currently painted in #sendto-list.
  const sendtoMenu = { open: false, query: "", activeAddress: "", renderedItems: [] };

  // effectiveComposeTarget returns the active writable conversation descriptor
  // for drafts and sending: the dedicated channel/DM view, the cold-start
  // workspace channel, or the explicit Send to choice in multi-conversation feeds.
  function effectiveComposeTarget() {
    const sel = state.selectedTarget;
    if (sel?.kind === "conversations") {
      return state.overviewGrouped ? null : state.composeDestination;
    }
    if (sel?.kind === "workspace") {
      return { kind: "channel", name: workspaceChannel() };
    }
    return sel;
  }

  // reconcileComposeDestination clears any multi-conversation recipient whose
  // channel disappeared or whose DM pair does not include the current viewer.
  function reconcileComposeDestination() {
    const dest = state.composeDestination;
    if (!dest || !state.view) return;
    if (state.selectedTarget?.kind !== "conversations" || state.overviewGrouped) {
      state.composeDestination = null;
      return;
    }
    if (dest.kind === "channel") {
      const channels = navigationChannels();
      const valid = channels.some((c) => c.name === dest.name)
        || (channels.length === 0 && dest.name === workspaceChannel());
      if (!valid) state.composeDestination = null;
      return;
    }
    if (dest.kind === "dm") {
      const me = currentUserHandle();
      const peer = me ? dmPeer(dest, me) : "";
      if (!peer) state.composeDestination = null;
      return;
    }
    state.composeDestination = null;
  }

  // sendtoCandidates returns the channels and writable 1-on-1 DM recipients
  // offered by the Send to listbox in multi-conversation feed views.
  function sendtoCandidates() {
    if (!state.view) return [];
    const me = currentUserHandle() || "you";
    const channels = navigationChannels();
    const channelEntries = (channels.length > 0 ? channels : [{ name: workspaceChannel() }]).map((ch) => ({
      target: { kind: "channel", name: ch.name },
      address: ch.name,
      kindLabel: "Channel",
      note: ch.topic || "",
    }));
    const seenHandles = new Set();
    const dmHandles = [];
    for (const agent of state.view.agents || []) {
      if (agent.handle === me || agent.handle.toLowerCase() === "all" || seenHandles.has(agent.handle)) continue;
      seenHandles.add(agent.handle);
      dmHandles.push({ handle: agent.handle, present: true, role: agent.role || "" });
    }
    for (const pair of state.pairedDMs || []) {
      const peer = dmPeer(pair, me);
      if (!peer || peer === me || seenHandles.has(peer)) continue;
      seenHandles.add(peer);
      dmHandles.push({ handle: peer, present: false, role: "" });
    }
    dmHandles.sort((a, b) => Number(b.present) - Number(a.present) || a.handle.localeCompare(b.handle));
    const dmEntries = dmHandles.map((entry) => ({
      target: pairForHandles(me, entry.handle),
      address: `@${entry.handle}`,
      kindLabel: "Direct message",
      note: entry.role,
    }));
    return [...channelEntries, ...dmEntries];
  }

  // filteredSendtoCandidates narrows sendtoCandidates by sendtoMenu.query.
  function filteredSendtoCandidates() {
    const query = sendtoMenu.query.trim().toLowerCase();
    const all = sendtoCandidates();
    if (!query) return all;
    return all.filter((item) =>
      `${item.address} ${item.kindLabel} ${item.note}`.toLowerCase().includes(query)
    );
  }

  // syncReplyTargetRows updates .is-reply-target across mounted stream rows
  // immediately when a reply binding is attached, switched, or cleared.
  function syncReplyTargetRows() {
    const streamEl = document.getElementById("message-stream");
    if (!streamEl) return;
    const reply = state.replyTo;
    const wanted = reply ? `${reply.source || reply.target}:${reply.seq}` : "";
    for (const row of streamEl.children || []) {
      if (row.dataset?.messageKey) {
        row.classList?.toggle("is-reply-target", row.dataset.messageKey === wanted);
      }
    }
  }

  // closeSendToPopover hides #sendto-popover and optionally returns focus to #btn-sendto-trigger.
  function closeSendToPopover(restoreFocus = false) {
    if (!sendtoMenu.open) return;
    sendtoMenu.open = false;
    sendtoMenu.query = "";
    sendtoMenu.activeAddress = "";
    sendtoMenu.renderedItems = [];
    const filterInput = document.getElementById("sendto-filter");
    if (filterInput) {
      filterInput.value = "";
      filterInput.setAttribute("aria-expanded", "false");
      filterInput.removeAttribute("aria-activedescendant");
    }
    const popover = document.getElementById("sendto-popover");
    if (popover) popover.hidden = true;
    const trigger = document.getElementById("btn-sendto-trigger");
    if (trigger) {
      trigger.setAttribute("aria-expanded", "false");
      if (restoreFocus) trigger.focus({ preventScroll: true });
    }
  }

  // selectComposeDestination binds targetObj as the explicit recipient in All,
  // swaps strictly to targetObj's own saved draft without transferring text,
  // and focuses #send-text on keyboard/mouse activation.
  function selectComposeDestination(targetObj, { viaTouch = false } = {}) {
    closeSendToPopover(false);
    state.composeDestination = targetObj;
    syncComposerDraft();
    syncComposerUI();
    syncReplyTargetRows();
    window.ChorusMention?.refresh(true);
    const textarea = document.getElementById("send-text");
    if (!viaTouch && textarea && !textarea.disabled) {
      textarea.focus({ preventScroll: true });
    }
  }

  // revealActiveSendToOption adjusts #sendto-list.scrollTop directly so the
  // active keyboard option stays within the bounded listbox scroller without
  // ever scrolling #message-stream or ancestor containers.
  function revealActiveSendToOption(list, activeEl) {
    if (!list || !activeEl) return;
    const listRect = list.getBoundingClientRect();
    const optRect = activeEl.getBoundingClientRect();
    if (listRect.height <= 0 || optRect.height <= 0) return;
    if (optRect.top < listRect.top) {
      list.scrollTop = Math.max(0, list.scrollTop - (listRect.top - optRect.top));
    } else if (optRect.bottom > listRect.bottom) {
      list.scrollTop += optRect.bottom - listRect.bottom;
    }
  }

  // renderSendToControls updates #composer-sendto, #btn-sendto-trigger,
  // #btn-sendto-clear, and the open #sendto-list options.
  function renderSendToControls(inConversationsFeed, { revealActive = false } = {}) {
    const bar = document.getElementById("composer-sendto");
    const trigger = document.getElementById("btn-sendto-trigger");
    const clearBtn = document.getElementById("btn-sendto-clear");
    const popover = document.getElementById("sendto-popover");
    const list = document.getElementById("sendto-list");
    const filterInput = document.getElementById("sendto-filter");
    if (!bar || !trigger || !clearBtn || !popover || !list) return;

    if (!inConversationsFeed) {
      if (sendtoMenu.open) closeSendToPopover(false);
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const dest = state.composeDestination;
    const me = currentUserHandle();
    const isChannel = dest?.kind === "channel";
    const peer = dest?.kind === "dm" ? dmPeer(dest, me) : "";
    const hasDest = Boolean(isChannel || peer);

    trigger.classList.toggle("is-selected", hasDest);
    trigger.classList.toggle("is-dm", Boolean(peer));
    trigger.setAttribute("aria-expanded", String(sendtoMenu.open));
    if (filterInput) {
      filterInput.setAttribute("role", "combobox");
      filterInput.setAttribute("aria-autocomplete", "list");
      filterInput.setAttribute("aria-controls", "sendto-list");
      filterInput.setAttribute("aria-expanded", String(sendtoMenu.open));
    }
    if (!hasDest) {
      trigger.replaceChildren(
        el("span", { className: "sendto-trigger-placeholder" }, "Choose channel or person…"),
        svgIcon("chevronRight", "icon icon-xs sendto-trigger-chevron"),
      );
      trigger.title = "Choose channel or person";
    } else {
      const address = isChannel ? dest.name : `@${peer}`;
      const kindLabel = isChannel ? "Channel" : "Direct message";
      const triggerNodes = [];
      if (!isChannel) triggerNodes.push(svgIcon("direct", "icon icon-xs sendto-trigger-icon"));
      triggerNodes.push(
        el("span", { className: "sendto-trigger-address", textContent: address }),
        el("span", { className: "sendto-trigger-kind" }, ` · ${kindLabel}`),
        svgIcon("chevronRight", "icon icon-xs sendto-trigger-chevron"),
      );
      trigger.replaceChildren(...triggerNodes);
      trigger.title = `${address} · ${kindLabel}`;
    }
    clearBtn.hidden = !hasDest;

    popover.hidden = !sendtoMenu.open;
    if (!sendtoMenu.open) {
      sendtoMenu.renderedItems = [];
      filterInput?.removeAttribute("aria-activedescendant");
      if (list.childNodes.length) list.replaceChildren();
      return;
    }

    const prevScrollTop = list.scrollTop || 0;
    const items = filteredSendtoCandidates();
    sendtoMenu.renderedItems = items;
    if (sendtoMenu.activeAddress && !items.some((item) => item.address === sendtoMenu.activeAddress)) {
      // Do not silently retarget keyboard Enter to a different recipient when
      // the highlighted channel or participant disappears on a live refresh.
      sendtoMenu.activeAddress = "";
    }
    const activeIdx = sendtoMenu.activeAddress
      ? items.findIndex((item) => item.address === sendtoMenu.activeAddress)
      : -1;
    if (filterInput) {
      if (activeIdx >= 0) filterInput.setAttribute("aria-activedescendant", `sendto-opt-${activeIdx}`);
      else filterInput.removeAttribute("aria-activedescendant");
    }
    if (items.length === 0) {
      list.scrollTop = 0;
      list.replaceChildren(el("li", { className: "sendto-empty" }, "No matching channels or people"));
      return;
    }
    list.replaceChildren(...items.map((item, idx) => {
      const draftKey = `chorus_draft:${targetSigFor(state.activeSwarm, item.target)}`;
      const hasDraft = Boolean(readComposerDraft(draftKey)?.text);
      const active = idx === activeIdx;
      const selected = isSameTarget(dest, item.target);
      return el("li", {
        role: "option",
        id: `sendto-opt-${idx}`,
        className: `sendto-option${active ? " is-active" : ""}${selected ? " is-chosen" : ""}`,
        dataset: { sendtoTarget: item.address },
        "aria-selected": String(active),
        onPointerMove: (ev) => {
          if (ev?.pointerType === "touch" || sendtoMenu.activeAddress === item.address) return;
          sendtoMenu.activeAddress = item.address;
          filterInput?.setAttribute("aria-activedescendant", `sendto-opt-${idx}`);
          for (const [i, child] of [...list.children].entries()) {
            child.classList.toggle("is-active", i === idx);
            child.setAttribute("aria-selected", String(i === idx));
          }
        },
        onClick: (ev) => selectComposeDestination(item.target, { viaTouch: isTouchActivation(ev) }),
      },
      item.target.kind === "channel" ? null : svgIcon("direct", "icon icon-xs sendto-option-icon"),
      el("span", { className: "sendto-option-address" }, item.address),
      hasDraft ? el("span", { className: "sendto-option-draft" }, "Draft") : null,
      el("span", { className: "sendto-option-kind" }, item.kindLabel));
    }));
    if (revealActive) {
      if (activeIdx >= 0) revealActiveSendToOption(list, list.children[activeIdx]);
    } else if (prevScrollTop > 0) {
      list.scrollTop = prevScrollTop;
    }
  }

  // replyStillHere checks the original message. A channel created again may
  // reuse its old message numbers, and a direct reply goes to the sender.
  function replyStillHere(reply) {
    const selected = effectiveComposeTarget();
    let source = "";
    if (selected?.kind === "channel" && reply.target === selected.name) {
      source = selected.name;
    } else if (selected?.kind === "dm") {
      const me = currentUserHandle();
      const peer = dmPeer(selected, me);
      if (peer && reply.target === `@${peer}`) source = reply.source || `@${me}`;
    }
    const message = findViewMessage(state.view, source, reply.seq);
    return message && message.sender === reply.sender && message.sent_at_ms === reply.sentAtMs;
  }

  // syncComposerDraft saves the departing conversation's box and restores the
  // destination before the question dock decides whether the box is empty.
  function syncComposerDraft() {
    const textarea = document.getElementById("send-text");
    const target = effectiveComposeTarget();
    const key = state.view && target && !isPeerOnlyDM(target)
      ? `chorus_draft:${targetSigFor(state.activeSwarm, target)}` : "";
    if (key !== composerDraft.key) {
      saveComposerDraft(composerDraft.key, currentComposerDraft(textarea));
      const draft = key ? readComposerDraft(key) : null;
      composerDraft.key = key;
      composerDraft.edit = draft?.edit || 0;
      composerEdits = Math.max(composerEdits, composerDraft.edit);
      textarea.value = draft?.text || "";
      state.replyTo = draft?.reply || null;
      setComposerFeedback(draft?.error || "");
      for (const link of document.getElementById("send-failures").children) {
        if (link.dataset.draft === key) link.remove();
      }
      updateTextareaHeight(textarea);
      updateCharCounter(textarea);
    }
    textarea.disabled = !key;
    if (state.replyTo && !replyStillHere(state.replyTo)) state.replyTo = null;
  }

  // composerTarget derives the concrete destination ("#channel" or "@agent")
  // from the active reply or chosen conversation.
  function composerTarget() {
    const sel = effectiveComposeTarget();
    if (!sel) return "";
    if (state.replyTo?.target) {
      if (sel.kind === "channel" && sel.name === state.replyTo.target) return state.replyTo.target;
      if (sel.kind === "dm" && `@${dmPeer(sel, currentUserHandle())}` === state.replyTo.target) {
        return state.replyTo.target;
      }
    }
    if (sel.kind === "channel") {
      return sel.name;
    }
    if (sel.kind === "dm") {
      const peer = dmPeer(sel, currentUserHandle());
      return peer ? `@${peer}` : "";
    }
    return "";
  }

  // workspaceChannel is where the workspace composer posts before a
  // conversation is selected, including the first post that creates a channel.
  function workspaceChannel() {
    return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/.test(state.activeSwarm) ? `#${state.activeSwarm}` : "#general";
  }

  // updateSendButtonState disables #btn-send whenever no workspace is active or
  // #send-text contains only whitespace.
  function updateSendButtonState() {
    const sendBtn = document.getElementById("btn-send");
    const textInput = document.getElementById("send-text");
    if (!sendBtn) return;
    const hasText = Boolean(textInput && (textInput.value || "").trim().length > 0);
    sendBtn.disabled = !state.activeSwarm || !composerTarget() || !hasText || sending.has(composerDraft.key);
  }

  // syncComposerUI updates the composer target, placeholder, read-only state
  // on peer-to-peer agent DMs, and cold-start visibility. It first offers the
  // next unanswered question to an empty box (see syncQuestionDock).
  function syncComposerUI(attention = computeAttention(state.view, effectivePersonHandle())) {
    const moreQuestions = syncQuestionDock(attention);
    const dest = composerTarget();
    const hiddenTarget = document.getElementById("send-target");
    if (hiddenTarget) hiddenTarget.value = dest;

    const me = currentUserHandle();
    const nonHumanAgents = (state.view?.agents || []).filter(
      (a) => a.model !== "human" && a.handle !== me
    );
    const hideDockForColdStart = !state.replyTo && (
      (!state.view && !state.activeSwarm)
      || (Boolean(state.view) && state.selectedTarget?.kind === "workspace" && nonHumanAgents.length === 0)
    );

    const inConversations = state.selectedTarget?.kind === "conversations";
    const inGroupedOverview = inConversations && Boolean(state.overviewGrouped);
    const inConversationsFeed = Boolean(state.view) && inConversations && !inGroupedOverview;

    const composerDock = document.getElementById("composer-dock");
    if (composerDock) {
      const hadFocusInDock = Boolean(document.activeElement && composerDock.contains(document.activeElement));
      composerDock.hidden = hideDockForColdStart || inGroupedOverview;
      if (composerDock.hidden && hadFocusInDock) {
        document.getElementById("active-title")?.focus?.({ preventScroll: true });
      }
    }

    renderSendToControls(inConversationsFeed);

    const peerOnlyDM = !inConversations && !state.replyTo && isPeerOnlyDM(state.selectedTarget);
    const composerRow = document.getElementById("composer-row");
    const readonlyHint = document.getElementById("composer-readonly-hint");
    if (composerRow && readonlyHint) {
      const hadFocusInside = Boolean(document.activeElement && composerRow.contains(document.activeElement));
      composerRow.hidden = peerOnlyDM;
      readonlyHint.hidden = !peerOnlyDM;
      if (peerOnlyDM) {
        readonlyHint.textContent = `Direct messages between @${state.selectedTarget.a} and @${state.selectedTarget.b} · Choose DM @sender on a message or select a channel to post.`;
        if (hadFocusInside) {
          document.getElementById("active-title")?.focus?.({ preventScroll: true });
        }
      }
    }

    const textInput = document.getElementById("send-text");
    const label = document.getElementById("send-text-label");
    const asker = state.replyTo?.question ? `@${state.replyTo.sender}` : "";
    const chooseFirst = inConversationsFeed && !dest;
    if (textInput) {
      const hint = chooseFirst
        ? "Choose where to send first…"
        : asker
          ? `Answer ${asker}…`
          : dest
            ? `Message ${dest}…`
            : "Write a message…";
      textInput.placeholder = hint;
      if (label) {
        label.textContent = chooseFirst
          ? "Choose where to send first"
          : asker
            ? `Answer ${asker}`
            : dest
              ? `Message ${dest}`
              : "Message";
      }
    }
    updateSendButtonState();
    renderComposerContextBar(moreQuestions);
  }

  // syncQuestionDock offers the oldest unanswered question in the open
  // conversation as the reply the box writes, so answering takes no extra
  // step: with #ops open and nothing typed, "@codex Merge now?" docks above
  // the box and Send answers it. A question docks only into an empty box with
  // no other reply in progress. With the box still empty, a docked question
  // leaves once it is answered elsewhere or another conversation opens; an
  // answer already typed stays with its question.
  // It reports whether more questions wait behind the docked one.
  function syncQuestionDock(attention) {
    const pending = pendingQuestions(attention);
    const pendingKeys = new Set(pending.map(questionKey));
    for (const key of state.handledQuestions) {
      if (!pendingKeys.has(key)) state.handledQuestions.delete(key);
    }
    const here = questionsForTarget(pending, state.selectedTarget);
    const empty = !(document.getElementById("send-text")?.value || "").trim();
    const explicitOverviewQuestion = state.selectedTarget?.kind === "conversations" && Boolean(state.composeDestination);
    if (state.replyTo?.question && empty && !explicitOverviewQuestion && !here.some((entry) => questionKey(entry) === state.replyTo.key)) {
      state.replyTo = null;
    }
    const waiting = here.filter((entry) => !state.handledQuestions.has(questionKey(entry)));
    if (!state.replyTo && empty && waiting.length > 0) {
      state.replyTo = questionReply(waiting[0]);
    }
    const dockedKey = state.replyTo?.question ? state.replyTo.key : "";
    renderQuestionLinks(pending.filter((entry) => questionKey(entry) !== dockedKey));
    return Boolean(dockedKey) && waiting.some((entry) => questionKey(entry) !== dockedKey);
  }

  // A question elsewhere can bring the reader to its source. Only the open
  // conversation can receive the text in the message box.
  function renderQuestionLinks(entries) {
    const links = document.getElementById("question-links");
    const button = document.getElementById("question-link");
    const list = document.getElementById("question-list");
    const signature = JSON.stringify([state.activeSwarm, ...entries.map(questionKey)]);
    if (links.dataset.questions === signature) return;
    links.dataset.questions = signature;
    const focused = links.contains(document.activeElement);
    links.hidden = entries.length === 0;
    if (entries.length <= 1) {
      list.hidden = true;
      list.replaceChildren();
    }
    button.removeAttribute("aria-expanded");
    button.removeAttribute("aria-controls");
    if (links.hidden) {
      button.onclick = null;
      if (focused) focusConversation();
      return;
    }
    const source = ({ target, message }) => `@${message.sender} · ${target.startsWith("#") ? target : "DM"}`;
    const single = entries.length === 1;
    const label = single ? `Question from ${source(entries[0])}` : `${entries.length} questions`;
    button.setAttribute("aria-label", label);
    button.title = label;
    button.replaceChildren(
      svgIcon("question", "icon icon-sm question-compact-icon"),
      el("span", { className: "question-count-num" }, String(entries.length)),
      el("span", { className: "question-count-word" }, single ? " question" : " questions"),
    );
    if (single) {
      const first = entries[0];
      if (first.target.startsWith("#")) {
        button.appendChild(el("span", { className: "question-source" }, ` · ${first.target} · @${first.message.sender}`));
      } else {
        button.append(
          el("span", { className: "question-kind" }, " · DM"),
          el("span", { className: "question-source" }, ` · @${first.message.sender}`),
        );
      }
    } else {
      button.setAttribute("aria-controls", "question-list");
      button.setAttribute("aria-expanded", String(!list.hidden));
      replaceSidebarKeepingFocus(list, entries.map((entry) => {
        const preview = questionText(entry.message.text);
        return el("button", {
          type: "button", className: "nav-item", dataset: { focusKey: questionKey(entry) },
          onClick: (event) => openQuestion(entry, event),
        }, el("strong", {}, source(entry)), el("span", { className: "nav-label", title: preview }, preview));
      }));
    }
    button.appendChild(svgIcon("chevronRight", "icon icon-xs"));
    button.onclick = (event) => {
      if (single) return openQuestion(entries[0], event);
      list.hidden = !list.hidden;
      button.setAttribute("aria-expanded", String(!list.hidden));
      if (!list.hidden) list.querySelector("button").focus();
    };
    if (focused && !links.contains(document.activeElement)) button.focus();
  }

  // isTouchActivation reports whether a click/activation came from touch or pen
  // input so phone taps never summon the virtual keyboard while keyboard and
  // desktop mouse clicks move focus into the answer box when safe.
  let lastPointerType = "";
  function isTouchActivation(event) {
    if (event?.detail === 0) return false;
    const kind = event?.pointerType || lastPointerType;
    if (kind) return kind === "touch" || kind === "pen";
    return Boolean(window.matchMedia?.("(pointer: coarse)").matches);
  }

  // Open the actual inbox or channel and reveal the exact message, even when
  // several questions came from the same person. Reading does not answer it.
  // Keyboard and desktop mouse activation move to the answer box only when this
  // question docked into an empty composer; a phone tap never summons the
  // virtual keyboard, and an existing draft or manual reply is never overwritten.
  function openQuestion(entry, event) {
    closeQuestionList();
    state.overviewGrouped = false;
    const { target, message } = entry;
    const key = questionKey(entry);
    const destination = target.startsWith("#")
      ? { kind: "channel", name: target }
      : pairForHandles(message.sender, target.slice(1));
    const draftKey = state.view && !isPeerOnlyDM(destination)
      ? `chorus_draft:${targetSigFor(state.activeSwarm, destination)}`
      : "";
    const savedDraft = isSameTarget(state.selectedTarget, destination)
      ? { text: document.getElementById("send-text")?.value || "", reply: state.replyTo }
      : (draftKey ? readComposerDraft(draftKey) : null);
    const hasSavedDraftOrReply = Boolean(
      String(savedDraft?.text || "").trim()
      || (savedDraft?.reply && !savedDraft.reply.question)
    );
    if (!hasSavedDraftOrReply) {
      state.handledQuestions.delete(key);
    }
    openTarget(destination);
    actions.revealMessage(target, message.seq);
    const textarea = document.getElementById("send-text");
    if (!hasSavedDraftOrReply && !textarea.value.trim() && (!state.replyTo || state.replyTo.question)) {
      state.replyTo = questionReply(entry);
      syncComposerUI();
      if (readComposerDraft(composerDraft.key)?.reply) {
        saveComposerDraft(composerDraft.key, currentComposerDraft(textarea));
      }
    }
    const safeToAnswer = !textarea.disabled && !textarea.value.trim() &&
      state.replyTo?.question && state.replyTo.key === key;
    if (!isTouchActivation(event) && safeToAnswer) textarea.focus({ preventScroll: true });
    else focusConversation();
  }

  // Dismissing the chooser neither navigates nor acknowledges a message.
  function closeQuestionList() {
    const list = document.getElementById("question-list");
    if (list.hidden) return;
    list.hidden = true;
    document.getElementById("question-link").setAttribute("aria-expanded", "false");
  }

  // computeAttention delegates to ChorusStream.computeAttention as the single
  // owner of unanswered-question rules, including any minimal in-flight
  // accepted-answer facts awaiting the restarted poll loop's first 200 view.
  function computeAttention(view, handle) {
    const active = view && view === state.view && state.acceptedAnswers.length > 0
      ? state.acceptedAnswers
      : null;
    return rawComputeAttention(view, handle, active);
  }

  // recordAcceptedAnswer records the minimal ordering fact for a server-accepted
  // human post until startSwarmLoop installs the post-acceptance 200 view.
  function recordAcceptedAnswer({ target, sender, seq, sentAtMs, text, replyToSeq }) {
    if (!target || !sender || !seq) return;
    if (target.startsWith("#")) {
      const mentions = [...mentionedHandles(text)];
      const replyTo = Number(replyToSeq) || 0;
      if (!replyTo && mentions.length === 0) return;
      state.acceptedAnswers.push({ target, sender, seq, sentAtMs, replyTo, mentions });
    } else if (target.startsWith("@")) {
      state.acceptedAnswers.push({ target, peer: target.slice(1), sender, seq, sentAtMs });
    }
  }

  // pendingQuestions lists, oldest first, the person's unanswered questions
  // in every conversation.
  function pendingQuestions(attention) {
    return attention.incoming.filter(({ target, message }) => attention.unansweredKeys.has(`${target}:${message.seq}`));
  }

  // questionsForTarget keeps the pending questions that belong to target. A
  // direct conversation holds the questions of its peer's exact handle: @Codex
  // and @codex are different agents.
  function questionsForTarget(pending, target, handle = effectivePersonHandle()) {
    const peer = target?.kind === "dm" && handle ? dmPeer(target, handle) : "";
    return pending.filter((entry) => {
      if (target?.kind === "channel") return entry.target === target.name;
      return Boolean(peer) && entry.target.startsWith("@") && entry.message.sender === peer;
    });
  }

  // questionKey names one stored question, "#ops:12:1796758557543": its
  // conversation, number and storage time. The number alone is not enough: a
  // channel removed and created again numbers its messages from 1 again.
  function questionKey({ target, message }) {
    return `${target}:${message.seq}:${message.sent_at_ms}`;
  }

  // questionReply builds the reply that answers a question. A channel question
  // is answered by a reply to that message. A direct question is answered by a
  // message to its sender: each inbox numbers its own messages, so an answer in
  // the sender's inbox cannot point at the question's number in the person's.
  function questionReply(entry) {
    const { target, message } = entry;
    return {
      target: target.startsWith("#") ? target : `@${message.sender}`,
      source: target,
      seq: message.seq,
      sender: message.sender,
      human: Boolean(message.human),
      model: String(message.model || ""),
      excerpt: String(message.text || "").trim().split(/\r?\n/)[0].slice(0, 72),
      question: true,
      key: questionKey(entry),
      text: String(message.text || ""),
      sentAtMs: message.sent_at_ms,
    };
  }

  // renderComposerContextBar renders the active reply banner above #send-text.
  // The reader can resize a question and set it aside without sending a reply.
  function renderComposerContextBar(moreQuestions = false) {
    const bar = document.getElementById("composer-context-bar");
    if (!bar) return;

    (document.getElementById("composer-card") || document.getElementById("composer-form"))
      ?.classList.toggle("has-more-questions", moreQuestions);
    // Rebuild only when the reply changes: view updates arrive often, and an
    // unchanged bar keeps its nodes, its focus and its animation.
    const shown = JSON.stringify(state.replyTo);
    if (bar.dataset.reply === shown) return;
    bar.dataset.reply = shown;

    const question = state.replyTo?.question ? state.replyTo : null;
    bar.classList.toggle("is-question", Boolean(question));
    if (question) {
      bar.setAttribute("role", "region");
      bar.setAttribute("aria-label", `Question from @${question.sender}`);
    } else {
      bar.removeAttribute("role");
      bar.removeAttribute("aria-label");
    }
    const status = document.getElementById("question-dock-status");
    if (status) status.textContent = question ? `@${question.sender} asks you: ${questionText(question.text)}` : "";

    const nodes = [];
    if (question) {
      const body = el("p", { id: "question-body", className: "question-dock-text", tabindex: "0" }, questionText(question.text));
      nodes.push(
        questionDivider(body),
        el("div", { className: "question-dock-head" },
          handleBadge(question.sender, question.model,
            agentColorClass(question.sender, question.human ? "human" : ""), question.human),
          el("span", { className: "question-dock-label" }, "asks you"),
          el("time", {
            className: "question-dock-time",
            datetime: new Date(question.sentAtMs).toISOString(),
            title: new Date(question.sentAtMs).toLocaleString(),
          }, window.ChorusStream.clock(question.sentAtMs)),
          el("button", {
            type: "button",
            className: "question-later-btn",
            // Keyboard and desktop mouse move focus to the message box (preserving
            // any draft) when the button leaves with its card; a touch tap moves
            // to the conversation title so no mobile keyboard opens.
            onClick: (event) => {
              const touch = isTouchActivation(event);
              actions.clearReply();
              const textarea = document.getElementById("send-text");
              if (!touch && textarea && !textarea.disabled) textarea.focus({ preventScroll: true });
              else focusConversation();
            },
          }, "Not now")),
        body,
      );
    } else if (state.replyTo) {
      const reply = state.replyTo;
      nodes.push(
        el("div", { className: "reply-context-row" },
          svgIcon("reply", "icon icon-xs"),
          el("span", { className: "reply-context-label" }, "Replying to "),
          handleBadge(reply.sender, reply.model || "", "", reply.human),
          reply.target.startsWith("#") ? el("span", { className: "reply-context-target" }, ` in ${reply.target}`) : null,
          reply.excerpt ? el("span", { className: "reply-context-excerpt" }, `“${reply.excerpt}”`) : null,
          el("button", {
            type: "button",
            className: "icon-btn icon-btn-sm reply-cancel-btn",
            "aria-label": "Cancel reply",
            onClick: () => actions.clearReply(),
          }, svgIcon("close", "icon icon-xs")))
      );
    }

    bar.hidden = nodes.length === 0;
    bar.replaceChildren(...nodes);
  }

  // Drag the upper edge to give the question more room. Store only the
  // chosen share of the viewport, so shorter questions still fit their text
  // and the message box stays usable after rotating or resizing the window.
  function questionDivider(body) {
    const key = "chorus_question_height";
    const grip = el("div", {
      role: "separator", tabindex: "0", className: "question-divider",
      "aria-label": "Resize question", "aria-orientation": "horizontal",
      "aria-controls": body.id, "aria-valuemin": "10", "aria-valuemax": "60",
      title: "Drag or use ↑ and ↓ to resize. Double-click to reset.",
    });
    let size;
    let drag;
    function resize(value) {
      size = Math.min(60, Math.max(10, Math.round(value)));
      body.style.maxBlockSize = `${size}dvh`;
      grip.setAttribute("aria-valuenow", String(size));
      grip.setAttribute("aria-valuetext", `Up to ${size}% of window height`);
    }
    function reset() {
      localStorage.removeItem(key);
      resize(32);
    }
    resize(Number(localStorage.getItem(key)) || 32);
    grip.addEventListener("keydown", (event) => {
      const next = { ArrowUp: size + 5, ArrowDown: size - 5, Home: 10, End: 60 }[event.key];
      if (next === undefined && event.key !== "Enter") return;
      event.preventDefault();
      if (event.key === "Enter") return reset();
      resize(next);
      localStorage.setItem(key, String(size));
    });
    grip.addEventListener("dblclick", reset);
    grip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || drag) return;
      grip.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, y: event.clientY, height: body.clientHeight, size };
      grip.dataset.dragging = "true";
    });
    grip.addEventListener("pointermove", (event) => {
      if (drag?.id !== event.pointerId) return;
      resize(100 * (drag.height + drag.y - event.clientY) / window.innerHeight);
    });
    grip.addEventListener("pointerup", (event) => {
      if (drag?.id !== event.pointerId) return;
      if (size !== drag.size) localStorage.setItem(key, String(size));
      drag = null;
      delete grip.dataset.dragging;
    });
    grip.addEventListener("lostpointercapture", () => {
      if (drag) resize(drag.size);
      drag = null;
      delete grip.dataset.dragging;
    });
    return grip;
  }

  // questionText drops the leading mention of the person, which only says
  // whom the question is for: "@dana should we cut the release?" reads
  // "should we cut the release?" under "@guide asks you".
  function questionText(text) {
    const me = effectivePersonHandle();
    const trimmed = String(text || "").trim();
    if (!me) return trimmed;
    const lead = trimmed.match(/^@([A-Za-z0-9][A-Za-z0-9_-]{0,31})(?![A-Za-z0-9_-])[,:]?\s*/);
    return lead && lead[1].toLowerCase() === me.toLowerCase() ? trimmed.slice(lead[0].length) : trimmed;
  }

  // findViewMessage locates a retained message by target ("#channel" or "@recipient") and seq.
  function findViewMessage(view, target, seq) {
    if (!view || !target || !seq) return null;
    if (target.startsWith("#")) {
      const ch = (view.channels || []).find((c) => c.name === target);
      return (ch?.messages || []).find((m) => m.seq === seq) || null;
    }
    if (target.startsWith("@")) {
      const recipient = target.slice(1);
      const ib = (view.inboxes || []).find((i) => i.recipient === recipient);
      return (ib?.messages || []).find((m) => m.seq === seq) || null;
    }
    return null;
  }

  // isSameTarget reports whether two selectedTarget descriptors refer to the same view.
  function isSameTarget(a, b) {
    if (!a || !b || a.kind !== b.kind) return false;
    if (a.kind === "channel") return a.name === b.name;
    if (a.kind === "dm") return a.pairKey === b.pairKey;
    return true;
  }

  // clearComposeDestination drops any recipient selected for multi-conversation
  // composing when navigation changes the active conversation or audience scope.
  function clearComposeDestination() {
    closeSendToPopover(false);
    state.composeDestination = null;
  }

  // hasMultiConversationScope reports whether the workspace currently offers at
  // least two conversations (or is already showing the multi-conversation view).
  function hasMultiConversationScope() {
    if (!state.view) return false;
    return navigationChannels().length + (state.pairedDMs?.length || 0) >= 2
      || state.selectedTarget?.kind === "conversations";
  }

  // resetAllConversations returns to the unfiltered chronological stream across
  // every channel and direct message in the active workspace.
  function resetAllConversations() {
    const fromMobileNav = state.mobileNavOpen;
    state.conversationFilter = "all";
    state.overviewGrouped = false;
    state.memberFilter = "";
    if (state.searchOpen || state.searchQuery) {
      state.searchOpen = false;
      state.searchQuery = "";
      const searchInput = document.getElementById("search-input");
      if (searchInput) searchInput.value = "";
    }
    clearComposeDestination();
    openTarget({ kind: "conversations" });
    renderAll({ forceBottom: true });
    const list = document.getElementById("conversation-list");
    if (list) list.scrollTop = 0;
    if (fromMobileNav) focusConversation();
  }

  // openTarget makes targetObj the open conversation without drawing it. It
  // closes the mobile navigation, closes the plan when targetObj is not a
  // channel, updates location.hash and, when the conversation changes, drops
  // the highlighted message and any multi-conversation recipient.
  function openTarget(targetObj) {
    const changed = !isSameTarget(state.selectedTarget, targetObj);
    state.selectedTarget = targetObj;
    state.mobileNavOpen = false;
    if (targetObj.kind !== "channel") {
      state.planOpen = false;
    }
    if (changed) {
      state.selectedMessage = null;
      clearComposeDestination();
    }
    writeHashState();
    return changed;
  }

  // focusConversation moves the keyboard focus to the title of the open
  // conversation. A row of the mobile navigation calls it after it opened a
  // conversation: the navigation closes then and can no longer hold the focus.
  function focusConversation() {
    document.getElementById("active-title")?.focus?.({ preventScroll: true });
  }

  // replaceSidebarKeepingFocus restores focus to the same conversation, team
  // member, or disclosure when a live update replaces its button.
  function replaceSidebarKeepingFocus(list, rows) {
    // A poll for another conversation should leave the reader's buttons
    // mounted. The question chooser binds the actual question to each row.
    if (list.id !== "question-list" && rows.length === list.childNodes.length &&
        rows.every((row, index) => row.isEqualNode?.(list.childNodes[index]))) return;
    const active = document.activeElement;
    const key = active && list.contains(active) ? active.dataset?.focusKey ?? active.dataset?.navKey : null;
    list.replaceChildren(...rows);
    if (key) {
      [...list.querySelectorAll("button")]
        .find((row) => (row.dataset.focusKey ?? row.dataset.navKey) === key)?.focus({ preventScroll: true });
    }
  }

  // Two updates can have the same count but different unread positions.
  // Resolve the position at activation, even when the button did not change.
  // Opening a specific conversation from navigation clears any prior sender filter
  // so the chosen channel or DM never opens artificially empty. When a row is
  // marked with a pending question and has no unseen-count badge overriding it,
  // opening that row reveals its pending question via openQuestion.
  function openConversation(target, { event = null, revealQuestion = false } = {}) {
    state.memberFilter = "";
    state.overviewGrouped = false;
    clearComposeDestination();
    const handle = effectivePersonHandle();
    const attention = viewerAttention(handle);
    const key = sidebarTargetKey(target);
    const counter = attention?.conversations?.find((item) => seenTargetKey(item.position) === key);
    if (counter) {
      actions.openUnseenConversation(target, counter, attention.viewer);
      return false;
    }
    if (revealQuestion && state.view) {
      const pending = pendingQuestions(computeAttention(state.view, handle));
      const targetQuestions = questionsForTarget(pending, target, handle);
      if (targetQuestions.length > 0) {
        const draftKey = !isPeerOnlyDM(target)
          ? `chorus_draft:${targetSigFor(state.activeSwarm, target)}`
          : "";
        const savedReply = isSameTarget(state.selectedTarget, target)
          ? state.replyTo
          : (draftKey ? readComposerDraft(draftKey)?.reply : null);
        const activeKey = savedReply?.question ? savedReply.key : "";
        const chosen = (activeKey && targetQuestions.find((entry) => questionKey(entry) === activeKey))
          || targetQuestions.find((entry) => !state.handledQuestions.has(questionKey(entry)))
          || targetQuestions[0];
        openQuestion(chosen, event);
        return true;
      }
    }
    actions.selectTarget(target);
    return false;
  }

  // unseenLabel names the sidebar count for both the row and its tooltip.
  function unseenLabel(count) {
    return `${count} unseen ${count === 1 ? "message" : "messages"} addressed to you`;
  }

  // viewerAttention uses only the private projection for the selected person.
  function viewerAttention(handle) {
    const view = state.view;
    if (view?.swarm !== state.activeSwarm || view?.attention?.viewer !== handle) {
      return null;
    }
    return view.attention;
  }

  // sidebarTargetKey names the exact channel or DM pair represented by a row.
  function sidebarTargetKey(target) {
    if (target?.kind === "channel") return `channel:${target.name}`;
    if (target?.kind === "dm") return `dm:${target.pairKey}`;
    return "";
  }

  // seenTargetKey matches a returned incoming-stream position to its row.
  function seenTargetKey(position) {
    if (position.source.startsWith("#")) return `channel:${position.source}`;
    return sidebarTargetKey(pairForHandles(position.source.slice(1), position.peer));
  }

  // The tab collects only what it has shown. The server remains the owner of
  // the saved read set and the counts returned by the next view poll.
  let seenFrame = 0;
  let seenRequest = false;
  let seenView = null;
  let seenReferences = new Map();
  let observedSeen = new Map();
  let submittedSeen = new Set();
  let seenIdentity = "";
  let readingScope = "";
  let tallSeen = new Map();

  // scheduleSeen waits for layout and paint after a render, scroll or overlay
  // change. Programmatic glides and incoming row effects do not count.
  function scheduleSeen() {
    if (seenFrame || !viewerAttention(effectivePersonHandle()) || typeof requestAnimationFrame !== "function") return;
    seenFrame = requestAnimationFrame(() => {
      seenFrame = requestAnimationFrame(() => {
        seenFrame = 0;
        collectSeen();
      });
    });
  }

  // seenViewport measures the scroller's usable window and the overlays that
  // can paint over it. Browser zoom and the on-screen keyboard can shrink it.
  function seenViewport(stream) {
    const rect = stream.getBoundingClientRect();
    const visual = window.visualViewport;
    const viewTop = visual?.offsetTop ?? 0;
    const viewLeft = visual?.offsetLeft ?? 0;
    const fade = stream.classList.contains("is-scrolled-y")
      ? Number.parseFloat(getComputedStyle(stream).getPropertyValue("--stream-fade-height")) : 0;
    return {
      top: Math.max(rect.top + fade, viewTop),
      right: Math.min(rect.left + stream.clientLeft + stream.clientWidth, viewLeft + (visual?.width ?? window.innerWidth)),
      bottom: Math.min(rect.top + stream.clientTop + stream.clientHeight, viewTop + (visual?.height ?? window.innerHeight)),
      left: Math.max(rect.left + stream.clientLeft, viewLeft),
    };
  }

  // seenStrips finds the vertical portions of a full row with no cover.
  function seenStrips(rect, viewport, overlayRects) {
    if (rect.left < viewport.left || rect.right > viewport.right || rect.width <= 0) return [];
    const start = Math.max(rect.top, viewport.top);
    const end = Math.min(rect.bottom, viewport.bottom);
    if (end <= start) return [];
    let strips = [[start, end]];
    for (const overlay of overlayRects) {
      if (overlay.right <= rect.left || overlay.left >= rect.right) continue;
      strips = strips.flatMap(([lo, hi]) => {
        if (overlay.top >= hi || overlay.bottom <= lo) return [[lo, hi]];
        const remainder = [];
        if (overlay.top > lo) remainder.push([lo, overlay.top]);
        if (overlay.bottom < hi) remainder.push([overlay.bottom, hi]);
        return remainder;
      });
    }
    return strips.map(([lo, hi]) => [lo - rect.top, hi - rect.top]);
  }

  // mergeSeenStrips records what a reader could see of an expanded row that
  // doesn't fit in the window. A skipped middle range never counts.
  function mergeSeenStrips(previous, visible) {
    const merged = [];
    for (const [lo, hi] of [...previous, ...visible].sort(([a], [b]) => a - b)) {
      const last = merged.at(-1);
      if (last && lo <= last[1]) last[1] = Math.max(last[1], hi);
      else merged.push([lo, hi]);
    }
    return merged;
  }

  // collectSeen joins the visible full-message rows with the server's unseen
  // entries. Scroll work touches only rows in the viewport and its edges.
  function collectSeen() {
    const viewer = effectivePersonHandle();
    const attention = viewerAttention(viewer);
    const stream = document.getElementById("message-stream");
    if (!document.hasFocus?.() || document.visibilityState !== "visible" || stream.hidden ||
        document.getElementById("stage-column")?.inert || !attention || smoothBottomScroll.active) {
      tallSeen.clear();
      return;
    }
    const scope = JSON.stringify([stream.dataset.targetSig, viewer, state.searchQuery, state.memberFilter]);
    if (readingScope !== scope) {
      tallSeen.clear();
      readingScope = scope;
    }
    const identity = JSON.stringify([state.activeSwarm, viewer]);
    if (seenIdentity !== identity) {
      observedSeen.clear();
      submittedSeen.clear();
      seenIdentity = identity;
    }
    if (seenView !== state.view) {
      seenView = state.view;
      seenReferences = new Map();
      const stillUnseen = new Set();
      for (const { position, unseen } of attention.conversations) {
        for (const message of unseen || []) {
          const key = JSON.stringify([position.source, position.generation, message.anchor]);
          seenReferences.set(`${position.source}:${message.seq}`, { key, position, message });
          stillUnseen.add(key);
        }
      }
      for (const key of observedSeen.keys()) {
        if (!stillUnseen.has(key)) observedSeen.delete(key);
      }
      // A view already in flight can still include a successfully sent
      // receipt. Forget it only once a view confirms the message is gone.
      for (const key of submittedSeen) {
        if (!stillUnseen.has(key)) submittedSeen.delete(key);
      }
    }
    if (!seenReferences.size) return;

    const viewport = seenViewport(stream);
    const overlayRects = ["question-list", "agent-details", "mention-suggestions", "btn-jump-latest"]
      .map((id) => document.getElementById(id))
      .filter((node) => node && !node.hidden)
      .map((node) => node.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && rect.height > 0);
    const continuing = new Map();
    const rows = stream.children;
    let lo = 0;
    let hi = rows.length;
    // Find the first intersecting row without measuring the entire history.
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid].getBoundingClientRect().bottom <= viewport.top) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < rows.length; i++) {
      const row = rows[i];
      const rect = row.getBoundingClientRect();
      if (rect.top >= viewport.bottom) break;
      const entry = seenReferences.get(row.dataset.messageKey);
      if (!entry || submittedSeen.has(entry.key) || observedSeen.has(entry.key) || row.hidden ||
          row.classList.contains("is-plan-event") || row.classList.contains("is-departure-event") ||
          row.classList.contains("is-arriving") ||
          !row.querySelector(".message-body") || row.querySelector(".message-body.is-clamped")) continue;

      let strips = seenStrips(rect, viewport, overlayRects);
      if (rect.height > viewport.bottom - viewport.top && strips.length) {
        const prior = tallSeen.get(entry.key);
        const priorFits = prior?.row === row && prior.width === rect.width && prior.height === rect.height;
        strips = mergeSeenStrips(priorFits ? prior.strips : [], strips);
        continuing.set(entry.key, { row, width: rect.width, height: rect.height, strips });
      }
      if (strips.length !== 1 || strips[0][0] > 0 || strips[0][1] < rect.height) continue;

      observedSeen.set(entry.key, entry);
    }
    tallSeen = continuing;
    if (!seenRequest && observedSeen.size) void acknowledgeSeen(state.activeSwarm, viewer);
  }

  // acknowledgeSeen sends one batch at a time. Rows exposed while it is in
  // flight remain queued by exact identity for the next batch.
  async function acknowledgeSeen(swarm, viewer) {
    seenRequest = true;
    const identity = seenIdentity;
    const sent = [...observedSeen.keys()];
    const groups = new Map();
    for (const { position, message } of observedSeen.values()) {
      const { source, peer, generation } = position;
      const key = JSON.stringify([source, peer, generation]);
      if (!groups.has(key)) groups.set(key, { source, peer, generation, messages: [] });
      groups.get(key).messages.push(message);
    }
    try {
      const response = await fetch(`/swarms/${encodeURIComponent(swarm)}/seen`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Chorus-Viewer": viewer },
        body: JSON.stringify({ conversations: [...groups.values()] }),
      });
      if (!response.ok) return;
      if (seenIdentity === identity) {
        for (const key of sent) {
          observedSeen.delete(key);
          submittedSeen.add(key);
        }
      }
      scheduleSeen();
    } catch {
      // Only the server's next view can remove these entries from the badge.
    } finally {
      seenRequest = false;
    }
  }

  // actions exposes UI state transitions shared across sidebar, stream, and popovers.
  const actions = {
    // messageLayoutChanged rechecks a row after its full contents are opened.
    messageLayoutChanged: scheduleSeen,

    // selectTarget switches the active conversation view and updates location.hash.
    selectTarget(targetObj) {
      if (!targetObj) return false;
      const fromMobileNav = state.mobileNavOpen;
      const changed = openTarget(targetObj);
      renderAll({ forceBottom: changed });
      if (fromMobileNav) focusConversation();
      return changed;
    },

    // openUnseenConversation reveals the oldest unseen entry. Only the
    // full rows the reader actually sees can change the count.
    openUnseenConversation(targetObj, counter, viewer) {
      if (viewer !== effectivePersonHandle()) {
        actions.selectTarget(targetObj);
        return;
      }
      const fromMobileNav = state.mobileNavOpen;
      openTarget(targetObj);
      actions.revealMessage(counter.position.source, counter.oldest_seq);
      if (fromMobileNav) focusConversation();
    },

    // openTerminal replaces the visible Plan or terminal and moves focus into the pane.
    openTerminal(handle) {
      state.terminalHandle = handle;
      state.planOpen = false;
      state.mobileNavOpen = false;
      window.ChorusStream.syncPlanToggle(stageEls(), state, actions);
      syncModalOverlays();
      document.getElementById("plan-pane")?.focus?.({ preventScroll: true });
    },

    // closeTerminal detaches the viewer and returns focus to the conversation.
    closeTerminal() {
      state.terminalHandle = "";
      window.ChorusStream.syncPlanToggle(stageEls(), state, actions);
      syncModalOverlays();
      document.getElementById("active-title")?.focus?.({ preventScroll: true });
    },

    // togglePlan opens or closes the channel Plan split pane (or compact/mobile sheet)
    // directly without re-rendering #sidebar or #message-stream, routing visible
    // button focus only on keyboard activation so pointer clicks stay clean.
    togglePlan(force, { viaKeyboard = false } = {}) {
      const ch = state.selectedTarget?.kind === "channel"
        ? (state.view?.channels || []).find((c) => c.name === state.selectedTarget.name)
        : null;
      const requested = typeof force === "boolean" ? force : !state.planOpen;
      const next = requested && Boolean(ch?.pin);
      const planPane = document.getElementById("plan-pane");
      const hadFocusInPlan = Boolean(planPane && document.activeElement && planPane.contains(document.activeElement));
      state.planOpen = next;
      if (next) {
        state.mobileNavOpen = false;
        state.terminalHandle = "";
      }
      if (window.ChorusStream?.syncPlanToggle) {
        window.ChorusStream.syncPlanToggle(stageEls(), state, actions);
      } else {
        renderAll();
      }
      syncModalOverlays();
      window.ChorusStream?.syncAgentPopover?.(document.getElementById("agent-details"));
      const streamEl = document.getElementById("message-stream");
      if (streamEl && state.pinnedToBottom && !smoothBottomScroll.active) {
        scrollStreamToBottom(streamEl, false);
      }
      updateJumpLatestButton({ fromScroll: false });
      if (next) {
        if (viaKeyboard) {
          planPane?.querySelector("button")?.focus?.({ preventScroll: true });
        } else {
          planPane?.focus?.({ preventScroll: true });
        }
      } else if (viaKeyboard) {
        document.getElementById("btn-toggle-plan")?.focus?.({ preventScroll: true });
      } else if (hadFocusInPlan) {
        document.getElementById("active-title")?.focus?.({ preventScroll: true });
      }
    },

    // toggleMap expands or collapses the channel SVG discussion timeline above
    // the stream directly without re-rendering #sidebar or #message-stream.
    toggleMap(force) {
      const next = typeof force === "boolean" ? force : !state.mapCollapsed;
      state.mapCollapsed = next;
      try {
        localStorage.setItem("chorus_map_collapsed", next ? "1" : "0");
      } catch {
        // Ignore storage restrictions.
      }
      if (window.ChorusStream?.syncMapToggle) {
        window.ChorusStream.syncMapToggle(stageEls(), state, actions);
      } else {
        renderAll();
      }
      const streamEl = document.getElementById("message-stream");
      if (streamEl && state.pinnedToBottom && !smoothBottomScroll.active) {
        scrollStreamToBottom(streamEl, false);
      }
      updateJumpLatestButton({ fromScroll: false });
      scheduleMapFollow();
    },

    // toggleMobileNav opens or closes the <768px slide-over workspace navigation drawer.
    toggleMobileNav(force) {
      const next = typeof force === "boolean" ? force : !state.mobileNavOpen;
      state.mobileNavOpen = next;
      if (next && (state.planOpen || state.terminalHandle)) {
        state.planOpen = false;
        state.terminalHandle = "";
        renderAll();
      } else {
        syncModalOverlays();
      }
      if (next) {
        document.getElementById("btn-close-sidebar")?.focus?.({ preventScroll: true });
      } else {
        document.getElementById("btn-open-sidebar")?.focus?.({ preventScroll: true });
      }
    },

    // revealMessage navigates to and highlights a specific parent message coordinate.
    revealMessage(target, seq) {
      state.selectedMessage = { target, seq };
      const msg = findViewMessage(state.view, target, seq);
      if (target.startsWith("#") && (state.selectedTarget?.kind !== "channel" || state.selectedTarget.name !== target)) {
        state.selectedTarget = { kind: "channel", name: target };
        writeHashState();
      } else if (target.startsWith("@") && msg) {
        const pair = pairForHandles(msg.sender, target.slice(1));
        if (!isSameTarget(state.selectedTarget, pair)) {
          state.selectedTarget = pair;
          writeHashState();
        }
      }
      if (msg && !matchesSearch(target, msg, state.searchQuery)) {
        state.searchQuery = "";
        const searchEl = document.getElementById("search-input");
        if (searchEl) searchEl.value = "";
      }
      if (msg && !matchesMember(msg, state.memberFilter)) state.memberFilter = "";
      renderAll({ revealSelection: true });
    },

    // jumpToMessage reveals (target, seq) in place inside All conversations
    // without leaving the overview or marking unseen messages read, or delegates
    // to revealMessage inside a single conversation.
    jumpToMessage(target, seq) {
      if (state.selectedTarget?.kind !== "conversations") {
        actions.revealMessage(target, seq);
        return;
      }
      state.selectedMessage = { target, seq };
      state.overviewGrouped = false;
      const msg = findViewMessage(state.view, target, seq);
      if (msg && state.conversationFilter !== "all") {
        const conv = target.startsWith("#")
          ? { kind: "channel", name: target }
          : pairForHandles(msg.sender, target.slice(1));
        if (conversationGroup(conv, effectivePersonHandle()) !== state.conversationFilter) {
          state.conversationFilter = "all";
          writeHashState();
        }
      }
      if (msg && !matchesSearch(target, msg, state.searchQuery)) {
        state.searchQuery = "";
        const searchEl = document.getElementById("search-input");
        if (searchEl) searchEl.value = "";
      }
      if (msg && !matchesMember(msg, state.memberFilter)) state.memberFilter = "";
      renderAll({ revealSelection: true });
    },

    // openConversation opens targetObj with its saved draft and acknowledges unseen messages.
    openConversation(targetObj) {
      if (!targetObj) return;
      openConversation(targetObj);
      focusConversation();
    },

    // clearComposeDestination resets the multi-conversation Send to recipient,
    // saving any unsent draft under its canonical destination key first.
    clearComposeDestination() {
      closeSendToPopover(false);
      state.composeDestination = null;
      syncComposerDraft();
      syncComposerUI();
      syncReplyTargetRows();
      window.ChorusMention?.refresh(true);
    },

    // replyFromOverview binds the verified source conversation in place inside
    // All conversations, loads its saved draft without overwriting, and quotes
    // the exact row being answered.
    replyFromOverview(entry, { fromHuman = false, event = null } = {}) {
      if (!entry?.target || !entry?.message) return;
      const { target, message } = entry;
      const viaTouch = isTouchActivation(event);
      if (target.startsWith("#")) {
        closeSendToPopover(false);
        state.composeDestination = { kind: "channel", name: target };
        syncComposerDraft();
        actions.setReplyTo(target, message.seq, message.sender, fromHuman, message.model, {
          source: target,
          viaTouch,
        });
        return;
      }
      const me = currentUserHandle();
      const pair = pairForHandles(message.sender, target.slice(1));
      const peer = me ? dmPeer(pair, me) : "";
      if (!peer) {
        actions.composeDM(message.sender);
        return;
      }
      closeSendToPopover(false);
      state.composeDestination = pairForHandles(me, peer);
      syncComposerDraft();
      actions.setReplyTo(`@${peer}`, message.seq, message.sender, fromHuman, message.model, {
        source: target,
        viaTouch,
      });
    },

    // holdReadingPlace makes the stream follow new messages only while the
    // reader's place is the newest message. Opening or closing a long message
    // moves that place without a scroll gesture, so without it the next
    // update could pull the reader back to the bottom.
    holdReadingPlace() {
      const streamEl = document.getElementById("message-stream");
      if (!streamEl) return;
      cancelSmoothBottomScroll(streamEl, { syncPin: false });
      const dist = Math.max(0, streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight);
      state.pinnedToBottom = dist <= BOTTOM_PIN_THRESHOLD_PX;
      if (state.pinnedToBottom) state.hasNewBelow = false;
      lastStreamScrollTop = streamEl.scrollTop;
      updateJumpLatestButton({ fromScroll: false });
    },

    // jumpToLatest clears any selected earlier turn, re-arms automatic bottom
    // and map right-edge pinning, and smoothly glides to the newest message.
    jumpToLatest() {
      state.selectedMessage = null;
      state.pinnedToBottom = true;
      state.hasNewBelow = false;
      renderAll({ forceBottom: true, smoothBottom: true, repinMapRight: true });
    },

    // setReplyTo attaches the message at source/target and seq to the composer
    // and focuses #send-text (unless activated by touch). A question to the
    // person docks with its card; direct replies quote the message in the
    // composer without sending a cross-inbox sequence number.
    setReplyTo(target, seq, sender, human = false, model = "", opts = {}) {
      const source = opts.source || target;
      const parentMsg = findViewMessage(state.view, source, seq);
      const rawExcerpt = parentMsg
        ? String(parentMsg.text || "").trim().split(/\r?\n/)[0].slice(0, 72)
        : "";
      const attention = computeAttention(state.view, effectivePersonHandle());
      const asked = pendingQuestions(attention).find((entry) => entry.target === source && entry.message.seq === seq);
      if (asked) state.handledQuestions.delete(questionKey(asked));
      const reply = asked ? questionReply(asked) : {
        target,
        source,
        seq,
        sender,
        human: Boolean(human),
        model: String(model || ""),
        excerpt: rawExcerpt,
        sentAtMs: parentMsg?.sent_at_ms,
      };
      if (!replyStillHere(reply)) return;
      state.replyTo = reply;
      syncComposerUI();
      syncReplyTargetRows();
      const textarea = document.getElementById("send-text");
      composerDraft.edit = ++composerEdits;
      saveComposerDraft(composerDraft.key, currentComposerDraft(textarea));
      if (!opts.viaTouch && textarea && !textarea.disabled) {
        textarea.focus({ preventScroll: true });
      }
      window.ChorusMention?.refresh();
    },

    // clearReply detaches the active reply parent from the composer. For a
    // question this is "Not now": it stays marked in the stream and the next
    // waiting question docks.
    clearReply() {
      if (state.replyTo?.question) state.handledQuestions.add(state.replyTo.key);
      state.replyTo = null;
      syncComposerUI();
      syncReplyTargetRows();
      composerDraft.edit = ++composerEdits;
      saveComposerDraft(composerDraft.key, currentComposerDraft(document.getElementById("send-text")));
      window.ChorusMention?.refresh();
    },

    // composeDM opens the 1:1 direct-message conversation with @handle and focuses #send-text.
    composeDM(handle, opts = {}) {
      const clean = String(handle || "").replace(/^@/, "");
      if (!clean || clean.toLowerCase() === "all") return;
      state.mobileNavOpen = false;
      state.planOpen = false;
      state.overviewGrouped = false;
      state.memberFilter = "";
      clearComposeDestination();
      const me = currentUserHandle() || "you";
      const pair = pairForHandles(me, clean);
      state.selectedTarget = pair;
      writeHashState();
      renderAll({ forceBottom: true });
      const textarea = document.getElementById("send-text");
      if (!opts.viaTouch && textarea && !textarea.disabled) {
        textarea.focus({ preventScroll: true });
      }
      window.ChorusMention?.refresh();
    },

    // addressDM visibly addresses a 1-on-1 direct message to @handle without
    // sending, transferring drafts, or altering sidebar member filters. In
    // multi-conversation stream feeds (All, Channels, My DMs, Team DMs with
    // !overviewGrouped), it keeps the current stream context and sets Send to =
    // @handle in place; in dedicated views or grouped Overview, it opens the
    // 1-on-1 DM view. Clicking the viewer's own exact-case handle opens their
    // profile card instead of creating an invalid self-DM.
    addressDM(handle, { anchor = null, event = null } = {}) {
      const clean = String(handle || "").replace(/^@/, "");
      if (!clean || clean.toLowerCase() === "all") return;
      const me = currentUserHandle();
      if (me && clean === me) {
        actions.inspectAgent(clean, anchor);
        return;
      }
      const viaTouch = isTouchActivation(event);
      window.ChorusStream?.closeAgentDrawer?.(document.getElementById("agent-details"), false);
      const inConversationsFeed = Boolean(state.view)
        && state.selectedTarget?.kind === "conversations"
        && !state.overviewGrouped;
      if (inConversationsFeed) {
        selectComposeDestination(pairForHandles(me || "you", clean), { viaTouch });
        return;
      }
      actions.composeDM(clean, { viaTouch });
    },

    // inspectAgent opens or toggles the participant details popover anchored to anchorEl.
    inspectAgent(handle, anchorEl) {
      const clean = String(handle || "").replace(/^@/, "");
      if (!clean) return;
      window.ChorusStream?.inspectAgent?.(document.getElementById("agent-details"), clean, state, actions, anchorEl);
    },

    // The same activation filters the current view from the roster, an author,
    // or a timeline lane. It never changes the conversation or its draft.
    selectMember(handle, anchor) {
      const fromDrawer = state.mobileNavOpen;
      const hadFocus = anchor && document.activeElement === anchor;
      state.memberFilter = state.memberFilter === handle ? "" : handle;
      state.mobileNavOpen = false;
      state.lastTailKey = "";
      state.hasNewBelow = false;
      renderAll();
      if (fromDrawer || (hadFocus && !anchor.isConnected)) {
        document.getElementById(state.memberFilter ? "member-filter-details" : "active-title")?.focus({ preventScroll: true });
      }
      window.ChorusStream.closeAgentDrawer(document.getElementById("agent-details"), false);
    },

    // Attach the same read-only preview to each sender filter control.
    bindMemberPreview(handle, anchor) {
      window.ChorusStream.bindMemberPreview(document.getElementById("agent-details"), handle, anchor, state);
    },
  };

  // renderLiveStatus announces connection changes once. Only a retry gets a
  // visible sidebar line, and its countdown is outside the live region.
  function renderLiveStatus() {
    const status = document.getElementById("live-status");
    const dot = document.getElementById("live-dot");
    const retry = document.getElementById("live-retry");
    if (!status || !dot || !retry) return;
    const reconnecting = state.connectionState === "error";
    const live = state.connectionState === "live";
    const label = reconnecting ? "Reconnecting" : live ? "Live" : "Connecting…";
    if (status.textContent !== label) status.textContent = label;
    retry.hidden = !reconnecting;
    if (reconnecting) {
      retry.textContent = state.retryCountdownSec > 0 ? `${label} (${state.retryCountdownSec}s)` : `${label}…`;
    }
    dot.classList.toggle("warn", !live);
    dot.title = reconnecting ? retry.textContent : live ? "Live connection active" : label;
  }

  // updateUnseenAndTitle uses the same saved count as the sidebar. A
  // seen question remains a question in its conversation until answered.
  function updateUnseenAndTitle(viewer) {
    const total = (viewerAttention(viewer)?.conversations || []).reduce((count, row) => count + row.count, 0);
    const title = state.activeSwarm ? `${state.activeSwarm} · Chorus` : "Chorus";
    document.title = total ? `(${total}) ${title}` : title;
  }

  // Shows the active sender and keeps profile actions available at any width.
  function renderMemberFilter() {
    const root = document.getElementById("member-filter");
    if (!root) return; // The shared frame owns the placement of this control.
    const handle = state.memberFilter;
    root.hidden = !handle;
    if (!handle) {
      root.replaceChildren();
      return;
    }
    const label = `Messages from @${handle}`;
    replaceSidebarKeepingFocus(root, [
      el("button", {
        id: "member-filter-details", type: "button", className: "member-filter-details",
        dataset: { focusKey: "member-filter-details" }, title: label,
        "aria-label": `${label}. Member details`, "aria-haspopup": "dialog",
        onClick: (event) => actions.inspectAgent(handle, event.currentTarget),
      }, el("span", { className: "member-filter-prefix" }, "Messages from "), `@${handle}`),
      el("button", {
        type: "button", className: "icon-btn icon-btn-sm member-filter-clear scope-chip-clear",
        dataset: { focusKey: "member-filter-clear" }, "aria-label": "Clear member filter",
        title: "Clear member filter", onClick: (event) => actions.selectMember(handle, event.currentTarget),
      }, svgIcon("close", "icon icon-xs")),
    ]);
  }

  // renderScopeChips updates the active conversation and search filter chips in
  // the persistent scope strip so every narrowing filter can be cleared in place.
  function renderScopeChips(handle, hasMulti) {
    const convChip = document.getElementById("conversation-chip");
    if (convChip) {
      const sel = state.selectedTarget;
      const showConv = hasMulti && (sel?.kind === "channel" || sel?.kind === "dm");
      convChip.hidden = !showConv;
      if (!showConv) {
        convChip.replaceChildren();
      } else {
        const isChannel = sel.kind === "channel";
        const peer = !isChannel ? dmPeer(sel, handle) : "";
        const label = isChannel ? sel.name : (peer ? `@${peer}` : `@${sel.a} ↔ @${sel.b}`);
        const clearLabel = isChannel
          ? `Clear ${label} channel filter`
          : `Clear ${label} direct message filter`;
        const leadIcon = isChannel
          ? null
          : svgIcon(peer ? "direct" : "team", "icon icon-xs scope-chip-icon");
        replaceSidebarKeepingFocus(convChip, [
          el("span", { className: "scope-chip-label", title: label },
            leadIcon,
            el("span", { className: "scope-chip-text", textContent: label })),
          el("button", {
            type: "button",
            className: "icon-btn icon-btn-sm scope-chip-clear",
            dataset: { focusKey: "conversation-chip-clear" },
            "aria-label": clearLabel,
            title: clearLabel,
            onClick: () => {
              state.conversationFilter = "all";
              state.overviewGrouped = false;
              clearComposeDestination();
              openTarget({ kind: "conversations" });
              renderAll({ forceBottom: true });
              focusConversation();
            },
          }, svgIcon("close", "icon icon-xs")),
        ]);
      }
    }

    const searchChip = document.getElementById("search-chip");
    if (searchChip) {
      const query = String(state.searchQuery || "");
      const showSearch = Boolean(state.view) && query.length > 0;
      searchChip.hidden = !showSearch;
      if (!showSearch) {
        searchChip.replaceChildren();
      } else {
        const summary = `“${query}”`;
        replaceSidebarKeepingFocus(searchChip, [
          el("button", {
            type: "button",
            className: "scope-chip-action",
            dataset: { focusKey: "search-chip-edit" },
            title: `Search filter: ${query}`,
            "aria-label": `Edit search filter ${query}`,
            onClick: () => {
              state.searchOpen = true;
              renderSidebar(effectivePersonHandle());
              document.getElementById("search-input")?.focus();
            },
          }, summary),
          el("button", {
            type: "button",
            className: "icon-btn icon-btn-sm scope-chip-clear",
            dataset: { focusKey: "search-chip-clear" },
            "aria-label": "Clear search filter",
            title: "Clear search filter",
            onClick: () => closeSearch(true),
          }, svgIcon("close", "icon icon-xs")),
        ]);
      }
    }
  }

  // The overview groups retained messages by the place a reader can open.
  // Seeing a preview never marks a conversation read or chooses a recipient.
  function renderConversations(handle, attention) {
    const overview = document.getElementById("conversations");
    const back = document.getElementById("open-conversations");
    const channels = navigationChannels();
    const hasMulti = Boolean(state.view)
      && (channels.length + state.pairedDMs.length >= 2 || state.selectedTarget?.kind === "conversations");
    const showing = state.selectedTarget?.kind === "conversations";
    const grouped = showing && Boolean(state.overviewGrouped);
    const unfilteredAll = showing
      && state.conversationFilter === "all"
      && !state.memberFilter
      && !state.searchQuery
      && !grouped;
    const nav = document.getElementById("nav-conversations");
    nav.hidden = !state.view || channels.length + state.pairedDMs.length < 2;
    nav.classList.toggle("active", unfilteredAll);
    if (unfilteredAll) nav.setAttribute("aria-current", "page");
    else nav.removeAttribute("aria-current");
    back.hidden = unfilteredAll || nav.hidden;

    const filters = document.getElementById("conversation-filters");
    const showStrip = Boolean(state.view) && (hasMulti || Boolean(state.memberFilter) || Boolean(state.searchQuery));
    filters.hidden = !showStrip;
    renderScopeChips(handle, hasMulti);
    const filter = state.conversationFilter;
    for (const child of filters.children) {
      if (child.dataset.filter) {
        child.hidden = !hasMulti;
        const pressed = showing && (child.dataset.filter === "all"
          ? unfilteredAll
          : child.dataset.filter === filter);
        child.setAttribute("aria-pressed", String(pressed));
      } else if (child.dataset.overview === "grouped") {
        child.hidden = !hasMulti;
        child.setAttribute("aria-pressed", String(grouped));
      }
    }

    overview.hidden = !grouped;
    const list = document.getElementById("conversation-list");
    list.hidden = !grouped;
    document.getElementById("message-stream").hidden = grouped;
    if (!grouped) {
      if (list.childNodes.length) list.replaceChildren();
      return;
    }
    const unseen = new Map((viewerAttention(handle)?.conversations || []).map((item) =>
      [seenTargetKey(item.position), item]));
    const rows = [];
    for (const channel of channels) {
      add({ kind: "channel", name: channel.name }, channel.name, channel.messages,
        attention.byChannel.has(channel.name));
    }
    for (const pair of state.pairedDMs) {
      const peer = dmPeer(pair, handle);
      add(pairForHandles(pair.a, pair.b),
        peer ? `@${peer}` : `@${pair.a} ↔ @${pair.b}`, pair.messages, attention.byDMPair.has(pair.pairKey));
    }
    rows.sort((a, b) => b.time - a.time || a.key.localeCompare(b.key));
    const buttons = rows.map(({ target, key, label, group, last, question }) => {
      const counter = unseen.get(key);
      const kind = { channels: "Channel", mine: "Direct message", team: "Team DM" }[group];
      const icon = group === "channels" ? svgIcon("hash") : svgIcon(group === "mine" ? "direct" : "team");
      let previewNodes;
      if (!last) {
        previewNodes = [channels.find((ch) => ch.name === label)?.draft ? "Unsent draft" : "No messages yet"];
      } else if (last.sender === handle) {
        previewNodes = [`You: ${last.text.trim()}`];
      } else {
        const senderColor = agentColorClass(last.sender, last.model || (last.human ? "human" : ""));
        const senderBtn = el("button", {
          type: "button",
          className: `conversation-sender-btn ${senderColor}`.trim(),
          dataset: { focusKey: `overview-sender:${key}`, senderHandle: last.sender },
          "aria-label": `Direct message @${last.sender}`,
          onClick: (ev) => {
            ev.stopPropagation();
            actions.addressDM(last.sender, { anchor: ev.currentTarget, event: ev });
          },
        }, `@${last.sender}`);
        actions.bindMemberPreview(last.sender, senderBtn);
        previewNodes = [senderBtn, `: ${last.text.trim()}`];
      }
      const openRow = (ev) => {
        if (!openConversation(target, { event: ev, revealQuestion: Boolean(question) })) {
          focusConversation();
        }
      };
      return el("div", {
        className: `conversation-row ${group}`,
        onClick: (ev) => {
          if (ev.target?.closest?.("button")) return;
          openRow(ev);
        },
      }, el("span", { className: "conversation-icon", "aria-hidden": "true" }, icon),
      el("span", { className: "conversation-copy" },
        el("span", { className: "conversation-label" }, kind,
          question ? el("strong", { className: "question-notice" }, "Question for you") : null),
        el("button", {
          type: "button",
          className: "conversation-open-btn",
          dataset: { navKey: key, focusKey: `overview:${key}` },
          onClick: openRow,
        }, el("strong", { className: "conversation-name" }, label)),
        el("span", { className: "conversation-preview" }, ...previewNodes)),
      el("span", { className: "conversation-when" },
        last ? el("time", { title: new Date(last.sent_at_ms).toLocaleString() }, window.ChorusStream.clock(last.sent_at_ms)) : null,
        counter ? el("span", { className: "attention-pill", "aria-label": unseenLabel(counter.count) }, String(counter.count)) : null));
    });
    if (!buttons.length) buttons.push(el("p", { className: "conversation-empty" },
      state.memberFilter ? `No matching messages from @${state.memberFilter}.`
        : state.searchQuery ? "No messages match this search." : "No conversations in this group yet."));
    replaceSidebarKeepingFocus(list, buttons);

    // Departure notices stay in the original timeline. Opening the overview
    // after a team signs off still shows what people last said.
    function add(target, label, messages, question) {
      const group = conversationGroup(target, handle);
      if (filter !== "all" && filter !== group) return;
      const last = (messages || []).findLast((message) => !message.gone && matchesMember(message, state.memberFilter) &&
        matchesSearch(target.name || message.target, message, state.searchQuery));
      if (!last && (state.searchQuery || state.memberFilter)) return;
      rows.push({ target, key: sidebarTargetKey(target), label, group, last, question, time: last?.sent_at_ms || 0 });
    }
  }

  // renderSidebar updates the workspace header/picker, search toggle,
  // channel navigation, Direct Messages, and live Team roster.
  function renderSidebar(handle, pendingAttention = state.view ? computeAttention(state.view, handle) : null) {
    const workspaceBar = document.getElementById("sidebar-workspace-bar");
    const singleLabel = document.getElementById("swarm-single");
    const picker = document.getElementById("swarm-picker");
    const select = document.getElementById("swarm-select");
    updateSendButtonState();

    const allSwarms = new Set(state.swarms);
    if (state.activeSwarm) allSwarms.add(state.activeSwarm);
    const sortedSwarms = Array.from(allSwarms).sort();
    const swarmListKey = sortedSwarms.length > 0 ? sortedSwarms.join(",") : "__empty__";
    const attention = viewerAttention(handle);
    const unseen = new Map(
      (attention?.conversations || []).map((counter) => [seenTargetKey(counter.position), counter])
    );

    if (workspaceBar) workspaceBar.hidden = sortedSwarms.length === 0;
    if (singleLabel) {
      const showSingle = sortedSwarms.length === 1;
      singleLabel.hidden = !showSingle;
      if (showSingle) {
        singleLabel.textContent = sortedSwarms[0];
        singleLabel.title = sortedSwarms[0];
      }
    }
    if (picker) picker.hidden = sortedSwarms.length <= 1;
    if (select) {
      select.disabled = sortedSwarms.length === 0;
      if (select.dataset.swarmListKey !== swarmListKey) {
        select.dataset.swarmListKey = swarmListKey;
        if (sortedSwarms.length === 0) {
          select.replaceChildren(el("option", { value: "", selected: true }, "No workspaces"));
        } else {
          select.replaceChildren(...sortedSwarms.map((s) => el("option", { value: s, selected: s === state.activeSwarm }, s)));
        }
      } else if (state.activeSwarm && select.value !== state.activeSwarm) {
        select.value = state.activeSwarm;
      }
    }
    renderLiveStatus();

    const channels = navigationChannels();
    const agents = state.view?.agents || [];
    const pairedDMs = state.pairedDMs || [];
    const totalMsgs = channels.reduce((n, c) => n + (c.messages?.length || 0), 0)
      + (state.view?.inboxes || []).reduce((n, i) => n + (i.messages?.length || 0), 0);

    // Keep message filter tucked behind the header search button or "/" unless active.
    const canSearch = Boolean(state.view) && totalMsgs > 0;
    const searchVisible = canSearch && (state.searchOpen || Boolean(state.searchQuery));
    const toggleSearchBtn = document.getElementById("btn-toggle-search");
    if (toggleSearchBtn) {
      toggleSearchBtn.hidden = !canSearch;
      toggleSearchBtn.setAttribute("aria-expanded", String(searchVisible));
    }
    const searchBox = document.getElementById("sidebar-search") || document.querySelector(".sidebar-search");
    if (searchBox) {
      const hadFocusInSearch = Boolean(!searchVisible && document.activeElement && searchBox.contains(document.activeElement));
      searchBox.hidden = !searchVisible;
      if (hadFocusInSearch) {
        if (toggleSearchBtn && !toggleSearchBtn.hidden) toggleSearchBtn.focus?.({ preventScroll: true });
        else document.getElementById("active-title")?.focus?.({ preventScroll: true });
      }
    }

    // 1. Channels Nav (hidden when zero channels exist)
    const primaryNav = document.getElementById("primary-nav");
    if (primaryNav) {
      const showChannels = Boolean(state.view) && channels.length > 0;
      document.getElementById("channel-section").hidden = !showChannels;
      primaryNav.hidden = !showChannels;
      if (!showChannels) {
        primaryNav.replaceChildren();
      } else {
        replaceSidebarKeepingFocus(primaryNav, channels.map((ch) => {
          const isActive = state.selectedTarget?.kind === "channel" && state.selectedTarget.name === ch.name;
          const target = { kind: "channel", name: ch.name };
          const navKey = sidebarTargetKey(target);
          const counter = unseen.get(navKey);
          const chAttn = counter?.count || 0;
          const hasQuestion = Boolean(pendingAttention?.byChannel.has(ch.name));
          return el("button", {
            type: "button",
            className: `nav-item${isActive ? " active" : ""}${chAttn > 0 || hasQuestion ? " has-attention" : ""}`,
            dataset: { navKey },
            "aria-label": chAttn > 0 ? `${ch.name}, ${unseenLabel(chAttn)}` : hasQuestion ? `${ch.name}, question for you` : null,
            onClick: (ev) => openConversation(target, { event: ev, revealQuestion: hasQuestion }),
          },
          svgIcon("hash", "icon icon-sm nav-icon"),
          el("span", { className: "nav-label", title: ch.name }, ch.name.replace(/^#/, "")),
          ch.draft ? el("span", {}, "Draft") : null,
          chAttn > 0
            ? el("span", { className: "attention-pill", "aria-hidden": "true", title: unseenLabel(chAttn) }, String(chAttn))
            : hasQuestion
              ? el("span", { className: "question-pill", "aria-hidden": "true", title: "Question for you" }, "?")
              : null);
        }));
      }
    }

    // Mobile hamburger attention dot
    const mobileDot = document.getElementById("mobile-attention-dot");
    if (mobileDot) {
      const hasAnyQuestion = Boolean(pendingAttention && (pendingAttention.byChannel.size > 0 || pendingAttention.byDMPair.size > 0));
      mobileDot.hidden = unseen.size === 0 && !hasAnyQuestion;
    }

    // 2. Roster: present participants and departed agents with unread mentions.
    // Label the section "Agents" when every listed entry is an agent, and
    // "Participants" when another human participant appears alongside them.
    const teamList = document.getElementById("team-list");
    // Only the person's exact handle is left out: Sam is someone else to sam.
    const rosterAgents = agents.filter((a) => !(a.model === "human" && a.handle === handle));
    const departed = [...(state.view?.departed || [])].sort((a, b) => b.last_seen_unix - a.last_seen_unix);
    const teamHeading = document.getElementById("team-heading");
    if (teamHeading) {
      const hasOtherHumans = rosterAgents.some((a) => a.model === "human")
        || departed.some((d) => d.model === "human");
      teamHeading.textContent = hasOtherHumans ? "Participants" : "Agents";
    }
    if (teamList) renderTeam(teamList, rosterAgents, departed);

    // 3. Direct Messages (shown when DMs exist or when a DM conversation is open)
    const dmSection = document.getElementById("dm-section");
    const dmNav = document.getElementById("dm-nav");
    const displayPairs = [...pairedDMs];
    if (state.selectedTarget?.kind === "dm" && !displayPairs.some((p) => p.pairKey === state.selectedTarget.pairKey)) {
      displayPairs.unshift({
        pairKey: state.selectedTarget.pairKey,
        a: state.selectedTarget.a,
        b: state.selectedTarget.b,
        messages: [],
      });
    }
    dmSection.hidden = displayPairs.length === 0;
    const mine = [];
    const others = [];
    for (const pair of displayPairs) {
      (dmPeer(pair, handle) ? mine : others).push(pair);
    }
    // Five recent rows leave the roster within reach on a laptop. Older
    // threads with unseen messages, an unanswered question, and the current
    // selection stay visible.
    const visible = [];
    const earlier = [];
    for (const [i, pair] of mine.entries()) {
      const show = i < 5 || unseen.has(`dm:${pair.pairKey}`) ||
        Boolean(pendingAttention?.byDMPair.has(pair.pairKey)) || pair.pairKey === state.selectedTarget?.pairKey;
      (show || state.earlierDMsOpen ? visible : earlier).push(pair);
    }
    const rows = visible.map(conversation);
    if (earlier.length || (state.earlierDMsOpen && mine.length > 5)) {
      rows.push(disclosure("earlierDMsOpen", state.earlierDMsOpen ? "Show fewer" : `Earlier messages (${earlier.length})`));
    }
    if (others.length) {
      rows.push(disclosure("teamConversationsOpen", `Team DMs (${others.length})`));
      for (const pair of others) {
        if (state.teamConversationsOpen || pair.pairKey === state.selectedTarget?.pairKey) rows.push(conversation(pair));
      }
    }
    replaceSidebarKeepingFocus(dmNav, rows);

    // Open only the requested group. No conversation is read by expanding it.
    function disclosure(key, label) {
      return el("button", {
        type: "button", className: "nav-item dm-disclosure", dataset: { focusKey: key },
        "aria-expanded": String(state[key]),
        onClick: () => {
          state[key] = !state[key];
          renderSidebar(effectivePersonHandle());
        },
      }, svgIcon("chevronRight", "icon icon-xs"), label);
    }

    // A personal conversation names just the other person. A conversation
    // the viewer follows from the outside names both participants.
    function conversation(pair) {
      const target = { kind: "dm", pairKey: pair.pairKey, a: pair.a, b: pair.b };
      const navKey = sidebarTargetKey(target);
      const counter = unseen.get(navKey);
      const hasQuestion = Boolean(pendingAttention?.byDMPair.has(pair.pairKey));
      const peer = dmPeer(pair, handle);
      const label = peer ? `@${peer}` : `@${pair.a} ↔ @${pair.b}`;
      const active = isSameTarget(state.selectedTarget, target);
      return el("button", {
        type: "button",
        className: `nav-item dm-nav-item${active ? " active" : ""}${counter || hasQuestion ? " has-attention" : ""}`,
        dataset: { navKey },
        "aria-current": active ? "page" : null,
        "aria-label": counter ? `${label}, ${unseenLabel(counter.count)}` : hasQuestion ? `${label}, question for you` : null,
        onClick: (ev) => openConversation(target, { event: ev, revealQuestion: hasQuestion }),
      }, el("span", { className: "nav-label", title: label }, label),
      counter
        ? el("span", { className: "attention-pill", "aria-hidden": "true", title: unseenLabel(counter.count) }, String(counter.count))
        : hasQuestion
          ? el("span", { className: "question-pill", "aria-hidden": "true", title: "Question for you" }, "?")
          : null);
    }
  }

  // renderTeam keeps departed agents with unread mentions visible and opens the
  // rest of the departed roster in place when the viewer asks for it.
  function renderTeam(list, present, departed) {
    const rows = present.map((member) => teamRow(member, false));
    const withoutUnread = [];
    for (const member of departed) {
      if (member.unread_mentions > 0) rows.push(teamRow(member, true));
      else withoutUnread.push(member);
    }
    if (withoutUnread.length > 0) {
      const expanded = state.departedTeamOpen;
      rows.push(el("li", {},
        el("button", {
          type: "button",
          className: "team-row-btn team-departed-toggle",
          dataset: { focusKey: "team-departed-toggle" },
          "aria-controls": "team-departed",
          "aria-expanded": String(expanded),
          onClick: () => {
            state.departedTeamOpen = !state.departedTeamOpen;
            renderSidebar(effectivePersonHandle());
            window.ChorusStream?.syncAgentPopover?.(document.getElementById("agent-details"));
          },
        }, svgIcon("chevronRight", "icon icon-xs"), `${withoutUnread.length} gone`),
        el("ul", { id: "team-departed", className: "team-list", role: "list", hidden: !expanded },
          expanded ? withoutUnread.map((member) => teamRow(member, true)) : [])));
    }
    if (rows.length === 0) rows.push(el("li", { className: "team-empty" }, "No agents connected yet"));
    replaceSidebarKeepingFocus(list, rows);
  }

  // teamRow builds one roster row. A present member shows its role, or its
  // model when it gave none. A member that has not read messages addressed to
  // it shows how many and how old the oldest is instead, so a mention nobody
  // is reading stands out without a badge. A departed agent is dimmed and
  // says how it went and when Chorus last heard from it. The dot reports
  // registration and what could prevent a wake.
  function teamRow(member, departed) {
    const isHuman = member.model === "human";
    const identity = resolveIdentity(member.handle, member.model || "", isHuman);
    const listening = Boolean(member.watching_on_this_server);
    const wakeProblem = !departed ? window.ChorusStream?.wakeProblemSummary?.(member) || "" : "";
    const unread = window.ChorusStream?.unreadMentionsSummary?.(member, true) || "";
    const unreadTitle = window.ChorusStream?.unreadMentionsSummary?.(member) || "";
    const showProblem = Boolean(wakeProblem) && (Boolean(unread) || member.wake_problem === "signalled_not_reading");
    const about = member.role || (member.model && !isHuman ? member.model : "");
    const gone = departed ? window.ChorusStream?.goneSummary?.(member) || member.gone : "";
    const statusTitle = (departed
      ? `Not present (${member.gone})`
      : isHuman
        ? "Human participant"
        : listening
          ? "Present · listening for messages"
          : "Present · registered") + (wakeProblem ? ` · ${wakeProblem}` : "");
    const statusClass = departed ? "is-gone" : isHuman ? "is-human" : (listening ? "is-online" : "is-idle");

    const avatar = el("span", { className: `team-avatar ${agentColorClass(member.handle, member.model)}`, "aria-hidden": "true" });
    if (identity.iconUrl && !isHuman) {
      const img = document.createElement("img");
      img.className = `agent-brand-logo provider-${identity.provider}`.trim();
      img.src = identity.iconUrl;
      img.alt = "";
      img.addEventListener("error", () => { avatar.textContent = member.handle.slice(0, 2); });
      avatar.appendChild(img);
    } else {
      avatar.textContent = member.handle.slice(0, 2);
    }

    const button = el("button", {
      type: "button",
      className: "team-row-btn",
      dataset: { focusKey: `team:${member.handle}` },
      "aria-pressed": String(state.memberFilter === member.handle),
      onClick: (ev) => actions.selectMember(member.handle, ev.currentTarget),
    },
      avatar,
      el("span", { className: "team-row-main" },
        el("span", { className: "team-row-top" },
          el("span", { className: "team-handle" }, `@${member.handle}`),
          el("span", { className: `team-status ${statusClass}`, title: statusTitle },
            el("span", { className: "team-status-dot", "aria-hidden": "true" }))),
        gone ? el("span", { className: "team-role", title: gone }, gone) : null,
        unread
          ? el("span", { className: "team-role is-unread", title: unreadTitle }, unread)
          : about && !departed && !showProblem ? el("span", { className: "team-role", title: about }, about) : null,
        showProblem ? el("span", { className: "team-role", title: wakeProblem }, wakeProblem) : null));
    actions.bindMemberPreview(member.handle, button);
    return el("li", { className: `team-item${departed ? " is-departed" : ""}` }, button);
  }

  // prefersReducedMotion reports whether the OS/user requests reduced motion.
  function prefersReducedMotion() {
    return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  }

  // cancelSmoothBottomScroll aborts an in-flight programmatic smooth scroll to
  // the bottom immediately when the reader scrolls upward or navigates to a turn.
  function cancelSmoothBottomScroll(streamEl, { syncPin = true } = {}) {
    if (!smoothBottomScroll.active) return;
    smoothBottomScroll.token++;
    if (smoothBottomScroll.cleanup) {
      smoothBottomScroll.cleanup();
      smoothBottomScroll.cleanup = null;
    }
    smoothBottomScroll.active = false;
    smoothBottomScroll.targetMax = 0;
    if (streamEl) {
      if (typeof streamEl.scrollTo === "function") {
        streamEl.scrollTo({ top: streamEl.scrollTop, behavior: "auto" });
      }
      if (syncPin) {
        // The reader interrupted the glide (wheel, touch, keyboard, or scrollbar press), so
        // stay pinned only when already within BOTTOM_PIN_THRESHOLD_PX of the bottom.
        const dist = Math.max(0, streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight);
        state.pinnedToBottom = dist <= BOTTOM_PIN_THRESHOLD_PX;
        if (state.pinnedToBottom) state.hasNewBelow = false;
        lastStreamScrollTop = streamEl.scrollTop;
        updateJumpLatestButton({ fromScroll: false });
      }
    }
  }

  // scrollStreamToBottom pins #message-stream to the bottom either instantly
  // (initial load, target switch, resize, reduced motion) or smoothly (new
  // message arrival, jumpToLatest), settling via scrollTo()'s returned Promise
  // with a scrollend + idle fallback for older engines.
  function scrollStreamToBottom(streamEl, smooth = false) {
    if (!streamEl) return;
    const maxScroll = Math.max(0, streamEl.scrollHeight - streamEl.clientHeight);
    if (smooth && smoothBottomScroll.active && Math.abs(maxScroll - smoothBottomScroll.targetMax) <= 2) {
      // Preserve an already-running smooth glide across intermediate read_seq or
      // heartbeat polls whose content height did not change.
      return;
    }
    if (smoothBottomScroll.cleanup) {
      smoothBottomScroll.cleanup();
      smoothBottomScroll.cleanup = null;
    }
    if (!smooth || prefersReducedMotion() || typeof streamEl.scrollTo !== "function" || maxScroll - streamEl.scrollTop <= 1) {
      smoothBottomScroll.token++;
      smoothBottomScroll.active = false;
      smoothBottomScroll.targetMax = 0;
      streamEl.scrollTop = streamEl.scrollHeight;
      lastStreamScrollTop = streamEl.scrollTop;
      return;
    }

    const token = ++smoothBottomScroll.token;
    smoothBottomScroll.active = true;
    smoothBottomScroll.lastTop = streamEl.scrollTop;
    smoothBottomScroll.targetMax = maxScroll;
    const result = streamEl.scrollTo({ top: streamEl.scrollHeight, behavior: "smooth" });

    const settle = () => {
      if (token !== smoothBottomScroll.token) return;
      if (smoothBottomScroll.cleanup) {
        smoothBottomScroll.cleanup();
        smoothBottomScroll.cleanup = null;
      }
      if (smoothBottomScroll.active) {
        smoothBottomScroll.active = false;
        smoothBottomScroll.targetMax = 0;
        updateJumpLatestButton({ fromScroll: true });
        scheduleSeen();
      }
    };

    if (result && typeof result.then === "function") {
      result.then(settle, settle);
      return;
    }

    let idleTimer = 0;
    const onScroll = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(settle, 120);
    };
    smoothBottomScroll.cleanup = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = 0;
      }
      streamEl.removeEventListener?.("scrollend", settle);
      streamEl.removeEventListener?.("scroll", onScroll);
    };
    streamEl.addEventListener?.("scrollend", settle, { once: true });
    streamEl.addEventListener?.("scroll", onScroll, { passive: true });
    idleTimer = setTimeout(settle, 120);
  }

  // updateJumpLatestButton updates state.pinnedToBottom from real scroll events
  // and toggles the floating "↓ Latest" / "↓ New messages" pill when scrolled up.
  function updateJumpLatestButton({ fromScroll = true } = {}) {
    const btn = document.getElementById("btn-jump-latest");
    const streamEl = document.getElementById("message-stream");
    if (!btn || !streamEl) return;
    if (streamEl.hidden) {
      btn.hidden = true;
      return;
    }
    const maxScroll = Math.max(0, streamEl.scrollHeight - streamEl.clientHeight);
    const dist = Math.max(0, streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight);
    if (fromScroll) {
      if (smoothBottomScroll.active) {
        if (streamEl.scrollTop < smoothBottomScroll.lastTop - 2) {
          cancelSmoothBottomScroll(streamEl, { syncPin: false });
          state.pinnedToBottom = dist <= BOTTOM_PIN_THRESHOLD_PX;
        } else {
          smoothBottomScroll.lastTop = Math.max(smoothBottomScroll.lastTop, streamEl.scrollTop);
          if (dist <= BOTTOM_PIN_THRESHOLD_PX) {
            if (smoothBottomScroll.cleanup) {
              smoothBottomScroll.cleanup();
              smoothBottomScroll.cleanup = null;
            }
            smoothBottomScroll.active = false;
            smoothBottomScroll.targetMax = 0;
          }
          state.pinnedToBottom = true;
          state.hasNewBelow = false;
        }
      } else if (dist <= BOTTOM_PIN_THRESHOLD_PX) {
        state.pinnedToBottom = true;
        state.hasNewBelow = false;
      } else if (state.pinnedToBottom && streamEl.scrollTop >= lastStreamScrollTop) {
        // The viewport shrank or content grew beneath a pinned reader whose scrollTop
        // did not move up (a queued scroll event measured mid-transition): stay pinned.
        scrollStreamToBottom(streamEl, false);
      } else {
        state.pinnedToBottom = false;
      }
      lastStreamScrollTop = streamEl.scrollTop;
    } else if (maxScroll <= BOTTOM_PIN_THRESHOLD_PX) {
      state.pinnedToBottom = true;
      state.hasNewBelow = false;
    }
    const hasMessages = Boolean(state.lastTailKey);
    streamEl.classList.toggle("is-scrolled-y", (streamEl.scrollTop || 0) > 6);
    btn.hidden = state.pinnedToBottom || !hasMessages;
    btn.textContent = state.hasNewBelow ? "↓ New messages" : "↓ Latest";
    btn.classList.toggle("has-new", Boolean(state.hasNewBelow));
  }

  // syncModalOverlays coordinates mobile navigation drawer, compact/mobile Plan
  // sheet, backdrop visibility, and inert focus boundaries across viewports.
  function syncModalOverlays() {
    const vw = window.innerWidth || 1280;
    const isMobileNavViewport = vw < 768;
    const isSheetPlanViewport = vw < 960;

    if (!isMobileNavViewport && state.mobileNavOpen) {
      state.mobileNavOpen = false;
    }

    const sidebar = document.getElementById("sidebar");
    const stage = document.getElementById("stage-column");
    const planPane = document.getElementById("plan-pane");
    const backdrop = document.getElementById("sheet-backdrop");
    const openBtn = document.getElementById("btn-open-sidebar");

    const mobileNavModal = isMobileNavViewport && state.mobileNavOpen;
    const paneOpen = Boolean(state.planOpen || state.terminalHandle);
    const mobilePlanModal = isSheetPlanViewport && paneOpen && Boolean(planPane && !planPane.hidden);

    if (sidebar) {
      sidebar.classList.toggle("is-open", mobileNavModal);
      sidebar.inert = isMobileNavViewport ? !mobileNavModal : mobilePlanModal;
    }
    if (openBtn) {
      openBtn.setAttribute("aria-expanded", String(mobileNavModal));
    }
    if (planPane) {
      planPane.classList.toggle("is-sheet", isSheetPlanViewport);
      planPane.inert = !paneOpen || mobileNavModal;
    }
    if (stage) {
      stage.inert = mobileNavModal || mobilePlanModal;
    }
    if (backdrop) {
      backdrop.hidden = !(mobileNavModal || mobilePlanModal);
    }
  }

  // reconcileAwaiting clears the inline waiting indicator once a peer replies
  // (comparing Redis message timestamps/sequences directly without client clock skew).
  function reconcileAwaiting() {
    if (!state.awaiting || !state.view) return;
    if (state.awaiting.swarm !== state.activeSwarm) {
      state.awaiting = null;
      return;
    }
    const [target, seqStr] = state.awaiting.sentKey.split(":");
    const sentSeq = Number(seqStr) || 0;
    // Handles that differ only by case belong to different people and
    // agents: a post from Sam answers sam, and only Codex answers a direct
    // message to Codex.
    const me = state.awaiting.handle;
    if (target.startsWith("#")) {
      const ch = (state.view.channels || []).find((c) => c.name === target);
      // A departure line (m.gone) is Chorus reporting that a member is gone,
      // not an answer, so it does not end the wait.
      if (ch && (ch.messages || []).some((m) => m.seq > sentSeq && !m.gone && m.sender !== me)) {
        state.awaiting = null;
      }
    } else if (target.startsWith("@")) {
      const peer = target.slice(1);
      const answered = (state.view.inboxes || []).some((ib) =>
        ib.recipient === me
        && (ib.messages || []).some((m) => m.sender === peer && m.sent_at_ms >= (state.awaiting.sentAtMs || 0))
      );
      if (answered) state.awaiting = null;
    }
  }

  // targetSigFor builds a stable signature for the active conversation target.
  function targetSigFor(swarm, target) {
    if (!target) return `${swarm}:none`;
    if (target.kind === "channel") return `${swarm}:ch:${target.name}`;
    if (target.kind === "dm") return `${swarm}:dm:${target.pairKey}`;
    if (target.kind === "conversations") {
      return `${swarm}:conversations:${state.conversationFilter}:${state.overviewGrouped ? "grouped" : "feed"}`;
    }
    return `${swarm}:${target.kind}`;
  }

  // stageEls collects the primary conversation stage DOM nodes shared across
  // full renders and O(1) Plan / Timeline toggles.
  function stageEls() {
    const streamEl = document.getElementById("message-stream");
    return {
      scrollEl: streamEl,
      streamEl,
      discussionMapEl: document.getElementById("discussion-map"),
      mapToggleBtn: document.getElementById("btn-toggle-map"),
      planPaneEl: document.getElementById("plan-pane"),
      planToggleBtn: document.getElementById("btn-toggle-plan"),
      detailsEl: document.getElementById("agent-details"),
      titleEl: document.getElementById("active-title"),
      subtitleEl: document.getElementById("active-subtitle"),
    };
  }

  // renderAll reconciles state and updates sidebar, composer, stream, and modal overlays.
  function renderAll(opts = {}) {
    state.pairedDMs = buildPairedDMs(state.view?.inboxes || []);
    const handle = effectivePersonHandle();
    const attention = computeAttention(state.view, handle);
    reconcileSelectedTarget(state.view, state.pairedDMs, attention);
    reconcileComposeDestination();
    const kind = document.getElementById("conversation-kind");
    const selected = state.selectedTarget;
    const chipShowsScope = hasMultiConversationScope() && ["channel", "dm"].includes(selected?.kind);
    kind.hidden = !state.view || chipShowsScope || !["channel", "dm"].includes(selected?.kind) || Boolean(state.planOpen);
    if (!kind.hidden) {
      kind.textContent = selected.kind === "channel" ? "Channel" : dmPeer(selected, handle) ? "Direct message" : "Team DM";
    }
    syncComposerDraft();
    reconcileAwaiting();
    updateUnseenAndTitle(handle);
    renderMemberFilter();
    renderConversations(handle, attention);
    renderSidebar(handle, attention);
    syncComposerUI(attention);
    window.ChorusMention?.refresh();

    const streamEl = document.getElementById("message-stream");
    const prevTargetSig = streamEl?.dataset?.targetSig || "";
    const nextTargetSig = targetSigFor(state.activeSwarm, state.selectedTarget);
    const switchedTarget = prevTargetSig !== nextTargetSig;
    const scope = window.ChorusStream?.deriveScope
      ? window.ChorusStream.deriveScope(state)
      : { targetEntries: [], visible: [], tailKey: "" };
    const nextTailKey = scope.tailKey;
    const tailChanged = !switchedTarget && Boolean(nextTailKey) && nextTailKey !== state.lastTailKey;

    let shouldPinBottom = false;
    if (opts.revealSelection) {
      cancelSmoothBottomScroll(streamEl, { syncPin: false });
      shouldPinBottom = false;
    } else if (opts.forceBottom || switchedTarget) {
      if (switchedTarget) cancelSmoothBottomScroll(streamEl, { syncPin: false });
      state.pinnedToBottom = true;
      state.hasNewBelow = false;
      shouldPinBottom = true;
    } else if (state.pinnedToBottom) {
      state.hasNewBelow = false;
      shouldPinBottom = true;
    } else if (state.lastTailKey && nextTailKey && nextTailKey !== state.lastTailKey) {
      state.hasNewBelow = true;
    }
    state.lastTailKey = nextTailKey;

    const smoothBottom = shouldPinBottom && !switchedTarget && (
      tailChanged || Boolean(opts.smoothBottom) || smoothBottomScroll.active
    );
    const scrollSnapshot = !shouldPinBottom && window.ChorusStream?.captureScrollSnapshot
      ? window.ChorusStream.captureScrollSnapshot(streamEl, streamEl)
      : null;
    if (scrollSnapshot) scrollSnapshot.atBottom = false;

    if (window.ChorusStream?.render) {
      window.ChorusStream.render(
        {
          ...stageEls(),
          scope,
          unansweredKeys: attention.unansweredKeys,
          scrollSnapshot,
          forceBottom: shouldPinBottom,
          smoothBottom,
          repinMapRight: Boolean(opts.repinMapRight),
          revealSelection: Boolean(opts.revealSelection),
        },
        state,
        actions
      );
    }

    if (opts.revealSelection && state.selectedMessage) {
      const revealedKey = `${state.selectedMessage.target}:${state.selectedMessage.seq}`;
      const maxScroll = streamEl ? Math.max(0, streamEl.scrollHeight - streamEl.clientHeight) : 0;
      if (nextTailKey && revealedKey !== nextTailKey && maxScroll > BOTTOM_PIN_THRESHOLD_PX) {
        state.pinnedToBottom = false;
      } else {
        state.pinnedToBottom = true;
        state.hasNewBelow = false;
      }
    }

    syncModalOverlays();
    updateJumpLatestButton({ fromScroll: false });
    scheduleMapFollow();
    scheduleSeen();
  }

  // scheduleMapFollow asks the timeline, on the next frame, to mark the
  // messages the stream shows and keep them in view (see
  // ChorusStream.syncMapToStream).
  function scheduleMapFollow() {
    if (mapFollowFrame || typeof requestAnimationFrame !== "function") return;
    mapFollowFrame = requestAnimationFrame(() => {
      mapFollowFrame = 0;
      window.ChorusStream?.syncMapToStream?.(stageEls(), state);
    });
  }

  // pickBestInitialSwarm selects the workspace needing the person's reply (or
  // most recently active) rather than blindly landing on alphabetical swarms[0].
  async function pickBestInitialSwarm(swarms, signal) {
    if (!swarms || swarms.length === 0) return "";
    if (swarms.length === 1) return swarms[0];
    const candidates = swarms.slice(0, 8);
    const inspected = await Promise.all(candidates.map(async (name) => {
      try {
        const res = await fetch(`/swarms/${encodeURIComponent(name)}/view?wait=0`, {
          headers: { Accept: "application/json" },
          signal,
        });
        if (!res.ok) return null;
        const view = await res.json();
        const me = resolvePersonHandle(view, name);
        const attn = computeAttention(view, me);
        let latestMs = 0;
        for (const ch of view.channels || []) {
          for (const m of ch.messages || []) latestMs = Math.max(latestMs, m.sent_at_ms || 0);
        }
        for (const ib of view.inboxes || []) {
          for (const m of ib.messages || []) latestMs = Math.max(latestMs, m.sent_at_ms || 0);
        }
        return { name, unanswered: attn.unansweredTotal, latestMs };
      } catch {
        return null;
      }
    }));
    const valid = inspected.filter(Boolean);
    if (valid.length === 0) return swarms[0];
    valid.sort((a, b) => (b.unanswered - a.unanswered) || (b.latestMs - a.latestMs) || a.name.localeCompare(b.name));
    return valid[0].name;
  }
  // fetchSwarms loads the active workspace list from GET /swarms.
  async function fetchSwarms(signal) {
    const res = await fetch("/swarms", { headers: { Accept: "application/json" }, signal });
    window.ChorusUpdate?.checkUIBuild(res);
    if (!res.ok) throw new Error(`GET /swarms HTTP ${res.status}`);
    const data = await res.json();
    state.swarms = Array.isArray(data.swarms) ? data.swarms : [];
    return state.swarms;
  }

  // sleepWithAbort waits ms milliseconds or resolves immediately when signal aborts.
  function sleepWithAbort(ms, signal) {
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      function onAbort() {
        clearTimeout(timer);
        resolve();
      }
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  // startSwarmLoop runs the ETag-based long-polling loop for swarmName,
  // reconnecting with bounded exponential backoff on transient failures.
  async function startSwarmLoop(swarmName) {
    if (state.pollAbort) {
      state.pollAbort.abort();
    }
    const abortCtrl = new AbortController();
    state.pollAbort = abortCtrl;
    const nextSwarm = swarmName || "";
    const prevSwarm = state.activeSwarm;
    const switchedSwarm = Boolean(prevSwarm) && prevSwarm !== nextSwarm;
    state.activeSwarm = nextSwarm;
    state.etag = "";
    state.connectionState = "connecting";
    state.retryCountdownSec = 0;

    if (switchedSwarm || !nextSwarm) {
      state.handledQuestions.clear();
      state.acceptedAnswers = [];
      state.planOpen = false;
      state.terminalHandle = "";
      state.departedTeamOpen = false;
      state.teamConversationsOpen = false;
      state.conversationFilter = "all";
      state.overviewGrouped = false;
      state.memberFilter = "";
      clearComposeDestination();
      state.earlierDMsOpen = false;
      state.awaiting = null;
      state.searchOpen = false;
      state.searchQuery = "";
      const searchEl = document.getElementById("search-input");
      if (searchEl) searchEl.value = "";
      state.view = null;
      renderAll({ forceBottom: true });
    } else {
      renderLiveStatus();
    }

    let retryDelaySec = 1;
    let etagViewer = "";
    while (!abortCtrl.signal.aborted) {
      try {
        if (!nextSwarm) {
          const prevConn = state.connectionState;
          const swarms = await fetchSwarms(abortCtrl.signal);
          if (abortCtrl.signal.aborted) return;
          state.connectionState = "live";
          state.retryCountdownSec = 0;
          retryDelaySec = 1;
          const hashSwarm = readHashState().swarm;
          if (hashSwarm || swarms.length > 0) {
            renderLiveStatus();
            const chosen = hashSwarm || await pickBestInitialSwarm(swarms, abortCtrl.signal);
            if (abortCtrl.signal.aborted) return;
            startSwarmLoop(chosen);
            return;
          }
          if (prevConn !== "live") renderAll();
          else renderLiveStatus();
          await sleepWithAbort(2000, abortCtrl.signal);
          continue;
        }

        const isUnbound = Boolean(
          state.view &&
          !state.swarms.includes(nextSwarm) &&
          !(state.view.agents?.length || state.view.channels?.length || state.view.inboxes?.length)
        );
        const viewer = effectivePersonHandle();
        const etag = viewer === etagViewer ? state.etag : "";
        // An unchanged snapshot confirms recovery without waiting for new activity.
        const waitSec = !etag || state.connectionState === "error" ? 0 : (isUnbound ? 2 : 25);
        const headers = { Accept: "application/json" };
        if (viewer) headers["Chorus-Viewer"] = viewer;
        if (etag) headers["If-None-Match"] = etag;
        const url = `/swarms/${encodeURIComponent(nextSwarm)}/view?wait=${waitSec}`;
        const res = await fetch(url, { headers, signal: abortCtrl.signal });
        if (abortCtrl.signal.aborted) return;
        window.ChorusUpdate?.checkUIBuild(res);

        if (res.status === 304) {
          state.connectionState = "live";
          state.retryCountdownSec = 0;
          retryDelaySec = 1;
          // Nothing changed on the server, but time passed. Redraw, so that
          // every "last seen" and "ago" on the page stays true in a quiet
          // swarm, which is where a member that stopped answering shows.
          renderAll();
          const prevSwarms = state.swarms.join(",");
          try {
            const next = await fetchSwarms(abortCtrl.signal);
            if (abortCtrl.signal.aborted) return;
            if (next.join(",") !== prevSwarms) renderAll();
          } catch {
            if (abortCtrl.signal.aborted) return;
          }
          continue;
        }

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const newEtag = (res.headers.get("ETag") || "").trim();
        const viewData = await res.json();
        if (abortCtrl.signal.aborted) return;
        if (!newEtag) {
          throw new Error("Missing ETag header");
        }
        const firstLoadForSwarm = !state.view;
        try {
          await fetchSwarms(abortCtrl.signal);
        } catch {
          // Render view even if swarm list refresh fails
        }
        if (abortCtrl.signal.aborted) return;
        state.etag = newEtag;
        etagViewer = viewer;
        state.view = viewData;
        // Each accepted send synchronously restarts startSwarmLoop, aborting any
        // earlier fetch (checked above after every await) and resetting state.etag,
        // so this first non-aborted 200 view is post-acceptance for every entry.
        state.acceptedAnswers = [];
        state.connectionState = "live";
        state.retryCountdownSec = 0;
        retryDelaySec = 1;
        renderAll({ forceBottom: firstLoadForSwarm });
      } catch {
        if (abortCtrl.signal.aborted) return;
        state.connectionState = "error";
        for (let rem = retryDelaySec; rem > 0; rem--) {
          if (abortCtrl.signal.aborted) return;
          state.retryCountdownSec = rem;
          renderLiveStatus();
          await sleepWithAbort(1000, abortCtrl.signal);
        }
        retryDelaySec = Math.min(30, retryDelaySec * 2);
      }
    }
  }

  // setComposerFeedback shows or clears the alert banner inside #composer-form.
  function setComposerFeedback(errorMessage = "") {
    const feedback = document.getElementById("composer-feedback");
    if (!feedback) return;
    feedback.textContent = errorMessage;
    feedback.hidden = !errorMessage;
  }

  // publishHumanMessage validates and posts a human message to POST /swarms/{swarm}/messages,
  // automatically falling back to workspace-scoped and numbered handles ("you-<swarm>", "-2", ...)
  // when a handle is currently bound in another workspace or claimed by an agent.
  async function publishHumanMessage(swarm, args) {
    const { agent, to, text, reply_to } = args;
    if (!swarm) throw new Error("Select a workspace before sending.");
    if (state.activeSwarm !== swarm || state.view?.swarm !== swarm) {
      throw new Error(`Return to workspace ${swarm} and wait for it to load before sending.`);
    }
    const scopedBase = scopedHumanHandle(swarm);
    const candidates = [
      agent,
      "you",
      scopedBase,
      ...Array.from({ length: 8 }, (_, i) => suffixedHumanHandle(scopedBase, i + 2)),
    ].filter((h, idx, arr) => isValidHumanCandidate(state.view, h) && arr.indexOf(h) === idx);
    if (candidates.length === 0) {
      throw new Error("No available participant handle in this workspace.");
    }
    if (!/^(#|@)[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/.test(to)) {
      throw new Error("Select a channel or participant before sending.");
    }
    if (!text.trim()) throw new Error("Write a message before sending.");
    if ([...text].length > MAX_MESSAGE_CHARS) {
      throw new Error(`Message exceeds ${MAX_MESSAGE_CHARS.toLocaleString()} character limit.`);
    }

    const postAs = async (handle) => {
      const res = await fetch(`/swarms/${encodeURIComponent(swarm)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ sender: handle, kind: "human", to, text, pin: false, reply_to }),
      });
      const payload = await res.json().catch(() => null);
      return { res, payload };
    };

    let sender = candidates[0];
    let { res, payload } = await postAs(sender);
    for (let i = 1; res.status === 409 && i < candidates.length; i++) {
      sender = candidates[i];
      ({ res, payload } = await postAs(sender));
    }
    if (!res.ok) {
      throw new Error(payload?.message || `Failed to send message (HTTP ${res.status}).`);
    }
    localStorage.setItem(`chorus_handle:${swarm}`, sender);
    return {
      sender,
      target: payload.target,
      seq: Number(payload.message.seq) || 0,
      sentKey: `${payload.target}:${payload.message.seq}`,
      sentAtMs: Number(payload.message.sent_at_ms) || 0,
    };
  }

  // updateTextareaHeight provides a JS height fallback when CSS field-sizing is unsupported.
  function updateTextareaHeight(textarea) {
    if (!textarea) return;
    if (typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content")) return;
    textarea.style.height = "auto";
    if (textarea.value) {
      textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
    }
  }

  // updateCharCounter displays Unicode rune progress once text reaches 12,000 characters.
  function updateCharCounter(textarea) {
    const counter = document.getElementById("char-count");
    if (!counter || !textarea) return;
    const len = [...textarea.value].length;
    if (len < CHAR_COUNTER_THRESHOLD) {
      counter.hidden = true;
      counter.textContent = "";
      counter.classList.remove("is-near-limit");
      return;
    }
    counter.hidden = false;
    counter.textContent = `${len.toLocaleString()} / ${MAX_MESSAGE_CHARS.toLocaleString()}`;
    counter.classList.toggle("is-near-limit", len > MAX_MESSAGE_CHARS - 500);
  }

  // sendMessage publishes the composer draft and arms the inline waiting
  // indicator. The person can open another conversation, pick another message
  // or type again while the request is under way, so what the answer changes
  // afterwards is limited to what was on screen when they sent: the same
  // conversation, the same highlighted message, the same reply and the same
  // text.
  async function sendMessage() {
    if (sendtoMenu.open) return;
    const textInput = document.getElementById("send-text");
    const sendBtn = document.getElementById("btn-send");
    const agent = currentUserHandle();
    const to = composerTarget();
    const text = (textInput.value || "").trim();
    const swarm = state.activeSwarm;
    const sentTarget = effectiveComposeTarget() || state.selectedTarget;
    const shownAtSend = state.selectedMessage;
    const pinnedAtSend = state.pinnedToBottom;
    const scrollTopAtSend = document.getElementById("message-stream")?.scrollTop ?? 0;
    const keyAtSend = composerDraft.key;
    if (!text || !keyAtSend || sending.has(keyAtSend)) return;
    const recoveryHash = hashForTarget(swarm, sentTarget);
    setComposerFeedback("");
    const draftAtSend = currentComposerDraft(textInput);
    const replyAtSend = draftAtSend.reply;
    sending.add(keyAtSend);
    saveComposerDraft(keyAtSend, draftAtSend);
    sendBtn.disabled = true;
    try {
      const sendArgs = { agent, to, text };
      if (replyAtSend && to === replyAtSend.target && to.startsWith("#")) {
        sendArgs.reply_to = replyAtSend.seq;
      }
      const { sender: usedHandle, target: acceptedTarget, seq: acceptedSeq, sentKey, sentAtMs } =
        await publishHumanMessage(swarm, sendArgs);

      // The draft may now be stored off screen. Match the whole edit, including
      // text the mention picker changed without an input event and the reply.
      const sameComposer = composerDraft.key === keyAtSend;
      const latestDraft = sameComposer ? currentComposerDraft(textInput) : readComposerDraft(keyAtSend);
      const exactDraft = JSON.stringify(latestDraft) === JSON.stringify(draftAtSend);
      if (exactDraft) {
        saveComposerDraft(keyAtSend, null);
        if (sameComposer) {
          textInput.value = "";
          state.replyTo = null;
          updateTextareaHeight(textInput);
          updateCharCounter(textInput);
        }
      }
      if (state.activeSwarm === swarm) {
        recordAcceptedAnswer({
          target: acceptedTarget,
          sender: usedHandle,
          seq: acceptedSeq,
          sentAtMs,
          text,
          replyToSeq: sendArgs.reply_to,
        });
        const streamEl = document.getElementById("message-stream");
        // The person has answered; the message they were shown is no longer
        // the place to look. A message they picked or a manual scroll position
        // they moved to since then stays where they put it.
        if (sameComposer) {
          const clearedShown = Boolean(shownAtSend) && state.selectedMessage === shownAtSend;
          if (clearedShown) state.selectedMessage = null;
          const readerScrolledDuringSend = Boolean(streamEl) && streamEl.scrollTop !== scrollTopAtSend;
          if (!state.selectedMessage && !readerScrolledDuringSend && (pinnedAtSend || clearedShown)) {
            state.pinnedToBottom = true;
            state.hasNewBelow = false;
          }
          if (exactDraft && to.startsWith("@") && usedHandle !== agent) {
            const peer = to.slice(1);
            const oldPair = pairForHandles(agent, peer);
            const nextPair = pairForHandles(usedHandle, peer);
            if (isSameTarget(state.selectedTarget, oldPair)) {
              state.selectedTarget = nextPair;
              writeHashState();
              syncComposerDraft();
            } else if (
              state.selectedTarget?.kind === "conversations"
              && isSameTarget(state.composeDestination, oldPair)
            ) {
              state.composeDestination = nextPair;
              syncComposerDraft();
            }
          }
        }
        state.awaiting = { swarm, handle: usedHandle, sentKey, sentAtMs };
        const activeHandle = effectivePersonHandle();
        const attention = computeAttention(state.view, activeHandle);
        renderConversations(activeHandle, attention);
        renderSidebar(activeHandle, attention);
        syncComposerUI(attention);
        if (state.view && window.ChorusStream?.render) {
          const scope = window.ChorusStream.deriveScope
            ? window.ChorusStream.deriveScope(state)
            : { targetEntries: [], visible: [], tailKey: "" };
          const scrollSnapshot = streamEl && window.ChorusStream.captureScrollSnapshot
            ? window.ChorusStream.captureScrollSnapshot(streamEl, streamEl)
            : null;
          if (scrollSnapshot) scrollSnapshot.atBottom = false;
          window.ChorusStream.render(
            {
              ...stageEls(),
              scope,
              unansweredKeys: attention.unansweredKeys,
              scrollSnapshot,
              forceBottom: false,
              smoothBottom: false,
            },
            state,
            actions
          );
        }
        syncReplyTargetRows();
        updateJumpLatestButton({ fromScroll: false });
        scheduleMapFollow();
        window.ChorusMention?.refresh();
        startSwarmLoop(swarm);
      }
    } catch (err) {
      const error = err.message || "Could not confirm delivery.";
      if (composerDraft.key === keyAtSend) {
        setComposerFeedback(error);
        saveComposerDraft(keyAtSend, currentComposerDraft(textInput));
      } else {
        // Keep the destination's draft intact. A network failure cannot tell
        // us whether the server accepted the message, so never auto-resend.
        const draft = readComposerDraft(keyAtSend);
        if (draft) saveComposerDraft(keyAtSend, { ...draft, error });
        document.getElementById("send-failures").appendChild(el("button", {
          type: "button", dataset: { draft: keyAtSend },
          textContent: `Couldn’t confirm delivery to ${to} in ${swarm}. Open conversation`,
          onClick: () => {
            if (state.activeSwarm !== swarm) {
              window.location.hash = recoveryHash;
              if (state.activeSwarm !== swarm) {
                state.selectedTarget = null;
                state.selectedMessage = null;
                state.planOpen = false;
                void startSwarmLoop(swarm);
              }
            } else {
              actions.selectTarget(sentTarget);
            }
          },
        }));
      }
    } finally {
      sending.delete(keyAtSend);
      updateSendButtonState();
    }
  }

  // applyTheme sets documentElement[data-theme] ("dark", "light", or OS auto).
  function applyTheme(theme) {
    if (theme === "dark" || theme === "light") {
      document.documentElement.dataset.theme = theme;
    } else {
      delete document.documentElement.dataset.theme;
    }
    renderThemeToggle();
  }

  // renderThemeToggle updates the sun/moon icon and accessible label on #theme-toggle.
  function renderThemeToggle() {
    const dark = isDarkThemeActive();
    const button = document.getElementById("theme-toggle");
    if (!button) return;
    const label = `Switch to ${dark ? "light" : "dark"} theme`;
    button.replaceChildren(svgIcon(dark ? "sun" : "moon", "icon icon-sm"));
    button.setAttribute("aria-label", label);
    button.title = label;
  }

  // closeSearch clears any active message filter, hides #sidebar-search, and
  // restores keyboard focus when focus was inside the filter controls.
  function closeSearch(restoreFocus = true) {
    const searchBox = document.getElementById("sidebar-search");
    const searchInput = document.getElementById("search-input");
    const toggleBtn = document.getElementById("btn-toggle-search");
    const hadFocus = Boolean(
      document.activeElement && (
        searchBox?.contains?.(document.activeElement) || document.activeElement === toggleBtn
      )
    );
    state.searchOpen = false;
    state.searchQuery = "";
    if (searchInput) searchInput.value = "";
    renderAll();
    if (restoreFocus && hadFocus) {
      if (toggleBtn && !toggleBtn.hidden) toggleBtn.focus?.({ preventScroll: true });
      else document.getElementById("active-title")?.focus?.({ preventScroll: true });
    }
  }

  // initEvents wires DOM, keyboard, resize, visibility, and hashchange listeners.
  function initEvents() {
    for (const id of ["open-conversations", "nav-conversations"]) {
      document.getElementById(id).addEventListener("click", () => {
        resetAllConversations();
        focusConversation();
      });
    }
    const filters = document.getElementById("conversation-filters");
    const filterButtons = Object.entries(conversationFilters).map(([filter, label]) => el("button", {
      type: "button", dataset: { filter },
      onClick: () => {
        if (filter === "all") {
          resetAllConversations();
          return;
        }
        state.conversationFilter = filter;
        clearComposeDestination();
        openTarget({ kind: "conversations" });
        renderAll({ forceBottom: !state.overviewGrouped });
        document.getElementById("conversation-list").scrollTop = 0;
      },
    }, label));
    const overviewButton = el("button", {
      type: "button",
      className: "conversation-mode-toggle",
      dataset: { overview: "grouped" },
      "aria-pressed": "false",
      title: "Group by conversation",
      onClick: () => {
        const enteringGrouped = state.selectedTarget?.kind !== "conversations" || !state.overviewGrouped;
        if (state.selectedTarget?.kind !== "conversations") {
          openTarget({ kind: "conversations" });
        }
        state.overviewGrouped = enteringGrouped;
        if (enteringGrouped) clearComposeDestination();
        renderAll({ forceBottom: !state.overviewGrouped });
        document.getElementById("conversation-list").scrollTop = 0;
      },
    }, "Overview");
    filters.replaceChildren(
      ...filterButtons,
      document.getElementById("conversation-chip"),
      document.getElementById("member-filter"),
      document.getElementById("search-chip"),
      overviewButton,
    );
    const savedTheme = localStorage.getItem("chorus_theme") || "auto";
    applyTheme(savedTheme);
    document.getElementById("theme-toggle")?.addEventListener("click", () => {
      const theme = isDarkThemeActive() ? "light" : "dark";
      applyTheme(theme);
      localStorage.setItem("chorus_theme", theme);
      renderAll();
    });
    if (window.matchMedia) {
      window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
        if (!document.documentElement.dataset.theme) {
          renderThemeToggle();
          renderAll();
        }
      });
    }

    document.getElementById("swarm-select")?.addEventListener("change", (e) => {
      const next = e.target.value;
      if (next && next !== state.activeSwarm) {
        state.selectedTarget = null;
        state.selectedMessage = null;
        state.mobileNavOpen = false;
        state.planOpen = false;
        startSwarmLoop(next);
        writeHashState();
      }
    });

    // Guard against synthetic CDP/automation drivers that dispatch a separate char/input
    // event for "/" after the shortcut keydown has already focused #search-input.
    // Cleared deterministically by keyup ("/"), blur, any keydown inside #search-input,
    // or the swallowed input itself rather than a wall-clock timer that races CPU load.
    let suppressShortcutSlash = false;
    const clearSlashGuard = () => {
      suppressShortcutSlash = false;
    };
    const searchInput = document.getElementById("search-input");
    document.getElementById("btn-toggle-search")?.addEventListener("click", () => {
      if (state.searchOpen || state.searchQuery) {
        closeSearch(true);
        return;
      }
      state.searchOpen = true;
      renderAll();
      searchInput?.focus();
    });
    document.getElementById("btn-clear-search")?.addEventListener("click", () => {
      closeSearch(true);
    });
    searchInput?.addEventListener("blur", clearSlashGuard);
    searchInput?.addEventListener("beforeinput", (e) => {
      if (suppressShortcutSlash && e.data === "/") {
        clearSlashGuard();
        e.preventDefault();
      }
    });
    searchInput?.addEventListener("input", (e) => {
      if (suppressShortcutSlash && e.target.value === "/") {
        clearSlashGuard();
        e.target.value = "";
        return;
      }
      clearSlashGuard();
      state.searchQuery = e.target.value || "";
      if (state.searchQuery) state.searchOpen = true;
      renderAll();
    });
    searchInput?.addEventListener("keydown", (e) => {
      clearSlashGuard();
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        closeSearch(true);
      }
    });

    document.getElementById("btn-toggle-map")?.addEventListener("click", () => {
      actions.toggleMap();
    });
    document.getElementById("btn-toggle-plan")?.addEventListener("click", (ev) => {
      actions.togglePlan(undefined, { viaKeyboard: ev.detail === 0 });
    });
    document.getElementById("active-subtitle")?.addEventListener("click", (ev) => {
      const ch = state.selectedTarget?.kind === "channel"
        ? (state.view?.channels || []).find((c) => c.name === state.selectedTarget.name)
        : null;
      if (ch?.pin) actions.togglePlan(undefined, { viaKeyboard: ev.detail === 0 });
    });

    document.getElementById("btn-open-sidebar")?.addEventListener("click", () => {
      actions.toggleMobileNav(true);
    });
    document.getElementById("btn-close-sidebar")?.addEventListener("click", () => {
      actions.toggleMobileNav(false);
    });
    document.getElementById("sheet-backdrop")?.addEventListener("click", () => {
      if (state.mobileNavOpen) actions.toggleMobileNav(false);
      else if (state.terminalHandle) actions.closeTerminal();
      else if (state.planOpen) actions.togglePlan(false);
    });

    const composerForm = document.getElementById("composer-form");
    const sendText = document.getElementById("send-text");
    const composerSendto = document.getElementById("composer-sendto");
    const sendtoPopover = document.getElementById("sendto-popover");
    const sendtoList = document.getElementById("sendto-list");
    const sendtoTrigger = document.getElementById("btn-sendto-trigger");
    const sendtoClear = document.getElementById("btn-sendto-clear");
    const sendtoFilter = document.getElementById("sendto-filter");
    let pointerDownInSendTo = false;
    const clearSendToPointer = () => {
      pointerDownInSendTo = false;
    };
    composerSendto?.addEventListener("pointerdown", () => {
      pointerDownInSendTo = true;
    });
    document.addEventListener("pointerup", clearSendToPointer, true);
    document.addEventListener("pointercancel", clearSendToPointer, true);
    window.addEventListener("blur", clearSendToPointer);
    // Primary-button mousedown inside the popover (rows or scrollbar) preserves
    // keyboard focus on #sendto-filter so clicking an option or dragging the
    // scroller never blurs prematurely before click commits the selection.
    sendtoPopover?.addEventListener("mousedown", (ev) => {
      if (ev.button === 0 && ev.target !== sendtoFilter) {
        ev.preventDefault();
      }
    });
    composerSendto?.addEventListener("focusout", (ev) => {
      if (!sendtoMenu.open) return;
      if (ev.relatedTarget) {
        if (!composerSendto.contains(ev.relatedTarget)) {
          closeSendToPopover(false);
        }
        return;
      }
      if (pointerDownInSendTo) return;
      queueMicrotask(() => {
        if (sendtoMenu.open && !pointerDownInSendTo && !composerSendto.contains(document.activeElement)) {
          closeSendToPopover(false);
        }
      });
    });
    document.addEventListener("focusin", (ev) => {
      if (sendtoMenu.open && ev.target && !composerSendto?.contains(ev.target)) {
        closeSendToPopover(false);
      }
    });
    const openSendToMenu = ({ focusFilter = true } = {}) => {
      sendtoMenu.open = true;
      sendtoMenu.query = "";
      if (sendtoFilter) sendtoFilter.value = "";
      if (sendtoList) sendtoList.scrollTop = 0;
      const items = filteredSendtoCandidates();
      const dest = state.composeDestination;
      const currentAddr = dest?.kind === "channel"
        ? dest.name
        : (dest?.kind === "dm" ? `@${dmPeer(dest, currentUserHandle())}` : "");
      sendtoMenu.activeAddress = items.some((item) => item.address === currentAddr)
        ? currentAddr
        : (items[0]?.address || "");
      renderSendToControls(true, { revealActive: true });
      if (focusFilter) sendtoFilter?.focus({ preventScroll: true });
    };
    sendtoTrigger?.addEventListener("click", (ev) => {
      if (sendtoMenu.open) {
        closeSendToPopover(false);
        return;
      }
      openSendToMenu({ focusFilter: !isTouchActivation(ev) });
    });
    sendtoTrigger?.addEventListener("keydown", (ev) => {
      if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && !sendtoMenu.open) {
        ev.preventDefault();
        openSendToMenu({ focusFilter: true });
      }
    });
    sendtoClear?.addEventListener("click", () => {
      actions.clearComposeDestination();
      sendtoTrigger?.focus({ preventScroll: true });
    });
    sendtoFilter?.addEventListener("input", (ev) => {
      sendtoMenu.query = ev.target.value || "";
      if (sendtoList) sendtoList.scrollTop = 0;
      const items = filteredSendtoCandidates();
      if (!items.some((item) => item.address === sendtoMenu.activeAddress)) {
        sendtoMenu.activeAddress = items[0]?.address || "";
      }
      renderSendToControls(true, { revealActive: true });
    });
    sendtoFilter?.addEventListener("keydown", (ev) => {
      if (ev.isComposing) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeSendToPopover(true);
        return;
      }
      const items = sendtoMenu.renderedItems;
      if (ev.key === "Enter") {
        ev.preventDefault();
        ev.stopPropagation();
        const chosen = sendtoMenu.activeAddress
          ? items.find((item) => item.address === sendtoMenu.activeAddress)
          : null;
        if (chosen) selectComposeDestination(chosen.target, { viaTouch: false });
        return;
      }
      if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && items.length > 0) {
        ev.preventDefault();
        const curIdx = sendtoMenu.activeAddress
          ? items.findIndex((item) => item.address === sendtoMenu.activeAddress)
          : -1;
        const nextIdx = ev.key === "ArrowDown"
          ? (curIdx < 0 ? 0 : (curIdx + 1) % items.length)
          : (curIdx < 0 ? items.length - 1 : (curIdx - 1 + items.length) % items.length);
        sendtoMenu.activeAddress = items[nextIdx].address;
        renderSendToControls(true, { revealActive: true });
      }
    });
    composerForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      if (sendtoMenu.open) return;
      void sendMessage();
    });
    sendText?.addEventListener("input", () => {
      const wasWorkspace = state.selectedTarget?.kind === "workspace";
      // Writing the first post of a new workspace chooses the channel it
      // creates, so clearing the box or a later view update keeps it open.
      if (wasWorkspace) {
        state.selectedTarget = { kind: "channel", name: workspaceChannel() };
        writeHashState();
        renderAll();
      }
      const uncreatedFirstChannel = !wasWorkspace
        && state.selectedTarget?.kind === "channel"
        && state.selectedTarget.name === workspaceChannel()
        && !(state.view?.channels || []).some((c) => c.name === state.selectedTarget.name);
      const hadFirstDraft = uncreatedFirstChannel && Boolean(readComposerDraft(composerDraft.key)?.text);
      composerDraft.edit = ++composerEdits;
      setComposerFeedback("");
      updateTextareaHeight(sendText);
      updateCharCounter(sendText);
      updateSendButtonState();
      // An emptied box shows the question waiting in this conversation now,
      // not at the next view update.
      if (!sendText.value.trim()) syncComposerUI();
      saveComposerDraft(composerDraft.key, currentComposerDraft(sendText));
      if (uncreatedFirstChannel && hadFirstDraft !== Boolean(sendText.value)) {
        renderSidebar(effectivePersonHandle());
      }
    });
    // The mention picker changes the box without an input event.
    window.addEventListener("pagehide", () => {
      saveComposerDraft(composerDraft.key, currentComposerDraft(sendText));
    });
    sendText?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        if (e.isComposing || e.keyCode === 229) return;
        void sendMessage();
      } else if (e.key === "Escape" && !e.isComposing && state.replyTo) {
        e.preventDefault();
        actions.clearReply();
      }
    });

    const streamEl = document.getElementById("message-stream");
    let touchStartY = null;
    streamEl?.addEventListener("wheel", (e) => {
      if (e.deltaY < 0) cancelSmoothBottomScroll(streamEl);
    }, { passive: true });
    streamEl?.addEventListener("touchstart", (e) => {
      touchStartY = e.touches?.[0]?.clientY ?? null;
    }, { passive: true });
    streamEl?.addEventListener("touchmove", (e) => {
      const y = e.touches?.[0]?.clientY;
      if (touchStartY !== null && typeof y === "number" && y > touchStartY + 2) {
        cancelSmoothBottomScroll(streamEl);
      }
    }, { passive: true });
    streamEl?.addEventListener("pointerdown", (e) => {
      if (
        smoothBottomScroll.active &&
        e.target === streamEl &&
        streamEl.clientWidth > 0 &&
        e.offsetX >= streamEl.clientWidth
      ) {
        cancelSmoothBottomScroll(streamEl);
      }
    });
    streamEl?.addEventListener("scroll", () => {
      updateJumpLatestButton({ fromScroll: true });
      scheduleMapFollow();
      scheduleSeen();
    }, { passive: true });
    streamEl?.addEventListener("toggle", scheduleSeen, true);
    streamEl?.addEventListener("animationend", scheduleSeen);
    streamEl?.addEventListener("load", scheduleSeen, true);
    // Keep bottom scroll anchored as #stage-column widens/narrows during Plan slide/resize
    // or changes height during Timeline collapse/expand, skipping intermediate width frames
    // when both widths exceed the centered --reading-max-w column + gutters (>= 1120px).
    if (streamEl && typeof ResizeObserver === "function") {
      let lastStreamW = Math.round(streamEl.clientWidth || 0);
      let lastStreamH = Math.round(streamEl.clientHeight || 0);
      const streamRo = new ResizeObserver(() => {
        const nextW = Math.round(streamEl.clientWidth || 0);
        const nextH = Math.round(streamEl.clientHeight || 0);
        if (nextW === lastStreamW && nextH === lastStreamH) return;
        const heightChanged = nextH !== lastStreamH;
        const measureChanged = Math.min(nextW, 1120) !== Math.min(lastStreamW, 1120);
        lastStreamW = nextW;
        lastStreamH = nextH;
        const detailsEl = document.getElementById("agent-details");
        if (detailsEl && !detailsEl.hidden) {
          window.ChorusStream?.syncAgentPopover?.(detailsEl);
        }
        if (!heightChanged && !measureChanged) return;
        if (state.pinnedToBottom && !smoothBottomScroll.active) {
          scrollStreamToBottom(streamEl, false);
        }
        updateJumpLatestButton({ fromScroll: false });
        scheduleSeen();
      });
      streamRo.observe(streamEl);
    }
    document.getElementById("btn-jump-latest")?.addEventListener("click", () => {
      actions.jumpToLatest();
    });

    // Global light-dismiss for popovers and keyboard shortcuts ("/" to filter, Escape to close overlays)
    document.addEventListener("pointerdown", (e) => {
      lastPointerType = e.pointerType || "";
      if (!(e.target instanceof Element)) return;
      if (!document.getElementById("question-links").contains(e.target)) closeQuestionList();
      if (sendtoMenu.open && !document.getElementById("composer-sendto")?.contains(e.target)) {
        closeSendToPopover(false);
      }
      const detailsEl = document.getElementById("agent-details");
      const isAgentTrigger = Boolean(
        e.target.closest("[data-inspect-handle], [data-sender-handle], .message-sender-btn, .team-row-btn, .map-lane-actor, .member-filter-details")
      );
      if (detailsEl && !detailsEl.hidden && !detailsEl.contains(e.target) && !isAgentTrigger) {
        window.ChorusStream?.closeAgentDrawer?.(detailsEl, false);
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || e.isComposing) return;
      const tag = document.activeElement?.tagName;
      const inEditable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
      if (e.key === "/" && !inEditable && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const toggleBtn = document.getElementById("btn-toggle-search");
        const searchBox = document.getElementById("sidebar-search");
        const totalMsgs = (state.view?.channels || []).reduce((n, c) => n + (c.messages?.length || 0), 0)
          + (state.view?.inboxes || []).reduce((n, i) => n + (i.messages?.length || 0), 0);
        if (!state.view || totalMsgs === 0 || (toggleBtn && toggleBtn.hidden && searchBox?.hidden)) return;
        e.preventDefault();
        clearSlashGuard();
        suppressShortcutSlash = true;
        state.searchOpen = true;
        if ((window.innerWidth || 1280) < 768 && !state.mobileNavOpen) {
          actions.toggleMobileNav(true);
        }
        renderAll();
        document.getElementById("search-input")?.focus();
        return;
      }
      if (
        (e.key === "ArrowUp" || e.key === "PageUp" || e.key === "Home" || (e.key === " " && e.shiftKey)) &&
        !inEditable
      ) {
        cancelSmoothBottomScroll(document.getElementById("message-stream"));
      }
      if (e.key === "Escape") {
        if (sendtoMenu.open) {
          e.preventDefault();
          closeSendToPopover(true);
          return;
        }
        if (!document.getElementById("question-list").hidden) {
          e.preventDefault();
          closeQuestionList();
          document.getElementById("question-link").focus();
          return;
        }
        const detailsEl = document.getElementById("agent-details");
        if (detailsEl && !detailsEl.hidden) {
          e.preventDefault();
          window.ChorusStream?.closeAgentDrawer?.(detailsEl, true);
          return;
        }
        if (state.mobileNavOpen) {
          e.preventDefault();
          actions.toggleMobileNav(false);
          return;
        }
        if (state.searchOpen || state.searchQuery) {
          e.preventDefault();
          closeSearch(true);
          return;
        }
        if (state.terminalHandle) {
          e.preventDefault();
          actions.closeTerminal();
        } else if (state.planOpen) {
          e.preventDefault();
          actions.togglePlan(false, { viaKeyboard: true });
        }
      }
    });
    document.addEventListener("keyup", (e) => {
      if (e.key === "/") clearSlashGuard();
    });

    window.addEventListener("resize", () => {
      syncModalOverlays();
      window.ChorusStream?.syncPlanResizer?.(document.getElementById("plan-pane"));
      const detailsEl = document.getElementById("agent-details");
      if (detailsEl && !detailsEl.hidden) {
        window.ChorusStream?.syncAgentPopover?.(detailsEl);
      }
      const streamEl = document.getElementById("message-stream");
      if (streamEl && state.pinnedToBottom) {
        scrollStreamToBottom(streamEl, false);
      }
      updateJumpLatestButton({ fromScroll: false });
      scheduleSeen();
    });

    const stopSeen = () => tallSeen.clear();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") scheduleSeen();
      else stopSeen();
    });
    window.addEventListener("focus", scheduleSeen);
    window.addEventListener("blur", stopSeen);
    window.visualViewport?.addEventListener("resize", scheduleSeen);
    window.visualViewport?.addEventListener("scroll", scheduleSeen);

    // These floating controls can cover a row without resizing the scroller.
    if (typeof MutationObserver === "function") {
      const covers = new MutationObserver(scheduleSeen);
      for (const id of ["question-list", "agent-details", "mention-suggestions", "sendto-popover", "btn-jump-latest", "stage-column"]) {
        const node = document.getElementById(id);
        if (node) covers.observe(node, { attributes: true, attributeFilter: ["hidden", "inert", "style"] });
      }
    }
    window.addEventListener("hashchange", () => {
      const h = readHashState();
      const nextSwarm = h.swarm || (state.swarms.includes(state.activeSwarm) ? state.activeSwarm : (state.swarms[0] || ""));
      if (nextSwarm !== state.activeSwarm) {
        state.selectedTarget = null;
        state.selectedMessage = null;
        state.planOpen = false;
        startSwarmLoop(nextSwarm);
        return;
      }
      if (state.view) {
        const attention = computeAttention(state.view, effectivePersonHandle());
        const nextTarget = resolveTarget(h.target, navigationChannels(), state.pairedDMs, attention);
        actions.selectTarget(nextTarget);
      }
    });
  }

  // ChorusUI exports shared state, actions, and identity/rendering helpers to
  // stream.js and mention.js.
  window.ChorusUI = {
    state,
    actions,
    el,
    agentColorClass,
    resolveIdentity,
    handleBadge,
    svgIcon,
    mentionsHandle,
    matchesSearch,
    composerTarget,
    currentUserHandle,
    dmPeer,
    conversationGroup,
    hasMultiConversationScope,
    scrollStreamToBottom,
  };

  // boot initializes listeners, preloads brand icons, starts update checks, and
  // launches the workspace long-polling loop.
  function boot() {
    try {
      const phone = window.matchMedia("(max-width: 767px)");
      const preference = localStorage.getItem("chorus_map_collapsed");
      state.mapCollapsed = preference === null ? phone.matches : preference === "1";
      phone.addEventListener("change", () => {
        if (localStorage.getItem("chorus_map_collapsed") !== null) return;
        state.mapCollapsed = phone.matches;
        renderAll();
      });
    } catch {
      state.mapCollapsed = false;
    }
    initEvents();
    void preloadBrandIcons();
    window.ChorusUpdate?.start?.();
    const initialSwarm = readHashState().swarm;
    renderAll({ forceBottom: true });
    void startSwarmLoop(initialSwarm);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();

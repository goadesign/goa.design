// Chorus Workspace Controller (State, ETag Long-Polling, Left Rail,
// Attention Routing, Plan Split Pane, and Context-Locked Composer).
(() => {
  "use strict";

  // ALL_MENTION matches @all as a standalone mention token.
  const ALL_MENTION = /(^|[^A-Za-z0-9_-])@all(?![A-Za-z0-9_-])/i;
  // SWARM_HASH_RE validates workspace identifiers in URL location hashes.
  const SWARM_HASH_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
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
  // composerEdits counts the person's typed edits of the message box. A send
  // that is answered late compares it with the count at send time, so it
  // never clears text typed since, even text equal to what was sent.
  let composerEdits = 0;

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
    selectedMessage: null, // null | { target, seq }
    planOpen: false,
    mapCollapsed: false,
    mobileNavOpen: false,
    searchOpen: false,
    searchQuery: "",
    replyTo: null, // null | { target, seq, sender, human, model, excerpt }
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
  // brand icon (Claude, OpenAI, Gemini, human, or generic) and presence status.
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

  // el constructs a DOM element with attributes, dataset fields, event listeners,
  // and text/Node children without using innerHTML.
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "className") {
        node.className = v;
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

  // handleAppearsInView reports whether handle participates in or is mentioned in view.
  function handleAppearsInView(view, handle) {
    if (!view || !handle) return false;
    const lower = handle.toLowerCase();
    if ((view.agents || []).some((a) => a.handle.toLowerCase() === lower)) return true;
    for (const ch of view.channels || []) {
      for (const m of ch.messages || []) {
        if (m.sender.toLowerCase() === lower || mentionsHandle(m, handle)) return true;
      }
    }
    for (const ib of view.inboxes || []) {
      if (ib.recipient.toLowerCase() === lower) return true;
      for (const m of ib.messages || []) {
        if (m.sender.toLowerCase() === lower || mentionsHandle(m, handle)) return true;
      }
    }
    return false;
  }

  // discoverViewHumanHandle finds the single or most-recent human participant in view.
  function discoverViewHumanHandle(view) {
    if (!view) return { count: 0, handle: "" };
    const seen = new Map();
    for (const a of view.agents || []) {
      if (a.model === "human" && isValidHumanCandidate(view, a.handle)) {
        seen.set(a.handle.toLowerCase(), { handle: a.handle, ts: (a.last_seen_unix || 0) * 1000 });
      }
    }
    for (const ch of view.channels || []) {
      for (const m of ch.messages || []) {
        if (m.human === true && isValidHumanCandidate(view, m.sender)) {
          const prev = seen.get(m.sender.toLowerCase());
          if (!prev || (m.sent_at_ms || 0) >= prev.ts) {
            seen.set(m.sender.toLowerCase(), { handle: m.sender, ts: m.sent_at_ms || 0 });
          }
        }
      }
    }
    for (const ib of view.inboxes || []) {
      for (const m of ib.messages || []) {
        if (m.human === true && isValidHumanCandidate(view, m.sender)) {
          const prev = seen.get(m.sender.toLowerCase());
          if (!prev || (m.sent_at_ms || 0) >= prev.ts) {
            seen.set(m.sender.toLowerCase(), { handle: m.sender, ts: m.sent_at_ms || 0 });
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
    pairs.sort((x, y) => x.pairKey.localeCompare(y.pairKey));
    return pairs;
  }

  // mentionsHandle reports whether message.text contains a standalone @handle mention.
  function mentionsHandle(message, handle) {
    if (!handle || !message?.text) return false;
    const needle = String(handle).toLowerCase();
    return [...String(message.text).matchAll(/(^|[^A-Za-z0-9_-])@([A-Za-z0-9][A-Za-z0-9_-]{0,31})(?![A-Za-z0-9_-])/g)]
      .some((m) => m[2].toLowerCase() === needle);
  }

  // matchesSearch reports whether message matches the active text/sender search query.
  function matchesSearch(target, message, query) {
    if (!query) return true;
    return `${target} @${message.sender} #${message.seq} ${message.text}`
      .toLowerCase()
      .includes(String(query).toLowerCase());
  }

  // messageAsksForReply distinguishes blocking questions, decision requests, and
  // direct messages from informational @mention status updates.
  function messageAsksForReply(target, text) {
    if (String(target || "").startsWith("@")) return true;
    const prose = String(text || "")
      .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, " ")
      .replace(/`[^`\n]+`/g, " ");
    if (prose.includes("?")) return true;
    return /\b(?:needs?\s+(?:your\s+)?(?:decision|input|approval|sign-?off|review)|blocking\s+on|blocked\s+on|please\s+(?:confirm|approve|choose|decide|advise|let\s+(?:me|us)\s+know)|waiting\s+(?:on|for)\s+@)/i.test(prose);
  }

  // computeAttention finds the newest unanswered message per conversation to
  // choose an initial view. It also supplies the tab count and inline reply cues.
  function computeAttention(view, me) {
    const byChannel = new Map();
    const byDMPair = new Map();
    const incoming = [];
    const unansweredKeys = new Set();
    if (!view || !me) {
      return { unansweredTotal: 0, byChannel, byDMPair, incoming, unansweredKeys };
    }
    let unansweredTotal = 0;
    const isMine = (m) => m.sender.toLowerCase() === me.toLowerCase();

    for (const ch of view.channels || []) {
      let lastMineSeq = 0;
      const ownSeqs = new Set();
      for (const m of ch.messages || []) {
        if (isMine(m)) {
          lastMineSeq = Math.max(lastMineSeq, m.seq);
          ownSeqs.add(m.seq);
        }
      }
      let newestUnansweredMs;
      for (const m of ch.messages || []) {
        // A departure line (m.gone) is addressed to nobody.
        if (isMine(m) || m.gone) continue;
        if (ch.pin && ch.pin.seq === m.seq) continue;
        const addressed = ownSeqs.has(m.reply_to) || ALL_MENTION.test(m.text)
          || mentionsHandle(m, me);
        if (!addressed) continue;
        const key = `${ch.name}:${m.seq}`;
        incoming.push({ target: ch.name, message: m });
        if (m.seq > lastMineSeq && messageAsksForReply(ch.name, m.text)) {
          unansweredKeys.add(key);
          unansweredTotal++;
          newestUnansweredMs = Math.max(newestUnansweredMs ?? 0, m.sent_at_ms);
        }
      }
      if (newestUnansweredMs !== undefined) {
        byChannel.set(ch.name, newestUnansweredMs);
      }
    }

    const lastMineDMByPeer = new Map();
    for (const ib of view.inboxes || []) {
      for (const m of ib.messages || []) {
        if (isMine(m)) {
          const peer = ib.recipient.toLowerCase();
          lastMineDMByPeer.set(peer, Math.max(lastMineDMByPeer.get(peer) || 0, m.sent_at_ms));
        }
      }
    }
    for (const ib of view.inboxes || []) {
      if (ib.recipient.toLowerCase() !== me.toLowerCase()) continue;
      for (const m of ib.messages || []) {
        if (isMine(m)) continue;
        const key = `@${ib.recipient}:${m.seq}`;
        incoming.push({ target: `@${ib.recipient}`, message: m });
        const repliedAt = lastMineDMByPeer.get(m.sender.toLowerCase()) || 0;
        if (m.sent_at_ms > repliedAt) {
          unansweredKeys.add(key);
          unansweredTotal++;
          const [a, b] = m.sender <= ib.recipient ? [m.sender, ib.recipient] : [ib.recipient, m.sender];
          const pairKey = `${a}↔${b}`;
          const entry = byDMPair.get(pairKey) || { newestMs: 0, a, b };
          entry.newestMs = Math.max(entry.newestMs, m.sent_at_ms);
          byDMPair.set(pairKey, entry);
        }
      }
    }

    incoming.sort((a, b) => a.message.sent_at_ms - b.message.sent_at_ms || a.message.seq - b.message.seq);
    return { unansweredTotal, byChannel, byDMPair, incoming, unansweredKeys };
  }

  // readHashState parses validated swarm and target parameters from location.hash.
  function readHashState() {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const rawSwarm = params.get("swarm") || "";
    const rawTarget = params.get("target") || "";
    return {
      swarm: SWARM_HASH_RE.test(rawSwarm) ? rawSwarm : "",
      target: TARGET_HASH_RE.test(rawTarget) ? rawTarget : "",
    };
  }

  // writeHashState synchronizes location.hash with activeSwarm and selectedTarget.
  function writeHashState() {
    const params = new URLSearchParams();
    if (state.activeSwarm) params.set("swarm", state.activeSwarm);
    if (state.selectedTarget?.kind === "channel") params.set("target", state.selectedTarget.name);
    else if (state.selectedTarget?.kind === "dm") params.set("target", `dm:${state.selectedTarget.pairKey}`);
    const nextHash = params.toString() ? `#${params.toString()}` : "";
    if (nextHash && window.location.hash !== nextHash) {
      history.replaceState(null, "", nextHash);
    }
  }

  // pairForHandles returns a canonical sorted DM target descriptor for h1 and h2.
  function pairForHandles(h1, h2) {
    const [a, b] = h1 <= h2 ? [h1, h2] : [h2, h1];
    return { kind: "dm", pairKey: `${a}↔${b}`, a, b };
  }

  // dmPeer returns the other participant's actual address. Check exact
  // spelling first because two participants can differ only by case.
  function dmPeer({ a, b }, handle) {
    if (a === handle) return b;
    if (b === handle) return a;
    const lower = handle.toLowerCase();
    if (a.toLowerCase() === lower) return b;
    if (b.toLowerCase() === lower) return a;
    return "";
  }

  // isPeerOnlyDM reports whether target is an agent-to-agent DM pair that does
  // not include the active human handle.
  function isPeerOnlyDM(target) {
    return target?.kind === "dm" && !dmPeer(target, currentUserHandle());
  }

  // resolveTarget chooses the requested hash target or, when none was given,
  // lands on the channel/DM that needs the user's attention, else has an active
  // pinned plan, else has the most recent message (never blindly alphabetical).
  function resolveTarget(hashTarget, channels, pairedDMs, attention) {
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

  // reconcileSelectedTarget preserves a valid user-chosen conversation across
  // live polls, or selects the highest-priority target on initial load.
  function reconcileSelectedTarget(view, pairedDMs, attention) {
    if (!view) return;
    const channels = view.channels || [];
    const hasConversations = channels.length + pairedDMs.length > 0;
    const hashTarget = readHashState().target;

    if (!hasConversations && state.selectedTarget?.kind !== "dm") {
      state.selectedTarget = { kind: "workspace" };
      state.planOpen = false;
      writeHashState();
      return;
    }

    if (state.selectedTarget) {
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

  // composerTarget derives the concrete destination ("#channel" or "@agent")
  // from the active reply or open conversation.
  function composerTarget() {
    if (state.replyTo?.target) {
      return state.replyTo.target;
    }
    const sel = state.selectedTarget;
    if (sel?.kind === "channel") {
      return sel.name;
    }
    if (sel?.kind === "dm") {
      const peer = dmPeer(sel, currentUserHandle());
      return peer ? `@${peer}` : "";
    }
    const channels = state.view?.channels || [];
    if (channels.length > 0) {
      const pinned = channels.find((c) => Boolean(c.pin));
      return (pinned || channels[0]).name;
    }
    return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/.test(state.activeSwarm) ? `#${state.activeSwarm}` : "#general";
  }

  // updateSendButtonState disables #btn-send whenever no workspace is active or
  // #send-text contains only whitespace.
  function updateSendButtonState() {
    const sendBtn = document.getElementById("btn-send");
    const textInput = document.getElementById("send-text");
    if (!sendBtn) return;
    const hasText = Boolean(textInput && (textInput.value || "").trim().length > 0);
    sendBtn.disabled = !state.activeSwarm || !composerTarget() || !hasText;
  }

  // syncComposerUI updates the composer target, placeholder, read-only state
  // on peer-to-peer agent DMs, and cold-start visibility.
  function syncComposerUI() {
    const dest = composerTarget();
    const hiddenTarget = document.getElementById("send-target");
    if (hiddenTarget) hiddenTarget.value = dest;

    const meLower = currentUserHandle().toLowerCase();
    const nonHumanAgents = (state.view?.agents || []).filter(
      (a) => a.model !== "human" && a.handle.toLowerCase() !== meLower
    );
    const hideDockForColdStart = !state.replyTo && (
      (!state.view && !state.activeSwarm)
      || (Boolean(state.view) && state.selectedTarget?.kind === "workspace" && nonHumanAgents.length === 0)
    );

    const composerDock = document.getElementById("composer-dock");
    if (composerDock) {
      const hadFocusInDock = Boolean(document.activeElement && composerDock.contains(document.activeElement));
      composerDock.hidden = hideDockForColdStart;
      if (hideDockForColdStart && hadFocusInDock) {
        document.getElementById("active-title")?.focus?.({ preventScroll: true });
      }
    }

    const peerOnlyDM = !state.replyTo && isPeerOnlyDM(state.selectedTarget);
    const composerRow = document.getElementById("composer-row");
    const readonlyHint = document.getElementById("composer-readonly-hint");
    if (composerRow && readonlyHint) {
      const hadFocusInside = Boolean(document.activeElement && composerRow.contains(document.activeElement));
      composerRow.hidden = peerOnlyDM;
      readonlyHint.hidden = !peerOnlyDM;
      if (peerOnlyDM) {
        readonlyHint.textContent = `Direct messages between @${state.selectedTarget.a} and @${state.selectedTarget.b} · Click Reply on a message or select a channel to post.`;
        if (hadFocusInside) {
          document.getElementById("active-title")?.focus?.({ preventScroll: true });
        }
      }
    }

    const textInput = document.getElementById("send-text");
    const label = document.getElementById("send-text-label");
    if (textInput) {
      const hint = dest ? `Message ${dest}… (@ to mention)` : "Write a message…";
      textInput.placeholder = hint;
      if (label) label.textContent = dest ? `Message ${dest}` : "Message";
    }
    updateSendButtonState();
    renderComposerContextBar();
  }

  // renderComposerContextBar renders the active reply banner above #send-text.
  function renderComposerContextBar() {
    const bar = document.getElementById("composer-context-bar");
    if (!bar) return;

    const nodes = [];
    if (state.replyTo) {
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

  // openTarget makes targetObj the open conversation without drawing it. It
  // closes the mobile navigation, closes the plan when targetObj is not a
  // channel, updates location.hash and, when the conversation changes, drops
  // the highlighted message and the reply being written. It reports whether
  // the conversation changed.
  function openTarget(targetObj) {
    const changed = !isSameTarget(state.selectedTarget, targetObj);
    state.selectedTarget = targetObj;
    state.mobileNavOpen = false;
    if (targetObj.kind !== "channel") {
      state.planOpen = false;
    }
    if (changed) {
      state.selectedMessage = null;
      state.replyTo = null;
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

  // replaceNavKeepingFocus swaps the rows of a sidebar list. When one of the
  // old rows had the keyboard focus, the new row for the same conversation
  // (data-nav-key) gets it, so a row stays focused through the redraw that
  // its own activation causes and can be activated again.
  function replaceNavKeepingFocus(nav, rows) {
    const active = document.activeElement;
    const navKey = active && nav.contains(active) ? active.dataset?.navKey : null;
    nav.replaceChildren(...rows);
    if (navKey) {
      [...nav.querySelectorAll("[data-nav-key]")]
        .find((row) => row.dataset.navKey === navKey)?.focus({ preventScroll: true });
    }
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

  // acknowledgeSeen saves the position from the view the person opened. The
  // existing view subscription delivers the count after it changes.
  async function acknowledgeSeen(swarm, viewer, position) {
    try {
      await fetch(`/swarms/${encodeURIComponent(swarm)}/seen`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Chorus-Viewer": viewer },
        body: JSON.stringify({ position }),
      });
    } catch {
      // The count stays visible if the request fails, so the person can
      // retry through the same conversation row.
    }
  }

  // actions exposes UI state transitions shared across sidebar, stream, and popovers.
  const actions = {
    // selectTarget switches the active conversation view and updates location.hash.
    selectTarget(targetObj) {
      if (!targetObj) return false;
      const fromMobileNav = state.mobileNavOpen;
      const changed = openTarget(targetObj);
      renderAll({ forceBottom: changed });
      if (fromMobileNav) focusConversation();
      return changed;
    },

    // openUnseenConversation reveals and acknowledges the displayed history
    // if the selected handle still matches the one that received the count.
    openUnseenConversation(targetObj, counter, viewer) {
      if (viewer !== effectivePersonHandle()) {
        actions.selectTarget(targetObj);
        return;
      }
      const swarm = state.activeSwarm;
      const fromMobileNav = state.mobileNavOpen;
      openTarget(targetObj);
      actions.revealMessage(counter.position.source, counter.oldest_seq);
      if (fromMobileNav) focusConversation();
      void acknowledgeSeen(swarm, viewer, counter.position);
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
      if (next) state.mobileNavOpen = false;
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
        if (next) localStorage.setItem("chorus_map_collapsed", "1");
        else localStorage.removeItem("chorus_map_collapsed");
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
    },

    // toggleMobileNav opens or closes the <768px slide-over workspace navigation drawer.
    toggleMobileNav(force) {
      const next = typeof force === "boolean" ? force : !state.mobileNavOpen;
      state.mobileNavOpen = next;
      if (next && state.planOpen) {
        state.planOpen = false;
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
      renderAll({ revealSelection: true });
    },

    // jumpToLatest clears any selected earlier turn, re-arms automatic bottom
    // and map right-edge pinning, and smoothly glides to the newest message.
    jumpToLatest() {
      state.selectedMessage = null;
      state.pinnedToBottom = true;
      state.hasNewBelow = false;
      renderAll({ forceBottom: true, smoothBottom: true, repinMapRight: true });
    },

    // setReplyTo attaches a parent channel message to the composer and focuses #send-text.
    setReplyTo(channelName, seq, sender, human = false, model = "") {
      const parentMsg = findViewMessage(state.view, channelName, seq);
      const rawExcerpt = parentMsg
        ? String(parentMsg.text || "").trim().split(/\r?\n/)[0].slice(0, 72)
        : "";
      state.replyTo = {
        target: channelName,
        seq,
        sender,
        human: Boolean(human),
        model: String(model || ""),
        excerpt: rawExcerpt,
      };
      syncComposerUI();
      document.getElementById("send-text")?.focus();
      window.ChorusMention?.refresh();
    },

    // clearReply detaches the active reply parent from the composer.
    clearReply() {
      state.replyTo = null;
      syncComposerUI();
      window.ChorusMention?.refresh();
    },

    // composeDM opens the 1:1 direct-message conversation with @handle and focuses #send-text.
    composeDM(handle) {
      const clean = String(handle || "").replace(/^@/, "");
      if (!clean) return;
      state.replyTo = null;
      state.mobileNavOpen = false;
      state.planOpen = false;
      const me = currentUserHandle() || "you";
      const pair = pairForHandles(me, clean);
      state.selectedTarget = pair;
      writeHashState();
      renderAll({ forceBottom: true });
      document.getElementById("send-text")?.focus();
      window.ChorusMention?.refresh();
    },

    // inspectAgent opens or toggles the participant details popover anchored to anchorEl.
    inspectAgent(handle, anchorEl) {
      const clean = String(handle || "").replace(/^@/, "");
      if (!clean) return;
      window.ChorusStream?.inspectAgent?.(document.getElementById("agent-details"), clean, state, actions, anchorEl);
    },
  };

  // renderLiveStatus updates the sidebar connection status dot and retry countdown.
  function renderLiveStatus() {
    const pill = document.getElementById("live-status");
    const dot = document.getElementById("live-dot");
    const txt = document.getElementById("live-text");
    if (!pill || !dot || !txt) return;
    if (state.connectionState === "error") {
      pill.className = "live-indicator is-reconnecting";
      dot.className = "status-dot warn";
      const label = state.retryCountdownSec > 0 ? `Reconnecting (${state.retryCountdownSec}s)` : "Reconnecting…";
      txt.textContent = label;
      txt.hidden = false;
      pill.title = label;
    } else if (state.connectionState === "connecting") {
      pill.className = "live-indicator is-connecting";
      dot.className = "status-dot warn";
      txt.textContent = "Connecting…";
      txt.hidden = false;
      pill.title = "Connecting…";
    } else {
      pill.className = "live-indicator is-live";
      dot.className = "status-dot";
      txt.textContent = "Live";
      txt.hidden = true;
      pill.title = "Live connection active";
    }
  }

  // updateUnseenAndTitle tracks unseen incoming messages and updates document.title.
  function updateUnseenAndTitle(attention, me) {
    if (!state.activeSwarm || !state.view || !me) {
      document.title = state.activeSwarm ? `${state.activeSwarm} · Chorus` : "Chorus";
      return 0;
    }
    const seenKey = `chorus_seen:${state.activeSwarm}:${me}`;
    let seenMs = Number(localStorage.getItem(seenKey)) || 0;
    const newestIncoming = attention.incoming.at(-1);
    const newestMs = newestIncoming?.message.sent_at_ms || 0;

    // Seed seenMs on first visit so older retained history does not inflate
    // the tab count. Unanswered questions can still appear in the tab title.
    if (seenMs === 0 && newestMs > 0 && attention.unansweredTotal === 0) {
      seenMs = newestMs;
      localStorage.setItem(seenKey, String(seenMs));
    }

    const pageVisible = document.visibilityState === "visible";
    if (pageVisible && newestMs > seenMs) {
      const sel = state.selectedTarget;
      const viewingNewestTarget = newestIncoming && (
        (sel?.kind === "channel" && sel.name === newestIncoming.target) ||
        (sel?.kind === "dm" && newestIncoming.target.startsWith("@"))
      );
      if (viewingNewestTarget) {
        seenMs = newestMs;
        localStorage.setItem(seenKey, String(seenMs));
      }
    }

    const unseen = attention.incoming.filter((e) => e.message.sent_at_ms > seenMs).length;
    const badgeCount = Math.max(unseen, attention.unansweredTotal);
    document.title = badgeCount > 0
      ? `(${badgeCount}) ${state.activeSwarm} · Chorus`
      : `${state.activeSwarm} · Chorus`;
    return badgeCount;
  }

  // renderSidebar updates the workspace header/picker, search toggle,
  // channel navigation, Direct Messages, and live Team roster.
  function renderSidebar(handle) {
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

    const channels = state.view?.channels || [];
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
      primaryNav.hidden = !showChannels;
      if (!showChannels) {
        primaryNav.replaceChildren();
      } else {
        replaceNavKeepingFocus(primaryNav, channels.map((ch) => {
          const isActive = state.selectedTarget?.kind === "channel" && state.selectedTarget.name === ch.name;
          const target = { kind: "channel", name: ch.name };
          const navKey = sidebarTargetKey(target);
          const counter = unseen.get(navKey);
          const chAttn = counter?.count || 0;
          return el("button", {
            type: "button",
            className: `nav-item${isActive ? " active" : ""}${chAttn > 0 ? " has-attention" : ""}`,
            dataset: { navKey },
            "aria-label": chAttn > 0 ? `${ch.name}, ${unseenLabel(chAttn)}` : null,
            onClick: () => (counter
              ? actions.openUnseenConversation(target, counter, attention.viewer)
              : actions.selectTarget(target)),
          },
          svgIcon("hash", "icon icon-sm nav-icon"),
          el("span", { className: "nav-label" }, ch.name.replace(/^#/, "")),
          chAttn > 0
            ? el("span", { className: "attention-pill", "aria-hidden": "true", title: unseenLabel(chAttn) }, String(chAttn))
            : null);
        }));
      }
    }

    // Mobile hamburger attention dot
    const mobileDot = document.getElementById("mobile-attention-dot");
    if (mobileDot) {
      mobileDot.hidden = unseen.size === 0;
    }

    // 2. Team roster: a quiet status dot and one line per participant, with
    // no online count or badge. Present participants come first, then the
    // agents that expired or left, most recently seen first.
    const teamList = document.getElementById("team-list");
    const meLower = handle.toLowerCase();
    const rosterAgents = agents.filter((a) => !(a.model === "human" && a.handle.toLowerCase() === meLower));
    const departed = [...(state.view?.departed || [])].sort((a, b) => b.last_seen_unix - a.last_seen_unix);
    if (teamList) {
      if (rosterAgents.length === 0 && departed.length === 0) {
        teamList.replaceChildren(
          el("li", { className: "team-empty" }, "No agents connected yet")
        );
      } else {
        teamList.replaceChildren(
          ...rosterAgents.map((member) => teamRow(member, false)),
          ...departed.map((member) => teamRow(member, true)));
      }
    }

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
    if (dmSection && dmNav) {
      dmSection.hidden = displayPairs.length === 0;
      if (displayPairs.length > 0) {
        replaceNavKeepingFocus(dmNav, displayPairs.map((pair) => {
          const isActive = state.selectedTarget?.kind === "dm" && state.selectedTarget.pairKey === pair.pairKey;
          const target = { kind: "dm", pairKey: pair.pairKey, a: pair.a, b: pair.b };
          const navKey = sidebarTargetKey(target);
          const counter = unseen.get(navKey);
          const dmAttn = counter?.count || 0;
          const peer = dmPeer(pair, handle);
          const label = peer ? `@${peer}` : `@${pair.a} ↔ @${pair.b}`;
          return el("button", {
            type: "button",
            className: `nav-item dm-nav-item${isActive ? " active" : ""}${dmAttn > 0 ? " has-attention" : ""}`,
            dataset: { navKey },
            "aria-label": dmAttn > 0 ? `${label}, ${unseenLabel(dmAttn)}` : null,
            onClick: () => (counter
              ? actions.openUnseenConversation(target, counter, attention.viewer)
              : actions.selectTarget(target)),
          },
          el("span", { className: "nav-label", title: label }, label),
          dmAttn > 0
            ? el("span", { className: "attention-pill", "aria-hidden": "true", title: unseenLabel(dmAttn) }, String(dmAttn))
            : null);
        }));
      }
    }
  }

  // teamRow builds one roster row. A present member shows its role, or its
  // model when it gave none. A member that has not read messages addressed to
  // it shows how many and how old the oldest is instead, so a mention nobody
  // is reading stands out without a badge. A departed agent is dimmed and
  // says how it went and when Chorus last heard from it. Present means
  // registered and reachable, which the dot's title says; the roster never
  // claims that a member is working.
  function teamRow(member, departed) {
    const isHuman = member.model === "human";
    const identity = resolveIdentity(member.handle, member.model || "", isHuman);
    const listening = Boolean(member.watching_on_this_server);
    const unread = window.ChorusStream?.unreadMentionsSummary?.(member, true) || "";
    const unreadTitle = window.ChorusStream?.unreadMentionsSummary?.(member) || "";
    const about = member.role || (member.model && !isHuman ? member.model : "");
    const gone = departed ? window.ChorusStream?.goneSummary?.(member) || member.gone : "";
    const statusTitle = departed
      ? `Not present (${member.gone})`
      : isHuman
        ? "Human participant"
        : listening
          ? "Present · listening for messages"
          : "Present · registered and reachable";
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

    return el("li", { className: `team-item${departed ? " is-departed" : ""}` },
      el("button", {
        type: "button",
        className: "team-row-btn",
        dataset: { focusKey: `team:${member.handle}` },
        onClick: (ev) => actions.inspectAgent(member.handle, ev.currentTarget),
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
          : about && !departed ? el("span", { className: "team-role", title: about }, about) : null)));
  }

  // activeConversationTailKey returns the canonical coordinate ("#channel:seq"
  // or "@recipient:seq") of the newest message in the selected conversation.
  function activeConversationTailKey() {
    const sel = state.selectedTarget;
    if (!state.view || !sel) return "";
    if (sel.kind === "channel") {
      const ch = (state.view.channels || []).find((c) => c.name === sel.name);
      const last = (ch?.messages || []).reduce((best, m) => (!best || m.seq > best.seq ? m : best), null);
      return last ? `${sel.name}:${last.seq}` : "";
    }
    if (sel.kind === "dm") {
      const pair = (state.pairedDMs || []).find((p) => p.pairKey === sel.pairKey);
      const last = pair?.messages?.at(-1);
      return last ? `${last.target}:${last.seq}` : "";
    }
    return "";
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
    const mobilePlanModal = isSheetPlanViewport && state.planOpen && Boolean(planPane && !planPane.hidden);

    if (sidebar) {
      sidebar.classList.toggle("is-open", mobileNavModal);
      sidebar.inert = isMobileNavViewport ? !mobileNavModal : mobilePlanModal;
    }
    if (openBtn) {
      openBtn.setAttribute("aria-expanded", String(mobileNavModal));
    }
    if (planPane) {
      planPane.classList.toggle("is-sheet", isSheetPlanViewport);
      planPane.inert = !state.planOpen || mobileNavModal;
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
    const meLower = state.awaiting.handle.toLowerCase();
    if (target.startsWith("#")) {
      const ch = (state.view.channels || []).find((c) => c.name === target);
      // A departure line (m.gone) is Chorus reporting that a member is gone,
      // not an answer, so it does not end the wait.
      if (ch && (ch.messages || []).some((m) => m.seq > sentSeq && !m.gone && m.sender.toLowerCase() !== meLower)) {
        state.awaiting = null;
      }
    } else if (target.startsWith("@")) {
      const peer = target.slice(1).toLowerCase();
      const answered = (state.view.inboxes || []).some((ib) =>
        ib.recipient.toLowerCase() === meLower
        && (ib.messages || []).some((m) => m.sender.toLowerCase() === peer && m.sent_at_ms >= (state.awaiting.sentAtMs || 0))
      );
      if (answered) state.awaiting = null;
    }
  }

  // targetSigFor builds a stable signature for the active conversation target.
  function targetSigFor(swarm, target) {
    if (!target) return `${swarm}:none`;
    if (target.kind === "channel") return `${swarm}:ch:${target.name}`;
    if (target.kind === "dm") return `${swarm}:dm:${target.pairKey}`;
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
    reconcileAwaiting();
    updateUnseenAndTitle(attention, handle);
    renderSidebar(handle);
    syncComposerUI();
    window.ChorusMention?.refresh();

    const streamEl = document.getElementById("message-stream");
    const prevTargetSig = streamEl?.dataset?.targetSig || "";
    const nextTargetSig = targetSigFor(state.activeSwarm, state.selectedTarget);
    const switchedTarget = prevTargetSig !== nextTargetSig;
    const nextTailKey = activeConversationTailKey();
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
      state.replyTo = null;
      state.planOpen = false;
      state.awaiting = null;
      state.searchOpen = false;
      state.searchQuery = "";
      const searchEl = document.getElementById("search-input");
      if (searchEl) searchEl.value = "";
      setComposerFeedback("");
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
        const waitSec = !etag ? 0 : (isUnbound ? 2 : 25);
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
        state.etag = newEtag;
        etagViewer = viewer;
        state.view = viewData;
        state.connectionState = "live";
        state.retryCountdownSec = 0;
        retryDelaySec = 1;

        try {
          await fetchSwarms(abortCtrl.signal);
        } catch {
          // Render view even if swarm list refresh fails
        }
        if (abortCtrl.signal.aborted) return;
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
    const textInput = document.getElementById("send-text");
    const sendBtn = document.getElementById("btn-send");
    const agent = currentUserHandle();
    const to = composerTarget();
    const text = (textInput.value || "").trim();
    const swarm = state.activeSwarm;
    const sentFrom = state.selectedTarget;
    const shownAtSend = state.selectedMessage;
    const replyAtSend = state.replyTo;
    const editsAtSend = composerEdits;
    const boxAtSend = textInput.value;
    const attentionAtSend = viewerAttention(agent);
    const seenAtSend = attentionAtSend?.conversations?.find(({ position }) =>
      seenTargetKey(position) === sidebarTargetKey(sentFrom)
      && (position.peer ? `@${position.peer}` : position.source) === to
    );
    if (!text) return;

    sendBtn.disabled = true;
    setComposerFeedback("");
    try {
      const sendArgs = { agent, to, text };
      if (state.replyTo && to === state.replyTo.target) {
        sendArgs.reply_to = state.replyTo.seq;
      }
      const { sender: usedHandle, sentKey, sentAtMs } = await publishHumanMessage(swarm, sendArgs);

      if (state.activeSwarm === swarm) {
        // Text typed after sending is a new draft and stays, even when it
        // equals what was sent. So does text the mention picker put in the
        // box since: the picker changes the box without an edit event.
        if (composerEdits === editsAtSend && textInput.value === boxAtSend) {
          textInput.value = "";
          updateTextareaHeight(textInput);
          updateCharCounter(textInput);
          window.ChorusMention?.refresh();
        }
        if (state.replyTo === replyAtSend) {
          state.replyTo = null;
        }
        // The person has answered; the message they were shown is no longer
        // the place to look. A message they picked since then still is.
        if (state.selectedMessage === shownAtSend) {
          state.selectedMessage = null;
        }
        if (isSameTarget(state.selectedTarget, sentFrom)) {
          if (!state.selectedMessage) {
            state.pinnedToBottom = true;
            state.hasNewBelow = false;
          }
          if (to.startsWith("@") && sentFrom.kind === "dm") {
            const peer = to.slice(1);
            state.selectedTarget = pairForHandles(usedHandle, peer);
            writeHashState();
          }
        }
        state.awaiting = { swarm, handle: usedHandle, sentKey, sentAtMs };
        syncComposerUI();
        startSwarmLoop(swarm);
      }
      if (seenAtSend && usedHandle === attentionAtSend.viewer) {
        void acknowledgeSeen(swarm, usedHandle, seenAtSend.position);
      }
    } catch (err) {
      if (state.activeSwarm === swarm) {
        setComposerFeedback(err.message || "Failed to send message.");
      }
    } finally {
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
    let suppressShortcutSlash = false;
    let suppressSlashTimer = 0;
    const clearSlashGuard = () => {
      suppressShortcutSlash = false;
      if (suppressSlashTimer) {
        clearTimeout(suppressSlashTimer);
        suppressSlashTimer = 0;
      }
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
      else if (state.planOpen) actions.togglePlan(false);
    });

    const composerForm = document.getElementById("composer-form");
    const sendText = document.getElementById("send-text");
    composerForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      void sendMessage();
    });
    sendText?.addEventListener("input", () => {
      composerEdits += 1;
      setComposerFeedback("");
      updateTextareaHeight(sendText);
      updateCharCounter(sendText);
      updateSendButtonState();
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
    }, { passive: true });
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
      });
      streamRo.observe(streamEl);
    }
    document.getElementById("btn-jump-latest")?.addEventListener("click", () => {
      actions.jumpToLatest();
    });

    // Global light-dismiss for popovers and keyboard shortcuts ("/" to filter, Escape to close overlays)
    document.addEventListener("pointerdown", (e) => {
      if (!(e.target instanceof Element)) return;
      const detailsEl = document.getElementById("agent-details");
      const isAgentTrigger = Boolean(
        e.target.closest("[data-inspect-handle], .message-sender-btn, .team-row-btn, .map-lane-actor")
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
        suppressSlashTimer = setTimeout(clearSlashGuard, 150);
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
        if (state.planOpen) {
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
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && state.view) {
        const handle = effectivePersonHandle();
        updateUnseenAndTitle(computeAttention(state.view, handle), handle);
      }
    });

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
        const nextTarget = resolveTarget(h.target, state.view.channels || [], state.pairedDMs, attention);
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
    computeAttention,
    scrollStreamToBottom,
  };

  // boot initializes listeners, preloads brand icons, starts update checks, and
  // launches the workspace long-polling loop.
  function boot() {
    try {
      state.mapCollapsed = localStorage.getItem("chorus_map_collapsed") === "1";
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

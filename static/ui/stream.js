// Render Chorus conversations, the channel Plan split pane, participant cards,
// and XSS-safe CommonMark/GFM Markdown from the controller's live snapshot.
(() => {
  "use strict";

  // Use the page's two local time formats across the stream and timeline.
  // Constructing a formatter per label stalls large conversation switches.
  const timeFormat = { hour: "2-digit", minute: "2-digit" };
  const clock = new Intl.DateTimeFormat(undefined, timeFormat).format;
  const shortDateClock = new Intl.DateTimeFormat(undefined, {
    ...timeFormat, month: "short", day: "numeric",
  }).format;

  // ChorusStream exports stream, Plan pane, participant card, and Markdown
  // rendering entrypoints used by app.js and unit tests.
  window.ChorusStream = Object.freeze({
    render,
    computeAttention,
    mentionedHandles,
    mentionsHandle,
    syncPlanToggle,
    syncMapToggle,
    syncAgentPopover,
    inspectAgent,
    bindMemberPreview,
    matchesMember,
    closeAgentDrawer,
    unreadMentionsSummary,
    wakeProblemSummary,
    goneSummary,
    renderMessageText,
    formattedPreview,
    cleanPinHeadline,
    captureScrollSnapshot,
    restoreScrollSnapshot,
    syncPlanResizer,
    mentionSpans,
    syncMapToStream,
    deriveScope,
    clock,
  });

  // GFM alert callout labels keyed by lowercase alert kind.
  const ALERT_LABELS = Object.freeze({
    note: "Note",
    tip: "Tip",
    important: "Important",
    warning: "Warning",
    caution: "Caution",
  });

  // ALL_MENTION matches @all as a standalone mention token.
  const ALL_MENTION = /(^|[^A-Za-z0-9_-])@all(?![A-Za-z0-9_-])/i;

  // MENTION_PATTERN matches an @handle that is not part of a longer word:
  // group 1 is the character before the @ (or nothing at the start), group 2
  // the handle, spelled as the server accepts it.
  const MENTION_PATTERN = /(^|[^a-zA-Z0-9_-])@([a-zA-Z0-9][a-zA-Z0-9_-]{0,31})(?![a-zA-Z0-9_-])/g;

  // MESSAGE_REFERENCE_PATTERN matches "#channel#12" or a bare "#12" that is
  // not part of a longer word, path or HTML entity: group 1 is the character
  // before the #, group 2 the channel name when one is written, group 3 the
  // message number.
  const MESSAGE_REFERENCE_PATTERN = /(^|[^A-Za-z0-9_#/&-])#(?:([A-Za-z0-9][A-Za-z0-9_-]{0,31})#)?(\d{1,9})(?![A-Za-z0-9_-])/g;

  // OUTSIDE_REFERENCE_WORDS matches text ending in a word that makes a bare
  // "#12" name something outside Chorus, as in "PR #71", "issue #3" or, in
  // Markdown source, "**PR** #71" and "PR **#71**".
  const OUTSIDE_REFERENCE_WORDS = /\b(?:PRs?|pull\s+requests?|pulls?|issues?|tickets?|bugs?)[\s*_~]*$/i;

  // INLINE_TAGS names the elements message text is formatted with inside a
  // paragraph, list item, heading or table cell (bold, a link, a list item's
  // text, and so on); blockTextOf looks past them to that block.
  const INLINE_TAGS = new Set(["A", "CODE", "DEL", "EM", "KBD", "MARK", "SPAN", "STRONG", "SUB", "SUP"]);

  // Threshold above which a single message clamps behind "Show full message"
  // so multi-thousand-character logs never bury surrounding discussion.
  const LONG_MESSAGE_LINES = 28;
  const LONG_MESSAGE_CHARS = 2200;

  // Track user-expanded long messages across live poll refreshes.
  const expandedLongMessages = new Set();

  // How long a new message row takes to rise into place, how far apart rows
  // of one batch start, and after how many rows they all start together.
  // styles.css uses the same timing for the message-arrive animation.
  const ARRIVAL_SETTLE_MS = 420;
  const ARRIVAL_STAGGER_MS = 70;
  const ARRIVAL_STAGGER_LIMIT = 4;

  // How long a row brought into view keeps its glow (styles.css
  // message-revealed animation).
  const REVEAL_GLOW_MS = 1400;

  // Resizable Channel Plan split-pane bounds and localStorage key.
  const PLAN_MIN_WIDTH_PX = 352;
  const PLAN_SPLIT_FLOOR_PX = 302;
  const PLAN_STAGE_FLOOR_PX = 440;
  const PLAN_STEP_PX = 24;
  const PLAN_LARGE_STEP_PX = 64;
  const PLAN_WIDTH_STORAGE_KEY = "chorus_plan_width";

  // planShells caches the persistent { resizer, surface, cancelDrag, pinSig, actions }
  // wrapper per #plan-pane node so live ETag polls never recreate the drag separator mid-gesture
  // and repeated Plan toggles reuse the rendered spec DOM without re-parsing Markdown.
  const planShells = new WeakMap();

  // STREAM_OVERVIEW_WINDOW_STEP bounds how many message rows mount at once in
  // large All-conversations feeds, expanding in place on demand or reveal/anchor;
  // single channels and DMs match Chorus's 500-message stream retention.
  const STREAM_OVERVIEW_WINDOW_STEP = 150;
  const STREAM_CONVERSATION_WINDOW_STEP = 500;
  const STREAM_EARLIER_KEY = "stream-earlier";

  // streamWindowLimits remembers the active tail-window cap per stream element
  // and conversation signature without persisting browser storage.
  const streamWindowLimits = new WeakMap();

  // streamRowCaches memoizes rendered <article class="message-row"> nodes per
  // stream container so live ETag polls and read_seq heartbeats only lex newly
  // added or modified messages. It also records the displayed scope and its
  // newest message, so the next render can tell which rows arrived.
  const streamRowCaches = new WeakMap();

  // participantRosterSig summarizes known handles and models in view so cached
  // Markdown @mentions and sender badges invalidate only when participant identity changes.
  function participantRosterSig(view) {
    if (!view) return "";
    const parts = [];
    for (const a of view.agents || []) {
      parts.push(`a:${a.handle}:${a.model || ""}`);
    }
    const seenSenders = new Set();
    for (const ch of view.channels || []) {
      for (const m of ch.messages || []) {
        const k = `${m.sender}:${m.model || ""}`;
        if (!seenSenders.has(k)) {
          seenSenders.add(k);
          parts.push(`m:${k}`);
        }
      }
      if (ch.pin?.sender) {
        parts.push(`p:${ch.pin.sender}:${ch.pin.model || ""}`);
      }
    }
    for (const ib of view.inboxes || []) {
      parts.push(`i:${ib.recipient}`);
      for (const m of ib.messages || []) {
        const k = `${m.sender}:${m.model || ""}`;
        if (!seenSenders.has(k)) {
          seenSenders.add(k);
          parts.push(`m:${k}`);
        }
      }
    }
    return parts.join("|");
  }

  // setCssCustomProp sets or removes a CSS custom property across real browsers and VM test doubles.
  function setCssCustomProp(node, name, value) {
    if (!node?.style) return;
    if (value === null || value === undefined || value === "") {
      if (typeof node.style.removeProperty === "function") node.style.removeProperty(name);
      else delete node.style[name];
      return;
    }
    if (typeof node.style.setProperty === "function") node.style.setProperty(name, value);
    else node.style[name] = value;
  }

  // planWidthBounds computes [minW, maxW] and defaultW for the desktop Plan split pane,
  // reading --sidebar-w when available so custom shell embeds stay aligned with styles.css.
  function planWidthBounds(root) {
    const vw = Number(window.innerWidth) || 1280;
    const cssSidebar = root && typeof getComputedStyle === "function"
      ? parseFloat(getComputedStyle(root).getPropertyValue?.("--sidebar-w"))
      : NaN;
    const sidebarW = vw < 768
      ? 0
      : (Number.isFinite(cssSidebar) && cssSidebar > 0 ? cssSidebar : (vw <= 1120 ? 218 : 248));
    const maxW = Math.max(PLAN_SPLIT_FLOOR_PX, Math.round(vw - sidebarW - PLAN_STAGE_FLOOR_PX));
    const minW = Math.min(PLAN_MIN_WIDTH_PX, maxW);
    const defaultW = Math.min(maxW, Math.max(minW, Math.round(Math.min(900, Math.max(440, vw * 0.38)))));
    return { minW, maxW, defaultW };
  }

  // applyPlanUserWidth applies and optionally persists a user-chosen Plan width in pixels.
  function applyPlanUserWidth(root, px, persist = true) {
    if (!root) return;
    const { minW, maxW } = planWidthBounds(root);
    const clamped = Math.min(maxW, Math.max(minW, Math.round(px)));
    setCssCustomProp(root, "--plan-user-w", `${clamped}px`);
    root.dataset.userWidth = String(clamped);
    if (persist) {
      try {
        localStorage.setItem(PLAN_WIDTH_STORAGE_KEY, String(clamped));
      } catch {
        // Ignore storage restrictions.
      }
    }
    return clamped;
  }

  // clearPlanUserWidth resets #plan-pane back to its responsive default width.
  function clearPlanUserWidth(root) {
    if (!root) return;
    setCssCustomProp(root, "--plan-user-w", "");
    delete root.dataset.userWidth;
    try {
      localStorage.removeItem(PLAN_WIDTH_STORAGE_KEY);
    } catch {
      // Ignore storage restrictions.
    }
  }

  // syncPlanResizer updates ARIA range attributes on #plan-pane's vertical separator
  // and cancels any in-flight desktop drag when entering < 960px sheet mode.
  function syncPlanResizer(root) {
    const shell = root ? planShells.get(root) : null;
    if (!root || !shell) return;
    if (root.classList.contains("is-sheet")) {
      shell.cancelDrag();
    }
    const { minW, maxW, defaultW } = planWidthBounds(root);
    const saved = Number(root.dataset?.userWidth) || 0;
    const current = Math.min(maxW, Math.max(minW, saved > 0 ? saved : defaultW));
    shell.resizer.setAttribute("aria-valuemin", String(minW));
    shell.resizer.setAttribute("aria-valuemax", String(maxW));
    shell.resizer.setAttribute("aria-valuenow", String(current));
    shell.resizer.setAttribute("aria-valuetext", `${current} pixels`);
  }

  // ensurePlanShell lazily constructs the persistent resize handle and content
  // surface inside #plan-pane, restoring any saved width from localStorage.
  function ensurePlanShell(root) {
    let shell = planShells.get(root);
    if (shell) return shell;

    try {
      const stored = Number(localStorage.getItem(PLAN_WIDTH_STORAGE_KEY));
      if (Number.isFinite(stored) && stored >= PLAN_SPLIT_FLOOR_PX) {
        setCssCustomProp(root, "--plan-user-w", `${Math.round(stored)}px`);
        root.dataset.userWidth = String(Math.round(stored));
      }
    } catch {
      // Ignore storage restrictions.
    }

    const resizer = element("div", "plan-resizer");
    resizer.setAttribute("role", "separator");
    resizer.setAttribute("aria-orientation", "vertical");
    resizer.setAttribute("aria-controls", root.id || "plan-pane");
    resizer.setAttribute("aria-label", "Resize Channel Plan pane");
    resizer.title = "Drag to resize · Double-click to reset";
    resizer.tabIndex = 0;
    resizer.dataset.focusKey = "plan-resizer";

    let dragPointerId = null;
    let dragOriginWidth = 0;
    let dragMoved = false;

    // finishDragGesture clears active drag state, global resize cursor lock, and pointer capture
    // (guarding against browsers that already deactivated the pointer before pointercancel/pointerup).
    const finishDragGesture = () => {
      const pid = dragPointerId;
      dragPointerId = null;
      dragMoved = false;
      root.classList.remove("is-resizing");
      if (document.documentElement?.dataset?.resizing === "plan") {
        delete document.documentElement.dataset.resizing;
      }
      if (pid !== null && (!resizer.hasPointerCapture || resizer.hasPointerCapture(pid))) {
        try {
          resizer.releasePointerCapture?.(pid);
        } catch {
          // Pointer was already deactivated by the browser.
        }
      }
    };

    // commitDrag persists the user-chosen width only when the pointer moved during the gesture.
    const commitDrag = (ev) => {
      if (dragPointerId === null || (ev?.pointerId !== undefined && ev.pointerId !== dragPointerId)) return;
      const moved = dragMoved;
      finishDragGesture();
      if (moved) {
        const saved = Number(root.dataset.userWidth);
        if (Number.isFinite(saved) && saved > 0) {
          applyPlanUserWidth(root, saved, true);
        }
      }
      syncPlanResizer(root);
    };

    // cancelDrag aborts an active drag without persisting, restoring pre-drag width in memory.
    const cancelDrag = (ev) => {
      if (dragPointerId === null) {
        root.classList.remove("is-resizing");
        if (document.documentElement?.dataset?.resizing === "plan") {
          delete document.documentElement.dataset.resizing;
        }
        return;
      }
      if (ev?.pointerId !== undefined && ev.pointerId !== dragPointerId) return;
      const prev = dragOriginWidth;
      finishDragGesture();
      if (prev > 0) {
        setCssCustomProp(root, "--plan-user-w", `${prev}px`);
        root.dataset.userWidth = String(prev);
      } else {
        setCssCustomProp(root, "--plan-user-w", "");
        delete root.dataset.userWidth;
      }
      syncPlanResizer(root);
    };

    resizer.addEventListener("pointerdown", (ev) => {
      if (ev.button !== undefined && ev.button !== 0) return;
      if (dragPointerId !== null || root.classList.contains("is-sheet")) return;
      ev.preventDefault();
      dragPointerId = ev.pointerId ?? 1;
      dragOriginWidth = Number(root.dataset.userWidth) || 0;
      dragMoved = false;
      root.classList.add("is-resizing");
      if (document.documentElement?.dataset) {
        document.documentElement.dataset.resizing = "plan";
      }
      try {
        resizer.setPointerCapture?.(dragPointerId);
      } catch {
        // Synthetic or already-released pointer events may not hold an active pointer entry.
      }
      resizer.focus?.({ preventScroll: true });
    });

    resizer.addEventListener("pointermove", (ev) => {
      if (dragPointerId === null || (ev.pointerId !== undefined && ev.pointerId !== dragPointerId)) return;
      if (root.classList.contains("is-sheet")) {
        cancelDrag();
        return;
      }
      dragMoved = true;
      const shellEl = document.getElementById("app-shell") || root.parentElement;
      const shellRect = shellEl?.getBoundingClientRect?.() || {
        left: 0,
        right: Number(window.innerWidth) || 1280,
      };
      const rtl = typeof getComputedStyle === "function" && getComputedStyle(root)?.direction === "rtl";
      const proposed = rtl
        ? (Number(ev.clientX) || 0) - shellRect.left
        : shellRect.right - (Number(ev.clientX) || 0);
      applyPlanUserWidth(root, proposed, false);
      syncPlanResizer(root);
    });

    resizer.addEventListener("pointerup", commitDrag);
    resizer.addEventListener("pointercancel", cancelDrag);
    resizer.addEventListener("lostpointercapture", cancelDrag);

    resizer.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      clearPlanUserWidth(root);
      syncPlanResizer(root);
    });

    resizer.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && dragPointerId !== null) {
        ev.preventDefault();
        ev.stopPropagation?.();
        cancelDrag();
        return;
      }
      if (root.classList.contains("is-sheet")) return;
      const { minW, maxW, defaultW } = planWidthBounds(root);
      const rawSaved = Number(root.dataset.userWidth) || 0;
      const cur = Math.min(maxW, Math.max(minW, rawSaved > 0 ? rawSaved : defaultW));
      const step = ev.shiftKey ? PLAN_LARGE_STEP_PX : PLAN_STEP_PX;
      const rtl = typeof getComputedStyle === "function" && getComputedStyle(root)?.direction === "rtl";
      if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
        ev.preventDefault();
        const widen = rtl ? ev.key === "ArrowRight" : ev.key === "ArrowLeft";
        applyPlanUserWidth(root, cur + (widen ? step : -step), true);
        syncPlanResizer(root);
      } else if (ev.key === "Home") {
        ev.preventDefault();
        applyPlanUserWidth(root, maxW, true);
        syncPlanResizer(root);
      } else if (ev.key === "End") {
        ev.preventDefault();
        applyPlanUserWidth(root, minW, true);
        syncPlanResizer(root);
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        clearPlanUserWidth(root);
        syncPlanResizer(root);
      }
    });

    const surface = element("div", "plan-surface");
    shell = { resizer, surface, cancelDrag, pinSig: "", actions: null, terminal: null };
    planShells.set(root, shell);
    return shell;
  }

  // stepCodeFence updates a mutable { char, len } fenced-code-block tracker
  // for one line (at any list/blockquote indentation, including list-bullet
  // opening fences) and reports whether the line opens, closes, or lies inside
  // a fenced block (``` or ~~~).
  function stepCodeFence(line, fence) {
    const pattern = fence.char
      ? /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})(.*)$/
      : /^[ \t]*(?:>[ \t]*)*(?:(?:[*+-]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/;
    const match = pattern.exec(line);
    if (match) {
      const marker = match[1];
      if (!fence.char) {
        if (marker[0] === "~" || !match[2].includes("`")) {
          fence.char = marker[0];
          fence.len = marker.length;
          return true;
        }
      } else if (marker[0] === fence.char && marker.length >= fence.len && match[2].trim() === "") {
        fence.char = "";
        fence.len = 0;
        return true;
      }
    }
    return Boolean(fence.char);
  }

  // findClosingDetails scans rest line-by-line while skipping fenced code
  // blocks, 4-space indented code blocks, backslash-escaped tags, and inline
  // backtick spans to locate the matching </details> tag for an already-opened
  // <details> block.
  function findClosingDetails(rest) {
    let offset = 0;
    let depth = 1;
    const fence = { char: "", len: 0 };
    const lines = rest.split("\n");
    let prevBlank = true;
    let inIndentedCode = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const isBlank = line.trim() === "";
      if (!fence.char) {
        const isIndented = /^(?: {4}|\t)/.test(line);
        if (isIndented && (prevBlank || inIndentedCode)) {
          inIndentedCode = true;
          prevBlank = false;
          offset += line.length + 1;
          continue;
        }
        if (!isBlank) inIndentedCode = false;
      }
      if (!stepCodeFence(line, fence) && !isBlank) {
        const tagRe = /<details(?:\s[^>]*)?>|<\/details\s*>/gi;
        const codeRanges = inlineCodeRanges(line);
        let match;
        while ((match = tagRe.exec(line)) !== null) {
          if (insideRanges(match.index, codeRanges)) continue;
          let slashes = 0;
          for (let j = match.index - 1; j >= 0 && line[j] === "\\"; j--) slashes++;
          if (slashes % 2 === 1) continue;
          if (match[0].startsWith("</")) {
            depth--;
            if (depth === 0) return { index: offset + match.index, length: match[0].length };
          } else {
            depth++;
          }
        }
      }
      prevBlank = isBlank || (!fence.char && /<\/summary>\s*$/i.test(line));
      offset += line.length + 1;
    }
    return null;
  }

  // inlineCodeRanges returns [start, end) ranges for balanced inline backtick
  // spans on a single line so tag and pipe scanners leave code spans intact.
  function inlineCodeRanges(line) {
    const ranges = [];
    let i = 0;
    while (i < line.length) {
      if (line[i] === "\\" && i + 1 < line.length) {
        i += 2;
        continue;
      }
      if (line[i] !== "`") {
        i++;
        continue;
      }
      let n = 1;
      while (i + n < line.length && line[i + n] === "`") n++;
      const openEnd = i + n;
      let j = openEnd;
      let closeStart = -1;
      while (j < line.length) {
        if (line[j] !== "`") {
          j++;
          continue;
        }
        let m = 1;
        while (j + m < line.length && line[j + m] === "`") m++;
        if (m === n) {
          closeStart = j;
          break;
        }
        j += m;
      }
      if (closeStart >= 0) {
        ranges.push([i, closeStart + n]);
        i = closeStart + n;
      } else {
        i = openEnd;
      }
    }
    return ranges;
  }

  // insideRanges reports whether index falls inside any [start, end) range.
  function insideRanges(index, ranges) {
    for (const [start, end] of ranges) {
      if (index >= start && index < end) return true;
    }
    return false;
  }

  // unescapeCellPipes removes one escaping backslash before "|" only when
  // preceded by an odd number of backslashes so `a\|b` becomes `a|b`, while
  // `a|b` and `a\\|b` remain unchanged.
  function unescapeCellPipes(str) {
    let out = "";
    for (let i = 0; i < str.length; i++) {
      if (str[i] === "|") {
        let slashes = 0;
        for (let j = out.length - 1; j >= 0 && out[j] === "\\"; j--) slashes++;
        if (slashes % 2 === 1) out = out.slice(0, -1);
      }
      out += str[i];
    }
    return out;
  }

  // splitTableCells splits a GFM table row on unescaped "|" characters outside
  // balanced inline backtick spans, trimming outer pipes and padding/truncating
  // to count when specified.
  function splitTableCells(row, count) {
    const codeRanges = inlineCodeRanges(row);
    const cells = [];
    let start = 0;
    for (let i = 0; i < row.length; i++) {
      if (row[i] !== "|" || insideRanges(i, codeRanges)) continue;
      let slashes = 0;
      for (let j = i - 1; j >= 0 && row[j] === "\\"; j--) slashes++;
      if (slashes % 2 === 1) continue;
      cells.push(row.slice(start, i));
      start = i + 1;
    }
    cells.push(row.slice(start));
    if (cells.length > 0 && !cells[0].trim()) cells.shift();
    if (cells.length > 0 && !cells.at(-1).trim()) cells.pop();
    if (count) {
      if (cells.length > count) cells.splice(count);
      else while (cells.length < count) cells.push("");
    }
    return cells.map((cell) => unescapeCellPipes(cell.trim()));
  }

  // Configured Marked lexer instance with GFM tables, strikethrough, autolinks,
  // and line breaks enabled; raw HTML/XML tag tokenizers disabled so arbitrary
  // tags stay inert plain text; and narrow safe extensions for <br>,
  // <kbd>/<sup>/<sub>/<mark>, <details>, and footnotes.
  const mdEngine = new globalThis.marked.Marked({
    gfm: true,
    breaks: true,
    tokenizer: {
      html() { return undefined; },
      tag() { return undefined; },
      table(src) {
        const cap = this.rules.block.table.exec(src);
        if (!cap || !this.rules.other.tableDelimiter.test(cap[2])) return undefined;
        const headers = splitTableCells(cap[1]);
        const aligns = cap[2].replace(this.rules.other.tableAlignChars, "").split("|");
        if (headers.length !== aligns.length) return undefined;
        const rows = cap[3]?.trim()
          ? cap[3].replace(this.rules.other.tableRowBlankLine, "").split("\n")
          : [];
        const token = {
          type: "table",
          raw: cap[0].replace(/\n+$/, ""),
          header: [],
          align: [],
          rows: [],
        };
        for (const a of aligns) {
          if (this.rules.other.tableAlignRight.test(a)) token.align.push("right");
          else if (this.rules.other.tableAlignCenter.test(a)) token.align.push("center");
          else if (this.rules.other.tableAlignLeft.test(a)) token.align.push("left");
          else token.align.push(null);
        }
        for (let i = 0; i < headers.length; i++) {
          token.header.push({
            text: headers[i],
            tokens: this.lexer.inline(headers[i]),
            header: true,
            align: token.align[i],
          });
        }
        for (const row of rows) {
          token.rows.push(splitTableCells(row, token.header.length).map((cell, idx) => ({
            text: cell,
            tokens: this.lexer.inline(cell),
            header: false,
            align: token.align[idx],
          })));
        }
        return token;
      },
    },
  });
  mdEngine.use({
    extensions: [
      {
        name: "htmlBr",
        level: "inline",
        start(src) { return src.search(/<br\s*\/?>/i); },
        tokenizer(src) {
          const match = /^<br\s*\/?>/i.exec(src);
          if (!match) return undefined;
          return { type: "br", raw: match[0] };
        },
      },
      {
        name: "safeInlineTag",
        level: "inline",
        start(src) { return src.search(/<(kbd|sup|sub|mark)>/i); },
        tokenizer(src) {
          const match = /^<(kbd|sup|sub|mark)>((?:(?!<\1>|\n\n)[\s\S])*?)<\/\1>/i.exec(src);
          if (!match) return undefined;
          return {
            type: match[1].toLowerCase(),
            raw: match[0],
            text: match[2],
            tokens: this.lexer.inlineTokens(match[2]),
          };
        },
      },
      {
        name: "footnoteRef",
        level: "inline",
        start(src) { return src.search(/\[\^[a-zA-Z0-9_-]{1,64}\](?!:)/); },
        tokenizer(src) {
          const match = /^\[\^([a-zA-Z0-9_-]{1,64})\](?!:)/.exec(src);
          if (!match) return undefined;
          return { type: "footnoteRef", raw: match[0], id: match[1] };
        },
      },
      {
        name: "footnoteDef",
        level: "block",
        start(src) { return src.search(/^ {0,3}\[\^[a-zA-Z0-9_-]{1,64}\]:/m); },
        tokenizer(src) {
          const match = /^ {0,3}\[\^([a-zA-Z0-9_-]{1,64})\]:[ \t]*([^\n]*)(?:\n|$)/.exec(src);
          if (!match) return undefined;
          let consumed = match[0].length;
          const bodyLines = [match[2]];
          const rest = src.slice(consumed);
          const restLines = rest.split("\n");
          let idx = 0;
          while (idx < restLines.length) {
            const ln = restLines[idx];
            if (/^(?: {2,}|\t)/.test(ln)) {
              bodyLines.push(ln.replace(/^(?: {1,4}|\t)/, ""));
              consumed += ln.length + (idx + 1 < restLines.length ? 1 : 0);
              idx++;
            } else if (ln.trim() === "") {
              let look = idx + 1;
              while (look < restLines.length && restLines[look].trim() === "") look++;
              if (look < restLines.length && /^(?: {2,}|\t)/.test(restLines[look])) {
                while (idx < look) {
                  bodyLines.push("");
                  consumed += restLines[idx].length + 1;
                  idx++;
                }
              } else {
                break;
              }
            } else {
              break;
            }
          }
          const raw = src.slice(0, consumed);
          const bodyText = bodyLines.join("\n").replace(/^(?:[ \t]*\n)+|\s+$/g, "");
          const prevTop = this.lexer.state.top;
          this.lexer.state.top = true;
          const bodyTokens = bodyText ? this.lexer.blockTokens(bodyText) : [];
          this.lexer.state.top = prevTop;
          return {
            type: "footnoteDef",
            raw,
            id: match[1],
            text: bodyText,
            tokens: bodyTokens,
            rawTokens: this.lexer.inline(raw.replace(/\n+$/, "")),
          };
        },
      },
      {
        name: "detailsBlock",
        level: "block",
        start(src) { return src.search(/^ {0,3}<details(?:\s+open(?:="(?:|open|true)")?)?\s*>/im); },
        tokenizer(src) {
          const openMatch = /^ {0,3}<details(\s+open(?:="(?:|open|true)")?)?\s*>[ \t]*\n?/i.exec(src);
          if (!openMatch) return undefined;
          const rest = src.slice(openMatch[0].length);
          const close = findClosingDetails(rest);
          if (!close) return undefined;
          const inner = rest.slice(0, close.index);
          const raw = src.slice(0, openMatch[0].length + close.index + close.length);
          const sumMatch = /^\s*<summary>([\s\S]*?)<\/summary>[ \t]*\n?/i.exec(inner);
          const summaryText = sumMatch ? sumMatch[1].trim() : "Details";
          const bodyText = (sumMatch ? inner.slice(sumMatch[0].length) : inner).replace(/^(?:[ \t]*\n)+|\s+$/g, "");
          const prevTop = this.lexer.state.top;
          this.lexer.state.top = true;
          const bodyTokens = bodyText ? this.lexer.blockTokens(bodyText) : [];
          this.lexer.state.top = prevTop;
          return {
            type: "details",
            raw,
            open: Boolean(openMatch[1]),
            summaryTokens: this.lexer.inline(summaryText || "Details"),
            tokens: bodyTokens,
          };
        },
      },
    ],
  });

  // Detached RCDATA <textarea> used solely to decode validated HTML5 named
  // character references (&mdash;, &copy;, etc.) when running in a browser DOM;
  // FALLBACK_ENTITIES covers non-DOM vm unit-test harnesses.
  const entityDecoder = document.createElement("textarea");
  entityDecoder.innerHTML = "&amp;";
  // hasNativeEntityDecoder reports whether the host DOM decodes HTML5 named entities.
  const hasNativeEntityDecoder = entityDecoder.value === "&";
  // FALLBACK_ENTITIES decodes common named entities in headless unit-test harnesses.
  const FALLBACK_ENTITIES = Object.freeze({
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\u00a0",
    copy: "\u00a9",
    eacute: "\u00e9",
    Lt: "\u226a",
    Gt: "\u226b",
    ndash: "\u2013",
    mdash: "\u2014",
    hellip: "\u2026",
  });

  // mapResizeState tracks ResizeObserver state so #discussion-map redraws
  // cleanly when the viewport or Plan split pane resizes.
  const mapResizeState = new WeakMap();

  // svgNode creates an SVG element with string attributes.
  function svgNode(tag, attrs = {}) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== null && v !== undefined) node.setAttribute(k, String(v));
    }
    return node;
  }

  // mapColorVar maps a participant handle onto its CSS custom property color.
  function mapColorVar(handle, isHuman) {
    if (isHuman) return "var(--c-human)";
    const cls = window.ChorusUI?.agentColorClass ? window.ChorusUI.agentColorClass(handle, "") : "agent-c0";
    if (cls === "agent-human") return "var(--c-human)";
    const m = /^agent-c([0-7])$/.exec(cls);
    return m ? `var(--c${m[1]})` : "var(--accent)";
  }

  // laneLabelLayout sizes the timeline's participant column. The column
  // grows from its former fixed width to fit the longest "@handle", up to
  // about a third of the timeline. A handle that still does not fit loses
  // characters from its middle, keeping the ones that tell it apart from the
  // others, so "@reviewer-1a2b3c4d5e6f" and "@reviewer-9f8e7d6c5b4a" never look
  // alike. It returns the column width and the text shown for each handle.
  function laneLabelLayout(handles, padX, width, compact) {
    const textStart = padX + 19;
    const endPad = 10;
    const charW = laneLabelCharWidth();
    const longest = Math.max(0, ...handles.map((handle) => handle.length + 1));
    const minW = compact ? 96 : 132;
    const maxW = Math.max(minW, Math.round(compact ? Math.min(150, width * 0.36) : Math.min(260, width * 0.3)));
    const labelW = Math.ceil(Math.min(maxW, Math.max(minW, textStart + longest * charW + endPad)));
    // The handle gets every character that fits after the "@"; the small
    // tolerance keeps a column sized exactly for the longest name from
    // shortening it.
    const room = Math.max(4, Math.floor((labelW - textStart - endPad) / charW + 0.01) - 1);
    const shownHandles = new Map(handles.map((handle) => [handle, shortenHandle(handle, handles, room)]));
    return { labelW, shownHandles };
  }

  // shortenHandle returns handle unchanged when it has at most room
  // characters, and otherwise a label of room characters made of parts of
  // handle joined by "…", one that no other handle that is shortened too
  // could be read as (handles that fit are shown whole, so a shortened label
  // never matches them). It first tries a start and an end, the split
  // nearest 45% start / 55% end first, since generated handles usually
  // differ at the end. When every split fits another handle, as when two
  // handles differ only in their middle, it keeps a short start and end and
  // the first middle part that tells them apart, as in "wor…3d-x6…b0c".
  function shortenHandle(handle, handles, room) {
    if (handle.length <= room) return handle;
    const others = handles.filter((other) => other !== handle && other.length > room);
    // Handles hold only letters, digits, "-" and "_", so parts are literal
    // in a pattern; "…" stands for one or more left-out characters.
    const tellsApart = (parts) => {
      const pattern = new RegExp(`^${parts.join(".+")}$`);
      return !others.some((other) => pattern.test(other));
    };
    const kept = room - 1;
    const preferred = Math.max(1, Math.round(kept * 0.45));
    const heads = [preferred];
    for (let step = 1; step < kept; step++) heads.push(preferred - step, preferred + step);
    const split = (head) => [handle.slice(0, head), handle.slice(handle.length - (kept - head))];
    for (const head of heads) {
      if (head >= 1 && head <= kept - 1 && tellsApart(split(head))) return split(head).join("…");
    }
    const ends = Math.max(1, Math.floor((room - 2) / 3));
    const middle = room - 2 - 2 * ends;
    for (let from = ends + 1; middle > 0 && from + middle < handle.length - ends; from++) {
      const parts = [handle.slice(0, ends), handle.slice(from, from + middle), handle.slice(handle.length - ends)];
      if (tellsApart(parts)) return parts.join("…");
    }
    return split(preferred).join("…");
  }

  // laneLabelCharWidth measures one character of the timeline's participant
  // labels (.map-lane-label: 600 weight, 11.5px, monospace, so every
  // character has the same width). Without a canvas it uses the usual
  // monospace advance of 0.6em.
  function laneLabelCharWidth() {
    if (laneLabelCharWidth.cached) return laneLabelCharWidth.cached;
    let measured = 0;
    try {
      const family = getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace";
      const ctx = document.createElement("canvas").getContext?.("2d");
      if (ctx) {
        ctx.font = `600 11.5px ${family}`;
        measured = ctx.measureText("0123456789abcdef").width / 16;
      }
    } catch {
      measured = 0;
    }
    laneLabelCharWidth.cached = measured > 0 ? measured : 11.5 * 0.6;
    return laneLabelCharWidth.cached;
  }

  // render updates the single-row stage header, compact SVG discussion map,
  // side-by-side Plan split pane, participant popover, and flat message stream.
  function render(els, state, actions) {
    if (!state.view) {
      if (els.discussionMapEl) {
        const curMap = mapResizeState.get(els.discussionMapEl);
        curMap?.cancelDrag();
        els.discussionMapEl.hidden = true;
        els.discussionMapEl.inert = false;
        els.discussionMapEl.classList.remove("is-scrollable", "has-earlier", "has-later");
        els.discussionMapEl.replaceChildren();
        if (curMap) {
          curMap.lastMapSig = "";
          curMap.lastRenderSig = "";
        }
      }
      if (els.streamEl) {
        streamRowCaches.delete(els.streamEl);
      }
      if (els.mapToggleBtn) {
        els.mapToggleBtn.hidden = true;
      }
      if (els.planPaneEl) {
        renderPlanPane(els.planPaneEl, state, actions);
      }
      if (els.detailsEl) closeAgentDrawer(els.detailsEl, false);
      if (!state.activeSwarm && state.connectionState === "live") {
        if (els.titleEl) {
          els.titleEl.textContent = "Chorus";
          els.titleEl.title = "Chorus";
        }
        if (els.subtitleEl) {
          els.subtitleEl.textContent = "New workspace";
          els.subtitleEl.classList.remove("is-plan-summary");
          els.subtitleEl.hidden = false;
        }
        if (els.streamEl) {
          replaceKeepingFocus(els.streamEl, [renderColdStart(state, actions)]);
        }
        return;
      }
      const connectingTitle = state.activeSwarm || "Chorus";
      if (els.titleEl) {
        els.titleEl.textContent = connectingTitle;
        els.titleEl.title = connectingTitle;
      }
      if (els.subtitleEl) {
        els.subtitleEl.textContent = state.activeSwarm ? "Connecting…" : "Waiting for workspace";
        els.subtitleEl.classList.remove("is-plan-summary");
        els.subtitleEl.hidden = false;
      }
      if (els.streamEl) {
        els.streamEl.replaceChildren(
          empty(state.activeSwarm ? "Loading conversation" : "Connecting",
            "Connecting to the Chorus server…")
        );
      }
      return;
    }

    const scope = els.scope || deriveScope(state);
    const me = personHandle(state);
    const unansweredKeys = els.unansweredKeys ?? computeAttention(state.view, me, state.acceptedAnswers).unansweredKeys;

    renderStageHeader(els, state);
    renderPlanPane(els.planPaneEl, state, actions);
    renderDiscussionMap(els.discussionMapEl, els.mapToggleBtn, state, actions, unansweredKeys, {
      scope,
      revealSelection: Boolean(els.revealSelection),
      repinMapRight: Boolean(els.repinMapRight),
    });

    if (state.selectedTarget?.kind === "conversations" && state.overviewGrouped) {
      streamRowCaches.delete(els.streamEl);
      els.streamEl.replaceChildren();
      els.streamEl.dataset.targetSig = `${state.activeSwarm}:conversations:grouped`;
      renderInspectedAgent(els.detailsEl, state, actions);
      return;
    }
    const { targetEntries, visible } = scope;
    const byTarget = createTargetLookup(state.view);

    const scrollEl = els.scrollEl || els.streamEl;
    const prevTargetSig = els.streamEl?.dataset.targetSig || "";
    const nextTargetSig = state.selectedTarget?.kind === "conversations"
      ? `${state.activeSwarm}:conversations:${state.conversationFilter || "all"}:feed`
      : `${state.activeSwarm}:${targetKey(state.selectedTarget)}`;
    const switchedTarget = prevTargetSig !== nextTargetSig;
    const resetToTail = switchedTarget || Boolean(els.forceBottom);
    const snapshot = resetToTail ? null : els.scrollSnapshot || captureScrollSnapshot(els.streamEl, scrollEl);

    renderStreamMessages(els.streamEl, visible, targetEntries, state, actions, {
      byTarget,
      me,
      unansweredKeys,
      scrollEl,
      targetSig: nextTargetSig,
      resetToTail,
      anchorKey: snapshot && !snapshot.atBottom ? snapshot.anchorKey : "",
    });
    if (els.streamEl) els.streamEl.dataset.targetSig = nextTargetSig;

    if (els.revealSelection && state.selectedMessage) {
      revealSelectedMessage(els.streamEl, state);
    } else {
      restoreScrollSnapshot(
        els.streamEl,
        scrollEl,
        snapshot,
        resetToTail,
        !switchedTarget && Boolean(els.smoothBottom)
      );
    }

    renderInspectedAgent(els.detailsEl, state, actions);
  }

  // syncPlanToggle updates only the stage header, #plan-pane, and any inline
  // .is-plan-event row button when toggling the Channel Plan split pane so clicks
  // respond in O(1) on the next frame without scanning or re-rendering #message-stream.
  function syncPlanToggle(els, state, actions) {
    if (!state.view) {
      if (els.planPaneEl) renderPlanPane(els.planPaneEl, state, actions);
      return;
    }
    renderStageHeader(els, state);
    renderPlanPane(els.planPaneEl, state, actions);
    const label = state.planOpen ? "Hide plan" : "Show plan";
    for (const child of els.streamEl?.children || []) {
      if (child.classList?.contains("is-plan-event")) {
        const btn = child.querySelector?.(".plan-event-btn");
        if (btn) btn.textContent = label;
      }
    }
    const ch = state.selectedTarget?.kind === "channel"
      ? (state.view.channels || []).find((c) => c.name === state.selectedTarget.name)
      : null;
    const rowCache = els.streamEl ? streamRowCaches.get(els.streamEl) : null;
    if (ch?.pin && rowCache) {
      const pinnedEntry = rowCache.rows.get(`${ch.name}:${ch.pin.seq}`);
      if (pinnedEntry) {
        const btn = pinnedEntry.node?.querySelector?.(".plan-event-btn");
        if (btn) btn.textContent = label;
        pinnedEntry.sig = pinnedEntry.sig.replace(
          /\u0001pinState:[01]\u0001/,
          `\u0001${state.planOpen ? "pinState:1" : "pinState:0"}\u0001`
        );
      }
    }
  }

  // syncMapToggle updates only #btn-toggle-map and #discussion-map when
  // collapsing or expanding the activity timeline, reusing the mounted SVG
  // without re-lexing messages or rebuilding the sidebar.
  function syncMapToggle(els, state, actions) {
    if (!state.view) {
      if (els.discussionMapEl) {
        mapResizeState.get(els.discussionMapEl)?.cancelDrag();
        els.discussionMapEl.hidden = true;
        els.discussionMapEl.classList.remove("is-scrollable", "has-earlier", "has-later");
      }
      if (els.mapToggleBtn) els.mapToggleBtn.hidden = true;
      syncAgentPopover(els.detailsEl);
      return;
    }
    renderStageHeader(els, state);
    if (!els.discussionMapEl) {
      syncAgentPopover(els.detailsEl);
      return;
    }
    const existing = mapResizeState.get(els.discussionMapEl);
    let unansweredKeys = existing?.unansweredKeys;
    if (!unansweredKeys && !state.mapCollapsed) {
      unansweredKeys = computeAttention(state.view, personHandle(state), state.acceptedAnswers).unansweredKeys;
    }
    keepStreamBottom(els.streamEl, () => {
      renderDiscussionMap(els.discussionMapEl, els.mapToggleBtn, state, actions, unansweredKeys || new Set());
    });
    syncAgentPopover(els.detailsEl);
  }

  // keepStreamBottom runs change, which shows or hides the timeline above the
  // message stream, and then puts the stream's bottom edge back on the same
  // place in the conversation. The messages the reader sees do not move: the
  // timeline covers or uncovers the top of the stream instead.
  function keepStreamBottom(streamEl, change) {
    const fromBottom = streamEl
      ? streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight
      : 0;
    change();
    if (!streamEl || !(fromBottom > 0)) return;
    streamEl.scrollTop = Math.max(0, streamEl.scrollHeight - streamEl.clientHeight - fromBottom);
  }

  // syncMapToStream tells the timeline which of the open scope's messages
  // the stream shows, so it can mark them and keep them in view. app.js
  // calls it once per frame while the stream scrolls and after each render.
  // While the reader is at the newest message (state.pinnedToBottom) there
  // is nothing to point out, and the marks fade away.
  function syncMapToStream(els, state) {
    const mapEl = els.discussionMapEl;
    const streamEl = els.streamEl;
    const obsEntry = mapEl ? mapResizeState.get(mapEl) : null;
    if (!obsEntry?.followStream || mapEl.hidden || state.mapCollapsed || streamEl?.hidden) return;
    const kind = state.selectedTarget?.kind || "";
    const trackable = kind === "channel" || kind === "dm" || (kind === "conversations" && !state.overviewGrouped);
    const keys = trackable && !state.pinnedToBottom ? visibleMessageKeys(streamEl) : null;
    obsEntry.followStream(keys && keys.length > 0 ? keys : null, null);
  }

  // visibleMessageKeys returns the (source, seq) keys of message rows at least
  // partly inside streamEl's visible viewport, or null when none is. Rows are
  // in monotonic display order, so it bisects.
  function visibleMessageKeys(streamEl) {
    const rows = [...(streamEl?.querySelectorAll?.("[data-message-key]") || [])];
    if (rows.length === 0 || typeof streamEl.getBoundingClientRect !== "function") return null;
    const view = streamEl.getBoundingClientRect();
    const top = view.top + 8;
    const bottom = view.bottom - 8;
    const firstBelow = (edge, side) => {
      let lo = 0;
      let hi = rows.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (rows[mid].getBoundingClientRect()[side] > edge) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    const first = firstBelow(top, "bottom");
    const last = firstBelow(bottom, "top") - 1;
    if (first >= rows.length || last < first) return null;
    return rows.slice(first, last + 1).map((row) => row.dataset.messageKey);
  }

  // targetKey builds a stable key for the selected conversation view.
  function targetKey(target) {
    if (!target) return "none";
    if (target.kind === "channel") return `ch:${target.name}`;
    if (target.kind === "dm") return `dm:${target.pairKey}`;
    return target.kind;
  }

  // personHandle returns the active human handle derived from ChorusUI or state.view,
  // excluding reserved "all" and handles currently registered as non-human agents.
  function personHandle(state) {
    if (typeof window.ChorusUI?.currentUserHandle === "function") {
      return String(window.ChorusUI.currentUserHandle() || "").trim().replace(/^@/, "");
    }
    const handleRe = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;
    const isAgent = (h) => (state.view?.agents || []).some(
      (a) => a.handle.toLowerCase() === h.toLowerCase() && a.model !== "human"
    );
    const valid = (h) => handleRe.test(h) && h.toLowerCase() !== "all" && !isAgent(h);
    const explicit = String(state.userHandle ?? "").trim().replace(/^@/, "");
    if (valid(explicit)) return explicit;
    for (const a of state.view?.agents || []) {
      if (a.model === "human" && valid(a.handle)) return a.handle;
    }
    for (const ch of state.view?.channels || []) {
      for (const m of ch.messages || []) {
        if (m.human === true && valid(m.sender)) return m.sender;
      }
    }
    for (const ib of state.view?.inboxes || []) {
      for (const m of ib.messages || []) {
        if (m.human === true && valid(m.sender)) return m.sender;
      }
    }
    for (const fallback of ["you", "person", "you-local"]) {
      if (valid(fallback)) return fallback;
    }
    return "";
  }

  // retainedMessages flattens all retained channel and inbox messages sorted
  // chronologically (oldest first).
  function retainedMessages(view) {
    const entries = [];
    for (const channel of view.channels || []) {
      for (const message of channel.messages || []) {
        entries.push({ target: channel.name, message });
      }
    }
    for (const inbox of view.inboxes || []) {
      for (const message of inbox.messages || []) {
        entries.push({ target: `@${inbox.recipient}`, message });
      }
    }
    return entries.sort(compareEntries);
  }

  // compareEntries orders messages oldest-first: within a stream by monotonic
  // server sequence (#1 at top -> #N at bottom), and across streams by timestamp.
  function compareEntries(a, b) {
    if (a.target === b.target && a.message.seq !== b.message.seq) return a.message.seq - b.message.seq;
    if (a.message.sent_at_ms !== b.message.sent_at_ms) return a.message.sent_at_ms - b.message.sent_at_ms;
    if (a.target !== b.target) return a.target.localeCompare(b.target);
    return a.message.seq - b.message.seq;
  }

  // mentionsHandle reports whether message.text contains a standalone @handle mention.
  function mentionsHandle(message, handle) {
    if (!handle) return false;
    return mentionedHandles(message?.text).has(String(handle).toLowerCase());
  }

  // mentionedHandles returns the lowercase handles that text mentions as
  // standalone @handle words. "@codex, @Claude" gives {"codex", "claude"};
  // "user@example.com" gives nothing.
  function mentionedHandles(text) {
    const handles = new Set();
    for (const m of String(text || "").matchAll(/(^|[^A-Za-z0-9_-])@([A-Za-z0-9][A-Za-z0-9_-]{0,31})(?![A-Za-z0-9_-])/g)) {
      handles.add(m[2].toLowerCase());
    }
    return handles;
  }

  // messageAsksForReply tells a question or a request for a decision from a
  // status update, in channels and direct messages alike: "Should I merge?"
  // asks, "Merged." does not. Code spans and blocks do not count.
  function messageAsksForReply(text) {
    const prose = String(text || "")
      .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, " ")
      .replace(/`[^`\n]+`/g, " ");
    if (prose.includes("?")) return true;
    return /\b(?:needs?\s+(?:your\s+)?(?:decision|input|approval|sign-?off|review)|blocking\s+on|blocked\s+on|please\s+(?:confirm|approve|choose|decide|advise|let\s+(?:me|us)\s+know)|waiting\s+(?:on|for)\s+@)/i.test(prose);
  }

  // computeAttention finds the questions addressed to the person that are still
  // unanswered, and the newest one per conversation to choose an initial view.
  // It also supplies the tab count, the inline reply cues and the question the
  // message box offers to answer. Each question is answered on its own: in a
  // channel, by a later reply of the person's to it, or by a later post of
  // theirs that mentions whoever asked; in a direct conversation, by any later
  // message of theirs to the asker, since every such message is addressed to
  // the asker.
  function computeAttention(view, me, acceptedAnswers = null) {
    const byChannel = new Map();
    const byDMPair = new Map();
    const incoming = [];
    const unansweredKeys = new Set();
    if (!view || !me) {
      return { unansweredTotal: 0, byChannel, byDMPair, incoming, unansweredKeys };
    }
    let unansweredTotal = 0;
    // Handles that differ only by case belong to different people and agents,
    // so the person's own messages and inbox match their exact handle.
    const isMine = (m) => m.sender === me;

    for (const ch of view.channels || []) {
      // The person's own posts in this channel answer the questions they reply
      // to and every earlier question from each handle they mention.
      const repliedSeqs = new Set();
      const lastMentionSeq = new Map();
      for (const m of ch.messages || []) {
        if (m.sender !== me) continue;
        // A reply names an earlier message. One that names a number no
        // message had yet answers nothing: the message stored later under
        // that number is not what it replied to.
        if (m.reply_to && m.reply_to < m.seq) repliedSeqs.add(m.reply_to);
        for (const handle of mentionedHandles(m.text)) {
          lastMentionSeq.set(handle, Math.max(lastMentionSeq.get(handle) || 0, m.seq));
        }
      }
      for (const a of acceptedAnswers || []) {
        if (a.target !== ch.name || a.sender !== me) continue;
        if (a.replyTo && a.replyTo < a.seq) repliedSeqs.add(a.replyTo);
        for (const handle of a.mentions || []) {
          lastMentionSeq.set(handle, Math.max(lastMentionSeq.get(handle) || 0, a.seq));
        }
      }
      let newestUnansweredMs;
      for (const m of ch.messages || []) {
        // A departure line (m.gone) is addressed to nobody.
        if (m.sender === me || m.gone) continue;
        if (ch.pin && ch.pin.seq === m.seq) continue;
        // A reply addresses the exact author, even after the parent post is trimmed.
        const addressed = m.reply_to
          ? m.reply_to_sender === me
          : ALL_MENTION.test(m.text) || mentionsHandle(m, me);
        if (!addressed) continue;
        const key = `${ch.name}:${m.seq}`;
        incoming.push({ target: ch.name, message: m });
        const answered = repliedSeqs.has(m.seq) || (lastMentionSeq.get(m.sender.toLowerCase()) || 0) > m.seq;
        if (!answered && messageAsksForReply(m.text)) {
          unansweredKeys.add(key);
          unansweredTotal++;
          newestUnansweredMs = Math.max(newestUnansweredMs ?? 0, m.sent_at_ms);
        }
      }
      if (newestUnansweredMs !== undefined) {
        byChannel.set(ch.name, newestUnansweredMs);
      }
    }

    // Handles that differ only by case are different agents, so a direct
    // message answers only the exact handle it went to.
    const lastMineDMByPeer = new Map();
    for (const ib of view.inboxes || []) {
      for (const m of ib.messages || []) {
        if (isMine(m)) {
          lastMineDMByPeer.set(ib.recipient, Math.max(lastMineDMByPeer.get(ib.recipient) || 0, m.sent_at_ms));
        }
      }
    }
    for (const a of acceptedAnswers || []) {
      if (a.peer && a.sender === me) {
        lastMineDMByPeer.set(a.peer, Math.max(lastMineDMByPeer.get(a.peer) || 0, a.sentAtMs));
      }
    }
    for (const ib of view.inboxes || []) {
      if (ib.recipient !== me) continue;
      for (const m of ib.messages || []) {
        if (isMine(m)) continue;
        const key = `@${ib.recipient}:${m.seq}`;
        incoming.push({ target: `@${ib.recipient}`, message: m });
        const repliedAt = lastMineDMByPeer.get(m.sender) || 0;
        if (m.sent_at_ms > repliedAt && messageAsksForReply(m.text)) {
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

  // conversationForEntry maps a retained { target, message } entry to its
  // canonical channel or DM conversation target descriptor.
  function conversationForEntry(entry) {
    if (entry.target.startsWith("#")) {
      return { kind: "channel", name: entry.target };
    }
    const recipient = entry.target.slice(1);
    const sender = entry.message.sender;
    const [a, b] = sender <= recipient ? [sender, recipient] : [recipient, sender];
    return { kind: "dm", pairKey: `${a}↔${b}`, a, b };
  }

  // sourceBadgeInfo builds the clickable conversation label and navKey for a
  // message row rendered inside All conversations.
  function sourceBadgeInfo(entry, me) {
    const target = conversationForEntry(entry);
    if (target.kind === "channel") {
      return { target, label: target.name, navKey: `channel:${target.name}` };
    }
    const peer = window.ChorusUI?.dmPeer ? window.ChorusUI.dmPeer(target, me) : (target.a === me ? target.b : target.b === me ? target.a : "");
    return {
      target,
      label: peer ? `DM · @${peer}` : `DM · @${target.a} ↔ @${target.b}`,
      navKey: `dm:${target.pairKey}`,
    };
  }

  // createTargetLookup indexes a target's retained entries on demand within a
  // single render pass so parent-reply quotes and #channel#seq links resolve
  // without flattening or sorting unrelated conversations.
  function createTargetLookup(view) {
    const perRender = new Map();
    return {
      get(targetName) {
        if (perRender.has(targetName)) return perRender.get(targetName);
        let seqMap = null;
        if (targetName.startsWith("#")) {
          const ch = (view?.channels || []).find((c) => c.name === targetName);
          if (ch?.messages?.length) {
            seqMap = new Map();
            for (const message of ch.messages) {
              seqMap.set(message.seq, { target: targetName, message });
            }
          }
        } else if (targetName.startsWith("@")) {
          const recipient = targetName.slice(1);
          const ib = (view?.inboxes || []).find((i) => i.recipient === recipient);
          if (ib?.messages?.length) {
            seqMap = new Map();
            for (const message of ib.messages) {
              seqMap.set(message.seq, { target: targetName, message });
            }
          }
        }
        perRender.set(targetName, seqMap);
        return seqMap;
      },
    };
  }

  // targetEntriesForScope collects and orders only the active target's entries:
  // a single channel or DM touches only its own messages, and All conversations
  // sorts the matching non-departure feed once.
  function targetEntriesForScope(state) {
    const view = state?.view;
    if (!view) return [];
    const target = state.selectedTarget;
    if (!target) return retainedMessages(view);
    if (target.kind === "workspace") return [];
    if (target.kind === "conversations") {
      if (state.overviewGrouped) return [];
      const filter = state.conversationFilter || "all";
      const me = filter === "all" ? "" : personHandle(state);
      const out = [];
      if (filter === "all" || filter === "channels") {
        for (const channel of view.channels || []) {
          if (filter !== "all") {
            const conv = { kind: "channel", name: channel.name };
            const group = window.ChorusUI?.conversationGroup
              ? window.ChorusUI.conversationGroup(conv, me)
              : "channels";
            if (group !== filter) continue;
          }
          for (const message of channel.messages || []) {
            if (!message.gone) out.push({ target: channel.name, message });
          }
        }
      }
      if (filter !== "channels") {
        for (const inbox of view.inboxes || []) {
          const recipient = inbox.recipient;
          const targetAddr = `@${recipient}`;
          for (const message of inbox.messages || []) {
            if (message.gone) continue;
            if (filter !== "all") {
              const [a, b] = message.sender <= recipient
                ? [message.sender, recipient]
                : [recipient, message.sender];
              const conv = { kind: "dm", pairKey: `${a}↔${b}`, a, b };
              const group = window.ChorusUI?.conversationGroup
                ? window.ChorusUI.conversationGroup(conv, me)
                : (a === me || b === me ? "mine" : "team");
              if (group !== filter) continue;
            }
            out.push({ target: targetAddr, message });
          }
        }
      }
      return out.sort((a, b) => a.message.sent_at_ms - b.message.sent_at_ms
        || a.target.localeCompare(b.target) || a.message.seq - b.message.seq);
    }
    if (target.kind === "channel") {
      const ch = (view.channels || []).find((c) => c.name === target.name);
      if (!ch?.messages?.length) return [];
      return ch.messages
        .map((message) => ({ target: ch.name, message }))
        .sort(compareEntries);
    }
    if (target.kind === "dm") {
      const [pairA = "", pairB = ""] = (target.a && target.b)
        ? [target.a, target.b]
        : String(target.pairKey || "").split("↔");
      const out = [];
      for (const inbox of view.inboxes || []) {
        const recipient = inbox.recipient;
        if (recipient !== pairA && recipient !== pairB) continue;
        const targetAddr = `@${recipient}`;
        for (const message of inbox.messages || []) {
          const [a, b] = message.sender <= recipient
            ? [message.sender, recipient]
            : [recipient, message.sender];
          if (`${a}↔${b}` === target.pairKey) {
            out.push({ target: targetAddr, message });
          }
        }
      }
      return out.sort(compareEntries);
    }
    return retainedMessages(view);
  }

  // Member filtering matches an exact sender and excludes system departures.
  function matchesMember(message, handle) {
    return !handle || (!message?.gone && message?.sender === handle);
  }

  // The stream combines the sender filter with the reader’s text query.
  function matches(entry, state) {
    if (!matchesMember(entry.message, state.memberFilter)) return false;
    if (!state.searchQuery) return true;
    if (window.ChorusUI?.matchesSearch) {
      return window.ChorusUI.matchesSearch(entry.target, entry.message, state.searchQuery);
    }
    return `${entry.target} @${entry.message.sender} #${entry.message.seq} ${entry.message.text}`
      .toLowerCase()
      .includes(String(state.searchQuery).toLowerCase());
  }

  // deriveScope computes the active target's ordered entries, filtered visible
  // rows, and newest visible coordinate once per render so tail tracking, the
  // unified All timeline, and #message-stream share one derivation.
  function deriveScope(state) {
    if (!state?.view) return { targetEntries: [], visible: [], tailKey: "" };
    const targetEntries = targetEntriesForScope(state);
    const hasFilter = Boolean(state.memberFilter || state.searchQuery);
    const visible = hasFilter ? targetEntries.filter((entry) => matches(entry, state)) : targetEntries;
    const tail = state.selectedTarget && visible.length > 0 ? coordinate(visible[visible.length - 1]) : "";
    return { targetEntries, visible, tailKey: tail };
  }

  // renderStageHeader updates the single conversation header row, folding the
  // channel's goal headline into #active-subtitle when pinned and omitting
  // redundant title text whenever a scope chip right below already names it.
  function renderStageHeader(els, state) {
    const target = state.selectedTarget;
    const channels = state.view.channels || [];
    const chipShowsScope = Boolean(window.ChorusUI?.hasMultiConversationScope?.())
      && (target?.kind === "channel" || target?.kind === "dm");
    let title = state.activeSwarm || "Chorus";
    let accessibleTitle = "";
    let subtitle = "";
    let activeChannel = null;

    if (target?.kind === "conversations") {
      const unfilteredAll = state.conversationFilter === "all"
        && !state.memberFilter
        && !state.searchQuery
        && !state.overviewGrouped;
      title = unfilteredAll ? "All conversations" : "Conversations";
    } else if (target?.kind === "channel") {
      title = chipShowsScope ? "Channel" : target.name;
      accessibleTitle = chipShowsScope ? `Channel ${target.name}` : "";
      activeChannel = channels.find((c) => c.name === target.name) || null;
      if (activeChannel?.pin && !state.planOpen) {
        subtitle = cleanPinHeadline(activeChannel.pin.text);
      } else if (!activeChannel?.pin) {
        subtitle = activeChannel?.topic || "";
      }
    } else if (target?.kind === "dm") {
      // The dashboard's dmPeer finds the other participant: in Sam ↔ sam,
      // sam's peer is Sam.
      const peerHandle = window.ChorusUI?.dmPeer?.(target, personHandle(state)) || "";
      const dmName = peerHandle ? `@${peerHandle}` : `@${target.a} ↔ @${target.b}`;
      const dmKind = peerHandle ? "Direct message" : "Team DM";
      title = chipShowsScope ? dmKind : dmName;
      accessibleTitle = chipShowsScope ? `${dmKind} ${dmName}` : "";
      if (!peerHandle) {
        subtitle = "You are not in this conversation";
      } else {
        const peer = (state.view.agents || []).find((a) => a.handle === peerHandle);
        subtitle = peer?.role || peer?.model || "";
      }
    } else {
      const me = personHandle(state);
      const liveAgents = (state.view.agents || []).filter(
        (a) => a.model !== "human" && a.handle !== me
      );
      subtitle = liveAgents.length > 0 ? "Ready to start" : "New workspace";
    }

    if (els.titleEl) {
      els.titleEl.textContent = title;
      els.titleEl.title = accessibleTitle || title;
      if (accessibleTitle) els.titleEl.setAttribute("aria-label", accessibleTitle);
      else els.titleEl.removeAttribute("aria-label");
    }
    if (els.subtitleEl) {
      els.subtitleEl.textContent = subtitle;
      els.subtitleEl.classList.toggle("is-plan-summary", Boolean(activeChannel?.pin));
      els.subtitleEl.title = activeChannel?.pin
        ? `${subtitle} — ${state.planOpen ? "Hide plan" : "Show plan"}`
        : subtitle;
      els.subtitleEl.hidden = !subtitle;
    }

    syncPaneToggle(els.planToggleBtn, Boolean(activeChannel?.pin), Boolean(state.planOpen), "plan");
  }

  // syncPaneToggle shows button, the Timeline or Plan toggle in the stage
  // header, only while the open conversation has that pane (available), and
  // states whether the pane is open: aria-expanded, which also draws the
  // icon's filled pane, and a tooltip naming what a click does, such as
  // "Hide plan".
  function syncPaneToggle(button, available, open, pane) {
    if (!button) return;
    button.hidden = !available;
    if (!available) return;
    button.setAttribute("aria-expanded", String(open));
    button.title = `${open ? "Hide" : "Show"} ${pane}`;
  }

  // MIN_MAP_TURN_STEP_PX is the minimum horizontal distance between adjacent
  // message dots in #discussion-map so every r="12.5" (25x25px) hit target stays
  // distinct and horizontally scrollable across hundreds of turns.
  const MIN_MAP_TURN_STEP_PX = 28;

  // MAP_FOLLOW_MARGIN_PX is the room the timeline keeps between its edge
  // and the dots of the messages the stream shows when it follows the stream.
  const MAP_FOLLOW_MARGIN_PX = 28;

  // calendarDayKey formats a millisecond timestamp into a local YYYY-M-D bucket.
  function calendarDayKey(milliseconds) {
    const d = new Date(Number(milliseconds) || 0);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  }

  // estimateTickBounds computes the horizontal [left, right] pixel interval and
  // text-anchor x coordinate for a 10.5px tabular-nums timeline label.
  function estimateTickBounds(cx, label, anchor, svgWidth) {
    const labelX = anchor === "start"
      ? Math.max(6, cx - 4)
      : anchor === "end"
        ? Math.min(svgWidth - 6, cx + 4)
        : cx;
    const width = Math.ceil(String(label).length * 6.5) + 8;
    if (anchor === "start") {
      return { labelX, left: labelX, right: labelX + width };
    }
    if (anchor === "end") {
      return { labelX, left: labelX - width, right: labelX };
    }
    return { labelX, left: labelX - width / 2, right: labelX + width / 2 };
  }

  // selectTimelineTicks chooses non-overlapping timestamp markers across the
  // SVG discussion map's horizontal plot using rendered label-width bounds,
  // formatting calendar transitions when a channel spans multiple days.
  function selectTimelineTicks(turns, xOf, svgWidth, overflows, includeSource) {
    const firstTime = turns[0].message.sent_at_ms;
    const lastTime = turns.at(-1).message.sent_at_ms;
    const firstDay = calendarDayKey(firstTime);
    const lastDay = calendarDayKey(lastTime);
    const multiDay = firstDay !== lastDay;
    const minGapPx = multiDay ? 148 : 112;
    const reference = ({ target, message }) => includeSource ? `${target} #${message.seq}` : `#${message.seq}`;

    const firstLabel = multiDay ? shortDateClock(firstTime) : clock(firstTime);
    const firstBounds = estimateTickBounds(xOf(0), firstLabel, "start", svgWidth);
    const ticks = [{
      idx: 0,
      cx: xOf(0),
      label: firstLabel,
      baseLabel: firstLabel,
      day: firstDay,
      anchor: "start",
      ...firstBounds,
    }];
    if (turns.length === 1) return ticks;

    const endIdx = turns.length - 1;
    const endCx = xOf(endIdx);
    const endDay = lastDay;

    for (let idx = 1; idx < endIdx; idx++) {
      const cx = xOf(idx);
      const prev = ticks.at(-1);
      if (cx - prev.cx < minGapPx) continue;
      const time = turns[idx].message.sent_at_ms;
      const dKey = calendarDayKey(time);
      const baseLabel = (multiDay && dKey !== prev.day)
        ? shortDateClock(time)
        : clock(time);
      const sameMinute = baseLabel === prev.baseLabel || baseLabel === prev.label;
      if (sameMinute && (!overflows || cx - prev.cx < 260)) continue;
      const candLabel = sameMinute ? `${reference(turns[idx])} · ${baseLabel}` : baseLabel;
      const candBounds = estimateTickBounds(cx, candLabel, "middle", svgWidth);
      if (candBounds.left < prev.right + 20) continue;

      const tentativeEndBase = (multiDay && endDay !== dKey)
        ? shortDateClock(lastTime)
        : clock(lastTime);
      const tentativeEndLabel = tentativeEndBase === baseLabel
        ? `${reference(turns[endIdx])} · ${tentativeEndBase}`
        : tentativeEndBase;
      const tentativeEndBounds = estimateTickBounds(endCx, tentativeEndLabel, "end", svgWidth);
      if (candBounds.right > tentativeEndBounds.left - 20) continue;

      ticks.push({
        idx,
        cx,
        label: candLabel,
        baseLabel,
        day: dKey,
        anchor: "middle",
        ...candBounds,
      });
    }

    const prev = ticks.at(-1);
    const endBase = (multiDay && endDay !== prev.day)
      ? shortDateClock(lastTime)
      : clock(lastTime);
    const endLabel = (endBase === prev.baseLabel || endBase === prev.label)
      ? `${reference(turns[endIdx])} · ${endBase}`
      : endBase;
    const endBounds = estimateTickBounds(endCx, endLabel, "end", svgWidth);
    if (endBounds.left >= prev.right + 16) {
      ticks.push({
        idx: endIdx,
        cx: endCx,
        label: endLabel,
        baseLabel: endBase,
        day: endDay,
        anchor: "end",
        ...endBounds,
      });
    }
    return ticks;
  }

  // mapScrollLimit uses the mounted plot's dimensions, or the calculated
  // dimensions before the browser lays it out.
  function mapScrollLimit(scroller) {
    const width = scroller.clientWidth || Number(scroller.dataset.plotWidth);
    return Math.max(0, (scroller.scrollWidth || Number(scroller.dataset.svgWidth)) - width);
  }

  // bindMapDrag lets a mouse pan the native scroller without taking over dot
  // clicks, the scrollbar, or the browser's touch gestures.
  function bindMapDrag(obsEntry, mapEl) {
    const scroller = obsEntry.scrollerEl;
    let drag;
    let suppressClick = false;

    const finish = (event) => {
      if (!drag || (event?.pointerId !== undefined && event.pointerId !== drag.id)) return;
      const { id, active, listeners } = drag;
      drag = null;
      listeners.abort();
      scroller.classList.remove("is-dragging");
      if (active) {
        // New messages may have extended the plot since the last pointer move.
        obsEntry.pinnedRight = mapScrollLimit(scroller) - scroller.scrollLeft <= 24;
      }
      if (scroller.hasPointerCapture(id)) {
        try {
          scroller.releasePointerCapture(id);
        } catch (error) {
          // The browser can retire the pointer before delivering cancellation.
          if (error.name !== "NotFoundError") throw error;
        }
      }
    };

    const move = (event) => {
      if (event.pointerId !== drag.id) return;
      if (!(event.buttons & 1)) {
        finish(event);
        return;
      }
      const dx = event.clientX - drag.x;
      if (!drag.active) {
        // A few pixels of hand movement during a click should still open the dot.
        if (Math.abs(dx) < 4) return;
        drag.active = true;
        suppressClick = true;
        scroller.classList.add("is-dragging");
        cancelSmoothMapScroll(obsEntry);
        scroller.setPointerCapture(drag.id);
      }
      event.preventDefault();
      drag.x = event.clientX;
      const limit = mapScrollLimit(scroller);
      const next = Math.max(0, Math.min(limit, scroller.scrollLeft - dx));
      obsEntry.pinnedRight = limit - next <= 24;
      scrollMapHorizontally(obsEntry, next);
    };

    scroller.addEventListener("pointerdown", (event) => {
      if (drag) return;
      suppressClick = false;
      if (event.pointerType !== "mouse" || event.button !== 0 || event.ctrlKey
        || !mapEl.classList.contains("is-scrollable")) return;
      if (obsEntry.railEl.contains(event.target)) return;
      if (event.target === scroller) {
        const box = scroller.getBoundingClientRect();
        if (event.clientY >= box.top + scroller.clientHeight
          || event.clientX >= box.left + scroller.clientWidth) return;
      }

      // Listen beyond the plot from pointerdown. Capture only after the gesture
      // becomes a drag so the browser can still deliver a plain click to a dot.
      const listeners = new AbortController();
      drag = { id: event.pointerId, x: event.clientX, active: false, listeners };
      const options = { signal: listeners.signal };
      window.addEventListener("pointermove", move, options);
      window.addEventListener("pointerup", finish, options);
      window.addEventListener("pointercancel", finish, options);
      window.addEventListener("blur", finish, options);
    });
    scroller.addEventListener("lostpointercapture", (event) => {
      // Window listeners still track the gesture while the mouse is held.
      if (!(event.buttons & 1)) finish(event);
    });
    scroller.addEventListener("click", (event) => {
      if (!suppressClick || event.detail === 0) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, { capture: true });
    return finish;
  }

  // cancelSmoothMapScroll halts an in-flight programmatic horizontal map scroll
  // in place when the reader pans left manually.
  function cancelSmoothMapScroll(obsEntry) {
    if (!obsEntry || !obsEntry.smoothLeftActive) return;
    const scrollerEl = obsEntry.scrollerEl;
    obsEntry.smoothLeftToken++;
    if (obsEntry.smoothCleanup) {
      obsEntry.smoothCleanup();
      obsEntry.smoothCleanup = null;
    }
    obsEntry.smoothLeftActive = false;
    obsEntry.smoothTargetLeft = 0;
    if (scrollerEl) {
      if (typeof scrollerEl.scrollTo === "function") {
        scrollerEl.scrollTo({ left: scrollerEl.scrollLeft, behavior: "auto" });
      }
      const maxLeft = mapScrollLimit(scrollerEl);
      obsEntry.pinnedRight = maxLeft - (scrollerEl.scrollLeft || 0) <= 24;
      obsEntry.syncWindow?.();
    }
  }

  // scrollMapHorizontally updates .map-scroller's horizontal scroll position
  // either instantly or smoothly while guarding intermediate scroll frames so
  // pinnedRight does not unpin unless the reader scrolls left.
  function scrollMapHorizontally(obsEntry, targetLeft, smooth = false) {
    const scrollerEl = obsEntry?.scrollerEl;
    if (!scrollerEl) return;
    const clamped = Math.max(0, targetLeft);
    if (smooth && obsEntry.smoothLeftActive && Math.abs(clamped - (obsEntry.smoothTargetLeft || 0)) <= 2) {
      obsEntry.syncWindow?.();
      return;
    }
    if (obsEntry.smoothCleanup) {
      obsEntry.smoothCleanup();
      obsEntry.smoothCleanup = null;
    }
    const reducedMotion = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    if (!smooth || reducedMotion || typeof scrollerEl.scrollTo !== "function" || Math.abs(clamped - (scrollerEl.scrollLeft || 0)) <= 1) {
      obsEntry.smoothLeftToken++;
      obsEntry.smoothLeftActive = false;
      obsEntry.smoothTargetLeft = 0;
      scrollerEl.scrollLeft = clamped;
      obsEntry.syncWindow?.();
      return;
    }

    const token = ++obsEntry.smoothLeftToken;
    obsEntry.smoothLeftActive = true;
    obsEntry.lastScrollLeft = scrollerEl.scrollLeft || 0;
    obsEntry.smoothTargetLeft = clamped;
    const result = scrollerEl.scrollTo({ left: clamped, behavior: "smooth" });
    obsEntry.syncWindow?.();
    const settle = () => {
      if (token !== obsEntry.smoothLeftToken) return;
      if (obsEntry.smoothCleanup) {
        obsEntry.smoothCleanup();
        obsEntry.smoothCleanup = null;
      }
      obsEntry.smoothLeftActive = false;
      obsEntry.smoothTargetLeft = 0;
      obsEntry.syncWindow?.();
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
    obsEntry.smoothCleanup = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = 0;
      }
      scrollerEl.removeEventListener?.("scrollend", settle);
      scrollerEl.removeEventListener?.("scroll", onScroll);
    };
    scrollerEl.addEventListener?.("scrollend", settle, { once: true });
    scrollerEl.addEventListener?.("scroll", onScroll, { passive: true });
    idleTimer = setTimeout(settle, 120);
  }

  // discussionTurns keeps the source address of every plotted message. Both
  // directions of a DM go in the same conversation, but @sam:1 and @bot:1
  // still name different messages.
  function discussionTurns(state, channel) {
    const turns = [];
    const selected = state.selectedTarget;
    const overview = selected?.kind === "conversations";
    const filter = state.conversationFilter;
    const me = overview ? personHandle(state) : "";

    function addConversation(conversation, messages, pinSeq) {
      if (overview && filter !== "all" && window.ChorusUI.conversationGroup(conversation, me) !== filter) return;
      for (const message of messages || []) {
        // A departure notice does not stand for a message someone sent.
        if (message.gone) continue;
        const target = conversation.kind === "channel" ? conversation.name : message.target;
        const turn = { target, message, key: `${target}:${message.seq}`, isPin: message.seq === pinSeq };
        if ((!overview && !state.memberFilter) || matches(turn, state)) turns.push(turn);
      }
    }

    if (channel) {
      addConversation(selected, channel.messages, channel.pin?.seq);
      return turns;
    }
    if (overview) {
      for (const ch of state.view.channels || []) {
        addConversation({ kind: "channel", name: ch.name }, ch.messages, ch.pin?.seq);
      }
    }
    for (const { a, b, pairKey, messages } of state.pairedDMs || []) {
      if (overview || (selected?.kind === "dm" && selected.pairKey === pairKey)) {
        addConversation({ kind: "dm", a, b, pairKey }, messages);
      }
    }
    return turns;
  }

  // discussionConnections uses channel sequence numbers for explicit replies.
  // A mention can link the addressed author's next turn in the same retained
  // channel. Reading the unfiltered channel prevents filters from making two
  // messages appear consecutive. DM reply numbers cannot identify a parent.
  function discussionConnections(turns, idxByKey, channels) {
    const connections = new Map();
    turns.forEach(({ target, message }, index) => {
      if (!target.startsWith("#") || !message.reply_to || message.reply_to >= message.seq) return;
      const parent = idxByKey.get(`${target}:${message.reply_to}`);
      if (parent !== undefined) connections.set(index, { parent, inferred: false });
    });
    for (const channel of channels) {
      let previous;
      let lastSequence = 0;
      for (const message of channel.messages || []) {
        if (message.seq !== lastSequence + 1) previous = undefined;
        lastSequence = message.seq;
        if (message.gone) continue;

        const before = previous;
        previous = message;
        if (!before || message.reply_to || message.seq === channel.pin?.seq || before.sender === message.sender) continue;
        const parent = idxByKey.get(`${channel.name}:${before.seq}`);
        const child = idxByKey.get(`${channel.name}:${message.seq}`);
        if (parent !== undefined && child !== undefined && mentionsHandle(before, message.sender)) {
          connections.set(child, { parent, inferred: true });
        }
      }
    }
    return connections;
  }

  // resizeMapKeepingStream leaves the live stream glide to its resize
  // observer. A reader scrolled back keeps the message they were looking at.
  function resizeMapKeepingStream(entry, resize) {
    if (entry.state.pinnedToBottom) resize();
    else keepStreamBottom(document.getElementById("message-stream"), resize);
  }

  // measureMapScrollbar accounts for the space under the axis on browsers
  // with classic scrollbars. Overlay scrollbars consume no layout space.
  function measureMapScrollbar(entry) {
    const scroller = entry.scrollerEl;
    const height = `${(scroller.offsetHeight ?? scroller.clientHeight) - scroller.clientHeight}px`;
    const previousHeight = scroller.style.getPropertyValue?.("--map-scrollbar-height") || "0px";
    if (previousHeight !== height) {
      resizeMapKeepingStream(entry, () => scroller.style.setProperty("--map-scrollbar-height", height));
    }
  }

  // mapTopLane reads the row at the top of the scrolled timeline before it
  // is redrawn. A timeline at its start continues to show the first row.
  function mapTopLane(entry, scrollTop = entry.scrollerEl.scrollTop) {
    if (scrollTop <= 0) return undefined;
    const pitch = Number(entry.scrollerEl.dataset.laneHeight);
    return entry.railEl.querySelector(".map-row-targets")?.children[Math.round(scrollTop / pitch)]?.dataset.handle;
  }

  // renderDiscussionMap plots the retained messages for the open conversation
  // or overview. Senders enter and leave the visible rows as the reader pans,
  // while the plot and timestamps keep their horizontal positions.
  function renderDiscussionMap(mapEl, toggle, state, actions, unansweredKeys, opts = {}) {
    if (!mapEl) return;
    const channel = state.selectedTarget?.kind === "channel"
      ? (state.view?.channels || []).find((c) => c.name === state.selectedTarget.name)
      : null;
    const reuseScopeTurns = Boolean(
      opts.scope && state.selectedTarget?.kind === "conversations" && !state.overviewGrouped
    );
    let turns;
    if (reuseScopeTurns) {
      const activePins = new Map();
      for (const ch of state.view?.channels || []) {
        if (ch.pin?.seq) activePins.set(ch.name, ch.pin.seq);
      }
      turns = opts.scope.visible.map(({ target, message }) => ({
        target,
        message,
        key: `${target}:${message.seq}`,
        isPin: target.startsWith("#") && activePins.get(target) === message.seq,
      }));
    } else {
      turns = discussionTurns(state, channel);
    }
    const available = turns.length >= 2 || (turns.length === 1 &&
      (Boolean(state.memberFilter) || state.selectedTarget?.kind === "conversations"));
    syncPaneToggle(toggle, available, !state.mapCollapsed, "timeline");
    const existing = mapResizeState.get(mapEl);
    if (!available) {
      if (existing) {
        existing.cancelDrag();
        existing.lastMapSig = "";
        existing.lastRenderSig = "";
        existing.syncWindow = null;
      }
      mapEl.hidden = true;
      mapEl.inert = false;
      mapEl.classList.remove("is-scrollable", "has-earlier", "has-later");
      mapEl.replaceChildren();
      return;
    }

    let obsEntry = existing;
    if (!obsEntry) {
      const frameEl = element("div", "map-frame");
      frameEl.setAttribute("dir", "ltr");
      // One scroller moves the lanes in both directions under a capped
      // height. The participant labels (rail) keep to its start edge and the
      // time axis to its bottom edge with sticky positioning, so they move
      // with the plot in the same frame instead of following scroll events.
      const railEl = element("div", "map-rail");
      const plotEl = element("div", "map-plot");
      const axisEl = element("div", "map-axis");
      const scrollerEl = element("div", "map-scroller scroller", railEl, plotEl, element("div", "map-corner"), axisEl);
      const connectionHintEl = element("div", "map-connection-hint");
      connectionHintEl.hidden = true;
      connectionHintEl.setAttribute("aria-hidden", "true");
      frameEl.append(element("div", "map-viewport", scrollerEl), connectionHintEl);
      obsEntry = {
        state,
        actions,
        unansweredKeys,
        frameEl,
        railEl,
        plotEl,
        axisEl,
        connectionHintEl,
        scrollerEl,
        syncWindow: null,
        lastWidth: 0,
        rafId: 0,
        wasCollapsed: false,
        savedScrollLeft: 0,
        savedScrollTop: 0,
        pinnedRight: true,
        rovingKey: "",
        lastMapSig: "",
        lastRenderSig: "",
        lastTailKey: "",
        smoothLeftActive: false,
        smoothLeftToken: 0,
        lastScrollLeft: 0,
        smoothTargetLeft: 0,
        smoothCleanup: null,
      };
      obsEntry.cancelDrag = bindMapDrag(obsEntry, mapEl);
      frameEl.addEventListener("wheel", (ev) => {
        if (ev.ctrlKey || !mapEl.classList.contains("is-scrollable")) return;

        // Let the browser handle horizontal gestures over the plot. Route a
        // mouse wheel or a gesture over the fixed labels to the same plot.
        const mode = ev.deltaMode;
        if (plotEl.contains(ev.target) && ev.deltaX) {
          if (ev.deltaX < 0) cancelSmoothMapScroll(obsEntry);
          return;
        }
        // While the lanes overflow the capped height, a vertical wheel scrolls
        // them natively instead of panning the time axis.
        if (!ev.deltaX && scrollerEl.scrollHeight > scrollerEl.clientHeight + 1) return;
        if (!ev.cancelable) return;
        const step = mode === 1 ? MIN_MAP_TURN_STEP_PX : mode === 2 ? scrollerEl.clientWidth : 1;
        const maxLeft = mapScrollLimit(scrollerEl);
        const current = scrollerEl.scrollLeft;
        const next = Math.max(0, Math.min(maxLeft, current + (ev.deltaX || ev.deltaY) * step));
        if (next === current) return;

        ev.preventDefault();
        obsEntry.pinnedRight = maxLeft - next <= 24;
        scrollMapHorizontally(obsEntry, next);
      }, { passive: false });
      scrollerEl.addEventListener("scroll", () => {
        const cur = mapResizeState.get(mapEl);
        if (!cur) return;
        cur.syncWindow?.();
        const maxLeft = mapScrollLimit(scrollerEl);
        const curLeft = scrollerEl.scrollLeft || 0;
        if (cur.smoothLeftActive) {
          if (curLeft < cur.lastScrollLeft - 2) {
            cancelSmoothMapScroll(cur);
          } else {
            cur.lastScrollLeft = Math.max(cur.lastScrollLeft, curLeft);
            if (maxLeft - curLeft <= 24) {
              if (cur.smoothCleanup) {
                cur.smoothCleanup();
                cur.smoothCleanup = null;
              }
              cur.smoothLeftActive = false;
              cur.smoothTargetLeft = 0;
            }
            cur.pinnedRight = true;
          }
        } else {
          cur.pinnedRight = maxLeft - curLeft <= 24;
        }
      }, { passive: true });
      mapResizeState.set(mapEl, obsEntry);
      if (typeof ResizeObserver === "function") {
        const schedule = typeof requestAnimationFrame === "function"
          ? requestAnimationFrame
          : (fn) => setTimeout(fn, 0);
        const flushMeasuredResize = () => {
          const cur = mapResizeState.get(mapEl);
          if (!cur || mapEl.hidden || cur.state?.mapCollapsed) return;
          measureMapScrollbar(cur);
          const w = Math.round(mapEl.clientWidth || 0);
          if (w > 0 && w !== cur.lastWidth) {
            // A redraw at a new width can show a different number of lanes,
            // so the stream below keeps its messages where they were.
            keepStreamBottom(document.getElementById("message-stream"), () => {
              renderDiscussionMap(mapEl, toggle, cur.state, cur.actions, cur.unansweredKeys);
            });
            if (cur.state?.pinnedToBottom) {
              const scroller = document.getElementById("message-stream");
              if (scroller) {
                if (typeof window.ChorusUI?.scrollStreamToBottom === "function") {
                  window.ChorusUI.scrollStreamToBottom(scroller, false);
                } else {
                  scroller.scrollTop = scroller.scrollHeight;
                }
              }
            }
          }
        };
        // The Plan pane takes or frees its width at once, so one resize
        // follows each toggle and the timeline redraws on the next frame.
        const ro = new ResizeObserver(() => {
          const cur = mapResizeState.get(mapEl);
          if (!cur || mapEl.hidden || cur.state?.mapCollapsed || cur.rafId) return;
          cur.rafId = schedule(() => {
            cur.rafId = 0;
            flushMeasuredResize();
          });
        });
        ro.observe(mapEl);
        ro.observe(scrollerEl);
      }
    } else {
      obsEntry.state = state;
      obsEntry.actions = actions;
      obsEntry.unansweredKeys = unansweredKeys;
    }

    if (state.mapCollapsed) {
      obsEntry.cancelDrag();
      if (!obsEntry.wasCollapsed) {
        obsEntry.savedScrollLeft = obsEntry.scrollerEl.scrollLeft || 0;
        obsEntry.savedScrollTop = obsEntry.scrollerEl.scrollTop || 0;
        obsEntry.wasCollapsed = true;
      }
      // Closing frees the space at once; only opening animates.
      mapEl.inert = true;
      mapEl.hidden = true;
      return;
    }

    const restoredFromCollapse = obsEntry.wasCollapsed;
    obsEntry.wasCollapsed = false;
    mapEl.hidden = false;
    mapEl.inert = false;

    // A channel keeps its stream order, and All conversations feed turns arrive
    // pre-ordered from deriveScope. When un-ordered messages come from different
    // numbered streams, order by time and break ties by exact source.
    if (!channel && !reuseScopeTurns) {
      turns.sort((a, b) => a.message.sent_at_ms - b.message.sent_at_ms
        || a.target.localeCompare(b.target) || a.message.seq - b.message.seq);
    }
    const laneMap = new Map();
    const regByHandle = new Map((state.view?.agents || []).map((a) => [a.handle, a]));
    const ensureLane = (handle, humanHint = false, modelHint = "") => {
      if (!handle) return;
      const existingLane = laneMap.get(handle);
      if (existingLane) {
        if (!existingLane.model && modelHint) existingLane.model = modelHint;
        return;
      }
      const reg = regByHandle.get(handle);
      const isHuman = Boolean(humanHint || reg?.model === "human");
      const model = reg?.model || modelHint || "";
      laneMap.set(handle, { handle, isHuman, model });
    };

    for (const { message } of turns) {
      if (isFromHumanMessage(message)) ensureLane(message.sender, true, message.model);
    }
    for (const { message } of turns) {
      ensureLane(message.sender, isFromHumanMessage(message), message.model);
    }
    // Inbox targets name the recipient even when that person has not posted.
    const directRecipients = turns.map(({ target }) => target.startsWith("@") ? target.slice(1) : "");
    for (const recipient of directRecipients) ensureLane(recipient);
    const lanes = [...laneMap.values()];

    if (obsEntry.frameEl.parentElement !== mapEl) {
      mapEl.replaceChildren(obsEntry.frameEl);
    }

    const measuredW = Math.round(mapEl.clientWidth || 0);
    const width = Math.max(300, measuredW || ((window.innerWidth || 1280) - 248));
    obsEntry.lastWidth = measuredW || width;
    const compact = width < 520;
    const padX = compact ? 10 : 20;
    const { labelW, shownHandles } = laneLabelLayout(lanes.map((lane) => lane.handle), padX, width, compact);
    // Compute availPlotW deterministically from mapEl width minus .map-frame's
    // 2px inline border, .map-rail's fixed SVG width + 1px inline-end border,
    // and the space a classic vertical scrollbar keeps (none for overlay
    // scrollbars), so initial pre-mount renders never overestimate the plot.
    const scrollbarW = Math.max(0, (obsEntry.scrollerEl.offsetWidth || 0) - (obsEntry.scrollerEl.clientWidth || 0));
    const availPlotW = Math.max(160, width - labelW - 3 - scrollbarW);
    const innerPadX = 18;
    const naturalSpan = Math.max(60, availPlotW - innerPadX * 2);
    const neededSpan = (turns.length - 1) * MIN_MAP_TURN_STEP_PX;
    const plotSpan = Math.max(naturalSpan, neededSpan);
    const svgWidth = plotSpan + innerPadX * 2;
    const overflows = svgWidth > availPlotW + 1;

    const turnStep = plotSpan / Math.max(1, turns.length - 1);
    const xOf = (idx) => innerPadX + idx * turnStep;

    const idxByKey = new Map(turns.map((turn, idx) => [turn.key, idx]));

    const selected = state.selectedTarget;
    const overview = selected.kind === "conversations";
    const filter = overview ? state.conversationFilter : "";
    const nextMapSig = `${state.activeSwarm}:${targetKey(selected)}:${filter}`;
    const switchedMap = obsEntry.lastMapSig !== nextMapSig;
    if (switchedMap) {
      obsEntry.cancelDrag();
      obsEntry.rovingKey = "";
      obsEntry.viewSeqs = undefined;
    }

    const key = state.selectedMessage ? `${state.selectedMessage.target}:${state.selectedMessage.seq}` : "";
    const selectedKey = idxByKey.has(key) ? key : "";
    if (selectedKey) obsEntry.rovingKey = selectedKey;
    const activeDotIdx = idxByKey.get(obsEntry.rovingKey) ?? turns.length - 1;

    const lanesSig = lanes.map((l) => {
      const id = window.ChorusUI?.resolveIdentity?.(l.handle, l.model, l.isHuman);
      return `${l.handle}:${l.isHuman ? 1 : 0}:${id?.provider || ""}:${id?.iconUrl || ""}`;
    }).join(",");
    const msgsSig = turns.map(({ key, message, isPin }) =>
      `${key}:${message.sender}:${message.reply_to || 0}:${message.sent_at_ms}:${unansweredKeys.has(key) ? 1 : 0}:${isPin ? 1 : 0}:${(message.text || "").length}`
    ).join(";");
    const nextRenderSig = [
      nextMapSig,
      svgWidth,
      compact ? 1 : 0,
      overflows ? 1 : 0,
      state.searchQuery || "",
      selectedKey,
      lanesSig,
      msgsSig,
      state.memberFilter || "",
    ].join("\u0001");

    if (obsEntry.lastRenderSig !== nextRenderSig || (obsEntry.plotEl.children?.length || 0) === 0) {
      const laneH = compact ? 25 : 26;
      const axisHeight = 19;
      const redrawAnchor = switchedMap ? undefined : mapTopLane(obsEntry,
        restoredFromCollapse ? obsEntry.savedScrollTop : obsEntry.scrollerEl.scrollTop);
      obsEntry.scrollerEl.dataset.laneHeight = String(laneH);
      obsEntry.scrollerEl.style?.setProperty?.("--map-lane-height", `${laneH}px`);
      obsEntry.scrollerEl.style?.setProperty?.("--map-axis-height", `${axisHeight}px`);

      const railSvg = svgNode("svg", {
        class: "map-rail-svg",
        width: String(labelW),
      });
      const clipId = "map-gutter-clip";
      const defs = svgNode("defs");
      const clip = svgNode("clipPath", { id: clipId });
      const clipRect = svgNode("rect", { x: "0", y: "0", width: String(labelW - 4) });
      clip.appendChild(clipRect);
      defs.appendChild(clip);
      railSvg.appendChild(defs);
      const railActors = svgNode("g", { "clip-path": `url(#${clipId})` });
      railSvg.appendChild(railActors);
      const rowTargets = element("div", "map-row-targets");
      rowTargets.setAttribute("aria-hidden", "true");

      const plotSvg = svgNode("svg", {
        class: "map-svg",
        width: String(svgWidth),
      });
      const lines = svgNode("g");
      const arcs = svgNode("g");
      const turnDots = svgNode("g");
      const axisSvg = svgNode("svg", {
        class: "map-axis-svg",
        width: String(svgWidth),
        height: String(axisHeight),
        viewBox: `0 0 ${svgWidth} ${axisHeight}`,
      });
      const axis = svgNode("g", { transform: "translate(0 1)" });
      axisSvg.appendChild(axis);
      // The band sits behind the lane lines and the ring above the dots;
      // neither takes clicks. placeViewMarks positions both.
      const viewBand = svgNode("rect", { class: "map-view-band", rx: "7" });
      const viewRing = svgNode("circle", { class: "map-view-ring", r: "8.5", cx: "0", cy: "0" });
      viewBand.setAttribute("aria-hidden", "true");
      viewRing.setAttribute("aria-hidden", "true");
      plotSvg.append(viewBand, lines, arcs, turnDots, viewRing);

      // The label and guide share a row position. Dots keep their chronological
      // DOM order and move to that same position when they enter the window.
      const rows = new Map();
      for (const lane of lanes) {
        const color = mapColorVar(lane.handle, lane.isHuman);

        const line = svgNode("line", {
          class: "map-lane-line",
          x1: "6",
          x2: String(svgWidth - 6),
        });

        const actorG = svgNode("g", {
          class: "map-lane-actor",
          role: "button",
          tabindex: "0",
          "aria-label": `Messages from @${lane.handle}`,
          "aria-pressed": String(state.memberFilter === lane.handle),
        });
        actorG.dataset.focusKey = `map-lane:${lane.handle}`;
        actorG.appendChild(svgNode("rect", {
          x: String(padX - 4),
          y: "-12.5",
          width: String(Math.max(48, labelW - padX)),
          height: "25",
          fill: "transparent",
        }));

        const identity = window.ChorusUI?.resolveIdentity
          ? window.ChorusUI.resolveIdentity(lane.handle, lane.model, lane.isHuman)
          : null;
        const iconCx = padX + 8;
        if (identity?.iconUrl && !lane.isHuman) {
          const isOpenAI = identity.provider === "openai";
          const sz = isOpenAI ? 18 : 13;
          const img = svgNode("image", {
            href: identity.iconUrl,
            x: String(iconCx - sz / 2),
            y: String(-sz / 2),
            width: String(sz),
            height: String(sz),
            class: isOpenAI ? "map-brand-icon is-openai-mark" : "map-brand-icon",
          });
          actorG.appendChild(img);
        } else {
          actorG.appendChild(svgNode("circle", {
            cx: String(iconCx),
            r: "4.5",
            fill: color,
            "fill-opacity": "0.85",
          }));
        }

        const labelText = svgNode("text", {
          class: "map-lane-label",
          x: String(iconCx + 11),
          y: "4",
          fill: lane.isHuman ? color : "var(--text-secondary)",
        });
        labelText.textContent = `@${shownHandles.get(lane.handle)}`;
        actorG.appendChild(labelText);
        const fullHandle = svgNode("title");
        fullHandle.textContent = `@${lane.handle}`;
        actorG.appendChild(fullHandle);

        const selectMember = (ev) => {
          ev.stopPropagation();
          obsEntry.actions?.selectMember?.(lane.handle, actorG);
        };
        actorG.addEventListener("click", selectMember);
        actorG.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            selectMember(ev);
          }
        });
        obsEntry.actions?.bindMemberPreview?.(lane.handle, actorG);
        rows.set(lane.handle, { line, actor: actorG });
        railActors.appendChild(actorG);
        lines.appendChild(line);
      }

      const connectionChannels = channel ? [channel]
        : overview && (filter === "all" || filter === "channels") ? state.view.channels || [] : [];
      const connections = discussionConnections(turns, idxByKey, connectionChannels);
      for (const [idx, connection] of connections) {
        const turn = turns[idx];
        const m = turn.message;
        const parent = turns[connection.parent];
        const dimmed = !overview && (!matches(parent, state) || !matches(turn, state));
        connection.path = svgNode("path", {
          class: `map-arc${dimmed ? " is-dim" : ""}`,
          stroke: mapColorVar(m.sender, isFromHumanMessage(m)),
        });
        if (connection.inferred) connection.path.setAttribute("stroke-dasharray", "4 3");
        arcs.appendChild(connection.path);
      }

      // Keyboard focus shows one hint without shifting the timeline. Native
      // SVG titles give pointer users the same description on hover.
      let focusedLink;
      const showConnectionHint = () => {
        const hint = obsEntry.connectionHintEl;
        hint.hidden = !focusedLink || focusedLink.dot.getAttribute("hidden") === "";
        hint.textContent = hint.hidden ? "" : focusedLink.text;
      };
      showConnectionHint();

      // Message dots (roving tabindex keeps the map a single Tab stop while
      // Left/Right/Home/End move across hundreds of turns; Enter/click reveals).
      const dotEls = [];
      const deliveryPaths = new Map();
      let rovingIdx = activeDotIdx;
      turns.forEach((turn, idx) => {
        const { target, message: m, key: coord, isPin } = turn;
        const cx = xOf(idx);
        const isSel = coord === selectedKey;
        const isPendingQ = unansweredKeys.has(coord);
        const dimmed = !overview && !matches(turn, state);
        const color = mapColorVar(m.sender, isFromHumanMessage(m));
        const source = channel ? "" : target.startsWith("#") ? ` in ${target}` : ` to ${target}`;
        const time = clock(m.sent_at_ms);
        const preview = isPin ? cleanPinHeadline(m.text) : stripInlineMarkdown(m.text).slice(0, 120);
        const connection = connections.get(idx);
        const origin = connection ? turns[connection.parent].message.sender : "";
        const recipient = directRecipients[idx];
        let description = "";
        if (recipient && recipient !== m.sender) {
          // Use the envelope, including on messages with reply_to. That field
          // is unrelated to the delivery shown at this message's time.
          const path = svgNode("path", {
            class: `map-dm-delivery${dimmed ? " is-dim" : ""}`,
            "aria-hidden": "true",
            hidden: "",
          });
          deliveryPaths.set(idx, path);
          arcs.appendChild(path);
          description = `Arrow: @${m.sender} sent a direct message to @${recipient}.`;
        } else if (connection) {
          description = connection.inferred
            ? `Dashed line: @${origin} mentioned @${m.sender} in the previous channel message.`
            : `Solid line: reply to @${origin}.`;
        }

        const label = `#${m.seq} @${m.sender}${source} (${time}): ${preview.slice(0, 80)}`;
        const dot = svgNode("g", {
          class: `map-dot${dimmed ? " is-dim" : ""}`,
          role: "button",
          tabindex: idx === activeDotIdx ? "0" : "-1",
          "aria-label": description ? `${label} ${description}` : label,
        });
        dot.dataset.focusKey = `map-dot:${coord}`;
        if (isPendingQ || isSel) {
          dot.appendChild(svgNode("circle", {
            class: isPendingQ ? "map-dot-halo is-attention" : "map-dot-halo",
            cx: cx.toFixed(1),
            r: "8.5",
          }));
        }
        dot.appendChild(svgNode("circle", {
          class: "map-dot-hit",
          cx: cx.toFixed(1),
          r: "12.5",
          fill: "transparent",
        }));
        dot.appendChild(svgNode("circle", {
          class: "map-dot-core",
          cx: cx.toFixed(1),
          r: isSel || isPendingQ ? "5.5" : "4.2",
          fill: isPin ? "var(--bg-canvas)" : color,
          stroke: color,
          "stroke-width": isPin ? "2.2" : "1.5",
        }));
        const tooltip = svgNode("title");
        const title = isPin
          ? `#${m.seq} · Pinned plan by @${m.sender}${source} (${time}) — ${preview}`
          : `#${m.seq} · @${m.sender}${source} (${time}) — ${preview}`;
        tooltip.textContent = description ? `${title}\n${description}` : title;
        dot.appendChild(tooltip);

        if (description) {
          const link = { dot, text: description };
          if (connection) {
            connection.describe = (parentOffscreen) => {
              const text = parentOffscreen ? `${description} The original message is outside the time window.` : description;
              if (link.text === text) return;
              link.text = text;
              dot.setAttribute("aria-label", `${label} ${text}`);
              tooltip.textContent = `${title}\n${text}`;
            };
          }
          dot.addEventListener("focus", () => { focusedLink = link; showConnectionHint(); });
          dot.addEventListener("blur", () => { focusedLink = undefined; showConnectionHint(); });
        }

        const activate = (ev) => {
          ev.stopPropagation();
          obsEntry.rovingKey = coord;
          if (isPin && channel) {
            obsEntry.actions?.togglePlan?.(true, { viaKeyboard: ev?.type === "keydown" || ev?.detail === 0 });
          } else if (obsEntry.actions?.jumpToMessage) {
            obsEntry.actions.jumpToMessage(target, m.seq);
          } else {
            obsEntry.actions?.revealMessage?.(target, m.seq);
          }
        };
        dot.addEventListener("click", activate);
        dot.addEventListener("keydown", (ev) => {
          if (ev.key === "Escape" && focusedLink) {
            ev.preventDefault();
            ev.stopPropagation();
            focusedLink = undefined;
            showConnectionHint();
            return;
          }
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            activate(ev);
            return;
          }
          if (ev.key === "ArrowLeft" || ev.key === "ArrowRight" || ev.key === "Home" || ev.key === "End") {
            ev.preventDefault();
            ev.stopPropagation();
            let nextIdx = idx;
            if (ev.key === "ArrowLeft") nextIdx = Math.max(0, idx - 1);
            else if (ev.key === "ArrowRight") nextIdx = Math.min(turns.length - 1, idx + 1);
            else if (ev.key === "Home") nextIdx = 0;
            else if (ev.key === "End") nextIdx = turns.length - 1;
            setRovingDot(nextIdx);
            const liveSvgW = Number(obsEntry.scrollerEl.dataset.svgWidth) || svgWidth;
            const livePlotW = Number(obsEntry.scrollerEl.dataset.plotWidth) || availPlotW;
            if (mapEl.classList.contains("is-scrollable")) {
              const nextCx = xOf(nextIdx);
              const curLeft = obsEntry.scrollerEl.scrollLeft || 0;
              const maxL = Math.max(0, liveSvgW - livePlotW);
              if (nextCx < curLeft + 24 || nextCx > curLeft + livePlotW - 24) {
                const desired = Math.max(0, Math.min(maxL, nextCx - livePlotW / 2));
                obsEntry.pinnedRight = maxL - desired <= 24;
                scrollMapHorizontally(obsEntry, desired);
              }
            }
            dotEls[nextIdx].focus?.({ preventScroll: true });
            obsEntry.syncWindow?.();
            revealLaneRow(yByHandle.get(turns[nextIdx].message.sender));
          }
        });
        dotEls.push(dot);
        turnDots.appendChild(dot);
      });

      // Bottom timeline axis with non-overlapping local timestamps.
      axis.appendChild(svgNode("line", {
        class: "map-time-axis",
        x1: String(innerPadX),
        x2: String(svgWidth - innerPadX),
      }));
      const ticks = selectTimelineTicks(turns, xOf, svgWidth, overflows, !channel);
      for (const tick of ticks) {
        axis.appendChild(svgNode("line", {
          class: "map-time-tick",
          x1: tick.cx.toFixed(1),
          x2: tick.cx.toFixed(1),
          y2: "3.5",
        }));
        const tickText = svgNode("text", {
          class: "map-time-label",
          x: tick.labelX.toFixed(1),
          y: "13.5",
          "text-anchor": tick.anchor,
        });
        tickText.textContent = tick.label;
        axis.appendChild(tickText);
      }

      // revealLaneRow scrolls the lanes vertically, without animation, so the
      // lane at y (in the plot's coordinates) shows above the time axis. The
      // dot that keyboard navigation focuses is then never hidden.
      function revealLaneRow(y) {
        const scroller = obsEntry.scrollerEl;
        const bandH = (scroller.clientHeight || 0) - (obsEntry.axisEl.offsetHeight || 0);
        if (y === undefined || bandH <= 0) return;
        const wholeBandH = Math.floor((bandH + 0.5) / laneH) * laneH;
        const top = y - laneH / 2;
        const bottom = y + laneH / 2;
        if (top < scroller.scrollTop) scroller.scrollTop = top;
        else if (bottom > scroller.scrollTop + wholeBandH) scroller.scrollTop = bottom - wholeBandH;
      }

      function setRovingDot(idx) {
        if (idx === rovingIdx) return;
        dotEls[rovingIdx].setAttribute("tabindex", "-1");
        dotEls[idx].setAttribute("tabindex", "0");
        obsEntry.rovingKey = turns[idx].key;
        rovingIdx = idx;
      }

      let windowFirst = -1;
      let windowLast = -1;
      let rowSignature = "";
      let yByHandle = new Map();
      let lanesBottom = 0;

      // viewRange turns obsEntry.viewSeqs (visible (source, seq) keys from the
      // stream, or legacy channel seq numbers) into the indexes of the dots
      // that stand for them, skipping departure lines; null when none does.
      const viewRange = () => {
        const seqs = obsEntry.viewSeqs;
        if (!seqs) return null;
        if (Array.isArray(seqs.keys)) {
          let first = Infinity;
          let last = -1;
          for (const k of seqs.keys) {
            const idx = idxByKey.get(k);
            if (idx !== undefined) {
              if (idx < first) first = idx;
              if (idx > last) last = idx;
            }
          }
          return last >= first ? { first, last } : null;
        }
        if (!channel) return null;
        const first = turns.findIndex(({ message }) => message.seq >= seqs.first);
        const last = turns.findLastIndex(({ message }) => message.seq <= seqs.last);
        return first >= 0 && last >= first ? { first, last } : null;
      };

      // placeViewMarks draws the band over the dots of the messages the
      // stream shows and the ring on the newest of them. Both fade out when
      // there is no range (the reader is at the newest message) or when the
      // newest shown message's row is outside the timeline's window.
      const placeViewMarks = () => {
        const range = viewRange();
        const ringY = range ? yByHandle.get(turns[range.last].message.sender) : undefined;
        const shown = ringY !== undefined;
        viewBand.classList.toggle("is-shown", shown);
        viewRing.classList.toggle("is-shown", shown);
        if (!shown) return;
        const x0 = Math.max(2, xOf(range.first) - turnStep / 2);
        const x1 = Math.min(svgWidth - 2, xOf(range.last) + turnStep / 2);
        const band = { x: x0, y: 1, width: Math.max(12, x1 - x0), height: lanesBottom - 2 };
        for (const [name, value] of Object.entries(band)) {
          viewBand.setAttribute(name, value.toFixed(1));
          viewBand.style?.setProperty?.(name, `${value.toFixed(1)}px`);
        }
        viewRing.style?.setProperty?.("transform", `translate(${xOf(range.last).toFixed(1)}px, ${ringY.toFixed(1)}px)`);
      };

      // followStream receives the numbers of the first and last messages the
      // stream shows (null while the reader is at the newest message) and
      // moves the band and ring to their dots. Only when those messages
      // change, because the reader scrolled the stream or jumped to a
      // message, does it also scroll the timeline: as far as needed to keep
      // them in view, the newest one first when the band is wider than the
      // timeline, or back to its newest end when the reader returns to the
      // newest message. A live update or a redraw that keeps the same
      // messages on screen leaves the timeline where the reader put it, and a
      // drag in the timeline always wins.
      obsEntry.followStream = (firstSeq, lastSeq) => {
        const before = obsEntry.viewSeqs;
        const seqs = Array.isArray(firstSeq)
          ? (firstSeq.length > 0 ? { keys: firstSeq, sig: `${firstSeq[0]}\0${firstSeq.at(-1)}` } : null)
          : (firstSeq === null || lastSeq === null ? null : { first: firstSeq, last: lastSeq, sig: `${firstSeq}:${lastSeq}` });
        const moved = before === undefined || before?.sig !== seqs?.sig;
        obsEntry.viewSeqs = seqs;
        const range = viewRange();
        const scroller = obsEntry.scrollerEl;
        if (moved && (range || !seqs) && mapEl.classList.contains("is-scrollable") && !scroller.classList.contains("is-dragging")) {
          const plotW = Number(scroller.dataset.plotWidth) || availPlotW;
          const left = scroller.scrollLeft || 0;
          const maxLeft = mapScrollLimit(scroller);
          let desired = maxLeft;
          if (range) {
            const lo = xOf(range.first) - MAP_FOLLOW_MARGIN_PX;
            const hi = xOf(range.last) + MAP_FOLLOW_MARGIN_PX;
            desired = left;
            if (hi - lo > plotW || hi > left + plotW) desired = hi - plotW;
            else if (lo < left) desired = lo;
          }
          desired = Math.max(0, Math.min(maxLeft, desired));
          if (Math.abs(desired - left) > 1) {
            obsEntry.pinnedRight = maxLeft - desired <= 24;
            const far = Math.abs(desired - left) > plotW / 2;
            const reducedMotion = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
            if (far && !reducedMotion && typeof scroller.scrollTo === "function") {
              scroller.scrollTo({ left: desired, behavior: "smooth" });
            } else {
              scroller.scrollLeft = desired;
            }
          }
        }
        obsEntry.syncWindow();
        placeViewMarks();
      };

      obsEntry.syncWindow = () => {
        const scroller = obsEntry.scrollerEl;
        const visibleWidth = Number(scroller.dataset.plotWidth) || scroller.clientWidth;
        const left = scroller.scrollLeft;
        const first = Math.max(0, Math.ceil((left - innerPadX) / turnStep));
        const last = Math.min(turns.length - 1, Math.floor((left + visibleWidth - innerPadX) / turnStep));
        const maxLeft = mapScrollLimit(scroller);
        mapEl.classList.toggle("has-earlier", left > 1);
        mapEl.classList.toggle("has-later", left < maxLeft - 1);
        if (first === windowFirst && last === windowLast) return;
        const initialWindow = windowLast === -1;
        const focused = document.activeElement;
        const details = document.getElementById("agent-details");
        const focusedInDetails = details?.contains(focused);
        const lastRendered = windowLast < 0 ? turns.length - 1 : windowLast;
        for (let idx = Math.max(0, windowFirst); idx <= lastRendered; idx++) {
          if (idx < first || idx > last) {
            dotEls[idx].setAttribute("hidden", "");
            deliveryPaths.get(idx)?.setAttribute("hidden", "");
          }
        }
        windowFirst = first;
        windowLast = last;

        if (rovingIdx < first || rovingIdx > last) {
          setRovingDot(Math.max(first, Math.min(last, rovingIdx)));
        }
        const participants = new Set();
        for (let idx = first; idx <= last; idx++) {
          participants.add(turns[idx].message.sender);
          if (directRecipients[idx]) participants.add(directRecipients[idx]);
        }
        const visibleLanes = lanes.filter((lane) => participants.has(lane.handle));
        const nextRows = visibleLanes.map((lane) => lane.handle).join(",");
        const rowsChanged = nextRows !== rowSignature;
        if (rowsChanged) {
          const anchor = initialWindow ? redrawAnchor : mapTopLane(obsEntry);
          rowSignature = nextRows;
          yByHandle = new Map(visibleLanes.map((lane, idx) =>
            [lane.handle, (idx + 0.5) * laneH]));
          for (const [handle, row] of rows) {
            const y = yByHandle.get(handle);
            for (const node of [row.actor, row.line]) {
              if (y === undefined) {
                node.setAttribute("hidden", "");
              } else {
                node.removeAttribute("hidden");
                node.setAttribute("transform", `translate(0 ${y})`);
              }
            }
          }
          lanesBottom = visibleLanes.length * laneH;
          // The sticky axis has its own grid row. The scrollable SVGs and
          // their snap points share the same start and end at row edges.
          resizeMapKeepingStream(obsEntry, () => {
            rowTargets.replaceChildren(...visibleLanes.map(({ handle }) => {
              const target = element("span");
              target.dataset.handle = handle;
              return target;
            }));
            clipRect.setAttribute("height", String(lanesBottom));
            for (const [svg, width] of [[railSvg, labelW], [plotSvg, svgWidth]]) {
              svg.setAttribute("height", String(lanesBottom));
              svg.setAttribute("viewBox", `0 0 ${width} ${lanesBottom}`);
            }
            const y = yByHandle.get(anchor);
            if (y !== undefined && Math.round(scroller.scrollTop / laneH) !== Math.floor(y / laneH)) {
              scroller.scrollTop = y - laneH / 2;
            }
          });
          if (details?.dataset.returnFocusKey?.startsWith("map-lane:")) {
            syncAgentPopover(details);
          }
        }
        for (const [idx, { parent, path, describe }] of connections) {
          const replyVisible = idx >= first && idx <= last;
          if (replyVisible) describe(parent < first || parent > last);
          const ya = yByHandle.get(turns[parent].message.sender);
          const yb = yByHandle.get(turns[idx].message.sender);
          if (ya !== undefined && yb !== undefined) {
            if (!rowsChanged) continue;
            const xa = xOf(parent);
            const xb = xOf(idx);
            const mid = (xa + xb) / 2;
            const controls = ya === yb ? `${xa} ${ya - 10} ${xb} ${yb - 10}` : `${mid} ${ya} ${mid} ${yb}`;
            path.setAttribute("d", `M${xa} ${ya} C${controls} ${xb} ${yb}`);
            path.removeAttribute("hidden");
          } else if (replyVisible) {
            // Keep the visible end of the line without adding a row for the
            // offscreen sender. At the edge, curve inward so it stays in view.
            const x = xOf(idx);
            const direction = idx === first ? 1 : idx === last ? -1 : Math.sign(parent - idx);
            path.setAttribute("d", `M${x + 18 * direction} ${yb - 10} Q${x} ${yb - 10} ${x} ${yb}`);
            path.removeAttribute("hidden");
          } else if (path.getAttribute("hidden") === null) {
            path.setAttribute("hidden", "");
          }
        }
        for (let idx = first; idx <= last; idx++) {
          const dot = dotEls[idx];
          const senderY = yByHandle.get(turns[idx].message.sender);
          dot.removeAttribute("hidden");
          dot.setAttribute("transform", `translate(0 ${senderY})`);
          const delivery = deliveryPaths.get(idx);
          if (delivery) {
            const recipientY = yByHandle.get(directRecipients[idx]);
            const x = Number(xOf(idx).toFixed(1));
            const shoulder = recipientY - Math.sign(recipientY - senderY) * 5;
            delivery.setAttribute("d", `M${x} ${senderY} V${recipientY} M${x - 3} ${shoulder} L${x} ${recipientY} ${x + 3} ${shoulder}`);
            delivery.removeAttribute("hidden");
          }
        }
        showConnectionHint();
        if (initialWindow && switchedMap) revealLaneRow(yByHandle.get(turns[rovingIdx].message.sender));
        placeViewMarks();
        if ((focused?.getAttribute("hidden") === "" && (railSvg.contains(focused) || scroller.contains(focused)))
          || (focusedInDetails && details.hidden)) {
          dotEls[rovingIdx].focus?.({ preventScroll: true });
        }
      };
      replaceKeepingFocus(obsEntry.railEl, [railSvg, rowTargets]);
      replaceKeepingFocus(obsEntry.plotEl, [plotSvg]);
      obsEntry.axisEl.replaceChildren(axisSvg);
      obsEntry.frameEl.style?.setProperty?.("--map-rail-w", `${labelW + 1}px`);
      obsEntry.lastRenderSig = nextRenderSig;
    }

    obsEntry.scrollerEl.dataset.svgWidth = String(svgWidth);
    obsEntry.scrollerEl.dataset.plotWidth = String(availPlotW);
    mapEl.classList.toggle("is-scrollable", overflows);
    measureMapScrollbar(obsEntry);

    const previousTailIdx = idxByKey.get(obsEntry.lastTailKey);
    const tailAdvanced = !switchedMap && previousTailIdx !== undefined && previousTailIdx < turns.length - 1;
    obsEntry.lastMapSig = nextMapSig;
    obsEntry.lastTailKey = turns.at(-1).key;
    // Hiding the timeline (display: none) resets its scroller, so reopening
    // returns the lanes to where the reader left them.
    if (restoredFromCollapse) obsEntry.scrollerEl.scrollTop = obsEntry.savedScrollTop;

    if (!overflows) {
      obsEntry.cancelDrag();
      obsEntry.pinnedRight = true;
      scrollMapHorizontally(obsEntry, 0);
      return;
    }

    const maxLeft = mapScrollLimit(obsEntry.scrollerEl);
    if (opts.repinMapRight) {
      obsEntry.pinnedRight = true;
      scrollMapHorizontally(obsEntry, maxLeft, true);
      return;
    }
    if (opts.revealSelection && selectedKey) {
      const cx = xOf(idxByKey.get(selectedKey));
      const curLeft = obsEntry.scrollerEl.scrollLeft || 0;
      if (cx < curLeft + 24 || cx > curLeft + availPlotW - 24) {
        const desiredLeft = Math.max(0, Math.min(maxLeft, cx - availPlotW / 2));
        obsEntry.pinnedRight = maxLeft - desiredLeft <= 24;
        scrollMapHorizontally(obsEntry, desiredLeft);
        return;
      }
    }
    if (switchedMap) {
      obsEntry.pinnedRight = true;
      scrollMapHorizontally(obsEntry, maxLeft);
    } else if (restoredFromCollapse) {
      const targetLeft = obsEntry.pinnedRight
        ? maxLeft
        : Math.max(0, Math.min(maxLeft, obsEntry.savedScrollLeft));
      scrollMapHorizontally(obsEntry, targetLeft);
    } else if (obsEntry.pinnedRight && !obsEntry.scrollerEl.classList.contains("is-dragging")) {
      scrollMapHorizontally(obsEntry, maxLeft, tailAdvanced || obsEntry.smoothLeftActive);
    } else {
      obsEntry.syncWindow();
    }
  }

  // renderPlanPane populates the read-only right-side Plan split pane (or sheet
  // on compact/mobile) for the active channel's pinned plan, preserving rendered
  // content during smooth exit transitions and keeping the drag separator mounted
  // across live poll updates.
  function renderPlanPane(root, state, actions) {
    if (!root) return;
    root.classList.toggle("is-sheet", (Number(window.innerWidth) || 1280) < 960);
    const shell = ensurePlanShell(root);
    const terminalKey = state.terminalHandle ? `${state.activeSwarm}:${state.terminalHandle}` : "";
    if (shell.terminal && shell.terminal.key !== terminalKey) {
      shell.terminal.close();
      shell.terminal = null;
      shell.surface.replaceChildren();
      shell.viewRef = null;
    }
    shell.resizer.setAttribute("aria-label", terminalKey ? "Resize terminal pane" : "Resize Channel Plan pane");
    if (terminalKey) {
      root.hidden = false;
      root.inert = false;
      if (shell.surface.parentElement !== root) root.replaceChildren(shell.resizer, shell.surface);
      syncPlanResizer(root);
      if (!shell.terminal) {
        delete root.dataset.pinKey;
        delete root.dataset.pinSeq;
        const close = iconButton("close", "Close terminal", "close-terminal", actions.closeTerminal);
        const title = element("h2", "", `@${state.terminalHandle} terminal`);
        title.id = "plan-pane-title";
        const heading = element("div", "terminal-heading", title, close);
        const body = element("div", "terminal-pane-body");
        shell.surface.replaceChildren(heading, body);
        shell.terminal = {
          key: terminalKey,
          close: window.ChorusTerminal.mount(body, state.activeSwarm, state.terminalHandle),
        };
      }
      return;
    }
    const channel = state.selectedTarget?.kind === "channel"
      ? (state.view?.channels || []).find((c) => c.name === state.selectedTarget.name) || null
      : null;

    // Closing frees the pane's width at once; only opening animates. A
    // channel without a plan drops the rendered plan with it.
    if (!state.planOpen || !channel?.pin) {
      shell.cancelDrag();
      root.inert = true;
      root.hidden = true;
      if (!channel?.pin) {
        shell.surface.replaceChildren();
        shell.pinSig = "";
        shell.viewRef = null;
        shell.pinKey = "";
        shell.pinSeq = 0;
        shell.pinText = "";
        delete root.dataset.pinKey;
        delete root.dataset.pinSeq;
      }
      return;
    }

    root.hidden = false;
    root.inert = false;
    if (shell.resizer.parentElement !== root || shell.surface.parentElement !== root) {
      root.replaceChildren(shell.resizer, shell.surface);
    }
    syncPlanResizer(root);

    const pin = channel.pin;
    const key = `${state.activeSwarm}:${channel.name}`;
    if (
      shell.viewRef === state.view
      && shell.pinKey === key
      && shell.pinSeq === pin.seq
      && shell.pinText === (pin.text || "")
      && shell.actions === actions
      && (shell.surface.children?.length || 0) > 0
    ) {
      return;
    }
    const pinFromHuman = pin.human === true;
    const pinIdentity = window.ChorusUI?.resolveIdentity?.(pin.sender, pin.model || "", pinFromHuman);
    const nextPinSig = [
      key,
      pin.seq,
      pin.sender,
      pinFromHuman ? "1" : "0",
      pinIdentity?.provider || "",
      pinIdentity?.iconUrl || "",
      participantRosterSig(state.view),
      pin.text || "",
    ].join("\u0001");

    if (shell.pinSig === nextPinSig && shell.actions === actions && (shell.surface.children?.length || 0) > 0) {
      shell.viewRef = state.view;
      shell.pinKey = key;
      shell.pinSeq = pin.seq;
      shell.pinText = pin.text || "";
      return;
    }

    const samePin = root.dataset.pinKey === key && root.dataset.pinSeq === String(pin.seq);
    const prevOpenMdDetails = samePin ? captureOpenMdDetails(shell.surface) : null;
    root.dataset.pinKey = key;
    root.dataset.pinSeq = String(pin.seq);
    shell.pinSig = nextPinSig;
    shell.viewRef = state.view;
    shell.pinKey = key;
    shell.pinSeq = pin.seq;
    shell.pinText = pin.text || "";
    shell.actions = actions;

    const header = element("header", "plan-header",
      element("div", "plan-header-titles",
        element("h2", "plan-title", "Channel Plan"),
        element("span", "plan-channel-badge", channel.name)),
      element("div", "plan-header-actions",
        iconButton("close", "Close plan", `close-plan:${key}`, (ev) => shell.actions?.togglePlan?.(false, { viaKeyboard: ev?.detail === 0 }), "plan-close-btn")));
    header.querySelector(".plan-title").id = "plan-pane-title";

    const authorLine = element("div", "plan-author-line",
      "Pinned by ",
      handleBadgeNode(pin.sender, state, "", pinFromHuman, pin.model));

    const clauses = pinClauses(pin.text);
    const pinPrefix = `${key}:${pin.seq}`;
    const formatted = clauses.length > 0
      ? renderPinStructured(clauses, pinPrefix, actions, prevOpenMdDetails)
      : element("div", "pin-markdown-body message-body", formattedText(pin.text, `pin:${pinPrefix}:md`, actions, prevOpenMdDetails));

    const body = element("div", "plan-body scroller", authorLine, formatted);
    replaceKeepingFocus(shell.surface, [header, body]);
  }

  // renderPinStructured separates Goal, Owners, and Verify sections cleanly.
  function renderPinStructured(clauses, pinKey = "pin", actions = null, openMdDetails = null) {
    const container = element("div", "pin-structured");
    clauses.forEach((clause, idx) => {
      const kind = clause.key.toLowerCase();
      if (kind === "goal") {
        container.append(element("section", "pin-section",
          element("h3", "pin-section-label", "Goal"),
          element("div", "pin-goal-block message-body", formattedText(clause.value, `pin:${pinKey}:goal:${idx}`, actions, openMdDetails))));
      } else if (kind === "owners") {
        container.append(element("section", "pin-section",
          element("h3", "pin-section-label", "Tasks & Owners"),
          element("div", "pin-owner-text message-body", formattedText(clause.value, `pin:${pinKey}:owners:${idx}`, actions, openMdDetails))));
      } else if (kind === "verify") {
        // A whole Markdown code span wraps the command for display. A partial
        // span can be part of a plain command, such as a command substitution.
        const [token] = mdEngine.Lexer.lexInline(clause.value, mdEngine.defaults);
        const command = token?.type === "codespan" && token.raw === clause.value ? token.text : clause.value;
        const copyBtn = copyTextButton(command, `copy-verify:${idx}`, "Copy", "md-code-copy");
        container.append(element("section", "pin-section",
          element("h3", "pin-section-label", "Verification"),
          element("div", "pin-verify-row",
            element("code", "pin-verify-code", command),
            copyBtn)));
      }
    });
    return container;
  }

  // LEADING_PIN_MENTIONS_RE matches leading @handle routing preambles (with a
  // strict handle-boundary lookahead so hyphenated handles like @fable-2 never
  // split on "-") and trailing punctuation before the goal headline.
  const LEADING_PIN_MENTIONS_RE = /^(?:\s*@[A-Za-z0-9][A-Za-z0-9_-]{0,31}(?![A-Za-z0-9_-])[\s,:;—–-]*)+/;

  // Cache the last pin headline extraction so O(1) header updates during Plan /
  // Timeline toggles never re-lex unchanged multi-paragraph Markdown pins.
  let cachedPinHeadlineRaw = null;
  let cachedPinHeadlineValue = "";

  // cleanPinHeadline strips leading Goal: labels, leading routing @mentions
  // (including across opening @mention-only lines), and inline Markdown
  // delimiters to produce a clean 1-line summary.
  function cleanPinHeadline(text) {
    const raw = String(text ?? "");
    if (raw === cachedPinHeadlineRaw) return cachedPinHeadlineValue;
    const withoutPreamble = raw.replace(LEADING_PIN_MENTIONS_RE, "").trim();
    const clauses = withoutPreamble ? pinClauses(withoutPreamble) : [];
    const goal = clauses.find((clause) => clause.key.toLowerCase() === "goal");
    const source = goal?.value || withoutPreamble;
    let headline = "";
    if (source) {
      const { tokens, footnotes } = lexMarkdown(source);
      const previewLines = [];
      collectPreviewLines(tokens, previewLines, 8, footnotes);
      for (const line of previewLines) {
        const plain = line.kind === "code"
          ? line.text
          : inlineTokensToPlainText(line.tokens, footnotes).trim();
        const cleaned = plain
          .replace(/^\s*Goal\s*:\s*/i, "")
          .replace(LEADING_PIN_MENTIONS_RE, "")
          .replace(/^\s*Goal\s*:\s*/i, "")
          .trim();
        if (cleaned) {
          headline = cleaned;
          break;
        }
      }
    }
    cachedPinHeadlineRaw = raw;
    cachedPinHeadlineValue = headline || "Channel plan";
    return cachedPinHeadlineValue;
  }

  // pinClauses extracts structured Goal / Owners / Verify sections from both
  // explicit "Goal: ... | Owners: ... | Verify: ..." pins (preserving pipes inside
  // embedded GFM tables and Verify commands) and SKILL.md's single-line
  // pipe-separated slice boards ("Goal: ... | @agent file | ... | Verify: ...").
  function pinClauses(text) {
    const raw = String(text || "").trim();
    if (!/^\s*(Goal|Owners|Verify)\s*:/i.test(raw)) return [];
    if (/\s+\|\s+Owners\s*:/i.test(raw) || /^\s*Owners\s*:/i.test(raw)) {
      const segments = raw.split(/\s+\|\s+(?=(?:Goal|Owners|Verify)\s*:)/i);
      if (segments.length >= 2) {
        const out = [];
        for (const segment of segments) {
          const match = /^\s*(Goal|Owners|Verify)\s*:\s*([\s\S]+)$/i.exec(segment);
          if (!match || /^\|\s*(?:\r?\n|$)/.test(match[2])) break;
          out.push({ key: match[1], value: match[2].trim() });
        }
        if (out.length === segments.length) return out;
      }
    }
    if (raw.includes("\n") || !/^\s*Goal\s*:/i.test(raw)) return [];
    const codeRanges = inlineCodeRanges(raw);
    const parts = [];
    let start = 0;
    const sepRe = /[ \t]+\|[ \t]+/g;
    let sepMatch;
    while ((sepMatch = sepRe.exec(raw)) !== null) {
      const pipeIdx = sepMatch.index + sepMatch[0].indexOf("|");
      if (insideRanges(pipeIdx, codeRanges)) continue;
      let slashes = 0;
      for (let j = pipeIdx - 1; j >= 0 && raw[j] === "\\"; j--) slashes++;
      if (slashes % 2 === 1) continue;
      parts.push(raw.slice(start, sepMatch.index));
      start = sepMatch.index + sepMatch[0].length;
    }
    parts.push(raw.slice(start));
    if (parts.length < 2) return [];

    const clauses = [];
    const taskSlices = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const goalMatch = /^\s*Goal\s*:\s*(.+)$/i.exec(part);
      const verifyMatch = /^\s*Verify\s*:\s*(.+)$/i.exec(part);
      const ownersMatch = /^\s*Owners\s*:\s*(.+)$/i.exec(part);
      if (goalMatch) {
        clauses.push({ key: "Goal", value: goalMatch[1].trim() });
      } else if (verifyMatch) {
        const verifyParts = [verifyMatch[1].trim()];
        while (i + 1 < parts.length && !/^\s*(?:Goal|Owners|Verify)\s*:/i.test(parts[i + 1])) {
          i++;
          verifyParts.push(parts[i].trim());
        }
        clauses.push({ key: "Verify", value: verifyParts.join(" | ") });
      } else if (ownersMatch) {
        taskSlices.push(ownersMatch[1].trim());
      } else if (part.trim()) {
        taskSlices.push(`- ${part.trim()}`);
      }
    }
    if (taskSlices.length > 0) {
      const verifyIdx = clauses.findIndex((c) => c.key.toLowerCase() === "verify");
      const ownersClause = { key: "Owners", value: taskSlices.join("\n") };
      if (verifyIdx >= 0) clauses.splice(verifyIdx, 0, ownersClause);
      else clauses.push(ownersClause);
    }
    return clauses.length >= 2 ? clauses : [];
  }

  // renderStreamMessages renders flat chronological message rows, a cold-start
  // kickoff card when empty, and an inline waiting indicator after a human send
  // (keeping unchanged <article class="message-row"> nodes and any active
  // .waiting-row mounted in place across live polls).
  function renderStreamMessages(root, entries, targetEntries, state, actions, ctx) {
    if (!root) return;
    const existingWaiting = [...(root.children || [])]
      .find((child) => child.classList?.contains("waiting-row")) || null;
    const nodes = [];

    // A stored entry that Chorus could not decode has no number, so it has no
    // place among the rows: one quiet line above the oldest message says how
    // many could not be shown, also when none of the channel's entries could.
    const undecoded = undecodedCount(state);

    if (entries.length === 0) {
      streamRowCaches.delete(root);
      if (state.memberFilter) {
        nodes.push(empty(`No matching messages from @${state.memberFilter}`,
          "Clear the member filter to see the rest of the conversation."));
      } else if (targetEntries.length === 0) {
        if (undecoded > 0) nodes.push(renderUndecodedNote(undecoded));
        nodes.push(renderColdStart(state, actions));
      } else {
        nodes.push(empty("No matching messages",
          "Clear the filter box to view the full conversation."));
      }
      replaceKeepingFocus(root, nodes);
      return;
    }

    const targetKind = state.selectedTarget?.kind || "";
    const rosterSig = participantRosterSig(state.view);
    const prevCache = streamRowCaches.get(root);
    const prevRows = (
      prevCache
      && prevCache.actions === actions
      && prevCache.targetKind === targetKind
      && prevCache.rosterSig === rosterSig
    ) ? prevCache.rows : null;

    const nextRows = new Map();
    let openMdDetails = null;
    const activePins = new Map();
    for (const ch of state.view?.channels || []) {
      if (ch.pin?.seq) activePins.set(ch.name, ch.pin.seq);
    }

    // The line is kept across renders like a row.
    if (undecoded > 0) {
      const hit = prevRows?.get(UNDECODED_NOTE_KEY);
      const sig = String(undecoded);
      const note = hit && hit.sig === sig ? hit.node : renderUndecodedNote(undecoded);
      nextRows.set(UNDECODED_NOTE_KEY, { sig, node: note });
      nodes.push(note);
    }

    const showSource = state.selectedTarget?.kind === "conversations";
    const windowStep = showSource ? STREAM_OVERVIEW_WINDOW_STEP : STREAM_CONVERSATION_WINDOW_STEP;
    const windowSig = ctx.targetSig || `${state.activeSwarm || ""}:${targetKey(state.selectedTarget)}`;
    let windowState = streamWindowLimits.get(root);
    if (!windowState || windowState.sig !== windowSig || ctx.resetToTail) {
      windowState = { sig: windowSig, limit: windowStep, startKey: "" };
      streamWindowLimits.set(root, windowState);
    }
    const selectedCoord = state.selectedMessage
      ? `${state.selectedMessage.target}:${state.selectedMessage.seq}`
      : "";
    let startIdx = Math.max(0, entries.length - windowState.limit);
    let endIdx = entries.length;
    const focusCoord = selectedCoord || ctx.anchorKey || windowState.startKey || "";
    if (entries.length > windowState.limit && focusCoord) {
      const anchorIdx = entries.findIndex((entry) => coordinate(entry) === focusCoord);
      if (anchorIdx >= 0 && anchorIdx < startIdx) {
        startIdx = selectedCoord
          ? Math.max(0, anchorIdx - Math.floor(windowStep / 3))
          : anchorIdx;
        endIdx = Math.min(entries.length, startIdx + windowState.limit);
        windowState.startKey = coordinate(entries[startIdx]);
      }
    }
    if (endIdx === entries.length) {
      windowState.startKey = "";
    }
    if (startIdx > 0) {
      const earlierBtn = element("button", "stream-action stream-earlier-btn",
        `Show earlier messages (${startIdx.toLocaleString()} more)`);
      earlierBtn.type = "button";
      earlierBtn.dataset.focusKey = STREAM_EARLIER_KEY;
      earlierBtn.addEventListener("click", () => {
        const scroller = ctx.scrollEl || root;
        const snap = captureScrollSnapshot(root, scroller);
        snap.atBottom = false;
        const nextStart = Math.max(0, startIdx - windowStep);
        windowState.limit += startIdx - nextStart;
        windowState.startKey = endIdx < entries.length && entries[nextStart] ? coordinate(entries[nextStart]) : "";
        renderStreamMessages(root, entries, targetEntries, state, actions, {
          ...ctx,
          resetToTail: false,
          anchorKey: snap.anchorKey || (entries[startIdx] ? coordinate(entries[startIdx]) : ""),
        });
        restoreScrollSnapshot(root, scroller, snap, false, false);
      });
      nodes.push(element("div", "stream-earlier-row", earlierBtn));
    }

    const visibleSlice = (startIdx > 0 || endIdx < entries.length) ? entries.slice(startIdx, endIdx) : entries;
    visibleSlice.forEach((entry, sliceIdx) => {
      const prevEntry = sliceIdx > 0 ? visibleSlice[sliceIdx - 1] : null;
      const message = entry.message;
      const key = coordinate(entry);
      const fromHuman = isFromHumanMessage(message);
      const isMine = Boolean(ctx.me) && message.sender === ctx.me;
      const needsReply = !isMine && ctx.unansweredKeys.has(key);
      const isSelected = selected(entry, state);
      const replySource = state.replyTo?.source || state.replyTo?.target || "";
      const isReplyTarget = Boolean(state.replyTo && replySource === entry.target && state.replyTo.seq === message.seq);
      const activePinSeq = entry.target.startsWith("#") ? (activePins.get(entry.target) || 0) : 0;
      const isPinned = activePinSeq === message.seq;
      const isReplyToImmediatePrev = Boolean(
        prevEntry && prevEntry.target === entry.target && prevEntry.message.seq === message.reply_to
      );
      const isReplyToPin = Boolean(activePinSeq && message.reply_to === activePinSeq);
      const parentEntry = (!isReplyToImmediatePrev && !isReplyToPin && message.reply_to)
        ? ctx.byTarget.get(entry.target)?.get(message.reply_to) || null
        : null;
      const convForRow = conversationForEntry(entry);
      const isPeerOnlyTeamDM = convForRow.kind === "dm" && !(
        window.ChorusUI?.dmPeer
          ? window.ChorusUI.dmPeer(convForRow, ctx.me)
          : (Boolean(ctx.me) && (convForRow.a === ctx.me || convForRow.b === ctx.me))
      );
      const sourceInfo = showSource ? sourceBadgeInfo(entry, ctx.me) : null;
      const rawText = String(message.text || "");
      const rowSig = [
        state.activeSwarm || "",
        key,
        sourceInfo ? sourceInfo.label : "",
        isPeerOnlyTeamDM ? "peerDM" : "own",
        message.sender,
        state.memberFilter === message.sender ? "1" : "0",
        message.model || "",
        fromHuman ? "1" : "0",
        isMine ? "1" : "0",
        needsReply ? "1" : "0",
        isSelected ? "1" : "0",
        isReplyTarget ? "replyTarget:1" : "replyTarget:0",
        isPinned ? (state.planOpen ? "pinState:1" : "pinState:0") : "pinState:none",
        isReplyToImmediatePrev
          ? "adj"
          : isReplyToPin
            ? "rpin"
            : `r:${message.reply_to || 0}:${parentEntry?.message.sender || ""}:${parentEntry?.message.text || ""}`,
        String(message.sent_at_ms || 0),
        rawText,
        // A message number becomes a button only while its message is
        // retained, so the row is rebuilt when that changes.
        rawText.includes("#")
          ? messageReferenceSpans(rawText, { refTarget: entry.target, byTarget: ctx.byTarget })
            .map((span) => `${span.channel}#${span.seq}`).join(",")
          : "",
        // An expiry row shows how long ago the member was last seen, so it
        // is rebuilt when that age moves to another minute.
        message.gone === "expired" ? `gone:${message.last_seen_unix}:${Math.floor(Date.now() / 60000)}` : (message.gone || ""),
      ].join("\u0001");

      const hit = prevRows?.get(key);
      let rowNode;
      if (hit && hit.sig === rowSig && !nextRows.has(key)) {
        rowNode = hit.node;
      } else {
        if (!openMdDetails) openMdDetails = captureOpenMdDetails(root);
        rowNode = renderMessageRow(entry, prevEntry, state, actions, ctx, openMdDetails, sourceInfo);
      }
      nextRows.set(key, { sig: rowSig, node: rowNode });
      nodes.push(rowNode);
    });

    // Compare live arrivals only within the same displayed scope. Widening
    // an audience or clearing a filter reveals history without a fade-in,
    // including the rows of a burst still rising in the previous scope.
    // Keep this separate from the window key so filtering preserves scroll.
    const arrivalScope = JSON.stringify([windowSig, ctx.me, state.memberFilter || "", state.searchQuery || ""]);
    if (prevCache?.arrivalScope === arrivalScope) {
      const seen = entries.findLastIndex((entry) => compareEntries(entry, prevCache.newest) <= 0);
      markArrivals(entries.slice(seen + 1)
        .map((entry) => nextRows.get(coordinate(entry))?.node)
        .filter(Boolean));
    } else {
      for (const { node } of nextRows.values()) settleArrival(node);
    }
    streamRowCaches.set(root, {
      actions, targetKind, rosterSig, arrivalScope, newest: entries.at(-1), rows: nextRows,
    });

    if (endIdx < entries.length) {
      const newerCount = entries.length - endIdx;
      const newerBtn = element("button", "stream-action stream-newer-btn",
        `Show newer messages (${newerCount.toLocaleString()} more)`);
      newerBtn.type = "button";
      newerBtn.dataset.focusKey = "stream-newer";
      newerBtn.addEventListener("click", () => {
        const scroller = ctx.scrollEl || root;
        const snap = captureScrollSnapshot(root, scroller);
        snap.atBottom = false;
        windowState.limit += Math.min(windowStep, newerCount);
        renderStreamMessages(root, entries, targetEntries, state, actions, {
          ...ctx,
          resetToTail: false,
          anchorKey: snap.anchorKey || (entries[endIdx - 1] ? coordinate(entries[endIdx - 1]) : ""),
        });
        restoreScrollSnapshot(root, scroller, snap, false, false);
      });
      nodes.push(element("div", "stream-earlier-row", newerBtn));
    }

    const waiting = renderWaitingRow(state, entries, ctx.me, existingWaiting);
    if (waiting) nodes.push(waiting);

    const curChildren = [...(root.children || [])];
    if (curChildren.length === nodes.length && nodes.every((n, i) => curChildren[i] === n)) {
      return;
    }
    if (
      curChildren.length > 0
      && curChildren.length < nodes.length
      && curChildren.every((n, i) => nodes[i] === n)
    ) {
      root.append(...nodes.slice(curChildren.length));
      return;
    }

    if (existingWaiting && existingWaiting.parentElement === root && nodes.at(-1) === existingWaiting) {
      const nonWaitingCur = curChildren.slice(0, -1);
      if (
        nonWaitingCur.length <= nodes.length - 1
        && nonWaitingCur.every((n, i) => nodes[i] === n)
        && typeof root.insertBefore === "function"
      ) {
        for (let i = nonWaitingCur.length; i < nodes.length - 1; i++) {
          root.insertBefore(nodes[i], existingWaiting);
        }
        return;
      }
      const active = document.activeElement;
      const focusKey = root.contains(active) ? active.dataset?.focusKey : null;
      while (root.firstChild && root.firstChild !== existingWaiting) root.firstChild.remove();
      while (root.lastChild && root.lastChild !== existingWaiting) root.lastChild.remove();
      if (typeof root.insertBefore === "function") {
        for (let i = 0; i < nodes.length - 1; i++) {
          root.insertBefore(nodes[i], existingWaiting);
        }
      } else {
        root.replaceChildren(...nodes);
      }
      if (focusKey) {
        [...root.querySelectorAll("[data-focus-key]")]
          .find((node) => node.dataset.focusKey === focusKey)?.focus({ preventScroll: true });
      }
      return;
    }

    replaceKeepingFocus(root, nodes);
  }

  // undecodedCount returns how many stored entries of the open channel could
  // not be decoded, and 0 for any other conversation: an entry of an inbox
  // that cannot be decoded names no sender, so no conversation can claim it.
  function undecodedCount(state) {
    const target = state.selectedTarget;
    if (target?.kind !== "channel") return 0;
    const channel = (state.view?.channels || []).find((c) => c.name === target.name);
    return channel?.undecoded || 0;
  }

  // renderUndecodedNote builds the quiet line that says count stored messages
  // of the conversation could not be shown. Nobody can act on it, so it has
  // no sender, no icon and no action; its tooltip says what happened.
  function renderUndecodedNote(count) {
    const note = element("div", "stream-note",
      count === 1 ? "1 message could not be shown" : `${count} messages could not be shown`);
    note.title = `Chorus skipped ${count === 1 ? "1 stored entry" : `${count} stored entries`} it could not decode; `
      + "the rest of the conversation is unaffected.";
    return note;
  }

  // renderColdStart renders a single actionable kickoff card showing live
  // connected agents (or a workspace-aware /chorus connection hint when none are joined).
  function renderColdStart(state, actions) {
    const me = personHandle(state);
    const liveAgents = (state.view?.agents || []).filter(
      (a) => a.model !== "human" && a.handle !== me
    );
    const card = element("div", "cold-start-card");

    if (liveAgents.length > 0) {
      card.append(
        element("h2", "cold-start-title",
          `${liveAgents.length} ${liveAgents.length === 1 ? "agent is" : "agents are"} connected and ready`),
        element("p", "cold-start-desc",
          "Describe the goal in the message box below to kick off the team. One lead agent will partition tasks and pin the plan.")
      );
      const roster = element("div", "cold-start-agents");
      for (const ag of liveAgents) {
        roster.append(element("span", "cold-start-agent-chip",
          handleBadgeNode(ag.handle, state, "", false, ag.model || ""),
          element("span", "cold-start-agent-state", ag.watching_on_this_server ? "Listening" : "Connected")));
      }
      card.append(roster);
    } else {
      const swarmName = state.activeSwarm || "";
      const startCmd = swarmName && swarmName !== "default"
        ? `/chorus use swarm ${swarmName}`
        : "/chorus";
      const copyCmd = copyTextButton(startCmd, "copy-cold-start-cmd", "Copy command", "btn-primary btn-sm");
      card.append(
        element("h2", "cold-start-title", "Connect your coding agents"),
        element("p", "cold-start-desc",
          swarmName && swarmName !== "default"
            ? `Paste this in Claude Code, Codex, Antigravity, or Cursor so your agents join workspace "${swarmName}":`
            : "Start Chorus in Claude Code, Codex, Antigravity, or Cursor so your agents join this workspace:"),
        element("div", "cold-start-cmd-row",
          element("code", "cold-start-code", startCmd),
          copyCmd),
        element("p", "cold-start-footnote",
          "First time? Run ",
          element("code", "md-inline-code", "chorus up"),
          " in your terminal once to register Chorus across your editors.")
      );
    }
    return card;
  }

  // renderMessageRow builds a flat, borderless message row with @sender, time,
  // non-adjacent 1-line reply link, and calm typography without badge clutter.
  function renderMessageRow(entry, prevEntry, state, actions, ctx, openMdDetails, sourceInfo = null) {
    const message = entry.message;
    const key = coordinate(entry);
    const fromHuman = isFromHumanMessage(message);
    const isMine = Boolean(ctx.me) && message.sender === ctx.me;
    const needsReply = !isMine && ctx.unansweredKeys.has(key);
    const isSelected = selected(entry, state);
    const activePinSeq = entry.target.startsWith("#")
      ? (state.view?.channels || []).find((c) => c.name === entry.target)?.pin?.seq
      : 0;
    const isPinned = activePinSeq === message.seq;
    const rawText = String(message.text || "");
    const makeSourceBadge = () => {
      if (!sourceInfo) return null;
      const btn = element("button", "message-source-btn", sourceInfo.label);
      btn.type = "button";
      btn.title = `Open ${sourceInfo.label}`;
      btn.dataset.focusKey = `source:${key}`;
      btn.dataset.navKey = sourceInfo.navKey;
      btn.addEventListener("click", () => actions.openConversation?.(sourceInfo.target));
      return btn;
    };

    const makeSenderBtn = (handle, className, focusKey, human = false) => {
      const btn = element("button", `${className} ${senderColorClass(handle, state, human)}`.trim(), `@${handle}`);
      btn.type = "button";
      btn.dataset.focusKey = focusKey;
      btn.dataset.senderHandle = handle;
      btn.addEventListener("click", (ev) => {
        actions.addressDM?.(handle, { anchor: ev.currentTarget, event: ev });
      });
      actions.bindMemberPreview?.(handle, btn);
      return btn;
    };

    // Collapse structured channel plan manifests into a quiet 1-line caption
    // (the goal headline and Plan button already live in the stage header).
    if (isPinned && state.selectedTarget?.kind === "channel" && pinClauses(rawText).length > 0) {
      const planArticle = element("article", `message-row is-plan-event${isSelected ? " is-selected" : ""}`);
      planArticle.dataset.messageKey = key;
      planArticle.dataset.messageSender = message.sender;
      const openBtn = element("button", "plan-event-btn", state.planOpen ? "Hide plan" : "Show plan");
      openBtn.type = "button";
      openBtn.dataset.focusKey = `open-plan-event:${key}`;
      openBtn.addEventListener("click", (ev) => actions.togglePlan?.(undefined, { viaKeyboard: ev?.detail === 0 }));
      planArticle.append(
        element("div", "plan-event-line",
          makeSenderBtn(message.sender, "plan-event-author", `plan-sender:${key}`, fromHuman),
          element("span", "plan-event-summary", "pinned the channel plan"),
          openBtn)
      );
      return planArticle;
    }

    // A departure line gets the same quiet single line as the plan caption:
    // the member did not write it, so it has no avatar and no reply action.
    if (message.gone) {
      const departure = element("article", `message-row is-departure-event${isSelected ? " is-selected" : ""}`);
      departure.dataset.messageKey = key;
      departure.dataset.messageSender = message.sender;
      const happenedAt = element("time", "message-time", clock(message.sent_at_ms));
      happenedAt.dateTime = new Date(message.sent_at_ms).toISOString();
      happenedAt.title = new Date(message.sent_at_ms).toLocaleString();
      departure.append(
        element("div", "plan-event-line",
          makeSenderBtn(message.sender, "plan-event-author", `departed-sender:${key}`, false),
          element("span", "plan-event-summary", departureSummary(entry)),
          happenedAt)
      );
      return departure;
    }

    const replySource = state.replyTo?.source || state.replyTo?.target || "";
    const isReplyTarget = Boolean(state.replyTo && replySource === entry.target && state.replyTo.seq === message.seq);
    const classes = ["message-row"];
    if (fromHuman) classes.push("is-human-message");
    if (needsReply) classes.push("is-unanswered");
    if (isSelected) classes.push("is-selected");
    if (isReplyTarget) classes.push("is-reply-target");

    const article = element("article", classes.join(" "));
    article.dataset.messageKey = key;
    article.dataset.messageSender = message.sender;

    const avatar = avatarNode(message.sender, state, message.model || "", fromHuman);
    const main = element("div", "message-main");

    const senderBtn = makeSenderBtn(message.sender, "message-sender-btn", `sender:${key}`, fromHuman);

    const timeEl = element("time", "message-time", clock(message.sent_at_ms));
    timeEl.dateTime = new Date(message.sent_at_ms).toISOString();
    timeEl.title = new Date(message.sent_at_ms).toLocaleString();

    const metaNodes = [senderBtn];
    const sourceBadge = makeSourceBadge();
    if (sourceBadge) metaNodes.push(sourceBadge);
    metaNodes.push(timeEl);
    const metaLeft = element("div", "message-meta", ...metaNodes);
    const convTarget = conversationForEntry(entry);
    const isPeerOnlyTeamDM = convTarget.kind === "dm" && !(
      window.ChorusUI?.dmPeer
        ? window.ChorusUI.dmPeer(convTarget, ctx.me)
        : (Boolean(ctx.me) && (convTarget.a === ctx.me || convTarget.b === ctx.me))
    );
    const replyPeer = isMine ? entry.target.slice(1) : message.sender;

    let primaryRowBtn;
    if (isPeerOnlyTeamDM) {
      const dmGoal = `Open your direct message with @${message.sender}`;
      primaryRowBtn = actionButton([svgIcon("direct", "icon icon-xs"), `DM @${message.sender}`], `reply:${key}`, () => {
        actions.composeDM?.(message.sender);
      });
      primaryRowBtn.title = dmGoal;
      primaryRowBtn.setAttribute("aria-label", dmGoal);
    } else {
      primaryRowBtn = actionButton([svgIcon("reply", "icon icon-xs"), "Reply"], `reply:${key}`, (ev) => {
        if (state.selectedTarget?.kind === "conversations" && actions.replyFromOverview) {
          actions.replyFromOverview(entry, { fromHuman, needsReply, event: ev });
          return;
        }
        // A question to the person docks in the message box; another direct
        // message opens the conversation with its sender.
        if (entry.target.startsWith("#") || needsReply) {
          actions.setReplyTo?.(entry.target, message.seq, message.sender, fromHuman, message.model);
        } else {
          actions.composeDM?.(replyPeer);
        }
      });
    }
    const rowActions = element("div", "message-actions", primaryRowBtn);

    main.append(element("header", "message-header", metaLeft, rowActions));

    // Only show a 1-line parent reference when replying to an earlier non-adjacent, non-pin message.
    const isReplyToImmediatePrev = Boolean(
      prevEntry && prevEntry.target === entry.target && prevEntry.message.seq === message.reply_to
    );
    const isReplyToPin = Boolean(activePinSeq && message.reply_to === activePinSeq);
    if (!isReplyToImmediatePrev && !isReplyToPin) {
      const parentQuote = renderParentContext(entry, actions, ctx.byTarget, key, state, ctx.me || "");
      if (parentQuote) main.append(parentQuote);
    }

    // Full Markdown body (clamped only when > LONG_MESSAGE_LINES or LONG_MESSAGE_CHARS)
    const clampKey = `${state.activeSwarm || ""}:${key}`;
    const lineCount = rawText.split("\n").length;
    const isLong = lineCount > LONG_MESSAGE_LINES || rawText.length > LONG_MESSAGE_CHARS;
    const isExpanded = expandedLongMessages.has(clampKey);
    const collapsedLabel = lineCount > LONG_MESSAGE_LINES
      ? `Show full message (${lineCount} lines)`
      : "Show full message";

    const bodyEl = element("div", `message-body${isLong && !isExpanded ? " is-clamped" : ""}`,
      formattedText(rawText, `msg:${key}`, actions, openMdDetails, { target: entry.target, byTarget: ctx.byTarget, viewer: ctx.me || "" }));
    main.append(bodyEl);

    if (isLong) {
      const expandBtn = element("button", "clamp-toggle-btn",
        isExpanded ? "Show less" : collapsedLabel);
      expandBtn.type = "button";
      expandBtn.dataset.focusKey = `clamp:${key}`;
      // The click changes this row in place: renderMessageRow reads the same
      // set, so a later render keeps the row instead of rebuilding it. The
      // reader's place moves now, in the same frame, and the stream follows
      // new messages afterwards only if that place is the newest message.
      expandBtn.addEventListener("click", () => {
        const expanding = !expandedLongMessages.has(clampKey);
        const scroller = article.parentElement;
        const measurable = typeof expandBtn.getBoundingClientRect === "function"
          && typeof scroller?.getBoundingClientRect === "function";
        const triggerTop = measurable ? expandBtn.getBoundingClientRect().top : 0;
        if (expanding) expandedLongMessages.add(clampKey);
        else expandedLongMessages.delete(clampKey);
        bodyEl.classList.toggle("is-clamped", !expanding);
        expandBtn.textContent = expanding ? "Show less" : collapsedLabel;
        if (!measurable) return;
        if (expanding) revealExpandedMessage(scroller, article);
        else scroller.scrollTop += expandBtn.getBoundingClientRect().top - triggerTop;
        actions.holdReadingPlace?.();
        actions.messageLayoutChanged?.();
      });
      main.append(expandBtn);
    }

    article.append(avatar, main);
    return article;
  }

  // revealExpandedMessage scrolls scroller, without animation, so the long
  // message row the reader just expanded is readable: all of it when it fits
  // between the stream's padding, otherwise from its start when its start is
  // out of view. A message already readable from where the reader is stays put.
  function revealExpandedMessage(scroller, row) {
    const style = getComputedStyle(scroller);
    const view = scroller.getBoundingClientRect();
    const top = view.top + (parseFloat(style.paddingBlockStart) || 0);
    const bottom = view.bottom - (parseFloat(style.paddingBlockEnd) || 0);
    const box = row.getBoundingClientRect();
    if (box.height <= bottom - top) {
      if (box.top < top) scroller.scrollTop -= top - box.top;
      else if (box.bottom > bottom) scroller.scrollTop += box.bottom - bottom;
    } else if (box.top < top || box.top >= bottom) {
      scroller.scrollTop += box.top - top;
    }
  }

  // renderWaitingRow renders or updates an inline progress indicator at the
  // bottom of the stream right after the person sends a message until an agent
  // answers, reusing existingRow when mounted so CSS animations and transitions
  // continue uninterrupted.
  function renderWaitingRow(state, visibleEntries, me, existingRow = null) {
    const awaiting = state.awaiting;
    if (!awaiting || awaiting.swarm !== state.activeSwarm || !me) return null;
    // The wait is judged against the newest message somebody wrote: a line
    // about a member expiring or leaving after it is not an answer.
    const newest = visibleEntries.findLast((entry) => !entry.message.gone);
    if (!newest || coordinate(newest) !== awaiting.sentKey) return null;
    // Handles that differ only by case are different people: when sam
    // replies to Sam, the wait is for Sam.
    if (newest.message.sender !== me) return null;

    const view = state.view;
    const notMe = (h) => h !== me;
    let expected = [];
    let read = false;

    if (newest.target.startsWith("@")) {
      expected = [newest.target.slice(1)];
      read = (view.inboxes || []).some((ib) => `@${ib.recipient}` === newest.target && ib.read_seq >= newest.message.seq);
    } else {
      const channel = (view.channels || []).find((c) => c.name === newest.target);
      if (channel) {
        const members = (channel.positions || []).filter((p) => notMe(p.handle));
        const parent = (channel.messages || []).find((m) => m.seq === newest.message.reply_to);
        const named = members.filter((p) => p.handle === parent?.sender
          || window.ChorusUI?.mentionsHandle?.(newest.message, p.handle));
        expected = named.map((p) => p.handle);
        read = (named.length > 0 ? named : members).some((p) => p.read_seq >= newest.message.seq);
      }
    }

    const who = expected.length === 1 ? `@${expected[0]}` : "agents";
    const statusLabel = read ? `${who} read your message · waiting for reply…` : `Waiting for ${who}…`;
    if (existingRow) {
      existingRow.classList.toggle("is-read", read);
      const labelEl = existingRow.querySelector(".waiting-label");
      if (labelEl && labelEl.textContent !== statusLabel) {
        labelEl.textContent = statusLabel;
      }
      return existingRow;
    }
    const dots = element("span", "waiting-dots",
      element("span", "waiting-dot"),
      element("span", "waiting-dot"),
      element("span", "waiting-dot"));
    dots.setAttribute("aria-hidden", "true");
    const row = element("div", `waiting-row${read ? " is-read" : ""}`,
      dots,
      element("span", "waiting-label", statusLabel));
    row.setAttribute("role", "status");
    row.setAttribute("aria-live", "polite");
    return row;
  }

  // renderParentContext builds a borderless, plain-text 1-line reference to an
  // earlier non-adjacent parent message, with non-nested buttons so @sender
  // addresses a DM (or opens self details when @sender is the viewer) while the
  // reply arrow/excerpt jumps to the parent turn.
  function renderParentContext(entry, actions, byTarget, keyPrefix, state = null, me = "") {
    const message = entry.message;
    if (!message.reply_to) return null;
    if (entry.target.startsWith("#")) {
      const parent = byTarget?.get(entry.target)?.get(message.reply_to);
      if (parent) {
        const parentSender = parent.message.sender;
        const parentFromHuman = isFromHumanMessage(parent.message);
        const viewer = me || (state ? personHandle(state) : "");
        const isSelfParent = Boolean(viewer) && parentSender === viewer;
        const senderBtn = element("button",
          `parent-quote-sender ${senderColorClass(parentSender, state, parentFromHuman)}`.trim(),
          `@${parentSender}`);
        senderBtn.type = "button";
        senderBtn.dataset.focusKey = `parent-sender:${keyPrefix}`;
        senderBtn.dataset.senderHandle = parentSender;
        senderBtn.setAttribute("aria-label", isSelfParent ? `Participant @${parentSender}` : `Direct message @${parentSender}`);
        senderBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          actions?.addressDM?.(parentSender, { anchor: ev.currentTarget, event: ev });
        });
        actions?.bindMemberPreview?.(parentSender, senderBtn);

        const jumpBtn = element("button", "parent-quote-jump",
          element("span", "message-parent-excerpt",
            parent.message.gone ? departureSummary(parent) : formattedPreview(parent.message.text, 0)));
        jumpBtn.type = "button";
        jumpBtn.dataset.focusKey = `parent:${keyPrefix}`;
        jumpBtn.setAttribute("aria-label", `Jump to message #${parent.message.seq} by @${parentSender}`);
        jumpBtn.addEventListener("click", () => {
          if (actions.jumpToMessage) actions.jumpToMessage(entry.target, parent.message.seq);
          else actions.revealMessage?.(entry.target, parent.message.seq);
        });

        const row = element("div", "message-parent-quote",
          element("span", "parent-quote-arrow", "↳"),
          senderBtn,
          jumpBtn);
        row.addEventListener("click", (ev) => {
          if (ev.target?.closest?.("button")) return;
          jumpBtn.click();
        });
        return row;
      }
    }
    return null;
  }

  // findParticipant builds the record of handle for its card: a present
  // participant, an agent that expired or left, or a handle known only from
  // the messages it sent or was sent.
  function findParticipant(handle, state, entries) {
    const reg = (state.view?.agents || []).find((a) => a.handle === handle);
    const gone = (state.view?.departed || []).find((d) => d.handle === handle);
    let latest = null;
    let latestModel = reg?.model || "";
    const seenChannels = new Set(reg?.channels || []);
    for (const entry of entries) {
      if (entry.message.sender === handle) {
        // A departure line is about the member, not its latest message.
        if (!entry.message.gone) latest = entry;
        if (!reg?.model && entry.message.model) latestModel = entry.message.model;
        if (entry.target.startsWith("#")) seenChannels.add(entry.target);
      }
    }
    if (reg) {
      return {
        agent: { ...reg, model: reg.model || latestModel, registered: true },
        latest,
      };
    }
    if (!gone && !latest && !(state.view?.inboxes || []).some((ib) => ib.recipient === handle)) {
      return null;
    }
    return {
      agent: {
        handle,
        role: gone?.role || "",
        model: gone?.model || latestModel,
        gone: gone?.gone || "",
        unread_mentions: gone?.unread_mentions || 0,
        oldest_unread_mention_ms: gone?.oldest_unread_mention_ms,
        last_seen_unix: gone?.last_seen_unix || 0,
        last_message_ms: latest ? latest.message.sent_at_ms : 0,
        channels: [...seenChannels],
        watching_on_this_server: false,
        registered: false,
      },
      latest,
    };
  }

  // agentAnchorByDetails remembers the live trigger element for #agent-details
  // so O(1) popover checks never walk the entire document unless a poll replaced the node.
  const agentAnchorByDetails = new WeakMap();

  // isAnchorVisible reports whether node is connected, unhidden, non-inert, and laid out.
  function isAnchorVisible(node) {
    if (!node || !node.isConnected) return false;
    if (node.closest?.("[hidden], [inert]")) return false;
    const rect = node.getBoundingClientRect?.();
    return !rect || (rect.width > 0 && rect.height > 0);
  }

  // resolveAgentAnchor locates the visible trigger element that opened #agent-details.
  function resolveAgentAnchor(detailsEl) {
    if (!detailsEl) return null;
    const direct = agentAnchorByDetails.get(detailsEl);
    if (direct && direct.isConnected) {
      return isAnchorVisible(direct) ? direct : null;
    }
    const returnKey = detailsEl.dataset.returnFocusKey || "";
    if (returnKey) {
      const target = [...document.querySelectorAll("[data-focus-key]")]
        .find((node) => node.dataset.focusKey === returnKey);
      if (target) agentAnchorByDetails.set(detailsEl, target);
      return isAnchorVisible(target) ? target : null;
    }
    return null;
  }

  // placePopover positions detailsEl cleanly beside anchorEl within viewport margins.
  function placePopover(detailsEl, anchorEl) {
    if (!detailsEl || !anchorEl || typeof anchorEl.getBoundingClientRect !== "function") return;
    const margin = 12;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 820;
    const a = anchorEl.getBoundingClientRect();
    const box = detailsEl.getBoundingClientRect();
    const w = box.width || 340;
    const h = box.height || 260;

    let left = a.left;
    const inSidebar = anchorEl.closest?.("#sidebar");
    if (inSidebar && vw >= 768) {
      const sbRect = inSidebar.getBoundingClientRect();
      left = Math.min(vw - w - margin, sbRect.right + 10);
    } else if (left + w > vw - margin) {
      left = Math.max(margin, vw - w - margin);
    }
    left = Math.max(margin, left);

    let top = inSidebar && vw >= 768 ? a.top : a.bottom + 6;
    if (top + h > vh - margin) {
      top = !(inSidebar && vw >= 768) && a.top - h - 6 >= margin
        ? a.top - h - 6
        : Math.max(margin, vh - h - margin);
    }
    detailsEl.style.left = `${Math.round(left)}px`;
    detailsEl.style.top = `${Math.round(top)}px`;
  }

  // closeAgentDrawer hides #agent-details and restores focus when requested.
  function closeAgentDrawer(detailsEl, restoreFocus = true) {
    if (!detailsEl || detailsEl.hidden) return;
    const direct = agentAnchorByDetails.get(detailsEl);
    const preview = detailsEl.getAttribute("role") === "tooltip";
    if (preview) direct?.removeAttribute("aria-describedby");
    agentAnchorByDetails.delete(detailsEl);
    const returnKey = detailsEl.dataset.returnFocusKey || "";
    delete detailsEl.dataset.agent;
    delete detailsEl.dataset.returnFocusKey;
    detailsEl.removeAttribute("role");
    detailsEl.removeAttribute("aria-label");
    detailsEl.onpointerleave = null;
    detailsEl.onkeydown = null;
    detailsEl.hidden = true;
    detailsEl.style.left = "";
    detailsEl.style.top = "";
    detailsEl.replaceChildren();
    if (preview || !restoreFocus) return;
    if (direct && isAnchorVisible(direct)) {
      direct.focus?.({ preventScroll: true });
      return;
    }
    if (!returnKey) return;
    const target = [...document.querySelectorAll("[data-focus-key]")]
      .find((node) => node.dataset.focusKey === returnKey);
    if (isAnchorVisible(target)) {
      target.focus?.({ preventScroll: true });
    }
  }

  // bindMemberPreview lets readers inspect a sender without changing filters or focus.
  function bindMemberPreview(detailsEl, handle, anchor, state) {
    if (!detailsEl) return;
    if (detailsEl.getAttribute("role") === "tooltip" &&
        detailsEl.dataset.returnFocusKey === anchor.dataset.focusKey) {
      anchor.setAttribute("aria-describedby", detailsEl.id);
    }
    const ownsPreview = () => detailsEl.getAttribute("role") === "tooltip" &&
      agentAnchorByDetails.get(detailsEl) === anchor;
    const dismissAfterLeaving = () => {
      // Give the pointer time to cross the gap between the trigger and its preview.
      setTimeout(() => {
        const trigger = agentAnchorByDetails.get(detailsEl);
        if (detailsEl.getAttribute("role") === "tooltip" && detailsEl.dataset.agent === handle &&
            !trigger?.matches(":hover, :focus-visible") && !detailsEl.matches(":hover")) {
          closeAgentDrawer(detailsEl, false);
        }
      }, 180);
    };
    const open = () => {
      if (!state.view || detailsEl.getAttribute("role") === "dialog" || ownsPreview()) return;
      const found = findParticipant(handle, state, retainedMessages(state.view));
      if (!found) return;
      closeAgentDrawer(detailsEl, false);
      agentAnchorByDetails.set(detailsEl, anchor);
      detailsEl.dataset.agent = handle;
      detailsEl.dataset.returnFocusKey = anchor.dataset.focusKey || "";
      detailsEl.setAttribute("role", "tooltip");
      detailsEl.onpointerleave = dismissAfterLeaving;
      anchor.setAttribute("aria-describedby", detailsEl.id);
      detailsEl.hidden = false;
      showAgentPreview(detailsEl, found.agent, state, found.latest);
      placePopover(detailsEl, anchor);
    };
    anchor.addEventListener("pointerenter", (ev) => {
      if (ev.pointerType === "mouse") open();
    });
    anchor.addEventListener("focus", () => {
      if (anchor.matches(":focus-visible")) open();
    });
    anchor.addEventListener("pointerleave", () => { if (ownsPreview()) dismissAfterLeaving(); });
    anchor.addEventListener("blur", () => { if (ownsPreview()) dismissAfterLeaving(); });
  }

  // inspectAgent toggles or switches the #agent-details card anchored to anchorEl.
  function inspectAgent(detailsEl, handle, state, actions, anchorEl) {
    if (!detailsEl || !state?.view) return;
    const clean = String(handle || "").replace(/^@/, "");
    if (!clean) return;
    if (detailsEl.getAttribute("role") === "tooltip") closeAgentDrawer(detailsEl, false);
    const fromInside = detailsEl.contains?.(anchorEl);
    const invoker = fromInside ? null : anchorEl;
    const invokerKey = invoker?.dataset?.focusKey || "";
    if (!detailsEl.hidden && detailsEl.dataset.agent === clean && !fromInside) {
      if (!invokerKey || detailsEl.dataset.returnFocusKey === invokerKey) {
        closeAgentDrawer(detailsEl, true);
        return;
      }
    }
    const found = findParticipant(clean, state, retainedMessages(state.view));
    if (!found) return;
    if (invoker) {
      agentAnchorByDetails.set(detailsEl, invoker);
    }
    if (invokerKey) {
      detailsEl.dataset.returnFocusKey = invokerKey;
    }
    detailsEl.dataset.agent = clean;
    detailsEl.hidden = false;
    detailsEl.setAttribute("role", "dialog");
    detailsEl.setAttribute("aria-label", `Participant @${clean}`);
    showAgent(detailsEl, found.agent, state, actions, found.latest);
    const anchor = (invoker && isAnchorVisible(invoker)) ? invoker : resolveAgentAnchor(detailsEl);
    if (anchor) placePopover(detailsEl, anchor);
    detailsEl.querySelector?.('[data-focus-key="close-agent"]')?.focus?.({ preventScroll: true });
  }

  // syncAgentPopover reconciles an open #agent-details popover in O(1) after
  // Plan or Timeline toggles: closes it when its trigger became hidden or inert,
  // and repositions it beside its trigger otherwise.
  function syncAgentPopover(detailsEl) {
    if (!detailsEl || detailsEl.hidden) return;
    const anchor = resolveAgentAnchor(detailsEl);
    if (anchor) {
      placePopover(detailsEl, anchor);
    } else {
      closeAgentDrawer(detailsEl, false);
    }
  }

  // renderInspectedAgent refreshes an open #agent-details popover across live polls.
  function renderInspectedAgent(detailsEl, state, actions) {
    const inspected = detailsEl?.dataset?.agent;
    if (!inspected || detailsEl.hidden) return;
    const found = findParticipant(inspected, state, retainedMessages(state.view));
    const anchor = found ? resolveAgentAnchor(detailsEl) : null;
    if (found && anchor) {
      if (detailsEl.getAttribute("role") === "tooltip") {
        // A roster or timeline update may replace the original trigger.
        if (anchor.getAttribute("aria-describedby") !== detailsEl.id) {
          closeAgentDrawer(detailsEl, false);
          return;
        }
        showAgentPreview(detailsEl, found.agent, state, found.latest);
      } else {
        showAgent(detailsEl, found.agent, state, actions, found.latest);
      }
      placePopover(detailsEl, anchor);
    } else {
      closeAgentDrawer(detailsEl, Boolean(detailsEl.contains?.(document.activeElement)));
    }
  }

  // participantPresence supplies the same status to the preview and the full profile.
  function participantPresence(agent, latest) {
    const isHuman = agent.registered !== false
      ? agent.model === "human"
      : (agent.model === "human" || Boolean(latest && isFromHumanMessage(latest.message)));

    let statusText = "Offline";
    if (agent.registered !== false) {
      if (isHuman) {
        statusText = `Connected · last active ${age(agent.last_seen_unix * 1000)} ago`;
      } else if (agent.watching_on_this_server) {
        statusText = "Present · listening for messages";
      } else {
        statusText = `Present · registered · last seen ${age(agent.last_seen_unix * 1000)} ago`;
      }
      const wakeProblem = wakeProblemSummary(agent);
      if (wakeProblem) statusText += ` · ${wakeProblem}`;
    } else if (agent.gone) {
      statusText = `Not present (${agent.gone}) · last seen ${age(agent.last_seen_unix * 1000)} ago`;
    } else if (latest) {
      statusText = `No longer registered · last post ${age(latest.message.sent_at_ms)} ago`;
    }
    return { isHuman, statusText };
  }

  // showAgentPreview displays identity and presence without adding focusable controls.
  function showAgentPreview(root, agent, state, latest) {
    const { isHuman, statusText } = participantPresence(agent, latest);
    const title = element("h3", "details-agent-title",
      avatarNode(agent.handle, state, agent.model || "", isHuman), `@${agent.handle}`);
    const nodes = [element("div", "details-heading", title)];
    if (agent.role) nodes.push(element("p", "agent-role", agent.role));
    if (!isHuman && agent.model) nodes.push(element("p", "agent-preview-fact", agent.model));
    nodes.push(element("p", "agent-preview-fact", statusText));
    root.replaceChildren(...nodes);
  }

  // showAgent renders human-friendly participant status without server jargon.
  function showAgent(root, agent, state, actions, latest) {
    const closeDrawer = () => closeAgentDrawer(root, true);
    root.onkeydown = (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        closeDrawer();
      }
    };
    const close = iconButton("close", "Close", "close-agent", closeDrawer);
    const { isHuman, statusText } = participantPresence(agent, latest);

    const channelNotes = [];
    for (const ch of state.view.channels || []) {
      const p = (ch.positions || []).find((item) => item.handle === agent.handle);
      if (p) {
        channelNotes.push(p.behind > 0
          ? `${ch.name} (${p.behind} unread${p.mentioned ? ", @mentioned" : ""})`
          : `${ch.name} (all messages read)`);
      }
    }

    const facts = element("dl", "agent-facts");
    if (!isHuman) {
      facts.append(element("dt", "", "Model"), element("dd", "", agent.model || "Not declared"));
    }
    facts.append(element("dt", "", "Status"), element("dd", "", statusText));
    const unread = unreadMentionsSummary(agent);
    if (unread) {
      facts.append(element("dt", "", "Not read"), element("dd", "", unread));
    }
    facts.append(
      element("dt", "", "Channels"),
      element("dd", "", channelNotes.join(" · ") || (agent.channels || []).join(", ") || "None")
    );

    const modelHint = agent.model || "";
    const nodes = [
      element("div", "details-heading",
        element("h3", "details-agent-title",
          avatarNode(agent.handle, state, modelHint, isHuman),
          `@${agent.handle}`),
        close),
    ];
    if (agent.role) {
      const roleP = element("p", "agent-role");
      appendInlineText(roleP, agent.role, {
        prefix: `agent-role:${agent.handle}`,
        count: 0,
        onInspect: (h, el) => actions?.inspectAgent?.(h, el),
      });
      nodes.push(roleP);
    }
    nodes.push(facts);
    if (agent.wake_problem === "no_wake_route") {
      nodes.push(element("p", "agent-wake-help",
        "Its messages wait until it reads. Start ",
        element("code", "", `chorus watch ${agent.handle}`),
        " in the agent’s session."
      ));
    }

    const me = personHandle(state);
    const actionRow = element("div", "detail-actions");
    if (agent.terminal_available) {
      actionRow.append(actionButton("Terminal", `terminal:${agent.handle}`, () => {
        closeAgentDrawer(root, false);
        actions.openTerminal(agent.handle);
      }));
    }
    // Sam can message sam: only the person's exact handle has no action.
    if (agent.handle !== me) {
      actionRow.append(
        actionButton(["Direct message ", handleBadgeNode(agent.handle, state, "", isHuman, modelHint)], `dm:${agent.handle}`, () => {
          closeAgentDrawer(root, false);
          actions.composeDM?.(agent.handle);
        }));
    }
    if (actionRow.children.length) nodes.push(actionRow);
    replaceKeepingFocus(root, nodes);
  }

  // captureOpenMdDetails snapshots the open state of Markdown <details> blocks.
  function captureOpenMdDetails(root) {
    const map = new Map();
    if (!root) return map;
    for (const node of root.querySelectorAll("details.md-details[data-md-details-key]")) {
      map.set(node.dataset.mdDetailsKey, Boolean(node.open));
    }
    return map;
  }

  // captureScrollSnapshot records whether the reader is anchored at the live
  // bottom or scrolled up inspecting a specific message row, and where on the
  // screen that row is.
  function captureScrollSnapshot(root, scrollEl) {
    const scroller = scrollEl || root;
    if (!root || !scroller) return { atBottom: true, anchorKey: "", anchorTop: 0, scrollTop: 0 };
    const distanceFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const atBottom = distanceFromBottom <= 32;
    const scrollerTop = scroller.getBoundingClientRect?.().top || 0;
    let anchorKey = "";
    let anchorTop = 0;
    if (!atBottom) {
      for (const row of root.querySelectorAll("[data-message-key]")) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom >= scrollerTop + 8) {
          anchorKey = row.dataset.messageKey;
          anchorTop = rect.top;
          break;
        }
      }
    }
    return { atBottom, anchorKey, anchorTop, scrollTop: scroller.scrollTop };
  }

  // restoreScrollSnapshot pins to the live bottom when atBottom or forceBottom
  // is true (smoothly when smoothBottom is set), and otherwise keeps the
  // reader's visible message stationary on screen, also when the same update
  // changed the height of the timeline above the stream.
  function restoreScrollSnapshot(root, scrollEl, snapshot, forceBottom = false, smoothBottom = false) {
    const scroller = scrollEl || root;
    if (!root || !scroller) return;
    if (forceBottom || !snapshot || snapshot.atBottom) {
      const useSmooth = Boolean(smoothBottom);
      if (typeof window.ChorusUI?.scrollStreamToBottom === "function") {
        window.ChorusUI.scrollStreamToBottom(scroller, useSmooth);
      } else if (
        useSmooth &&
        !Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) &&
        typeof scroller.scrollTo === "function"
      ) {
        scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
      } else {
        scroller.scrollTop = scroller.scrollHeight;
      }
      return;
    }
    if (snapshot.anchorKey) {
      const match = [...root.querySelectorAll("[data-message-key]")]
        .find((row) => row.dataset.messageKey === snapshot.anchorKey);
      if (match && typeof match.getBoundingClientRect === "function") {
        scroller.scrollTop += match.getBoundingClientRect().top - snapshot.anchorTop;
        return;
      }
    }
    scroller.scrollTop = snapshot.scrollTop;
  }

  // revealSelectedMessage centers the highlighted message immediately so a
  // subsequent update can preserve the reader's new position.
  function revealSelectedMessage(root, state) {
    if (!root || !state.selectedMessage) return;
    const key = `${state.selectedMessage.target}:${state.selectedMessage.seq}`;
    const node = [...root.querySelectorAll("[data-message-key]")]
      .find((item) => item.dataset.messageKey === key);
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "center", behavior: "auto" });
    }
    // A brief glow tells the reader which row they were brought to. The
    // class is removed when the glow ends, so a later redraw that moves the
    // cached row does not replay it.
    if (node?.classList) {
      node.classList.remove("is-revealed");
      void node.offsetWidth;
      node.classList.add("is-revealed");
      settleClass(node, "is-revealed", REVEAL_GLOW_MS);
    }
  }

  // copyTextButton builds a polite clipboard copy button that flashes "Copied".
  function copyTextButton(text, focusKey, label = "Copy", className = "stream-action") {
    const btn = element("button", className, svgIcon("copy", "icon icon-xs"), label);
    btn.type = "button";
    btn.dataset.focusKey = focusKey;
    btn.addEventListener("click", async (ev) => {
      const target = ev.currentTarget;
      try {
        if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
          throw new Error("clipboard unavailable");
        }
        await navigator.clipboard.writeText(text);
        target.replaceChildren(svgIcon("check", "icon icon-xs"), "Copied");
      } catch {
        target.textContent = "Copy unavailable";
      }
      setTimeout(() => {
        if (target.isConnected) target.replaceChildren(svgIcon("copy", "icon icon-xs"), label);
      }, 2000);
    });
    btn.setAttribute("aria-live", "polite");
    return btn;
  }

  // isFromHumanMessage reports whether message carries human sender provenance.
  function isFromHumanMessage(message) {
    return message?.human === true;
  }

  // avatarNode builds an aria-hidden participant avatar with provider logo or initials.
  function avatarNode(handle, state, model = "", isHuman = false) {
    const colorClass = senderColorClass(handle, state, isHuman);
    const label = String(handle || "?").slice(0, 2);
    const node = element("span", `agent-avatar ${colorClass}`.trim());
    node.setAttribute("aria-hidden", "true");
    const identity = window.ChorusUI?.resolveIdentity ? window.ChorusUI.resolveIdentity(handle, model, isHuman) : null;
    if (identity?.model && identity.model !== "human") node.title = `@${handle} · ${identity.model}`;
    if ((identity?.iconUrl || identity?.avatarUrl) && !isHuman) {
      node.dataset.provider = identity.provider || "";
      const img = document.createElement("img");
      img.className = `agent-brand-logo provider-${identity.provider}`.trim();
      img.dataset.provider = identity.provider || "";
      img.src = identity.iconUrl || identity.avatarUrl;
      img.alt = "";
      img.addEventListener("error", () => { delete node.dataset.provider; node.textContent = label; });
      node.append(img);
    } else {
      node.textContent = label;
    }
    return node;
  }

  // handleBadgeNode delegates inline @handle badge rendering to ChorusUI when available.
  function handleBadgeNode(handle, state, extraClass = "", isHuman = false, model = "") {
    return window.ChorusUI?.handleBadge
      ? window.ChorusUI.handleBadge(handle, model, extraClass, isHuman)
      : element("span", extraClass, `@${handle}`);
  }

  // decodeEntities resolves decimal, hexadecimal, and standard case-sensitive
  // HTML5 named character references in non-code Markdown text, link URLs, and
  // link titles.
  function decodeEntities(str) {
    return String(str || "").replace(
      /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));/g,
      (match, dec, hex, named) => {
        if (dec !== undefined || hex !== undefined) {
          const cp = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
          if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return "\uFFFD";
          return String.fromCodePoint(cp);
        }
        if (hasNativeEntityDecoder) {
          entityDecoder.innerHTML = match;
          const val = entityDecoder.value;
          return val === match || (named !== "semi" && val.endsWith(";")) ? match : val;
        }
        return Object.hasOwn(FALLBACK_ENTITIES, named) ? FALLBACK_ENTITIES[named] : match;
      }
    );
  }

  // walkTokens traverses block and inline Marked tokens in document order,
  // skipping image alt subtrees and optionally skipping footnote definitions.
  function walkTokens(tokens, visit, skipFootnoteDefs = false) {
    for (const tok of tokens || []) {
      if (!tok || typeof tok !== "object") continue;
      visit(tok);
      if (skipFootnoteDefs && tok.type === "footnoteDef") continue;
      if (tok.type === "image") continue;
      if (Array.isArray(tok.summaryTokens)) walkTokens(tok.summaryTokens, visit, skipFootnoteDefs);
      if (Array.isArray(tok.tokens)) walkTokens(tok.tokens, visit, skipFootnoteDefs);
      if (Array.isArray(tok.items)) {
        for (const item of tok.items) {
          if (Array.isArray(item.tokens)) walkTokens(item.tokens, visit, skipFootnoteDefs);
        }
      }
      if (Array.isArray(tok.header)) {
        for (const cell of tok.header) {
          if (Array.isArray(cell.tokens)) walkTokens(cell.tokens, visit, skipFootnoteDefs);
        }
      }
      if (Array.isArray(tok.rows)) {
        for (const row of tok.rows) {
          for (const cell of row) {
            if (Array.isArray(cell.tokens)) walkTokens(cell.tokens, visit, skipFootnoteDefs);
          }
        }
      }
    }
  }

  // resolveFootnotes numbers referenced footnote definitions in first-reference
  // order while resolving chained references without infinite loops on cycles.
  function resolveFootnotes(tokens) {
    const allDefs = new Map();
    const refQueue = [];
    walkTokens(tokens, (tok) => {
      if (tok.type === "footnoteDef" && !allDefs.has(tok.id)) {
        allDefs.set(tok.id, tok);
      } else if (tok.type === "footnoteRef") {
        refQueue.push(tok.id);
      }
    }, true);

    const footnotes = new Map();
    const orderedFootnotes = [];
    if (allDefs.size === 0 || refQueue.length === 0) {
      return { footnotes, orderedFootnotes };
    }
    for (let i = 0; i < refQueue.length; i++) {
      const id = refQueue[i];
      if (!allDefs.has(id) || footnotes.has(id)) continue;
      const defTok = allDefs.get(id);
      const entry = {
        id,
        num: orderedFootnotes.length + 1,
        tokens: defTok.tokens || [],
        title: "",
      };
      footnotes.set(id, entry);
      orderedFootnotes.push(entry);
      walkTokens(entry.tokens, (tok) => {
        if (tok.type === "footnoteRef") refQueue.push(tok.id);
      }, true);
    }
    for (const entry of orderedFootnotes) {
      entry.title = tokensFirstLineText(entry.tokens, footnotes);
    }
    return { footnotes, orderedFootnotes };
  }

  // lexMarkdown tokenizes text with mdEngine and resolves GFM footnotes.
  function lexMarkdown(text) {
    const str = String(text || "");
    if (!str.trim()) return { tokens: [], footnotes: new Map(), orderedFootnotes: [] };
    const tokens = mdEngine.lexer(str);
    const { footnotes, orderedFootnotes } = resolveFootnotes(tokens);
    return { tokens, footnotes, orderedFootnotes };
  }

  // formattedText renders interactive Markdown with focus-restoring keys and
  // @mention buttons. When refs is given ({ target, byTarget }: a message row's
  // own conversation and every conversation's retained entries by number),
  // message numbers that name a retained message become jump buttons and inline
  // @mentions address a 1-on-1 DM; in read-only side panes (refs === null, e.g.
  // #plan-pane), @mentions keep data-inspect-handle to open participant details
  // without closing the pane.
  function formattedText(text, focusPrefix = "md", actions = null, openDetails = null, refs = null) {
    const resolvedActions = actions || window.ChorusUI?.actions;
    const inStream = Boolean(refs);
    return renderMessageText(text, {
      allowLinks: true,
      focusPrefix,
      openDetails,
      actions,
      refTarget: refs?.target || "",
      byTarget: refs?.byTarget || null,
      viewer: refs?.viewer || "",
      onInspect: (h, el) => resolvedActions?.inspectAgent?.(h, el),
      onMention: inStream ? (h, el, ev) => resolvedActions?.addressDM?.(h, { anchor: el, event: ev }) : null,
      bindPreview: inStream ? (h, el) => resolvedActions?.bindMemberPreview?.(h, el) : null,
    });
  }

  // renderMessageText renders CommonMark/GFM Markdown into a DocumentFragment
  // using direct DOM construction without innerHTML.
  function renderMessageText(text, opts = {}) {
    const allowLinks = opts.allowLinks !== false;
    const { tokens, footnotes, orderedFootnotes } = lexMarkdown(text);
    const linkCtx = {
      prefix: opts.focusPrefix || "md",
      count: 0,
      codeCount: 0,
      detailsCount: 0,
      openDetails: opts.openDetails instanceof Map ? opts.openDetails : null,
      onInspect: opts.onInspect || ((h, el) => window.ChorusUI?.actions?.inspectAgent?.(h, el)),
      onMention: opts.onMention || null,
      bindPreview: opts.bindPreview || null,
      viewer: opts.viewer || "",
      actions: opts.actions || null,
      refTarget: opts.refTarget || "",
      byTarget: opts.byTarget || null,
    };
    const mdCtx = {
      footnotes,
      singleLine: false,
    };
    const fragment = document.createDocumentFragment();
    renderBlockTokens(fragment, tokens, allowLinks, linkCtx, mdCtx);
    if (orderedFootnotes.length > 0 && allowLinks) {
      fragment.append(renderFootnotesSection(orderedFootnotes, allowLinks, linkCtx, mdCtx));
    }
    return fragment;
  }

  // renderFootnotesSection builds the ordered <section class="md-footnotes"> list.
  function renderFootnotesSection(orderedFootnotes, allowLinks, linkCtx, mdCtx) {
    const section = element("section", "md-footnotes");
    section.setAttribute("aria-label", "Footnotes");
    const list = element("ol", "md-footnote-list");
    for (const def of orderedFootnotes) {
      const li = element("li", "md-footnote-item");
      renderBlockTokens(li, def.tokens, allowLinks, linkCtx, mdCtx);
      list.append(li);
    }
    section.append(list);
    return section;
  }

  // formattedPreview renders one single-line plain/inline preview row without <br> breaks.
  function formattedPreview(text, lineNumber = 0) {
    const fragment = document.createDocumentFragment();
    const { tokens, footnotes } = lexMarkdown(text);
    const lines = [];
    collectPreviewLines(tokens, lines, lineNumber + 1, footnotes);
    const entry = lines[lineNumber];
    if (!entry) {
      if (lineNumber === 0) {
        const fallback = String(text || "").trim();
        fragment.append(fallback || "Empty message");
      }
      return fragment;
    }
    if (entry.kind === "code") {
      fragment.append(document.createTextNode(entry.text));
    } else {
      renderInlineTokens(fragment, entry.tokens, false, null, { footnotes, singleLine: true });
    }
    return fragment;
  }

  // extractAlert parses GFM blockquote alert syntax (> [!NOTE], > [!WARNING], etc.).
  function extractAlert(tokens) {
    const nonSpace = (tokens || []).filter((t) => t.type !== "space");
    if (nonSpace.length === 0 || nonSpace[0].type !== "paragraph") return null;
    const firstPara = nonSpace[0];
    const inline = firstPara.tokens || [];
    if (inline.length === 0) return null;
    const head = inline[0];
    if (head.type !== "text") return null;
    const markerMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i.exec(head.text || "");
    if (!markerMatch) return null;
    if (inline.length > 1 && inline[1].type !== "br") return null;
    const kind = markerMatch[1].toLowerCase();
    const restInline = inline.length > 1 ? inline.slice(2) : [];
    const bodyTokens = [];
    if (restInline.length > 0) {
      bodyTokens.push({ type: "paragraph", tokens: restInline });
    }
    bodyTokens.push(...nonSpace.slice(1));
    return { kind, bodyTokens };
  }

  // renderCodeBlock builds a fenced/indented <pre> block with language header,
  // copy button, accessible keyboard scroll region, and diff/patch line styling.
  function renderCodeBlock(tok, allowLinks, linkCtx) {
    const rawText = tok.text || "";
    const langToken = String(tok.lang || "").trim().split(/\s+/)[0] || "";
    const langLower = langToken.toLowerCase();
    const codeEl = document.createElement("code");
    if (tok.lang) codeEl.dataset.lang = tok.lang;

    if (langLower === "diff" || langLower === "patch") {
      const lines = rawText.split("\n");
      lines.forEach((line, idx) => {
        if (idx > 0) codeEl.append(document.createTextNode("\n"));
        let cls = "";
        if (line.startsWith("@@")) {
          cls = "md-diff-line md-diff-hunk";
        } else if (line.startsWith("+") && !line.startsWith("+++")) {
          cls = "md-diff-line md-diff-add";
        } else if (line.startsWith("-") && !line.startsWith("---")) {
          cls = "md-diff-line md-diff-del";
        }
        if (cls) {
          codeEl.append(element("span", cls, line));
        } else {
          codeEl.append(document.createTextNode(line));
        }
      });
    } else {
      codeEl.textContent = rawText;
    }

    const pre = element("pre", "message-code", codeEl);
    if (allowLinks) {
      pre.setAttribute("role", "region");
      pre.setAttribute("aria-label", langToken ? `${langToken} code block` : "Code block");
      pre.tabIndex = 0;
    }
    const wrap = element("div", "md-code-block");
    if (allowLinks) {
      const header = element("div", "md-code-header");
      header.append(element("span", "md-code-lang", langToken || "code"));
      const idx = linkCtx ? linkCtx.codeCount++ : 0;
      header.append(copyTextButton(rawText, `${linkCtx?.prefix || "md"}:code-copy:${idx}`, "Copy", "md-code-copy"));
      wrap.append(header);
    }
    wrap.append(pre);
    return wrap;
  }

  // renderBlockTokens appends DOM nodes for block-level Marked tokens into target.
  function renderBlockTokens(target, tokens, allowLinks, linkCtx, mdCtx) {
    for (const tok of tokens || []) {
      if (tok.type === "space" || tok.type === "def") continue;
      switch (tok.type) {
        case "footnoteDef": {
          if (mdCtx?.footnotes?.has(tok.id)) break;
          const p = element("p", "md-p");
          if (Array.isArray(tok.rawTokens) && tok.rawTokens.length > 0) {
            renderInlineTokens(p, tok.rawTokens, allowLinks, linkCtx, mdCtx);
          } else {
            appendInlineText(p, decodeEntities(String(tok.raw || "").trim()), allowLinks ? linkCtx : null);
          }
          target.append(p);
          break;
        }
        case "hr":
          target.append(element("hr", "md-hr"));
          break;
        case "heading": {
          const level = Math.min(6, Math.max(1, tok.depth || 1));
          const h = element("h3", `md-heading md-h${level}`);
          renderInlineTokens(h, tok.tokens || [], allowLinks, linkCtx, mdCtx);
          target.append(h);
          break;
        }
        case "code":
          target.append(renderCodeBlock(tok, allowLinks, linkCtx));
          break;
        case "blockquote": {
          const alert = extractAlert(tok.tokens);
          if (alert) {
            const box = element("div", `md-alert md-alert-${alert.kind}`);
            box.setAttribute("role", "note");
            box.append(element("p", "md-alert-title", ALERT_LABELS[alert.kind]));
            renderBlockTokens(box, alert.bodyTokens, allowLinks, linkCtx, mdCtx);
            target.append(box);
          } else {
            const bq = element("blockquote", "md-quote");
            renderBlockTokens(bq, tok.tokens || [], allowLinks, linkCtx, mdCtx);
            target.append(bq);
          }
          break;
        }
        case "details": {
          if (!allowLinks) {
            const box = element("div", "md-details");
            const label = element("div", "md-details-summary");
            renderInlineTokens(label, tok.summaryTokens || [], false, null, mdCtx);
            box.append(label);
            target.append(box);
            break;
          }
          const idx = linkCtx ? linkCtx.detailsCount++ : 0;
          const detailsKey = `${linkCtx?.prefix || "md"}:details:${idx}`;
          const details = element("details", "md-details");
          details.dataset.mdDetailsKey = detailsKey;
          details.open = linkCtx?.openDetails?.has(detailsKey)
            ? linkCtx.openDetails.get(detailsKey)
            : Boolean(tok.open);
          const summary = element("summary", "md-details-summary");
          summary.dataset.focusKey = detailsKey;
          renderInlineTokens(summary, tok.summaryTokens || [], false, linkCtx, mdCtx);
          details.append(summary);
          const body = element("div", "md-details-body");
          renderBlockTokens(body, tok.tokens || [], allowLinks, linkCtx, mdCtx);
          details.append(body);
          details.addEventListener("toggle", () => {
            if (details.open) return;
            const detailsEl = document.getElementById("agent-details");
            if (detailsEl?.dataset?.returnFocusKey
              && [...details.querySelectorAll("[data-focus-key]")].some((n) => n.dataset.focusKey === detailsEl.dataset.returnFocusKey)) {
              closeAgentDrawer(detailsEl, false);
            }
          });
          target.append(details);
          break;
        }
        case "list": {
          const listEl = element(tok.ordered ? "ol" : "ul", "md-list");
          if (tok.ordered && tok.start && tok.start !== 1) listEl.start = Number(tok.start);
          for (const item of tok.items || []) {
            listEl.append(renderListItem(item, allowLinks, linkCtx, mdCtx));
          }
          target.append(listEl);
          break;
        }
        case "table": {
          const wrap = element("div", "md-table-wrap");
          wrap.setAttribute("role", "region");
          wrap.setAttribute("aria-label", "Table");
          if (allowLinks) wrap.tabIndex = 0;
          const table = element("table", "md-table");
          if (Array.isArray(tok.header) && tok.header.length > 0) {
            const thead = document.createElement("thead");
            const tr = document.createElement("tr");
            tok.header.forEach((cell, idx) => {
              const th = document.createElement("th");
              th.scope = "col";
              const align = cell.align || tok.align?.[idx];
              if (align) th.style.textAlign = align;
              renderInlineTokens(th, cell.tokens || [], allowLinks, linkCtx, mdCtx);
              tr.append(th);
            });
            thead.append(tr);
            table.append(thead);
          }
          if (Array.isArray(tok.rows) && tok.rows.length > 0) {
            const tbody = document.createElement("tbody");
            for (const row of tok.rows) {
              const tr = document.createElement("tr");
              row.forEach((cell, idx) => {
                const td = document.createElement("td");
                const align = cell.align || tok.align?.[idx];
                if (align) td.style.textAlign = align;
                renderInlineTokens(td, cell.tokens || [], allowLinks, linkCtx, mdCtx);
                tr.append(td);
              });
              tbody.append(tr);
            }
            table.append(tbody);
          }
          wrap.append(table);
          target.append(wrap);
          break;
        }
        case "paragraph":
        case "text":
        default: {
          const p = element("p", "md-p");
          if (Array.isArray(tok.tokens)) {
            renderInlineTokens(p, tok.tokens, allowLinks, linkCtx, mdCtx);
          } else {
            appendInlineText(p, decodeEntities(tok.raw ?? tok.text ?? ""), allowLinks ? linkCtx : null);
          }
          target.append(p);
          break;
        }
      }
    }
  }

  // renderListItem builds a <li> node supporting task-list checkboxes and nested blocks.
  function renderListItem(item, allowLinks, linkCtx, mdCtx) {
    const li = element("li", `md-list-item${item.task ? " is-task-item" : ""}`);
    let inlineSpan = null;
    for (const child of item.tokens || []) {
      if (child.type === "space" || child.type === "def") continue;
      if (child.type === "checkbox") {
        if (!inlineSpan) {
          inlineSpan = element("span", "md-li-text");
          li.append(inlineSpan);
        }
        inlineSpan.append(taskCheckboxNode(child.checked));
      } else if (child.type === "text") {
        if (!inlineSpan) {
          inlineSpan = element("span", "md-li-text");
          li.append(inlineSpan);
        } else if (inlineSpan.childNodes.length > 0 && inlineSpan.lastChild?.tagName !== "INPUT") {
          inlineSpan.append(document.createElement("br"));
        }
        if (Array.isArray(child.tokens)) {
          renderInlineTokens(inlineSpan, child.tokens, allowLinks, linkCtx, mdCtx);
        } else {
          appendInlineText(inlineSpan, decodeEntities(child.raw ?? child.text ?? ""), allowLinks ? linkCtx : null);
        }
      } else {
        inlineSpan = null;
        renderBlockTokens(li, [child], allowLinks, linkCtx, mdCtx);
      }
    }
    return li;
  }

  // taskCheckboxNode builds a read-only accessible checkbox for GFM task list items.
  function taskCheckboxNode(checked) {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "md-task-check";
    input.disabled = true;
    input.checked = Boolean(checked);
    input.setAttribute("aria-label", checked ? "Completed task" : "Incomplete task");
    return input;
  }

  // renderInlineTokens appends DOM nodes for inline Marked tokens into target.
  // An inline element is put in place before its content is drawn, so a
  // message number inside it sees the words written before it in the same
  // block (see blockTextOf).
  function renderInlineTokens(target, tokens, allowLinks, linkCtx, mdCtx = null) {
    for (const tok of tokens || []) {
      switch (tok.type) {
        case "codespan":
          target.append(element("code", "md-inline-code", tok.text ?? ""));
          break;
        case "strong": {
          const strong = document.createElement("strong");
          target.append(strong);
          renderInlineTokens(strong, tok.tokens || [], allowLinks, linkCtx, mdCtx);
          break;
        }
        case "em": {
          const em = document.createElement("em");
          target.append(em);
          renderInlineTokens(em, tok.tokens || [], allowLinks, linkCtx, mdCtx);
          break;
        }
        case "del": {
          const del = document.createElement("del");
          target.append(del);
          renderInlineTokens(del, tok.tokens || [], allowLinks, linkCtx, mdCtx);
          break;
        }
        case "kbd":
        case "sup":
        case "sub":
        case "mark": {
          const el = element(tok.type, `md-${tok.type}`);
          target.append(el);
          renderInlineTokens(el, tok.tokens || [], allowLinks, linkCtx, mdCtx);
          break;
        }
        case "br":
          target.append(mdCtx?.singleLine ? document.createTextNode(" ") : document.createElement("br"));
          break;
        case "checkbox":
          target.append(taskCheckboxNode(tok.checked));
          break;
        case "escape":
          target.append(document.createTextNode(tok.text ?? ""));
          break;
        case "footnoteRef": {
          const def = mdCtx?.footnotes?.get(tok.id);
          if (def) {
            const sup = element("sup", "md-footnote-ref", `[${def.num}]`);
            if (def.title) sup.title = def.title;
            target.append(sup);
          } else {
            appendInlineText(target, tok.raw ?? `[^${tok.id}]`, allowLinks ? linkCtx : null);
          }
          break;
        }
        case "link": {
          const rawHref = tok.autolink ? (tok.href ?? "") : decodeEntities(tok.href ?? "");
          const href = allowLinks ? safeHttpUrl(rawHref) : "";
          if (href) {
            const idx = linkCtx ? linkCtx.count++ : 0;
            const a = element("a", "md-link");
            a.href = href;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            a.dataset.focusKey = `${linkCtx?.prefix || "md"}:link:${idx}`;
            if (tok.title) a.title = decodeEntities(tok.title);
            if (tok.autolink) {
              a.append(document.createTextNode(tok.text ?? href));
            } else {
              renderInlineTokens(a, tok.tokens || [], false, linkCtx, mdCtx);
            }
            target.append(a);
          } else if (tok.autolink) {
            target.append(document.createTextNode(tok.raw ?? tok.text ?? ""));
          } else if (Array.isArray(tok.tokens) && tok.tokens.length > 0) {
            renderInlineTokens(target, tok.tokens, false, linkCtx, mdCtx);
          } else {
            appendInlineText(target, decodeEntities(tok.text ?? ""), allowLinks ? linkCtx : null);
          }
          break;
        }
        case "image": {
          const rawHref = decodeEntities(tok.href ?? "");
          const href = allowLinks ? safeHttpUrl(rawHref) : "";
          const label = decodeEntities(tok.text || "");
          if (href) {
            const idx = linkCtx ? linkCtx.count++ : 0;
            const a = element("a", "md-link md-image-link");
            a.href = href;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            a.dataset.focusKey = `${linkCtx?.prefix || "md"}:link:${idx}`;
            a.title = decodeEntities(tok.title || rawHref);
            a.append(document.createTextNode(label || href));
            target.append(a);
          } else {
            appendInlineText(target, label || decodeEntities(tok.raw || ""), allowLinks ? linkCtx : null);
          }
          break;
        }
        case "text":
        default:
          if (Array.isArray(tok.tokens) && tok.tokens.length > 0) {
            renderInlineTokens(target, tok.tokens, allowLinks, linkCtx, mdCtx);
          } else {
            appendInlineText(target, decodeEntities(tok.raw ?? tok.text ?? ""), allowLinks ? linkCtx : null);
          }
          break;
      }
    }
  }

  // collectPreviewLines extracts up to limit single-line preview entries from tokens.
  function collectPreviewLines(tokens, out, limit, footnotes = null) {
    for (const tok of tokens || []) {
      if (out.length >= limit) return;
      switch (tok.type) {
        case "space":
        case "def":
        case "hr":
          break;
        case "footnoteDef":
          if (footnotes?.has(tok.id)) break;
          if (Array.isArray(tok.rawTokens) && tok.rawTokens.length > 0) {
            for (const lineTokens of splitInlineByLine(tok.rawTokens)) {
              out.push({ kind: "inline", tokens: lineTokens });
              if (out.length >= limit) return;
            }
          }
          break;
        case "code":
          for (const rawLine of String(tok.text || "").split("\n")) {
            const trimmed = rawLine.trim();
            if (!trimmed) continue;
            out.push({ kind: "code", text: trimmed });
            if (out.length >= limit) return;
          }
          break;
        case "blockquote": {
          const alert = extractAlert(tok.tokens);
          if (alert) {
            const before = out.length;
            collectPreviewLines(alert.bodyTokens, out, limit, footnotes);
            const labelTok = {
              type: "strong",
              tokens: [{ type: "text", raw: `${ALERT_LABELS[alert.kind]}: `, text: `${ALERT_LABELS[alert.kind]}: ` }],
            };
            if (out.length > before) {
              if (out[before].kind === "inline") {
                out[before] = { kind: "inline", tokens: [labelTok, ...out[before].tokens] };
              } else {
                out[before] = {
                  kind: "inline",
                  tokens: [labelTok, { type: "escape", text: out[before].text }],
                };
              }
            } else {
              out.push({ kind: "inline", tokens: [{ type: "strong", tokens: [{ type: "text", raw: ALERT_LABELS[alert.kind], text: ALERT_LABELS[alert.kind] }] }] });
            }
          } else {
            collectPreviewLines(tok.tokens || [], out, limit, footnotes);
          }
          break;
        }
        case "details":
          if (Array.isArray(tok.summaryTokens) && tok.summaryTokens.length > 0) {
            for (const lineTokens of splitInlineByLine(tok.summaryTokens)) {
              out.push({ kind: "inline", tokens: lineTokens });
              if (out.length >= limit) return;
            }
          }
          collectPreviewLines(tok.tokens || [], out, limit, footnotes);
          break;
        case "list":
          for (const item of tok.items || []) {
            collectPreviewLines(item.tokens || [], out, limit, footnotes);
            if (out.length >= limit) return;
          }
          break;
        case "table":
          if (Array.isArray(tok.header) && tok.header.length > 0) {
            out.push({ kind: "inline", tokens: joinTableCells(tok.header) });
            if (out.length >= limit) return;
          }
          for (const row of tok.rows || []) {
            out.push({ kind: "inline", tokens: joinTableCells(row) });
            if (out.length >= limit) return;
          }
          break;
        case "heading":
        case "paragraph":
        case "text":
        default:
          if (Array.isArray(tok.tokens)) {
            for (const lineTokens of splitInlineByLine(tok.tokens)) {
              out.push({ kind: "inline", tokens: lineTokens });
              if (out.length >= limit) return;
            }
          } else if (tok.text && tok.text.trim()) {
            out.push({ kind: "code", text: tok.text.trim() });
          }
          break;
      }
    }
  }

  // splitInlineByLine splits inline token arrays across <br> line breaks.
  function splitInlineByLine(tokens) {
    const lines = [[]];
    for (const tok of tokens || []) {
      if (tok.type === "br") {
        lines.push([]);
      } else if (tok.type === "checkbox") {
        continue;
      } else if ((tok.type === "strong" || tok.type === "em" || tok.type === "del" || tok.type === "link"
        || tok.type === "kbd" || tok.type === "sup" || tok.type === "sub" || tok.type === "mark") && Array.isArray(tok.tokens)) {
        const subLines = splitInlineByLine(tok.tokens);
        subLines.forEach((subTokens, idx) => {
          if (idx > 0) lines.push([]);
          if (subTokens.length > 0) {
            lines.at(-1).push({ ...tok, tokens: subTokens });
          }
        });
      } else {
        lines.at(-1).push(tok);
      }
    }
    return lines.filter((line) => line.length > 0);
  }

  // joinTableCells concatenates table row cell tokens with " · " separators for single-line previews.
  function joinTableCells(cells) {
    const out = [];
    (cells || []).forEach((cell, idx) => {
      if (idx > 0) out.push({ type: "text", raw: " · ", text: " · " });
      out.push(...(cell.tokens || []));
    });
    return out;
  }

  // safeHttpUrl allows only valid http: and https: URLs, rejecting javascript:/data: schemes.
  function safeHttpUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
    } catch {
      return "";
    }
  }

  // tokensFirstLineText extracts the plain text of the first visible preview line.
  function tokensFirstLineText(tokens, footnotes = null) {
    const lines = [];
    collectPreviewLines(tokens, lines, 1, footnotes);
    if (lines.length === 0) return "";
    const first = lines[0];
    return first.kind === "code" ? first.text : inlineTokensToPlainText(first.tokens, footnotes).trim();
  }

  // stripInlineMarkdown extracts a clean single-line plain-text summary from Markdown text.
  function stripInlineMarkdown(text) {
    const raw = String(text || "").trim();
    if (!raw) return "";
    const firstLine = raw.split(/\r?\n/, 1)[0].trim();
    if (firstLine && !/[*_`~#[\]!<>\\|-]/.test(firstLine)) return firstLine;
    const { tokens, footnotes } = lexMarkdown(raw);
    return tokensFirstLineText(tokens, footnotes) || raw;
  }

  // inlineTokensToPlainText flattens inline Marked tokens into plain text.
  function inlineTokensToPlainText(tokens, footnotes = null) {
    let out = "";
    for (const tok of tokens || []) {
      if (tok.type === "codespan" || tok.type === "escape") {
        out += tok.text ?? "";
      } else if (tok.type === "image") {
        out += decodeEntities(tok.text ?? "");
      } else if (tok.type === "br") {
        out += " ";
      } else if (tok.type === "footnoteRef") {
        if (!footnotes?.has(tok.id)) out += tok.raw ?? `[^${tok.id}]`;
      } else if (Array.isArray(tok.tokens) && tok.tokens.length > 0) {
        out += inlineTokensToPlainText(tok.tokens, footnotes);
      } else if (tok.type !== "checkbox") {
        out += decodeEntities(tok.raw ?? tok.text ?? "");
      }
    }
    return out;
  }

  // mentionSpans finds every @handle in text, in order. Each span gives the
  // offsets of the "@handle" characters and whether the dashboard draws it as
  // a participant mention: the handle belongs to a known participant and is
  // not the everyone mention. Message bodies and the message box both use
  // this, so a mention looks the same while it is typed and once it is sent.
  function mentionSpans(text) {
    const spans = [];
    for (const match of String(text).matchAll(MENTION_PATTERN)) {
      const handle = match[2];
      const start = match.index + match[1].length;
      const identity = window.ChorusUI?.resolveIdentity ? window.ChorusUI.resolveIdentity(handle) : null;
      const known = Boolean(identity?.iconUrl || identity?.known);
      spans.push({
        kind: "mention",
        start,
        end: start + 1 + handle.length,
        handle,
        drawn: known && handle.toLowerCase() !== "all",
      });
    }
    return spans;
  }

  // messageReferenceSpans finds the message numbers in text that name a
  // retained channel message: "#chorus#289" anywhere, or a bare "#289" in a
  // channel message, meaning that channel's message 289. A bare number right
  // after "PR", "pull request", "issue" or "ticket" names something outside
  // Chorus and stays plain text, as does a number whose message was trimmed
  // or never existed. linkCtx.refTarget is the conversation the text belongs
  // to and linkCtx.byTarget maps each conversation to its retained entries;
  // before is the text written ahead of text in the same block, so "PR" in
  // bold still marks the number after it as outside Chorus.
  function messageReferenceSpans(text, linkCtx, before = "") {
    const byTarget = linkCtx?.byTarget;
    if (!byTarget) return [];
    const home = String(linkCtx.refTarget || "");
    const spans = [];
    for (const match of String(text).matchAll(MESSAGE_REFERENCE_PATTERN)) {
      const start = match.index + match[1].length;
      const channel = match[2] ? `#${match[2]}` : home;
      if (!channel.startsWith("#")) continue;
      if (!match[2] && OUTSIDE_REFERENCE_WORDS.test(before + text.slice(0, start))) continue;
      const seq = Number(match[3]);
      const entry = byTarget.get(channel)?.get(seq);
      if (!entry || entry.message.gone) continue;
      spans.push({ kind: "reference", start, end: start + match[0].length - match[1].length, channel, seq, entry });
    }
    return spans;
  }

  // appendInlineText appends prose to target, drawing participant mentions
  // as buttons that open the participant's details and message references
  // as buttons that bring that message into view. Without linkCtx (inside a
  // link, or text that cannot be interactive) everything stays plain text.
  function appendInlineText(target, text, linkCtx = null) {
    const before = linkCtx?.byTarget && text.includes("#") ? blockTextOf(target).slice(-40) : "";
    const spans = [...mentionSpans(text), ...messageReferenceSpans(text, linkCtx, before)]
      .sort((a, b) => a.start - b.start);
    let lastIndex = 0;
    for (const span of spans) {
      if (span.start < lastIndex) continue;
      if (span.start > lastIndex) target.append(document.createTextNode(text.slice(lastIndex, span.start)));
      const written = text.slice(span.start, span.end);
      const occurrence = linkCtx
        ? nextOccurrence(linkCtx, span.kind === "mention" ? `mention:${span.handle.toLowerCase()}` : `ref:${span.channel}#${span.seq}`)
        : 0;
      if (span.kind === "mention" && linkCtx && span.drawn) {
        target.append(mentionButton(span.handle, linkCtx, occurrence));
      } else if (span.kind === "reference") {
        target.append(messageReferenceButton(written, span, linkCtx, occurrence));
      } else {
        target.append(document.createTextNode(written));
      }
      lastIndex = span.end;
    }
    if (lastIndex < text.length) target.append(document.createTextNode(text.slice(lastIndex)));
  }

  // blockTextOf returns the text already shown in the block target belongs
  // to: target itself, or its nearest ancestor that is not inline formatting
  // (INLINE_TAGS). A message is drawn in reading order, so this is the text
  // written before whatever is appended to target next.
  function blockTextOf(target) {
    let block = target;
    while (INLINE_TAGS.has(block.tagName) && block.parentElement) block = block.parentElement;
    return block.textContent || "";
  }

  // nextOccurrence counts how many times the same participant or message
  // (key, as the focus key names it) was written earlier in this message, so
  // each copy keeps its own focus key across renders, even when one message
  // is written both as "#12" and "#ops#12".
  function nextOccurrence(linkCtx, key) {
    linkCtx.occurrences ??= new Map();
    const occurrence = linkCtx.occurrences.get(key) || 0;
    linkCtx.occurrences.set(key, occurrence + 1);
    return occurrence;
  }

  // mentionButton draws one participant mention; in message streams it visibly
  // addresses a direct message to @handle (or opens self details when @handle
  // matches the exact viewer), while in Plan and profile cards it opens
  // participant details next to it.
  function mentionButton(handle, linkCtx, occurrence) {
    const btn = element("button", "handle-mention-btn mention-token", `@${handle}`);
    btn.type = "button";
    btn.dataset.focusKey = `${linkCtx.prefix || "md"}:mention:${handle.toLowerCase()}:${occurrence}`;
    if (typeof linkCtx.onMention === "function") {
      const isSelf = Boolean(linkCtx.viewer) && handle === linkCtx.viewer;
      btn.dataset.senderHandle = handle;
      btn.setAttribute("aria-label", isSelf ? `Participant @${handle}` : `Direct message @${handle}`);
      linkCtx.bindPreview?.(handle, btn);
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        linkCtx.onMention(handle, ev.currentTarget, ev);
      });
      return btn;
    }
    btn.dataset.inspectHandle = handle;
    btn.setAttribute("aria-label", `Participant @${handle}`);
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (typeof linkCtx.onInspect === "function") {
        linkCtx.onInspect(handle, ev.currentTarget);
      } else {
        window.ChorusUI?.actions?.inspectAgent?.(handle, ev.currentTarget);
      }
    });
    return btn;
  }

  // messageReferenceButton draws a message number as written ("#289" or
  // "#chorus#289"). Its tooltip names the sender and opening words of the
  // message it points to, so a wrong match shows before it is followed, and
  // activating it opens that conversation and brings the message into view.
  function messageReferenceButton(written, span, linkCtx, occurrence) {
    const { channel, seq, entry } = span;
    const btn = element("button", "message-ref", written);
    btn.type = "button";
    btn.dataset.focusKey = `${linkCtx.prefix || "md"}:ref:${channel}:${seq}:${occurrence}`;
    const opening = stripInlineMarkdown(entry.message.text).replace(/\s+/g, " ").trim();
    btn.title = `@${entry.message.sender}: ${opening.length > 90 ? `${opening.slice(0, 89)}…` : opening}`;
    btn.setAttribute("aria-label", `${written}, message by @${entry.message.sender}`);
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      (linkCtx.actions || window.ChorusUI?.actions)?.revealMessage?.(channel, seq);
    });
    return btn;
  }

  // coordinate formats a message entry's canonical "target:seq" identifier.
  // UNDECODED_NOTE_KEY keys the line renderUndecodedNote builds in the row
  // cache. Message rows are keyed "<target>:<seq>" and a target starts with
  // "#" or "@", so this key cannot be a message's.
  const UNDECODED_NOTE_KEY = "undecoded-note";

  function coordinate(entry) { return `${entry.target}:${entry.message.seq}`; }
  // senderColorClass returns the theme-adapted color class for handle.
  function senderColorClass(handle, state, isHuman = false) {
    return window.ChorusUI?.agentColorClass ? window.ChorusUI.agentColorClass(handle, isHuman ? "human" : "") : "";
  }
  // selected reports whether entry matches state.selectedMessage.
  function selected(entry, state) {
    return state.selectedMessage?.target === entry.target && state.selectedMessage.seq === entry.message.seq;
  }
  // age formats elapsed time since milliseconds as compact s/m/h/d units, the
  // same units agents are shown.
  function age(milliseconds) {
    const seconds = Math.max(0, Math.floor((Date.now() - milliseconds) / 1000));
    if (seconds < 60) return `${seconds}s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
    return seconds < 86400 ? `${Math.floor(seconds / 3600)}h` : `${Math.floor(seconds / 86400)}d`;
  }
  // departureSummary words a departure line (a message with gone set) after the
  // member's handle: that it left the channel, or that its registration ran out
  // and how long ago Chorus last heard from it.
  function departureSummary(entry) {
    if (entry.message.gone === "left") return `left ${entry.target}`;
    return goneSummary(entry.message);
  }
  // goneSummary words how a member stopped being present and how long ago
  // Chorus last heard from it: "expired · last seen 8h ago". It takes a
  // departed member of the view or a departure line; both carry gone and
  // last_seen_unix.
  function goneSummary(member) {
    return `${member.gone} · last seen ${age(member.last_seen_unix * 1000)} ago`;
  }
  // wakeProblemSummary tells the viewer why a registered agent might need
  // a prompt when a message arrives.
  function wakeProblemSummary(agent) {
    if (agent.wake_problem === "signalled_not_reading") return "notified, messages unread";
    if (agent.wake_problem === "no_wake_route") return "no Chorus watch running";
    return "";
  }

  // unreadMentionsSummary words the messages addressed to a member that it
  // has not read: "1 unread mention · 14m ago" or "3 unread mentions · oldest
  // 2h ago". The brief form, for the one line a roster row has, keeps the
  // count and the age of the oldest: "3 unread mentions · 2h". The summary is
  // empty when the member has read everything addressed to it.
  function unreadMentionsSummary(member, brief = false) {
    const count = member.unread_mentions || 0;
    if (count === 0) return "";
    const noun = count === 1 ? "unread mention" : "unread mentions";
    const oldest = age(member.oldest_unread_mention_ms);
    if (brief) return `${count} ${noun} · ${oldest}`;
    return count === 1 ? `1 ${noun} · ${oldest} ago` : `${count} ${noun} · oldest ${oldest} ago`;
  }
  // svgIcon delegates SVG icon creation to ChorusUI when present.
  function svgIcon(name, className = "icon") {
    return window.ChorusUI?.svgIcon ? window.ChorusUI.svgIcon(name, className) : document.createElement("span");
  }
  // iconButton builds an accessible icon-only button with focus restoration key.
  function iconButton(iconName, label, key, action, extraClass = "") {
    const button = element("button", `icon-btn ${extraClass}`.trim(), svgIcon(iconName));
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.dataset.focusKey = key;
    button.addEventListener("click", action);
    return button;
  }
  // actionButton builds a labeled stream action button with focus restoration key.
  function actionButton(label, key, action) {
    const button = element("button", "stream-action", ...(Array.isArray(label) ? label : [label]));
    button.type = "button";
    button.dataset.focusKey = key;
    button.addEventListener("click", action);
    return button;
  }

  // markArrivals lets rows, the rows of new messages in order, rise into
  // place as they are put on the page. Rows of one batch follow each other a
  // beat apart, up to ARRIVAL_STAGGER_LIMIT rows, so a burst settles quickly.
  function markArrivals(rows) {
    rows.forEach((row, index) => {
      row.style?.setProperty?.("--arrival-index", String(Math.min(index, ARRIVAL_STAGGER_LIMIT)));
      row.classList.add("is-arriving");
      settleClass(row, "is-arriving", ARRIVAL_SETTLE_MS + ARRIVAL_STAGGER_LIMIT * ARRIVAL_STAGGER_MS);
    });
  }

  // settleArrival shows a row at rest at once. A row still waiting for its
  // turn to rise is transparent, and putting it back on the page would
  // replay its rise from the start.
  function settleArrival(row) {
    row.classList.remove("is-arriving");
    row.style?.removeProperty?.("--arrival-index");
  }

  // settleClass removes className from node when its animation ends, or after
  // ms when no animation runs (reduced motion, or a node taken out of the
  // page first), so a cached node put back later does not replay it.
  function settleClass(node, className, ms) {
    const settle = () => {
      node.classList.remove(className);
      node.removeEventListener?.("animationend", settle);
    };
    node.addEventListener?.("animationend", settle, { once: true });
    setTimeout(settle, ms);
  }

  // element builds a DOM element with className and text/Node children.
  function element(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    for (const child of children) node.append(typeof child === "string" ? document.createTextNode(child) : child);
    return node;
  }
  // empty builds a centered empty-state message block.
  function empty(title, description) {
    return element("div", "empty-state", element("h2", "", title), element("p", "", description));
  }
  // replaceKeepingFocus swaps root's children while preserving focus by data-focus-key.
  function replaceKeepingFocus(root, nodes) {
    const active = document.activeElement;
    const focusKey = root && root.contains(active) ? active.dataset.focusKey : null;
    root.replaceChildren(...nodes);
    if (focusKey) [...root.querySelectorAll("[data-focus-key]")]
      .find((node) => node.dataset.focusKey === focusKey)?.focus({ preventScroll: true });
  }
})();

// Render Chorus conversations, the channel Plan split pane, participant cards,
// and XSS-safe CommonMark/GFM Markdown from the controller's live snapshot.
(() => {
  "use strict";

  // ChorusStream exports stream, Plan pane, participant card, and Markdown
  // rendering entrypoints used by app.js and unit tests.
  window.ChorusStream = Object.freeze({
    render,
    syncPlanToggle,
    syncMapToggle,
    syncAgentPopover,
    inspectAgent,
    closeAgentDrawer,
    unreadMentionsSummary,
    goneSummary,
    renderMessageText,
    formattedPreview,
    cleanPinHeadline,
    captureScrollSnapshot,
    restoreScrollSnapshot,
    syncPlanResizer,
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

  // Threshold above which a single message clamps behind "Show full message"
  // so multi-thousand-character logs never bury surrounding discussion.
  const LONG_MESSAGE_LINES = 28;
  const LONG_MESSAGE_CHARS = 2200;

  // Track user-expanded long messages across live poll refreshes.
  const expandedLongMessages = new Set();

  // Resizable Channel Plan split-pane bounds and localStorage key.
  const PLAN_MIN_WIDTH_PX = 352;
  const PLAN_SPLIT_FLOOR_PX = 302;
  const PLAN_STAGE_FLOOR_PX = 440;
  const PLAN_STEP_PX = 24;
  const PLAN_LARGE_STEP_PX = 64;
  const PLAN_WIDTH_STORAGE_KEY = "chorus_plan_width";

  // planShells caches the persistent { resizer, surface, closeToken, clearAfterClose, cancelDrag, pinSig, actions }
  // wrapper per #plan-pane node so live ETag polls never recreate the drag separator mid-gesture
  // and repeated Plan toggles reuse the rendered spec DOM without re-parsing Markdown.
  const planShells = new WeakMap();

  // streamRowCaches memoizes rendered <article class="message-row"> nodes per
  // stream container so live ETag polls and read_seq heartbeats only lex newly
  // added or modified messages.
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
    shell = { resizer, surface, closeToken: 0, clearAfterClose: false, cancelDrag, pinSig: "", actions: null };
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

  // render updates the single-row stage header, compact SVG discussion map,
  // side-by-side Plan split pane, participant popover, and flat message stream.
  function render(els, state, actions) {
    if (!state.view) {
      if (els.discussionMapEl) {
        const curMap = mapResizeState.get(els.discussionMapEl);
        curMap?.cancelDrag();
        els.discussionMapEl.removeAttribute("data-closing");
        els.discussionMapEl.hidden = true;
        els.discussionMapEl.inert = false;
        els.discussionMapEl.classList.remove("is-scrollable", "has-earlier", "has-later");
        els.discussionMapEl.replaceChildren();
        if (curMap) {
          curMap.closeToken += 1;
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
        if (els.titleEl) els.titleEl.textContent = "Chorus";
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
      if (els.titleEl) els.titleEl.textContent = state.activeSwarm || "Chorus";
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

    const allEntries = retainedMessages(state.view);
    const me = personHandle(state);
    const attention = window.ChorusUI?.computeAttention
      ? window.ChorusUI.computeAttention(state.view, me)
      : computeFallbackAttention(state.view, me);
    const unansweredKeys = attention.unansweredKeys || new Set();

    renderStageHeader(els, state);
    renderPlanPane(els.planPaneEl, state, actions);
    renderDiscussionMap(els.discussionMapEl, state, actions, unansweredKeys, {
      revealSelection: Boolean(els.revealSelection),
      repinMapRight: Boolean(els.repinMapRight),
    });

    const targetEntries = entriesInTarget(state, allEntries);
    const visible = targetEntries.filter((entry) => matches(entry, state));

    const byTarget = new Map();
    for (const entry of allEntries) {
      if (!byTarget.has(entry.target)) byTarget.set(entry.target, new Map());
      byTarget.get(entry.target).set(entry.message.seq, entry);
    }

    const scrollEl = els.scrollEl || els.streamEl;
    const prevTargetSig = els.streamEl?.dataset.targetSig || "";
    const nextTargetSig = `${state.activeSwarm}:${targetKey(state.selectedTarget)}`;
    const switchedTarget = prevTargetSig !== nextTargetSig;
    const snapshot = els.scrollSnapshot || captureScrollSnapshot(els.streamEl, scrollEl);

    renderStreamMessages(els.streamEl, visible, targetEntries, state, actions, {
      byTarget,
      me,
      unansweredKeys,
    });
    if (els.streamEl) els.streamEl.dataset.targetSig = nextTargetSig;

    if (els.revealSelection && state.selectedMessage) {
      revealSelectedMessage(els.streamEl, state);
    } else {
      restoreScrollSnapshot(
        els.streamEl,
        scrollEl,
        snapshot,
        switchedTarget || Boolean(els.forceBottom),
        !switchedTarget && Boolean(els.smoothBottom)
      );
    }

    renderInspectedAgent(els.detailsEl, state, actions, allEntries);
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
    const label = state.planOpen ? "Hide plan" : "View plan";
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
        els.discussionMapEl.removeAttribute("data-closing");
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
      const me = personHandle(state);
      const attention = window.ChorusUI?.computeAttention
        ? window.ChorusUI.computeAttention(state.view, me)
        : computeFallbackAttention(state.view, me);
      unansweredKeys = attention.unansweredKeys || new Set();
    }
    renderDiscussionMap(els.discussionMapEl, state, actions, unansweredKeys || new Set());
    syncAgentPopover(els.detailsEl);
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

  // computeFallbackAttention mirrors ChorusUI.computeAttention when stream.js
  // runs standalone inside unit-test harnesses.
  function computeFallbackAttention(view, me) {
    const unansweredKeys = new Set();
    if (!me || !view) return { unansweredKeys };
    const isMine = (m) => m.sender.toLowerCase() === me.toLowerCase();
    const asks = (target, text) => {
      if (String(target || "").startsWith("@")) return true;
      const prose = String(text || "")
        .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, " ")
        .replace(/`[^`\n]+`/g, " ");
      return prose.includes("?") || /\b(?:needs?\s+(?:your\s+)?(?:decision|input|approval|sign-?off|review)|blocking\s+on|blocked\s+on|please\s+(?:confirm|approve|choose|decide|advise|let\s+(?:me|us)\s+know)|waiting\s+(?:on|for)\s+@)/i.test(prose);
    };

    for (const ch of view.channels || []) {
      let lastMineSeq = 0;
      const ownSeqs = new Set();
      for (const m of ch.messages || []) {
        if (isMine(m)) {
          lastMineSeq = Math.max(lastMineSeq, m.seq);
          ownSeqs.add(m.seq);
        }
      }
      for (const m of ch.messages || []) {
        // A departure line (m.gone) is addressed to nobody.
        if (isMine(m) || m.gone || (ch.pin && ch.pin.seq === m.seq)) continue;
        const mentionsMe = window.ChorusUI?.mentionsHandle
          ? window.ChorusUI.mentionsHandle(m, me)
          : [...String(m.text || "").matchAll(/(^|[^A-Za-z0-9_-])@([A-Za-z0-9][A-Za-z0-9_-]{0,31})(?![A-Za-z0-9_-])/g)]
            .some((match) => match[2].toLowerCase() === me.toLowerCase());
        if ((ownSeqs.has(m.reply_to) || ALL_MENTION.test(m.text) || mentionsMe)
          && m.seq > lastMineSeq && asks(ch.name, m.text)) {
          unansweredKeys.add(`${ch.name}:${m.seq}`);
        }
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
        const repliedAt = lastMineDMByPeer.get(m.sender.toLowerCase()) || 0;
        if (m.sent_at_ms > repliedAt) unansweredKeys.add(`@${ib.recipient}:${m.seq}`);
      }
    }
    return { unansweredKeys };
  }

  // entriesInTarget filters retained entries to the selected channel or DM pair.
  function entriesInTarget(state, entries) {
    const target = state.selectedTarget;
    if (!target) return entries;
    if (target.kind === "workspace") return [];
    if (target.kind === "channel") {
      return entries.filter((entry) => entry.target === target.name);
    }
    if (target.kind === "dm") {
      return entries.filter((entry) => {
        if (!entry.target.startsWith("@")) return false;
        const recipient = entry.target.slice(1);
        const [a, b] = entry.message.sender <= recipient
          ? [entry.message.sender, recipient]
          : [recipient, entry.message.sender];
        return `${a}↔${b}` === target.pairKey;
      });
    }
    return entries;
  }

  // matches evaluates the active search query against entry.
  function matches(entry, state) {
    if (!state.searchQuery) return true;
    if (window.ChorusUI?.matchesSearch) {
      return window.ChorusUI.matchesSearch(entry.target, entry.message, state.searchQuery);
    }
    return `${entry.target} @${entry.message.sender} #${entry.message.seq} ${entry.message.text}`
      .toLowerCase()
      .includes(String(state.searchQuery).toLowerCase());
  }

  // renderStageHeader updates the single conversation header row, folding the
  // channel's goal headline into #active-subtitle when pinned.
  function renderStageHeader(els, state) {
    const target = state.selectedTarget;
    const channels = state.view.channels || [];
    let title = state.activeSwarm || "Chorus";
    let subtitle = "";
    let activeChannel = null;

    if (target?.kind === "channel") {
      title = target.name;
      activeChannel = channels.find((c) => c.name === target.name) || null;
      if (activeChannel?.pin) {
        subtitle = cleanPinHeadline(activeChannel.pin.text);
      } else {
        subtitle = activeChannel?.topic || "";
      }
    } else if (target?.kind === "dm") {
      title = `@${target.a} ↔ @${target.b}`;
      const meLower = personHandle(state).toLowerCase();
      if (target.a.toLowerCase() !== meLower && target.b.toLowerCase() !== meLower) {
        subtitle = "Agent-to-agent direct messages";
      } else {
        const peerHandle = target.a.toLowerCase() === meLower ? target.b : target.a;
        const peer = (state.view.agents || []).find((a) => a.handle === peerHandle);
        subtitle = peer?.role || peer?.model || "Direct messages";
      }
    } else {
      const meLower = personHandle(state).toLowerCase();
      const liveAgents = (state.view.agents || []).filter(
        (a) => a.model !== "human" && a.handle.toLowerCase() !== meLower
      );
      subtitle = liveAgents.length > 0 ? "Ready to start" : "New workspace";
    }

    if (els.titleEl) els.titleEl.textContent = title;
    if (els.subtitleEl) {
      els.subtitleEl.textContent = subtitle;
      els.subtitleEl.classList.toggle("is-plan-summary", Boolean(activeChannel?.pin));
      els.subtitleEl.title = activeChannel?.pin
        ? `${subtitle} — ${state.planOpen ? "Hide plan" : "View plan"}`
        : subtitle;
      els.subtitleEl.hidden = !subtitle;
    }

    if (els.mapToggleBtn) {
      const hasMap = Boolean(activeChannel && (activeChannel.messages || []).length >= 2);
      els.mapToggleBtn.hidden = !hasMap;
      if (hasMap) {
        const expanded = !state.mapCollapsed;
        els.mapToggleBtn.setAttribute("aria-expanded", String(expanded));
        els.mapToggleBtn.classList.toggle("is-collapsed", !expanded);
        els.mapToggleBtn.title = expanded ? "Hide activity timeline" : "Show activity timeline";
      }
    }

    if (els.planToggleBtn) {
      if (activeChannel?.pin) {
        els.planToggleBtn.hidden = false;
        const open = Boolean(state.planOpen);
        els.planToggleBtn.setAttribute("aria-expanded", String(open));
        els.planToggleBtn.classList.toggle("active", open);
        els.planToggleBtn.textContent = "Plan";
      } else {
        els.planToggleBtn.hidden = true;
      }
    }
  }

  // MIN_MAP_TURN_STEP_PX is the minimum horizontal distance between adjacent
  // message dots in #discussion-map so every r="12.5" (25x25px) hit target stays
  // distinct and horizontally scrollable across hundreds of turns.
  const MIN_MAP_TURN_STEP_PX = 28;

  // calendarDayKey formats a millisecond timestamp into a local YYYY-M-D bucket.
  function calendarDayKey(milliseconds) {
    const d = new Date(Number(milliseconds) || 0);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  }

  // shortDateClock formats a millisecond timestamp with local month, day, and HH:MM.
  function shortDateClock(milliseconds) {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(Number(milliseconds) || 0);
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
  function selectTimelineTicks(msgs, xOf, svgWidth, overflows = false) {
    if (msgs.length === 0) return [];
    const firstDay = calendarDayKey(msgs[0].sent_at_ms);
    const lastDay = calendarDayKey(msgs.at(-1).sent_at_ms);
    const multiDay = firstDay !== lastDay;
    const minGapPx = multiDay ? 148 : 112;

    const firstLabel = multiDay ? shortDateClock(msgs[0].sent_at_ms) : clock(msgs[0].sent_at_ms);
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
    if (msgs.length === 1) return ticks;

    const endIdx = msgs.length - 1;
    const endCx = xOf(endIdx);
    const endDay = calendarDayKey(msgs[endIdx].sent_at_ms);

    for (let idx = 1; idx < endIdx; idx++) {
      const cx = xOf(idx);
      const prev = ticks.at(-1);
      if (cx - prev.cx < minGapPx) continue;
      const dKey = calendarDayKey(msgs[idx].sent_at_ms);
      const baseLabel = (multiDay && dKey !== prev.day)
        ? shortDateClock(msgs[idx].sent_at_ms)
        : clock(msgs[idx].sent_at_ms);
      const sameMinute = baseLabel === prev.baseLabel || baseLabel === prev.label;
      if (sameMinute && (!overflows || cx - prev.cx < 260)) continue;
      const candLabel = sameMinute ? `#${msgs[idx].seq} · ${baseLabel}` : baseLabel;
      const candBounds = estimateTickBounds(cx, candLabel, "middle", svgWidth);
      if (candBounds.left < prev.right + 20) continue;

      const tentativeEndBase = (multiDay && endDay !== dKey)
        ? shortDateClock(msgs[endIdx].sent_at_ms)
        : clock(msgs[endIdx].sent_at_ms);
      const tentativeEndLabel = tentativeEndBase === baseLabel
        ? `#${msgs[endIdx].seq} · ${tentativeEndBase}`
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
      ? shortDateClock(msgs[endIdx].sent_at_ms)
      : clock(msgs[endIdx].sent_at_ms);
    const endLabel = (endBase === prev.baseLabel || endBase === prev.label)
      ? `#${msgs[endIdx].seq} · ${endBase}`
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
      if (event.target === scroller
        && event.clientY >= scroller.getBoundingClientRect().top + scroller.clientHeight) return;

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

  // renderDiscussionMap plots the channel's retained messages and shows rows
  // for the senders whose dots are within the scroll window. The plot and
  // timestamps retain their horizontal positions as visible rows change.
  function renderDiscussionMap(mapEl, state, actions, unansweredKeys, opts = {}) {
    if (!mapEl) return;
    const channel = state.selectedTarget?.kind === "channel"
      ? (state.view?.channels || []).find((c) => c.name === state.selectedTarget.name)
      : null;
    // A departure line (message.gone) is Chorus reporting that a member is
    // gone, not a turn in the discussion, so it gets no dot, lane or arc.
    const msgs = channel ? (channel.messages || []).filter((m) => !m.gone) : [];
    const existing = mapResizeState.get(mapEl);
    if (!channel || msgs.length < 2) {
      if (existing) {
        existing.cancelDrag();
        existing.closeToken += 1;
        existing.lastMapSig = "";
        existing.lastRenderSig = "";
        existing.syncWindow = null;
      }
      mapEl.removeAttribute("data-closing");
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
      const railEl = element("div", "map-rail");
      const scrollerEl = element("div", "map-scroller scroller");
      frameEl.append(railEl, element("div", "map-viewport", scrollerEl));
      obsEntry = {
        state,
        actions,
        unansweredKeys,
        frameEl,
        railEl,
        scrollerEl,
        syncWindow: null,
        lastWidth: 0,
        rafId: 0,
        waitingPlanAnim: false,
        closeToken: 0,
        wasCollapsed: false,
        savedScrollLeft: 0,
        pinnedRight: true,
        rovingSeq: 0,
        lastMapSig: "",
        lastRenderSig: "",
        lastTailSeq: 0,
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
        if (scrollerEl.contains(ev.target) && ev.deltaX) {
          if (ev.deltaX < 0) cancelSmoothMapScroll(obsEntry);
          return;
        }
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
          const w = Math.round(mapEl.clientWidth || 0);
          if (w > 0 && w !== cur.lastWidth) {
            renderDiscussionMap(mapEl, cur.state, cur.actions, cur.unansweredKeys);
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
        const ro = new ResizeObserver(() => {
          const cur = mapResizeState.get(mapEl);
          if (!cur || mapEl.hidden || cur.state?.mapCollapsed || cur.rafId) return;
          const planPane = document.getElementById("plan-pane");
          const planAnims = (planPane && !planPane.classList.contains("is-resizing") && planPane.getAnimations?.({ subtree: true })) || [];
          const planAnimating = Boolean(
            planPane
            && !planPane.classList.contains("is-resizing")
            && (planPane.getAttribute("data-closing") !== null || planAnims.length > 0)
          );
          if (planAnimating) {
            if (cur.waitingPlanAnim) return;
            cur.waitingPlanAnim = true;
            let timer = 0;
            void Promise.race([
              Promise.allSettled(planAnims.map((a) => a.finished)),
              new Promise((resolve) => {
                timer = setTimeout(resolve, 200);
              }),
            ]).finally(() => {
              if (timer) clearTimeout(timer);
              cur.waitingPlanAnim = false;
              flushMeasuredResize();
            });
            return;
          }
          cur.rafId = schedule(() => {
            cur.rafId = 0;
            flushMeasuredResize();
          });
        });
        ro.observe(mapEl);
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
        obsEntry.wasCollapsed = true;
      }
      mapEl.inert = true;
      if (mapEl.hidden || mapEl.getAttribute("data-closing") !== null) {
        return;
      }
      mapEl.setAttribute("data-closing", "");
      const animations = typeof mapEl.getAnimations === "function" ? mapEl.getAnimations({ subtree: true }) : [];
      if (animations.length === 0) {
        mapEl.removeAttribute("data-closing");
        mapEl.hidden = true;
        return;
      }
      const token = ++obsEntry.closeToken;
      let fallbackTimer = 0;
      void Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((resolve) => {
          fallbackTimer = setTimeout(resolve, 260);
        }),
      ]).finally(() => {
        if (fallbackTimer) clearTimeout(fallbackTimer);
      }).then(() => {
        if (obsEntry.closeToken === token && mapEl.getAttribute("data-closing") !== null) {
          mapEl.removeAttribute("data-closing");
          mapEl.hidden = true;
        }
      });
      return;
    }

    const restoredFromCollapse = obsEntry.wasCollapsed;
    obsEntry.wasCollapsed = false;
    obsEntry.closeToken += 1;
    mapEl.removeAttribute("data-closing");
    mapEl.hidden = false;
    mapEl.inert = false;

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

    for (const m of msgs) {
      if (isFromHumanMessage(m)) ensureLane(m.sender, true, m.model);
    }
    for (const m of msgs) {
      ensureLane(m.sender, isFromHumanMessage(m), m.model);
    }
    const lanes = [...laneMap.values()];

    if (obsEntry.frameEl.parentElement !== mapEl) {
      mapEl.replaceChildren(obsEntry.frameEl);
    }

    const measuredW = Math.round(mapEl.clientWidth || 0);
    const width = Math.max(300, measuredW || ((window.innerWidth || 1280) - 248));
    obsEntry.lastWidth = measuredW || width;
    const compact = width < 520;
    const padX = compact ? 10 : 20;
    const labelW = compact ? 96 : 132;
    // Compute availPlotW deterministically from mapEl width minus .map-frame's
    // 2px inline border and .map-rail's fixed SVG width + 1px inline-end border
    // so initial pre-mount renders never overestimate .map-scroller width.
    const availPlotW = Math.max(160, width - labelW - 3);
    const innerPadX = 18;
    const naturalSpan = Math.max(60, availPlotW - innerPadX * 2);
    const neededSpan = msgs.length > 1 ? (msgs.length - 1) * MIN_MAP_TURN_STEP_PX : 0;
    const plotSpan = Math.max(naturalSpan, neededSpan);
    const svgWidth = plotSpan + innerPadX * 2;
    const overflows = svgWidth > availPlotW + 1;

    const turnStep = plotSpan / (msgs.length - 1);
    const xOf = (idx) => innerPadX + idx * turnStep;

    const idxBySeq = new Map();
    msgs.forEach((m, idx) => idxBySeq.set(m.seq, idx));

    const nextMapSig = `${state.activeSwarm}:${channel.name}`;
    const switchedMap = obsEntry.lastMapSig !== nextMapSig;
    if (switchedMap) {
      obsEntry.cancelDrag();
      obsEntry.rovingSeq = 0;
    }

    let activeDotIdx = msgs.length - 1;
    if (state.selectedMessage?.target === channel.name && idxBySeq.has(state.selectedMessage.seq)) {
      activeDotIdx = idxBySeq.get(state.selectedMessage.seq);
      obsEntry.rovingSeq = state.selectedMessage.seq;
    } else if (obsEntry.rovingSeq && idxBySeq.has(obsEntry.rovingSeq)) {
      activeDotIdx = idxBySeq.get(obsEntry.rovingSeq);
    }

    const selectedSeq = state.selectedMessage?.target === channel.name ? state.selectedMessage.seq : 0;
    const lanesSig = lanes.map((l) => {
      const id = window.ChorusUI?.resolveIdentity?.(l.handle, l.model, l.isHuman);
      return `${l.handle}:${l.isHuman ? 1 : 0}:${id?.provider || ""}:${id?.iconUrl || ""}`;
    }).join(",");
    const msgsSig = msgs.map((m) =>
      `${m.seq}:${m.sender}:${m.reply_to || 0}:${m.sent_at_ms}:${unansweredKeys.has(`${channel.name}:${m.seq}`) ? 1 : 0}:${(m.text || "").length}`
    ).join(";");
    const nextRenderSig = [
      nextMapSig,
      svgWidth,
      compact ? 1 : 0,
      overflows ? 1 : 0,
      channel.pin?.seq || 0,
      channel.pin?.text || "",
      state.searchQuery || "",
      selectedSeq,
      lanesSig,
      msgsSig,
    ].join("\u0001");

    if (obsEntry.lastRenderSig !== nextRenderSig || (obsEntry.scrollerEl.children?.length || 0) === 0) {
      const laneH = compact ? 25 : 26;
      const padTop = 8;
      const timelineH = 20;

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

      const plotSvg = svgNode("svg", {
        class: "map-svg",
        width: String(svgWidth),
      });
      const lines = svgNode("g");
      const arcs = svgNode("g");
      const turns = svgNode("g");
      const axis = svgNode("g");
      plotSvg.append(lines, arcs, turns, axis);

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
          "aria-label": `Participant @${lane.handle}`,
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
        labelText.textContent = `@${lane.handle}`;
        actorG.appendChild(labelText);

        const onInspect = (ev) => {
          ev.stopPropagation();
          obsEntry.actions?.inspectAgent?.(lane.handle, actorG);
        };
        actorG.addEventListener("click", onInspect);
        actorG.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            onInspect(ev);
          }
        });
        rows.set(lane.handle, { line, actor: actorG });
        railActors.appendChild(actorG);
        lines.appendChild(line);
      }

      // Smooth S-curves connecting each reply (or direct @mention handoff) to its parent turn.
      const replyPaths = [];
      msgs.forEach((m, idx) => {
        let parentIdx = m.reply_to ? idxBySeq.get(m.reply_to) : undefined;
        if (parentIdx === undefined && idx > 0 && !(channel.pin && channel.pin.seq === m.seq)) {
          const prev = msgs[idx - 1];
          if (prev.sender !== m.sender && window.ChorusUI?.mentionsHandle?.(prev, m.sender)) {
            parentIdx = idx - 1;
          }
        }
        if (parentIdx === undefined || parentIdx === idx) return;
        const parent = msgs[parentIdx];
        const xa = xOf(parentIdx);
        const xb = xOf(idx);
        const dimmed = Boolean(state.searchQuery)
          && (!matches({ target: channel.name, message: parent }, state)
            || !matches({ target: channel.name, message: m }, state));
        const path = svgNode("path", {
          class: `map-arc${dimmed ? " is-dim" : ""}`,
          stroke: mapColorVar(m.sender, isFromHumanMessage(m)),
        });
        replyPaths.push({ path, from: parent.sender, to: m.sender, xa, xb });
        arcs.appendChild(path);
      });

      // Message dots (roving tabindex keeps the map a single Tab stop while
      // Left/Right/Home/End move across hundreds of turns; Enter/click reveals).
      const dotEls = [];
      let rovingIdx = activeDotIdx;
      msgs.forEach((m, idx) => {
        const cx = xOf(idx);
        const coord = `${channel.name}:${m.seq}`;
        const isSel = state.selectedMessage?.target === channel.name && state.selectedMessage.seq === m.seq;
        const isPendingQ = unansweredKeys.has(coord);
        const isPin = channel.pin?.seq === m.seq;
        const dimmed = Boolean(state.searchQuery) && !matches({ target: channel.name, message: m }, state);
        const color = mapColorVar(m.sender, isFromHumanMessage(m));

        const dot = svgNode("g", {
          class: `map-dot${dimmed ? " is-dim" : ""}`,
          role: "button",
          tabindex: idx === activeDotIdx ? "0" : "-1",
          "aria-label": `#${m.seq} @${m.sender} (${clock(m.sent_at_ms)}): ${stripInlineMarkdown(m.text).slice(0, 80)}`,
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
        tooltip.textContent = isPin
          ? `#${m.seq} · Pinned plan by @${m.sender} (${clock(m.sent_at_ms)}) — ${cleanPinHeadline(m.text)}`
          : `#${m.seq} · @${m.sender} (${clock(m.sent_at_ms)}) — ${stripInlineMarkdown(m.text).slice(0, 120)}`;
        dot.appendChild(tooltip);

        const activate = (ev) => {
          ev.stopPropagation();
          obsEntry.rovingSeq = m.seq;
          if (isPin) {
            obsEntry.actions?.togglePlan?.(true, { viaKeyboard: ev?.type === "keydown" || ev?.detail === 0 });
          } else {
            obsEntry.actions?.revealMessage?.(channel.name, m.seq);
          }
        };
        dot.addEventListener("click", activate);
        dot.addEventListener("keydown", (ev) => {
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
            else if (ev.key === "ArrowRight") nextIdx = Math.min(msgs.length - 1, idx + 1);
            else if (ev.key === "Home") nextIdx = 0;
            else if (ev.key === "End") nextIdx = msgs.length - 1;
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
          }
        });
        dotEls.push(dot);
        turns.appendChild(dot);
      });

      // Bottom timeline axis with non-overlapping local timestamps.
      axis.appendChild(svgNode("line", {
        class: "map-time-axis",
        x1: String(innerPadX),
        x2: String(svgWidth - innerPadX),
      }));
      const ticks = selectTimelineTicks(msgs, xOf, svgWidth, overflows);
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

      function setRovingDot(idx) {
        if (idx === rovingIdx) return;
        dotEls[rovingIdx].setAttribute("tabindex", "-1");
        dotEls[idx].setAttribute("tabindex", "0");
        obsEntry.rovingSeq = msgs[idx].seq;
        rovingIdx = idx;
      }

      let windowFirst = -1;
      let windowLast = -1;
      let rowSignature = "";
      let yByHandle = new Map();
      obsEntry.syncWindow = () => {
        const scroller = obsEntry.scrollerEl;
        const visibleWidth = scroller.clientWidth || Number(scroller.dataset.plotWidth);
        const left = scroller.scrollLeft;
        const first = Math.max(0, Math.ceil((left - innerPadX) / turnStep));
        const last = Math.min(msgs.length - 1, Math.floor((left + visibleWidth - innerPadX) / turnStep));
        const maxLeft = mapScrollLimit(scroller);
        mapEl.classList.toggle("has-earlier", left > 1);
        mapEl.classList.toggle("has-later", left < maxLeft - 1);
        if (first === windowFirst && last === windowLast) return;
        const focused = document.activeElement;
        const details = document.getElementById("agent-details");
        const focusedInDetails = details?.contains(focused);
        const lastRendered = windowLast < 0 ? msgs.length - 1 : windowLast;
        for (let idx = Math.max(0, windowFirst); idx <= lastRendered; idx++) {
          if (idx < first || idx > last) dotEls[idx].setAttribute("hidden", "");
        }
        windowFirst = first;
        windowLast = last;

        if (rovingIdx < first || rovingIdx > last) {
          setRovingDot(Math.max(first, Math.min(last, rovingIdx)));
        }
        const senders = new Set();
        for (let idx = first; idx <= last; idx++) senders.add(msgs[idx].sender);
        const visibleLanes = lanes.filter((lane) => senders.has(lane.handle));
        const nextRows = visibleLanes.map((lane) => lane.handle).join(",");
        if (nextRows !== rowSignature) {
          rowSignature = nextRows;
          yByHandle = new Map(visibleLanes.map((lane, idx) =>
            [lane.handle, padTop + (idx + 0.5) * laneH]));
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
          for (const { path, from, to, xa, xb } of replyPaths) {
            const ya = yByHandle.get(from);
            const yb = yByHandle.get(to);
            if (ya === undefined || yb === undefined) {
              path.setAttribute("hidden", "");
              continue;
            }
            path.removeAttribute("hidden");
            const mid = (xa + xb) / 2;
            const controls = ya === yb ? `${xa} ${ya - 10} ${xb} ${yb - 10}` : `${mid} ${ya} ${mid} ${yb}`;
            path.setAttribute("d", `M${xa} ${ya} C${controls} ${xb} ${yb}`);
          }
          const lanesBottom = padTop + visibleLanes.length * laneH;
          const height = lanesBottom + timelineH;
          axis.setAttribute("transform", `translate(0 ${lanesBottom + 2})`);
          clipRect.setAttribute("height", String(height));
          for (const [svg, width] of [[railSvg, labelW], [plotSvg, svgWidth]]) {
            svg.setAttribute("height", String(height));
            svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
          }
          if (details?.dataset.returnFocusKey?.startsWith("map-lane:")) {
            syncAgentPopover(details);
          }
        }
        for (let idx = first; idx <= last; idx++) {
          const dot = dotEls[idx];
          dot.removeAttribute("hidden");
          dot.setAttribute("transform", `translate(0 ${yByHandle.get(msgs[idx].sender)})`);
        }
        if ((focused?.getAttribute("hidden") === "" && (railSvg.contains(focused) || scroller.contains(focused)))
          || (focusedInDetails && details.hidden)) {
          dotEls[rovingIdx].focus?.({ preventScroll: true });
        }
      };
      replaceKeepingFocus(obsEntry.railEl, [railSvg]);
      replaceKeepingFocus(obsEntry.scrollerEl, [plotSvg]);
      obsEntry.lastRenderSig = nextRenderSig;
    }

    obsEntry.scrollerEl.dataset.svgWidth = String(svgWidth);
    obsEntry.scrollerEl.dataset.plotWidth = String(availPlotW);
    mapEl.classList.toggle("is-scrollable", overflows);

    const nextTailSeq = msgs.at(-1)?.seq || 0;
    const tailAdvanced = !switchedMap && obsEntry.lastTailSeq > 0 && nextTailSeq > obsEntry.lastTailSeq;
    obsEntry.lastMapSig = nextMapSig;
    obsEntry.lastTailSeq = nextTailSeq;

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
    if (opts.revealSelection && state.selectedMessage?.target === channel.name) {
      const selIdx = idxBySeq.get(state.selectedMessage.seq);
      if (selIdx !== undefined) {
        const cx = xOf(selIdx);
        const curLeft = obsEntry.scrollerEl.scrollLeft || 0;
        if (cx < curLeft + 24 || cx > curLeft + availPlotW - 24) {
          const desiredLeft = Math.max(0, Math.min(maxLeft, cx - availPlotW / 2));
          obsEntry.pinnedRight = maxLeft - desiredLeft <= 24;
          scrollMapHorizontally(obsEntry, desiredLeft);
          return;
        }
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
    const channel = state.selectedTarget?.kind === "channel"
      ? (state.view?.channels || []).find((c) => c.name === state.selectedTarget.name) || null
      : null;

    if (!state.planOpen || !channel?.pin) {
      shell.cancelDrag();
      shell.clearAfterClose = !channel?.pin;
      root.inert = true;
      const clearUnpinnedSurface = () => {
        if (shell.clearAfterClose) {
          shell.surface.replaceChildren();
          shell.pinSig = "";
          shell.viewRef = null;
          shell.pinKey = "";
          shell.pinSeq = 0;
          shell.pinText = "";
          delete root.dataset.pinKey;
          delete root.dataset.pinSeq;
          shell.clearAfterClose = false;
        }
      };
      if (root.hidden) {
        clearUnpinnedSurface();
        return;
      }
      if (root.getAttribute("data-closing") !== null) {
        return;
      }
      root.setAttribute("data-closing", "");
      const animations = typeof root.getAnimations === "function" ? root.getAnimations({ subtree: true }) : [];
      if (animations.length === 0) {
        root.removeAttribute("data-closing");
        root.hidden = true;
        clearUnpinnedSurface();
        return;
      }
      const token = ++shell.closeToken;
      let fallbackTimer = 0;
      void Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((resolve) => {
          fallbackTimer = setTimeout(resolve, 280);
        }),
      ]).finally(() => {
        if (fallbackTimer) clearTimeout(fallbackTimer);
      }).then(() => {
        if (shell.closeToken === token && root.getAttribute("data-closing") !== null) {
          root.removeAttribute("data-closing");
          root.hidden = true;
          clearUnpinnedSurface();
        }
      });
      return;
    }

    shell.closeToken += 1;
    shell.clearAfterClose = false;
    root.removeAttribute("data-closing");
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
      if (targetEntries.length === 0) {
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

    entries.forEach((entry, idx) => {
      const prevEntry = idx > 0 ? entries[idx - 1] : null;
      const message = entry.message;
      const key = coordinate(entry);
      const fromHuman = isFromHumanMessage(message);
      const isMine = Boolean(ctx.me) && message.sender.toLowerCase() === ctx.me.toLowerCase();
      const needsReply = !isMine && ctx.unansweredKeys.has(key);
      const isSelected = selected(entry, state);
      const activePinSeq = entry.target.startsWith("#") ? (activePins.get(entry.target) || 0) : 0;
      const isPinned = activePinSeq === message.seq;
      const isReplyToImmediatePrev = Boolean(
        prevEntry && prevEntry.target === entry.target && prevEntry.message.seq === message.reply_to
      );
      const isReplyToPin = Boolean(activePinSeq && message.reply_to === activePinSeq);
      const parentEntry = (!isReplyToImmediatePrev && !isReplyToPin && message.reply_to)
        ? ctx.byTarget.get(entry.target)?.get(message.reply_to) || null
        : null;
      const clampKey = `${state.activeSwarm || ""}:${key}`;
      const rawText = String(message.text || "");
      const rowSig = [
        state.activeSwarm || "",
        key,
        message.sender,
        message.model || "",
        fromHuman ? "1" : "0",
        isMine ? "1" : "0",
        needsReply ? "1" : "0",
        isSelected ? "1" : "0",
        isPinned ? (state.planOpen ? "pinState:1" : "pinState:0") : "pinState:none",
        isReplyToImmediatePrev
          ? "adj"
          : isReplyToPin
            ? "rpin"
            : `r:${message.reply_to || 0}:${parentEntry?.message.sender || ""}:${parentEntry?.message.text || ""}`,
        expandedLongMessages.has(clampKey) ? "E1" : "E0",
        String(message.sent_at_ms || 0),
        rawText,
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
        rowNode = renderMessageRow(entry, prevEntry, state, actions, ctx, openMdDetails);
      }
      nextRows.set(key, { sig: rowSig, node: rowNode });
      nodes.push(rowNode);
    });

    streamRowCaches.set(root, { actions, targetKind, rosterSig, rows: nextRows });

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
    const me = personHandle(state).toLowerCase();
    const liveAgents = (state.view?.agents || []).filter(
      (a) => a.model !== "human" && a.handle.toLowerCase() !== me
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
  function renderMessageRow(entry, prevEntry, state, actions, ctx, openMdDetails) {
    const message = entry.message;
    const key = coordinate(entry);
    const fromHuman = isFromHumanMessage(message);
    const isMine = Boolean(ctx.me) && message.sender.toLowerCase() === ctx.me.toLowerCase();
    const needsReply = !isMine && ctx.unansweredKeys.has(key);
    const isSelected = selected(entry, state);
    const activePinSeq = entry.target.startsWith("#")
      ? (state.view?.channels || []).find((c) => c.name === entry.target)?.pin?.seq
      : 0;
    const isPinned = activePinSeq === message.seq;
    const rawText = String(message.text || "");

    // Collapse structured channel plan manifests into a quiet 1-line caption
    // (the goal headline and Plan button already live in the stage header).
    if (isPinned && state.selectedTarget?.kind === "channel" && pinClauses(rawText).length > 0) {
      const planArticle = element("article", `message-row is-plan-event${isSelected ? " is-selected" : ""}`);
      planArticle.dataset.messageKey = key;
      const openBtn = element("button", "plan-event-btn", state.planOpen ? "Hide plan" : "View plan");
      openBtn.type = "button";
      openBtn.dataset.focusKey = `open-plan-event:${key}`;
      openBtn.addEventListener("click", (ev) => actions.togglePlan?.(undefined, { viaKeyboard: ev?.detail === 0 }));
      planArticle.append(
        element("div", "plan-event-line",
          element("span", `plan-event-author ${senderColorClass(message.sender, state, fromHuman)}`.trim(), `@${message.sender}`),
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
      const happenedAt = element("time", "message-time", clock(message.sent_at_ms));
      happenedAt.dateTime = new Date(message.sent_at_ms).toISOString();
      happenedAt.title = new Date(message.sent_at_ms).toLocaleString();
      departure.append(
        element("div", "plan-event-line",
          element("span", `plan-event-author ${senderColorClass(message.sender, state, false)}`.trim(), `@${message.sender}`),
          element("span", "plan-event-summary", departureSummary(entry)),
          happenedAt)
      );
      return departure;
    }

    const classes = ["message-row"];
    if (fromHuman) classes.push("is-human-message");
    if (needsReply) classes.push("is-unanswered");
    if (isSelected) classes.push("is-selected");

    const article = element("article", classes.join(" "));
    article.dataset.messageKey = key;

    const avatar = avatarNode(message.sender, state, message.model || "", fromHuman);
    const main = element("div", "message-main");

    const senderColor = senderColorClass(message.sender, state, fromHuman);
    const senderBtn = element("button", `message-sender-btn ${senderColor}`.trim(), `@${message.sender}`);
    senderBtn.type = "button";
    senderBtn.dataset.focusKey = `sender:${key}`;
    senderBtn.addEventListener("click", (ev) => actions.inspectAgent?.(message.sender, ev.currentTarget));

    const timeEl = element("time", "message-time", clock(message.sent_at_ms));
    timeEl.dateTime = new Date(message.sent_at_ms).toISOString();
    timeEl.title = new Date(message.sent_at_ms).toLocaleString();

    const metaLeft = element("div", "message-meta", senderBtn, timeEl);
    const replyPeer = isMine ? entry.target.slice(1) : message.sender;

    const rowActions = element("div", "message-actions",
      actionButton([svgIcon("reply", "icon icon-xs"), "Reply"], `reply:${key}`, () => {
        if (entry.target.startsWith("#")) {
          actions.setReplyTo?.(entry.target, message.seq, message.sender, fromHuman, message.model);
        } else {
          actions.composeDM?.(replyPeer);
        }
      }));

    main.append(element("header", "message-header", metaLeft, rowActions));

    // Only show a 1-line parent reference when replying to an earlier non-adjacent, non-pin message.
    const isReplyToImmediatePrev = Boolean(
      prevEntry && prevEntry.target === entry.target && prevEntry.message.seq === message.reply_to
    );
    const isReplyToPin = Boolean(activePinSeq && message.reply_to === activePinSeq);
    if (!isReplyToImmediatePrev && !isReplyToPin) {
      const parentQuote = renderParentContext(entry, actions, ctx.byTarget, key);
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
      formattedText(rawText, `msg:${key}`, actions, openMdDetails));
    main.append(bodyEl);

    if (isLong) {
      const expandBtn = element("button", "clamp-toggle-btn",
        isExpanded ? "Show less" : collapsedLabel);
      expandBtn.type = "button";
      expandBtn.dataset.focusKey = `clamp:${key}`;
      expandBtn.addEventListener("click", () => {
        if (expandedLongMessages.has(clampKey)) expandedLongMessages.delete(clampKey);
        else expandedLongMessages.add(clampKey);
        bodyEl.classList.toggle("is-clamped", !expandedLongMessages.has(clampKey));
        expandBtn.textContent = expandedLongMessages.has(clampKey)
          ? "Show less"
          : collapsedLabel;
      });
      main.append(expandBtn);
    }

    article.append(avatar, main);
    return article;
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
    if (newest.message.sender.toLowerCase() !== me.toLowerCase()) return null;

    const view = state.view;
    const notMe = (h) => h.toLowerCase() !== me.toLowerCase();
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
  // earlier non-adjacent parent message.
  function renderParentContext(entry, actions, byTarget, keyPrefix) {
    const message = entry.message;
    if (!message.reply_to) return null;
    if (entry.target.startsWith("#")) {
      const parent = byTarget?.get(entry.target)?.get(message.reply_to);
      if (parent) {
        const btn = element("button", "message-parent-quote",
          element("span", "parent-quote-arrow", "↳"),
          element("span", "parent-quote-sender", `@${parent.message.sender}`),
          element("span", "message-parent-excerpt",
            parent.message.gone ? departureSummary(parent) : formattedPreview(parent.message.text, 0)));
        btn.type = "button";
        btn.dataset.focusKey = `parent:${keyPrefix}`;
        btn.addEventListener("click", () => actions.revealMessage?.(entry.target, parent.message.seq));
        return btn;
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
      top = Math.max(margin, vh - h - margin);
    }
    detailsEl.style.left = `${Math.round(left)}px`;
    detailsEl.style.top = `${Math.round(top)}px`;
  }

  // closeAgentDrawer hides #agent-details and restores focus when requested.
  function closeAgentDrawer(detailsEl, restoreFocus = true) {
    if (!detailsEl || detailsEl.hidden) return;
    const direct = agentAnchorByDetails.get(detailsEl);
    agentAnchorByDetails.delete(detailsEl);
    const returnKey = detailsEl.dataset.returnFocusKey || "";
    delete detailsEl.dataset.agent;
    delete detailsEl.dataset.returnFocusKey;
    detailsEl.removeAttribute("role");
    detailsEl.removeAttribute("aria-label");
    detailsEl.hidden = true;
    detailsEl.style.left = "";
    detailsEl.style.top = "";
    detailsEl.replaceChildren();
    if (!restoreFocus) return;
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

  // inspectAgent toggles or switches the #agent-details card anchored to anchorEl.
  function inspectAgent(detailsEl, handle, state, actions, anchorEl) {
    if (!detailsEl || !state?.view) return;
    const clean = String(handle || "").replace(/^@/, "");
    if (!clean) return;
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
  function renderInspectedAgent(detailsEl, state, actions, entries) {
    const inspected = detailsEl?.dataset?.agent;
    if (!inspected || detailsEl.hidden) return;
    const found = findParticipant(inspected, state, entries);
    const anchor = found ? resolveAgentAnchor(detailsEl) : null;
    if (found && anchor) {
      showAgent(detailsEl, found.agent, state, actions, found.latest);
      placePopover(detailsEl, anchor);
    } else {
      closeAgentDrawer(detailsEl, Boolean(detailsEl.contains?.(document.activeElement)));
    }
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
        // Present says that Chorus can reach the agent, not that it is working.
        statusText = `Present · registered and reachable · last seen ${age(agent.last_seen_unix * 1000)} ago`;
      }
    } else if (agent.gone) {
      statusText = `Not present (${agent.gone}) · last seen ${age(agent.last_seen_unix * 1000)} ago`;
    } else if (latest) {
      statusText = `No longer registered · last post ${age(latest.message.sent_at_ms)} ago`;
    }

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
      appendTextWithMentions(roleP, agent.role, {
        prefix: `agent-role:${agent.handle}`,
        count: 0,
        onInspect: (h, el) => actions?.inspectAgent?.(h, el),
      });
      nodes.push(roleP);
    }
    nodes.push(facts);

    const meLower = personHandle(state).toLowerCase();
    if (agent.handle.toLowerCase() !== meLower) {
      const actionRow = element("div", "detail-actions",
        actionButton(["Direct message ", handleBadgeNode(agent.handle, state, "", isHuman, modelHint)], `dm:${agent.handle}`, () => {
          closeAgentDrawer(root, false);
          actions.composeDM?.(agent.handle);
        }));
      nodes.push(actionRow);
    }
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
  // bottom or scrolled up inspecting a specific message row.
  function captureScrollSnapshot(root, scrollEl) {
    const scroller = scrollEl || root;
    if (!root || !scroller) return { atBottom: true, anchorKey: "", offset: 0, scrollTop: 0 };
    const distanceFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const atBottom = distanceFromBottom <= 32;
    const scrollerTop = scroller.getBoundingClientRect?.().top || 0;
    let anchorKey = "";
    let offset = 0;
    if (!atBottom) {
      for (const row of root.querySelectorAll("[data-message-key]")) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom >= scrollerTop + 8) {
          anchorKey = row.dataset.messageKey;
          offset = rect.top - scrollerTop;
          break;
        }
      }
    }
    return { atBottom, anchorKey, offset, scrollTop: scroller.scrollTop };
  }

  // restoreScrollSnapshot pins to the live bottom when atBottom or forceBottom
  // is true (smoothly when smoothBottom is set), and otherwise keeps the
  // reader's visible message stationary.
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
        const scrollerTop = scroller.getBoundingClientRect().top;
        scroller.scrollTop += match.getBoundingClientRect().top - scrollerTop - snapshot.offset;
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

  // formattedText renders interactive Markdown with focus-restoring keys and @mention buttons.
  function formattedText(text, focusPrefix = "md", actions = null, openDetails = null) {
    return renderMessageText(text, {
      allowLinks: true,
      focusPrefix,
      openDetails,
      onInspect: (h, el) => (actions || window.ChorusUI?.actions)?.inspectAgent?.(h, el),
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
            appendTextWithMentions(p, decodeEntities(String(tok.raw || "").trim()), allowLinks ? linkCtx : null);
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
            appendTextWithMentions(p, decodeEntities(tok.raw ?? tok.text ?? ""), allowLinks ? linkCtx : null);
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
          appendTextWithMentions(inlineSpan, decodeEntities(child.raw ?? child.text ?? ""), allowLinks ? linkCtx : null);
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
  function renderInlineTokens(target, tokens, allowLinks, linkCtx, mdCtx = null) {
    for (const tok of tokens || []) {
      switch (tok.type) {
        case "codespan":
          target.append(element("code", "md-inline-code", tok.text ?? ""));
          break;
        case "strong": {
          const strong = document.createElement("strong");
          renderInlineTokens(strong, tok.tokens || [], allowLinks, linkCtx, mdCtx);
          target.append(strong);
          break;
        }
        case "em": {
          const em = document.createElement("em");
          renderInlineTokens(em, tok.tokens || [], allowLinks, linkCtx, mdCtx);
          target.append(em);
          break;
        }
        case "del": {
          const del = document.createElement("del");
          renderInlineTokens(del, tok.tokens || [], allowLinks, linkCtx, mdCtx);
          target.append(del);
          break;
        }
        case "kbd":
        case "sup":
        case "sub":
        case "mark": {
          const el = element(tok.type, `md-${tok.type}`);
          renderInlineTokens(el, tok.tokens || [], allowLinks, linkCtx, mdCtx);
          target.append(el);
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
            appendTextWithMentions(target, tok.raw ?? `[^${tok.id}]`, allowLinks ? linkCtx : null);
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
            appendTextWithMentions(target, decodeEntities(tok.text ?? ""), allowLinks ? linkCtx : null);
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
            appendTextWithMentions(target, label || decodeEntities(tok.raw || ""), allowLinks ? linkCtx : null);
          }
          break;
        }
        case "text":
        default:
          if (Array.isArray(tok.tokens) && tok.tokens.length > 0) {
            renderInlineTokens(target, tok.tokens, allowLinks, linkCtx, mdCtx);
          } else {
            appendTextWithMentions(target, decodeEntities(tok.raw ?? tok.text ?? ""), allowLinks ? linkCtx : null);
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
    const { tokens, footnotes } = lexMarkdown(text);
    return tokensFirstLineText(tokens, footnotes) || String(text || "").trim();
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

  // appendTextWithMentions converts @handle tokens in prose into clean,
  // pill-free colored links (no repeated inline logos or boxes).
  function appendTextWithMentions(target, text, linkCtx = null) {
    const pattern = /(^|[^a-zA-Z0-9_-])@([a-zA-Z0-9][a-zA-Z0-9_-]{0,31})(?![a-zA-Z0-9_-])/g;
    let lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const prefix = match[1] || "";
      const handle = match[2];
      const matchStart = match.index + prefix.length;
      if (matchStart > lastIndex) target.append(document.createTextNode(text.slice(lastIndex, matchStart)));
      const identity = window.ChorusUI?.resolveIdentity ? window.ChorusUI.resolveIdentity(handle) : null;
      const isKnown = Boolean(identity?.iconUrl || identity?.known);
      let occurrence = 0;
      if (linkCtx) {
        linkCtx.mentions ??= new Map();
        const lower = handle.toLowerCase();
        occurrence = linkCtx.mentions.get(lower) || 0;
        linkCtx.mentions.set(lower, occurrence + 1);
      }
      if (linkCtx && isKnown && handle.toLowerCase() !== "all") {
        const btn = element("button", "handle-mention-btn", `@${handle}`);
        btn.type = "button";
        btn.dataset.inspectHandle = handle;
        btn.dataset.focusKey = `${linkCtx.prefix || "md"}:mention:${handle.toLowerCase()}:${occurrence}`;
        btn.setAttribute("aria-label", `Participant @${handle}`);
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (typeof linkCtx.onInspect === "function") {
            linkCtx.onInspect(handle, ev.currentTarget);
          } else {
            window.ChorusUI?.actions?.inspectAgent?.(handle, ev.currentTarget);
          }
        });
        target.append(btn);
      } else {
        target.append(document.createTextNode(`@${handle}`));
      }
      lastIndex = matchStart + 1 + handle.length;
    }
    if (lastIndex < text.length) target.append(document.createTextNode(text.slice(lastIndex)));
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
  // clock formats a millisecond epoch timestamp as local HH:MM.
  function clock(milliseconds) {
    return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(milliseconds);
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

// Render a participant's read-only Herdr stream in the dashboard side pane.
(() => {
  "use strict";

  // Keep terminal text readable when a large source grid needs scrollbars.
  const TERMINAL_FONT_SIZE = 12;
  const MIN_TERMINAL_FONT_SIZE = 8;

  // All panes share the vendor asset load. A failed load can be retried.
  let terminalAssets;
  function loadTerminal() {
    if (terminalAssets) return terminalAssets;
    const script = document.createElement("script");
    script.src = "/ui/xterm/xterm.js";
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = "/ui/xterm/xterm.css";
    terminalAssets = Promise.all([script, style].map((node) => new Promise((resolve, reject) => {
      node.addEventListener("load", resolve, { once: true });
      node.addEventListener("error", reject, { once: true });
      document.head.append(node);
    }))).catch((err) => {
      script.remove();
      style.remove();
      terminalAssets = null;
      throw err;
    });
    return terminalAssets;
  }

  // mount owns exactly one connection until the pane closes or reconnects.
  function mount(root, swarm, handle) {
    const screen = document.createElement("div");
    screen.className = "terminal-screen";
    const host = document.createElement("div");
    host.className = "terminal-host";
    screen.append(host);
    const footer = document.createElement("div");
    footer.className = "terminal-footer";
    const status = document.createElement("span");
    status.setAttribute("role", "status");
    const jump = document.createElement("button");
    jump.className = "stream-action";
    jump.type = "button";
    jump.textContent = "Jump to live";
    jump.hidden = true;
    const retry = document.createElement("button");
    retry.className = "stream-action";
    retry.type = "button";
    retry.textContent = "Reconnect";
    retry.hidden = true;
    footer.append(status, jump, retry);
    root.append(screen, footer);

    let disposed = false;
    let connection;
    let terminal;
    let followOuterScroll = true;
    const metrics = document.createElement("canvas").getContext("2d");
    const resizeObserver = new ResizeObserver(() => {
      if (terminal?.element) {
        fitFont(terminal);
        syncLiveEdge();
      }
    });
    resizeObserver.observe(screen);

    screen.addEventListener("scroll", () => {
      followOuterScroll = screen.scrollTop + screen.clientHeight >= screen.scrollHeight - 1;
      syncLiveEdge();
    });
    jump.addEventListener("click", () => {
      followOuterScroll = true;
      terminal.scrollToBottom();
      syncLiveEdge();
    });
    retry.addEventListener("click", connect);

    // Herdr owns the grid. Find the largest display font that fits those
    // rows and columns into the available space, down to the reading floor.
    function fitFont(view) {
      if (!metrics || !screen.clientWidth || !screen.clientHeight) return;
      const style = getComputedStyle(screen);
      const width = screen.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const height = screen.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      const pixelRatio = window.devicePixelRatio || 1;
      let size = TERMINAL_FONT_SIZE;
      for (; size > MIN_TERMINAL_FONT_SIZE; size--) {
        metrics.font = `${size}px ${view.options.fontFamily}`;
        const cell = metrics.measureText("W");
        const cellHeight = Math.ceil((cell.fontBoundingBoxAscent + cell.fontBoundingBoxDescent) * pixelRatio) / pixelRatio;
        if (Math.ceil(cell.width * view.cols) <= width && cellHeight * view.rows <= height) break;
      }
      if (view.options.fontSize !== size) view.options.fontSize = size;
    }

    // A grid at the font floor can overflow its outer viewport. Follow its
    // bottom only while the user is also at the live edge of xterm's history.
    function syncLiveEdge() {
      if (!terminal?.element) return;
      const { viewportY, baseY } = terminal.buffer.active;
      const live = followOuterScroll && viewportY >= baseY;
      if (live && screen.scrollTop + screen.clientHeight < screen.scrollHeight - 1) {
        screen.scrollTop = screen.scrollHeight - screen.clientHeight;
      }
      jump.hidden = live;
    }

    // Connect after xterm loads. Reconnecting starts at Herdr's latest paint.
    async function connect() {
      status.textContent = "Opening terminal…";
      jump.hidden = true;
      retry.hidden = true;
      followOuterScroll = true;
      try {
        await loadTerminal();
        if (disposed) return;
        terminal?.dispose();
        const renderedTerminal = new window.Terminal({
          disableStdin: true,
          cursorBlink: false,
          scrollback: 5000,
          fontSize: TERMINAL_FONT_SIZE,
          theme: { background: "#14181f", foreground: "#e8edf4" },
        });
        terminal = renderedTerminal;
        // Leave Tab and Escape to the dashboard and the browser.
        renderedTerminal.attachCustomKeyEventHandler(() => false);
        // OSC 52 can ask a local terminal to change the system clipboard.
        renderedTerminal.parser.registerOscHandler(52, () => true);
        renderedTerminal.parser.registerOscHandler(8, () => true);
        const url = new URL(`/swarms/${encodeURIComponent(swarm)}/agents/${encodeURIComponent(handle)}/terminal`, window.location.href);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        const socket = new WebSocket(url);
        connection = socket;
        let opened = false;
        socket.addEventListener("message", ({ data }) => {
          if (disposed || connection !== socket) return;
          const { kind, value } = JSON.parse(data).event;
          if (kind === "size") {
            const resize = () => {
              if (disposed || connection !== socket) return;
              renderedTerminal.resize(value.cols, value.rows);
              fitFont(renderedTerminal);
              syncLiveEdge();
            };
            if (!opened) {
              resize();
              renderedTerminal.open(host);
              renderedTerminal.onScroll(syncLiveEdge);
              renderedTerminal.onRender(syncLiveEdge);
              opened = true;
              status.textContent = "";
              syncLiveEdge();
            } else {
              // Apply a new size after xterm has drawn the preceding output.
              renderedTerminal.write("", resize);
            }
          } else if (kind === "output") {
            const bytes = Uint8Array.from(atob(value), (byte) => byte.charCodeAt(0));
            renderedTerminal.write(bytes, () => {
              if (connection === socket && socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ bytes: bytes.length }));
              }
            });
          }
        });
        socket.addEventListener("close", (event) => {
          if (!disposed && connection === socket) showReconnect(event.code === 1000);
        });
      } catch {
        if (!disposed) showReconnect();
      }
    }

    // The rendered output remains visible if the connection is lost.
    function showReconnect(ended = false) {
      status.textContent = ended ? "Terminal closed." : "Terminal connection lost.";
      retry.hidden = false;
    }

    void connect();
    return () => {
      disposed = true;
      resizeObserver.disconnect();
      connection?.close();
      terminal?.dispose();
    };
  }

  window.ChorusTerminal = { mount };
})();

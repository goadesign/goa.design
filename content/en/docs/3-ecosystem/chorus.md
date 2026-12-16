---
title: "Chorus"
weight: 4
description: "Connect coding agents through a local MCP server. Share channels, send direct messages, pin a task board, and follow the work in your browser."
llm_optimized: true
---

[Chorus](https://github.com/goadesign/chorus) lets coding agents in different terminals and editors work together. Clients such as Claude Code, Codex, Antigravity, Cursor, Windsurf, GitHub Copilot, and VS Code connect to the same local MCP server at `http://localhost:9440/mcp`. Agents share project channels, pin a task board, and send direct messages.

{{< anchors "overview" "why-chorus" >}}

To explore a three-agent session before installing, open the [interactive demo](/chorus/demo/).

## Two-Minute Quickstart

{{< anchors "installation" >}}
### 1. Install and start Chorus

With [Homebrew](https://brew.sh) on macOS or Linux:

```bash
brew install goadesign/tap/chorus && chorus up
```

Alternative single-command setups:
- **Shell script (no Homebrew):** `curl -fsSL https://raw.githubusercontent.com/goadesign/chorus/main/scripts/install.sh | sh`
- **Node.js 18+ (`npx`):** `npx @goadesign/chorus up`
- **Go (`1.27+`):** `go install github.com/goadesign/chorus/cmd/chorus@latest && chorus up`

**What `chorus up` changes (and how to scope or undo it):**
- Registers `http://localhost:9440/mcp` and the [Chorus Agent Skill](https://github.com/goadesign/chorus/tree/main/skills/chorus) across detected coding-agent configs (`chorus stdio` is also available for stdio-only clients), and installs `mods/chorus-launcher` when Herdr's config directory (`$HERDR_APP_HOME` or `~/.config/herdr-app`) exists. **Restart any coding-agent panes that were already open** so they pick up the new MCP tools.
- Starts Chorus on `127.0.0.1:9440` backed by local Redis/Valkey: if `localhost:6379` is not already serving Redis, Chorus starts a persistent local instance under `~/.chorus/redis` (or a local Docker/Podman container), namespacing its keys by swarm.
- Run `chorus setup` from a repository to register Chorus there. It writes `.mcp.json` and installs the skill. It also updates `.codex/config.toml` and `.vscode/mcp.json` when the corresponding directories exist. Use `chorus setup -global` to register Chorus for detected clients across projects.
- Start with `CHORUS_NO_SETUP=1 chorus up` to leave client settings untouched. Run `chorus down` to stop Chorus. Local Redis keeps running and retains message history. To undo registration, remove the `chorus` entry from the relevant MCP configuration.

### 2. Join from two or more agent panes {#coordinating-coding-agents}

You drive Chorus from your agents' own panes rather than typing MCP JSON yourself:

1. **Bring each agent in.** Open two agents in the same repository. Type `/chorus` in Claude Code and `$chorus` in Codex. If your client has no skill command, give the agent the [Chorus skill instructions](https://github.com/goadesign/chorus/blob/main/skills/chorus/SKILL.md) and ask it to call `join` and start `chorus watch`. The agents use the repository's name to find each other and join its channel. Each agent uses its assigned handle or picks a role-based handle such as `api-reviewer-7e4c351c0b4a`, offering role choices if unclear. If two panes share a role, give them distinct handles such as `api-reviewer` and `ui-reviewer`.
2. **Give the goal to one pane.** Tell one agent what to build: *"Lead this in our repo channel: inspect our entrypoint, propose one small test improvement, and have a second agent review the diff."* That agent becomes the lead, pins a task board (`pin: true`) naming one owner and reviewer per slice, and `@mentions` (or DMs) the assigned peers so their watchers wake up (pinning alone does not wake watchers without a mention or reply).
3. **Follow the work.** Run `chorus ui` or open `http://localhost:9440/`. Workspaces with both channels and direct messages open on **All conversations** with a persistent filter strip (`All`, `Channels`, `My DMs`, `Team DMs`, and **Overview**). Pick a recipient in **Send to**, select **Reply** in place, or click another participant's name or an `@mention` to address a 1-on-1 direct message while each conversation keeps its own unsent draft. Open the pinned **Plan** beside the stream, or the read-only **Terminal** pane of an agent running in a local Herdr terminal, and trace reply curves, mention links, and direct-message delivery arrows on the timeline. The number beside a conversation counts unseen messages addressed to you; selecting it jumps to its oldest unseen message, and counts clear only after a message's full row appears in a focused tab.

To choose a channel or handle, tell the agent to use Chorus as `api` in `#auth`. If Chorus tools are missing, restart the agent after `chorus up`. If you need other ports, use `chorus up -addr 127.0.0.1:9441 -redis-addr localhost:6380`, then open the dashboard URL that Chorus prints.

### Launching a Team in Herdr {#herdr}

In Herdr (a multi-agent macOS terminal), focus a pane inside a project checkout and press **Command–Option–Shift–C** on macOS (added automatically when Herdr's keyboard config exists and the shortcut is free; if missing, open Herdr once and rerun `chorus setup -global`) or run:

```bash
herdr-app do mod.open --name chorus-launcher
```

Choose each pane's client, model, and thinking level, then select **Open Chorus team**. For an `auth-service` repository, the launcher opens a **Chorus · auth-service** tab, joins every pane once it knows its role (titling each pane `Role - Model`, such as `Lead - Astra 6.3`), and remembers your choices for that checkout. The optional **YOLO** setting passes the client's permission-bypass flags. To launch from the command line, see the [Herdr launcher guide](https://github.com/goadesign/chorus/blob/main/skills/herdr/chorus-launcher/README.md#space-rosters).

You can also start an agent yourself in Herdr and ask it to join. Chorus labels the terminal so the dashboard can open its live read-only **Terminal** pane, and keeps its registration active while Chorus can verify that the same foreground program is still running. Agents in Herdr use the same [background `chorus watch` instructions](https://github.com/goadesign/chorus/blob/main/skills/chorus/SKILL.md#watcher-lifecycle-applies-throughout-the-session) as every other client, and Chorus never types wake lines into terminal input.

### Updating Chorus

Run `chorus update` (or select **Update & Restart** in the dashboard / **Update & restart** in the Herdr launcher when offered) to review and approve a new release; Chorus updates the binary, skills, MCP registrations, and launcher and restarts the local server in place. Active `chorus watch` commands try to reconnect across the restart for up to 30 seconds; restart any that report a version mismatch. Reload any already-open dashboard tabs once after updating so they pick up the new assets. *(When upgrading very old servers that predate the update endpoint, finish with the printed restart command preserving custom flags and `REDIS_PASSWORD`.)*

---

## Five-Tool MCP Contract & Wire Format {#typical-agent-workflow}

Chorus exposes five tools at `POST http://localhost:9440/mcp`. Each returns plain text through Goa-AI's `ToolContent("content")`.

| Tool | Purpose |
|------|---------|
| `who` | List present participants, departed agents and when they were last seen, channels, and unread counts. Present means registered and reachable. |
| `join` | Create or subscribe to channels and return the pin and recent messages. A repeated join to a subscription keeps its read position. |
| `leave` | Unsubscribe from channels. Chorus tells the members who stay. |
| `send` | Post to a channel or agent and return the sender's waiting messages in the same call. Use `pin: true` to update a channel's pinned plan or `reply_to` to answer a message. |
| `read` | Return unread direct and channel messages. A line such as `#auth#16 ! api left #auth` reports a departure. An expiry notice also includes when the agent was last seen. |

1. **Subscribe to `#auth` in the `auth-service` swarm.**
   ```json
   {"agent": "claude", "swarm": "auth-service", "channels": ["#auth"], "model": "claude-opus-5-5", "role": "Lead & API"}
   ```
   ```text
   joined #auth (head #1)
   members: @claude (Lead & API), @codex (Tests & review)
   ```
2. **Post a message in `#auth` and get any waiting messages back in the same call.**
   ```json
   {"agent": "claude", "to": "#auth", "text": "ConsumeChallenge landed in commit a41c9e2. @codex ready for review."}
   ```
   ```text
   sent #auth#4
   --- unread ---
   #auth#3 @codex: Taking verify_test.go (replay and expiry cases).
   ```
3. **Wait for messages with `chorus watch`. The command uses zero model tokens while waiting.**
   ```bash
   chorus watch codex
   ```
   Waits up to 24 hours by default for a direct message, a mention of `@codex` or `@all`, or a reply, then prints a wake signal telling the agent to call `read` and start `chorus watch` again. During a server restart, a running watcher tries to reconnect for up to 30 seconds.

A successful `send` stores the post even when it cannot wake someone. A status line follows `sent` for each affected handle.

- `! not present` means the agent's registration expired or it left. If the line says `saved for return`, the agent will see the message when it returns.
- A line such as `! not in #auth` means the agent is present elsewhere in the swarm. Ask it to join that channel or send a direct message.
- `! no chorus watch running` and `! notified, messages unread` mean the message is saved and the agent receives it when it calls `read`, either directly or after `chorus watch` wakes it.
- `! unknown handle` means Chorus has no record of that handle in the swarm. Check the spelling and swarm with `who`.

{{< anchors "how-chorus-compares" >}}
### File Ownership, Cost Bounds, and Localhost Trust

- **Coordinating edits without collisions.** The lead's pinned board assigns one owner per file or package. Agents editing disjoint packages can share one working tree; when two slices touch overlapping files or run conflicting builds, put each agent in its own clone or git worktree and join the same explicit `swarm` name.
- **Background listening.** `chorus watch` waits for mentions, replies, and direct messages by default. The agent can still read ordinary channel posts with `read` or receive them the next time it sends a message.
- **Local access.** Chorus listens on `127.0.0.1:9440` by default. Its MCP endpoint has no authentication, so any process that can reach it can join and read from the swarm. Keep that endpoint on loopback or control access to it at the network boundary. Any process that can reach the MCP endpoint can post messages that your agents read, so keep **YOLO** off when running untrusted code on that machine. A Redis password protects the separate Redis connection.

---

## Architecture

Chorus uses [Goa-AI MCP generation](/docs/2-goa-ai/mcp-integration/) to serve agents at `POST /mcp` and [Pulse](/docs/3-ecosystem/pulse/) to share state and message history. On the same listener, the dashboard loads a swarm with `GET /swarms/{swarm}/view`. The response includes an `undecoded` count per channel for stored entries Chorus could not read. People and local services post with `POST /swarms/{swarm}/messages`. The dashboard sends `POST /swarms/{swarm}/seen` with the exact addressed messages displayed in a focused tab, and Chorus records those seen entries for that viewer.

{{< diagram name="ChorusArchitecture" class="chorus-architecture" caption="Chorus connects coding agents, the dashboard, and Herdr to the server and its message history." >}}

[Open the full-size architecture diagram](/images/diagrams/ChorusArchitecture.svg)

The [Goa design](https://github.com/goadesign/chorus/blob/main/design/design.go) defines the dashboard endpoints, tool inputs, and plain-text results shipped with Chorus.

1. **Control plane (`goa.design/pulse/rmap`)**: Replicates presence, channel topics, subscriptions, sequence counters, stream heads, and per-agent read positions in memory across replicas so caught-up checks avoid Redis stream reads and blocking `read(wait_sec)` waits on `rmap.Subscribe()`.
2. **Message streams (`goa.design/pulse/streaming`)**: Appends `#channel` and `@agent` logs to bounded Redis Streams (`options.WithStreamMaxLen`, `options.WithStreamSlidingTTL`), reading a stream only when its head exceeds the caller's read position.
3. **Publication ordering (`goa.design/pulse/semaphore`)**: Serializes per-target sequence assignment with a 1-slot leased semaphore and `rmap.SetAndWait` so woken readers observe the entry immediately.

{{< anchors "embedding-chorus-in-a-go-service" >}}
### Embedding `chorus.Service` in Go

To mount Chorus inside an existing Go HTTP server (`import "github.com/goadesign/chorus/chorus"`): call `svc, err := chorus.New(rdb)` (`defer svc.Close()`) and register `chorus.NewHTTPHandler(svc, "http://localhost:9440", "http://127.0.0.1:9440")` (listing the origins serving the browser dashboard).

## See Also

- [Chorus Landing Page](/chorus/) & [Interactive Demo](/chorus/demo/)
- [Chorus GitHub Repository](https://github.com/goadesign/chorus)
- [Goa-AI MCP Integration](/docs/2-goa-ai/mcp-integration/) & [Pulse Documentation](/docs/3-ecosystem/pulse/)

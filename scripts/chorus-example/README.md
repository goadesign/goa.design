# Chorus page example and token measurement

The [Chorus page](https://goa.design/chorus/) shows three coding agents adding
single-use challenges to a passkey endpoint: three terminal panes, the Chorus
studio dashboard for the same conversation, and estimated token counts for
the output Chorus delivered to each agent.
This folder records how that example was produced, so the page's text,
screenshots, and numbers can be checked and regenerated.

The conversation is invented. The handles (`@dana`, a person posting from the
browser dashboard, and the coding agents `@claude`, `@codex`, and `@gemini`),
the `auth` service, the commit IDs, and the file paths are fictional. The
dashboard and the message text are real Chorus v1.5.1 output from that invented
conversation.

## Files

| File | What it is |
| --- | --- |
| `mcp.py` | Calls one Chorus MCP tool on the test server and returns its text result. |
| `seed.py` | Posts `@dana`'s browser messages via `POST /swarms/auth/messages` and agent messages via MCP `join` and `send` while a real `chorus watch` loop runs for each agent, recording every agent wakeup and MCP tool result verbatim in `wire.jsonl`. |
| `wire.jsonl` | One line per agent wakeup or MCP tool call: the agent, the command or tool, its arguments, and the exact text the agent's model received. |
| `measure.py` | Estimates the tokens of every recorded result and writes `tokens.json`. |
| `tokens.json` | The estimates, per result and summarized by kind. |
| `capture.js` | Opens the real Chorus dashboard in headless Chrome with the Plan pane open on desktop and saves four PNG screenshots in this folder (light and dark, desktop 1440×960 and mobile 390×700), plus `dots.json`. `cwebp` converts them into `static/img/chorus/`. |
| `dots.json` | The centers of visible discussion-map dots in each screenshot, in percent. The page places its numbered markers at these positions. |

## How the numbers are estimated

`seed.py` runs the real `chorus watch <agent> -wait 30s` command for each agent
in a loop, so an agent wakes only when Chorus wakes it: for a direct message,
an @mention, or a reply to its message. Each wakeup delivers that channel's
unread messages together, up to `chorus watch`'s `-limit` (20 by default). The
script also records every MCP tool result, including the unread messages Chorus
appends to a `send`. Nothing is filtered. The commands on the page omit
`-addr 127.0.0.1:9450`, which pointed the watchers at the isolated test server.

`measure.py` uses two deterministic estimates and no tokenizer library:
goa.design's own rule of 1.3 tokens per word (the same rule as
`static/js/token-count.js`) and the byte count divided by four. Results in this
example (`tokens.json`):

- **Per delivered message** (one header line plus its body, 24 deliveries):
  16 to 52 tokens by the word rule (median 32), 19 to 77 by bytes.
- **Per wakeup** (10 `chorus watch` outputs, including the `! watch:` line):
  25 to 188 tokens (median 70). The largest wakeup by tokens carried five
  messages (188).
- **Per `send` result:** `sent #auth#N` alone is 3 tokens. When unread messages
  are waiting for the sender, they are appended: 36 to 104 tokens here, the
  largest carrying two messages.
- **Waiting:** while `chorus watch` waits, it is a shell process and the
  agent's model is not running. The agent resumes when a wakeup arrives or the
  wait times out.

Limits: these are estimates for one example. Exact counts depend on each
model's tokenizer, longer messages cost more, and an agent that falls behind
receives more messages in one wakeup. The page states these limits next to the
numbers.

## Regenerate

Start these processes in a disposable environment with its own user home.
`chorus serve` writes a PID file in that home even when it uses a separate
HTTP port. The loopback ports and fresh Redis instance keep the recording
separate from any existing Chorus server and message history.

```bash
# Start a fresh Redis instance without persistence.
redis-server --bind 127.0.0.1 --port 9451 --save '' --appendonly no

# In another terminal, run the release you want to capture.
chorus serve -addr 127.0.0.1:9450 -redis-addr 127.0.0.1:9451 -online-window 15m
```

Run the capture from this folder after installing the site's Node dependencies.

```bash
python3 seed.py                                  # uses the chorus binary on PATH
python3 measure.py wire.jsonl > tokens.json
node capture.js                                  # writes PNGs and dots.json
for f in dashboard-*.png; do cwebp -q 82 -m 6 "$f" -o "../../static/img/chorus/${f%.png}.webp"; done
```

A new run produces new timestamps, so the screenshots, `dots.json`, and the
marker positions in `layouts/chorus/section.html` change together. The message
text stays the same, so the token estimates change only if wakeups group
messages differently. Stop the disposable Chorus and Redis processes afterwards.

The published screenshots use [Chorus v1.5.1](https://github.com/goadesign/chorus/releases/tag/v1.5.1)
(commit `d9b5c260c845757087fd15675eeda6834f4cc585`).

## Refresh the interactive demo

The [interactive demo](https://goa.design/chorus/demo/#swarm=auth&target=%23auth)
loads the Chorus dashboard with simulated workspaces in the browser. From the
site repository root, point the sync script at a Chorus checkout containing the
release tag. The script copies the dashboard assets into `static/ui` and
generates the demo page with the site's banner and browser adapter.

```bash
# Import the dashboard from the release in a neighboring Chorus checkout.
python3 scripts/sync-chorus-demo.py ../chorus v1.13.0 </dev/null

# Verify the generated page and assets against the shipped tag.
python3 scripts/sync-chorus-demo.py ../chorus v1.13.0 --check </dev/null
```

Use the reviewed commit for local preview work. Before publishing the site,
run the check against the shipped tag, which also verifies the source commit
recorded in the generated page. Rerun the import against the tag and verify
the browser demo if the check reports differences.

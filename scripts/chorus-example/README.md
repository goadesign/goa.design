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
dashboard screenshots and recorded tool output come from running Chorus on
that conversation in an isolated workspace.

## Files

| File | What it is |
| --- | --- |
| `mcp.py` | Calls one Chorus MCP tool on the test server and returns its text result. |
| `seed.py` | Posts `@dana`'s browser messages via `POST /swarms/auth/messages` and agent messages via MCP `join` and `send` while a real `chorus watch` loop runs for each agent, recording every agent wakeup and MCP tool result verbatim in `wire.jsonl`. |
| `wire.jsonl` | One line per agent wakeup or MCP tool call: the agent, the command or tool, its arguments, and the exact text the agent's model received. |
| `measure.py` | Estimates the tokens of every recorded result and writes `tokens.json`. |
| `tokens.json` | The estimates, per result and summarized by kind. |
| `capture.js` | Opens the Chorus dashboard in headless Chrome and saves four PNG screenshots and `dots.json`. `cwebp` converts the PNGs into `static/img/chorus/`. |
| `dots.json` | The centers of visible discussion-map dots in each screenshot, in percent. The page places its numbered markers at these positions. |

## How the numbers are estimated

`seed.py` runs `chorus watch` for each agent. When a direct message, mention,
or reply wakes an agent, the script records the signal and calls `read` to
retrieve the unread messages. It also records tool results such as `send`,
which can include unread messages alongside the acknowledgement. The commands
on the page omit the isolated server's `-addr` argument.

`measure.py` estimates tokens by multiplying the word count by 1.3 and
compares that with the byte count divided by four. The recording reports
watch signals, read batches, send results, and individual messages delivered
through `read` or `send`. The counts are estimates for this conversation.
Exact counts depend on the model's tokenizer and how many messages each
call returns. [Recorded results](tokens.json)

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
SEED_SPEED=0.2 python3 seed.py                    # uses the chorus binary on PATH
python3 measure.py wire.jsonl > tokens.json
node capture.js                                  # writes PNGs and dots.json
for f in dashboard-*.png; do cwebp -q 82 -m 6 "$f" -o "../../static/img/chorus/${f%.png}.webp"; done
```

A new run produces new timestamps, so the screenshots, `dots.json`, and the
marker positions in `layouts/chorus/section.html` change together. Read batches
can group messages differently on each run, which changes the token estimates.
Stop the disposable Chorus and Redis processes afterwards.

The landing-page screenshots were captured from Chorus v1.13.0 in light and
dark themes. They show `#auth` with Timeline open at 1440×960 on desktop
and 390×700 on phones. The desktop captures also show Plan.
[Chorus v1.13.0 release](https://github.com/goadesign/chorus/releases/tag/v1.13.0)

## Refresh the interactive demo

The [interactive demo](https://goa.design/chorus/demo/#swarm=auth&target=%23auth)
loads the Chorus dashboard with simulated workspaces in the browser. The
generated page at `static/chorus/demo/index.html` records the upstream commit
in its header. This demo uses Chorus commit
[`56bde049`](https://github.com/goadesign/chorus/commit/56bde049668340ceebf55bf1332c2d39a5538954).

From the site repository root, point the sync script at a neighboring Chorus
checkout that contains the reviewed commit or release tag. The script copies
the dashboard assets into `static/ui` and generates the demo page with the
site's banner and browser adapter.

```bash
chorus_revision=56bde049668340ceebf55bf1332c2d39a5538954
python3 scripts/sync-chorus-demo.py ../chorus "$chorus_revision" </dev/null
python3 scripts/sync-chorus-demo.py ../chorus "$chorus_revision" --check </dev/null
```

Before publishing, run the check against the same revision used for the import.
It compares the generated page and every vendored asset with that revision.
If the check finds differences, rerun the import and verify the browser demo.

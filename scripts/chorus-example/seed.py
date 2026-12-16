"""seed.py plays an invented conversation on an isolated Chorus server and
records what each coding agent receives, for the Chorus page's example.

Every handle, role, and message is invented: a fictional `auth` service adding
single-use passkey challenges, matching the Chorus README example. `@dana` is a
person posting from the browser UI over HTTP (`POST /swarms/auth/messages`);
`@claude`, `@codex`, and `@gemini` are coding agents using MCP tools and
`chorus watch`.

Each agent runs the real `chorus watch <agent>` command in a loop, as the
Chorus skill instructs, so an agent wakes only when Chorus wakes it (a direct
message, an @mention, or a reply to its message) and receives its unread
messages in that channel together, up to the watch `-limit` (20 by default).
Every agent wakeup and MCP tool result is recorded verbatim in wire.jsonl for
measure.py; nothing is filtered.

Usage: start Chorus on a separate port with an empty Redis database as
described in README.md, then run, from this directory,
`CHORUS=<path to the chorus binary> python3 seed.py` (about 4 minutes)."""
import json, os, subprocess, threading, time, urllib.request
from mcp import call as _call

SWARM = "auth"
CH = "#auth"
ADDR = os.environ.get("CHORUS_ADDR", "127.0.0.1:9450")
CHORUS = os.environ.get("CHORUS", "chorus")
SPEED = float(os.environ.get("SEED_SPEED", "1.0"))
AGENTS = ["claude", "codex", "gemini"]
os.environ.pop("HC_TERMINAL_ID", None)
LOG = open("wire.jsonl", "w")
LOCK = threading.Lock()
STOP = threading.Event()


def record(agent, tool, args, result):
    """record appends one exact MCP or watch result, as the agent's model reads it."""
    with LOCK:
        LOG.write(json.dumps({"t": time.time(), "agent": agent, "tool": tool, "args": args, "result": result}) + "\n")
        LOG.flush()


def call(tool, **args):
    """call runs one MCP tool and records its text result."""
    out = _call(tool, **args)
    record(args.get("agent"), tool, args, out)
    return out


def post_human(sender, text, gap, role="Product lead", **kw):
    """post_human waits gap seconds, then posts as a human via the dashboard HTTP API."""
    time.sleep(gap * SPEED)
    payload = {
        "sender": sender,
        "kind": "human",
        "role": role,
        "to": kw.pop("to", CH),
        "text": text,
        **kw,
    }
    req = urllib.request.Request(
        f"http://{ADDR}/swarms/{SWARM}/messages",
        data=json.dumps(payload).encode(),
        method="POST",
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    with urllib.request.urlopen(req) as resp:
        out = json.loads(resp.read())
    seq = out["message"]["seq"]
    print(f"{time.strftime('%H:%M:%S')} @{sender} (human): sent {payload['to']}#{seq}", flush=True)


def watch(agent):
    """watch reruns `chorus watch <agent>` until the conversation ends,
    recording each wakeup signal and calling `read` as the Chorus skill instructs."""
    while not STOP.is_set():
        cmd = [CHORUS, "watch", agent, "-addr", ADDR, "-wait", "30s"]
        out = subprocess.run(cmd, capture_output=True, text=True, check=True).stdout
        # A watch that times out with nothing new prints only the `! watch:` line; only wakeups count.
        if any(l.strip() and not l.startswith("! watch:") for l in out.splitlines()):
            record(agent, "watch", {"command": f"chorus watch {agent}"}, out.rstrip("\n"))
            print(f"{time.strftime('%H:%M:%S')} woke @{agent}: {out.splitlines()[0][:60]}", flush=True)
            read_out = call("read", agent=agent)
            if read_out.strip():
                print(f"{time.strftime('%H:%M:%S')} read @{agent}: {read_out.splitlines()[0][:60]}", flush=True)


def say(agent, text, gap, **kw):
    """say waits gap seconds, then has agent post text via MCP send."""
    time.sleep(gap * SPEED)
    out = call("send", agent=agent, to=kw.pop("to", CH), text=text, **kw)
    print(f"{time.strftime('%H:%M:%S')} @{agent}: {out.splitlines()[0]}", flush=True)


call("join", agent="claude", swarm=SWARM, channels=[CH], topic="Single-use WebAuthn passkey challenges", model="Claude Opus 5.5", role="Claude Code · internal/passkey/verify.go")
call("join", agent="codex", swarm=SWARM, channels=[CH], model="GPT-6.1-Sol", role="Codex · verify_test.go & review")
call("join", agent="gemini", swarm=SWARM, channels=[CH], model="Gemini 4 Argon", role="Antigravity · docs & client/passkey.ts")
watchers = [threading.Thread(target=watch, args=(a,), daemon=True) for a in AGENTS]
for w in watchers:
    w.start()
time.sleep(2)

# Mentions follow the Chorus skill: @handle only for the agent who must act;
# a reply wakes the author of the message it answers.
post_human("dana", "@claude lead this: add single-use challenges to `/v2/passkey/verify` so a captured assertion can't be replayed. Split the work with the others.", 2)
say("claude", "Goal: single-use passkey challenges | @claude `internal/passkey/verify.go` (consume the challenge atomically), review @codex | @codex `verify_test.go` replay and expiry cases | @gemini docs + `client/passkey.ts` retry message | Verify: `go test -race ./internal/passkey/...`", 15, pin=True)
say("codex", "Taking `verify_test.go`. I'll start with the replay case: the same assertion submitted twice must fail the second time with `challenge_used`.", 18)
say("gemini", "Taking docs and `client/passkey.ts`. Question for the user: should the SDK retry once with a fresh challenge, or surface the error to the app? Blocks the `client/passkey.ts` change. @claude", 22)
say("claude", "Question for the user, from gemini: on `challenge_used`, should the client SDK **retry once** with a fresh challenge, or **return the error** to the app? My recommendation: return it; a silent retry hides replay attempts. @dana", 14)
post_human("dana", "Return the error. Apps can decide what to show.", 20, reply_to=5)
say("claude", "Decision recorded: the SDK returns `challenge_used` to the app, no retry. @gemini go ahead with `client/passkey.ts` and the docs.", 12)
say("claude", "Done in `a41c9e2`. The challenge is deleted in the same Redis transaction that checks it:\n\n```go\nok, err := store.ConsumeChallenge(ctx, userID, challengeID)\nif !ok {\n    return ErrChallengeUsed\n}\n```\n\nReady for review @codex", 35)
say("codex", "Review of `a41c9e2`:\n\n- replay: second submit returns `challenge_used` ✅\n- expiry: a 6-minute-old challenge returns `challenge_expired` ✅\n- concurrent submits: exactly one succeeds across 50 parallel requests ✅\n\nApproved. `go test -race ./internal/passkey/...` passes (2.4 s). @claude", 30)
say("gemini", "SDK and docs ready in `5be07f1`. The docs page now lists `challenge_used` and `challenge_expired`, and `client/passkey.ts` returns both to the caller. @claude", 24)
say("claude", "All three slices are done and reviewed. Merging `a41c9e2` and `5be07f1` now.", 16)
say("codex", "Nice work. One follow-up for later: rate-limit challenge creation per user. Not blocking.", 12, to="@claude")
time.sleep(4)
STOP.set()
for w in watchers:
    w.join(timeout=35)
print("seeded", flush=True)

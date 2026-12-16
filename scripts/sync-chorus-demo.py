#!/usr/bin/env python3
"""Sync the interactive demo from a local Chorus checkout at a reviewed ref.

Run `python3 scripts/sync-chorus-demo.py <chorus-checkout> <ref>` to update the
page and assets. Pass `--check` with the shipped tag to verify their provenance
and contents without writing. The source checkout is read only.
"""

import argparse
import io
from pathlib import Path
import subprocess
import tarfile


SITE = Path(__file__).resolve().parents[1]
UI = Path("chorus/ui")

# This frame belongs to the site. The dashboard inside it comes from Chorus.
BANNER = """  <aside class="demo-banner" aria-label="Interactive demo controls">
    <div class="demo-banner-copy">
      <span class="demo-badge">Interactive Demo</span>
      <span class="demo-banner-hint">Open a conversation, follow its Timeline, read the Plan, or try a simulated reply.</span>
    </div>
    <div class="demo-banner-actions">
      <button type="button" class="demo-reset" id="demo-reset">Reset demo</button>
      <a class="demo-link" href="/chorus/" aria-label="Back to Chorus"><span>← <span class="demo-back-prefix">Back to </span>Chorus</span></a>
      <a class="demo-cta" href="/chorus/#install">Get Chorus</a>
    </div>
  </aside>"""


def git(checkout, *args):
    """Read a Git object from the specified checkout without refreshing refs."""
    return subprocess.check_output(
        ["git", "-C", str(checkout), *args], stdin=subprocess.DEVNULL
    )


def replace_once(html, original, replacement):
    """Stop when upstream changes a landmark used by the site frame."""
    if html.count(original) != 1:
        raise SystemExit(f"Chorus dashboard must contain one {original!r}")
    return html.replace(original, replacement, 1)


def demo_page(source, commit):
    """Add the site frame and browser-only adapter to the Chorus index."""
    html = source.decode()
    html = replace_once(html, "<title>Chorus</title>", """<title>Chorus Interactive Demo</title>
  <meta name="description" content="Explore a sample Chorus workspace, inspect the Timeline and Plan, and send simulated messages.">""")
    html = replace_once(html, "</head>", '  <link rel="stylesheet" href="/chorus/demo/demo.css">\n</head>')
    app_shell = '  <div class="app-shell" id="app-shell">'
    html = replace_once(html, app_shell, f"{BANNER}\n\n{app_shell}")
    first_script = '  <script src="/ui/marked.umd.js" defer></script>'
    html = replace_once(
        html, first_script,
        '  <script src="/chorus/demo/demo-adapter.js" defer></script>\n' + first_script,
    )
    return replace_once(
        html,
        "<!DOCTYPE html>",
        f"<!DOCTYPE html>\n<!-- Chorus dashboard at {commit}. Regenerate with scripts/sync-chorus-demo.py. -->",
    ).encode()


def main():
    """Read the full UI tree, then write or verify the demo-owned files."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("chorus_checkout", type=Path)
    parser.add_argument("ref", help="Reviewed Chorus commit or release tag")
    parser.add_argument("--check", action="store_true", help="Compare without writing")
    args = parser.parse_args()
    commit = git(args.chorus_checkout, "rev-parse", "--verify", "--end-of-options", f"{args.ref}^{{commit}}").decode().strip()
    archive = git(args.chorus_checkout, "archive", "--format=tar", commit, "--", UI.as_posix())
    files = {}
    with tarfile.open(fileobj=io.BytesIO(archive)) as contents:
        for entry in contents:
            if entry.isdir():
                continue
            if not entry.isfile():
                raise SystemExit(f"Expected a regular Chorus asset: {entry.name}")
            asset = Path(entry.name).relative_to(UI)
            if ".." in asset.parts:
                raise SystemExit(f"Unexpected Chorus asset path: {entry.name}")
            files[asset] = contents.extractfile(entry).read()

    page = demo_page(files.pop(Path("index.html")), commit)
    bundle = SITE / "static/ui"
    outputs = {bundle / name: data for name, data in files.items()}
    outputs[SITE / "static/chorus/demo/index.html"] = page

    # This directory contains only vendored UI assets. A removed upstream file
    # must be removed explicitly in the same site update.
    extras = sorted(path for path in bundle.rglob("*") if path.is_file() and path not in outputs)
    if extras:
        raise SystemExit("Remove stale Chorus assets: " + ", ".join(str(path.relative_to(SITE)) for path in extras))
    mismatches = [
        path for path, data in outputs.items() if not path.is_file() or path.read_bytes() != data
    ]
    if args.check and mismatches:
        raise SystemExit("Chorus demo differs: " + ", ".join(str(path.relative_to(SITE)) for path in mismatches))
    for path in mismatches:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(outputs[path])
    print(f"Chorus demo matches {commit}")


if __name__ == "__main__":
    main()

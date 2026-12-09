# Highbay browser workspace screenshots

The [Highbay page](https://goa.design/highbay/) and [Highbay ecosystem guide](https://goa.design/docs/3-ecosystem/highbay/) walk through a three-service incident response platform (`intake`, `correlator`, and `commander`) across all four stages of Highbay's `/views` browser workspace (`internal/controlplane/views.html`):

1. **Discover** (`request-*.webp`): live initial discovery stage showing scope outcomes under **What the proposal will cover**, **Your request**, live Architect activity, and **Architect terminal**.
2. **Design · C4 map** (`architecture-*.webp`): inspecting the compiled C4 container diagram (`Incident Intake`, `Signal Correlator`, and `Incident Commander`) inside **Inspect → Architecture**.
3. **Design · Decision** (`agree-*.webp`): answering the open `rollback_gate` **Decision** pinned to `execute_rollback` (its option cards, **Answer in your own words**, **Answer**, and **Skip for now**) alongside the right-hand flow steps.
4. **Build** (`build-*.webp`): watching parallel service slices (`Incident Intake` and `Signal Correlator` checked, `Incident Commander` being built) alongside accepted Tester scenarios and live team activity.
5. **Validate · Failed** (`check-*.webp`): inspecting **Validate** when `1 test failed` (`POST /runs/inc_42/approval` as `role="viewer"` returned `200 OK` instead of `403 Forbidden`) while `Builder (commander)` repairs the service.
6. **Validate · Merge** (`approve-*.webp`): inspecting **Validate** once all `4 tests passed` across `intake`, `correlator`, and `commander` with **Approve and merge** and **Try it first**.

`capture.mjs` serves `internal/controlplane/views.html` together with the `examples/incidents` C4 model and design docs from a local `goadesign/highbay` checkout, renders each stage in headless Google Chrome across light and dark themes at desktop (`1280×860` @ 2x) and mobile (`390×740` @ 2x) under a fixed clock, writes compressed WebP files under `static/img/highbay/`, and records asset sizes in `pins.json`.

## Regenerate

From the repository root (with `playwright` installed and `cwebp` on `PATH`):

```bash
HIGHBAY=/path/to/highbay node scripts/highbay-example/capture.mjs
```

The published screenshots were captured from `github.com/goadesign/highbay` commit `ae4719c2cf587936e81f8a6e5ccda373c9fc929f`.

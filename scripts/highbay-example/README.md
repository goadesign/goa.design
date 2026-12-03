# Highbay Studio UI screenshots

The [Highbay page](https://goa.design/highbay/) and [Highbay ecosystem guide](https://goa.design/docs/3-ecosystem/highbay/) walk through a three-service incident response platform (`intake`, `correlator`, and `commander`) across four stages of Highbay's System Studio browser interface (`internal/controlplane/checkpoint.html`) alongside the live Chorus **Team** rail:

1. **Agree** (`agree-*.webp`): settling the open `rollback_gate` **Decision** pinned to `execute_rollback` in **Flows** alongside the Architect's analysis and the Skeptic's review note before pressing **Agree & Build**.
2. **Architecture** (`architecture-*.webp`): inspecting the compiled **System (C4)** container diagram (`On-Call Engineer`, `Paging Service`, `Incident Intake`, `Signal Correlator`, `Incident Commander`, and `Deploy Controller`) once the proposal is **✓ Ready**.
3. **Verify: Run 1 Failed** (`check-*.webp`): opening **Verification evidence** on a blocked verification report (`3 of 4` required scenarios passed) where `production_rollback_requires_approval` fails because `POST /runs/inc_42/approval` as `role="viewer"` returned `200 OK` instead of `403 Forbidden`, while `Builder (commander)` works on the fix.
4. **Approve: Run 2 Verified** (`approve-*.webp`): inspecting **Verification evidence** after all `4 of 4` scenarios pass across `intake`, `correlator`, and `commander` (**✓ Verified** / **Approve & Merge…**) and landing the verified commits with **Approve and merge into main**.

`capture.mjs` serves `internal/controlplane/checkpoint.html` and the contract-validated Studio fixtures from a local `goadesign/highbay` checkout, renders each stage in headless Google Chrome across light and dark Studio themes at desktop (`1280×860` @ 2x) and mobile (`390×740` @ 2x), writes compressed WebP files under `static/img/highbay/`, and records asset sizes in `pins.json`.

## Regenerate

From the repository root (with `playwright` installed and `cwebp` on `PATH`):

```bash
HIGHBAY=/path/to/highbay node scripts/highbay-example/capture.mjs
```

The published screenshots were captured from `github.com/goadesign/highbay` commit `3b14587740aba67e24f60e4143b1ff5a6c8db62c`.

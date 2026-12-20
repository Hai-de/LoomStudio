# @loom-studio/authoring-cli (`loom-author`)

Local-first CLI for LoomStudio creators and Coding Agents.

## Commands

- `loom-author init [dir] --template <card-minimal|card-rpg|preset|extension-renderer>` — Scaffold a standard v3 project
- `loom-author lint <target...> [--strict] [--json]` — Static validation (anchors, macros, mounts, regex safety, state rules)
- `loom-author inspect [target] [--run <runId> --endpoint <url>] [--full] [--json]` — Low-context symbol index (offline) or run/build/log inspection (online)
- `loom-author preview --offline [target] [--cases <file.yaml>] [--input <text>] [--json]` — Zero-duplication offline activation & prompt preview
- `loom-author preview --matrix <file.yaml> --endpoint <url> [--keep] [--json]` — Online dynamic prompt matrix & Prompt Diff (runs real scripts, no LLM call)
- `loom-author test <scenario.yaml...> --endpoint <url> [--keep] [--chaos --preset <id>] [--json]` — Real-chain multi-turn scenario runner powered by Fake Provider
- `loom-author debug <status|pause|step|resume|abort|list> [debugRunId] --endpoint <url> [--json]` — Control Fake Provider debug checkpoints
- `loom-author dev [dir] --endpoint <url> [--bind-card <devCardId>] [--bind-extension <pkgId>]` — Non-destructive local dev watch & hot push
- `loom-author push --dev [dir] --endpoint <url>` — Single hot push to explicitly bound dev target
- `loom-author pack <dir> --out <file.zip|file.png> [--cover <cover.png>]` — Pack v3 ZIP/PNG with lossless `toolMounts`/`loreMounts`
- `loom-author ext pack <dir> --out <file.zip>` — Pack standalone extension package
- `loom-author unpack <file.json|file.zip|file.png> --out <dir>` — Lossless unpack to authoring directory

## Exit Codes

- `0`: Success
- `1`: Runtime or network/RPC error
- `2`: Invalid arguments, schema error, or `lint`/`test` assertion failure
- `3`: Sync conflict or extension `manifest.json` change requiring restart/rediscover

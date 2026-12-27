# LoomStudio Authoring CLI & v3 Creator Contract (AI / Coding Agent Reference)

This document is the authoritative contract for external Coding Agents and creators authoring LoomStudio character cards, presets, lorebooks, state schemas, and extensions via `@loom-studio/authoring-cli` (`loom-author`).

## 1. Non-Negotiable Architecture Guardrails

1. **Single-String Opening Contract**: Formal character card openings are strictly single-string Markdown files (`authoring/card/openings/*.md`, zero frontmatter). Multi-message `entries` / `role` opening formats are rejected.
2. **Formal Player Security Gate**: `adoptedSourceDigest` on formal player cards is never bypassed. Local dev script refresh (`refreshLoomScriptMount`) runs strictly against an explicitly bound local dev target (`.loom/dev-target.json` or scenario debug card).
3. **Dependency Isolation**: Host React is never shared with extensions and the host never runs `npm install`. Complex card sub-extensions build privately to `extensions/<name>/dist/` (configured via optional dev-only `loom.build.yaml`) and are transparently bundled as `.zip` entries inside `character.json`'s `extensionPackages`.
4. **No `tests/` Blacklist in `pack`**: `tests/` lives alongside `authoring/`. Packaging collects only explicit manifest/authoring whitelists.
5. **Single Observability Source of Truth**: CLI inspection and tests reuse `logs.list`, `application.observations.*`, `application.previewAgentTurn`, `application.states.*`, and `application.timeline.*`.

## 2. Standard v3 Authoring Directory Layout

```text
my-card/
├── manifest.json                 # Single source of truth for id, version, displayName, kind
├── loom.build.yaml               # Optional dev-only sub-extension build config (never packed)
├── authoring/
│   ├── card/
│   │   ├── card.yaml             # Omits id/version/displayName to inherit from manifest.json
│   │   └── openings/
│   │       └── 01-default.md     # Zero-header single-string opening
│   ├── lore/
│   │   ├── resource.yaml
│   │   ├── 010-world.md          # Flat frontmatter (defaults omitted)
│   │   └── 020-secret-plot.md
│   ├── state/
│   │   └── state.yaml            # Declarative state variables, min/max, initial values
│   └── rules/
│       └── 01-status-tag.yaml    # Regex rules/extractors (optional replacementFile: *.md)
├── extensions/                   # Optional complex card sub-extensions (private build -> dist/)
└── tests/
    ├── prompt-matrix.yaml        # Dynamic prompt truth table (preview --matrix)
    └── scenarios/
        └── 01-smoke.yaml         # Real-chain multi-turn Fake Provider scenarios (test)
```

### Ergonomic Authoring Sugar (Lossless Round-Trip)

- **Lore Flat Frontmatter**: Use top-level keys `anchor`, `trigger` (`always` | `keyword` | `regex` | `never`), `keywords`, `secondary`, `secondaryLogic`, `matchMode`, `caseSensitive`, `conditions`. Defaults (`enabled: true`, `trigger: always`, `matchMode: literal`, `caseSensitive: false`) are omitted on `unpack` and restored losslessly on compile.
- **Noise-Free `composition.xml`**: Default attributes `enabled="true"`, `category="preset"`, and `meta="preset.virtual"` are omitted on export and restored on compile.
- **Preset `toolMounts` & `loreMounts`**: `pack` and `unpack` preserve `host` / `package` / `external` `toolMounts` and `loreMounts` losslessly in `manifest.contributes.promptResources[]`. Standalone single-resource packs omit dangling `package`-scoped mounts and report them in `omittedMounts`.

## 3. CLI Commands & `--json` Protocol

All commands accept `--json` for single-line machine-readable JSON output and return structured exit codes:
- `0`: Success
- `1`: Runtime / network / Studio RPC error
- `2`: Validation error (invalid args, schema mismatch, `lint` error, `preview`/`test` assertion failure)
- `3`: Sync conflict or extension `manifest.json` hash change requiring restart/rediscover

### Offline Fast Loop (No Running Studio Needed)

- `loom-author init [dir] --template <card-minimal|card-rpg|preset|extension-renderer> [--id <id>] [--json]`
- `loom-author lint <target...> [--strict] [--json]`
  - Checks cross-file anchors/slots, macro references, Preset `toolMounts` declarations, `kind: "card"` top-level `bundledDependencies`/`modules` guard, Lore keyword shadowing & regex length/backtracking (`MAX_KEYWORD_REGEX_LENGTH = 256`), token budget warnings, and `state.yaml` initial/rule drift.
- `loom-author inspect [target] [--json]`
  - Returns low-context symbol index (manifest summary, macro symbol table, Lore index with IDs/keywords/estimated tokens/next numeric prefix, State key tree, tool mounts) without dumping full prompt bodies.
- `loom-author preview --offline [target] [--cases <file.yaml>] [--input <text>] [--json]`
  - Uses `@loom-studio/application-runtime/prompt-engine` directly for zero-duplication offline activation & prompt preview.
- `loom-author pack <dir> --out <file.zip|file.png> [--cover <cover.png>] [--json]`
- `loom-author import <dir|file.zip|file.png> --endpoint <url> [--bind-dev] [--cover <cover.png>] [--json]` — 自动打包（如传入卡片目录）并经会话认证直接导入本地运行的 Studio；加上 `--bind-dev` 会把新生成的 `cardId` 写入 `.loom/dev-target.json` 供后续 `dev` / `push --dev` 复用。
- `loom-author ext pack <dir> --out <file.zip> [--json]`
- `loom-author unpack <file.json|file.zip|file.png> --out <dir> [--json]`

### Online Dynamic Prompt, Real-Chain Scenario & Human-AI Debug Loop

- `loom-author preview --matrix <tests/prompt-matrix.yaml> --endpoint <url> [--keep] [--json]`
  - Runs `getStateSnapshot` -> `applyStateMutation` (auto-normalizes dot-paths like `flags.kv_secret` to RFC 6901 `/flags/kv_secret`) -> `application.previewAgentTurn` on an isolated debug timeline (runs real scripts, zero LLM tokens) and computes adjacent-case **Prompt Diff**.
- `loom-author test <tests/scenarios/*.yaml> --endpoint <url> [--keep] [--chaos --preset <id> [--card <id>]] [--json]`
  - Executes multi-turn real-chain scenarios against `official.fake` (streaming, native `tool_calls`, cross-turn `tool_result` verification, `observations.getBuild` Prompt Diff, `logs.list` error check).
  - `--keep` preserves the debug timeline and outputs a direct Studio UI URL (`/?target=<encoded_uri>`) for human renderer inspection.
  - `--chaos` runs built-in fault injection (mid-stream drop, unclosed tags, tool failure, abort).
- `loom-author debug <status|pause|step|resume|abort|list> [debugRunId] --endpoint <url> [--json]`
- `loom-author inspect --run <runId> --endpoint <url> [--full] [--json]` & `loom-author logs [--run <runId>] [--package <id>] [--level <lvl>] --endpoint <url> [--json]`
  - Pair with Studio UI's one-click **Copy `runId` / `timelineId`** button in Observability Workbench.
- `loom-author dev [dir] --endpoint <url> [--bind-card <devCardId>] [--bind-extension <pkgId>] [--module <id>]` / `loom-author push --dev`
  - Requires explicit `.loom/dev-target.json` binding (never overwrites formal cards), preserves live dev session state, refreshes script mounts only on `devCardId`, triggers `extensions.reloadModule` on JS-only changes, and exits `3` with guidance when `manifest.json` hash changes.

## 4. Creator GitHub Release CI

A ready-to-use GitHub Actions workflow template is bundled at `packages/authoring-cli/templates/github-release.yml`.

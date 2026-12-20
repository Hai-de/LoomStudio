# `@loom-studio/authoring-cli` (`loom-author`)

独立的多文件资源创作、宏/轻量状态编译与 v3 统一打包 CLI，面向重度作者与外部 Coding Agent（Claude Code / Cursor 等）。

## 子命令

### 离线命令（无需启动 Studio Server）

- `loom-author check <directory...> [--json]`
  校验多文件源码目录（`resource.yaml`、`composition.xml`、Frontmatter `.md`、`macros.yaml` + 纯文本 `macros/*.md`）结构与 Schema。
- `loom-author build <directory> --out <file.json> [--json]`
  将 Preset / Lore 多文件源码编译为标准单文件 `loom.promptResource` v2 JSON（扩展挂载项 `loreMounts` / `toolMounts` 不写入单文件 JSON，仅在输出摘要中提示）。
- `loom-author pack <directory> --out <file.zip|file.png> [--id <packageId>] [--version <semver>] [--display-name <name>] [--cover <cover.png>] [--json]`
  将 Preset / Lore 多文件源码直接打包为标准 `manifestVersion: 3` 统一包（ZIP，或配合 `--cover <cover.png>` 生成 PNG 载体）。
- `loom-author unpack <file.json|file.zip|file.png> --out <directory> [--id <resourceId>] [--resource <contributionId>] [--json]`
  自动识别单文件 `loom.promptResource` v2 JSON 或 v3 统一包（ZIP / PNG），一次性解包为多文件源码目录（含自动分流的 `macros.yaml` + `macros/*.md`）；目标目录必须为空。
- `loom-author state-check <state.yaml...> [--json]`
  校验轻量角色卡状态源码文件（`initial` + 可选 `rules` + 可选 `entities`）。
- `loom-author state-build <state.yaml> --out <file.json> [--json]`
  将 `state.yaml` 编译为标准 `stateTemplates`、`timelineStateBindings` 与可选实体声明 JSON。
- `loom-author state-unpack <compiled.json> --out <state.yaml> [--json]`
  将已编译的状态 JSON 反编译回可读的轻量 `state.yaml`（目标文件若已存在则拒绝覆盖）。

### 热预览同步命令（连接运行中的 Studio Server）

- `loom-author export <directory> --resource <ID> --endpoint <url> [--json]`
- `loom-author diff <directory...> [--endpoint <url>] [--json]`
- `loom-author apply <directory...> [--endpoint <url>] [--create] [--json]`
- `loom-author watch <directory...> [--endpoint <url>] [--json]`

在仓库根目录也可以直接通过 `pnpm run resource:author -- <command> ...` 调用。

## 退出码约定

- `0`：执行成功（含 `--help`）
- `1`：运行时或网络/IO 错误
- `2`：参数错误、结构/Schema 校验失败、非法 JSON/Manifest、目标目录非空或目标文件已存在
- `3`：热同步版本冲突（`409` / snapshot stale）

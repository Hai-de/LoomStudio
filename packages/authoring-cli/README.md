# `@loom-studio/authoring-cli` (`loom-author`)

独立的多文件资源创作与离线编译 CLI，面向重度作者与外部 Coding Agent（Claude Code / Cursor 等）。

## 子命令

### 离线命令（无需启动 Studio Server）

- `loom-author check <directory...> [--json]`
  校验多文件源码目录（`resource.yaml`、`composition.xml`、Frontmatter `.md`）结构与 Schema。
- `loom-author build <directory> --out <file.json> [--json]`
  将 Preset / Lore 多文件源码编译为标准单文件 `loom.promptResource` v2 JSON（扩展挂载项 `loreMounts` / `toolMounts` 不写入单文件 JSON，仅在输出摘要中提示）。
- `loom-author unpack <file.json> --out <directory> [--id <resourceId>] [--json]`
  将单文件 `loom.promptResource` v2 JSON（Preset / Lore）一次性解包为多文件源码目录；目标目录必须为空。

### 热预览同步命令（连接运行中的 Studio Server）

- `loom-author export <directory> --resource <ID> --endpoint <url> [--json]`
- `loom-author diff <directory...> [--endpoint <url>] [--json]`
- `loom-author apply <directory...> [--endpoint <url>] [--create] [--json]`
- `loom-author watch <directory...> [--endpoint <url>] [--json]`

在仓库根目录也可以直接通过 `pnpm run resource:author -- <command> ...` 调用。

## 退出码约定

- `0`：执行成功（含 `--help`）
- `1`：运行时或网络/IO 错误
- `2`：参数错误、结构/Schema 校验失败、非法 JSON 或目标目录非空
- `3`：热同步版本冲突（`409` / snapshot stale）

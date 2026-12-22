<p align="center">
  <img src="assets/brand/archive-management-banner.png" alt="Archive Management: local-first archived-chat center for DeepSeek Harness" width="100%">
</p>

<div align="center">

<h1>Archive Management</h1>

<p><strong>Find past DSH chats, manage archives, and keep ZIP backups.</strong></p>
<p><code>dsh-archived-chats</code></p>

<p><a href="README.md">简体中文</a> · <strong>English</strong> · <a href="README.ja.md">日本語</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.de.md">Deutsch</a> · <a href="README.ru.md">Русский</a> · <a href="README.pt-BR.md">Português (Brasil)</a></p>

<p><a href="CHANGELOG.md">Changelog</a> · <a href="LICENSE">MIT License</a></p>

<p>
  <a href="https://www.npmjs.com/package/dsh-archived-chats"><img alt="npm version" src="https://img.shields.io/npm/v/dsh-archived-chats?style=flat&amp;label=npm%20version"></a>
  <a href="#compatibility"><img alt="DSH >=0.1.0-rc.7" src="https://img.shields.io/badge/DSH-%3E%3D0.1.0--rc.7-2563eb?style=flat"></a>
  <a href="https://www.npmjs.com/package/dsh-archived-chats"><img alt="npm downloads in the last 18 months" title="npm downloads in the last 18 months" src="https://img.shields.io/npm/d18m/dsh-archived-chats?style=flat&amp;label=npm%20downloads"></a>
  <a href="LICENSE"><img alt="License · MIT" src="https://img.shields.io/badge/License-MIT-2ea44f?style=flat"></a>
  <a href="https://dsh-insights.com/p/Ultroncn/dsh-archived-chats/"><img alt="DSH Insights" src="https://dsh-insights.com/badge/Ultroncn/dsh-archived-chats.svg"></a>
</p>

<p><a href="https://awesome-dsh-plugin.com/p/Ultroncn/dsh-archived-chats/">Plugin market</a> · <a href="https://www.npmjs.com/package/dsh-archived-chats">npm</a> · <a href="https://github.com/Ultroncn/dsh-archived-chats/releases">Releases</a> · <a href="https://github.com/Ultroncn/dsh-archived-chats/discussions">Discussions</a> · <a href="https://github.com/Ultroncn/dsh-archived-chats/security/advisories/new">Private security report</a></p>

</div>

> Archive Management is a community-maintained DeepSeek Harness plugin, not an official DeepSeek AI product.

Archive Management adds conversation search, organization and backups to DeepSeek Harness. Find a past solution, preview its context, archive by workspace, or save a ZIP before deleting a chat.

- **Deep search:** search titles, message bodies and tool results within Archived or Unarchived, plus tags and notes in Archived; results show the matching turn in context with a direct link to jump there.
- **Organize chats:** manage Archived and Unarchived, including workspace groups, ungrouped chats, bulk actions, tags and notes.
- **Portable backups:** export and import JSON + Markdown ZIPs; imports preview before writing and skip existing IDs to avoid overwrites.
- **Conversation lineage:** read-only Origins & Branches view traces sources, forks and subagent relationships across all workspaces, including archived and unarchived chats.

<!-- Demo slot · recording pending: assets/demo/quick-recall.gif (spec and shot list in assets/demo/README.md)
<p align="center">
  <img src="assets/demo/quick-recall.gif" alt="Search archived chats, locate matching messages, and read their context in a read-only preview." width="100%">
</p>
-->

> This document describes version 2.0.14. Previous recovery features are removed, with explicit retries for permanent-deletion tasks.

## Install and open

Find `dsh-archived-chats` in the DSH plugin market, verify author **Ultroncn**, and install. Follow the host's restart prompt, then open **Settings → Archive Management** (Chinese: **设置 → 归档管理**).

On Desktop, install and manage the plugin in the app. Desktop and Web share UI components and keep separate plugin profiles. The `web` commands below are examples for a Web profile.

Alternatively, use the CLI. `web` is an example profile; replace it with your running DSH profile and use the same profile for updates and removal:

```sh
dsh plugin --profile web add dsh-archived-chats@latest
```

If installation reports `ERR_PNPM_ADDING_TO_ROOT`, add `-w` after `add`. To update:

```sh
dsh plugin --profile web update dsh-archived-chats
```

## First task

1. Open **Unarchived**, click a chat title to preview it, then archive the chat you want to keep. Blank new chats are excluded; running chats require explicit **Stop and archive** confirmation.
2. Search **Archived**, open a title or matching snippet, and edit tags and notes from the preview.
3. Choose **Select**, check chats, and choose **Export selected**; narrow layouts place this action in the three-dot menu. Verify the ZIP in browser downloads.
4. **Unarchive** to continue chatting. Before deleting, decide whether to keep a backup: deletion is permanent and cannot be undone.

Deletion covers the exclusive session directories and corresponding records of selected chats and their subagent descendants. Project files, shared attachments outside session directories, and independent backups are retained. See [deletion scope and retries](docs/USER_GUIDE.md#permanent-deletion-and-retries).

## Pages and capabilities

| Page | Purpose |
| --- | --- |
| Archived | Search, filter, preview, tags and notes, import/export, unarchive and confirmed permanent deletion. |
| Unarchived | Workspace and ungrouped chats, scoped search, preview, archive and confirmed permanent deletion. |
| Origins & Branches | Read-only sources, forks and subagents across all workspaces and archive states. |
| About | Automatic update checks, host and local-checkout detection, copyable installation details, host-supported updates. |

Content search starts at two characters and scans the selected scope in batches, showing progress, matches and failures; it supports Stop and Retry. See the [user guide](docs/USER_GUIDE.md) for scope, long-log limits and detailed operations.

Archived searches archived chats; Unarchived searches unarchived chats. Both support body search and anchored previews. Bulk archive shares the list’s hidden-session exclusions.

## Archive and delete

**Archive organizes; Delete permanently removes.** Archive and unarchive use official Host operations. Row deletion, selected deletion, workspace Delete all and global Delete all require confirmation. Workspace deletion never deletes project directories. Search and filters do not narrow workspace or global bulk actions.


## Backups and data boundaries

| Format | Contents | Use |
| --- | --- | --- |
| Conversation backup ZIP | JSON, Markdown, tags, notes and attachment references; no attachment bytes or automatic descendant bundling. | Preview with Import backup, then restore; existing IDs are skipped. |

Successful exports are validated against the same format and budgets as import before the download starts. A download-started notice does not confirm the file was saved; check browser downloads.

## Upgrading from older releases

Installing an older release can restore its earlier cleanup rules. Before downgrading, keep a full data backup and check pending tasks and format compatibility.

## Compatibility

On DSH `0.3.0-rc.1`, archive rows and the lineage graph identify side conversations and rewinds. After ZIP restore, the plugin can read titles from the Host cache and sort chats by their last user prompt.

Desktop uses the Host’s settings icon slot, user message bubbles and controls when available. Earlier Hosts without the icon slot keep their default icon. When the Host enables experimental script and style isolation, the preview uses its document portal. Scrolling updates the timeline highlight without rebuilding message rows. Escape dismisses one dialog at a time.

The default JSONL backend covers archive/unarchive, ZIP export/restore, permanent deletion and failure rollback. `0.2.3-alpha.2` and `0.3.0-rc.1` require Node.js `^24.22.3 || >=26.13.1`. The optional SQLite backend is tested for inventory, preview, archive/unarchive and ZIP export. The Host has no rollback-safe import or per-session deletion API for this shared store, so the plugin refuses ZIP restore and permanent deletion while preserving existing data and backups. Native tests use real persistence components with simulated workspace/routes; they are not a full Web UI acceptance test.

For 2.0.8, isolated synthetic chats also passed manual Web acceptance on macOS with official DSH `0.2.2-rc.5` and `0.2.3-alpha.2`: search and previews, workspace bulk archive, tags and notes across refresh, ZIP downloads, deletion followed by ZIP restore, unarchive and lineage graphs. The alpha.2 check also covered narrow-screen previews and export controls. This does not cover full Windows/Linux desktop interactions.

The declared range is DSH `>=0.1.0-rc.7 || 0.2.3-alpha.2 || 0.3.0-rc.1`; features still depend on Host capabilities. Native integration tests cover official `0.1.7-rc.2`, `0.2.1-rc.2`, `0.2.1-rc.5`, `0.2.2-rc.1`, `0.2.2-rc.2`, `0.2.2-rc.3`, `0.2.2-rc.5`, `0.2.3-alpha.2` and `0.3.0-rc.1` backends; CI runs the Host matrix on macOS, Windows and Linux.

Archive, unarchive and inventory use official capabilities. Permanent deletion coordinates Host session lifecycle and storage locations rather than calling one unified public deletion API. See [compatibility and limits](docs/USER_GUIDE.md#compatibility-and-limits).

## Screenshots

<details>
<summary>View screenshots</summary>

Screenshots use demonstration conversations in an isolated official Host.

### 1. Archived chats by workspace

![Archived chats by workspace](assets/screenshots/preview-01.png)

### 2. Read-only conversation preview

![Read-only conversation preview](assets/screenshots/preview-02.png)

### 3. Content search and matching snippets

![Content search and matching snippets](assets/screenshots/preview-03.png)

### 4. Unarchived conversations

![Unarchived conversations](assets/screenshots/preview-04.png)

### 5. Bulk archive confirmation

![Bulk archive confirmation](assets/screenshots/preview-05.png)

### 6. Origins & branches list

![Origins & branches list](assets/screenshots/preview-06.png)

### 7. Conversation lineage graph

![Conversation lineage graph](assets/screenshots/preview-07.png)

### 8. About and updates

![About and updates](assets/screenshots/preview-08.png)

</details>

## Documentation and feedback

[User guide](docs/USER_GUIDE.md) · [Architecture](docs/ARCHITECTURE.en.md) · [Changelog](CHANGELOG.md) · [Support](SUPPORT.md) · [Contributing](CONTRIBUTING.md)

Use [Discussions](https://github.com/Ultroncn/dsh-archived-chats/discussions) for questions and suggestions. Bug reports should include plugin and DSH versions, minimal reproduction steps and redacted errors. Report security issues [privately](SECURITY.md). If this helped you find past work, consider [giving the project a Star](https://github.com/Ultroncn/dsh-archived-chats).

## Development and validation

[![CI](https://img.shields.io/github/actions/workflow/status/Ultroncn/dsh-archived-chats/ci.yml?branch=main&style=flat&label=CI)](https://github.com/Ultroncn/dsh-archived-chats/actions/workflows/ci.yml) [![Node.js 18 | 24](https://img.shields.io/badge/Node.js-18%20%7C%2024-339933?style=flat&logo=nodedotjs&logoColor=white)](https://github.com/Ultroncn/dsh-archived-chats/actions/workflows/ci.yml)

Use Node.js 24.22.3 for the complete native matrix, including the alpha Host.

```sh
npm ci
npm test
npm ci --prefix test/fixtures/native-host --ignore-scripts --include=optional
node scripts/run-native-integration.mjs
npm ci --prefix test/fixtures/native-host-0.2.1-rc.2 --ignore-scripts --include=optional
node scripts/run-native-integration.mjs --fixture-root test/fixtures/native-host-0.2.1-rc.2
npm ci --prefix test/fixtures/native-host-0.2.1-rc.5 --ignore-scripts --include=optional
node scripts/run-native-integration.mjs --fixture-root test/fixtures/native-host-0.2.1-rc.5
npm install --prefix test/fixtures/native-host-0.2.2-rc.1 --ignore-scripts --include=optional --package-lock=true
node scripts/run-native-integration.mjs --fixture-root test/fixtures/native-host-0.2.2-rc.1
npm ci --prefix test/fixtures/native-host-0.2.2-rc.3 --ignore-scripts --include=optional
node scripts/run-native-integration.mjs --fixture-root test/fixtures/native-host-0.2.2-rc.3
npm ci --prefix test/fixtures/native-host-0.2.2-rc.2 --ignore-scripts --include=optional
node scripts/run-native-integration.mjs --fixture-root test/fixtures/native-host-0.2.2-rc.2
npm ci --prefix test/fixtures/native-host-0.2.2-rc.5 --ignore-scripts --include=optional
node scripts/run-native-integration.mjs --fixture-root test/fixtures/native-host-0.2.2-rc.5
npm ci --prefix test/fixtures/native-host-0.2.3-alpha.2 --ignore-scripts --include=optional
node scripts/run-native-integration.mjs --fixture-root test/fixtures/native-host-0.2.3-alpha.2
node scripts/run-native-integration.mjs --fixture-root test/fixtures/native-host-0.2.3-alpha.2 --test-file test/sqlite-host.test.mjs --expected-tests 4
npm ci --prefix test/fixtures/native-host-0.3.0-rc.1 --ignore-scripts --include=optional
node scripts/run-native-integration.mjs --fixture-root test/fixtures/native-host-0.3.0-rc.1
node scripts/run-native-integration.mjs --fixture-root test/fixtures/native-host-0.3.0-rc.1 --test-file test/sqlite-host.test.mjs --expected-tests 4
npm ci --prefix test/fixtures/client-host-0.2.2-rc.5 --ignore-scripts --include=optional
node scripts/check-client-host.mjs --fixture-root test/fixtures/client-host-0.2.2-rc.5
npm ci --prefix test/fixtures/client-host-0.2.3-alpha.2 --ignore-scripts --include=optional
node scripts/check-client-host.mjs --fixture-root test/fixtures/client-host-0.2.3-alpha.2
npm ci --prefix test/fixtures/client-host-0.3.0-rc.1 --ignore-scripts --include=optional
node scripts/check-client-host.mjs --fixture-root test/fixtures/client-host-0.3.0-rc.1
npm pack --dry-run --json
```

Native checks use isolated temporary data. All cases must run without skips, including eleven JSONL cases on `0.3.0-rc.1` and nine on each earlier Host. Read the [contribution guide](CONTRIBUTING.md) in full before contributing.

## Uninstall

```sh
dsh plugin --profile web remove dsh-archived-chats
```

Removing the package preserves plugin data and does not permanently purge chats. See [local data and uninstall](docs/USER_GUIDE.md#local-data-and-uninstall).

## Deletion failures

Failed permanent deletions show an error and retain internal state for incomplete operations. Current functionality removes previous recovery and protection-snapshot actions while carrying forward committed deletion tasks.


A chat without a working directory remains in Archived until the official main list can reach it.

[MIT License](LICENSE)

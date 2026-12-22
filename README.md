<p align="center">
  <img src="public/synabun.png" alt="SynaBun logo" width="120" height="27" />
</p>

<h1 align="center">SynaBun</h1>

<p align="center">
  <strong>The agent harness for every coding agent.</strong><br />
  SynaBun is a free, local-first AI coding agent harness for Claude Code, Codex CLI, OpenCode and Antigravity, with persistent memory over MCP. One assistant plans and routes the work to supervised workers that run side by side, and multi-agent teams work in isolated git worktrees. A browser, computer use, loops, skills and style guides come with it. Local, SQLite, no cloud.
</p>

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/claude-code-skin.png" />
    <img src="docs/screenshots/slideshow.gif" alt="Animated tour of the SynaBun workspace: a Claude Code sidepanel and terminal, the AI connections settings, Agents Studio, Automation Studio, the terminal and code editor, and the 3D memory map" width="100%" />
  </picture>
</p>
<p align="center">
  Agent sidepanel and terminal → AI connections → Agents Studio → Automation Studio → Terminal &amp; editor → Memory map · <a href="#screenshots">Static screenshots</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/synabun"><img src="https://img.shields.io/npm/v/synabun?color=cb3837&logo=npm&logoColor=white" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/synabun"><img src="https://img.shields.io/npm/dm/synabun?color=cb3837&logo=npm&logoColor=white" alt="npm downloads" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/npm/l/synabun?color=blue" alt="license" /></a>
  <a href="https://github.com/danilokhury/Synabun/actions/workflows/ci.yml"><img src="https://github.com/danilokhury/Synabun/actions/workflows/ci.yml/badge.svg" alt="CI build status" /></a>
  <a href="https://discord.gg/x6yWqE9GZP"><img src="https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&logoColor=white" alt="Discord" /></a>
  <a href="https://x.com/SynabunAI"><img src="https://img.shields.io/badge/Follow-%40SynabunAI-000000?logo=x&logoColor=white" alt="X / Twitter" /></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=nodedotjs&logoColor=white" alt="Node.js 22+" />
  <img src="https://img.shields.io/badge/MCP-Protocol-8B5CF6" alt="MCP Protocol" />
  <img src="https://img.shields.io/badge/SQLite-Database-003B57?logo=sqlite&logoColor=white" alt="SQLite" />
</p>

<p align="center">
  <a href="https://glama.ai/mcp/servers/danilokhury/Synabun"><img src="https://glama.ai/mcp/servers/danilokhury/Synabun/badges/score.svg" alt="danilokhury/Synabun MCP server" /></a>
</p>

<p align="center">
  <a href="https://synabun.ai">synabun.ai</a> · <a href="https://synabun.ai/docs">SynaBun documentation</a> · <a href="https://synabun.ai/blog">Development blog</a> · <a href="https://synabun.ai/compare">Compare AI memory tools</a> · <a href="https://synabun.ai/changelog">Release changelog</a>
</p>

---

## What SynaBun is

<img src="docs/banners/what-synabun-is.svg" alt="What SynaBun is" width="100%" />

SynaBun is an **agent harness**: the layer that sits around your coding agents so they can do real work together, safely, and leave a record you can trust. It is not tied to one model or one vendor. You bring the agents you already use, and SynaBun gives them a shared home:

- **One Assistant that plans and routes.** You describe the work. The Assistant classifies it, proposes which provider and model should do it (you approve on a route card, or let it decide), and starts workers. See [The SynaBun Agent (ADE)](#the-synabun-agent-ade).
- **Workers on any provider.** Claude Code, Codex, OpenCode (and, through it, many other model providers) and Antigravity all run as supervised, autonomous workers, in parallel, each in its own sidepanel.
- **Teams in isolated git worktrees.** One task with file-disjoint parts can fan out to several workers, each on its own branch. Teams are off at the default Solo density; raise Agent density to Pair, Team or Swarm to enable them. SynaBun joins their work, runs the team's test command on the result and lands it only when that passed, unless you explicitly override. See [Teams in the Agents guide](https://synabun.ai/docs).
- **Hands and eyes.** A real browser with persistent profiles, computer use on macOS and Windows, Discord, Google Search Console and YouTube Studio automation.
- **Loops, schedules and skills.** Recurring work on any of the four CLIs, a reviewed library of skills, and a per-project style guide every agent reads before UI or copy work.
- **Memory, built in.** Every agent, and every connected MCP client, can recall what the project already decided. It is one capability of the harness, not the whole of it: it is what makes the next session start where the last one ended. See [Memory](#memory).

Everything runs on your machine. No cloud account, no API key for SynaBun itself, no Docker.

### Quick facts

| Fact | Value |
|---|---|
| **What it is** | An agent harness (Agent Development Environment) for AI coding agents, with a built-in MCP memory server |
| **Supported providers** | Claude Code, Codex, OpenCode and Antigravity as workers; any MCP client (Cursor, Windsurf and others) for memory and SynaBun tools |
| **Install** | `npm install -g synabun`, then `synabun` (see [Quick Start](#quick-start)) |
| **Runtime** | Node.js 22.5+ (for built-in `node:sqlite`) |
| **Default port** | `3344` for the Neural Interface at `localhost:3344` (change it with `NEURAL_PORT`) |
| **Data location** | `~/.synabun` (`%APPDATA%\synabun` on Windows, or `SYNABUN_DATA_HOME`); memories in `~/.synabun/mcp-data/memory.db` |
| **Storage and embeddings** | Local SQLite with local embeddings (Transformers.js `all-MiniLM-L6-v2`) |
| **License** | [Apache License 2.0](./LICENSE) |
| **Cost** | Free; each provider keeps its own sign-in and billing (see [Cost](#cost)) |
| **Website** | [synabun.ai](https://synabun.ai) |

## Screenshots

<img src="docs/banners/screenshots.svg" alt="Screenshots" width="100%" />

<table>
<tr>
<td align="center" width="50%">
<strong>Agent sidepanel and terminal</strong><br><br>
<img src="docs/screenshots/claude-code-skin.png" alt="A Claude Code sidepanel with tool cards and a context gauge, next to a Claude Code terminal inside the Neural Interface" width="100%" />
<br><em>The same sidepanel the Assistant dispatches its Claude Code workers into, next to a live terminal</em>
</td>
<td align="center" width="50%">
<strong>Every provider, one place</strong><br><br>
<img src="docs/screenshots/ai-connections.png" alt="Settings, AI connections: Claude, Gemini, Codex and OpenCode with their connection state and the SynaBun rules version" width="100%" />
<br><em>Connect Claude, Codex, OpenCode and Gemini/Antigravity, and keep each one's SynaBun rules current</em>
</td>
</tr>
<tr>
<td align="center" width="50%">
<strong>Agents Studio</strong><br><br>
<img src="docs/screenshots/agents-studio.png" alt="Agents Studio: create an agent from blank, from a template, from an imported file or by describing it to the Assistant" width="100%" />
<br><em>Named, reviewed workers with a role, a model, tools and limits. Shown here in Brazilian Portuguese; the app ships in English and pt-BR</em>
</td>
<td align="center" width="50%">
<strong>Automation Studio</strong><br><br>
<img src="docs/screenshots/automation-studio.png" alt="Automation Studio with template folders and the launch dialog for a loop" width="100%" />
<br><em>Loops and schedules: set a task, pick the CLI and model, and let it run</em>
</td>
</tr>
<tr>
<td align="center" width="50%">
<strong>Terminal &amp; editor</strong><br><br>
<img src="docs/screenshots/terminal-editor.png" alt="Claude Code running in the embedded terminal of the Neural Interface, beside the built-in code editor" width="100%" />
<br><em>Embedded terminals and a code editor; file links from any agent open here</em>
</td>
<td align="center" width="50%">
<strong>The memory map</strong><br><br>
<img src="docs/screenshots/neural-interface.png" alt="SynaBun 3D memory map: memory categories drawn as islands, with semantically similar memories placed side by side" width="100%" />
<br><em>Memory, one capability of the harness: categories as islands, similar memories side by side</em>
</td>
</tr>
</table>

To take your own captures of the real UI without exposing your data, open the app with `?showcase=1&lang=en` (see [Showcase mode](#showcase-mode)).

## Works with your agents

<img src="docs/banners/works-with-your-agents.svg" alt="Works with your agents" width="100%" />

| Provider | As a worker | Sidepanel | Loops and schedules | Memory and SynaBun tools over MCP |
|----------|:-----------:|:---------:|:-------------------:|:---------------------------------:|
| **Claude Code** | ✅ | ✅ | ✅ | ✅ |
| **Codex** | ✅ | ✅ | ✅ | ✅ |
| **OpenCode** (and the model providers it connects) | ✅ | ✅ | ✅ | ✅ |
| **Antigravity** | ✅ | ✅ | ✅ | ✅ |
| **Cursor, Windsurf and any other MCP client** | not dispatched | not applicable | not applicable | ✅ |

Models, efforts and accounts come from each provider's own catalog, so a model that is not signed in, cannot see images or cannot generate the medium you asked for is never proposed. Each provider keeps its own sign-in; SynaBun does not proxy or resell model access. Maritaca AI's Sabiá models have a chat panel of their own (not a coding worker). How work is handed to these providers is in [How a request flows](#how-a-request-flows); connecting another MCP client is in [Use it from any MCP client](#use-it-from-any-mcp-client-synabun-mcp).

## How a request flows

<img src="docs/banners/how-a-request-flows.svg" alt="How a request flows" width="100%" />

```
 you ──► Assistant ──► route card ──► workers ──► result ──► you
          plan          pick model     Claude Code   parsed      approve, steer
          clarify       and provider   Codex         summary,    or land
          route                        OpenCode      changes,
                                       Antigravity   usage
                          │
                          └─► Team: file-disjoint slices, one git worktree each
                              → joined on an integration branch → your tests run
                              → landed on your branch only if they pass
```

1. **Plan and route.** The Assistant classifies the task (code, design, research, browser, image or video creation…) and proposes one to three model choices with a confidence. *Always ask* shows a **route card** for you to pick, *ask when unsure* shows it below a confidence threshold, *never ask* takes the top proposal.
2. **Dispatch.** Workers start as real sessions in the matching sidepanel, with a provider, model, effort, account, project, tool list, permission policy and budget. Independent parts run in parallel.
3. **Supervise.** The Agents dock lists every run with Focus, Stop and Read. Permissions, questions and sign-in walls surface as cards in the conversation. Usage is accounted exactly, per model and per session.
4. **Land.** Teams join their slices on an integration branch, run the team's test command on exactly that commit and land on your branch only after it passes, unless you explicitly override.

## The SynaBun Agent (ADE)

<img src="docs/banners/the-synabun-agent.svg" alt="The SynaBun Agent (ADE)" width="100%" />

The Assistant is the agent that runs the harness. Open it with `a` (or **Apps → Assistant**); it sits in the bottom command area, docked or floating like a terminal tab. It is one conversation with one brain (Claude Code, Codex, OpenCode or Antigravity: you pick the model, effort, account, project and permission mode in its chip row), and everything below is what it does with a request. The full reference is [the documentation](https://synabun.ai/docs).

**Plan and route.** A request that needs real work does not run in the Assistant's own context. It calls `agent_route`, which classifies the task (code, complex, design, image or video creation, browser, research…) and proposes one to three model choices with a confidence. The session's route mode decides what happens next: *always ask* shows a **route card** in the conversation (the proposals, their price tier, vision and output capabilities, and your pick), *ask when unsure* shows it only below a confidence threshold, *never ask* takes the top proposal. A materially ambiguous request gets `agent_clarify` first: one to three questions whose answers become part of every worker's brief. The model catalog behind the card is the same list each provider's own panel selector reads, so a model that is not signed in, cannot see or cannot generate the medium is never proposed.

**Dispatch workers and fan out.** `agent_dispatch` starts one autonomous worker run: a provider, model, effort, account, project, SynaBun tool list, permission policy, capability and budget. The worker runs as a real session in the matching sidepanel, without stealing focus, with the task as its brief and the user's memories recalled for it. Independent parts of a request fan out to several workers at once (a research worker on one model, a build worker on another, a review worker afterwards); `agent_wait` is the barrier that blocks until runs go idle, finish or need a decision, and `agent_send` steers a running worker or answers its question. A worker's capability is enforced, not just stated: `workspace` writes inside the project and its scratch folder only, `read-only` writes nothing and runs read-only commands, and every refusal is a note on the run.

**Teams.** One task whose parts touch different files can go to several workers at once (`agent_team`, sized by the session's Agent density: Solo 1, Pair 2, Team 4, Swarm 6). Teams are off at the default Solo density; only you can raise it. Each slice gets its own git worktree and branch cut from one pinned commit, so no worker touches your checkout. SynaBun joins finished slices on an integration branch, runs the team's test command on that exact commit (a code team needs one, or it cannot land), sends conflicts and failures back to the slice's worker, and lands by fast-forward on the recorded base branch only after the tests pass on that commit, unless you explicitly override in Agents Studio. Research and review teams are read-only: they use worktrees but have no integration, test gate or landing. See [Agents](https://synabun.ai/docs).

**Track every run live.** Each worker ends with a parsed `## Result` block (status, summary, changes, follow-ups, a question when it needs you). The Agents dock lists every run with **Focus**, **Stop** and **Read**; `agent_list` and `agent_status` give the same board to the brain. Usage is accounted exactly, per model and per session, in the panel's gauge and through `agent_usage`; a run with a budget stops at it. When a worker reports done, SynaBun's judgment layer checks the claim against the commands and tool results it exposed, and the brain verifies before it tells you something is finished. Runs that need a human (a permission, a question, a sign-in wall in the browser) surface as cards in the conversation and as pills in the panel.

**Named agents.** [Agents Studio](https://synabun.ai/docs) holds reviewed agent definitions: a role, a provider and model, tools, MCP servers and limits. The Assistant can draft one from a description (`agent_definition` is Assistant-only; workers cannot use it), but nothing runs until you approve it.

**The sidepanels are the worker's room.** Four dedicated sidepanels (Claude Code, Codex, OpenCode and Antigravity) share one visual language: tool cards, permission cards, a context gauge, a session menu with project and branch, Multi-CLI Resume and the Agents drawer with per-agent abort. The Assistant dispatches into them; you can open one yourself for a direct conversation, resume any past session across CLIs, or take a dispatched run over by hand. File links in any panel open in the code editor, and a worker that needs the browser gets its own tab in the SynaBun browser.

**Remember.** Every turn of the Assistant recalls SynaBun memories for the project, and completed work is remembered: the brain's turns, each worker's result and what you taught it along the way. The next session, and every other connected tool, starts from that record. A greeting on return summarizes what happened in the project since you left.

## Features

<img src="docs/banners/features.svg" alt="Features" width="100%" />

### Agent harness

- **[Assistant](https://synabun.ai/docs) with route cards**: plan, clarify, route and dispatch from one conversation; you choose the model per task or let it decide
- **Four providers as workers**: Claude Code, Codex, OpenCode and Antigravity, in parallel, with per-run model, effort, account, budget and permission policy
- **[Teams](https://synabun.ai/docs)**: file-disjoint slices in isolated git worktrees, integrated and tested before landing (code teams; off at the default Solo density)
- **Live run board**: Focus, Stop and Read for every run; exact token and dollar accounting; judgment checks on "done" claims
- **[Multi-CLI Sidepanels](https://synabun.ai/blog/skinning-claude-code)**: per-agent abort, tool activity docks, permission cards, TODO drawer, context gauge, session menu, new-session modal with project and branch selection, and Multi-CLI Resume with a provider picker
- **[Agents Studio](https://synabun.ai/docs)**: named, reviewed agent definitions you approve before anything runs
- **Skills Studio**: a managed skill library for all four runtimes: drafted by agents, reviewed by you, installed per runtime
- **Style Guide**: a per-project `DESIGN.md` and design tokens every agent reads before UI, copy or image work
- **Universal MCP Management**: smart-paste add form, one MCP server synced across Claude Code / Codex / Antigravity / OpenCode, a centralized env vault with masking, one-click install from GitHub
- **Claude Code Hooks**: 10 handlers across 9 lifecycle events

### Workspace

- **[Neural Interface](#neural-interface)**: the app at `localhost:3344`, with the Assistant, sidepanels, file explorer, code editor, terminals, whiteboard and Settings, over a [REST API](https://synabun.ai/docs)
- **SynaBun browser**: Playwright with persistent profiles and 41 tools, including social extractors, with `browser_cheatsheet`, snapshot modes and selector auto-heal
- **Computer use**: autonomous desktop control on macOS and Windows, bounded by an app blocklist, protected windows and stop controls
- **Integrations**: Discord, Google Search Console, YouTube Studio, shopping comparison, a WhatsApp link and a Video Studio

### Automation

- **Automation Studio**: visual template editor with folders, per-template launch defaults (CLI, model, effort, tools) and first-class support for all four CLIs
- **Loops and schedules**: run on a timer or in a loop, with a kill switch and a budget
- **YouTube Trailer Autopilot**: discover, download and publish game trailers through YouTube Studio

### Memory

Memory is built in and shared by every agent and MCP client. It is what lets a worker start with the project's history instead of from zero. See [Memory](#memory) for the details.

- **Semantic search**: find memories by meaning with cosine similarity, over [local embeddings](https://synabun.ai/blog/all-minilm-l6-v2-mcp-vector-memory) (Transformers.js `all-MiniLM-L6-v2`, no API key)
- **Recall profiles**: Quick, Balanced, Deep and Custom, with server-side defaults
- **Multi-project**: one store serves all projects, with project boost and time decay (90-day half-life)
- **User-defined categories**: hierarchical, with routing descriptions agents read on every `remember`
- **The 3D memory map**, trash and restore, memory sync (stale-file detection), backup and restore, and the OpenClaw bridge
- **Hybrid Resume Search**: FTS5 and semantic search across saved sessions

## Memory

<img src="docs/banners/memory.svg" alt="Memory" width="100%" />

Every agent in the harness can `remember` and `recall`, and so can any MCP client you connect (Cursor, Windsurf, or a CLI SynaBun does not dispatch). Memories live in a [local SQLite database](https://synabun.ai/blog/self-hosted-ai-memory-vs-cloud) with local embeddings: no external services, no API keys, no Docker. The memory tools, categories, importance scale and recall profiles are documented in [Usage](#usage), [Memory Categories](#memory-categories) and [How It Works](#how-it-works) below, and in depth in the [Usage Guide](https://synabun.ai/docs). You can run SynaBun purely as a memory MCP server (`synabun mcp`), but the harness is what the rest of this page is about.

## Table of Contents

- [What SynaBun is](#what-synabun-is)
  - [Quick facts](#quick-facts)
- [Screenshots](#screenshots)
- [Works with your agents](#works-with-your-agents)
- [How a request flows](#how-a-request-flows)
- [The SynaBun Agent (ADE)](#the-synabun-agent-ade)
- [Features](#features)
- [Memory](#memory)
- [Documentation](#documentation)
- [FAQ](#faq)
- [Quick Start](#quick-start)
- [Architecture](#architecture)
- [MCP Tools](#mcp-tools-171)
- [Neural Interface](#neural-interface)
- [Usage](#usage)
- [Memory Categories](#memory-categories)
- [Importance Scale](#importance-scale)
- [How It Works](#how-it-works)
- [Configuration](#configuration)
- [Claude Code Hooks](#claude-code-hooks)
- [Skills (Multi-Runtime)](#skills-multi-runtime)
- [SynaBun Rules](#synabun-rules)
- [Multi-Project Support](#multi-project-support)
- [Known Limitations](#known-limitations)
- [Troubleshooting](#troubleshooting)
- [Cost](#cost)
- [File Structure](#file-structure)
- [License](#license)

## Documentation

| Document | Description |
|----------|-------------|
| **[Website Docs](https://synabun.ai/docs)** | Full documentation on synabun.ai |
| **[README](./README.md)** | Quick start, architecture, configuration |
| **[Usage Guide](https://synabun.ai/docs)** | Detailed usage patterns, tool quirks, best practices |
| **[API Reference](https://synabun.ai/docs)** | Neural Interface REST API (55+ endpoints) |
| **[Hooks Guide](https://synabun.ai/docs)** | Claude Code hooks: 10 handlers across 9 events for memory automation |
| **[Assistant](https://synabun.ai/docs)** | The central assistant: brains, accounts, worker dispatch, `agents` MCP tools |
| **[Maritaca AI](https://synabun.ai/docs)** | The Maritaca side panel: Sabiá models over Maritaca's API, the key, the costs in BRL, what it is not |
| **[Style Guide](https://synabun.ai/docs)** | Per-project brand and design system: `DESIGN.md`, design tokens, imports, proposals, the `style_guide` tool |
| **[Contributing](./CONTRIBUTING.md)** | Bug reports, feature requests, and forking guide |
| **[Security](./SECURITY.md)** | Security model and vulnerability reporting |
| **[Changelog](./CHANGELOG.md)** | Version history |
| **[Blog](https://synabun.ai/blog)** | Development blog — war stories, architecture decisions, benchmarks |
| **[Compare](https://synabun.ai/compare)** | Feature comparison with other AI memory tools |

**Contributions:** We welcome [bug reports and feature requests](https://github.com/danilokhury/Synabun/issues). Pull requests are not accepted. See [CONTRIBUTING.md](./CONTRIBUTING.md) for details.

## FAQ

### Which AI coding agents does SynaBun support?

Claude Code, Codex, OpenCode (and the model providers it connects) and Antigravity run as workers, each with its own sidepanel, loops and schedules. Cursor, Windsurf and any other MCP client can use SynaBun's memory and tools over MCP but are not dispatched as workers. See [Works with your agents](#works-with-your-agents).

### Is SynaBun free and local?

Yes. SynaBun is open source under the Apache License 2.0 and runs on your machine with a local SQLite database and local embeddings: no cloud account, no Docker and no usage-based billing. See [Cost](#cost) and [License](#license).

### Does SynaBun need an API key?

Not for SynaBun itself: memory search uses a local embedding model, downloaded once (about 23 MB). Each agent provider keeps its own sign-in, and SynaBun does not proxy or resell model access. Some integrations take their own credentials, for example `DISCORD_BOT_TOKEN` for the Discord tools (see [Configuration](#configuration)).

### Is memory required to use the agent harness?

Memory is built in and needs no setup; the Assistant and its workers use it to start with the project's history instead of from zero. It is one capability of the harness, and it also works on its own: `synabun mcp` runs SynaBun purely as a memory MCP server for any client. See [Memory](#memory).

### How is SynaBun different from using Claude Code or Codex on its own?

Each CLI still runs as itself, with its own account. SynaBun adds the layer around them: an Assistant that routes each task to a provider and model you approve, parallel workers with budgets and permission policies, teams that work in isolated git worktrees and land after the team's tests pass (unless you override), a live run board with exact usage accounting, and one memory shared by every agent. See [How a request flows](#how-a-request-flows) and the [Assistant reference](https://synabun.ai/docs).

### How do I install SynaBun?

Install Node.js 22.5 or newer, run `npm install -g synabun`, then `synabun`. It installs dependencies, builds the MCP server, creates the database, downloads the embedding model and opens the onboarding wizard at `localhost:3344`. You can also clone the repository and run `npm start`; see [Quick Start](#quick-start).

### Does it run on Windows, macOS and Linux?

Yes, on any system with Node.js 22.5+; the [Quick Start](#quick-start) has setup notes for macOS, Linux, Windows and WSL paths. Computer use (desktop control) is available on macOS and Windows only.

### What is MCP, and how does SynaBun use it?

MCP (Model Context Protocol) is the protocol AI tools use to call external tools and data sources. SynaBun is an MCP server, over stdio or HTTP, that gives connected agents memory (`remember`, `recall` and related tools) plus browser, automation and other tool groups. See [MCP Tools](#mcp-tools-171).

## Quick Start

<img src="docs/banners/quick-start.svg" alt="Quick Start" width="100%" />

### Prerequisites

- Node.js 22.5+ (for built-in `node:sqlite`)

No Docker, no API keys, no external services required.

<details>
<summary><strong>Optional: Build tools for terminal features</strong></summary>

The Neural Interface includes an embedded terminal powered by `node-pty` (native addon). If build tools are missing, `npm install` will warn but continue — everything else works fine.

| Platform | Install |
|----------|---------|
| macOS | `xcode-select --install` |
| Linux | `sudo apt install build-essential python3` |
| Windows | [VS Build Tools 2022](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with "Desktop development with C++" |

</details>

### Install via npm

```bash
npm install -g synabun
synabun
```

### Or clone from GitHub

```bash
git clone --depth=1 https://github.com/danilokhury/Synabun.git
cd Synabun
npm start
```

Either method will:
1. Check prerequisites (Node.js 22.5+)
2. Install all dependencies
3. Build the MCP server
4. Create the SQLite database (`~/.synabun/mcp-data/memory.db`)
5. Download the embedding model (~23MB, cached permanently)
6. Launch the Neural Interface
7. Open the onboarding wizard in your browser

### Use it from any MCP client (`synabun mcp`)

`synabun mcp` is the MCP server on stdio: stdout carries only the protocol, logs go to stderr. It is the same server as `node <package>/mcp-server/run.mjs`, with the same data folder (`~/.synabun`, `%APPDATA%\synabun` on Windows, or `SYNABUN_DATA_HOME`). After `npm install -g synabun`:

```json
{
  "mcpServers": {
    "SynaBun": {
      "command": "synabun",
      "args": ["mcp"]
    }
  }
}
```

Without a global install, `"command": "npx", "args": ["-y", "synabun", "mcp"]` runs the published package the same way (it is the entry of `server.json`, SynaBun's listing in the official MCP Registry). Claude Code: `claude mcp add SynaBun -s user -- synabun mcp`. `synabun help` lists every command.

<details>
<summary><strong>Manual setup (advanced)</strong></summary>

### 1. Build the MCP server

```bash
cd mcp-server
npm install
npm run build
```

> **Note:** Always use `npm run build` (not `npx tsc`) — npx can install an unrelated `tsc` package instead of using the local TypeScript compiler.

### 2. Register with your AI tool

Add to your project's `.mcp.json`:

```json
{
  "mcpServers": {
    "SynaBun": {
      "command": "node",
      "args": ["/path/to/Synabun/mcp-server/run.mjs"]
    }
  }
}
```

Or register globally for all projects:

```bash
claude mcp add SynaBun node "/path/to/Synabun/mcp-server/run.mjs" -s user
```

No environment variables needed — SQLite and local embeddings work out of the box.

### 3. Verify

Restart Claude Code, then run `/mcp`. You should see the `SynaBun` server with all tools listed.

</details>

<details>
<summary><strong>Platform-specific path notes</strong></summary>

The `.mcp.json` path must match the platform where **Claude Code is running**:

| Platform | Path format | Example |
|----------|-------------|---------|
| **Windows** | Forward slashes | `D:/Apps/Synabun/mcp-server/run.mjs` |
| **WSL** | Linux mount paths | `/mnt/d/Apps/Synabun/mcp-server/run.mjs` |
| **Linux/macOS** | Native paths | `/home/user/Apps/Synabun/mcp-server/run.mjs` |

**Common pitfall:** If Claude Code runs on Windows but you use a WSL-style path like `/mnt/j/...`, Node.js will resolve it to `J:\mnt\j\...` (prepending the drive letter), which doesn't exist. Always use Windows-native paths when Claude Code runs on Windows.

</details>

## Architecture

```
AI Assistant (any project)
    │
    │  MCP Protocol (stdio or HTTP)
    │
┌───┴──────────────────────────┐
│   SynaBun MCP Server         │  Node.js 22.5+ / TypeScript
│                              │
│  171 tools, 24 tool groups:  │
│  Memory (8), Profile (1),    │
│  Choice (1), Browser (46),   │
│  BlueSky (15), Whiteboard (5)│
│  Cards (5), Discord (8),     │
│  GSC (30), YouTube (11),     │
│  Shopping (2),               │
│  Video Studio (10),          │
│  Git (1), Loop (1),          │
│  TicTacToe (1), Image (1),   │
│  Style Guide (1),            │
│  MoreLogin (1), Agents (15), │
│  Computer (4), Skills (2),   │
│  Team (1), Crash log (1)     │
│                              │
│  Transformers.js             │  Local embeddings
│  all-MiniLM-L6-v2            │  (384 dims, ~23MB model)
│                              │
│  node:sqlite                 │  Built-in SQLite
│  ~/.synabun/mcp-data/        │  (vectors as Float32 BLOBs)
│  memory.db                   │
│                              │
│  Playwright                  │  Browser automation
│  (Chromium)                  │  (persistent sessions)
└──────────────────────────────┘
```

Everything runs in a single Node.js process — no external services, no Docker, no API keys.

## MCP Tools (171)

The MCP catalog defines 171 tools across all roles and grants, including 12 always-on tools. There are 20 selectable groups and 4 groups granted by role or capability.

### Video Studio (10 tools)

The `video_studio` group manages video projects and their quota ledger, inspects generation surfaces, plans storyboards, makes or imports frames and clips, selects clip segments, analyzes music, edits on the beat, and renders proxies and finals. Generations and renders return a job ID. Poll it with `video_project` action `job`. The owner decision interface is scheduled for P4. [Video Studio implementation and live checks](https://synabun.ai/docs)

### Memory (8 tools)

| Tool | Purpose | Key Parameters |
|------|---------|----------------|
| `remember` | Store a new memory | `content`, `category`, `project`, `tags`, `importance`, `subcategory` |
| `recall` | Semantic search across memories | `query`, `category`, `project`, `tags`, `limit`, `min_importance` |
| `reflect` | Update an existing memory | `memory_id` (full UUID; alias `id`), `content`, `importance`, `tags`, `category` |
| `forget` | Soft-delete a memory (moves to trash) | `memory_id` (alias `id`) |
| `restore` | Restore a trashed memory | `memory_id` (alias `id`) |
| `memories` | List recent memories or get stats | `action` (recent, stats, by-category, by-project) |
| `sync` | Detect stale memories via file hash comparison | `project`, `categories`, `limit` (all optional; any other argument is refused) |
| `category` | Create, update, delete, or list categories | `action` (create, update, delete, list), `name`, `description`, `parent` |

### Tool groups (1 tool)

| Tool | Purpose | Key Parameters |
|------|---------|----------------|
| `tool_groups` | Get, add or set this runtime’s SynaBun groups | `action` (get / add / set), `groups` (array of group ids) |

Each task names SynaBun groups and external servers in one list, for example `tools: ["git", "mcp:meta-ads"]`. Omission gives dispatched workers the 15-tool core; `[]` gives always-on tools only. OpenCode and Antigravity load the selected groups; Claude Code and Codex keep every SynaBun tool available on demand and use the list as focus. `all` selects every non-gated group. Settings → Connected tools → Default tools controls future runtimes; it does not change a running session. `mcp:<name>` selects an external server by exact name; `mcp:*` selects all allowed servers. Codex, OpenCode and Claude task runs disable unnamed external servers. The per-server **Agents may use it** switch covers workers, loops, schedules, timers and FleetView agents, plus the OpenCode tools picker. Other sessions you drive retain their provider servers. Stored launches retain their external grants when converted. Antigravity external servers are not scoped.

### Crash log (1 tool)

| Tool | Purpose | Key Parameters |
|------|---------|----------------|
| `crash_log` | Read SynaBun's own crash reports: list them (grouped by signature), show one as it is written, and get one part of its evidence within a budget. Always on and read-only; only the owner deletes reports, in Settings → App. See [Crash logs](./docs/crash-logs.md). | `action` (list / read / evidence), `id`, `part` (overview, log, windows, activity, memory, modules, similar), `offset`, `token_budget` |

### Agents (15 tools, assistant only)

Advertised only to the [central assistant](https://synabun.ai/docs) (MCP sessions carrying the assistant role); dispatched workers never see them, so agents cannot recurse. The fifteenth, `whatsapp_send_file`, belongs to the [WhatsApp Link](./docs/whatsapp.md) and sends a local file to the linked phone.

| Tool | Purpose |
|------|---------|
| `agent_route` | Decide which model runs a task: task class, confidence, 1–3 proposals. The session's route mode (always ask / ask when unsure / never ask) decides whether the user picks |
| `agent_clarify` | Ask the user 1–3 targeted questions before routing an ambiguous request; the answers become part of every worker's brief |
| `agent_catalog` | Providers, models (tier, price, vision, image / video output, context), accounts, projects, SynaBun tool groups, limits, live runs |
| `agent_dispatch` | Start one autonomous worker run: provider, model, effort, account, project, SynaBun tool list, permission policy, capability, budget, `route_id`, `brief_id`, `uses_computer` |
| `agent_list` / `agent_status` / `agent_read` | The board, one run's descriptor, its parsed `## Result` (with the `media` a creation run generated) or its transcript tail; with `format:"chat"`, a search of the Assistant's own whole chat |
| `agent_send` | A follow-up turn, user steering, or a reply to a pending permission or question |
| `agent_wait` | Barrier: block until runs go idle, finish, or need a decision |
| `agent_stop` / `agent_focus` | Stop a run or workflow (or all); bring a run's sidepanel tab forward |
| `agent_usage` | Exact token and dollar accounting for a session: every task added up, per model |
| `agent_team` | Give one task with file-disjoint parts to several workers, each in its own git worktree, within the session's Agent density (Solo 1 · Pair 2 · Team 4 · Swarm 6): plan, start, status, integrate, land, discard, list. See [Agents](https://synabun.ai/docs) |
| `agent_models` | The user's Models list and saved routes: `list` every model with on / off, `switch` a model on or off when the user asked for it (recorded as the Assistant's, shown in the conversation), and `propose_route`: propose a change of one task class's saved route (for example when its account is out of usage), which the user approves on a card in the panel |

Routing rules worth knowing: image creation (`image_gen`) and video creation (`video_gen`) always run on a worker whose model generates the medium and are declined (`no_capable_model`) when none can. Design (`design`: UI/UX research, design systems, mockups, prototypes) always runs on one worker whose model can see, with SynaBun's design rules (overridable in `~/.synabun/data/playbooks/design.md`).

### Team (1 tool, team workers only)

Advertised only to a worker of a team slice (a run `agent_team` started), about its own team; the Neural Interface takes the team from the caller's own run, so no worker reaches another team's channel.

| Tool | Purpose |
|------|---------|
| `team` | A team slice's channel to the other workers: post (to the board, one slice or the lead), read and wait with a cursor, ack, claims (who owns a file), request (ask a file's owner for a change). What other workers write is untrusted peer content |

### Computer (4 tools, assistant only, macOS and Windows)

Advertised only to callers holding a desktop grant: the assistant's brain and the workers it dispatches with `uses_computer`. Fully autonomous, bounded by an app blocklist, protected windows, a password-field guard, a locked-screen refusal, one controller at a time and stop controls (Stop button, `Esc`, the top-left failsafe corner). See [the documentation](https://synabun.ai/docs).

| Tool | Purpose |
|------|---------|
| `computer` | Screenshot, zoom, mouse, keyboard and scroll (the Anthropic computer-use actions); every action returns a fresh screenshot |
| `computer_apps` | List, open and focus apps and windows |
| `computer_ax` | Read an app's accessibility tree and press / focus / set values by ref |
| `computer_status` | Setup state, permissions, who holds the desktop; release it |

### Skills (2 tools, assistant only)

Advertised only to the [central assistant](https://synabun.ai/docs), like Agents. `skill` drafts and checks skills in SynaBun's managed skill library and submits them to the Review queue: nothing it makes is installed until you approve it in Skills Studio and install it from there. See [the documentation](https://synabun.ai/docs). `agent_definition` does the same for agents: it drafts an agent definition from what you ask for and submits it for your review; a draft runs nowhere until you approve it. See [the documentation](https://synabun.ai/docs).

| Tool | Purpose |
|------|---------|
| `skill` | Read the catalog of every skill folder Claude Code, Codex, OpenCode and Antigravity read; read revisions and diffs; draft, lint and scan a skill; make an install plan; submit to, list, comment on or withdraw from the Review queue. It has no install, approval or migration action |
| `agent_definition` | Read the agent-forge guide and the catalog a definition is filled from; read an agent; draft one (new, a copy, or an import of a Claude Code agent file or an OpenCode agent) and change the draft; check it, with what it would let a worker do; diff it against the approved revision; submit to, list or withdraw from your review queue; preview a native export. It has no approve, install or export-write action |

### [Browser (41 tools)](https://synabun.ai/social-media-automation)

20 general browser automation tools + 21 [social media extraction tools](https://synabun.ai/blog/social-media-automation), all powered by Playwright with persistent Chromium sessions. `browser_snapshot` supports multiple modes + viewport filtering, `returnSnapshot` folds actions and observations into one call, and selector auto-heal via `textHint` repairs brittle locators when a site's DOM changes.

**General automation:**
`browser_navigate`, `browser_click`, `browser_fill`, `browser_type`, `browser_hover`, `browser_select`, `browser_press`, `browser_evaluate`, `browser_snapshot`, `browser_content`, `browser_screenshot`, `browser_console`, `browser_session`, `browser_go_back`, `browser_go_forward`, `browser_reload`, `browser_wait`, `browser_scroll`, `browser_upload`, `browser_cheatsheet`

**Social media extraction:**
`browser_extract_tweets`, `browser_extract_fb_posts`, `browser_extract_tiktok_videos`, `browser_extract_tiktok_search`, `browser_extract_tiktok_studio`, `browser_extract_tiktok_profile`, `browser_extract_wa_chats`, `browser_extract_wa_messages`, `browser_extract_ig_feed`, `browser_extract_ig_profile`, `browser_extract_ig_post`, `browser_extract_ig_reels`, `browser_extract_ig_search`, `browser_extract_li_feed`, `browser_extract_li_profile`, `browser_extract_li_post`, `browser_extract_li_notifications`, `browser_extract_li_messages`, `browser_extract_li_search_people`, `browser_extract_li_network`, `browser_extract_li_jobs`

### Whiteboard (5 tools)

| Tool | Purpose |
|------|---------|
| `whiteboard_read` | View whiteboard contents |
| `whiteboard_add` | Place new items on the whiteboard |
| `whiteboard_update` | Modify items on the whiteboard |
| `whiteboard_remove` | Delete items from the whiteboard |
| `whiteboard_screenshot` | Capture the whiteboard as an image |

### Cards (5 tools)

| Tool | Purpose |
|------|---------|
| `card_list` | See all open memory cards |
| `card_open` | Open a memory card on screen |
| `card_close` | Dismiss open memory cards |
| `card_update` | Move, resize, pin, or compact cards |
| `card_screenshot` | Capture open cards as an image |

### [Discord (8 tools)](https://synabun.ai/blog/discord-automation)

| Tool | Purpose |
|------|---------|
| `discord_guild` | Server info, channels, members, roles, audit log |
| `discord_channel` | Create, edit, delete channels and set permissions |
| `discord_role` | Create, edit, delete roles, assign/remove from members |
| `discord_message` | Send, edit, delete, pin, react, bulk delete, list messages |
| `discord_member` | Member info, kick, ban, unban, timeout, nickname |
| `discord_onboarding` | Welcome screen, rules, verification, onboarding prompts |
| `discord_webhook` | Create, edit, delete, list, execute webhooks |
| `discord_thread` | Create, archive, unarchive, lock, delete threads |

### [Automation (1 tool)](https://synabun.ai/blog/loops-and-agents-from-hell)

| Tool | Purpose |
|------|---------|
| `loop` | Run, stop, or check autonomous background tasks |

### Shopping (2 tools)

Ask “Eu quero comprar…” or “find me a deal on…” to compare offers and check who sells them. The Assistant uses public evidence from sources relevant to the buying country, shows the best pick and explains cheaper options with weaker store reputations.

| Tool | Purpose |
|------|---------|
| `shopping` | Detect the country, maintain its trust profile, record offers and store evidence, rank recommendations and finish the request. |
| `shopping_extract` | Read product prices and reputation evidence from the current SynaBun browser tab. |

[Shopping guide](https://synabun.ai/docs)

### Google Search Console (30 tools)

Browser-based control of [Google Search Console](https://search.google.com/search-console). No API key — uses the user's authenticated Google session in the SynaBun browser. Locale-tolerant (selectors keyed to URL paths, material-icon ligatures, and aria roles instead of UI strings).

**Navigation & property**

| Tool | Purpose |
|------|---------|
| `gsc_navigate` | Open any GSC section by name (the list is below). Preserves the active property. |
| `gsc_property` | List, select, read, or add a property (domain or URL-prefix). |

Sections `gsc_navigate` knows: overview, performance_search, performance_discover, performance_news, inspect, pages, videos, sitemaps, removals, cwv_mobile, cwv_desktop, https, security, manual_actions, links, achievements, settings, crawl_stats, users, change_address, associations, disavow, shopping, merchant, plus 17 enhancement reports.

**URL Inspection**

| Tool | Purpose |
|------|---------|
| `gsc_inspect_url` | Inspect a URL, polls up to 30s for the result panel, returns structured JSON (indexingState, canonicals, lastCrawl, sitemap, robots, enhancements, etc.). |
| `gsc_inspect_test_live` | Click "Test live URL" and poll up to 90s for live test results. |
| `gsc_inspect_request_indexing` | [mutating] Submit URL to Google's indexing queue. |
| `gsc_inspect_view_crawled` | Open the View Crawled Page panel — switch between html / screenshot / http_response / more_info tabs. |

**Performance**

| Tool | Purpose |
|------|---------|
| `gsc_performance_query` | Query a Performance report — searchType, dateRange (preset or custom), dimension (query/page/country/device/searchAppearance/date), filter chips, comparison toggle. Auto-scrolls grid up to `limit` rows and returns totals + table JSON. |
| `gsc_performance_export` | Trigger the report Export menu (CSV / Excel / Google Sheets). |
| `gsc_performance_chart_screenshot` | Screenshot the current performance chart. |

**Indexing**

| Tool | Purpose |
|------|---------|
| `gsc_pages_report` | Read the Pages (Coverage) report — totals, per-reason buckets, optional drill-down to URL examples. |
| `gsc_pages_validate_fix` | [mutating] Start a Validate Fix run for a chosen reason bucket. |
| `gsc_videos_report` | Read the Video Indexing report (same shape as `gsc_pages_report`). |
| `gsc_sitemap` | List, submit, delete, or view errors for sitemaps. |
| `gsc_removals` | List or create URL-removal requests (temporary 6-month, outdated content, SafeSearch). |
| `gsc_removals_cancel` | [mutating] Cancel a pending temporary removal. |

**Experience, Enhancements, Links**

| Tool | Purpose |
|------|---------|
| `gsc_cwv_report` | Core Web Vitals (mobile / desktop) — poor / needs-improvement / good URL counts and per-issue groups. |
| `gsc_https_report` | HTTPS coverage and non-HTTPS URL reasons. |
| `gsc_security_issues` | Read security issues; optionally request a review. |
| `gsc_manual_actions` | Read manual actions; optionally submit a reconsideration request with custom body text. |
| `gsc_enhancements` | Read any structured-data Enhancements report (breadcrumbs, faq, sitelinks, videos, products, recipes, review, events, jobposting, speakable, qa, logos, sitenames, dataset, practice, math, merchant). |
| `gsc_links_report` | Top linked pages / linking sites / linking text / internally linked. Auto-paginates. |
| `gsc_links_export` | Trigger Links report Export menu. |

**Settings & Management**

| Tool | Purpose |
|------|---------|
| `gsc_settings` | Read settings page (ownership, verification, users); change address. |
| `gsc_crawl_stats` | Crawl Stats — totals (requests, bytes, response time) plus host / response-code / file-type / Googlebot-type breakdowns. |
| `gsc_users` | List, add, remove, change-role for property users. |
| `gsc_associations` | List, add, remove associations (Analytics, Merchant Center, Ads, Play, YouTube, Actions, Chrome Web Store). |
| `gsc_disavow` | [mutating] Download / upload / delete the Disavow Links file. |
| `gsc_shopping` | Read the Shopping / Merchant Listings report. |
| `gsc_extract_table` | Generic GSC grid → JSON extractor when no specific tool covers a panel. |
| `gsc_screenshot` | Full-page screenshot of the active GSC tab. |

> **Auth:** GSC tools require an authenticated Google session in the SynaBun-managed browser. If a tool detects a redirect to `accounts.google.com`, it returns a clear error so you can sign in once and retry. URL Inspection polling: 30 s default, 90 s for live test (Google's own timeout). Mutating tools are clearly labelled `[mutating]` in their descriptions.

### [YouTube Trailer Autopilot (11 tools)](https://synabun.ai/blog/youtube-automation)

End-to-end game trailer pipeline — discover, download, publish, and analyze. Browser automation drives YouTube Studio directly via a signed-in Google session to avoid the Data API's unaudited-project private-lock and ~6/day quota. Sourcing (IGDB + Steam) and analytics delegate to the Neural Interface API.

**Discovery & Download**

| Tool | Purpose |
|------|---------|
| `youtube_source` | Discover game trailer candidates via IGDB (metadata + Steam appid + YouTube trailer ids) and Steam Storefront (direct MP4 URLs). Supports genre/platform/hype filters and lookback windows. |
| `youtube_download` | Download a trailer to disk. Prefers Steam publisher MP4s (direct HTTPS, no yt-dlp/ffmpeg needed); falls back to yt-dlp for YouTube-only trailers. |

**Studio Publishing**

| Tool | Purpose |
|------|---------|
| `youtube_navigate` | Open a YouTube Studio section (dashboard, content, analytics, playlists, comments, subtitles, copyright, earn, customization). Auto-resolves the signed-in channel. |
| `youtube_upload` | [mutating] Upload a local video to YouTube Studio via the Create → Upload dialog. Drives the Polymer/shadow-DOM wizard: title, description, tags, made-for-kids, advances through Details → Video elements → Checks → Visibility, clicks Done. |
| `youtube_metadata` | [mutating] Edit an existing video's metadata: title, description, tags, category, made-for-kids flag. Saves on completion. |
| `youtube_thumbnail` | [mutating] Upload a custom thumbnail image to a video via its Studio edit page. |
| `youtube_schedule` | [mutating] Set a future publish time or immediate visibility via Studio's visibility dialog. Supports ISO or "YYYY-MM-DD HH:MM" format. |
| `youtube_playlist` | [mutating] Manage playlists — create, add videos, or list existing playlists. |
| `youtube_endscreen` | [mutating] Apply an end-screen template to a video (default, last_video_subscribe, or import from recent). |

**Analytics**

| Tool | Purpose |
|------|---------|
| `youtube_analytics` | Read-only YouTube Analytics via the YouTube Analytics API (OAuth) — views, watch-time, likes, subscribers gained. Channel-wide or per-video. |
| `youtube_channel` | Channel info or list recent uploads (for deduplication in the autopilot loop). |

> **Prerequisites:** IGDB (Twitch) client credentials, Steam API key, YouTube OAuth consent (redirect URI `http://localhost:3344/api/youtube/oauth/callback`), and optionally yt-dlp + ffmpeg for the YouTube fallback download path. Configure in Settings → Automations → YouTube pipeline. Name `youtube` in the tool list; browser tools are added automatically.

### Image (1 tool)

| Tool | Purpose |
|------|---------|
| `image_staged` | Manage staged images — list the pending upload queue, remove items, or clear the stage. Used alongside the Neural Interface image-upload flow. |

### Style Guide (1 tool)

| Tool | Purpose |
|------|---------|
| `style_guide` | A project's brand and design system: the summary agents work from, the full `DESIGN.md`, the tokens, a contrast check, and proposals (the only way an agent changes a guide). Pass `projectPath`. |

Its actions: `summary` (the compact block agents work from), `get` (summary + the full `DESIGN.md`, or one section), `tokens` (resolved JSON, W3C design tokens, CSS variables, Tailwind v4 or v3), `contrast` (WCAG ratio + APCA for two colors or aliases), `propose` (a change for the user to accept or reject), `proposals`, `export` (write the files now) and `list`. Call it before UI, design, copy, marketing, image or video work.

## Neural Interface

The **?** button in the title bar opens a hand-drawn workspace tour: memory and the map, the whiteboard, coding tools, browser and automations, and the SynaBun Assistant. It resumes where you left off, changes nothing in your workspace, and ships in English and Brazilian Portuguese. See [Tutorial](https://synabun.ai/docs) for navigation and first-run exploration.

SynaBun includes a 3D visualization UI for browsing and managing memories.

**Start it:**
```bash
cd neural-interface
npm start
```

Then open **http://localhost:3344**

**What you get:**
- A 3D memory map — every memory is one point; categories are islands grouped into continents by their parent, similar memories sit side by side (a UMAP of the embeddings), newer memories float higher, brighter means more recent
- Labels that follow the zoom (continents → islands → named regions → memory titles); click a memory to open it and see lines to its closest memories anywhere on the map
- Semantic search bar (press `/` to focus) — hits light up, everything else dims
- Category sidebar with filtering, hierarchy editing, and custom logos
- Trash management — view, restore, or permanently purge deleted memories
- Memory Sync — detect stale memories whose source files have changed (SHA-256 hash comparison)
- Backup & Restore — export and import database snapshots
- OpenClaw Bridge — overlay OpenClaw workspace memories as read-only ephemeral nodes
- Onboarding wizard for first-time setup
- Category export — download all memories in a category as Markdown

The Neural Interface also serves as the admin panel for category management, hook installation, skill management, and MCP registration — all from a single web UI.

### Showcase mode

For screenshots and demos of the real UI, open **http://localhost:3344/?showcase=1&lang=en** (the 2D page takes the same parameters):

- `?lang=<tag>` sets the language for that page load only (`en`, `pt-BR`; `pt` means `pt-BR`). It wins over the language you chose in Settings, is never saved, and an unknown tag is ignored.
- `?showcase` (any value but `0` or `false`) loads your saved UI state as usual but never writes it back: panels you open, layouts you change and text you type are forgotten when the page closes.
- It also blurs your own content so a capture shows the feature and not your data: memory text, session titles, side panel and Assistant transcripts, terminal output, Resume results, account names and toasts, plus any text that looks private (emails, home folder paths, ids, keys, phone numbers, the names of your other registered projects, your OS user name). Buttons, menus, settings labels and empty states stay sharp. `window.__synabunShowcase` has `scan()`, `blur(selector)`, `unblur(selector)` and `stats()` for a capture script.

What it does not cover: values kept in the blob store (memory positions you drag on the map, side panel session snapshots, editor backups) and the whiteboard, which saves through its own route, are still written; and text drawn on a canvas cannot be blurred one label at a time (the 3D map's labels, `#map-labels`, and the whole 2D map, `#canvas-main`: blur the canvas as a whole, or keep titles out of the frame).

### Sidepanels (Claude Code, Codex, OpenCode, Antigravity, Maritaca)

Four dedicated agent sidepanels dock to the side of your editor and talk to the same memory backend. They share a common visual language and now ship with matching feature parity. A fifth panel, **Maritaca** (the Brazilian Sabiá models over Maritaca's OpenAI-compatible API), shares the shell: tabs, streamed replies with reasoning, usage and cost in BRL, a model picker with the sibling panels' Effort toggle (S5 family), plan mode with a plan review card, the context window in use (a composer meter and the header cog's Context settings popover), conversations, text-file attachments, and a settings dialog for the API key, the defaults, the system prompt and the temperature. It is a chat panel, not a coding agent: no tools run from it and the Assistant never dispatches to it. See [the documentation](https://synabun.ai/docs).

| Feature | Claude | Codex | OpenCode | Antigravity |
|---------|--------|-------|----------|-------------|
| Tool Activity Dock (left-edge log, `Ctrl/Cmd+Shift+A`) | — | — | ✅ | — |
| TODO Widget slide-out drawer | ✅ | — | — | — |
| Agents Drawer with per-agent abort + inline step expansion | ✅ | — | ✅ | — |
| Permission cards with tool-specific context (bash/edit/write/read/webfetch) | ✅ | ✅ | ✅ | ✅ |
| Plan mode with AskUserQuestion + post-plan action card | ✅ | ✅ | ✅ | — |
| Session menu, new-session modal (project + branch picker) | ✅ | ✅ | ✅ | ✅ |
| Multi-CLI Resume with provider picker | ✅ | ✅ | ✅ | ✅ |
| Context gauge with 1M context activation | ✅ | ✅ | ✅ | ✅ |
| Collapsible tool cards with lazy body flush | ✅ | ✅ | ✅ | ✅ |
| Streamed thinking blocks + 30fps throttled rendering | ✅ | ✅ | ✅ | ✅ |
| Syntax highlighting + file path linkification + copy button | ✅ | ✅ | ✅ | — |
| `/synabun` multi-runtime skill | ✅ | ✅ | ✅ | ✅ |
| `/synabun changelog` quick skill button | — | — | ✅ | — |
| Tray pills for minimized sessions | — | — | ✅ | ✅ |

### Assistant (central orchestrator)

Press `a` (or **Apps → Assistant**) to open the assistant as a tab in the bottom command area, docked by default and floatable like any terminal tab. Pick its brain in the chip row (Claude Code, Codex, OpenCode, or Antigravity, with model, effort or agent, account, project, SynaBun tools (OpenCode only), and permission mode). Every turn recalls SynaBun memories; completed work is remembered. Ask it to delegate ("write docs for the hooks with Codex on gpt-5.4-mini, then have Claude review them") or use `/dispatch`: each worker runs as an autonomous task in the matching sidepanel without stealing focus, ends with a parsed `## Result`, stays warm for follow-ups, and shows up in the Agents dock with Focus / Stop / Read. Claude accounts get the same multi-account support Codex already had (per-account `CLAUDE_CONFIG_DIR`). See [the documentation](https://synabun.ai/docs).

### Style Guide

Each project can have a Style Guide: colors in light and dark with 11-step palettes, type, spacing, shape, motion, icons, logo files, imagery direction, component specs and rules. Saving it writes the files agents and build tools already read: `DESIGN.md` in the project root (the Google Stitch shape: YAML frontmatter + sections), and `.synabun/style-guide/tokens.json` (W3C design tokens), `tokens.css` (CSS custom properties) and a Tailwind theme. It imports from a `DESIGN.md`, a tokens file, CSS variables, a Tailwind theme, the project's own code or the community `DESIGN.md` collection, keeps the last 30 revisions, and ships eight presets. The Neural Interface panel edits all fourteen sections with autosave, light/dark component previews, import diffs, exports, history and agent proposals; Automation Studio can append the selected project’s guide to its prompt.

Every agent gets it: workers the Assistant dispatches for coding, design, image and video work find a `STYLE GUIDE` block in their brief, SynaBun's rules tell every connected tool to read `DESIGN.md` first, and the `style_guide` MCP tool answers with the summary, the tokens or a contrast check. Agents never edit the guide: they propose a change, and you accept or reject it. See [the documentation](https://synabun.ai/docs).

### Automation Studio

A visual template editor for autonomous loops and agents.

- **User-created collapsible folders** — drag/drop templates between folders, reorder folders, per-folder icons (including social platform icons) and colors, per-device collapsed state, backup/restore via `loop-folders.json`.
- **Per-template launch defaults** — save CLI / Model / Thinking effort / SynaBun tool list with each template. The launch modal opens pre-filled with the saved choice; users can still override.
- **First-class 4-CLI support** — Claude Code, Codex, Antigravity, and OpenCode. Agent mode is Claude-exclusive; loop mode runs on any of the four.
- **SynaBun tool picker** — the app’s multi-choice dropdown selects groups on OpenCode and Antigravity, with counts and automatic additions. Claude Code and Codex show their on-demand availability.
- **Context menus + folder popover** — right-click any template to move it; right-click a folder to rename, recolor, collapse, or delete (deletion detaches templates rather than removing them).

### MCP Management

One screen to manage every MCP server you use, synced across every CLI.

- **Universal Add Form with smart paste** — auto-detects 5 config formats (stdio JSON, HTTP URL, OpenCode TOML, Claude `mcp add` command, plain JSON).
- **Multi-platform sync** — one MCP server entry syncs to Claude Code, Codex, Antigravity, and OpenCode with a single click.
- **Centralized env vault** — secure storage for API keys and tokens, reused across servers, with sensitive-value masking in the form.
- **Auto profile registration** — newly added servers are registered with profiles so they can be toggled by group.
- **One-click install from GitHub** — paste a repo URL; SynaBun clones, builds, and registers the server.
- **`data/mcp/` scaffold** — predictable layout for user-installed MCP servers.

### Recall Profiles

Control how much context flows into each `recall`:

- **4 presets** — Quick (fast, narrow), Balanced (default), Deep (broad context), Custom (fine-tune).
- **6 fine-tune controls** — number of results, similarity threshold, tag filter intensity, session chunk inclusion, importance floor, temporal bias.
- **Impact indicator** — live estimate of tokens per recall, memories reachable, and how much session context will surface.
- **Configurable server-side defaults** — set the "baseline" recall shape globally; every CLI follows it unless overridden.

## Usage

### Storing memories

Format content in **Markdown** for readability:

```javascript
remember({
  content: `## Redis Price Cache Configuration

**TTL:** 1 hour (3600 seconds)
**Location:** \`orchestratorSingleton.ts\`

**Note:** Increasing TTL improves performance but delays price updates.`,
  category: "project",
  importance: 7,
  tags: ["redis", "cache", "pricing"],
  subcategory: "architecture"
})
```

### Searching memories

```javascript
recall({
  query: "how does the price caching work",
  limit: 5
})
```

Results include similarity score, importance, age, and full content. Filter by category, project, tags, or minimum importance.

### Browsing and stats

```javascript
memories({ action: "stats" })                              // Counts by category and project
memories({ action: "recent", limit: 10 })                  // Most recent
memories({ action: "by-category", category: "learning" })  // Filter by category
memories({ action: "by-project", project: "myapp" })       // Filter by project
```

### Updating memories

```javascript
reflect({
  memory_id: "8f7cab3b-644e-4cea-8662-de0ca695bdf2",  // Full UUID required
  importance: 9,
  add_tags: ["critical"]
})
```

### Deleting and restoring memories

```javascript
// Soft-delete (moves to trash)
forget({ memory_id: "8f7cab3b-644e-4cea-8662-de0ca695bdf2" })

// Undo — restore from trash
restore({ memory_id: "8f7cab3b-644e-4cea-8662-de0ca695bdf2" })
```

### Detecting stale memories

```javascript
// Check which memories have outdated file references
sync({ project: "my-project" })
// Returns: list of memories whose related_files have changed since last update
```

The `sync` tool compares SHA-256 hashes of files referenced in `related_files` against stored checksums. It takes `project`, `categories` and `limit`, and refuses any other argument. Use it to find memories that may need updating after code changes.

For detailed usage patterns and best practices, see the [Usage Guide](https://synabun.ai/docs).

## Memory Categories

Categories are user-defined, stored in `~/.synabun/mcp-data/custom-categories.json` (copied to SQLite) by default. A fresh install has none. SynaBun creates categories on its own in two cases only: a project's defaults once, when the project is added (`<project>` with `<project>-project`, `-architecture`, `-bugs` and `-config`; one you delete stays deleted), and a feature's own category the first time the feature saves into it (`conversations`, `communication-style`, `plans` / `plans-<project>`, `ideas`, `schedules`, `youtube-videos`, the Assistant's `user-knowledge`, `assistant-threads` and `agent-runs`; a `remember` into a category that does not exist is filed under `<project>-project`, created if needed). Existing categories are never changed or removed. Manage them via MCP tools or the [Neural Interface](#neural-interface).

### How Claude Decides Where to Store Memories

Category descriptions are **routing instructions** that Claude reads every time it calls `remember`. Claude reads ALL category descriptions from the tool schema and picks the best match.

```
You create categories with descriptions
        ↓
buildCategoryDescription() assembles them into a hierarchical guide
        ↓
The guide is embedded in the MCP tool schema (Zod .describe())
        ↓
Claude reads the guide when calling remember/recall/reflect
        ↓
Claude picks the category whose description best matches the memory
```

Descriptions refresh dynamically — when you change a description via MCP tools (`category_update`), the tool schemas rebuild and Claude sees the update immediately via `notifications/tools/list_changed`. No server restart needed.

### Writing Effective Descriptions

Descriptions should be **prescriptive rules**, not vague labels:

| Quality | Example |
|---------|---------|
| Bad | `"Pricing and stores"` |
| Good | `"ONLY for deal/pricing memories: store imports, price comparisons, Gamivo/YuPlay/Steam pricing. Never put project bugs here."` |
| Bad | `"Bug fixes"` |
| Good | `"Bug fixes, root cause analysis, error resolutions. Must be about actual code bugs — not feature requests or ideas."` |

**Tips:**
- Be explicit about boundaries — say what does NOT belong as much as what does
- Reference other categories by name — "use deals for pricing, use bug-fixes for bugs"
- List concrete examples — "Gamivo, YuPlay, Steam pricing data"
- Keep it under ~200 chars — Claude reads all descriptions at once, brevity helps

### Parent Categories

Parent categories group related children into visual clusters. They affect how Claude sees the hierarchy:

```
[my-app] (parent) — All my-app memories go here
  bug-fixes = Bug fixes, root cause analysis, error resolutions for the app code
  databases = Database schemas, queries, migrations, Supabase config
deals = ONLY deal/pricing memories: store imports, price comparisons...
memory-system = MCP server architecture, SQLite config, embedding pipeline...
```

Create parents via MCP tools:
```javascript
category_create({ name: "my-project", description: "All memories for my-project" })
category_update({ name: "bug-fixes", parent: "my-project" })
```

Or via the Neural Interface sidebar — click the **Parent** button, then drag categories onto it.

### Dynamic Schema Refresh

```
category_create / category_update / category_delete
  → refreshCategorySchemas()
    → invalidateCategoryCache()
    → tool.update({ paramsSchema: ... })
    → SDK sends notifications/tools/list_changed
      → Claude re-fetches tool list → sees updated descriptions
```

## Importance Scale

| Score | Meaning | When to use |
|-------|---------|------------|
| 1-2 | Trivial | Temporary workarounds, minor preferences |
| 3-4 | Low | Common patterns, routine configs |
| 5 | Normal | Standard decisions (default) |
| 6-7 | Significant | Important patterns, non-obvious fixes |
| 8-9 | Critical | Hard-won bug fixes, key architecture decisions |
| 10 | Foundational | Core architecture, security rules, owner preferences |

Memories with importance **8+** are immune to time-based relevance decay.

## How It Works

### Embedding and storage

When `remember` is called, the content text is embedded locally via Transformers.js (`all-MiniLM-L6-v2`) which returns a 384-dimensional normalized vector. This vector (stored as a Float32Array BLOB), along with the payload (content, category, tags, timestamps, etc.), is inserted into the SQLite `memories` table.

### Semantic search

When `recall` is called, the query is embedded the same way, then cosine similarity is computed in JavaScript against all stored vectors. Results are re-ranked with:

- **Time decay** — 90-day half-life (older memories score lower, unless importance >= 8)
- **Project boost** — memories from the current project get a 1.2x score multiplier
- **Access boost** — frequently recalled memories get a small relevance increase

### SQLite schema

The database stores memories, session chunks, and trash in a single `memory.db` file. Columns are indexed on `category`, `project`, `importance`, and `created_at` for fast filtered queries.

### Access tracking

Every time a memory is returned by `recall`, its `accessed_at` timestamp and `access_count` are updated (fire-and-forget, non-blocking).

## Configuration

### Environment variables

SynaBun works with zero configuration by default. All settings are optional:

```env
# Optional overrides
SYNABUN_DATA_HOME=/custom/synabun          # Default: ~/.synabun
SQLITE_DB_PATH=/custom/path/to/memory.db   # Default: ~/.synabun/mcp-data/memory.db
MEMORY_DATA_DIR=/custom/data/dir           # Default: ~/.synabun/mcp-data/
NEURAL_PORT=3344                           # Neural Interface port (default: 3344)
SETUP_COMPLETE=true

# API keys (optional — only needed for specific integrations)
DISCORD_BOT_TOKEN=your-token-here          # Discord server management
```

| Variable | Description |
|----------|-------------|
| `SYNABUN_DATA_HOME` | Root for mutable user state (default: `~/.synabun`) |
| `SQLITE_DB_PATH` | Path to SQLite database file (default: `~/.synabun/mcp-data/memory.db`) |
| `MEMORY_DATA_DIR` | Data directory for MCP runtime files (default: `~/.synabun/mcp-data/`) |
| `NEURAL_PORT` | Neural Interface server port (default: 3344) |
| `SYNABUN_ALLOWED_HOSTS` | Extra names this server answers to, comma-separated (default: `localhost`, IP addresses, this computer's own names, the tunnel and the invite proxy). See [Who may call the server](https://synabun.ai/docs) |
| `DISCORD_BOT_TOKEN` | Discord bot token for server management tools |

Set these in `~/.synabun/.env`, or let SynaBun use the defaults. Existing in-repository installs can preview and apply a safe move with `synabun migrate-data` and `synabun migrate-data --apply`.

### Updating safely

- **NPM:** `npm install -g synabun@latest` keeps user state outside the package. The in-app updater creates a verified pre-update snapshot before replacing code; a manual NPM update performs the same first-launch verification when `synabun` starts.
- **Git:** run `git pull --ff-only`, then launch `synabun` once. First launch migrates checkout-local state before normal startup. Do not run `git clean -fdx` until that launch has completed.
- **Conflicting roots:** SynaBun never merges two populated roots automatically. Run `synabun doctor`, then choose explicitly with `synabun migrate-data --choose external` or `synabun migrate-data --choose legacy`. Both copies are preserved before the choice is activated.

Scheduled backups are immutable timestamped ZIP files with manifest checksums and a consistent SQLite snapshot. The default retention keeps every backup for 24 hours, one per day for 30 days, and one per week for 12 weeks, capped at 10 GB. The former `synabun-auto-backup.zip` is recognized as a pinned legacy snapshot and is never automatically deleted.

**Settings → Backups → Download full backup** writes a verified `synabun-manual-<timestamp>.zip` straight into a folder you choose (your Downloads folder by default; the choice is remembered). SynaBun builds it there under a temporary name and renames it once it is verified, shows each phase while it works, and never replaces an existing file.

## Embeddings

SynaBun uses **local embeddings** via Transformers.js — no API key or internet connection needed (after the initial ~23MB model download). See [why we chose local over cloud](https://synabun.ai/blog/self-hosted-ai-memory-vs-cloud) and the [all-MiniLM-L6-v2 deep dive](https://synabun.ai/blog/all-minilm-l6-v2-mcp-vector-memory).

| Property | Value |
|----------|-------|
| **Model** | `Xenova/all-MiniLM-L6-v2` |
| **Dimensions** | 384 |
| **Runtime** | ONNX (via `@huggingface/transformers`) |
| **Cache** | `~/.cache/huggingface/` (permanent, auto-downloaded on first use) |
| **Cost** | Free |

The model runs entirely in-process — no external service calls, no API keys, no network dependency after first download.

## Claude Code Hooks

Hook commands are identical across installation scopes so Claude Code runs each handler once per event. See [hook integrity and token accounting](https://synabun.ai/docs) for migration, state isolation, and measured validation.

SynaBun ships with 10 [Claude Code hook](https://docs.anthropic.com/en/docs/agents-and-tools/claude-code/hooks) scripts (11 registrations across 9 lifecycle events) that automate memory usage across the entire coding session lifecycle.

| Hook | Event | Purpose |
|------|-------|---------|
| `session-start.mjs` | `SessionStart` | Memory header, compaction recovery, loop detection, session registration; shows SynaBun's greeting to an interactive terminal start |
| `prompt-submit.mjs` | `UserPromptSubmit` | Tiered recall nudges, loop iteration injection, the one note about the greeting |
| `pre-compact.mjs` | `PreCompact` | Captures the session transcript before context compaction for conversation indexing |
| `stop.mjs` | `Stop` | Combined obligations: compaction, loops, task memory, user learning, unstored plans |
| `post-remember.mjs` | `PostToolUse` | Tracks edits, clears enforcement flags when memories are stored, user learning, explicit recall receipts |
| `pre-websearch.mjs` | `PreToolUse` | Blocks WebSearch/WebFetch during active browser sessions to prevent interference |
| `post-plan.mjs` | `PostToolUse` | Auto-stores plans as memories when exiting plan mode |
| `pre-task.mjs` | `PreToolUse` + `PostToolBatch` | A shared 5-memory brief before subagents are dispatched; one unbriefed batch is denied, then retries are released |
| `subagent-start.mjs` | `SubagentStart` | Injects routine context when the host supplies the worker's task text |
| `subagent-stop.mjs` | `SubagentStop` | An optional reminder to save the worker's findings |

**Install via Neural Interface:** Settings → Projects → Workspaces → Enable (per project), or Settings → Automations → Automation behavior → Hooks (global).

For detailed hook documentation, customization options, and custom hook templates, see the [Hooks Guide](https://synabun.ai/docs).

## Skills (Multi-Runtime)

SynaBun ships slash-command skills that work on **Claude Code**, **Codex** and the **Antigravity** sidepanel, and includes a dedicated quick-action button in the **OpenCode** sidepanel.

### `/synabun` — Memory Command Hub

The entry point for all memory-powered capabilities. Type `/synabun` in Claude Code, Codex or the Antigravity sidepanel and an interactive menu appears:

| Option | What it does |
|--------|-------------|
| **Brainstorm Ideas** | Cross-pollinate memories to spark creative ideas. Uses multi-round recall with 5 query strategies (direct, adjacent, problem-space, solution-space, cross-domain) and synthesizes ideas traced back to specific memories. |
| **Audit Memories** | Validate stored memories against the current codebase. Runs 6 phases: landscape survey, checksum pre-scan, bulk retrieval, parallel semantic verification, interactive classification (STALE/INVALID/VALID/UNVERIFIABLE), and audit report. |
| **Memory Health** | Quick stats overview and staleness check — total count, category distribution, stale file references. |
| **Search Memories** | Find something specific across your entire memory bank using semantic search. |
| **Changelog** | Show the SynaBun release history and the newest user-facing features. Available as a dedicated quick-action button inside the OpenCode sidepanel. |

**Install:** Copy the skills to your global skills directory (Claude Code example below — Codex uses its own skills location, configured by the Neural Interface installer):

```bash
# Skills live at:
~/.claude/skills/synabun/SKILL.md
```

## SynaBun Rules

Your AI tool needs a short set of rules to use memory well: recall before substantial work, remember after each task, call SynaBun tools one at a time. SynaBun installs those rules when you connect a tool and keeps them up to date. There is nothing to paste.

| Tool | Where the rules go |
|---|---|
| Claude Code | `~/.claude/rules/synabun.md`, which Claude Code loads for every project |
| Codex CLI | a marked block in `~/.codex/AGENTS.md` |
| Antigravity CLI | a marked block in `~/.gemini/config/GEMINI.md` |
| OpenCode | `~/.config/opencode/synabun.md`, listed under `instructions` in `config.json` |
| Cursor | copy-only: **Settings → AI connections → Manual setup → Cursor**, then paste into Cursor Settings → Rules |

- **Connecting a tool installs its rules** and disconnecting removes them. If you connected a tool before this existed, SynaBun asks once and installs nothing until you answer.
- **The setup wizard installs them too.** Its *Install SynaBun Rules* step shows each tool's state and where its rules live, with **Install for all** for the connected tools that have none yet and Install, Update or Replace per tool. You can skip it and install later in Settings.
- **Updates are automatic** for a copy you have not edited (the switch is *Keep rules up to date automatically*). Edit the copy and SynaBun stops updating it; delete it and SynaBun does not put it back. SynaBun never removes rules you edited on its own: disconnecting the tool leaves an edited copy in place and says so, and **Remove** in Settings asks before it takes one out (a backup is kept).
- **Every file is backed up** before SynaBun changes it, under `~/.synabun/backups/rulesets/`.
- **Older pasted copies** in a project's `CLAUDE.md`, `AGENTS.md` or `GEMINI.md` are listed in **Settings → AI connections → SynaBun rules**. SynaBun removes one only when you ask, and only when it is an unedited copy.
- **Codex:** when a Codex home holds an `AGENTS.override.md`, Codex reads that file instead of `AGENTS.md`. Setup then shows the rules as *Shadowed*.

**Settings → AI connections → SynaBun rules** shows the state per tool with Install, Update, Replace, Remove, View and Copy. The rules themselves live in `neural-interface/templates/rulesets/`.

## Multi-Project Support

The `project` field is auto-detected from the working directory name. Memories from different projects are stored in the same collection but can be filtered independently.

When `recall` is called without a project filter, it searches **all** projects but gives a 1.2x boost to results matching the current project. Cross-project knowledge (like general patterns or tool usage) is still surfaced when relevant.

## Database

SynaBun stores memories in a single SQLite file (`~/.synabun/mcp-data/memory.db` by default). No external database service is needed.

```bash
# Database location
ls ~/.synabun/mcp-data/memory.db

# Inspect database, migration, client-registration, and backup health
synabun doctor
```

Use **Settings → Memory & backups → Backups** or the manual system backup action for a WAL-consistent, checksum-verified backup. Copying `memory.db` while SynaBun is running can omit uncheckpointed WAL data.

### Rebuilding after code changes

```bash
cd mcp-server
npm run build
```

No need to restart Claude Code — the MCP server is spawned fresh on each session.

### Migrating from Qdrant

If you have an existing Qdrant-based installation, use the migration script:

```bash
cd mcp-server
npm run migrate
```

This reads all memories from your Qdrant instance, re-embeds them with the local model, and inserts them into the new SQLite database.

## Known Limitations

### 1. `reflect` requires full UUID

`remember` returns the full UUID in its output. Use it directly with `reflect`:

```
reflect({ memory_id: "8f7cab3b" })                                    // Bad Request
reflect({ memory_id: "8f7cab3b-644e-4cea-8662-de0ca695bdf2" })        // Works
```

For existing memories, use `recall` to get the full UUID.

### 2. Parallel tool call failures

When making parallel MCP tool calls, if one fails, all sibling calls in that batch may fail. Make memory calls sequentially.

## Troubleshooting

<details>
<summary><strong>Common issues and fixes</strong></summary>

| Symptom | Cause | Fix |
|---------|-------|-----|
| `Cannot find module '.../dist/index.js'` | TypeScript not compiled | `npm run build` inside `mcp-server/` |
| `npx tsc` installs wrong package | npm's `tsc` package shadows TypeScript | Use `npm run build` instead |
| Node resolves path to `J:\mnt\j\...` | WSL path used with Windows Claude Code | Use Windows paths (`J:/...`) |
| `node:sqlite` not found | Node.js version too old | Upgrade to Node.js 22.5+ |
| `remember` fails with type errors | Rare — older MCP SDK serialization | Update MCP SDK, or use `reflect` as fallback |
| `reflect` returns "Bad Request" | Using shortened ID | Use full UUID from `remember` output or `recall` |
| "Sibling tool call errored" | Parallel MCP call batch failure | Make memory calls sequentially |
| Slow first `remember`/`recall` | Embedding model loading on first use | Normal — model loads once per session (~2-3s) |

</details>

## Cost

**Free.** SynaBun uses local embeddings (Transformers.js) and a local SQLite database. No API calls, no cloud services, no usage-based billing.

## File Structure

```
Synabun/
├── LICENSE                         # Apache 2.0 License
├── LICENSE-COMMERCIAL.md           # Commercial licensing (Open Core model)
├── CONTRIBUTING.md                 # Bug reports, feature requests, and forking guide
├── CHANGELOG.md                    # Version history
├── SECURITY.md                     # Security policy
├── .env.example                    # Example environment configuration
├── .env                            # API key config (generated by setup wizard, gitignored)
├── setup.js                        # One-command setup & launch script
├── README.md                       # This file
├── CLAUDE.md                       # Claude Code project instructions (gitignored)
├── public/
│   ├── synabun.png                 # Logo
│   └── openclaw-logo-text.png      # OpenClaw bridge logo
├── data/                           # Runtime data directory
│   ├── memory.db                   # SQLite database (all memories + vectors)
│   ├── claude-code-projects.json   # Tracked project paths with hook status
│   ├── hook-features.json          # Hook feature flags (conversationMemory, userLearning, …)
│   ├── greeting.json               # The greeting's one switch ({ "enabled": true }); see docs/greeting.md
│   ├── mcp-api-key.json            # API key for HTTP MCP transport
│   ├── pending-compact/            # PreCompact enforcement flags (per session)
│   ├── pending-remember/           # Edit tracking flags (per session)
│   └── precompact/                 # Session transcript cache (pre-compaction)
├── docs/
│   ├── usage-guide.md              # Detailed usage patterns & best practices
│   ├── api-reference.md            # Neural Interface REST API reference
│   └── hooks.md                    # Claude Code hook system documentation
├── skills/
│   └── synabun/
│       ├── SKILL.md                # /synabun command hub (entry point)
│       └── modules/
│           ├── idea.md             # Brainstorm Ideas module
│           └── audit.md            # Audit Memories module
├── hooks/
│   └── claude-code/
│       ├── session-start.mjs       # SessionStart — memory header, compaction recovery, session registration, SynaBun's greeting line
│       ├── prompt-submit.mjs       # UserPromptSubmit — tiered recall nudges, loop iteration injection
│       ├── pre-compact.mjs         # PreCompact — transcript capture before compaction
│       ├── stop.mjs                # Stop — combined obligations: compaction, loops, task memory, plans
│       ├── post-remember.mjs       # PostToolUse — edit tracking, flag clearing, user learning
│       ├── pre-websearch.mjs       # PreToolUse — blocks WebSearch during active browser sessions
│       └── post-plan.mjs           # PostToolUse — auto-stores plans as memories
├── memory-seed/                    # Bootstrap seed data for new installations
│   ├── README.md
│   ├── architecture/               # 5 architecture overview memories
│   ├── mcp-tools/                  # 7 tool documentation memories
│   ├── neural-interface/           # 5 UI/API documentation memories
│   ├── hooks/                      # 4 hook documentation memories
│   ├── setup/                      # 3 setup/onboarding memories
│   └── development/                # 4 development guide memories
├── .tests/                         # Vitest test suite
│   ├── vitest.config.ts
│   ├── unit/                       # Tool-level unit tests (6 files)
│   ├── scenarios/                  # Usage pattern + cost benchmark tests (5 files)
│   ├── mocks/                      # SQLite/embedding mocks
│   └── utils/                      # Test utilities
├── neural-interface/               # 3D visualization UI (http://localhost:3344)
│   ├── server.js                   # Express API — 55+ endpoints
│   ├── package.json
│   └── public/
│       ├── index.html              # 3D memory map (vendored Three.js)
│       ├── index2d.html            # 2D canvas visualization variant
│       ├── onboarding.html         # Setup wizard
│       └── shared/                 # Shared CSS/JS assets
└── mcp-server/                     # MCP server (Node.js + TypeScript)
    ├── package.json
    ├── tsconfig.json
    ├── run.mjs                     # Entry wrapper (sets cwd, imports dist/)
    ├── data/
    │   ├── custom-categories-*.json # Per-connection category definitions
    │   └── display-settings.json    # MCP response display config
    ├── dist/                        # Compiled JS (generated by npm run build)
    └── src/
        ├── index.ts                 # Tool registration + schema refresh (171 tools)
        ├── config.ts                # Namespaced env config, project detection
        ├── types.ts                 # MemoryPayload interface (incl. file_checksums)
        ├── http.ts                  # HTTP MCP transport
        ├── tui.ts                   # Terminal UI for interactive management
        ├── services/
        │   ├── sqlite.ts            # SQLite storage layer (vectors as Float32 BLOBs)
        │   ├── local-embeddings.ts  # Local embedding generation (Transformers.js)
        │   ├── categories.ts        # Category CRUD, hierarchy, descriptions
        │   └── file-checksums.ts    # SHA-256 hashing for sync tool
        └── tools/
            ├── remember.ts          # Store a memory
            ├── recall.ts            # Semantic search with time decay
            ├── forget.ts            # Soft-delete (moves to trash)
            ├── restore.ts           # Restore from trash
            ├── reflect.ts           # Update a memory
            ├── memories.ts          # List and stats
            ├── sync.ts              # Stale memory detection via file hashes
            ├── category-create.ts   # Create category (triggers schema refresh)
            ├── category-update.ts   # Edit category (triggers schema refresh)
            ├── category-delete.ts   # Delete category (triggers schema refresh)
            ├── category-list.ts     # List categories with hierarchy
            ├── youtube.ts           # YouTube trailer autopilot barrel (11 tools)
            └── youtube/
                ├── helpers.ts       # Shared session resolution, auth, shadow-DOM helpers
                ├── source.ts        # youtube_source — IGDB + Steam game trailer discovery
                ├── download.ts      # youtube_download — Steam mp4 / yt-dlp download
                ├── navigate.ts      # youtube_navigate — open Studio sections
                ├── upload.ts        # youtube_upload — Studio upload dialog automation
                ├── metadata.ts      # youtube_metadata — edit video metadata
                ├── media.ts         # youtube_thumbnail + youtube_endscreen
                ├── schedule.ts      # youtube_schedule — set publish time
                ├── playlist.ts      # youtube_playlist — manage playlists
                └── analytics.ts     # youtube_analytics + youtube_channel
```

## License

Licensed under the [Apache License, Version 2.0](./LICENSE).

You are free to use, modify, and distribute SynaBun under Apache 2.0. Premium features and enterprise extensions may be offered under a separate commercial license. See [LICENSE-COMMERCIAL.md](./LICENSE-COMMERCIAL.md) for details.

## Trademark Notice

"SynaBun" is a trademark of its authors. The license does not grant permission to use the SynaBun name, trademarks, service marks, or branding. If you fork this project, you must use a different name for your derivative work.

<!-- synabun:verification:start -->
Package verification: [downloadable VirusTotal reports and SHA-256 hashes](https://github.com/danilokhury/Synabun/releases/latest). Match the report to your exact version and file hash. Reports record engine coverage and analysis dates; they are not a guarantee of safety. Website results describe URL reputation, not a vulnerability audit.
<!-- synabun:verification:end -->

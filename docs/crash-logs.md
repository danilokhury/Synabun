# Crash logs

When one of SynaBun's own processes ends without being asked to, SynaBun writes a **crash report**: one file that says
what ended, how, what it was doing in its last seconds and minutes, how its memory behaved, and what SynaBun did next.
It is written on your computer, stays there, and is made to be handed to someone else: it holds no secrets and no
content.

This page says where the reports are, what is in them, what is never in them, and how to have the Assistant read one.

## Where they are

Crash reports live in the `crash-reports` folder inside the folder with SynaBun's logs:

| Install | Folder |
|---|---|
| Windows, desktop app or npm | `%APPDATA%\synabun\data\crash-reports` (usually `C:\Users\<you>\AppData\Roaming\synabun\data\crash-reports`) |
| macOS | `~/.synabun/data/crash-reports` |
| Linux | `~/.synabun/data/crash-reports` |
| Any, with `SYNABUN_DATA_HOME` set | `<SYNABUN_DATA_HOME>/data/crash-reports` |

Each crash is two files with the same name:

- `crash-<id>.txt`: the report as a person reads it. This is the file to send.
- `crash-<id>.json`: the same report for a program.

An id looks like `20261201T101502Z-server-0a1b2c3d`: when (UTC), which process, and a random part.

The folder also holds what the reports are made from:

- `blackbox/`: the flight recorders of the processes that are running right now. One is removed when its process stops
  as asked, and read into a report when it does not.
- `node-reports/`: Node.js's own diagnostic report of a fatal error, until it is read into a crash report (then removed).
- `dumps/`: the desktop app's local crash dumps (Electron's crash reporter). **A dump is a copy of a process's
  memory**: unlike a report, it can hold anything that was in that memory. Nothing uploads it; send one only to someone
  you trust with that, and only when asked.

To get there without typing a path:

- The notice SynaBun shows after it restarted itself has **Copy report** and **Open folder**.
- The desktop app's "SynaBun's server stopped" page has **Copy report** and **Open crash reports**. It works while the
  server is down: it reads the file from the disk.
- **Settings → App → Maintenance** has **Open crash reports**, **Copy latest report** and **Clear crash reports**.

Reports are kept within bounds: the 40 newest, and at most 24 MB. They are in no backup, and an update does not touch
them.

## Asking the Assistant

Ask in your own words, in any agent session connected to SynaBun (the Assistant, a Claude Code / Codex / OpenCode /
Antigravity session):

- "Show me the crash log."
- "SynaBun crashed, what happened?"
- "Debug the last crash."
- "How often has this happened?"

The Assistant calls the `crash_log` tool, shows the report's real text, and then explains it: what ended and how, how
often the same crash happened (its **signature**), the likely cause with the lines of the report that support it, what
you can try, and what to send to the SynaBun developer. When the report does not name a cause (a native crash without
a faulting module, a kill from outside), it says so and says what would tell.

`crash_log` only reads. It has three actions:

| Action | What it gives |
|---|---|
| `list` | The reports, newest first, and each signature with how often it happened and since when. |
| `read` | One report's full text (the latest unless an `id` is given), in pages (`offset`). |
| `evidence` | One part of a report within a token budget: `overview`, `log`, `windows`, `activity`, `memory`, `modules` or `similar` (earlier crashes with the same signature). |

It works while the Neural Interface is down, too: a session whose MCP server runs on stdio reads the files itself.
Deleting or clearing reports is yours alone, in **Settings → App → Maintenance**.

## Which processes, and which ways of ending

| Process | Reported when |
|---|---|
| The server (Neural Interface) | An error nothing handled, a fatal error of Node.js or V8 (out of memory, a failed check), a native crash (Windows `0xC0000409`, `0xC0000005`…; `SIGSEGV`, `SIGABRT`…), a kill from outside, a hang that was ended by force, an end while it started |
| The terminal host (`pty-host`) | An unhandled JavaScript error, a native crash, an external kill, a failed start, or a host that stops answering its server |
| Its supervisor | An error nothing handled (it is reported and the supervisor goes on), a loop of crashes or restarts it gave up on, an end nobody saw |
| The MCP server | An error nothing handled; a fatal error of Node.js |
| The desktop app | An error nothing handled in the app itself (reported, the app goes on), the window's page ending, the graphics or a helper process ending, a run of the app that ended without quitting |

A report is written by whoever can write it:

- **The process itself**, for a JavaScript error: it knows the error and its stack.
- **Whatever survives it**, for a native crash, a kill or a hang, which leave the dying process no time to write: the
  server for the terminal host, the supervisor for the server, the desktop app for its own processes. It reads the black box the dead process left.
- **The next start**, for an end nobody saw (the supervisor died with its server, the app was killed, the computer lost
  power): every black box whose process is gone without a clean end becomes a report. Processes that ended in the same
  moment become one report.

When two of them know about the same end, they write **one** report: the supervisor adds the exit status and what it
did to the report the server wrote about itself.

**Not reported**, because they are not crashes: Stop Server, Restart Server, an update, quitting the app, and the
operating system ending the session (a shutdown, a restart, a sign-out) when it says so first. A process that was asked
to stop and was then ended by force before it finished is not reported either. A computer that goes down without a word
(a power loss) is reported as `machine-restart`, marked as *not a fault of SynaBun*.

The forked terminal host records shell program names, terminal sizes, open and closed terminals, resize and kill
requests, and node-pty errors. Its report counts lost interactive and loop terminals. Terminal input, output,
arguments and environment values stay out. After a host death, existing sessions end. The server automatically
starts a fresh host for new terminals. It disables terminals until SynaBun restarts if more than five deaths occur within one minute,
or if five replacement attempts fail to keep a host ready for a full minute. With `SYNABUN_PTY_HOST=inproc`, terminals share the server process and its crash report.

## What a report contains

- **What and when**: the process, its pid, how long it had been up, the time in UTC and local time.
- **SynaBun**: its version and the kind of install (desktop, npm, git).
- **The system**: the operating system's name, version and build, the architecture, the locale, the versions of
  Node.js (and Electron / Chromium in the desktop app), total and free memory, the number of CPUs.
- **How it ended**: the exit code or the signal, decoded (`0xC0000409` is `STATUS_STACK_BUFFER_OVERRUN`: a fail-fast
  inside the process), and the kind SynaBun reads it as.
- **The error**, for a JavaScript failure: its name, message and stack.
- **Node.js / V8**, for a fatal error: its stacks, the V8 heap by space, the open handles by type.
- **What Windows recorded** (Windows only): the Application Error event (the faulting module, its version, the offset,
  the exception code) and the Windows Error Reporting event (the fail-fast code, the folder of Windows' own report).
  Windows writes these a few seconds after a crash; when a report was written first, they are added to it later.
- **Recovery**: started again, given up on (and after how many crashes in how long), gone on, or reported at the next
  start; and what was running when it ended (counts of agent runs, side-panel replies, terminals, browser sessions).
- **Last activity**, from the black box: the last sign of life, how long the main thread had not answered, the last
  named activity, the most recent events (a child process started or ended, a job), the most recent requests, the child
  processes still running.
- **Memory over time**: resident memory, the V8 heap, external memory and array buffers, at the end, at their peak and
  as a series back to the start; and the growth of the last half hour.
- **The event loop**: its delay, the worst one recorded, and every stall with what was running.
- **Loaded modules**: the DLLs or shared objects loaded into the process, those that come from outside the runtime and
  the operating system set apart (an antivirus, a security or banking plugin, an overlay), and each change to the list.
- **The log**: the last lines the process printed.
- **The signature**: a short id of *this kind of crash*, and how many earlier reports have it.

### The black box

A native crash ends a process without a last line, so the evidence has to be on disk already. While it is healthy, a
process appends small lines to a file of its own in `blackbox/`: a memory and event-loop sample every 5 seconds (every
30 for the supervisor and the app), each request, each child process, counts of what is open, and the loaded modules.
Nothing of it is written on the thread that serves you: the server hands its lines to a thread of its own, which also
notices when the main thread stops answering and writes that down while it is still stuck. A file is two segments of
384 KB at the most.

## What is never in a report

- API keys, tokens, cookies, passwords, page secrets, the supervisor's stop token.
- Memories, prompts, messages, replies, terminal contents, file contents.
- URLs, query strings and request bodies: a request is recorded as its **route pattern** (`POST
  /api/sessions/:id/message`), never the address that was asked.
- Arguments of a command: a child process is recorded as its **program's name and the names of its flags**
  (`claude -p --model`), never a value, a prompt or a path given to it.
- The environment: only a short allowlist of names (for example `NODE_OPTIONS`, `NEURAL_PORT`, `LANG`) is ever read.
- Your account's name: the home folder reads `~` in every path.
- Your computer's name and its network addresses.

Every string that goes into a report also passes the same redaction SynaBun uses for the logs it shows
(`lib/log-redact.js`): anything shaped like a credential becomes `[redacted]`. Log lines are cut at 400 characters.

One part of a report is not SynaBun's own wording about itself: **the log's last lines** are what the process printed
before it ended, as they are in `server-stderr.log` and `server-stdout.log`, with the redaction above and the home
folder taken out. SynaBun's log lines are diagnostics, not content, but a line can name a file or a project folder the
server was working on at that moment. Read that section before you send a report to someone outside.

The local dumps in `dumps/` are the exception named above: they are memory, not a report, and are never part of one.

## Switches

For a person who suspects the recorder itself. They are read when a process starts.

| Variable | Effect |
|---|---|
| `SYNABUN_CRASH_REPORTS=off` | No black box and no crash reports from the server, its terminal host, the supervisor and the MCP server. |
| `SYNABUN_CRASH_BLACKBOX=off` | No black box; a JavaScript error is still reported. |
| `SYNABUN_CRASH_CHILDREN=off` | Child processes are not recorded. |
| `SYNABUN_CRASH_MODULES=off` | The loaded modules are not read. |

## For developers

- `lib/crash-reports.js`: the store. `recordCrash()` keeps one report per death of a process, `amendCrashReport()`
  adds late evidence, `renderCrashReportText()` is the text. Every writer hands in its redaction.
- `lib/crash-blackbox.js`: the recorder (`startBlackbox`) and its reader (`readBlackbox`, `summarizeBlackbox`).
- `lib/crash-process.js`: what a Node process does with them: `startCrashGuard`, `reportProcessEnd` (the supervisor),
  `sweepUncleanEnds` (the next start), `guardSupervisor`, the Windows lookups.
- `packaging/desktop/src/crash.mjs`: the desktop app's part. `crash-reports.mjs`, `crash-blackbox.mjs` and
  `server-exit.mjs` there are byte-for-byte copies of the files in `lib/`.
- `mcp-server/src/tools/crash-log.ts`: the `crash_log` tool. `neural-interface/lib/crash-reports-api.js`:
  `/api/system/crash-reports` for the owner's pages.

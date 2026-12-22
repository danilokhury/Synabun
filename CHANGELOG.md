# SynaBun v.2.6.0

Long Assistant chats now carry on from a summary, the Assistant and its workers can find skills and external tools when they need them, and Codex and OpenCode updates no longer need a SynaBun restart. This release also tightens what agents and the automation browser are allowed to do on your behalf.

## ✨ New

- **Assistant chats go on from a summary.** SynaBun keeps a summary with each long Assistant chat. When you come back more than an hour later, or switch provider or account, the chat continues in a fresh session that starts from the summary, your latest messages word for word, and what is still open: running workers, cards, permission, plan and route mode. Your rules and decisions are kept as exact quotes. It works with Claude Code, Codex, OpenCode and Antigravity, and on WhatsApp.
- **You can read and correct that summary.** A "Continued from a summary" line in the panel opens it, with a box for your corrections. They come first in every new session and are never overwritten. The Assistant can also search the chat's full history.
- **Skills and MCP tools on demand.** The Assistant and its workers can search your installed skills and read one when a task needs it. They can also find and call tools from your other MCP servers through SynaBun, with each call checked against your permission rules and shown on the card. Settings → Skills → Skills for agents switches a skill off for agents.
- **Video Studio keeps shots and versions.** An agent editing your video can change a single shot's source, motion, transition or grade, pick an earlier take, name a version of the cut and restore an earlier one.
- **A warning for schedules on a switched-off model.** An active schedule that would still run on a model you have since switched off is now flagged in the Schedules list and in its editor.

## 🛠 Fixed

- **Video Studio works with Gemini's new layout.** Image and video generation failed after Gemini renamed its mode buttons and moved the original-size download into a menu. After a failed job, the next attempt can now start.
- **Codex and OpenCode updates no longer need a restart.** After an update SynaBun checks the new version, replaces its own processes when they are idle and reads the model lists again. If the new version does not work with SynaBun, you are told why and how to go back. A Codex update could stop every Assistant worker before its first turn, and OpenCode models could disappear until a restart; both are fixed.
- **Switched-off models stay out of the menus.** Model menus sometimes listed every OpenCode model instead of only the ones you enabled. A saved template or route that uses a switched-off model now keeps it, marked unavailable, instead of silently changing to another one. The Automation Studio template editor no longer offers switched-off models.
- **Antigravity can use SynaBun's memory tools.** The Assistant running on Antigravity could end its turn before reading the tools it needed. Antigravity's web permission rules also use the right names now.
- **Approvals behave as approvals.** Codex tool approvals are treated as permission requests even when they arrive as forms. OpenCode's mode restrictions and your denials stay in force for workers, subagents and resumed sessions.
- **The importance judge no longer lowers important memories.** With "Apply judged importance to memories" on, a memory saved at 8 or higher could be lowered. The judge can still raise it.
- **Memory tools accept either ID name.** Updating, forgetting and restoring a memory now work with `id` as well as `memory_id`.
- **The memory sync check is much faster,** and it refuses a request it does not understand instead of checking every memory.
- **Restarts no longer lose worker results.** A result that arrives while SynaBun restarts is delivered at the next start.
- **Teams you merged yourself can be cleaned up.** A finished team whose branch you merged with git can now be removed, after you confirm.

## ⚙️ Changed

- **Some controls are yours only.** MCP credentials, plugin management, Assistant session settings, Style Guide proposal decisions, YouTube, IGDB and Steam credentials, and desktop controls can only be changed from your own browser or app, even when the automation browser has owner access. Agents can still stop computer use.
- **Leaving plan mode asks for a new route.** The Assistant decides again where the work should run.
- **The worker sandbox is a real switch.** With Protect workers set to Off, workspace and full workers run with no sandbox, including on Codex, and tasks that had to stay in the chat can be given to workers. Read-only, restricted and team workers stay limited.
- **Smaller first requests for the Assistant.** Detailed instructions are now read only when a task needs them. The Assistant loads fewer extra tools and plugins by default, and Codex and OpenCode use SynaBun workers instead of their own subagents.

---

# SynaBun v.2.5.3

Codex workers that cannot start now say why, instead of failing with a bare "write EPIPE". Agents Studio's Inbox and Skills Studio's Library open faster, and a few settings and menu glitches are fixed.

## 🛠 Fixed

- **Codex workers explain a failed start.** When Codex could not start a worker, for example because of a setting in a project's own configuration, the run failed with a bare "write EPIPE" and SynaBun treated it as a temporary error. SynaBun now shows Codex's own exit code and its last error lines, with passwords and keys hidden. A setup problem is no longer retried or sent to a stronger model. A real network, rate-limit or server error is still retried. Codex also starts in the same project folder that the worker's tools and conversation use.
- **Model switches in the Maritaca card save once.** In Settings, each click on a Maritaca model's switch or on "all" / "none" was saved twice, and the late second save could switch a model off again. Each click now saves once.
- **Keyboard shortcuts work on menus.** With focus on a closed dropdown, ⌘/Ctrl+Enter and ⌘/Ctrl+S reach the page again instead of opening the menu.

## ⚙️ Changed

- **A faster Agents Studio Inbox.** The Inbox gets finished research and review teams, with their reports, in one request. It no longer opens each team separately. It reads git branches once per project and looks up workers a few at a time.
- **A faster Skills Studio Library.** The Library reads your installed skills once, not once per skill. To tell whether a skill that ships with SynaBun has an update, it uses the version SynaBun has already checked, without fetching it again.

---

# SynaBun v.2.5.2

SynaBun no longer freezes for half a minute when a Claude Code session starts, and Agents Studio is reorganised around what you need to do next. Money protection is now one switch you control in Settings and in Browser Bridge, which also checks every click it makes, and SynaBun reads X again after X changed its layout.

## ✨ New

- **Agents Studio, reorganised.** The Studio now has Inbox, Running, Agents, Teams and History. The Inbox puts questions and permission requests that are blocking a worker first, then work waiting for you to accept, then reports, and every row has one clear action. Reports open in a new dialog that says how the run ended in plain words and lists the next steps first. Reports you have opened, or marked as seen, move to History. You can undo marking them seen. Failures are cleared only when you confirm it, and finished teams can be cleaned up in one confirmed step.
- **One switch for money protection.** Money protection keeps SynaBun's browser away from ads, boosts, payments and billing pages. It is now a single setting that stays on until you turn it off. Change it in Settings → Browser or from the Browser Bridge popup. While it is off, the Browser Bridge icon shows a "!" so you always know. Agents, loops and workers cannot change it.
- **Browser Bridge 1.11.0.** Before Browser Bridge clicks something on a page, it checks the button and refuses ad, boost and payment controls and links to ads or billing addresses. On X, a loop's click is checked twice and only goes through if the button did not change in between. A browser command that would run past the time left for its request is no longer sent. SynaBun offers the update in Settings.

## 🛠 Fixed

- **No more freezes when a session starts.** On some machines, picking a model or starting a Claude Code session could freeze SynaBun for 20 to 55 seconds, and the app showed "server offline" in the meantime. Recording which skills a session uses no longer re-reads its settings over and over, and a smaller pause that happened every minute is gone too.
- **SynaBun reads X again.** X stopped labelling posts in a way SynaBun recognised, so reading a timeline returned nothing. Timelines, post times, reply, repost and like counts, and trends are read again, in any interface language. When nothing is found, SynaBun now says whether the page had no posts or had posts it could not read. It also recognises X's new post and reply boxes.
- **Billing pages are caught by their full address.** Some ads and billing addresses, such as Facebook's business pages, could get past the address check in SynaBun's own browser. They are now refused there as well.

---

# SynaBun v.2.5.1

The Assistant can now ask for several details at once with a small form, and it remembers exactly which suggestion you clicked. Its mascots have their blinking pill eyes back, the Assistant on Codex keeps its instructions when you resume a conversation, and opening Settings no longer slows down memory searches.

## ✨ New

- **Forms in the Assistant.** When the Assistant needs several things from you before it hands work to a worker, such as the project, the model and the task, it can show a short form in the side panel or the terminal tab instead of asking one question at a time. Fill it in and submit it in one go. The model routes and approval settings you already have still decide where the work runs. If the Assistant is busy, the form keeps what you typed so you can send it again. A submitted form becomes a receipt that is still there when you reopen the conversation, and a form the Assistant no longer needs is marked as expired.
- **Your clicks on suggestions are remembered.** When you click one of the Assistant's suggested next steps, decisions or answers, it receives exactly what you picked, and the card shows your choice in the side panel and the terminal tab, also after a reload. If the Assistant is still busy, your selection stays editable until you can send it.

## 🛠 Fixed

- **The Assistant on Codex keeps its instructions.** A Codex conversation now gets the Assistant's role and rules both when it starts and when you resume it, so a resumed conversation behaves the same as a new one.
- **Opening Settings no longer slows down memory.** Loading the judgment statistics or the skills lists could keep memory searches waiting. These reads now run on their own, so searches answer as quickly as before. The judgment statistics for the last 24 hours and 7 days are read from the log, so they now include every SynaBun process and survive a restart.
- **Worker output is saved in the background.** The live output of a running worker is now written to disk without pausing SynaBun, and a slow disk no longer makes it fall behind or keep old copies.

## ⚙️ Changed

- **The mascot's eyes are back.** Every mascot in the Assistant panel and on the loading screen now has its round pill eyes again, blinking and following where the drawing looks, while keeping the drawn smile and props.

---

# SynaBun v.2.5.0

The Assistant can now go shopping for you: ask for something you want to buy, and it compares offers from different stores, checks that each store is reliable, and recommends one. Video Studio arrives as a first version, so an agent can turn a brief into a short video cut to the beat of your music, using the AI web apps you already use. Agent teams can now send finished work back for changes and join several parts at once, and schedules set to another time zone run on time again.

## ✨ New

- **Shopping in the Assistant.** Type "I want to buy…" (or "Eu quero comprar…") and describe what you want, with a budget if you have one. The Assistant looks for 5 to 12 comparable offers from different stores on comparison sites, Google Shopping and marketplaces. It records each offer's seller, price, shipping and condition, and leaves unknown shipping as unknown. Every store is checked for customer reputation and public registration (in Brazil, for example, Reclame Aqui and the store's company registration) and gets a verdict: trusted, caution, unknown or avoid. You get the best pick, the alternatives and the reasons a cheaper offer may be risky, with links to the evidence and when it was captured. The comparison appears as a card in the panel and updates while the research runs.
- **Shopping knows where you buy.** SynaBun works out your country from your computer's language and time zone, asks once when they disagree, and remembers your answer. The first search in a country also learns where people there compare prices and report bad stores, and reuses that next time.
- **Shopping never spends money.** The Assistant only reads public pages in one SynaBun browser tab. It never adds to a cart, checks out, signs in, creates an account or enters personal or payment details. Sponsored listings earn no trust. You decide whether to buy.
- **A Shopping route and agent.** Model routes has a new Shopping route, so you choose which model does this work, and Agents Studio includes a ready-made Shopping Researcher agent.
- **Video Studio (first version).** Give an agent the Video Studio tools and a brief, and it plans a storyboard, makes start frames with one consistent look, turns the best frames into clips and cuts them on the beat of your music, with text overlays and a fade out. It renders a quick preview first and then the final one-to-two-minute video in your project's aspect ratio. Frames and clips are made in the Google AI web apps you are already signed in to, such as Gemini, so there is no paid API, and every step records how much of your quota it used. Editing needs FFmpeg installed on your computer.
- **You approve each video step.** Video Studio stops at four points: the storyboard with its quota budget, the frames, the clips and the final cut. Each one appears as a review card in the Assistant panel with contact sheets and the preview, and in your linked WhatsApp chat. Pick candidates, add notes, ask for another round or approve. You can review everything yourself, let the model suggest picks for you to confirm, or let it decide after you approve the storyboard.
- **Agent teams can send work back.** After a team member's part has been joined, the Assistant can reopen that part, give it to a new worker with the changes it needs, and join it again.
- **Join several parts at once.** When several parts of a team's work are finished, the Assistant can join them together and run your tests once, instead of once per part.

## 🛠 Fixed

- **Schedules in another time zone run on time.** A schedule set to a time zone other than your computer's could run hours early and then run again every few minutes all day. Schedule times are now read in the schedule's own time zone, including daylight saving changes. Wrong times saved by earlier versions are corrected when SynaBun starts, without running the schedule.
- **Existing test failures no longer block a team.** A team's test check now compares with the project as it was when the team started. Tests that were already failing before do not hold up a team's work; only new failures do. A part that failed under an older check is checked again under the current one.
- **Teams keep their settings and clean up properly.** A team keeps its approved model route after SynaBun restarts. A team whose work went to a branch other than the one you have checked out can now be cleaned up, and a worker whose record was lost in a restart no longer blocks cleanup.
- **Computer use on Windows can see the screen.** Screenshots on Windows failed every time; they now work, including windows drawn as overlays. When an app has several windows, the Assistant reads the right one and is told which other windows are open. An action that worked is no longer reported as failed just because the screenshot after it failed, so it is not repeated. Looking at the screen and waiting no longer pause while you use your mouse and keyboard; only clicking and typing do.
- **The OpenCode panel keeps your project folder.** Opening a worker's session or closing a tab no longer changes the folder your next new session starts in, and a worker's tab shows the folder that worker runs in.
- **OpenCode workers say why they are waiting.** When OpenCode retries a request because the provider is busy or limited, the run shows the provider's message and the attempt. A run that ends while still waiting says so instead of ending without a reason.
- **Skill evaluations on OpenCode start again.** OpenCode can now read its own evaluation settings inside the evaluation's protected sandbox on macOS, so these evaluations no longer fail at the start.

## ⚙️ Changed

- **Skill evaluations use your Review route to grade.** In Skills Studio's Test tab, the model that grades an evaluation now comes from your saved Review route, and the tab shows which model that is. You can pick another model for one run. SynaBun no longer falls back to a model you did not choose: if no Review route is set, or its model cannot grade, the tab asks you to pick one.
- **Evaluations fail fast when the grader cannot answer.** The grader is checked before any trial runs, so an unavailable grader stops the evaluation at once instead of after every trial. Cases that could not be graded are shown as ungraded instead of being counted as passed or failed.

---

# SynaBun v.2.4.11

Agents can now bring their own browser tab into view, so WhatsApp Web automations work even when the browser window is minimized or covered. Computer Use now works on Windows conversations, and newer OpenCode versions start with a warning instead of being refused.

## ✨ New

- **Agents can show their own browser tab.** An agent can now select its own tab inside its browser window without taking focus from what you are doing. With the SynaBun Browser Bridge 1.8.0, it can also restore and bring forward a minimized or covered window when a page has to be visible. SynaBun does this by itself only for an agent's WhatsApp Web tab, because WhatsApp shows just one message when its page is hidden. No other site brings the browser forward. Update and reload the extension under Settings → Browser to use it. This needs full control.

## 🛠 Fixed

- **Computer Use tools appear on Windows.** On Windows, conversations with Computer Use on and desktop access granted now get the tools that find and operate desktop apps. Before, these tools only appeared on macOS.
- **Codex follows the Computer Use switch.** Turning Computer Use off in a local Codex conversation takes away desktop access right away. When you turn it back on, Codex gets access again on its next turn.

## ⚙️ Changed

- **Newer OpenCode versions start with a warning.** OpenCode 3 and later now starts like OpenCode 2 instead of being refused. If you update OpenCode, it keeps working, and Settings → OpenCode shows a note that this version is newer than the ones SynaBun was tested with. Only OpenCode 1 and OpenCode 2 versions older than 2.0.32 are still refused.
- **OpenCode no longer holds up browser profiles.** SynaBun no longer checks every running OpenCode before it opens a MoreLogin browser profile, so a slow OpenCode can no longer keep a profile from opening.

## Removed

- **The "Verify OpenCode" panel in Settings.** It was only needed for the OpenCode check described above, which is gone.

---

# SynaBun v.2.4.10

Discover in Skills Studio is now a store where you can browse and install skills and plugins from Claude, Codex, OpenAI and Antigravity catalogs. The Assistant can now suggest a new saved route for you to approve, in the panel or on WhatsApp, and computer use comes to Windows. This release also fixes models that switched themselves off and makes the skill and plugin scan harder to fool.

## ✨ New

- **Discover is a store.** Skills Studio → Discover now opens on a storefront: a featured skill and plugin, shelves by category and source, and "Browse all" with search, filters, sorting, and grid or list views. Every item shows its name, publisher, description, picture and whether it is already installed. Get opens one install sheet with the scan result, the license and where the item will go, and nothing is installed until you confirm. The official catalogs can be switched on in one step under Sources, and a catalog older than a day refreshes by itself when you open Discover.
- **Codex plugins in Discover.** Discover now lists the plugins Codex offers, with their logos, screenshots, categories and developers. With a signed-in Codex that is the whole catalog of more than fourteen thousand plugins, loaded without slowing SynaBun down.
- **Antigravity plugins in Discover.** The Antigravity plugin marketplaces are now a Discover source. Each plugin is pinned to an exact version and scanned before it can be installed, and you can disable, enable or uninstall it from the store.
- **Install a skill into several assistants at once.** A skill from Discover can go to Claude Code, Codex, OpenCode and Antigravity in one step, each into its own skills folder. The receipt shows where it was installed.
- **The Assistant can suggest a new saved route.** When the model or account behind a saved route runs out of usage, the Assistant no longer just tells you to change it in Model routes. It suggests another model that can do the job and shows you a card with the current route, the suggested one, the reason and how much usage is left. Nothing changes until you press Approve. An approved route stays saved until you change it.
- **Switch models by asking.** Ask the Assistant to switch named models on or off and it does it. Every switch is recorded and shown in the conversation. It only switches models when you ask.
- **Approve route changes and switch models from WhatsApp.** Route suggestions also show up in your linked WhatsApp chat. Reply Approve or Not now (Brazilian Portuguese works too). Only the linked owner can answer, and whichever answer comes first, on the phone or in the panel, is the one that counts. You can also ask from WhatsApp to switch models.
- **Computer use on Windows.** The Assistant can now operate desktop apps on Windows 10 (version 1809 or newer) and Windows 11, with the same tools and the same safety rules as on macOS. Password managers, sign-in and administrator prompts, Windows Security, terminals and browsers stay off-limits, and so does any window running as administrator. The small helper it needs is built on your PC the first time you use it, with nothing to download. This is the first Windows version, so please report anything that does not work.

## 🛠 Fixed

- **Models no longer switch themselves off.** Models you had left on in the Assistant's Models list or in Settings → OpenCode could turn up off again with no click. Four things caused it, and all four are fixed. A window with an old copy of the list could save it over newer changes. A save that failed went unnoticed until the next reload. A quick double-click could hit the next row after the list moved. And an agent could change the list. Now each click changes only the model you clicked. A save that fails tells you so, a click right after the list moves is ignored, and only you can switch models from the page. Every change is recorded.
- **Switching a model off no longer switches off its aliases.** An alias such as `default` now has its own on/off switch. Before, switching a model off also switched off every alias that pointed to it, which looked like a model turning itself off.
- **Route-change cards are safer.** A route you save while a card is being approved is no longer overwritten. Pressing Not now while a save is under way no longer gives a confusing result. Open cards survive a restart, and the automation browser can no longer approve a card or switch models.
- **The skill and plugin scan is harder to fool.** Downloads hidden with quotes or backslashes, such as `c''url`, are now caught. So are private paths and start-up files written with quotes. Text hidden inside a picture or a font is checked the same way as any other text. The scan can no longer be made to run for minutes, it runs off SynaBun's main thread with a time limit, and very large reference packages are now read in full.
- **Discover is easier to read.** Scan findings and fixes appear in your page's language, and a plugin's Disable, Enable and Uninstall look like buttons. Featured cards show the item's own icon without blowing it up, names keep their acronyms, and installs default to your main home folder.
- **SynaBun says "PC" on Windows.** On Windows, SynaBun now says "PC" instead of "Mac" in routing, Settings, Skills Studio and WhatsApp, in English and Portuguese.

## ⚙️ Changed

- **Update checks every hour.** While the Neural Interface is open, it quietly checks every hour for SynaBun updates and refreshes the CLI version badges. If a tab has been in the background past an hourly check, it checks once when you return. The desktop app still handles its own updates.

---

# SynaBun v.2.4.9

This release fixes OpenCode dropping to offline again and again on a computer that answers one of SynaBun's start-up checks slowly, as reported on a Windows PC. It also adds a guide to crash reports.

## ✨ New

- **A guide to crash reports.** SynaBun now comes with a short manual about the crash reports added in 2.4.8: where they are kept, what is in them, what is never in them, and how to have the Assistant read one.

## 🛠 Fixed

- **OpenCode no longer drops to offline on a slow computer.** Every time SynaBun starts OpenCode, it first checks that the OpenCode server is protected by its password. One step of that check waited a second and a half for an answer, once, and treated a late answer as a failed check. On a computer that answers slowly, OpenCode was then refused at every start: the panel flipped between offline and reconnecting, and the Assistant and workers on OpenCode could not start. SynaBun now waits longer and asks again before a missing answer counts.
- **One late answer no longer stops an OpenCode server that works.** With an AI browser attached, a single late answer during a later check stopped a running OpenCode server and disconnected the browser, and the same thing could happen again right after the restart. The check is now run again first. Nothing about the protection changed: a server that gives a wrong answer is still stopped at once, and one that never answers is still refused.
- **The OpenCode panel says why OpenCode was not started.** When the check refuses a start, the panel now shows the reason instead of only "offline", and SynaBun tries again by itself when the check simply got no answer. Settings → Executable paths → Verify OpenCode shows when a step needed more than one try and how long it took.

---

# SynaBun v.2.4.8

SynaBun now keeps a report of every crash on your computer, and the Assistant can read it and explain what happened. This release also adds optional freeze diagnostics, brings a closed AI browser back by itself in extension mode, and lets WhatsApp reconnect when WhatsApp stops accepting the version SynaBun uses.

## ✨ New

- **Crash reports.** When SynaBun, its terminals or the desktop app end unexpectedly, a report is saved on your computer with what SynaBun was doing, how its memory behaved and what the system said about the crash. The crash notice names the report and offers Copy report and Open folder, and the desktop app's stopped page shows the same even when the server is down. Settings → App → Maintenance lists your reports and lets you copy the latest one or clear them all. Reports hold no keys, passwords, prompts, messages or file contents, and nothing is sent anywhere.
- **Ask the Assistant why SynaBun crashed.** Say "show me the crash log" or "why did SynaBun crash?" and the Assistant reads the real report and explains it. This works on every connected agent through the new `crash_log` tool, which only reads; only you can delete reports.
- **Freeze diagnostics.** SynaBun can record which function it was running when it freezes for 5 seconds or more, which makes a freeze much easier to report and fix. You are asked once whether to turn it on, and you can change it any time in Settings → App → Maintenance. The record stays in the log on this computer.

## 🛠 Fixed

- **A closed AI browser is opened for you in extension mode.** With "My browser · use the extension" as the connection mode, every browser task failed at once when the paired browser was closed or had no window of the paired profile. SynaBun now starts that browser and profile itself, or opens one window of the paired profile when the browser is already running, and waits for the extension to connect. It never starts another browser or profile, and it opens only one window. If the extension still does not connect, the message says what to check.
- **WhatsApp reconnects when its version is refused.** From time to time WhatsApp stops accepting the WhatsApp Web version a connector uses, and the connection then failed again and again. SynaBun now looks up the current version and reconnects by itself, usually within seconds. Your link is kept and nothing has to be paired again. Settings says why it is reconnecting, and tells you when only an update of SynaBun can help.
- **SynaBun recovers from crashes more reliably.** The part of SynaBun that restarts the server no longer stops when it meets an error of its own, so the server is not left without anything to start it again. A page of the desktop app that keeps failing is reloaded five times in a minute and then the status page says so, instead of reloading for ever. Terminals that cannot start are no longer restarted without end, and Start again stays available after you open the logs.
- **Fewer pointless sign-in attempts.** When Claude Code's sign-in had expired, SynaBun kept starting it in the background for small tasks such as the greeting, and each start failed the same way. SynaBun now waits before trying again.
- **Long freezes say more in the log.** A freeze of several seconds now records whether SynaBun was computing or waiting, how much memory it used, and whether a slow write or a memory clean-up caused it. The log also repeats itself less.

---

# SynaBun v.2.4.7

This release fixes scheduled runs that kept failing on a MoreLogin profile after one of its tabs froze. SynaBun now cleans up its own frozen tabs, recovers the profile by itself where it safely can, and tells you when a profile's launches keep failing.

## 🛠 Fixed

- **A frozen tab no longer blocks a MoreLogin profile.** When a tab SynaBun had opened stopped answering, every later scheduled run on that profile could fail at launch with a "Network guard" timeout until you stopped the profile by hand. SynaBun now closes the tabs it opened for a session that stopped answering, and closes a frozen tab it left behind the next time it connects to the profile. Tabs you opened yourself are never closed.
- **A blocked profile is restarted once, then retried.** When a scheduled run or a loop cannot start because the profile's browser does not answer, SynaBun restarts that profile once and tries again. It does not restart a profile that another automation is working in or that you have open in SynaBun, never switches to another profile or browser, and restarts a profile at most three times in 24 hours so it does not use up your MoreLogin daily launches.
- **You are told when a profile keeps failing.** After two failed launches in a row on the same profile, SynaBun shows one notice with the profile, the runs that failed, the error, what SynaBun already tried and how to fix it. The notice goes away when a launch on that profile works again or when you dismiss it.
- **Other runs keep their tabs.** When one run's tab fails, SynaBun closes only that run's tabs. Tabs that belong to other runs in the same browser session, which may be in the middle of an upload, stay open.

---

# SynaBun v.2.4.6

Agents Studio gets a Work view that gathers everything your workers need from you. This release also fixes a Safari web app that kept showing "Connection Failed", Claude Code signing out on Windows, and long freezes when opening large Codex threads.

## ✨ New

- **See all your work in one place.** Agents Studio opens on a new Work view next to your agents. Tasks are grouped into Needs you, Active, In review and Finished. When a worker asks a question or needs permission, you can answer it right in the list without opening the run.

## 🛠 Fixed

- **The Safari web app connects again.** After the server had been unavailable, the web app could keep showing "Connection Failed" even though the server was running. SynaBun now loads the page fresh every time. If the first screen still fails, it retries a few times and shows Connecting with a Retry button before asking. If the error appears once more after updating, quit and reopen the web app.
- **Faster startup with large memory stores.** Loading the memory list no longer blocks the server for several seconds on every page load. The Assistant's knowledge and the greeting also load much faster on large stores.
- **Claude Code stays signed in on Windows.** SynaBun could overwrite Claude Code's global settings while Claude Code was writing them, removing your sign-in. SynaBun now waits for Claude Code's lock, changes only its own entry and never writes a file it cannot read.
- **Large Codex threads open without freezing SynaBun.** A saved thread with many generated images could hold the server for over a minute. History now loads in smaller pages, and each image's data is fetched only when you open its card.
- **WhatsApp picks the account with usage left.** WhatsApp conversations on Claude Code or Codex move to the signed-in subscription with the most usage left when their account runs out, signs out or is removed, and they never take another provider's account. When every subscription has hit its limit, WhatsApp tells you when the first one resets.
- **Steering a Codex team worker redirects it.** A change you send to a running Codex worker in a team now updates its task instead of ending it. Codex team workers can also use the team board.
- **Landing a team matches what you confirmed.** Land always uses the team's original branch and only the changes the preview showed. If either branch moved since then, nothing is landed and Studio shows the updated preview.
- **Skills install correctly on Windows.** Skills with executable files no longer show as changed on Windows. The safety scanner also stops flagging command names inside longer words, such as Portuguese words with accents.

## ⚙️ Changed

- **Skills Studio checks each install right away.** Right after an install, each runtime shows whether it can find and use the skill, so you no longer need to press Verify first. Health also no longer marks Claude Code and Antigravity installs as unverified just because those runtimes cannot list their skills.

---

# SynaBun v.2.4.5

Browser setup now walks you through connecting Chrome, Edge or Brave. Agents Studio also shows when a team's work has already reached your branch and lets you clean up from the team card.

## ✨ New

- **Connect your browser in six steps.** Choose your installed browser in Settings → Browser. The guide shows where to enable Developer mode, load the extension and allow user scripts. Browser Bridge 1.6.0 checks the permission in your browser so you can see exactly when setup is complete.
- **Clean up merged teams.** When you merge a team's changes yourself, Agents Studio shows the branch that already contains them. Choose **Clean up & remove** to remove its worktrees, branches and card. If a worker is active, edits are pending or commits still need merging, Studio shows what needs attention.

## 🛠 Fixed

- **Finished teams stay finished.** Teams that were merged outside Studio can now be recognized after a restart. Open and finished teams appear in separate lists, and you can remove finished records once their worktrees are gone.
- **Read long tool results.** Assistants using Claude Code or Antigravity can read the full output when their command-line tool saves a long result to a file. This helps the Assistant finish reading a memory search or worker report in the same turn.
- **WhatsApp respects Autonomous mode.** The Assistant uses your saved model choice or picks one automatically. For ordinary text requests, it can act without an approval prompt. Pictures, forwarded or quoted messages, and audio still require approval for commands or file changes.

---

# SynaBun v.2.4.4

You can now redirect an Assistant or worker mid-task and follow background commands as they run. This release also improves Windows updates and brings built-in page readers to the Browser Bridge.

## ✨ New

- **Steer an Assistant or worker.** Press Enter while the Assistant is working to send a new direction immediately. Use Alt+Enter to queue a message for later. A running worker has its own Steer action, and the conversation shows where you redirected it.
- **Follow background tasks.** In the Claude Code panel and in Assistant tabs running Claude Code, open the activity counter to see background commands and watches, read live output, or stop a task. You can reopen the tab to see how a task finished.
- **Read pages through Browser Bridge 1.5.0.** Assistants and scheduled runs can read text and Markdown, continue through long articles, and extract supported feeds with Allow User Scripts turned off. The bridge can open a tab even when the browser has no normal window open.

## 🛠 Fixed

- **More responsive Windows sessions.** Saving panel state and reading long conversations now cause fewer pauses that could make the server appear offline. Large Codex conversations are captured again.
- **More reliable Windows updates.** The updater retries when files are still in use, identifies processes holding the installation folder, and reopens the previous version if the replacement hangs.
- **Coding workers can start with the browser closed.** A worker that needs a page later opens a tab when it first uses the browser. Connection messages explain how to reconnect the selected browser or profile.
- **Clearer memory-save results.** Retrying an automatic memory save after a worker finishes now recognizes an existing save and returns its memory ID.

---

# SynaBun v.2.4.3

This release fixes OpenCode turns that ended too early and sessions that came back to life after a stop, makes OpenCode updates take effect without a restart, and stops the auto-close toggle from losing your drafts and queued prompts. The browser extension is now downloaded when you connect your browser.

## 🛠 Fixed

- **OpenCode turns wait for long shell commands.** When a command such as a test run outlived its time limit, the OpenCode side panel and the Assistant went idle while it was still running, and its output was never read. The turn now stays active until the model has answered, and the command's output shows live in the side panel and the Assistant's activity view, also after a reload. Stop ends background commands too, and tells you when one is still running.
- **Stopped OpenCode sessions stay stopped.** A session stopped in the middle of a turn could start running again, and calling its model, the next time OpenCode was opened in a terminal. SynaBun now ends running turns before it stops OpenCode. Sessions left in that state by an earlier version can still resume once.
- **OpenCode updates take effect right away.** After an update, SynaBun kept using the old OpenCode version until it was restarted. It now switches to the new one as soon as nothing is running on the old one.
- **OpenCode updates on Windows.** An OpenCode installed with its own installer can now be updated from the update badge, and a WinGet install no longer shows an update that WinGet does not offer yet.
- **Auto-close closes finished OpenCode sessions.** With the auto-close toggle on, a finished OpenCode session no longer stays in the tray. Sessions that were never automations are now closed without being deleted, so you can reopen them with their transcript.
- **Auto-close keeps your unfinished work.** Tabs with an unsent draft or attachments, a temporary chat, or prompts waiting in their queue now stay open until the draft is sent or the queue is done. This covers Claude Code, Codex, Antigravity and Maritaca.
- **Antigravity sends queued prompts from background tabs.** A queued prompt in an Antigravity tab that was not on screen no longer waits forever: it is sent when the turn ends, as in the other panels.

## ⚙️ Changed

- **The browser extension is downloaded when you connect.** SynaBun Browser Bridge no longer ships inside the app or the npm package. Pressing Connect your browser downloads it from synabun.ai and installs it only after checking that it is the exact expected version. The extension, its setup and its pairing stay the same.

---

# SynaBun v.2.4.2

This release gives you control over your backups, with optional password protection and a choice of what each one contains. It also makes side panels easier to read and fixes problems with restarts, large memory databases and OpenCode.

## ✨ New

- **Password protection for backups.** Turn it on in Settings under Memory & backups. Manual, scheduled and pre-update backups are then encrypted, and scheduled backups keep running without asking for the password. It is off by default, and your existing backups still restore as before.
- **Choose what a backup contains.** Each group of data has its own switch and shows its size, so you can leave out caches and working folders that made backups very large. Logs and browser profiles are no longer included. A running backup can now be cancelled.
- **Save backups to a folder you choose.** Download full backup now writes directly to that folder and shows its progress, so large backups no longer have to fit in the browser tab first.
- **Page scripts in your everyday browser.** Browser Bridge 1.4.0 lets agents run page scripts and wait for a page to finish loading. To use it, reload the extension, turn on Allow User Scripts in its details, and reload it once more.

## 🛠 Fixed

- **Workers survive a restart.** Workers paused for a server restart are no longer recorded as stopped by you, and they resume when the server is back.
- **Safer database upgrades.** Only one process now makes the safety copy before a memory database upgrade. Large databases no longer fill the disk with duplicate copies or block SynaBun from starting.
- **No more false "Server offline" screen.** A server that is only busy, for example during a large backup, no longer shows as offline.
- **OpenCode recovers from a removed folder.** If a session's folder is gone, the panel starts a new session in the right project and puts your prompt back in the box. OpenCode updates now show the update badge too.
- **Side panels stay at the bottom.** Transcripts keep following new output when the composer resizes, content collapses or the browser zoom changes.
- **Planned team tasks start reliably.** A task approved with a long slice title no longer fails when its team starts.

## ⚙️ Changed

- **Side panel output is easier to read.** All six panels now share the same text, table and code styling. Wide tables scroll inside their frame and can be copied or expanded.
- **Studio windows open at a consistent size.** Skills, Agents, Automation and Schedules all open at the same default size and keep their saved position.
- **Model choices wait for you.** A route card now stays open until you answer it, instead of expiring after a set time.
- **Updated model pricing.** Prices were refreshed across all worker providers, so usage costs are more accurate.
- **More of the interface in Portuguese.** Backup messages, route cards and reasoning effort labels now appear in Brazilian Portuguese.

---

# SynaBun v.2.4.1

The Assistant can now use a specialist for each type of task. This release also expands file uploads in the Chrome extension and makes desktop startup failures easier to recover from.

## ✨ New

- **Built-in agents for common tasks.** Agents Studio includes 12 specialists for work such as research, coding and design. You can customize which approved agent handles a task. A worker keeps the revision it started with, even if you edit the agent while it runs.
- **Larger uploads from Chrome.** Browser Bridge can attach up to four files totaling 50 MB from the upload folder shown in Browser Settings. Uploads work in both full-control and shared-tab modes. You can also reload the extension from its popup after an update.

## 🛠 Fixed

- **Desktop startup and recovery.** If the interface fails to load, the desktop app shows a status screen with Retry and Open logs. It can reconnect when the local service recovers.
- **Large backups and migrations.** Backups and moves to a new data folder can now finish when your library contains very many files or deeply nested folders.
- **MoreLogin in OpenCode.** OpenCode now applies the configured MoreLogin browser policy when checking whether a task can start.

---

# SynaBun v.2.4.0

You can now save an agent for recurring work, assign a task to a team, and connect the Assistant to the browser you already use.

## ✨ New

- **Create reusable agents.** Describe the reviewer, researcher, or other worker you need. Review its role, model, and tools in Agents Studio before using it again.
- **Choose a team size.** Agent density lets you assign several workers to one task. Coding workers use separate Git worktrees, and you can follow their progress from one task card.
- **Connect Chrome or Edge.** Choose “Connect your browser” in Browser settings to set up the extension. Agents can work in multiple tabs and use your signed-in sessions. Full control gives them access to existing tabs and local sites.
- **Set tool permissions together.** Use the switch at the top of Tool permissions to turn every permission on or off. The switch also shows when only some tools have access.

## 🛠 Fixed

- **Keep account settings across updates.** Tool permissions persist after updating. Named Claude Code and Codex accounts on Windows now pick up shared settings.
- **Return to the right conversation.** Finished Antigravity tasks show a completion card. Back to Assistant returns to your Assistant conversation, and worker panels show the branch and checkout for the selected session.
- **Use supported thinking settings.** Claude Code hides the Off option for models that always use thinking and handles a previously saved Off preference when you switch models.

## ⚙️ Changed

- **Check browser connection status.** The extension icon shows its status, and the popup and Browser settings provide connection and setup details.
- **Resume team conversations.** Messages between agents are saved so workers can pick them up after a restart.

---

# SynaBun v.2.3.1

SynaBun 2.3.1 is a fix release. Browser automations keep working after OpenCode updates, Sabiá works in protected workers, and floating windows follow your Appearance settings again.

## 🛠 Fixed

- **Browser automations survive OpenCode updates.** After OpenCode updated itself, browser starts for the Assistant, workers, loops and schedules could be refused because the new version was not on a fixed list. SynaBun now checks what each OpenCode server actually does: it must listen only on this computer and refuse requests without its password. Any version that passes can run, and a refusal says which check failed and how to fix it.
- **Safer OpenCode checks with MoreLogin profiles.** A new OpenCode version is checked once in a throwaway server, away from your browser profiles, before it can run alongside an attached MoreLogin browser. A server that was already checked is checked again when its program changes, and a failed check keeps it from running.
- **Clearer handling of removed MoreLogin profiles.** Profiles that no longer exist in MoreLogin are skipped instead of stopping a run, and Settings lets you remove them from the profiles agents may use.
- **Sabiá in protected OpenCode workers.** Workers running Maritaca's Sabiá models with Protect workers turned on could fail with "Transport: ECONNRESET" and produce nothing. They now reach Maritaca and answer normally, using your saved key.
- **Floating window transparency.** Settings, Skills Studio, Automation Studio and the other floating windows use your saved Appearance opacity, blur, saturation, border and shadow again, including with the file explorer open. 100% opacity is fully opaque.

---

# SynaBun v.2.3.0

SynaBun 2.3.0 adds local browser profiles and lets automations use separate profiles in parallel. Browser work stays in the background, with clearer profile choices and tighter control over which accounts agents may use.

## ✨ New

- **Local browser profiles.** Create separate browser profiles alongside MoreLogin profiles, each with its own storage, proxy, language and timezone. Manage them from Settings and choose them for browser automations.
- **A browser profile for each automation.** Choose a profile for a schedule, group, quick timer or launch. Runs using different profiles can work in parallel, and sessions can select an allowed profile without changing the default browser.
- **Animated mascot artwork.** The assistant mascot has new animated artwork for its poses.
- **Owner access for the automation browser.** A Settings switch lets you grant the automation browser owner access for screenshots and visual checks of your workspace.

## 🛠 Fixed

- **MoreLogin profile creation.** Creating a profile works with the operating-system fields required by newer MoreLogin versions, and the profile receives its chosen name after creation.
- **Clearer unsupported-profile messages.** Firefox profiles are marked as unusable for automation in profile pickers. Attempts to run one explain which browser type is needed.
- **Profile permissions.** Agents can choose only the profiles you allow. Default-browser changes and permission changes require owner authority, and approvals remain tied to the choices presented.
- **Sabiá tool calls in OpenCode.** Maritaca responses arrive in the streaming order OpenCode expects, resolving errors on tool calls.
- **Background browser work.** Browser automations avoid bringing windows forward or switching your macOS Space while you work.

## ⚙️ Changed

- **Faster navigation.** Browser navigation returns when loading begins. Page observations can be requested separately when needed.
- **Smaller browser storage.** SynaBun’s Chromium disables downloads of its on-device model.

---

# SynaBun v.2.2.2

2.2.2 makes browser automations hold on to their tabs: a lost tab is announced and replaced instead of failing quietly, and one run can no longer close a browser session other runs are using. It also fixes a slow interface on Windows, tightens SynaBun's security on macOS, and tidies how SynaBun tool calls appear in the side panels.

## 🛠 Fixed

- **A lost browser tab is announced** — When an agent's tab was closed under it, the next browser call quietly ran on a blank page, so agents read empty results or opened extra tabs. Now the answer starts by naming the replacement tab and telling the agent to keep using it. `browser_session` lists your own tabs, says which one you are working in, and has a new `status` action. Settings that only you may change, such as the browser profile, are refused with a clear message instead of being silently ignored.
- **Codex browser calls no longer end with a stray note** — Codex sends a tab id with every browser call, and `browser_session` used to answer with a "has no parameter" note each time. It now accepts the tab id, and the replacement-tab notice no longer runs into the rest of the answer.
- **One slow tab no longer ends every run's tab** — When one tab in a shared browser session got stuck and could not be replaced quickly, SynaBun closed the whole session, and every other run working there lost its tab. Now only the stuck tab is closed while the others still respond. A browser tool whose tab closes midway says so instead of reporting an empty page. An agent can no longer stop a MoreLogin profile that another automation is still using.
- **Closing a shared browser session no longer breaks other runs** — When an automation closed a session other automations were still using, it now releases only its own tab and the session stays open. Bluesky runs whose tab disappears find their way back on their own instead of failing with "Session not found".
- **Scheduled social automations no longer stop at their pacing gap** — Bluesky schedules that wait between posts could end the run during the wait, after the first post. SynaBun now handles the gap itself, waiting 60 to 120 seconds between writes on the same account, and a run waits for its own background work before finishing. Interactive use is never delayed.
- **Safer owner checks on macOS** — When SynaBun could not identify the process behind a connection, it fell back to trusting the caller. On macOS it now refuses owner actions until it can identify the caller, and an open tab recovers on its own once it can. Windows and Linux are unchanged.
- **Slow whiteboard and frozen interface on Windows** — A few style rules made every small change restyle the whole page, so dragging on the whiteboard stuttered and opening a console froze the window for over a second. The interface is now smooth again. The "Agents may use it" label in Settings → Connected tools now sits next to its switch.
- **A page without access says so** — When a page is refused owner access, it now shows a banner with a Reload button and marks the affected sections as "No access" instead of looking empty, and it stops polling the server. Escape closes Notifications and Automation Studio again, and Settings → Memory no longer fails to open.
- **No notification after every step of an OpenCode worker** — A dispatched OpenCode worker with limited permissions sent a system notification for every tool step. You now get one notification when the task completes.
- **SynaBun tool calls look like SynaBun cards in every panel** — Calls to Bluesky, YouTube, Search Console, agents, the Style Guide and other SynaBun tools showed as generic MCP rows with raw tool names. They now get a readable name such as "Bluesky · Post" and a short summary. Consecutive tool calls are grouped, and the ×N badge expands to show the folded calls.
- **No more purple lines splitting long tool calls** — In the Claude Code panel, a SynaBun tool call that ran longer than 30 seconds was split by an empty agent card. Long calls now show their elapsed time on the call's own card.
- **Collapsed Codex cards show their summary** — A collapsed SynaBun card in the Codex panel said "Tool call" while it ran. It now shows the same summary as an expanded one.
- **One broken MCP config no longer breaks the Assistant** — An unreadable or malformed MCP configuration from one provider stopped the Assistant from listing its models and tools. The other providers now keep working, and the Assistant says which provider's servers it could not check.
- **The AI decisions log filter stays current** — The origin filter in Settings → AI decisions no longer keeps offering origins that are gone.

## ⚙️ Changed

- **Agents recover from a lost browser session** — An agent whose browser session is gone now opens a new one and carries on, and stops only if that fails too.

---

# SynaBun v.2.2.1

2.2.1 is a fix release: shared browser runs work again with MoreLogin, screenshots reach OpenAI models in the Assistant, and the Assistant no longer keeps the CPU busy while a worker runs.

## ✨ New

- **Profiling the app with a debug client** — Developers can set `SYNABUN_ALLOW_DEBUG_CLIENT` to a port when starting SynaBun, so a local browser started with remote debugging on that port can load the app and profile it. It is off unless you set it.

## 🛠 Fixed

- **Shared browser runs refused with an unclear error** — With MoreLogin as the browser, tasks that needed the browser could fail with a generic "unverified OpenCode serve" error even when OpenCode had nothing to do with the task. They now run, and a real refusal names its cause.
- **Screenshots ignored by OpenAI models in the Assistant** — Screenshots attached with the paperclip or sent from the whiteboard now reach Codex and OpenAI models as images.
- **High CPU while a worker ran** — The Assistant window used most of a CPU core while a worker was running. It now stays near idle.
- **Settings showed placeholders for ordinary MCP values** — When hiding secrets in MCP server settings, SynaBun also hid ordinary words such as the project name. Now only real credentials are hidden.
- **File Explorer git menu hidden under the toolbar** — The branch and commit menu now opens above the top-right toolbar instead of underneath it.

---

# SynaBun v.2.2.0

2.2.0 is a reliability release: it fixes a slow memory buildup in long-running chat panels, makes closing a minimized OpenCode tab actually stop that conversation, and cleans up terminal processes left behind by a crash.

## Fixed

- **Long sessions no longer grow unbounded in memory** — chat transcripts stayed in memory after being closed or replaced, and streaming replies re-rendered the entire reply on every update instead of just the new part. Both are fixed, so the interface stays fast and light over many hours of use.
- **Closing an OpenCode tab now actually stops the conversation** — clicking the × on a minimized OpenCode session only hid it before; the conversation kept running in the background. It now stops properly when you close it.
- **Crashed terminal sessions no longer leave orphaned processes behind** — if a terminal session crashed or was force-stopped, its underlying shell process could keep running unseen. It is now always cleaned up.

---

# SynaBun v.2.1.7

2.1.7 lets dispatched Assistant task workers ask you a question mid-task instead of guessing, and fixes a browser automation bug where one stuck tab could take down an entire MoreLogin browser session.

## ✨ New

- **Dispatched workers can ask you a question** — When an Assistant task worker hits a decision only you can make, it can now stop and ask right in that task's live sidepanel tab, across every provider (Claude Code, Codex, OpenCode, Antigravity) and every permission level. Answer from the panel, or by replying to the Assistant's message; the worker picks up and continues from there. Supports multiple-choice questions with more than one answer selected at once.

## 🛠 Fixed

- **A stuck browser tab no longer breaks the whole automation session** — On some automated browser sessions, a single tab's background service worker could get stuck, and every subsequent browser action in that session (navigating, taking a snapshot or screenshot, reading the console, running a script, reloading) would fail with a network-protection error until the server was restarted. SynaBun now detects and recovers from this automatically, without needing a restart, and a stuck tab no longer affects the rest of the session.

---

# SynaBun v.2.1.6

A small Windows installer fix: finishing an install no longer looks stuck.

## 🛠 Fixed

- **Installer no longer shows "Not Responding" on finish** — On Windows, clicking Finish with "Run SynaBun" checked used to make the installer wait on its own window while Windows scanned the brand-new SynaBun.exe, so it could sit there looking frozen for 20-30 seconds before the app actually opened. The installer now closes right away and hands off to the desktop, so it never waits and never appears stuck.

---

# SynaBun v.2.1.5

A fix-focused release: git status checks no longer pile up and spike CPU in repos with large ignored trees.

## ✨ New

- **One shared git status check** — Every part of SynaBun that needs a repo's git status (the File Explorer, the project greeting, and others) now shares one careful check per repo instead of each running its own.

## 🛠 Fixed

- **Git status checks piling up and pegging CPU** — In a repo with a huge ignored tree (for example, a large `node_modules`), overlapping git status checks could run several processes at once, each using close to a full CPU core, and some kept running even after SynaBun had stopped. Checks are now capped, deduplicated, given a time limit, and cleaned up reliably, including on Windows. A timed-out or partial check is now shown as incomplete rather than silently reported as "no changes."

---

# SynaBun v.2.1.4

A Windows-focused release: updates now show a visible progress window, Git for Windows ships smaller and installs faster, and signed builds are supported when a certificate is configured.

## Added

- **Visible update progress on Windows** — checking for and installing an update now shows a window with its steps and a climbing percentage, then confirms the restart, instead of leaving you guessing.
- **Optional code signing on Windows** — a release can now be signed with a configured certificate; builds made without one are unaffected and install exactly as before.

## Changed

- **Smaller, faster Windows installer** — Git for Windows (used for Claude Code's Bash tool and its hooks) now ships as a single packed file and is unpacked only on first use, instead of thousands of loose files in every installer and update.

---

# SynaBun v.2.1.3

Windows feels lighter in this release, and OpenCode 2.2.5 is now supported.

## Fixed

- **Smoother on Windows** — the window's title bar and overlay chrome no longer apply a blur effect there, since it cost noticeably more on Windows than elsewhere; browsing menus and dialogs should feel snappier.
- **Conversations open faster** — reopening a past conversation now shows its most recent messages right away instead of waiting for the whole transcript to parse; earlier messages load in as you scroll back, in the order they happened.
- **Fewer stalls right after launch** — a couple of background lookups (the model list, a few one-time checks) now warm up without holding up the window that is waiting on them, so the window and its panels appear sooner, especially on a slower machine.

## Added

- **OpenCode 2.2.5 support** — the side panel now recognizes and connects to OpenCode 2.2.5 the same way it already did for 2.1.4.

---

# SynaBun v.2.1.2

2.1.2 is a routine maintenance build. There is nothing new to try and no behavior changes to expect; it keeps the release packaging current between larger updates.

## Changed

- **Maintenance build** — Internal build and packaging metadata were refreshed. The app itself behaves exactly as it did in the previous release.

---

# SynaBun v.2.1.1

A fix-focused release: Skills Studio gets a one-click fix panel, Antigravity conversations join Resume and memory, and a batch of Windows and panel bugs are cleaned up.

## ✨ New

- **Skills Studio fix panel** — A new "Fix" view from the health pill lists detected problems with one-click fixes, a preview before applying, and the option to dismiss or keep specific issues.
- **Antigravity conversations in Resume and memory** — Antigravity conversations now show up in Resume's search (previously only titles matched) and are captured as memory sessions, the same as the other assistants.

## 🛠 Fixed

- **Assistant route cards always offer both options** — Every route card now shows a "Here" and a "Dispatch" choice, whatever the assistant proposed.
- **MoreLogin detection on Windows** — The profile picker could come up empty when MoreLogin was installed outside its default folder, or silently show nothing on an unexpected response from MoreLogin's local API. Both are fixed.
- **Skills Studio: false "duplicate" warning** — Installing the same skill into more than one folder a tool reads from no longer shows a spurious duplicate warning; a real name clash with a different skill still does.
- **Skills Studio delete confirmation** — The delete dialog was redesigned for clarity.
- **Assistant: duplicate follow-up cards** — A turn that mixed text and tool calls no longer shows a repeated follow-up or question card for each text segment.
- **Renamed Assistant sessions on Windows** — A session renamed in the side panel no longer reverts to "SynaBun" after a file lock, server restart, or reload on Windows.
- **Claude panel: "Think off" on models with effort levels** — Turning thinking off now actually turns it off, instead of falling back to the model's effort setting.
- **Codex: effort level "none"** — Selecting "none" now behaves as its own choice instead of silently mapping to the model's default.
- **Release publication: URL reputation checks** — Retries now read fresh evidence for the exact URL before submitting a new analysis, instead of reusing a stale one.
- **Guarded workers on the newest macOS** — A protected worker's isolated network connection back to SynaBun could fail to come up on the latest macOS release; fixed, with no change in behavior on earlier macOS versions.

## ⚙️ Changed

- **Settings: last native dropdown removed** — The MoreLogin profile picker now uses SynaBun's own styled dropdown.
- **Skills Studio status pills** — The library list and workspace header now share one consistent status pill style.
- **Workspace toolbar layout** — The top-right toolbar no longer crops its buttons when space is tight.

---

# SynaBun v.2.1.0

SynaBun 2.1.0 adds downloadable release verification reports, improves automated package publishing, and changes Windows clipboard images to explicit paste.

## ✨ New

- **Release verification reports** — Desktop downloads and the npm package are checked with VirusTotal before publication. Release notes include analysis dates, engine results, file hashes and links to the reports. These results describe the scans and do not guarantee that a download is safe.

## 🛠 Fixed

- **Automated npm publishing** — The npm package is published from the prepared release and verified against the scanned package before desktop downloads become available. This helps keep package installation and desktop updates on the same release.

## ⚙️ Changed

- **Explicit clipboard image paste on Windows** — Focus the whiteboard and press Ctrl+V to add a clipboard image. Background clipboard monitoring has been removed; screenshot files in the watched folder still appear automatically. This change addresses a suspected source of antivirus alerts, but resolution of the reported Kaspersky detection has not been confirmed.

---

# SynaBun v.2.0.121

2.0.121 fixes repeated Codex MCP tool approval prompts and keeps automatic approvals aligned with the current session policy.

## 🛠 Fixed

- **Codex MCP approvals** — Auto-accept handles tool approvals even when Codex omits the tool name, avoiding repeated permission cards. Plan mode and remote read-only sessions continue to apply their restrictions, while questions and authorization prompts still wait for your response.
- **Assistant routing** — Routing requests no longer need an extra tool permission card when approvals are set to Ask.

---

# SynaBun v.2.0.12

2.0.12 makes Skills Studio easier to install from, test and maintain, keeps dispatched workers running through a server restart, and adds a guided tour of the workspace. It also moves OpenCode support to OpenCode 2 and makes the 3D memory map the default for everyone.

## ✨ New

- **Skill health and local usage** — Skills Studio shows local evidence of skill use in Claude Code, Codex and OpenCode runs, with native invocations distinguished from inferred reads. Optional periodic checks report integrity and eligibility changes to the Assistant.
- **A guided workspace tour** — The help button opens a tour on SynaBun's own whiteboard, with pointing arms, handwritten labels and steps that follow the workspace. It supports narrow windows, English and Portuguese, and reduced motion. The handwriting font ships with the app.
- **Tool lists** — Choose the SynaBun tools and external MCP servers available to a session, worker or automation from reusable tool lists. External server choices report why a requested server cannot be used, with provider context to help recover.

## 🛠 Fixed

- **Workers resume after a restart** — Dispatched Claude Code, Codex and OpenCode workers can pause during a SynaBun server restart and resume the same run and provider conversation in the same sidepanel tab.
- **Server crash recovery** — SynaBun restarts a server that crashes and reports the reason. Desktop recovery shows the failure and recovery state, and a stalled Codex title request no longer holds the server open indefinitely.
- **MoreLogin attachment and cleanup** — Connecting to a MoreLogin profile preserves its native HTTP cache and WebSocket APIs while keeping SynaBun's network guards. Closing a connected browser session also closes the automation tabs SynaBun opened for it, so they do not return on the profile's next start.
- **Worker startup and permissions** — Codex workers start correctly when external MCP servers are disabled. Protected OpenCode workers receive MCP tools directly with Code Mode disabled, and Codex Plan mode with automatic approvals no longer repeats permission requests in the Assistant.
- **Claude Code hooks from the desktop** — Hooks work when SynaBun starts from the macOS Dock. Settings shows their actual state and lets you switch them on or off.
- **Stopping the intended worker** — A request naming one run stops that run. The Assistant's Stop all control requires a second press before it stops every running worker.
- **Compact activity and app layout** — Activity bubbles use one busy indicator and at most one ellipsis, with long paths and URLs wrapping at separators. Browser tabs and Safari web apps have consistent spacing between the navigation bar and the app frame, and Codex output and tab layout handle narrow panels more reliably.

## ⚙️ Changed

- **Installing approved skills** — Review approval and installation have clearer, separate states. Publishing an approved skill presents one install decision with readable runtime targets, and Claude Code, Codex and OpenCode share the drafting, evaluation and installation workflow. Skill checks cover more shell wrappers, asset references and command forms while keeping passive references distinct from executable instructions.
- **OpenCode 2 required** — OpenCode 1 support is removed. Every launch path checks the installed version before starting and explains how to install OpenCode 2 when needed.
- **One memory map** — The memory map uses 3D. Saved 2D preferences and old links open in 3D, and the 2D switch and shortcut have been removed from the interface.
- **Project test commands** — Browser policy permits test runners inside registered code projects and accepts syntax-only Node checks. Commands that execute preloaded code still receive the normal policy checks.

---

# SynaBun v.2.0.11

2.0.11 rebuilds Skills Studio around a skill library: every skill in one list, a workspace to edit, test, version and publish it, native skill folders for Claude Code, Codex and OpenCode, a Review queue, and skills drafted by AI from your own sources. SynaBun's memory is also one command away for any MCP client (`npx -y synabun mcp`), the whole app has a right-click menu, desktop updates show a splash and restart in seconds, and the Schedules window speaks your language.

## ✨ New

- **Skills Studio 2.0** — Skills Studio is now a window with three places: Library, Review and Create. The Library lists every skill once, whichever tool or account reads it, with where it comes from, what Claude Code, Codex and OpenCode each have of it, and a health badge for what needs a look (problems, an update available, a skill defined twice, an old-style install); filters, saved views, search and bulk actions keep it in order. A skill opens in a workspace with Edit, Test, Versions and Publish: the app's code editor, a form and the YAML kept as one document, the problems each runtime would report, a description helper, the skill's files, a Markdown preview with diagrams, versions with diffs and restore, and an install of exactly the plan you see. The window is not modal, docks beside the side panels, fits narrow widths and works fully from the keyboard, in English and Portuguese.
- **Native skill folders for Claude Code, Codex and OpenCode** — Installing a skill now puts it in each runtime's own skill folder, with a backup, a check after the install and a way back. Skills installed the old way, as Codex prompts or OpenCode commands, can be moved to the native folders from Settings › Skills › Skill folders: you see the plan first, nothing moves until you press Move, and Undo puts every one back. Nothing is moved at start, during an update or by an agent. The Codex panel runs a skill you pick as a Codex skill, and a skill's arguments are filled in the way Claude Code fills them.
- **Skills drafted by AI, and a Review queue** — Create's AI box drafts a whole skill from your description and up to five sources: a Claude Code, Codex or OpenCode session, a web page, a registered project, memories, a library skill or an imported bundle. One worker writes it in a folder of its own and can only read and write there; the result is checked, comes with test prompts and lands in Review. While it runs you see its steps, the files written so far, the time and the cost, and you can cancel. The SynaBun Assistant creates and improves skills the same way, with its bundled skill-forge workflow. Whatever an AI makes waits in Review and is installed only after you approve it.
- **`synabun mcp`** — The npm command now starts SynaBun's MCP server on stdio, for Cursor, Windsurf, Claude Code, Codex or any other MCP client: `"command": "npx", "args": ["-y", "synabun", "mcp"]`, or `"command": "synabun", "args": ["mcp"]` after `npm install -g synabun`. It is the same server, with the same memories and data folder, as the one SynaBun registers for your tools. Only the protocol goes to its output, and it stops when the client that started it stops it.
- **The official MCP Registry** — The npm package now names SynaBun's entry in the official MCP Registry, `io.github.danilokhury/synabun`, which MCP clients and directories read to find a server and how to start it.
- **Clickable follow-ups in the Assistant** — When the Assistant ends a turn with options or a question for you, they appear as buttons under its message: one click sends the answer, a set of choices becomes checkboxes with one Send, and Something else… takes you to the composer.
- **A countdown to a usage-limit reset** — When a provider's usage limit stops the Assistant or one of its workers, a card shows a live countdown to the reset and the local reset time, then Retry now. A worker is retried on the same model.
- **A right-click menu for the whole app** — A right-click anywhere that has no menu of its own now opens SynaBun's: page actions (Back, Forward, Reload, Copy, Full screen), then what fits what you clicked (selected text, a link, an image, a memory on the map, in the Memory Explorer or on a card, the empty space of the 3D or 2D map, the Focus mode board and its tools), then every panel and tool with its keyboard shortcut. Fields and Shift + right-click keep the browser's menu, and the terminal, the File Explorer's tree, editor tabs and graph cards keep their own. The Menu key and Shift + F10 open it from the keyboard.

## 🛠 Fixed

- **Skills Studio keeps your work** — The Studio could erase frontmatter it did not show, mark text typed during a save as saved, save one skill's file under another's name, lose unsaved work on Escape or close, rewrite every line ending of a Windows-style file, write into SynaBun's bundled skill, replace or delete a same-named skill SynaBun never installed, and install an imported bundle unseen. Now an edit changes only the field you touched, a save that would overwrite a change made elsewhere asks first, bundled skills are read-only with Customize a copy, a skill SynaBun did not install is backed up and changed only after you confirm, and an import is checked, scanned and shown to you before anything is written.
- **A complete MCP server build** — SynaBun now checks that its MCP server is built completely, every module it loads and not only its entry file, and builds it again at install or start when something is missing.

## ⚙️ Changed

- **Desktop updates** — Updating the desktop app no longer leaves you without a window: a small splash with the mascot shows at every start and through every step of an update, with a progress bar and Details. Once an update is downloaded, the update button becomes Restart to update (also in the app menu, the File menu and the tray), which installs at once when SynaBun is idle, or when the running work ends. The safety snapshot of your data is prepared ahead in the background and compared with your data at the restart, so the new version opens in seconds instead of minutes on a large memory store, and every database copy in it passes an integrity check. On a Mac the app is without a window for about a second, and dark pages on some Macs no longer show a lighter band across the middle.
- **`synabun help`** — `synabun help`, `synabun --help` and `synabun -h` list every command and the data folder in use. Before, they started SynaBun.
- **Schedules in your language** — The whole Schedules window now follows the app's language: every view, row, editor, dialog and message, schedules described in plain words, and dates and times in your locale. Changing the language with the window open brings you back to the same view.

---

# SynaBun v.2.0.10

2.0.10 works with OpenCode 2, adds a Settings › App page for updates and start at login, and opens menus, model lists and Settings at once instead of waiting on the network, most noticeably in the Windows desktop app. It also redesigns the Schedules window, shows every worker the Assistant dispatches at work, and closes a security hole in the Codex panel.

## ✨ New

- **OpenCode 2** — With OpenCode 2 installed, every OpenCode feature in SynaBun failed. SynaBun now works with OpenCode 1 and OpenCode 2 alike: the OpenCode panel, the Assistant's OpenCode brain and workers, schedules, loops and Automation Studio, the code editor's AI autocomplete and session titles. It finds out which one you have and speaks to it accordingly.
- **Settings › App** — A new page in the SynaBun group of Settings, above About. **Updates** shows your version and the last check, with Check for updates, Install update and an **Automatic updates** switch (on by default). With it off, the desktop app still tells you about an update but downloads and installs nothing until you choose Install now, and an npm or Git install no longer checks on its own. **Start at login** (off by default) works on macOS, Windows and Linux, for the desktop app and for an npm or Git install, and can start SynaBun in the background. The desktop app adds **Keep running when the window closes** (Windows and Linux) and **Hardware acceleration**, and **Maintenance** opens the data or logs folder and restarts SynaBun.
- **Workers at work in the Assistant panel** — While a worker the Assistant dispatched is queued or running, its card shows a small live scene for the kind of task, its current step and a clock, also after the Assistant's own reply has ended and after a page reload. When the worker finishes, the card says Done, Failed or Stopped.
- **Remove a session** — Each row of the Assistant's Sessions menu has a remove button. It asks in the row, stops the session's running work and deletes the session; memories made from it are kept.

## 🛠 Fixed

- **Codex panel security** — The Codex panel put a model's formatted reply into the page as it was, so HTML in a reply, in a quoted web page or in a file the model read could run inside SynaBun. Every Codex message, and every saved Codex and Claude Code transcript, now goes through the same strict filter as the other panels, and text agents write is escaped in the memory, terminal, whiteboard, Skills and Settings views. The Markdown, diagram, code-highlighting and screenshot libraries now ship with SynaBun instead of loading from a CDN, an SVG opened from the image gallery can no longer run anything, and a link whose scheme is hidden behind a tab, a line break or a character entity is no longer treated as a link to a file.
- **OpenCode only stops its own servers** — SynaBun now stops an OpenCode server only when it can prove that it started that server itself and that the SynaBun which started it has ended. A server left running by a SynaBun that crashed is cleaned up at the next start, your own OpenCode servers are left alone, and starts that happen at once no longer collide. On Windows, servers started through an npm-installed OpenCode are now tracked too.
- **Questions and approvals that wait on you** — Open OpenCode questions and permissions are read again after a reconnect or a page reload, so a turn's clock no longer runs while it waits on you, and a sub-agent's question keeps its parent waiting. A Codex approval no longer goes missing after a reload. Claude Code and Codex tabs and worker pills show "needs you" while they wait on a permission, a plan approval or a question, and a worker's card says "waiting for your answer".
- **Minimized session pills** — A minimized session's pill keeps its running animation for as long as the session works, in every provider: while the Assistant's workers run, while a Claude Code tab's background agents or shells run, after a Codex tab reconnects, and for the Assistant in a terminal tab. The way back from an OpenCode sub-agent now stays visible at every panel width, the Codex queue hint follows the tab on screen, and the Assistant's rack redraws right after a resize.
- **Schedules keep what you did not change** — Saving a schedule or a group could clear settings you never touched, such as a Codex account or a thinking level set to off, and changing a group's CLI could reset schedules that had changed meanwhile. The editors now save only what you changed, a list that fails to load says so instead of showing up empty, a group's new CLI reaches its schedules, and a day theme can be removed.
- **One update dialog at a time** — Opening the update dialog again from the badge, a notification or Settings no longer draws a second one over the first.
- **A lighter desktop title bar** — The desktop app no longer measures its title bar after every change on the page, which cost time on every chunk of streamed text and terminal output.

## ⚙️ Changed

- **Menus, model lists and Settings open at once** — Model lists, provider lists, the Assistant's menus and Settings now open from what SynaBun read last and refresh in the background. In the Windows desktop app the Codex model list could take ten seconds, OpenCode's provider list over a second every time, and the whole server could stall for a few seconds; these lists are now read once at launch and kept between starts.
- **Assistant sessions are saved with your first message** — Opening the Assistant or a new session no longer stores an empty session, so the Sessions menu no longer fills with empty rows, and a session you close without chatting is not kept.
- **Schedules** — Schedules has its own button in the menubar, and its window is redesigned: views for Up next, All schedules, Needs attention, Paused, Timers and Activity, your groups beside them, search, rows with an on/off switch, the next and last run side by side, and details when you ask for them. Every dropdown in it is the app's own, with full keyboard support. Games and the 3D map's commands moved into the Apps menu.

---

# SynaBun v.2.0.9

2.0.9 makes npm installs and updates more reliable, especially on Windows: SynaBun's dependencies are installed in one place at pinned versions, none of them runs its own install script, and the Windows updater closes the SynaBun processes your AI clients started before it replaces the package. A fresh install now starts with no memory categories, Codex on Windows no longer asks for administrator approval when SynaBun starts it, and the Assistant's account menu is easier to read.

## ✨ New

- **Admin sandbox** — When SynaBun started Codex on Windows, Codex could ask Windows for administrator approval (a UAC prompt) to set up its elevated sandbox, once for every Codex account, and a scheduled or background run waited on a prompt nobody saw. Codex started by SynaBun now uses the Windows sandbox that needs no administrator approval, which isolates commands less strictly. To use the elevated one, turn on **Admin sandbox** at the end of the Assistant's permission menu, under **Every agent**. It is off by default, applies to every agent SynaBun starts and never changes your own Codex settings; Claude Code and OpenCode are not affected.

## 🛠 Fixed

- **npm installs and updates that failed on Windows** — An install or update could stop with "Failed to install MCP Server dependencies", or fail because a SynaBun MCP server that an AI client had started still held files of the package open. All of SynaBun's dependencies are now installed together with the package, at the versions the release pins, and SynaBun no longer runs npm when it starts. On Windows the updater first closes the SynaBun processes that AI clients started from the install folder, and tries again when Windows still holds a file.
- **Installs that downloaded or compiled extra parts** — No dependency runs its own install script during an install or update any more. On Linux x64 an install could download CUDA libraries SynaBun never uses, and on a computer with its own libvips the image library tried to compile itself and failed.

## ⚙️ Changed

- **No memory categories until you need them** — A fresh install starts with no categories, so categories you never used, such as the YouTube one, no longer appear. Adding a project creates its five default categories once: a default you delete stays deleted, and starting a session no longer brings it back. A feature such as conversations, plans or ideas creates its own category the first time it saves something. Categories you already have are not changed.
- **The Assistant's account menu** — ⚙ → **Account** shows each account on one row with its plan or API key, who is signed in and how much usage is left, with the reset time in words. A signed-out account opens its sign-in, and the account your workers use is in the same menu. The composer's **Model** menu shows the same rows, and the model chip shows the model with the account's initial, with the account's name in its tooltip.
- **Side panel headers stay on one row** — In a narrow Claude Code, Codex or OpenCode panel, the session name gets shorter instead of the header wrapping onto a second row, and the whole name shows when you point at it.
- **Repairing an npm install** — When an npm install needs repairing, the launcher names the command: close SynaBun and every AI client that uses it, then run `npm i -g synabun@<version>` with your version. A plain `npm rebuild -g` runs the dependencies' install scripts again, so do not use it.

---

# SynaBun v.2.0.8

2.0.8 fixes the Windows installer of 2.0.7, which could not finish on any Windows PC. It now installs in a few minutes, and when something does go wrong it says what and where to look. macOS, Linux and npm installs were not affected.

## 🛠 Fixed

- **The Windows installer of 2.0.7 never finished** — On every Windows PC, the 2.0.7 installer unpacked SynaBun, could not check the files it had unpacked, unpacked everything again several times over more than ten minutes and then showed a box that blamed the disk space. One of its scripts could not be read by the PowerShell that comes with Windows, so the check never ran. The 2.0.8 installer finishes. If the 2.0.7 installer is still open on your PC, click **Cancel** in its box before you start the new one.
- **Clear errors when an install cannot finish** — The installer never unpacks again by itself. If files are missing or incomplete, it names them and shows how much space the disk has left and where the installation log is: **Retry** unpacks once more, and **Cancel** stops and puts back the SynaBun you had. The installation log now also shows what the installer did to close SynaBun and to check the files.
- **Leftovers of a failed install** — A copy that a failed 2.0.7 install left on your PC is replaced cleanly by the new version.

## ⚙️ Changed

- **Faster Windows installs** — Installing over an earlier version moves the old copy aside in one step instead of uninstalling it file by file, the check of the unpacked files takes about a second, and the app carries about 2,300 fewer files for Windows to write and scan.

---

# SynaBun v.2.0.7

2.0.7 brings the SynaBun desktop app for macOS, Windows and Linux, with updates that install themselves and a Windows installer that shows every step. SynaBun now finds every installed Claude Code, Codex and OpenCode the same way and installs a missing one with one click, you can sign in from the Claude and Codex panels, and the WhatsApp Assistant can send you files and understand voice notes.

## ✨ New

- **SynaBun desktop app** — The installers are now a real desktop app: SynaBun opens in its own window on macOS (Apple Silicon and Intel), Windows x64 and Linux x64, around the same server, runtime and interface as before. The window has SynaBun's own title bar instead of the system's: the window buttons sit at its right end on Windows and Linux, where a button at the left opens the menu, and the traffic lights sit inside it on macOS. Closing the window keeps SynaBun running; the app menu, the Dock or the tray bring it back. npm and Git installs are unchanged.
- **Updates that install themselves** — The desktop app checks the public releases shortly after it starts and every few hours. A newer version downloads at once. When SynaBun is idle, a one-minute notice with **Later** counts down, then the update installs, the window reopens as it was and a notice says what it updated to. While work is running it waits, and it also installs when you quit or at the next start. **Install now** is in the update dialog and the menus. If an update fails, the version you have keeps running, you get a link to download the new one yourself, and it tries again later.
- **A Windows installer that shows every step** — The installer lists each step as it goes, with the seconds since it started: the check for a running SynaBun, the unpacking with its progress, each part as it is put in place, the shortcuts and the **Settings → Apps** entry. The uninstaller lists its steps too, and the whole list is saved to a log you can open from the last page. If SynaBun is running, the installer asks once and closes it for you, letting the server shut down cleanly first; it never touches a SynaBun installed with npm or Git. Installing is faster: the files are unpacked straight into place, and the app carries about 6,600 fewer files. An install counts as finished only when every file is in place, and an update that cannot finish leaves the version you have running. Updates from the app stay silent.
- **See what the desktop app is doing while it starts** — **Details** on the start screen shows a live log of the start: the checks, the browser download with its progress, the build and the server's first lines. It opens by itself on the first start and when something fails, and keeps the real error. In the setup wizard, **Details** under Environment Check and Install & Build show the commands that ran with their answers, and what the app came with.
- **npm and npx come with the desktop app** — They work even when your computer has no Node.js. Your own npm and tools always come first; the bundled ones are only a fallback, and their global installs go to a folder in SynaBun's data folder instead of into the app, unless you set an npm prefix of your own.
- **Git Bash for Claude Code on Windows** — On a Windows PC without Git for Windows, Claude Code ran its hooks in PowerShell, where SynaBun's hooks do not work. SynaBun now brings its own unchanged copy of Git for Windows and uses it only when your PC has none: the Windows installer carries it, and an npm install on Windows downloads it once and checks it against a pinned checksum before unpacking it. A Git you installed yourself always wins, and **Settings → AI connections → Executable paths** shows which one Claude Code gets.
- **Settings → About** — A new last page in Settings shows your version and how SynaBun is installed, with **Check for updates** and **Copy info** (version, install type, Node.js, SQLite, the desktop app's Electron and Chromium, your system and the dependency versions; no paths, ports, keys or settings). It also has the project's links, system details and every dependency with its version and license.
- **SynaBun finds your Claude Code, Codex and OpenCode** — The side panels, Settings and every launcher find each CLI the same way: the path you set in Settings first, then your PATH as a new terminal sees it, then the folders the official installers use. A CLI that is found but does not start shows its real error instead of "not installed".
- **One-click install of a missing CLI** — When Claude Code, Codex or OpenCode is not installed, its panel shows a banner with **Install**, which runs the vendor's official installer for your system and shows its progress, next to the manual command and the install guide. The OpenCode panel gets this banner too. **Add to PATH** makes an installed CLI available to new terminals.
- **Sign in from the Claude and Codex panels** — `/login` and the new account button open a sign-in card that drives each CLI's own sign-in: open the sign-in page, finish in your browser, and the panel shows who is signed in. Codex also offers a device code. Tokens stay with Claude Code and Codex, SynaBun stores none, and sign-in cards are never saved into stored chats.
- **Auto · most usage left** — Claude Code and Codex routes and the composer's model menu can pick the subscription account with the most usage left. Usage windows show beside each account, and an exhausted account falls back to another one of the same provider.
- **The WhatsApp Assistant can send you files** — Ask for a file on your computer and the Assistant sends it to your WhatsApp chat as a real attachment, with an optional caption: pictures, videos and audio as such, anything else as a document with its name. Files go only to your own chat, files over 100 MB are refused, and SynaBun's own data, your WhatsApp session, your AI tools' settings and keys, and system folders are never sent, whatever path leads to them.
- **WhatsApp voice notes** — Voice notes and audio messages can now be transcribed on your computer and reach the Assistant as text. Turn on **Transcribe voice notes** in **Settings → Messages → WhatsApp**; it uses your own FFmpeg and whisper.cpp with a model you provide, and no audio leaves your computer. The status line says what is missing. A transcribed note is never taken as a command or an approval, and typed commands such as `/stop` never wait behind one.
- **Language and showcase addresses** — Adding `?lang=pt-BR` to the interface's address opens it in that language for that page only. `?showcase` opens it without saving any change to your layout and blurs your memories, sessions, transcripts, terminal output and other personal content, for screenshots and recordings.

## 🛠 Fixed

- **A named Claude profile could run as another account** — A side-panel tab on a named Claude profile could run with the credentials SynaBun itself was started with. It now runs only under its own profile.
- **Codex could start without SynaBun's tools** — The panels, the Assistant, workers, schedules and loops now register SynaBun's MCP connection with Codex when it is missing, without replacing one you connected yourself.
- **Terminals did not see newly installed tools** — Every new terminal reads the current system PATH, so a CLI installed after SynaBun started is found.
- **The MCP server reported version 2.0.0** — It now reports SynaBun's real version.
- **The WhatsApp link stopped after a connection error** — The link no longer gives up on its own after a stream or connection error from WhatsApp, a burst of reconnects or repeated restarts of the connector. It keeps retrying with your saved session and recovers without **Reconnect**, and stops only when WhatsApp says the session is no longer valid.
- **Answers to WhatsApp got lost when a task moved to another model** — When the Assistant continued a task you sent from WhatsApp on another model, its answer did not reach your phone. It now comes back once to the chat that started it.
- **The memory search sat under the menu** — In the Map view, above all in Portuguese, the search field was drawn under the menu labels and could not be used. It now has its own place in the bar at every width and in every language, and turns into a search icon when there is little room.

## ⚙️ Changed

- **One Assistant budget per session** — Five separate caps are replaced by one budget per session, or **No limit**. The Budget chip next to Project sets it for a new session, and the spend chip, the Budget menu and `/budget` show how it is shared between Claude Code, Codex and OpenCode and what is left. When one provider's share runs out, the rest is rebalanced.
- **The Assistant mascot follows Project and Budget** — It looks at the Project and Budget chips you point at, and reacts once when a budget is saved.
- **A dispatched run's time limit counts work time only** — The limit of a run the Assistant dispatches now runs only while the worker is working. Time in the queue, idle time between follow-ups and time waiting for your answer to a permission or a question no longer use it up, so a late follow-up is not cut off midway. The limit is never below 20 minutes.
- **WhatsApp Autonomous stays on until you turn it off** — Autonomous no longer ends after 8 hours: it stays on until you lower it in Settings. `/pause` pauses messages and `/stop` stops the current task, and neither changes the level. A level that was turned on under the old 8-hour rule comes back as Ask after the update.

---

# SynaBun v.2.0.5

2.0.5 replaces the File Explorer's editor with a full code editor built on CodeMirror 6 and rebuilds the File Explorer around it. It also adds a greeting SynaBun writes for every agent and an Assistant that learns how you work. The public address now works without installing cloudflared, and the server checks who is calling on every route and every live connection.

## ✨ New

- **Code editor on CodeMirror 6** — The editor that opens from the File Explorer is rebuilt and ships with SynaBun. Typing keeps up in a 1 MB file, and line numbers stay on their row with word wrap on. It adds several cursors, select next occurrence, folding, find with regular expressions and highlighting for every language CodeMirror knows. Files open in tabs that keep their own undo history and come back per project. Unsaved text is copied a second after the last change and offered back after a reload or a crash. When a file changes on disk under unsaved text, you get **Compare / Reload / Keep mine**, and a save over newer text is refused. Lines changed since the last commit are marked, and **Diff** shows the file against that commit with **Revert change** on each difference. The editor also has a minimap, JSON problem marks, a **View** menu, a command palette (`F1`) and go to file (`Cmd/Ctrl+P`). CRLF line endings and byte-order marks are kept, files that are not UTF-8 text are refused, and files up to 8 MB open. Preferences are in **Settings → Code editor → Editing**. `Cmd/Ctrl+D` now selects the next occurrence; duplicating a line is `Shift+Alt+Down`.
- **AI autocomplete in the code editor** — Grey text appears after the caret when you pause; `Tab` accepts it and `Esc` dismisses it. It ships off: switching it on in **Settings → Code editor → AI autocomplete** is your consent to send the code around the caret to the model you choose. Files on the editable **Never sent** list (`.env`, keys, certificates) and text that holds a private key are never sent. Suggestions come from an OpenCode model, through a separate serve that has no tools, or from your own Ollama or OpenAI-compatible endpoint.
- **File Explorer rebuilt** — The tree follows the disk: what an agent creates, changes or deletes shows within a second or two. It works fully from the keyboard, remembers each project's tree, and shows git marks at every level, with a **Changed files only** filter. You can create, rename, duplicate, move and copy files, and drop them in from your computer; a name that is taken is asked about. **Delete**, and anything a replace removes, go to the system Trash; where the Trash cannot take something, you are asked before it is removed for good. A move to another disk is refused, registered project folders are never renamed, moved or deleted, and a renamed file keeps its open tab and unsaved text. **Send to…** hands files to Claude Code, Codex, OpenCode or the Assistant. A click on a file opens its menu, as before; a double-click opens the file.
- **File links open in the code editor** — In the Assistant, Claude Code, Codex and OpenCode panels, a link to a text file opens it in the code editor at its line and column (`:12:3`, `#L12`). If the editor cannot open a path, a toast says why.
- **A greeting written by SynaBun, for every agent** — When you come back to a project after an hour away, a fresh session opens with a sentence or two: what you were doing, what was left open, and what finished or failed meanwhile. It shows in the Assistant, the three CLI panels and terminal Claude Code sessions. SynaBun writes it in the background on the cheapest Claude model, so opening a session waits for nothing. **Settings → Automations → Greeting** is one switch, and it shows what a new session would open with. It replaces the three template greetings, and their templates are not carried over.
- **The Assistant gets to know you** — **Settings → Automations → Automation behavior** has three switches. **Knowledge of you** gives every brain (Claude Code, Codex or OpenCode) a short digest of what SynaBun has learned about you. **Recent-interaction nudges** adds a line when there is something to say, such as where the last conversation stopped. **Show the trace** shows what each turn added, what it cost in tokens and what was learned. Learning reads only what you typed, never what you pasted, and stores one fact per memory in a new `user-knowledge` category. Learning needs AI decisions (a TypeSafe key).
- **cloudflared comes with SynaBun** — **Start tunnel** now works without installing anything. The installers carry cloudflared. An npm install downloads Cloudflare's release on first use and checks it against pinned checksums, and a file that fails the check is never run. The Share menu and **Settings → Automations → Online access** show the progress, the address and which cloudflared runs. A failure comes with **Try again**. A cloudflared on your PATH is used only when a download is not possible.

## 🛠 Fixed

- **A dispatched worker's tab ended on an error line, or on nothing** — Each worker tab now ends with one card: **Task complete** with the result, time and cost, or **Blocked**, **Needs input**, **Task failed** or **Stopped** with the reason. **Back to Assistant** returns you to the session that dispatched the worker. Closing a finished worker's tab now completes its run instead of stopping it.
- **Restart Server looked like a hang** — **Apps → Restart Server** now shows the restart screen at once and lists each step until the app reloads; other open windows follow. The step-by-step report appears once SynaBun has been stopped and started after this update.
- **Renamed Assistant sessions were listed under their first prompt** — They are now listed and reopened under their new name, also by `/resume`.
- **Only one open Assistant session animated** — Every session's mascot now moves at the same time.
- **Model lists missed models the panels offered** — Model routes and the Assistant's model menu now follow each provider's own list, minus the models you hid, and update without a reload.
- **A hidden alias hid whatever model it later named** — Hiding `haiku` also hid the newer model once Claude Code moved the alias to it. A hidden alias now hides the model it named when you hid it.
- **Invite guests could reach some routes meant only for you** — Admin-only areas, MCP server credentials, skill installs and the git routes are now closed to guests, however the address is written. A visitor through a custom invite address needs an invite session. To use that address yourself, sign in with the invite key or use `localhost`.
- **Reading a repository could start its programs** — Git reads no longer start programs named in a repository's own configuration, such as a file-system monitor, hooks or an external diff tool. A commit still runs its hooks.
- **Smaller fixes** — A cookie with a stray `%` from another app on `localhost` no longer breaks every request. Memory chips in the Assistant panel open their memory. Deleting an empty folder in the File Explorer works.

## ⚙️ Changed

- **The server checks who is calling** — Everything under `/api`, the MCP endpoint and every live connection now answer only requests addressed to this server. That means `localhost`, an IP address, this computer's own names (its `.local` name included), or the tunnel or invite address in use; anything else gets `403 BAD_HOST`. If you reach SynaBun under another name (a `.lan` or Tailscale name, or through a reverse proxy), add `SYNABUN_ALLOWED_HOSTS=<name>` to `~/.synabun/.env`. It takes effect without a restart, and the server's log names a refused name once.
- **Remote MCP needs its access key** — From the tunnel, a custom invite address or another machine on your network, the MCP endpoint answers only at `/mcp/<access key>`. While no key is set, it does not answer them at all. On this computer `/mcp` works as before. Only SynaBun's own pages on this computer can start or stop the tunnel.
- **Workspace toolbar** — The top-right toolbar is one compact row: the workspace switcher first, then the tools, a **»** toggle that shows or hides them, and the side-panel buttons. **Hide all toolbars** is gone. Session pills sit in a column under the bar, and nothing in the row hides them. **Snap to grid** and **Tile terminals** moved to the whiteboard rail and the **View** menu.
- **Model routes explains each mode** — **When to ask** is a radio group. A box above the rows says what the selected mode does with a task that has your choice and with one that does not. Routing itself is unchanged.

---

# SynaBun v.2.0.4

2.0.4 lets you set how much testing the Assistant asks of the workers it dispatches, makes `browser_screenshot` answer instead of hanging when the browser cannot produce an image, and stops asking whether to install SynaBun as an app: in Chrome and Edge the browser's own install dialog opens once, from a click you make anyway. It is the first release since 2.0.0.

## ✨ New

- **Test density for the Assistant** — A three-bar gauge next to the permission mode in the Assistant's composer sets how much testing dispatched workers are asked to do. **None**: no tests written or run, only a check that the change loads, and the result lists what a person should check. **Light** (the default): only the existing tests that cover the change, and a new test only for a bug fix or for logic that is easy to get wrong. **Standard**: focused tests for the changed behaviour, then the package's regular suite once. **Thorough**: edge cases and failure paths, browser tests for user-facing changes, the whole suite and a live check where possible. The level is kept per session and overrides heavier test instructions in a task, unless testing is what the task delivers. It applies to Quick task, Coding and Complex engineering runs, and the Assistant follows it too: at None or Light it adds no test requirements of its own and reports what was not tested instead of starting a run to verify it. Conversations from WhatsApp run at Light.
- **Automation tabs can open behind your work** — With `"openTabsInBackground": true` in `browser-config.json`, every tab SynaBun opens in a MoreLogin profile or an attached Chrome opens behind the selected tab, and the window is neither restored nor brought to the front when a run starts. Off by default and not in the Settings form (saving the form keeps it); SynaBun's own browser windows are not affected, and a browser that cannot open a tab this way gets a normal one.

## 🛠 Fixed

- **`browser_screenshot` could hang until the caller timed out** — The selected tab of a minimized window, or of a hidden application, does not answer a screenshot command; the tool waited out the whole request and returned a bare timeout, and a capture with a custom size could leave the tab at the capture's size. A capture with no answer in 8 seconds (1.5 when the window is reported minimized) now fails with `SCREENSHOT_NOT_PRESENTING` and names the phase it stopped in and the window state the browser reported. The tab is then put back at its own size; one that cannot be confirmed is closed, and the next browser call opens a fresh one.
- **Closing tabs could leave a browser session pointing at a closed page** — When the tab chosen to take over was itself closed while the switch was under way, the session kept a page that no longer existed. The switch now picks a tab that is still open, and a session whose last tab closed routes nowhere instead of to a dead page.

## ⚙️ Changed

- **SynaBun no longer asks about installing as an app** — In Chrome and Edge, the page the desktop launcher opened, with its **Install as App** button and **Continue to SynaBun** link, no longer stops you: the browser's own install dialog opens once instead, from a press you make anyway. On a first run the launcher hands straight over to the setup wizard, and the dialog opens on the first click that moves the wizard on (**Fresh Install**, **Restore Backup** or **Next**). Once setup is complete it hands over to SynaBun, and the dialog opens on the first click or key press there. Accepted, dismissed or never offered, SynaBun goes on the same way.
- **The dialog opens once** — The wizard never opens it a second time, and after setup only the page load the launcher handed over opens it: a reload does not, and SynaBun in a normal browser tab never does. A click on a link, a key pressed with Ctrl, Alt or Cmd held, and a function key are left alone there; the next press is used instead. The dialog uses the press it opens from, so when that press was meant to open a popup, the clipboard or a file picker, that action may need a second press.
- **Apps → Install as App, Safari and other browsers** — The menu item is unchanged while the browser has a dialog ready. Without one, or after the automatic dialog has opened, it leads to a page with a single **Install as App** button, and it still disappears once the app is installed. The browser decides when an install can be offered; when it offers none, nothing opens by itself and the menu item is the way in. Safari shows the instruction (**File → Add to Dock**) and a link to continue, and any other browser one line naming the browsers that can install the app.

---

# SynaBun v.2.0.0

SynaBun 2.0 adds a central Assistant that plans work and hands it to Claude Code, Codex and OpenCode, a WhatsApp link to reach it from your phone, a rebuilt memory engine and memory map, optional AI judgments where regexes used to guess, and rebuilt side panels for all three CLIs. It is also the first release on plain semantic versioning.

> **Updating from 2026.x** — Versions used to be dates (`2026.9.5`) and are now plain semver (`2.0.0`). Installs older than 2.0.0 compare version numbers as they are, so their in-app update check does not offer this release. Update once by hand with `npm i -g synabun@latest`; your data is snapshotted on the first launch as usual, and from 2.0.0 on the in-app updater works as before.

## ✨ New

- **SynaBun Assistant** — A central orchestrator that opens with `a` (or **Apps → Assistant**) as a tab in the bottom command area or as a side panel. Pick its brain (Claude Code, Codex or OpenCode, with model, effort, account, project, MCP profile and permission mode); every turn recalls SynaBun memory, and tasks are dispatched to worker agents that run in the matching sidepanel and report back with a structured result. The `agents` MCP tool group (11 tools) is advertised only to the Assistant, so workers cannot dispatch workers.
- **Model routes** — Before it works, the Assistant proposes where a task should run: on its own model, or on a worker model chosen by task class, price and capability. A route mode (always ask, ask when unsure, never ask) decides whether you pick, saved routes are enforced, and any model of any provider can be switched off in **Assistant → Models**. Design runs only on a model confirmed to see images, and Image creation and Video creation only on models that can produce them; the files a creation run generates are collected into the run.
- **Clarifying questions, budgets and exact token accounting** — A vague request gets up to three multiple-choice questions before anything is dispatched, and workers receive your answers verbatim. A Budget window sets five money caps that hold for every provider and apply without a restart. A live gauge shows the session's tokens with input and output apart, priced from one list-price table.
- **Computer use on macOS** — Four `computer*` tools let the Assistant, and the workers it dispatches for it, see and operate desktop apps through a native helper compiled on first use. It is bounded by an app blocklist, protected windows, a password-field guard, a locked-screen refusal, one controller at a time and stop controls (the Stop button, `Esc`, the top-left failsafe corner), and the tools are advertised only to callers holding a desktop grant.
- **WhatsApp Link** — Chat with the Assistant from WhatsApp. SynaBun links as a *linked device*, the way WhatsApp Web does: no Meta developer account, no webhook and no server in between. Set it up in **Settings → Messages → WhatsApp** with a QR code or a pairing code, in your own "Message yourself" chat or with a second number; the connector is installed on demand. Three levels decide what a message may do: Read-only, Ask (the default: your phone approves each risky action) and Autonomous (8 hours, turned on only from the computer plus an `ALLOW` code from the phone). Computer use from WhatsApp stays off until you turn on its own switch. See [docs/whatsapp.md](docs/whatsapp.md).
- **AI decisions** — With a TypeSafe API key, SynaBun asks for a typed judgment where a regex or a similarity constant used to stand in for one: refusing restated memories and redacting credentials on `remember`, relations and replacements between memories, relevance on recall, stale memories when their files change, whether a turn is worth storing, whether a claim of success matches the output, trash triage, and advisory readings of browser pages. Every judgment has a working fallback, so nothing depends on the network; candidate secrets are masked before they leave the machine; and **Settings → AI decisions** has a master switch, a switch per surface, costs and a log of every judgment. Without a key, or with `SYNABUN_TYPESAFE=off`, nothing is sent. See [docs/judgments.md](docs/judgments.md).
- **Memory v2** — One local memory engine for the MCP server, the Neural Interface and the hooks: hybrid keyword and vector retrieval, passage-level refinement, compact token-budgeted results (`format: "compact"`), batch fetches, revision history with undo, retry keys that make a repeated `remember` return the same memory, and source verification. Existing memories and their UUIDs are kept; the migration takes a backup first.
- **The 3D view is a memory map** — A continent is a root category and an island is a category; inside an island similar memories sit side by side, and height is creation order. The map shows every memory (the old graph stopped at 8,000), places new ones as they are written, and renders only when something changes, so an idle map draws nothing. three.js ships with SynaBun; the map loads nothing from a CDN.
- **Style Guide** — A per-project brand and design system (colors in light and dark, type, spacing, shape, motion, components, rules) that writes `DESIGN.md`, W3C design tokens, CSS variables and a Tailwind theme, and imports from the same formats. Every agent gets it: dispatched workers find it in their brief, and the `style_guide` MCP tool answers with the summary, the tokens or a contrast check. Agents never edit the guide; they propose a change that you accept or reject. See [docs/style-guide.md](docs/style-guide.md).
- **Rules installed for you** — SynaBun's rules are one short ruleset per tool (Claude Code, Codex, OpenCode, Gemini, Cursor), installed where each tool loads them and kept up to date automatically. This replaces the template you pasted into `CLAUDE.md` or `AGENTS.md` by hand.
- **Claude Code sidepanel on the Agent SDK** — The panel now follows `@anthropic-ai/claude-agent-sdk` 0.3.288: every SDK event is shown, tool results are complete, reopened sessions keep their tool results, and sessions can be renamed, forked and deleted. Bypass is the SDK's real bypass mode and a tab is in it only by your choice. New: a temporary chat that leaves no transcript and stores nothing while recall still works, a rewind preview, and permission rules you can review and remove.
- **OpenCode sidepanel rebuilt** — Built against OpenCode 1.18.34: text streams as it is written, approvals queue instead of replacing each other, every sub-agent gets its own pill and panel, and shell mode opens with `!` on an empty composer. The legacy panel is removed.
- **Codex sidepanel on protocol 0.160** — Answers, terminal output and file diffs are formatted; plans are shown complete and open as that exact revision in the editor; MCP app views open inline behind a click and a per-call approval; attachments, gateway sign-in and user verification are supported.
- **Settings redesign, search and languages** — Eleven task pages replace twenty-two tabs, every section is a card, and a search field in the sidebar finds any page, section or control. A language selector adds Brazilian Portuguese.
- **Terminals in their own process** — A dedicated terminal host owns every shell, so typing no longer stutters while the server is busy. Output is flow-controlled, a reconnect restores colours, modes and the cursor, and shells start as login shells with truecolor.
- **Faster browser tools** — Bounded snapshots, server-side paged extraction, scoped content retrieval and `browser_batch` (several actions, one final observation) are on by default; `SYNABUN_BROWSER_V2=0` goes back. Cancelled or uncertain browser actions are never replayed automatically.
- **Recall before subagents** — In Claude Code, a Task or Agent dispatch now starts from a shared memory brief (5 memories, 1,200 tokens), so workers begin with the paths, earlier fixes and constraints the session already knows. On by default.
- **Claude accounts** — Several Claude accounts can be signed in side by side and chosen per session, the way Codex accounts already could.
- **A new workspace tour** — The **?** button opens a hand-drawn tour of memory and the map, the whiteboard, coding tools, browser and automations, and the Assistant. It resumes where you left off, in English and Brazilian Portuguese.
- **Start Server button** — When the server is down, the offline page and the app's Server Offline overlay show a **Start Server** button. It works on macOS, Windows and Linux, for npm and GitHub installs, starts one server however often it is clicked, and the page reconnects by itself when the server answers. While a start runs, the page names each step the launcher reports (installing dependencies, the browser download, the build, the pre-update backup, the server starting) next to a clock of whole seconds; a failed start shows its reason, the log's path and **Try again**. The command under the button is one line that works in cmd.exe, PowerShell and POSIX shells. A page opened through a tunnel, an invite link or a LAN address shows the clock and general status only.
- **Command Runner as a searchable library** — Saved commands can be searched by name, command, group or directory, filtered by group, and sorted by saved order or most recently run. Commands on a local workspace stay runnable without an internet connection.

## 🛠 Fixed

- **Any web page could open SynaBun's WebSockets** — Browsers apply no CORS to WebSockets, so a page open in the same browser could connect to `ws://localhost:3344/ws/*` (terminals, the Assistant, sync) and act as you. Every upgrade now checks its `Origin`: the request's own host, loopback on the port, or the configured tunnel or invite proxy.
- **Backups of large data homes failed and deleted themselves** — Verification read the whole archive into memory, which Node refuses above 2 GiB, and the failed archive was then removed. Verification now streams, and a backup folder on an unmounted drive reports that instead of a permission error.
- **A failed upgrade snapshot let the new version start anyway** — When the snapshot taken before a new version first runs could not be created, SynaBun warned and launched. It now stops before the server starts and says what failed and how to continue.
- **The updater could install a version other than the one it offered** — Click-to-update always asked npm for `latest`, so a beta install was moved to the stable release. It now installs exactly the version shown, and a release that npm does not have yet is a manual update.
- **Every server start could freeze the interface for over a minute** — The session-cache warm-up re-read every OpenCode session on the main thread at each start. Unchanged sessions are skipped and the passes no longer block.
- **Ended sessions left MCP servers running** — A stdio MCP server never exited when its client went away, so each finished Claude Code or Codex session left a server and its embedding worker behind. They now exit with their client.
- **Hooks ran twice when installed in two scopes** — Hook commands are identical across project and global settings, so Claude Code runs each handler once per event; server startup repairs older registrations.
- **The plan-memory reminder could not be satisfied** — The Stop hook identified a plan by a file path the storing hook never saw, so the reminder repeated after the plan was stored. Plans are matched by content.
- **Claude sidepanel sessions dropped background agents, reconnects and new chats** — Fixed, together with a context gauge that showed 200K on 1M sessions and a model picker that never offered the newest Opus.
- **The sidepanel ran an older Claude than the one you installed** — Sidepanel sessions and native loops now use the installed Claude CLI when it is newer than the bundled one.
- **Codex schedules failed on a model id with a context suffix** — Every automation launcher now resolves the context window on its own.
- **Two ways around the X publish gate** — On loop tabs, `Cmd+Enter` and a scripted click on the post button skipped the publish gate and the write queue. Both are refused.
- **BlueSky schedules stopped on an expired token** — The token is renewed in place, and every automation runs in the default MoreLogin profile.
- **Session pills vanished when the toolbar collapsed** — They stay visible.
- **Saved commands started about 15 seconds late** — The Command Runner waited for a prompt it could recognise, and the default macOS zsh prompt (`%`) was not on its list, so the command was typed by a 15-second fallback. A shell tab now gets the command as soon as its prompt is ready, and the terminal says so when a command could not be delivered. Claude Code, Codex, Gemini and OpenCode tabs keep their timing.
- **The Settings save bar drifted into the middle of the page** — On a page with a save bar (Settings → Browser) the bar stays on the bottom edge of its column whether sections are open or closed, and its buttons stack in a narrow panel instead of being cut off.
- **The Assistant mascot covered your message after a send** — The character now moves at once into the Thinking row under the message.
- **Codex approvals with a policy choice** — When an approval offers a policy change (for example allowing a command from now on), the Assistant sends back exactly the choice Codex offered instead of only its label.

## ⚙️ Changed

- **Plain semantic versioning** — 2.0.0 replaces the date-style versions on npm and on GitHub. The update check treats every date-style release as older than any 2.x release.
- **The Assistant and its workers look at pages only through the SynaBun browser** — Public pages and `localhost` alike; ad-hoc Playwright, Puppeteer or headless browsers started from a shell are refused outside a project's own test suite.
- **Hide all toolbars** — The top-right chevron now hides every toolbar, with a rebindable shortcut.
- **Onboarding installs the rules** — Step 6 of the setup wizard is **Install SynaBun Rules**: **Install for all**, or **Install**, **Update** or **Replace** per tool, with the file each tool reads. Copying by hand remains only where SynaBun cannot write (Cursor's User Rules and the optional coexistence snippet), under **Manual setup**.
- **Style Guide panel** — The header has a close button and wraps in a narrow panel, and each section is labelled for screen readers.
- **Dependencies** — `@anthropic-ai/claude-agent-sdk` 0.3.258 → 0.3.288, `@openai/codex-sdk` 0.121 → 0.160, `@opencode-ai/sdk` 1.14 → 1.18.34 (pinned); `@xterm/headless` and `@xterm/addon-serialize` are new.
- **Removed** — The legacy OpenCode sidepanel, the standalone Claude chat page, the 3D graphics presets, and `CLAUDE-template.md` (replaced by the installed rulesets).

---

# SynaBun v.2026.09.05

A Claude Code model release: the model picker stops quietly serving a stale built-in list, sidepanel sessions run the model the picker actually offered, and Fable 5.1 is priced correctly.

## 🛠 Fixed

- **The Claude model picker silently served a static fallback list** — Model discovery spawns the Claude Code CLI to read its live model table, and that spawn goes through a shell whenever the resolved binary is a bare command name rather than a full path. A shell concatenates its arguments instead of passing them through, so the empty string in `--setting-sources ''` vanished, the CLI exited with `option '--setting-sources <sources>' argument missing`, and discovery came back empty. The flag is now a single `--setting-sources=` token, which survives both spawn paths. The failure was invisible by design: an empty result falls back to a four-entry list of unversioned aliases with no Fable entry at all, so the picker looked merely out of date rather than broken.
- **Discovery missed a Claude CLI installed outside the login shell's `PATH`** — SynaBun is routinely started from Finder or launchd with a minimal environment, where a CLI in `~/.local/bin`, Homebrew, Bun, or an npm global prefix is invisible. The same `PATH` augmentation the rest of the server already used is now applied to the model-discovery and version probes, so those installations are found.
- **The sidepanel offered Fable 5.1 but ran Fable 5** — The picker reads the CLI you have installed, while sidepanel chats run the CLI bundled inside `@anthropic-ai/claude-agent-sdk`. The two had drifted apart, and the older bundle's model table knows only `claude-fable-5` — so choosing Fable 5.1, or the `fable`/`best` aliases, quietly launched Fable 5 with no symptom beyond the model naming a different version of itself. The SDK is bumped `0.3.220` → `0.3.258` to close the gap. The guard test that exists to catch exactly this had been passing vacuously, because it probed for a CLI under the un-augmented `PATH` and skipped whenever it could not find one; it now runs on the machines it was written to protect.
- **Fable 5.1 sessions reported the wrong cost** — With no pricing row of its own, `claude-fable-5-1` fell through to the Sonnet fallback and understated input and output by roughly 3.3x. It now carries its own rates, which are deliberately not a copy of the Fable 5 row: same input and output pricing, cheaper cache reads.

---

# SynaBun v.2026.09.01

A Codex and memory-hooks release: Codex sidepanels no longer strand `already has an active writer` errors across tab switches, thread history moves off Codex's deprecated hydration path, and the Claude Code memory hooks stop re-issuing a block they were never able to clear.

## 🛠 Fixed

- **The "Unstored file edits" block never cleared** — A `remember` call without a `category` reset nothing, because the entire pending-remember reset was gated behind a branch that Claude Code rarely reaches: it routinely sends `remember` with `{ content }` alone. The flag was never cleared, so the Stop hook re-issued the identical block on every turn for the rest of the session — confirmed against a real session flag showing `rememberCount: 0` after four successful `remember` calls. The reset is now unconditional for any successful `remember` or `reflect`. Failure detection fails open by design: only an explicit `isError` / `success: false` / `status: "error"` counts as a failure, so a future payload change cannot silently reintroduce a block that never clears. A new `MAX_TASK_BLOCKS` session ceiling bounds the worst case.
- **Edit nudges never reached the model** — Every PostToolUse nudge was written as a bare top-level `{ additionalContext }`, but PostToolUse only reads `hookSpecificOutput: { hookEventName, additionalContext }`. The output was valid JSON, so it failed silently rather than erroring, and no "N file edits — remember to store this work" message was ever delivered. Fixed in `post-remember.mjs`, and in the five emission sites in `post-plan.mjs` that had the same bug — all now routed through one shared helper.
- **`reflect` was excluded by the hook matcher** — `post-remember.mjs` already handled `reflect`, but the registered PostToolUse matcher ended at `remember`, making that code unreachable: `reflect` calls never reached the hook. The matcher now covers both, anchored so it still never fires for `recall`, `memories`, or `forget`, and matches both Claude Code's `mcp__SynaBun__remember` and OpenCode's `SynaBun_remember` spelling.
- **Every hook invocation stalled about two seconds** — `readStdin()` resolved promptly, but its 2000 ms fallback timer stayed pending afterwards and held the event loop open, so each hook lingered for the full timeout before exiting — measured at 2.05 s against a configured 3 s hook timeout. Clearing and unref-ing the guard brings it to 0.02 s across every hook.
- **Memories were filed under the wrong project** — The MCP server read `claude-code-projects.json` from a data directory that has never existed, so registered project labels were silently ignored and every project fell back to a raw directory basename — `/Apps/MyShop` was stored as `myshop` rather than the registered label `shop`. Over the HTTP transport `process.cwd()` is the Neural Interface's own directory, which labeled every HTTP-sourced memory `neural-interface` regardless of the caller; that case now resolves to `global`, a recoverable mislabel rather than one indistinguishable from a real project.
- **Codex sidepanels stranded "already has an active writer"** — A tab's intentional socket close was invisible to the server, so it orphaned an idle Codex app-server for the full 30-minute grace period and the next `thread/resume` collided with SynaBun's own abandoned writer. Ownership is now handed back through a release handshake before the socket closes, retirement waits for observed process exit rather than a kill flag, and only connections with genuinely reattachable work — active turns, pending approvals, in-flight RPCs — keep the grace period. Rapid tab switching can no longer strand or resurrect a hidden writer, and a genuinely external writer still reports an actionable error instead of requiring a restart.
- **Codex thread history rode a deprecated hydration path** — Full history was requested through `thread/read` and `thread/resume`. SynaBun now rebuilds the same client shape by paging `thread/turns/list` and `thread/items/list` in chronological order, and falls back to paginated turns with `itemsView: "full"` when a store reports that item pagination is unsupported. Repeated cursors, invalid pages, duplicate ids, and items with no matching turn are rejected before they can loop or poison a transcript; timeouts and unrelated protocol failures still surface rather than being misread as compatibility gaps.
- **The Codex Resume dropdown blocked on a full account scan** — It now serves from the cached session catalog when rows exist and refreshes in the background, falling back to a full multi-account walk only when the cache is cold; the same cached catalog backs Codex search metadata. Windows path matching resolves with `path.win32` and compares case-insensitively, so drive-letter case and slash direction no longer drop valid sessions from project grouping. Cache warmup also starts earlier at boot, so the dropdown is usually warm by the time it is opened.
- **Agent-selected MCP profiles did not expose their tools** — Profile state was module-global even though the HTTP transport hosts multiple stateful MCP sessions in one process, so a profile switch could mutate the most recently registered server instead of the caller's. Each stdio process and HTTP client session now owns an isolated profile runtime. The `tools/list_changed` notification is also no longer emitted synchronously from inside `profile set` — where OpenCode could abort or discard the in-flight roundtrip — but delayed and coalesced until after the tool result returns, so newly enabled tools are usable within the same agent turn.
- **Codex could not call newly enabled tools mid-turn** — Codex snapshots deferred MCP tools when a turn starts, so a successful refresh updated the app-server inventory without making anything callable by the running agent. Canonical Codex registrations now start SynaBun with the full deferred catalog, while per-sidepanel and automation profiles remain isolated focus selections. Profile changes no longer trigger a global `config/mcpServer/reload` that restarted unrelated MCP servers and reported success before startup had finished, and repeating a valid `profile.set` now re-reports the runtime and emits a fresh notification so a strictly profiled host can heal a stale catalog.

## ⚙️ Changed

- **`remember` now requires `category` and `project`** — Both were declared optional in the tool schema, and the `category` description merely noted that "if omitted, a project default is used." Hosts took the hint and sent `{ content }` alone — which is exactly what left the Stop hook blocked. A JSON Schema `required` entry is enforcement; a description is advice, and the advice was already being ignored. `importance` stays optional, since nothing downstream depends on it. Category names that are present but misspelled are still remapped rather than lost.
- **The memory ruleset now states this accurately** — The shipped `CLAUDE.md` template claimed no recall-and-reflect was needed afterwards, without mentioning that omitting `category` misfiles the memory and leaves the stop hook blocked. Corrected across all six template sites, the README, and the `/synabun` skill modules. The ruleset version is now `1.2.0`, so existing installs are offered the update.
- **Installed hook matchers repair themselves at startup** — A matcher change previously reached fresh installs but left every existing `.claude/settings.json` on the old value indefinitely, because the startup sweep compared only the command string and short-circuited. It now compares the matcher too, counts repairs, reports them on the startup `Hooks:` line, and is idempotent — so a stale matcher cannot keep a hook unreachable across upgrades.

---

# SynaBun v.2026.07.34

A reliability release: the Claude sidepanel no longer dies with a misleading "does not match this system's libc" error, and every bundled native binary is checked and repaired at startup.

## 🛠 Fixed

- **"Native binary exists but failed to launch"** — The Claude sidepanel could fail every turn with *"Claude Code native binary at `…/claude` exists but failed to launch. This usually means the binary does not match this system's libc…"*. On macOS and Windows that explanation is never right: the real cause is almost always a missing execute bit. npm does not preserve the execute bit for files a package ships without a `bin` entry, which is exactly how the Claude Agent SDK and Codex deliver their native payloads, so a perfectly good binary can land as mode `0644` and fail to spawn. SynaBun now stats the binary the SDK is about to launch, restores the execute bit when it is missing, and retries — and when it cannot repair it, it says what is actually wrong: a permission problem on macOS and Linux, Gatekeeper quarantine (with the `xattr -d com.apple.quarantine` command) on macOS, a genuine libc mismatch only on Linux, and an unlaunchable `.cmd`/`.bat`/`.ps1` shim on Windows.
- **Only the current machine's binaries were repaired** — The startup repair looked at one directory, `prebuilds/<your platform>-<your arch>`, so a checkout carrying several platform builds left the others broken — including `darwin-x64`, which is what an Intel Mac needs for terminals. Startup and postinstall now sweep every vendored binary that is present (Claude Agent SDK, Codex, `node-pty`) by walking the tree instead of consulting a hardcoded list, so new platform directories are covered automatically.
- **The postinstall repair had stopped doing anything** — `scripts/rebuild-pty.js` was still fixing permissions on `node_modules/.bin/claude` and `@anthropic-ai/claude-code/cli.js`, neither of which has existed since that package was replaced by the Agent SDK. Its prebuild list named Linux directories that are not shipped while missing ones that are. It now runs the shared sweep, and runs it *before* the "node-pty not found, skipping" guard — previously an install without node-pty skipped the Claude and Codex repair entirely.
- **A `.cjs` executable override was launched the wrong way** — A custom Claude executable ending in `.cjs` was treated as a script to run through Node, but the SDK spawns it directly, so it needed the execute bit and did not get it.

## ✨ New

- **Runtime notices in the Claude sidepanel** — A new amber notice sits between grey status text and a red fatal error: something went wrong, was worked around, and the session is continuing in a degraded state. You will see it when the bundled binary is repaired and retried, and when a session falls back to your globally installed Claude CLI. It appears in both the sidepanel and the standalone chat page.
- **Fallback to your installed Claude CLI** — If the bundled runtime cannot be launched or repaired, sessions and unattended automation loops now fall back to the Claude CLI you have installed rather than failing the turn. Because model aliases and effort levels resolve per-binary, a version difference between your CLI and the bundled runtime is reported alongside the fallback instead of silently changing which model runs.

## ⚙️ Changed

- **A custom Claude executable path is now validated before use** — The `claude-skin` → `sdkExecutable` override was passed straight through to the SDK, which uses it verbatim with no checks of its own. It is now vetted first, and a bare command name such as `claude` is rejected with an explanation: the SDK spawns without a shell and cannot resolve a name from `PATH`, so handing one over produces a worse and more confusing failure than the one being recovered from. Overrides may be either a script entrypoint or a native binary path, and the same rule now applies to automation loops, which previously accepted anything.

---

# SynaBun v.2026.07.33

A Windows release: Codex schedules and sidepanels now find a globally installed Codex runtime instead of failing at launch.

## 🛠 Fixed

- **Codex could not be found on Windows even with the global CLI installed** — SynaBun located the Codex runtime by looking it up on the inherited `PATH`, and the PATH it built for that lookup only added POSIX directories (`~/.local/bin`, `/usr/local/bin`, `~/.npm-global/bin`) that do not exist on Windows. Started from anywhere whose environment did not already carry the npm global bin — a shortcut, a service, a fresh terminal after an install — Codex was invisible and every Codex schedule failed. Discovery no longer depends on `PATH` at all: `@openai/codex` is now located under `npm root -g`, `%APPDATA%\npm\node_modules`, an `npm_config_prefix` override, the `node_modules` directory that contains SynaBun itself, and Node's own install directory. The Windows PATH augmentation also picks up `%APPDATA%\npm`, the configured npm prefix, and Node's directory, deduplicated, so the shell-aware launch paths improve too.
- **The native Codex executable was missed under current npm layouts** — The resolver looked in exactly one place, `vendor/<target>/codex/codex.exe` inside the platform package resolved through `require.resolve`. Current Codex releases ship the executable at `vendor/<target>/bin/`, and depending on the npm version the platform package sits either beside `@openai/codex` or nested inside its own `node_modules` — and package `exports` can block the resolve entirely. Both vendor layouts and all three package locations are now checked directly, so hoisting differences no longer read as "Codex is not installed".
- **Windows launched npm's shell shim instead of the real launcher** — `npm install -g` writes both an extensionless `codex` sh shim and a `codex.cmd`, and `where codex` lists the shim first, which Windows cannot spawn. The sidepanel launch path now prefers a `.cmd`, `.exe`, `.bat`, or `.ps1` launcher and keeps the first result only as a fallback for non-npm installations.

## ⚙️ Improved

- **A missing Codex runtime says which problem it is** — The failure notice now distinguishes "the global Codex package is installed but its Windows runtime is missing" from "Codex is not installed globally", and both point at `npm install -g @openai/codex@latest --include=optional`. The platform executable ships as an optional dependency, so an install that skipped optional packages leaves a Codex that looks present and cannot run. Successful resolution logs which layout it came from, and failures log the candidate paths that were checked.

---

# SynaBun v.2026.07.32

A follow-up to 2026.07.31 that makes updating fast again on a large data home.

## 🛠 Fixed

- **Updating took several minutes on a large data home** — Before a new version starts, SynaBun snapshots your data home so the update can be rolled back. That snapshot archived *everything*, so a multi-GB data home spent minutes compressing during `npm install` — one report was 9,470 files and 3,832 MB. An upgrade snapshot only needs to protect state: it never rewrites your generated images, audio, or video, and those survive a rollback on disk regardless. Upgrade snapshots now skip generated media, and if what remains is still over ~1 GB they fall back to irreplaceable state only — your `.env`, everything under `mcp-data/`, and any `.db`, `.sqlite`, or `.json`. Compression on the blocking path drops to the fastest level, since what is left is SQLite and JSON that still shrink well. The snapshot reports what it skipped and why, and its manifest records whether it is `state-only` or `complete` so a restore can never mistake one for the other. Scheduled and manual backups are unchanged and still capture everything.

---

# SynaBun v.2026.07.30

A point release on top of 2026.07.20, focused on correct Claude Code model selection, a new project storage cleanup tool, and a stricter default browser policy.

## ✨ New

- **Live Claude Code model discovery** — The model list is now read from the installed Claude Code CLI at runtime rather than from two hand-maintained lists that had drifted out of date. Adds `GET /api/claude/models`, and `/api/claude/config` now reports a `modelsSource`. Every picker is covered: sidepanel, standalone chat, Automation Studio, Schedules Studio, and the resume/provider picker. Discovery falls back to a small static list when the CLI cannot be reached.
- **Project storage cleanup** — A new Projects area in Settings measures and clears build, test, cache, and dependency directories across macOS, Windows, and Linux, backed by admin-only `GET`/`POST /api/settings/project-storage` endpoints. Git-tracked files, nested repositories, SynaBun's own runtime dependencies, incomplete scans, and broad cache roots all fail closed, and cleanup revalidates the complete selection before deleting anything.
- **`xhigh` thinking is reachable** — The CLI has advertised `low/medium/high/xhigh/max` for some time, but `xhigh` was being filtered out at six spawn sites, including the engine the sidepanel actually uses. All six now share one effort list, and models that advertise no effort levels disable the toggle instead of passing a flag the CLI ignores.

## 🛠 Fixed

- **First launch after an update could look frozen** — The pre-update snapshot protects your data home before a new version starts, but it ran silently, so on a large data home there was nothing on screen for long enough that the upgrade looked hung and got killed — and an interrupted run left a partial archive behind that nothing reclaimed. The snapshot now reports its collect, checksum, archive, and verify phases with file counts and sizes; skips `data/youtube-downloads`, a re-downloadable cache rather than user state; stores already-compressed payloads instead of spending full CPU deflating video and images for no gain; and reclaims temporary files orphaned by an interrupted run. On a 1.8 GB data home this took the snapshot from 17.8s and 543 MB to 9.7s and 172 MB.
- **Sidepanel launched Opus 4.8 when Opus 5 was picked** — The model picker read its list from the standalone Claude Code CLI, while sidepanel chats ran on the Agent SDK's own bundled CLI. Both accept the same alias selectors and each resolved them against its own model table, so the picker could show one model while the session launched another. `@anthropic-ai/claude-agent-sdk` moves `0.3.174` → `0.3.220` so both sides resolve identically, and a version skew between the two is now reported instead of passing silently. Takes effect after a server restart, not just an install.
- **Claude model pricing** — Corrected against published list prices. Opus 5 was missing from the table entirely and fell through to a Sonnet fallback, while the Opus and Fable rows were inflated roughly 3x. Displayed cost for past Opus and Fable sessions drops accordingly and now tracks what was actually billed.
- **Coexistence ruleset preview included neighbouring sections** — The extraction boundary matched an LF-only marker that was absent from the template's CRLF section, so the preview could return the condensed rulesets alongside the requested coexistence rules. It now stops at a stable heading.
- **Duplicate OpenCode model names in schedule selectors** — Group launch-override and Cron schedule editors now render provider-aware `Model — Service` labels while preserving the stored selector value.

## ⚙️ Changed

- **The SynaBun browser is the default public-web path** — Public-web browsing, search, and page retrieval now go through the configured SynaBun browser. Other web tools require an explicit request, and agent-facing Playwright and Chrome DevTools default to localhost and loopback testing. Unavailable browser access is reported rather than silently substituted. All five provider rulesets move `1.0.0` → `1.1.0`, so existing users are notified to refresh their defaults.

---

# SynaBun v.2026.07.20

Two months of work focused on native agent workflows, safer concurrent automation, broader browser tooling, and a much more resilient Neural Interface.

## ✨ New

- **Native automation sidepanels** — Claude Code, Codex, and OpenCode loops and schedules now run in their native SynaBun sidepanels instead of terminal PTYs, with faster launches, background execution, and correct focus for manual runs.
- **Claude Code Agent SDK engine** — The Claude sidepanel now delivers full CLI-style sessions with tool calls, permissions, plan review, multiple tabs, account-safe ownership, and restored-session support.
- **Bluesky MCP tools** — A new 15-tool AT Protocol suite covers feeds, search, profiles, threads, notifications, DMs, posting, images, engagement, and moderation through the logged-in `bsky.app` session.
- **MoreLogin browser support** — MoreLogin anti-detect profiles are now a first-class browser backend, with profile management in Settings and an MCP action tool for status, creation, start, stop, and default-profile selection.
- **Reference-based browser snapshots** — AI browser sessions can work from compact element references instead of repeatedly consuming full page snapshots, cutting tokens while keeping interactions deterministic.
- **Session-scoped MCP profiles** — Codex tabs, OpenCode sessions, loops, and schedules can own isolated tool profiles that switch in place without changing another runtime or the default for future sessions.
- **Codex workflow upgrades** — Added project-aware `@` file mentions, multi-account switching and resume, inline plan refinement, persistent MCP approvals, interactive SynaBun choices, live model metadata, and dynamic reasoning controls.
- **Stronger scheduling controls** — Added queue visibility, cross-group mutual exclusion, group-level launch overrides, per-launch OpenAI accounts, and shared runtime options across Automation Studio and Schedules Studio.
- **Current Claude model lineup** — Added selectable 1M-context variants across launchers, Claude Sonnet 5, Fable 5, and Opus 4.8, while keeping legacy saved selections compatible.

## 🛠 Fixed

- **Cross-session isolation** — Codex and OpenCode events, transcripts, child agents, approvals, tabs, projects, and accounts no longer leak into unrelated sidepanels or resumed sessions.
- **Concurrent browser automation** — Server-authoritative tab ownership now keeps loops, schedules, agents, and interactive sessions on dedicated tabs; recovery repairs wedged pages without stealing or destroying another automation’s work.
- **Schedule reliability** — Run Now launches no longer queue silently, missed jobs recover after macOS clamshell sleep, automatic runs stay in the background, and startup failures are persisted and shown instead of disappearing.
- **Agent interaction deadlocks** — Fixed permission stalls, premature prompt rejection, broken plan-approval actions, missing tool results, and loop hangs after transient API or socket errors across Claude, Codex, and OpenCode.
- **Codex resume and MCP recovery** — Resumable sessions are discovered across every configured account, stale entries are filtered out, MCP startup errors stay contained, and authentication can be completed directly from the failure notice.
- **Crash and corruption paths** — Fixed Playwright lifecycle crashes, graph-link heap exhaustion, `onnxruntime-node` shutdown failures, frozen supervised logs, and backup replacement errors in macOS-protected folders.
- **Sidepanel usability** — Streaming transcripts respect manual scrolling, scrollbars are easier to grab, project menus stay above terminals, and plan or permission cards no longer duplicate or become unresponsive.

## ⚙️ Improved

- **Safer application data** — Mutable state now lives outside the Git checkout by default, with verified migration, conflict detection, `synabun doctor`, rotating checksum-verified backups, recovery tooling, and automatic MCP client path repair.
- **Neural Interface performance** — Memory Explorer virtualization, faster file-tree scanning, shared debounce/throttle utilities, idle render-loop pausing, cheaper graph interactions, reduced screencast work, and lower-cost terminal rendering improve large projects and long sessions.
- **Browser lifecycle diagnostics** — MoreLogin/CDP teardown, pinned-tab recovery, co-ownership, route validation, and failure reporting now fail closed and expose clearer recovery state.
- **Automation throughput** — Leaner iteration delays, reusable Facebook composer-state probing, full-content memory fetch by ID, and more efficient browser typing/snapshot guidance reduce repeated work and token use.
- **Accessible UI polish** — Added global reduced-motion support, refined navigation styling, responsive permissions layouts, and smoother window dragging, resizing, tooltips, and detail cards.

Detailed technical notes: [v.2026.07.20-RAW.md](changelog/v.2026.07.20-RAW.md)

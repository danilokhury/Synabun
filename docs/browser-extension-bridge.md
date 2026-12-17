# Use your existing browser with SynaBun

Connect Chrome or Edge to let an agent work in a browser profile where you are already signed in.

## Connect the extension

1. On macOS, Windows or Linux, open **Settings → Browser** in SynaBun. Set **Connection mode** to **My browser · use the extension**, choose the **Installed browser** to set up (SynaBun preselects your default when it is a Chromium browser; a Safari or Firefox default is named and left as it is), and choose **Set up in <Browser>**. The first time, SynaBun downloads the extension from synabun.ai and verifies it, which takes a moment and needs an internet connection.
2. Follow the six steps shown in Settings, one browser action per page: open the browser's extensions page (**Open <Browser> extensions**; if it does not open, **Page didn't open?** copies the address and brings the browser forward on a SynaBun tab that only says where to paste, so pasting over it loses nothing), turn on **Developer mode**, choose **Load unpacked**, choose the unpacked folder (**Copy folder path**, or **Show in Finder** / **Show in Explorer** when you ask for it), open **Details** on SynaBun Browser Bridge, and turn on **Allow user scripts**. The guide keeps your browser and step when you switch windows, and moves on by itself when the extension reports in.
3. The extension pairs by itself through a small SynaBun tab in that browser; keep it open until Settings says **Ready in <Browser>**. If nothing changes after you load the folder, **Pair in <Browser>** opens that tab again; with more than one open, only the newest one pairs, so they never undo each other. Ready means four checks passed: the extension is connected from the browser you chose, the bridge is live, the browser runs the current copy, and the extension confirmed it may use user scripts (**Check again** asks it). For manual pairing, open **Advanced → Manual pairing** in Settings and enter the displayed port and code in the extension popup.

The extension connects to SynaBun on this computer at `127.0.0.1`. Setup requires neither a NativeMessagingHosts installation nor an allowed_origins manifest. If your organization blocks unpacked extensions, contact your browser administrator.

## Where the extension comes from

SynaBun Browser Bridge is not part of the SynaBun app or its installers. When you choose **Connect your browser**, SynaBun downloads it from `synabun.ai` over HTTPS and installs it only when the file is exactly the one your SynaBun version expects (its size and SHA-256 are fixed in each SynaBun release). A file that does not match is discarded and nothing is installed.

- **The folder.** The verified extension is unpacked into `browser-extension/unpacked` inside SynaBun's data folder. This is the folder you load in the browser. It stays in place across SynaBun updates.
- **Nothing is downloaded until you ask.** SynaBun starts and works without the extension and without a connection. It downloads the extension only when you start **Connect your browser**.
- **Updates.** When a new SynaBun version needs a newer extension, SynaBun downloads it in the background after it starts and replaces the folder's files. If that download fails, the folder you have keeps working and Settings offers **Try again**. The Neural Interface notification and Assistant banner open **Settings → Browser**, where you can see both versions and the download progress. You can dismiss the notification for the session.

  Once the download is verified, choose **Update now**. SynaBun warns you if a task is running or an agent holds tabs. Version 1.4.0 needs one manual reload. Copy the Chrome or Edge extensions address from Settings, open it in the paired browser, and press **Reload** on SynaBun Browser Bridge. Settings shows **Updated to** with the new version when the browser reconnects. If a one-click reload times out, Settings shows the same manual steps.

  Starting with 1.5.0, the extension icon shows an arrow when an update is ready, and **Review update** in its popup opens the same Settings card.
- **The folder is checked against the release.** Each SynaBun release lists every file of its extension with its SHA-256. The folder counts as up to date only when it holds exactly those files and nothing else. Only the setup page's port in the manifest may differ. A changed, added or deleted file, or a manifest with other permissions, makes SynaBun replace the folder with the verified extension. It uses the verified copy it keeps in `browser-extension/package.zip`, so no connection is needed, and downloads it again when that copy is missing or does not match. The setup port is rewritten only after the folder has passed that check.
- **A safe folder, one writer.** SynaBun uses `browser-extension` only when that folder and the data folder are yours, are not links, and cannot be written by other users. Otherwise it changes nothing there and reports `EXTENSION_FOLDER_UNSAFE`. On Linux, a folder its group can write is accepted when that group is your own private group (common with umask 002). It must be your primary group, carry your user name, list no other members, and be no other account's primary group. SynaBun checks this in `/etc/passwd` and `/etc/group`. If those files cannot be read, or your account comes from LDAP or another directory and is not listed there, the folder is refused and the message says why. On macOS a folder its group can write is always refused, because its groups, such as `staff`, are shared. Changes run under an operating-system lock, so two SynaBun servers that share a data folder take turns.
- **Replacing the folder.** The new folder is written beside the old one and recorded in `browser-extension/transaction.json`. Then the old folder is renamed aside and the new one is moved into its place. This is the same on every system, and SynaBun starts no other program to do it. For the short moment between those two renames, the path the browser loads is empty. If the old folder cannot be moved, for example because the browser holds it open on Windows, the update waits and the old folder stays as it was. Files are never overwritten one by one. If SynaBun is stopped part-way, its next start finishes or reverses the step from that record. An old folder goes back only if the record shows it was the verified extension.
- **Reload after a repair.** When SynaBun replaces files in the folder that were not the verified extension, even at the same version, your browser keeps running the old files until the extension is reloaded. Settings and the setup page then ask you to choose **Reload** on SynaBun Browser Bridge in `chrome://extensions` (`edge://extensions` in Edge), whether or not the extension is connected. They keep asking across restarts, and if the setup port changes meanwhile, the repair is still what they ask about. Once you have reloaded it, choose **I reloaded the extension** in **Settings → Browser**. Only that click clears the request. The setup page does not clear it, even when it sees the extension, because the old copy has the same version and would answer the page in the same way.
- **What that confirmation cannot prove.** A changed extension with access to all sites can run scripts on any page in that browser, SynaBun's own Settings included, so no confirmation inside the browser is fully tamper-proof. The confirmation stops an old copy from clearing the warning by itself, simply by still running. If you suspect the extension was changed, remove it from the browser, then choose **Connect your browser** again.
- **Your pairing is kept.** The extension keeps the same identity in every version, so an update does not ask you to pair again. When only the setup page's port changes, Settings asks you to reload the extension until the setup page sees it running on the new port.

If you connected with an earlier SynaBun version, your browser may have loaded the extension from a folder inside SynaBun's own install location (a path that contains `node_modules` or the app's resources). That folder no longer contains the extension, so the browser reports it as missing after the update. Choose **Connect your browser** again and load the folder SynaBun shows. It is the same extension.

## When the browser is closed

You do not need to keep the browser open for agents. When a task, a schedule, a loop or an agent's browser tool needs the browser and the extension is not connected, SynaBun brings up the paired profile, waits for the extension to connect, and then continues the task:

- **The browser is closed:** SynaBun starts it with the paired profile.
- **The browser is running, but the paired profile has no window:** SynaBun opens a window of that profile in the browser that is already running. This is the usual case on macOS, where a browser keeps running in the Dock after you close its last window. It also covers a browser that only has windows of other profiles open. The running browser opens the window itself, so no second copy of the browser starts.

More details:

- **Which browser and profile.** SynaBun starts or opens only the browser and profile where SynaBun Browser Bridge is paired, with that profile (`--profile-directory`). It never starts or opens another browser or profile, the managed SynaBun profile, or another connection mode instead. SynaBun remembers which profile it saw connected for your current pairing (`browser-extension/home.json` in SynaBun's data folder, next to the pairing). Until it has seen one connect, it uses the only profile of Chrome, Edge, Brave, Chromium or Vivaldi that has the extension turned on. If several profiles have it, SynaBun does not guess: open the paired one yourself once and SynaBun handles it by itself from then on. Arc and Opera are not started by SynaBun.
- **Focus.** On macOS SynaBun asks without bringing the browser to the front (`open -g` to start it, `open -n -g` for a window of a running browser). The browser itself may still bring a new window forward.
- **How long it waits.** Up to 45 seconds for the extension to connect after the start or the new window. Tasks that ask at the same moment share one start or one window. A browser tool with a shorter deadline is told that the browser is starting (or that a window is being opened) and to call again; the attempt continues.
- **Right after SynaBun starts.** For about 35 seconds after SynaBun itself starts or restarts, a running browser gets time to reconnect by itself before a window is opened. The extension of an open window reconnects on its own within 30 seconds, so a restart of SynaBun does not open extra windows.
- **One window, not a loop.** A running browser is never started again. If SynaBun started the browser or opened a window of the paired profile and the extension still did not connect, SynaBun does not open another window. Later requests wait up to 15 seconds for the extension to reconnect, then say when SynaBun opened the window and what to check. SynaBun opens a window again only after the extension has connected again, after the browser was closed, or after a new pairing. A bridge you disconnected in Settings, or one that is not paired, is never a reason to start the browser or open a window. Nothing is started or opened while another connection mode is selected.
- **When it fails.** The message names the browser and profile SynaBun started or opened a window of, and how long it waited. It then says what to do: check that the extension is on in that profile's extensions page and still paired in **Settings → Browser**, or open a window of that profile yourself if SynaBun could not. For 30 seconds after a failed attempt, further requests get the same message without another start or window.
- **The tab of a closed browser is gone.** If you close the browser while an agent works in it, the agent's next browser call starts it again and answers `TAB_CLOSED`; the agent opens a new tab (`browser_session` with action `create`) in the browser that was started.

## Choose what agents can access

**Full control** is the default. An agent can open tabs, use your existing tabs and work on signed-in sites or local development servers. Use **Take back** in the popup to regain control of a tab.

Choose **Only sites and tabs I share** in **Settings → Browser → Agent access** or in the popup to limit access. Share the site and tab from the popup, then enable new tabs or downloads if the task needs them. For uploads, place the intended files in the upload folder shown in Settings and pass their absolute paths to `browser_upload`. The Chrome extension reads them through the local bridge because its service worker has no direct filesystem access. It uses the existing isolated content script to set the input and fire its input and change events. This needs no debugger permission.

**Disconnect** pauses access across restarts. **Revoke pairing** ends the pairing. After an update, follow the prompt in **Settings → Browser**.

## Money protection

**Money protection** starts on. The owner can change it in **Settings → Browser** with any browser selected, or in the paired Browser Bridge popup from 1.11.0. The setting applies to open sessions and new ones in both browsers. **Turning it off lets agents start paid actions. It stays off across restarts until you turn it back on.** The popup and Settings show a warning. A connected extension shows `!` on its toolbar icon unless the update arrow takes priority. If SynaBun cannot confirm the setting, the popup disables the control.

With protection on, SynaBun blocks navigation to known ads or billing addresses and clicks on paid controls such as Boost and Add payment. SynaBun's own browser also checks fields and blocks matching network requests. Switching off removes this network rule from live contexts and skips the money checks. The existing per-session exemption in SynaBun's own browser lasts until the owner removes it or the session ends. Turning protection back on respects any such exemption. The X publish gate, write queue, human pacing and refusal of Enter on X keep their own rules.

**Browser Bridge 1.10.0 still refuses paid clicks in the page when protection is off.** Server-side navigation follows the switch with every extension version. Update and reload the extension to 1.11.0 or later to apply the switch to guarded clicks too. Versions before 1.10.0 lack the guarded click entirely.

The server keeps `moneyGuard` in `DATA_HOME/browser-extension/money-guard.json`. Only an explicit `false` turns it off. The owner page reads `GET /api/browser/money-guard` and sends a boolean in `POST /api/browser/money-guard` with the UI header. Guest, worker, agent, loop and terminal requests are refused. The general browser config save ignores the key. Each change logs the source (`Settings` or `extension`) and new value.

The 1.11.0 protocol adds `moneyGuardStatus` on the authenticated channel. Its first unsolicited status tells the worker that the server supports the control. Only the extension's popup can ask the worker to send a signed `moneyGuardRequest` with a request ID and an optional boolean for a write. The server returns the confirmed status with that ID and pushes changes from Settings. The extension stores no preference. For a guarded click only, the adapter may add `moneyGuard: false` to `check`, `inspect` or `approve`, checking again after the queue. The argument is absent by default. The new messages and argument require 1.11.0 and add no browser permission.

## Read pages without page scripts

SynaBun Browser Bridge 1.5.0 reads pages with fixed readers that ship inside the extension. They need no **Allow User Scripts** and no debugger, and they add no permission: reload the extension once after the update and they are on.

- `browser_content` returns a page's text, or its main content as Markdown, with the same `maxChars` and `offset` paging as SynaBun's own browser. A long article is read page by page: each cut page ends with the offset to continue from.
- `browser_snapshot` keeps whole paragraphs and headings, and pages a long page with `offset` (the snapshot says where to continue).
- The site extractors (`browser_extract_*`), `browser_fb_composer_state`, `browser_x_compose_state` (1.9.0), `youtube_channel` and the channel lookup of the other YouTube Studio tools use readers built from the same scripts SynaBun's own browser runs. `browser_extract_tiktok_profile` with `signedIn` reads which TikTok account is signed in.
- `browser_wait` waits for the `load`, `domcontentloaded` and `networkidle` states.

A reader is chosen by its name only, from a fixed list in the extension. It reads what the page shows and changes nothing on it; a feed extractor also scrolls its feed. Agents cannot send code to it. Readers follow the same access rules as every other tool: only an agent's own tab, only pages the access mode allows, never SynaBun's own pages or the browser's pages.

## Let agents run page scripts

`browser_evaluate` runs JavaScript in a tab the agent controls. It needs SynaBun Browser Bridge 1.4.0 or later and a one-time setup in the browser (`browser_wait`'s load states need only the Reload of step 1; reading pages needs no setup at all, see [Read pages without page scripts](#read-pages-without-page-scripts)):

1. Open the browser's extensions page (`chrome://extensions`, or `edge://extensions` in Edge) and choose **Reload** on SynaBun Browser Bridge. Version 1.4.0 adds two permissions: `userScripts`, to run a script in a page, and `webRequest`, to see when a tab's requests start and end. The extension never blocks or changes a request and reads no request content.
2. Choose **Details** on the extension and turn on **Allow User Scripts**. In Chrome or Edge before version 138, turn on **Developer mode** at the top of the extensions page instead.
3. Choose **Reload** once more.

Page scripts stay off until you turn on **Allow User Scripts**. Every other tool works without it, and you can turn it off again at any time. A script runs only in a tab the agent controls, on a page the access mode allows, and never on SynaBun's own pages or the browser's pages. It can read what the page's own JavaScript can read, including form values and the site's storage, so leave the switch off if agents should not have that.

An automation's page scripts are held to the same rules here as in SynaBun's own browser: a script that clicks an X publish, like, repost or follow control is refused, and social writes that name `pace` keep their spacing. A paced write that waited for its gap is sent with no more time than the agent's request has left. When no time is left it is not sent at all (408 `BROWSER_DEADLINE_EXCEEDED`, `actionStarted: false`), and it does not count as a write.

From Browser Bridge 1.10.0 the extension also checks its clicks against those rules (the guarded click). The checks are those of SynaBun's own browser (Playwright or MoreLogin). They run in the page, in the same step as the click itself:

- **Money guard.** With [money protection](#money-protection) on, a click on a Boost, Ads or payment control, or on a link to a Facebook ads, boost or billing address, is refused (400 with `moneyGuard`). Nothing is clicked.
- **Clicks on X.** An automation's click on x.com or twitter.com takes two steps:
  1. The extension reports what the target is (a publish, like, repost or follow control, or something else) with a reference to that element.
  2. SynaBun holds the click to its own browser's rules: the write queue and its spacing, the pause before a write, and the X publish gate. The gate reads the composer with the `x.compose_state` probe.
  3. The extension clicks that same element, but only while it is still the same kind of control and the gate lets the post go.
- **What is refused on X.** A target that changed or was replaced in the meantime (400, with `staleRef` or `staleTarget`), and a broken post (409 `quoteGuard`, with `composeState`). A refused click takes no slot in the write queue.

With an extension older than 1.10.0, an automation's click on X is refused outright (409 `quoteGuard`, `actionStarted: false`), because the old extension's click cannot be checked.

An automation's Enter press (`browser_press`) on X is refused with every version, because a key press in the composer publishes with no click to check. To publish, call `browser_click` on the `submitButton.selector` that `browser_x_compose_state` returns.

These rules hold for a loop's tab whether or not human pacing is on: `SYNABUN_HUMAN_PACING=0` removes the pauses, not the gate. `SYNABUN_X_GATE=0` turns the X gate off. Reads, `browser_navigate`, `browser_type` and interactive tabs are not affected on X.

With money protection on, `browser_navigate` to a Facebook ads, boost or billing address is refused before the extension is asked (400 `moneyGuard`), whatever extension version is paired. This includes the bare hosts `business.facebook.com` and `adsmanager.facebook.com`, because this browser has no network guard behind it.

## Troubleshooting

| Message | What to do |
| --- | --- |
| `EXTENSION_NOT_CONNECTED` | SynaBun starts a closed browser, or opens a window of the paired profile in a running one, by itself ([When the browser is closed](#when-the-browser-is-closed)); the message says what it started or opened and how long it waited. Check that the extension is enabled in that profile, and compare the port in its popup with the port in Settings. If the extension is missing from the browser after a SynaBun update, see [Where the extension comes from](#where-the-extension-comes-from). |
| `EXTENSION_DOWNLOAD_OFFLINE` | SynaBun could not reach synabun.ai. Check your internet connection, then choose **Try again**. A browser that is already connected keeps working and keeps its status; the failed attempt stays under **Advanced → Setup** until you choose **Try again** or **Cancel setup**. |
| `EXTENSION_DOWNLOAD_UNAVAILABLE` | synabun.ai did not have the extension your SynaBun version needs. Try again later, or update SynaBun. |
| `EXTENSION_VERIFY_FAILED` | The download was not the file your SynaBun version expects, so SynaBun installed nothing. Choose **Try again**. If it keeps happening, update SynaBun. This check cannot be skipped. |
| `EXTENSION_FOLDER_UNSAFE` | `browser-extension` in SynaBun's data folder, or the data folder itself, is a link, belongs to another user, or can be written by others, so SynaBun changed nothing there. On Linux, a group that is not your own private group counts as others (see [Where the extension comes from](#where-the-extension-comes-from)); the server's log line says which check failed. Fix its owner and permissions, or remove the `browser-extension` folder, then choose **Connect your browser** again. |
| `PAIRING_EXPIRED` | Start a fresh pairing from Settings. |
| `SITE_NOT_APPROVED` | In restricted mode, share the site in the popup. |
| `NAVIGATION_NOT_COMMITTED` | Check which page the tab shows before retrying. |
| `NO_HISTORY_ENTRY` | The tab has reached the end of its history in that direction. Navigate to the desired page directly. |
| `RESTRICTED_PAGE` or `SYNABUN_PAGE_BLOCKED` | Choose an ordinary website tab. Browser settings, extension pages and SynaBun's control interface are protected. |
| `USER_SCRIPTS_DISABLED` | Turn on **Allow User Scripts** in the extension's details, then reload the extension. See [Let agents run page scripts](#let-agents-run-page-scripts). |
| `USER_SCRIPTS_UNSUPPORTED` | Update Chrome or Edge to version 135 or later. |
| `EXTENSION_RELOAD_REQUIRED` | The browser still runs an older copy of the extension. Reload SynaBun Browser Bridge from the browser's extensions page. If Settings says the extension folder is still being updated, wait for that to finish first. |
| `READER_FAILED` | The page changed while it was read, or it is not the page the reader is for. Check the tab, then try again. |
| `INVALID_SELECTOR` | Pass a valid CSS selector to `browser_content`. |
| `SCROLL_TARGET_MISSING` | The extractor's feed is not on the page. Open the right page (for example the chat in WhatsApp Web), then try again. |
| `TAB_NOT_VISIBLE` | `browser_session` `front` selected the tab, but its page still reads hidden: the browser window is minimized, covered by another window, on another Space, or the browser is hidden. Without `raise` the extension never brings the window forward itself: show the window, then try again. With `raise` (1.8.0) it restored and focused the window and the page still reads hidden (usually another Space). |
| `FULL_CONTROL_REQUIRED` | `browser_session` `front` selects a tab only in full control. Select the tab yourself, or switch the extension to full control. |
| `ACTIVE_TAB_REQUIRED` | Screenshots capture the tab a window is showing. In full control the extension brings the agent's tab forward; in restricted mode, activate the tab yourself or switch to full control. To read a page, use `browser_snapshot` or `browser_content` instead. |
| `OPERATION_FAILED` | The browser refused the operation. The message ends with what the browser said. If a new tab cannot open because no browser window is open, SynaBun now opens a minimized window for it; if that is refused too, open a browser window and try again. |
| `NETWORK_IDLE_UNAVAILABLE` | Reload the extension so its `webRequest` permission takes effect. Until then, wait for an element or for the `load` state. |
| `PAGE_ERROR` | The script itself failed on the page. Pass one JavaScript expression and wrap statements in a function: `(() => { …; return value; })()`. |
| `BLANK_PAGE` | Navigate the tab to a website before running a script. |

On sites such as Nexus, complete any site challenge yourself. Cloudflare acceptance depends on the site.

## Tool support

Page interactions operate on the top document. Upload selectors also search open shadow roots and same-origin frames. Some controls require manual input. If a tool returns `UNSUPPORTED_IN_EXTENSION_MODE`, consult its row below.

The site extractors and `browser_fb_composer_state` use the extension's fixed readers (1.5.0 and later, see [Read pages without page scripts](#read-pages-without-page-scripts)). They read the same page elements as in SynaBun's own browser; how a site changes its pages affects both alike.

| Tool | Status | Scope |
| --- | --- | --- |
| browser_batch | Partial | Runs supported steps in sequence. |
| browser_cheatsheet | Supported | Shows tool help. |
| browser_click | Partial | Works with standard controls in the top document. With 1.10.0 and later, [money protection](#money-protection) checks paid controls and links by default, and an automation's click on x.com or twitter.com goes through the write queue and the X publish gate in two steps. With an older extension, an automation's click on X is refused (409 `quoteGuard`). See [Let agents run page scripts](#let-agents-run-page-scripts). |
| browser_console | Unsupported | Unavailable in extension mode: reading the console needs the debugger. |
| browser_content | Supported | Text and Markdown of the top document, paged with `maxChars` and `offset`. Needs 1.5.0 for Markdown. |
| browser_evaluate | Partial | Runs one JavaScript expression in the controlled tab once **Allow User Scripts** is on. A script can run for up to 30 seconds and return up to 1,000,000 characters of JSON. |
| browser_extract_fb_groups | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_fb_posts | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_ig_feed | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_ig_post | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_ig_profile | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_ig_reels | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_ig_search | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_li_feed | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_li_jobs | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_li_messages | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_li_network | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_li_notifications | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_li_post | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_li_profile | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_li_search_people | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_tiktok_profile | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_tiktok_search | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_tiktok_studio | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_tiktok_videos | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_tweets | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_wa_chats | Supported | Fixed reader, 1.5.0 and later. |
| browser_extract_wa_messages | Supported | Fixed reader, 1.5.0 and later. |
| browser_fb_composer_state | Supported | Fixed reader, 1.5.0 and later. Advisory reading only. |
| browser_fill | Partial | Works with standard controls in the top document. |
| browser_go_back | Supported | Moves back through the controlled tab’s history. |
| browser_go_forward | Supported | Moves forward through the controlled tab’s history. |
| browser_hover | Partial | Works with standard controls in the top document. |
| browser_navigate | Supported | Opens an address permitted by the current access mode. With money protection on, a Facebook ads, boost or billing address is refused (400 `moneyGuard`). |
| browser_press | Partial | Works with standard controls in the top document. An automation's Enter press on x.com or twitter.com is refused with every extension version. Publish with `browser_click` instead. |
| browser_reload | Supported | Reloads the controlled tab. |
| browser_screenshot | Partial | Captures the visible viewport of the tab a window shows. Full control brings the agent's tab to the front of its window; restricted mode needs the tab to be active. No full-page, element or resized capture, and no capture of a background tab (that needs the debugger). |
| browser_scroll | Partial | Works with standard controls in the top document. |
| browser_select | Partial | Works with standard controls in the top document. |
| browser_session | Supported | Lists, opens or claims tabs according to the current access mode. `front` (1.7.0 and later, full control) selects the agent's own tab inside its window without focusing, raising or restoring the window; with `raise` (1.8.0 and later) it also restores and focuses the window when the page still reads hidden. An agent's WhatsApp Web tab gets that automatically before its actions, a deliberate exception to "automations never take focus" (Extension versions → 1.8.0; details in `docs/browser-v2.md` → The automatic raise for WhatsApp Web). |
| browser_snapshot | Partial | Lists semantic elements of the top document (mode "ai" only), with whole paragraphs, paged with `offset` in 1.5.0 and later. |
| browser_type | Partial | Works with standard controls in the top document. |
| browser_upload | Partial | Attaches up to four staged files, up to 50 MiB total. The input’s `accept` filter applies to every file. The result lists each selected file’s name, MIME type and byte size. Check the page for upload progress. |
| browser_wait | Supported | Waits for an element in the top document, a fixed time, or the `load`, `networkidle` and (1.5.0) `domcontentloaded` page states. None needs **Allow User Scripts**. |
| browser_x_compose_state | Supported | Fixed reader `x.compose_state`, 1.9.0 and later: the same script SynaBun's own browser runs (`neural-interface/lib/x-compose-state.js`). An older extension answers `EXTENSION_RELOAD_REQUIRED` and reads nothing. Read-only. From 1.10.0 the X publish gate reads the composer with this same probe when an automation clicks a publish control (see [Let agents run page scripts](#let-agents-run-page-scripts)). |

What still needs SynaBun's own browser (or Allow User Scripts): `browser_evaluate` with arbitrary code (Allow User Scripts), the console, snapshot modes other than "ai", full-page, element, resized and background-tab screenshots, network interception, native file choosers and dialogs, frames other than the top document for page tools, an automation's Enter presses on X (refused here: publish with a click), an automation's clicks on X with an extension older than 1.10.0, and the GSC and Bluesky tools, whose page scripts have no fixed reader yet.

## Extension versions

| Version | What changed | What the owner does |
| --- | --- | --- |
| 1.11.0 | One persistent owner switch for [money protection](#money-protection) in Settings and the popup. Guarded clicks follow the server choice. No new permission. | Update SynaBun and reload the extension. Version 1.10.0 keeps blocking paid clicks even when the server allows navigation. |
| 1.10.0 | The guarded click. Every click is checked in the page by the money guard of SynaBun's own browser. An automation's click on X takes two steps: the extension inspects the target, SynaBun applies its write queue, pause and X publish gate, and the extension then clicks that same element only while it is still the same control and the gate lets the post go. The checks are in `write-guard-generated.js`, which `scripts/extension/build-write-guard.mjs` generates from `neural-interface/lib/browser-write-guard.js` and which is injected with `content.js`. No new permission. | Update and reload the extension (Settings → Browser). Until then, an automation's click on X is still refused (409 `quoteGuard`), and other clicks are not checked in the page for paid controls. With protection on, SynaBun refuses navigation to an ads or billing address with any version. |
| 1.9.0 | The fixed reader `x.compose_state`: `browser_x_compose_state` works in this browser, with the same script SynaBun's own browser runs (`neural-interface/lib/x-compose-state.js`, merged into the readers by `scripts/extension/build-browser-readers.mjs`). It also carries 1.8.1's readers of X's new layout (1.8.1 was never published) and the corrected post count of untagged Explore trends. In the same SynaBun release the server refuses an automation's click and Enter press on X in this browser, with any extension version, because those clicks never passed the X publish gate. No new permission. | Update and reload the extension (Settings → Browser). Until then `browser_x_compose_state` answers `EXTENSION_RELOAD_REQUIRED` and reads nothing. Automations that post on X run in SynaBun's own browser. |
| 1.8.0 | `browser_session` `front` with `raise`: when the agent's tab, once selected, still reads hidden (its window minimized or covered), the extension restores and focuses that window (`chrome.windows.update`) and waits for the page. Without `raise`, `front` is 1.7.0's. SynaBun uses it by itself for an agent's own WhatsApp Web tab before its actions, because WhatsApp draws only one message row in a hidden page: Edge or Chrome may come forward for WhatsApp, and for no other site. Full control only. No new permission. | Update and reload the extension (Settings → Browser). Until then `front` with `raise` answers `EXTENSION_RELOAD_REQUIRED`, and the WhatsApp rule only selects the tab and says when the page stayed hidden. |
| 1.7.0 | `browser_session` `front`: an agent can make its own tab the selected tab of its window, so a page that draws nothing in the background (WhatsApp Web) is shown. Only `chrome.tabs.update(tab, { active: true })`: the window is never focused, raised, restored or moved to another Space, and a page in a minimized or covered window answers `TAB_NOT_VISIBLE`. Full control only. No new permission. | Update and reload the extension (Settings → Browser). Until then `front` answers `EXTENSION_RELOAD_REQUIRED` and changes nothing. |
| 1.6.0 | Reports whether the browser lets it use user scripts (it asks `chrome.userScripts`, never runs a script in a tab) and which Chromium browser it runs in, so Settings can say **Allow user scripts**, **Browser update needed** or **Ready in <Browser>** from evidence. Pairs from a SynaBun setup tab that was already open when the extension was loaded (one tab: the one in view, else the one used last). No new permission. | Reload the extension. Settings shows the next step, if any. Until SynaBun itself is restarted after its update, Settings says **Connected** and cannot check user scripts yet. |
| 1.5.0 | Fixed page readers: `browser_content` text and Markdown with paging, a paged snapshot with whole paragraphs, the site extractors and YouTube Studio's channel lookup, `browser_wait` `domcontentloaded`. A new tab opens in a minimized window of its own when the browser has no window, and a refusal says what the browser said. Uploaded files get their real type (`video/mp4`, `image/png`, …). No new permission. | Reload the extension. **Allow User Scripts** is not needed for any of this. |
| 1.4.0 | `browser_evaluate` through user scripts and the `load` and `networkidle` waits. Permissions `userScripts` and `webRequest`. | Reload the extension; turn on **Allow User Scripts** only for page scripts. |

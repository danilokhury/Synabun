// ═══════════════════════════════════════════
// SynaBun — Desktop (computer use) guard defaults for Windows
// ═══════════════════════════════════════════
//
// The Windows counterpart of the guard lists in config.js. An app is named by
// its executable's file name, lower-cased ("notepad.exe"): that is what the
// helper reports as `bundleId`, so every rule field and every tool keeps the
// name it has on macOS. A UWP / packaged app is its own executable
// ("systemsettings.exe", "calculatorapp.exe"), never ApplicationFrameHost.
//
// What Windows already takes care of, and these lists therefore do not repeat:
// a window that runs as administrator (Registry Editor, Task Manager for an
// administrator, an elevated console) cannot be driven by a normal process at
// all (UIPI). The helper says so itself (PROTECTED_WINDOW, rule
// `elevated-window`), whatever these lists hold.
//
// The localized titles below (pt) were written from memory on a Mac and are NOT
// verified on a Windows installation in that language; the English ones are the
// names Windows 10 and 11 ship.

export const WINDOWS_BROWSER_EXES = Object.freeze([
  'chrome.exe', 'msedge.exe', 'firefox.exe', 'brave.exe', 'opera.exe', 'vivaldi.exe', 'chromium.exe', 'arc.exe',
  'iexplore.exe', 'librewolf.exe', 'waterfox.exe', 'zen.exe', 'thorium.exe', 'duckduckgo.exe',
]);

export const WINDOWS_TERMINAL_EXES = Object.freeze([
  'windowsterminal.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe', 'powershell_ise.exe', 'conhost.exe', 'openconsole.exe',
  'wsl.exe', 'wslhost.exe', 'bash.exe', 'mintty.exe', 'wezterm-gui.exe', 'alacritty.exe', 'hyper.exe', 'tabby.exe',
  'warp.exe', 'kitty.exe', 'conemu.exe', 'conemu64.exe', 'rio.exe',
]);

export const WINDOWS_PASSWORD_MANAGER_EXES = Object.freeze([
  '1password.exe', 'bitwarden.exe', 'keepassxc.exe', 'keepass.exe', 'lastpass.exe', 'enpass.exe', 'keeperpasswordmanager.exe',
  'protonpass.exe', 'dashlane.exe', 'nordpass.exe', 'roboform.exe',
]);

/** The Settings window says "Settings" whatever page it shows, so its title cannot tell a privacy page from Bluetooth. */
export const WINDOWS_SETTINGS_TITLES = Object.freeze([
  'Settings', 'Configurações', 'Definições', 'Configuración', 'Paramètres', 'Einstellungen', 'Impostazioni', 'Ayarlar', '設定',
]);

/** Control Panel pages that hold accounts, saved credentials, disk encryption and the firewall (en, pt). */
export const WINDOWS_CONTROL_PANEL_TITLES = Object.freeze([
  'User Accounts', 'Contas de Usuário', 'Contas de Utilizador',
  'Credential Manager', 'Gerenciador de Credenciais', 'Gestor de Credenciais',
  'BitLocker Drive Encryption', 'Criptografia de Unidade de Disco BitLocker',
  'Windows Defender Firewall', 'Firewall do Windows Defender',
  'Windows Security', 'Segurança do Windows',
]);

const REGEX_META = /[.*+?^${}()|[\]\\]/g;
const escapeRe = (text) => String(text).normalize('NFC').replace(REGEX_META, '\\$&').replace(/\s+/g, '\\s');
const wholeTitle = (names) => `^(?:${names.map(escapeRe).join('|')})$`;
const anywhere = (names) => names.map(escapeRe).join('|');

export const WINDOWS_GUARD_DEFAULTS = Object.freeze({
  secureField: true,
  refuseWhenLocked: true,
  moneyWarnings: true,
  blockedApps: [
    {
      id: 'password-managers',
      bundleIds: [...WINDOWS_PASSWORD_MANAGER_EXES],
      nameRe: '1Password|Bitwarden|LastPass|KeePass|Enpass|Keeper|Proton Pass|Dashlane|NordPass|RoboForm',
      reason: 'A password manager',
    },
    {
      id: 'auth-dialogs',
      bundleIds: ['credentialuibroker.exe', 'consent.exe', 'logonui.exe', 'lockapp.exe'],
      reason: 'A Windows sign-in, credential or User Account Control prompt',
    },
    { id: 'windows-security', bundleIds: ['sechealthui.exe'], reason: 'Windows Security (antivirus, firewall and device protection)' },
    {
      id: 'terminals',
      bundleIds: [...WINDOWS_TERMINAL_EXES],
      reason: 'Terminal emulators are off-limits (your other agents run there); use your own shell tool instead',
    },
    // The SynaBun desktop app (packaging/desktop): every window it has is SynaBun's own interface.
    { id: 'synabun-app', bundleIds: ['synabun.exe'], reason: "SynaBun's own interface" },
  ],
  // Arrays replace wholesale (mergeConfig), as on macOS: a saved list drops every rule below.
  protectedWindows: [
    {
      id: 'windows-settings',
      bundleIds: ['systemsettings.exe'],
      titleRe: '.*',
      reason: 'Windows Settings: its window title does not say which page is open, so every page is protected',
    },
    // The same window when its host process could not be told apart from the app inside it.
    {
      id: 'windows-settings-host',
      bundleIds: ['applicationframehost.exe'],
      titleRe: wholeTitle(WINDOWS_SETTINGS_TITLES),
      reason: 'Windows Settings',
    },
    {
      id: 'control-panel-security',
      bundleIds: ['explorer.exe', 'control.exe', 'mmc.exe', 'rundll32.exe', 'netplwiz.exe'],
      titleRe: anywhere(WINDOWS_CONTROL_PANEL_TITLES),
      reason: 'Control Panel pages for accounts, saved credentials, disk encryption and the firewall',
    },
    // Win+R: a command line by another name.
    { id: 'run-dialog', bundleIds: ['explorer.exe'], titleRe: wholeTitle(['Run', 'Executar']), reason: 'The Run dialog is a command line; use your own shell tool instead' },
    {
      id: 'synabun-ui',
      bundleIds: [...WINDOWS_BROWSER_EXES],
      titleRe: 'Neural Memory Interface|SynaBun|SynApp|Neural Interface',
      appNameRe: '^(SynaBun|SynApp|Neural (Memory )?Interface)\\b',
      reason: "SynaBun's own interface",
    },
  ],
  // Web browsers: every action whose target is one is refused. Installed web
  // apps (Chrome / Edge "Install this site as an app") run in the browser's own
  // executable on Windows, so there is no separate list of prefixes.
  browserApps: [...WINDOWS_BROWSER_EXES],
  browserAppPrefixes: [],
});

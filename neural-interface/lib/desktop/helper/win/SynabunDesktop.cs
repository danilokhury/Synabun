// SynaBun desktop helper — the native Windows backend of the Assistant's computer use.
//
// One long-lived process, spawned by lib/desktop/manager.js and compiled on the
// user's PC by lib/desktop/build-win.js with the C# compiler that is part of
// Windows (.NET Framework 4, C# 5 — so no string interpolation, no "?." and no
// expression-bodied members anywhere in this file):
//   csc.exe /nologo /optimize+ /debug- /target:exe /platform:anycpu /codepage:65001
//     /r:UIAutomationClient.dll /r:UIAutomationTypes.dll /r:WindowsBase.dll /r:System.Drawing.dll
//     /lib:<framework>\WPF /out:<exe> SynabunDesktop.cs
//
// It speaks the same protocol as helper/SynabunDesktop.swift (lib/desktop/protocol.js,
// protocol 2): JSON lines over stdio (UTF-8, one object per line), nothing else on stdout.
//   request  {"id":17,"cmd":"click","args":{...}}
//   reply    {"id":17,"ok":true,"result":{...}}
//            {"id":17,"ok":false,"error":{"code":"SECURE_FIELD","message":"...","details":{...}}}
//   event    {"event":"ready"|"user_input"|"emergency_stop"|"screen_lock"|
//                     "displays_changed"|"permissions_changed"|"log", ...}   (no id)
//
// Actions run strictly serially in arrival order on one thread. abort, panic,
// permissions, session_state, cursor and shutdown bypass that queue and are
// answered from the stdin thread immediately.
//
// Coordinates: the process is per-monitor DPI aware (v2), so every point it
// receives or returns is a PHYSICAL PIXEL of the virtual screen — origin at the
// top-left of the primary display, y grows down, other displays may have
// negative origins. That is the shape of the macOS helper's global display
// points, and the service maps screenshot pixels to it the same way. A display
// reports scale 1 (its unit is the pixel) and dpiScale for the Windows factor.
//
// What a macOS word means here (the tools keep one vocabulary):
//   bundleId   the executable's file name, lower-cased ("notepad.exe"); a
//              packaged (UWP) app is its own executable, not ApplicationFrameHost
//   roles      UI Automation control types, reported under their macOS
//              accessibility names (AXButton, AXTextField, AXWindow …); `native`
//              keeps the UI Automation name
//   AX tree    the UI Automation control view, through System.Windows.Automation
//
// Safety model (the helper is the last line of defence, so it re-checks
// everything right before it posts input):
//   - no interactive desktop (a service, session 0) → NOT_TRUSTED for everything.
//   - refuseWhenLocked: a locked or disconnected session refuses every action
//     (SCREEN_LOCKED). While User Account Control or Ctrl+Alt+Del owns the screen
//     (the secure desktop) every action and capture is PROTECTED_WINDOW
//     (details.secureDesktop): nothing can see or drive that desktop, by design.
//   - blocked apps / protected windows are evaluated on the probed target
//     (pointer actions) or the focused element + foreground window (keyboard),
//     with the rules of protocol.js matchGuard.
//   - a window of a process at a higher integrity level (run as administrator)
//     is PROTECTED_WINDOW, rule "elevated-window": Windows silently drops
//     synthetic input and UI Automation calls aimed at it (UIPI), so the helper
//     refuses instead of pretending.
//   - typing / printable keys / paste / set_value never target a password field
//     (UI Automation IsPassword, or an edit control with ES_PASSWORD). The value
//     of a password field is never read.
//   - every synthetic event carries dwExtraInfo "SYNB", so the low-level hooks
//     can tell the user's input from ours. While the monitor is armed, an
//     unstamped Escape or a flick into the top-left corner of the primary
//     display emits `emergency_stop`, aborts the action in flight, releases held
//     input and LATCHES: input / AX / app actions then fail with INTERRUPTED
//     (details.latched) until the next `configure`.
//
// Known limits (also in docs/computer-use.md): the hooks do not see input while
// an administrator window has the keyboard (a fallback on GetLastInputInfo
// still reports the user as active between actions); Ctrl+Alt+Del and Win+L
// cannot be sent by software; `verify` on ax_action is not implemented
// (ready.features.axVerify is false, so press by intent stays off).
//
// Lifetime: exits (after releasing anything it holds) on `shutdown` or when
// stdin closes, which is what happens when its parent dies.
//
// Flags: --version prints {"version","protocol"}; --self-test runs the pure
// checks (JSON, key combos, fit math, scroll, text chunking, guard matching,
// absolute pointer coordinates, role mapping, which window an accessibility
// snapshot reads) with no screen access, exit 0/1.
// SYNABUN_PURE builds only that pure part (it runs under any .NET, which is how
// the self-test is run on a machine that is not Windows).

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
#if !SYNABUN_PURE
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Windows.Automation;
using Microsoft.Win32;
#endif

namespace SynabunDesktop
{
    using JObj = System.Collections.Generic.Dictionary<string, object>;
    using JArr = System.Collections.Generic.List<object>;

    // ── Errors ───────────────────────────────────────────────────────────────

    public sealed class HelperError : Exception
    {
        public readonly string Code;
        public readonly JObj Details;
        public HelperError(string code, string message) : base(message) { Code = code; Details = null; }
        public HelperError(string code, string message, JObj details) : base(message) { Code = code; Details = details; }
        public HelperError Adding(string key, object value)
        {
            JObj d = Details == null ? new JObj() : new JObj(Details);
            d[key] = value;
            return new HelperError(Code, Message, d);
        }
    }

    // ── JSON (no dependency: objects are Dictionary<string,object>, arrays List<object>) ──

    public static class Json
    {
        public static string Write(object value)
        {
            StringBuilder sb = new StringBuilder(256);
            WriteValue(sb, value);
            return sb.ToString();
        }

        static void WriteValue(StringBuilder sb, object v)
        {
            if (v == null) { sb.Append("null"); return; }
            string s = v as string;
            if (s != null) { WriteString(sb, s); return; }
            if (v is bool) { sb.Append((bool)v ? "true" : "false"); return; }
            if (v is int) { sb.Append(((int)v).ToString(CultureInfo.InvariantCulture)); return; }
            if (v is long) { sb.Append(((long)v).ToString(CultureInfo.InvariantCulture)); return; }
            if (v is uint) { sb.Append(((uint)v).ToString(CultureInfo.InvariantCulture)); return; }
            if (v is double || v is float)
            {
                double d = Convert.ToDouble(v, CultureInfo.InvariantCulture);
                if (double.IsNaN(d) || double.IsInfinity(d)) { sb.Append("null"); return; }
                if (d == Math.Floor(d) && Math.Abs(d) < 1e15) { sb.Append(((long)d).ToString(CultureInfo.InvariantCulture)); return; }
                sb.Append(d.ToString("R", CultureInfo.InvariantCulture));
                return;
            }
            JObj o = v as JObj;
            if (o != null)
            {
                sb.Append('{');
                bool first = true;
                foreach (KeyValuePair<string, object> kv in o)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    WriteString(sb, kv.Key);
                    sb.Append(':');
                    WriteValue(sb, kv.Value);
                }
                sb.Append('}');
                return;
            }
            System.Collections.IEnumerable list = v as System.Collections.IEnumerable;
            if (list != null)
            {
                sb.Append('[');
                bool first = true;
                foreach (object item in list)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    WriteValue(sb, item);
                }
                sb.Append(']');
                return;
            }
            WriteString(sb, Convert.ToString(v, CultureInfo.InvariantCulture));
        }

        static void WriteString(StringBuilder sb, string s)
        {
            sb.Append('"');
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    default:
                        // Control characters, the two line separators JSON lines must never carry raw,
                        // and a surrogate without its pair (it could not be encoded as UTF-8).
                        bool lone = (char.IsHighSurrogate(c) && !(i + 1 < s.Length && char.IsLowSurrogate(s[i + 1])))
                            || (char.IsLowSurrogate(c) && !(i > 0 && char.IsHighSurrogate(s[i - 1])));
                        if (c < 0x20 || c == 0x2028 || c == 0x2029 || lone) sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        else sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
        }

        public static object Parse(string text)
        {
            int i = 0;
            object v = ReadValue(text, ref i);
            SkipWs(text, ref i);
            if (i != text.Length) throw new FormatException("trailing characters after JSON value");
            return v;
        }

        static void SkipWs(string t, ref int i)
        {
            while (i < t.Length && (t[i] == ' ' || t[i] == '\t' || t[i] == '\n' || t[i] == '\r')) i++;
        }

        static object ReadValue(string t, ref int i)
        {
            SkipWs(t, ref i);
            if (i >= t.Length) throw new FormatException("unexpected end of JSON");
            char c = t[i];
            if (c == '{')
            {
                i++;
                JObj o = new JObj();
                SkipWs(t, ref i);
                if (i < t.Length && t[i] == '}') { i++; return o; }
                while (true)
                {
                    SkipWs(t, ref i);
                    if (i >= t.Length || t[i] != '"') throw new FormatException("expected a string key");
                    string key = ReadString(t, ref i);
                    SkipWs(t, ref i);
                    if (i >= t.Length || t[i] != ':') throw new FormatException("expected ':'");
                    i++;
                    o[key] = ReadValue(t, ref i);
                    SkipWs(t, ref i);
                    if (i < t.Length && t[i] == ',') { i++; continue; }
                    if (i < t.Length && t[i] == '}') { i++; return o; }
                    throw new FormatException("expected ',' or '}'");
                }
            }
            if (c == '[')
            {
                i++;
                JArr a = new JArr();
                SkipWs(t, ref i);
                if (i < t.Length && t[i] == ']') { i++; return a; }
                while (true)
                {
                    a.Add(ReadValue(t, ref i));
                    SkipWs(t, ref i);
                    if (i < t.Length && t[i] == ',') { i++; continue; }
                    if (i < t.Length && t[i] == ']') { i++; return a; }
                    throw new FormatException("expected ',' or ']'");
                }
            }
            if (c == '"') return ReadString(t, ref i);
            if (string.CompareOrdinal(t, i, "true", 0, 4) == 0) { i += 4; return true; }
            if (string.CompareOrdinal(t, i, "false", 0, 5) == 0) { i += 5; return false; }
            if (string.CompareOrdinal(t, i, "null", 0, 4) == 0) { i += 4; return null; }
            int start = i;
            while (i < t.Length && (char.IsDigit(t[i]) || t[i] == '-' || t[i] == '+' || t[i] == '.' || t[i] == 'e' || t[i] == 'E')) i++;
            if (i == start) throw new FormatException("unexpected character in JSON");
            return double.Parse(t.Substring(start, i - start), NumberStyles.Float, CultureInfo.InvariantCulture);
        }

        static string ReadString(string t, ref int i)
        {
            i++; // opening quote
            StringBuilder sb = new StringBuilder();
            while (true)
            {
                if (i >= t.Length) throw new FormatException("unterminated string");
                char c = t[i++];
                if (c == '"') return sb.ToString();
                if (c != '\\') { sb.Append(c); continue; }
                if (i >= t.Length) throw new FormatException("unterminated escape");
                char e = t[i++];
                switch (e)
                {
                    case '"': sb.Append('"'); break;
                    case '\\': sb.Append('\\'); break;
                    case '/': sb.Append('/'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'n': sb.Append('\n'); break;
                    case 'r': sb.Append('\r'); break;
                    case 't': sb.Append('\t'); break;
                    case 'u':
                        if (i + 4 > t.Length) throw new FormatException("bad \\u escape");
                        sb.Append((char)int.Parse(t.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                        i += 4;
                        break;
                    default: throw new FormatException("bad escape");
                }
            }
        }
    }

    // ── Arguments ────────────────────────────────────────────────────────────

    public sealed class Args
    {
        public readonly JObj Raw;
        public Args(JObj raw) { Raw = raw ?? new JObj(); }

        public static double? Num(object v)
        {
            if (v is double) { double d = (double)v; return double.IsNaN(d) || double.IsInfinity(d) ? (double?)null : d; }
            if (v is int) return (int)v;
            if (v is long) return (long)v;
            return null;
        }
        public static bool? Bool(object v) { if (v is bool) return (bool)v; return null; }
        public static JObj Dict(object v) { return v as JObj; }

        object Get(string k) { object v; return Raw.TryGetValue(k, out v) ? v : null; }
        public bool Has(string k) { return Get(k) != null; }
        public double? Num(string k) { return Num(Get(k)); }
        public int? Int(string k) { double? d = Num(k); if (d == null) return null; return Pure.ToInt(d.Value); }
        public string Str(string k) { return Get(k) as string; }
        public bool? Bool(string k) { return Bool(Get(k)); }
        public JObj Dict(string k) { return Get(k) as JObj; }
        public JArr Arr(string k) { return Get(k) as JArr; }
        public object Value(string k) { return Get(k); }

        public static void Point(JObj d, string name, out double x, out double y)
        {
            double? px = d == null ? null : Num(At(d, "x"));
            double? py = d == null ? null : Num(At(d, "y"));
            if (px == null || py == null) throw new HelperError("BAD_ARGS", name + " needs numeric x and y (global display points)");
            x = px.Value; y = py.Value;
        }
        public void Point(out double x, out double y) { Point(Raw, "this command", out x, out y); }
        public static object At(JObj d, string k) { object v; return d != null && d.TryGetValue(k, out v) ? v : null; }
    }

    // ── Pure logic (covered by --self-test; no Windows API below this line until the #if) ──

    public struct FitResult { public int W, H; public double Factor; }

    public sealed class KeyCombo
    {
        public List<string> Mods = new List<string>();   // "ctrl" | "alt" | "shift" | "win"
        public int Vk = 0;                                // 0 = modifiers only
        public string KeyName = "";
        public bool IsCharKey = false;
        public bool Extended = false;

        /// Printable input (no modifier other than shift, or AltGr = ctrl+alt) or a paste
        /// (ctrl+v, shift+insert): these must never land in a password field.
        public bool NeedsSecureCheck
        {
            get
            {
                if (Vk == 0) return false;
                bool ctrl = Mods.Contains("ctrl"), alt = Mods.Contains("alt"), win = Mods.Contains("win"), shift = Mods.Contains("shift");
                if (IsCharKey && !win && (ctrl == alt)) return true;          // plain, shift, or AltGr
                if (KeyName == "v" && ctrl && !alt && !win) return true;
                if (KeyName == "insert" && shift && !ctrl && !alt && !win) return true;
                return false;
            }
        }
    }

    public struct ResolvedChar { public int Vk; public bool Shift, Ctrl, Alt; }

    /// Character → the key (and modifier state) that types it on the current layout, or null.
    public delegate ResolvedChar? CharResolver(char ch);

    public struct TypeSegment { public string Text; public int Vk; public int Utf16; }

    public sealed class BlockRule
    {
        public string Id; public List<string> BundleIds = new List<string>(); public List<string> BundlePrefixes = new List<string>();
        public Regex NameRe; public Regex WindowTitleRe; public string Reason = "";
    }
    public sealed class ProtectRule
    {
        public int Index; public string Id; public List<string> BundleIds = new List<string>(); public List<string> BundlePrefixes = new List<string>();
        public Regex TitleRe; public Regex AppNameRe; public string Reason = "";
    }
    public sealed class GuardConfig
    {
        public List<BlockRule> Blocked = new List<BlockRule>();
        public List<ProtectRule> ProtectedWindows = new List<ProtectRule>();
        public bool SecureField = true;
        public bool RefuseWhenLocked = true;
        public GuardConfig Clone()
        {
            GuardConfig g = new GuardConfig();
            g.Blocked = new List<BlockRule>(Blocked); g.ProtectedWindows = new List<ProtectRule>(ProtectedWindows);
            g.SecureField = SecureField; g.RefuseWhenLocked = RefuseWhenLocked;
            return g;
        }
    }

    public sealed class Probe
    {
        public int? Pid; public string BundleId; public string App; public long? WindowId; public string WindowTitle;
        public string Role; public string Subrole; public string Title; public string Desc; public string ValuePreview;
        public bool Secure; public bool? Enabled; public double[] Frame; // x, y, w, h
        public bool Elevated;
        /// false when the element could not be read (hung app, elevated window, no UI Automation).
        public bool Readable = true;

        public JObj ToJson()
        {
            JObj o = new JObj();
            o["pid"] = Pid == null ? null : (object)Pid.Value;
            o["bundleId"] = BundleId; o["app"] = App;
            o["windowId"] = WindowId == null ? null : (object)WindowId.Value;
            o["windowTitle"] = WindowTitle; o["role"] = Role; o["subrole"] = Subrole; o["title"] = Title;
            o["description"] = Desc; o["valuePreview"] = Secure ? null : ValuePreview; o["secure"] = Secure;
            o["enabled"] = Enabled == null ? null : (object)Enabled.Value;
            o["frame"] = Frame == null ? null : (object)Pure.RectJson(Frame[0], Frame[1], Frame[2], Frame[3]);
            if (Elevated) o["elevated"] = true;
            return o;
        }
    }

    /// A top-level window of a process, as the accessibility snapshot sees it when it picks one.
    public sealed class WindowDesc
    {
        public long Hwnd; public string Title; public string ClassName; public uint Style; public uint ExStyle;
        public int X, Y, W, H; public bool IsForeground; public bool Minimized;
    }

    /// The window a snapshot reads, how it was picked ("foreground" | "largest" | "requested"),
    /// and the process's other top-level windows, front to back.
    public sealed class WindowChoice
    {
        public WindowDesc Chosen; public string How; public List<WindowDesc> Others = new List<WindowDesc>();
    }

    public struct DisplayInfo
    {
        public long Id; public bool Main; public int X, Y, W, H; public int Dpi; public string Name;
    }

    public static class Pure
    {
        public const string HELPER_VERSION = "1.0.0";
        public const int PROTOCOL_VERSION = 2;
        /// "SYNB" — stamped into dwExtraInfo of every event this process posts.
        public const long SYNB_STAMP = 0x53594E42;
        public const string ELEVATED_RULE_ID = "elevated-window";
        public const string ELEVATED_RULE_REASON = "it runs as administrator, and Windows does not let a program that is not elevated control it";

        public static int ClampInt(int v, int lo, int hi) { return Math.Max(lo, Math.Min(hi, v)); }
        public static double ClampDouble(double v, double lo, double hi) { return Math.Max(lo, Math.Min(hi, v)); }
        /// JSON number → int without overflowing on absurd values. Halves round away from zero.
        public static int ToInt(double d)
        {
            if (double.IsNaN(d) || double.IsInfinity(d)) return 0;
            return (int)ClampDouble(Math.Round(d, MidpointRounding.AwayFromZero), -2000000000.0, 2000000000.0);
        }

        public static JObj RectJson(double x, double y, double w, double h)
        {
            JObj o = new JObj(); o["x"] = x; o["y"] = y; o["w"] = w; o["h"] = h; return o;
        }
        public static JObj PointJson(double x, double y) { JObj o = new JObj(); o["x"] = x; o["y"] = y; return o; }

        /// Output size for a W×H area fitted into fitW × fitH: f = min(fitW/W, fitH/H, scale);
        /// image = round(W·f) × round(H·f). Never upscales. Same math as protocol.js fitImageSize;
        /// here scale is 1 (the unit is already the native pixel).
        public static FitResult FitSize(double w, double h, double fitW, double fitH, double scale)
        {
            FitResult r = new FitResult();
            if (!(w > 0) || !(h > 0)) return r;
            double s = scale > 0 ? scale : 1;
            double fw = fitW > 0 ? fitW : w * s;
            double fh = fitH > 0 ? fitH : h * s;
            double f = Math.Max(1e-6, Math.Min(Math.Min(fw / w, fh / h), s));
            r.W = Math.Max(1, (int)Math.Round(w * f, MidpointRounding.AwayFromZero));
            r.H = Math.Max(1, (int)Math.Round(h * f, MidpointRounding.AwayFromZero));
            r.Factor = f;
            return r;
        }

        /// Protocol: dy > 0 scrolls DOWN, dx > 0 scrolls RIGHT, in lines. A wheel notch is 120
        /// and scrolls `wheelLines` lines (the user's setting, 3 by default), so a line is
        /// 120 / wheelLines. The vertical wheel is positive for UP, the horizontal for RIGHT.
        public static void WheelDeltas(int dx, int dy, int wheelLines, out int vertical, out int horizontal)
        {
            int lines = wheelLines > 0 && wheelLines <= 100 ? wheelLines : 3;
            vertical = -(int)Math.Round(ClampInt(dy, -1000, 1000) * 120.0 / lines, MidpointRounding.AwayFromZero);
            horizontal = (int)Math.Round(ClampInt(dx, -1000, 1000) * 120.0 / lines, MidpointRounding.AwayFromZero);
        }

        /// SendInput's absolute pointer coordinate (0..65535 across the virtual screen) for the
        /// pixel `target` on an axis that starts at `origin` and is `size` pixels long. The
        /// smallest value that maps back to that pixel whether Windows truncates or rounds.
        public static int AbsoluteCoord(int target, int origin, int size)
        {
            if (size <= 1) return 0;
            long k = ClampInt(target - origin, 0, size - 1);
            long v = (k * 65536 + size - 1) / size; // ceil(k * 65536 / size)
            return (int)Math.Min(65535, v);
        }

        // ── key combos ──
        // Modifier names (guards.js comboModifiers, win32): cmd is Ctrl — a model that writes the
        // macOS shortcut gets the Windows one it meant — and the Windows key is asked for by name.
        public static string ParseModifier(string s)
        {
            switch (s.ToLowerInvariant())
            {
                case "cmd": case "command": case "ctrl": case "control": return "ctrl";
                case "win": case "windows": case "super": case "meta": return "win";
                case "shift": return "shift";
                case "alt": case "option": case "opt": return "alt";
                default: return null;
            }
        }

        public static int ModifierVk(string mod)
        {
            switch (mod)
            {
                case "ctrl": return 0xA2;  // VK_LCONTROL
                case "alt": return 0xA4;   // VK_LMENU
                case "shift": return 0xA0; // VK_LSHIFT
                case "win": return 0x5B;   // VK_LWIN
                default: return 0;
            }
        }

        /// xdotool-style key names → virtual-key codes (layout independent keys).
        public static readonly Dictionary<string, int> NAMED_KEYS = new Dictionary<string, int>
        {
            { "return", 0x0D }, { "enter", 0x0D }, { "kp_enter", 0x0D }, { "tab", 0x09 }, { "escape", 0x1B }, { "esc", 0x1B },
            { "backspace", 0x08 }, { "delete", 0x2E }, { "forwarddelete", 0x2E },
            { "up", 0x26 }, { "down", 0x28 }, { "left", 0x25 }, { "right", 0x27 },
            { "home", 0x24 }, { "end", 0x23 }, { "page_up", 0x21 }, { "pageup", 0x21 }, { "prior", 0x21 },
            { "page_down", 0x22 }, { "pagedown", 0x22 }, { "next", 0x22 }, { "help", 0x2F }, { "insert", 0x2D },
            { "printscreen", 0x2C }, { "print", 0x2C }, { "pause", 0x13 }, { "capslock", 0x14 }, { "numlock", 0x90 },
            { "scrolllock", 0x91 }, { "menu", 0x5D }, { "apps", 0x5D },
            { "f1", 0x70 }, { "f2", 0x71 }, { "f3", 0x72 }, { "f4", 0x73 }, { "f5", 0x74 }, { "f6", 0x75 }, { "f7", 0x76 },
            { "f8", 0x77 }, { "f9", 0x78 }, { "f10", 0x79 }, { "f11", 0x7A }, { "f12", 0x7B }, { "f13", 0x7C }, { "f14", 0x7D },
            { "f15", 0x7E }, { "f16", 0x7F }, { "f17", 0x80 }, { "f18", 0x81 }, { "f19", 0x82 }, { "f20", 0x83 },
            { "f21", 0x84 }, { "f22", 0x85 }, { "f23", 0x86 }, { "f24", 0x87 },
        };

        /// Keys that need KEYEVENTF_EXTENDEDKEY: without it shift+arrow is read as a numeric-pad arrow.
        public static bool IsExtendedVk(int vk, string name)
        {
            if (name == "kp_enter") return true;
            switch (vk)
            {
                case 0x21: case 0x22: case 0x23: case 0x24: case 0x25: case 0x26: case 0x27: case 0x28: // navigation
                case 0x2D: case 0x2E: case 0x2C: case 0x5B: case 0x5C: case 0x5D: case 0x90: case 0xA3: case 0xA5:
                    return true;
                default: return false;
            }
        }

        /// xdotool keysym names that stand for a character.
        public static readonly Dictionary<string, char> KEYSYM_CHARS = new Dictionary<string, char>
        {
            { "space", ' ' }, { "minus", '-' }, { "equal", '=' }, { "plus", '+' }, { "underscore", '_' }, { "comma", ',' },
            { "period", '.' }, { "slash", '/' }, { "backslash", '\\' }, { "semicolon", ';' }, { "colon", ':' },
            { "apostrophe", '\'' }, { "quoteright", '\'' }, { "quotedbl", '"' }, { "grave", '`' }, { "quoteleft", '`' },
            { "asciitilde", '~' }, { "bracketleft", '[' }, { "bracketright", ']' }, { "braceleft", '{' }, { "braceright", '}' },
            { "parenleft", '(' }, { "parenright", ')' }, { "less", '<' }, { "greater", '>' }, { "question", '?' },
            { "exclam", '!' }, { "at", '@' }, { "numbersign", '#' }, { "dollar", '$' }, { "percent", '%' },
            { "asciicircum", '^' }, { "ampersand", '&' }, { "asterisk", '*' }, { "bar", '|' },
        };

        /// US positions — the fallback when the current layout cannot produce a character
        /// (a shortcut on a non-Latin layout resolves through the US position).
        static readonly Dictionary<char, int> US_KEYS = new Dictionary<char, int>
        {
            { ' ', 0x20 }, { ';', 0xBA }, { '=', 0xBB }, { ',', 0xBC }, { '-', 0xBD }, { '.', 0xBE }, { '/', 0xBF }, { '`', 0xC0 },
            { '[', 0xDB }, { '\\', 0xDC }, { ']', 0xDD }, { '\'', 0xDE },
        };
        static readonly Dictionary<char, char> US_SHIFTED = new Dictionary<char, char>
        {
            { '!', '1' }, { '@', '2' }, { '#', '3' }, { '$', '4' }, { '%', '5' }, { '^', '6' }, { '&', '7' }, { '*', '8' }, { '(', '9' },
            { ')', '0' }, { '_', '-' }, { '+', '=' }, { '{', '[' }, { '}', ']' }, { '|', '\\' }, { ':', ';' }, { '"', '\'' }, { '<', ',' },
            { '>', '.' }, { '?', '/' }, { '~', '`' },
        };

        public static ResolvedChar? UsFallback(char ch)
        {
            ResolvedChar r = new ResolvedChar();
            char lower = char.ToLowerInvariant(ch);
            if (lower >= 'a' && lower <= 'z') { r.Vk = 0x41 + (lower - 'a'); r.Shift = lower != ch; return r; }
            if (ch >= '0' && ch <= '9') { r.Vk = 0x30 + (ch - '0'); return r; }
            int vk;
            if (US_KEYS.TryGetValue(ch, out vk)) { r.Vk = vk; return r; }
            char baseCh;
            if (US_SHIFTED.TryGetValue(ch, out baseCh))
            {
                if (baseCh >= '0' && baseCh <= '9') { r.Vk = 0x30 + (baseCh - '0'); r.Shift = true; return r; }
                if (US_KEYS.TryGetValue(baseCh, out vk)) { r.Vk = vk; r.Shift = true; return r; }
            }
            return null;
        }

        /// "ctrl+shift+t", "Return", "ctrl+alt+Delete", "ctrl++", "shift" (modifier only).
        /// An uppercase single letter implies shift ("ctrl+T" == "ctrl+shift+t").
        public static KeyCombo ParseCombo(string raw, CharResolver layout)
        {
            string s = (raw ?? "").Trim();
            if (s.Length == 0) throw new HelperError("BAD_ARGS", "empty key combo");
            List<string> tokens = new List<string>();
            if (s == "+") tokens.Add("+");
            else if (s.EndsWith("++", StringComparison.Ordinal)) { tokens.AddRange(s.Substring(0, s.Length - 2).Split('+')); tokens.Add("+"); }
            else tokens.AddRange(s.Split('+'));
            for (int i = 0; i < tokens.Count; i++)
            {
                tokens[i] = tokens[i].Trim();
                if (tokens[i].Length == 0) throw new HelperError("BAD_ARGS", "malformed key combo '" + raw + "'");
            }
            KeyCombo combo = new KeyCombo();
            for (int i = 0; i < tokens.Count; i++)
            {
                string token = tokens[i];
                bool last = i == tokens.Count - 1;
                string lower = token.ToLowerInvariant();
                if (lower == "fn" || lower == "function")
                    throw new HelperError("UNSUPPORTED", "fn is not a key Windows can send: it never leaves the keyboard. Name the key it produces instead (for example \"F5\" or \"page_up\").");
                string mod = ParseModifier(token);
                if (mod != null) { if (!combo.Mods.Contains(mod)) combo.Mods.Add(mod); continue; }
                if (!last) throw new HelperError("BAD_ARGS", "unknown modifier '" + token + "' in '" + raw + "'");
                int vk;
                if (NAMED_KEYS.TryGetValue(lower, out vk))
                {
                    combo.Vk = vk; combo.KeyName = lower; combo.Extended = IsExtendedVk(vk, lower);
                    continue;
                }
                char? ch = null;
                char sym;
                if (KEYSYM_CHARS.TryGetValue(lower, out sym)) ch = sym;
                else if (token.Length == 1) ch = token[0];
                if (ch == null) throw new HelperError("BAD_ARGS", "unknown key '" + token + "' in '" + raw + "'");
                ResolvedChar? r = layout == null ? null : layout(ch.Value);
                // A key that needs AltGr on this layout cannot carry a shortcut: use its US position.
                if (r == null || ((r.Value.Ctrl || r.Value.Alt) && combo.Mods.Count > 0)) r = UsFallback(ch.Value) ?? r;
                if (r == null) throw new HelperError("BAD_ARGS", "no key produces '" + ch.Value + "' on the current keyboard layout");
                combo.Vk = r.Value.Vk; combo.IsCharKey = true; combo.KeyName = ch.Value.ToString().ToLowerInvariant();
                if (r.Value.Shift && !combo.Mods.Contains("shift")) combo.Mods.Add("shift");
                if (r.Value.Ctrl && !combo.Mods.Contains("ctrl")) combo.Mods.Add("ctrl");
                if (r.Value.Alt && !combo.Mods.Contains("alt")) combo.Mods.Add("alt");
            }
            RefuseSystemCombo(combo, raw);
            return combo;
        }

        /// Two combinations software cannot (and must not) produce: say so instead of sending keys that do nothing.
        public static void RefuseSystemCombo(KeyCombo c, string raw)
        {
            bool ctrl = c.Mods.Contains("ctrl"), alt = c.Mods.Contains("alt"), win = c.Mods.Contains("win");
            if (ctrl && alt && c.Vk == 0x2E)
                throw new HelperError("UNSUPPORTED", "'" + raw + "': Ctrl+Alt+Del is handled by Windows itself and cannot be sent by a program.");
            if (win && c.KeyName == "l" && !ctrl && !alt)
                throw new HelperError("UNSUPPORTED", "'" + raw + "': Win+L locks the computer, which would end computer use; it is not sent.");
        }

        /// Newlines become Return and tabs become Tab key presses; everything else is grouped
        /// into chunks of at most `chunk` (≤ 20) UTF-16 units without splitting a text element.
        public static List<TypeSegment> SegmentText(string text, int chunk)
        {
            int limit = ClampInt(chunk, 1, 20);
            List<TypeSegment> list = new List<TypeSegment>();
            StringBuilder buf = new StringBuilder();
            string s = text ?? "";
            int i = 0;
            while (i < s.Length)
            {
                char c = s[i];
                // Line ends are handled here, not left to the text-element rules: whether "\r\n" is
                // one element or two differs between .NET versions, and it must be one Return.
                if (c == '\r' || c == '\n')
                {
                    int units = c == '\r' && i + 1 < s.Length && s[i + 1] == '\n' ? 2 : 1;
                    Flush(list, buf);
                    TypeSegment k = new TypeSegment(); k.Vk = 0x0D; k.Utf16 = units; list.Add(k);
                    i += units;
                    continue;
                }
                if (c == '\t')
                {
                    Flush(list, buf);
                    TypeSegment k = new TypeSegment(); k.Vk = 0x09; k.Utf16 = 1; list.Add(k);
                    i++;
                    continue;
                }
                string el = StringInfo.GetNextTextElement(s, i);
                if (el.Length == 0) el = c.ToString();
                // A text element never swallows a line end or a tab that follows it.
                int cut = el.IndexOfAny(new char[] { '\r', '\n', '\t' });
                if (cut > 0) el = el.Substring(0, cut);
                if (buf.Length + el.Length > limit) Flush(list, buf);
                buf.Append(el);
                i += el.Length;
            }
            Flush(list, buf);
            return list;
        }
        static void Flush(List<TypeSegment> list, StringBuilder buf)
        {
            if (buf.Length == 0) return;
            TypeSegment t = new TypeSegment(); t.Text = buf.ToString(); t.Utf16 = buf.Length; list.Add(t);
            buf.Length = 0;
        }

        // ── text ──
        public static string Nfc(string s) { return s == null ? null : s.Normalize(NormalizationForm.FormC); }

        /// The first `limit` text elements (user-perceived characters), the unit protocol.js clips in.
        public static string Clip(string s, int limit)
        {
            if (s == null) return null;
            if (s.Length <= limit) return s;
            StringInfo info = new StringInfo(s);
            return info.LengthInTextElements <= limit ? s : info.SubstringByTextElements(0, limit);
        }

        /// Whitespace runs (newlines included) collapsed to one space; null when blank.
        public static string CleanLabel(string s)
        {
            if (s == null) return null;
            StringBuilder sb = new StringBuilder(s.Length);
            bool space = false;
            foreach (char c in s)
            {
                if (char.IsWhiteSpace(c) || c == '\u00A0') { space = sb.Length > 0; continue; }
                if (space) { sb.Append(' '); space = false; }
                sb.Append(c);
            }
            return sb.Length == 0 ? null : sb.ToString();
        }

        // ── guard rules (same semantics as protocol.js matchGuard) ──
        static readonly Regex BUNDLE_PREFIX_PATTERN = new Regex("^[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+\\.$");

        /// Guard patterns are compiled case-insensitively, in NFC. An empty pattern means "absent".
        /// A match is bounded in time: a pattern that backtracks without end counts as no match.
        public static Regex CompileRegex(object pattern, string field)
        {
            string p = pattern as string;
            if (string.IsNullOrEmpty(p))
            {
                if (pattern != null && !(pattern is string)) throw new HelperError("BAD_ARGS", field + " must be a string", Fields("field", field));
                return null;
            }
            try { return new Regex(Nfc(p), RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(250)); }
            catch (ArgumentException) { throw new HelperError("BAD_ARGS", field + " is not a valid regular expression", Fields("field", field, "pattern", p)); }
        }

        public static bool ReMatch(Regex re, string s)
        {
            try { return re.IsMatch(s); } catch (RegexMatchTimeoutException) { return false; }
        }

        public static JObj Fields(params object[] kv)
        {
            JObj o = new JObj();
            for (int i = 0; i + 1 < kv.Length; i += 2) o[(string)kv[i]] = kv[i + 1];
            return o;
        }

        static List<string> Strings(object v)
        {
            List<string> list = new List<string>();
            JArr a = v as JArr;
            if (a != null) foreach (object item in a) { string s = item as string; if (s != null) list.Add(s); }
            return list;
        }

        static List<string> ParsePrefixes(object v, string field)
        {
            if (v == null) return new List<string>();
            JArr a = v as JArr;
            if (a == null) throw new HelperError("BAD_ARGS", field + " must be an array", Fields("field", field));
            List<string> list = new List<string>();
            for (int i = 0; i < a.Count; i++)
            {
                string s = a[i] as string;
                if (s == null || !BUNDLE_PREFIX_PATTERN.IsMatch(s))
                    throw new HelperError("BAD_ARGS", field + "[" + i + "] must be a dotted bundle id prefix ending in \".\"", Fields("field", field + "[" + i + "]"));
                list.Add(s);
            }
            return list;
        }

        public static void ParseGuard(JObj d, GuardConfig g)
        {
            object blocked = Args.At(d, "blockedApps");
            if (blocked != null)
            {
                JArr arr = blocked as JArr;
                if (arr == null) throw new HelperError("BAD_ARGS", "guard.blockedApps must be an array");
                List<BlockRule> rules = new List<BlockRule>();
                for (int i = 0; i < arr.Count; i++)
                {
                    string field = "guard.blockedApps[" + i + "]";
                    JObj r = arr[i] as JObj;
                    if (r == null) throw new HelperError("BAD_ARGS", field + " must be an object");
                    BlockRule rule = new BlockRule();
                    rule.Id = (Args.At(r, "id") as string) ?? ("rule" + i);
                    rule.BundleIds = Strings(Args.At(r, "bundleIds"));
                    rule.BundlePrefixes = ParsePrefixes(Args.At(r, "bundlePrefixes"), field + ".bundlePrefixes");
                    rule.NameRe = CompileRegex(Args.At(r, "nameRe"), field + ".nameRe");
                    rule.WindowTitleRe = CompileRegex(Args.At(r, "windowTitleRe"), field + ".windowTitleRe");
                    rule.Reason = (Args.At(r, "reason") as string) ?? "";
                    rules.Add(rule);
                }
                g.Blocked = rules;
            }
            object prot = Args.At(d, "protectedWindows");
            if (prot != null)
            {
                JArr arr = prot as JArr;
                if (arr == null) throw new HelperError("BAD_ARGS", "guard.protectedWindows must be an array");
                List<ProtectRule> rules = new List<ProtectRule>();
                for (int i = 0; i < arr.Count; i++)
                {
                    string field = "guard.protectedWindows[" + i + "]";
                    JObj r = arr[i] as JObj;
                    if (r == null) throw new HelperError("BAD_ARGS", field + " must be an object");
                    ProtectRule rule = new ProtectRule();
                    rule.Index = i;
                    rule.Id = Args.At(r, "id") as string;
                    rule.BundleIds = Strings(Args.At(r, "bundleIds"));
                    rule.BundlePrefixes = ParsePrefixes(Args.At(r, "bundlePrefixes"), field + ".bundlePrefixes");
                    rule.TitleRe = CompileRegex(Args.At(r, "titleRe"), field + ".titleRe");
                    rule.AppNameRe = CompileRegex(Args.At(r, "appNameRe"), field + ".appNameRe");
                    if (rule.TitleRe == null && rule.AppNameRe == null) throw new HelperError("BAD_ARGS", field + ".titleRe (or appNameRe) is required");
                    rule.Reason = (Args.At(r, "reason") as string) ?? "";
                    rules.Add(rule);
                }
                g.ProtectedWindows = rules;
            }
            bool? b = Args.Bool(Args.At(d, "secureField")); if (b != null) g.SecureField = b.Value;
            b = Args.Bool(Args.At(d, "refuseWhenLocked")); if (b != null) g.RefuseWhenLocked = b.Value;
        }

        static bool SameId(string a, string b) { return string.Equals(a, b, StringComparison.OrdinalIgnoreCase); }
        static bool HasPrefix(string id, List<string> prefixes)
        {
            foreach (string p in prefixes) if (p.Length > 0 && id.StartsWith(p, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }
        static bool ListHas(List<string> ids, string id) { foreach (string x in ids) if (SameId(x, id)) return true; return false; }

        /// Blocked app, then protected window, then the built-in elevated-window rule. null = allowed.
        public static HelperError MatchGuard(Probe p, GuardConfig g, string context)
        {
            string appName = Nfc(p.App);
            string title = Nfc(p.WindowTitle);
            foreach (BlockRule r in g.Blocked)
            {
                string why = null;
                if (p.BundleId != null && ListHas(r.BundleIds, p.BundleId)) why = "bundleId";
                else if (p.BundleId != null && HasPrefix(p.BundleId, r.BundlePrefixes)) why = "bundlePrefix";
                else if (r.NameRe != null && appName != null && ReMatch(r.NameRe, appName)) why = "name";
                else if (r.WindowTitleRe != null && title != null && ReMatch(r.WindowTitleRe, title)) why = "windowTitle";
                if (why != null)
                {
                    string who = p.App ?? p.BundleId ?? "this app";
                    return new HelperError("BLOCKED_APP", who + " is blocked for computer use" + (r.Reason.Length == 0 ? "" : " (" + r.Reason + ")"),
                        Fields("probe", p.ToJson(), "rule", Fields("id", r.Id, "reason", r.Reason, "matched", why), "context", context));
                }
            }
            foreach (ProtectRule r in g.ProtectedWindows)
            {
                bool scoped = r.BundleIds.Count > 0 || r.BundlePrefixes.Count > 0;
                bool appOk = !scoped || (p.BundleId != null && (ListHas(r.BundleIds, p.BundleId) || HasPrefix(p.BundleId, r.BundlePrefixes)));
                if (!appOk) continue;
                string why = null;
                if (r.TitleRe != null && title != null && ReMatch(r.TitleRe, title)) why = "title";
                else if (r.AppNameRe != null && appName != null && ReMatch(r.AppNameRe, appName)) why = "appName";
                if (why != null)
                {
                    string what = why == "title" ? "the window \"" + (p.WindowTitle ?? "") + "\"" : (p.App ?? "this app") + " (every window)";
                    return new HelperError("PROTECTED_WINDOW", what + " is protected" + (r.Reason.Length == 0 ? "" : " (" + r.Reason + ")"),
                        Fields("probe", p.ToJson(), "rule", Fields("index", r.Index, "id", r.Id, "reason", r.Reason, "matched", why), "context", context));
                }
            }
            if (p.Elevated)
            {
                string what = !string.IsNullOrEmpty(p.WindowTitle) ? "the window \"" + p.WindowTitle + "\"" : (p.App ?? "this app");
                return new HelperError("PROTECTED_WINDOW", what + " is protected (" + ELEVATED_RULE_REASON + ")",
                    Fields("probe", p.ToJson(), "rule", Fields("index", -1, "id", ELEVATED_RULE_ID, "reason", ELEVATED_RULE_REASON, "matched", "integrity"), "context", context));
            }
            return null;
        }

        /// Names and executable names only — never URLs, paths or anything a shell would expand.
        public static void ValidateAppToken(string s, string field)
        {
            bool bad = string.IsNullOrEmpty(s) || s.Length > 200 || s.Contains("://") || s.Contains("/") || s.Contains("\\") || s.Contains(":")
                || s.Contains("..") || s.StartsWith("~", StringComparison.Ordinal) || s.IndexOfAny(new char[] { '"', '<', '>', '|', '*', '?', '%' }) >= 0;
            if (!bad) foreach (char c in s) if (char.IsControl(c)) { bad = true; break; }
            if (bad) throw new HelperError("BAD_ARGS", field + " must be an app name or an executable name, not a URL or path");
        }

        // ── displays ──
        /// Primary display first, then left-to-right / top-to-bottom.
        public static List<DisplayInfo> SortDisplays(List<DisplayInfo> all)
        {
            List<DisplayInfo> list = new List<DisplayInfo>(all);
            list.Sort(delegate(DisplayInfo a, DisplayInfo b)
            {
                if (a.Main != b.Main) return a.Main ? -1 : 1;
                if (a.X != b.X) return a.X < b.X ? -1 : 1;
                return a.Y.CompareTo(b.Y);
            });
            return list;
        }

        public static int DisplayAt(List<DisplayInfo> list, double x, double y)
        {
            for (int i = 0; i < list.Count; i++)
            {
                DisplayInfo d = list[i];
                if (x >= d.X && y >= d.Y && x < d.X + d.W && y < d.Y + d.H) return i;
            }
            return -1;
        }

        public static JArr DisplaysJson(List<DisplayInfo> sorted)
        {
            JArr arr = new JArr();
            for (int i = 0; i < sorted.Count; i++)
            {
                DisplayInfo d = sorted[i];
                JObj o = new JObj();
                o["id"] = d.Id; o["index"] = i; o["main"] = d.Main;
                o["bounds"] = RectJson(d.X, d.Y, d.W, d.H);
                o["pixel"] = Fields("w", d.W, "h", d.H);
                // The unit of every coordinate here is the physical pixel, so pixel = bounds × 1.
                o["scale"] = 1; o["dpi"] = d.Dpi; o["dpiScale"] = Math.Round(d.Dpi / 96.0, 4);
                o["asleep"] = false; o["name"] = d.Name;
                arr.Add(o);
            }
            return arr;
        }

        // ── UI Automation control type → the accessibility role the tools speak ──
        // Keyed by ControlType.ProgrammaticName without its "ControlType." prefix.
        public static readonly Dictionary<string, string> ROLE_OF_CONTROL = new Dictionary<string, string>
        {
            { "Button", "AXButton" }, { "CheckBox", "AXCheckBox" }, { "RadioButton", "AXRadioButton" }, { "Edit", "AXTextField" },
            { "Document", "AXTextArea" }, { "ComboBox", "AXComboBox" }, { "Hyperlink", "AXLink" }, { "MenuItem", "AXMenuItem" },
            { "MenuBar", "AXMenuBar" }, { "Menu", "AXMenu" }, { "List", "AXList" }, { "ListItem", "AXRow" }, { "Tree", "AXOutline" },
            { "TreeItem", "AXRow" }, { "DataGrid", "AXTable" }, { "Table", "AXTable" }, { "DataItem", "AXRow" }, { "Tab", "AXTabGroup" },
            { "TabItem", "AXTab" }, { "Slider", "AXSlider" }, { "Spinner", "AXIncrementor" }, { "ProgressBar", "AXProgressIndicator" },
            { "ScrollBar", "AXScrollBar" }, { "Text", "AXStaticText" }, { "Image", "AXImage" }, { "Group", "AXGroup" },
            { "Pane", "AXGroup" }, { "ToolBar", "AXToolbar" }, { "StatusBar", "AXGroup" }, { "TitleBar", "AXGroup" },
            { "Window", "AXWindow" }, { "Header", "AXGroup" }, { "HeaderItem", "AXButton" }, { "SplitButton", "AXMenuButton" },
            { "Thumb", "AXValueIndicator" }, { "ToolTip", "AXHelpTag" }, { "Calendar", "AXGroup" }, { "Separator", "AXSplitter" },
            { "Custom", "AXGroup" },
        };

        public static string RoleOf(string controlType)
        {
            string name = controlType ?? "";
            if (name.StartsWith("ControlType.", StringComparison.Ordinal)) name = name.Substring(12);
            string role;
            return ROLE_OF_CONTROL.TryGetValue(name, out role) ? role : "AXUnknown";
        }

        public static string NativeName(string controlType)
        {
            string name = controlType ?? "";
            return name.StartsWith("ControlType.", StringComparison.Ordinal) ? name.Substring(12) : name;
        }

        /// The caption buttons of a window (AutomationId Close / Minimize / Maximize / Restore under a
        /// title bar) get the macOS subroles, so the rules above treat them as window chrome.
        public static string CaptionSubrole(string role, string automationId, bool inTitleBar)
        {
            if (role != "AXButton" || !inTitleBar || automationId == null) return null;
            switch (automationId.ToLowerInvariant())
            {
                case "close": return "AXCloseButton";
                case "minimize": return "AXMinimizeButton";
                case "maximize": case "restore": return "AXZoomButton";
                default: return null;
            }
        }

        public static readonly HashSet<string> INTERACTIVE_ROLES = new HashSet<string>
        {
            "AXButton", "AXCheckBox", "AXRadioButton", "AXTextField", "AXTextArea", "AXComboBox", "AXPopUpButton", "AXMenuButton",
            "AXSlider", "AXLink", "AXMenuItem", "AXMenuBarItem", "AXDisclosureTriangle", "AXIncrementor", "AXRow", "AXTab", "AXSearchField",
        };
        public static readonly HashSet<string> TEXT_ROLES = new HashSet<string> { "AXTextField", "AXTextArea", "AXComboBox", "AXSearchField" };
        /// Labelled containers name the `group` of everything below them.
        public static readonly HashSet<string> GROUP_ROLES = new HashSet<string>
        {
            "AXGroup", "AXToolbar", "AXSheet", "AXTabGroup", "AXSplitGroup", "AXScrollArea", "AXOutline", "AXTable", "AXList", "AXRadioGroup", "AXPopover", "AXMenu",
        };
        public static readonly HashSet<string> BARE_GROUP_ROLES = new HashSet<string> { "AXToolbar", "AXSheet", "AXPopover", "AXMenu" };

        /// "<role> <label>" (role without AX, lower-cased; ≤ 60) for a labelled container, the bare
        /// role for an unlabelled toolbar / menu, else what was inherited. A window is never a group.
        public static string GroupForChildren(string role, string title, string inherited)
        {
            if (role == null || !GROUP_ROLES.Contains(role)) return inherited;
            string name = role.Substring(2).ToLowerInvariant();
            string label = CleanLabel(title);
            if (label != null) return Clip(name + " " + label, 60);
            return BARE_GROUP_ROLES.Contains(role) ? name : inherited;
        }

        public static string IntegrityName(int rid)
        {
            if (rid < 0) return "unknown";
            if (rid >= 0x4000) return "system";
            if (rid >= 0x3000) return "high";
            if (rid >= 0x2000) return "medium";
            if (rid >= 0x1000) return "low";
            return "untrusted";
        }

        /// A target is out of reach when its integrity level is above ours, or cannot be read at all.
        public static bool IsElevatedOver(int targetRid, int selfRid)
        {
            if (selfRid < 0) return false;          // our own level is unknown: nothing to compare with
            if (targetRid < 0) return true;         // the target would not even say: treat it as above us
            return targetRid > selfRid;
        }

        // ── Which window an accessibility snapshot reads ──

        public const uint WS_POPUP = 0x80000000, WS_CAPTION = 0x00C00000, WS_THICKFRAME = 0x00040000, WS_EX_TOOLWINDOW = 0x00000080;

        /// Window classes of transient surfaces: menus, drop-down lists, tooltips, XAML / WinUI
        /// popups and flyouts (PopupHost, Xaml_WindowedPopupClass, Microsoft.UI.Content.PopupWindowSiteBridge).
        public static bool IsPopupClass(string cls)
        {
            if (string.IsNullOrEmpty(cls)) return false;
            if (cls == "#32768" || cls == "ComboLBox" || cls == "SysShadow") return true;
            string l = cls.ToLowerInvariant();
            return l.Contains("popup") || l.Contains("dropdown") || l.Contains("tooltip") || l.Contains("flyout");
        }

        /// A popup is not an app window: a tool window, a popup's class (or a window titled
        /// "PopupHost"), or WS_POPUP with neither a caption nor a sizing border. A dialog has a caption,
        /// a borderless app window that can be resized has a sizing border: both are windows.
        public static bool IsPopupWindow(WindowDesc d)
        {
            if ((d.ExStyle & WS_EX_TOOLWINDOW) != 0) return true;
            if (IsPopupClass(d.ClassName)) return true;
            if (d.Title != null && string.Equals(d.Title.Trim(), "PopupHost", StringComparison.OrdinalIgnoreCase)) return true;
            return (d.Style & WS_POPUP) != 0 && (d.Style & WS_CAPTION) != WS_CAPTION && (d.Style & WS_THICKFRAME) == 0;
        }

        public static string WindowKind(WindowDesc d) { return IsPopupWindow(d) ? "popup" : "window"; }

        /// The surfaces a snapshot of a window reads besides the window itself: an open classic menu or
        /// drop-down list of the same process. They close as soon as anything else is clicked, so one
        /// that is open is the one being used. Every other window (a XAML popup or flyout, a tooltip,
        /// a dialog) is left out and listed in otherWindows instead.
        public static bool IsOpenMenuClass(string cls)
        {
            if (string.IsNullOrEmpty(cls)) return false;
            return cls == "#32768" || cls == "ComboLBox" || cls.IndexOf("DropDown", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        /// requested ≠ 0: that window ("requested"). Otherwise the foreground window when it is one of
        /// these and an app window ("foreground"), else the largest app window that is not minimized,
        /// else the largest minimized one, else the largest popup ("largest"). Chosen is null when
        /// nothing fits. Others keeps the order of `windows` (front to back).
        public static WindowChoice ChooseWindow(List<WindowDesc> windows, long requested)
        {
            WindowChoice c = new WindowChoice();
            WindowDesc pick = null;
            if (requested != 0)
            {
                foreach (WindowDesc d in windows) if (d.Hwnd == requested) { pick = d; break; }
                c.How = "requested";
            }
            else
            {
                foreach (WindowDesc d in windows) if (d.IsForeground && !IsPopupWindow(d) && d.W > 0 && d.H > 0) { pick = d; break; }
                if (pick != null) c.How = "foreground";
                else
                {
                    pick = Largest(windows, true);
                    if (pick == null) pick = Largest(windows, false);
                    c.How = pick == null ? null : "largest";
                }
            }
            c.Chosen = pick;
            foreach (WindowDesc d in windows) if (pick == null || d.Hwnd != pick.Hwnd) c.Others.Add(d);
            return c;
        }

        static WindowDesc Largest(List<WindowDesc> windows, bool appWindowsOnly)
        {
            WindowDesc best = null;
            double bestArea = -1;
            foreach (WindowDesc d in windows)
            {
                if (d.W <= 0 || d.H <= 0) continue;
                if (appWindowsOnly && IsPopupWindow(d)) continue;
                double area = (double)d.W * d.H;
                if (best == null || (best.Minimized && !d.Minimized) || (best.Minimized == d.Minimized && area > bestArea)) { best = d; bestArea = area; }
            }
            return best;
        }

        /// The reply's "window": the chosen window ("id" is the older name of "windowId").
        public static JObj ChosenWindowJson(WindowDesc d, string how)
        {
            return Fields("id", d.Hwnd, "windowId", d.Hwnd, "title", Clip(d.Title ?? "", 1000), "chosen", how);
        }

        /// The reply's "otherWindows": at most `limit` of the process's other top-level windows.
        public static JArr OtherWindowsJson(List<WindowDesc> others, int limit)
        {
            JArr list = new JArr();
            foreach (WindowDesc d in others)
            {
                if (list.Count >= limit) break;
                list.Add(Fields("windowId", d.Hwnd, "title", Clip(d.Title ?? "", 200), "kind", WindowKind(d)));
            }
            return list;
        }
    }

    // ── Self-test (no screen access) ─────────────────────────────────────────

    public static class SelfTest
    {
        static int failures = 0;
        static int checks = 0;

        static void Check(bool ok, string what)
        {
            checks++;
            if (ok) return;
            failures++;
            Console.Error.WriteLine("self-test FAILED: " + what);
        }

        static string Code(Action a)
        {
            try { a(); return null; } catch (HelperError e) { return e.Code; }
        }

        static ResolvedChar? Abnt2(char ch)
        {
            // A slice of the Brazilian ABNT2 layout: "/" is AltGr+Q, "?" is AltGr+W, ";" has its own key.
            ResolvedChar r = new ResolvedChar();
            if (ch == '/') { r.Vk = 0x51; r.Ctrl = true; r.Alt = true; return r; }
            if (ch == 'ç') { r.Vk = 0xBA; return r; }
            if (ch == 's') { r.Vk = 0x53; return r; }
            if (ch == 'S') { r.Vk = 0x53; r.Shift = true; return r; }
            return null;
        }

        static WindowDesc Win(long hwnd, string title, string cls, uint style, uint exStyle, int w, int h, bool foreground)
        {
            WindowDesc d = new WindowDesc();
            d.Hwnd = hwnd; d.Title = title; d.ClassName = cls; d.Style = style; d.ExStyle = exStyle; d.W = w; d.H = h; d.IsForeground = foreground;
            return d;
        }

        public static int Run()
        {
            // JSON round trip, including what a pt-BR desktop puts in window titles.
            string text = "{\"id\":7,\"cmd\":\"type\",\"args\":{\"text\":\"Olá, ação — 😀\\n\\u00e7\",\"n\":-1.5,\"ok\":true,\"none\":null,\"list\":[1,2,{\"a\":\"b\"}]}}";
            JObj o = Json.Parse(text) as JObj;
            Check(o != null && (double)o["id"] == 7, "json: object and number");
            JObj a = (JObj)o["args"];
            Check((string)a["text"] == "Olá, ação — 😀\nç", "json: unicode string and escapes");
            Check((double)a["n"] == -1.5 && (bool)a["ok"] && a["none"] == null && ((JArr)a["list"]).Count == 3, "json: scalars and arrays");
            string back = Json.Write(o);
            JObj again = Json.Parse(back) as JObj;
            Check((string)((JObj)again["args"])["text"] == "Olá, ação — 😀\nç", "json: write then parse keeps text");
            Check(Json.Write(Pure.Fields("a", 1, "b", 2.5, "c", "x\u2028y", "d", double.NaN)) == "{\"a\":1,\"b\":2.5,\"c\":\"x\\u2028y\",\"d\":null}", "json: writer formats");
            Check(!back.Contains("\n"), "json: one line");
            bool badJson = false;
            try { Json.Parse("{\"a\":}"); } catch (FormatException) { badJson = true; }
            Check(badJson, "json: a bad document is a format error");

            // Fit math (protocol.js fitImageSize with scale 1).
            FitResult f = Pure.FitSize(2560, 1440, 1280, 800, 1);
            Check(f.W == 1280 && f.H == 720, "fit: 2560x1440 into 1280x800");
            f = Pure.FitSize(1920, 1080, 1280, 800, 1);
            Check(f.W == 1280 && f.H == 720, "fit: 1920x1080");
            f = Pure.FitSize(800, 600, 1280, 800, 1);
            Check(f.W == 800 && f.H == 600 && f.Factor == 1, "fit: never upscales");
            f = Pure.FitSize(3840, 2160, 1366, 768, 1);
            Check(f.W == 1365 && f.H == 768, "fit: 4K into the Codex box");
            f = Pure.FitSize(1080, 1920, 1280, 800, 1);
            Check(f.W == 450 && f.H == 800, "fit: a portrait display");

            // Scroll: lines → wheel deltas, signs.
            int v, h;
            Pure.WheelDeltas(0, 3, 3, out v, out h); Check(v == -120 && h == 0, "scroll: 3 lines down is one notch towards the user");
            Pure.WheelDeltas(0, -3, 3, out v, out h); Check(v == 120, "scroll: up is positive");
            Pure.WheelDeltas(2, 0, 3, out v, out h); Check(h == 80 && v == 0, "scroll: right is positive, 40 per line");
            Pure.WheelDeltas(0, 1, 0, out v, out h); Check(v == -40, "scroll: a missing setting counts as 3 lines per notch");
            Pure.WheelDeltas(0, 5, 1, out v, out h); Check(v == -600, "scroll: one line per notch");

            // Absolute pointer coordinates: every pixel of a virtual screen maps back to itself,
            // whether Windows truncates or rounds, with a negative origin and odd sizes.
            int[][] screens = new int[][] { new int[] { 0, 1920 }, new int[] { -1920, 3840 }, new int[] { -2560, 6400 }, new int[] { 0, 1366 }, new int[] { -1080, 4920 }, new int[] { 0, 3 } };
            bool absOk = true;
            foreach (int[] s in screens)
            {
                int origin = s[0], size = s[1];
                for (int px = origin; px < origin + size; px++)
                {
                    int n = Pure.AbsoluteCoord(px, origin, size);
                    long trunc = ((long)n * size) / 65536 + origin;
                    long round = (long)Math.Round((double)n * size / 65536.0, MidpointRounding.AwayFromZero) + origin;
                    if (n < 0 || n > 65535 || trunc != px || round != px) { absOk = false; break; }
                }
            }
            Check(absOk, "absolute coordinates map back to every pixel");
            Check(Pure.AbsoluteCoord(-5000, -1920, 3840) == 0 && Pure.AbsoluteCoord(99999, 0, 1920) <= 65535, "absolute coordinates clamp");

            // Key combos.
            KeyCombo c = Pure.ParseCombo("cmd+s", null);
            Check(c.Mods.Count == 1 && c.Mods[0] == "ctrl" && c.Vk == 0x53 && c.IsCharKey && !c.NeedsSecureCheck, "combo: cmd+s is ctrl+s");
            c = Pure.ParseCombo("ctrl+shift+t", null);
            Check(c.Mods.Contains("ctrl") && c.Mods.Contains("shift") && c.Vk == 0x54, "combo: ctrl+shift+t");
            c = Pure.ParseCombo("ctrl+T", null);
            Check(c.Mods.Contains("shift") && c.Vk == 0x54, "combo: an uppercase letter implies shift");
            c = Pure.ParseCombo("win+d", null);
            Check(c.Mods.Count == 1 && c.Mods[0] == "win" && c.Vk == 0x44, "combo: win is the Windows key");
            c = Pure.ParseCombo("super+e", null);
            Check(c.Mods[0] == "win", "combo: super is the Windows key");
            c = Pure.ParseCombo("Return", null);
            Check(c.Vk == 0x0D && c.Mods.Count == 0 && !c.IsCharKey && !c.Extended, "combo: Return");
            c = Pure.ParseCombo("shift+Down", null);
            Check(c.Vk == 0x28 && c.Extended && c.Mods.Contains("shift"), "combo: arrows are extended keys");
            c = Pure.ParseCombo("alt+F4", null);
            Check(c.Vk == 0x73 && c.Mods[0] == "alt", "combo: alt+F4");
            c = Pure.ParseCombo("ctrl++", null);
            Check(c.Vk == 0xBB && c.Mods.Contains("ctrl") && c.Mods.Contains("shift"), "combo: ctrl++");
            c = Pure.ParseCombo("a", null);
            Check(c.NeedsSecureCheck, "combo: a plain letter is printable");
            c = Pure.ParseCombo("cmd+v", null);
            Check(c.NeedsSecureCheck, "combo: paste needs the password-field check");
            c = Pure.ParseCombo("shift+Insert", null);
            Check(c.NeedsSecureCheck && c.Extended, "combo: shift+insert is a paste too");
            c = Pure.ParseCombo("ctrl+c", null);
            Check(!c.NeedsSecureCheck, "combo: copy is not printable");
            c = Pure.ParseCombo("shift", null);
            Check(c.Vk == 0 && c.Mods.Count == 1, "combo: a modifier on its own");
            c = Pure.ParseCombo("ctrl+s", Abnt2);
            Check(c.Vk == 0x53 && c.Mods.Count == 1, "combo: the layout names the key");
            c = Pure.ParseCombo("slash", Abnt2);
            Check(c.Vk == 0x51 && c.Mods.Contains("ctrl") && c.Mods.Contains("alt") && c.NeedsSecureCheck, "combo: AltGr characters keep their modifiers and count as printable");
            c = Pure.ParseCombo("ctrl+/", Abnt2);
            Check(c.Vk == 0xBF && !c.Mods.Contains("alt"), "combo: a shortcut on an AltGr key uses the US position");
            c = Pure.ParseCombo("ç", Abnt2);
            Check(c.Vk == 0xBA && c.IsCharKey, "combo: a layout-only letter");
            Check(Code(delegate { Pure.ParseCombo("", null); }) == "BAD_ARGS", "combo: empty");
            Check(Code(delegate { Pure.ParseCombo("ctrl+", null); }) == "BAD_ARGS", "combo: malformed");
            Check(Code(delegate { Pure.ParseCombo("hyper+a", null); }) == "BAD_ARGS", "combo: unknown modifier");
            Check(Code(delegate { Pure.ParseCombo("ctrl+nosuchkey", null); }) == "BAD_ARGS", "combo: unknown key");
            Check(Code(delegate { Pure.ParseCombo("ctrl+alt+Delete", null); }) == "UNSUPPORTED", "combo: ctrl+alt+del is refused with a reason");
            Check(Code(delegate { Pure.ParseCombo("win+l", null); }) == "UNSUPPORTED", "combo: win+l is refused with a reason");
            Check(Code(delegate { Pure.ParseCombo("fn+F5", null); }) == "UNSUPPORTED", "combo: fn is refused with a reason");
            Check(Code(delegate { Pure.ParseCombo("é", Abnt2); }) == "BAD_ARGS", "combo: a character no key produces");

            // Text chunking.
            List<TypeSegment> segs = Pure.SegmentText("ação\tfim\r\nx", 20);
            Check(segs.Count == 5 && segs[0].Text == "ação" && segs[1].Vk == 0x09 && segs[2].Text == "fim" && segs[3].Vk == 0x0D && segs[3].Utf16 == 2 && segs[4].Text == "x", "segment: tabs and newlines are keys");
            segs = Pure.SegmentText(new string('a', 45), 20);
            Check(segs.Count == 3 && segs[0].Utf16 == 20 && segs[2].Utf16 == 5, "segment: chunks of 20");
            segs = Pure.SegmentText("😀😀😀", 3);
            Check(segs.Count == 3 && segs[0].Text == "😀", "segment: a surrogate pair is never split");
            int total = 0; foreach (TypeSegment s in Pure.SegmentText("a\nb\tç😀", 4)) total += s.Utf16;
            Check(total == "a\nb\tç😀".Length, "segment: every UTF-16 unit is accounted for");

            // Text helpers.
            Check(Pure.CleanLabel("  Salvar \n como\u00A0  ") == "Salvar como" && Pure.CleanLabel(" \t ") == null, "labels: whitespace collapses");
            Check(Pure.Clip("e\u0301e\u0301e\u0301", 2) == "e\u0301e\u0301" && Pure.Clip("abc", 5) == "abc", "clip: by text element");

            // Guard rules.
            GuardConfig g = new GuardConfig();
            JObj spec = (JObj)Json.Parse("{\"blockedApps\":[{\"id\":\"terminals\",\"bundleIds\":[\"cmd.exe\",\"WindowsTerminal.exe\"],\"reason\":\"terminals\"},"
                + "{\"id\":\"pm\",\"bundleIds\":[],\"nameRe\":\"1Password|Bitwarden\",\"reason\":\"A password manager\"},"
                + "{\"id\":\"web-browsers\",\"bundleIds\":[\"chrome.exe\"],\"bundlePrefixes\":[],\"reason\":\"a web browser\"}],"
                + "\"protectedWindows\":[{\"id\":\"windows-settings\",\"bundleIds\":[\"systemsettings.exe\"],\"titleRe\":\".*\",\"reason\":\"Windows Settings\"},"
                + "{\"id\":\"cp\",\"bundleIds\":[\"explorer.exe\"],\"titleRe\":\"Credential\\\\sManager|Gerenciador\\\\sde\\\\sCredenciais\",\"reason\":\"credentials\"},"
                + "{\"id\":\"ui\",\"bundleIds\":[],\"titleRe\":\"SynaBun\",\"appNameRe\":\"^SynaBun\\\\b\",\"reason\":\"SynaBun\"}],\"secureField\":true,\"refuseWhenLocked\":false}");
            Pure.ParseGuard(spec, g);
            Check(g.Blocked.Count == 3 && g.ProtectedWindows.Count == 3 && g.SecureField && !g.RefuseWhenLocked, "guard: parsed");
            Probe p = new Probe(); p.BundleId = "CMD.EXE"; p.App = "Windows Command Processor";
            HelperError hit = Pure.MatchGuard(p, g, "click");
            Check(hit != null && hit.Code == "BLOCKED_APP" && (string)((JObj)hit.Details["rule"])["matched"] == "bundleId", "guard: an executable is matched without case");
            p = new Probe(); p.BundleId = "x.exe"; p.App = "Bitwarden";
            hit = Pure.MatchGuard(p, g, "key");
            Check(hit != null && hit.Code == "BLOCKED_APP" && (string)((JObj)hit.Details["rule"])["matched"] == "name", "guard: app name pattern");
            p = new Probe(); p.BundleId = "systemsettings.exe"; p.App = "Configurações"; p.WindowTitle = "Configurações";
            hit = Pure.MatchGuard(p, g, "click");
            Check(hit != null && hit.Code == "PROTECTED_WINDOW" && (string)((JObj)hit.Details["rule"])["id"] == "windows-settings", "guard: every Settings window");
            p = new Probe(); p.BundleId = "explorer.exe"; p.App = "Windows Explorer"; p.WindowTitle = "Gerenciador de Credenciais";
            Check(Pure.MatchGuard(p, g, "click") != null, "guard: a localized Control Panel title");
            p.WindowTitle = "Documentos";
            Check(Pure.MatchGuard(p, g, "click") == null, "guard: another Explorer window is allowed");
            p = new Probe(); p.BundleId = "notepad.exe"; p.App = "Bloco de Notas"; p.WindowTitle = "notas.txt";
            Check(Pure.MatchGuard(p, g, "click") == null, "guard: an ordinary app is allowed");
            p.Elevated = true;
            hit = Pure.MatchGuard(p, g, "click");
            Check(hit != null && hit.Code == "PROTECTED_WINDOW" && (string)((JObj)hit.Details["rule"])["id"] == Pure.ELEVATED_RULE_ID
                && (string)((JObj)hit.Details["rule"])["matched"] == "integrity" && hit.Message.Contains("administrator"), "guard: an elevated window is protected");
            p = new Probe(); p.BundleId = "cmd.exe"; p.Elevated = true;
            Check(Pure.MatchGuard(p, g, "click").Code == "BLOCKED_APP", "guard: a blocked app keeps its own answer when it is elevated too");
            p = new Probe(); p.BundleId = "chrome.exe"; p.App = "Google Chrome"; p.WindowTitle = "SynaBun";
            Check(Pure.MatchGuard(p, g, "click").Code == "BLOCKED_APP", "guard: browsers are refused as browsers");
            p = new Probe(); p.BundleId = "other.exe"; p.App = "SynaBun"; p.WindowTitle = "Restarting";
            hit = Pure.MatchGuard(p, g, "click");
            Check(hit != null && (string)((JObj)hit.Details["rule"])["matched"] == "appName", "guard: app name protects every window");
            Check(Code(delegate { Pure.ParseGuard((JObj)Json.Parse("{\"blockedApps\":[{\"nameRe\":\"(\"}]}"), new GuardConfig()); }) == "BAD_ARGS", "guard: a bad pattern is refused");
            Check(Code(delegate { Pure.ParseGuard((JObj)Json.Parse("{\"protectedWindows\":[{\"bundleIds\":[\"a.exe\"]}]}"), new GuardConfig()); }) == "BAD_ARGS", "guard: a protected rule needs a pattern");
            Check(Code(delegate { Pure.ParseGuard((JObj)Json.Parse("{\"blockedApps\":[{\"bundlePrefixes\":[\"nodot\"]}]}"), new GuardConfig()); }) == "BAD_ARGS", "guard: a bad prefix is refused");

            // App tokens.
            Check(Code(delegate { Pure.ValidateAppToken("notepad.exe", "bundleId"); }) == null && Code(delegate { Pure.ValidateAppToken("Bloco de Notas", "name"); }) == null, "app token: names pass");
            foreach (string bad in new string[] { "https://x.test", "C:\\Windows\\notepad.exe", "..\\x", "a/b", "calc.exe\" & del", "", "shell:AppsFolder", "%TEMP%", "a\nb" })
            {
                string value = bad;
                Check(Code(delegate { Pure.ValidateAppToken(value, "name"); }) == "BAD_ARGS", "app token: '" + bad + "' is refused");
            }

            // Displays: ordering, hit testing, mixed DPI and a negative origin.
            List<DisplayInfo> ds = new List<DisplayInfo>();
            DisplayInfo d1 = new DisplayInfo(); d1.Id = 2; d1.X = 2560; d1.Y = 0; d1.W = 1920; d1.H = 1080; d1.Dpi = 96; d1.Name = "DISPLAY2"; ds.Add(d1);
            DisplayInfo d2 = new DisplayInfo(); d2.Id = 3; d2.X = -1920; d2.Y = -200; d2.W = 1920; d2.H = 1200; d2.Dpi = 120; d2.Name = "DISPLAY3"; ds.Add(d2);
            DisplayInfo d3 = new DisplayInfo(); d3.Id = 1; d3.Main = true; d3.X = 0; d3.Y = 0; d3.W = 2560; d3.H = 1440; d3.Dpi = 144; d3.Name = "DISPLAY1"; ds.Add(d3);
            List<DisplayInfo> sorted = Pure.SortDisplays(ds);
            Check(sorted[0].Main && sorted[1].X == -1920 && sorted[2].X == 2560, "displays: primary first, then left to right");
            Check(Pure.DisplayAt(sorted, -1, -200) == 1 && Pure.DisplayAt(sorted, 0, 0) == 0 && Pure.DisplayAt(sorted, 2560, 1079) == 2 && Pure.DisplayAt(sorted, 2560, 1080) == -1, "displays: hit testing with a negative origin");
            JArr dj = Pure.DisplaysJson(sorted);
            JObj first = (JObj)dj[0];
            Check((double)first["dpiScale"] == 1.5 && (int)first["scale"] == 1 && (int)((JObj)first["pixel"])["w"] == 2560 && (bool)first["main"], "displays: json shape (scale 1, dpiScale 1.5)");
            Check((double)((JObj)dj[1])["dpiScale"] == 1.25 && (double)((JObj)((JObj)dj[1])["bounds"])["x"] == -1920, "displays: a 125% display at a negative origin");

            // Roles.
            Check(Pure.RoleOf("ControlType.Button") == "AXButton" && Pure.RoleOf("ControlType.Edit") == "AXTextField" && Pure.RoleOf("ControlType.TabItem") == "AXTab"
                && Pure.RoleOf("ControlType.Window") == "AXWindow" && Pure.RoleOf("ControlType.Hyperlink") == "AXLink" && Pure.RoleOf("ControlType.SomethingNew") == "AXUnknown", "roles: control types map to the tools' vocabulary");
            Check(Pure.NativeName("ControlType.ListItem") == "ListItem", "roles: the native name");
            Check(Pure.CaptionSubrole("AXButton", "Close", true) == "AXCloseButton" && Pure.CaptionSubrole("AXButton", "Close", false) == null && Pure.CaptionSubrole("AXButton", "Maximize", true) == "AXZoomButton", "roles: caption buttons are window chrome");
            Check(Pure.GroupForChildren("AXToolbar", null, "x") == "toolbar" && Pure.GroupForChildren("AXGroup", "  Fonte ", null) == "group Fonte" && Pure.GroupForChildren("AXGroup", null, "outer") == "outer" && Pure.GroupForChildren("AXWindow", "Title", null) == null, "groups: labelled containers");

            // Integrity levels.
            Check(Pure.IntegrityName(0x2000) == "medium" && Pure.IntegrityName(0x3000) == "high" && Pure.IntegrityName(0x4000) == "system" && Pure.IntegrityName(0x1000) == "low" && Pure.IntegrityName(-1) == "unknown", "integrity: names");
            Check(Pure.IsElevatedOver(0x3000, 0x2000) && !Pure.IsElevatedOver(0x2000, 0x2000) && !Pure.IsElevatedOver(0x2000, 0x3000) && Pure.IsElevatedOver(-1, 0x2000) && !Pure.IsElevatedOver(0x3000, -1), "integrity: who is out of reach");

            // Which window an accessibility snapshot by pid reads (Notepad on Windows 11 with its
            // "Saiba mais" teaching tip open: a PopupHost in front of the main window).
            const uint overlapped = 0x00CF0000; // WS_OVERLAPPEDWINDOW
            WindowDesc tip = Win(0x2001, "PopupHost", "Microsoft.UI.Content.PopupWindowSiteBridge", Pure.WS_POPUP, 0, 320, 120, true);
            WindowDesc notepad = Win(0x1001, "Sem título - Bloco de Notas", "Notepad", overlapped, 0, 1200, 800, false);
            WindowChoice wc = Pure.ChooseWindow(new List<WindowDesc> { tip, notepad }, 0);
            Check(wc.Chosen == notepad && wc.How == "largest", "window choice: a popup in front (even the foreground one) loses to the main window");
            Check(wc.Others.Count == 1 && wc.Others[0] == tip && Pure.WindowKind(wc.Others[0]) == "popup", "window choice: the popup is listed as a popup");
            JArr others = Pure.OtherWindowsJson(wc.Others, 12);
            JObj other0 = (JObj)others[0];
            Check(others.Count == 1 && (long)other0["windowId"] == 0x2001 && (string)other0["kind"] == "popup" && (string)other0["title"] == "PopupHost", "window choice: otherWindows names the popup by its window id");
            Check((string)((JObj)Pure.OtherWindowsJson(new List<WindowDesc> { Win(5, null, "Bare", Pure.WS_POPUP, 0, 10, 10, false) }, 12)[0])["title"] == ""
                && Pure.OtherWindowsJson(new List<WindowDesc> { tip, tip, tip }, 2).Count == 2, "window choice: an untitled window has an empty title, and the list is capped");
            JObj chosenJson = Pure.ChosenWindowJson(wc.Chosen, wc.How);
            Check((long)chosenJson["windowId"] == 0x1001 && (long)chosenJson["id"] == 0x1001 && (string)chosenJson["chosen"] == "largest" && (string)chosenJson["title"] == "Sem título - Bloco de Notas", "window choice: the reply's window");
            WindowDesc front = Win(0x3001, "Notas - Bloco de Notas", "Notepad", overlapped, 0, 600, 400, true);
            wc = Pure.ChooseWindow(new List<WindowDesc> { tip, front, notepad }, 0);
            Check(wc.Chosen == front && wc.How == "foreground" && wc.Others.Count == 2 && wc.Others[0] == tip && wc.Others[1] == notepad, "window choice: the foreground main window wins over a larger one");
            Check(Pure.WindowKind(notepad) == "window", "window choice: another main window is a window");
            wc = Pure.ChooseWindow(new List<WindowDesc> { tip, notepad }, 0x2001);
            Check(wc.Chosen == tip && wc.How == "requested" && wc.Others.Count == 1 && wc.Others[0] == notepad, "window choice: a requested window is read as asked, popup or not");
            wc = Pure.ChooseWindow(new List<WindowDesc> { tip }, 0);
            Check(wc.Chosen == tip && wc.How == "largest" && wc.Others.Count == 0, "window choice: with nothing but a popup, the popup");
            WindowDesc minimized = Win(0x4001, "Grande", "Notepad", overlapped, 0, 1600, 1000, false); minimized.Minimized = true;
            wc = Pure.ChooseWindow(new List<WindowDesc> { minimized, notepad }, 0);
            Check(wc.Chosen == notepad, "window choice: a window on screen before a minimized one");
            Check(Pure.ChooseWindow(new List<WindowDesc>(), 0).Chosen == null && Pure.ChooseWindow(new List<WindowDesc> { notepad }, 0x9999).Chosen == null, "window choice: nothing to read");
            Check(Pure.IsPopupWindow(Win(1, "Fonte", "#32770", Pure.WS_POPUP | Pure.WS_CAPTION, 0, 400, 300, false)) == false, "popup: a dialog has a caption, it is a window");
            Check(Pure.IsPopupWindow(Win(1, "App", "Chrome_WidgetWin_1", Pure.WS_POPUP | Pure.WS_THICKFRAME, 0, 900, 700, false)) == false, "popup: a borderless window that can be resized is a window");
            Check(Pure.IsPopupWindow(Win(1, "Paleta", "Palette", overlapped, Pure.WS_EX_TOOLWINDOW, 200, 300, false)), "popup: a tool window");
            Check(Pure.IsPopupWindow(Win(1, null, "Xaml_WindowedPopupClass", 0, 0, 200, 100, false)) && Pure.IsPopupWindow(Win(1, null, "tooltips_class32", 0, 0, 200, 30, false))
                && Pure.IsPopupWindow(Win(1, "PopupHost", "Unknown", overlapped, 0, 300, 100, false)) && Pure.IsPopupWindow(Win(1, null, "Bare", Pure.WS_POPUP, 0, 300, 100, false)), "popup: popup classes, a PopupHost title, a bare WS_POPUP");
            Check(Pure.IsOpenMenuClass("#32768") && Pure.IsOpenMenuClass("ComboLBox") && !Pure.IsOpenMenuClass("PopupHost") && !Pure.IsOpenMenuClass("#32770") && !Pure.IsOpenMenuClass(null), "snapshot roots: only an open classic menu or drop-down list joins the window");

            // Numbers.
            Check(Pure.ToInt(1e30) == 2000000000 && Pure.ToInt(double.NaN) == 0 && Pure.ToInt(-2.5) == -3 && Pure.ToInt(12.4) == 12, "numbers: clamped conversion");

            JObj report = Pure.Fields("selfTest", failures == 0 ? "ok" : "failed", "checks", checks, "failures", failures, "version", Pure.HELPER_VERSION, "protocol", Pure.PROTOCOL_VERSION);
            Console.Out.WriteLine(Json.Write(report));
            return failures == 0 ? 0 : 1;
        }
    }

#if SYNABUN_PURE
    public static class Program
    {
        public static int Main(string[] argv)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            foreach (string a in argv)
            {
                if (a == "--version") { Console.Out.WriteLine(Json.Write(Pure.Fields("version", Pure.HELPER_VERSION, "protocol", Pure.PROTOCOL_VERSION))); return 0; }
                if (a == "--self-test") return SelfTest.Run();
            }
            Console.Error.WriteLine("this build only runs --self-test and --version");
            return 2;
        }
    }
#else

    // ── Windows API ──────────────────────────────────────────────────────────

    static class Native
    {
        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL, wParamH; }
        [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
            [FieldOffset(0)] public HARDWAREINPUT hi;
        }
        [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION U; }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct MONITORINFOEX
        {
            public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice;
        }
        [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO
        {
            public int cbSize; public uint flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret;
        }
        [StructLayout(LayoutKind.Sequential)] public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public POINT pt; }
        [StructLayout(LayoutKind.Sequential)] public struct KBDLLHOOKSTRUCT { public uint vkCode, scanCode, flags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] public struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData, flags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct OSVERSIONINFOEX
        {
            public int dwOSVersionInfoSize, dwMajorVersion, dwMinorVersion, dwBuildNumber, dwPlatformId;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string szCSDVersion;
            public ushort wServicePackMajor, wServicePackMinor, wSuiteMask; public byte wProductType, wReserved;
        }

        public delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdc, ref RECT rc, IntPtr data);
        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
        public delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);

        public const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
        public const uint MOUSEEVENTF_MOVE = 0x0001, MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004, MOUSEEVENTF_RIGHTDOWN = 0x0008,
            MOUSEEVENTF_RIGHTUP = 0x0010, MOUSEEVENTF_MIDDLEDOWN = 0x0020, MOUSEEVENTF_MIDDLEUP = 0x0040, MOUSEEVENTF_WHEEL = 0x0800,
            MOUSEEVENTF_HWHEEL = 0x1000, MOUSEEVENTF_VIRTUALDESK = 0x4000, MOUSEEVENTF_ABSOLUTE = 0x8000;
        public const uint KEYEVENTF_EXTENDEDKEY = 0x0001, KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;
        public const int SM_XVIRTUALSCREEN = 76, SM_YVIRTUALSCREEN = 77, SM_CXVIRTUALSCREEN = 78, SM_CYVIRTUALSCREEN = 79, SM_SWAPBUTTON = 23;
        public const int WH_KEYBOARD_LL = 13, WH_MOUSE_LL = 14;
        public const int GWL_STYLE = -16, GWL_EXSTYLE = -20;
        public const uint WS_EX_TOOLWINDOW = 0x00000080, ES_PASSWORD = 0x0020;
        public const uint GA_ROOT = 2, GW_OWNER = 4;
        public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9, DWMWA_CLOAKED = 14;
        public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, TOKEN_QUERY = 0x0008;
        public const int TokenIntegrityLevel = 25;
        public const int WTS_CURRENT_SESSION = -1, WTSConnectState = 8, WTSClientProtocolType = 16, WTSSessionInfoEx = 25;
        public const int SW_RESTORE = 9, SW_SHOW = 5;
        public const uint ES_CONTINUOUS = 0x80000000, ES_SYSTEM_REQUIRED = 0x00000001, ES_DISPLAY_REQUIRED = 0x00000002;
        public const uint WM_QUIT = 0x0012;
        /// BitBlt raster operation SRCCOPY | CAPTUREBLT (0x40CC0020); CAPTUREBLT takes layered windows
        /// in too. Graphics.CopyFromScreen cannot be given both: it checks its CopyPixelOperation
        /// argument against the enum and refuses the combined value.
        public const uint SRCCOPY = 0x00CC0020, CAPTUREBLT = 0x40000000;

        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT pt);
        [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc cb, IntPtr data);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFOEX info);
        [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);
        [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int value);
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumWindowsProc cb, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr hWnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder name, int max);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] public static extern int GetWindowLong(IntPtr hWnd, int index);
        [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT pt);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
        [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO info);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
        [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] public static extern int DwmGetWindowRect(IntPtr hwnd, int attr, out RECT value, int size);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScanEx(char ch, IntPtr hkl);
        [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint idThread);
        [DllImport("user32.dll")] public static extern uint MapVirtualKeyEx(uint code, uint mapType, IntPtr hkl);
        [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
        [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool SystemParametersInfo(uint action, uint param, out uint value, uint winIni);
        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetWindowsHookEx(int idHook, HookProc proc, IntPtr hMod, uint threadId);
        [DllImport("user32.dll")] public static extern bool UnhookWindowsHookEx(IntPtr hhk);
        [DllImport("user32.dll")] public static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] public static extern int GetMessage(out MSG msg, IntPtr hWnd, uint min, uint max);
        [DllImport("user32.dll")] public static extern bool TranslateMessage(ref MSG msg);
        [DllImport("user32.dll")] public static extern IntPtr DispatchMessage(ref MSG msg);
        [DllImport("user32.dll")] public static extern bool PostThreadMessage(uint threadId, uint msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr hObj, int index, StringBuilder info, int length, out int needed);
        [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
        [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr GetModuleHandle(string name);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
        [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref int size);
        [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern uint SearchPath(string path, string file, string ext, int len, StringBuilder buffer, IntPtr filePart);
        [DllImport("advapi32.dll", SetLastError = true)] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError = true)] public static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr info, int len, out int retLen);
        [DllImport("advapi32.dll")] public static extern IntPtr GetSidSubAuthority(IntPtr sid, uint n);
        [DllImport("advapi32.dll")] public static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
        [DllImport("wtsapi32.dll", SetLastError = true)] public static extern bool WTSQuerySessionInformation(IntPtr server, int sessionId, int infoClass, out IntPtr buffer, out int bytes);
        [DllImport("wtsapi32.dll")] public static extern void WTSFreeMemory(IntPtr p);
        [DllImport("ntdll.dll")] public static extern int RtlGetVersion(ref OSVERSIONINFOEX v);
        [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);
        [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr hdc);
        [DllImport("gdi32.dll", SetLastError = true)] public static extern bool BitBlt(IntPtr dest, int x, int y, int w, int h, IntPtr src, int srcX, int srcY, uint rop);
    }

    // ── Output ───────────────────────────────────────────────────────────────

    static class Out
    {
        static readonly object gate = new object();
        static Stream stdout;
        static bool broken = false;
        static readonly UTF8Encoding utf8 = new UTF8Encoding(false);

        public static void Init() { stdout = Console.OpenStandardOutput(); }

        /// One JSON object per line, written under a lock so replies from the stdin thread,
        /// the action thread and the event thread never interleave.
        public static void Send(JObj obj)
        {
            byte[] bytes;
            try { bytes = utf8.GetBytes(Json.Write(obj) + "\n"); }
            catch (Exception e) { Stderr("synabun-desktop: dropped an unserializable message: " + e.Message); return; }
            lock (gate)
            {
                if (broken) return;
                try { stdout.Write(bytes, 0, bytes.Length); stdout.Flush(); }
                catch (Exception)
                {
                    broken = true;
                    ThreadPool.QueueUserWorkItem(delegate { Lifecycle.Exit("stdout closed", 0); });
                }
            }
        }

        public static void Stderr(string s)
        {
            try { Console.Error.WriteLine(s); } catch (Exception) { }
        }

        public static void Reply(object id, object result)
        {
            JObj o = new JObj(); o["id"] = id; o["ok"] = true; o["result"] = result;
            Send(o);
        }

        public static void ReplyError(object id, HelperError e)
        {
            JObj err = new JObj(); err["code"] = e.Code; err["message"] = e.Message;
            if (e.Details != null) err["details"] = e.Details;
            JObj o = new JObj(); o["id"] = id; o["ok"] = false; o["error"] = err;
            Send(o);
        }
    }

    /// Events are queued and written by their own thread: the low-level hooks must return at
    /// once (Windows drops a hook that is slow), so they never touch the output pipe.
    static class Events
    {
        static readonly Queue<JObj> queue = new Queue<JObj>();
        static Thread thread;

        public static void Start()
        {
            thread = new Thread(Pump);
            thread.IsBackground = true;
            thread.Name = "synabun-desktop.events";
            thread.Start();
        }

        public static void Emit(string name, JObj fields)
        {
            JObj o = fields == null ? new JObj() : new JObj(fields);
            o["event"] = name;
            lock (queue)
            {
                if (queue.Count > 256) queue.Dequeue(); // a stalled pipe must not grow without end
                queue.Enqueue(o);
                Monitor.Pulse(queue);
            }
        }

        public static void Log(string level, string message)
        {
            Emit("log", Pure.Fields("level", level, "message", message));
        }

        static void Pump()
        {
            while (true)
            {
                JObj next;
                lock (queue)
                {
                    while (queue.Count == 0) Monitor.Wait(queue);
                    next = queue.Dequeue();
                }
                Out.Send(next);
            }
        }
    }

    // ── Configuration ────────────────────────────────────────────────────────

    sealed class MonitorConfig { public bool Armed = false, Esc = true, FailsafeCorner = true; public double CornerSize = 4; }
    sealed class InputConfig { public int TypeChunk = 20; public double TypeDelayMs = 10; public int MoveSteps = 8; }

    static class Config
    {
        static readonly object gate = new object();
        static GuardConfig guard = new GuardConfig();
        static MonitorConfig monitor = new MonitorConfig();
        static InputConfig input = new InputConfig();

        public static GuardConfig Guard { get { lock (gate) return guard; } }
        public static MonitorConfig Monitor { get { lock (gate) return monitor; } }
        public static InputConfig Input { get { lock (gate) return input; } }
        public static void Commit(GuardConfig g, MonitorConfig m, InputConfig i) { lock (gate) { guard = g; monitor = m; input = i; } }
    }

    // ── Displays ─────────────────────────────────────────────────────────────

    static class Displays
    {
        public static string DpiMode = "unaware";

        /// Per-monitor DPI awareness, set before anything asks Windows for a size: from here on
        /// every coordinate is a physical pixel, on every display, whatever its scale.
        public static void MakeDpiAware()
        {
            try { if (Native.SetProcessDpiAwarenessContext(new IntPtr(-4))) { DpiMode = "per-monitor-v2"; return; } } catch (Exception) { }
            try { if (Native.SetProcessDpiAwareness(2) == 0) { DpiMode = "per-monitor"; return; } } catch (Exception) { }
            try { if (Native.SetProcessDPIAware()) { DpiMode = "system"; return; } } catch (Exception) { }
        }

        public static List<DisplayInfo> List()
        {
            List<DisplayInfo> all = new List<DisplayInfo>();
            Native.MonitorEnumProc cb = delegate(IntPtr hMonitor, IntPtr hdc, ref Native.RECT rc, IntPtr data)
            {
                Native.MONITORINFOEX info = new Native.MONITORINFOEX();
                info.cbSize = Marshal.SizeOf(typeof(Native.MONITORINFOEX));
                if (!Native.GetMonitorInfo(hMonitor, ref info)) return true;
                DisplayInfo d = new DisplayInfo();
                d.Id = hMonitor.ToInt64() & 0x7FFFFFFF;
                d.Main = (info.dwFlags & 1) != 0; // MONITORINFOF_PRIMARY
                d.X = info.rcMonitor.Left; d.Y = info.rcMonitor.Top;
                d.W = info.rcMonitor.Right - info.rcMonitor.Left; d.H = info.rcMonitor.Bottom - info.rcMonitor.Top;
                d.Dpi = 96;
                try { uint dx, dy; if (Native.GetDpiForMonitor(hMonitor, 0, out dx, out dy) == 0 && dx > 0) d.Dpi = (int)dx; } catch (Exception) { }
                string dev = info.szDevice ?? "";
                d.Name = dev.StartsWith("\\\\.\\", StringComparison.Ordinal) ? dev.Substring(4) : dev;
                if (d.W > 0 && d.H > 0) all.Add(d);
                return true;
            };
            Native.EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, cb, IntPtr.Zero);
            GC.KeepAlive(cb);
            return Pure.SortDisplays(all);
        }

        public static string Signature(List<DisplayInfo> list)
        {
            StringBuilder sb = new StringBuilder();
            foreach (DisplayInfo d in list) sb.Append(d.Id).Append(':').Append(d.X).Append(',').Append(d.Y).Append(',').Append(d.W).Append(',').Append(d.H).Append(',').Append(d.Dpi).Append(d.Main ? "*" : "").Append(';');
            return sb.ToString();
        }

        public static void VirtualScreen(out int x, out int y, out int w, out int h)
        {
            x = Native.GetSystemMetrics(Native.SM_XVIRTUALSCREEN); y = Native.GetSystemMetrics(Native.SM_YVIRTUALSCREEN);
            w = Native.GetSystemMetrics(Native.SM_CXVIRTUALSCREEN); h = Native.GetSystemMetrics(Native.SM_CYVIRTUALSCREEN);
        }
    }

    // ── Session, integrity, processes ────────────────────────────────────────

    sealed class SessionInfo { public bool Locked, OnConsole = true, SecureDesktop, Remote, Interactive = true; }

    static class Session
    {
        static int selfRid = -2;

        /// Our own integrity level (RID), read once.
        public static int SelfIntegrity()
        {
            if (selfRid == -2) selfRid = IntegrityOf(Process.GetCurrentProcess().Id);
            return selfRid;
        }

        /// The integrity level (RID) of a process, or -1 when Windows will not say.
        public static int IntegrityOf(int pid)
        {
            IntPtr proc = Native.OpenProcess(Native.PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (proc == IntPtr.Zero) return -1;
            IntPtr token = IntPtr.Zero;
            IntPtr buf = IntPtr.Zero;
            try
            {
                if (!Native.OpenProcessToken(proc, Native.TOKEN_QUERY, out token)) return -1;
                int len;
                Native.GetTokenInformation(token, Native.TokenIntegrityLevel, IntPtr.Zero, 0, out len);
                if (len <= 0) return -1;
                buf = Marshal.AllocHGlobal(len);
                if (!Native.GetTokenInformation(token, Native.TokenIntegrityLevel, buf, len, out len)) return -1;
                IntPtr sid = Marshal.ReadIntPtr(buf); // TOKEN_MANDATORY_LABEL.Label.Sid
                int count = Marshal.ReadByte(Native.GetSidSubAuthorityCount(sid));
                if (count < 1) return -1;
                return Marshal.ReadInt32(Native.GetSidSubAuthority(sid, (uint)(count - 1)));
            }
            catch (Exception) { return -1; }
            finally
            {
                if (buf != IntPtr.Zero) Marshal.FreeHGlobal(buf);
                if (token != IntPtr.Zero) Native.CloseHandle(token);
                Native.CloseHandle(proc);
            }
        }

        static bool WtsInt(int infoClass, int offset, out int value)
        {
            value = 0;
            IntPtr buf; int bytes;
            try
            {
                if (!Native.WTSQuerySessionInformation(IntPtr.Zero, Native.WTS_CURRENT_SESSION, infoClass, out buf, out bytes) || buf == IntPtr.Zero) return false;
                try
                {
                    if (bytes < offset + 4 && !(infoClass == Native.WTSClientProtocolType && bytes >= offset + 2)) return false;
                    value = infoClass == Native.WTSClientProtocolType ? Marshal.ReadInt16(buf, offset) : Marshal.ReadInt32(buf, offset);
                    return true;
                }
                finally { Native.WTSFreeMemory(buf); }
            }
            catch (Exception) { return false; }
        }

        /// The name of the desktop that receives input now ("Default" in normal use), or null when
        /// it cannot be opened — which is what a normal process gets while the secure desktop
        /// (lock screen, User Account Control, Ctrl+Alt+Del) is up.
        static string InputDesktopName()
        {
            IntPtr desk = Native.OpenInputDesktop(0, false, 0x0001 /* DESKTOP_READOBJECTS */);
            if (desk == IntPtr.Zero) return null;
            try
            {
                StringBuilder sb = new StringBuilder(128);
                int needed;
                return Native.GetUserObjectInformation(desk, 2 /* UOI_NAME */, sb, sb.Capacity * 2, out needed) ? sb.ToString() : null;
            }
            finally { Native.CloseDesktop(desk); }
        }

        public static SessionInfo Read()
        {
            SessionInfo s = new SessionInfo();
            int sessionId = 0;
            try { sessionId = Process.GetCurrentProcess().SessionId; } catch (Exception) { }
            // Session 0 is where services (and what they start, an SSH shell included) run: no desktop.
            s.Interactive = sessionId != 0 && Environment.UserInteractive;
            int state;
            if (WtsInt(Native.WTSConnectState, 0, out state)) s.OnConsole = state == 0; // WTSActive
            int proto;
            if (WtsInt(Native.WTSClientProtocolType, 0, out proto)) s.Remote = proto == 2; // RDP
            // WTSINFOEX: Level (4) + padding (4) + Level1 { SessionId, SessionState, SessionFlags, … }.
            int flags;
            bool lockKnown = WtsInt(Native.WTSSessionInfoEx, 16, out flags) && (flags == 0 || flags == 1);
            string desktop = s.Interactive ? InputDesktopName() : "Default";
            s.SecureDesktop = desktop == null || !string.Equals(desktop, "Default", StringComparison.OrdinalIgnoreCase);
            // WTS_SESSIONSTATE_LOCK, and only together with the secure desktop: the lock screen lives
            // there, so a session flag read wrongly can never lock computer use out of a normal desktop.
            s.Locked = lockKnown && flags == 0 && s.SecureDesktop;
            return s;
        }

        public static JObj PermissionsJson()
        {
            SessionInfo s = Read();
            int rid = SelfIntegrity();
            JObj o = new JObj();
            // Windows has no grants for these: both say "there is an interactive desktop to see and drive".
            o["screenRecording"] = s.Interactive; o["accessibility"] = s.Interactive; o["postEvents"] = s.Interactive;
            o["inputMonitoring"] = Hooks.Installed;
            o["interactive"] = s.Interactive; o["elevated"] = rid >= 0x3000; o["integrity"] = Pure.IntegrityName(rid);
            o["responsibleApp"] = null;
            return o;
        }

        public static JObj StateJson()
        {
            SessionInfo s = Read();
            JObj o = new JObj();
            o["locked"] = s.Locked; o["onConsole"] = s.OnConsole && s.Interactive; o["secureInput"] = false;
            o["secureDesktop"] = s.SecureDesktop && !s.Locked; o["remote"] = s.Remote;
            o["frontmost"] = Wins.FrontmostJson();
            return o;
        }
    }

    sealed class AppIdentity { public int Pid; public string Exe; public string Name; public string Path; public bool Elevated; }

    static class Apps
    {
        static readonly Dictionary<string, string> nameCache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        public static string PathOf(int pid)
        {
            IntPtr proc = Native.OpenProcess(Native.PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (proc == IntPtr.Zero) return null;
            try
            {
                StringBuilder sb = new StringBuilder(1024);
                int size = sb.Capacity;
                return Native.QueryFullProcessImageName(proc, 0, sb, ref size) ? sb.ToString(0, size) : null;
            }
            finally { Native.CloseHandle(proc); }
        }

        /// The app's display name: the file description of its executable (localized for the
        /// apps Windows ships), else the file name without ".exe".
        public static string DisplayName(string path)
        {
            if (string.IsNullOrEmpty(path)) return null;
            string cached;
            lock (nameCache) if (nameCache.TryGetValue(path, out cached)) return cached;
            string name = null;
            try { name = Pure.CleanLabel(FileVersionInfo.GetVersionInfo(path).FileDescription); } catch (Exception) { }
            if (name == null) name = System.IO.Path.GetFileNameWithoutExtension(path);
            lock (nameCache) nameCache[path] = name;
            return name;
        }

        public static AppIdentity Identify(int pid)
        {
            AppIdentity a = new AppIdentity();
            a.Pid = pid;
            a.Path = PathOf(pid);
            if (a.Path != null)
            {
                a.Exe = System.IO.Path.GetFileName(a.Path).ToLowerInvariant();
                a.Name = DisplayName(a.Path);
            }
            else
            {
                try { using (Process p = Process.GetProcessById(pid)) { a.Exe = (p.ProcessName + ".exe").ToLowerInvariant(); a.Name = p.ProcessName; } } catch (Exception) { }
            }
            a.Elevated = Pure.IsElevatedOver(Session.IntegrityOf(pid), Session.SelfIntegrity());
            return a;
        }
    }

    // ── Windows ──────────────────────────────────────────────────────────────

    sealed class WinInfo
    {
        public IntPtr Hwnd; public int Pid; public string Title; public string Class; public int X, Y, W, H; public bool OnScreen;
    }

    static class Wins
    {
        public static string TitleOf(IntPtr hwnd)
        {
            int len = Native.GetWindowTextLength(hwnd);
            if (len <= 0) return null;
            StringBuilder sb = new StringBuilder(Math.Min(len, 2000) + 2);
            Native.GetWindowText(hwnd, sb, sb.Capacity);
            return sb.Length == 0 ? null : sb.ToString();
        }

        public static string ClassOf(IntPtr hwnd)
        {
            StringBuilder sb = new StringBuilder(256);
            Native.GetClassName(hwnd, sb, sb.Capacity);
            return sb.ToString();
        }

        public static int PidOf(IntPtr hwnd)
        {
            uint pid;
            Native.GetWindowThreadProcessId(hwnd, out pid);
            return (int)pid;
        }

        /// A packaged (UWP) app's window belongs to ApplicationFrameHost; the app itself owns the
        /// CoreWindow inside it. That process is the app.
        public static int RealPid(IntPtr top)
        {
            int pid = PidOf(top);
            if (ClassOf(top) != "ApplicationFrameWindow") return pid;
            int found = 0;
            Native.EnumWindowsProc cb = delegate(IntPtr child, IntPtr l)
            {
                if (ClassOf(child) == "Windows.UI.Core.CoreWindow")
                {
                    int cp = PidOf(child);
                    if (cp != 0 && cp != pid) { found = cp; return false; }
                }
                return true;
            };
            Native.EnumChildWindows(top, cb, IntPtr.Zero);
            GC.KeepAlive(cb);
            return found != 0 ? found : pid;
        }

        public static bool Cloaked(IntPtr hwnd)
        {
            try { int v; return Native.DwmGetWindowAttribute(hwnd, Native.DWMWA_CLOAKED, out v, 4) == 0 && v != 0; } catch (Exception) { return false; }
        }

        public static void Bounds(IntPtr hwnd, out int x, out int y, out int w, out int h)
        {
            Native.RECT r;
            bool ok = false;
            try { ok = Native.DwmGetWindowRect(hwnd, Native.DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(Native.RECT))) == 0 && r.Right > r.Left; }
            catch (Exception) { r = new Native.RECT(); }
            if (!ok) Native.GetWindowRect(hwnd, out r);
            x = r.Left; y = r.Top; w = r.Right - r.Left; h = r.Bottom - r.Top;
        }

        static WinInfo Info(IntPtr hwnd)
        {
            WinInfo w = new WinInfo();
            w.Hwnd = hwnd; w.Pid = RealPid(hwnd); w.Title = TitleOf(hwnd); w.Class = ClassOf(hwnd);
            Bounds(hwnd, out w.X, out w.Y, out w.W, out w.H);
            w.OnScreen = Native.IsWindowVisible(hwnd) && !Native.IsIconic(hwnd) && !Cloaked(hwnd);
            return w;
        }

        /// App windows, front to back: top-level, visible, with a title, not a tool window.
        public static List<WinInfo> List(bool onScreenOnly)
        {
            List<WinInfo> list = new List<WinInfo>();
            Native.EnumWindowsProc cb = delegate(IntPtr hwnd, IntPtr l)
            {
                if (!Native.IsWindowVisible(hwnd)) return true;
                if ((Native.GetWindowLong(hwnd, Native.GWL_EXSTYLE) & Native.WS_EX_TOOLWINDOW) != 0) return true;
                if (Native.GetWindowTextLength(hwnd) <= 0) return true;
                if (Cloaked(hwnd)) return true;
                WinInfo w = Info(hwnd);
                if (w.W <= 0 || w.H <= 0) return true;
                if (onScreenOnly && !w.OnScreen) return true;
                list.Add(w);
                return true;
            };
            Native.EnumWindows(cb, IntPtr.Zero);
            GC.KeepAlive(cb);
            return list;
        }

        public static IntPtr TopLevelAt(int x, int y)
        {
            Native.POINT pt; pt.X = x; pt.Y = y;
            IntPtr hit = Native.WindowFromPoint(pt);
            if (hit == IntPtr.Zero) return IntPtr.Zero;
            IntPtr root = Native.GetAncestor(hit, Native.GA_ROOT);
            return root == IntPtr.Zero ? hit : root;
        }

        public static IntPtr Foreground()
        {
            IntPtr fg = Native.GetForegroundWindow();
            if (fg == IntPtr.Zero) return fg;
            IntPtr root = Native.GetAncestor(fg, Native.GA_ROOT);
            return root == IntPtr.Zero ? fg : root;
        }

        public static object FrontmostJson()
        {
            IntPtr fg = Foreground();
            if (fg == IntPtr.Zero) return null;
            AppIdentity a = Apps.Identify(RealPid(fg));
            return Pure.Fields("pid", a.Pid, "bundleId", a.Exe, "name", a.Name);
        }

        /// The frontmost visible app window of a process (by its real pid), or zero.
        public static IntPtr MainWindowOf(int pid)
        {
            foreach (WinInfo w in List(false)) if (w.Pid == pid) return w.Hwnd;
            return IntPtr.Zero;
        }

        /// The visible top-level windows of a process (by its real pid, or the pid that owns the
        /// window), front to back, as Pure.ChooseWindow reads them. `include` is added when it is
        /// not among them (a window asked for by id that is untitled or of another process).
        public static List<WindowDesc> Describe(int pid, IntPtr include)
        {
            List<WindowDesc> list = new List<WindowDesc>();
            IntPtr fg = Foreground();
            bool seen = false;
            Native.EnumWindowsProc cb = delegate(IntPtr hwnd, IntPtr l)
            {
                bool wanted = hwnd == include;
                if (!wanted)
                {
                    if (!Native.IsWindowVisible(hwnd) || Cloaked(hwnd)) return true;
                    if (PidOf(hwnd) != pid && RealPid(hwnd) != pid) return true;
                }
                WindowDesc d = Desc(hwnd, fg);
                if (!wanted && (d.W <= 0 || d.H <= 0)) return true;
                if (wanted) seen = true;
                list.Add(d);
                return true;
            };
            Native.EnumWindows(cb, IntPtr.Zero);
            GC.KeepAlive(cb);
            if (include != IntPtr.Zero && !seen) list.Insert(0, Desc(include, fg));
            return list;
        }

        static WindowDesc Desc(IntPtr hwnd, IntPtr fg)
        {
            WindowDesc d = new WindowDesc();
            d.Hwnd = hwnd.ToInt64(); d.Title = TitleOf(hwnd); d.ClassName = ClassOf(hwnd);
            d.Style = (uint)Native.GetWindowLong(hwnd, Native.GWL_STYLE);
            d.ExStyle = (uint)Native.GetWindowLong(hwnd, Native.GWL_EXSTYLE);
            Bounds(hwnd, out d.X, out d.Y, out d.W, out d.H);
            d.IsForeground = hwnd == fg;
            d.Minimized = Native.IsIconic(hwnd);
            return d;
        }

        /// Bring a window to the front. Windows only lets the process that received the last
        /// input event take the foreground, so a stamped no-op mouse event comes first.
        public static bool Activate(IntPtr hwnd)
        {
            if (Native.IsIconic(hwnd)) Native.ShowWindow(hwnd, Native.SW_RESTORE);
            if (Foreground() == hwnd) return true;
            Input.NudgeForForeground();
            Native.SetForegroundWindow(hwnd);
            if (Foreground() != hwnd)
            {
                uint dummy;
                uint fgThread = Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out dummy);
                uint me = Native.GetCurrentThreadId();
                bool attached = fgThread != 0 && fgThread != me && Native.AttachThreadInput(me, fgThread, true);
                try { Native.BringWindowToTop(hwnd); Native.SetForegroundWindow(hwnd); }
                finally { if (attached) Native.AttachThreadInput(me, fgThread, false); }
            }
            long deadline = Clock.Ms() + 1000;
            while (Clock.Ms() < deadline && Foreground() != hwnd) Thread.Sleep(40);
            return Foreground() == hwnd;
        }
    }

    static class Clock
    {
        static readonly Stopwatch watch = Stopwatch.StartNew();
        public static long Ms() { return watch.ElapsedMilliseconds; }
        public static double EpochMs() { return Math.Round((DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds); }
    }

    // ── Probes (what an action would hit) ────────────────────────────────────

    static class Probes
    {
        static void FillWindow(Probe p, IntPtr top)
        {
            if (top == IntPtr.Zero) return;
            AppIdentity a = Apps.Identify(Wins.RealPid(top));
            p.Pid = a.Pid; p.BundleId = a.Exe; p.App = a.Name; p.Elevated = a.Elevated;
            p.WindowId = top.ToInt64();
            p.WindowTitle = Wins.TitleOf(top);
        }

        static void FillElement(Probe p, AutomationElement el)
        {
            try
            {
                AutomationElement.AutomationElementInformation c = el.Current;
                string type = c.ControlType == null ? null : c.ControlType.ProgrammaticName;
                p.Role = Pure.RoleOf(type);
                p.Secure = c.IsPassword;
                if (p.Secure) p.Subrole = "AXSecureTextField";
                p.Title = Pure.Clip(c.Name, 200);
                p.Desc = Pure.Clip(Pure.CleanLabel(c.HelpText), 200);
                p.Enabled = c.IsEnabled;
                System.Windows.Rect r = c.BoundingRectangle;
                if (!r.IsEmpty && r.Width > 0) p.Frame = new double[] { r.X, r.Y, r.Width, r.Height };
                if (!p.Secure)
                {
                    object pat;
                    if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) p.ValuePreview = Pure.Clip(((ValuePattern)pat).Current.Value, 80);
                }
            }
            catch (Exception) { p.Readable = false; }
        }

        /// An edit control drawn with ES_PASSWORD is a password field even when UI Automation is silent.
        static bool Win32PasswordFocus(IntPtr foreground)
        {
            try
            {
                uint pid;
                uint thread = Native.GetWindowThreadProcessId(foreground, out pid);
                Native.GUITHREADINFO info = new Native.GUITHREADINFO();
                info.cbSize = Marshal.SizeOf(typeof(Native.GUITHREADINFO));
                if (!Native.GetGUIThreadInfo(thread, ref info) || info.hwndFocus == IntPtr.Zero) return false;
                string cls = Wins.ClassOf(info.hwndFocus);
                if (cls.IndexOf("edit", StringComparison.OrdinalIgnoreCase) < 0) return false;
                return (Native.GetWindowLong(info.hwndFocus, Native.GWL_STYLE) & Native.ES_PASSWORD) != 0;
            }
            catch (Exception) { return false; }
        }

        public static Probe At(double x, double y)
        {
            Probe p = new Probe();
            IntPtr top = Wins.TopLevelAt(Pure.ToInt(x), Pure.ToInt(y));
            FillWindow(p, top);
            // UI Automation cannot read an elevated window, and a hung one would hang us with it.
            if (top == IntPtr.Zero || p.Elevated || Native.IsHungAppWindow(top)) { p.Readable = false; FallbackFrame(p, top); return p; }
            try
            {
                AutomationElement el = AutomationElement.FromPoint(new System.Windows.Point(x, y));
                if (el == null) p.Readable = false; else FillElement(p, el);
            }
            catch (Exception) { p.Readable = false; }
            if (p.Frame == null) FallbackFrame(p, top);
            return p;
        }

        static void FallbackFrame(Probe p, IntPtr top)
        {
            if (top == IntPtr.Zero) return;
            int x, y, w, h;
            Wins.Bounds(top, out x, out y, out w, out h);
            p.Frame = new double[] { x, y, w, h };
        }

        /// The foreground window as a probe (role AXWindow), used for keyboard guards.
        public static Probe ForegroundWindow()
        {
            IntPtr fg = Wins.Foreground();
            if (fg == IntPtr.Zero) return null;
            Probe p = new Probe();
            FillWindow(p, fg);
            p.Role = "AXWindow";
            FallbackFrame(p, fg);
            return p;
        }

        public static Probe Focus()
        {
            IntPtr fg = Wins.Foreground();
            Probe p = new Probe();
            FillWindow(p, fg);
            if (fg == IntPtr.Zero || p.Elevated || Native.IsHungAppWindow(fg)) { p.Readable = false; }
            else
            {
                try
                {
                    AutomationElement el = AutomationElement.FocusedElement;
                    if (el == null) p.Readable = false; else FillElement(p, el);
                }
                catch (Exception) { p.Readable = false; }
            }
            if (fg != IntPtr.Zero && !p.Secure && Win32PasswordFocus(fg)) { p.Secure = true; p.Subrole = "AXSecureTextField"; if (p.Role == null) p.Role = "AXTextField"; }
            return p;
        }

        /// The probe of a snapshot element: the element itself and the top-level window it lives in.
        public static Probe Of(AutomationElement el)
        {
            Probe p = new Probe();
            IntPtr top = TopLevelOf(el);
            FillWindow(p, top);
            FillElement(p, el);
            return p;
        }

        public static IntPtr TopLevelOf(AutomationElement el)
        {
            try
            {
                AutomationElement cur = el;
                for (int hops = 0; cur != null && hops < 64; hops++)
                {
                    int handle = cur.Current.NativeWindowHandle;
                    if (handle != 0)
                    {
                        IntPtr hwnd = new IntPtr(handle);
                        IntPtr root = Native.GetAncestor(hwnd, Native.GA_ROOT);
                        return root == IntPtr.Zero ? hwnd : root;
                    }
                    cur = TreeWalker.RawViewWalker.GetParent(cur);
                }
            }
            catch (Exception) { }
            return IntPtr.Zero;
        }
    }

    // ── Input ────────────────────────────────────────────────────────────────

    static class Input
    {
        static readonly object gate = new object();
        static long gen = 0;
        static readonly List<string> heldButtons = new List<string>();
        static readonly HashSet<int> heldKeys = new HashSet<int>();
        static bool latched = false;
        static long lastUserInterruptMs = 0;
        static long lastOwnInputMs = 0;
        // A cursor position this process set without a stamp (SetCursorPos): the hook ignores it.
        static int selfMoveX = int.MinValue, selfMoveY = int.MinValue; static long selfMoveUntil = 0;

        static readonly IntPtr STAMP = new IntPtr(Pure.SYNB_STAMP);
        static readonly int INPUT_SIZE = Marshal.SizeOf(typeof(Native.INPUT));

        public static long Generation { get { lock (gate) return gen; } }
        public static bool IsLatched { get { lock (gate) return latched; } }
        public static void SetLatched(bool v) { lock (gate) latched = v; }
        public static void NoteUserInterrupt() { lock (gate) lastUserInterruptMs = Clock.Ms(); }
        public static bool UserInterruptedSince(long ms) { lock (gate) return lastUserInterruptMs > ms; }
        public static long LastOwnInputMs { get { lock (gate) return lastOwnInputMs; } }
        public static bool IsSelfMove(int x, int y) { lock (gate) return x == selfMoveX && y == selfMoveY && Clock.Ms() <= selfMoveUntil; }

        public static void CheckAbort(long g)
        {
            if (Generation != g) throw new HelperError("ABORTED", "the action was aborted");
        }

        public static void SleepAbortable(double ms, long g)
        {
            long end = Clock.Ms() + (long)Math.Max(0, ms);
            while (Clock.Ms() < end)
            {
                CheckAbort(g);
                Thread.Sleep((int)Math.Min(20, Math.Max(1, end - Clock.Ms())));
            }
        }

        static void Send(Native.INPUT[] inputs)
        {
            lock (gate) lastOwnInputMs = Clock.Ms();
            Native.SendInput((uint)inputs.Length, inputs, INPUT_SIZE);
            lock (gate) lastOwnInputMs = Clock.Ms();
        }

        static Native.INPUT Mouse(uint flags, int dx, int dy, int data)
        {
            Native.INPUT i = new Native.INPUT();
            i.type = Native.INPUT_MOUSE;
            i.U.mi.dx = dx; i.U.mi.dy = dy; i.U.mi.mouseData = unchecked((uint)data); i.U.mi.dwFlags = flags; i.U.mi.dwExtraInfo = STAMP;
            return i;
        }

        static Native.INPUT Key(int vk, bool down, bool extended)
        {
            Native.INPUT i = new Native.INPUT();
            i.type = Native.INPUT_KEYBOARD;
            i.U.ki.wVk = (ushort)vk;
            i.U.ki.wScan = (ushort)Native.MapVirtualKeyEx((uint)vk, 0, IntPtr.Zero);
            i.U.ki.dwFlags = (down ? 0 : Native.KEYEVENTF_KEYUP) | (extended ? Native.KEYEVENTF_EXTENDEDKEY : 0);
            i.U.ki.dwExtraInfo = STAMP;
            return i;
        }

        static Native.INPUT Unicode(char unit, bool down)
        {
            Native.INPUT i = new Native.INPUT();
            i.type = Native.INPUT_KEYBOARD;
            i.U.ki.wVk = 0; i.U.ki.wScan = unit;
            i.U.ki.dwFlags = Native.KEYEVENTF_UNICODE | (down ? 0 : Native.KEYEVENTF_KEYUP);
            i.U.ki.dwExtraInfo = STAMP;
            return i;
        }

        public static void Cursor(out int x, out int y)
        {
            Native.POINT p;
            if (!Native.GetCursorPos(out p)) { x = 0; y = 0; return; }
            x = p.X; y = p.Y;
        }

        /// A stamped mouse event that moves nothing: it makes this process the one that sent the
        /// last input, which is what Windows asks of a program that wants the foreground.
        public static void NudgeForForeground()
        {
            Send(new Native.INPUT[] { Mouse(Native.MOUSEEVENTF_MOVE, 0, 0, 0) });
        }

        // ── pointer ──
        /// Puts the pointer on an exact pixel: a stamped absolute move, checked, and corrected
        /// with SetCursorPos (which the hook is told about) should Windows have landed one off.
        public static void PostPointer(int x, int y)
        {
            int vx, vy, vw, vh;
            Displays.VirtualScreen(out vx, out vy, out vw, out vh);
            Send(new Native.INPUT[] { Mouse(Native.MOUSEEVENTF_MOVE | Native.MOUSEEVENTF_ABSOLUTE | Native.MOUSEEVENTF_VIRTUALDESK,
                Pure.AbsoluteCoord(x, vx, vw), Pure.AbsoluteCoord(y, vy, vh), 0) });
            int cx, cy;
            Cursor(out cx, out cy);
            if (cx != x || cy != y)
            {
                lock (gate) { selfMoveX = x; selfMoveY = y; selfMoveUntil = Clock.Ms() + 200; lastOwnInputMs = Clock.Ms(); }
                Native.SetCursorPos(x, y);
            }
        }

        public static void Move(int tx, int ty, int steps, long g)
        {
            int sx, sy;
            Cursor(out sx, out sy);
            int n = Pure.ClampInt(steps, 1, 200);
            for (int i = 1; i <= n; i++)
            {
                CheckAbort(g);
                double t = (double)i / n;
                PostPointer(i == n ? tx : (int)Math.Round(sx + (tx - sx) * t), i == n ? ty : (int)Math.Round(sy + (ty - sy) * t));
                if (i < n) Thread.Sleep(4);
            }
        }

        /// The button events for a logical button, honouring "switch primary and secondary buttons".
        static void ButtonFlags(string button, out uint down, out uint up)
        {
            bool swapped = Native.GetSystemMetrics(Native.SM_SWAPBUTTON) != 0;
            string b = button;
            if (swapped && b == "left") b = "right"; else if (swapped && b == "right") b = "left";
            if (b == "right") { down = Native.MOUSEEVENTF_RIGHTDOWN; up = Native.MOUSEEVENTF_RIGHTUP; }
            else if (b == "middle") { down = Native.MOUSEEVENTF_MIDDLEDOWN; up = Native.MOUSEEVENTF_MIDDLEUP; }
            else { down = Native.MOUSEEVENTF_LEFTDOWN; up = Native.MOUSEEVENTF_LEFTUP; }
        }

        public static void Button(string button, bool down)
        {
            uint d, u;
            ButtonFlags(button, out d, out u);
            if (down) lock (gate) { if (!heldButtons.Contains(button)) heldButtons.Add(button); }
            Send(new Native.INPUT[] { Mouse(down ? d : u, 0, 0, 0) });
            if (!down) lock (gate) heldButtons.Remove(button);
        }

        public static string HeldButton { get { lock (gate) return heldButtons.Count == 0 ? null : heldButtons[heldButtons.Count - 1]; } }
        public static bool IsHeld(string button) { lock (gate) return heldButtons.Contains(button); }

        public static void Click(string button, int count, List<string> mods, long g)
        {
            WithModifiers(mods, g, delegate
            {
                for (int c = 1; c <= count; c++)
                {
                    CheckAbort(g);
                    Button(button, true);
                    Thread.Sleep(15);
                    Button(button, false);
                    if (c < count) Thread.Sleep(35);
                }
            });
        }

        public static void Scroll(int dx, int dy, List<string> mods, long g)
        {
            uint lines = 3;
            try { uint v; if (Native.SystemParametersInfo(0x0068 /* SPI_GETWHEELSCROLLLINES */, 0, out v, 0) && v > 0 && v <= 100) lines = v; } catch (Exception) { }
            int vertical, horizontal;
            Pure.WheelDeltas(dx, dy, (int)lines, out vertical, out horizontal);
            WithModifiers(mods, g, delegate
            {
                // Notch by notch: one large delta is clamped or accelerated by many apps.
                while (vertical != 0 || horizontal != 0)
                {
                    CheckAbort(g);
                    int sv = Pure.ClampInt(vertical, -120, 120), sh = Pure.ClampInt(horizontal, -120, 120);
                    List<Native.INPUT> batch = new List<Native.INPUT>();
                    if (sv != 0) batch.Add(Mouse(Native.MOUSEEVENTF_WHEEL, 0, 0, sv));
                    if (sh != 0) batch.Add(Mouse(Native.MOUSEEVENTF_HWHEEL, 0, 0, sh));
                    Send(batch.ToArray());
                    vertical -= sv; horizontal -= sh;
                    if (vertical != 0 || horizontal != 0) Thread.Sleep(15);
                }
            });
        }

        // ── keyboard ──
        static void KeyEvent(int vk, bool down, bool extended)
        {
            if (down) lock (gate) heldKeys.Add(vk);
            Send(new Native.INPUT[] { Key(vk, down, extended) });
            if (!down) lock (gate) heldKeys.Remove(vk);
        }

        public static void Tap(int vk, bool extended)
        {
            KeyEvent(vk, true, extended);
            Thread.Sleep(4);
            KeyEvent(vk, false, extended);
        }

        /// Modifiers go down in order, the body runs, and they are released in reverse — also when aborted.
        static void WithModifiers(List<string> mods, long g, Action body)
        {
            List<int> pressed = new List<int>();
            try
            {
                if (mods != null) foreach (string m in mods)
                {
                    CheckAbort(g);
                    int vk = Pure.ModifierVk(m);
                    if (vk == 0) continue;
                    KeyEvent(vk, true, vk == 0x5B);
                    pressed.Add(vk);
                    Thread.Sleep(6);
                }
                body();
            }
            finally
            {
                for (int i = pressed.Count - 1; i >= 0; i--) KeyEvent(pressed[i], false, pressed[i] == 0x5B);
            }
        }

        public static void PressCombo(KeyCombo combo, int repeat, double holdMs, long g)
        {
            WithModifiers(combo.Mods, g, delegate
            {
                if (combo.Vk != 0)
                {
                    int n = Pure.ClampInt(repeat, 1, 100);
                    for (int i = 0; i < n; i++)
                    {
                        CheckAbort(g);
                        KeyEvent(combo.Vk, true, combo.Extended);
                        try { if (holdMs > 0) SleepAbortable(holdMs, g); else Thread.Sleep(8); }
                        finally { KeyEvent(combo.Vk, false, combo.Extended); }
                        if (i < n - 1) Thread.Sleep(25);
                    }
                }
                else if (holdMs > 0) SleepAbortable(holdMs, g);
            });
        }

        /// Unicode packets: independent of the keyboard layout, so accents and any script type as written.
        public static void TypeUnicode(string s)
        {
            List<Native.INPUT> batch = new List<Native.INPUT>(s.Length * 2);
            for (int i = 0; i < s.Length; i++)
            {
                // A surrogate pair is one character: both halves go down before either comes up.
                if (char.IsHighSurrogate(s[i]) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1]))
                {
                    batch.Add(Unicode(s[i], true)); batch.Add(Unicode(s[i + 1], true));
                    batch.Add(Unicode(s[i], false)); batch.Add(Unicode(s[i + 1], false));
                    i++;
                    continue;
                }
                // Down then up per character keeps repeated letters apart ("ss").
                batch.Add(Unicode(s[i], true));
                batch.Add(Unicode(s[i], false));
            }
            if (batch.Count > 0) Send(batch.ToArray());
        }

        /// keys mode: real key presses for the current layout; what the layout cannot produce
        /// with one key press (a dead key included) falls back to the unicode path.
        public static void TypeKeys(string s, CharResolver layout, long g)
        {
            foreach (char ch in s)
            {
                ResolvedChar? r = char.IsSurrogate(ch) ? null : layout(ch);
                if (r == null) { TypeUnicode(ch.ToString()); continue; }
                List<string> mods = new List<string>();
                if (r.Value.Ctrl) mods.Add("ctrl");
                if (r.Value.Alt) mods.Add("alt");
                if (r.Value.Shift) mods.Add("shift");
                int vk = r.Value.Vk;
                WithModifiers(mods, g, delegate { Tap(vk, false); });
                Thread.Sleep(4);
            }
        }

        /// The layout of the window that has the keyboard: character → key and modifiers. A
        /// character that needs a dead key, or more than one key, is "not on the layout".
        public static CharResolver CurrentLayout()
        {
            uint pid;
            IntPtr hkl = Native.GetKeyboardLayout(Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out pid));
            if (hkl == IntPtr.Zero) hkl = Native.GetKeyboardLayout(0);
            return delegate(char ch)
            {
                short scan = Native.VkKeyScanEx(ch, hkl);
                if (scan == -1) return (ResolvedChar?)null;
                int vk = scan & 0xFF, state = (scan >> 8) & 0xFF;
                if (vk == 0xFF || (state & ~7) != 0) return (ResolvedChar?)null;
                if ((Native.MapVirtualKeyEx((uint)vk, 2 /* MAPVK_VK_TO_CHAR */, hkl) & 0x80000000) != 0) return (ResolvedChar?)null; // a dead key
                ResolvedChar r = new ResolvedChar();
                r.Vk = vk; r.Shift = (state & 1) != 0; r.Ctrl = (state & 2) != 0; r.Alt = (state & 4) != 0;
                return (ResolvedChar?)r;
            };
        }

        // ── release ──
        /// Releases exactly what this process holds. Posts nothing when nothing is held.
        public static void ReleaseTracked()
        {
            string[] buttons; int[] keys;
            lock (gate)
            {
                buttons = heldButtons.ToArray(); keys = new int[heldKeys.Count]; heldKeys.CopyTo(keys);
                heldButtons.Clear(); heldKeys.Clear();
            }
            foreach (string b in buttons) { uint d, u; ButtonFlags(b, out d, out u); Send(new Native.INPUT[] { Mouse(u, 0, 0, 0) }); }
            foreach (int k in keys) Send(new Native.INPUT[] { Key(k, false, Pure.IsExtendedVk(k, "")) });
        }

        /// Cancels the action in flight (it notices at its next check) and releases held input.
        public static void Abort()
        {
            lock (gate) gen++;
            ReleaseTracked();
        }

        /// After a respawn the previous process's held state is unknown: besides what we track,
        /// release every modifier and mouse button Windows reports as down.
        public static void Panic()
        {
            Abort();
            int[] mods = new int[] { 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0x5B, 0x5C };
            foreach (int vk in mods)
                if ((Native.GetAsyncKeyState(vk) & 0x8000) != 0) Send(new Native.INPUT[] { Key(vk, false, Pure.IsExtendedVk(vk, "")) });
            bool swapped = Native.GetSystemMetrics(Native.SM_SWAPBUTTON) != 0;
            if ((Native.GetAsyncKeyState(0x01) & 0x8000) != 0) Send(new Native.INPUT[] { Mouse(swapped ? Native.MOUSEEVENTF_RIGHTUP : Native.MOUSEEVENTF_LEFTUP, 0, 0, 0) });
            if ((Native.GetAsyncKeyState(0x02) & 0x8000) != 0) Send(new Native.INPUT[] { Mouse(swapped ? Native.MOUSEEVENTF_LEFTUP : Native.MOUSEEVENTF_RIGHTUP, 0, 0, 0) });
            if ((Native.GetAsyncKeyState(0x04) & 0x8000) != 0) Send(new Native.INPUT[] { Mouse(Native.MOUSEEVENTF_MIDDLEUP, 0, 0, 0) });
        }

        public static string ParseButton(string s)
        {
            if (s == null) return "left";
            string b = s.ToLowerInvariant();
            if (b != "left" && b != "right" && b != "middle") throw new HelperError("BAD_ARGS", "button must be left, right or middle");
            return b;
        }

        public static List<string> ParseModifiers(JArr arr)
        {
            List<string> list = new List<string>();
            if (arr == null) return list;
            foreach (object item in arr)
            {
                string s = item as string;
                if (s != null && (s.ToLowerInvariant() == "fn" || s.ToLowerInvariant() == "function")) continue; // a held fn changes nothing Windows can see
                string m = s == null ? null : Pure.ParseModifier(s);
                if (m == null) throw new HelperError("BAD_ARGS", "unknown modifier " + Convert.ToString(item, CultureInfo.InvariantCulture));
                if (!list.Contains(m)) list.Add(m);
            }
            return list;
        }
    }

    // ── Global monitor (user input, emergency stop) ──────────────────────────

    static class Hooks
    {
        static Thread thread;
        static uint threadId;
        static IntPtr keyHook = IntPtr.Zero, mouseHook = IntPtr.Zero;
        static Native.HookProc keyProc, mouseProc; // kept alive for as long as the hooks are
        static bool inCorner = false, escDown = false;
        static long lastEmitMs = -100000;
        static long seen = 0;                      // hook events of the user, ever
        static uint lastInputTick = 0;
        static long seenAtLastPoll = 0;
        static int blindPolls = 0;

        public static bool Installed { get { return keyHook != IntPtr.Zero && mouseHook != IntPtr.Zero; } }

        /// Installed on the first `configure`, never at launch.
        public static void EnsureInstalled()
        {
            if (thread != null && thread.IsAlive) return;
            thread = new Thread(Run);
            thread.IsBackground = true;
            thread.Name = "synabun-desktop.hooks";
            thread.Start();
        }

        static void Run()
        {
            threadId = Native.GetCurrentThreadId();
            keyProc = KeyCallback; mouseProc = MouseCallback;
            IntPtr module = Native.GetModuleHandle(null);
            keyHook = Native.SetWindowsHookEx(Native.WH_KEYBOARD_LL, keyProc, module, 0);
            mouseHook = Native.SetWindowsHookEx(Native.WH_MOUSE_LL, mouseProc, module, 0);
            if (!Installed) Events.Log("warn", "the input hooks could not be installed (error " + Marshal.GetLastWin32Error() + "): the Esc stop and the user-activity pause rely on the fallback");
            Native.MSG msg;
            while (Native.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                Native.TranslateMessage(ref msg);
                Native.DispatchMessage(ref msg);
            }
            if (keyHook != IntPtr.Zero) Native.UnhookWindowsHookEx(keyHook);
            if (mouseHook != IntPtr.Zero) Native.UnhookWindowsHookEx(mouseHook);
            keyHook = IntPtr.Zero; mouseHook = IntPtr.Zero;
        }

        static void Reinstall()
        {
            if (thread != null && thread.IsAlive && threadId != 0) { Native.PostThreadMessage(threadId, Native.WM_QUIT, IntPtr.Zero, IntPtr.Zero); thread.Join(500); }
            thread = null;
            EnsureInstalled();
        }

        static IntPtr KeyCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            try
            {
                if (nCode >= 0)
                {
                    Native.KBDLLHOOKSTRUCT k = (Native.KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(Native.KBDLLHOOKSTRUCT));
                    int msg = wParam.ToInt32();
                    bool down = msg == 0x0100 || msg == 0x0104;
                    if (k.dwExtraInfo.ToInt64() != Pure.SYNB_STAMP)
                    {
                        if (down)
                        {
                            bool repeat = k.vkCode == 0x1B && escDown;
                            if (k.vkCode == 0x1B) escDown = true;
                            User("key", 0, 0, true, k.vkCode == 0x1B && !repeat);
                        }
                        else if (k.vkCode == 0x1B) escDown = false;
                    }
                }
            }
            catch (Exception) { }
            return Native.CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
        }

        static IntPtr MouseCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            try
            {
                if (nCode >= 0)
                {
                    Native.MSLLHOOKSTRUCT m = (Native.MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(Native.MSLLHOOKSTRUCT));
                    int msg = wParam.ToInt32();
                    bool ours = m.dwExtraInfo.ToInt64() == Pure.SYNB_STAMP || (msg == 0x0200 && Input.IsSelfMove(m.pt.X, m.pt.Y));
                    if (!ours)
                    {
                        bool press = msg == 0x0201 || msg == 0x0204 || msg == 0x0207 || msg == 0x020B;
                        string kind = msg == 0x020A || msg == 0x020E ? "scroll" : "mouse";
                        User(kind, m.pt.X, m.pt.Y, press, false);
                    }
                }
            }
            catch (Exception) { }
            return Native.CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
        }

        /// One event of the user's own hand. Never blocks: events are queued for their thread.
        static void User(string kind, int x, int y, bool interrupts, bool esc)
        {
            seen++;
            if (interrupts) Input.NoteUserInterrupt(); // stops a `type` in progress
            MonitorConfig m = Config.Monitor;
            if (m.Armed)
            {
                if (m.Esc && esc) EmergencyStop("esc");
                if (m.FailsafeCorner && kind != "key")
                {
                    // The hook reports where the pointer was asked to go, which may be past the edge
                    // of the screen when it is slammed into the corner; the pointer itself stops at 0,0.
                    int cx, cy;
                    Input.Cursor(out cx, out cy);
                    bool inside = cx >= 0 && cy >= 0 && cx < m.CornerSize && cy < m.CornerSize;
                    if (inside && !inCorner) EmergencyStop("failsafe_corner");
                    inCorner = inside;
                }
            }
            else inCorner = false;
            long now = Clock.Ms();
            if (now - lastEmitMs >= 250) // ≤ 4 events per second
            {
                lastEmitMs = now;
                if (kind == "key") { int cx, cy; Input.Cursor(out cx, out cy); x = cx; y = cy; }
                Events.Emit("user_input", Pure.Fields("kind", kind, "x", x, "y", y));
            }
        }

        static void EmergencyStop(string reason)
        {
            Input.SetLatched(true);
            // Releasing input sends events; that must not happen inside the hook callback.
            ThreadPool.QueueUserWorkItem(delegate { Input.Abort(); });
            Events.Emit("emergency_stop", Pure.Fields("reason", reason));
        }

        /// Every two seconds (Lifecycle): the hooks do not see input aimed at an administrator
        /// window, and Windows drops a hook it found slow. GetLastInputInfo moves for every input,
        /// so when it moved, we sent nothing, and the hooks saw nothing, it was the user.
        public static void Poll()
        {
            if (thread == null) return;
            Native.LASTINPUTINFO info = new Native.LASTINPUTINFO();
            info.cbSize = (uint)Marshal.SizeOf(typeof(Native.LASTINPUTINFO));
            if (!Native.GetLastInputInfo(ref info)) return;
            bool moved = info.dwTime != lastInputTick && lastInputTick != 0;
            lastInputTick = info.dwTime;
            bool hooksSaw = seen != seenAtLastPoll;
            seenAtLastPoll = seen;
            if (!moved || hooksSaw || Clock.Ms() - Input.LastOwnInputMs < 2500) { if (hooksSaw) blindPolls = 0; return; }
            int x, y; Input.Cursor(out x, out y);
            Input.NoteUserInterrupt();
            Events.Emit("user_input", Pure.Fields("kind", "other", "x", x, "y", y));
            blindPolls++;
            if (blindPolls >= 3) { blindPolls = 0; Reinstall(); }
        }
    }

    // ── Guards ───────────────────────────────────────────────────────────────

    static class Guards
    {
        public static void RequireInteractive(SessionInfo s)
        {
            if (!s.Interactive) throw new HelperError("NOT_TRUSTED", "this process has no interactive desktop (it runs as a service or in session 0)", Pure.Fields("interactive", false));
        }

        public static void RequireNotLatched()
        {
            if (Input.IsLatched) throw new HelperError("INTERRUPTED", "an emergency stop is latched; send configure to resume", Pure.Fields("latched", true));
        }

        public static void RequireUnlocked(SessionInfo s)
        {
            if (Config.Guard.RefuseWhenLocked && (s.Locked || !s.OnConsole))
                throw new HelperError("SCREEN_LOCKED", s.Locked ? "the screen is locked" : "the session is disconnected (no screen is attached to it)",
                    Pure.Fields("locked", s.Locked, "onConsole", s.OnConsole, "remote", s.Remote));
        }

        /// User Account Control, Ctrl+Alt+Del and the lock screen run on a desktop of their own.
        public static void RequireDesktop(SessionInfo s)
        {
            if (s.SecureDesktop)
                throw new HelperError(s.Locked ? "SCREEN_LOCKED" : "PROTECTED_WINDOW",
                    s.Locked ? "the screen is locked" : "a Windows security prompt (the secure desktop: User Account Control or Ctrl+Alt+Del) has the screen",
                    Pure.Fields("secureDesktop", true, "locked", s.Locked));
        }

        /// Every input / AX action: an interactive desktop, no emergency latch, unlocked, our desktop.
        public static void PreInput()
        {
            SessionInfo s = Session.Read();
            RequireInteractive(s);
            RequireNotLatched();
            RequireUnlocked(s);
            RequireDesktop(s);
        }

        public static void RequireOnScreen(double x, double y)
        {
            if (Pure.DisplayAt(Displays.List(), x, y) < 0)
                throw new HelperError("OUT_OF_BOUNDS", "(" + x.ToString(CultureInfo.InvariantCulture) + ", " + y.ToString(CultureInfo.InvariantCulture) + ") is not on any display", Pure.Fields("point", Pure.PointJson(x, y)));
        }

        public static Probe Point(double x, double y, string context)
        {
            Probe probe = Probes.At(x, y);
            HelperError e = Pure.MatchGuard(probe, Config.Guard, context);
            if (e != null) throw e;
            return probe;
        }

        /// Keyboard target: the focused element and the foreground window must pass the rules;
        /// printable input (or a paste) must not reach a password field.
        public static Probe Keyboard(bool printable, string context)
        {
            SessionInfo s = Session.Read();
            RequireUnlocked(s);
            RequireDesktop(s);
            GuardConfig g = Config.Guard;
            Probe focus = Probes.Focus();
            HelperError e = Pure.MatchGuard(focus, g, context);
            if (e != null) throw e;
            Probe front = Probes.ForegroundWindow();
            if (front != null) { e = Pure.MatchGuard(front, g, context); if (e != null) throw e; }
            if (printable && g.SecureField && focus.Secure)
                throw new HelperError("SECURE_FIELD", "the focused field is a password field", Pure.Fields("probe", focus.ToJson(), "context", context));
            return focus;
        }
    }

    // ── Screen capture ───────────────────────────────────────────────────────

    static class Capture
    {
        static ImageCodecInfo jpeg;

        static ImageCodecInfo Jpeg()
        {
            if (jpeg != null) return jpeg;
            foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) if (c.FormatID == ImageFormat.Jpeg.Guid) { jpeg = c; break; }
            if (jpeg == null) throw new HelperError("INTERNAL", "JPEG encoder unavailable");
            return jpeg;
        }

        static void RequireCapture()
        {
            SessionInfo s = Session.Read();
            Guards.RequireInteractive(s);
            Guards.RequireUnlocked(s);
            Guards.RequireDesktop(s);
        }

        /// The pixels of a rectangle of the virtual screen, scaled to outW × outH, as a JPEG.
        static JObj Grab(int x, int y, int w, int h, int outW, int outH, double quality)
        {
            try
            {
                using (Bitmap src = new Bitmap(w, h, PixelFormat.Format32bppRgb))
                {
                    using (Graphics g = Graphics.FromImage(src))
                        CopyScreen(g, x, y, w, h);
                    Bitmap final = src;
                    try
                    {
                        if (outW != w || outH != h)
                        {
                            final = new Bitmap(outW, outH, PixelFormat.Format24bppRgb);
                            using (Graphics g = Graphics.FromImage(final))
                            using (ImageAttributes attrs = new ImageAttributes())
                            {
                                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                                g.CompositingQuality = CompositingQuality.HighQuality;
                                attrs.SetWrapMode(WrapMode.TileFlipXY); // no dark fringe at the edges
                                g.DrawImage(src, new Rectangle(0, 0, outW, outH), 0, 0, w, h, GraphicsUnit.Pixel, attrs);
                            }
                        }
                        using (MemoryStream ms = new MemoryStream())
                        using (EncoderParameters ps = new EncoderParameters(1))
                        {
                            ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)Math.Round(Pure.ClampDouble(quality, 0.05, 1) * 100));
                            final.Save(ms, Jpeg(), ps);
                            return Pure.Fields("w", outW, "h", outH, "mime", "image/jpeg", "data", Convert.ToBase64String(ms.ToArray()));
                        }
                    }
                    finally { if (!object.ReferenceEquals(final, src)) final.Dispose(); }
                }
            }
            catch (HelperError) { throw; }
            catch (Exception e)
            {
                // The usual cause is a desktop that is not ours any more (locked, or a security prompt).
                SessionInfo s = Session.Read();
                Guards.RequireUnlocked(s);
                Guards.RequireDesktop(s);
                throw new HelperError("CAPTURE_FAILED", "screen capture failed: " + e.Message);
            }
        }

        /// The w × h pixels at (x, y) of the virtual screen into g, at its origin. The screen DC
        /// covers the virtual screen in virtual coordinates, so a display left of or above the
        /// primary one (a negative origin) is read the same way.
        static void CopyScreen(Graphics g, int x, int y, int w, int h)
        {
            IntPtr screenDc = IntPtr.Zero, hdc = IntPtr.Zero;
            try
            {
                screenDc = Native.GetDC(IntPtr.Zero);
                if (screenDc == IntPtr.Zero) throw new Win32Exception("no device context for the screen");
                hdc = g.GetHdc();
                if (!Native.BitBlt(hdc, 0, 0, w, h, screenDc, x, y, Native.SRCCOPY | Native.CAPTUREBLT))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            finally
            {
                if (hdc != IntPtr.Zero) g.ReleaseHdc(hdc);
                if (screenDc != IntPtr.Zero) Native.ReleaseDC(IntPtr.Zero, screenDc);
            }
        }

        static void Fit(Args a, double defW, double defH, out double w, out double h)
        {
            JObj f = a.Dict("fit");
            w = Args.Num(Args.At(f, "w")) ?? defW;
            h = Args.Num(Args.At(f, "h")) ?? defH;
        }

        public static object Screenshot(Args a)
        {
            RequireCapture();
            List<DisplayInfo> displays = Displays.List();
            if (displays.Count == 0) throw new HelperError("INTERNAL", "Windows reports no display");
            DisplayInfo d = displays[0];
            double? want = a.Num("displayId");
            if (want != null)
            {
                bool found = false;
                foreach (DisplayInfo x in displays) if (x.Id == (long)want.Value) { d = x; found = true; break; }
                if (!found) throw new HelperError("BAD_ARGS", "unknown display " + ((long)want.Value).ToString(CultureInfo.InvariantCulture));
            }
            double fw, fh;
            Fit(a, d.W, d.H, out fw, out fh);
            FitResult size = Pure.FitSize(d.W, d.H, fw, fh, 1);
            int cx, cy;
            Input.Cursor(out cx, out cy);
            JObj o = new JObj();
            o["displayId"] = d.Id; o["bounds"] = Pure.RectJson(d.X, d.Y, d.W, d.H); o["capturedPixels"] = Pure.Fields("w", d.W, "h", d.H);
            o["image"] = Grab(d.X, d.Y, d.W, d.H, size.W, size.H, a.Num("quality") ?? 0.8);
            o["cursor"] = Pure.PointJson(cx, cy); o["frontmost"] = Wins.FrontmostJson(); o["capturedAt"] = Clock.EpochMs();
            return o;
        }

        /// A region at native resolution, downscaled only to stay within fit. The rect is clipped
        /// to the display under its centre.
        public static object Rect(Args a)
        {
            RequireCapture();
            JObj r = a.Dict("rect");
            double? rx = Args.Num(Args.At(r, "x")), ry = Args.Num(Args.At(r, "y")), rw = Args.Num(Args.At(r, "w")), rh = Args.Num(Args.At(r, "h"));
            if (rx == null || ry == null || rw == null || rh == null || !(rw > 0) || !(rh > 0)) throw new HelperError("BAD_ARGS", "rect needs numeric x, y and positive w, h");
            List<DisplayInfo> displays = Displays.List();
            int at = Pure.DisplayAt(displays, rx.Value + rw.Value / 2, ry.Value + rh.Value / 2);
            if (at < 0) throw new HelperError("OUT_OF_BOUNDS", "the rect's centre is not on any display", Pure.Fields("rect", Pure.RectJson(rx.Value, ry.Value, rw.Value, rh.Value)));
            DisplayInfo d = displays[at];
            int x1 = Math.Max(d.X, (int)Math.Floor(rx.Value)), y1 = Math.Max(d.Y, (int)Math.Floor(ry.Value));
            int x2 = Math.Min(d.X + d.W, (int)Math.Ceiling(rx.Value + rw.Value)), y2 = Math.Min(d.Y + d.H, (int)Math.Ceiling(ry.Value + rh.Value));
            int w = x2 - x1, h = y2 - y1;
            if (w < 1 || h < 1) throw new HelperError("OUT_OF_BOUNDS", "the rect does not overlap a display", Pure.Fields("rect", Pure.RectJson(rx.Value, ry.Value, rw.Value, rh.Value)));
            double fw, fh;
            Fit(a, w, h, out fw, out fh);
            FitResult size = Pure.FitSize(w, h, fw, fh, 1);
            return Pure.Fields("image", Grab(x1, y1, w, h, size.W, size.H, a.Num("quality") ?? 0.85), "rect", Pure.RectJson(x1, y1, w, h), "capturedAt", Clock.EpochMs());
        }
    }

    // ── Pointer / keyboard commands ──────────────────────────────────────────

    static class Commands
    {
        static void IntPoint(Args a, out int x, out int y)
        {
            double dx, dy;
            a.Point(out dx, out dy);
            Guards.RequireOnScreen(dx, dy);
            x = Pure.ToInt(dx); y = Pure.ToInt(dy);
        }

        static JObj Target(Probe p) { return Pure.Fields("target", p.ToJson()); }

        static object Move(Args a)
        {
            Guards.PreInput();
            int x, y; IntPoint(a, out x, out y);
            // With a button held (mouse_down) a move is a drag: the drop target is guarded.
            if (Input.HeldButton != null) Guards.Point(x, y, "move.drag");
            Input.Move(x, y, a.Int("steps") ?? Config.Input.MoveSteps, Input.Generation);
            return new JObj();
        }

        static object Click(Args a)
        {
            Guards.PreInput();
            int x, y; IntPoint(a, out x, out y);
            string b = Input.ParseButton(a.Str("button"));
            int count = Pure.ClampInt(a.Int("count") ?? 1, 1, 3);
            List<string> mods = Input.ParseModifiers(a.Arr("modifiers"));
            long g = Input.Generation;
            Guards.Point(x, y, "click"); // refuse before the pointer moves…
            Input.Move(x, y, Config.Input.MoveSteps, g);
            Guards.PreInput();
            Probe target = Guards.Point(x, y, "click"); // …and again right before the button goes down
            Input.CheckAbort(g);
            Input.Click(b, count, mods, g);
            return Target(target);
        }

        static object MouseDown(Args a)
        {
            Guards.PreInput();
            int x, y; IntPoint(a, out x, out y);
            string b = Input.ParseButton(a.Str("button"));
            long g = Input.Generation;
            Guards.Point(x, y, "mouse_down");
            Input.Move(x, y, Config.Input.MoveSteps, g);
            Probe target = Guards.Point(x, y, "mouse_down");
            Input.CheckAbort(g);
            Input.Button(b, true);
            return Target(target);
        }

        /// No guard: refusing a release would leave the button stuck.
        static object MouseUp(Args a)
        {
            Guards.RequireInteractive(Session.Read());
            int x, y; IntPoint(a, out x, out y);
            string b = Input.ParseButton(a.Str("button"));
            Input.PostPointer(x, y);
            Thread.Sleep(8);
            Probe target;
            try { target = Probes.At(x, y); } catch (Exception) { target = new Probe(); }
            Input.Button(b, false);
            return Target(target);
        }

        static object Drag(Args a)
        {
            Guards.PreInput();
            double fx, fy, tx, ty;
            Args.Point(a.Dict("from"), "from", out fx, out fy);
            Args.Point(a.Dict("to"), "to", out tx, out ty);
            Guards.RequireOnScreen(fx, fy);
            Guards.RequireOnScreen(tx, ty);
            int x1 = Pure.ToInt(fx), y1 = Pure.ToInt(fy), x2 = Pure.ToInt(tx), y2 = Pure.ToInt(ty);
            string b = Input.ParseButton(a.Str("button"));
            int steps = Pure.ClampInt(a.Int("steps") ?? 20, 1, 400);
            long g = Input.Generation;
            Guards.Point(x1, y1, "drag.from");
            Guards.Point(x2, y2, "drag.to");
            Input.Move(x1, y1, Config.Input.MoveSteps, g);
            Probe target = Guards.Point(x1, y1, "drag.from");
            Input.CheckAbort(g);
            Input.Button(b, true);
            try
            {
                Thread.Sleep(50);
                for (int i = 1; i <= steps; i++)
                {
                    Input.CheckAbort(g);
                    double t = (double)i / steps;
                    Input.PostPointer(i == steps ? x2 : (int)Math.Round(x1 + (x2 - x1) * t), i == steps ? y2 : (int)Math.Round(y1 + (y2 - y1) * t));
                    Thread.Sleep(8);
                }
                Thread.Sleep(30);
                // The drop target could have changed while dragging: cancel back at the origin.
                HelperError e = Pure.MatchGuard(Probes.At(x2, y2), Config.Guard, "drag.to");
                if (e != null)
                {
                    Input.PostPointer(x1, y1);
                    Thread.Sleep(20);
                    Input.Button(b, false);
                    throw e;
                }
                Input.Button(b, false);
            }
            finally { if (Input.IsHeld(b)) Input.Button(b, false); }
            return Target(target);
        }

        static object Scroll(Args a)
        {
            Guards.PreInput();
            int x, y; IntPoint(a, out x, out y);
            string units = a.Str("units");
            if (units != null && units != "line") throw new HelperError("BAD_ARGS", "units must be 'line'");
            int dx = Pure.ClampInt(a.Int("dx") ?? 0, -1000, 1000), dy = Pure.ClampInt(a.Int("dy") ?? 0, -1000, 1000);
            List<string> mods = Input.ParseModifiers(a.Arr("modifiers"));
            long g = Input.Generation;
            Guards.Point(x, y, "scroll");
            Input.Move(x, y, Config.Input.MoveSteps, g);
            Probe target = Guards.Point(x, y, "scroll");
            Input.Scroll(dx, dy, mods, g);
            return Target(target);
        }

        static object Type(Args a)
        {
            Guards.PreInput();
            string text = a.Str("text");
            if (text == null) throw new HelperError("BAD_ARGS", "text is required");
            string mode = a.Str("mode") ?? "unicode";
            if (mode != "unicode" && mode != "keys") throw new HelperError("BAD_ARGS", "mode must be 'unicode' or 'keys'");
            InputConfig cfg = Config.Input;
            long g = Input.Generation;
            long started = Clock.Ms();
            Guards.Keyboard(true, "type");
            CharResolver layout = mode == "keys" ? Input.CurrentLayout() : null;
            int typed = 0; // UTF-16 units, so the caller can `text.slice(typed)` what is left
            List<TypeSegment> segs = Pure.SegmentText(text, cfg.TypeChunk);
            for (int i = 0; i < segs.Count; i++)
            {
                if (Input.Generation != g) return Pure.Fields("typed", typed, "interrupted", "abort");
                if (Input.UserInterruptedSince(started)) return Pure.Fields("typed", typed, "interrupted", "user_input");
                if (i > 0)
                {
                    // Focus can move mid-text (a Tab into a password field): re-check every chunk.
                    try { Guards.Keyboard(true, "type"); } catch (HelperError e) { throw e.Adding("typed", typed); }
                }
                TypeSegment seg = segs[i];
                if (seg.Text == null) Input.Tap(seg.Vk, false);
                else if (mode == "keys") Input.TypeKeys(seg.Text, layout, g);
                else Input.TypeUnicode(seg.Text);
                typed += seg.Utf16;
                Thread.Sleep((int)Pure.ClampDouble(cfg.TypeDelayMs, 0, 1000));
            }
            return Pure.Fields("typed", typed);
        }

        static object KeyCmd(Args a, bool hold)
        {
            Guards.PreInput();
            string raw = a.Str("combo");
            if (raw == null) throw new HelperError("BAD_ARGS", "combo is required");
            KeyCombo combo = Pure.ParseCombo(raw, Input.CurrentLayout());
            double holdMs = hold ? Pure.ClampDouble(a.Num("durationMs") ?? 500, 0, 30000) : 0;
            Probe target = Guards.Keyboard(combo.NeedsSecureCheck, hold ? "hold_key" : "key");
            Input.PressCombo(combo, hold ? 1 : (a.Int("repeat") ?? 1), holdMs, Input.Generation);
            return Target(target);
        }

        // ── apps and windows ──
        static object AppsCmd()
        {
            IntPtr fg = Wins.Foreground();
            int frontPid = fg == IntPtr.Zero ? 0 : Wins.RealPid(fg);
            JArr rows = new JArr();
            HashSet<int> seen = new HashSet<int>();
            foreach (WinInfo w in Wins.List(false))
            {
                if (Native.GetWindow(w.Hwnd, Native.GW_OWNER) != IntPtr.Zero) continue; // a dialog of an app already listed
                if (!seen.Add(w.Pid)) continue;
                AppIdentity id = Apps.Identify(w.Pid);
                rows.Add(Pure.Fields("pid", id.Pid, "bundleId", id.Exe, "name", id.Name, "active", id.Pid == frontPid, "hidden", Native.IsIconic(w.Hwnd), "path", id.Path));
            }
            return rows;
        }

        static object WindowsCmd(Args a)
        {
            int? pidFilter = a.Int("pid");
            Dictionary<int, AppIdentity> cache = new Dictionary<int, AppIdentity>();
            JArr rows = new JArr();
            foreach (WinInfo w in Wins.List(a.Bool("onScreenOnly") ?? true))
            {
                if (pidFilter != null && w.Pid != pidFilter.Value) continue;
                AppIdentity id;
                if (!cache.TryGetValue(w.Pid, out id)) { id = Apps.Identify(w.Pid); cache[w.Pid] = id; }
                rows.Add(Pure.Fields("windowId", w.Hwnd.ToInt64(), "pid", w.Pid, "app", id.Name, "bundleId", id.Exe, "title", w.Title,
                    "bounds", Pure.RectJson(w.X, w.Y, w.W, w.H), "layer", 0, "onScreen", w.OnScreen));
            }
            return rows;
        }

        static object OpenApp(Args a)
        {
            Guards.RequireNotLatched();
            SessionInfo s = Session.Read();
            Guards.RequireInteractive(s);
            Guards.RequireUnlocked(s);
            Guards.RequireDesktop(s);
            string bundleId = a.Str("bundleId"), name = a.Str("name");
            if (bundleId == null && name == null) throw new HelperError("BAD_ARGS", "bundleId or name is required");
            if (bundleId != null) Pure.ValidateAppToken(bundleId, "bundleId");
            if (name != null) Pure.ValidateAppToken(name, "name");
            Launcher.Target t = Launcher.Resolve(bundleId, name);
            if (t == null) throw new HelperError("APP_NOT_FOUND", "no application " + (bundleId ?? name), Pure.Fields("bundleId", bundleId, "name", name));
            Probe probe = new Probe();
            probe.BundleId = t.Exe; probe.App = t.Name;
            HelperError e = Pure.MatchGuard(probe, Config.Guard, "open_app");
            if (e != null) throw e;
            return Launcher.Launch(t);
        }

        static object FocusApp(Args a)
        {
            Guards.RequireNotLatched();
            SessionInfo s = Session.Read();
            Guards.RequireInteractive(s);
            Guards.RequireUnlocked(s);
            Guards.RequireDesktop(s);
            IntPtr hwnd = IntPtr.Zero;
            double? wid = a.Num("windowId");
            int? pid = a.Int("pid");
            string bundleId = a.Str("bundleId");
            if (wid != null)
            {
                IntPtr h = new IntPtr((long)wid.Value);
                if (Native.IsWindow(h)) hwnd = h;
            }
            else if (pid != null) hwnd = Wins.MainWindowOf(pid.Value);
            else if (bundleId != null)
            {
                foreach (WinInfo w in Wins.List(false))
                {
                    string path = Apps.PathOf(w.Pid);
                    if (path != null && string.Equals(Path.GetFileName(path), bundleId, StringComparison.OrdinalIgnoreCase)) { hwnd = w.Hwnd; break; }
                }
            }
            if (hwnd == IntPtr.Zero) throw new HelperError("APP_NOT_FOUND", "no running application matches", a.Raw);
            AppIdentity id = Apps.Identify(Wins.RealPid(hwnd));
            Probe probe = new Probe();
            probe.Pid = id.Pid; probe.BundleId = id.Exe; probe.App = id.Name; probe.Elevated = id.Elevated;
            probe.WindowId = hwnd.ToInt64(); probe.WindowTitle = Wins.TitleOf(hwnd);
            HelperError e = Pure.MatchGuard(probe, Config.Guard, "focus_app");
            if (e != null) throw e;
            bool front = Wins.Activate(hwnd);
            return Pure.Fields("pid", id.Pid, "bundleId", id.Exe, "frontmost", front);
        }

        static object Configure(Args a)
        {
            GuardConfig g = Config.Guard.Clone();
            MonitorConfig om = Config.Monitor; MonitorConfig m = new MonitorConfig();
            m.Armed = om.Armed; m.Esc = om.Esc; m.FailsafeCorner = om.FailsafeCorner; m.CornerSize = om.CornerSize;
            InputConfig oi = Config.Input; InputConfig i = new InputConfig();
            i.TypeChunk = oi.TypeChunk; i.TypeDelayMs = oi.TypeDelayMs; i.MoveSteps = oi.MoveSteps;
            JObj d = a.Dict("guard");
            if (d != null) Pure.ParseGuard(d, g);
            else if (a.Has("guard")) throw new HelperError("BAD_ARGS", "guard must be an object");
            d = a.Dict("monitor");
            if (d != null)
            {
                bool? b = Args.Bool(Args.At(d, "armed")); if (b != null) m.Armed = b.Value;
                b = Args.Bool(Args.At(d, "esc")); if (b != null) m.Esc = b.Value;
                b = Args.Bool(Args.At(d, "failsafeCorner")); if (b != null) m.FailsafeCorner = b.Value;
                double? n = Args.Num(Args.At(d, "cornerSizePt")); if (n != null) m.CornerSize = Pure.ClampDouble(n.Value, 1, 200);
            }
            d = a.Dict("input");
            if (d != null)
            {
                double? n = Args.Num(Args.At(d, "typeChunk")); if (n != null) i.TypeChunk = Pure.ClampInt(Pure.ToInt(n.Value), 1, 20);
                n = Args.Num(Args.At(d, "typeDelayMs")); if (n != null) i.TypeDelayMs = Pure.ClampDouble(n.Value, 0, 1000);
                n = Args.Num(Args.At(d, "moveSteps")); if (n != null) i.MoveSteps = Pure.ClampInt(Pure.ToInt(n.Value), 1, 200);
            }
            Config.Commit(g, m, i);
            Input.SetLatched(false);
            Hooks.EnsureInstalled();
            return new JObj();
        }

        static bool powerHeld = false;

        /// Thread-affine: the action thread lives as long as the process, so the request does too.
        static object Power(Args a)
        {
            bool? hold = a.Bool("holdDisplayAwake");
            if (hold == null) throw new HelperError("BAD_ARGS", "holdDisplayAwake is required");
            Native.SetThreadExecutionState(hold.Value ? (Native.ES_CONTINUOUS | Native.ES_SYSTEM_REQUIRED | Native.ES_DISPLAY_REQUIRED) : Native.ES_CONTINUOUS);
            powerHeld = hold.Value;
            return new JObj();
        }

        public static bool PowerHeld { get { return powerHeld; } }

        public static object Execute(string cmd, Args a)
        {
            switch (cmd)
            {
                case "permissions": return Session.PermissionsJson();
                // Nothing to ask for on Windows: answer with the state, as the macOS helper does after its prompt.
                case "request_permission":
                    {
                        string kind = a.Str("kind");
                        if (kind != "screen" && kind != "accessibility") throw new HelperError("BAD_ARGS", "kind must be 'screen' or 'accessibility'");
                        return Session.PermissionsJson();
                    }
                case "displays": return Pure.DisplaysJson(Displays.List());
                case "session_state": return Session.StateJson();
                case "configure": return Configure(a);
                case "screenshot": return Capture.Screenshot(a);
                case "capture_rect": return Capture.Rect(a);
                case "cursor": { int x, y; Input.Cursor(out x, out y); return Pure.PointJson(x, y); }
                case "move": return Move(a);
                case "click": return Click(a);
                case "mouse_down": return MouseDown(a);
                case "mouse_up": return MouseUp(a);
                case "drag": return Drag(a);
                case "scroll": return Scroll(a);
                case "type": return Type(a);
                case "key": return KeyCmd(a, false);
                case "hold_key": return KeyCmd(a, true);
                case "probe_point":
                    {
                        Guards.RequireInteractive(Session.Read());
                        double x, y; a.Point(out x, out y);
                        Guards.RequireOnScreen(x, y);
                        return Probes.At(x, y).ToJson();
                    }
                case "probe_focus":
                    Guards.RequireInteractive(Session.Read());
                    return Probes.Focus().ToJson();
                case "apps": return AppsCmd();
                case "windows": return WindowsCmd(a);
                case "open_app": return OpenApp(a);
                case "focus_app": return FocusApp(a);
                case "ax_snapshot": return Ax.Snapshot(a);
                case "ax_action": return Ax.Action(a);
                case "abort": Input.Abort(); return new JObj();
                case "panic": Input.Panic(); return new JObj();
                case "power": return Power(a);
                case "shutdown": return new JObj();
                default: throw new HelperError("UNSUPPORTED", "unknown command '" + cmd + "'");
            }
        }
    }

    // ── Opening an app (never through a shell command line) ──────────────────

    static class Launcher
    {
        public sealed class Target { public string Exe; public string Name; public string File; public string Aumid; }

        static string AppPath(string exe)
        {
            string key = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + exe;
            foreach (RegistryKey root in new RegistryKey[] { Registry.CurrentUser, Registry.LocalMachine })
            {
                try
                {
                    using (RegistryKey k = root.OpenSubKey(key))
                    {
                        string v = k == null ? null : k.GetValue(null) as string;
                        if (!string.IsNullOrEmpty(v))
                        {
                            v = Environment.ExpandEnvironmentVariables(v.Trim().Trim('"'));
                            if (File.Exists(v)) return v;
                        }
                    }
                }
                catch (Exception) { }
            }
            StringBuilder sb = new StringBuilder(1024);
            try { if (Native.SearchPath(null, exe, null, sb.Capacity, sb, IntPtr.Zero) > 0 && File.Exists(sb.ToString())) return sb.ToString(); } catch (Exception) { }
            return null;
        }

        static Target FromExe(string path)
        {
            Target t = new Target();
            t.File = path; t.Exe = Path.GetFileName(path).ToLowerInvariant(); t.Name = Apps.DisplayName(path);
            return t;
        }

        /// A running app by its executable or its name. Its own program is what gets started.
        static Target Running(string exe, string name)
        {
            foreach (WinInfo w in Wins.List(false))
            {
                string path = Apps.PathOf(w.Pid);
                if (path == null) continue;
                if (exe != null && string.Equals(Path.GetFileName(path), exe, StringComparison.OrdinalIgnoreCase)) return FromExe(path);
                if (name != null && (string.Equals(Apps.DisplayName(path), name, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(Path.GetFileNameWithoutExtension(path), name, StringComparison.OrdinalIgnoreCase))) return FromExe(path);
            }
            return null;
        }

        /// The shell's automation objects are apartment threaded: use them from a thread of their own, bounded in time.
        static Target OnSta(Func<Target> work)
        {
            Target found = null;
            Thread sta = new Thread(delegate() { try { found = work(); } catch (Exception) { } });
            sta.SetApartmentState(ApartmentState.STA);
            sta.IsBackground = true;
            sta.Start();
            return sta.Join(8000) ? found : null;
        }

        static string ShortcutTarget(string lnk)
        {
            object shell = null;
            try
            {
                Type t = Type.GetTypeFromProgID("WScript.Shell");
                if (t == null) return null;
                shell = Activator.CreateInstance(t);
                object sc = t.InvokeMember("CreateShortcut", System.Reflection.BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
                string target = sc.GetType().InvokeMember("TargetPath", System.Reflection.BindingFlags.GetProperty, null, sc, null) as string;
                Marshal.FinalReleaseComObject(sc);
                return string.IsNullOrEmpty(target) ? null : target;
            }
            catch (Exception) { return null; }
            finally { if (shell != null) try { Marshal.FinalReleaseComObject(shell); } catch (Exception) { } }
        }

        /// A Start menu shortcut with exactly that name (the name the user sees for the app).
        static Target StartMenu(string name)
        {
            foreach (Environment.SpecialFolder folder in new Environment.SpecialFolder[] { Environment.SpecialFolder.StartMenu, Environment.SpecialFolder.CommonStartMenu })
            {
                string root;
                try { root = Environment.GetFolderPath(folder); } catch (Exception) { continue; }
                if (string.IsNullOrEmpty(root) || !Directory.Exists(root)) continue;
                string[] files;
                try { files = Directory.GetFiles(root, "*.lnk", SearchOption.AllDirectories); } catch (Exception) { continue; }
                foreach (string f in files)
                {
                    if (!string.Equals(Path.GetFileNameWithoutExtension(f), name, StringComparison.OrdinalIgnoreCase)) continue;
                    Target t = new Target();
                    t.File = f; t.Name = Path.GetFileNameWithoutExtension(f);
                    string target = ShortcutTarget(f);
                    if (target != null && target.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                    {
                        t.Exe = Path.GetFileName(target).ToLowerInvariant();
                        if (File.Exists(target)) { string shown = Apps.DisplayName(target); if (shown != null) t.Name = shown; }
                    }
                    return t;
                }
            }
            return null;
        }

        /// Everything the Start menu lists, packaged (Store) apps included: the shell's Applications folder.
        static Target AppsFolder(string name)
        {
            return OnSta(delegate()
            {
                Target found = null;
                object shell = null;
                try
                {
                    Type t = Type.GetTypeFromProgID("Shell.Application");
                    if (t == null) return null;
                    shell = Activator.CreateInstance(t);
                    System.Reflection.BindingFlags call = System.Reflection.BindingFlags.InvokeMethod, get = System.Reflection.BindingFlags.GetProperty;
                    object folder = t.InvokeMember("NameSpace", call, null, shell, new object[] { "shell:AppsFolder" });
                    if (folder == null) return null;
                    object items = folder.GetType().InvokeMember("Items", call, null, folder, null);
                    int count = Convert.ToInt32(items.GetType().InvokeMember("Count", get, null, items, null), CultureInfo.InvariantCulture);
                    for (int i = 0; i < count && found == null; i++)
                    {
                        object item = items.GetType().InvokeMember("Item", call, null, items, new object[] { i });
                        if (item == null) continue;
                        string shown = item.GetType().InvokeMember("Name", get, null, item, null) as string;
                        if (string.Equals(shown, name, StringComparison.OrdinalIgnoreCase))
                        {
                            string id = item.GetType().InvokeMember("Path", get, null, item, null) as string;
                            if (!string.IsNullOrEmpty(id))
                            {
                                Target hit = new Target();
                                hit.Name = shown; hit.Aumid = id;
                                if (id.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) hit.Exe = Path.GetFileName(id).ToLowerInvariant();
                                found = hit;
                            }
                        }
                        Marshal.FinalReleaseComObject(item);
                    }
                }
                catch (Exception) { }
                finally { if (shell != null) try { Marshal.FinalReleaseComObject(shell); } catch (Exception) { } }
                return found;
            });
        }

        public static Target Resolve(string bundleId, string name)
        {
            if (bundleId != null)
            {
                string exe = bundleId.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? bundleId : bundleId + ".exe";
                Target running = Running(exe, null);
                if (running != null) return running;
                string path = AppPath(exe);
                return path == null ? null : FromExe(path);
            }
            Target t = Running(null, name);
            if (t != null) return t;
            t = OnSta(delegate() { return StartMenu(name); });
            if (t != null) return t;
            string direct = AppPath(name + ".exe");
            if (direct != null) return FromExe(direct);
            return AppsFolder(name);
        }

        public static object Launch(Target t)
        {
            IntPtr before = Wins.Foreground();
            try
            {
                ProcessStartInfo info;
                if (t.Aumid != null) { info = new ProcessStartInfo("explorer.exe", "shell:AppsFolder\\" + t.Aumid); info.UseShellExecute = false; }
                else { info = new ProcessStartInfo(t.File); info.UseShellExecute = true; }
                using (Process p = Process.Start(info)) { }
            }
            catch (Exception e)
            {
                throw new HelperError("APP_NOT_FOUND", "could not open " + (t.Name ?? t.Exe) + ": " + e.Message, Pure.Fields("bundleId", t.Exe, "name", t.Name));
            }
            // Wait for a window of the app to take the front (or to exist, then bring it there).
            long started = Clock.Ms();
            long deadline = started + 8000;
            IntPtr hwnd = IntPtr.Zero;
            while (Clock.Ms() < deadline)
            {
                Thread.Sleep(120);
                IntPtr fg = Wins.Foreground();
                if (fg != IntPtr.Zero && fg != before && Matches(fg, t)) { hwnd = fg; break; }
                if (t.Exe != null) foreach (WinInfo w in Wins.List(false)) if (Matches(w.Hwnd, t)) { hwnd = w.Hwnd; break; }
                if (hwnd != IntPtr.Zero) break;
                // A packaged app, or a launcher that starts another program ("calc.exe"): no executable
                // to wait for, so a new window in front, after a moment, is the app.
                if (fg != IntPtr.Zero && fg != before && (t.Exe == null || Clock.Ms() - started > 2500)) { hwnd = fg; break; }
            }
            if (hwnd == IntPtr.Zero) return Pure.Fields("pid", null, "bundleId", t.Exe);
            Wins.Activate(hwnd);
            AppIdentity id = Apps.Identify(Wins.RealPid(hwnd));
            return Pure.Fields("pid", id.Pid, "bundleId", id.Exe ?? t.Exe);
        }

        static bool Matches(IntPtr hwnd, Target t)
        {
            if (t.Exe == null) return false;
            string path = Apps.PathOf(Wins.RealPid(hwnd));
            return path != null && string.Equals(Path.GetFileName(path), t.Exe, StringComparison.OrdinalIgnoreCase);
        }
    }

    // ── UI Automation snapshot / action ──────────────────────────────────────

    static class Ax
    {
        sealed class Snap { public string Id; public List<AutomationElement> Elements; }
        /// The last 4 snapshots, each holding its elements. Only the action thread touches this.
        static readonly List<Snap> snaps = new List<Snap>();
        static int counter = 0;

        static CacheRequest request;

        static CacheRequest Request()
        {
            if (request != null) return request;
            CacheRequest cr = new CacheRequest();
            cr.AutomationElementMode = AutomationElementMode.Full;
            cr.TreeScope = TreeScope.Element;
            foreach (AutomationProperty p in new AutomationProperty[] {
                AutomationElement.ControlTypeProperty, AutomationElement.NameProperty, AutomationElement.AutomationIdProperty,
                AutomationElement.HelpTextProperty, AutomationElement.IsEnabledProperty, AutomationElement.HasKeyboardFocusProperty,
                AutomationElement.IsKeyboardFocusableProperty, AutomationElement.BoundingRectangleProperty, AutomationElement.IsPasswordProperty,
                AutomationElement.IsOffscreenProperty, AutomationElement.FrameworkIdProperty, AutomationElement.ClassNameProperty,
                AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsTogglePatternAvailableProperty,
                AutomationElement.IsValuePatternAvailableProperty, AutomationElement.IsExpandCollapsePatternAvailableProperty,
                AutomationElement.IsSelectionItemPatternAvailableProperty, AutomationElement.IsScrollItemPatternAvailableProperty,
                AutomationElement.IsWindowPatternAvailableProperty, AutomationElement.IsRangeValuePatternAvailableProperty,
                ValuePattern.ValueProperty, ValuePattern.IsReadOnlyProperty, TogglePattern.ToggleStateProperty,
                ExpandCollapsePattern.ExpandCollapseStateProperty, RangeValuePattern.ValueProperty, WindowPattern.IsModalProperty,
                AutomationElement.NativeWindowHandleProperty })
                cr.Add(p);
            request = cr;
            return cr;
        }

        static object Cached(AutomationElement el, AutomationProperty p)
        {
            try { object v = el.GetCachedPropertyValue(p, true); return v == AutomationElement.NotSupported ? null : v; }
            catch (Exception) { return null; }
        }
        static bool Flag(AutomationElement el, AutomationProperty p) { object v = Cached(el, p); return v is bool && (bool)v; }
        static string Text(AutomationElement el, AutomationProperty p) { return Cached(el, p) as string; }

        /// True when the element has a window handle whose top-level window is not `top`: a popup,
        /// flyout or owned dialog that UI Automation shows inside the tree of the window that owns it.
        /// A packaged app's CoreWindow belongs to its frame even while it is not parented to it.
        static bool OtherTopLevel(AutomationElement el, IntPtr top)
        {
            object hv = Cached(el, AutomationElement.NativeWindowHandleProperty);
            if (!(hv is int) || (int)hv == 0) return false;
            IntPtr h = new IntPtr((int)hv);
            IntPtr root = Native.GetAncestor(h, Native.GA_ROOT);
            if (root == IntPtr.Zero || root == top) return false;
            return Wins.ClassOf(root) != "Windows.UI.Core.CoreWindow";
        }

        sealed class Visit
        {
            public AutomationElement El; public int Depth; public string Parent; public string Group; public bool Modal, Web, InTitleBar;
            /// The top-level window this part of the tree belongs to.
            public IntPtr Top;
        }

        /// The windows a snapshot of `main` covers: `main`, and an open classic menu or drop-down
        /// list of the same app (a top-level window of its own on Windows, in front of the one that
        /// owns it). Nothing else: a XAML popup or flyout, a tooltip or a dialog is another window,
        /// listed in otherWindows and read by its own windowId.
        static List<IntPtr> Roots(IntPtr main, int pid)
        {
            List<IntPtr> popups = new List<IntPtr>();
            Native.EnumWindowsProc cb = delegate(IntPtr hwnd, IntPtr l)
            {
                if (hwnd == main || !Native.IsWindowVisible(hwnd) || Wins.Cloaked(hwnd)) return true;
                if (Wins.PidOf(hwnd) != Wins.PidOf(main) && Wins.RealPid(hwnd) != pid) return true;
                if (Pure.IsOpenMenuClass(Wins.ClassOf(hwnd)) && popups.Count < 6) popups.Add(hwnd);
                return true;
            };
            Native.EnumWindows(cb, IntPtr.Zero);
            GC.KeepAlive(cb);
            popups.Add(main);
            return popups;
        }

        public static object Snapshot(Args a)
        {
            SessionInfo session = Session.Read();
            Guards.RequireInteractive(session);
            Guards.RequireUnlocked(session);
            Guards.RequireDesktop(session);
            int depthMax = Pure.ClampInt(a.Int("depth") ?? 12, 1, 40);
            int maxNodes = Pure.ClampInt(a.Int("maxNodes") ?? 400, 1, 5000);
            bool interactiveOnly = a.Bool("interactiveOnly") ?? true;
            double timeoutMs = Pure.ClampDouble(a.Num("timeoutMs") ?? 4000, 100, 30000);
            bool enrich = a.Bool("enrich") ?? false;
            int maxTexts = Pure.ClampInt(a.Int("maxTexts") ?? 80, 0, 500);
            long g = Input.Generation;

            // Target: an explicit window ("requested"); else, for a pid, that process's foreground
            // window, or its largest app window that is not a popup (Pure.ChooseWindow); else the
            // foreground window. The process's other top-level windows are listed, never read.
            IntPtr main;
            WindowChoice choice;
            double? wid = a.Num("windowId");
            int? pidArg = a.Int("pid");
            if (wid != null)
            {
                main = new IntPtr((long)wid.Value);
                if (!Native.IsWindow(main)) throw new HelperError("APP_NOT_FOUND", "window " + ((long)wid.Value).ToString(CultureInfo.InvariantCulture) + " not found", Pure.Fields("windowId", (long)wid.Value));
                choice = Pure.ChooseWindow(Wins.Describe(Wins.RealPid(main), main), main.ToInt64());
            }
            else if (pidArg != null)
            {
                choice = Pure.ChooseWindow(Wins.Describe(pidArg.Value, IntPtr.Zero), 0);
                if (choice.Chosen == null) throw new HelperError("APP_NOT_FOUND", "no window of process " + pidArg.Value.ToString(CultureInfo.InvariantCulture));
                main = new IntPtr(choice.Chosen.Hwnd);
            }
            else
            {
                main = Wins.Foreground();
                if (main == IntPtr.Zero) throw new HelperError("APP_NOT_FOUND", "no foreground window");
                choice = Pure.ChooseWindow(Wins.Describe(Wins.RealPid(main), main), main.ToInt64());
                choice.How = "foreground";
            }
            AppIdentity app = Apps.Identify(Wins.RealPid(main));
            if (app.Elevated)
            {
                Probe ep = new Probe(); ep.Pid = app.Pid; ep.BundleId = app.Exe; ep.App = app.Name; ep.Elevated = true; ep.WindowId = main.ToInt64(); ep.WindowTitle = Wins.TitleOf(main);
                HelperError blocked = Pure.MatchGuard(ep, Config.Guard, "ax_snapshot");
                if (blocked != null) throw blocked;
            }
            if (Native.IsHungAppWindow(main)) throw new HelperError("AX_TIMEOUT", "the application is not responding");

            long deadline = Clock.Ms() + (long)timeoutMs;
            JArr nodes = new JArr();
            List<AutomationElement> elements = new List<AutomationElement>();
            JArr texts = new JArr();
            bool truncated = false;
            int visited = 0;
            CacheRequest cr = Request();
            TreeWalker walker = TreeWalker.ControlViewWalker;
            Stack<Visit> stack = new Stack<Visit>();
            List<IntPtr> roots = Roots(main, app.Pid);
            for (int r = roots.Count - 1; r >= 0; r--)
            {
                try
                {
                    AutomationElement root = AutomationElement.FromHandle(roots[r]).GetUpdatedCache(cr);
                    Visit v = new Visit(); v.El = root; v.Depth = 0; v.Modal = roots[r] != main; v.Top = roots[r];
                    stack.Push(v);
                }
                catch (Exception) { if (roots[r] == main) throw new HelperError("AX_ERROR", "the window is not exposed to UI Automation", Pure.Fields("windowId", main.ToInt64())); }
            }

            while (stack.Count > 0)
            {
                if (nodes.Count >= maxNodes || Clock.Ms() > deadline || visited >= maxNodes * 25) { truncated = true; break; }
                Input.CheckAbort(g);
                Visit item = stack.Pop();
                visited++;
                try
                {
                    // UI Automation lists a window's owned popups and dialogs among its children: an
                    // element that is the window of another top-level window is left out, with its subtree.
                    if (item.Depth > 0 && OtherTopLevel(item.El, item.Top)) continue;
                    ControlType type = Cached(item.El, AutomationElement.ControlTypeProperty) as ControlType;
                    string typeName = type == null ? null : type.ProgrammaticName;
                    string role = Pure.RoleOf(typeName);
                    string native = Pure.NativeName(typeName);
                    string name = Pure.Clip(Text(item.El, AutomationElement.NameProperty), 200);
                    string automationId = Text(item.El, AutomationElement.AutomationIdProperty);
                    string framework = Text(item.El, AutomationElement.FrameworkIdProperty) ?? "";
                    string cls = Text(item.El, AutomationElement.ClassNameProperty) ?? "";
                    bool secure = Flag(item.El, AutomationElement.IsPasswordProperty);
                    bool canInvoke = Flag(item.El, AutomationElement.IsInvokePatternAvailableProperty);
                    bool canToggle = Flag(item.El, AutomationElement.IsTogglePatternAvailableProperty);
                    bool canValue = Flag(item.El, AutomationElement.IsValuePatternAvailableProperty);
                    bool canExpand = Flag(item.El, AutomationElement.IsExpandCollapsePatternAvailableProperty);
                    bool canSelect = Flag(item.El, AutomationElement.IsSelectionItemPatternAvailableProperty);
                    bool canScrollTo = Flag(item.El, AutomationElement.IsScrollItemPatternAvailableProperty);
                    bool isWindow = Flag(item.El, AutomationElement.IsWindowPatternAvailableProperty);
                    bool focusable = Flag(item.El, AutomationElement.IsKeyboardFocusableProperty);
                    bool readOnly = canValue && Flag(item.El, ValuePattern.IsReadOnlyProperty);

                    // A page shown by a browser engine: its content is the web, whatever app hosts it.
                    bool webRoot = native == "Document" && (framework == "Chrome" || framework == "Gecko" || framework == "InternetExplorer" || framework == "Edge" || cls.StartsWith("Chrome_RenderWidgetHost", StringComparison.Ordinal));
                    if (webRoot) role = "AXWebArea";
                    bool web = item.Web || webRoot;
                    string subrole = null;
                    if (secure) subrole = "AXSecureTextField";
                    else if (native == "TreeItem") subrole = "AXOutlineRow";
                    else if (native == "ComboBox" && (!canValue || readOnly)) role = "AXPopUpButton";
                    else if (native == "Button" && canExpand && !canInvoke) role = "AXDisclosureTriangle";
                    else subrole = Pure.CaptionSubrole(role, automationId, item.InTitleBar);
                    bool windowModal = role == "AXWindow" && Flag(item.El, WindowPattern.IsModalProperty);
                    if (role == "AXWindow" && subrole == null && (windowModal || cls == "#32770")) subrole = "AXDialog";
                    bool modal = item.Modal || windowModal || (role == "AXWindow" && subrole == "AXDialog" && item.Depth > 0);

                    if (enrich && role == "AXStaticText" && texts.Count < maxTexts)
                    {
                        string t = Pure.CleanLabel(name);
                        if (t != null) texts.Add(Pure.Clip(t, 200));
                    }

                    List<string> actions = new List<string>();
                    if (canInvoke || canToggle) actions.Add("press");
                    if (canToggle) actions.Add("toggle");
                    if (canExpand) { actions.Add("expand"); actions.Add("collapse"); }
                    if (canSelect) actions.Add("select");
                    if (canScrollTo) actions.Add("scroll_into_view");
                    if (isWindow) actions.Add("raise");
                    bool textRole = Pure.TEXT_ROLES.Contains(role);
                    if (focusable && (textRole || canInvoke || canToggle || canSelect)) actions.Add("focus");
                    if (canValue && !readOnly && !secure) actions.Add("set_value");
                    if (canSelect && !canInvoke && !canToggle && !actions.Contains("press")) actions.Add("press");

                    bool interactive = secure || Pure.INTERACTIVE_ROLES.Contains(role) || canInvoke || canToggle || canSelect || (canExpand && role != "AXWindow");
                    string myRef = item.Parent;
                    if (!interactiveOnly || interactive)
                    {
                        elements.Add(item.El);
                        string id = "e" + elements.Count.ToString(CultureInfo.InvariantCulture);
                        myRef = id;
                        object frame = null;
                        object rectValue = Cached(item.El, AutomationElement.BoundingRectangleProperty);
                        if (rectValue is System.Windows.Rect)
                        {
                            System.Windows.Rect rect = (System.Windows.Rect)rectValue;
                            if (!rect.IsEmpty && rect.Width > 0 && rect.Height > 0) frame = Pure.RectJson(rect.X, rect.Y, rect.Width, rect.Height);
                        }
                        object value = null;
                        if (!secure)
                        {
                            object toggle = canToggle ? Cached(item.El, TogglePattern.ToggleStateProperty) : null;
                            if (toggle is ToggleState) value = (ToggleState)toggle == ToggleState.On;
                            else if (canValue) value = Pure.Clip(Text(item.El, ValuePattern.ValueProperty), 200);
                            else
                            {
                                object range = Cached(item.El, RangeValuePattern.ValueProperty);
                                if (range is double) value = (double)range;
                            }
                        }
                        actions.Sort(StringComparer.Ordinal);
                        JObj node = new JObj();
                        node["ref"] = id; node["parent"] = item.Parent; node["depth"] = item.Depth; node["role"] = role; node["subrole"] = subrole;
                        node["title"] = name; node["description"] = null; node["value"] = value; node["secure"] = secure;
                        node["enabled"] = Flag(item.El, AutomationElement.IsEnabledProperty);
                        node["focused"] = Flag(item.El, AutomationElement.HasKeyboardFocusProperty);
                        node["actions"] = actions; node["frame"] = frame;
                        node["help"] = Pure.Clip(Pure.CleanLabel(Text(item.El, AutomationElement.HelpTextProperty)), 200);
                        node["placeholder"] = null;
                        node["identifier"] = Pure.Clip(string.IsNullOrEmpty(automationId) ? null : automationId, 120);
                        node["group"] = item.Group; node["modal"] = modal; node["web"] = web; node["native"] = native;
                        if (enrich)
                        {
                            node["titleElement"] = LabelledBy(item.El);
                            bool unnamed = Pure.CleanLabel(name) == null;
                            node["contentLabel"] = role == "AXRow" && unnamed ? ContentLabel(item.El, deadline) : null;
                        }
                        nodes.Add(node);
                    }
                    // Unlike macOS, the menu bar is inside the window here (File, Edit …): it is listed.
                    if (item.Depth < depthMax)
                    {
                        string group = Pure.GroupForChildren(role, name, item.Group);
                        bool inTitleBar = item.InTitleBar || native == "TitleBar";
                        List<Visit> kids = new List<Visit>();
                        AutomationElement child = walker.GetFirstChild(item.El, cr);
                        while (child != null && kids.Count < 500)
                        {
                            Visit v = new Visit();
                            v.El = child; v.Depth = item.Depth + 1; v.Parent = myRef; v.Group = group; v.Modal = modal; v.Web = web; v.InTitleBar = inTitleBar; v.Top = item.Top;
                            kids.Add(v);
                            if (Clock.Ms() > deadline) { truncated = true; break; }
                            child = walker.GetNextSibling(child, cr);
                        }
                        if (kids.Count >= 500) truncated = true;
                        for (int k = kids.Count - 1; k >= 0; k--) stack.Push(kids[k]);
                    }
                }
                catch (HelperError) { throw; }
                catch (Exception) { /* an element that went away, or an app that would not answer for it */ }
            }
            if (nodes.Count == 0 && visited <= 1 && truncated) throw new HelperError("AX_TIMEOUT", "the application did not answer UI Automation in time");

            counter++;
            Snap snap = new Snap(); snap.Id = "s" + counter.ToString(CultureInfo.InvariantCulture); snap.Elements = elements;
            snaps.Add(snap);
            if (snaps.Count > 4) snaps.RemoveRange(0, snaps.Count - 4);

            JObj appJson = Pure.Fields("pid", app.Pid, "bundleId", app.Exe, "name", app.Name);
            JObj result = Pure.Fields("snapshotId", snap.Id, "nodes", nodes, "truncated", truncated);
            // window: { id (older name), windowId, title, chosen }; enrich adds subrole and modal.
            JObj windowJson = Pure.ChosenWindowJson(choice.Chosen, choice.How);
            result["window"] = windowJson;
            result["otherWindows"] = Pure.OtherWindowsJson(choice.Others, 12);
            if (enrich)
            {
                appJson["lang"] = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.ToLowerInvariant();
                string wcls = Wins.ClassOf(main);
                windowJson["subrole"] = wcls == "#32770" ? "AXDialog" : null;
                windowJson["modal"] = wcls == "#32770" || Native.GetWindow(main, Native.GW_OWNER) != IntPtr.Zero;
                result["texts"] = texts;
            }
            result["app"] = appJson;
            return result;
        }

        /// enrich: the name of the element that labels this one (UI Automation LabeledBy), ≤ 80.
        static string LabelledBy(AutomationElement el)
        {
            try
            {
                AutomationElement label = el.GetCurrentPropertyValue(AutomationElement.LabeledByProperty, true) as AutomationElement;
                return label == null ? null : Pure.Clip(Pure.CleanLabel(label.Current.Name), 80);
            }
            catch (Exception) { return null; }
        }

        /// enrich: an unnamed row is named by the first text within two levels below it, ≤ 80.
        static string ContentLabel(AutomationElement el, long deadline)
        {
            try
            {
                TreeWalker walker = TreeWalker.ControlViewWalker;
                List<AutomationElement> level = new List<AutomationElement>();
                for (AutomationElement c = walker.GetFirstChild(el); c != null && level.Count < 8; c = walker.GetNextSibling(c)) level.Add(c);
                for (int depth = 0; depth < 2; depth++)
                {
                    List<AutomationElement> next = new List<AutomationElement>();
                    foreach (AutomationElement c in level)
                    {
                        if (Clock.Ms() > deadline) return null;
                        if (c.Current.ControlType == ControlType.Text) { string s = Pure.CleanLabel(c.Current.Name); if (s != null) return Pure.Clip(s, 80); }
                        if (depth == 0) for (AutomationElement k = walker.GetFirstChild(c); k != null && next.Count < 64; k = walker.GetNextSibling(k)) next.Add(k);
                    }
                    level = next;
                }
            }
            catch (Exception) { }
            return null;
        }

        static AutomationElement Element(string snapshotId, string id)
        {
            foreach (Snap s in snaps)
            {
                if (s.Id != snapshotId) continue;
                int n;
                if (id.Length < 2 || id[0] != 'e' || !int.TryParse(id.Substring(1), NumberStyles.None, CultureInfo.InvariantCulture, out n)) return null;
                return n >= 1 && n <= s.Elements.Count ? s.Elements[n - 1] : null;
            }
            return null;
        }

        static T Pattern<T>(AutomationElement el, AutomationPattern pattern) where T : class
        {
            object p;
            return el.TryGetCurrentPattern(pattern, out p) ? p as T : null;
        }

        static HelperError Unsupported(string action, string hint)
        {
            return new HelperError("UNSUPPORTED", "ax_action " + action + ": this element does not offer it" + (hint == null ? "" : " (" + hint + ")"));
        }

        /// Order: preInput → lookup (REF_EXPIRED) → probe → guard on a fresh probe (window title
        /// re-read, elevation) → password-field check → the action.
        public static object Action(Args a)
        {
            Guards.PreInput();
            string sid = a.Str("snapshotId"), id = a.Str("ref");
            if (sid == null || id == null) throw new HelperError("BAD_ARGS", "snapshotId and ref are required");
            string action = a.Str("action") ?? "press";
            if (a.Has("verify")) throw new HelperError("UNSUPPORTED", "verify is not implemented by the Windows helper (ready.features.axVerify is false); nothing was pressed", Pure.Fields("action", action));
            AutomationElement el = Element(sid, id);
            if (el == null) throw new HelperError("REF_EXPIRED", sid + "/" + id + " is not in the last 4 snapshots", Pure.Fields("snapshotId", sid, "ref", id));
            Probe probe;
            try
            {
                probe = Probes.Of(el);
                if (!probe.Readable) { object alive = el.GetCurrentPropertyValue(AutomationElement.ControlTypeProperty); if (alive == null) throw new ElementNotAvailableException(); }
            }
            catch (ElementNotAvailableException) { throw new HelperError("REF_EXPIRED", sid + "/" + id + " no longer exists", Pure.Fields("snapshotId", sid, "ref", id)); }
            // Without its window there is no app to check the rules against: the element is detached.
            if (probe.WindowId == null) throw new HelperError("REF_EXPIRED", sid + "/" + id + " is no longer part of a window", Pure.Fields("snapshotId", sid, "ref", id));
            HelperError refused = Pure.MatchGuard(probe, Config.Guard, "ax_action");
            if (refused != null) throw refused;
            if (action == "set_value" && Config.Guard.SecureField && probe.Secure)
                throw new HelperError("SECURE_FIELD", "refusing to set the value of a password field", Pure.Fields("probe", probe.ToJson()));
            try
            {
                switch (action)
                {
                    case "press":
                        {
                            InvokePattern invoke = Pattern<InvokePattern>(el, InvokePattern.Pattern);
                            if (invoke != null) { invoke.Invoke(); break; }
                            TogglePattern toggle = Pattern<TogglePattern>(el, TogglePattern.Pattern);
                            if (toggle != null) { toggle.Toggle(); break; }
                            SelectionItemPattern select = Pattern<SelectionItemPattern>(el, SelectionItemPattern.Pattern);
                            if (select != null) { select.Select(); break; }
                            ExpandCollapsePattern expand = Pattern<ExpandCollapsePattern>(el, ExpandCollapsePattern.Pattern);
                            if (expand != null)
                            {
                                if (expand.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) expand.Expand(); else expand.Collapse();
                                break;
                            }
                            throw Unsupported(action, "click its pixel box instead");
                        }
                    case "toggle":
                        {
                            TogglePattern toggle = Pattern<TogglePattern>(el, TogglePattern.Pattern);
                            if (toggle != null) { toggle.Toggle(); break; }
                            InvokePattern invoke = Pattern<InvokePattern>(el, InvokePattern.Pattern);
                            if (invoke != null) { invoke.Invoke(); break; }
                            throw Unsupported(action, null);
                        }
                    case "focus":
                        el.SetFocus();
                        break;
                    case "set_value":
                        {
                            object v = a.Value("value");
                            if (v == null) throw new HelperError("BAD_ARGS", "value is required for set_value");
                            ValuePattern value = Pattern<ValuePattern>(el, ValuePattern.Pattern);
                            RangeValuePattern range = Pattern<RangeValuePattern>(el, RangeValuePattern.Pattern);
                            double? number = Args.Num(v);
                            if (number == null && v is string) { double parsed; if (double.TryParse((string)v, NumberStyles.Float, CultureInfo.InvariantCulture, out parsed)) number = parsed; }
                            if (value != null && !value.Current.IsReadOnly)
                                value.SetValue(v is bool ? ((bool)v ? "true" : "false") : Convert.ToString(v, CultureInfo.InvariantCulture));
                            else if (range != null && number != null && !range.Current.IsReadOnly) range.SetValue(number.Value);
                            else if (value != null || range != null) throw new HelperError("AX_ERROR", "ax_action set_value: the element is read-only");
                            else throw Unsupported(action, "focus it and type instead");
                            break;
                        }
                    case "expand":
                    case "collapse":
                        {
                            ExpandCollapsePattern expand = Pattern<ExpandCollapsePattern>(el, ExpandCollapsePattern.Pattern);
                            if (expand == null) throw Unsupported(action, null);
                            if (action == "expand") expand.Expand(); else expand.Collapse();
                            break;
                        }
                    case "select":
                        {
                            SelectionItemPattern select = Pattern<SelectionItemPattern>(el, SelectionItemPattern.Pattern);
                            if (select == null) throw Unsupported(action, null);
                            select.Select();
                            break;
                        }
                    case "scroll_into_view":
                        {
                            ScrollItemPattern scroll = Pattern<ScrollItemPattern>(el, ScrollItemPattern.Pattern);
                            if (scroll == null) throw Unsupported(action, null);
                            scroll.ScrollIntoView();
                            break;
                        }
                    case "raise":
                        {
                            IntPtr top = Probes.TopLevelOf(el);
                            if (top == IntPtr.Zero) throw Unsupported(action, null);
                            Wins.Activate(top);
                            break;
                        }
                    case "show_menu":
                        {
                            // UI Automation has no "show the context menu": a right click on the element is it.
                            System.Windows.Point pt;
                            if (!el.TryGetClickablePoint(out pt))
                            {
                                if (probe.Frame == null) throw Unsupported(action, "the element has no place on screen");
                                pt = new System.Windows.Point(probe.Frame[0] + probe.Frame[2] / 2, probe.Frame[1] + probe.Frame[3] / 2);
                            }
                            Guards.RequireOnScreen(pt.X, pt.Y);
                            long g = Input.Generation;
                            Guards.Point(pt.X, pt.Y, "ax_action.show_menu");
                            Input.Move(Pure.ToInt(pt.X), Pure.ToInt(pt.Y), Config.Input.MoveSteps, g);
                            Guards.Point(pt.X, pt.Y, "ax_action.show_menu");
                            Input.Click("right", 1, null, g);
                            break;
                        }
                    default:
                        throw new HelperError("BAD_ARGS", "unknown action '" + action + "'");
                }
            }
            catch (HelperError) { throw; }
            catch (ElementNotAvailableException) { throw new HelperError("REF_EXPIRED", "ax_action " + action + ": the element no longer exists", Pure.Fields("snapshotId", sid, "ref", id)); }
            catch (ElementNotEnabledException) { throw new HelperError("AX_ERROR", "ax_action " + action + ": the element is disabled"); }
            catch (InvalidOperationException e) { throw new HelperError("UNSUPPORTED", "ax_action " + action + ": " + e.Message); }
            catch (TimeoutException) { throw new HelperError("AX_TIMEOUT", "ax_action " + action + ": the application did not answer in time"); }
            catch (Exception e) { throw new HelperError("AX_ERROR", "ax_action " + action + " failed: " + e.Message); }
            return Pure.Fields("target", probe.ToJson());
        }
    }

    // ── Dispatcher and lifetime ──────────────────────────────────────────────

    static class Dispatcher
    {
        sealed class Job { public object Id; public string Cmd; public Args Args; }
        static readonly Queue<Job> queue = new Queue<Job>();
        static readonly HashSet<string> bypass = new HashSet<string> { "abort", "panic", "permissions", "session_state", "cursor", "shutdown" };

        public static void Start()
        {
            Thread t = new Thread(Loop);
            t.IsBackground = true;
            t.Name = "synabun-desktop.actions";
            t.Start();
        }

        static void Loop()
        {
            while (true)
            {
                Job job;
                lock (queue)
                {
                    while (queue.Count == 0) Monitor.Wait(queue);
                    job = queue.Dequeue();
                }
                Run(job);
            }
        }

        public static void Handle(string line)
        {
            JObj obj;
            try { obj = Json.Parse(line) as JObj; } catch (Exception) { obj = null; }
            if (obj == null) { Events.Log("warn", "ignored a stdin line that is not a JSON object"); return; }
            object id = Args.At(obj, "id");
            string cmd = Args.At(obj, "cmd") as string;
            if (cmd == null) { Out.ReplyError(id, new HelperError("BAD_ARGS", "cmd is required")); return; }
            Job job = new Job(); job.Id = id; job.Cmd = cmd; job.Args = new Args(Args.At(obj, "args") as JObj);
            if (bypass.Contains(cmd)) { Run(job); return; }
            lock (queue) { queue.Enqueue(job); Monitor.Pulse(queue); }
        }

        static void Run(Job job)
        {
            try { Out.Reply(job.Id, Commands.Execute(job.Cmd, job.Args)); }
            catch (HelperError e) { Out.ReplyError(job.Id, e); }
            catch (Exception e) { Out.ReplyError(job.Id, new HelperError("INTERNAL", e.GetType().Name + ": " + e.Message)); }
            if (job.Cmd == "shutdown") Lifecycle.Exit("shutdown", 0);
        }
    }

    static class Lifecycle
    {
        static readonly object gate = new object();
        static bool exiting = false;
        static Timer timer;
        static string lastDisplays = "";
        static bool? lastLocked = null;
        static bool? lastInteractive = null;

        /// Releases what we hold (tracked state only) and the power request, then exits.
        public static void Exit(string reason, int code)
        {
            lock (gate) { if (exiting) return; exiting = true; }
            try { Input.Abort(); } catch (Exception) { }
            Environment.Exit(code);
        }

        static string OsVersion()
        {
            try
            {
                Native.OSVERSIONINFOEX v = new Native.OSVERSIONINFOEX();
                v.dwOSVersionInfoSize = Marshal.SizeOf(typeof(Native.OSVERSIONINFOEX));
                if (Native.RtlGetVersion(ref v) == 0) return v.dwMajorVersion + "." + v.dwMinorVersion + "." + v.dwBuildNumber;
            }
            catch (Exception) { }
            return Environment.OSVersion.Version.ToString();
        }

        static string Arch()
        {
            string a = (Environment.GetEnvironmentVariable("PROCESSOR_ARCHITECTURE") ?? "").ToLowerInvariant();
            if (a == "arm64") return "arm64";
            return IntPtr.Size == 8 ? "x64" : "ia32";
        }

        public static void EmitReady()
        {
            string hash = Environment.GetEnvironmentVariable("SYNABUN_DESKTOP_SOURCE_HASH");
            Events.Emit("ready", Pure.Fields(
                "protocol", Pure.PROTOCOL_VERSION, "version", Pure.HELPER_VERSION, "sourceHash", string.IsNullOrEmpty(hash) ? null : hash,
                "pid", Process.GetCurrentProcess().Id, "arch", Arch(), "os", OsVersion(), "platform", "win32",
                "features", Pure.Fields("sck", false, "captureInRect", true, "monitor", "ll-hooks", "axVerify", false, "guardPrefixes", true,
                    "axEnrich", true, "uia", "managed", "dpi", Displays.DpiMode)));
        }

        public static void StartWatch()
        {
            lastDisplays = Displays.Signature(Displays.List());
            SessionInfo s = Session.Read();
            lastLocked = s.Locked; lastInteractive = s.Interactive;
            timer = new Timer(delegate { try { Tick(); } catch (Exception) { } }, null, 2000, 2000);
        }

        /// Every two seconds: display layout, lock state, the desktop we can reach, the hook fallback.
        static void Tick()
        {
            List<DisplayInfo> displays = Displays.List();
            string sig = Displays.Signature(displays);
            if (sig != lastDisplays) { lastDisplays = sig; Events.Emit("displays_changed", Pure.Fields("displays", Pure.DisplaysJson(displays))); }
            SessionInfo s = Session.Read();
            if (lastLocked != s.Locked) { lastLocked = s.Locked; Events.Emit("screen_lock", Pure.Fields("locked", s.Locked)); }
            if (lastInteractive != s.Interactive) { lastInteractive = s.Interactive; Events.Emit("permissions_changed", Pure.Fields("permissions", Session.PermissionsJson())); }
            Hooks.Poll();
        }
    }

    public static class Program
    {
        public static int Main(string[] argv)
        {
            foreach (string a in argv)
            {
                if (a == "--version") { Console.Out.WriteLine(Json.Write(Pure.Fields("version", Pure.HELPER_VERSION, "protocol", Pure.PROTOCOL_VERSION))); return 0; }
                if (a == "--self-test") { try { Console.OutputEncoding = new UTF8Encoding(false); } catch (Exception) { } return SelfTest.Run(); }
            }
            Displays.MakeDpiAware();
            Out.Init();
            Events.Start();
            Dispatcher.Start();
            Lifecycle.StartWatch();
            Lifecycle.EmitReady();
            // The stdin thread: one request per line. End of input means the parent is gone.
            using (StreamReader reader = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)))
            {
                string line;
                while ((line = reader.ReadLine()) != null)
                {
                    if (line.Length == 0) continue;
                    try { Dispatcher.Handle(line); } catch (Exception e) { Events.Log("warn", "request failed: " + e.Message); }
                }
            }
            Lifecycle.Exit("stdin closed", 0);
            return 0;
        }
    }
#endif
}

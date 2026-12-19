// One explicit "存一版" request per process. This file is NOT part of wps-probe.exe.
// No shell shortcuts, SaveAs, opening/closing documents or dismissing prompts.
using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

internal static class SaveProgram
{
    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length != 1 || args[0] != "--save-active") return 2;
        return WpsProbe.SaveRequest();
    }
}

internal static partial class WpsProbe
{
    [DllImport("user32.dll")]
    static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hwnd);

    sealed class SaveTarget
    {
        public long hwnd { get; set; }
        public long pill { get; set; }
        public uint owner { get; set; }
        public string app { get; set; }
        public string path { get; set; }
        public string source { get; set; }
        public bool note { get; set; }
    }

    sealed class SaveFailure : Exception
    {
        public SaveFailure(string code) : base(code) {}
    }

    static bool Same(string a, string b)
    {
        return !String.IsNullOrEmpty(a) && String.Equals(a, b, StringComparison.OrdinalIgnoreCase);
    }

    static bool SameSource(SaveTarget t)
    {
        if (Same(t.path, t.source)) return true;
        string unc, mapped;
        ResolveAliases(t.path, true, out unc, out mapped);
        return Same(unc, t.source) || Same(mapped, t.source);
    }

    static object Required(object o, string prop)
    {
        bool busy;
        object value = ReadProp(o, prop, out busy);
        if (value == null) throw new SaveFailure(busy ? "busy" : "unavailable");
        return value;
    }

    static bool Flag(object o, string prop)
    {
        object value = Required(o, prop);
        if (value is bool) return (bool)value;
        if (value is int || value is short) return Convert.ToInt32(value) != 0;
        throw new SaveFailure("unavailable");
    }

    static bool FocusedPill(SaveTarget t)
    {
        IntPtr fg = GetForegroundWindow();
        uint pid;
        return t.pill != 0 && t.owner != 0 && fg.ToInt64() == t.pill &&
               GetWindowThreadProcessId(fg, out pid) != 0 && pid == t.owner;
    }

    // An inactive COM server can still report its last workbook. Require the
    // captured top-level window, current title, foreground and exact document.
    static void VerifyWindow(SaveTarget t)
    {
        IntPtr hwnd = new IntPtr(t.hwnd);
        bool office, wps, self;
        string exe, title, name, stem;
        if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd) || IsIconic(hwnd) || !IsWindowEnabled(hwnd) ||
            !ReadForeground(hwnd, 0, out office, out wps, out self, out exe, out title, out name, out stem) ||
            !office || (GetForegroundWindow() != hwnd && !FocusedPill(t)))
            throw new SaveFailure("switched");
        if (wps != (t.app == "kwps" || t.app == "ket" || t.app == "kwpp") ||
            (!wps && !(t.app == "word" && exe == "winword" || t.app == "excel" && exe == "excel")))
            throw new SaveFailure("switched");
        if (name.Length > 0 ? !Same(Path.GetFileName(t.path), name) :
            !Same(Path.GetFileNameWithoutExtension(t.path), stem)) throw new SaveFailure("switched");
    }

    static void VerifyDocument(SaveTarget t, object app, string prop, object doc)
    {
        object win = null, active = null;
        try
        {
            bool busy;
            win = ReadProp(app, "ActiveWindow", out busy);
            var hwnd = new IntPtr(t.hwnd);
            if (!MatchesWindow(win, hwnd) && !MatchesWindow(app, hwnd))
                throw new SaveFailure(busy ? "busy" : "switched");
            if (t.app == "ket" || t.app == "excel")
            {
                object ready = ReadProp(app, "Ready", out busy);
                if (busy || (ready is bool && !(bool)ready)) throw new SaveFailure("busy");
            }
            if (Flag(doc, "ReadOnly")) throw new SaveFailure("readonly");
            if (!Same(AbsolutePath(Required(doc, "FullName") as string), t.path)) throw new SaveFailure("switched");
            active = Required(app, prop);
            if (!Same(AbsolutePath(Required(active, "FullName") as string), t.path)) throw new SaveFailure("switched");
            VerifyWindow(t);
        }
        finally { Release(active); Release(win); }
    }

    static FileInfo InspectFile(string path)
    {
        var file = new FileInfo(path);
        if (!file.Exists || file.Length <= 0 || (file.Attributes & FileAttributes.ReparsePoint) != 0)
            throw new SaveFailure("offline");
        if (file.IsReadOnly) throw new SaveFailure("readonly");
        return file;
    }

    // On shares with rounded timestamps, a same-length save can look unchanged.
    // Bound the extra read and keep the conservative "unconfirmed" fallback.
    internal static string CoarseDigest(FileInfo file)
    {
        if (file.Length > 16L*1024*1024 ||
            file.LastWriteTimeUtc.Ticks % TimeSpan.TicksPerMillisecond != 0) return null;
        try
        {
            using (var input=File.Open(file.FullName,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
            using (var hash=SHA256.Create())
            {
                if (input.Length!=file.Length) return null;
                return BitConverter.ToString(hash.ComputeHash(input)).Replace("-","").ToLowerInvariant();
            }
        }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
    }

    static object SaveActive(SaveTarget t)
    {
        var target = Array.Find(ComTargets, x => x.Item2 == t.app);
        if (target == null || !Same(AbsolutePath(t.path), t.path) || !Same(AbsolutePath(t.source), t.source) ||
            !Regex.IsMatch(t.path, @"\.(doc[xm]?|xls[xmb]?|ppt[xm]?)$", RegexOptions.IgnoreCase) ||
            t.path.IndexOf(@"\.wps-preview\", StringComparison.OrdinalIgnoreCase) >= 0 ||
            !SameSource(t)) throw new SaveFailure("switched");
        VerifyWindow(t);
        object app = null, doc = null;
        try
        {
            Guid id = target.Item1;
            if (GetActiveObject(ref id, IntPtr.Zero, out app) != 0 || app == null)
                throw new SaveFailure("unavailable");
            doc = Required(app, target.Item3);
            VerifyDocument(t, app, target.Item3, doc);
            // Never attempt to recreate a missing original or a disconnected share.
            var before = InspectFile(t.source);
            bool dirty = !Flag(doc, "Saved");
            string beforeSha=dirty ? CoarseDigest(before) : null;
            VerifyDocument(t, app, target.Item3, doc);
            if (dirty)
            {
                doc.GetType().InvokeMember("Save", BindingFlags.InvokeMethod | BindingFlags.Public |
                    BindingFlags.Instance | BindingFlags.IgnoreCase, null, doc, new object[0]);
                for (int i = 0; ; ++i)
                {
                    bool busy;
                    object pending = target.Item3 == "ActiveDocument" ? ReadProp(app, "BackgroundSavingStatus", out busy) : null;
                    if (Flag(doc, "Saved") && (pending == null || Convert.ToInt32(pending) == 0)) break;
                    if (i >= 100) throw new SaveFailure("unsaved");
                    Thread.Sleep(80);
                }
            }
            if (!Same(AbsolutePath(Required(doc, "FullName") as string), t.path) ||
                !SameSource(t) || Flag(doc, "ReadOnly") || !Flag(doc, "Saved"))
                throw new SaveFailure("unsaved");
            var after = InspectFile(t.source);
            string confirmedSha=null;
            if (dirty && before.LastWriteTimeUtc == after.LastWriteTimeUtc && before.Length == after.Length)
            {
                // Do not report a successful save if the program accepted Save but
                // the file on disk still has the old timestamp and length.
                Thread.Sleep(250);
                after = InspectFile(t.source);
                if (before.LastWriteTimeUtc == after.LastWriteTimeUtc && before.Length == after.Length)
                {
                    confirmedSha=beforeSha==null ? null : CoarseDigest(after);
                    if (confirmedSha==null || confirmedSha==beforeSha) throw new SaveFailure("unconfirmed");
                }
            }
            return new { ok = true, wrote = dirty, size = after.Length, confirmedSha = confirmedSha,
                mtime = (after.LastWriteTimeUtc.Ticks - 621355968000000000L) / 10000L };
        }
        finally { Release(doc); Release(app); }
    }

    internal static int SaveRequest()
    {
        StdOut = Console.OpenStandardOutput();
        SaveTarget t = null;
        bool ok = false;
        try
        {
            using (var sr = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)))
                t = Json.Deserialize<SaveTarget>(sr.ReadLine());
            var result = SaveActive(t);
            ok = true;
            WriteLine(result);
        }
        catch (SaveFailure e) { WriteLine(new { ok = false, code = e.Message }); }
        catch (Exception e) { WriteLine(new { ok = false, code = IsBusyError(e) ? "busy" : "failed" }); }
        finally
        {
            // Only return focus to the same window while the user is still on our pill.
            if (t != null && (!ok || !t.note) && FocusedPill(t))
            {
                try
                {
                    VerifyWindow(t);
                    SetForegroundWindow(new IntPtr(t.hwnd));
                }
                catch { } // Never redirect input to a different tab or a dialog.
            }
        }
        return 0;
    }
}

// .NET Framework 4.x helper for Gaoji (DocTrace).
// Reads foreground WPS/Office window bounds and active document path via ROT GetActiveObject.
// Never launches Office/WPS, never modifies or opens documents, never writes files.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;

internal static partial class WpsProbe
{
    const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    const uint GA_ROOT = 2;
    const int RPC_E_CALL_REJECTED = unchecked((int)0x80010001);
    const int RPC_E_SERVERCALL_RETRYLATER = unchecked((int)0x8001010A);

    [StructLayout(LayoutKind.Sequential)]
    struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("oleaut32.dll")]
    static extern int GetActiveObject(ref Guid id, IntPtr reserved,
        [MarshalAs(UnmanagedType.IUnknown)] out object app);
    [DllImport("mpr.dll", CharSet = CharSet.Unicode)]
    static extern int WNetGetConnection(string drive, StringBuilder remote, ref int length);
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hwnd, StringBuilder buffer, int length);
    [DllImport("user32.dll")]
    static extern IntPtr GetAncestor(IntPtr hwnd, uint kind);
    [DllImport("user32.dll")]
    static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")]
    static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")]
    static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("dwmapi.dll")]
    static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

    class Candidate
    {
        public string path { get; set; }
        public string unc { get; set; }
        public string mapped { get; set; }
        public string app { get; set; }
        public bool active { get; set; }
        public bool hwndMatch { get; set; }
        public bool? readOnly { get; set; }
    }

    class RectBox
    {
        public int x { get; set; }
        public int y { get; set; }
        public int width { get; set; }
        public int height { get; set; }
    }

    class Snapshot
    {
        public string type { get; set; }
        public string id { get; set; }
        public List<Candidate> paths { get; set; }
        public bool foregroundOffice { get; set; }
        public bool foregroundWps { get; set; }
        public bool foregroundSelf { get; set; }
        public string foregroundApp { get; set; }
        public string foregroundName { get; set; }
        public string foregroundStem { get; set; }
        public long hwnd { get; set; }
        public RectBox rect { get; set; }
        public bool busy { get; set; }
    }

    struct DriveMap
    {
        public string Drive;
        public string Remote;
    }

    static readonly HashSet<string> WpsProcs = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        { "wps", "et", "wpp" };
    static readonly HashSet<string> MsProcs = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        { "winword", "excel", "powerpnt" };

    static readonly Regex FileInTitle = new Regex(
        @"^\s*[*]?\s*(?<file>[^\\/:*?""<>|\r\n]+[.](?:docx?|docm|dotx?|dotm|wps|wpt|rtf|xlsx?|xls[mb]|xltx?|xltm|et|ett|csv|pptx?|pptm|ppsx?|ppsm|potx?|potm|dps|dpt|pdf))(?=\s*(?:[*]|\[|【|\(|（|[-–—]|$))",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    static readonly Regex TrailingAppSuffix = new Regex(
        @"(?:\s*[-–—]\s*(?:WPS(?:\s*Office|\s*文字|\s*表格|\s*演示)?|表格|文字|演示|Excel|Word|PowerPoint|Microsoft\s+(?:Word|Excel|PowerPoint)))+\s*$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    static readonly Regex TrailingTagSuffix = new Regex(
        @"(?:\s*(?:[*]|\[[^\]]*\]|【[^】]*】|\((?:只读|兼容模式|已保护|Read-Only|Compatibility Mode)\)|（(?:只读|兼容模式|已保护)）))+\s*$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    static readonly Dictionary<uint, Tuple<string,long>> PidCache = new Dictionary<uint, Tuple<string,long>>();
    static readonly long PidTtl = Stopwatch.Frequency * 20L;
    static List<DriveMap> CachedDrives = new List<DriveMap>();
    static DateTime LastDriveScan = DateTime.MinValue;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 1024 * 1024 };
    static readonly object WriteLock = new object();
    static bool CheckReadOnly;
    static Stream StdOut;

    static void EnableDpiAwareness()
    {
        try
        {
            // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        }
        catch { }
        try { SetProcessDPIAware(); } catch { }
    }

    static void WriteLine(object payload)
    {
        string line; lock (WriteLock) line = Json.Serialize(payload) + "\n";
        byte[] bytes = new UTF8Encoding(false).GetBytes(line);
        lock (WriteLock)
        {
            StdOut.Write(bytes, 0, bytes.Length);
            StdOut.Flush();
        }
    }

    static string AbsolutePath(string path)
    {
        if (String.IsNullOrWhiteSpace(path)) return "";
        if (path.StartsWith("file:", StringComparison.OrdinalIgnoreCase))
        {
            Uri uri;
            if (!Uri.TryCreate(path, UriKind.Absolute, out uri) || !uri.IsFile) return "";
            path = uri.LocalPath;
        }
        path = path.Replace('/', '\\');
        if (path.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase))
            path = @"\\" + path.Substring(8);
        else if (path.StartsWith(@"\\?\")) path = path.Substring(4);
        if (path.StartsWith(@"\\.\") || path.IndexOfAny(Path.GetInvalidPathChars()) >= 0) return "";
        if (Regex.IsMatch(path, @"^[A-Za-z]:\\") ||
            Regex.IsMatch(path, @"^\\\\[^\\]+\\[^\\]+")) return path;
        return "";
    }

    static List<DriveMap> GetDriveMaps(bool force)
    {
        if (!force && (DateTime.UtcNow - LastDriveScan).TotalSeconds < 25) return CachedDrives;
        var list = new List<DriveMap>();
        for (char c = 'A'; c <= 'Z'; c++)
        {
            string drive = c + ":";
            int length = 32768;
            var remote = new StringBuilder(length);
            int res = WNetGetConnection(drive, remote, ref length);
            if (res == 0)
            {
                string root = remote.ToString().TrimEnd('\\');
                if (root.StartsWith(@"\\"))
                    list.Add(new DriveMap { Drive = drive, Remote = root });
            }
        }
        CachedDrives = list;
        LastDriveScan = DateTime.UtcNow;
        return list;
    }

    static readonly object AliasGate = new object();
    static void ResolveAliases(string path, bool forceRefresh, out string unc, out string mapped)
    { lock(AliasGate) ResolveAliasesLocked(path, forceRefresh, out unc, out mapped); }
    static void ResolveAliasesLocked(string path, bool forceRefresh, out string unc, out string mapped)
    {
        unc = "";
        mapped = "";
        if (String.IsNullOrEmpty(path)) return;
        var maps = GetDriveMaps(forceRefresh);
        if (path.Length >= 3 && path[1] == ':')
        {
            string drive = path.Substring(0, 2).ToUpperInvariant();
            foreach (var m in maps)
            {
                if (String.Equals(m.Drive, drive, StringComparison.OrdinalIgnoreCase))
                {
                    unc = m.Remote + path.Substring(2);
                    return;
                }
            }
            // Fallback single-drive lookup if cache was stale.
            if (!forceRefresh)
            {
                int length = 32768;
                var remote = new StringBuilder(length);
                if (WNetGetConnection(drive, remote, ref length) == 0)
                {
                    string root = remote.ToString().TrimEnd('\\');
                    if (root.StartsWith(@"\\"))
                    {
                        unc = root + path.Substring(2);
                        LastDriveScan = DateTime.MinValue;
                    }
                }
            }
        }
        else if (path.StartsWith(@"\\"))
        {
            unc = path;
            foreach (var m in maps)
            {
                if (path.StartsWith(m.Remote + @"\", StringComparison.OrdinalIgnoreCase))
                {
                    mapped = m.Drive + path.Substring(m.Remote.Length);
                    return;
                }
            }
        }
    }

    static string ProcessNameOf(uint pid) { lock(PidCache) return LookupProcess(pid); }
    static string LookupProcess(uint pid)
    {
        if (pid == 0) return "";
        long now=Stopwatch.GetTimestamp();
        Tuple<string,long> cached;
        if (PidCache.TryGetValue(pid, out cached) && now < cached.Item2) return cached.Item1;
        PidCache.Remove(pid);
        try
        {
            using (var proc = Process.GetProcessById((int)pid))
            {
                string name = proc.ProcessName.ToLowerInvariant();
                if (PidCache.Count >= 256) PidCache.Clear();
                PidCache[pid] = Tuple.Create(name,now+PidTtl);
                return name;
            }
        }
        catch { return ""; }
    }

    static RectBox ReadRect(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd) || IsIconic(hwnd)) return null;
        RECT r;
        if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT))) != 0)
        {
            if (!GetWindowRect(hwnd, out r)) return null;
        }
        int w = r.Right - r.Left;
        int h = r.Bottom - r.Top;
        if (w <= 0 || h <= 0) return null;
        return new RectBox { x = r.Left, y = r.Top, width = w, height = h };
    }

    static void ParseTitle(string title, out string fileName, out string stem)
    {
        fileName = "";
        stem = "";
        if (String.IsNullOrWhiteSpace(title)) return;
        var m = FileInTitle.Match(title);
        if (m.Success)
        {
            fileName = m.Groups["file"].Value.Trim();
            stem = Path.GetFileNameWithoutExtension(fileName);
            return;
        }
        string cleaned = title.Trim().TrimStart('*').Trim();
        string stripped = TrailingAppSuffix.Replace(cleaned, "").Trim();
        stripped = TrailingTagSuffix.Replace(stripped, "").Trim();
        if (stripped.Length == 0) return;
        if (String.Equals(stripped, "WPS Office", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(stripped, "WPS", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(stripped, "Microsoft Excel", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(stripped, "Microsoft Word", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(stripped, "Microsoft PowerPoint", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(stripped, "Excel", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(stripped, "Word", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(stripped, "PowerPoint", StringComparison.OrdinalIgnoreCase))
            return;
        stem = stripped;
    }

    static bool ReadForeground(IntPtr hwnd, uint ownerPid, out bool isOffice, out bool isWps, out bool isSelf,
        out string appName, out string rawTitle, out string fileName, out string stem)
    {
        isOffice = false;
        isWps = false;
        isSelf = false;
        appName = "";
        rawTitle = "";
        fileName = "";
        stem = "";
        if (hwnd == IntPtr.Zero) return false;
        uint pid;
        if (GetWindowThreadProcessId(hwnd, out pid) == 0) return false;
        if (ownerPid != 0 && pid == ownerPid)
        {
            isSelf = true;
            return true;
        }
        string exe = ProcessNameOf(pid);
        if (WpsProcs.Contains(exe))
        {
            isOffice = true;
            isWps = true;
            appName = exe;
        }
        else if (MsProcs.Contains(exe))
        {
            isOffice = true;
            isWps = false;
            appName = exe;
        }
        else
        {
            return false;
        }
        var title = new StringBuilder(1024);
        GetWindowText(hwnd, title, title.Capacity);
        rawTitle = title.ToString();
        ParseTitle(rawTitle, out fileName, out stem);
        return true;
    }

    static object ReadProp(object instance, string property, out bool busy)
    {
        busy = false;
        if (instance == null) return null;
        try
        {
            return instance.GetType().InvokeMember(property,
                BindingFlags.GetProperty | BindingFlags.Public | BindingFlags.Instance |
                BindingFlags.IgnoreCase, null, instance, null);
        }
        catch (TargetInvocationException tie)
        {
            var com = tie.InnerException as COMException;
            if (com != null && (com.ErrorCode == RPC_E_CALL_REJECTED || com.ErrorCode == RPC_E_SERVERCALL_RETRYLATER))
                busy = true;
            return null;
        }
        catch (COMException com)
        {
            if (com.ErrorCode == RPC_E_CALL_REJECTED || com.ErrorCode == RPC_E_SERVERCALL_RETRYLATER)
                busy = true;
            return null;
        }
        catch { return null; }
    }

    static void Release(object obj)
    {
        if (obj != null && Marshal.IsComObject(obj))
        {
            try { Marshal.ReleaseComObject(obj); } catch { }
        }
    }

    static bool MatchesWindow(object instance, IntPtr foreground)
    {
        if (instance == null || foreground == IntPtr.Zero) return false;
        try
        {
            bool dummy;
            object raw = ReadProp(instance, "Hwnd", out dummy);
            if (raw == null) return false;
            long handle = Convert.ToInt64(raw);
            if (handle == 0) return false;
            var hwnd = new IntPtr(handle);
            return hwnd == foreground || GetAncestor(hwnd, GA_ROOT) == foreground;
        }
        catch { return false; }
    }

    static bool IsBusyError(Exception ex)
    {
        var com = ex as COMException ?? (ex.InnerException as COMException);
        return com != null && (com.ErrorCode == RPC_E_CALL_REJECTED || com.ErrorCode == RPC_E_SERVERCALL_RETRYLATER);
    }

    static void QueryCom(List<Candidate> paths, HashSet<string> seen, Guid clsid, string appLabel,
        string docProp, IntPtr foreground, ref bool anyBusy)
    {
        object app = null, doc = null, window = null;
        try
        {
            int hr = GetActiveObject(ref clsid, IntPtr.Zero, out app);
            if (hr != 0 || app == null) return;
            bool b1;
            doc = ReadProp(app, docProp, out b1);
            if (b1) anyBusy = true;
            if (doc == null) return;
            bool b2;
            string full = AbsolutePath(ReadProp(doc, "FullName", out b2) as string);
            if (b2) anyBusy = true;
            if (full.Length == 0) return;
            string key = full.ToLowerInvariant();
            if (!seen.Add(key)) return;
            bool b3;
            window = ReadProp(app, "ActiveWindow", out b3);
            if (b3) anyBusy = true;
            bool hwndMatch = foreground != IntPtr.Zero && (MatchesWindow(window, foreground) || MatchesWindow(app, foreground));
            bool? readOnly = null;
            if (CheckReadOnly || hwndMatch)
            {
                bool ignored;
                object flag = ReadProp(doc, "ReadOnly", out ignored);
                if (flag is bool) readOnly = (bool)flag;
                else if (flag is int) readOnly = (int)flag != 0;
            }
            string unc, mapped;
            ResolveAliases(full, false, out unc, out mapped);
            paths.Add(new Candidate
            {
                path = full,
                unc = unc,
                mapped = mapped,
                app = appLabel,
                active = false,
                hwndMatch = hwndMatch,
                readOnly = readOnly
            });
        }
        catch (Exception ex)
        {
            if (IsBusyError(ex)) anyBusy = true;
        }
        finally
        {
            Release(window);
            Release(doc);
            Release(app);
        }
    }

    static void MarkActive(List<Candidate> paths, bool foregroundOffice, string fileName, string stem)
    {
        foreach (var p in paths) p.active = false;
        if (!foregroundOffice || paths.Count == 0) return;
        // 1. Exact file name match (strongest signal)
        if (!String.IsNullOrEmpty(fileName))
        {
            var exact = paths.FindAll(p => String.Equals(Path.GetFileName(p.path), fileName, StringComparison.OrdinalIgnoreCase));
            if (exact.Count == 1)
            {
                exact[0].active = true;
                return;
            }
            var exactHwnd = exact.FindAll(p => p.hwndMatch);
            if (exactHwnd.Count == 1)
            {
                exactHwnd[0].active = true;
                return;
            }
            return;
        }
        // 2. Extension-hidden title stem match
        if (!String.IsNullOrEmpty(stem))
        {
            var byStem = paths.FindAll(p => String.Equals(Path.GetFileNameWithoutExtension(p.path), stem, StringComparison.OrdinalIgnoreCase));
            if (byStem.Count == 1)
            {
                byStem[0].active = true;
                return;
            }
            var stemHwnd = byStem.FindAll(p => p.hwndMatch);
            if (stemHwnd.Count == 1)
            {
                stemHwnd[0].active = true;
                return;
            }
        }
    }

    static readonly Tuple<Guid, string, string>[] ComTargets = new[]
    {
        Tuple.Create(new Guid("000209FF-0000-4B30-A977-D214852036FF"), "kwps", "ActiveDocument"),
        Tuple.Create(new Guid("45540001-5750-5300-4B49-4E47534F4655"), "ket", "ActiveWorkbook"),
        Tuple.Create(new Guid("44720441-94BF-4940-926D-4F38FECF2A48"), "kwpp", "ActivePresentation"),
        Tuple.Create(new Guid("000209FF-0000-0000-C000-000000000046"), "word", "ActiveDocument"),
        Tuple.Create(new Guid("00024500-0000-0000-C000-000000000046"), "excel", "ActiveWorkbook"),
        Tuple.Create(new Guid("91493441-5A91-11CF-8700-00AA0060263B"), "powerpoint", "ActivePresentation"),
    };

    static List<Candidate> QueryAllCom(IntPtr foreground, out bool anyBusy)
    {
        var paths = new List<Candidate>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        anyBusy = false;
        foreach (var target in ComTargets)
            QueryCom(paths, seen, target.Item1, target.Item2, target.Item3, foreground, ref anyBusy);
        return paths;
    }

    static Snapshot CaptureOnce(uint ownerPid, string type, string reqId)
    {
        IntPtr fg = GetForegroundWindow();
        bool isOffice, isWps, isSelf;
        string appName, rawTitle, fileName, stem;
        ReadForeground(fg, ownerPid, out isOffice, out isWps, out isSelf, out appName, out rawTitle, out fileName, out stem);
        bool busy;
        var paths = QueryAllCom(isOffice ? fg : IntPtr.Zero, out busy);
        // Guard against foreground switch mid-COM call.
        if (isOffice)
        {
            bool isOffice2, isWps2, isSelf2;
            string app2, raw2, name2, stem2;
            if (GetForegroundWindow() != fg ||
                !ReadForeground(fg, ownerPid, out isOffice2, out isWps2, out isSelf2, out app2, out raw2, out name2, out stem2) ||
                !isOffice2 || !String.Equals(rawTitle, raw2, StringComparison.Ordinal))
            {
                isOffice = false;
                isWps = false;
                appName = "";
                fileName = "";
                stem = "";
            }
        }
        MarkActive(paths, isOffice, fileName, stem);
        return new Snapshot
        {
            type = type,
            id = reqId,
            paths = paths,
            foregroundOffice = isOffice,
            foregroundWps = isWps,
            foregroundSelf = isSelf,
            foregroundApp = appName,
            foregroundName = fileName,
            foregroundStem = stem,
            hwnd = isOffice ? fg.ToInt64() : 0,
            rect = isOffice ? ReadRect(fg) : null,
            busy = busy
        };
    }

    static string Fingerprint(Snapshot s)
    {
        var sb = new StringBuilder();
        sb.Append(s.foregroundOffice ? '1' : '0')
          .Append(s.foregroundWps ? '1' : '0')
          .Append(s.foregroundSelf ? '1' : '0')
          .Append('|').Append(s.hwnd)
          .Append('|').Append(s.foregroundName ?? "")
          .Append('|').Append(s.foregroundStem ?? "");
        if (s.rect != null)
            sb.Append('|').Append(s.rect.x).Append(',').Append(s.rect.y).Append(',').Append(s.rect.width).Append(',').Append(s.rect.height);
        else
            sb.Append("|null");
        if (s.paths != null)
        {
            foreach (var p in s.paths)
                sb.Append('|').Append(p.active ? '*' : '-').Append(p.path).Append('>').Append(p.unc).Append('>').Append(p.mapped)
                  .Append(':').Append(p.app).Append(':').Append(p.hwndMatch).Append(':').Append(p.readOnly);
        }
        return sb.ToString();
    }

    // Separate STA so a busy CAD session cannot block the Office watcher.
    // Read only the active document. Never instantiate CAD or infer a path from a title.
    static object CadSample(IntPtr fg)
    {
        var rect = ReadRect(fg);
        object unavailable = new {type="cad",state="unknown",hwnd=fg.ToInt64(),rect=rect};
        object app=null, doc=null, again=null;
        try
        {
            bool busy;
            var t = Type.GetTypeFromProgID("AutoCAD.Application", false);
            if (t == null) return unavailable;
            var clsid = t.GUID;
            if (GetActiveObject(ref clsid,IntPtr.Zero,out app) != 0 || !MatchesWindow(app,fg)) return unavailable;
            doc=ReadProp(app,"ActiveDocument",out busy);
            if(doc==null) {
                object docs=ReadProp(app,"Documents",out busy);
                try {
                    object count=ReadProp(docs,"Count",out busy);
                    if(count!=null && Convert.ToInt32(count)==0)return new {type="cad",state="inactive"};
                } finally {Release(docs);}
                return unavailable;
            }
            string full=ReadProp(doc,"FullName",out busy) as string;
            string name=ReadProp(doc,"Name",out busy) as string;
            if(full==null || String.IsNullOrEmpty(name))return unavailable;
            string file=AbsolutePath(full);
            if(full.Length==0 && Regex.IsMatch(name,@"\.(dwg|dxf)$",RegexOptions.IgnoreCase))
                return new {type="cad",state="untitled",name=Path.GetFileName(name),hwnd=fg.ToInt64(),rect=rect};
            if(file.Length==0 || !String.Equals(Path.GetFileName(file),name,StringComparison.OrdinalIgnoreCase))return unavailable;
            if(!Regex.IsMatch(file,@"\.(dwg|dxf)$",RegexOptions.IgnoreCase))return new {type="cad",state="inactive"};
            object saved=ReadProp(doc,"Saved",out busy);
            if(!(saved is bool))return unavailable;
            string unc="",mapped="";
            ResolveAliases(file,false,out unc,out mapped);
            again=ReadProp(app,"ActiveDocument",out busy);
            if(again==null || !String.Equals(ReadProp(again,"FullName",out busy) as string,full,StringComparison.OrdinalIgnoreCase)
              || !saved.Equals(ReadProp(again,"Saved",out busy)) || !MatchesWindow(app,fg)) return unavailable;
            return new { type="cad",state=(bool)saved?"ready":"dirty",path=file,unc=unc,mapped=mapped,
                name=name,hwnd=fg.ToInt64(),rect=rect };
        }
        catch { return unavailable; }
        finally { Release(again); Release(doc); Release(app); }
    }

    static void CadLoop()
    {
        bool active=false;
        while (true) {
            try {
                IntPtr fg=GetForegroundWindow();
                uint pid;
                bool cad=GetWindowThreadProcessId(fg,out pid)!=0 && ProcessNameOf(pid)=="acad";
                if(cad) {
                    object sample=CadSample(fg);
                    if(GetForegroundWindow()==fg) { WriteLine(sample); active=true; }
                    else cad=false;
                }
                if(!cad && active) {WriteLine(new {type="cad",state="inactive"}); active=false;}
            } catch (IOException) { return; }
              catch { }
            Thread.Sleep(active?480:600);
        }
    }

    static int RunWatch(uint ownerPid,bool cad,bool office)
    {
        if(cad) {
            var observer=new Thread(CadLoop); observer.IsBackground=true;
            observer.SetApartmentState(ApartmentState.STA); observer.Start();
        }
        var commands = new ConcurrentQueue<string>();
        var running = true;
        var reader = new Thread(() =>
        {
            try
            {
                using (var sr = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)))
                {
                    string line;
                    while ((line = sr.ReadLine()) != null)
                    {
                        if (String.Equals(line.Trim(), "quit", StringComparison.OrdinalIgnoreCase)) break;
                        commands.Enqueue(line);
                    }
                }
            }
            catch { }
            finally { running = false; }
        });
        reader.IsBackground = true;
        reader.Start();

        IntPtr lastComHwnd = IntPtr.Zero;
        string lastComTitle = null;
        DateTime lastComTime = DateTime.MinValue;
        List<Candidate> cachedPaths = new List<Candidate>();
        string lastFingerprint = "";

        while (running)
        {
            string cmd;
            while (commands.TryDequeue(out cmd))
            {
                string trimmed = (cmd ?? "").Trim();
                if (trimmed.StartsWith("probe", StringComparison.OrdinalIgnoreCase))
                {
                    string reqId = trimmed.Length > 5 ? trimmed.Substring(5).Trim() : "";
                    var snap = CaptureOnce(ownerPid, "probe", reqId);
                    WriteLine(snap);
                }
                else if (trimmed.StartsWith("map ", StringComparison.OrdinalIgnoreCase))
                {
                    string rest = trimmed.Substring(4);
                    int space = rest.IndexOf(' ');
                    string reqId = space > 0 ? rest.Substring(0, space) : "";
                    string rawPath = space > 0 ? rest.Substring(space + 1) : rest;
                    string clean = AbsolutePath(rawPath);
                    string unc, mapped;
                    ResolveAliases(clean, true, out unc, out mapped);
                    WriteLine(new { type = "map", id = reqId, path = clean, unc = unc, mapped = mapped });
                }
            }

            IntPtr fg = GetForegroundWindow();
            bool isOffice, isWps, isSelf;
            string appName, rawTitle, fileName, stem;
            if(office) ReadForeground(fg, ownerPid, out isOffice, out isWps, out isSelf, out appName, out rawTitle, out fileName, out stem);
            else { isOffice=false; isSelf=false; rawTitle=""; }
            Snapshot current;
            if (!isOffice)
            {
                current = new Snapshot
                {
                    type = "state",
                    paths = new List<Candidate>(),
                    foregroundOffice = false,
                    foregroundWps = false,
                    foregroundSelf = isSelf,
                    foregroundApp = "",
                    foregroundName = "",
                    foregroundStem = "",
                    hwnd = 0,
                    rect = null,
                    busy = false
                };
            }
            else
            {
                bool titleChanged = fg != lastComHwnd || !String.Equals(rawTitle, lastComTitle, StringComparison.Ordinal);
                bool stale = (DateTime.UtcNow - lastComTime).TotalMilliseconds >= 1600;
                bool busy = false;
                if (titleChanged || stale)
                {
                    var fresh = QueryAllCom(fg, out busy);
                    // Preserve last known COM paths if user is editing a cell (COM busy) on the same window/title.
                    if (fresh.Count > 0 || !busy || titleChanged)
                    {
                        cachedPaths = fresh;
                        lastComHwnd = fg;
                        lastComTitle = rawTitle;
                    }
                    lastComTime = DateTime.UtcNow;
                }
                // Re-verify foreground window after COM call.
                IntPtr fg2 = GetForegroundWindow();
                bool isOffice2 = false, isWps2 = false, isSelf2 = false;
                string app2 = "", raw2 = "", name2 = "", stem2 = "";
                ReadForeground(fg2, ownerPid, out isOffice2, out isWps2, out isSelf2, out app2, out raw2, out name2, out stem2);
                if (fg2 != fg || !isOffice2)
                {
                    current = new Snapshot
                    {
                        type = "state",
                        paths = new List<Candidate>(),
                        foregroundOffice = false,
                        foregroundWps = false,
                        foregroundSelf = isSelf2,
                        foregroundApp = "",
                        foregroundName = "",
                        foregroundStem = "",
                        hwnd = 0,
                        rect = null,
                        busy = false
                    };
                }
                else
                {
                    var cloned = new List<Candidate>(cachedPaths.Count);
                    foreach (var c in cachedPaths)
                        cloned.Add(new Candidate { path = c.path, unc = c.unc, mapped = c.mapped, app = c.app, hwndMatch = c.hwndMatch, readOnly = c.readOnly });
                    MarkActive(cloned, true, name2, stem2);
                    current = new Snapshot
                    {
                        type = "state",
                        paths = cloned,
                        foregroundOffice = true,
                        foregroundWps = isWps2,
                        foregroundSelf = false,
                        foregroundApp = app2,
                        foregroundName = name2,
                        foregroundStem = stem2,
                        hwnd = fg.ToInt64(),
                        rect = ReadRect(fg),
                        busy = busy
                    };
                }
            }

            string fp = Fingerprint(current);
            if (!String.Equals(fp, lastFingerprint, StringComparison.Ordinal))
            {
                lastFingerprint = fp;
                WriteLine(current);
            }

            // Responsive when Office is active (for smooth window move/resize), ultra-light when idle.
            int sleepMs = isOffice ? 260 : 520;
            for (int slept = 0; slept < sleepMs && running && commands.IsEmpty; slept += 65)
                Thread.Sleep(65);
        }
        return 0;
    }

    // Read the local WPS registration on demand. Never execute a registry
    // command string, and never launch a user-configured default application.
    static string FindWps()
    {
        foreach (var hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            try
            {
                using (var root = RegistryKey.OpenBaseKey(hive, view))
                using (var key = root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\App Paths\wps.exe"))
                {
                    if (key == null) continue;
                    string file = (key.GetValue("") as string ?? "").Trim().Trim('"');
                    if (!Regex.IsMatch(file, @"^[A-Za-z]:\\") || !File.Exists(file) ||
                        !String.Equals(Path.GetFileName(file), "wps.exe", StringComparison.OrdinalIgnoreCase)) continue;
                    if (new DriveInfo(Path.GetPathRoot(file)).DriveType != DriveType.Fixed) continue;
                    var version = FileVersionInfo.GetVersionInfo(file);
                    if (!Regex.IsMatch(version.CompanyName ?? "", "Kingsoft|金山", RegexOptions.IgnoreCase) ||
                        !Regex.IsMatch(version.ProductName ?? "", "WPS", RegexOptions.IgnoreCase)) continue;
                    return Path.GetFullPath(file);
                }
            }
            catch (Exception) { }
        }
        return "";
    }

    [STAThread]
    static int Main(string[] args)
    {
        EnableDpiAwareness();
        StdOut = Console.OpenStandardOutput();
        if (args.Length == 1 && args[0] == "--find-wps")
        {
            WriteLine(new { exe = FindWps() });
            return 0;
        }
        if (args.Length == 1 && args[0] == "--check-read-only")
        {
            CheckReadOnly = true;
            WriteLine(CaptureOnce(0, "probe", ""));
            return 0;
        }
        bool watch = false, cad = false, office = true;
        uint ownerPid = 0;
        string mapArg = null;
        for (int i = 0; i < args.Length; i++)
        {
            if (args[i] == "--watch") watch = true;
            else if (args[i]=="--cad") cad=true;
            else if (args[i]=="--no-office") office=false;
            else if (args[i] == "--owner-pid" && i + 1 < args.Length) uint.TryParse(args[++i], out ownerPid);
            else if (args[i] == "--map" && i + 1 < args.Length) mapArg = args[++i];
            else return 2;
        }
        if (mapArg != null)
        {
            string clean = AbsolutePath(mapArg);
            if (clean.Length == 0)
            {
                WriteLine(new { paths = new Candidate[0], foregroundOffice = false, foregroundWps = false, foregroundName = "" });
                return 2;
            }
            string unc, mapped;
            ResolveAliases(clean, true, out unc, out mapped);
            WriteLine(new
            {
                paths = new[] { new Candidate { path = clean, unc = unc, mapped = mapped, active = false } },
                foregroundOffice = false,
                foregroundWps = false,
                foregroundName = ""
            });
            return 0;
        }
        if (watch) return RunWatch(ownerPid,cad,office);
        WriteLine(CaptureOnce(ownerPid, "probe", ""));
        return 0;
    }
}

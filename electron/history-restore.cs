using System;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

// Linked with the read-only probe, never with the Office Save entry point.
internal static partial class WpsProbe
{
    static bool SameDocument(string actual, string wanted)
    {
        string full = AbsolutePath(actual);
        if (full.Length == 0) return false;
        string unc, mapped;
        ResolveAliases(full, false, out unc, out mapped);
        foreach (string p in new[] { full, unc, mapped })
            if (String.Equals(p, wanted, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    // The normal pill only knows the active tab. Check the other open tabs too.
    internal static string CheckEditors(string wanted)
    {
        string ext = Path.GetExtension(wanted).ToLowerInvariant();
        string collection = ext.StartsWith(".xl") ? "Workbooks" :
            ext.StartsWith(".do") ? "Documents" :
            ext.StartsWith(".pp") || ext.StartsWith(".po") ? "Presentations" : "";
        if (collection == "") return "ok";
        foreach (var target in ComTargets)
        {
            if (collection != (target.Item3 == "ActiveWorkbook" ? "Workbooks" :
                target.Item3 == "ActiveDocument" ? "Documents" : "Presentations")) continue;
            object app = null, docs = null;
            try
            {
                Guid id = target.Item1;
                int hr = GetActiveObject(ref id, IntPtr.Zero, out app);
                if (hr != 0 || app == null) continue;
                bool busy;
                docs = ReadProp(app, collection, out busy);
                if (busy || docs == null) return "busy";
                object countValue = ReadProp(docs, "Count", out busy);
                if (busy || countValue == null) return "busy";
                int count = Convert.ToInt32(countValue);
                if (count > 512) return "busy";
                for (int i=1; i<=count; i++)
                {
                    object doc = null;
                    try
                    {
                        doc = docs.GetType().InvokeMember("Item",
                            BindingFlags.GetProperty | BindingFlags.Instance | BindingFlags.Public,
                            null, docs, new object[] { i });
                        object full = ReadProp(doc, "FullName", out busy);
                        if (busy || full == null) return "busy";
                        if (SameDocument(full as string, wanted)) return "open";
                    }
                    finally { Release(doc); }
                }
            }
            catch { return "busy"; }
            finally { Release(docs); Release(app); }
        }
        return "ok";
    }
}

internal static class HistoryRestore
{
    public class Request
    {
        public string dest {get;set;}
        public string temp {get;set;}
        public string backup {get;set;}
        public string before {get;set;}
        public string after {get;set;}
    }

    static string Digest(Stream input)
    {
        using (var h=SHA256.Create())
            return BitConverter.ToString(h.ComputeHash(input)).Replace("-","").ToLowerInvariant();
    }

    static bool Regular(string file)
    {
        return (File.GetAttributes(file) &
            (FileAttributes.ReparsePoint | FileAttributes.ReadOnly | FileAttributes.Directory)) == 0;
    }

    // ReplaceFile can fail after displacing the original. Only restore the
    // verified original, after releasing our read handle, and never overwrite
    // a file that has since appeared at the destination.
    static string RecoverDisplaced(Request r)
    {
        try
        {
            if (File.Exists(r.backup))
            {
                if (File.Exists(r.dest) || !Regular(r.backup)) return "verify";
                using (var original=File.Open(r.backup, FileMode.Open, FileAccess.Read, FileShare.None))
                    if (Digest(original)!=r.before) return "verify";
                File.Move(r.backup, r.dest);
            }
            if (!Regular(r.dest)) return "verify";
            using (var current=File.OpenRead(r.dest))
                return Digest(current)==r.before ? "unsupported" : "verify";
        }
        catch { return "verify"; }
    }

    internal static string Replace(Request r, Action<string,string,string,bool> replace)
    {
        string parent=Path.GetDirectoryName(r.dest);
        if (parent != Path.GetDirectoryName(r.temp) || parent != Path.GetDirectoryName(r.backup) ||
            !Path.GetFileName(r.temp).StartsWith(".doctrace-") || !r.temp.EndsWith(".part") ||
            r.backup != r.temp + ".previous" || File.Exists(r.backup) ||
            !Regular(r.dest) || !Regular(r.temp)) return "unsafe";
        for (var p=new DirectoryInfo(parent);p!=null;p=p.Parent)
            if ((p.Attributes & FileAttributes.ReparsePoint)!=0) return "unsafe";
        // No writing into the existing file. Require exclusive access first.
        using (File.Open(r.dest,FileMode.Open,FileAccess.ReadWrite,FileShare.None)) {}
        using (var staged=File.Open(r.temp, FileMode.Open, FileAccess.Read, FileShare.None))
            if (Digest(staged)!=r.after) return "changed";
        bool attempted=false;
        try
        {
            // Deny writes until the swap. If SMB refuses this sharing mode,
            // never retry the replacement without the writer exclusion.
            using (var current=File.Open(r.dest, FileMode.Open, FileAccess.Read, FileShare.Read|FileShare.Delete))
            {
                if (Digest(current)!=r.before) return "changed";
                attempted=true;
                replace(r.temp, r.dest, r.backup, false);
            }
        }
        catch
        {
            if (!attempted) throw;
            return RecoverDisplaced(r);
        }
        return "ok";
    }

    [STAThread]
    static void Main(string[] args)
    {
        string status="unsafe";
        try
        {
            string raw;
            using (var reader=new StreamReader(Console.OpenStandardInput(),Encoding.UTF8))
                raw=reader.ReadLine();
            var r=new JavaScriptSerializer().Deserialize<Request>(raw);
            if (args.Length==1 && Path.IsPathRooted(r.dest))
            {
                if (args[0]=="--check-open") status=WpsProbe.CheckEditors(r.dest);
                else if (args[0]=="--replace") status=Replace(r, File.Replace);
            }
        }
        catch (UnauthorizedAccessException) { status="denied"; }
        catch (IOException) { status="open"; }
        catch { status="unsafe"; }
        using (var writer=new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)))
            writer.WriteLine(status);
    }
}

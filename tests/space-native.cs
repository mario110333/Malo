using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Linq;
using System.Diagnostics;
using System.Collections.Generic;

internal static class SpaceReaderChecks {
    private sealed class SilentShell : ILocalLinkShell {
        public string Association(string extension) { return null; }
        public void Open(string path, IntPtr owner) { throw new Exception("Unexpected Open"); }
        public string Choose(string path, IntPtr owner) { throw new Exception("Unexpected chooser"); }
        public void Copy(string path) { throw new Exception("Unexpected clipboard"); }
    }
    private static int n = 0;
    private static void Check(string name, bool ok) {
        if (!ok) throw new Exception("Failed: " + name);
        Console.WriteLine("PASS " + name); n++;
    }
    private static string Field(object value, string key) {
        var p = value.GetType().GetProperty(key);
        return p == null ? null : (string)p.GetValue(value, null);
    }
    private static bool Fails(Action fn, string code) {
        try { fn(); }
        catch (DocumentFileError e) { return e.Code == code; }
        catch (OperationCanceledException) { return code == "cancelled"; }
        return false;
    }
    private static SpaceReader.Listing List(string[] roots, CancellationToken token) {
        var scope = new SpaceScope();
        foreach (var root in roots) scope.Allow(root);
        var paths = new List<string>();
        string cursor = null;
        SpaceReader.Listing page;
        do {
            var scan = scope.TakePage(cursor);
            page = scan.Next(token);
            if (page.paths.Length > SpaceReader.PagePaths || page.paths.Sum(p => p.Length) > 256 * 1024)
                throw new Exception("Page exceeds transport budget");
            scope.FinishPage(scan, page.next);
            paths.AddRange(page.paths);
            if (cursor != null && !Fails(() => scope.TakePage(cursor), "cancelled")) throw new Exception("Replayed cursor");
            cursor = page.next;
        } while(cursor != null);
        page.paths = paths.ToArray();
        return page;
    }
    private static void Main(string[] args) {
        var source = new CancellationTokenSource();
        var token = source.Token;
        string top = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "fixtures");
        string home = Path.Combine(top, "root"), extra = Path.Combine(top, "other");
        Directory.CreateDirectory(home); Directory.CreateDirectory(extra);
        string entry = Path.Combine(home, "入口#%.md");
        Directory.CreateDirectory(Path.Combine(home,"demo"));
        File.WriteAllText(entry, "# alpha", Encoding.UTF8);
        string txt = "Title\n\n#### 自由", raw = "demo/name %25#跳转.md", dest = Path.Combine(home, raw).Replace('/','\\');
        File.WriteAllText(dest,txt,Encoding.Unicode);
        File.WriteAllText(Path.Combine(home,"测试.markdown"),"sample");
        File.WriteAllText(Path.Combine(extra,"item.md"), "extra");
        File.WriteAllBytes(Path.Combine(home,"binary.md"), new byte[]{0,15,3});
        string[] none = new string[0];
        string[] granted = { SpaceReader.CheckedFolder(extra) };
        string good = "demo/name%20%2525%23%E8%B7%B3%E8%BD%AC.md?f#%E8%87%AA%E7%94%B1";
        var result = SpaceReader.Read(entry,entry,new []{good, "测试.markdown", "../other/item.md", "missing.md", "binary.md", "test.ps1", "%2E%2E/other/item.md", "http://example.invalid/foo.md", "//example.invalid/no.md", "a.md:alternate", "COM1.md", @"%5c%5cunsafe\file.md"},none,token);
        Check("Unicode local path, literal hash/percent", Field(result[0],"path")==dest);
        Check("UTF16 content", Field(result[0],"content")==txt);
        Check("target section and query", Field(result[0],"fragment")=="自由");
        string version = Field(result[0],"version");
        Check("digest matches Malo", version==DocumentFiles.FileVersion(dest));
        Check("extension .markdown", Field(result[1],"content")=="sample");
        string[] errors = {"outside-scope", "not-found", "encoding-required", "unsupported-format", "outside-scope", "link-protocol", "link-network-unavailable", "link-protocol", "link-invalid", "link-network-unavailable"};
        for(int i=0;i<errors.Length;i++){
            string actual=Field(result[i+2],"error");
            Check("error #"+(i+2)+" expected "+errors[i]+" got "+actual, actual==errors[i] && Field(result[i+2],"content")==null);
        }
        var file = SpaceReader.Read(entry,entry,new []{"../other/item.md"},granted,token)[0];
        Check("temporary additional root", Field(file,"content")=="extra");
        Check("scope not persisted", Field(SpaceReader.Read(entry,entry,new []{"../other/item.md"},none,token)[0],"error")=="outside-scope");
        var circular = SpaceReader.Read(entry,dest,new []{"../入口%23%25.md"},none,token);
        Check("nested relative to own folder", Field(circular[0],"content")=="# alpha");
        var next = Path.Combine(extra,"item.md");
        Check("disallow outside source", Fails(()=>SpaceReader.Read(entry,next,new[]{"item.md"},none,token),"outside-scope"));
        Check("allow explicitly granted source",Field(SpaceReader.Read(entry,next,new[]{"item.md"},granted,token)[0],"content")=="extra");
        Check("disallow drive roots", Fails(()=>SpaceReader.CheckedFolder(Path.GetPathRoot(top)),"outside-scope"));
        Check("disallow UNC entry", Fails(()=>SpaceReader.Entry(@"\\unreachable\entry.md"),"link-invalid"));
        Check("limit batch length", Fails(()=>SpaceReader.Read(entry,entry,new string[17],none,token),"invalid-request"));
        Check("reject root prefix siblings", !SpaceReader.Inside(home+"2\\fake.md",home));
        File.WriteAllText(dest,"updated");
        Check("digest updates after edit",Field(SpaceReader.Read(entry,entry,new[]{good},none,token)[0],"version")!=version);
        File.WriteAllText(Path.Combine(home,"large.md"),new string('u',2097153),new UTF8Encoding(false));
        File.WriteAllText(Path.Combine(home,"max.md"),new string('u',2097152),new UTF8Encoding(false));
        var big = SpaceReader.Read(entry,entry,new[]{"large.md","max.md","max.md",good},none,token);
        Check("byte limits",Field(big[0],"error")=="too-large"&&Field(big[1],"content").Length==2097152&&Field(big[2],"content").Length==2097152&&Field(big[3],"error")=="batch-limit");
        File.WriteAllText(Path.Combine(home,"below.md"),new string('u',2097151),new UTF8Encoding(false));
        File.WriteAllText(Path.Combine(home,"byte.md"),"x",new UTF8Encoding(false));
        var border = SpaceReader.Read(entry,entry,new[]{"below.md","max.md","byte.md","byte.md"},none,token);
        Check("2 MiB and 4 MiB minus one, exact, plus one",Field(border[0],"content").Length==2097151 && Field(border[1],"content").Length==2097152 && Field(border[2],"content")=="x" && Field(border[3],"error")=="batch-limit");
        Check("reparse blocked",Field(SpaceReader.Read(entry,entry,new[]{"junction/item.md"},none,token)[0],"error")=="link-reparse-unavailable");

        var shell = new LocalLinks(new SilentShell());
        Check("explicit open regular file", SpaceReader.Open(entry,dest,none,shell,token)==dest);
        Check("open blocked outside", Fails(()=>SpaceReader.Open(entry,next,none,shell,token),"outside-scope"));
        Check("open via grant", SpaceReader.Open(entry,next,granted,shell,token)==next);
        Check("open blocks junction", Fails(()=>SpaceReader.Open(entry,Path.Combine(home,"junction","item.md"),none,shell,token),"link-reparse-unavailable"));
        Check("no junction as source", Fails(()=>SpaceReader.Read(entry,Path.Combine(home,"junction","item.md"),new[]{good},none,token),"link-reparse-unavailable"));
        Check("no junction grant", Fails(()=>SpaceReader.CheckedFolder(Path.Combine(home,"junction")),"link-reparse-unavailable"));
        Check("reject non-md target", Fails(()=>SpaceReader.Open(entry,Path.Combine(home,"test.txt"),none,shell,token),"unsupported-format"));
        var mz = new byte[64]; mz[0]=(byte)'M'; mz[1]=(byte)'Z'; mz[4]=1; mz[2]=64; mz[8]=2;
        var mzPath = Path.Combine(home,"mislabelled.md");
        File.WriteAllBytes(mzPath,mz);
        Check("blocked executable header", Fails(()=>SpaceReader.Open(entry,mzPath,none,shell,token),"link-executable-blocked"));
        Check("no grants means no directory enumeration", List(none,token).paths.Length==0);
        var ignored = Directory.CreateDirectory(Path.Combine(home,"node_modules"));
        File.WriteAllText(Path.Combine(ignored.FullName,"noise.md"),"noise");
        var hidden = Path.Combine(home,"hidden.md");
        File.WriteAllText(hidden, "hidden"); File.SetAttributes(hidden,FileAttributes.Hidden);
        File.WriteAllText(Path.Combine(home,"instructions.txt"),"ignored");
        var md = Path.Combine(home,"manual.markdown");
        File.WriteAllText(md, "[entry](入口%23%25.md)");
        var before=File.GetLastWriteTimeUtc(md);
        var listing = List(new[]{home,Path.Combine(home,"demo")}, token);
        Check("list covers unlinked, reverse, and nested", Array.IndexOf(listing.paths,md)>=0 && Array.IndexOf(listing.paths,dest)>=0 && Array.IndexOf(listing.paths,entry)>=0);
        Check("exclude hidden, project internals, junction", !listing.limited && listing.skipped==3 && Array.TrueForAll(listing.paths,p=>p!=hidden && !p.Contains("junction") && !p.Contains("node_modules") && !p.EndsWith(".txt")));
        Check("overlapping scopes deduplicated and sorted",listing.paths.Distinct(StringComparer.OrdinalIgnoreCase).Count()==listing.paths.Length && listing.paths.OrderBy(x=>x,StringComparer.OrdinalIgnoreCase).SequenceEqual(listing.paths));
        var added=Path.Combine(home,"new.md"); File.WriteAllText(added,"new");
        Check("new file on refresh",Array.IndexOf(List(new[]{home},token).paths,added)>=0);
        Check("directory removed",List(new[]{Path.Combine(top,"missing-folder")},token).inaccessible==1);
        var deep = Directory.CreateDirectory(Path.Combine(top,"deep")).FullName;
        string nested = deep;
        for (int i=1; i<=49; i++) {
            nested = Directory.CreateDirectory(Path.Combine(nested,"d")).FullName;
            if (i<47) continue;
            File.WriteAllText(Path.Combine(nested,"x.md"),"x");
            var level = List(new[]{deep},token);
            Check("depth "+i, level.paths.Length==Math.Min(2,i-46) && level.skipped==(i==49?1:0) && level.limited==(i==49));
        }
        var empty = Directory.CreateDirectory(Path.Combine(top,"empty")).FullName;
        for (int i=1;i<=256;i++) {
            Directory.CreateDirectory(Path.Combine(empty,i.ToString()));
            if(i<254)continue;
            var scan = new SpaceReader.DirectoryScan(new[]{empty});
            var page = scan.Next(token);
            Check("directory page "+(i+1), page.paths.Length==0 && !page.limited && (page.next!=null)==(i==256));
        }
        var preview=SpaceReader.Read(entry,entry,new[]{"manual.markdown"},none,token);
        Check("read leaves unmodified bytes",Field(preview[0],"content")=="[entry](入口%23%25.md)" && before==File.GetLastWriteTimeUtc(md) && File.ReadAllText(md)==Field(preview[0],"content"));

        var grant = new SpaceScope();
        grant.Allow(extra); grant.Pending.Add("one"); grant.Pending.Add("two");
        var cancelIds = new HashSet<string>();
        var replaced = grant.TakePage(null);
        var first = grant.TakePage(null);
        Check("new scan rejects late pages", Fails(()=>grant.FinishPage(replaced,"late"),"cancelled"));
        grant.FinishPage(first, "page2");
        Check("cursor not transferable", Fails(()=>new SpaceScope().TakePage("page2"),"cancelled"));
        grant.Revoke(id=>cancelIds.Add(id));
        Check("revoke rejects next page", Fails(()=>grant.TakePage("page2"),"cancelled"));
        Check("revoke cancels pending", grant.Roots.Count==0 && cancelIds.SetEquals(new[]{"one","two"}));
        Check("late post invalidated", Fails(grant.Check,"cancelled"));
        Check("late picker invalidated", Fails(()=>grant.Allow(extra),"cancelled"));
        var renewed = new SpaceScope(); renewed.Allow(extra); renewed.Check();
        Check("regrant does not restore old response", Fails(grant.Check,"cancelled") && renewed.Roots.Count==1);
        Check("drive-root entry not recursive",!SpaceReader.Inside(entry,Path.GetPathRoot(entry)));
        if (args.Length>0 && args[0]=="--stress") {
            var bigRoot = Directory.CreateDirectory(Path.Combine(top,"many")).FullName;
            var dirs = Enumerable.Range(0,32).Select(i=>Directory.CreateDirectory(Path.Combine(bigRoot,"d"+i)).FullName).ToArray();
            for(int i=0;i<=SpaceReader.MaxPaths;i++) {
                if (i>=SpaceReader.MaxPaths-1 || (i>=8191 && i<=8193) || (i>=1199 && i<=1201) || (i>=1023 && i<=1025)) {
                    var at = List(new[]{bigRoot}, token);
                    Check("count "+i+" complete", at.paths.Distinct().Count()==i && !at.limited && at.inaccessible==0);
                }
                File.WriteAllText(Path.Combine(dirs[i%dirs.Length],i+".md"),"# Doc "+i+"\n\n[return](../main.md)\n");
            }
            var watch=Stopwatch.StartNew();
            var all=List(new[]{bigRoot},token);
            watch.Stop();
            Console.WriteLine("LIST ms " + watch.Elapsed.TotalMilliseconds);
            Check("stop with explicit partial coverage", all.paths.Length==SpaceReader.MaxPaths && all.limited);
            watch.Restart();
            int total=0;
            var samples = new List<double>();
            for(int i=0;i<all.paths.Length;i+=SpaceReader.MaxItems) {
                long tick=watch.ElapsedTicks;
                var values=SpaceReader.Read(entry,entry,all.paths.Skip(i).Take(SpaceReader.MaxItems).ToArray(),new[]{bigRoot},token);
                total+=values.Count(item=>Field(item,"content")!=null);
                samples.Add((watch.ElapsedTicks-tick)*1000.0/Stopwatch.Frequency);
            }
            watch.Stop();
            samples.Sort();
            Console.WriteLine("READ " + total + " ms " + watch.Elapsed.TotalMilliseconds + " batch P95 ms " + samples[(int)Math.Ceiling(samples.Count*0.95)-1]);
            Check("large corpus fully accessible up to limit",total==all.paths.Length);
        }

        source.Cancel();
        Check("cancelled list",Fails(()=>List(granted,token),"cancelled"));
        Check("cancelled open",Fails(()=>SpaceReader.Open(entry,dest,none,shell,token),"cancelled"));
        Check("cancelled request",Fails(()=>SpaceReader.Read(entry,entry,new[]{good},none,token),"cancelled"));
        Console.WriteLine("TOTAL " + n);
    }
}

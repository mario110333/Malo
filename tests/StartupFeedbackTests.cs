using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Reflection;
using System.Diagnostics;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.WinForms;

internal static class StartupFeedbackTests
{
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    private static readonly List<object> Results = new List<object>();
    private static async Task Wait(Func<Task<bool>> predicate, string description) {
        var clock = Stopwatch.StartNew();
        while (!await predicate()) { if (clock.ElapsedMilliseconds > 45000) throw new Exception("Timeout: " + description); await Task.Delay(25); }
    }
    private static WebView2 View(ReaderForm form) { return (WebView2)typeof(ReaderForm).GetField("view", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form); }
    // Inspect the fixture before constructing ReaderForm. A directory created
    // by this launch must never change which origin the test expects.
    private static string ExpectedOrigin(string profile, bool baseline = false) {
        bool legacy = Directory.Exists(Path.Combine(profile, "WebView2"));
        if ((legacy || baseline) && Directory.Exists(Path.Combine(profile, "WebView2-Local")))
            throw new InvalidOperationException("Unexpected local profile in a legacy startup fixture.");
        // The matched 2.11.3 baseline always creates the legacy profile.
        return baseline || legacy ? "https://moonreader.local" : "https://127.0.0.83";
    }
    private static bool NavigationRequested(ReaderForm form, string origin) {
        var view = View(form);
        return view.CoreWebView2 != null && view.Source != null && view.Source.AbsoluteUri == origin + "/index.html";
    }
    private static Task<string> JS(ReaderForm form, string script) { return View(form).CoreWebView2.ExecuteScriptAsync(script); }
    private static void Check(bool condition, string description) { if (!condition) throw new Exception(description); Console.WriteLine("PASS: " + description); }
    private static void CheckSource(string web, string nativeSource) {
        string html = File.ReadAllText(Path.Combine(web, "index.html"));
        Check(Regex.Matches(html, "class=\"startup-track\"").Count == 1 && Regex.Matches(html, "class=\"startup-fill\"").Count == 1 && !html.Contains("data-reached"), "startup has one continuous track and one fill");
        Check(html.Contains("prefers-reduced-motion") && Regex.IsMatch(html, "\\.startup-fill\\s*\\{\\s*transition\\s*:\\s*none"), "reduced motion disables HTML progress transition");
        Check(Regex.IsMatch(html, "transition\\s*:\\s*transform\\s+280ms") && html.Contains("scaleX("), "HTML fill advances through a short transform transition");
        string native = File.ReadAllText(Path.Combine(nativeSource, "MoonReader.cs"));
        string stop = Regex.Match(native, @"(?s)private void StopFrames\(\)\s*\{(.*?)\n    \}").Groups[1].Value;
        Check(native.Contains("ClientAnimationsEnabled()") && native.Contains("SystemParametersInfo(0x1042")
            && stop.Contains("frameTimer.Dispose()") && stop.Contains("progressTimer.Stop()")
            && Regex.IsMatch(native, @"StopFrames\(\);\s*progressTimer\.Dispose\(\);"),
            "native animation honors client preference and releases the frame and fallback timers");
        Check(native.Contains("Invalidate(ProgressBounds())") && native.Contains("OnVisibleChanged") && !native.Contains("i < 4; i++"), "native continuous fill repaints only its track and stops when hidden");
    }
    private static ReaderForm Create(string profile, string web, string fixture) {
        var form = new ReaderForm(fixture == null ? new string[0] : new[] { fixture }, profile, web, false);
        form.ShowInTaskbar = false; form.StartPosition = FormStartPosition.Manual; form.Location = new System.Drawing.Point(60, 60);
        return form;
    }
    private static async Task Close(ReaderForm form) { form.Close(); await Wait(() => Task.FromResult(form.IsDisposed), "normal close handshake"); }
    private static async Task Sample(string profile, string web, string fixture, string name, bool baseline, string output) {
        string origin = ExpectedOrigin(profile, baseline);
        var clock = Stopwatch.StartNew();
        using (var form = Create(profile, web, fixture)) {
            form.Show();
            await Wait(() => Task.FromResult(NavigationRequested(form, origin)), "WebView2 initialization and navigation to " + origin);
            await Wait(async () => await JS(form, "!!document.querySelector('.reader-shell')") == "true", "reader shell");
            if (!baseline) await Wait(async () => await JS(form, "!document.getElementById('startup-shell') && window.__maloNativeStartup?.pending===false && window.__maloStartupMarks?.some(m=>m.stage==='complete')") == "true", "startup completion");
            if (fixture != null || name == "reopen-file") {
                // Current headings include hidden controls. Compare the title
                // itself and verify that the sample paragraph was laid out.
                await Wait(async () => await JS(form, @"(()=>{
                    const h=document.querySelector('article h1'), p=document.querySelector('article p');
                    return !!h?.getClientRects().length && (h.getAttribute('aria-label') ?? h.textContent)==='Startup fixture'
                        && !!p?.getClientRects().length && p.innerText.trim()==='Synthetic Markdown reading paragraph.';
                })()") == "true", "initial or restored document rendered");
            }
            await JS(form, "window.__startupReadyFrames=false;requestAnimationFrame(()=>requestAnimationFrame(()=>{window.__startupReadyFrames=true;}));");
            await Wait(async () => await JS(form, "window.__startupReadyFrames===true") == "true", "two ready frames");
            long elapsed = clock.ElapsedMilliseconds;
            Check(await JS(form, "location.origin") == Json.Serialize(origin), "reader origin: " + origin);
            string marks = await JS(form, "window.__maloStartupMarks||[]");
            string paint = await JS(form, "performance.getEntriesByType('paint').map(x=>({name:x.name,time:x.startTime}))");
            string frames = await JS(form, "window.__startupFrameProbe||null");
            if (!baseline) {
                Check(await JS(form, "window.__maloNativeStartup.host===true && window.__maloNativeStartup.pending===false") == "true", "real host handshake completes: " + name);
                Check(await JS(form, "!document.getElementById('startup-shell')") == "true", "feedback exits without waiting for animation: " + name);
            }
            Results.Add(new { name = name, elapsedMs = elapsed, marks = Json.DeserializeObject(marks), paint = Json.DeserializeObject(paint), frames = Json.DeserializeObject(frames), profile = profile, origin = origin, runtime = "real WinForms WebView2", baseline = baseline });
            Console.WriteLine("SAMPLE: " + name + " " + elapsed + "ms; " + marks);
            await Close(form);
        }
    }
    private static async Task EarlyClose(string root, string web) {
        Exception callbackFailure = null;
        System.Threading.ThreadExceptionEventHandler capture = delegate(object sender, System.Threading.ThreadExceptionEventArgs e) { callbackFailure = e.Exception; };
        Application.ThreadException += capture;
        try {
            using (var form = Create(Path.Combine(root, "early-close-profile"), web, null)) {
                form.Show();
                var initializing = typeof(ReaderForm).GetField("startupInitializing", BindingFlags.Instance | BindingFlags.NonPublic);
                await Wait(() => Task.FromResult(initializing != null && (bool)initializing.GetValue(form)), "initialization starts before early close");
                Check(initializing != null && (bool)initializing.GetValue(form), "early close interrupts asynchronous initialization");
                form.Close();
                Check(form.IsDisposed, "startup close releases the window before the bridge is ready");
                await Wait(() => Task.FromResult(!(bool)initializing.GetValue(form)), "closed initialization exits");
                Check(callbackFailure == null, "early close has no unhandled UI callback exception");
            }
        } finally { Application.ThreadException -= capture; }
    }
    private static async Task ProfileProtection(string root, string web) {
        foreach (string scenario in new[] { "conflict", "missing", "wrong-type" }) {
            string profile = Directory.CreateDirectory(Path.Combine(root, scenario + "-profile")).FullName;
            string legacy = Path.Combine(profile, "WebView2"), local = Path.Combine(profile, "WebView2-Local");
            var sentinels = new List<string>();
            if (scenario == "conflict") {
                foreach (string folder in new[] {legacy, local})
                    sentinels.Add(Path.Combine(Directory.CreateDirectory(folder).FullName, "original.txt"));
            } else if (scenario == "missing") {
                sentinels.Add(Path.Combine(Directory.CreateDirectory(Path.Combine(profile, "save-recovery")).FullName, "pending.receipt"));
            } else sentinels.Add(legacy);
            foreach (string file in sentinels) File.WriteAllText(file, file);
            using (var form = Create(profile, web, null)) {
                form.Show();
                await Wait(() => Task.FromResult(form.Controls.Find("startup-retry", true).Any(control => control.Visible)), scenario + " should offer retry");
                Check(View(form).CoreWebView2 == null && sentinels.All(file => File.ReadAllText(file) == file)
                    && Directory.Exists(local) == (scenario == "conflict") && Directory.Exists(legacy) == (scenario == "conflict"),
                    scenario + " stops before navigation and keeps existing data");
                await Close(form);
            }
        }
    }
    private static async Task Failure(string root, string web) {
        await ProfileProtection(root, web);
        string broken = Path.Combine(root, "broken-web"); Directory.CreateDirectory(broken);
        string nativeProfile = Path.Combine(root, "native-failure-profile");
        string nativeOrigin = ExpectedOrigin(nativeProfile);
        using (var form = Create(nativeProfile, broken, null)) {
            form.Show();
            await Wait(() => Task.FromResult(form.Controls.Find("startup-retry", true).Any(control => control.Visible)), "native initialization failure feedback");
            Check(form.Controls.Find("startup-close", true).Any(control => control.Visible && control.Enabled), "native error can close");
            Check(form.Controls.Find("startup-retry", true).Any(control => control.Enabled), "native error can retry");
            foreach (string source in Directory.GetFiles(web, "*", SearchOption.AllDirectories)) {
                string target = Path.Combine(broken, source.Substring(web.TrimEnd(Path.DirectorySeparatorChar).Length + 1));
                Directory.CreateDirectory(Path.GetDirectoryName(target)); File.Copy(source, target);
            }
            ((Button)form.Controls.Find("startup-retry", true)[0]).PerformClick();
            await Wait(() => Task.FromResult(NavigationRequested(form, nativeOrigin)), "native retry initialization at " + nativeOrigin);
            await Wait(async () => await JS(form, "!!document.querySelector('.reader-shell') && !document.getElementById('startup-shell')") == "true", "native retry reaches reader");
            Check(true, "native missing resources recover through retry");
            await Close(form);
        }
        string index = Path.Combine(broken, "index.html"); string original = File.ReadAllText(index);
        string damaged = Regex.Replace(original, "(<script\\b[^>]*type=\"module\"[^>]*src=\")[^\"]+", "$1./missing-entry.js");
        if (damaged == original) throw new Exception("Production module entry not found in failure fixture.");
        File.WriteAllText(index, damaged, new UTF8Encoding(false));
        string htmlProfile = Path.Combine(root, "html-failure-profile");
        string htmlOrigin = ExpectedOrigin(htmlProfile);
        using (var form = Create(htmlProfile, broken, null)) {
            form.Show(); await Wait(() => Task.FromResult(NavigationRequested(form, htmlOrigin)), "HTML failure initialization at " + htmlOrigin);
            await Wait(async () => await JS(form, "document.getElementById('startup-shell')?.dataset.stage==='error' && document.getElementById('startup-retry')?.getClientRects().length>0") == "true", "HTML resource failure feedback");
            Check(await JS(form, "!document.getElementById('startup-close').hidden") == "true", "HTML error keeps native close available");
            File.WriteAllText(index, original, new UTF8Encoding(false)); await JS(form, "document.getElementById('startup-retry').click()");
            await Wait(async () => await JS(form, "!!document.querySelector('.reader-shell') && !document.getElementById('startup-shell')") == "true", "HTML retry reaches reader");
            Check(true, "HTML missing module recovers without replacing library"); await Close(form);
        }
    }
    private static async Task Run(string root, string web, string mode, bool baseline, int characters) {
        if (mode == "recovery") { await EarlyClose(root, web); await Failure(root, web); return; }
        string fixture = Path.Combine(root, "startup-fixture.md");
        string content = "# Startup fixture\n\n" + String.Concat(Enumerable.Repeat("Synthetic Markdown **reading** paragraph.\n\n", Math.Max(1, characters / 42)));
        File.WriteAllText(fixture, content, new UTF8Encoding(false));
        if (mode == "suite") {
            await Sample(Path.Combine(root, "empty-profile"), web, null, "first-empty", baseline, root);
            await Sample(Path.Combine(root, "empty-profile"), web, null, "reopen-empty", baseline, root);
        }
        await Sample(Path.Combine(root, "document-profile"), web, fixture, "initial-file", baseline, root);
        await Sample(Path.Combine(root, "document-profile"), web, null, "reopen-file", baseline, root);
        Check(File.ReadAllBytes(fixture).SequenceEqual(new UTF8Encoding(false).GetBytes(content)), "startup and reopen preserve original fixture bytes");
        if (mode == "suite" && !baseline) { await EarlyClose(root, web); await Failure(root, web); }
        File.WriteAllText(Path.Combine(root, "samples.json"), Json.Serialize(new { environment = "new isolated profile is not an OS cold-cache run", characters = content.Length, samples = Results }), new UTF8Encoding(false));
    }
    [STAThread]
    public static void Main(string[] args) {
        using (var watchdog = new System.Threading.Timer(delegate { Console.Error.WriteLine("Startup test watchdog expired."); Environment.Exit(1); }, null, 240000, System.Threading.Timeout.Infinite)) {
            Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
            string root = Path.GetFullPath(args[0]), web = Path.GetFullPath(args[1]); Directory.CreateDirectory(root);
            var context = new ApplicationContext(); EventHandler start = null;
            start = async delegate {
                Application.Idle -= start;
                try { if (args[2] == "suite" && args[3] != "baseline") CheckSource(web, args[5]); await Run(root, web, args[2], args[3] == "baseline", Convert.ToInt32(args[4])); Console.WriteLine("ALL PASS: startup feedback; " + root); }
                catch (Exception error) { Console.Error.WriteLine(error); Environment.ExitCode = 1; }
                finally { context.ExitThread(); }
            };
            Application.Idle += start; Application.Run(context);
        }
    }
}

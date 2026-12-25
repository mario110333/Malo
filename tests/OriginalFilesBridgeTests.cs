using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.WinForms;

internal static class OriginalFilesBridgeTests
{
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024 };
    private static int checks;
    private delegate bool EnumWindow(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindow callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumWindow callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder text, int count);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, string text);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
    private static void Check(bool value, string label) { if (!value) throw new Exception(label); checks++; Console.WriteLine("PASS: " + label); }
    private static async Task Wait(Func<Task<bool>> predicate, string label) {
        var timer = Stopwatch.StartNew();
        while (!await predicate()) { if (timer.ElapsedMilliseconds > 20000) throw new Exception("Timeout: " + label); await Task.Delay(40); }
    }
    private static async Task DrivePicker(string path) {
        IntPtr dialog = IntPtr.Zero, edit = IntPtr.Zero; uint own = (uint)Process.GetCurrentProcess().Id;
        await Wait(() => {
            EnumWindows(delegate(IntPtr window, IntPtr ignored) {
                uint process; GetWindowThreadProcessId(window, out process);
                var caption = new StringBuilder(200); GetWindowText(window, caption, caption.Capacity);
                if (process == own && caption.ToString() == "选择原件") dialog = window;
                return true;
            }, IntPtr.Zero);
            if (dialog != IntPtr.Zero) EnumChildWindows(dialog, delegate(IntPtr window, IntPtr ignored) {
                var kind = new StringBuilder(100); GetClassName(window, kind, kind.Capacity);
                if (kind.ToString() == "Edit" && (GetDlgCtrlID(window) == 1001 || GetDlgCtrlID(window) == 1148)) edit = window;
                return true;
            }, IntPtr.Zero);
            return Task.FromResult(dialog != IntPtr.Zero && (path == null || edit != IntPtr.Zero));
        }, "original system picker");
        if (path != null) SendMessage(edit, 0x000C, IntPtr.Zero, path);
        IntPtr button = GetDlgItem(dialog, path == null ? 2 : 1);
        if (button == IntPtr.Zero) throw new Exception("Original picker command missing.");
        PostMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero);
    }
    private static async Task<Dictionary<string, object>> Request(WebView2 view, string operation, string path = null, string expected = null, bool background = false) {
        string id = Guid.NewGuid().ToString("N");
        await view.ExecuteScriptAsync("chrome.webview.postMessage(" + Json.Serialize("file:" + Json.Serialize(new { requestId = id, operation = operation, path = path, expectedVersion = expected, background = background })) + ")");
        return await Result(view, id);
    }
    private static async Task<Dictionary<string, object>> Result(WebView2 view, string id) {
        string access = "window.__originalResults[" + Json.Serialize(id) + "]";
        await Wait(async () => await view.ExecuteScriptAsync("!!" + access) == "true", "original native result " + id);
        return Json.Deserialize<Dictionary<string, object>>(await view.ExecuteScriptAsync(access));
    }
    private static Dictionary<string, object> Data(Dictionary<string, object> result) { return (Dictionary<string, object>)result["result"]; }
    private static bool Error(Dictionary<string, object> result, string code) { return !(bool)result["ok"] && (string)((Dictionary<string, object>)result["error"])["code"] == code; }
    private static async Task Run(ReaderForm form, WebView2 view, string root) {
        await Wait(async () => view.CoreWebView2 != null && await view.ExecuteScriptAsync("!!window.__originalResults") == "true", "isolated static shell");
        string profile = Path.Combine(root, "profile"), permission = Path.Combine(profile, "original-files.json");
        string original = Path.Combine(root, "external.pdf"); File.WriteAllText(original, "%PDF-1.7\nfirst source\n%%EOF", new UTF8Encoding(false));
        string first = DocumentFiles.Version(File.ReadAllBytes(original));
        Check(Error(await Request(view, "original-stat", original, null, true), "not-opened") && !File.Exists(permission), "unknown original path is denied without creating permission");
        var cancel = Task.Run(() => DrivePicker(null));
        var cancelled = await Request(view, "original-pick"); await cancel;
        Check(Error(cancelled, "cancelled") && !File.Exists(permission), "real picker cancellation leaves original permission untouched");
        var select = Task.Run(() => DrivePicker(original));
        var picked = await Request(view, "original-pick"); await select;
        var bytes = Data(picked);
        Check((bool)picked["ok"] && (string)bytes["byteVersion"] == first && (string)bytes["mediaType"] == "application/pdf" && !bytes.ContainsKey("content"), "real picker returns complete byte identity without a text document");
        Check(DocumentFiles.Version(Convert.FromBase64String((string)bytes["base64"])) == first && DocumentFiles.Version(File.ReadAllBytes(original)) == first && File.Exists(permission), "picker preserves original and persists isolated read permission");
        Check(!File.Exists(Path.Combine(profile, "opened-files.json")), "original picker does not change Markdown file grants");
        using (var reopened = new ReaderForm(new string[0], profile, Path.Combine(root, "web"), false)) {
            var grants = (HashSet<string>)typeof(ReaderForm).GetField("openedOriginalPaths", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(reopened);
            Check(grants.Contains(original), "original permission survives reopening isolated profile");
        }
        File.WriteAllText(original, "%PDF-1.7\nexternal new source\n%%EOF", new UTF8Encoding(false));
        string newest = DocumentFiles.Version(File.ReadAllBytes(original));
        var changed = Data(await Request(view, "original-stat", original, null, true));
        Check((bool)changed["exists"] && (string)changed["byteVersion"] == newest && Convert.ToInt64(changed["byteLength"]) == new FileInfo(original).Length, "real background stat detects full external byte change");
        Check(Error(await Request(view, "original-read", original, first, true), "changed") && DocumentFiles.Version(File.ReadAllBytes(original)) == newest, "stale expected version rejects without changing new original");
        Check((string)Data(await Request(view, "original-read", original, newest, true))["byteVersion"] == newest, "background read accepts the latest expected version");
        string invalid = Path.Combine(root, "invalid.pdf"); File.WriteAllText(invalid, "invalid source");
        string permissionsBefore = File.ReadAllText(permission);
        var invalidSelect = Task.Run(() => DrivePicker(invalid));
        var invalidPicked = await Request(view, "original-pick"); await invalidSelect;
        Check(Error(invalidPicked, "invalid-original") && File.ReadAllText(permission) == permissionsBefore && File.ReadAllText(invalid) == "invalid source", "invalid real picker source neither grants access nor changes originals");
        var run = typeof(ReaderForm).GetMethod("RunBackgroundRead", BindingFlags.Instance | BindingFlags.NonPublic);
        using (var release = new ManualResetEventSlim(false)) {
            int active = 0;
            Func<CancellationToken, object> blocking = token => { Interlocked.Increment(ref active); try { release.Wait(token); return new { content = "" }; } finally { Interlocked.Decrement(ref active); } };
            var firstRead = (Task<object>)run.Invoke(form, new object[] { "blocking-one", blocking });
            var secondRead = (Task<object>)run.Invoke(form, new object[] { "blocking-two", blocking });
            Exception queueFailure = null;
            try {
                await Wait(() => Task.FromResult(Interlocked.CompareExchange(ref active, 0, 0) == 2), "two active native read slots");
                string queued = Guid.NewGuid().ToString("N");
                await view.ExecuteScriptAsync("chrome.webview.postMessage(" + Json.Serialize("file:" + Json.Serialize(new { requestId = queued, operation = "original-read", path = original, background = true })) + ")");
                var pending = (Dictionary<string, CancellationTokenSource>)typeof(ReaderForm).GetField("backgroundRequests", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
                await Wait(() => Task.FromResult(pending.ContainsKey(queued)), "queued original read");
                await view.ExecuteScriptAsync("chrome.webview.postMessage(" + Json.Serialize("file:" + Json.Serialize(new { requestId = "cancel-original", operation = "cancel-request", targetRequestId = queued })) + ")");
                var stopped = await Result(view, queued);
                Check(Error(stopped, "cancelled") && active == 2 && !pending.ContainsKey(queued), "actual bridge cancellation drains queued original read and preserves neighbors");
            } catch (Exception error) { queueFailure = error; }
            finally { release.Set(); }
            await Task.WhenAll(firstRead, secondRead);
            if (queueFailure != null) throw queueFailure;
        }
        Check((bool)(await Request(view, "original-read", original, newest, true))["ok"], "read slots remain reusable after original cancellation");
        File.Delete(original);
        var gone = Data(await Request(view, "original-stat", original, null, true));
        Check(!(bool)gone["exists"] && gone["byteVersion"] == null && gone["byteLength"] == null && !File.Exists(original), "actual missing stat returns null identity without recreating file");
        Check(Error(await Request(view, "original-read", original, null, true), "not-found"), "actual missing original read returns not-found");
        string markdown = Path.Combine(root, "manual.md"); File.WriteAllText(markdown, "# preserved manual draft", new UTF8Encoding(false));
        typeof(ReaderForm).GetMethod("GrantFile", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { markdown });
        var text = Data(await Request(view, "read", markdown, null, true));
        Check((string)text["content"] == "# preserved manual draft" && (bool)Data(await Request(view, "stat", markdown, null, true))["exists"], "existing Markdown background read and stat remain intact");
    }
    [STAThread]
    public static void Main(string[] args) {
        using (var watchdog = new System.Threading.Timer(delegate { Console.Error.WriteLine("Original bridge watchdog expired."); Environment.Exit(1); }, null, 120000, Timeout.Infinite)) {
            Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
            string root = Path.GetFullPath(args[0]), web = Path.Combine(root, "web"); Directory.CreateDirectory(web);
            File.WriteAllText(Path.Combine(web, "index.html"), "<!doctype html><meta charset='utf-8'><title>Original bridge test</title><script>window.__originalResults={};chrome.webview.addEventListener('message',e=>{if(e.data.type==='file-result')window.__originalResults[e.data.requestId]=e.data});chrome.webview.postMessage('ready');chrome.webview.postMessage('startup-complete');</script>", new UTF8Encoding(false));
            var form = new ReaderForm(new string[0], Path.Combine(root, "profile"), web, false);
            form.ShowInTaskbar = false; form.Opacity = 0; form.StartPosition = FormStartPosition.Manual; form.Location = new System.Drawing.Point(-20000, -20000);
            var view = (WebView2)typeof(ReaderForm).GetField("view", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
            var context = new ApplicationContext(); int browserProcess = 0;
            form.Shown += async delegate {
                try { await Run(form, view, root); Console.WriteLine("ALL PASS: " + checks + " isolated original bridge checks"); }
                catch (Exception error) { Console.Error.WriteLine(error); Environment.ExitCode = 1; }
                finally { if (view.CoreWebView2 != null) browserProcess = (int)view.CoreWebView2.BrowserProcessId; form.Dispose(); context.ExitThread(); }
            };
            EventHandler show = null; show = delegate { Application.Idle -= show; form.Show(); }; Application.Idle += show;
            Application.Run(context);
            if (browserProcess != 0) {
                try { using (Process browser = Process.GetProcessById(browserProcess)) { if (!browser.WaitForExit(10000)) { Console.Error.WriteLine("Owned WebView2 process did not exit."); Environment.ExitCode = 1; } } }
                catch (ArgumentException) { }
            }
            Console.WriteLine("Original test window disposed; owned browser process exited.");
        }
    }
}

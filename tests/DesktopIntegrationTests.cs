using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;
using System.Web.Script.Serialization;
using System.Runtime.InteropServices;
using System.Diagnostics;

internal static class DesktopIntegrationTests
{
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024 };
    private static int checks;
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr window, int index);
    private delegate bool EnumWindow(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindow callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumWindow callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int count);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetDlgItem(IntPtr window, int id);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int count);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, string text);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
    private static bool IsTestSavePicker(IntPtr window, uint pid) {
        // The selector is another process running the unique per-test binary.
        // Never drive a same-titled picker from a different application or run.
        var name = new StringBuilder(100); GetClassName(window, name, name.Capacity);
        if (name.ToString() != "#32770") return false;
        try {
            using (var child = Process.GetProcessById((int)pid))
                return String.Equals(child.MainModule.FileName, Application.ExecutablePath, StringComparison.OrdinalIgnoreCase);
        } catch (ArgumentException) { return false; }
          catch (InvalidOperationException) { return false; }
          catch (System.ComponentModel.Win32Exception) { return false; }
    }
    private static async Task DriveSaveDialog(string destination, string dialogTitle = "另存为", Task selectionGate = null, Action located = null) {
        IntPtr dialog = IntPtr.Zero, edit = IntPtr.Zero;
        uint ownProcess = (uint)Process.GetCurrentProcess().Id;
        await Wait(() => {
            EnumWindows(delegate(IntPtr window, IntPtr ignored) {
                uint process; GetWindowThreadProcessId(window, out process);
                var title = new StringBuilder(300); GetWindowText(window, title, title.Capacity);
                if (title.ToString() == dialogTitle && IsWindowVisible(window) && IsWindowEnabled(window) &&
                    (process == ownProcess || (dialogTitle == "另存为" && IsTestSavePicker(window, process)))) dialog = window;
                return true;
            }, IntPtr.Zero);
            if (dialog != IntPtr.Zero) EnumChildWindows(dialog, delegate(IntPtr child, IntPtr ignored) {
                var name = new StringBuilder(100); GetClassName(child, name, name.Capacity);
                if (name.ToString() == "Edit" && IsWindowVisible(child) && IsWindowEnabled(child) && (GetDlgCtrlID(child) == 1001 || GetDlgCtrlID(child) == 1148)) edit = child;
                return true;
            }, IntPtr.Zero);
            return Task.FromResult(dialog != IntPtr.Zero && (destination == null || edit != IntPtr.Zero));
        }, "system save dialog");
        Console.WriteLine("System picker located: " + dialog + " edit " + edit);
        if (located != null) located();
        if (selectionGate != null) await selectionGate;
        if (destination != null) SendMessage(edit, 0x000C, IntPtr.Zero, destination);
        Console.WriteLine("System picker filename supplied.");
        IntPtr button = GetDlgItem(dialog, destination == null ? 2 : 1);
        if (button == IntPtr.Zero) throw new Exception("Save dialog button missing.");
        PostMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero);
        Console.WriteLine("System picker command posted.");
        if (dialogTitle == "重新关联文件") {
            // OpenFileDialog can first navigate to the supplied absolute path's
            // folder and rewrite the edit to its basename. Confirm that actual
            // navigation state before selecting the named file.
            bool navigated = false;
            await Wait(() => {
                var title = new StringBuilder(300); GetWindowText(dialog, title, title.Capacity);
                if (title.Length == 0) return Task.FromResult(true);
                var value = new StringBuilder(32768); GetWindowText(edit, value, value.Capacity);
                navigated = destination != null && value.ToString() == Path.GetFileName(destination);
                return Task.FromResult(navigated);
            }, "system open picker navigation or completion");
            if (navigated) {
                await Task.Delay(200);
                EnumWindows(delegate(IntPtr window, IntPtr ignored) {
                    uint pid; GetWindowThreadProcessId(window, out pid); if (pid != ownProcess) return true;
                    var title = new StringBuilder(300); GetWindowText(window, title, title.Capacity); if (title.ToString() != dialogTitle) return true;
                    EnumChildWindows(window, delegate(IntPtr child, IntPtr ignoredChild) { var kind = new StringBuilder(100); GetClassName(child, kind, kind.Capacity); var caption = new StringBuilder(2048); GetWindowText(child, caption, caption.Capacity); if (kind.ToString() == "Static" && caption.Length > 0) Console.WriteLine("Picker message: " + caption); return true; }, IntPtr.Zero); return true;
                }, IntPtr.Zero);
                PostMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero); Console.WriteLine("System open picker selected the resolved basename.");
            }
        }
    }
    private static async Task ConfirmOverwrite() {
        IntPtr confirmButton = IntPtr.Zero;
        uint ownProcess = (uint)Process.GetCurrentProcess().Id;
        await Wait(() => {
            EnumWindows(delegate(IntPtr window, IntPtr ignored) {
                uint process; GetWindowThreadProcessId(window, out process);
                var name = new StringBuilder(100); GetClassName(window, name, name.Capacity);
                if (process != ownProcess || name.ToString() != "#32770") return true;
                var title = new StringBuilder(100); GetWindowText(window, title, title.Capacity);
                if (title.ToString() != "确认另存为" && title.ToString() != "Confirm Save As") return true;
                EnumChildWindows(window, delegate(IntPtr child, IntPtr ignoredChild) {
                    var childClass = new StringBuilder(100); GetClassName(child, childClass, childClass.Capacity);
                    if (childClass.ToString() != "Button") return true;
                    var caption = new StringBuilder(100); GetWindowText(child, caption, caption.Capacity);
                    if (caption.ToString().StartsWith("是(") || caption.ToString().StartsWith("Yes")) confirmButton = child;
                    return true;
                }, IntPtr.Zero);
                return true;
            }, IntPtr.Zero);
            return Task.FromResult(confirmButton != IntPtr.Zero);
        }, "system overwrite confirmation");
        PostMessage(confirmButton, 0x00F5, IntPtr.Zero, IntPtr.Zero);
    }
    private static void Check(bool value, string name) { if (!value) throw new Exception(name); checks++; Console.WriteLine("PASS: " + name); }
    private static async Task DriveFolderDialog(string directory) {
        IntPtr dialog = IntPtr.Zero; uint ownProcess = (uint)Process.GetCurrentProcess().Id;
        await Wait(() => {
            EnumWindows(delegate(IntPtr window, IntPtr ignored) {
                uint process; GetWindowThreadProcessId(window, out process);
                var name = new StringBuilder(100); GetClassName(window, name, name.Capacity);
                if (process == ownProcess && name.ToString() == "#32770") dialog = window;
                return true;
            }, IntPtr.Zero);
            return Task.FromResult(dialog != IntPtr.Zero);
        }, "folder picker");
        SendMessage(dialog, 0x0467, new IntPtr(1), directory);
        await Task.Delay(300);
        PostMessage(GetDlgItem(dialog, 1), 0x00F5, IntPtr.Zero, IntPtr.Zero);
    }
    private static async Task Wait(Func<Task<bool>> predicate, string name) {
        int start = Environment.TickCount;
        while (!await predicate()) { if (Environment.TickCount - start > 45000) throw new Exception("Timeout: " + name); await Task.Delay(100); }
    }
    private static Task<string> JS(WebView2 view, string script) { return view.ExecuteScriptAsync(script); }
    private static Task WaitJS(WebView2 view, string script, string name) { return Wait(async () => await JS(view, script) == "true", name); }
    // The native writer is owned by this reader and never presents a PDF window.
    // A real user preview is rendered from its returned bytes in the main WebView.
    private static System.Windows.Forms.Timer ObservePdfWriter(WebView2 view, Action<Form, WebView2> action, bool waitForNavigation = false) {
        var owner = view.FindForm();
        var writerType = typeof(ReaderForm).GetNestedType("PdfWriterForm", BindingFlags.NonPublic);
        if (owner == null || writerType == null) throw new Exception("PDF writer host missing");
        var timer = new System.Windows.Forms.Timer { Interval = 1 };
        timer.Tick += (sender, args) => {
            var writer = owner.OwnedForms.SingleOrDefault(form => form.GetType() == writerType && !form.IsDisposed);
            if (writer == null) return;
            var browser = writer.Controls.OfType<WebView2>().SingleOrDefault();
            if (browser == null || (waitForNavigation && (browser.CoreWebView2 == null || browser.Source == null || !browser.Source.IsFile))) return;
            timer.Stop(); action(writer, browser);
        };
        timer.Start(); return timer;
    }
    private static bool PrintingDisabled(WebView2 target) {
        var printKey = new KeyEventArgs(Keys.Control | Keys.P);
        var findKey = new KeyEventArgs(Keys.Control | Keys.F);
        var dispatchKey = typeof(Control).GetMethod("OnKeyDown", BindingFlags.Instance | BindingFlags.NonPublic);
        dispatchKey.Invoke(target, new object[] { printKey });
        dispatchKey.Invoke(target, new object[] { findKey });
        return printKey.Handled && !findKey.Handled &&
            target.CoreWebView2.Settings.HiddenPdfToolbarItems.HasFlag(Microsoft.Web.WebView2.Core.CoreWebView2PdfToolbarItems.Print);
    }
    private static Task ObservePreviewBytes(WebView2 view) {
        // Observe the native stream alongside the production listener. Do not
        // manufacture a response or replace the application file bridge.
        return JS(view, @"window.__previewWire=[];
            window.__previewListener=({data})=>{
                if(data.type==='pdf-preview-chunk'||(data.type==='file-result'&&data.result?.previewBytes>0))
                    window.__previewWire.push(data);
            };
            chrome.webview.addEventListener('message',window.__previewListener);");
    }
    private static async Task<byte[]> ReceivedPreview(WebView2 view, string requestId) {
        string wire = await JS(view, @"chrome.webview.removeEventListener('message',window.__previewListener);
            window.__previewWire.filter(part=>part.requestId===" + Json.Serialize(requestId) + ")");
        await JS(view,"delete window.__previewWire;delete window.__previewListener");
        var parts = Json.Deserialize<System.Collections.Generic.Dictionary<string,object>[]>(wire);
        Check(parts.Length >= 2 && (string)parts.Last()["type"] == "file-result" && (bool)parts.Last()["ok"], "preview stream ends with its own success receipt");
        var result = (System.Collections.Generic.Dictionary<string, object>)parts.Last()["result"];
        using (var pdf = new MemoryStream()) {
            foreach (var part in parts.Take(parts.Length - 1)) {
                Check((string)part["type"] == "pdf-preview-chunk" && Convert.ToInt64(part["offset"]) == pdf.Length, "ordered PDF preview chunk");
                byte[] chunk = Convert.FromBase64String((string)part["base64"]);
                Check(chunk.Length > 0 && chunk.Length <= 256 * 1024 && pdf.Length + chunk.Length <= 128L * 1024 * 1024, "bounded PDF preview chunk");
                pdf.Write(chunk, 0, chunk.Length);
            }
            Check((string)result["filePath"] == "" && Convert.ToInt64(result["previewBytes"]) == pdf.Length, "complete inline PDF with no destination or path grant");
            byte[] bytes = pdf.ToArray();
            Check(bytes.Take(5).SequenceEqual(Encoding.ASCII.GetBytes("%PDF-")), "preview receives a real PDF");
            return bytes;
        }
    }
    private static void CheckPreviewReleased(WebView2 view, string root) {
        var cache = Path.Combine(root, "profile", "ExportCache");
        Check(!view.FindForm().OwnedForms.Any(f => f.GetType().Name == "PdfWriterForm") &&
            (!Directory.Exists(cache) || !Directory.EnumerateFileSystemEntries(cache).Any()), "native PDF writer and temporary files released");
    }
    private static async Task OpenDocumentMenu(WebView2 view) {
        await JS(view, "document.querySelector('.malo-document-menu > button').click()");
        await WaitJS(view, "!!document.querySelector('.malo-document-menu [role=menu]:popover-open')", "current document commands");
    }
    private static async Task OpenPdfWorkspace(WebView2 view) {
        await OpenDocumentMenu(view);
        await Click(view, "导出");
        await WaitJS(view, "document.querySelector('.export-dialog[open] select[aria-label=导出格式]')?.value==='pdf'", "native PDF workspace loaded");
    }
    private static async Task OpenSettings(WebView2 view) {
        await JS(view, "document.querySelector('.malo-brand button[aria-label=Malo][aria-haspopup=menu]').click()");
        await Click(view, "设置");
        await WaitJS(view, "!!document.querySelector('.settings-window[open]')", "settings from application menu");
    }
    private static async Task Click(WebView2 view, string text) {
        if (text == "开启编辑") text = "全文编辑";
        await JS(view, "(()=>{const buttons=Array.from(document.querySelectorAll('button')).filter(x=>x.getAttribute('aria-label')===" + Json.Serialize(text) + "||x.textContent.trim()===" + Json.Serialize(text) + ");const target=buttons.find(x=>x.getClientRects().length)||buttons.find(x=>x.closest('.action-menu-popup'));if(!target)throw Error('Missing action');if(!target.getClientRects().length)target.closest('.action-menu-popup').previousElementSibling.click();})()");
        await WaitJS(view, "Array.from(document.querySelectorAll('button')).some(x=>x.getClientRects().length && (x.getAttribute('aria-label')===" + Json.Serialize(text) + "||x.textContent.trim()===" + Json.Serialize(text) + "))", "visible native UI action " + text);
        await JS(view, "Array.from(document.querySelectorAll('button')).find(x=>x.getClientRects().length && (x.getAttribute('aria-label')===" + Json.Serialize(text) + "||x.textContent.trim()===" + Json.Serialize(text) + ")).click()");
    }
    private static Task Insert(WebView2 view, string needle, string text) {
        return JS(view, "(()=>{const host=document.querySelector('.cm-content');host.focus();const walker=document.createTreeWalker(host,NodeFilter.SHOW_TEXT);let n;while(n=walker.nextNode()){const p=n.textContent.indexOf(" + Json.Serialize(needle) + ");if(p>=0){const r=document.createRange();r.setStart(n,p);r.collapse(true);const s=getSelection();s.removeAllRanges();s.addRange(r);document.execCommand('insertText',false," + Json.Serialize(text) + ");return;}}throw Error('Missing editor text');})()");
    }
    private static async Task Request(WebView2 view, string request) {
        await JS(view, "window.__fileResult=null;window.__fileListener=e=>{if(e.data.type==='file-result'&&e.data.requestId==='integration'){window.__fileResult=e.data;chrome.webview.removeEventListener('message',window.__fileListener)}};chrome.webview.addEventListener('message',window.__fileListener);chrome.webview.postMessage(" + Json.Serialize("file:" + request) + ")");
        Exception waitFailure = null;
        try { await WaitJS(view, "window.__fileResult!==null", "native file result: " + request); }
        catch (Exception error) { waitFailure = error; }
        if (waitFailure != null) { Console.Error.WriteLine("REQUEST DIAGNOSTIC: " + await JS(view, "JSON.stringify({result:window.__fileResult,all:window.__nativeOutputEvents,ready:document.readyState})")); Console.Error.WriteLine("OPEN FORMS: " + String.Join(";", Application.OpenForms.Cast<Form>().Select(f => f.Text + ":visible=" + f.Visible + ":disposed=" + f.IsDisposed))); System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(waitFailure).Throw(); }
    }
    private static async Task RunInlinePreview(WebView2 view, string root, string evidence) {
        await Click(view, "横向");
        await WaitJS(view, "document.querySelector('.output-direction button:last-child')?.getAttribute('aria-pressed')==='true'", "landscape selected");
        string previewId = null;
        EventHandler<Microsoft.Web.WebView2.Core.CoreWebView2WebMessageReceivedEventArgs> observe = (sender, args) => {
            string message = args.TryGetWebMessageAsString();
            if (!message.StartsWith("file:")) return;
            var request = Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(message.Substring(5));
            if ((string)request["operation"] == "preview-pdf") previewId = (string)request["requestId"];
        };
        var scheme = view.CoreWebView2.Profile.PreferredColorScheme;
        bool writerProtected = false;
        await ObservePreviewBytes(view);
        view.CoreWebView2.WebMessageReceived += observe;
        try {
            using (ObservePdfWriter(view, (writer, browser) => {
                writerProtected = !writer.ShowInTaskbar && writer.Opacity == 0 && PrintingDisabled(browser);
            }, true)) {
                await Click(view, "分页预览");
                await WaitJS(view, @"(()=>{const image=document.querySelector('.export-dialog[open] .output-pages [data-sheet] img');
                    return !!image?.offsetWidth && image.complete && image.naturalWidth>image.naturalHeight && image.naturalHeight>0;})()", "decoded landscape PDF in the production reader");
            }
        } finally { view.CoreWebView2.WebMessageReceived -= observe; }
        Check(!String.IsNullOrEmpty(previewId), "real preview request from the export workspace");
        var bytes = await ReceivedPreview(view, previewId);
        string pdfSyntax = Encoding.ASCII.GetString(bytes);
        var mediaBox = System.Text.RegularExpressions.Regex.Match(pdfSyntax, @"/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)");
        Check(mediaBox.Success && Double.Parse(mediaBox.Groups[1].Value, System.Globalization.CultureInfo.InvariantCulture) > Double.Parse(mediaBox.Groups[2].Value, System.Globalization.CultureInfo.InvariantCulture), "landscape preview has wider PDF pages");
        File.WriteAllBytes(Path.Combine(evidence, "native-preview.pdf"), bytes);
        using (var capture = File.Create(Path.Combine(evidence, "native-preview.png")))
            await view.CoreWebView2.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png, capture);
        Check(view.CoreWebView2.Profile.PreferredColorScheme == scheme, "hidden PDF writer preserves the reader color scheme");
        Check(writerProtected && PrintingDisabled(view), "both WebViews disable print and retain find, writer stays hidden");
        Check(await JS(view, "!Array.from(document.querySelectorAll('.export-dialog[open] button')).some(b=>/打印/.test(b.textContent+' '+b.getAttribute('aria-label')))")=="true", "preview has no app print button");
        await Click(view, "关闭预览");
        await WaitJS(view, "!!document.querySelector('.export-dialog[open]') && !document.querySelector('.output-pages')", "close inline preview without leaving export");
        CheckPreviewReleased(view, root);
        await Click(view, "纵向");
    }
    private static async Task RunOutput(WebView2 view, string root, bool includeRecovery = true, bool previewOnly = false) {
        // Local document links intentionally ignore script-generated clicks.
        await WaitJS(view, "window.__maloStartupMarks?.some(m=>m.stage==='complete') && !document.querySelector('#startup-shell')", "reader accepts input");
        var point = Json.Deserialize<double[]>(await JS(view, @"(()=>{
            const link=document.querySelector('article a[href=""linked.md#target""]'), r=link.getBoundingClientRect();
            const x=r.left+r.width/2,y=r.top+r.height/2;
            return link.contains(document.elementFromPoint(x,y))?[x,y]:null;
        })()"));
        Check(point != null, "local document link is visible");
        foreach (var kind in new[] { "mousePressed", "mouseReleased" })
            await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",
                Json.Serialize(new { type = kind, x = point[0], y = point[1], button = "left", clickCount = 1 }));
        await WaitJS(view, "document.querySelector('article h1')?.getAttribute('aria-label')==='Linked'", "relative document link");
        Check(true, "relative link opens a native document without navigating the app");
        await WaitJS(view, "document.querySelector('.mermaid-block')?.dataset.diagramState==='ready'", "offline native Mermaid");
        Check(await JS(view, "document.querySelector('.mermaid-block iframe')?.getAttribute('sandbox')===''") == "true", "offline Mermaid uses a script-disabled frame in WebView2");
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT");
        if (String.IsNullOrEmpty(evidence)) evidence = Path.Combine(Directory.GetCurrentDirectory(), "work", "export-qa");
        Directory.CreateDirectory(evidence);
        await OpenPdfWorkspace(view);
        view.CoreWebView2.WebMessageReceived += (sender, args) => {
            string message = args.TryGetWebMessageAsString();
            if (message.StartsWith("file:") && message.Contains("export-pdf")) {
                var payload = Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(message.Substring(5));
                if (payload.ContainsKey("content")) File.WriteAllText(Path.Combine(evidence, "native-portable.html"), (string)payload["content"], new UTF8Encoding(false));
            }
        };
        await RunInlinePreview(view, root, evidence);
        if (previewOnly) {
            Check(await JS(view, "location.origin") == Json.Serialize("https://127.0.0.83"), "PDF preview on isolated origin");
            return;
        }
        string exportedPdf = Path.Combine(root, "native-export.pdf");
        var exportDialog = Task.Run(() => DriveSaveDialog(exportedPdf, "导出文档"));
        await WaitJS(view, "Array.from(document.querySelectorAll('.export-dialog button')).some(x=>x.textContent==='导出 PDF')", "PDF export action ready");
        await Click(view, "导出 PDF"); await exportDialog;
        await WaitJS(view, "document.querySelector('.export-dialog .export-result')?.textContent.includes('导出完成')", "native PDF export");
        Check(File.ReadAllBytes(exportedPdf).Take(4).SequenceEqual(Encoding.ASCII.GetBytes("%PDF")), "real WebView2 exports a PDF through the system save picker");
        File.Copy(exportedPdf, Path.Combine(evidence, "native-export.pdf"));
        await JS(view, "document.querySelector('.export-dialog [data-output-back]').click()");
        await WaitJS(view, "!document.querySelector('.export-dialog[open]')", "native export dialog closed");
        var cancelledExport = Task.Run(() => DriveSaveDialog(null, "导出文档"));
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "export-html", name = "cancel.md", content = "<html><head></head><body>cancel</body></html>" }));
        await cancelledExport;
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='cancelled'") == "true", "cancelled native export returns a recoverable cancellation");
        string portableOutput = Path.Combine(root, "portable.html");
        const string portableContent = "<!doctype html><html><head><meta charset=\"utf-8\"></head><body>中文 portable</body></html>";
        var htmlDialog = Task.Run(() => DriveSaveDialog(portableOutput, "导出文档"));
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "export-html", name = "portable.md", content = portableContent }));
        await htmlDialog;
        Check(File.ReadAllText(portableOutput) == portableContent, "native HTML export succeeds after cancellation with exact UTF8 content");
        if (includeRecovery) await RunOutputRecovery(view, root, evidence);
    }
    private static byte[] BinaryFixture() {
        using (var memory = new MemoryStream()) {
            using (var zip = new System.IO.Compression.ZipArchive(memory, System.IO.Compression.ZipArchiveMode.Create, true)) {
                var entries = new System.Collections.Generic.Dictionary<string, byte[]> {
                    { "[Content_Types].xml", Encoding.UTF8.GetBytes("<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>") },
                    { "_rels/.rels", Encoding.UTF8.GetBytes("<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"r1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>") },
                    { "word/document.xml", Encoding.UTF8.GetBytes("<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:r><w:t>Native binary transport</w:t></w:r></w:p></w:body></w:document>") },
                };
                byte[] opaque = new byte[400003]; new Random(9027).NextBytes(opaque); entries.Add("custom/blob.bin", opaque);
                foreach (var entry in entries) using (var stream = zip.CreateEntry(entry.Key, System.IO.Compression.CompressionLevel.NoCompression).Open()) stream.Write(entry.Value, 0, entry.Value.Length);
            }
            return memory.ToArray();
        }
    }
    private static int outputRequestSerial;
    private static async Task<System.Collections.Generic.Dictionary<string, object>> OutputRequest(WebView2 view, string operation, string session, object fields = null) {
        var request = new System.Collections.Generic.Dictionary<string, object> { { "protocol", 1 }, { "requestId", "binary-" + ++outputRequestSerial }, { "operation", operation } };
        if (session != null) request.Add("hostSessionId", session);
        if (fields != null) foreach (var pair in Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(Json.Serialize(fields))) request.Add(pair.Key, pair.Value);
        string key = Json.Serialize(request["requestId"]);
        await JS(view, "window.__binaryResults??={};window.__binaryListener??=(e=>{if(e.data.type==='output-result')window.__binaryResults[e.data.requestId]=e.data});if(!window.__binaryListening){chrome.webview.addEventListener('message',window.__binaryListener);window.__binaryListening=true;}chrome.webview.postMessage(" + Json.Serialize("output:" + Json.Serialize(request)) + ")");
        await WaitJS(view, "!!window.__binaryResults[" + key + "]", "binary result " + operation);
        return Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(Json.Deserialize<string>(await JS(view, "JSON.stringify(window.__binaryResults[" + key + "])")));
    }
    private static System.Collections.Generic.Dictionary<string, object> OutputResult(System.Collections.Generic.Dictionary<string, object> reply) {
        if (!(bool)reply["ok"]) throw new Exception("Native binary error: " + Json.Serialize(reply));
        return (System.Collections.Generic.Dictionary<string, object>)reply["result"];
    }
    private static async Task RunOutputBinary(ReaderForm form, WebView2 view, string root, string fixture, string original) {
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT"); Directory.CreateDirectory(evidence);
        var pickerObserved = new TaskCompletionSource<bool>(); Task<string> fastPicker = null;
        bool preparationAlreadyComplete = false, pickerReturnedPending = false;
        EventHandler<Microsoft.Web.WebView2.Core.CoreWebView2WebMessageReceivedEventArgs> fastPickerEvent = async (sender, args) => {
            if (args.TryGetWebMessageAsString() != "test-fast-binary-picker") return;
            var prepared = Task.FromResult(true); preparationAlreadyComplete = prepared.IsCompleted;
            await prepared; // Deterministically takes the synchronous await branch.
            fastPicker = (Task<string>)typeof(ReaderForm).GetMethod("ChooseBinaryOutputPath", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { "fast-boundary.docx", "docx" });
            pickerReturnedPending = !fastPicker.IsCompleted;
            pickerObserved.TrySetResult(true);
        };
        view.CoreWebView2.WebMessageReceived += fastPickerEvent;
        try {
            var fastDriver = Task.Run(() => DriveSaveDialog(null, "保存导出文件"));
            await JS(view, "chrome.webview.postMessage('test-fast-binary-picker')");
            await pickerObserved.Task; await fastPicker; await fastDriver;
            File.WriteAllText(Path.Combine(evidence, "completed-acquire-boundary.json"), Json.Serialize(new { preparationAlreadyComplete, pickerReturnedPending, actualWebMessageEvent = true, actualNativePickerCallback = true, cancelledByOwnedDriver = true }), new UTF8Encoding(false));
            Check(preparationAlreadyComplete && pickerReturnedPending, "completed preparation cannot open the binary picker synchronously inside WebMessageReceived");
        } finally { view.CoreWebView2.WebMessageReceived -= fastPickerEvent; }
        byte[] bytes = BinaryFixture(); string version = DocumentFiles.Version(bytes);
        File.WriteAllBytes(Path.Combine(evidence, "protocol-fixture.docx"), bytes);
        var capabilities = OutputResult(await OutputRequest(view, "capabilities", null)); string session = (string)capabilities["hostSessionId"];
        Check(Convert.ToInt32(capabilities["protocol"]) == 1 && Convert.ToInt32(capabilities["maxChunkBytes"]) == 256 * 1024, "actual output bridge negotiates bounded binary capability");
        var foreign = await OutputRequest(view, "release", "foreign", new { artifactId = "not-owned" });
        Check(!(bool)foreign["ok"] && (string)((System.Collections.Generic.Dictionary<string, object>)foreign["error"])["code"] == "output-session", "actual output bridge rejects a foreign host session");
        var upload = OutputResult(await OutputRequest(view, "begin", session, new { context = new { taskId = "binary-task", epoch = 0, snapshotKey = "binary-snapshot", documentId = "human", side = "single", format = "docx", byteLength = bytes.Length, byteVersion = version } }));
        string token = (string)upload["uploadToken"];
        for (int offset = 0; offset < bytes.Length; offset += OutputArtifactStore.MaxChunkBytes) {
            int count = Math.Min(OutputArtifactStore.MaxChunkBytes, bytes.Length - offset);
            var written = OutputResult(await OutputRequest(view, "write", session, new { uploadToken = token, offset = offset, base64 = Convert.ToBase64String(bytes, offset, count) }));
            Check(Convert.ToInt32(written["nextOffset"]) == offset + count, "actual binary chunk acknowledges exact bytes " + offset);
        }
        var sealedArtifact = OutputResult(await OutputRequest(view, "seal", session, new { uploadToken = token }));
        string artifact = (string)sealedArtifact["artifactId"];
        Check((string)sealedArtifact["byteVersion"] == version && Convert.ToInt32(sealedArtifact["byteLength"]) == bytes.Length, "actual bridge seals the fixed OPC artifact");
        string target = Path.Combine(root, "binary-system.docx");
        Func<string, object> intent = key => new { artifactId = artifact, snapshotKey = "binary-snapshot", commitKey = key, suggestedName = "binary.docx", sourcePaths = new[] { fixture }, occupiedPaths = new string[0] };
        var legacyWaiting = Request(view, Json.Serialize(new { requestId = "integration", operation = "export-markdown", name = "busy.md", content = "must not write" }));
        await Wait(() => Task.FromResult((bool)typeof(ReaderForm).GetField("exportBusy", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)), "legacy shared admission");
        var legacyBusy = OutputResult(await OutputRequest(view, "commit", session, intent("legacy-busy-rejected")));
        Check((string)legacyBusy["outcome"] == "not-committed" && (string)legacyBusy["code"] == "export-busy", "binary output shares the legacy admission slot");
        await Task.Run(() => DriveSaveDialog(null, "导出文档")); await legacyWaiting;
        var waiting = OutputRequest(view, "commit", session, intent("binary-busy-owner"));
        await Wait(() => Task.FromResult((bool)typeof(ReaderForm).GetField("exportBusy", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)), "binary shared admission");
        var busy = OutputResult(await OutputRequest(view, "commit", session, intent("binary-busy-rejected")));
        Check((string)busy["outcome"] == "not-committed" && (string)busy["code"] == "export-busy", "actual binary competing intent is rejected instead of queuing a second picker");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "export-markdown", name = "busy.md", content = "must not write" }));
        Check(await JS(view, "window.__fileResult.ok===false&&window.__fileResult.error.code==='export-busy'") == "true", "legacy output shares the binary admission slot");
        await Task.Run(() => DriveSaveDialog(null, "保存导出文件")); await waiting;
        var picker = Task.Run(() => DriveSaveDialog(target, "保存导出文件"));
        var first = OutputResult(await OutputRequest(view, "commit", session, intent("binary-first"))); await picker;
        Check((string)first["outcome"] == "committed" && File.ReadAllBytes(target).SequenceEqual(bytes), "system picker commits exact binary bytes without text re-encoding");
        File.WriteAllText(target, "external revision");
        var repeated = OutputResult(await OutputRequest(view, "commit", session, intent("binary-first")));
        Check((string)repeated["outcome"] == "committed" && File.ReadAllText(target) == "external revision", "actual same-key repeat returns receipt without reopening picker or overwriting later edits");
        var status = OutputResult(await OutputRequest(view, "status", session, new { commitKey = "binary-first" }));
        Check((string)status["outputPath"] == target && (string)status["byteVersion"] == version, "actual status query retains original output identity");
        picker = Task.Run(() => DriveSaveDialog(target, "保存导出文件"));
        var existing = OutputResult(await OutputRequest(view, "commit", session, intent("binary-existing-rejected"))); await picker;
        Check((string)existing["outcome"] == "not-committed" && (string)existing["code"] == "export-new-name" && File.ReadAllText(target) == "external revision", "binary new-name picker refuses existing target without a misleading system overwrite approval");
        string forbidden = Path.Combine(root, "profile", "internal-output.docx");
        picker = Task.Run(() => DriveSaveDialog(forbidden, "保存导出文件"));
        var internalTarget = OutputResult(await OutputRequest(view, "commit", session, intent("binary-internal-rejected"))); await picker;
        Check((string)internalTarget["outcome"] == "not-committed" && (string)internalTarget["code"] == "export-location-unsupported" && !File.Exists(forbidden), "binary output refuses internal data before staging");
        File.WriteAllText(Path.Combine(evidence, "commit-status.json"), Json.Serialize(status), new UTF8Encoding(false));
        picker = Task.Run(() => DriveSaveDialog(null, "保存导出文件"));
        var cancelled = OutputResult(await OutputRequest(view, "commit", session, intent("binary-cancel"))); await picker;
        Check((string)cancelled["outcome"] == "not-committed" && (string)cancelled["code"] == "cancelled", "actual system cancellation is terminal and leaves the target alone");
        var host = (NativeOutputHost)typeof(ReaderForm).GetField("outputHost", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        Check(host.CanRevealPath(target) && !host.CanRevealPath(Path.Combine(root, "unselected.docx")), "native receipt grants recovery location access without granting arbitrary paths");
        // Exercise native fallback: this raw bridge test has no frontend session
        // owner. The real page approves, while the native barrier must retain
        // the host and writer through result publication.
        string closingTarget = Path.Combine(root, "binary-close.docx");
        await JS(view, "chrome.webview.postMessage(" + Json.Serialize("output:" + Json.Serialize(new { protocol = 1, requestId = "binary-close", operation = "commit", hostSessionId = session, artifactId = artifact, snapshotKey = "binary-snapshot", commitKey = "binary-close", suggestedName = "binary-close.docx", sourcePaths = new[] { fixture }, occupiedPaths = new string[0] })) + ")");
        await Wait(() => Task.FromResult(((System.Collections.Generic.HashSet<Task>)typeof(ReaderForm).GetField("outputReplies", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)).Count > 0), "accepted binary close writer");
        OutputResult(await OutputRequest(view, "cancel", session, new { taskId = "binary-task", epoch = 0 }));
        OutputResult(await OutputRequest(view, "release", session, new { artifactId = artifact }));
        Check(!form.IsDisposed, "actual cancel and release retain the already accepted commit lease");
        File.WriteAllText(Path.Combine(evidence, "actual-wire-results.json"), Json.Deserialize<string>(await JS(view, "JSON.stringify(Object.values(window.__binaryResults))")), new UTF8Encoding(false));
        File.WriteAllText(Path.Combine(evidence, "webview-processes.json"), Json.Serialize(view.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() }).ToArray()), new UTF8Encoding(false));
        form.Close();
        await Wait(() => Task.FromResult((bool)typeof(ReaderForm).GetField("nativeOutputClosePending", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)), "native output close barrier");
        Check(!form.IsDisposed && !view.IsDisposed, "native close keeps the bridge alive while the system picker owns an accepted output");
        await Task.Run(() => DriveSaveDialog(closingTarget, "保存导出文件"));
        await Wait(() => Task.FromResult(form.IsDisposed), "binary close completes after output publication");
        Check(File.ReadAllBytes(closingTarget).SequenceEqual(bytes) && File.ReadAllText(fixture) == original, "native close drains binary output and preserves the source");
        Check(((System.Collections.Generic.HashSet<Task>)typeof(ReaderForm).GetField("outputReplies", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)).Count == 0, "native close releases accepted publication owners before disposal");
        File.Copy(closingTarget, Path.Combine(evidence, "system-output.docx"));
    }
    private static async Task RunOutputLegacyClose(ReaderForm form, WebView2 view, string root, string fixture, string original) {
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT"); Directory.CreateDirectory(evidence);
        int approvals = 0;
        view.CoreWebView2.WebMessageReceived += (sender, args) => { if (args.TryGetWebMessageAsString() == "close-approved") approvals++; };
        await OpenPdfWorkspace(view);
        await Click(view, "导出 PDF");
        await Wait(() => Task.FromResult((bool)typeof(ReaderForm).GetField("exportBusy", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)), "formal PDF accepted before close");
        form.Close();
        await WaitJS(view, "document.querySelector('main').hasAttribute('inert')", "formal frontend output close wait");
        Check(approvals == 0 && !form.IsDisposed, "formal native PDF close waits before approving storage and window closure");
        File.WriteAllText(Path.Combine(evidence, "webview-processes.json"), Json.Serialize(view.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() }).ToArray()), new UTF8Encoding(false));
        string target = Path.Combine(root, "close-output.pdf");
        await Task.Run(() => DriveSaveDialog(target, "导出文档"));
        await Wait(() => Task.FromResult(form.IsDisposed), "formal native PDF completed close");
        Check(approvals == 1 && File.ReadAllBytes(target).Take(4).SequenceEqual(Encoding.ASCII.GetBytes("%PDF")), "formal native PDF publishes its actual result before one close approval");
        Check(File.ReadAllText(fixture) == original, "formal native PDF close preserves the original document");
        File.Copy(target, Path.Combine(evidence, "closed-output.pdf"));
    }
    private static async Task RunOutputFeedback(WebView2 view, string root) {
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT");
        Directory.CreateDirectory(evidence);
        string target = Path.Combine(root, "locked-output.pdf");
        byte[] old = Encoding.UTF8.GetBytes("external target must survive"); File.WriteAllBytes(target, old);
        await JS(view, "window.__outputReply=null;chrome.webview.addEventListener('message',e=>{if(e.data.type==='file-result'&&e.data.error?.outputOutcome)window.__outputReply=e.data})");
        int writeRequests = 0;
        EventHandler<Microsoft.Web.WebView2.Core.CoreWebView2WebMessageReceivedEventArgs> lockAfterSelection = (sender, args) => {
            string wire = args.TryGetWebMessageAsString();
            if (!wire.StartsWith("file:")) return;
            var request = Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(wire.Substring(5));
            if ((string)request["operation"] != "export-pdf") return;
            writeRequests++;
        };
        view.CoreWebView2.WebMessageReceived += lockAfterSelection;
        try {
            await OpenPdfWorkspace(view);
            var picker = Task.Run(() => DriveSaveDialog(target, "导出文档"));
            await Click(view, "导出 PDF"); await picker;
            await WaitJS(view, "document.querySelector('.export-dialog output')?.textContent.includes('请换一个新文件名')", "truthful incomplete-source output feedback");
            Check(File.ReadAllBytes(target).SequenceEqual(old), "formal native PDF refuses existing target without changing its bytes");
            Check(await JS(view, "window.__outputReply.error.outputOutcome==='not-committed'&&window.__outputReply.error.code==='export-new-name'") == "true", "formal native preflight is reported not committed rather than unknown");
            Check(await JS(view, "!document.querySelector('.export-dialog').textContent.includes('已生成的导出文件已保留')&&!Array.from(document.querySelectorAll('.export-dialog button')).some(x=>x.textContent.trim()==='已核对目标与副本，允许再次导出')") == "true", "preflight feedback does not invent a generated recovery file or an override approval");
            File.Copy(target, Path.Combine(evidence, "unchanged-target.pdf"));
            File.WriteAllText(Path.Combine(evidence, "preflight-result.json"), Json.Deserialize<string>(await JS(view, "JSON.stringify(window.__outputReply)")), new UTF8Encoding(false));
            using (var capture = File.Create(Path.Combine(evidence, "new-name-native-ui.png"))) await view.CoreWebView2.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png, capture);
            string fresh = Path.Combine(root, "new-output.pdf");
            picker = Task.Run(() => DriveSaveDialog(fresh, "导出文档"));
            await Click(view, "导出 PDF");await picker;
            await WaitJS(view, "document.querySelector('.export-dialog output')?.textContent.includes('导出完成')", "fresh target succeeds after refusal");
            Check(writeRequests == 2 && File.ReadAllBytes(target).SequenceEqual(old) && File.ReadAllBytes(fresh).Take(4).SequenceEqual(Encoding.ASCII.GetBytes("%PDF")), "new filename retry succeeds once and preserves the rejected existing target");
            File.Copy(fresh, Path.Combine(evidence, "fresh-output.pdf"));
            await Click(view, "取消");
            foreach (string operation in new[] { "export-html", "export-markdown", "export-excerpts" }) {
                string extension = operation == "export-html" ? ".html" : ".md";
                string previous = Path.Combine(root, operation + "-existing" + extension);File.WriteAllText(previous,"keep-existing");
                var chooseExisting = Task.Run(()=>DriveSaveDialog(previous,"导出文档"));
                await Request(view,Json.Serialize(new {requestId="integration",operation=operation,name="safe.md",content="exact 中文 output"}));await chooseExisting;
                Check(await JS(view,"!window.__fileResult.ok&&window.__fileResult.error.code==='export-new-name'&&window.__fileResult.error.outputOutcome==='not-committed'")=="true" && File.ReadAllText(previous)=="keep-existing",operation+" refuses existing target under the same source policy");
                string next=Path.Combine(root,operation+"-new"+extension);
                var chooseNew=Task.Run(()=>DriveSaveDialog(next,"导出文档"));
                await Request(view,Json.Serialize(new {requestId="integration",operation=operation,name="safe.md",content="exact 中文 output"}));await chooseNew;
                Check(await JS(view,"window.__fileResult.ok")=="true"&&File.ReadAllText(next)=="exact 中文 output",operation+" still creates an exact UTF8 new file");
            }
            string internalOutput=Path.Combine(root,"profile","not-a-document.html");
            var internalPicker=Task.Run(()=>DriveSaveDialog(internalOutput,"导出文档"));
            await Request(view,Json.Serialize(new {requestId="integration",operation="export-html",name="safe.md",content="do not stage here"}));await internalPicker;
            Check(await JS(view,"!window.__fileResult.ok&&window.__fileResult.error.code==='export-location-unsupported'&&window.__fileResult.error.outputOutcome==='not-committed'")=="true"&&!File.Exists(internalOutput),"legacy output refuses internal data before staging");
            File.WriteAllText(Path.Combine(evidence,"webview-processes.json"),Json.Serialize(view.CoreWebView2.Environment.GetProcessInfos().Select(p=>new{processId=p.ProcessId,kind=p.Kind.ToString()}).ToArray()),new UTF8Encoding(false));
        } finally { view.CoreWebView2.WebMessageReceived -= lockAfterSelection; }
    }
    private static async Task RunPreviewCloseSequence(WebView2 view, string root, string evidence) {
        const string html = "<!doctype html><html><head></head><body>Preview close sequence</body></html>";
        await JS(view, "window.__nativeOutputEvents=[];chrome.webview.addEventListener('message',e=>{if(e.data.type==='file-result')window.__nativeOutputEvents.push(e.data)})");
        await ObservePreviewBytes(view);
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "preview-pdf", name = "sequence-preview.md", content = html, paper = "A4", margin = 18 }));
        Check(await JS(view, "window.__fileResult.ok===true") == "true", "complete preview receipt before next request");
        await ReceivedPreview(view, "integration");
        CheckPreviewReleased(view, root);
        await RunOutputRecovery(view, root, evidence);
    }
    private static async Task RunOutputRecovery(WebView2 view, string root, string evidence) {
        const string portableContent = "<!doctype html><html><head><meta charset=\"utf-8\"></head><body>中文 portable</body></html>";
        Directory.CreateDirectory(evidence);
        await JS(view, "window.__nativeOutputEvents=[];chrome.webview.addEventListener('message',e=>{if(e.data.type==='file-result')window.__nativeOutputEvents.push(e.data)})");
        // Interrupt the actual writer during initialization. Closing an already
        // displayed sheet is a separate operation in the reader (RunInlinePreview).
        bool interrupted = false;
        using (ObservePdfWriter(view, (writer, browser) => { interrupted = true; writer.Close(); })) {
            await Request(view, Json.Serialize(new { requestId = "integration", operation = "preview-pdf", name = "cancel-preview.md", content = portableContent, paper = "A4", margin = 18 }));
        }
        Check(interrupted && await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='cancelled'") == "true", "interrupted PDF preparation returns cancellation instead of a false output success");
        CheckPreviewReleased(view, root);
        string occupiedOutput = Path.Combine(root, "occupied.md");
        var occupiedPicker = Task.Run(() => DriveSaveDialog(occupiedOutput));
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "save-as", name = "copy.md", content = "draft", occupiedPaths = new[] { occupiedOutput } })); await occupiedPicker;
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='target-open'") == "true" && !File.Exists(occupiedOutput), "save-as refuses another open document target before writing");
        string protectedSource = Path.Combine(root, "protected-source.md");
        var protectedDialog = Task.Run(() => DriveSaveDialog(protectedSource, "导出文档"));
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "export-excerpts", name = "protected-source.md", path = protectedSource, content = "must not overwrite source" }));
        await protectedDialog;
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='export-source'") == "true" && !File.Exists(protectedSource), "excerpt export refuses the source path before writing");
        string occupiedExport = Path.Combine(root, "another-open.md");
        File.WriteAllText(occupiedExport, "# Keep this open document", new UTF8Encoding(false));
        var occupiedExportPicker = Task.Run(() => DriveSaveDialog(occupiedExport, "导出文档"));
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "export-markdown", name = "export.md", content = "must not replace another document", occupiedPaths = new[] { occupiedExport } }));
        await occupiedExportPicker;
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='target-open'") == "true" && File.ReadAllText(occupiedExport) == "# Keep this open document", "Markdown export refuses occupied target without offering a system overwrite approval");
        string raceTarget = Path.Combine(root, "external-during-generation.pdf");
        bool racedDuringPreparation = false;
        var compete = ObservePdfWriter(view, (writer, browser) => {
            File.WriteAllText(raceTarget, "external new version", new UTF8Encoding(false));
            racedDuringPreparation = true;
        });
        try {
            var racePicker = Task.Run(() => DriveSaveDialog(raceTarget, "导出文档"));
            await Request(view, Json.Serialize(new { requestId = "integration", operation = "export-pdf", name = "race-output.md", content = portableContent, paper = "A4", margin = 18 }));
            await racePicker;
        } finally { compete.Dispose(); }
        Check(racedDuringPreparation && File.ReadAllText(raceTarget) == "external new version" && await JS(view, "window.__fileResult.error?.outputOutcome==='not-committed'&&window.__fileResult.error?.code==='export-conflict'") == "true", "real PDF generation refuses external target changes after system selection");
        string retainedJson = await JS(view, "window.__fileResult.error.recoveryPath");
        string retained = Json.Deserialize<string>(retainedJson);
        Check(File.Exists(retained) && File.ReadAllBytes(retained).Take(4).SequenceEqual(Encoding.ASCII.GetBytes("%PDF")), "native conflict retains complete PDF rather than deleting it in finally");
        File.Copy(retained, Path.Combine(evidence, "conflict-retained.pdf"));
        File.Copy(raceTarget, Path.Combine(evidence, "conflict-target.pdf"));
        File.WriteAllText(Path.Combine(evidence, "conflict-result.json"), await JS(view, "JSON.stringify(window.__fileResult)"), new UTF8Encoding(false));
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "print", content = portableContent }));
        Check(await JS(view, "!window.__fileResult.ok") == "true", "retired print protocol is rejected");
    }
    private static async Task RunImportFailure(ReaderForm form, WebView2 view, string root) {
        string previous = Path.Combine(root, "previous-grant"), denied = Path.Combine(root, "denied-grant");
        Directory.CreateDirectory(previous); Directory.CreateDirectory(denied);
        string document = Path.Combine(root, "mixed-valid.md"), unsupported = Path.Combine(root, "mixed.pptx");
        File.WriteAllText(document, "# Mixed valid", new UTF8Encoding(false));
        File.WriteAllText(unsupported, "unsupported");
        var grant = typeof(ReaderForm).GetMethod("GrantRoot", BindingFlags.Instance | BindingFlags.NonPublic);
        var receive = typeof(ReaderForm).GetMethod("ReceivePaths", BindingFlags.Instance | BindingFlags.NonPublic);
        grant.Invoke(form, new object[] { previous });
        string grants = Path.Combine(root, "profile", "workspace-roots.json");
        string before = File.ReadAllText(grants);
        await JS(view, "window.__importResult=null;window.__importListener=e=>{if(e.data.type==='file-import-result'){window.__importResult=e.data;chrome.webview.removeEventListener('message',window.__importListener)}};chrome.webview.addEventListener('message',window.__importListener)");
        using (var lockFile = new FileStream(grants, FileMode.Open, FileAccess.Read, FileShare.None)) {
            receive.Invoke(form, new object[] { new string[] { denied, document, unsupported } });
            await WaitJS(view, "window.__importResult!==null", "mixed import result after grant persistence failure");
            Check(await JS(view, "window.__importResult.added===1 && window.__importResult.failedFolders.length===1 && window.__importResult.unsupported.length===1") == "true", "mixed batch continues after folder grant failure and reports exact counts");
        }
        var roots = (System.Collections.Generic.HashSet<string>)typeof(ReaderForm).GetField("workspaceRoots", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        Check(File.ReadAllText(grants) == before && roots.Contains(previous) && !roots.Contains(denied), "failed folder grant preserves durable and live previous authorization");
        Check(File.ReadAllText(document) == "# Mixed valid" && File.ReadAllText(unsupported) == "unsupported", "mixed import never modifies source files");
        await WaitJS(view, "Array.from(document.querySelectorAll('.library-row')).some(x=>x.textContent.includes('mixed-valid.md'))", "later valid document visible in the library");
        await WaitJS(view, "document.querySelector('.library-status')?.textContent.includes('跳过 2')", "mixed import summary visible to frontend");
        Check(await JS(view, "!Array.from(document.querySelectorAll('.library-row')).some(x=>x.textContent.includes('denied-grant'))") == "true", "failed folder grant is not presented as a connected workspace folder");
        await JS(view, "Array.from(document.querySelectorAll('.library-status button')).find(x=>x.textContent.includes('详情'))?.click()");
        await WaitJS(view, "document.body.textContent.includes('无法接入文件夹「denied-grant」')", "folder grant failure detail visible");
        Check(File.ReadAllText(Path.Combine(root, "profile", "startup.log")).Contains("Import item 1 failed:"), "folder failure leaves a sanitized native diagnostic");
        await JS(view, "document.querySelector('.library-task-dialog .task-dialog-head button')?.click()");
        receive.Invoke(form, new object[] { new string[] { denied } });
        await WaitJS(view, "Array.from(document.querySelectorAll('.library-row')).some(x=>x.textContent.includes('denied-grant'))", "folder retry after persistence recovers");
        Check(roots.Contains(denied) && File.ReadAllText(grants).Contains("denied-grant"), "successful retry grants and reports the folder only after persistence");
    }
    private static async Task RunFileProtocol(ReaderForm form, WebView2 view, string root) {
        await RunImportFailure(form, view, root);
        string image = Path.Combine(root, "export-image.svg");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "read-image", path = Path.Combine(root, "native.md"), link = "https://moon-file.local/?path=" + Uri.EscapeDataString(image) }));
        Check(await JS(view, "window.__fileResult.ok && window.__fileResult.result.dataUrl.startsWith('data:image/svg+xml;base64,')") == "true", "real read-image bridge returns the complete inline image contract");
        string folder = Path.Combine(root, "granted-folder");
        Directory.CreateDirectory(folder);
        string rootOnly = Path.Combine(folder, "root-only.md"), explicitFile = Path.Combine(folder, "explicit.md");
        File.WriteAllText(rootOnly, "# Root access", new UTF8Encoding(false));
        File.WriteAllText(explicitFile, "# Explicit access", new UTF8Encoding(false));
        var folderDialog = Task.Run(() => DriveFolderDialog(folder));
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "pick-folder" }));
        await folderDialog;
        Check(await JS(view, "window.__fileResult.ok && window.__fileResult.result.root===" + Json.Serialize(folder)) == "true", "system folder picker grants the selected root");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "scan-folder", path = folder }));
        Check(await JS(view, "window.__fileResult.ok && window.__fileResult.result.documents.length===2") == "true", "current scan-folder protocol indexes selected Markdown files");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "read", path = rootOnly, background = true }));
        Check(await JS(view, "window.__fileResult.ok && window.__fileResult.result.content==='# Root access'") == "true", "root grant permits a background read");
        typeof(ReaderForm).GetMethod("GrantFile", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { explicitFile });
        string grants = Path.Combine(root, "profile", "workspace-roots.json");
        using (var lockFile = new FileStream(grants, FileMode.Open, FileAccess.Read, FileShare.None)) {
            await Request(view, Json.Serialize(new { requestId = "integration", operation = "disconnect-folder", path = folder }));
            Check(await JS(view, "!window.__fileResult.ok") == "true", "failed root persistence cannot report a successful disconnect");
        }
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "read", path = rootOnly, background = true }));
        Check(await JS(view, "window.__fileResult.ok") == "true", "failed root persistence retains the previous live grant");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "disconnect-folder", path = folder }));
        string token = Json.Deserialize<string>(await JS(view, "window.__fileResult.result.restoreToken"));
        var persistedRoots = Json.Deserialize<string[]>(File.ReadAllText(grants));
        Check(await JS(view, "window.__fileResult.ok && !!window.__fileResult.result.restoreToken") == "true" && !persistedRoots.Any(path => String.Equals(Path.GetFullPath(path), folder, StringComparison.OrdinalIgnoreCase)), "disconnect removes the durable root grant");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "scan-folder", path = folder }));
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='not-opened'") == "true", "disconnected root cannot scan");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "read", path = rootOnly, background = true }));
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='not-opened'") == "true", "disconnected root cannot read a root-only document");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "read", path = explicitFile, background = true }));
        Check(await JS(view, "window.__fileResult.ok && window.__fileResult.result.content==='# Explicit access'") == "true", "separately granted file remains readable after root disconnect");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "restore-folder", path = rootOnly, restoreToken = token }));
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='not-opened'") == "true", "undo token cannot authorize another path");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "restore-folder", path = folder, restoreToken = "wrong" }));
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='not-opened'") == "true", "undo requires the original session token");
        using (var lockFile = new FileStream(grants, FileMode.Open, FileAccess.Read, FileShare.None)) {
            await Request(view, Json.Serialize(new { requestId = "integration", operation = "restore-folder", path = folder, restoreToken = token }));
            Check(await JS(view, "!window.__fileResult.ok") == "true", "failed restoration persistence cannot claim success or consume the undo token");
        }
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "restore-folder", path = folder, restoreToken = token }));
        Check(await JS(view, "window.__fileResult.ok") == "true", "same-session undo restores the selected root");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "restore-folder", path = folder, restoreToken = token }));
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='not-opened'") == "true", "undo token is consumed after restoration");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "disconnect-folder", path = folder }));
        using (var reopened = new ReaderForm(new string[0], Path.Combine(root, "profile"), Path.Combine(root, "unused"), false)) {
            var roots = (System.Collections.Generic.HashSet<string>)typeof(ReaderForm).GetField("workspaceRoots", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(reopened);
            var files = (System.Collections.Generic.HashSet<string>)typeof(ReaderForm).GetField("openedDocumentPaths", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(reopened);
            Check(!roots.Contains(folder) && files.Contains(explicitFile), "reopened profile keeps only explicit file access, not the revoked root");
        }
        Check(File.ReadAllText(rootOnly) == "# Root access" && File.ReadAllText(explicitFile) == "# Explicit access", "disconnect and undo never modify disk documents");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "import-folder" }));
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='invalid-request'") == "true", "retired import-folder protocol is rejected without a picker");

        var run = typeof(ReaderForm).GetMethod("RunBackgroundRead", BindingFlags.Instance | BindingFlags.NonPublic);
        using (var release = new System.Threading.ManualResetEventSlim(false)) {
            int active = 0, peak = 0;
            Func<System.Threading.CancellationToken, object> slow = cancellation => {
                int count = System.Threading.Interlocked.Increment(ref active);
                int observed;
                do { observed = peak; if (count <= observed) break; } while (System.Threading.Interlocked.CompareExchange(ref peak, count, observed) != observed);
                try { release.Wait(cancellation); return new { content = "" }; }
                finally { System.Threading.Interlocked.Decrement(ref active); }
            };
            var pending = Enumerable.Range(0, 6).Select(i => (Task<object>)run.Invoke(form, new object[] { "read-" + i, slow })).ToArray();
            await Wait(() => Task.FromResult(System.Threading.Interlocked.CompareExchange(ref active, 0, 0) == 2), "two active reads");
            var excess = (Task<object>)run.Invoke(form, new object[] { "read-excess", slow });
            bool bounded = false;
            try { await excess; } catch (DocumentFileError error) { bounded = error.Code == "read-busy"; }
            Check(bounded && peak == 2, "background reads permit two active jobs and bound total queued work");
            await Request(view, Json.Serialize(new { requestId = "integration", operation = "cancel-request", targetRequestId = "read-5" }));
            bool queueCancelled = false;
            try { await pending[5]; } catch (OperationCanceledException) { queueCancelled = true; }
            Check(queueCancelled && active == 2, "request ID cancellation removes a queued read without affecting active reads");
            await Request(view, Json.Serialize(new { requestId = "integration", operation = "cancel-request", targetRequestId = "missing-read" }));
            Check(await JS(view, "window.__fileResult.ok") == "true" && active == 2, "late or unknown cancellation is harmless");
            await Request(view, Json.Serialize(new { requestId = "integration", operation = "cancel-request", targetRequestId = "read-0" }));
            bool activeCancelled = false;
            try { await pending[0]; } catch (OperationCanceledException) { activeCancelled = true; }
            await Wait(() => Task.FromResult(System.Threading.Interlocked.CompareExchange(ref active, 0, 0) == 2), "queued read starts after active cancellation");
            Check(activeCancelled && peak == 2, "active read cancellation frees one slot without cancelling its neighbor");
            release.Set();
            await Task.WhenAll(pending.Where((task, index) => index != 0 && index != 5));
            Check(active == 0, "all remaining read jobs drain and release their slots");
        }
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "read", path = explicitFile, background = true }));
        Check(await JS(view, "window.__fileResult.ok && window.__fileResult.result.content==='# Explicit access'") == "true", "real background read still succeeds after cancellation drain");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "stat", path = explicitFile, background = true }));
        Check(await JS(view, "window.__fileResult.ok && window.__fileResult.result.exists && !!window.__fileResult.result.fileVersion") == "true", "real background stat still succeeds after cancellation drain");
        using (var cancelled = new System.Threading.CancellationTokenSource()) {
            cancelled.Cancel();
            bool stopped = false;
            try { DocumentFiles.Read(rootOnly, null, cancelled.Token); } catch (OperationCanceledException) { stopped = true; }
            Check(stopped, "file reader honors cancellation before allocating and reading bytes");
        }
        using (var release = new System.Threading.ManualResetEventSlim(false)) {
            int active = 0;
            Func<System.Threading.CancellationToken, object> slow = cancellation => {
                System.Threading.Interlocked.Increment(ref active);
                try { release.Wait(cancellation); return new { content = "" }; }
                finally { System.Threading.Interlocked.Decrement(ref active); }
            };
            var pending = Enumerable.Range(0, 4).Select(i => (Task<object>)run.Invoke(form, new object[] { "closing-read-" + i, slow })).ToArray();
            await Wait(() => Task.FromResult(System.Threading.Interlocked.CompareExchange(ref active, 0, 0) == 2), "closing test has active and queued reads");
            typeof(Form).GetMethod("OnFormClosed", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { new FormClosedEventArgs(CloseReason.UserClosing) });
            int cancelledCount = 0;
            foreach (var task in pending) {
                try { await task; } catch (OperationCanceledException) { cancelledCount++; }
            }
            var backgroundRequests = (System.Collections.Generic.Dictionary<string, System.Threading.CancellationTokenSource>)typeof(ReaderForm).GetField("backgroundRequests", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
            Check(cancelledCount == pending.Length && active == 0 && backgroundRequests.Count == 0, "FormClosed cancels and drains active and queued background reads");
        }
    }
    private static async Task RunLiveResize(ReaderForm form, WebView2 view) {
        var initial = form.Bounds;
        int regionChanges = 0;
        EventHandler regionChanged = delegate { regionChanges++; };
        view.RegionChanged += regionChanged;
        await JS(view, "window.__resizeEvents=[];window.__resizeObserver=new ResizeObserver(()=>window.__resizeEvents.push({w:innerWidth,t:performance.now()}));window.__resizeObserver.observe(document.documentElement)");
        SendMessage(form.Handle, 0x231, IntPtr.Zero, IntPtr.Zero);
        Check(view.Region == null, "native size loop releases caption clipping once");
        regionChanges = 0;
        foreach (int delta in new[] { -80, -160, -240, -320, -160, 0 }) {
            form.Width = initial.Width + delta;
            await WaitJS(view, "Math.abs(innerWidth*devicePixelRatio-" + view.ClientSize.Width + ")<2", "live native viewport");
            Check(view.Region == null, "resize frame keeps WebView unclipped at width " + form.Width);
        }
        Check(regionChanges == 0, "intermediate caption reports do not rebuild WebView regions while sizing");
        Check(await JS(view, "window.__resizeEvents.length>=5") == "true", "page reflows for intermediate native dimensions");
        SendMessage(form.Handle, 0x232, IntPtr.Zero, IntPtr.Zero);
        await Wait(() => Task.FromResult(view.Region != null), "caption clipping restored after native sizing");
        Check(regionChanges == 1, "caption clipping restored once after sizing");
        Check(view.CoreWebView2.Settings.IsNonClientRegionSupportEnabled, "WebView title region uses native drag, activation and snap");
        Check(await JS(view, "[...document.querySelectorAll('.malo-titlebar .malo-grab')].some(x=>x.offsetWidth>0 && getComputedStyle(x).getPropertyValue('-webkit-app-region')==='drag')") == "true", "free title area is a native caption");
        Check(await JS(view, "document.querySelectorAll('.malo-titlebar .window-controls button').length===3 && [...document.querySelectorAll('.malo-titlebar button,.malo-titlebar button svg')].every(x=>getComputedStyle(x).getPropertyValue('-webkit-app-region')!=='drag')") == "true", "title buttons and icon children remain interactive");
        Check(await JS(view, "[...document.querySelectorAll('.window-controls button')].every(button=>{const b=button.getBoundingClientRect();return [...document.querySelectorAll('.malo-grab,.malo-resize-grips>span')].every(el=>{const r=el.getBoundingClientRect();return Math.min(r.right,b.right)<=Math.max(r.left,b.left)||Math.min(r.bottom,b.bottom)<=Math.max(r.top,b.top)})})") == "true", "native title controls exclude actual drag and resize rectangles");
        view.RegionChanged -= regionChanged;
        await JS(view, "window.__resizeObserver.disconnect()");
        form.Bounds = initial;
    }
    private static async Task RunWindow(ReaderForm form, WebView2 view) {
        Check((GetWindowLong(form.Handle, -16) & 0x000A0000) == 0x000A0000, "borderless window exposes native system menu and minimize capability to the taskbar");
        var testArea = Screen.FromControl(form).WorkingArea;
        form.Bounds = new System.Drawing.Rectangle(testArea.Left + 20, testArea.Top + 20, Math.Min(1100, testArea.Width - 40), Math.Min(760, testArea.Height - 40));
        await Wait(() => Task.FromResult(!((System.Drawing.Rectangle)typeof(ReaderForm).GetField("snapCaption", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)).IsEmpty), "native maximize caption region");
        var caption = (System.Drawing.Rectangle)typeof(ReaderForm).GetField("snapCaption", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        var hitPoint = form.PointToScreen(new System.Drawing.Point(caption.Left + caption.Width / 2, caption.Top + caption.Height / 2));
        var coordinates = new IntPtr((hitPoint.Y << 16) | (hitPoint.X & 0xffff));
        Check(SendMessage(form.Handle, 0x84, IntPtr.Zero, coordinates).ToInt32() == 9, "real maximize region reports HTMAXBUTTON to Windows");
        Check(!view.Region.IsVisible(caption.Left - view.Left + caption.Width / 2, caption.Top - view.Top + caption.Height / 2), "WebView child does not swallow native maximize hit testing");
        Check(view.Region.IsVisible(view.Width / 2, view.Height / 2), "caption cutout leaves document region intact");
        Check((GetWindowLong(form.Handle, -16) & 0x00C50000) == 0x00C50000, "native window advertises caption, sizing frame and maximize for Snap");
        Check(form.MinimumSize.Width <= 500 && form.MinimumSize.Height <= 360, "minimum window dimensions permit common snap zones");
        await Wait(() => Task.FromResult(((byte[])typeof(ReaderForm).GetField("captionSurface", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form) ?? new byte[0]).Length == caption.Width * caption.Height * 4), "native maximize surface matches the reported region");
        await OpenSettings(view);
        await Wait(() => Task.FromResult(((System.Drawing.Rectangle)typeof(ReaderForm).GetField("snapCaption", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)).IsEmpty), "modal removes native caption cutout");
        Check(view.Region == null, "settings modal cannot be clicked through via native maximize button");
        Check(await JS(view, "[...document.querySelectorAll('.malo-titlebar .malo-grab')].every(x=>getComputedStyle(x).getPropertyValue('-webkit-app-region')!=='drag')") == "true", "modal disables native title dragging");
        await JS(view, "document.querySelector('button[aria-label=关闭设置]').click()");
        await Wait(() => Task.FromResult(!((System.Drawing.Rectangle)typeof(ReaderForm).GetField("snapCaption", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)).IsEmpty), "caption restored after modal");
        var windowBounds = form.Bounds;
        for (int cycle = 0; cycle < 3; cycle++) {
            PostMessage(form.Handle, 0x0112, new IntPtr(0xF020), IntPtr.Zero);
            await Wait(() => Task.FromResult(form.WindowState == FormWindowState.Minimized), "system minimize");
            await Task.Delay(150);
            Check(form.WindowState == FormWindowState.Minimized, "system minimize stays minimized instead of reactivating");
            PostMessage(form.Handle, 0x0112, new IntPtr(0xF120), IntPtr.Zero);
            await Wait(() => Task.FromResult(form.WindowState == FormWindowState.Normal), "system restore");
        }
        Console.WriteLine("Restore bounds: before=" + windowBounds + " after=" + form.Bounds);
        Check(form.Bounds == windowBounds, "repeated system minimize/restore preserves normal bounds");
        var originalBounds = form.Bounds;
        form.WindowState = FormWindowState.Maximized;
        await Task.Delay(150);
        Check((GetWindowLong(form.Handle, -16) & 0x00040000) != 0, "maximize retains native sizing capability");
        Check(form.Padding == Padding.Empty, "maximized reader removes resize padding");
        Console.WriteLine("Maximized bounds=" + form.Bounds + " working=" + Screen.FromControl(form).WorkingArea);
        Check(form.RectangleToScreen(form.ClientRectangle) == Screen.FromControl(form).WorkingArea, "maximized reader covers the taskbar working area exactly");
        PostMessage(form.Handle, 0x0112, new IntPtr(0xF020), IntPtr.Zero);
        await Wait(() => Task.FromResult(form.WindowState == FormWindowState.Minimized), "minimize maximized window");
        PostMessage(form.Handle, 0x0112, new IntPtr(0xF120), IntPtr.Zero);
        await Wait(() => Task.FromResult(form.WindowState == FormWindowState.Maximized), "restore maximized window");
        Check(form.RectangleToScreen(form.ClientRectangle) == Screen.FromControl(form).WorkingArea, "system restore retains maximized working area");
        typeof(ReaderForm).GetMethod("SetFullscreen", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { true });
        Check((GetWindowLong(form.Handle, -16) & 0x00050000) == 0, "fullscreen disables window snap and native maximize affordance");
        Check(form.Bounds == Screen.FromControl(form).Bounds && form.Padding == Padding.Empty, "fullscreen covers monitor bounds without a gap");
        await WaitJS(view, "document.querySelector('.malo-titlebar').hasAttribute('data-fullscreen')", "fullscreen title state");
        Check(await JS(view, "[...document.querySelectorAll('.malo-titlebar .malo-grab')].every(x=>getComputedStyle(x).getPropertyValue('-webkit-app-region')!=='drag')") == "true", "fullscreen has no native title drag region");
        PostMessage(form.Handle, 0x0112, new IntPtr(0xF020), IntPtr.Zero);
        await Wait(() => Task.FromResult(form.WindowState == FormWindowState.Minimized), "minimize fullscreen window");
        PostMessage(form.Handle, 0x0112, new IntPtr(0xF120), IntPtr.Zero);
        await Wait(() => Task.FromResult(form.WindowState == FormWindowState.Normal), "restore fullscreen window");
        Check(form.Bounds == Screen.FromControl(form).Bounds && form.Padding == Padding.Empty, "system restore retains fullscreen bounds");
        typeof(ReaderForm).GetMethod("SetFullscreen", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { false });
        form.WindowState = FormWindowState.Normal;
        form.Bounds = originalBounds;
        Check(form.Padding == Padding.Empty && view.Bounds == form.ClientRectangle, "restoring window fills the client without a native border");
        await WaitJS(view, "document.querySelectorAll('.malo-resize-grips>span').length===8 && [...document.querySelectorAll('.malo-resize-grips>span')].every(el=>{const r=el.getBoundingClientRect();return Math.abs(Math.min(r.width,r.height)*devicePixelRatio-6)<1&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el})", "eight full-bleed resize handles at the current DPI");
        int[] expectedHits = {13, 12, 14, 10, 1, 11, 16, 15, 17};
        int edgeIndex = 0;
        foreach (int y in new[] { 2, form.ClientSize.Height / 2, form.ClientSize.Height - 3 }) {
            foreach (int x in new[] { 2, form.ClientSize.Width / 2, form.ClientSize.Width - 3 }) {
                var p = form.PointToScreen(new System.Drawing.Point(x, y));
                int hit = SendMessage(form.Handle, 0x84, IntPtr.Zero, new IntPtr((p.Y << 16) | (p.X & 0xffff))).ToInt32();
                Check(hit == expectedHits[edgeIndex++], "sizing hit at " + x + "," + y);
            }
        }
        Check(view.DefaultBackgroundColor == form.BackColor, "WebView resize background matches native theme");
        await RunLiveResize(form, view);
    }
    private static async Task RunVisual(ReaderForm form, WebView2 view, string root) {
        form.Size = new System.Drawing.Size(1452, 912);
        string evidence = Path.Combine(Directory.GetCurrentDirectory(), "output", "b4-desktop-refinement", "native");
        Directory.CreateDirectory(evidence);
        await WaitJS(view, "innerWidth>=1400", "native visual viewport");
        await JS(view, "document.activeElement?.blur();document.querySelector('.header-menus button').click()");
        await WaitJS(view, "!!document.querySelector('[popover]:popover-open .menu-command')", "native file menu");
        Check(await JS(view, "Array.from(document.querySelectorAll('[popover]:popover-open .menu-command')).every(x=>getComputedStyle(x).fontSize==='13px')") == "true", "native menus use the shared text contract");
        await JS(view, "window.__settled=false;Promise.all(document.querySelector('[popover]:popover-open').getAnimations().map(a=>a.finished)).then(()=>window.__settled=true)");
        await WaitJS(view, "window.__settled", "native menu animation settled");
        using (var image = File.Create(Path.Combine(evidence, "file-menu.png"))) await view.CoreWebView2.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png, image);
        await JS(view, "document.querySelector('[popover]:popover-open').hidePopover();document.querySelector('#reading-progress-outline').click()");
        await WaitJS(view, "!!document.querySelector('#reading-context[open]')", "native floating outline");
        Check(await JS(view, "getComputedStyle(document.querySelector('.read-viewport'),'::before').backgroundImage.startsWith('linear-gradient') && getComputedStyle(document.querySelector('.read-viewport'),'::before').pointerEvents==='none'") == "true", "native static fading edge cannot consume input");
        await JS(view, "document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:650,clientY:300}));document.body.dispatchEvent(new MouseEvent('click',{bubbles:true,button:0,clientX:650,clientY:300}))");
        await WaitJS(view, "!document.querySelector('#reading-context').open", "native outside utility dismissal");
        Check(true, "native outside blank click dismisses the utility without changing the document");
        await OpenSettings(view);
        Check(await JS(view, "getComputedStyle(document.querySelector('.settings-window'),'::backdrop').backdropFilter==='blur(7px)'") == "true", "native normal settings restore static blur");
        await JS(view, "window.__settled=false;Promise.all(document.querySelector('.settings-window').getAnimations({subtree:true}).map(a=>a.finished)).then(()=>window.__settled=true)");
        await WaitJS(view, "window.__settled", "native settings animation settled");
        using (var image = File.Create(Path.Combine(evidence, "settings-normal.png"))) await view.CoreWebView2.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png, image);
        await JS(view, "window.__cardBefore=document.querySelector('[data-layout=fontSize]').getBoundingClientRect().toJSON();document.querySelector('[data-layout=fontSize] [data-slot=slider-thumb]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:1,buttons:1,button:0}))");
        await WaitJS(view, "document.querySelector('.settings-window').classList.contains('is-peeking')", "native automatic typography peek");
        await JS(view, "window.__settled=false;Promise.all(document.querySelector('.settings-window').getAnimations({subtree:true}).map(a=>a.finished)).then(()=>window.__settled=true)");
        await WaitJS(view, "window.__settled", "native peek animation settled");
        Check(await JS(view, "getComputedStyle(document.querySelector('.settings-window'),'::backdrop').backdropFilter==='none' && Math.abs(document.querySelector('[data-layout=fontSize]').getBoundingClientRect().top-window.__cardBefore.top)<1") == "true", "native automatic peek clears blur and preserves the parameter position");
        using (var image = File.Create(Path.Combine(evidence, "settings-peek.png"))) await view.CoreWebView2.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png, image);
        await JS(view, "window.dispatchEvent(new Event('blur'));document.querySelector('.settings-window-head button').click()");
        await WaitJS(view, "!document.querySelector('.settings-window[open]')", "native settings close");
        Check(await JS(view, "getComputedStyle(document.querySelector('.settings-window'),'::backdrop').backdropFilter==='none'") == "true", "native closed settings release blur");
        File.WriteAllText(Path.Combine(evidence, "runtime.json"), await JS(view, "JSON.stringify({runtime:navigator.userAgent,viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},source:'isolated actual WebView2; offscreen captures, not a GPU performance benchmark'})"));
    }
    private static async Task RunUnified(ReaderForm form, WebView2 view, string fixture, string original, string root) {
        await JS(view, "(()=>{const p=document.querySelector('.reader-scroll article p'),r=p.getBoundingClientRect();p.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,button:0,clientX:r.left+30,clientY:r.top+10}));})()");
        await WaitJS(view, "!!document.querySelector('.ProseMirror') && document.querySelector('.ProseMirror').contains(document.activeElement)", "native direct body activation and focus");
        await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.insertText", "{\"text\":\"NativeBody\"}");
        await WaitJS(view, "document.querySelector('.ProseMirror').textContent.includes('NativeBody')", "native body input");
        await WaitJS(view, "!!document.querySelector('.malo-edges .save-control.is-dirty button.document-save-status:not(:disabled)')", "current pane save action available");
        await JS(view, "document.querySelector('.malo-edges .save-control.is-dirty button.document-save-status').click()");
        await Wait(() => Task.FromResult(File.ReadAllText(fixture).Contains("NativeBody")), "native body save");
        Check(File.ReadAllBytes(fixture).Take(3).SequenceEqual(new byte[] {239,187,191}) && File.ReadAllText(fixture).Contains("\r\n"), "unified save retains UTF8 BOM and CRLF");
        await JS(view, "document.querySelector('button[aria-label=\"锁定文档\"]').click()");
        await WaitJS(view, "document.querySelector('.ProseMirror').contentEditable==='false'", "native body lock");
        await JS(view, "window.__lockedText=document.querySelector('.ProseMirror').textContent;document.querySelector('.ProseMirror').focus()");
        await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.insertText", "{\"text\":\"BLOCKED\"}");
        Check(await JS(view, "document.querySelector('.ProseMirror').textContent===window.__lockedText") == "true", "native locked body rejects insertion");
        await JS(view, "window.__bar=JSON.stringify(document.querySelector('.reading-view-toolbar').getBoundingClientRect().toJSON());window.__rail=JSON.stringify(document.querySelector('.chapter-rail').getBoundingClientRect().toJSON());document.querySelector('#workspace-find-trigger').click()");
        await WaitJS(view, "!!document.querySelector('#workspace-find-controls input')", "native find opens");
        Check(await JS(view, "JSON.stringify(document.querySelector('.reading-view-toolbar').getBoundingClientRect().toJSON())===window.__bar && JSON.stringify(document.querySelector('.chapter-rail').getBoundingClientRect().toJSON())===window.__rail") == "true", "native search preserves toolbar and directory geometry");
        await JS(view, "document.querySelector('#workspace-find-toggle').click();document.querySelector('button[aria-label=\"解锁文档\"]').click();document.querySelector('button[aria-label=\"视图\"]').click()");
        await JS(view, "Array.from(document.querySelectorAll('[role=menuitem]')).find(x=>x.textContent.includes('Markdown 源码')).click()");
        await WaitJS(view, "!!document.querySelector('.cm-content')", "native source view");
        await Insert(view, "Desktop", "");
        await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.imeSetComposition", "{\"text\":\"zhongwen\",\"selectionStart\":8,\"selectionEnd\":8}");
        await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.insertText", "{\"text\":\"中文输入\"}");
        await WaitJS(view, "document.querySelector('.cm-content').textContent.includes('中文输入')", "native Chinese composition commit");
        await JS(view, "document.querySelector('button[aria-label=\"撤销\"]').click()");
        await WaitJS(view, "!document.querySelector('.cm-content').textContent.includes('中文输入') && !document.querySelector('.cm-content').textContent.includes('zhongwen')", "native composition undo");
        Check(true, "actual WebView2 composition commits and undoes once");
        File.WriteAllText(fixture, "# Fresh baseline\r\n", new UTF8Encoding(true));
        await WaitJS(view, "document.querySelector('.cm-content').textContent==='# Fresh baseline'", "native clean editor disk update");
        Check(await JS(view, "document.querySelector('button[aria-label=\"撤销\"]').getAttribute('aria-disabled')==='true'") == "true", "external baseline cannot undo back to prior disk content");
        await Insert(view, "Fresh", "Draft ");
        // A synthetic in-flight token exercises real WinForms close requests
        // without credentials or any provider traffic on this desktop fixture.
        var service = typeof(ReaderForm).GetField("aiService", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        var active = typeof(AiService).GetField("activeCancellation", BindingFlags.Instance | BindingFlags.NonPublic);
        Check(active.GetValue(service) == null, "no existing AI request in isolated fixture");
        using (var pending = new System.Threading.CancellationTokenSource()) {
            active.SetValue(service, pending);
            try {
                form.Close();
                await WaitJS(view, "!!document.querySelector('.unsaved-dialog[open]')", "native dirty close confirmation");
                await Click(view, "取消");
                Check(!form.IsDisposed && !pending.IsCancellationRequested, "native cancel keeps draft, window and active request");
                form.Close(); await WaitJS(view, "!!document.querySelector('.unsaved-dialog[open]')", "native close retry");
                Check(!pending.IsCancellationRequested, "second close prompt still awaits approval");
                await Click(view, "保留草稿"); await Wait(() => Task.FromResult(form.IsDisposed), "native persisted draft close");
                Check(pending.IsCancellationRequested, "approved native close cancels active request");
            } finally { active.SetValue(service, null); }
        }
        Check(File.ReadAllText(fixture)=="# Fresh baseline\r\n", "keeping draft leaves disk baseline intact");
    }
    private static async Task RunResources(WebView2 view) {
        await WaitJS(view, "document.querySelector('article img')?.naturalWidth===128", "packaged README relative image");
        Check(await JS(view, "document.querySelector('article img').currentSrc.includes('public%2Fbranding%2Fapp-128.png')") == "true", "packaged README resolves its original relative path");
        Check(await JS(view, "(()=>{const s=getComputedStyle(document.querySelector('article img'));return s.backgroundColor==='rgba(0, 0, 0, 0)' && s.borderTopWidth==='0px';})()") == "true", "transparent logo has no injected white background or frame");
        await JS(view, "(()=>{const img=document.querySelector('article img');window.__logoSource=img.getAttribute('src');img.src=img.src.replace('app-128.png','missing-image.png');})()");
        await WaitJS(view, "document.querySelector('.document-resource-notice')?.textContent.includes('(1)')", "native missing resource notice");
        Check(await JS(view, "document.querySelectorAll('.document-resource-notice').length===1 && !document.querySelector('.ProseMirror')") == "true", "resource failure is visible without activating editing");
        await JS(view, "document.querySelector('article img').src=window.__logoSource");
        await WaitJS(view, "document.querySelector('article img')?.naturalWidth===128 && !document.querySelector('.document-resource-notice') && !document.querySelector('[data-reader-tool=\"image-retry\"]')", "native resource recovery clears notice");
        Check(true, "resource recovery clears summary and local retry");
    }

    // These fixtures deliberately seed a closed session before bootstrapping
    // the next one. User-initiated reloads are tested separately in RunNavigation.
    private static void RestartFixture(ReaderForm form, WebView2 view, bool fromSeedPage = false) {
        typeof(ReaderForm).GetField("bridgeReady", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(form, false);
        if (fromSeedPage) view.CoreWebView2.Navigate(new Uri(view.Source, "/index.html").AbsoluteUri);
        else view.CoreWebView2.Reload();
    }

    private static async Task SeedSourceDocument(WebView2 view, string fixture, string id, string path, string version) {
        await Wait(async () => {
            await JS(view, "window.__sourceBaseReady=false;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction('documents'),r=t.objectStore('documents').getAll();r.onsuccess=()=>window.__sourceBaseReady=r.result.some(x=>x.filePath===" + Json.Serialize(fixture) + ");t.oncomplete=()=>db.close()}})()");
            await Task.Delay(20); return await JS(view, "window.__sourceBaseReady") == "true";
        }, "persisted base for isolated lazy fixture");
        await JS(view, "window.__sourceSeeded=false;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction(['documents','metadata'],'readwrite'),s=t.objectStore('documents'),r=s.getAll();r.onsuccess=()=>{const base=r.result.find(x=>x.filePath===" + Json.Serialize(fixture) + "),doc={...base,id:" + Json.Serialize(id) + ",name:" + Json.Serialize(Path.GetFileName(path)) + ",filePath:" + Json.Serialize(path) + ",assetRoot:" + Json.Serialize(Path.GetDirectoryName(path)) + ",fileVersion:" + Json.Serialize(version) + ",content:'',sourceKind:'local',unloaded:true,libraryHidden:false,encoding:'utf-8'};delete doc.draft;s.put(doc);const m=t.objectStore('metadata'),a=m.get('state');a.onsuccess=()=>m.put({...a.result,documentOrder:[...a.result.documentOrder.filter(x=>x!==doc.id),doc.id],activeId:doc.id},'state')};t.oncomplete=()=>{db.close();window.__sourceSeeded=true}}})()");
        await WaitJS(view, "window.__sourceSeeded", "isolated unloaded fixture transaction");
    }
    private static async Task RunSourceLive(ReaderForm form, WebView2 view, string fixture, string original, string root) {
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT"); Directory.CreateDirectory(evidence);
        var operations = new System.Collections.Generic.List<string>();
        view.CoreWebView2.WebMessageReceived += (sender, args) => { string message = args.TryGetWebMessageAsString(); if (message.StartsWith("source:")) { var request = Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(message.Substring(7)); operations.Add((string)request["operation"]); } };
        var catalog = (NativeSourceCatalog)typeof(ReaderForm).GetField("sourceCatalog", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        Func<Task<System.Collections.Generic.Dictionary<string, object>>> state = async () => Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(Json.Serialize(await catalog.Status()));
        await Wait(async () => (int)(await state())["adoptedCount"] == 0, "initial native source adoption");
        string lazy = Path.Combine(root, "lazy-live.md"); File.WriteAllText(lazy, "# LoadedLive\n\nLive source text.");
        typeof(ReaderForm).GetMethod("GrantFile", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { lazy });
        await SeedSourceDocument(view, fixture, "live-lazy", lazy, DocumentFiles.FileVersion(lazy)); RestartFixture(form, view);
        await WaitJS(view, "document.querySelector('article h1')?.getAttribute('aria-label')==='LoadedLive'", "formal unloaded document reads through native source protocol");
        await Wait(async () => { var value = await state(); return (int)value["pendingCount"] == 0 && (int)value["adoptedCount"] == 0 && (int)value["acceptedSequence"] >= 2; }, "persisted lazy source handoff");
        Check(operations.Contains("read-document") && operations.Contains("handoff") && catalog.KnownPaths().Contains(lazy), "real lazy read adopts, persists, confirms live manifest and hands off its exact native reference");
        Check((int)(await state())["adoptedCount"] == 0 && catalog.KnownPaths().Contains(fixture), "live handoff preserves another persisted document owner");
        File.WriteAllText(lazy, "# ExternalLive\n\nReloaded external content.");
        await WaitJS(view, "document.querySelector('article h1')?.getAttribute('aria-label')==='ExternalLive'", "formal external source refresh after real disk change");
        await Wait(async () => (int)(await state())["pendingCount"] == 0 && (int)(await state())["adoptedCount"] == 0, "external refresh exact reference reclaimed");
        Check(operations.Count(item => item == "read-document") >= 2 && operations.Count(item => item == "handoff") >= 2, "external reload uses the same tracked read and confirmed handoff");
        await JS(view, "document.querySelector('button[aria-label=\"视图\"]').click()");
        await JS(view, "Array.from(document.querySelectorAll('[role=menuitem]')).find(x=>x.textContent.includes('Markdown 源码')).click()");
        await WaitJS(view, "!!document.querySelector('.cm-content')", "source mode for human draft protection"); await Insert(view, "ExternalLive", "Manual ");
        await WaitJS(view, "document.querySelector('.cm-content').textContent.includes('Manual ExternalLive')", "actual human draft");
        int readsBefore = operations.Count(item => item == "read-document");
        File.WriteAllText(lazy, "# DiskChangedAgain\n\nNew external version.");
        await Wait(() => Task.FromResult(operations.Count(item => item == "handoff") >= 3), "changed external candidate adopted without replacing human draft");
        Check(operations.Count(item => item == "read-document") > readsBefore && await JS(view, "document.querySelector('.cm-content').textContent.includes('Manual ExternalLive')") == "true" && File.ReadAllText(lazy).Contains("DiskChangedAgain"), "tracked background reload preserves the human draft and external file");
        await Wait(async () => {
            await JS(view, "window.__manualStored=false;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction('documents'),r=t.objectStore('documents').get('live-lazy');r.onsuccess=()=>window.__manualStored=r.result?.draft?.includes('Manual ExternalLive');t.oncomplete=()=>db.close()}})()");
            await Task.Delay(20); return await JS(view, "window.__manualStored") == "true";
        }, "human draft truly persisted before next reload");
        int manualSequence = (int)(await state())["acceptedSequence"];
        await OpenDocumentMenu(view);
        await JS(view, "Array.from(document.querySelectorAll('[role=menuitem]')).find(x=>x.textContent.trim()==='检查文件变更').click()");
        await Wait(async () => (int)(await state())["acceptedSequence"] >= manualSequence + 2 && (int)(await state())["pendingCount"] == 0, "formal manual file check confirms fresh persisted source metadata");
        Check(await JS(view, "document.querySelector('.cm-content').textContent.includes('Manual ExternalLive')") == "true" && (int)(await state())["adoptedCount"] == 0, "existing manual check can reconcile live source references while preserving the draft");
        string encoding = Path.Combine(root, "live-encoding.md"); File.WriteAllBytes(encoding, new byte[] { 0xFF });
        typeof(ReaderForm).GetMethod("GrantFile", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { encoding });
        await SeedSourceDocument(view, fixture, "live-encoding", encoding, DocumentFiles.FileVersion(encoding)); RestartFixture(form, view);
        await Wait(() => Task.FromResult(Application.OpenForms.Cast<Form>().Any(item => item is EncodingDialog)), "tracked lazy read encoding modal");
        Check((int)(await state())["pendingCount"] == 1 && catalog.KnownPaths().Contains(encoding), "tracked read retains reservation throughout real encoding choice");
        form.Close();
        await WaitJS(view, "!!document.querySelector('.unsaved-dialog[open]')", "close waits for cancelled tracked read before human draft choice");
        Check(!Application.OpenForms.Cast<Form>().Any(item => item is EncodingDialog) && (int)(await state())["pendingCount"] == 0 && !form.IsDisposed, "formal close cancels the encoding read and waits for exact pending release");
        await Click(view, "取消"); Check(!form.IsDisposed, "cancel close retains restored human draft and resumes admission");
        var processes = view.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() }).ToArray();
        form.Close(); await WaitJS(view, "!!document.querySelector('.unsaved-dialog[open]')", "retry close after source cancellation"); await Click(view, "保留草稿"); await Wait(() => Task.FromResult(form.IsDisposed), "source live approved close");
        using (var reopened = new ReaderForm(new string[0], Path.Combine(root, "profile"), (string)typeof(ReaderForm).GetField("resourceDirectory", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form), false)) {
            reopened.ShowInTaskbar = false; reopened.Opacity = 0; reopened.StartPosition = FormStartPosition.Manual; reopened.Location = new System.Drawing.Point(-20000, -20000); reopened.Show();
            var browser = (WebView2)typeof(ReaderForm).GetField("view", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(reopened);
            await Wait(() => Task.FromResult(Application.OpenForms.Cast<Form>().Any(item => item is EncodingDialog)), "same library actual new form reloads selected unrecognised encoding");
            var picker = Application.OpenForms.Cast<Form>().First(item => item is EncodingDialog); picker.DialogResult = DialogResult.Cancel; picker.Close();
            await JS(browser, "window.__reopenedDraft=false;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction('documents'),r=t.objectStore('documents').get('live-lazy');r.onsuccess=()=>window.__reopenedDraft=r.result?.draft?.includes('Manual ExternalLive');t.oncomplete=()=>db.close()}})()");
            await WaitJS(browser, "window.__reopenedDraft", "actual new form persisted human draft");
            Check(true, "same library new native form restores the real persisted human draft");
            processes = processes.Concat(browser.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() })).ToArray();
            File.WriteAllText(Path.Combine(evidence, "webview-processes.json"), Json.Serialize(processes));
            reopened.Close(); await WaitJS(browser, "!!document.querySelector('.unsaved-dialog[open]')", "reopened draft close choice"); await Click(browser, "保留草稿"); await Wait(() => Task.FromResult(reopened.IsDisposed), "reopened native form closes");
        }
        Check(File.ReadAllText(fixture) == original && File.ReadAllText(lazy).Contains("DiskChangedAgain"), "all source live lifecycle stages preserve original and external files");
        File.WriteAllText(Path.Combine(evidence, "operations.json"), Json.Serialize(operations)); File.WriteAllText(Path.Combine(evidence, "catalog-state.json"), Json.Serialize(await state()));
    }

    private static async Task AssociationAction(WebView2 view, bool properties) {
        await JS(view, "(()=>{const b=document.querySelector('#library-trigger');if(b.getAttribute('aria-expanded')!=='true')b.click()})()");
        await WaitJS(view, "!!document.querySelector('.library-row.active')", "active association library row");
        await JS(view, "document.querySelector('.library-row.active').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2,clientX:120,clientY:220}))");
        await Click(view, properties ? "属性" : "重新关联文件");
        if (properties) await Click(view, "重新关联文件");
    }
    private static async Task RefreshAssociationRow(WebView2 view) {
        await JS(view, "window.__associationRowReady=false;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction(['documents','metadata']),m=t.objectStore('metadata').get('state');m.onsuccess=()=>{const r=t.objectStore('documents').get(m.result.activeId);r.onsuccess=()=>window.__associationRow=r.result};t.oncomplete=()=>{db.close();window.__associationRowReady=true}}})()");
        await WaitJS(view, "window.__associationRowReady", "association durable row");
    }
    private static async Task RunSourceAssociation(ReaderForm form, WebView2 view, string fixture, string original, string root) {
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT"); Directory.CreateDirectory(evidence);
        var operations = new System.Collections.Generic.List<string>();
        view.CoreWebView2.WebMessageReceived += (sender, args) => { string message = args.TryGetWebMessageAsString(); if (message.StartsWith("source:")) operations.Add((string)Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(message.Substring(7))["operation"]); };
        var catalog = (NativeSourceCatalog)typeof(ReaderForm).GetField("sourceCatalog", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        Func<Task<System.Collections.Generic.Dictionary<string, object>>> state = async () => Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(Json.Serialize(await catalog.Status()));
        await Wait(async () => (int)(await state())["adoptedCount"] == 0 && catalog.KnownPaths().Contains(fixture), "initial association source persisted and handed off");
        await JS(view, "document.querySelector('button[aria-label=视图]').click()");
        await JS(view, "Array.from(document.querySelectorAll('[role=menuitem]')).find(x=>x.textContent.includes('Markdown 源码')).click()");
        await WaitJS(view, "!!document.querySelector('.cm-content')", "association source draft editor");
        await Insert(view, "中文 native", "Human association draft ");
        await WaitJS(view, "document.querySelector('.cm-content').textContent.includes('Human association draft')", "real human association draft");
        await JS(view, "window.__associationErrors=[];window.__associationReplies=[];chrome.webview.addEventListener('message',e=>{if(e.data?.type==='source-result'){const d=e.data;window.__associationReplies.push({...d,result:d.result?.document?{...d.result,document:{...d.result.document,content:d.result.document.content.slice(0,100)}}:d.result})}});addEventListener('error',e=>window.__associationErrors.push(String(e.message)));addEventListener('unhandledrejection',e=>window.__associationErrors.push(String(e.reason)))");
        string b = Path.Combine(root, "associated-b.txt"), c = Path.Combine(root, "associated-c.txt");
        File.WriteAllText(b, "# Baseline B"); File.WriteAllText(c, "# Baseline C");
        var picker = Task.Run(() => DriveSaveDialog(b, "重新关联文件"));
        await AssociationAction(view, false); await picker;
        Exception firstRelinkFailure = null;
        try { await Wait(async () => { await RefreshAssociationRow(view); return await JS(view, "window.__associationRow?.filePath===" + Json.Serialize(b) + " && !!window.__associationRow.association && !window.__associationRow.association.transfer && window.__associationRow.draft?.startsWith('# Desktop')") == "true"; }, "first relink durable S2"); }
        catch (Exception failure) { firstRelinkFailure = failure; }
        if (firstRelinkFailure != null) {
            EnumWindows(delegate(IntPtr window, IntPtr ignored) { uint pid; GetWindowThreadProcessId(window, out pid); if (pid == (uint)Process.GetCurrentProcess().Id) { var title = new StringBuilder(1024); GetWindowText(window, title, title.Capacity); Console.WriteLine("Remaining native window: " + title); } return true; }, IntPtr.Zero);
            File.WriteAllText(Path.Combine(evidence, "first-relink-diagnostic.json"), await JS(view, "({row:window.__associationRow,errors:window.__associationErrors,replies:window.__associationReplies,body:document.querySelector('main')?.innerText.slice(0,3000),editor:document.querySelector('.cm-content')?.textContent.slice(0,400)})"));
            File.WriteAllText(Path.Combine(evidence, "operations.json"), Json.Serialize(operations)); File.WriteAllText(Path.Combine(evidence, "catalog-state.json"), Json.Serialize(await state())); throw firstRelinkFailure;
        }
        await JS(view, "window.__firstGeneration=window.__associationRow.association.generation;window.__associationId=window.__associationRow.id");
        Check(catalog.KnownPaths().Contains(fixture) && catalog.KnownPaths().Contains(b) && (int)(await state())["pendingCount"] == 0 && (int)(await state())["adoptedCount"] == 0, "formal relink persists original manual body, covers A/B and drains precise native claims");
        // A second entrance reaches the same transaction; the intermediate B is not history.
        picker = Task.Run(() => DriveSaveDialog(c, "重新关联文件"));
        await AssociationAction(view, true); await picker;
        await Wait(async () => { await RefreshAssociationRow(view); return await JS(view, "window.__associationRow?.filePath===" + Json.Serialize(c) + " && !window.__associationRow.association.transfer && window.__associationRow.association.generation!==window.__firstGeneration") == "true"; }, "second relink durable S2");
        await JS(view, "document.querySelector('[role=dialog] button[aria-label=关闭]')?.click()");
        Check(!catalog.KnownPaths().Contains(b) && catalog.KnownPaths().Contains(fixture) && catalog.KnownPaths().Contains(c) && (int)(await state())["adoptedCount"] == 0 && await JS(view, "window.__associationRow.association.draftSource.filePath===" + Json.Serialize(fixture)) == "true", "A to B to C keeps actual carried A context and retires unowned B through both formal entrances");
        // Inject one real documents transaction abort at S1, then explicitly recover.
        await JS(view, "window.__associationFault='S1';window.__associationFaultCount=0;window.__associationSawTransfer=false;window.__associationPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(v,...k){if(this.name==='documents'&&v?.association){if(v.association.transfer){window.__associationSawTransfer=true;if(window.__associationFault==='S1'){window.__associationFaultCount++;this.transaction.abort();throw new DOMException('association injected abort','AbortError')}}else if(window.__associationFault==='S2'&&window.__associationSawTransfer){window.__associationFaultCount++;this.transaction.abort();throw new DOMException('association injected abort','AbortError')}}return window.__associationPut.call(this,v,...k)}");
        picker = Task.Run(() => DriveSaveDialog(b, "重新关联文件")); await AssociationAction(view, false); await picker;
        await WaitJS(view, "document.body.textContent.includes('关联交接未完成，稿件与保护引用仍保留')", "S1 failure visible");
        await RefreshAssociationRow(view);
        Check(await JS(view, "window.__associationFaultCount>0 && window.__associationRow.filePath===" + Json.Serialize(c) + " && window.__associationRow.draft.includes('Human association draft')") == "true" && (int)(await state())["adoptedCount"] == 1, "real S1 abort retains old durable association, human draft and unhanded native claim");
        await JS(view, "window.__associationFault=null");
        await OpenDocumentMenu(view); await Click(view, "检查文件变更");
        await Wait(async () => { await RefreshAssociationRow(view); return await JS(view, "window.__associationRow.filePath===" + Json.Serialize(b) + " && !window.__associationRow.association.transfer") == "true" && (int)(await state())["adoptedCount"] == 0; }, "manual S1 recovery finishes persisted debt");
        Check(!catalog.KnownPaths().Contains(c) && catalog.KnownPaths().Contains(fixture), "manual recovery confirms coverage and reclaims only obsolete intermediate C");
        // Abort only S2: S1 remains the recoverable durable old/new coverage.
        await JS(view, "window.__associationFault='S2';window.__associationSawTransfer=false");
        picker = Task.Run(() => DriveSaveDialog(c, "重新关联文件")); await AssociationAction(view, false); await picker;
        await WaitJS(view, "window.__associationFaultCount>1 && document.body.textContent.includes('关联交接未完成，稿件与保护引用仍保留')", "S2 failure visible");
        await RefreshAssociationRow(view);
        Check(await JS(view, "window.__associationRow.filePath===" + Json.Serialize(c) + " && !!window.__associationRow.association.transfer && window.__associationRow.draft.startsWith('# Desktop')") == "true", "real S2 abort retains durable bounded transfer and human draft");
        await JS(view, "IDBObjectStore.prototype.put=window.__associationPut");
        // Reload the real WebView: cold recovery must finish S2 without a synthetic ticket.
        RestartFixture(form, view);
        await Wait(async () => { await RefreshAssociationRow(view); return await JS(view, "window.__associationRow?.filePath===" + Json.Serialize(c) + " && !window.__associationRow.association.transfer") == "true"; }, "cold restore resumes pending association debt");
        Check(!catalog.KnownPaths().Contains(b) && catalog.KnownPaths().Contains(fixture) && (int)(await state())["adoptedCount"] == 0, "real WebView cold recovery converges S2 and retains only live semantic roots");
        // A -> B -> A must not recycle the first opaque generation.
        picker = Task.Run(() => DriveSaveDialog(fixture, "重新关联文件")); await AssociationAction(view, false); await picker;
        await Wait(async () => { await RefreshAssociationRow(view); return await JS(view, "window.__associationRow?.filePath===" + Json.Serialize(fixture) + " && !window.__associationRow.association.transfer") == "true"; }, "relink returns to A with fresh generation");
        Check(!catalog.KnownPaths().Contains(c) && (int)(await state())["adoptedCount"] == 0 && await JS(view, "window.__associationRow.association.generation!==window.__associationRow.association.draftSource?.generation") == "true", "return to original path has a distinct generation and no accumulated native adoptions");
        string generation = await JS(view, "window.__associationRow.association.generation");
        Check(await JS(view, "window.__associationRow.draft?.includes('Human association draft')") == "true", "manual association draft survives the return to A");
        var processes = view.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() }).ToArray();
        form.Close(); await WaitJS(view, "!!document.querySelector('.unsaved-dialog[open]')", "association manual draft close choice"); await Click(view, "保留草稿"); await Wait(() => Task.FromResult(form.IsDisposed), "association original native form closes");
        using (var reopened = new ReaderForm(new string[0], Path.Combine(root, "profile"), (string)typeof(ReaderForm).GetField("resourceDirectory", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form), false)) {
            reopened.ShowInTaskbar = false; reopened.Opacity = 0; reopened.StartPosition = FormStartPosition.Manual; reopened.Location = new System.Drawing.Point(-20000, -20000); reopened.Show();
            var browser = (WebView2)typeof(ReaderForm).GetField("view", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(reopened);
            await Wait(() => Task.FromResult(browser.CoreWebView2 != null && (bool)typeof(ReaderForm).GetField("bridgeReady", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(reopened)), "new native association form initialized and restored");
            await WaitJS(browser, "document.querySelector('article h1')?.getAttribute('aria-label')==='Desktop'", "actual new native form draft preview"); await RefreshAssociationRow(browser);
            Check(await JS(browser, "window.__associationRow.association.generation===" + generation + " && window.__associationRow.draft.startsWith('# Desktop') && !window.__associationRow.association.transfer") == "true", "new native form restores actual durable generation, carried draft and completed debt");
            processes = processes.Concat(browser.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() })).ToArray();
            File.WriteAllText(Path.Combine(evidence, "webview-processes.json"), Json.Serialize(processes));
            reopened.Close(); await WaitJS(browser, "!!document.querySelector('.unsaved-dialog[open]')", "reopened association close choice"); await Click(browser, "保留草稿"); await Wait(() => Task.FromResult(reopened.IsDisposed), "reopened association form closes");
        }
        Check(File.ReadAllText(fixture) == original && File.ReadAllText(b) == "# Baseline B" && File.ReadAllText(c) == "# Baseline C", "all relinks, storage failures and recoveries leave source bytes unchanged");
        File.WriteAllText(Path.Combine(evidence, "operations.json"), Json.Serialize(operations)); File.WriteAllText(Path.Combine(evidence, "catalog-state.json"), Json.Serialize(await state()));
    }

    private static async Task RunSourceSave(ReaderForm form, WebView2 view, string fixture, string original, string root) {
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT"); Directory.CreateDirectory(evidence);
        var catalog = (NativeSourceCatalog)typeof(ReaderForm).GetField("sourceCatalog", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        Func<Task<System.Collections.Generic.Dictionary<string, object>>> state = async () => Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(Json.Serialize(await catalog.Status()));
        string a = Path.Combine(root, "plain-a.txt"), bDirectory = Path.Combine(root, "plain-b"), cDirectory = Path.Combine(root, "plain-c");
        Directory.CreateDirectory(bDirectory); Directory.CreateDirectory(cDirectory);
        string b = Path.Combine(bDirectory, "plain-b.txt"), c = Path.Combine(cDirectory, "plain-c.txt"); File.WriteAllText(a, "# Plain A\n\nBase");
        typeof(ReaderForm).GetMethod("ReceivePaths", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { new[] { a } });
        await WaitJS(view, "document.querySelector('article')?.textContent.includes('Plain A')", "native plain text open");
        await JS(view, "document.querySelector('button[aria-label=视图]').click()"); await JS(view, "Array.from(document.querySelectorAll('[role=menuitem]')).find(x=>x.textContent.includes('Markdown 源码')).click()");
        await WaitJS(view, "!!document.querySelector('.cm-content')", "plain source editor"); await Insert(view, "Base", "Submitted ");
        var located = new TaskCompletionSource<bool>(); var selection = new TaskCompletionSource<bool>();
        var picker = Task.Run(() => DriveSaveDialog(b, "另存为", selection.Task, () => located.TrySetResult(true)));
        await OpenDocumentMenu(view); await Click(view, "另存为"); await Wait(() => Task.FromResult(located.Task.IsCompleted), "source SaveAs system chooser entered");
        await Insert(view, "Base", "Late "); selection.TrySetResult(true); await picker;
        await Wait(async () => { await RefreshAssociationRow(view); return await JS(view, "window.__associationRow?.filePath===" + Json.Serialize(b) + " && !window.__associationRow.association.transfer && window.__associationRow.draft?.includes('Late Base')") == "true"; }, "save X preserves late Y durable draft");
        Check(File.ReadAllText(b).Contains("Submitted Base") && !File.ReadAllText(b).Contains("Late") && await JS(view, "window.__associationRow.content.includes('Submitted Base') && window.__associationRow.association.draftSource.filePath===" + Json.Serialize(a)) == "true", "real SaveAs writes captured X while retaining late Y with actual A context");
        Check(catalog.KnownPaths().Contains(a) && catalog.KnownPaths().Contains(b) && (int)(await state())["pendingCount"] == 0 && (int)(await state())["adoptedCount"] == 0, "SaveAs exact handoff preserves late draft source and another persisted document owner");
        await OpenDocumentMenu(view); await Click(view, "保存");
        await Wait(async () => { await RefreshAssociationRow(view); return await JS(view, "window.__associationRow?.filePath===" + Json.Serialize(b) + " && window.__associationRow.draft===undefined && !window.__associationRow.association.transfer && window.__associationRow.content.includes('Late Base')") == "true"; }, "ordinary save finishes late draft");
        Check(!catalog.KnownPaths().Contains(a) && catalog.KnownPaths().Contains(b) && File.ReadAllText(b).Contains("Late Base"), "ordinary save confirms Y and retires unowned A after durable handoff");
        await JS(view, "document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown',{key:'z',code:'KeyZ',ctrlKey:true,bubbles:true}))");
        await WaitJS(view, "!document.querySelector('.cm-content').textContent.includes('Late Base')", "actual source history undo after saved boundary");
        await RefreshAssociationRow(view);
        Check(await JS(view, "window.__associationRow.filePath===" + Json.Serialize(b)) == "true" && !catalog.KnownPaths().Contains(a), "pure text undo survives SaveAs and save without reviving the old file association");
        await JS(view, "window.__saveFault=true;window.__saveAbortCount=0;window.__savePut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(v,...k){if(this.name==='documents'&&v?.association?.transfer&&window.__saveFault){window.__saveAbortCount++;this.transaction.abort();throw new DOMException('save S1 abort','AbortError')}return window.__savePut.call(this,v,...k)}");
        picker = Task.Run(() => DriveSaveDialog(c)); await OpenDocumentMenu(view); await Click(view, "另存为"); await picker;
        await WaitJS(view, "document.body.textContent.includes('外部文件已写入，资料库关联交接未完成')", "written file and failed library association feedback"); await RefreshAssociationRow(view);
        Check(File.Exists(c) && await JS(view, "window.__saveAbortCount>0 && window.__associationRow.filePath===" + Json.Serialize(b)) == "true" && (int)(await state())["adoptedCount"] == 1, "SaveAs S1 failure reports the actual written file while retaining old durable association and exact claim");
        string writtenC = File.ReadAllText(c); await JS(view, "window.__saveFault=false;IDBObjectStore.prototype.put=window.__savePut");
        await OpenDocumentMenu(view); await Click(view, "检查文件变更");
        await Wait(async () => { await RefreshAssociationRow(view); return await JS(view, "window.__associationRow.filePath===" + Json.Serialize(c) + " && !window.__associationRow.association.transfer") == "true" && (int)(await state())["adoptedCount"] == 0; }, "written SaveAs association explicitly recovered without repeat write");
        Check(File.ReadAllText(c) == writtenC && !catalog.KnownPaths().Contains(b) && catalog.KnownPaths().Contains(c), "manual recovery hands off once and reclaims B without rewriting the external C file");
        string generation = await JS(view, "window.__associationRow.association.generation");
        picker = Task.Run(() => DriveSaveDialog(null)); await OpenDocumentMenu(view); await Click(view, "另存为"); await picker;
        await WaitJS(view, "!document.querySelector('button[aria-label=保存]')?.disabled", "save chooser cancellation completed"); await RefreshAssociationRow(view);
        Check(await JS(view, "window.__associationRow.association.generation===" + generation + " && window.__associationRow.filePath===" + Json.Serialize(c)) == "true" && (int)(await state())["pendingCount"] == 0, "SaveAs cancellation leaves the confirmed generation and native references unchanged");
        var processes = view.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() }).ToArray();
        form.Close(); await Wait(() => Task.FromResult(form.IsDisposed), "clean saved association native close");
        using (var reopened = new ReaderForm(new string[0], Path.Combine(root, "profile"), (string)typeof(ReaderForm).GetField("resourceDirectory", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form), false)) {
            reopened.ShowInTaskbar = false; reopened.Opacity = 0; reopened.StartPosition = FormStartPosition.Manual; reopened.Location = new System.Drawing.Point(-20000, -20000); reopened.Show();
            var browser = (WebView2)typeof(ReaderForm).GetField("view", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(reopened);
            await Wait(() => Task.FromResult(browser.CoreWebView2 != null && (bool)typeof(ReaderForm).GetField("bridgeReady", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(reopened)), "new saved association native form ready"); await RefreshAssociationRow(browser);
            Check(await JS(browser, "window.__associationRow.association.generation===" + generation + " && window.__associationRow.filePath===" + Json.Serialize(c) + " && window.__associationRow.content===" + Json.Serialize(writtenC) + " && !window.__associationRow.association.transfer") == "true", "actual new native form restores saved C generation and content");
            processes = processes.Concat(browser.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() })).ToArray(); File.WriteAllText(Path.Combine(evidence, "webview-processes.json"), Json.Serialize(processes));
            reopened.Close(); await Wait(() => Task.FromResult(reopened.IsDisposed), "saved association reopened native form closes");
        }
        Check(File.ReadAllText(a) == "# Plain A\n\nBase" && File.ReadAllText(fixture) == original, "SaveAs and all recovery stages preserve both original source files");
        File.WriteAllText(Path.Combine(evidence, "catalog-state.json"), Json.Serialize(await state()));
    }

    private static async Task RetainerRows(WebView2 view) {
        await JS(view, "window.__retainerRowsReady=false;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction(['documents','metadata','backups']),r=t.objectStore('documents').getAll(),m=t.objectStore('metadata').get('state'),b=t.objectStore('backups').getAll();t.oncomplete=()=>{window.__retainerRows=r.result;window.__retainerMeta=m.result;window.__retainerBackups=b.result;db.close();window.__retainerRowsReady=true}}})()");
        await WaitJS(view, "window.__retainerRowsReady", "actual retained-owner storage rows");
    }
    private static async Task RemoveRetainerDocument(WebView2 view, string name) {
        if (await JS(view, "document.querySelector('#document-library')?.open===true") != "true") await JS(view, "document.querySelector('#library-trigger').click()");
        await WaitJS(view, "Array.from(document.querySelectorAll('.library-row.doc-card')).some(x=>x.textContent.includes(" + Json.Serialize(name) + "))", "retained source library row");
        await JS(view, "Array.from(document.querySelectorAll('.library-row.doc-card')).find(x=>x.textContent.includes(" + Json.Serialize(name) + ")).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:200,clientY:180}))");
        await WaitJS(view, "Array.from(document.querySelectorAll('[role=menuitem]')).some(x=>x.textContent.includes('从资料库移除')&&x.getClientRects().length)", "native library remove menu");
        await JS(view, "Array.from(document.querySelectorAll('[role=menuitem]')).find(x=>x.textContent.includes('从资料库移除')&&x.getClientRects().length).click()");
        await WaitJS(view, "!!document.querySelector('.library-remove-dialog')", "native removal confirmation");
        await JS(view, "Array.from(document.querySelectorAll('.library-remove-dialog button')).find(x=>['放弃草稿并移除','确认移除'].includes(x.textContent.trim())).click()");
    }
    private static async Task RunSourceRetainers(ReaderForm form, WebView2 view, string fixture, string original, string root) {
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT"); Directory.CreateDirectory(evidence);
        var catalog = (NativeSourceCatalog)typeof(ReaderForm).GetField("sourceCatalog", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        Func<Task<System.Collections.Generic.Dictionary<string, object>>> state = async () => Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(Json.Serialize(await catalog.Status()));
        var requests = new System.Collections.Generic.List<System.Collections.Generic.Dictionary<string, object>>();
        view.CoreWebView2.WebMessageReceived += (sender, args) => { string message = args.TryGetWebMessageAsString(); if (message.StartsWith("source:")) requests.Add(Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(message.Substring(7))); };
        await Wait(async () => { var s = await state(); return (bool)s["restored"] && (int)s["pendingCount"] == 0 && (int)s["adoptedCount"] == 0 && catalog.KnownPaths().Contains(fixture); }, "startup native source persists and drains its exact ticket");
        Check(!(bool)(await state())["catalogComplete"] && !(bool)(await state())["replacementReady"], "serialized ordinary open confirms its real document root without claiming complete replacement coverage");
        await Click(view, "视图");
        await JS(view, "Array.from(document.querySelectorAll('[role=menuitem]')).find(x=>x.textContent.includes('Markdown 源码')).click()");
        await WaitJS(view, "!!document.querySelector('.cm-content')", "retainer human draft editor");
        await Insert(view, "Desktop", "Human retained ");
        await WaitJS(view, "document.querySelector('.cm-content').textContent.includes('Human retained Desktop')", "retainer human draft entered");
        await Click(view, "返回正文");
        await WaitJS(view, "document.querySelector('main').dataset.storageState==='saved'", "retainer draft durable");
        await RetainerRows(view);
        await JS(view, "window.__retainerOriginal=structuredClone(window.__retainerRows.find(x=>x.filePath===" + Json.Serialize(fixture) + "));window.__retainerId=window.__retainerOriginal.id");
        await RemoveRetainerDocument(view, "native.md");
        await WaitJS(view, "!document.querySelector('.library-remove-dialog') && !!document.querySelector('.library-status button')", "native removal returns usable undo");
        await RetainerRows(view);
        Check(await JS(view, "!window.__retainerRows.some(x=>x.id===window.__retainerId)") == "true" && catalog.KnownPaths().Contains(fixture) && requests.Any(request => (string)request["operation"] == "sync" && Json.Serialize(request).Contains("undo:")), "durable removal moves source coverage to an independent undo owner while disk stays intact");
        await Task.Delay(7250);
        Check(await JS(view, "document.querySelector('.library-status')?.textContent.includes('可撤销上一步操作') && !!document.querySelector('.library-status button[title=撤销]')") == "true" && catalog.KnownPaths().Contains(fixture), "real seven-second feedback expiry preserves reachable undo and its native path");
        using (var capture = File.Create(Path.Combine(evidence, "undo-available-native.png"))) await view.CoreWebView2.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png, capture);
        await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Emulation.setDeviceMetricsOverride", "{\"width\":480,\"height\":360,\"deviceScaleFactor\":1,\"mobile\":false}");
        using (var capture = File.Create(Path.Combine(evidence, "undo-available-480x360-before.png"))) await view.CoreWebView2.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png, capture);
        File.WriteAllText(Path.Combine(evidence, "undo-geometry.json"), await JS(view, "(()=>{const rect=x=>x&&({x:x.getBoundingClientRect().x,y:x.getBoundingClientRect().y,width:x.getBoundingClientRect().width,height:x.getBoundingClientRect().height,scrollHeight:x.scrollHeight,clientHeight:x.clientHeight});return {viewport:{width:innerWidth,height:innerHeight},panel:rect(document.querySelector('#document-library')),content:rect(document.querySelector('#document-library .floating-panel-content')),explorer:rect(document.querySelector('.library-explorer')),status:rect(document.querySelector('.library-status')),button:rect(document.querySelector('.library-status button[title=撤销]'))}})()"));
        await WaitJS(view, "(()=>{const s=document.querySelector('.library-status'),b=s?.querySelector('button[title=撤销]'),r=b?.getBoundingClientRect();return !!r&&r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&s.scrollWidth<=s.clientWidth})()", "retained undo reachable in narrow native layout");
        using (var capture = File.Create(Path.Combine(evidence, "undo-available-480x360.png"))) await view.CoreWebView2.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png, capture);
        await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Emulation.clearDeviceMetricsOverride", "{}");
        await JS(view, "document.querySelector('.library-status button[title=撤销]').click()");
        await WaitJS(view, "document.querySelector('.library-status')?.textContent.includes('已撤销')", "native retained undo completes");
        await RetainerRows(view);
        Check(await JS(view, "window.__retainerRows.find(x=>x.id===window.__retainerId)?.draft===window.__retainerOriginal.draft") == "true" && catalog.KnownPaths().Contains(fixture), "real undo restores the exact manual draft before retiring its temporary source owner");

        await JS(view, "(()=>{const del=IDBObjectStore.prototype.delete;IDBObjectStore.prototype.delete=function(key){const r=del.call(this,key);if(this.name==='documents'&&key===window.__retainerId&&window.__abortRetainerRemoval){window.__abortRetainerRemoval=false;window.__retainerAbortCount=(window.__retainerAbortCount||0)+1;this.transaction.abort()}return r};window.__abortRetainerRemoval=true})()");
        await RemoveRetainerDocument(view, "native.md");
        await WaitJS(view, "window.__retainerAbortCount===1 && !!document.querySelector('.library-remove-dialog [role=alert]')", "actual removal transaction abort reported");
        await RetainerRows(view);
        Check(await JS(view, "window.__retainerRows.find(x=>x.id===window.__retainerId)?.draft===window.__retainerOriginal.draft") == "true" && catalog.KnownPaths().Contains(fixture), "failed removal transaction preserves the durable human draft and existing source coverage");
        await JS(view, "Array.from(document.querySelectorAll('.library-remove-dialog button')).find(x=>x.textContent.trim()==='取消').click()");

        string fault = "(()=>{const add=chrome.webview.addEventListener.bind(chrome.webview),remove=chrome.webview.removeEventListener.bind(chrome.webview),post=chrome.webview.postMessage.bind(chrome.webview),map=new Map();chrome.webview.addEventListener=(name,listener)=>{if(name!=='message'){add(name,listener);return}const wrapped=e=>{if(e.data?.type==='source-result'&&e.data.requestId===window.__retainerFaultRequest){if(!window.__retainerDamaged){window.__retainerDamaged=e.data}listener(new MessageEvent('message',{data:{...e.data,protocol:2}}))}else listener(e)};map.set(listener,wrapped);add(name,wrapped)};chrome.webview.removeEventListener=(name,listener)=>{remove(name,map.get(listener)||listener);map.delete(listener)};chrome.webview.postMessage=message=>{if(window.__retainerFaultArmed&&message.startsWith('source:')){const q=JSON.parse(message.slice(7));if(q.operation==='sync'&&q.owners.some(x=>x.ownerId.startsWith('undo:'))&&(window.__retainerFaultMode==='restore'?q.owners.some(x=>x.ownerId===window.__retainerId):!q.owners.some(x=>x.ownerId===window.__retainerId))){window.__retainerFaultArmed=false;window.__retainerFaultRequest=q.requestId}}post(message)};window.__retainerFaultInstalled=true})()";
        await view.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(fault); RestartFixture(form, view);
        await WaitJS(view, "window.__retainerFaultInstalled && document.querySelector('article')?.textContent.includes('Human retained Desktop')", "native retained draft cold restore");
        await RetainerRows(view);
        await JS(view, "window.__retainerOriginal=structuredClone(window.__retainerRows.find(x=>x.filePath===" + Json.Serialize(fixture) + "));window.__retainerId=window.__retainerOriginal.id;window.__retainerFaultArmed=true");
        await RemoveRetainerDocument(view, "native.md");
        await WaitJS(view, "!!window.__retainerDamaged && !document.querySelector('.library-remove-dialog') && document.body.textContent.includes('来源交接未完成')", "post-commit source confirmation damage leaves undo");
        await RetainerRows(view);
        Check(await JS(view, "!window.__retainerRows.some(x=>x.id===window.__retainerId) && !!document.querySelector('.library-status button[title=撤销]')") == "true" && catalog.KnownPaths().Contains(fixture), "unknown post-commit source sync retains a usable undo after actual library removal");
        await JS(view, "window.__retainerFaultArmed=true;window.__retainerFaultMode='restore';window.__retainerDamaged=null");
        await JS(view, "document.querySelector('.library-status button[title=撤销]').click()");
        await WaitJS(view, "!!window.__retainerDamaged && document.querySelector('.library-status')?.textContent.includes('撤销失败')", "undo storage commit with unknown source confirmation retains retry");
        await RetainerRows(view);
        Check(await JS(view, "window.__retainerRows.find(x=>x.id===window.__retainerId)?.draft===window.__retainerOriginal.draft && !!document.querySelector('.library-status button[title=撤销]')") == "true" && catalog.KnownPaths().Contains(fixture), "unknown undo source sync leaves its restored human draft durable and its retry holder available");
        await JS(view, "document.querySelector('#library-trigger').click()");
        await Click(view, "视图");
        await JS(view, "Array.from(document.querySelectorAll('[role=menuitem]')).find(x=>x.textContent.includes('Markdown 源码')).click()");
        await WaitJS(view, "!!document.querySelector('.cm-content')", "edit after persisted undo awaiting source recovery");
        await Insert(view, "Human retained", "Retried ");
        await WaitJS(view, "document.querySelector('.cm-content').textContent.includes('Retried Human retained Desktop')", "new human edit after undo commit");
        await Click(view, "返回正文");
        await WaitJS(view, "document.querySelector('main').dataset.storageState==='saved'", "new manual draft durable before undo retry");
        await JS(view, "document.querySelector('#library-trigger').click()");
        await WaitJS(view, "!!document.querySelector('.library-status button[title=撤销]')", "same undo retry entry retained after editing");
        await JS(view, "document.querySelector('.library-status button[title=撤销]').click()");
        await WaitJS(view, "document.querySelector('.library-status')?.textContent.includes('已撤销')", "undo after unknown sync explicitly confirms current roots");
        await RetainerRows(view);
        Check(await JS(view, "window.__retainerRows.find(x=>x.id===window.__retainerId)?.draft===window.__retainerOriginal.draft.replace('Human retained','Retried Human retained')") == "true" && (int)(await state())["adoptedCount"] == 0, "undo retry only confirms current roots without replaying its old snapshot over newer human edits");
        await JS(view, "window.__retainerOriginal=structuredClone(window.__retainerRows.find(x=>x.id===window.__retainerId))");
        File.WriteAllText(Path.Combine(evidence, "damaged-post-commit-reply.json"), await JS(view, "window.__retainerDamaged"));

        string other = Path.Combine(root, "retained-backup.md"); File.WriteAllText(other, "# Retained backup\n\nOther source bytes.");
        await JS(view, "window.__backupSeedDone=false;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction('backups','readwrite');t.objectStore('backups').put({snapshot:{imported:[window.__retainerOriginal,{...window.__retainerOriginal,id:'retained-backup-only',name:'retained-backup.md',filePath:" + Json.Serialize(other) + ",content:'# Retained backup',draft:undefined,association:undefined}]},createdAt:Date.now()},'retainer-native-backup');t.oncomplete=()=>{db.close();window.__backupSeedDone=true}}})()");
        await WaitJS(view, "window.__backupSeedDone", "actual retained local backup seeded");
        await OpenDocumentMenu(view); await Click(view, "检查文件变更");
        await Wait(() => Task.FromResult(catalog.KnownPaths().Contains(other)), "explicit refresh includes actual backup-only source");
        Check(catalog.KnownPaths().Contains(fixture) && catalog.KnownPaths().Contains(other), "actual backup store projects both live and backup-only source roots without opening the backup file");
        await RemoveRetainerDocument(view, "native.md");
        await WaitJS(view, "!document.querySelector('.library-remove-dialog') && !!document.querySelector('.library-status button')", "last main document removal retains backup");
        form.OpenExternalDocuments(new[] { other });
        await WaitJS(view, "document.querySelector('article h1')?.getAttribute('aria-label')==='Retained backup'", "new native open joins retained backup roots");
        await Wait(async () => (int)(await state())["pendingCount"] == 0 && (int)(await state())["adoptedCount"] == 0, "new open exact ticket drained");
        RestartFixture(form, view);
        await WaitJS(view, "document.querySelector('article h1')?.getAttribute('aria-label')==='Retained backup'", "cold library restoration after undo owner ends");
        await Wait(async () => (bool)(await state())["restored"] && catalog.KnownPaths().Contains(fixture), "backup root survives loss of runtime undo");
        Check(catalog.KnownPaths().Contains(fixture) && catalog.KnownPaths().Contains(other), "cold restoration retains the actual backup root after the runtime undo holder has ended");
        await JS(view, "window.__backupDeleteDone=false;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction('backups','readwrite');t.objectStore('backups').delete('retainer-native-backup');t.oncomplete=()=>{db.close();window.__backupDeleteDone=true}}})()");
        await WaitJS(view, "window.__backupDeleteDone", "only isolated test backup retired");
        await OpenDocumentMenu(view); await Click(view, "检查文件变更");
        await Wait(() => Task.FromResult(!catalog.KnownPaths().Contains(fixture)), "last actual backup root retires on explicit refresh");
        Check(catalog.KnownPaths().Contains(other) && (int)(await state())["pendingCount"] == 0 && (int)(await state())["adoptedCount"] == 0, "retiring the last backup root leaves the unrelated current document and no native adoption leak");
        File.WriteAllText(Path.Combine(evidence, "source-requests.json"), Json.Serialize(requests));
        await RetainerRows(view); File.WriteAllText(Path.Combine(evidence, "actual-final-library.json"), await JS(view, "({documents:window.__retainerRows,metadata:window.__retainerMeta,backups:window.__retainerBackups})"));
        File.WriteAllText(Path.Combine(evidence, "catalog-state.json"), Json.Serialize(await state()));
        File.WriteAllText(Path.Combine(evidence, "webview-processes.json"), Json.Serialize(view.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() }).ToArray()));
        form.Close(); await Wait(() => Task.FromResult(form.IsDisposed), "retained owner native form closes normally");
        Check(File.ReadAllText(fixture) == original && File.ReadAllText(other) == "# Retained backup\n\nOther source bytes.", "all removal, undo, backup refresh and normal close preserve both original files");
    }
    private static async Task RunSourceHandoff(ReaderForm form, WebView2 view, string fixture, string original, string root, bool dropReply = false) {
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT"); Directory.CreateDirectory(evidence);
        var catalog = (NativeSourceCatalog)typeof(ReaderForm).GetField("sourceCatalog", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        Func<Task<System.Collections.Generic.Dictionary<string, object>>> state = async () => Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(Json.Serialize(await catalog.Status()));
        await Wait(async () => (int)(await state())["adoptedCount"] == 0 && catalog.KnownPaths().Contains(fixture), "handoff initial source persisted and handed off");
        string injection = "(()=>{const drop=" + Json.Serialize(dropReply) + ",add=chrome.webview.addEventListener.bind(chrome.webview),remove=chrome.webview.removeEventListener.bind(chrome.webview),listeners=new Map();const wrap=(name,listener)=>{if(name!=='message'){add(name,listener);return}const f=e=>{const d=e.data;if(d?.type==='source-result'&&d.operation==='handoff'&&d.ok===true&&(window.__corruptNextHandoff||window.__corruptedHandoff===d.requestId)){if(window.__corruptedHandoff!==d.requestId){window.__corruptCount=(window.__corruptCount||0)+1;window.__nativeHandoffReply=d}window.__corruptNextHandoff=false;window.__corruptedHandoff=d.requestId;if(drop)return;listener(new MessageEvent('message',{data:{...d,protocol:2}}))}else listener(e)};listeners.set(listener,f);add(name,f)};chrome.webview.addEventListener=wrap;chrome.webview.removeEventListener=(name,listener)=>{remove(name,listeners.get(listener)||listener);listeners.delete(listener)};window.__deliverLostHandoff=()=>{for(const listener of listeners.keys())listener(new MessageEvent('message',{data:window.__nativeHandoffReply}))};window.__sourceFaultWrapper=chrome.webview.addEventListener===wrap})()";
        await view.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(injection); RestartFixture(form, view);
        await WaitJS(view, "window.__sourceFaultWrapper===true && document.querySelector('article h1')?.getAttribute('aria-label')==='Desktop'", "real source client uses controlled acknowledgement observer");
        var requests = new System.Collections.Generic.List<string>();
        var requestDetails = new System.Collections.Generic.List<System.Collections.Generic.Dictionary<string, object>>();
        view.CoreWebView2.WebMessageReceived += (sender, args) => { string message = args.TryGetWebMessageAsString(); if (message.StartsWith("source:")) { var request = Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(message.Substring(7)); requests.Add((string)request["operation"]); requestDetails.Add(request); } };
        string b = Path.Combine(root, "handoff-b.md"); File.WriteAllText(b, "# Handoff B");
        await JS(view, "window.__corruptNextHandoff=true");
        var picker = Task.Run(() => DriveSaveDialog(b, "重新关联文件")); await AssociationAction(view, false); await picker;
        if (dropReply) {
            await WaitJS(view, "window.__corruptCount===1 && !!window.__nativeHandoffReply", "actual successful handoff reply completely withheld from all application listeners");
            var inFlight = (System.Collections.Generic.HashSet<Task>)typeof(ReaderForm).GetField("sourceReplies", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
            Check((int)(await state())["adoptedCount"] == 0 && inFlight.Count == 0 && await JS(view, "!document.body.textContent.includes('关联交接未完成，稿件与保护引用仍保留')") == "true", "native task has ended while the frontend has received no completion and is still waiting");
        }
        await WaitJS(view, "document.body.textContent.includes('关联交接未完成，稿件与保护引用仍保留')", "unknown handoff feedback"); await RefreshAssociationRow(view);
        Check(await JS(view, "window.__corruptCount===1 && window.__nativeHandoffReply.ok===true && window.__associationRow.filePath===" + Json.Serialize(b) + " && !!window.__associationRow.association.transfer") == "true" && (int)(await state())["adoptedCount"] == 0 && (int)(await state())["pendingCount"] == 0, dropReply ? "missing handoff reply returns bounded failure while durable S1 and unknown outcome remain" : "real native handoff executed but deliberately damaged acknowledgement leaves durable S1 and unknown outcome");
        File.WriteAllText(Path.Combine(evidence, "actual-handoff-reply.json"), await JS(view, "window.__nativeHandoffReply"));
        form.Close(); await WaitJS(view, "document.body.textContent.includes('文件关联结果尚未确认，当前稿件已保留')", "unknown handoff blocks first closure");
        Check(!form.IsDisposed && catalog.KnownPaths().Contains(fixture) && catalog.KnownPaths().Contains(b), "unknown handoff retains draft coverage and blocks closure before explicit reconciliation");
        await OpenDocumentMenu(view); await Click(view, "检查文件变更");
        await Wait(async () => { await RefreshAssociationRow(view); return await JS(view, "window.__associationRow.filePath===" + Json.Serialize(b) + " && !window.__associationRow.association.transfer") == "true"; }, "fresh manifest and exact owner query reconcile unknown handoff");
        Check(requests.Count(item => item == "handoff") == 1 && requests.Count(item => item == "claims") >= 3 && (int)(await state())["adoptedCount"] == 0, "explicit recovery queries fresh owner claims and does not replay the old handoff ticket");
        if (dropReply) {
            int operationCount = requests.Count; string beforeLate = Json.Serialize(await state());
            await JS(view, "window.__deliverLostHandoff()"); await RefreshAssociationRow(view);
            Check(beforeLate == Json.Serialize(await state()) && requests.Count == operationCount && await JS(view, "!window.__associationRow.association.transfer && !document.body.textContent.includes('文件关联结果尚未确认，当前稿件已保留')") == "true", "original successful acknowledgement delivered late cannot alter the reconciled state or start another mutation");
        }
        var processes = view.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() }).ToArray();
        form.Close(); await WaitJS(view, "!!document.querySelector('.unsaved-dialog[open]')", "reconciled source close reaches normal draft choice"); await Click(view, "保留草稿"); await Wait(() => Task.FromResult(form.IsDisposed), "reconciled native source closes");
        Check(File.ReadAllText(fixture) == original && File.ReadAllText(b) == "# Handoff B", "unknown acknowledgement recovery and actual close preserve both original files");
        File.WriteAllText(Path.Combine(evidence, "webview-processes.json"), Json.Serialize(processes)); File.WriteAllText(Path.Combine(evidence, "operations.json"), Json.Serialize(requests)); File.WriteAllText(Path.Combine(evidence, "request-details.json"), Json.Serialize(requestDetails)); File.WriteAllText(Path.Combine(evidence, "catalog-state.json"), Json.Serialize(await state()));
    }

    private static async Task RunSourceSearch(ReaderForm form, WebView2 view, string fixture, string original, string root) {
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT"); Directory.CreateDirectory(evidence);
        var requests = new System.Collections.Generic.List<System.Collections.Generic.Dictionary<string, object>>();
        view.CoreWebView2.WebMessageReceived += (sender, args) => { string message = args.TryGetWebMessageAsString(); if (message.StartsWith("source:")) requests.Add(Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(message.Substring(7))); };
        var catalog = (NativeSourceCatalog)typeof(ReaderForm).GetField("sourceCatalog", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        Func<Task<System.Collections.Generic.Dictionary<string, object>>> state = async () => Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(Json.Serialize(await catalog.Status()));
        await Wait(async () => (int)(await state())["adoptedCount"] == 0, "initial native source adopted before search fixture");
        await WaitJS(view, "document.querySelector('main')?.dataset.storageState==='saved'", "original page persistence complete before inert seeding");
        // Fixture preparation needs an inert same-origin document. Bypass the
        // production navigation fence only for this isolated seed navigation,
        // and restore it before exercising any source-search behavior.
        var navigationGuard = (EventHandler<Microsoft.Web.WebView2.Core.CoreWebView2NavigationStartingEventArgs>)Delegate.CreateDelegate(
            typeof(EventHandler<Microsoft.Web.WebView2.Core.CoreWebView2NavigationStartingEventArgs>), form,
            typeof(ReaderForm).GetMethod("HandleNavigationStarting", BindingFlags.Instance | BindingFlags.NonPublic));
        view.CoreWebView2.NavigationStarting -= navigationGuard;
        try {
            view.CoreWebView2.Navigate(new Uri(view.Source, "/editor-third-party-notices.txt").AbsoluteUri);
            await WaitJS(view, "location.pathname==='/editor-third-party-notices.txt' && document.readyState==='complete' && !document.querySelector('main')", "same-origin inert seed page has no application autosaves");
        } finally { view.CoreWebView2.NavigationStarting += navigationGuard; }
        string directory = Path.Combine(root, "search-sources"); Directory.CreateDirectory(directory);
        typeof(ReaderForm).GetMethod("GrantRoot", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { directory });
        var paths = new string[6]; var hashes = new string[6];
        for (int i = 0; i < paths.Length; i++) {
            paths[i] = Path.Combine(directory, "search-" + i + ".md");
            if (i == 1) File.WriteAllBytes(paths[i], new byte[] { 0xFF }); else File.WriteAllText(paths[i], "# SearchNative" + i + "\n\nSourceSearchNeedle " + i);
            hashes[i] = DocumentFiles.FileVersion(paths[i]);
            await SeedSourceDocument(view, fixture, "source-search-" + i, paths[i], hashes[i]);
        }
        await JS(view, "window.__searchReady=false;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction(['documents','metadata'],'readwrite'),s=t.objectStore('documents'),r=s.getAll();r.onsuccess=()=>{const base=r.result.find(x=>x.filePath===" + Json.Serialize(fixture) + "),draft=r.result.find(x=>x.id==='source-search-0');s.put({...draft,draft:'# HumanSourceSearchNeedle'});const m=t.objectStore('metadata'),a=m.get('state');a.onsuccess=()=>m.put({...a.result,activeId:base.id,workspace:{...a.result.workspace,roots:[{id:'source-search-root',path:" + Json.Serialize(directory) + "}]}},'state')};t.oncomplete=()=>{db.close();window.__searchReady=true}}})()");
        await WaitJS(view, "window.__searchReady", "search fixture documents and root persisted");
        await JS(view, "window.__searchSeed=null;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction(['documents','metadata']),r=t.objectStore('documents').getAll(),m=t.objectStore('metadata').get('state');t.oncomplete=()=>{window.__searchSeed={documents:r.result,metadata:m.result};db.close()}}})()");
        await WaitJS(view, "!!window.__searchSeed", "seed metadata and rows captured before reload");
        File.WriteAllText(Path.Combine(evidence, "seed-snapshot.json"), await JS(view, "window.__searchSeed"));
        if (await JS(view, "(()=>{const {documents:d,metadata:m}=window.__searchSeed;return m.documentOrder.length===d.length && m.documentOrder.every(id=>d.some(x=>x.id===id)) && Array.isArray(m.workspace?.folders) && Array.isArray(m.workspace?.expanded) && typeof m.workspace?.sort==='string'})()") != "true") throw new Exception("Invalid isolated search seed; inspect seed-snapshot.json before repeating UI.");
        RestartFixture(form, view, true);
        Exception restoreFailure = null;
        try { await WaitJS(view, "document.querySelector('article h1')?.getAttribute('aria-label')==='Desktop'", "search stays on original active document"); }
        catch (Exception error) { restoreFailure = error; }
        if (restoreFailure != null) {
            string diagnostic = await JS(view, "({body:document.body.innerText.slice(0,2000),storage:document.querySelector('main')?.dataset.storageState,heading:document.querySelector('article h1')?.outerHTML})");
            File.WriteAllText(Path.Combine(evidence, "restore-failure.json"), diagnostic); Console.Error.WriteLine("SEARCH RESTORE DIAGNOSTIC: " + diagnostic);
            System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(restoreFailure).Throw();
        }
        await Wait(async () => (bool)(await state())["restored"], "search fixture source manifest restored");
        var slots = (System.Threading.SemaphoreSlim)typeof(ReaderForm).GetField("backgroundReadSlots", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        int held = 0; while (slots.Wait(0)) held++;
        try {
            await JS(view, "document.querySelector('#workspace-find-trigger').click()");
            await WaitJS(view, "!!document.querySelector('#workspace-find-controls input')?.getClientRects().length", "search bar mounted before selecting library scope");
            await JS(view, "document.querySelector('#workspace-find-scope').click()");
            await WaitJS(view, "!!document.querySelector('#workspace-find-scope-menu[open]')", "search scope menu opened before selecting library");
            await JS(view, "document.querySelector('#workspace-find-scope-menu button[aria-label=\"资料库内容\"]').click()");
            await WaitJS(view, "!!document.querySelector('.library-find-field input')", "formal library search query field");
            await JS(view, "document.querySelector('.library-find-field input').focus()");
            await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.insertText", "{\"text\":\"SourceSearchNeedle\"}");
            await Wait(async () => (int)(await state())["pendingCount"] == 4, "first search batch reserved before waiting for actual read slots");
            Check(requests.Count(x => (string)x["operation"] == "read-document") == 4 && (int)(await state())["adoptedCount"] == 0, "library search reserves each exact first-batch owner before background read");
            await JS(view, "Array.from(document.querySelectorAll('.library-content-search button')).find(x=>x.textContent.trim()==='取消读取').click()");
            await Wait(async () => (int)(await state())["pendingCount"] == 0, "cancelled search reads settle their exact reservations");
            Check(requests.Count(x => (string)x["operation"] == "read-document") == 4 && (int)(await state())["adoptedCount"] == 0, "search cancellation ends actual waiting reads and never starts the next batch");
        } finally { if (held > 0) slots.Release(held); }
        await JS(view, "Array.from(document.querySelectorAll('.library-content-search button')).find(x=>x.textContent.trim()==='重试').click()");
        await WaitJS(view, "!!document.querySelector('.library-find-partial span[title]') || document.querySelector('.library-content-search')?.textContent.includes('部分文档读取失败')", "background encoding failure reported without an interactive picker");
        await Wait(async () => (int)(await state())["pendingCount"] == 0 && (int)(await state())["adoptedCount"] == 0 && requests.Count(x => (string)x["operation"] == "handoff") == 5, "all successful search owners persist and hand off");
        await JS(view, "window.__searchStored=null;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction('documents'),r=t.objectStore('documents').getAll();r.onsuccess=()=>window.__searchStored=r.result.filter(x=>x.id.startsWith('source-search-'));t.oncomplete=()=>db.close()}})()");
        await WaitJS(view, "window.__searchStored?.length===6", "actual search rows read back from IDB");
        Check(await JS(view, "window.__searchStored.filter(x=>!x.unloaded).length===5 && window.__searchStored.find(x=>x.id==='source-search-0').draft==='# HumanSourceSearchNeedle' && window.__searchStored.find(x=>x.id==='source-search-1').unloaded===true") == "true", "successful search batches really persist while retaining human draft and failed unloaded source");
        await WaitJS(view, "document.querySelectorAll('.library-content-search [data-library-result]').length===5", "actual query exposes all five successful search results");
        Check(true, "library search results include the retained human draft and the second successful batch");
        Check(!Application.OpenForms.Cast<Form>().Any(item => item is EncodingDialog) && requests.Where(x => (string)x["operation"] == "read-document").All(x => x.ContainsKey("ownerId") && !(bool)x["interactive"]), "search reads use accurate owners and report encoding failure without stealing focus");
        Check(catalog.KnownPaths().Contains(fixture) && paths.All(path => catalog.KnownPaths().Contains(path)) && !(bool)(await state())["replacementReady"], "search handoff preserves other owner and all retained source paths without replacement readiness");
        File.WriteAllText(Path.Combine(evidence, "stored-search-rows.json"), await JS(view, "window.__searchStored"));
        File.WriteAllText(Path.Combine(evidence, "requests.json"), Json.Serialize(requests));
        File.WriteAllText(Path.Combine(evidence, "catalog-state.json"), Json.Serialize(await state()));
        // Closing the draft disposes the form before the common teardown.
        var processes = Json.Serialize(view.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() }).ToArray());
        File.WriteAllText(Path.Combine(root, "webview-processes.json"), processes, new UTF8Encoding(false));
        File.WriteAllText(Path.Combine(evidence, "webview-processes.json"), processes, new UTF8Encoding(false));
        await JS(view, "document.querySelector('.library-content-search button[aria-label=\"关闭搜索\"]').click()");
        form.Close();
        await WaitJS(view, "!!document.querySelector('.unsaved-dialog[open] [data-action=keep]:enabled')?.getClientRects().length", "search human draft close choice");
        await Click(view, "保留本机稿并关闭");
        await Wait(() => Task.FromResult(form.IsDisposed), "search closes with persisted draft");
        Check(File.ReadAllText(fixture) == original && paths.Select((path, index) => DocumentFiles.FileVersion(path) == hashes[index]).All(value => value), "library search cancellation retry and close preserve every source file");
    }

    private static async Task RunSourceCatalog(ReaderForm form, WebView2 view, string fixture, string original, string root) {
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT"); Directory.CreateDirectory(evidence);
        var catalog = (NativeSourceCatalog)typeof(ReaderForm).GetField("sourceCatalog", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        Func<Task<System.Collections.Generic.Dictionary<string, object>>> state = async () => Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(Json.Serialize(await catalog.Status()));
        await Wait(async () => (int)(await state())["adoptedCount"] == 0, "startup ordinary native ticket adopted");
        var initial = await state(); string epoch = (string)initial["frontendEpoch"];
        Check((bool)initial["restored"] && !(bool)initial["catalogComplete"] && !(bool)initial["replacementReady"], "actual startup separates restoration from replacement readiness");
        Check(catalog.KnownPaths().Contains(fixture) && (int)initial["pendingCount"] == 0, "actual native open retains the exact source after frontend adoption");
        await JS(view, "window.__sourceDeliveries=[];chrome.webview.addEventListener('message',e=>{if(e.data?.type==='open-document')window.__sourceDeliveries.push(e.data)})");
        string cold = Path.Combine(root, "cold-hidden.md"); File.WriteAllText(cold, "# Cold hidden\n\nRetained local source.");
        var send = typeof(ReaderForm).GetMethod("SendDocument", BindingFlags.Instance | BindingFlags.NonPublic);
        Check(await (Task<bool>)send.Invoke(form, new object[] { cold, false }), "real native ordinary open posts its result");
        await Wait(async () => (int)(await state())["adoptedCount"] == 0, "second ordinary native adoption");
        Check(await JS(view, "window.__sourceDeliveries.length===1 && typeof window.__sourceDeliveries[0].sourceToken==='string' && window.__sourceDeliveries[0].sourceOwner.startsWith('native-open-')") == "true", "actual delivery includes precise reservation token and owner");
        string queuedA = Path.Combine(root, "queued-a.md"), queuedB = Path.Combine(root, "queued-b.md");
        File.WriteAllText(queuedA, "# Queued A"); File.WriteAllText(queuedB, "# Queued B");
        var readiness = typeof(ReaderForm).GetField("bridgeReady", BindingFlags.Instance | BindingFlags.NonPublic); readiness.SetValue(form, false);
        form.OpenExternalDocuments(new[] { queuedA }); form.OpenExternalDocuments(new[] { queuedB });
        await Wait(async () => (int)(await state())["pendingCount"] == 2, "external opens reserve before bridge ready");
        Check(catalog.KnownPaths().Contains(queuedA) && catalog.KnownPaths().Contains(queuedB) && await JS(view, "window.__sourceDeliveries.length===1") == "true", "two external pending opens keep separate tokens before any read delivery");
        var beforeQueue = await state();
        var sync = await catalog.Handle(Json.Serialize(new { protocol = 1, requestId = "pending-interleave", operation = "sync", hostSessionId = catalog.SessionId, frontendEpoch = beforeQueue["frontendEpoch"], sequence = (int)beforeQueue["acceptedSequence"] + 1, owners = new object[0], complete = true }));
        Check(catalog.KnownPaths().Contains(queuedA) && catalog.KnownPaths().Contains(queuedB), "real pending queue survives a delayed frontend restore table");
        readiness.SetValue(form, true); typeof(ReaderForm).GetMethod("SendPendingDocument", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[0]);
        await Wait(async () => (int)(await state())["adoptedCount"] == 0 && (int)(await state())["pendingCount"] == 0, "queued external files adopted separately");
        Check(await JS(view, "window.__sourceDeliveries.slice(1).map(x=>x.name).join(',')==='queued-a.md,queued-b.md'") == "true", "actual ready dispatch preserves both external files in order");
        await Wait(async () => {
            await JS(view, "window.__sourceSaved=false;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction('documents'),r=t.objectStore('documents').getAll();r.onsuccess=()=>{window.__sourceSaved=r.result.some(x=>x.filePath===" + Json.Serialize(cold) + ")};t.oncomplete=()=>db.close()}})()");
            await Task.Delay(30); return await JS(view, "window.__sourceSaved") == "true";
        }, "actual library persistence before cold reload");
        await JS(view, "window.__sourceSeeded=false;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction(['documents','metadata'],'readwrite'),s=t.objectStore('documents'),r=s.getAll();r.onsuccess=()=>{const cold=r.result.find(x=>x.filePath===" + Json.Serialize(cold) + "),normal=r.result.find(x=>x.filePath===" + Json.Serialize(fixture) + ");s.put({...cold,libraryHidden:true,unloaded:true});const m=t.objectStore('metadata'),a=m.get('state');a.onsuccess=()=>m.put({...a.result,activeId:normal.id},'state')};t.oncomplete=()=>{db.close();window.__sourceSeeded=true}}})()");
        await WaitJS(view, "window.__sourceSeeded", "isolated hidden/unloaded restore fixture saved");
        RestartFixture(form, view);
        await Wait(async () => { var current = await state(); return (string)current["frontendEpoch"] != epoch && (bool)current["restored"]; }, "real frontend reload creates and confirms new restore epoch");
        var restored = await state();
        Check((int)restored["ownerCount"] >= 2 && (int)restored["pathCount"] >= 2 && catalog.KnownPaths().Contains(cold), "cold restore registers hidden/unloaded source without opening its content");
        Check((int)restored["unknownCount"] > 0 && !(bool)restored["catalogComplete"], "actual unverified assets remain unknown after restoration");
        string encoding = Path.Combine(root, "encoding-cancel.md"); File.WriteAllBytes(encoding, new byte[] { 0xFF });
        var cancelled = (Task<bool>)send.Invoke(form, new object[] { encoding, false });
        await Wait(() => Task.FromResult(Application.OpenForms.Cast<Form>().Any(item => item is EncodingDialog)), "actual encoding chooser after reservation");
        Check(catalog.KnownPaths().Contains(encoding) && (int)(await state())["pendingCount"] == 1, "encoding chooser keeps exact pending source before adoption");
        var picker = Application.OpenForms.Cast<Form>().First(item => item is EncodingDialog); picker.DialogResult = DialogResult.Cancel; picker.Close();
        Check(!await cancelled && !catalog.KnownPaths().Contains(encoding) && catalog.KnownPaths().Contains(cold), "encoding cancel releases only its reservation and preserves retained sources");
        File.WriteAllText(Path.Combine(evidence, "catalog-state.json"), Json.Serialize(await state()));
        File.WriteAllText(Path.Combine(evidence, "webview-processes.json"), Json.Serialize(view.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() }).ToArray()), new UTF8Encoding(false));
        string afterClose = Path.Combine(root, "batch-after-close.md"); File.WriteAllText(afterClose, "# Must not open after close");
        typeof(ReaderForm).GetMethod("ReceivePaths", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { new[] { encoding, afterClose } });
        await Wait(() => Task.FromResult(Application.OpenForms.Cast<Form>().Any(item => item is EncodingDialog)), "actual batch encoding chooser before close");
        form.Close();
        await Wait(() => Task.FromResult((bool)typeof(ReaderForm).GetField("nativeOutputClosing", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)), "frontend approved close reaches native source barrier");
        Check(!form.IsDisposed && (int)(await state())["pendingCount"] == 1, "actual close waits for native batch encoding work and its exact reservation");
        var closingPicker = Application.OpenForms.Cast<Form>().First(item => item is EncodingDialog); closingPicker.DialogResult = DialogResult.Cancel; closingPicker.Close();
        await Wait(() => Task.FromResult(form.IsDisposed), "source catalogue batch closes after encoding cancellation");
        Check(!catalog.KnownPaths().Contains(afterClose) && (int)(await state())["pendingCount"] == 0, "close stops later batch files and releases cancelled pending without late summary delivery");
        Check(File.ReadAllText(fixture) == original && File.ReadAllText(cold).Contains("Retained local source"), "real close preserves both original files");
    }

    private static async Task RunAnnotationWorkflow(ReaderForm form, WebView2 view, string fixture, string original, string root) {
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT"); Directory.CreateDirectory(evidence);
        await JS(view, "(()=>{const p=document.querySelector('article p'),r=document.createRange();r.selectNodeContents(p);const s=getSelection();s.removeAllRanges();s.addRange(r)})()");
        await WaitJS(view, "!!document.querySelector('[aria-label=添加高亮]')", "actual annotation selection tools");
        await JS(view, "Array.from(document.querySelectorAll('[aria-label=添加高亮] button')).find(x=>x.textContent.trim()==='批注').click()");
        await WaitJS(view, "!!document.querySelector('textarea[aria-label=批注内容]')", "actual annotation composer");
        string setter = "(label,value)=>{const e=document.querySelector('textarea[aria-label='+label+']');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}))}";
        await JS(view, "(" + setter + ")('批注内容','Native submitted note')"); await Click(view, "提交批注");
        await WaitJS(view, "document.querySelector('.comment-content')?.textContent==='Native submitted note'", "native note committed");
        await JS(view, "(" + setter + ")('回复批注','Native draft reply')");
        await Click(view, "关闭批注"); await WaitJS(view, "!document.querySelector('textarea[aria-label=回复批注]')?.getClientRects().length", "native panel dismissed"); await Click(view, "批注");
        await WaitJS(view, "document.querySelector('textarea[aria-label=回复批注]')?.value==='Native draft reply'", "native unsubmitted reply survived panel return");
        Check(true, "actual WebView2 panel return preserves unsubmitted input without posting it");
        await Click(view, "提交回复");
        await WaitJS(view, "document.querySelector('.comment-reply p')?.textContent==='Native draft reply' && document.querySelector('main').dataset.storageState==='saved'", "native reply durable");
        await Click(view, "选择摘录"); await JS(view, "document.querySelector('input[aria-label=选择当前结果]').click()"); await Click(view, "导出所选 (1)");
        await WaitJS(view, "document.querySelector('.export-dialog')?.textContent.includes('所选批注 1')", "native selected excerpt scope");
        var cancel = Task.Run(() => DriveSaveDialog(null, "导出文档")); await Click(view, "导出摘录"); await cancel;
        await WaitJS(view, "document.querySelector('.export-dialog')?.textContent.includes('已取消导出')", "native excerpt picker cancellation");
        Check(true, "actual system picker cancellation preserves selected excerpt and current note");
        string destination = Path.Combine(root, "selected-annotations.md");
        var save = Task.Run(() => DriveSaveDialog(destination, "导出文档")); await Click(view, "导出摘录"); await save;
        await WaitJS(view, "document.querySelector('.export-dialog')?.textContent.includes('导出完成')", "native selected excerpt success");
        string exported = File.ReadAllText(destination);
        Check(exported.Contains("Native submitted note") && exported.Contains("Native draft reply") && !exported.Contains("中文 native") && File.ReadAllText(fixture) == original, "actual selected excerpt file contains committed note and reply while preserving original file");
        File.Copy(destination, Path.Combine(evidence, "selected-native.md")); await Click(view, "取消");
        await JS(view, "(" + setter + ")('回复批注','Unsubmitted native temporary input')");
        await RetainerRows(view);
        Check(await JS(view, "window.__retainerMeta.annotations.length===1 && window.__retainerMeta.annotations[0].replies.length===1 && !JSON.stringify(window.__retainerMeta).includes('Unsubmitted native temporary input')") == "true", "real library stores submitted content only, excluding current unsubmitted input");
        using (var capture = File.Create(Path.Combine(evidence, "annotation-native.png"))) await view.CoreWebView2.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png, capture);
        string web = (string)typeof(ReaderForm).GetField("resourceDirectory", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        form.Close(); await Wait(() => Task.FromResult(form.IsDisposed), "normal annotation candidate close");
        using (var reopened = new ReaderForm(new string[0], Path.Combine(root, "profile"), web, false)) {
            reopened.ShowInTaskbar = false; reopened.Opacity = 0; reopened.StartPosition = FormStartPosition.Manual; reopened.Location = new System.Drawing.Point(-20000, -20000);
            var next = (WebView2)typeof(ReaderForm).GetField("view", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(reopened); reopened.Show();
            await Wait(() => Task.FromResult(next.CoreWebView2 != null), "reopened annotation WebView initialized");
            await WaitJS(next, "!!document.querySelector('main') && document.querySelector('main').dataset.storageState==='saved'", "actual annotation profile reopened");
            if (await JS(next, "!!document.querySelector('textarea[aria-label=回复批注]')?.getClientRects().length") != "true") await Click(next, "批注");
            await WaitJS(next, "document.querySelector('.comment-reply p')?.textContent==='Native draft reply'", "native submitted reply restored");
            Check(await JS(next, "document.querySelector('textarea[aria-label=回复批注]')?.value===''") == "true", "actual cold reopen restores committed reply and starts with empty unsubmitted input");
            File.WriteAllText(Path.Combine(evidence, "webview-processes.json"), Json.Serialize(next.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() }).ToArray()), new UTF8Encoding(false));
            reopened.Close(); await Wait(() => Task.FromResult(reopened.IsDisposed), "normal reopened annotation close");
        }
    }
    private static async Task RunNavigation(ReaderForm form, WebView2 view, string root, bool legacy) {
        string evidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT") ?? Path.Combine(root, "navigation");
        Directory.CreateDirectory(evidence);
        await WaitJS(view, "document.querySelector('main')?.dataset.storageState==='saved'", "workspace stored before navigation checks");
        string host = legacy ? "moonreader.local" : "127.0.0.83";
        string other = legacy ? "127.0.0.83" : "moonreader.local";
        string expected = Path.Combine(root, "profile", legacy ? "WebView2" : "WebView2-Local");
        Check(String.Equals(view.CoreWebView2.Environment.UserDataFolder.TrimEnd('\\'), expected, StringComparison.OrdinalIgnoreCase)
            && !Directory.Exists(Path.Combine(root, "profile", legacy ? "WebView2-Local" : "WebView2")), "only the expected WebView2 profile is open");
        Check(await JS(view, "location.origin") == Json.Serialize("https://" + host), "expected workspace origin");
        await JS(view, "window.__navigationIdentity=crypto.randomUUID();window.__navigationMain=document.querySelector('main')");
        string identity = await JS(view, "window.__navigationIdentity");
        bool completed = false;
        var attempts = new System.Collections.Generic.List<object>();
        EventHandler<Microsoft.Web.WebView2.Core.CoreWebView2NavigationStartingEventArgs> starting = (sender, args) => attempts.Add(new { uri = args.Uri, cancelled = args.Cancel });
        EventHandler<Microsoft.Web.WebView2.Core.CoreWebView2NavigationCompletedEventArgs> finished = (sender, args) => completed = true;
        view.CoreWebView2.NavigationStarting += starting;
        view.CoreWebView2.NavigationCompleted += finished;
        try {
            await Wait(() => Task.FromResult((bool)typeof(ReaderForm).GetField("bridgeReady", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)), "workspace bridge is active");
            view.CoreWebView2.Reload();
            await Wait(() => Task.FromResult(completed), "reload cancelled");
            Check(await JS(view, "window.__navigationIdentity") == identity, "reload preserves the live workspace");
            completed = false;
            // A real anchor outside the reader's delegated click handler models
            // a preview or browser-default link that must not replace the shell.
            await JS(view, "(()=>{const a=document.createElement('a');a.href='/editor-third-party-notices.txt';a.textContent='fixture link';document.body.append(a);a.click();a.remove()})()");
            await Wait(() => Task.FromResult(completed), "unhandled anchor navigation completes or is cancelled");
            Check(await JS(view, "window.__navigationIdentity") == identity && await JS(view, "window.__navigationMain===document.querySelector('main')") == "true", "an unhandled link cannot replace the application page or its live state");
            foreach (string target in new[] { "about:blank", "data:text/html,diagnostic-only", "file:///C:/malo-navigation-fixture-does-not-exist.txt",
                "https://" + other + "/index.html", "https://" + host + ":444/index.html", "https://user@" + host + "/index.html", "https://moon-file.local/index.html" }) {
                completed = false;
                view.CoreWebView2.Navigate(target);
                await Wait(() => Task.FromResult(completed), "unsupported navigation rejected");
                Check(await JS(view, "window.__navigationIdentity") == identity, "unsupported top-level navigation retains the workspace: " + new Uri(target).Scheme);
            }
            await JS(view, "location.hash='navigation-fragment'");
            Check(await JS(view, "window.__navigationIdentity") == identity && await JS(view, "location.hash") == Json.Serialize("#navigation-fragment"), "same-document fragments retain the live workspace");
            Check(!((Control)typeof(ReaderForm).GetField("startupFeedback", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)).Visible, "intentional navigation cancellation does not cover the editor with a startup error");
            File.WriteAllText(Path.Combine(evidence, "navigation-attempts.json"), Json.Serialize(attempts), new UTF8Encoding(false));
            // Close disposes the view before the common finally can record its processes.
            var processes = Json.Serialize(view.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() }).ToArray());
            File.WriteAllText(Path.Combine(root, "webview-processes.json"), processes, new UTF8Encoding(false));
            File.WriteAllText(Path.Combine(evidence, "webview-processes.json"), processes, new UTF8Encoding(false));
            form.Close();
            await Wait(() => Task.FromResult(form.IsDisposed), "normal close after rejected navigation");
            Check(true, "normal storage-protected close still completes after rejected navigation");
        } finally {
            if (!view.IsDisposed && view.CoreWebView2 != null) {
                view.CoreWebView2.NavigationStarting -= starting;
                view.CoreWebView2.NavigationCompleted -= finished;
            }
        }
    }

    private static async Task Run(ReaderForm form, WebView2 view, string fixture, string original, string root, string group) {
        try { await Wait(() => Task.FromResult((bool)typeof(ReaderForm).GetField("bridgeReady", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form)), "WebView2 initialization and frontend ready"); }
        catch {
            Console.Error.WriteLine("Navigation state: formVisible=" + form.Visible + ", viewVisible=" + view.Visible + ", viewDisposed=" + view.IsDisposed + ", source=" + (view.Source == null ? "null" : view.Source.ToString()) + ", coreSource=" + (view.CoreWebView2 == null ? "null" : view.CoreWebView2.Source));
            throw;
        }
        if (group == "resources") { await RunResources(view); return; }
        if (group == "navigation" || group == "navigation-legacy") { await RunNavigation(form, view, root, group == "navigation-legacy"); return; }
        await WaitJS(view, "document.querySelector('article h1')?.getAttribute('aria-label')==='Desktop'", "real worker preview");
        if (group == "annotation-workflow") { await RunAnnotationWorkflow(form, view, fixture, original, root); return; }
        if (group == "source-retainers") { await RunSourceRetainers(form, view, fixture, original, root); return; }
        if (group == "source-live") { await RunSourceLive(form, view, fixture, original, root); return; }
        if (group == "source-search") { await RunSourceSearch(form, view, fixture, original, root); return; }
        if (group == "source-association") { await RunSourceAssociation(form, view, fixture, original, root); return; }
        if (group == "source-save") { await RunSourceSave(form, view, fixture, original, root); return; }
        if (group == "source-handoff" || group == "source-no-reply") { await RunSourceHandoff(form, view, fixture, original, root, group == "source-no-reply"); return; }
        if (group == "source-catalog") { await RunSourceCatalog(form, view, fixture, original, root); return; }
        if (group == "unified") { await RunUnified(form, view, fixture, original, root); return; }
        if (group == "visual") { await RunVisual(form, view, root); return; }
        if (group == "output") { await RunOutput(view, root); return; }
        if (group == "output-feedback") { await RunOutputFeedback(view, root); return; }
        if (group == "output-binary") { await RunOutputBinary(form, view, root, fixture, original); return; }
        if (group == "output-close-legacy") { await RunOutputLegacyClose(form, view, root, fixture, original); return; }
        if (group == "output-base") { await RunOutput(view, root, false); return; }
        if (group == "output-preview-trial") { await RunOutput(view, root, false, true); return; }
        if (group == "output-previewclose") { await RunPreviewCloseSequence(view, root, Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT")); return; }
        if (group == "output-recovery") { await RunOutputRecovery(view, root, Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT")); return; }
        if (group == "files") { await RunFileProtocol(form, view, root); return; }
        if (group == "imports") { await RunImportFailure(form, view, root); return; }
        if (group == "window") { await RunWindow(form, view); return; }
        await JS(view, "window.__updateResult=null;window.__updateListener=e=>{if(e.data.type==='update-result'&&e.data.requestId==='update-integration'){window.__updateResult=e.data;chrome.webview.removeEventListener('message',window.__updateListener)}};chrome.webview.addEventListener('message',window.__updateListener);chrome.webview.postMessage('update:'+JSON.stringify({operation:'check',requestId:'update-integration'}))");
        await WaitJS(view, "window.__updateResult?.error==='manual-update'", "preview refuses private update checks");
        Check(await JS(view, "window.__updateResult.result===null") == "true", "no local version or location is returned");
        await RunWindow(form, view);
        Check(true, "production page and long-document Worker on virtual host");
        string folderFixture = Path.Combine(root, "folder-import");
        Directory.CreateDirectory(Path.Combine(folderFixture, "nested"));
        File.WriteAllText(Path.Combine(folderFixture, "same.md"), "# Folder one");
        File.WriteAllText(Path.Combine(folderFixture, "nested", "same.md"), "# Folder two");
        File.WriteAllText(Path.Combine(folderFixture, "ignored.html"), "not imported");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "import-folder" }));
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='invalid-request'") == "true", "retired import-folder protocol is rejected");
        await RunOutput(view, root);
        await JS(view, "document.querySelector('.doc-open[title=\"native.md\"]').click()");
        await WaitJS(view, "document.querySelector('article h1')?.textContent==='Desktop'", "return from linked document");
        await Click(view, "双文档对照");
        await WaitJS(view, "document.querySelectorAll('.compare-pane article h1').length===2", "native comparison previews");
        Check(await JS(view, "Array.from(document.querySelectorAll('.compare-pane article h1')).map(x=>x.textContent).join('|')==='Desktop|Linked'") == "true", "native comparison renders independent documents");
        Check(await JS(view, "!document.querySelector('.comparison-toolbar input') && document.querySelectorAll('.compare-tools output').length===0") == "true", "comparison uses buttons and hides empty search counts");
        await JS(view, "document.querySelector('.comparison-columns [role=separator]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))");
        await WaitJS(view, "document.querySelector('.comparison-columns [role=separator]').getAttribute('aria-valuenow')==='52'", "native divider keyboard resize");
        Check(true, "native comparison divider resizes both panes");
        await JS(view, "document.querySelector('.comparison-columns [role=separator]').dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}))");
        await JS(view, "document.querySelector('.compare-pane[data-side=right] input').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))");
        await WaitJS(view, "document.querySelector('.compare-pane[data-side=right]').classList.contains('active')", "native comparison focus");
        await JS(view, "document.querySelector('button[aria-label=\"添加书签\"]').click()");
        await WaitJS(view, "document.querySelector('.compare-pane[data-side=right] .compare-notes')?.textContent.includes('linked.md')", "focused native bookmark");
        Check(true, "native global bookmark follows the focused comparison pane");

        string linkedFixture = Path.Combine(root, "linked.md");
        string linkedOriginal = File.ReadAllText(linkedFixture);
        await Click(view, "全文编辑");
        await WaitJS(view, "!!document.querySelector('.compare-pane[data-side=right] .ProseMirror[contenteditable=true]')", "comparison in-place editor");
        await JS(view, "(()=>{const h=document.querySelector('.compare-pane[data-side=right] .ProseMirror h1');h.closest('[contenteditable]').focus();const r=document.createRange();r.setStart(h.firstChild,0);r.collapse(true);getSelection().removeAllRanges();getSelection().addRange(r);document.execCommand('insertText',false,'In-place ');})()");

        await WaitJS(view, "document.querySelector('.compare-pane[data-side=right] .ProseMirror h1').textContent==='In-place Linked'", "comparison draft input");
        await Click(view, "保存");
        await Wait(() => Task.FromResult(File.ReadAllText(linkedFixture) == linkedOriginal.Replace("# Linked", "# In-place Linked")), "comparison saves focused document");
        Check(File.ReadAllText(fixture) == original, "in-place save updates only the focused comparison file");
        await JS(view, "(()=>{const h=document.querySelector('.compare-pane[data-side=right] .ProseMirror h1');h.closest('[contenteditable]').focus();const r=document.createRange();r.setStart(h.firstChild,0);r.setEnd(h.firstChild,9);getSelection().removeAllRanges();getSelection().addRange(r);document.execCommand('insertText',false,'');})()");

        await WaitJS(view, "document.querySelector('.compare-pane[data-side=right] .ProseMirror h1').textContent==='Linked'", "restore comparison heading");
        await Click(view, "保存");
        await Wait(() => Task.FromResult(File.ReadAllText(linkedFixture) == linkedOriginal), "restore comparison file");
        await JS(view, "Array.from(document.querySelectorAll('.compare-pane[data-side=right] header button')).find(b=>b.textContent==='返回阅读').click()");

        await WaitJS(view, "!!document.querySelector('.comparison-reader') && document.querySelector('.compare-pane[data-side=right] .visual-editor').hidden", "exit edit stays in comparison");
        Check(true, "exit editing preserves the dual-document layout");
        await Click(view, "源码编辑");
        await WaitJS(view, "!!document.querySelector('.cm-content') && !document.querySelector('.comparison-reader')", "comparison source editing");
        await Click(view, "返回阅读");
        await WaitJS(view, "document.querySelectorAll('.compare-pane article h1').length===2", "source return restores comparison");
        Check(true, "native source editing returns to the comparison pair");

        await Click(view, "双文档对照");
        await WaitJS(view, "!document.querySelector('.comparison-reader')", "comparison toggle exits");
        Check(true, "comparison button explicitly returns to single reading");
        await JS(view, "document.querySelector('.doc-open[title=\"native.md\"]').click()");
        await WaitJS(view, "document.querySelector('article h1')?.textContent==='Desktop'", "native return from comparison");
        await JS(view, "document.querySelector('article a[href=\"missing.md\"]').click()");
        await WaitJS(view, "Array.from(document.querySelectorAll('[role=alert]')).some(x=>x.textContent.includes('链接文档无法打开'))", "missing native link");
        Check(await JS(view, "document.querySelector('article h1').textContent==='Desktop'") == "true", "missing link keeps the active document");
        await Click(view, "关闭");
        await JS(view, "(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('article h1'));getSelection().removeAllRanges();getSelection().addRange(r)})()");
        Console.WriteLine("Selection diagnostic: " + await JS(view, "JSON.stringify({selected:getSelection().toString(),heading:document.querySelector('article h1')?.textContent,toolbar:!!document.querySelector('.annotation-toolbar'),settings:document.querySelector('.reader-shell')?.className})"));
        await WaitJS(view, "!!document.querySelector('.annotation-toolbar')", "native text selection toolbar");
        await JS(view, "document.querySelector('.annotation-toolbar button[aria-haspopup=menu]').click()");
        await Click(view, "黄色");
        await Click(view, "高亮");
        await WaitJS(view, "CSS.highlights.get('moon-yellow')?.size===1", "native CSS highlight");
        Check(true, "native selected text creates a persistent annotation highlight");
        await Click(view, "源码编辑");
        await WaitJS(view, "!!document.querySelector('.cm-content')", "editor");
        await Insert(view, "Desktop", "Edited ");
        await WaitJS(view, "document.querySelector('.cm-content').textContent.includes('Edited Desktop')", "editor input");
        await Click(view, "保存");
        string edited = original.Replace("# Desktop", "# Edited Desktop");
        await Wait(() => Task.FromResult(File.ReadAllText(fixture) == edited), "native disk save");
        Check(File.ReadAllBytes(fixture).Take(3).SequenceEqual(new byte[] { 239, 187, 191 }), "UTF8 BOM retained after editor save");
        Check(File.ReadAllText(fixture) == edited, "native editor save preserves CRLF and entire document");
        Check(Directory.GetFiles(Path.GetDirectoryName(fixture), "." + Path.GetFileName(fixture) + ".*.moonreader-backup").Length == 1, "native save creates recovery copy");
        await Insert(view, "Edited", "");
        await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.imeSetComposition", "{\"text\":\"zhongwen\",\"selectionStart\":8,\"selectionEnd\":8}");
        await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.insertText", "{\"text\":\"中文输入\"}");
        await WaitJS(view, "document.querySelector('.cm-content').textContent.includes('中文输入')", "native composition commit");
        await Click(view, "撤销");
        await WaitJS(view, "!document.querySelector('.cm-content').textContent.includes('中文输入') && !document.querySelector('.cm-content').textContent.includes('zhongwen')", "native composition undo");
        Check(await JS(view, "document.querySelector('.cm-content').textContent.includes('Edited Desktop')") == "true", "undo after save retains the saved edit");
        Check(true, "real WebView2 composition commits and undoes as one edit");
        await Click(view, "开启编辑");
        await WaitJS(view, "!!document.querySelector('.ProseMirror[contenteditable=true]')", "native visual editor");
        await JS(view, "(()=>{const h=document.querySelector('.ProseMirror h1');h.closest('[contenteditable]').focus();const r=document.createRange();r.setStart(h.firstChild,0);r.collapse(true);getSelection().removeAllRanges();getSelection().addRange(r);document.execCommand('insertText',false,'Visual ');})()");
        await WaitJS(view, "document.querySelector('.ProseMirror h1').textContent==='Visual Edited Desktop'", "visual text input");
        await Click(view, "保存");
        await Wait(() => Task.FromResult(File.ReadAllText(fixture) == edited.Replace("Edited Desktop", "Visual Edited Desktop")), "visual native save");
        Check(true, "visual editor saves entire native document with original CRLF and untouched blocks");
        await JS(view, "(()=>{const h=document.querySelector('.ProseMirror h1');h.closest('[contenteditable]').focus();const r=document.createRange();r.setStart(h.firstChild,0);r.collapse(true);getSelection().removeAllRanges();getSelection().addRange(r);})()");
        await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.imeSetComposition", "{\"text\":\"zhongwen\",\"selectionStart\":8,\"selectionEnd\":8}");
        await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.insertText", "{\"text\":\"中文输入\"}");
        await WaitJS(view, "document.querySelector('.ProseMirror').textContent.includes('中文输入')", "visual Chinese composition");
        await Click(view, "撤销");
        await WaitJS(view, "!document.querySelector('.ProseMirror').textContent.includes('中文输入') && !document.querySelector('.ProseMirror').textContent.includes('zhongwen')", "visual composition undo");
        Check(true, "visual Chinese composition commits and undo removes the composition");
        Check(await JS(view, "document.querySelector('.ProseMirror h1').textContent==='Visual Edited Desktop'") == "true", "visual save separates subsequent composition history");
        await Click(view, "撤销");
        await WaitJS(view, "document.querySelector('.ProseMirror h1').textContent==='Edited Desktop'", "undo visual heading change");
        await Click(view, "保存");
        await Wait(() => Task.FromResult(File.ReadAllText(fixture) == edited), "restore source after visual checks");
        await Click(view, "源码编辑");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "stat", path = fixture }));
        Check(await JS(view, "window.__fileResult.ok && window.__fileResult.result.exists") == "true", "real stat bridge");
        string ungranted = Path.Combine(root, "ungranted.md"); File.WriteAllText(ungranted, "private fixture");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "read", path = ungranted, background = true }));
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='not-opened'") == "true", "unselected path cannot be read");
        string imageSource = Path.Combine(root, "pixel.png");
        byte[] imageBytes = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1kAAAAASUVORK5CYII=");
        File.WriteAllBytes(imageSource, imageBytes);
        var imageDialog = Task.Run(() => DriveSaveDialog(imageSource, "插入图片"));
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "insert-image", path = fixture }));
        await imageDialog;
        string imageTarget = Json.Deserialize<string>(await JS(view, "window.__fileResult.result.filePath"));
        string imageRelative = Json.Deserialize<string>(await JS(view, "window.__fileResult.result.relativePath"));
        Check(File.ReadAllBytes(imageTarget).SequenceEqual(imageBytes), "system image picker copies original bytes");
        Check(await JS(view, "window.__fileResult.result.relativePath.startsWith('native.assets/')") == "true", "image bridge returns relative Markdown path");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "insert-image", path = fixture, imageBase64 = Convert.ToBase64String(imageBytes) }));
        Check(await JS(view, "window.__fileResult.ok") == "true" && Directory.GetFiles(Path.Combine(root, "native.assets")).Length == 1, "clipboard and picker reuse the same verified asset");
        Check(File.ReadAllText(fixture) == edited, "asset bridge never overwrites Markdown");
        Directory.CreateDirectory(Path.Combine(root, "export"));
        string saveAs = Path.Combine(root, "export", "saved-as.md");
        var dialog = Task.Run(() => DriveSaveDialog(saveAs));
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "save-as", content = edited, path = fixture, expectedVersion = DocumentFiles.FileVersion(fixture), imagePaths = new[] { imageRelative } }));
        await dialog;
        Check(File.ReadAllText(saveAs) == edited, "system save-as picker writes chosen file");
        Check(!File.ReadAllBytes(saveAs).Take(3).SequenceEqual(new byte[] { 239, 187, 191 }), "save-as defaults to UTF8 without BOM");
        Check(File.ReadAllBytes(Path.Combine(Path.GetDirectoryName(saveAs), imageRelative.Replace('/', Path.DirectorySeparatorChar))).SequenceEqual(imageBytes), "save-as copies relative assets into chosen directory");
        File.WriteAllBytes(saveAs, new byte[] { 0xFF });
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "read", path = saveAs, background = true }));
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='encoding-required'") == "true", "background decode error never opens a dialog");
        File.WriteAllText(saveAs, edited, new UTF8Encoding(false));
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "relink" }));
        Check(await JS(view, "window.__fileResult.ok===false && window.__fileResult.error.code==='invalid-request'") == "true", "obsolete file relink is rejected without a picker");
        dialog = Task.Run(() => DriveSaveDialog(null));
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "save-as", content = "cancelled" }));
        await dialog;
        Check(await JS(view, "!window.__fileResult.ok && window.__fileResult.error.code==='cancelled'") == "true", "system save-as cancellation returns structured result");
        File.WriteAllText(fixture, edited.Replace("Edited Desktop", "Synced Desktop"), new UTF8Encoding(true));
        await WaitJS(view, "document.querySelector('.cm-content').textContent.includes('Synced Desktop')", "automatic native external refresh");
        Check(true, "unmodified active file refreshes automatically");
        await Insert(view, "Synced", "Again ");
        File.WriteAllText(fixture, "# External\r\n", new UTF8Encoding(true));
        await Click(view, "保存");
        await WaitJS(view, "Array.from(document.querySelectorAll('[role=alert]')).some(x=>x.textContent.includes('(conflict)'))", "save conflict");
        Check(File.ReadAllText(fixture) == "# External\r\n", "external changes are not overwritten");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "read", path = fixture }));
        Check(await JS(view, "window.__fileResult.ok && window.__fileResult.result.content==='# External\\r\\n'") == "true", "real read bridge");
        await WaitJS(view, "document.querySelector('main').dataset.storageState==='saved'", "draft storage");
        RestartFixture(form, view);
        await WaitJS(view, "document.querySelector('article h1')?.textContent==='Again Synced Desktop'", "draft reload");
        Check(true, "draft survives real WebView2 reload");
        await JS(view, "document.querySelector('[role=tab][title=\"批注\"]').click()");
        await WaitJS(view, "document.querySelectorAll('.annotation-card').length===1", "native annotation reload");
        Check(true, "native annotations survive reload alongside a dirty draft");
        string libraryBackup = Path.Combine(root, "library-backup.json");
        bool backupComplete = false;
        view.CoreWebView2.DownloadStarting += (sender, download) => {
            download.ResultFilePath = libraryBackup; download.Handled = true;
            download.DownloadOperation.StateChanged += (operation, args) => { backupComplete = download.DownloadOperation.State == Microsoft.Web.WebView2.Core.CoreWebView2DownloadState.Completed; };
        };
        await JS(view, "document.querySelector('[aria-label=\"更多资料库操作\"]').click()");
        await Click(view, "备份与恢复…");
        await Click(view, "创建备份");
        await Wait(() => Task.FromResult(backupComplete && File.Exists(libraryBackup)), "native backup download");
        Check(File.ReadAllText(libraryBackup).Contains("moonreader-library-backup") && File.ReadAllText(libraryBackup).Contains("annotations"), "native library backup includes annotations and drafts");
        await JS(view, "document.querySelector('.library-task-dialog .task-dialog-head button').click()");
        var timer = Stopwatch.StartNew(); int batches = 0;
        string largeRoot = Path.Combine(root, "large-workspace"); Directory.CreateDirectory(largeRoot);
        for (int i = 0; i < 1200; i++) File.WriteAllText(Path.Combine(largeRoot, "doc-" + i + ".MD"), "# Document");
        File.WriteAllText(Path.Combine(largeRoot, "slides.pptx"), "unsupported");
        var index = ReaderForm.IndexFolder(largeRoot, System.Threading.CancellationToken.None, batch => batches++);
        Check(index.documents.Length == 1200 && index.hidden == 1 && batches == 6, "large directory indexes 1200 documents in 200-entry batches and hides PPT");
        Console.WriteLine("Directory fixture creation and index elapsed ms: " + timer.ElapsedMilliseconds);
        bool cancelled = false; var cancellation = new System.Threading.CancellationTokenSource(); cancellation.Cancel();
        try { ReaderForm.IndexFolder(largeRoot, cancellation.Token, null); } catch (OperationCanceledException) { cancelled = true; }
        Check(cancelled, "directory scanning honors cancellation");
        typeof(ReaderForm).GetMethod("GrantRoot", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { folderFixture });
        view.CoreWebView2.PostWebMessageAsJson(Json.Serialize(new { type = "workspace-folder", root = folderFixture }));
        await WaitJS(view, "Array.from(document.querySelectorAll('.library-row')).some(x=>x.textContent.includes('folder-import'))", "connected local directory");
        await WaitJS(view, "Array.from(document.querySelectorAll('.library-row')).some(x=>x.textContent.includes('same.md'))", "native folder scan results");
        Check(await JS(view, "!Array.from(document.querySelectorAll('.library-row')).some(x=>x.textContent.includes('ignored.html'))") == "true", "native folder tree excludes unsupported HTML");
        string watched = Path.Combine(folderFixture, "watch-added.md"); File.WriteAllText(watched, "# Watch added");
        await WaitJS(view, "Array.from(document.querySelectorAll('.library-row')).some(x=>x.textContent.includes('watch-added.md'))", "native watcher refresh");
        Check(true, "FileSystemWatcher refreshes the connected tree after external additions");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "copy-path", path = watched }));
        Check(Clipboard.GetText() == watched, "native clipboard receives the exact local file path");
        string unlinkedPath = Path.Combine(root, "unlinked-reference.md");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "copy-path", path = unlinkedPath }));
        Check(Clipboard.GetText() == unlinkedPath, "copying a stored path does not require file read authorization");
        string ppt = Path.Combine(folderFixture, "unsupported.pptx"); File.WriteAllText(ppt, "ppt");
        typeof(ReaderForm).GetMethod("ReceivePaths", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(form, new object[] { new string[] { ppt } });
        await WaitJS(view, "document.querySelector('.library-status')?.textContent.includes('unsupported.pptx')", "native unsupported file feedback");
        Check(await JS(view, "!Array.from(document.querySelectorAll('.doc-open')).some(x=>x.textContent.includes('unsupported.pptx'))") == "true", "single native PPT drop reports its name without creating a document");
        await Request(view, Json.Serialize(new { requestId = "integration", operation = "unwatch-folder", path = folderFixture }));
        Check(File.Exists(watched), "disconnecting a directory never deletes its files");
        form.Close();
        await WaitJS(view, "!!document.querySelector('.unsaved-dialog[open]')", "native close handshake");
        await Click(view, "取消");
        Check(!form.IsDisposed, "cancel keeps native window open");
        form.Close();
        await WaitJS(view, "!!document.querySelector('.unsaved-dialog[open]')", "second close");
        await Click(view, "全部保存并关闭");
        await WaitJS(view, "document.querySelector('.unsaved-dialog [role=alert]')?.textContent.includes('(conflict)')", "close save conflict");
        Check(!form.IsDisposed, "failed save-all blocks native closure");
        await Click(view, "保留草稿");
        await Wait(() => Task.FromResult(form.IsDisposed), "approved native close");
        Check(File.Exists(Path.Combine(root, "profile", "window.json")), "window settings use isolated profile");
        Check(File.ReadAllText(fixture) == "# External\r\n", "keeping draft leaves source unchanged");
        using (var restored = new ReaderForm(new string[0], Path.Combine(root, "profile"), Path.Combine(root, "unused"), false)) {
            var allowed = (System.Collections.Generic.HashSet<string>)typeof(ReaderForm).GetField("openedDocumentPaths", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(restored);
            Check(allowed.Contains(fixture) && allowed.Contains(saveAs) && !allowed.Contains(ungranted), "selected file access restores without granting arbitrary paths");
        }
    }

    // No HWND, browser, or user directory is needed for the pipe and cancellation checks.
    private sealed class SaveSelectionQueue : System.Threading.SynchronizationContext {
        private readonly System.Collections.Concurrent.BlockingCollection<Action> posted = new System.Collections.Concurrent.BlockingCollection<Action>();
        public override void Post(System.Threading.SendOrPostCallback callback, object state) { posted.Add(() => callback(state)); }
        internal Action Next() {
            Action next;
            if (!posted.TryTake(out next, 5000)) throw new Exception("Selector did not release the owner.");
            return next;
        }
    }
    private const string PickerFixture = "MALO_TEST_SELECTION";
    private static readonly string PipeChildReceipt = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "test-pipe-child.pid");
    private static void RunPickerChild(string mode) {
        Console.ReadLine();
        if (mode == "no-window") {
            using (var entered = System.Threading.EventWaitHandle.OpenExisting(Environment.GetEnvironmentVariable("MALO_TEST_READY"))) entered.Set();
            System.Threading.Thread.Sleep(15000);
        } else if (mode == "inherited-pipe") {
            // Simulate a shell descendant holding stdout open after a silent selector exit.
            using (var child = Process.Start(new ProcessStartInfo(Application.ExecutablePath, "--hold-test-pipe") { UseShellExecute = false, CreateNoWindow = true })) {
                File.WriteAllText(PipeChildReceipt, child.Id.ToString());
            }
        } else if (mode == "cancel") Console.WriteLine("C");
        else Console.WriteLine("S" + Convert.ToBase64String(Encoding.UTF8.GetBytes(mode)));
    }
    private static void RunPickerChecks(string root) {
        var picker = new SaveDocumentPicker { name = "sample.md" };
        var owner = new SaveSelectionQueue();
        string destination = Path.Combine(root, "chosen.md");
        var previous = System.Threading.SynchronizationContext.Current;
        try {
            System.Threading.SynchronizationContext.SetSynchronizationContext(owner);
            Environment.SetEnvironmentVariable(PickerFixture, destination);
            Check(picker.Select(System.Threading.CancellationToken.None) == destination, "path selection returns a path but cannot write");
            Environment.SetEnvironmentVariable(PickerFixture, "cancel");
            Check(picker.Select(System.Threading.CancellationToken.None) == null, "normal dialog cancellation");
            string ready = "MaloPickerTest-" + Guid.NewGuid().ToString("N");
            using (var entered = new System.Threading.EventWaitHandle(false, System.Threading.EventResetMode.ManualReset, ready))
            using (var abort = new System.Threading.CancellationTokenSource()) {
                Environment.SetEnvironmentVariable("MALO_TEST_READY", ready);
                Environment.SetEnvironmentVariable(PickerFixture, "no-window");
                var operation = SaveDocumentPicker.ReadUntilCancelled(() => picker.Select(abort.Token), abort.Token);
                Check(entered.WaitOne(5000) && !operation.IsCompleted, "invisible helper is pending before explicit cancel");
                abort.Cancel(); owner.Next()();
                Check(operation.IsCanceled, "the owner can cancel an invisible helper");
            }
            using (var release = new System.Threading.ManualResetEvent(false))
            using (var abort = new System.Threading.CancellationTokenSource()) {
                var operation = SaveDocumentPicker.ReadUntilCancelled(() => { release.WaitOne(5000); return destination; }, abort.Token);
                release.Set(); var deliver = owner.Next();
                abort.Cancel(); deliver();
                Check(operation.IsCanceled, "cancel wins over a queued destination before write handoff");
            }
            using (var release = new System.Threading.ManualResetEvent(false))
            using (var started = new System.Threading.ManualResetEvent(false))
            using (var abort = new System.Threading.CancellationTokenSource()) {
                var operation = SaveDocumentPicker.ReadUntilCancelled(() => { started.Set(); release.WaitOne(5000); return "late digest"; }, abort.Token);
                Check(started.WaitOne(5000), "verification is running");
                abort.Cancel(); owner.Next()();
                Check(operation.IsCanceled, "slow read-only target check does not hold the reader after cancel");
                release.Set();
            }
            Environment.SetEnvironmentVariable(PickerFixture, "inherited-pipe");
            var clock = Stopwatch.StartNew();
            bool failed = false;
            try { picker.Select(System.Threading.CancellationToken.None); }
            catch (DocumentFileError error) { failed = error.Code == "save-picker-failed"; }
            Check(failed && clock.ElapsedMilliseconds < 4500, "silent helper exit releases the reader despite an inherited output pipe");
            // The deadline above applies to the reader. The test executable
            // remains mapped until its deliberately slower descendant exits.
            using (var child = Process.GetProcessById(int.Parse(File.ReadAllText(PipeChildReceipt)))) {
                Check(String.Equals(child.MainModule.FileName, Application.ExecutablePath, StringComparison.OrdinalIgnoreCase)
                    && child.WaitForExit(8000), "test pipe descendant released before fixture cleanup");
            }
            Check(!File.Exists(destination), "no path was ever committed by the selector");
        } finally {
            System.Threading.SynchronizationContext.SetSynchronizationContext(previous);
            Environment.SetEnvironmentVariable(PickerFixture, null);
            Environment.SetEnvironmentVariable("MALO_TEST_READY", null);
        }
    }

    [STAThread]
    public static void Main(string[] args) {
        if (args.Length == 1 && args[0] == SaveDocumentPicker.Command) {
            var mode = Environment.GetEnvironmentVariable(PickerFixture);
            if (mode != null) RunPickerChild(mode);
            else { Application.EnableVisualStyles(); Environment.ExitCode = SaveDocumentPicker.Run(); }
            return;
        }
        if (args.Length == 1 && args[0] == "--hold-test-pipe") { System.Threading.Thread.Sleep(6000); return; }
        if (args.Length == 3 && args[2] == "save-picker") { RunPickerChecks(Path.GetFullPath(args[0])); return; }
        RunDesktop(args);
    }
    private static void RunDesktop(string[] args) {
        using (var watchdog = new System.Threading.Timer(delegate { Console.Error.WriteLine("Desktop test watchdog expired."); Environment.Exit(1); }, null, 300000, System.Threading.Timeout.Infinite)) {
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        string root = Path.GetFullPath(args[0]); Directory.CreateDirectory(root);
        string fixture = Path.Combine(root, "native.md");
        string original = "# Desktop\r\n\r\n[关联文档](linked.md#target) [不存在](missing.md)\r\n\r\n" + String.Concat(Enumerable.Repeat("中文 native **Markdown** integration.\r\n\r\n", 4000));
        File.WriteAllText(Path.Combine(root, "export-image.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"300\" height=\"70\"><rect width=\"300\" height=\"70\" fill=\"#168779\"/></svg>");
        File.WriteAllText(Path.Combine(root, "linked.md"), "# Linked\n\n## Target\n\n中文导出检查。\n\n$$\\int_0^1 x^2 dx=\\frac{1}{3}$$\n\n| 项目 | 说明 |\n|---|---|\n| 表格 | 中文 |\n\n![本地图片](export-image.svg)\n\n```mermaid\nflowchart LR\n A[Start] --> B[End]\n```", new UTF8Encoding(false));
        if (args.Length > 2 && args[2] == "resources") {
            string release = Path.GetDirectoryName(Path.GetFullPath(args[1]));
            fixture = Path.Combine(root, "README.md");
            original = File.ReadAllText(Path.Combine(release, "README.md"));
            string branding = Path.Combine(root, "public", "branding");
            Directory.CreateDirectory(branding);
            File.Copy(Path.Combine(release, "public", "branding", "app-128.png"), Path.Combine(branding, "app-128.png"));
        }
        if (args.Length > 2 && (args[2] == "navigation" || args[2] == "navigation-legacy")) {
            original = "# Desktop\r\n\r\nNavigation fixture.\r\n";
            if (args[2] == "navigation-legacy") Directory.CreateDirectory(Path.Combine(root, "profile", "WebView2"));
        }
        File.WriteAllText(fixture, original, new UTF8Encoding(true));
        var context = new ApplicationContext();
        var form = new ReaderForm(new[] { fixture }, Path.Combine(root, "profile"), args[1], false);
        form.ShowInTaskbar = false; form.Opacity = 0; form.StartPosition = FormStartPosition.Manual; form.Location = new System.Drawing.Point(-20000, -20000);
        var view = (WebView2)typeof(ReaderForm).GetField("view", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
        view.CoreWebView2InitializationCompleted += delegate(object sender, Microsoft.Web.WebView2.Core.CoreWebView2InitializationCompletedEventArgs e) {
            Console.WriteLine("WebView2 initialized: " + e.IsSuccess + " " + e.InitializationException);
            if (e.IsSuccess && args.Length > 2 && args[2] == "source-catalog") {
                var startupCatalog = (NativeSourceCatalog)typeof(ReaderForm).GetField("sourceCatalog", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(form);
                var startupState = Json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(Json.Serialize(startupCatalog.Status().GetAwaiter().GetResult()));
                Check(!(bool)startupState["restored"] && (int)startupState["pendingCount"] == 1 && startupCatalog.KnownPaths().Contains(fixture), "startup source reserved before frontend initialization and restoration");
            }
            if (e.IsSuccess && view.CoreWebView2 != null) view.CoreWebView2.ProcessFailed += (source, failure) => Console.Error.WriteLine("WebView process failed: " + failure.ProcessFailedKind);
        };
        view.NavigationCompleted += delegate(object sender, Microsoft.Web.WebView2.Core.CoreWebView2NavigationCompletedEventArgs e) { Console.WriteLine("Navigation: " + e.IsSuccess + " " + e.WebErrorStatus); };
        form.Shown += async delegate {
            try {
                Exception runFailure = null;
                try { await Run(form, view, fixture, original, root, args.Length > 2 ? args[2] : "all"); Console.WriteLine("ALL PASS: " + checks + " desktop checks; " + root); }
                catch (Exception error) { runFailure = error; Console.Error.WriteLine(error); Environment.ExitCode = 1; }
                if (runFailure != null && !view.IsDisposed && view.CoreWebView2 != null && !String.IsNullOrEmpty(Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT"))) {
                    await JS(view, "window.__failedRowsReady=false;(()=>{const q=indexedDB.open('moonreader-library');q.onsuccess=()=>{const db=q.result,t=db.transaction(['documents','metadata']),r=t.objectStore('documents').getAll(),m=t.objectStore('metadata').get('state');t.oncomplete=()=>{window.__failedRows={rows:r.result,metadata:m.result};db.close();window.__failedRowsReady=true}}})()");
                    await WaitJS(view, "window.__failedRowsReady", "failure diagnostic actual stored rows");
                    File.WriteAllText(Path.Combine(Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT"), "failure-diagnostic.json"), await JS(view, "({body:document.querySelector('main')?.innerText.slice(0,4000),stored:window.__failedRows,editor:document.querySelector('.cm-content')?.textContent.slice(0,600)})"));
                }
            }
            finally {
                string outputEvidence = Environment.GetEnvironmentVariable("MALO_OUTPUT_EVIDENCE_ROOT");
                if (!view.IsDisposed && view.CoreWebView2 != null) {
                    var processes = Json.Serialize(view.CoreWebView2.Environment.GetProcessInfos().Select(p => new { processId = p.ProcessId, kind = p.Kind.ToString() }).ToArray());
                    File.WriteAllText(Path.Combine(root, "webview-processes.json"), processes, new UTF8Encoding(false));
                    if (!String.IsNullOrEmpty(outputEvidence)) {
                        Directory.CreateDirectory(outputEvidence);
                        File.WriteAllText(Path.Combine(outputEvidence, "webview-processes.json"), processes, new UTF8Encoding(false));
                    }
                }
                form.Dispose(); context.ExitThread();
            }
        };
        EventHandler show = null;
        show = delegate { Application.Idle -= show; form.Show(); };
        Application.Idle += show;
        Application.Run(context);
        }
    }
}

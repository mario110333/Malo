using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;

// Run with windows/test-desktop-save-restart.ps1. Each phase uses a new process.
// Load the installed ReaderForm and its packaged assets. Only suppress delivery
// of selected replies. The native writer, ledger, source catalog and DB are real.
internal static class DesktopSaveRestartTests
{
    const BindingFlags Flags = BindingFlags.Instance | BindingFlags.NonPublic;
    const string Before = "# First\n\nFirst paragraph";
    const string Other = "# Second\n\nSecond paragraph";
    const string Prefix = "已校对";
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static string root, profile, first, second, phase, stage, expectedHost;
    static readonly Stopwatch startup = Stopwatch.StartNew();
    static long controlReady;
    static Form form;
    static WebView2 view;
    static int writes, approvals;
    static bool completed;
    static Stopwatch closing;

    static Task<string> JS(string script) { return view.ExecuteScriptAsync(script); }
    static void Check(bool ok, string label)
    {
        if (!ok) throw new Exception("Failed: " + label);
        Console.WriteLine("PASS " + label);
    }

    static async Task Wait(string condition, string label, int limit = 7000)
    {
        stage = label;
        var elapsed = Stopwatch.StartNew();
        while (view.CoreWebView2 == null || await JS("!!(" + condition + ")") != "true") {
            if (elapsed.ElapsedMilliseconds >= limit) throw new TimeoutException(label);
            await Task.Delay(70);
        }
        Console.WriteLine("PASS " + label + " (" + elapsed.ElapsedMilliseconds + " ms)");
    }

    // Capture the real reply, keyed by the actual outbound request. The timeout
    // must detach the listener. Replay to remaining listeners like a late message.
    const string Monitor = @"(() => {
      const b = chrome.webview, post = b.postMessage.bind(b);
      const add = b.addEventListener.bind(b), remove = b.removeEventListener.bind(b);
      const blocked = new Map(), listeners = new Map();
      const t = window.probe = {
        requests: [], tickets: [], held: {}, hold: new Set(), rows: [],
        row: name => t.rows.find(doc => doc.name === name),
        tab: name => [...document.querySelectorAll('[role=tab]')].find(el => el.textContent.includes(name)),
        count: op => t.requests.filter(r => r === op).length,
        late: op => {
          const e = t.held[op];
          delete t.held[op];
          blocked.delete(e.data.requestId);
          for (const fn of [...listeners.keys()]) fn.call(b, e);
        },
      };
      window.q = selector => document.querySelector(selector);
      window.button = label => [...document.querySelectorAll('button')].find(el =>
        !el.disabled && (el.ariaLabel === label || el.textContent.trim() === label));
      b.postMessage = raw => {
        if (typeof raw === 'string' && raw.startsWith('file:')) {
          const r = JSON.parse(raw.slice(5)), op = r.acknowledge ? 'restart-ack' : r.operation;
          t.requests.push(op);
          if (t.hold.has(op)) blocked.set(r.requestId, op);
        }
        if (typeof raw === 'string' && raw.startsWith('source:')) {
          const r = JSON.parse(raw.slice(7));
          if (r.operation === 'settle') t.tickets.push(r.token);
        }
        return post(raw);
      };
      b.addEventListener = (kind, fn, ...args) => {
        if (kind !== 'message') return add(kind, fn, ...args);
        const wrapped = e => {
          const op = e.data?.type === 'file-result' && blocked.get(e.data.requestId);
          if (op) { t.held[op] = e; return; }
          fn.call(b, e);
        };
        listeners.set(fn, wrapped);
        return add(kind, wrapped, ...args);
      };
      b.removeEventListener = (kind, fn, ...args) => {
        const wrapped = listeners.get(fn);
        if (wrapped) listeners.delete(fn);
        return remove(kind, wrapped || fn, ...args);
      };
      t.read = () => {
        t.reading = true;
        const open = indexedDB.open('moonreader-library');
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('documents', 'readonly');
          const read = tx.objectStore('documents').getAll();
          tx.oncomplete = () => { db.close(); t.rows = read.result; t.reading = false; };
        };
      };
      return true;
    })()";

    static async Task Rows()
    {
        await JS("probe.read()");
        await Wait("!probe.reading", "read committed IndexedDB rows");
    }

    static async Task Edit(string heading)
    {
        await Wait("q('article h1')?.textContent.startsWith('" + heading + "') && q('article p')", "open " + heading);
        // Synthetic DOM events can reach a paragraph before the native entrance
        // has handed off focus. Wait for a real hit and use the WebView input path.
        await Wait(@"!q('#startup-shell') && window.__maloNativeStartup?.pending === false &&
          (() => { const p=q('article p'), r=p?.getBoundingClientRect();
             if (!r?.height || !p.contains(document.elementFromPoint(r.left+10,r.top+10))) return false;
             probe.point={x:r.left+10,y:r.top+10};return true; })()", "hittable paragraph");
        foreach (string type in new[] { "mousePressed", "mouseReleased" })
            await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",
                await JS("({...probe.point,type:'" + type + "',button:'left',buttons:" +
                    (type == "mousePressed" ? "1" : "0") + ",clickCount:1})"));
        await Wait("q('.ProseMirror')?.isContentEditable", "enter editor");
        await JS(@"(() => {
          const e = q('.ProseMirror'), r = document.createRange();
          e.focus(); r.setStart(e.querySelector('p').firstChild,0); r.collapse(true);
          getSelection().removeAllRanges(); getSelection().addRange(r);
        })()");
        await Wait(@"document.activeElement === q('.ProseMirror') &&
          getSelection().anchorNode === q('.ProseMirror p').firstChild &&
          getSelection().isCollapsed && getSelection().anchorOffset === 0", "selection at paragraph start");
        await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.insertText", Json.Serialize(new { text = Prefix }));
        await Wait("q('.ProseMirror')?.textContent.includes('已校对" + heading + "') && q('.save-control[data-status=write]')", "edit correct draft");
    }

    static async Task Query()
    {
        await Wait("button('查看保存问题')", "recovery available");
        await JS("button('查看保存问题').click()");
        await Wait("button('查询本次保存结果')", "offer explicit lookup");
        await JS("button('查询本次保存结果').click()");
    }

    static string Saved(string text) { return text.Replace("\n\n", "\n\n" + Prefix); }
    static void Disk(string path, string expected)
    {
        Check(File.ReadAllBytes(path).SequenceEqual(Encoding.UTF8.GetBytes(expected)), "exact bytes " + Path.GetFileName(path));
    }

    static async Task Interrupt()
    {
        await Edit("First");
        await JS("probe.hold.add('save'); probe.hold.add('save-status'); q('button.document-save-status').click()");
        await Wait("probe.held.save?.data.ok && q('.save-control[data-status=busy]')", "intercept successful native reply before adoption");
        await Wait("q('.document-save-status')?.textContent === '写入中'", "actual write indicator");
        await Rows();
        await Wait("probe.row('one.md')?.plainHistory?.pending?.content === " + Json.Serialize(Before) +
            " && probe.row('one.md').draft === " + Json.Serialize(Saved(Before)), "durable preimage and draft before exit");
        Disk(first, Saved(Before));
        Disk(second, Other);
        var journal = Directory.GetFiles(Path.Combine(profile, "save-recovery"), "*.receipt").Single();
        Check(writes == 1 && File.ReadAllBytes(journal)[0] == 3, "one write, flushed saved journal");
        File.WriteAllText(Path.Combine(root, "ticks.txt"), File.GetLastWriteTimeUtc(first).Ticks.ToString());
        Console.WriteLine("INTERRUPT exit before consuming the actual save reply");
        Console.Out.Flush();
        Environment.Exit(0);
    }

    static async Task Recover()
    {
        await Wait("q('.save-control')?.dataset.errorCode === 'save-restart-pending'", "reopen interrupted draft");
        await Rows();
        await JS(@"probe.before = JSON.stringify(probe.row('one.md').plainHistory);
          probe.hold.add('save-restart-status')");
        var timer = Stopwatch.StartNew();
        await Query();
        await Wait("probe.held['save-restart-status']?.data.result?.status === 'saved'", "hold verified restart reply");
        await Wait("q('.document-save-status')?.textContent === '核对中' && q('.save-destination')?.textContent.includes('不会重复写入文件')",
            "recovery shows a check instead of another write");
        form.Close();
        await Wait("q('.malo-close-tab [data-stay]') && q('.save-control[data-status=busy]') && " +
            "q('.malo-close-tab')?.textContent.includes('取消关闭后仍会继续核对')", "close waits for active lookup");
        await Wait("q('.save-control')?.dataset.errorCode === 'save-receipt-unavailable' && " +
            "q('.unsaved-dialog')?.textContent.includes('保存结果尚未确认') && q('.unsaved-dialog [data-return]:enabled')",
            "deadline resumes close with the unconfirmed draft protected", 14500);
        Check(timer.ElapsedMilliseconds >= 9900 && writes == 0 && approvals == 0, "no early timeout, repeat write or premature close");
        await JS("q('.unsaved-dialog [data-return]').click()");
        await Wait("!q('.unsaved-dialog') && !q('.malo-close-tab [data-stay]')", "cancel close returns to reader");
        await JS(@"probe.lost = probe.held['save-restart-status'].data.result.saved.sourceToken;
          probe.late('save-restart-status'); probe.hold.clear()");
        await Task.Delay(250);
        await Rows();
        await Wait("!probe.tickets.includes(probe.lost) && probe.count('restart-ack') === 0 && " +
            "probe.before === JSON.stringify(probe.row('one.md').plainHistory) && probe.row('one.md').draft === " +
            Json.Serialize(Saved(Before)), "late message preserves pending version and draft");
        form.GetType().GetMethod("OpenExternalDocuments", Flags).Invoke(form, new object[] { new[] { second } });
        await Edit("Second");
        await JS("probe.hold.add('save'); q('button.document-save-status').click()");
        await Wait("probe.held.save?.data.ok && probe.count('save-status') > 0 && probe.tab('two.md')?.ariaSelected === 'true' && " +
            "!probe.tab('two.md').querySelector('.malo-unsaved') && !q('.save-control[data-status=busy]')",
            "another document saves despite lost direct reply", 10500);
        await Rows();
        await Wait("probe.tab('one.md')?.querySelector('.malo-unsaved') && probe.before === JSON.stringify(probe.row('one.md').plainHistory)" +
            " && !probe.row('two.md').draft && probe.row('two.md').content === " + Json.Serialize(Saved(Other)),
            "first draft still pending while second committed");
        Disk(second, Saved(Other));
        Check(writes == 1, "only second file requested a write");
        await JS("probe.hold.clear(); probe.late('save'); probe.tab('one.md').click()");
        await Wait("q('.save-control')?.dataset.document === probe.row('one.md').id", "return to first draft");
        await JS("probe.hold.add('restart-ack')");
        await Query();
        await Wait("probe.held['restart-ack']?.data.result?.status === 'acknowledged'", "withhold final acknowledgement only");
        await Wait("!q('.save-control[data-status=busy]') && !q('.save-control[data-status=failed]') && !q('.malo-tab .malo-unsaved')",
            "confirmation timeout does not block completion", 6400);
        Check(await JS("probe.count('save-restart-status')===2 && probe.count('restart-ack')===1 && !probe.tickets.includes(probe.lost)") == "true",
            "only the explicit retry acknowledged, late reservation unused");
        var catalog = form.GetType().GetField("sourceCatalog", Flags).GetValue(form);
        var status = catalog.GetType().GetMethod("Status", Flags);
        var elapsed = Stopwatch.StartNew();
        int pending;
        do {
            var state = await (Task<object>)status.Invoke(catalog, null);
            pending = (int)state.GetType().GetProperty("pendingCount").GetValue(state, null);
            if (pending == 0) break;
            await Task.Delay(150);
        } while (elapsed.ElapsedMilliseconds < 34000);
        Check(pending == 0, "no orphan reservation (" + timer.ElapsedMilliseconds + " ms since lookup)");
    }

    static async Task Verify()
    {
        await Rows();
        foreach (var pair in new[] { new[] { "one.md", Before }, new[] { "two.md", Other } }) {
            await Wait("(() => {const d=probe.row('" + pair[0] + "');return d && d.content===" + Json.Serialize(Saved(pair[1])) +
                " && !d.draft && !d.plainHistory.pending && d.plainHistory.entries.length===1 && d.plainHistory.entries[0].content===" +
                Json.Serialize(pair[1]) + "})()", "one original history entry and no pending draft " + pair[0]);
        }
        Disk(first, Saved(Before));
        Disk(second, Saved(Other));
        Check(File.GetLastWriteTimeUtc(first).Ticks.ToString() == File.ReadAllText(Path.Combine(root, "ticks.txt")), "first file not rewritten");
        Check(Directory.GetFiles(Path.Combine(profile, "save-recovery"), "*.receipt").Length == 0, "all confirmed journals cleared");
        Check(writes == (phase == "recover" ? 1 : 0), "no duplicate write request");
    }

    static async Task Run()
    {
        await Wait("document.querySelector('main.reader-shell')?.dataset.storageState === 'saved' && document.querySelector('article h1')",
            "installed workspace ready", 23000);
        var processes = view.CoreWebView2.Environment.GetProcessInfos().Select(p => p.ProcessId).ToArray();
        File.WriteAllText(Path.Combine(root, "webview-processes.json"), Json.Serialize(processes));
        Console.WriteLine("WebView2 " + view.CoreWebView2.Environment.BrowserVersionString);
        Check(await JS("location.origin") == Json.Serialize("https://" + expectedHost), "pinned workspace " + expectedHost);
        if (phase == "open" || phase == "reopen") {
            await Wait(@"!document.getElementById('startup-shell') && window.__maloNativeStartup?.pending === false &&
                window.__maloStartupMarks?.some(m=>m.stage==='complete') && document.querySelector('article h1')?.innerText.trim()==='First' &&
                document.querySelector('article p')?.innerText.trim()==='First paragraph' &&
                [...document.querySelectorAll('[role=tab][aria-selected=true]')].some(t=>{
                    const r=t.getBoundingClientRect();return t.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})",
                "restored text, dismissed startup and active tab hit test");
            Console.WriteLine(phase + " controlMs=" + controlReady + " usableMs=" + startup.ElapsedMilliseconds);
            if (phase == "open") await JS("localStorage.setItem('malo-restart-probe','saved')");
            else Check(await JS("localStorage.getItem('malo-restart-probe')==='saved'") == "true", "same local settings");
            Disk(first, Before);
            Check(writes == 0, "no save on normal reopen");
            await Task.Delay(750);
            return;
        }
        Check(await JS(Monitor) == "true", "observe real WebView bridge");
        if (phase == "interrupt") await Interrupt();
        if (phase == "recover") await Recover();
        await Verify();
    }

    [STAThread]
    public static int Main(string[] args)
    {
        if (args.Length != 4 || !new[] { "interrupt", "recover", "verify", "open", "reopen" }.Contains(args[2])) return 2;
        expectedHost = args[3];
        startup.Restart();
        Application.EnableVisualStyles();
        var exe = Path.GetFullPath(args[0]);
        root = Path.GetFullPath(args[1]); phase = args[2];
        profile = Path.Combine(root, "profile");
        first = Path.Combine(root, "one.md"); second = Path.Combine(root, "two.md");
        bool initial = phase == "interrupt" || phase == "open";
        if (initial) {
            if (Directory.Exists(root)) return 2;
            Directory.CreateDirectory(profile);
            File.WriteAllText(first, Before); File.WriteAllText(second, Other);
        } else if (phase == "reopen" ? !File.Exists(first) : !File.Exists(Path.Combine(root, "ticks.txt"))) return 2;

        var type = Assembly.LoadFrom(exe).GetType("ReaderForm", true);
        var docs = initial ? new[] { first } : new string[0];
        var app = Path.Combine(Path.GetDirectoryName(exe), "app");
        form = (Form)Array.Find(type.GetConstructors(Flags), c => c.GetParameters().Length == 4)
            .Invoke(new object[] { docs, profile, app, false });
        form.Opacity = 0; form.ShowInTaskbar = false;
        form.StartPosition = FormStartPosition.Manual; form.Location = new Point(-20000, -20000); form.Size = new Size(1420, 850);
        view = (WebView2)type.GetField("view", Flags).GetValue(form);
        view.CoreWebView2InitializationCompleted += (sender, e) => {
            if (!e.IsSuccess) {
                var error = e.InitializationException;
                Console.WriteLine("WebView2 initialization failed at " + startup.ElapsedMilliseconds + " ms: " +
                    (error == null ? "unknown" : error.GetType().Name + " 0x" + error.HResult.ToString("X8")));
                return;
            }
            controlReady = startup.ElapsedMilliseconds;
            view.CoreWebView2.WebMessageReceived += (s, message) => {
                string wire = message.TryGetWebMessageAsString();
                if (wire == "close-approved") approvals++;
                if (wire.StartsWith("file:", StringComparison.Ordinal)) {
                    var request = Json.Deserialize<Dictionary<string, object>>(wire.Substring(5));
                    string op = request["operation"] as string;
                    if (op == "save" || op == "save-as") writes++;
                }
            };
        };
        var loop = new ApplicationContext();
        form.Shown += async delegate {
            Exception failure = null;
            try { await Run(); } catch (Exception e) { failure = e; }
            if (failure != null) {
                Console.WriteLine("FAIL " + stage + " " + failure);
                if (view.CoreWebView2 != null) Console.WriteLine(await JS(@"({text:document.body.innerText.slice(0,850),
                    status:document.querySelector('.save-control')?.dataset, ops:window.probe?.requests,
                    held:Object.keys(window.probe?.held || {}), rows:window.probe?.rows?.map(d=>[d.name,d.content,d.draft,d.plainHistory?.entries?.length])})"));
                form.Dispose(); loop.ExitThread(); return;
            }
            stage = "normal close"; closing = Stopwatch.StartNew();
            form.Close();
        };
        form.FormClosed += delegate {
            completed = closing != null && closing.ElapsedMilliseconds < 10000 && approvals == 1;
            Console.WriteLine("FormClosed ms=" + (closing == null ? -1 : closing.ElapsedMilliseconds) + " approvals=" + approvals);
            loop.ExitThread();
        };
        EventHandler start = null;
        start = delegate { Application.Idle -= start; form.Show(); };
        Application.Idle += start;
        using (var watchdog = new System.Threading.Timer(delegate {
            Console.WriteLine("TIMEOUT " + phase + " " + stage); Environment.Exit(1);
        }, null, phase == "recover" ? 90000 : 48000, System.Threading.Timeout.Infinite)) Application.Run(loop);
        return completed ? 0 : 1;
    }
}

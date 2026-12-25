using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.VisualBasic.ApplicationServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("Malo")]
[assembly: System.Reflection.AssemblyDescription("Malo（马洛）— 专注阅读与编辑的桌面软件")]
[assembly: System.Reflection.AssemblyCompany("malioe")]
[assembly: System.Reflection.AssemblyProduct("Malo")]
[assembly: System.Reflection.AssemblyCopyright("Copyright © malioe")]
// Windows builds generate the three version attributes from package.json.

internal static class Program
{
    internal static bool IsIsolatedCopy { get { return String.Equals(Path.GetFileName(typeof(Program).Assembly.Location), "Malo-Trial.exe", StringComparison.OrdinalIgnoreCase); } }
    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length == 1 && args[0] == SaveDocumentPicker.Command) {
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
            Application.EnableVisualStyles();
            Environment.ExitCode = SaveDocumentPicker.Run();
            return;
        }
        if (!IsIsolatedCopy && ShellIntegration.HandleCommandLine(args)) return;
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
        Application.SetCompatibleTextRenderingDefault(false);
        if (IsIsolatedCopy) {
            string profile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "UserData");
            Directory.CreateDirectory(profile);
            FileStream lease;
            try { lease = new FileStream(Path.Combine(profile, "session.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
            catch (IOException) { return; }
            using (lease) using (var reader = new ReaderForm(args, profile, null, true)) Application.Run(reader);
            return;
        }
        // The installer checks existence only; this is not the app's single-instance lock.
        using (var installGuard = new System.Threading.Mutex(false, @"Local\MaloPreview.InstallGuard"))
            new MoonReaderApplication().Run(args);
    }
}

internal sealed class SaveDocumentPicker
{
    internal const string Command = "--malo-save-dialog";
    public int parentId { get; set; }
    public long parentWindow { get; set; }
    public string title { get; set; }
    public string name { get; set; }
    public string directory { get; set; }

    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);

    internal static int Run()
    {
        try {
            string line = Console.ReadLine();
            if (String.IsNullOrEmpty(line) || line.Length > 262144) return 2;
            var settings = new JavaScriptSerializer().Deserialize<SaveDocumentPicker>(
                System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(line)));
            var readerWindow = new IntPtr(settings.parentWindow);
            uint ownerPid;
            if (GetWindowThreadProcessId(readerWindow, out ownerPid) == 0 || ownerPid != settings.parentId) return 2;
            using (var parent = Process.GetProcessById(settings.parentId))
            using (var dialog = new SaveFileDialog()) {
                // The selector cannot outlive its reader after a crash or forced exit.
                parent.Exited += delegate { Environment.Exit(2); };
                parent.EnableRaisingEvents = true;
                if (parent.HasExited) return 2;
                dialog.Title = settings.title;
                dialog.Filter = "Markdown (*.md)|*.md|Markdown (*.markdown)|*.markdown|Text (*.txt)|*.txt";
                dialog.FileName = settings.name;
                string extension = Path.GetExtension(settings.name).ToLowerInvariant();
                dialog.FilterIndex = extension == ".txt" ? 3 : extension == ".markdown" ? 2 : 1;
                dialog.DefaultExt = dialog.FilterIndex == 3 ? "txt" : dialog.FilterIndex == 2 ? "markdown" : "md";
                if (!String.IsNullOrEmpty(settings.directory) && Directory.Exists(settings.directory)) dialog.InitialDirectory = settings.directory;
                dialog.AddExtension = true;
                dialog.OverwritePrompt = true;
                dialog.RestoreDirectory = true;
                // The shell picker needs a pumping STA and an owner on that same thread.
                // Giving it the WebView window instead couples their input queues.
                DialogResult selection = DialogResult.Cancel;
                using (var host = new Form()) {
                    host.Text = settings.title;
                    host.FormBorderStyle = FormBorderStyle.None;
                    host.ShowInTaskbar = true;
                    host.Opacity = 0;
                    host.Size = new Size(1, 1);
                    host.StartPosition = FormStartPosition.Manual;
                    var area = Screen.FromHandle(readerWindow).WorkingArea;
                    host.Location = new Point(area.Left + area.Width / 2, area.Top + area.Height / 2);
                    host.Shown += delegate {
                        host.BeginInvoke((Action)delegate {
                            try { selection = dialog.ShowDialog(host); }
                            finally { host.Close(); }
                        });
                    };
                    Application.Run(host);
                }
                Console.WriteLine(selection == DialogResult.OK ? "S" + Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(dialog.FileName)) : "C");
                return 0;
            }
        } catch { return 2; }
    }

    // A blocked shell extension or an unavailable directory cannot be allowed
    // to keep the reader busy after cancellation. Only read-only steps run here.
    internal static async System.Threading.Tasks.Task<T> ReadUntilCancelled<T>(Func<T> read, System.Threading.CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var done = new System.Threading.Tasks.TaskCompletionSource<T>(System.Threading.Tasks.TaskCreationOptions.RunContinuationsAsynchronously);
        using (token.Register(() => done.TrySetCanceled())) {
            System.Threading.ThreadPool.QueueUserWorkItem(delegate {
                try { token.ThrowIfCancellationRequested(); done.TrySetResult(read()); }
                catch (Exception error) { done.TrySetException(error); }
            });
            var result = await done.Task;
            // The reply may already be queued when the window receives Close.
            token.ThrowIfCancellationRequested();
            return result;
        }
    }

    internal string Select(System.Threading.CancellationToken cancellation)
    {
        if (cancellation.IsCancellationRequested) return null;
        var info = new ProcessStartInfo(Application.ExecutablePath, Command) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true
        };
        using (var child = Process.Start(info))
        using (cancellation.Register(delegate {
            // This process only chooses a path. The reader owns all file writes.
            try { if (!child.HasExited) child.Kill(); }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
        })) {
            try {
                child.StandardInput.WriteLine(Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(this))));
                child.StandardInput.Close();
            } catch (IOException) { if (cancellation.IsCancellationRequested) return null; throw; }
            // Drain concurrently, including responses larger than the pipe.
            // An inherited pipe handle may outlive a crashed selector. Only
            // bound the final drain AFTER it exits, never the user's choice.
            var reply = child.StandardOutput.ReadLineAsync();
            child.WaitForExit();
            if (cancellation.IsCancellationRequested) return null;
            if (child.ExitCode != 0 || !reply.Wait(1500))
                throw new DocumentFileError("save-picker-failed", "Save dialog exited without a response.");
            string result = reply.GetAwaiter().GetResult();
            if (String.IsNullOrEmpty(result)) throw new DocumentFileError("save-picker-failed", "Windows could not open the save dialog.");
            if (result == "C") return null;
            if (result[0] != 'S' || result.Length > 262144) throw new IOException("Invalid save dialog response.");
            return DocumentFiles.FullPath(System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(result.Substring(1))));
        }
    }
}

// One lightweight native surface bridges the time before the HTML shell can paint.
// It neither owns document state nor creates a second WebView2 instance.
internal sealed class StartupFeedbackPanel : Panel
{
    internal event EventHandler RetryRequested;
    internal event EventHandler CloseRequested;
    private readonly Button retry = new Button();
    private readonly Button close = new Button();
    private readonly Button wait = new Button();
    private readonly Button stop = new Button();
    private readonly System.Windows.Forms.Timer waitTimer = new System.Windows.Forms.Timer { Interval = 12000 };
    private Font statusFont;
    private bool dark;
    private readonly string artDirectory;
    private Bitmap word, fold, face;
    private FaceLayer portrait;
    private BufferedGraphicsContext frameBuffer;
    private bool artworkLoaded;
    private readonly Stopwatch foldClock = new Stopwatch();
    private const int FoldDuration = 1085;
    private long originMs;
    private string stopText;
    private float fontScale;
    private string status;
    private readonly System.Windows.Forms.Timer progressTimer = new System.Windows.Forms.Timer();
    private readonly Stopwatch progressClock = new Stopwatch();
    private double progress = .16, progressFrom = .16, progressTarget = .16;
    private const int ProgressDuration = 280;
    private Color line, accent, muted;
    private bool failed;
    private bool progressDisposed;
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SystemParametersInfo(uint action, uint parameter, [MarshalAs(UnmanagedType.Bool)] out bool value, uint flags);
    private static bool ClientAnimationsEnabled() { bool enabled; return !SystemInformation.HighContrast && SystemParametersInfo(0x1042, 0, out enabled, 0) && enabled; }

    internal StartupFeedbackPanel(string webDirectory)
    {
        Name = "startup-feedback";
        artDirectory = Path.Combine(webDirectory, "branding", "startup");
        SetStyle(ControlStyles.Opaque | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
        AccessibleRole = AccessibleRole.StatusBar;
        retry.FlatStyle = close.FlatStyle = wait.FlatStyle = stop.FlatStyle = FlatStyle.Flat;
        retry.Name = "startup-retry"; close.Name = "startup-close";
        wait.Name = "startup-wait"; stop.Name = "startup-stop";
        retry.Visible = wait.Visible = stop.Visible = false;
        close.FlatAppearance.BorderSize = 0;
        close.Paint += delegate(object sender, PaintEventArgs e) {
            // Icon 06 / 12 at the same 16 logical pixels as the application.
            float scale = ScaleFactor, d = 5 * scale, x = close.Width/2f, y = close.Height/2f;
            var saved = e.Graphics.Save();
            e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            using (var pen = new Pen(close.ForeColor,1.55f * scale * 16 / 24)) {
                pen.StartCap = pen.EndCap = System.Drawing.Drawing2D.LineCap.Round;
                e.Graphics.DrawLine(pen,x-d,y-d,x+d,y+d);
                e.Graphics.DrawLine(pen,x+d,y-d,x-d,y+d);
            }
            e.Graphics.Restore(saved);
        };
        close.MouseEnter += delegate { close.ForeColor = Color.White; };
        close.MouseLeave += delegate { close.ForeColor = ForeColor; };
        retry.Click += delegate { if (RetryRequested != null) RetryRequested(this, EventArgs.Empty); };
        close.Click += delegate { if (CloseRequested != null) CloseRequested(this, EventArgs.Empty); };
        stop.Click += delegate { if (CloseRequested != null) CloseRequested(this, EventArgs.Empty); };
        wait.Click += delegate { ArmTimeout(); };
        waitTimer.Tick += delegate {
            waitTimer.Stop();
            if (!Visible || failed || progressDisposed) return;
            wait.Visible = stop.Visible = true;
        };
        Controls.Add(retry); Controls.Add(close); Controls.Add(wait); Controls.Add(stop);
        UpdateMetrics();
        progressTimer.Tick += TickStartup;
    }
    // One outstanding deadline. Rendering and WinForms access stay on the window thread.
    // A late frame samples the current animation time instead of replaying queued ticks.
    private sealed class FrameTimer : System.Threading.WaitHandle
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern Microsoft.Win32.SafeHandles.SafeWaitHandle CreateWaitableTimerEx(
            IntPtr attributes, string name, uint flags, uint access);
        [DllImport("kernel32.dll")]
        private static extern bool SetWaitableTimer(Microsoft.Win32.SafeHandles.SafeWaitHandle timer,
            ref long due, int period, IntPtr completion, IntPtr argument, bool resume);

        private readonly StartupFeedbackPanel panel;
        private System.Threading.RegisteredWaitHandle registration;
        private double deadline;
        private volatile bool stopped;

        internal FrameTimer(StartupFeedbackPanel owner)
        {
            panel = owner;
            // CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_MODIFY_STATE | SYNCHRONIZE.
            var handle = CreateWaitableTimerEx(IntPtr.Zero, null, 2, 0x100002);
            if (handle.IsInvalid) {
                handle.Dispose();
                handle = CreateWaitableTimerEx(IntPtr.Zero, null, 0, 0x100002);
            }
            SafeWaitHandle = handle;
            if (!SafeWaitHandle.IsInvalid)
                registration = System.Threading.ThreadPool.RegisterWaitForSingleObject(this, Due, null, -1, false);
        }
        internal bool Schedule()
        {
            if (registration == null) return false;
            double period = Stopwatch.Frequency / (double)panel.frameRate;
            long now = Stopwatch.GetTimestamp();
            if (deadline == 0) deadline = now;
            // Keep the phase but skip expired slots, including a slot too close to this one.
            deadline += Math.Max(1, Math.Floor((now - deadline) / period + .5) + 1) * period;
            long due = -Math.Max(1L, (long)((deadline - now) * (10000000d / Stopwatch.Frequency)));
            return SetWaitableTimer(SafeWaitHandle, ref due, 0, IntPtr.Zero, IntPtr.Zero, false);
        }
        private void Due(object state, bool timedOut)
        {
            if (stopped) return;
            try { panel.BeginInvoke((MethodInvoker)Dispatch); }
            catch (InvalidOperationException) { } // Handle destroyed while the callback was in flight.
        }
        private void Dispatch()
        {
            if (!stopped && panel.frameTimer == this) panel.TickStartup(this, EventArgs.Empty);
        }
        protected override void Dispose(bool disposing)
        {
            stopped = true;
            if (disposing && registration != null) { registration.Unregister(null); registration = null; }
            base.Dispose(disposing);
        }
    }

    [StructLayout(LayoutKind.Explicit, Size = 220)]
    private struct DisplayMode
    {
        [FieldOffset(68)] internal ushort Size;
        [FieldOffset(184)] internal uint Frequency;
    }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool EnumDisplaySettings(string device, int mode, ref DisplayMode value);
    private uint frameRate = 60;
    private string frameDisplay;
    private Control frameParent;
    private FrameTimer frameTimer;
    private static uint DisplayFrequency(bool available, uint frequency)
    {
        // Windows reports 0 or 1 for the device default. Use every explicit rate as supplied.
        return available && frequency > 1 ? frequency : 60u;
    }
    internal void DisplayModeChanged()
    {
        frameDisplay = null;
        if (IsHandleCreated && Visible) RefreshFrameRate(this, EventArgs.Empty);
    }
    private void RefreshFrameRate(object sender, EventArgs e)
    {
        string device = Screen.FromControl(this).DeviceName;
        if (device == frameDisplay) return;
        frameDisplay = device;
        var mode = new DisplayMode { Size = (ushort)Marshal.SizeOf(typeof(DisplayMode)) };
        bool available = EnumDisplaySettings(device, -1, ref mode);
        frameRate = DisplayFrequency(available, mode.Frequency);
        progressTimer.Interval = Math.Max(1,(int)(1000d / frameRate));
    }
    private void StartFrames()
    {
        if (frameTimer != null || progressTimer.Enabled || !IsHandleCreated || !Visible || failed || progressDisposed) return;
        frameParent = Parent;
        if (frameParent != null) frameParent.LocationChanged += RefreshFrameRate;
        try {
            frameTimer = new FrameTimer(this);
            if (frameTimer.Schedule()) return;
        } catch (EntryPointNotFoundException) { }
        UseFallbackTimer();
    }
    private void UseFallbackTimer()
    {
        if (frameTimer != null) { frameTimer.Dispose(); frameTimer = null; }
        progressTimer.Start();
    }
    private void StopFrames()
    {
        if (frameParent != null) { frameParent.LocationChanged -= RefreshFrameRate; frameParent = null; }
        if (frameTimer != null) { frameTimer.Dispose(); frameTimer = null; }
        if (portrait != null) { portrait.Dispose(); portrait = null; }
        progressTimer.Stop();
    }
    private void TickStartup(object sender, EventArgs e)
    {
        if (progressDisposed || !Visible) return;
        if (progressClock.IsRunning) {
            UpdateProgress();
            if (foldClock.IsRunning && foldClock.ElapsedMilliseconds >= 215) Update();
            Invalidate(ProgressBounds());
            // Keep the two dirty rectangles separate. Unioning the progress line with
            // the corner would clear and buffer several million idle pixels at 4K.
            if (foldClock.IsRunning && foldClock.ElapsedMilliseconds >= 215) Update();
            if (progress >= progressTarget) progressClock.Reset();
        }
        if (foldClock.IsRunning) {
            long time = foldClock.ElapsedMilliseconds;
            if (time >= 215) Invalidate(Rectangle.Ceiling(FoldBounds(ClientSize, ScaleFactor)));
            if (time >= FoldDuration) foldClock.Stop();
        }
        if (!progressClock.IsRunning && !foldClock.IsRunning) StopFrames();
        else if (frameTimer != null && !frameTimer.Schedule()) UseFallbackTimer();
    }
    internal void SetTheme(string theme)
    {
        if (!line.IsEmpty && dark == NativeTheme.IsDark(theme)) return;
        if (dark != NativeTheme.IsDark(theme)) ReleaseArtwork();
        dark = NativeTheme.IsDark(theme);
        BackColor = NativeTheme.Background(theme); ForeColor = NativeTheme.Foreground(theme);
        line = dark ? Color.FromArgb(48,48,49) : Color.FromArgb(228,234,232);
        accent = dark ? Color.FromArgb(223,188,141) : Color.FromArgb(9,106,89);
        muted = dark ? Color.FromArgb(173,174,173) : Color.FromArgb(82,97,94);
        foreach (Button button in new[] { retry, wait }) {
            button.BackColor = accent;
            button.ForeColor = BackColor;
            button.FlatAppearance.BorderSize = 0;
        }
        stop.BackColor = NativeTheme.Surface(theme); stop.ForeColor = ForeColor;
        stop.FlatAppearance.BorderSize = 0;
        close.BackColor = Color.Transparent;
        close.FlatAppearance.MouseOverBackColor = Color.FromArgb(196,43,28);
        close.FlatAppearance.MouseDownBackColor = Color.FromArgb(161,37,24);
        close.ForeColor = ForeColor;
        Invalidate();
    }
    internal void SetLabels(string retryLabel, string closeLabel, string waitLabel, string stopLabel) {
        retry.Text = retryLabel; close.AccessibleName = closeLabel; wait.Text = waitLabel; stopText = stopLabel;
    }
    private void ArmTimeout() {
        waitTimer.Stop();
        wait.Visible = false;
        stop.Visible = failed;
        if (!failed && Visible && !progressDisposed) waitTimer.Start();
    }
    internal void SetStage(int stage, string label) {
        status = label; AccessibleName = "Malo · " + label;
        UpdateProgress(); progressFrom = progress;
        progressTarget = stage == 1 ? .16 : stage == 2 ? .42 : stage == 3 ? .68 : .9;
        if (Visible && ClientAnimationsEnabled() && progressTarget > progress) {
            progressClock.Restart(); StartFrames();
        } else {
            progress = progressTarget; progressClock.Reset();
        }
        ArmTimeout();
        var labelBounds = ProgressBounds();
        labelBounds.Height += (int)Math.Ceiling(62 * ScaleFactor);
        // Flush a pending fold first. Coalescing it with the distant label
        // would reallocate a near-window-sized double buffer at 4K.
        if (stage >= 3 && foldClock.IsRunning) Update();
        Invalidate(labelBounds);
        if (stage >= 3 && foldClock.IsRunning) Update();
    }
    // The HTML shell can already be several hundred milliseconds into the
    // entrance when it takes over. The two surfaces share this start instant.
    internal long HandoffOriginMs { get { return originMs == 0 ? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() : originMs; } }
    internal int RemainingEntranceMs { get { return foldClock.IsRunning ? Math.Max(0, FoldDuration - (int)foldClock.ElapsedMilliseconds) : 0; } }
    internal double HandoffProgress { get { return progressTarget; } }
    internal double CaptureProgress() {
        UpdateProgress(); progressClock.Reset();
        if (!foldClock.IsRunning) StopFrames();
        return progress;
    }
    // Solve cubic-bezier(x1,y1,x2,1) just for the finite opening and progress ticks.
    private static float Ease(double time, int delay, int duration, double x1, double y1, double x2) {
        if (time <= delay) return 0;
        if (time >= delay + duration) return 1;
        double target = (time - delay) / (double)duration, low = 0, high = 1, t = target;
        for (int i = 0; i < 13; i++) {
            double x = 3 * (1-t) * (1-t) * t * x1 + 3 * (1-t) * t * t * x2 + t*t*t;
            if (x < target) low = t; else high = t;
            t = (low+high)/2;
        }
        return (float)(3 * (1-t) * (1-t) * t * y1 + 3 * (1-t) * t * t + t*t*t);
    }
    private void UpdateProgress() {
        if (!progressClock.IsRunning) return;
        double eased = Ease(progressClock.Elapsed.TotalMilliseconds,0,ProgressDuration,.2,.8,.2);
        progress = eased == 1 ? progressTarget : progressFrom + (progressTarget - progressFrom) * eased;
    }
    // All dimensions are logical CSS pixels, shared with desktop/index.html.
    // Point fonts scale independently of hard-coded paint rectangles and clip at high DPI.
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    private float ScaleFactor { get {
        // Legacy WinForms can retain DeviceDpi=96 even in a PerMonitorV2 process.
        if (IsHandleCreated) { try { uint dpi = GetDpiForWindow(Handle); if (dpi > 0) return dpi / 96f; } catch (EntryPointNotFoundException) { } }
        return DeviceDpi / 96f;
    } }
    private static RectangleF TrackBounds(Size size, float scale) {
        float x = Math.Max(24 * scale, Math.Min(size.Width * 224f / 1440, size.Width - 284 * scale));
        float y = Math.Max(0, Math.Min(size.Height * .55784f, size.Height - 150 * scale));
        float width = Math.Max(0, Math.Min(260 * scale, size.Width - 48 * scale));
        return new RectangleF(x,y,width,3 * scale);
    }
    private static RectangleF FoldBounds(Size size, float scale) {
        float space = Math.Max(0, size.Width - TrackBounds(size,scale).Right - 8 * scale);
        float fit = Math.Min(Math.Min(scale, space / 431.2f), Math.Min(size.Width / 1440f, size.Height / 925f));
        return new RectangleF(size.Width - 480 * fit, size.Height - 444 * fit, 480 * fit, 444 * fit);
    }
    private Rectangle ProgressBounds() { Rectangle bounds = Rectangle.Ceiling(TrackBounds(ClientSize, ScaleFactor)); bounds.Inflate(2, 2); return bounds; }
    private void EnsureFonts(float scale) {
        if (statusFont != null && Math.Abs(fontScale - scale) < .001f) return;
        Font previousStatus = statusFont;
        statusFont = new Font("Microsoft YaHei UI", 14 * scale, FontStyle.Regular, GraphicsUnit.Pixel);
        retry.Font = wait.Font = stop.Font = statusFont; fontScale = scale;
        if (previousStatus != null) previousStatus.Dispose();
    }
    private void UpdateMetrics() {
        if (close == null || retry == null || progressDisposed) return;
        float scale = ScaleFactor; EnsureFonts(scale);
        RectangleF track = TrackBounds(ClientSize,scale);
        float w = Width / scale, h = Height / scale;
        float key = w >= 1320 ? 46 : w >= 980 || w >= 820 && h < 650 ? 38 : 32;
        float cap = w < 650 ? 42 : w < 820 ? 49 : w < 980 && h >= 650 ? 54 : w < 1320 ? 53 : 58.75f;
        close.Bounds = Rectangle.Round(new RectangleF(Width - key * scale, 0, key * scale, cap * scale));
        float y = track.Top + 86 * scale, action = Math.Max(0, track.Width/2 - 6 * scale);
        retry.Bounds = wait.Bounds = Rectangle.Round(new RectangleF(track.Left,y,action,38 * scale));
        stop.Bounds = Rectangle.Round(new RectangleF(track.Right-action,y,action,38 * scale));
    }
    internal void SetError(bool error) {
        if (failed && !error) ReleaseArtwork(); // a retry may follow repaired resources
        failed = error;
        retry.Visible = error;
        stop.Text = error ? close.AccessibleName : stopText;
        if (error) { foldClock.Stop(); CaptureProgress(); }
        ArmTimeout(); UpdateMetrics(); Invalidate();
    }
    protected override void OnVisibleChanged(EventArgs e) {
        if (progressTimer != null && !progressDisposed) {
            if (!Visible) { foldClock.Stop(); CaptureProgress(); ReleaseArtwork(); }
            ArmTimeout();
        }
        base.OnVisibleChanged(e);
    }
    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        UpdateMetrics();
    }
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        UpdateMetrics();
        RefreshFrameRate(this,e);
        if (foldClock.IsRunning || progressClock.IsRunning) StartFrames();
    }
    protected override void OnHandleDestroyed(EventArgs e) {
        if (!progressDisposed) StopFrames();
        base.OnHandleDestroyed(e);
    }
    protected override void OnDpiChangedAfterParent(EventArgs e) { base.OnDpiChangedAfterParent(e); UpdateMetrics(); Invalidate(); }
    protected override void WndProc(ref Message m) {
        base.WndProc(ref m);
        // Handle the native notification even when Framework DPI events are disabled.
        if (m.Msg == 0x02E3) { UpdateMetrics(); Invalidate(); }
    }
    private Bitmap LoadArtwork(string name)
    {
        try {
            using (var source = new Bitmap(Path.Combine(artDirectory,name))) {
                return source.Clone(new Rectangle(Point.Empty,source.Size),System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
            }
        } catch { return null; } // Missing or corrupt artwork must not block startup or recovery.
    }
    private void EnsureArtwork()
    {
        if (artworkLoaded) return;
        string suffix = dark ? "-dark.png" : "-light.png";
        word = LoadArtwork("word" + suffix);
        fold = LoadArtwork("fold" + suffix);
        face = fold == null ? null : LoadArtwork("face.png");
        artworkLoaded = true;
    }
    private void ReleaseArtwork()
    {
        if (frameBuffer != null) { frameBuffer.Dispose(); frameBuffer = null; }
        if (portrait != null) { portrait.Dispose(); portrait = null; }
        if (word != null) word.Dispose();
        if (fold != null) fold.Dispose();
        if (face != null) face.Dispose();
        word = fold = face = null;
        artworkLoaded = false;
    }
    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        if (!Visible || progressDisposed) return;
        EnsureArtwork();
        if (originMs == 0) {
            originMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (!failed && ClientAnimationsEnabled()) {
                if (fold != null) {
                    foldClock.Start();
                    // Decode the portrait during the still opening beat instead
                    // of allocating the sampling table on the first rising frame.
                    if (face != null && face.Width == 720 && face.Height == 930) {
                        portrait = new FaceLayer(face);
                        portrait.EnsureSurface(1.4f * FoldBounds(ClientSize,ScaleFactor).Width / 480);
                    }
                }
                if (progressTarget == .16) {
                    progress = progressFrom = 0;
                    progressClock.Restart();
                }
                if (foldClock.IsRunning || progressClock.IsRunning) StartFrames();
            }
        }
        // WinForms' default double buffer is sized to the entire panel even
        // when only a corner changes. Reuse one local buffer for dirty tiles.
        Rectangle tile = Rectangle.Intersect(ClientRectangle, e.ClipRectangle);
        if (tile.Width <= 0 || tile.Height <= 0) return;
        PaintTile(e.Graphics,tile,ScaleFactor,foldClock.IsRunning ? foldClock.Elapsed.TotalMilliseconds : FoldDuration);
    }
    private void PaintTile(Graphics target, Rectangle tile, float scale, double time)
    {
        // The default cache is only 225 x 96. Retain a page corner at up to
        // 200% DPI, but never retain an entire large-window backing store.
        if (frameBuffer == null) frameBuffer = new BufferedGraphicsContext { MaximumBuffer = new Size(960,888) };
        using (var buffer = frameBuffer.Allocate(target, tile)) {
            Graphics graphics = buffer.Graphics;
            graphics.SetClip(tile);
            using (var background = new SolidBrush(BackColor)) graphics.FillRectangle(background, tile);
            PaintStatus(graphics,ClientSize,scale,time);
            buffer.Render();
        }
    }
    internal void PaintContent(Graphics graphics, Size size, float scale)
    {
        EnsureArtwork();
        graphics.Clear(BackColor);
        PaintStatus(graphics,size,scale,FoldDuration);
    }
    // The rotating portrait is mostly outside the window or behind the paper.
    // Inverse-map just the uncovered scanlines. GDI+ otherwise spends most of
    // a 165 Hz frame resampling a rotated rectangle before applying its clip.
    private sealed class FaceLayer : IDisposable
    {
        private readonly int width, height;
        private readonly ulong[] texels;
        private int[] buffer;
        private Bitmap image;
        private const ulong Channels = 0x00ff00ff00ff00ffUL;
        internal FaceLayer(Bitmap source)
        {
            width = source.Width; height = source.Height;
            var pixels = new int[width*height];
            var data = source.LockBits(new Rectangle(0,0,width,height), System.Drawing.Imaging.ImageLockMode.ReadOnly,
                System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
            try { Marshal.Copy(data.Scan0,pixels,0,pixels.Length); }
            finally { source.UnlockBits(data); }
            // Separate premultiplied BGRA channels into 16-bit lanes for bilinear interpolation.
            texels = new ulong[pixels.Length];
            for (int i=0; i<pixels.Length; i++) {
                ulong pixel = (uint)pixels[i];
                texels[i] = (pixel | (pixel << 24)) & Channels;
            }
        }
        internal void EnsureSurface(float k)
        {
            if (k <= 0) return;
            // At most 25 degrees of tilt about (120,120). The far edges are
            // 98/81 plus .85 * 120 * (sin(25°) + cos(25°)) from the corner.
            int rw = (int)Math.Ceiling(235*k), rh = (int)Math.Ceiling(218*k);
            // Reuse the scratch surface across small size changes during entry.
            if (image == null || image.Width < rw || image.Height < rh) {
                Dispose();
                rw = (rw+31)&~31;
                rh = (rh+31)&~31;
                image = new Bitmap(rw,rh,System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
                buffer = new int[rw*rh];
            }
        }
        internal void Draw(Graphics graphics, float k, float w, float h, float rise, float turn)
        {
            double dx = (4+94*rise)*k, dy = (203*rise-122)*k;
            double radians = (13+12*turn)*Math.PI/180;
            double c = Math.Cos(radians)/(.85*k), s = Math.Sin(radians)/(.85*k);
            double xEdge = 431.2*w/480, yEdge = 396.704*h/444;
            EnsureSurface(k);
            Array.Clear(buffer,0,buffer.Length);
            int rw = image.Width, rh = image.Height;
            // Inverse transform of the pixel centre, advanced in 16.16 texel units.
            int du = (int)Math.Round(c*width/240 * 65536), dv = (int)Math.Round(s*height/310 * 65536);
            const ulong half = 0x0080008000800080UL;
            int maxX = (width-1)<<16, maxY = (height-1)<<16;
            for (int y=Math.Max(0,rh-(int)Math.Round(yEdge)); y<rh; y++) {
                double py = y+.5-rh;
                int x = Math.Max(0,rw-(int)Math.Round(xEdge*(1+py/yEdge)));
                double mx = x+.5-rw+dx, my = py+dy;
                int u = (int)(((120+c*mx-s*my)*width/240-.5)*65536);
                int v = (int)(((120+s*mx+c*my)*height/310-.5)*65536);
                for (int j=y*rw+x,end=(y+1)*rw; j<end; j++,u+=du,v+=dv) {
                    if ((uint)u >= (uint)maxX || (uint)v >= (uint)maxY) continue;
                    int a = (v>>16)*width + (u>>16), b = a+width;
                    ulong fx = (uint)(u>>8)&255, fy = (uint)(v>>8)&255;
                    ulong upper = ((texels[a]*(256-fx) + texels[a+1]*fx + half) >> 8) & Channels;
                    ulong lower = ((texels[b]*(256-fx) + texels[b+1]*fx + half) >> 8) & Channels;
                    ulong color = ((upper*(256-fy) + lower*fy + half) >> 8) & Channels;
                    buffer[j] = (int)(color | (color >> 24));
                }
            }
            var data = image.LockBits(new Rectangle(0,0,rw,rh),System.Drawing.Imaging.ImageLockMode.WriteOnly,
                System.Drawing.Imaging.PixelFormat.Format32bppPArgb);
            try { Marshal.Copy(buffer,0,data.Scan0,buffer.Length); }
            finally { image.UnlockBits(data); }
            // Use physical pixels even when the window and the cached bitmap have different DPI.
            graphics.DrawImage(image,new Rectangle(-rw,-rh,rw,rh),0,0,rw,rh,GraphicsUnit.Pixel);
        }
        public void Dispose() { if (image != null) image.Dispose(); image = null; }
    }
    // 07 B: the page opens first, then the character rises through its triangular opening.
    private void PaintFold(Graphics graphics, Size size, RectangleF bounds, double time)
    {
        if (fold == null || bounds.Width < 1 || !graphics.IsVisible(bounds)) return;
        float k = 1.4f * bounds.Width / 480;
        float open = Ease(time,215,840,.34,0,.21);
        float p = (75 + 233 * open) / 308;
        var saved = graphics.Save();
        graphics.TranslateTransform(size.Width,size.Height);
        graphics.InterpolationMode = time < FoldDuration
            ? System.Drawing.Drawing2D.InterpolationMode.Bilinear
            : System.Drawing.Drawing2D.InterpolationMode.HighQualityBilinear;
        graphics.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.Half;
        // Align large moving surfaces to physical pixels for the fast GDI+ path.
        // Preserve subpixel motion at half size and exact geometry at rest.
        float w = bounds.Width*p, h = bounds.Height*p;
        if (time < FoldDuration && bounds.Width > 240) {
            w = (float)Math.Round(w); h = (float)Math.Round(h);
        }
        graphics.DrawImage(fold,-w,-h,w,h);
        if (!failed && face != null && time >= 342 && w > 0 && h > 0) {
            float rise = Ease(time,342,638,.34,0,.21);
            float turn = Ease(time,525,560,.21,.55,.24);
            if (time < FoldDuration && face.Width == 720 && face.Height == 930) {
                if (portrait == null) portrait = new FaceLayer(face);
                portrait.Draw(graphics,k,w,h,rise,turn);
            } else {
                using (var opening = new System.Drawing.Drawing2D.GraphicsPath()) {
                    opening.AddPolygon(new [] { new PointF(-431.2f*w/480,0),new PointF(0,-396.704f*h/444),PointF.Empty });
                    graphics.SetClip(opening,System.Drawing.Drawing2D.CombineMode.Intersect);
                }
                graphics.TranslateTransform((-4-94*rise)*k,(122-203*rise)*k);
                graphics.RotateTransform(-13-12*turn);
                graphics.ScaleTransform(.85f*k,.85f*k);
                graphics.DrawImage(face,-120f,-120f,240f,310f);
            }
        }
        graphics.Restore(saved);
    }
    private void PaintStatus(Graphics graphics, Size size, float scale, double time)
    {
        EnsureFonts(scale);
        RectangleF track = TrackBounds(size,scale);
        PaintFold(graphics,size,FoldBounds(size,scale),time);
        float width = Math.Min(274 * scale,Math.Min(size.Width*.32f,size.Height*.38f));
        float height = width * 136 / 310;
        var logo = new RectangleF(track.Left-4*width/274,track.Top-32*scale-86*width/274-height/2,width,height);
        if (width > 0 && graphics.IsVisible(logo)) {
            if (word != null) {
                var saved = graphics.Save();
                graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBilinear;
                graphics.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.Half;
                graphics.DrawImage(word,logo);
                graphics.Restore(saved);
            } else {
                using (var fallback = new Font("Segoe UI",width*.34f,FontStyle.Bold,GraphicsUnit.Pixel))
                    TextRenderer.DrawText(graphics,"Malo",fallback,Rectangle.Round(logo),ForeColor,TextFormatFlags.NoPadding);
            }
        }
        if (!graphics.IsVisible(new RectangleF(track.X,track.Y,track.Width,62*scale))) return;
        if (!failed && track.Width >= track.Height) {
            var state = graphics.Save();
            graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            using (var shape = new System.Drawing.Drawing2D.GraphicsPath()) {
                shape.AddArc(track.Left, track.Top, track.Height, track.Height, 90, 180);
                shape.AddArc(track.Right - track.Height, track.Top, track.Height, track.Height, 270, 180);
                shape.CloseFigure();
                using (var brush = new SolidBrush(line)) graphics.FillPath(brush, shape);
                graphics.SetClip(shape, System.Drawing.Drawing2D.CombineMode.Intersect);
                using (var brush = new SolidBrush(accent)) graphics.FillRectangle(brush, track.Left, track.Top, (float)(track.Width * progress), track.Height);
            }
            graphics.Restore(state);
        }
        if (track.Width <= 0) return;
        var label = Rectangle.Round(new RectangleF(track.Left,track.Top+20*scale,track.Width,42*scale));
        if (!graphics.IsVisible(label)) return;
        var flags = TextFormatFlags.Left | TextFormatFlags.WordBreak | TextFormatFlags.EndEllipsis
            | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix | TextFormatFlags.PreserveGraphicsClipping | TextFormatFlags.PreserveGraphicsTranslateTransform;
        TextRenderer.DrawText(graphics,status ?? "",statusFont,label,failed ? ForeColor : muted,flags);
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing) {
            progressDisposed = true;
            StopFrames(); progressTimer.Dispose();
            waitTimer.Stop(); waitTimer.Dispose();
            ReleaseArtwork();
            if (statusFont != null) statusFont.Dispose();
        }
        base.Dispose(disposing);
    }
}

internal sealed class MoonReaderApplication : WindowsFormsApplicationBase
{
    private ReaderForm reader;
    private System.Threading.Mutex profileGuard;

    internal MoonReaderApplication()
    {
        IsSingleInstance = true;
        EnableVisualStyles = true;
        ShutdownStyle = ShutdownMode.AfterMainFormCloses;
    }

    protected override bool OnStartup(StartupEventArgs eventArgs)
    {
        bool first;
        profileGuard = new System.Threading.Mutex(true, @"Local\MoonReader.ProfileWriter", out first);
        // VB's single-instance identity changes with the assembly version.
        // Older releases do not own ProfileWriter, so also check their process.
        bool legacyRunning = false;
        using (Process self = Process.GetCurrentProcess())
            foreach (string name in new[] { "Malo", "MoonReader" })
            foreach (Process other in Process.GetProcessesByName(name))
                using (other) {
                    if (other.Id == self.Id) continue;
                    try { if (!other.HasExited) legacyRunning = true; }
                    catch (InvalidOperationException) { }
                }
        if (!first || legacyRunning) {
            if (first) profileGuard.ReleaseMutex();
            profileGuard.Dispose(); profileGuard = null;
            NativeTheme.ShowMessage(null, "light", "Malo 的另一个版本或安装副本正在运行。请先保存并正常关闭它，再打开此版本，避免资料库写入冲突。\n\nAnother Malo instance is running. Save and close it before opening this version.", "Malo", "关闭 / Close");
            return false;
        }
        return base.OnStartup(eventArgs);
    }

    protected override void OnCreateMainForm()
    {
        reader = new ReaderForm(CommandLineArgs);
        MainForm = reader;
    }

    protected override void OnShutdown()
    {
        if (profileGuard != null) { profileGuard.ReleaseMutex(); profileGuard.Dispose(); profileGuard = null; }
        base.OnShutdown();
    }

    protected override void OnStartupNextInstance(StartupNextInstanceEventArgs eventArgs)
    {
        base.OnStartupNextInstance(eventArgs);
        if (reader != null) reader.OpenExternalDocuments(eventArgs.CommandLine);
    }
}

internal sealed partial class ReaderForm : Form
{
    private const int DwmWindowCornerPreference = 33;
    private const int RoundCorners = 2;
    private const string LegacyHost = "moonreader.local";
    // A virtual HTTPS origin served only by WebView2's folder mapping. No listener.
    private const string LocalHost = "127.0.0.83";
    private string workspaceHost;
    private string WorkspaceUrl { get { return "https://" + workspaceHost + "/index.html"; } }
    private WebView2 view;
    private readonly StartupFeedbackPanel startupFeedback;
    private readonly Stopwatch startupClock = Stopwatch.StartNew();
    private bool startupInitializing;
    private bool startupInitializationFailed;
    private bool workspaceConfigured;
    private string startupBootstrapId;
    private readonly JavaScriptSerializer serializer;
    private readonly AiService aiService;
    private readonly HashSet<string> droppedAssetSources = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> openedDocumentPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private readonly LocalLinks localLinks = new LocalLinks();
    private readonly HashSet<string> openedOriginalPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> workspaceRoots = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, FileSystemWatcher> folderWatchers = new Dictionary<string, FileSystemWatcher>(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, System.Threading.CancellationTokenSource> folderScans = new Dictionary<string, System.Threading.CancellationTokenSource>(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, string> disconnectedRootTokens = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, System.Threading.CancellationTokenSource> backgroundRequests = new Dictionary<string, System.Threading.CancellationTokenSource>(StringComparer.Ordinal);
    private readonly System.Threading.SemaphoreSlim backgroundReadSlots = new System.Threading.SemaphoreSlim(2, 2);
    private bool backgroundReadsClosing;
    private CoreWebView2Environment webEnvironment;
    private sealed class PendingDocumentOpen { internal string Path; internal System.Threading.Tasks.Task<NativeSourceTicket> Reservation; }
    private readonly Queue<PendingDocumentOpen> pendingDocuments = new Queue<PendingDocumentOpen>();
    private bool pendingDocumentsDispatching;
    private bool startupReadyPending;
    private bool bridgeReady;
    private bool closeApproved;
    private bool imageLoadLogged;
    private bool fullscreen;
    private Rectangle normalBounds;
    private FormWindowState beforeFullscreen = FormWindowState.Normal;
    private string startupMode = "remember";
    private string theme = "light";
    private string legacyTheme;
    private bool followSystemTheme = true;
    private string locale = "zh-CN";
    private readonly string dataDirectory;
    private readonly string resourceDirectory;
    private readonly string windowSettingsPath;
    private readonly bool activateWindow;
    private readonly bool sourcePagePdfProbe;
    private SaveReceiptLedger saveReceipts;
    private SaveReceiptLedger SaveReceipts { get { return saveReceipts ?? (saveReceipts = new SaveReceiptLedger(Sources.SessionId)); } }
    private int appliedCornerPreference = -1;

    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int command);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    internal ReaderForm(IEnumerable<string> args) : this(args, null, null, true) { }

    // Explicit directories let integration tests use the real form and bridge
    // without reading or changing the user's profile. Normal startup uses defaults.
    internal ReaderForm(IEnumerable<string> args, string profileDirectory, string webDirectory, bool activate)
    {
        dataDirectory = Path.GetFullPath(profileDirectory ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Malo", "Preview"));
        resourceDirectory = Path.GetFullPath(webDirectory ?? Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app"));
        windowSettingsPath = Path.Combine(dataDirectory, "window.json");
        activateWindow = activate;
        sourcePagePdfProbe = profileDirectory != null && webDirectory != null;
        Text = "Malo · Markdown 研究阅读器";
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(480, 360);
        ClientSize = new Size(1440, 900);
        AutoScaleMode = AutoScaleMode.Dpi;
        SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint, true);
        try { theme = Convert.ToInt32(Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1)) == 0 ? "dark" : "light"; } catch { }
        NativeTheme.Apply(this, theme);
        AllowDrop = true;

        serializer = new JavaScriptSerializer();
        sourceCatalog = new NativeSourceCatalog(outputSessionId);
        serializer.MaxJsonLength = 64 * 1024 * 1024;
        aiService = new AiService(dataDirectory);
        LoadGrantedFiles();
        LoadGrantedOriginals();
        LoadDroppedAssetSources();
        try { foreach (string root in serializer.Deserialize<string[]>(File.ReadAllText(Path.Combine(dataDirectory, "workspace-roots.json")))) workspaceRoots.Add(Path.GetFullPath(root)); } catch { }
        FormBorderStyle = FormBorderStyle.None;
        LoadWindowSettings();
        view = new WebView2();
        view.DefaultBackgroundColor = BackColor;
        view.AllowExternalDrop = true;
        view.Dock = DockStyle.Fill;
        Controls.Add(view);
        startupFeedback = new StartupFeedbackPanel(resourceDirectory);
        startupFeedback.Dock = DockStyle.Fill;
        startupFeedback.CloseRequested += delegate { Close(); };
        startupFeedback.RetryRequested += delegate { InitializeReader(this, EventArgs.Empty); };
        Controls.Add(startupFeedback);
        ShowStartupFeedback(null);

        QueuePendingDocument(FirstMarkdownPath(args));
        Shown += InitializeReader;
        DragEnter += HandleDragEnter;
        DragDrop += HandleDrop;
        FormClosed += delegate { aiService.Dispose(); if (outputHost != null) { try { outputHost.Dispose(); } catch (Exception error) { Log("Output cleanup retained: " + error.GetType().Name); } } backgroundReadsClosing = true; foreach (var scan in new List<System.Threading.CancellationTokenSource>(folderScans.Values)) scan.Cancel(); foreach (var read in new List<System.Threading.CancellationTokenSource>(backgroundRequests.Values)) read.Cancel(); if (backgroundRequests.Count == 0) backgroundReadSlots.Dispose(); disconnectedRootTokens.Clear(); foreach (var watcher in folderWatchers.Values) watcher.Dispose(); folderWatchers.Clear(); };
        FormClosing += delegate(object sender, FormClosingEventArgs closingEvent) {
            // Only the picker can be interrupted before the user decides.
            if (savePickerCancellation != null) savePickerCancellation.Cancel();
            if (repairingShellIntegration) { closingEvent.Cancel = true; closeAfterShellIntegration = true; return; }
            if (bridgeReady && !closeApproved) {
                closingEvent.Cancel = true;
                view.CoreWebView2.PostWebMessageAsJson("{\"type\":\"close-request\"}");
                return;
            }
            aiService.CancelAll();
            SaveWindowSettings();
        };
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        // A launcher may supply SW_HIDE in STARTUPINFO. Explicitly show the
        // interactive reader after its initial WinForms show has consumed it.
        BeginInvoke(new Action(RestoreVisibility));
    }

    private void RestoreVisibility()
    {
        if (!activateWindow) return;
        if (IsDisposed || Disposing) return;
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Show();
        ShowWindow(Handle, 5); // SW_SHOW preserves maximized/fullscreen geometry.
        Activate();
        BringToFront();
    }

    protected override bool ShowWithoutActivation { get { return !activateWindow; } }

    protected override CreateParams CreateParams
    {
        get
        {
            CreateParams parameters = base.CreateParams;
            // Borderless WinForms omits these shell capabilities. Keep the custom
            // title bar while letting Windows handle taskbar minimize/restore.
            parameters.Style |= 0x00080000 | 0x00020000;
            if (!fullscreen) parameters.Style |= 0x00010000; // WS_MAXIMIZEBOX
            else parameters.Style &= ~0x00010000;
            return parameters;
        }
    }

    private void LoadGrantedFiles()
    {
        try {
            string path = Path.Combine(dataDirectory, "opened-files.json");
            if (!File.Exists(path)) return;
            string[] paths = serializer.Deserialize<string[]>(File.ReadAllText(path));
            foreach (string item in paths) openedDocumentPaths.Add(DocumentFiles.FullPath(item));
        } catch { openedDocumentPaths.Clear(); Log("Saved file access list could not be loaded; manual opening is required."); }
    }

    private void GrantFile(string path)
    {
        if (!openedDocumentPaths.Add(DocumentFiles.FullPath(path))) return;
        try {
            Directory.CreateDirectory(dataDirectory);
            string target = Path.Combine(dataDirectory, "opened-files.json");
            string temporary = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try {
                File.WriteAllText(temporary, serializer.Serialize(openedDocumentPaths));
                if (File.Exists(target)) File.Replace(temporary, target, null); else File.Move(temporary, target);
            } finally { if (File.Exists(temporary)) File.Delete(temporary); }
        } catch { Log("File access list could not be saved; this session remains usable."); }
    }

    private void LoadDroppedAssetSources()
    {
        try {
            string store = Path.Combine(dataDirectory, "dropped-asset-sources.json");
            if (!File.Exists(store)) return;
            foreach (string path in serializer.Deserialize<string[]>(File.ReadAllText(store)))
                droppedAssetSources.Add(DocumentFiles.FullPath(path));
        } catch { droppedAssetSources.Clear(); }
    }

    private async void ReplyDroppedAssetSources(Guid request, string[] paths)
    {
        try {
            await System.Threading.Tasks.Task.Run(() => {
                for (int index = 0; index < paths.Length; index++) {
                    try {
                        string path = paths[index];
                        paths[index] = null;
                        if (String.IsNullOrEmpty(path) || !Path.IsPathRooted(path) || !File.Exists(path)) continue;
                        string ext = Path.GetExtension(path);
                        if (!ext.Equals(".md", StringComparison.OrdinalIgnoreCase) && !ext.Equals(".markdown", StringComparison.OrdinalIgnoreCase)) continue;
                        DocumentAssets.RejectLinkedResource(path);
                        paths[index] = DocumentFiles.FullPath(path);
                    } catch { paths[index] = null; }
                }
            });
            if (nativeOutputClosing || IsDisposed || !bridgeReady) return;
            var next = new HashSet<string>(droppedAssetSources, StringComparer.OrdinalIgnoreCase);
            next.UnionWith(paths.Where(path => path != null));
            if (next.Count != droppedAssetSources.Count) {
                string store = Path.Combine(dataDirectory, "dropped-asset-sources.json");
                string temporary = store + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try {
                    Directory.CreateDirectory(dataDirectory);
                    File.WriteAllText(temporary, serializer.Serialize(next));
                    if (File.Exists(store)) File.Replace(temporary, store, null); else File.Move(temporary, store);
                    droppedAssetSources.UnionWith(next);
                } catch (IOException) { }
                  catch (UnauthorizedAccessException) { }
                finally { try { if (File.Exists(temporary)) File.Delete(temporary); } catch (IOException) { } }
            }
            view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new {
                type = "dropped-markdown-sources", requestId = request.ToString("D"),
                paths = paths.Select(path => path != null && droppedAssetSources.Contains(path) ? path : null).ToArray()
            }));
        } catch { Log("Dropped image source metadata unavailable."); }
    }

    private void LoadGrantedOriginals()
    {
        try {
            string path = Path.Combine(dataDirectory, "original-files.json");
            if (!File.Exists(path)) return;
            foreach (string item in serializer.Deserialize<string[]>(File.ReadAllText(path)))
                openedOriginalPaths.Add(OriginalFiles.FullPath(item));
        } catch { openedOriginalPaths.Clear(); Log("Saved original access list could not be loaded; manual relinking is required."); }
    }

    private void GrantOriginal(string path)
    {
        string full = OriginalFiles.FullPath(path);
        if (openedOriginalPaths.Contains(full)) return;
        var next = new HashSet<string>(openedOriginalPaths, StringComparer.OrdinalIgnoreCase) { full };
        Directory.CreateDirectory(dataDirectory);
        string target = Path.Combine(dataDirectory, "original-files.json");
        string temporary = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try {
            File.WriteAllText(temporary, serializer.Serialize(next));
            if (File.Exists(target)) File.Replace(temporary, target, null); else File.Move(temporary, target);
            openedOriginalPaths.Add(full);
        } finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    private void LoadWindowSettings()
    {
        try
        {
            if (!File.Exists(windowSettingsPath)) return;
            Dictionary<string, object> data = serializer.Deserialize<Dictionary<string, object>>(File.ReadAllText(windowSettingsPath));
            startupMode = Convert.ToString(data["startup"]);
            string storedTheme = data.ContainsKey("theme") ? Convert.ToString(data["theme"]) : theme;
            legacyTheme = data.ContainsKey("legacyTheme") ? Convert.ToString(data["legacyTheme"]) :
                (storedTheme == "paper" || storedTheme == "ink" ? storedTheme : null);
            followSystemTheme = data.ContainsKey("followSystemTheme") ? Convert.ToBoolean(data["followSystemTheme"]) : !data.ContainsKey("theme");
            if (!followSystemTheme) theme = NativeTheme.Normalize(storedTheme);
            ApplyLocale(data.ContainsKey("locale") ? Convert.ToString(data["locale"]) : "zh-CN");
            Rectangle saved = new Rectangle(Convert.ToInt32(data["x"]), Convert.ToInt32(data["y"]), Math.Max(MinimumSize.Width, Convert.ToInt32(data["width"])), Math.Max(MinimumSize.Height, Convert.ToInt32(data["height"])));
            Rectangle area = Screen.FromRectangle(saved).WorkingArea;
            saved.Width = Math.Min(saved.Width, area.Width); saved.Height = Math.Min(saved.Height, area.Height);
            saved.X = Math.Max(area.Left, Math.Min(saved.X, area.Right - saved.Width)); saved.Y = Math.Max(area.Top, Math.Min(saved.Y, area.Bottom - saved.Height));
            if (startupMode == "remember") { StartPosition = FormStartPosition.Manual; Bounds = saved; }
            normalBounds = Bounds;
            if (startupMode == "remember" && Convert.ToBoolean(data["maximized"])) WindowState = FormWindowState.Maximized;
            if (startupMode == "fullscreen" || (startupMode == "remember" && Convert.ToBoolean(data["fullscreen"]))) SetFullscreen(true);
            ApplyTheme(theme);
        }
        catch { /* Keep a usable default window if settings are damaged. */ }
    }

    private void SaveWindowSettings()
    {
        try
        {
            Rectangle bounds = fullscreen ? normalBounds : WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            Directory.CreateDirectory(Path.GetDirectoryName(windowSettingsPath));
            File.WriteAllText(windowSettingsPath, serializer.Serialize(new { startup = startupMode, theme, legacyTheme, followSystemTheme, locale, x = bounds.X, y = bounds.Y, width = bounds.Width, height = bounds.Height, maximized = fullscreen ? beforeFullscreen == FormWindowState.Maximized : WindowState == FormWindowState.Maximized, fullscreen }));
        }
        catch { }
    }

    private string L(string simplified, string english, string traditional)
    {
        return locale == "en" ? english : locale == "zh-TW" ? traditional : simplified;
    }

    private void ApplyLocale(string value)
    {
        locale = value == "en" || value == "zh-TW" ? value : "zh-CN";
        Text = L("Malo · Markdown 研究阅读器", "Malo · Markdown reader", "Malo · Markdown 研究閱讀器");
    }

    private void ApplyTheme(string value)
    {
        theme = NativeTheme.Normalize(value);
        NativeTheme.Apply(this, theme);
        if (view != null) {
            view.DefaultBackgroundColor = BackColor;
            if (view.CoreWebView2 != null) view.CoreWebView2.Profile.PreferredColorScheme = followSystemTheme
                ? CoreWebView2PreferredColorScheme.Auto
                : NativeTheme.IsDark(theme) ? CoreWebView2PreferredColorScheme.Dark : CoreWebView2PreferredColorScheme.Light;
        }
        if (startupFeedback != null) startupFeedback.SetTheme(theme);
    }

    protected override void OnResize(EventArgs e)
    {
        UpdateCornerPreference();
        ClearSnapCaption();
        base.OnResize(e);
        if (!nativeSizeMove) SendWindowState();
    }

    private void SetFullscreen(bool enabled)
    {
        if (fullscreen == enabled) return;
        if (enabled)
        {
            beforeFullscreen = WindowState == FormWindowState.Minimized ? FormWindowState.Normal : WindowState;
            normalBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            Rectangle screen = Screen.FromControl(this).Bounds;
            WindowState = FormWindowState.Normal; fullscreen = true; UpdateStyles(); ApplySnapFrame(); Bounds = screen;
            ClearSnapCaption(); SendWindowState();
        }
        else
        {
            fullscreen = false; UpdateStyles(); ApplySnapFrame(); Bounds = normalBounds; WindowState = beforeFullscreen;
            SendWindowState();
        }
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x007E && startupFeedback != null && !startupFeedback.IsDisposed)
            startupFeedback.DisplayModeChanged(); // WM_DISPLAYCHANGE can change Hz on the same monitor.
        if (HandleSnapMessage(ref m)) return;
        const int WM_NCHITTEST = 0x84;
        const int WM_GETMINMAXINFO = 0x24;
        if (m.Msg == WM_GETMINMAXINFO && !fullscreen)
        {
            base.WndProc(ref m);
            MinMaxInfo info = (MinMaxInfo)Marshal.PtrToStructure(m.LParam, typeof(MinMaxInfo));
            Screen screen = Screen.FromHandle(Handle); Rectangle work = screen.WorkingArea;
            info.MaxPosition = new Point(work.Left - screen.Bounds.Left, work.Top - screen.Bounds.Top); info.MaxSize = work.Size;
            Marshal.StructureToPtr(info, m.LParam, false); return;
        }
        base.WndProc(ref m);
        if (m.Msg == WM_NCHITTEST && !fullscreen && WindowState == FormWindowState.Normal)
        {
            Point p = PointToClient(new Point(unchecked((short)m.LParam.ToInt64()), unchecked((short)(m.LParam.ToInt64() >> 16))));
            m.Result = new IntPtr(ResizeHit(p));
        }
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct MinMaxInfo { public Point Reserved; public Size MaxSize; public Point MaxPosition; public Size MinTrackSize; public Size MaxTrackSize; }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        ApplySnapFrame();
        appliedCornerPreference = -1;
        UpdateCornerPreference();
        NativeTheme.ApplyCaption(Handle, theme);
    }

    private void UpdateCornerPreference()
    {
        int value = fullscreen || WindowState == FormWindowState.Maximized ? 1 : RoundCorners;
        if (!IsHandleCreated || appliedCornerPreference == value) return;
        try
        {
            if (DwmSetWindowAttribute(Handle, DwmWindowCornerPreference, ref value, sizeof(int)) == 0)
                appliedCornerPreference = value;
        }
        catch { }
    }

    private string SelectWebProfile()
    {
        // IndexedDB and localStorage are bound to both the profile and the origin.
        // Use the same choice for both executable names. Even an empty existing
        // directory pins its original origin across interrupted first starts.
        string legacy = Path.Combine(dataDirectory, "WebView2");
        string local = Path.Combine(dataDirectory, "WebView2-Local");
        Directory.CreateDirectory(dataDirectory);
        var entries = Directory.GetFileSystemEntries(dataDirectory);
        bool hasLegacy = entries.Contains(legacy, StringComparer.OrdinalIgnoreCase);
        bool hasLocal = entries.Contains(local, StringComparer.OrdinalIgnoreCase);
        if (hasLegacy && hasLocal)
            throw new IOException(L("检测到两份资料目录，请保留两份并核对后重试。",
                "Two library profiles found. Keep both and check them before retrying.",
                "偵測到兩份資料目錄，請保留兩份並核對後重試。"));
        // Never mask a missing profile with a blank library if recovery data,
        // a renamed profile or existing document grants remain. Logs, window
        // settings and lock files can already exist on the very first launch.
        if (!hasLegacy && !hasLocal && entries.Any(HasLibraryState))
            throw new IOException(L("发现已有资料，但未找到对应的阅读环境。请核对资料目录后重试。",
                "Saved data has no matching browser profile. Check the data folder before retrying.",
                "發現已有資料，但未找到對應的閱讀環境。請核對資料目錄後重試。"));
        string selected = hasLegacy ? legacy : local;
        if ((hasLegacy || hasLocal) && (File.GetAttributes(selected) &
            (FileAttributes.Directory | FileAttributes.ReparsePoint)) != FileAttributes.Directory)
            throw new IOException(L("资料目录无效或指向其他位置，已停止加载。",
                "Invalid or linked library folder. Loading stopped.", "資料目錄無效或指向其他位置，已停止載入。"));
        string host = hasLegacy ? LegacyHost : LocalHost;
        if (workspaceHost != null && workspaceHost != host)
            throw new IOException(L("资料目录已改变，请重新启动。", "Library folder changed. Restart Malo.", "資料目錄已改變，請重新啟動。"));
        workspaceHost = host;
        return selected;
    }

    private static bool HasLibraryState(string path)
    {
        string name = Path.GetFileName(path);
        return name.StartsWith("WebView2", StringComparison.OrdinalIgnoreCase)
            || (File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0
            || name.Equals("opened-files.json", StringComparison.OrdinalIgnoreCase)
            || name.Equals("original-files.json", StringComparison.OrdinalIgnoreCase)
            || name.Equals("workspace-roots.json", StringComparison.OrdinalIgnoreCase)
            || name.Equals("dropped-asset-sources.json", StringComparison.OrdinalIgnoreCase);
    }

    private async void InitializeReader(object sender, EventArgs e)
    {
        if (startupInitializing || IsDisposed || Disposing) return;
        startupInitializing = true;
        ShowStartupFeedback(null);
        StartupMark("initialize-start");
        try
        {
            string webRoot = resourceDirectory;
            if (!File.Exists(Path.Combine(webRoot, "index.html")))
                throw new FileNotFoundException(L("应用资源不完整，请重新安装 Malo。", "Application files are missing. Please reinstall Malo.", "應用程式資源不完整，請重新安裝 Malo。"), Path.Combine(webRoot, "index.html"));

            if (startupInitializationFailed && !workspaceConfigured) {
                Controls.Remove(view); view.Dispose();
                startupBootstrapId = null;
                view = new WebView2 { DefaultBackgroundColor = BackColor, AllowExternalDrop = true, Dock = DockStyle.Fill };
                Controls.Add(view); startupFeedback.BringToFront();
            }
            if (workspaceConfigured && view.CoreWebView2 != null) {
                bridgeReady = false;
                startupReadyPending = false;
                await SetStartupBootstrap();
                if (IsDisposed || Disposing || view.IsDisposed) return;
                view.CoreWebView2.Navigate(WorkspaceUrl);
                return;
            }
            string userData = SelectWebProfile();
            var options = new CoreWebView2EnvironmentOptions { ExclusiveUserDataFolderAccess = true };
            var creatingEnvironment = CoreWebView2Environment.CreateAsync(null, userData, options);
            // Compile the first bridge callbacks during process creation, before
            // the paper moves. No messages are sent and no handlers run here.
            System.Runtime.CompilerServices.RuntimeHelpers.PrepareDelegate(new EventHandler<CoreWebView2WebMessageReceivedEventArgs>(HandleWebMessage));
            System.Runtime.CompilerServices.RuntimeHelpers.PrepareDelegate(new Action<string,string,List<string>>(DispatchWebMessage));
            System.Runtime.CompilerServices.RuntimeHelpers.PrepareDelegate(new Action<string>(HandleSourceRequest));
            webEnvironment = await creatingEnvironment;
            if (IsDisposed || Disposing || view.IsDisposed) return;
            // Older installed hosts could already be using a redirected legacy
            // profile. Never attach the new origin to a redirected data folder.
            if ((workspaceHost == LocalHost || Program.IsIsolatedCopy) &&
                !String.Equals(webEnvironment.UserDataFolder.TrimEnd(Path.DirectorySeparatorChar), userData, StringComparison.OrdinalIgnoreCase))
                throw new IOException(L("资料目录被重定向，已停止加载。", "Library profile redirected. Loading stopped.", "資料目錄被重新導向，已停止載入。"));
            Log("WebView2 environment ready.");
            StartupMark("environment");
            await InitializeReaderControl();
            if (IsDisposed || Disposing || view.IsDisposed) return;
            ApplyTheme(theme);
            Log("WebView2 control ready.");
            StartupMark("control");
            startupFeedback.SetStage(2, L("正在准备阅读界面…", "Preparing the reading workspace…", "正在準備閱讀介面…"));
            view.CoreWebView2.SetVirtualHostNameToFolderMapping(
                workspaceHost,
                webRoot,
                CoreWebView2HostResourceAccessKind.DenyCors);
            view.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
            view.CoreWebView2.Settings.IsNonClientRegionSupportEnabled = true;
            ConfigureBrowserCommands(view, true);
            view.CoreWebView2.Settings.AreDevToolsEnabled = false;
            view.CoreWebView2.Settings.IsStatusBarEnabled = false;
            view.CoreWebView2.Settings.IsBuiltInErrorPageEnabled = true;
            view.CoreWebView2.Settings.IsZoomControlEnabled = false;
            view.CoreWebView2.Settings.IsPinchZoomEnabled = false;
            view.ZoomFactor = 1.0;
            view.CoreWebView2.WebMessageReceived += HandleWebMessage;
            view.CoreWebView2.AddWebResourceRequestedFilter("https://moon-file.local/*", CoreWebView2WebResourceContext.Image);
            view.CoreWebView2.WebResourceRequested += HandleAssetRequest;
            view.CoreWebView2.NavigationStarting += HandleNavigationStarting;
            view.CoreWebView2.NewWindowRequested += HandleNewWindow;
            view.CoreWebView2.NavigationCompleted += HandleNavigationCompleted;
            workspaceConfigured = true;
            PrepareFirstRaster(view.CoreWebView2);
            await SetStartupBootstrap();
            if (IsDisposed || Disposing || view.IsDisposed) return;
            view.Source = new Uri(WorkspaceUrl);
            Log("Reader navigation requested.");
        }
        catch (Exception error)
        {
            if (IsDisposed || Disposing || view.IsDisposed) return;
            startupInitializationFailed = true;
            ShowStartupFeedback(L("Malo 无法启动。", "Malo could not start.", "Malo 無法啟動。") + "\r\n" + error.Message);
            StartupMark("error");
        }
        finally { startupInitializing = false; }
    }

    // Run once in the new control's initial blank document, behind the native
    // panel. Never queue this with the reader's document-created scripts or
    // make navigation, readiness, or the first user action wait for it.
    private async void PrepareFirstRaster(CoreWebView2 core)
    {
        try {
            if (!startupFeedback.Visible || core.Source != "about:blank") return;
            using (var script = typeof(ReaderForm).Assembly.GetManifestResourceStream("Malo.StartupRaster.js")) {
                if (script == null) return;
                string source;
                using (var reader = new StreamReader(script)) source = reader.ReadToEnd();
                await core.ExecuteScriptAsync("(" + source + ")(" + startupFeedback.RemainingEntranceMs + ")");
            }
        }
        catch (InvalidOperationException) { } // The view may already have closed.
        catch (COMException) { } // An intervening navigation can discard the initial document.
        catch (OperationCanceledException) { }
        catch (IOException) { }
    }

    private async System.Threading.Tasks.Task InitializeReaderControl()
    {
        // The previous WebView2 process may still be releasing the exclusive
        // profile after an abrupt exit. Never switch profiles or relax the lock.
        const int busy = unchecked((int)0x800700AA); // HRESULT_FROM_WIN32(ERROR_BUSY)
        const int retryWindowMs = 8500;
        var elapsed = System.Diagnostics.Stopwatch.StartNew();
        for (int delay = 125; ; delay = Math.Min(delay * 2, 500)) {
            if (IsDisposed || Disposing || view.IsDisposed) return;
            try {
                await view.EnsureCoreWebView2Async(webEnvironment);
                return;
            } catch (COMException error) {
                if (error.ErrorCode != busy || elapsed.ElapsedMilliseconds + delay > retryWindowMs ||
                    view.CoreWebView2 != null) throw;
            }
            StartupMark("profile-busy");
            await System.Threading.Tasks.Task.Delay(delay);
        }
    }

    private async System.Threading.Tasks.Task SetStartupBootstrap()
    {
        if (IsDisposed || Disposing || view.IsDisposed) return;
        if (startupBootstrapId != null) view.CoreWebView2.RemoveScriptToExecuteOnDocumentCreated(startupBootstrapId);
        startupBootstrapId = await view.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync("window.__maloNativeStartup=" + serializer.Serialize(new { host = true, theme = theme, locale = locale, pending = true, progress = startupFeedback.HandoffProgress, originMs = startupFeedback.HandoffOriginMs, nativeEntrance = startupFeedback.Visible && startupFeedback.RemainingEntranceMs > 0 }) + ";");
    }

    private void StartupMark(string stage) { Log("Startup stage " + stage + " " + startupClock.ElapsedMilliseconds + "ms."); }
    private void ShowStartupFeedback(string error)
    {
        if (IsDisposed || Disposing || startupFeedback.IsDisposed) return;
        startupFeedback.SetTheme(theme);
        startupFeedback.SetLabels(L("重试", "Retry", "重試"), L("关闭窗口", "Close window", "關閉視窗"),
            L("继续等待", "Keep waiting", "繼續等待"), L("停止并关闭", "Stop and close", "停止並關閉"));
        startupFeedback.SetStage(1, error ?? L("正在启动阅读环境…", "Starting the reading environment…", "正在啟動閱讀環境…"));
        startupFeedback.SetError(error != null);
        startupFeedback.Show(); startupFeedback.BringToFront();
    }

    private void HandleWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (IsDisposed || Disposing || view.IsDisposed) return;
        try
        {
            string message = e.TryGetWebMessageAsString();
            string source = e.Source;
            Uri trustedSource;
            if (!Uri.TryCreate(source, UriKind.Absolute, out trustedSource) || !IsWorkspacePage(trustedSource)) return;
            List<string> paths = null;
            bool markdownDrop = message.StartsWith("dropped-markdown-sources:", StringComparison.Ordinal);
            if (markdownDrop || message == "drop-files") {
                paths = new List<string>();
                foreach (object item in e.AdditionalObjects) {
                    if (markdownDrop && paths.Count == 64) { paths.Clear(); break; }
                    var file = item as CoreWebView2File;
                    if (markdownDrop) {
                        try { paths.Add(file == null ? null : file.Path); } catch { paths.Add(null); }
                    } else if (file != null) paths.Add(file.Path);
                }
            }
            // A WinForms modal loop must start after the WebView2 callback returns.
            // Copy the native event data here and preserve command order on the UI thread.
            BeginInvoke((Action)(() => DispatchWebMessage(message, source, paths)));
        } catch (Exception error) { Log("Bridge message rejected: " + error.GetType().Name); }
    }

    private void DispatchWebMessage(string message, string source, List<string> paths)
    {
        if (IsDisposed || Disposing || view.IsDisposed) return;
        try {
            if (message == "startup-library" || message == "startup-document")
            {
                if (startupFeedback.Visible) {
                    if (message == "startup-library") startupFeedback.SetStage(3, L("正在读取资料库…", "Loading your library…", "正在讀取資料庫…"));
                    else startupFeedback.SetStage(4, L("正在准备工作区…", "Preparing your workspace…", "正在準備工作區…"));
                }
                return;
            }
            if (message == "startup-shell-ready" || message == "startup-complete")
            {
                // Give WinForms a default child without tabbing through every
                // offscreen WebView block when an inactive window first receives focus.
                if (startupFeedback.Visible && (ActiveControl == null || startupFeedback.Contains(ActiveControl)))
                    ActiveControl = view;
                startupFeedback.Hide();
                StartupMark(message == "startup-shell-ready" ? "shell-frame-ready" : "complete");
                return;
            }
            if (message == "recover-file-copy")
            {
                RecoverFileCopy();
            }
            else if (message.StartsWith("caption-region:")) UpdateSnapCaption(message.Substring(15));
            else if (message.StartsWith("resize-window:", StringComparison.Ordinal)) BeginEdgeResize(message.Substring(14), source);
            else if (message == "window-state") SendWindowState(true);
            else if (message.StartsWith("update:")) HandleUpdateRequest(message.Substring(7));
            else if (message.StartsWith("ai:")) HandleAiRequest(message.Substring(3));
            else if (message.StartsWith("output:")) HandleOutputRequest(message.Substring(7));
            else if (message.StartsWith("source:")) HandleSourceRequest(message.Substring(7));
            else if (message.StartsWith("shell-integration:")) HandleShellIntegrationRequest(message.Substring(18));
            else if (message.StartsWith("file:"))
            {
                HandleFileRequest(message.Substring(5));
            }
            else if (message.StartsWith("dropped-markdown-sources:", StringComparison.Ordinal))
            {
                Guid request;
                if (Guid.TryParseExact(message.Substring("dropped-markdown-sources:".Length), "D", out request) && !nativeOutputClosing) {
                    ReplyDroppedAssetSources(request, paths.ToArray());
                }
            }
            else if (message == "drop-files")
            {
                ReceivePaths(paths);
            }
            else if (message == "ready")
            {
                bridgeReady = true;
                Log("Reader interface ready.");
                // The controls may have requested the initial window state
                // before restoration finished and the bridge became ready.
                SendWindowState(true);
                startupReadyPending = true;
                SendPendingDocument();
            }
            else if (message != null && message.StartsWith("retry-import:", StringComparison.Ordinal))
            {
                RetryFailedImport(message.Substring("retry-import:".Length));
            }
            else if (message != null && message.StartsWith("finish-import:", StringComparison.Ordinal))
            {
                retryImports.Remove(message.Substring("finish-import:".Length));
            }
            else if (message == "pick-documents")
            {
                PickDocuments();
            }
            else if (message == "minimize-window") WindowState = FormWindowState.Minimized;
            else if (message == "maximize-window") ToggleMaximize();
            else if (message == "close-window") Close();
            else if (message == "close-approved") ApproveCloseAfterOutput();
            else if (message == "toggle-fullscreen") SetFullscreen(!fullscreen);
            else if (message == "exit-fullscreen") SetFullscreen(false);
            else if (message.StartsWith("startup:")) {
                string mode = message.Substring(8);
                if (mode != startupMode && (mode == "window" || mode == "remember" || mode == "fullscreen")) {
                    startupMode = mode;
                    SaveWindowSettings();
                }
            }
            else if (message.StartsWith("locale:")) {
                string next = message.Substring(7);
                if (next != locale) { ApplyLocale(next); SaveWindowSettings(); }
            }
            else if (message.StartsWith("theme:")) {
                bool automatic = message.StartsWith("theme:system-", StringComparison.Ordinal);
                string next = NativeTheme.Normalize(message.Substring(automatic ? 13 : 6));
                if (automatic != followSystemTheme || next != theme) {
                    followSystemTheme = automatic;
                    ApplyTheme(next);
                    SaveWindowSettings();
                }
            }
        }
        catch (Exception error) {
            Log("Bridge dispatch failed: " + error.GetType().Name + " (" + error.HResult + ").");
            if (!IsDisposed && !Disposing)
                NativeTheme.ShowMessage(this, theme, L("操作未完成，请重试。", "The action could not complete. Please retry.", "操作未完成，請重試。"), "Malo", L("关闭", "Close", "關閉"));
        }
    }

    private void HandleUpdateRequest(string json) {
        LocalUpdates.Request request;
        try { request = serializer.Deserialize<LocalUpdates.Request>(json); } catch { return; }
        if (request == null || IsDisposed || view.CoreWebView2 == null) return;
        var response = LocalUpdates.Reject(request);
        if (response != null) view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(response));
    }

    private bool checkingShellIntegration;
    private bool repairingShellIntegration;
    private bool closeAfterShellIntegration;
    private sealed class ShellIntegrationRequest { public string requestId { get; set; } public string operation { get; set; } }
    private async void HandleShellIntegrationRequest(string json) {
        ShellIntegrationRequest request;
        try { request = serializer.Deserialize<ShellIntegrationRequest>(json); } catch { return; }
        if (request == null || String.IsNullOrEmpty(request.requestId) || request.requestId.Length > 100 || (request.operation != "check" && request.operation != "repair" && request.operation != "settings")) return;
        if (IsDisposed || Disposing) return;
        if (Program.IsIsolatedCopy && request.operation == "repair") { SendShellIntegrationResult(request.requestId, null, "not-installed"); return; }
        if (checkingShellIntegration) { SendShellIntegrationResult(request.requestId, null, "busy"); return; }
        checkingShellIntegration = true;
        repairingShellIntegration = request.operation == "repair";
        try {
            if (request.operation == "settings") ShellIntegration.OpenSettings();
            IntegrationStatus result = await System.Threading.Tasks.Task.Run(() => request.operation == "repair" ? ShellIntegration.Repair() : ShellIntegration.Check());
            SendShellIntegrationResult(request.requestId, result, null);
        } catch (Exception error) { SendShellIntegrationResult(request.requestId, null, ShellIntegration.SafeError(error)); }
        finally {
            checkingShellIntegration = false; repairingShellIntegration = false;
            if (closeAfterShellIntegration && !IsDisposed && !Disposing) { closeAfterShellIntegration = false; BeginInvoke(new Action(Close)); }
        }
    }
    private void SendShellIntegrationResult(string requestId, IntegrationStatus result, string error) {
        if (IsDisposed || Disposing || view.IsDisposed || view.Disposing) return;
        try {
            if (view.CoreWebView2 != null)
                view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new { type = "shell-integration-result", requestId, result, error }));
        } catch (ObjectDisposedException) { }
          catch (InvalidOperationException) { }
    }

    private sealed class AiRequest
    {
        public string requestId { get; set; }
        public string operation { get; set; }
        public string targetRequestId { get; set; }
        public string png { get; set; }
        public bool tryUnknown { get; set; }
        public AiDocumentImageInput documentImageInput { get; set; }
        public AiServiceConfig config { get; set; }
        public string key { get; set; }
        public string action { get; set; }
        public string scope { get; set; }
        public string instruction { get; set; }
        public bool stream { get; set; }
        public bool compact { get; set; }
        public bool connectionTest { get; set; }
        public string endpoint { get; set; }
        public string text { get; set; }
    }

    private async void HandleAiRequest(string json)
    {
        AiRequest request;
        try
        {
            if (json.Length > AiService.DocumentImageEnvelopeLimit) return;
            request = new JavaScriptSerializer { MaxJsonLength = AiService.DocumentImageEnvelopeLimit, RecursionLimit = 8 }.Deserialize<AiRequest>(json);
            if (request == null || !AiService.ValidRequestId(request.requestId)) return;
            int maximum = request.operation=="request" && request.scope=="document" && request.documentImageInput!=null
                ? AiService.DocumentImageEnvelopeLimit : request.operation=="image"?AiService.ImageEnvelopeLimit:800000;
            if (json.Length > maximum) return;
        }
        catch { return; }
        object result = null;
        string error = null;
        try
        {
            switch (request.operation)
            {
                case "status": result = aiService.GetStatus(); break;
                case "image": result = await aiService.RequestImageAsync(request.requestId,request.config,request.text,request.png,request.tryUnknown); break;
                case "models": result = await aiService.ModelsAsync(request.requestId, request.config, request.key, request.connectionTest); break;
                case "configure": aiService.Configure(request.config, request.key); result = true; break;
                case "store-profile": aiService.Configure(request.config, request.key, false); result = true; break;
                case "clear": aiService.Clear(request.endpoint); result = true; break;
                case "request":
                    result = await aiService.RequestAsync(request.requestId, request.action, request.text, request.instruction, request.scope,
                        () => PostAiResponseStarted(request.requestId), request.stream ? new Action<string>(text => PostAiResponseStarted(request.requestId,text)) : null, request.documentImageInput,request.compact);
                    break;
                case "cancel": aiService.Cancel(request.targetRequestId); return;
                default: throw new AiServiceError("request-invalid");
            }
        }
        catch (AiServiceError failure) { error = failure.Code; }
        catch { error = "transport-failed"; }
        if (IsDisposed || Disposing || view.IsDisposed || view.CoreWebView2 == null) return;
        try { view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new { type = "ai-result", requestId = request.requestId, ok = error == null, result = result, error = error == null ? null : new { code = error } })); }
        catch (InvalidOperationException) { }
    }

    private void PostAiResponseStarted(string requestId, string text = null)
    {
        try
        {
            BeginInvoke(new Action(() => {
                if (IsDisposed || Disposing || view.IsDisposed || view.Disposing || view.CoreWebView2 == null) return;
                try { view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new { type = text == null ? "ai-response-started" : "ai-text-delta", requestId, text })); }
                catch (InvalidOperationException) { }
            }));
        }
        catch (InvalidOperationException) { /* The reader is closing. */ }
    }

    private sealed class SourceWriteContext
    {
        public string ownerId { get; set; }
        public string hostSessionId { get; set; }
        public string frontendEpoch { get; set; }
        public bool allowRootChange { get; set; }
    }
    private sealed class HistoricalSaveIdentity
    {
        public string originalRequestId { get; set; }
        public string hostSessionId { get; set; }
        public string frontendEpoch { get; set; }
        public string ownerId { get; set; }
    }
    private sealed class FileRequest
    {
        public string requestId { get; set; }
        public string operation { get; set; }
        public string path { get; set; }
        public string content { get; set; }
        public string encoding { get; set; }
        public string expectedVersion { get; set; }
        public bool background { get; set; }
        public string imageBase64 { get; set; }
        public string[] imagePaths { get; set; }
        public string readOnlyAssetSource { get; set; }
        public string link { get; set; }
        public string sourcePath { get; set; }
        public string[] links { get; set; }
        public string spaceCursor { get; set; }
        public string action { get; set; }
        public bool absoluteLink { get; set; }
        public string name { get; set; }
        public string paper { get; set; }
        public double margin { get; set; }
        public bool landscape { get; set; }
        public string pdfLayout { get; set; }
        public double sourcePageWidthPt { get; set; }
        public double sourcePageHeightPt { get; set; }
        public string[] occupiedPaths { get; set; }
        public string targetRequestId { get; set; }
        public HistoricalSaveIdentity previousSave { get; set; }
        public string submittedDigest { get; set; }
        public bool acknowledge { get; set; }
        public string restoreToken { get; set; }
        public SourceWriteContext source { get; set; }
    }
    private void PersistRoots(HashSet<string> roots) {
        Directory.CreateDirectory(dataDirectory);
        string target = Path.Combine(dataDirectory, "workspace-roots.json"), temporary = target + ".tmp";
        try {
            File.WriteAllText(temporary, serializer.Serialize(roots));
            if (File.Exists(target)) File.Replace(temporary, target, null); else File.Move(temporary, target);
        } finally { try { if (File.Exists(temporary)) File.Delete(temporary); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
    }
    private void GrantRoot(string path) {
        string root = Path.GetFullPath(path);
        if (!workspaceRoots.Contains(root)) {
            var next = new HashSet<string>(workspaceRoots, StringComparer.OrdinalIgnoreCase) { root };
            PersistRoots(next);
            workspaceRoots.Add(root);
        }
        disconnectedRootTokens.Remove(root);
    }
    private string DisconnectRoot(string root) {
        if (!workspaceRoots.Contains(root)) throw new DocumentFileError("not-opened", "Add this folder first.");
        var next = new HashSet<string>(workspaceRoots, StringComparer.OrdinalIgnoreCase);
        next.Remove(root);
        PersistRoots(next);
        workspaceRoots.Remove(root);
        foreach (string entry in spaceScopes.Keys.Where(path => SpaceReader.Inside(path, root)).ToArray()) ClearSpaceScope(entry);
        System.Threading.CancellationTokenSource scan;
        if (folderScans.TryGetValue(root, out scan)) scan.Cancel();
        FileSystemWatcher watcher;
        if (folderWatchers.TryGetValue(root, out watcher)) { try { watcher.Dispose(); } catch (IOException) { } folderWatchers.Remove(root); }
        string token = Guid.NewGuid().ToString("N");
        disconnectedRootTokens[root] = token;
        return token;
    }
    private bool InWorkspace(string path) {
        path = Path.GetFullPath(path);
        foreach (string root in workspaceRoots) {
            if (!path.StartsWith(root.TrimEnd('\\', '/') + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) continue;
            string check = path;
            while (!String.Equals(check.TrimEnd('\\'), root.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) {
                if ((File.Exists(check) || Directory.Exists(check)) && (File.GetAttributes(check) & FileAttributes.ReparsePoint) != 0) return false;
                check = Path.GetDirectoryName(check); if (check == null) return false;
            }
            return true;
        }
        return false;
    }
    private void WatchRoot(string root) {
        if (folderWatchers.ContainsKey(root)) return;
        try {
            var watcher = new FileSystemWatcher(root) { IncludeSubdirectories = true, NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite };
            FileSystemEventHandler changed = (sender, args) => NotifyFolder(root, "folder-changed");
            watcher.Created += changed; watcher.Deleted += changed; watcher.Changed += changed;
            watcher.Renamed += (sender, args) => NotifyFolder(root, "folder-changed");
            watcher.Error += (sender, args) => NotifyFolder(root, "folder-watch-error");
            folderWatchers[root] = watcher; watcher.EnableRaisingEvents = true;
        } catch { NotifyFolder(root, "folder-watch-error"); }
    }
    private void NotifyFolder(string root, string type) {
        if (IsDisposed || !IsHandleCreated) return;
        try { BeginInvoke((Action)(() => { if (!IsDisposed && bridgeReady) view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new { type = type, root = root })); })); } catch { }
    }
    internal sealed class FolderEntry { public string name { get; set; } public string filePath { get; set; } }
    internal sealed class FolderIndex { public string root { get; set; } public FolderEntry[] documents { get; set; } public string[] skipped { get; set; } public int hidden { get; set; } public bool complete { get; set; } }
    internal static FolderIndex IndexFolder(string root, System.Threading.CancellationToken cancel, Action<FolderEntry[]> progress) {
        root = Path.GetFullPath(root);
        if ((File.GetAttributes(root) & FileAttributes.Directory) == 0) throw new DirectoryNotFoundException(root);
        var entries = new List<FolderEntry>(); var batch = new List<FolderEntry>(); var skipped = new List<string>(); int hidden = 0;
        var pending = new Stack<string>(); pending.Push(root);
        while (pending.Count > 0) {
            cancel.ThrowIfCancellationRequested(); string directory = pending.Pop();
            try {
                foreach (string child in Directory.EnumerateDirectories(directory)) {
                    cancel.ThrowIfCancellationRequested();
                    if ((File.GetAttributes(child) & FileAttributes.ReparsePoint) == 0) pending.Push(child);
                }
                foreach (string path in Directory.EnumerateFiles(directory)) {
                    cancel.ThrowIfCancellationRequested();
                    if (!IsMarkdownPath(path)) { hidden++; continue; }
                    if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) { skipped.Add(path); continue; }
                    var entry = new FolderEntry { name = Path.GetFileName(path), filePath = path }; entries.Add(entry); batch.Add(entry);
                    if (batch.Count >= 200) { if (progress != null) progress(batch.ToArray()); batch.Clear(); }
                }
            } catch (UnauthorizedAccessException) { skipped.Add(directory); }
              catch (IOException) { skipped.Add(directory); }
        }
        if (batch.Count > 0 && progress != null) progress(batch.ToArray());
        return new FolderIndex { root = root, documents = entries.ToArray(), skipped = skipped.ToArray(), hidden = hidden, complete = skipped.Count == 0 };
    }
    // A retry refers only to an earlier native receipt. No file paths from
    // web content are accepted. Discard the receipt before redispatch.
    private readonly Dictionary<string, string[]> retryImports = new Dictionary<string, string[]>();
    private void RetryFailedImport(string batchId) {
        if (nativeOutputClosing || IsDisposed || !bridgeReady) return;
        string[] paths;
        if (!retryImports.TryGetValue(batchId, out paths)) {
            NativeTheme.ShowMessage(this, theme, L("重试记录已失效，请重新选择失败的文件。", "Select the failed files again to retry.", "重試記錄已失效，請重新選擇失敗的檔案。"), "Malo", L("关闭", "Close", "關閉"));
            return;
        }
        if (!NativeTheme.Confirm(this, theme, String.Join("\r\n", paths),
            L("仅重试以下失败项", "Retry only these failed items", "僅重試以下失敗項"),
            L("取消", "Cancel", "取消"), L("重试", "Retry", "重試"))) return;
        if (retryImports.Remove(batchId) && !nativeOutputClosing && !IsDisposed) {
            ReceiveImportBatch(paths, batchId);
        }
    }
    private bool ConfirmFolderScan(string[] folders) {
        if (folders.Length == 0) return true;
        string prompt = L("接入下列本地文件夹，扫描其中及子文件夹内的 Markdown 和 TXT，记住访问权限并跟踪变化。可在资料库断开。磁盘文件保持原位。",
            "Connect these folders, scan them and their subfolders for Markdown and TXT, remember access and watch for changes. Disconnect in the library. Your files stay in place.",
            "接入以下本機資料夾，掃描其中及子資料夾內的 Markdown 和 TXT，記住存取權限並追蹤變化。可在資料庫中斷連線。檔案保留原位。");
        return NativeTheme.Confirm(this, theme, prompt + "\r\n\r\n" + String.Join("\r\n", folders),
            L("确认扫描范围", "Confirm scan scope", "確認掃描範圍"), L("取消", "Cancel", "取消"), L("接入并扫描", "Connect and scan", "接入並掃描"));
    }

    private void ReceivePaths(IEnumerable<string> paths) {
        ReceiveImportBatch(paths, null);
    }

    private async void ReceiveImportBatch(IEnumerable<string> paths, string retryOf) {
        string batchId = Guid.NewGuid().ToString("N");
        string[] inputs = paths.ToArray();
        var results = new List<Dictionary<string, object>>();
        var descriptors = inputs.Select((path, number) => new { key = number.ToString(), name = (path ?? "").Replace('\\', '/').TrimEnd('/').Split('/').LastOrDefault() ?? path, path = path, kind = Directory.Exists(path) ? "folder" : "file" }).ToArray();
        if (!nativeOutputClosing && !IsDisposed && bridgeReady)
            view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new { type = "file-import-start", batchId = batchId, retryOf = retryOf, items = descriptors }));
        var confirmedFolders = new HashSet<string>(descriptors.Where(item => item.kind == "folder").Select(item => item.path), StringComparer.OrdinalIgnoreCase);
        bool scan = ConfirmFolderScan(confirmedFolders.ToArray());
        var retry = new List<string>();
        var unsupported = new List<string>(); var failed = new List<string>();
        var failedFolders = new List<string>(); int added = 0, folders = 0, index = 0;
        foreach (string path in inputs) {
            if (nativeOutputClosing || IsDisposed || !bridgeReady) break;
            int itemIndex = index++;
            bool folder = Directory.Exists(path);
            string status = "failed";
            string failureCode = null;
            try {
                if (folder && (!scan || !confirmedFolders.Contains(path))) status = "cancelled";
                else if (folder) {
                    GrantRoot(path);
                    view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new { type = "workspace-folder", root = Path.GetFullPath(path), importBatchId = batchId, importIndex = itemIndex }));
                    folders++;
                    status = "delivered";
                }
                else if (new[] { ".md", ".markdown", ".txt" }.Contains((Path.GetExtension(path) ?? "").ToLowerInvariant())) {
                    failureCode = File.Exists(path) ? "read-failed" : "not-found";
                    if (await SendReservedDocument(path, false, null, batchId, itemIndex, code => failureCode = code)) { added++; status = "delivered"; }
                    else if (failureCode == "cancelled") status = "cancelled";
                    else if (failureCode == "delivery-unconfirmed") status = "unconfirmed";
                    else failed.Add(Path.GetFileName(path));
                }
                else { unsupported.Add(Path.GetFileName(path)); status = "skipped"; }
            } catch (Exception error) {
                // Names are only sent to the existing user-facing summary; logs omit paths and contents.
                (folder ? failedFolders : failed).Add(Path.GetFileName(path.TrimEnd('\\', '/')));
                failureCode = error is DocumentFileError ? ((DocumentFileError)error).Code : error is UnauthorizedAccessException ? "access-denied" : error is FileNotFoundException || error is DirectoryNotFoundException ? "not-found" : "read-failed";
                Log("Import item " + index + " failed: " + error.GetType().Name + " (" + error.HResult + ").");
            }
            if (status == "failed") retry.Add(path);
            results.Add(new Dictionary<string, object> { { "key", itemIndex.ToString() }, { "status", status }, { "code", failureCode } });
        }
        if (retry.Count != 0 && !nativeOutputClosing && !IsDisposed) retryImports[batchId] = retry.ToArray();
        if (!nativeOutputClosing && !IsDisposed && !view.IsDisposed && bridgeReady && view.CoreWebView2 != null && inputs.Length > 0)
            view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new { type = "file-import-result", batchId = batchId, items = results.ToArray(), added = added, folders = folders, unsupported = unsupported.ToArray(), failed = failed.ToArray(), failedFolders = failedFolders.ToArray() }));
    }

    private string activeDocumentSave;
    private System.Threading.CancellationTokenSource savePickerCancellation;
    private string savePickerStage;
    private System.Threading.Tasks.Task<string> PickSaveDestination(FileRequest request, System.Threading.CancellationToken token)
    {
        string name = Path.GetFileName(request.name ?? request.path ?? "Untitled.md");
        foreach (char invalid in Path.GetInvalidFileNameChars()) name = name.Replace(invalid, '_');
        var picker = new SaveDocumentPicker {
            parentId = Process.GetCurrentProcess().Id, parentWindow = Handle.ToInt64(),
            title = L("另存为", "Save as", "另存新檔"), name = name
        };
        string recent = Path.Combine(dataDirectory, "last-save-directory.txt");
        string origin = request.path;
        return SaveDocumentPicker.ReadUntilCancelled(delegate {
            picker.directory = !String.IsNullOrEmpty(origin) ? Path.GetDirectoryName(origin) : File.Exists(recent) ? File.ReadAllText(recent) : null;
            return picker.Select(token);
        }, token);
    }

    // Root grants belong only to the entry and this WebView session. Reading
    // links or listing a folder never imports a document or grants write access.
    private readonly Dictionary<string, SpaceScope> spaceScopes =
        new Dictionary<string, SpaceScope>(StringComparer.OrdinalIgnoreCase);

    private void ClearSpaceScope(string entry) {
        SpaceScope scope;
        if (!spaceScopes.TryGetValue(entry, out scope)) return;
        spaceScopes.Remove(entry);
        scope.Revoke(id => {
            System.Threading.CancellationTokenSource cancellation;
            if (backgroundRequests.TryGetValue(id, out cancellation)) cancellation.Cancel();
        });
    }

    private async System.Threading.Tasks.Task HandleSpaceRequest(FileRequest request) {
        string entry = SpaceReader.Entry(request.path), requestId = request.requestId;
        if (request.operation == "space-clear") {
            ClearSpaceScope(entry);
            SendFileResult(requestId, true, new { cleared = true }, null, null, null);
            return;
        }
        if (nativeOutputClosing || backgroundReadsClosing) throw new OperationCanceledException();
        if (!openedDocumentPaths.Contains(entry) && !workspaceRoots.Any(root => SpaceReader.Inside(entry, root)))
            throw new DocumentFileError("not-opened", "Open the entry document first.");
        SpaceScope scope;
        if (!spaceScopes.TryGetValue(entry, out scope)) spaceScopes[entry] = scope = new SpaceScope();
        if (backgroundRequests.ContainsKey(requestId) || !scope.Pending.Add(requestId))
            throw new DocumentFileError("invalid-request", "Repeated request.");
        SpaceReader.DirectoryScan scan = null;
        SpaceReader.Listing page = null;
        try {
            if (request.operation == "space-folder") {
                var finished = new System.Threading.Tasks.TaskCompletionSource<bool>();
                nativeOpens.Add(finished.Task);
                try {
                    string selected;
                    using (var picker = new FolderBrowserDialog()) {
                        picker.Description = L("允许本窗口为当前文档查找所选目录及子目录中的 Markdown 文件和引用",
                            "Find Markdown files and references in this folder and subfolders for this document in this window",
                            "允許本視窗為目前文件查找所選目錄及子目錄中的 Markdown 檔案和引用");
                        picker.ShowNewFolderButton = false;
                        if (picker.ShowDialog(this) != DialogResult.OK) {
                            SendFileResult(requestId, true, new { root = (string)null }, null, null, null);
                            return;
                        }
                        selected = picker.SelectedPath;
                    }
                    string granted = await System.Threading.Tasks.Task.Run(() => SpaceReader.CheckedFolder(selected));
                    if (nativeOutputClosing || backgroundReadsClosing) throw new OperationCanceledException();
                    scope.Allow(granted);
                    SendFileResult(requestId, true, new { root = granted }, null, null, null);
                } finally { nativeOpens.Remove(finished.Task); finished.TrySetResult(true); }
                return;
            }
            string[] roots = scope.Roots.ToArray();
            if (request.operation == "space-list") scan = scope.TakePage(request.spaceCursor);
            // Use the bounded read queue, and keep hashing and serialization off
            // the UI thread. A revoked task must not publish even if it completed.
            object response = await RunBackgroundRead(requestId, token => {
                if (request.operation == "space-open")
                    return SpaceReader.Open(entry, request.sourcePath, roots, localLinks, token);
                object result;
                if (scan != null) {
                    LocalLinks.ValidateLocalParents(entry);
                    page = scan.Next(token);
                    result = page;
                } else {
                    var files = SpaceReader.Read(entry, request.sourcePath, request.links, roots, token);
                    result = new { files };
                }
                token.ThrowIfCancellationRequested();
                var writer = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };
                string encoded = writer.Serialize(new { type = "file-result", requestId, ok = true, result });
                token.ThrowIfCancellationRequested();
                return encoded;
            });
            scope.Check();
            if (nativeOutputClosing || backgroundReadsClosing || IsDisposed || !bridgeReady || view.IsDisposed || view.CoreWebView2 == null)
                throw new OperationCanceledException();
            if (request.operation == "space-open") {
                string target = (string)response;
                GrantFile(target);
                SendFileResult(requestId, true, new { filePath = target }, null, null, null);
            } else {
                if (scan != null) scope.FinishPage(scan, page.next);
                view.CoreWebView2.PostWebMessageAsJson((string)response);
                scan = null;
            }
        } finally {
            if (scan != null) scope.Abandon(scan);
            scope.Pending.Remove(requestId);
            SpaceScope current;
            if (scope.Pending.Count == 0 && scope.Roots.Count == 0 &&
                spaceScopes.TryGetValue(entry, out current) && Object.ReferenceEquals(scope, current))
                spaceScopes.Remove(entry);
        }
    }

    private async void HandleFileRequest(string json)
    {
        string requestId = "";
        FileRequest request = null;
        bool saveReceiptStarted = false, saveEntered = false, ownsDocumentSave = false;
        SaveRestartJournal restartJournal = null;
        string saveTargetPath = null;
        System.Threading.Tasks.TaskCompletionSource<bool> exportPublished = null;
        try
        {
            request = serializer.Deserialize<FileRequest>(json);
            if (request == null || String.IsNullOrEmpty(request.requestId) || request.requestId.Length > 128)
                throw new DocumentFileError("invalid-request", "Missing request ID.");
            requestId = request.requestId;
            if (request.operation == "space-read" || request.operation == "space-folder" || request.operation == "space-list" ||
                request.operation == "space-clear" || request.operation == "space-open") {
                await HandleSpaceRequest(request);
                return;
            }
            if (request.operation == "save-restart-status") {
                await ValidateSaveSource(request);
                object recovered = await RecoverInterruptedSave(request);
                SendFileResult(requestId, true, recovered, null, null, null); return;
            }
            if (request.operation == "save-status" || request.operation == "save-ack" || request.operation == "cancel-save-selection") {
                await ValidateSaveSource(request);
                SourceText(new Dictionary<string, object> { { "request", request.targetRequestId } }, "request", 128);
                var known = SaveReceipts.Query(request.targetRequestId, request.source.hostSessionId, request.source.frontendEpoch, request.source.ownerId);
                object receipt = known;
                // Match the complete receipt identity before acting on a
                // particular picker. A delayed cancel never reaches a writer.
                if (known.state == "in-flight" && activeDocumentSave == request.targetRequestId && savePickerCancellation != null) {
                    if (request.operation == "cancel-save-selection") savePickerCancellation.Cancel();
                    var progress = (Dictionary<string, object>)serializer.DeserializeObject(serializer.Serialize(known));
                    progress["selection"] = savePickerCancellation.IsCancellationRequested ? "cancelling" : savePickerStage;
                    receipt = progress;
                }
                if (request.operation == "save-ack") {
                    bool acknowledged = SaveReceipts.Acknowledge(request.targetRequestId, request.source.hostSessionId, request.source.frontendEpoch, request.source.ownerId);
                    if (acknowledged) SaveRestartJournal.Forget(SaveRestartJournal.PathFor(dataDirectory, known.originalRequestId, known.hostSessionId, known.frontendEpoch, known.ownerId, known.submittedContentDigest));
                    receipt = new { content = "", acknowledged = acknowledged };
                }
                SendFileResult(requestId, true, receipt, null, null, null); return;
            }
            if (request.operation == "open-docx-original") {
                if (nativeOutputClosing) throw new DocumentFileError("document-close-in-progress", "The window is closing.");
                var finished = new System.Threading.Tasks.TaskCompletionSource<bool>();
                nativeOpens.Add(finished.Task);
                try {
                    using (var picker = new OpenFileDialog()) {
                        picker.Title = L("选择与库内原件相同的 Word 文档", "Choose the Word document matching the library original", "選擇與庫內原件相同的 Word 文件");
                        picker.Filter = "Word (*.docx)|*.docx"; picker.RestoreDirectory = true;
                        picker.CheckFileExists = true; picker.FileName = Path.GetFileName(request.name ?? "");
                        if (picker.ShowDialog(this) != DialogResult.OK) {
                            SendFileResult(requestId, true, new { content = "", outcome = "cancelled" }, null, null, null); return;
                        }
                        string href = LocalLinks.Reference(null, picker.FileName, true);
                        var info = localLinks.Inspect(null, href);
                        if (info.kind != "file" || !String.Equals(Path.GetExtension(info.path), ".docx", StringComparison.OrdinalIgnoreCase))
                            throw new DocumentFileError("docx-original-mismatch", "Choose the matching local DOCX.");
                        using (var input = new FileStream(info.path, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                            if (input.Length > 32L * 1024 * 1024) throw new DocumentFileError("docx-original-mismatch", "The selected DOCX exceeds the import limit.");
                            string digest = await System.Threading.Tasks.Task.Run(() => {
                                using (var hash = System.Security.Cryptography.SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
                            });
                            if (!String.Equals(digest, request.expectedVersion, StringComparison.Ordinal)) throw new DocumentFileError("docx-original-mismatch", "The selected file differs from the library original.");
                            if (nativeOutputClosing) throw new DocumentFileError("document-close-in-progress", "The window is closing.");
                            string outcome = localLinks.Dispatch(null, href, info.association == "other" ? "default" : "choose", Handle);
                            SendFileResult(requestId, true, new { content = "", outcome = outcome }, null, null, null);
                        }
                    }
                } finally { nativeOpens.Remove(finished.Task); finished.TrySetResult(true); }
                return;
            }
            if (request.operation == "link-target") {
                if (nativeOutputClosing) throw new DocumentFileError("document-close-in-progress", "Link actions are closed.");
                string source = String.IsNullOrEmpty(request.path) ? null : Path.GetFullPath(request.path);
                if (source != null && !openedDocumentPaths.Contains(source) && !openedOriginalPaths.Contains(source) && !InWorkspace(source)) throw new DocumentFileError("not-opened", "Link source is not associated with an opened document.");
                var finished = new System.Threading.Tasks.TaskCompletionSource<bool>(); nativeOpens.Add(finished.Task);
                try {
                    await System.Threading.Tasks.Task.Yield();
                    string href = request.link;
                    if (request.action == "pick-file" || request.action == "pick-folder") {
                        string selected;
                        if (request.action == "pick-folder") {
                            using (var picker = new FolderBrowserDialog()) {
                                picker.Description = L("选择链接文件夹", "Choose link folder", "選擇連結資料夾"); picker.ShowNewFolderButton = false;
                                if (picker.ShowDialog(this) != DialogResult.OK) { SendFileResult(requestId, true, new { content = "", outcome = "cancelled" }, null, null, null); return; }
                                selected = picker.SelectedPath;
                            }
                        } else {
                            using (var picker = new OpenFileDialog()) {
                                picker.Title = L("选择链接文件", "Choose link file", "選擇連結檔案"); picker.Filter = "All files|*.*"; picker.RestoreDirectory = true; picker.CheckFileExists = true;
                                if (picker.ShowDialog(this) != DialogResult.OK) { SendFileResult(requestId, true, new { content = "", outcome = "cancelled" }, null, null, null); return; }
                                selected = picker.FileName;
                            }
                        }
                        href = LocalLinks.Reference(source, selected, request.absoluteLink);
                    }
                    LocalLinkInfo info = await System.Threading.Tasks.Task.Run(() => localLinks.Inspect(source, href));
                    if (nativeOutputClosing) throw new DocumentFileError("document-close-in-progress", "Link actions are closed.");
                    string outcome = "info";
                    if (request.action == "pick-file" || request.action == "pick-folder") {
                        if (info.kind != "file" && info.kind != "folder") throw new DocumentFileError(info.code ?? "not-found", "Selected target is unavailable.");
                        outcome = "picked";
                    } else if (request.action == "internal") {
                        if (!info.textReadable || info.kind != "file") throw new DocumentFileError(info.code ?? "link-not-readable", "This target is not an internal text document.");
                        GrantFile(info.path); outcome = "internal";
                    } else if (request.action != "inspect") outcome = localLinks.Dispatch(source, href, request.action, Handle);
                    SendFileResult(requestId, true, new { content = "", info = info, href = href, outcome = outcome }, null, null, null);
                } finally { nativeOpens.Remove(finished.Task); finished.TrySetResult(true); }
                return;
            }
            if (request.operation == "cancel-request") {
                System.Threading.CancellationTokenSource pending;
                if (!String.IsNullOrEmpty(request.targetRequestId) && backgroundRequests.TryGetValue(request.targetRequestId, out pending)) pending.Cancel();
                SendFileResult(requestId, true, new { content = "" }, null, null, null); return;
            }
            if (request.operation == "pick-folder") {
                using (var picker = new FolderBrowserDialog()) {
                    picker.Description = L("添加本地文件夹到工作区", "Add local folder to workspace", "新增本機資料夾至工作區"); picker.ShowNewFolderButton = false;
                    if (picker.ShowDialog(this) != DialogResult.OK) throw new DocumentFileError("cancelled", "Cancelled.");
                    if (!ConfirmFolderScan(new[] { picker.SelectedPath }) || nativeOutputClosing) throw new DocumentFileError("cancelled", "Cancelled.");
                    GrantRoot(picker.SelectedPath); SendFileResult(requestId, true, new { content = "", root = picker.SelectedPath }, null, null, null); return;
                }
            }
            if (request.operation == "scan-folder" || request.operation == "cancel-scan" || request.operation == "unwatch-folder" || request.operation == "disconnect-folder" || request.operation == "restore-folder") {
                string root = Path.GetFullPath(request.path);
                if (request.operation == "restore-folder") {
                    string token;
                    if (String.IsNullOrEmpty(request.restoreToken) || !disconnectedRootTokens.TryGetValue(root, out token) || !String.Equals(token, request.restoreToken, StringComparison.Ordinal))
                        throw new DocumentFileError("not-opened", "Select this folder again to restore access.");
                    GrantRoot(root);
                    SendFileResult(requestId, true, new { content = "" }, null, null, null); return;
                }
                if (request.operation == "disconnect-folder") {
                    string token = DisconnectRoot(root);
                    SendFileResult(requestId, true, new { content = "", restoreToken = token }, null, null, null); return;
                }
                if (!workspaceRoots.Contains(root)) throw new DocumentFileError("not-opened", "Add this folder first.");
                System.Threading.CancellationTokenSource running;
                if (request.operation != "scan-folder") {
                    if (folderScans.TryGetValue(root, out running)) running.Cancel();
                    if (request.operation == "unwatch-folder") { FileSystemWatcher watcher; if (folderWatchers.TryGetValue(root, out watcher)) { watcher.Dispose(); folderWatchers.Remove(root); } }
                    SendFileResult(requestId, true, new { content = "" }, null, null, null); return;
                }
                if (folderScans.ContainsKey(root)) throw new DocumentFileError("scan-busy", "Already scanning.");
                running = new System.Threading.CancellationTokenSource(); folderScans[root] = running; WatchRoot(root);
                try {
                    var index = await System.Threading.Tasks.Task.Run(() => IndexFolder(root, running.Token, batch => {
                        if (!IsDisposed) BeginInvoke((Action)(() => { if (!running.IsCancellationRequested && !IsDisposed) view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new { type = "folder-progress", root = root, documents = batch })); }));
                    }));
                    SendFileResult(requestId, true, index, null, null, null);
                } finally { folderScans.Remove(root); }
                return;
            }
            if (request.operation == "show-file" || request.operation == "show-folder" || request.operation == "copy-path") {
                string target = Path.GetFullPath(request.path);
                bool known = workspaceRoots.Contains(target) || InWorkspace(target) || openedDocumentPaths.Contains(target) || String.Equals(lastExportedPath, target, StringComparison.OrdinalIgnoreCase) || String.Equals(lastExportRecoveryPath, target, StringComparison.OrdinalIgnoreCase) || outputHost != null && outputHost.CanRevealPath(target);
                if (!known && request.operation != "copy-path") throw new DocumentFileError("not-opened", "Unknown path.");
                if (request.operation == "copy-path") Clipboard.SetText(target);
                else {
                    if (request.operation == "show-file" ? !File.Exists(target) : !Directory.Exists(target)) throw new FileNotFoundException();
                    Process.Start(new ProcessStartInfo("explorer.exe", (request.operation == "show-file" ? "/select," : "") + "\"" + target + "\"") { UseShellExecute = true });
                }
                SendFileResult(requestId, true, new { content = "" }, null, null, null); return;
            }
            if (request.operation == "export-html" || request.operation == "export-pdf" || request.operation == "export-excerpts" || request.operation == "export-markdown" || request.operation == "preview-pdf") {
                if (nativeOutputClosing) throw new DocumentFileError("document-close-in-progress", "Document output is closed while the window finishes closing.");
                exportPublished = new System.Threading.Tasks.TaskCompletionSource<bool>();
                outputReplies.Add(exportPublished.Task);
                var output = await ExportDocument(request, requestId);
                if (!String.IsNullOrEmpty(output.Path)) lastExportedPath = output.Path;
                SendFileResult(requestId, true, new { content = "", filePath = output.Path, previewBytes = output.PreviewBytes }, null, null, null); return;
            }
            if (request.operation == "original-pick") {
                using (OpenFileDialog picker = new OpenFileDialog()) {
                    picker.Title = L("选择原件", "Choose original", "選擇原件");
                    picker.Filter = "PDF / Images|*.pdf;*.png;*.jpg;*.jpeg;*.webp";
                    picker.RestoreDirectory = true;
                    if (picker.ShowDialog(this) != DialogResult.OK) {
                        SendFileResult(requestId, false, null, "cancelled", "", null); return;
                    }
                    // No grant is stored until signature, size and a complete read succeed.
                    OriginalFile picked = (OriginalFile)await RunBackgroundRead(requestId, token => OriginalFiles.Read(picker.FileName, null, token));
                    GrantOriginal(picked.filePath);
                    SendFileResult(requestId, true, picked, null, null, null); return;
                }
            }
            if (request.operation == "original-stat" || request.operation == "original-read") {
                string originalPath = OriginalFiles.FullPath(request.path);
                if (!openedOriginalPaths.Contains(originalPath) && !InWorkspace(originalPath))
                    throw new DocumentFileError("not-opened", "Choose this original through the file picker before accessing it.");
                object originalResult;
                if (request.operation == "original-stat")
                    originalResult = request.background ? await RunBackgroundRead(requestId, token => OriginalFiles.Stat(originalPath, token))
                        : await System.Threading.Tasks.Task.Run<object>(() => OriginalFiles.Stat(originalPath));
                else originalResult = request.background ? await RunBackgroundRead(requestId, token => OriginalFiles.Read(originalPath, request.expectedVersion, token))
                    : await System.Threading.Tasks.Task.Run<object>(() => OriginalFiles.Read(originalPath, request.expectedVersion));
                SendFileResult(requestId, true, originalResult, null, null, null); return;
            }
            string path;
            string expected = request.expectedVersion;
            if (request.operation == "save" || request.operation == "save-as") {
                // The original request will publish its own result on this ID.
                if (activeDocumentSave == requestId) return;
                if (activeDocumentSave != null)
                    throw new DocumentFileError("save-in-progress", "Another save is already in progress.", null, null, "not-committed");
                activeDocumentSave = requestId;
                ownsDocumentSave = true;
                if (request.operation == "save-as") {
                    savePickerCancellation = new System.Threading.CancellationTokenSource();
                    savePickerStage = "choosing";
                }
            }
            if ((request.operation == "save" || request.operation == "save-as") && request.source != null) {
                if (nativeOutputClosing) throw new DocumentFileError("document-close-in-progress", "Saving is closed.");
                await ValidateSaveSource(request);
                var accepted = SaveReceipts.Begin(requestId, request.source.hostSessionId, request.source.frontendEpoch, request.source.ownerId, SaveReceiptLedger.ContentDigest(request.content));
                saveReceiptStarted = true;
                restartJournal = new SaveRestartJournal(SaveRestartJournal.PathFor(dataDirectory, requestId, accepted.hostSessionId, accepted.frontendEpoch, accepted.ownerId, accepted.submittedContentDigest));
            }
            if (request.operation == "save" && String.IsNullOrEmpty(expected))
                throw new DocumentFileError("invalid-request", "Saving an opened file requires its loaded version.");
            if (request.operation == "save-as")
            {
                var token = savePickerCancellation.Token;
                path = await PickSaveDestination(request, token);
                token.ThrowIfCancellationRequested();
                if (path == null) {
                    if (saveReceiptStarted) SaveReceipts.CompleteFailure(requestId, request.source.hostSessionId, request.source.frontendEpoch, request.source.ownerId, "cancelled", "", null, null, "not-committed");
                    SendFileResult(requestId, false, null, "cancelled", "", null, null, saveReceiptStarted ? "not-committed" : null);
                    return;
                }
                if (request.occupiedPaths != null && Array.Exists(request.occupiedPaths, occupied => String.Equals(Path.GetFullPath(occupied), path, StringComparison.OrdinalIgnoreCase)))
                    throw new DocumentFileError("target-open", "The destination belongs to another open document.", null, path);
                savePickerStage = "checking";
                expected = await SaveDocumentPicker.ReadUntilCancelled(delegate {
                    if (!Directory.Exists(Path.GetDirectoryName(path)))
                        throw new DocumentFileError("save-folder-unavailable", "The selected directory is unavailable.");
                    return File.Exists(path) ? DocumentFiles.FileVersion(path, token) : null;
                }, token);
                token.ThrowIfCancellationRequested();
                // No await between the last cancellation check and the writer
                // handoff. From this point only its terminal receipt can settle.
                savePickerCancellation.Dispose();
                savePickerCancellation = null;
                savePickerStage = null;
            }
            else
            {
                path = DocumentFiles.FullPath(request.path);
                bool assetOnly = request.operation == "read-image" || request.operation == "confirm-image" || request.operation == "locate-image";
                if (!openedDocumentPaths.Contains(path) && !InWorkspace(path) && !(assetOnly && droppedAssetSources.Contains(path)))
                    throw new DocumentFileError("not-opened", "Open this file through the file picker before accessing it.");
            }
            object result;
            if (request.operation == "read-image") {
                Uri asset = new Uri(request.link);
                if (asset.Host != "moon-file.local" || !asset.Query.StartsWith("?path=", StringComparison.OrdinalIgnoreCase)) throw new DocumentFileError("invalid-asset", "Invalid image URL.");
                string imagePath = Path.GetFullPath(Uri.UnescapeDataString(asset.Query.Substring(6)));
                if (droppedAssetSources.Contains(path) && !openedDocumentPaths.Contains(path) && !InWorkspace(path)) {
                    string root = Path.GetDirectoryName(path).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
                    if (!imagePath.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new DocumentFileError("invalid-asset", "Image is outside the selected document directory.");
                    DocumentAssets.RejectLinkedResource(imagePath);
                }
                string extension = Path.GetExtension(imagePath).ToLowerInvariant();
                if (!IsImageExtension(extension)) throw new DocumentFileError("invalid-image", "Unsupported image.");
                byte[] bytes = DocumentAssets.ReadImage(imagePath);
                result = new { content = "", dataUrl = "data:" + ImageContentType(extension) + ";base64," + Convert.ToBase64String(bytes) };
            }
            else if (request.operation == "confirm-image") {
                DocumentAssets.ConfirmImage(path,request.link); result=new { content="" };
            }
            else if (request.operation == "locate-image") {
                DocumentAsset found = await System.Threading.Tasks.Task.Run(() => DocumentAssets.Locate(path, request.link));
                result = new { relativePath = found == null ? null : found.relativePath };
            }
            else if (request.operation == "read") result = request.background ? await RunBackgroundRead(requestId, token => DocumentFiles.Read(path, request.encoding, token)) : request.encoding != null ? DocumentFiles.Read(path, request.encoding) : ReadWithEncodingChoice(path);
            else if (request.operation == "stat")
                result = request.background ? await RunBackgroundRead(requestId, token => StatDocument(path, token)) : await System.Threading.Tasks.Task.Run<object>(() => StatDocument(path, System.Threading.CancellationToken.None));
            else if (request.operation == "insert-image") {
                byte[] bytes;
                if (request.imageBase64 != null) {
                    if (request.imageBase64.Length > (DocumentAssets.MaxBytes + 2) / 3 * 4)
                        throw new DocumentFileError("image-too-large", "Images must be at most 20 MB.");
                    bytes = Convert.FromBase64String(request.imageBase64);
                } else {
                    using (OpenFileDialog picker = new OpenFileDialog()) {
                        picker.Title = L("插入图片", "Insert image", "插入圖片");
                        picker.Filter = "Images|*.png;*.jpg;*.jpeg;*.gif;*.bmp;*.webp";
                        picker.RestoreDirectory = true;
                        if (picker.ShowDialog(this) != DialogResult.OK) {
                            SendFileResult(requestId, false, null, "cancelled", "", null); return;
                        }
                        bytes = DocumentAssets.ReadImage(picker.FileName);
                    }
                }
                result = DocumentAssets.Import(path, bytes);
            }
            else if (request.operation == "save" || request.operation == "save-as")
            {
                if (request.source != null) {
                    saveEntered = true; saveTargetPath = path;
                    result = await SaveTrackedDocument(request, path, expected, restartJournal);
                    SendFileResult(requestId, true, result, null, null, null); return;
                }
                result = request.operation == "save-as"
                    ? DocumentAssets.SaveAs(request.path, null, path, request.imagePaths, true, openedDocumentPaths.Contains,
                        request.content, request.encoding ?? "utf-8", expected, loadedSourceVersion: request.expectedVersion)
                    : DocumentFiles.Save(path, request.content, request.encoding, expected);
                if (request.operation == "save-as") { try { File.WriteAllText(Path.Combine(dataDirectory, "last-save-directory.txt"), Path.GetDirectoryName(path)); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
                GrantFile(path);
            }
            else throw new DocumentFileError("invalid-request", "Unknown operation.");
            SendFileResult(requestId, true, result, null, null, null);
        }
        catch (Exception error)
        {
            DocumentFileError fileError = error as DocumentFileError;
            string code = fileError != null ? fileError.Code : error is OperationCanceledException ? "cancelled" : error is UnauthorizedAccessException ? "access-denied" :
                error is FileNotFoundException || error is DirectoryNotFoundException ? "not-found" :
                error is System.Text.EncoderFallbackException ? "encoding-error" : error is IOException ? "io-error" : "invalid-request";
            if (saveReceiptStarted && SaveReceipts.Query(requestId, request.source.hostSessionId, request.source.frontendEpoch, request.source.ownerId).state == "in-flight") {
                SaveReceipts.CompleteFailure(requestId, request.source.hostSessionId, request.source.frontendEpoch, request.source.ownerId,
                    code, error.Message, fileError == null ? null : fileError.RecoveryPath,
                    fileError != null && fileError.OutputPath != null ? fileError.OutputPath : saveTargetPath,
                    fileError != null && fileError.OutputOutcome != null ? fileError.OutputOutcome : saveEntered ? "unknown" : "not-committed");
            }
            if (saveReceiptStarted) {
                var recorded = SaveReceipts.Query(requestId, request.source.hostSessionId, request.source.frontendEpoch, request.source.ownerId);
                if (recorded.state == "terminal" && recorded.ok == true) {
                    code = "save-result-unconfirmed";
                    fileError = new DocumentFileError(code, "The original save completed but its result publication failed.", recorded.result.recoveryPath, recorded.result.filePath, "committed-unverified");
                } else if (recorded.state == "terminal" && recorded.ok == false) {
                    // Publish the original writer's classification, including
                    // explicit not-committed failures accepted before I/O.
                    fileError = new DocumentFileError(code, error.Message, recorded.recoveryPath, recorded.outputPath, recorded.outputOutcome);
                }
            }
            if (fileError != null && fileError.OutputOutcome != null) {
                lastExportedPath = fileError.OutputPath;
                lastExportRecoveryPath = fileError.RecoveryPath;
            }
            SendFileResult(requestId, false, null, code, error.Message, fileError == null ? null : fileError.RecoveryPath,
                fileError == null ? null : fileError.OutputPath, fileError == null ? null : fileError.OutputOutcome);
        }
        finally {
            if (ownsDocumentSave) {
                if (savePickerCancellation != null) savePickerCancellation.Dispose();
                savePickerCancellation = null;
                savePickerStage = null;
                activeDocumentSave = null;
            }
            if (restartJournal != null) {
                try {
                    var finished = SaveReceipts.Query(requestId, request.source.hostSessionId, request.source.frontendEpoch, request.source.ownerId);
                    if (finished.outputOutcome == "not-committed") restartJournal.NotCommitted();
                } catch (IOException) { } finally { restartJournal.Dispose(); }
            }
            if (exportPublished != null) { outputReplies.Remove(exportPublished.Task); exportPublished.TrySetResult(true); }
        }
    }

    private async System.Threading.Tasks.Task<object> RecoverInterruptedSave(FileRequest request) {
        var previous = request.previousSave;
        if (previous == null || previous.ownerId != request.source.ownerId || String.IsNullOrEmpty(request.submittedDigest) || request.submittedDigest.Length != 64)
            throw new DocumentFileError("save-receipt-identity", "The interrupted save belongs to a different document.");
        string journal = SaveRestartJournal.PathFor(dataDirectory, previous.originalRequestId, previous.hostSessionId, previous.frontendEpoch, previous.ownerId, request.submittedDigest);
        var receipt = SaveReceipts.Query(previous.originalRequestId, previous.hostSessionId, previous.frontendEpoch, previous.ownerId);
        if (receipt.state != "unknown" && receipt.submittedContentDigest != request.submittedDigest)
            throw new DocumentFileError("save-receipt-identity", "The original submission does not match.");
        if (receipt.state == "in-flight") return new { status = "active" };
        if (request.acknowledge) {
            SaveRestartJournal.Forget(journal);
            SaveReceipts.Acknowledge(previous.originalRequestId, previous.hostSessionId, previous.frontendEpoch, previous.ownerId);
            return new { status = "acknowledged" };
        }
        string path = null, encoding = null, version = null, digest = null;
        if (receipt.state == "terminal") {
            if (receipt.ok != true) return new { status = receipt.outputOutcome == "not-committed" ? "not-committed" : "unknown" };
            path = receipt.result.filePath; encoding = receipt.result.encoding; version = receipt.result.fileVersion; digest = receipt.savedContentDigest;
        } else {
            string status = SaveRestartJournal.Inspect(journal, out path, out encoding, out version, out digest);
            if (status != "saved") return new { status = status };
        }
        if (!String.IsNullOrEmpty(request.path) && (!String.Equals(path, request.path, StringComparison.OrdinalIgnoreCase) || request.expectedVersion != version) ||
            request.occupiedPaths != null && Array.Exists(request.occupiedPaths, occupied => String.Equals(Path.GetFullPath(occupied), path, StringComparison.OrdinalIgnoreCase)))
            return new { status = "unknown" };
        var verified = await System.Threading.Tasks.Task.Run(() => SaveRestartJournal.VerifySavedFile(path, encoding, version, digest));
        if (verified == null) return new { status = "unknown" };
        var ticket = await Sources.ReserveForRecovery(path, request.source.frontendEpoch, request.source.ownerId);
        GrantFile(path);
        return new { status = "saved", saved = new { verified.name, verified.filePath, verified.assetRoot, verified.content, verified.fileVersion,
            verified.encoding, verified.lineEnding, verified.fileKind, sourceToken = ticket.token, sourceEpoch = ticket.epoch,
            sourceOwner = ticket.ownerId, sourceHostSessionId = Sources.SessionId } };
    }

    private async System.Threading.Tasks.Task ValidateSaveSource(FileRequest request) {
        if (request.source == null) throw new DocumentFileError("source-epoch", "A source save identity is required.");
        var sourceState = serializer.DeserializeObject(serializer.Serialize(await Sources.Status())) as Dictionary<string, object>;
        if (request.source.hostSessionId != Sources.SessionId || !Object.Equals(sourceState["frontendEpoch"], request.source.frontendEpoch) || !Object.Equals(sourceState["restored"], true))
            throw new DocumentFileError("source-epoch", "Saving belongs to an earlier source session.");
        SourceText(new Dictionary<string, object> { { "owner", request.source.ownerId } }, "owner", 128);
    }

    private async System.Threading.Tasks.Task<object> SaveTrackedDocument(FileRequest request, string path, string expected, SaveRestartJournal restartJournal) {
        NativeSourceTicket ticket = await Sources.ReserveForOwner(path, request.source.frontendEpoch, request.source.ownerId);
        DocumentFile saved = null; Exception failure = null; bool outputMayHaveCommitted = false;
        try {
            var grantedPaths = new HashSet<string>(openedDocumentPaths, StringComparer.OrdinalIgnoreCase);
            if (request.operation == "save-as" && String.IsNullOrEmpty(request.path) && !String.IsNullOrEmpty(request.readOnlyAssetSource))
                grantedPaths.UnionWith(droppedAssetSources);
            await System.Threading.Tasks.Task.Run(delegate {
                restartJournal.BeforeWrite();
                Action markOutput = () => outputMayHaveCommitted = true;
                saved = request.operation == "save-as"
                    ? DocumentAssets.SaveAs(request.path, request.readOnlyAssetSource, path, request.imagePaths,
                        request.source.allowRootChange, grantedPaths.Contains, request.content, request.encoding ?? "utf-8", expected, markOutput, request.expectedVersion)
                    : DocumentFiles.Save(path, request.content, request.encoding, expected, markOutput);
                try { restartJournal.Saved(saved); } catch (IOException) { /* Keep the in-memory terminal receipt; restart must treat the disk evidence as unknown. */ }
                if (request.operation == "save-as") {
                    try { File.WriteAllText(Path.Combine(dataDirectory, "last-save-directory.txt"), Path.GetDirectoryName(path)); }
                    catch (IOException) { } catch (UnauthorizedAccessException) { }
                }
            });
            GrantFile(path);
        } catch (Exception error) { failure = error; }
        if (failure != null) {
            var known = failure as DocumentFileError;
            bool notCommitted = !outputMayHaveCommitted;
            if (notCommitted) await Sources.RejectFailed(ticket);
            string outcome = notCommitted ? "not-committed" : known != null && known.Code == "conflict-recovery" ? "committed-with-recovery" : "unknown";
            SaveReceipts.CompleteFailure(request.requestId, request.source.hostSessionId, request.source.frontendEpoch, request.source.ownerId,
                known == null ? "io-error" : known.Code, failure.Message, known == null ? null : known.RecoveryPath, path, outcome, notCommitted ? null : ticket);
            if (!notCommitted) throw new DocumentFileError(known == null ? "io-error" : known.Code, failure.Message, known == null ? null : known.RecoveryPath, path, outcome);
            throw failure;
        }
        SaveReceipts.CompleteSuccess(request.requestId, request.source.hostSessionId, request.source.frontendEpoch, request.source.ownerId, saved, ticket);
        var result = serializer.DeserializeObject(serializer.Serialize(saved)) as Dictionary<string, object>;
        result.Add("sourceToken", ticket.token); result.Add("sourceEpoch", ticket.epoch); result.Add("sourceOwner", ticket.ownerId); result.Add("sourceHostSessionId", Sources.SessionId);
        return result;
    }
    private static object StatDocument(string path, System.Threading.CancellationToken token) {
        try { return new { filePath = path, exists = true, fileVersion = DocumentFiles.FileVersion(path, token) }; }
        catch (FileNotFoundException) { return new { filePath = path, exists = false, fileVersion = (string)null }; }
        catch (DirectoryNotFoundException) { return new { filePath = path, exists = false, fileVersion = (string)null }; }
    }

    private async System.Threading.Tasks.Task<object> RunBackgroundRead(string requestId, Func<System.Threading.CancellationToken, object> operation) {
        // Include the two running requests in the bound; stale web requests cannot grow an unbounded queue.
        if (backgroundReadsClosing) throw new OperationCanceledException();
        if (backgroundRequests.ContainsKey(requestId)) throw new DocumentFileError("invalid-request", "Duplicate request ID.");
        if (backgroundRequests.Count >= 6) throw new DocumentFileError("read-busy", "Too many background file requests.");
        var cancellation = new System.Threading.CancellationTokenSource();
        backgroundRequests.Add(requestId, cancellation);
        bool acquired = false;
        try {
            await backgroundReadSlots.WaitAsync(cancellation.Token);
            acquired = true;
            return await System.Threading.Tasks.Task.Run(() => operation(cancellation.Token), cancellation.Token);
        } finally {
            if (acquired) backgroundReadSlots.Release();
            backgroundRequests.Remove(requestId);
            cancellation.Dispose();
            if (backgroundReadsClosing && backgroundRequests.Count == 0) backgroundReadSlots.Dispose();
        }
    }

    private DocumentFile ReadWithEncodingChoice(string path)
    {
        try { return DocumentFiles.Read(path); }
        catch (DocumentFileError error)
        {
            if (error.Code != "encoding-required") throw;
            using (EncodingDialog dialog = new EncodingDialog(path, L, theme))
            {
                if (dialog.ShowDialog(this) != DialogResult.OK || dialog.SelectedDocument == null)
                    throw new DocumentFileError("cancelled", "Encoding selection cancelled.");
                return dialog.SelectedDocument;
            }
        }
    }

    private async System.Threading.Tasks.Task<DocumentFile> ReadOpenedDocument(string path)
    {
        DocumentFile document = null; bool chooseEncoding = false;
        try { document = await System.Threading.Tasks.Task.Run(() => DocumentFiles.Read(path)); }
        catch (DocumentFileError error) { if (error.Code != "encoding-required") throw; chooseEncoding = true; }
        if (nativeOutputClosing || !bridgeReady) throw new DocumentFileError("cancelled", "Document opening was cancelled during close.");
        if (!chooseEncoding) return document;
        using (EncodingDialog dialog = new EncodingDialog(path, L, theme)) {
            if (dialog.ShowDialog(this) != DialogResult.OK || dialog.SelectedDocument == null) throw new DocumentFileError("cancelled", "Encoding selection cancelled.");
            return dialog.SelectedDocument;
        }
    }

    private async void RecoverFileCopy()
    {
        try
        {
            string source;
            using (OpenFileDialog picker = new OpenFileDialog())
            {
                picker.Title = L("选择保存恢复副本", "Choose a save recovery file", "選擇儲存復原副本");
                picker.Filter = "Malo recovery (*.moonreader-backup)|*.moonreader-backup";
                picker.RestoreDirectory = true;
                if (picker.ShowDialog(this) != DialogResult.OK) return;
                source = picker.FileName;
            }
            string destination;
            using (SaveFileDialog picker = new SaveFileDialog())
            {
                picker.Title = L("恢复为新文件", "Recover to a new file", "復原為新檔案");
                picker.Filter = "Markdown (*.md)|*.md|Text (*.txt)|*.txt";
                picker.FileName = "recovered.md"; picker.DefaultExt = "md";
                picker.OverwritePrompt = false;
                picker.FileOk += delegate(object sender, System.ComponentModel.CancelEventArgs args) {
                    if (File.Exists(picker.FileName)) {
                        args.Cancel = true;
                        NativeTheme.ShowMessage(this, theme, L("请选择一个不存在的新文件名。", "Choose a new file name that does not already exist.", "請選擇不存在的新檔名。"), "Malo", L("关闭", "Close", "關閉"));
                    }
                };
                picker.RestoreDirectory = true;
                if (picker.ShowDialog(this) != DialogResult.OK) return;
                destination = picker.FileName;
            }
            DocumentFiles.ExportRecovery(source, destination);
            await SendDocument(destination);
        }
        catch (Exception)
        {
            NativeTheme.ShowMessage(this, theme, L("恢复失败。请选择一个不存在的新文件名，并检查副本和目标文件夹是否可访问。原文档和恢复副本均未删除。", "Recovery failed. Choose a new file name and check access to the recovery file and destination. The original and recovery file have not been deleted.", "復原失敗。請選擇不存在的新檔名，並檢查副本與目標資料夾是否可存取。原文檔與復原副本均未刪除。"), "Malo", L("关闭", "Close", "關閉"));
        }
    }

    private void SendFileResult(string requestId, bool ok, object result, string code, string message, string recoveryPath, string outputPath = null, string outputOutcome = null)
    {
        if (IsDisposed || !bridgeReady || view.IsDisposed || view.CoreWebView2 == null) return;
        try {
            view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new {
                type = "file-result", requestId = requestId, ok = ok, result = result,
                error = ok ? null : new { code = code, message = message, recoveryPath = recoveryPath, outputPath = outputPath, outputOutcome = outputOutcome }
            }));
        } catch (ObjectDisposedException) { }
    }

    private void PickDocuments()
    {
        using (OpenFileDialog dialog = new OpenFileDialog())
        {
            dialog.Title = L("选择 Markdown 文档", "Choose Markdown documents", "選擇 Markdown 文件");
            dialog.Filter = L("Markdown 文档", "Markdown documents", "Markdown 文件") + " (*.md;*.markdown;*.txt)|*.md;*.markdown;*.txt|" + L("所有文件", "All files", "所有檔案") + " (*.*)|*.*";
            dialog.Multiselect = true;
            dialog.CheckFileExists = true;
            dialog.RestoreDirectory = true;
            if (dialog.ShowDialog(this) != DialogResult.OK) {
                if (!nativeOutputClosing && !IsDisposed && bridgeReady && view.CoreWebView2 != null)
                    view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new { type = "file-import-cancelled" }));
                return;
            }
            // This picker is dedicated to comparison. The All Files filter
            // must not import part of a mixed selection or grant any source.
            if (dialog.FileNames.Any(path => !HasTextDocumentExtension(path))) {
                if (!nativeOutputClosing && !IsDisposed && bridgeReady && view.CoreWebView2 != null)
                    view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new { type = "file-import-cancelled", reason = "comparison-format" }));
                return;
            }
            ReceivePaths(dialog.FileNames);
        }
    }

    private bool exportBusy;
    private readonly object outputAdmissionGate = new object();
    private Action AcquireOutputSlot() {
        lock (outputAdmissionGate) { if (exportBusy) throw new DocumentFileError("export-busy", "An export is already running."); exportBusy = true; }
        return () => { lock (outputAdmissionGate) exportBusy = false; };
    }
    private string lastExportedPath, lastExportRecoveryPath;
    private readonly string outputSessionId = Guid.NewGuid().ToString("N");
    private readonly HashSet<System.Threading.Tasks.Task> outputReplies = new HashSet<System.Threading.Tasks.Task>();
    private NativeOutputHost outputHost;
    private readonly NativeSourceCatalog sourceCatalog;
    private NativeSourceCatalog Sources { get { return sourceCatalog; } }
    private readonly HashSet<System.Threading.Tasks.Task> sourceReplies = new HashSet<System.Threading.Tasks.Task>();
    private System.Threading.Tasks.Task sourceDispatch = System.Threading.Tasks.Task.FromResult(true);
    private readonly HashSet<System.Threading.Tasks.Task> nativeOpens = new HashSet<System.Threading.Tasks.Task>();
    private sealed class SourceReadWork { internal string Epoch, Owner; internal System.Threading.CancellationTokenSource Cancellation; }
    private readonly Dictionary<string, SourceReadWork> sourceReads = new Dictionary<string, SourceReadWork>(StringComparer.Ordinal);
    private async void HandleSourceRequest(string wire)
    {
        var published = new System.Threading.Tasks.TaskCompletionSource<bool>(); sourceReplies.Add(published.Task);
        try {
            // Decode the manifest once off the UI thread. Keep dispatch in
            // arrival order, but never make a cancel wait for the read itself.
            var prior = sourceDispatch;
            var dispatched = new System.Threading.Tasks.TaskCompletionSource<bool>(System.Threading.Tasks.TaskCreationOptions.RunContinuationsAsynchronously);
            sourceDispatch = dispatched.Task;
            System.Threading.Tasks.Task<object> work;
            try {
                await prior;
                var frame = await System.Threading.Tasks.Task.Run(() => new NativeSourceCatalog.Frame(wire));
                if (IsDisposed || Disposing || view.IsDisposed) return;
                var request = frame.Request;
                object operation;
                work = request != null && request.TryGetValue("operation", out operation) && (Object.Equals(operation, "read-document") || Object.Equals(operation, "relink-document") || Object.Equals(operation, "cancel-read"))
                    ? HandleSourceRead(request) : Sources.HandleDecoded(frame);
            } finally { dispatched.TrySetResult(true); }
            object reply = await work;
            if (!IsDisposed && !view.IsDisposed && view.CoreWebView2 != null) view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(reply));
        } catch (Exception error) { Log("Source reply could not be published: " + error.GetType().Name); }
        finally { sourceReplies.Remove(published.Task); published.TrySetResult(true); }
    }
    private static string SourceText(Dictionary<string, object> request, string key, int maximum)
    {
        object value; if (!request.TryGetValue(key, out value) || !(value is string) || String.IsNullOrWhiteSpace((string)value) || ((string)value).Length > maximum || ((string)value).Any(Char.IsControl)) throw new DocumentFileError("source-invalid-request", "Invalid source request.");
        return (string)value;
    }
    private async System.Threading.Tasks.Task<object> HandleSourceRead(Dictionary<string, object> request)
    {
        string requestId = "", operation = ""; NativeSourceTicket ticket = null; string readKey = null; SourceReadWork work = null; object result = null; Exception failure = null;
        try {
            requestId = SourceText(request, "requestId", 128); operation = SourceText(request, "operation", 32);
            object protocol; if (!request.TryGetValue("protocol", out protocol) || !(protocol is int) || (int)protocol != 1 || SourceText(request, "hostSessionId", 128) != Sources.SessionId) throw new DocumentFileError("source-session", "Invalid source session.");
            string epoch = SourceText(request, "frontendEpoch", 128), owner = SourceText(request, "ownerId", 128); readKey = SourceText(request, "readKey", 128);
            string[] fields = operation == "cancel-read" ? new[] { "protocol", "requestId", "operation", "hostSessionId", "frontendEpoch", "ownerId", "readKey" } : operation == "relink-document" ?
                new[] { "protocol", "requestId", "operation", "hostSessionId", "frontendEpoch", "ownerId", "readKey", "interactive" } :
                new[] { "protocol", "requestId", "operation", "hostSessionId", "frontendEpoch", "ownerId", "readKey", "path", "interactive" };
            if (operation == "read-document" && request.ContainsKey("encoding")) fields = fields.Concat(new[] { "encoding" }).ToArray();
            if (request.Count != fields.Length || fields.Any(field => !request.ContainsKey(field))) throw new DocumentFileError("source-invalid-request", "Unexpected source fields.");
            if (operation == "cancel-read") {
                SourceReadWork active;
                if (sourceReads.TryGetValue(readKey, out active)) {
                    if (active.Epoch != epoch || active.Owner != owner) throw new DocumentFileError("source-owner", "Source read belongs to another owner.");
                    active.Cancellation.Cancel();
                }
                result = await Sources.Status();
            } else {
                if (nativeOutputClosing || IsDisposed || !bridgeReady) throw new DocumentFileError("source-closing", "Document reading is closed.");
                if (sourceReads.Count >= 16 || sourceReads.ContainsKey(readKey)) throw new DocumentFileError("source-busy", "A source read is already pending.");
                if (!(request["interactive"] is bool)) throw new DocumentFileError("source-invalid-request", "Invalid interactive read flag.");
                string encoding = request.ContainsKey("encoding") ? SourceText(request, "encoding", 32) : null;
                work = new SourceReadWork { Epoch = epoch, Owner = owner, Cancellation = new System.Threading.CancellationTokenSource() }; sourceReads.Add(readKey, work);
                await System.Threading.Tasks.Task.Yield();
                string path;
                if (operation == "relink-document") {
                    var beforePicker = serializer.DeserializeObject(serializer.Serialize(await Sources.Status())) as Dictionary<string, object>;
                    if (!Object.Equals(beforePicker["frontendEpoch"], epoch) || !Object.Equals(beforePicker["restored"], true)) throw new DocumentFileError("source-epoch", "The source picker belongs to an earlier frontend.");
                    if (!(bool)request["interactive"]) throw new DocumentFileError("source-invalid-request", "Relinking requires an interactive picker.");
                    using (var picker = new OpenFileDialog()) {
                        picker.Title = L("重新关联文件", "Relink file", "重新關聯檔案"); picker.Filter = "Markdown / Text|*.md;*.markdown;*.txt"; picker.RestoreDirectory = true;
                        work.Cancellation.Token.ThrowIfCancellationRequested();
                        if (picker.ShowDialog(this) != DialogResult.OK) throw new DocumentFileError("cancelled", "Relinking cancelled.");
                        work.Cancellation.Token.ThrowIfCancellationRequested(); path = DocumentFiles.FullPath(picker.FileName);
                    }
                } else {
                    path = DocumentFiles.FullPath(SourceText(request, "path", 32767));
                    if (!openedDocumentPaths.Contains(path) && !InWorkspace(path)) throw new DocumentFileError("not-opened", "Open this file through the file picker before accessing it.");
                }
                ticket = await Sources.ReserveForOwner(path, epoch, owner);
                DocumentFile document = await ReadTrackedDocument(path, encoding, (bool)request["interactive"], work.Cancellation.Token);
                work.Cancellation.Token.ThrowIfCancellationRequested();
                if (operation == "relink-document") GrantFile(document.filePath);
                var state = await Sources.Status();
                var stateFields = serializer.DeserializeObject(serializer.Serialize(state)) as Dictionary<string, object>;
                if ((string)stateFields["frontendEpoch"] != epoch) throw new DocumentFileError("source-epoch", "The source read belongs to an earlier frontend.");
                result = new { state = state, document = document, ticket = new { sourceToken = ticket.token, sourceEpoch = ticket.epoch, sourceOwner = ticket.ownerId, sourceHostSessionId = Sources.SessionId } };
            }
        } catch (Exception error) { failure = error; }
        // A background read and encoding chooser have ended before releasing
        // their ticket. Cancelling a frontend wait alone never reaches here.
        try {
            if (failure != null && ticket != null) await Sources.RejectFailed(ticket);
        } finally {
            if (work != null) { sourceReads.Remove(readKey); work.Cancellation.Dispose(); }
        }
        if (failure == null) return new { type = "source-result", protocol = 1, requestId = requestId, operation = operation, hostSessionId = Sources.SessionId, ok = true, result = result, error = (object)null };
        var fileError = failure as DocumentFileError;
        string code = fileError != null ? fileError.Code : failure is OperationCanceledException ? "cancelled" : failure is FileNotFoundException || failure is DirectoryNotFoundException ? "not-found" : failure is UnauthorizedAccessException ? "access-denied" : "source-read-failed";
        return new { type = "source-result", protocol = 1, requestId = requestId, operation = operation, hostSessionId = Sources.SessionId, ok = false, result = (object)null, error = new { code = code } };
    }
    private async System.Threading.Tasks.Task<DocumentFile> ReadTrackedDocument(string path, string encoding, bool interactive, System.Threading.CancellationToken cancellation)
    {
        DocumentFile document = null; bool chooseEncoding = false, acquired = false;
        try {
            await backgroundReadSlots.WaitAsync(cancellation); acquired = true;
            try { document = await System.Threading.Tasks.Task.Run(() => DocumentFiles.Read(path, encoding, cancellation), cancellation); }
            catch (DocumentFileError error) { if (error.Code != "encoding-required" || !interactive) throw; chooseEncoding = true; }
        } finally { if (acquired) backgroundReadSlots.Release(); }
        cancellation.ThrowIfCancellationRequested();
        if (!chooseEncoding) return document;
        using (var dialog = new EncodingDialog(path, L, theme)) {
            using (cancellation.Register(() => { if (!dialog.IsDisposed && IsHandleCreated && !IsDisposed) BeginInvoke((Action)(() => { if (!dialog.IsDisposed) { dialog.DialogResult = DialogResult.Cancel; dialog.Close(); } })); })) {
                cancellation.ThrowIfCancellationRequested();
                if (dialog.ShowDialog(this) != DialogResult.OK || dialog.SelectedDocument == null) throw new DocumentFileError("cancelled", "Encoding selection cancelled.");
                return dialog.SelectedDocument;
            }
        }
    }
    private bool nativeOutputClosing, nativeOutputClosePending;
    private async void HandleOutputRequest(string wire)
    {
        var published = new System.Threading.Tasks.TaskCompletionSource<bool>();
        outputReplies.Add(published.Task);
        try {
            if (outputHost == null) {
                outputHost = new NativeOutputHost(dataDirectory, outputSessionId, ChooseBinaryOutputPath, (destination, sources, occupied) => {
                    foreach (string source in sources) ProtectExportDestination(new FileRequest { path = source, occupiedPaths = occupied }, destination);
                    if (sources.Length == 0) ProtectExportDestination(new FileRequest { occupiedPaths = occupied }, destination);
                }, AcquireOutputSlot, destination => OutputDestinationGuard.Open(destination, OutputReservedRoots()), action => Sources.Final(action));
                if (nativeOutputClosing) outputHost.PauseAdmission();
            }
            object reply = await outputHost.Handle(wire);
            if (!IsDisposed && !view.IsDisposed && view.CoreWebView2 != null) view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(reply));
        } catch (Exception error) { Log("Output reply could not be published: " + error.GetType().Name); }
        finally { outputReplies.Remove(published.Task); published.TrySetResult(true); }
    }
    private async System.Threading.Tasks.Task<string> ChooseBinaryOutputPath(string suggestedName, string format)
    {
        // Acquire may already be complete. This callback itself must always
        // leave WebMessageReceived before entering a modal UI loop. Commit
        // ownership, the shared slot and the artifact lease are held already.
        string extension = OutputArtifactStore.ExtensionFor(format);
        await System.Threading.Tasks.Task.Yield();
        using (var picker = new SaveFileDialog()) {
            picker.Title = L("保存导出文件", "Save exported file", "儲存匯出檔案");
            picker.Filter = (format == "csv" ? "CSV" : format == "epub" ? "EPUB" : "Word") + " (*" + extension + ")|*" + extension;
            picker.DefaultExt = extension.Substring(1); picker.AddExtension = true; picker.OverwritePrompt = false;
            string name = Path.GetFileNameWithoutExtension(suggestedName);
            foreach (char invalid in Path.GetInvalidFileNameChars()) name = name.Replace(invalid, '_');
            picker.FileName = (String.IsNullOrWhiteSpace(name) || name == "." || name == ".." ? "document" : name) + extension;
            picker.FileOk += (sender, args) => {
                if (String.Equals(Path.GetExtension(picker.FileName), extension, StringComparison.OrdinalIgnoreCase)) return;
                args.Cancel = true;
                NativeTheme.ShowMessage(this, theme, L("请选择" + extension + "文件名，以匹配已生成的文件。", "Use a " + extension + " file name for the generated file.", "請選擇" + extension + "檔名，以符合已生成的檔案。"), "Malo", L("关闭", "Close", "關閉"));
            };
            return picker.ShowDialog(this) == DialogResult.OK ? Path.GetFullPath(picker.FileName) : null;
        }
    }
    private async void ApproveCloseAfterOutput()
    {
        if (nativeOutputClosePending || closeApproved) return;
        nativeOutputClosePending = true;
        nativeOutputClosing = true;
        if (outputHost != null) outputHost.PauseAdmission();
        bool resume = false;
        try {
            await Sources.Pause(true);
            await DrainPendingDocuments();
            while (nativeOpens.Count > 0) await System.Threading.Tasks.Task.WhenAll(new List<System.Threading.Tasks.Task>(nativeOpens).ToArray());
            while (sourceReplies.Count > 0) await System.Threading.Tasks.Task.WhenAll(new List<System.Threading.Tasks.Task>(sourceReplies).ToArray());
            // Keep the reader and its bridge alive through result publication,
            // not merely through the last file operation in the output core.
            while (outputReplies.Count > 0) await System.Threading.Tasks.Task.WhenAll(new List<System.Threading.Tasks.Task>(outputReplies).ToArray());
            if (outputHost != null) await outputHost.Drain();
            closeApproved = true;
            Close();
        } catch (Exception error) {
            Log("Output close barrier retained: " + error.GetType().Name);
            nativeOutputClosePending = false;
            nativeOutputClosing = false;
            if (outputHost != null) outputHost.ResumeAdmission();
            resume = true;
            // Keep the window and intent; do not approve an unconfirmed writer.
        }
        if (resume) {
            await Sources.Pause(false);
            if (!IsDisposed && view.CoreWebView2 != null) view.CoreWebView2.PostWebMessageAsJson("{\"type\":\"native-close-blocked\"}");
        }
    }
    private sealed class PdfWriterForm : Form {
        protected override bool ShowWithoutActivation { get { return true; } }
    }
    private sealed class GeneratedOutput {
        public string Path;
        public int PreviewBytes;
    }

    // Only the PDF just generated in this request's private cache may cross
    // this channel. No path grant, second open request or shell PDF viewer.
    private async System.Threading.Tasks.Task<int> SendPreviewPages(string requestId, string pdfPath) {
        using (var input = new FileStream(pdfPath, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, true)) {
            if (input.Length < 5 || input.Length > 128L * 1024 * 1024)
                throw new DocumentFileError("preview-size", "The PDF is outside the inline preview limit.");
            byte[] buffer = new byte[256 * 1024];
            int sent = 0;
            while (sent < input.Length) {
                int count = await input.ReadAsync(buffer, 0, buffer.Length);
                if (count <= 0) throw new DocumentFileError("preview-incomplete", "Incomplete PDF preview.");
                if (IsDisposed || !bridgeReady || view.IsDisposed || view.CoreWebView2 == null)
                    throw new DocumentFileError("cancelled", "Cancelled.");
                view.CoreWebView2.PostWebMessageAsJson(serializer.Serialize(new {
                    type = "pdf-preview-chunk", requestId = requestId, offset = sent,
                    base64 = Convert.ToBase64String(buffer, 0, count)
                }));
                sent += count;
                await System.Threading.Tasks.Task.Yield();
            }
            return sent;
        }
    }
    // Keep PDF generation and normal copy/find shortcuts, but expose no printing UI.
    private static void ConfigureBrowserCommands(WebView2 browser, bool workspace) {
        browser.CoreWebView2.Settings.HiddenPdfToolbarItems = CoreWebView2PdfToolbarItems.Print;
        browser.KeyDown += (sender, args) => {
            if (args.KeyCode == Keys.P && args.Control ||
                workspace && (args.KeyCode == Keys.F5 || args.KeyCode == Keys.R && args.Control))
                args.Handled = true;
        };
        browser.CoreWebView2.ContextMenuRequested += (sender, args) => FilterBrowserMenu(args.MenuItems, workspace);
    }
    private static void FilterBrowserMenu(IList<CoreWebView2ContextMenuItem> items, bool workspace) {
        for (int i = items.Count - 1; i >= 0; i--) {
            if (String.Equals(items[i].Name, "print", StringComparison.OrdinalIgnoreCase) ||
                workspace && (String.Equals(items[i].Name, "reload", StringComparison.OrdinalIgnoreCase) ||
                    String.Equals(items[i].Name, "refresh", StringComparison.OrdinalIgnoreCase))) items.RemoveAt(i);
            else if (items[i].Kind == CoreWebView2ContextMenuItemKind.Submenu) FilterBrowserMenu(items[i].Children, workspace);
        }
    }
    private static void ProtectExportDestination(FileRequest request, string destination) {
        if (!String.IsNullOrEmpty(request.path) && String.Equals(destination, Path.GetFullPath(request.path), StringComparison.OrdinalIgnoreCase))
            throw new DocumentFileError("export-source", "Cannot overwrite the source document.");
        if (request.occupiedPaths != null && Array.Exists(request.occupiedPaths, occupied =>
            !String.IsNullOrWhiteSpace(occupied) && String.Equals(destination, Path.GetFullPath(occupied), StringComparison.OrdinalIgnoreCase)))
            throw new DocumentFileError("target-open", "The destination belongs to another open document.");
    }
    private string[] OutputReservedRoots() {
        return new[] { dataDirectory, resourceDirectory, AppDomain.CurrentDomain.BaseDirectory };
    }

    private static async System.Threading.Tasks.Task<T> AwaitExportRead<T>(System.Threading.Tasks.Task<T> read, System.Threading.Tasks.Task closed) {
        if (await System.Threading.Tasks.Task.WhenAny(read, closed) != read || closed.IsCompleted) {
            // WebView2 may never complete ExecuteScriptAsync after its control
            // closes. These are read-only readiness queries, so stop waiting
            // on close and observe a possible later fault without resending.
            GC.KeepAlive(read.ContinueWith(task => GC.KeepAlive(task.Exception), System.Threading.Tasks.TaskContinuationOptions.OnlyOnFaulted));
            throw new DocumentFileError("cancelled", "Cancelled.");
        }
        return await read;
    }

    private async System.Threading.Tasks.Task<GeneratedOutput> ExportDocument(FileRequest request, string requestId) {
        if (request.content == null || request.content.Length > 48 * 1024 * 1024) throw new DocumentFileError("export-limit", "Export too large.");
        Action releaseOutput = AcquireOutputSlot();
        string destination = "", temporary = null, cache = null;
        ExportTargetVersion selectedTarget = null;
        OutputDestinationGuard destinationLease = null;
        bool preparedComplete = false, commitStarted = false, generatingPdf = false;
        PdfWriterForm preview = null;
        int previewBytes = 0;
        try {
            // Let WebMessageReceived return before entering a modal system
            // picker. WebView2 suppresses nested bridge callbacks otherwise,
            // letting queued requests appear only after the busy slot clears.
            // Ownership and the shared slot are already registered above.
            await System.Threading.Tasks.Task.Yield();
            bool pdf = request.operation == "export-pdf", previewOnly = request.operation == "preview-pdf";
            bool sourcePages = request.pdfLayout == "source-pages";
            if (pdf || previewOnly) {
                if (request.pdfLayout != null && !sourcePages) throw new DocumentFileError("invalid-pdf-settings", "Unknown PDF layout.");
                if (sourcePages) {
                    if (!sourcePagePdfProbe) throw new DocumentFileError("source-page-pdf-unverified", "Source-page PDF geometry is available only in an isolated validation profile.");
                    if (Double.IsNaN(request.sourcePageWidthPt) || Double.IsInfinity(request.sourcePageWidthPt) || request.sourcePageWidthPt <= 0 ||
                        Double.IsNaN(request.sourcePageHeightPt) || Double.IsInfinity(request.sourcePageHeightPt) || request.sourcePageHeightPt <= 0 ||
                        request.margin != 0 || request.landscape)
                        throw new DocumentFileError("invalid-pdf-settings", "Invalid source-page fallback geometry.");
                } else if ((request.paper != "A4" && request.paper != "A5" && request.paper != "Letter") || Double.IsNaN(request.margin) || request.margin < 5 || request.margin > 40) throw new DocumentFileError("invalid-pdf-settings", "Invalid paper or margins.");
            }
            string extension = pdf ? ".pdf" : request.operation == "export-html" ? ".html" : ".md";
            if (!previewOnly) {
                using (SaveFileDialog picker = new SaveFileDialog()) {
                    picker.Title = L("导出文档", "Export document", "匯出文檔");
                    picker.Filter = extension.Substring(1).ToUpperInvariant() + "|*" + extension;
                    picker.DefaultExt = extension.Substring(1); picker.AddExtension = true; picker.OverwritePrompt = false;
                    string name = Path.GetFileNameWithoutExtension(request.name ?? "document");
                    foreach (char invalid in Path.GetInvalidFileNameChars()) name = name.Replace(invalid, '_');
                    picker.FileName = name + (request.operation == "export-excerpts" ? "-excerpts" : "") + extension;
                    if (picker.ShowDialog(this) != DialogResult.OK) throw new DocumentFileError("cancelled", "Cancelled.");
                    destination = Path.GetFullPath(picker.FileName);
                }
                ProtectExportDestination(request, destination);
                destinationLease = await System.Threading.Tasks.Task.Run(() => OutputDestinationGuard.Open(destination, OutputReservedRoots()));
                // The guard accepts an absent name only. Preserve that branch
                // even if another process creates it immediately afterwards.
                selectedTarget = new ExportTargetVersion(destination, null);
                temporary = Path.Combine(Path.GetDirectoryName(destination), ".moonreader-export-" + Guid.NewGuid().ToString("N") + extension);
            }
            if (pdf || previewOnly) {
                string cacheRoot = Path.Combine(dataDirectory, "ExportCache"); Directory.CreateDirectory(cacheRoot);
                cache = Path.Combine(cacheRoot, Guid.NewGuid().ToString("N")); Directory.CreateDirectory(cache);
                string htmlPath = Path.Combine(cache, "document.html");
                string policy = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">";
                int head = request.content.IndexOf("<head>", StringComparison.OrdinalIgnoreCase);
                if (head < 0) throw new DocumentFileError("export-html", "Missing HTML head.");
                File.WriteAllText(htmlPath, request.content.Insert(head + 6, policy), new System.Text.UTF8Encoding(false));
                preview = new PdfWriterForm { Width = 1100, Height = 850, ShowInTaskbar = false,
                    Opacity = 0, StartPosition = FormStartPosition.Manual, Location = new Point(-32000, -32000) };
                var closed = new System.Threading.Tasks.TaskCompletionSource<bool>();
                preview.FormClosed += (sender, args) => closed.TrySetResult(true);
                preview.Disposed += (sender, args) => closed.TrySetResult(true);
                preview.FormClosing += (sender, args) => {
                    if (!generatingPdf) return;
                    // Closing the WebView during PrintToPdfAsync can leave its
                    // Task unresolved. Hide on cancellation, retain the writer
                    // until it settles, and only then dispose/delete its files.
                    args.Cancel = true;
                    preview.Hide();
                    Log("Output cancelled during PDF generation; waiting for the active writer.");
                    closed.TrySetResult(true);
                };
                var browser = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor }; preview.Controls.Add(browser); preview.Show(this);
                var initialization = browser.EnsureCoreWebView2Async(webEnvironment);
                if (await System.Threading.Tasks.Task.WhenAny(initialization, closed.Task) != initialization) throw new DocumentFileError("cancelled", "Cancelled.");
                await initialization;
                // The writer shares the reader profile. Only ApplyTheme may set
                // PreferredColorScheme, including Auto for system appearance.
                ConfigureBrowserCommands(browser, false);
                browser.CoreWebView2.Settings.IsScriptEnabled = false;
                browser.CoreWebView2.Settings.AreDevToolsEnabled = false;
                browser.CoreWebView2.NewWindowRequested += (sender, args) => { args.Handled = true; };
                var navigated = new System.Threading.Tasks.TaskCompletionSource<bool>();
                string expectedUrl = new Uri(htmlPath).AbsoluteUri;
                browser.CoreWebView2.NavigationStarting += (sender, args) => { if (args.Uri != expectedUrl) args.Cancel = true; };
                browser.CoreWebView2.NavigationCompleted += (sender, args) => navigated.TrySetResult(args.IsSuccess);
                browser.Source = new Uri(htmlPath);
                var loaded = await System.Threading.Tasks.Task.WhenAny(navigated.Task, closed.Task, System.Threading.Tasks.Task.Delay(30000));
                if (loaded == closed.Task) throw new DocumentFileError("cancelled", "Cancelled.");
                if (loaded != navigated.Task || !await navigated.Task) throw new DocumentFileError("export-load", "Could not load export preview.");
                await AwaitExportRead(browser.ExecuteScriptAsync("Promise.all([document.fonts.ready,...Array.from(document.images).map(i=>i.decode().catch(()=>{}))]).then(()=>window.__exportReady=true)"), closed.Task);
                int start = Environment.TickCount;
                while (await AwaitExportRead(browser.ExecuteScriptAsync("window.__exportReady===true"), closed.Task) != "true") {
                    if (Environment.TickCount - start > 30000) throw new DocumentFileError("export-fonts", "Fonts or images did not load.");
                    await System.Threading.Tasks.Task.Delay(50);
                }
                var settings = webEnvironment.CreatePrintSettings();
                settings.PageWidth = sourcePages ? request.sourcePageWidthPt / 72.0 : request.paper == "A4" ? 210.0 / 25.4 : request.paper == "A5" ? 148.0 / 25.4 : 8.5;
                settings.PageHeight = sourcePages ? request.sourcePageHeightPt / 72.0 : request.paper == "A4" ? 297.0 / 25.4 : request.paper == "A5" ? 210.0 / 25.4 : 11;
                settings.Orientation = !sourcePages && request.landscape ? CoreWebView2PrintOrientation.Landscape : CoreWebView2PrintOrientation.Portrait;
                settings.MarginTop = settings.MarginBottom = settings.MarginLeft = settings.MarginRight = sourcePages ? 0 : request.margin / 25.4;
                if (sourcePages) settings.ScaleFactor = 1;
                settings.ShouldPrintBackgrounds = true; settings.ShouldPrintHeaderAndFooter = false;
                string pdfPath = previewOnly ? Path.Combine(cache, "document.pdf") : temporary;
                generatingPdf = true;
                try {
                    var generation = browser.CoreWebView2.PrintToPdfAsync(pdfPath, settings);
                    if (await System.Threading.Tasks.Task.WhenAny(generation, closed.Task) != generation) {
                        try { await generation; } catch { }
                        throw new DocumentFileError("cancelled", "Cancelled.");
                    }
                    if (!await generation) throw new DocumentFileError("export-pdf", "PDF generation failed.");
                } finally { generatingPdf = false; }
                if (closed.Task.IsCompleted) throw new DocumentFileError("cancelled", "Cancelled.");
                if (previewOnly) previewBytes = await SendPreviewPages(requestId, pdfPath);
            } else {
                byte[] bytes = new System.Text.UTF8Encoding(false).GetBytes(request.content);
                using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None)) { stream.Write(bytes, 0, bytes.Length); stream.Flush(true); }
            }
            if (!previewOnly) {
                // Open and flush the finished generator output before commit.
                // A successful PDF API result alone is not a byte-read check.
                using (var stream = new FileStream(temporary, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) {
                    if (stream.Length == 0 && pdf) throw new DocumentFileError("export-pdf", "PDF output is empty.");
                    stream.Flush(true);
                }
                DocumentFiles.FileVersion(temporary);
                preparedComplete = true;
                commitStarted = true;
                string staged = temporary;
                lastExportRecoveryPath = await System.Threading.Tasks.Task.Run(() => Sources.Final(() => DocumentExports.CommitPreparedFile(staged, selectedTarget, () => ProtectExportDestination(request, destination))));
                temporary = null;
            }
            return new GeneratedOutput { Path = destination, PreviewBytes = previewBytes };
        } catch (Exception error) {
            var failure = error as DocumentFileError;
            if (preparedComplete) {
                string recovery = failure != null && failure.RecoveryPath != null ? failure.RecoveryPath : temporary != null && File.Exists(temporary) ? temporary : null;
                // A complete output is a recovery artifact, never a finally
                // cleanup candidate after a failed or unconfirmed commit.
                temporary = null;
                string outcome = failure == null ? null : failure.OutputOutcome;
                if (outcome == null) outcome = commitStarted && (failure == null || (failure.Code != "export-source" && failure.Code != "target-open")) ? "unknown" : "not-committed";
                throw new DocumentFileError(failure == null ? "export-commit-unknown" : failure.Code, error.Message, recovery, destination, outcome);
            }
            if (preview != null && preview.IsDisposed) throw new DocumentFileError("cancelled", "Cancelled.");
            throw;
        } finally {
            if (preview != null) preview.Dispose();
            if (temporary != null) { try { File.Delete(temporary); } catch { } }
            if (cache != null && Path.GetFullPath(cache).StartsWith(Path.GetFullPath(Path.Combine(dataDirectory, "ExportCache")) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) { try { Directory.Delete(cache, true); } catch { } }
            if (destinationLease != null) destinationLease.Dispose();
            releaseOutput();
        }
    }

    private readonly System.Threading.SemaphoreSlim imageReadSlots = new System.Threading.SemaphoreSlim(3);
    private async void HandleAssetRequest(object sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        using (var deferral = e.GetDeferral()) {
            try {
                Uri uri = new Uri(e.Request.Uri);
                if (!uri.Query.StartsWith("?path=", StringComparison.OrdinalIgnoreCase)) throw new FileNotFoundException();
                string fullPath = Path.GetFullPath(Uri.UnescapeDataString(uri.Query.Substring(6)).Replace('/', Path.DirectorySeparatorChar));
                string extension = Path.GetExtension(fullPath).ToLowerInvariant();
                if (!IsImageExtension(extension)) throw new FileNotFoundException();
                await imageReadSlots.WaitAsync();
                byte[] bytes;
                try {
                    bytes = await System.Threading.Tasks.Task.Run(delegate {
                        var content = File.ReadAllBytes(fullPath);
                        DocumentAssets.RememberImage(fullPath, content);
                        return content;
                    });
                } finally { imageReadSlots.Release(); }
                if (IsDisposed || Disposing || view.IsDisposed) return;
                if (!imageLoadLogged) { imageLoadLogged = true; Log("Local image loaded."); }
                e.Response = webEnvironment.CreateWebResourceResponse(new MemoryStream(bytes, false), 200, "OK",
                    "Content-Type: " + ImageContentType(extension) + "\r\nCache-Control: no-cache");
            } catch {
                if (!IsDisposed && !Disposing && !view.IsDisposed)
                    e.Response = webEnvironment.CreateWebResourceResponse(new MemoryStream(new byte[0], false), 404, "Not Found", "Content-Type: text/plain");
            }
        }
    }

    private void HandleNavigationCompleted(object sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        if (IsDisposed || Disposing || view.IsDisposed) return;
        // Rejected links leave the working page alive; they are not a failed startup.
        if (e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
        Log(e.IsSuccess ? "Navigation completed." : "Navigation failed: " + e.WebErrorStatus);
        if (!e.IsSuccess) ShowStartupFeedback(L("界面加载失败，请重试。", "The workspace could not load. Please retry.", "介面載入失敗，請重試。"));
    }

    private bool IsWorkspacePage(Uri uri)
    {
        return AiService.IsTrustedSource(uri, workspaceHost) &&
            (uri.AbsolutePath == "/" || uri.AbsolutePath.Equals("/index.html", StringComparison.OrdinalIgnoreCase));
    }

    private void HandleNavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e)
    {
        Uri uri;
        if (Uri.TryCreate(e.Uri, UriKind.Absolute, out uri) && IsWorkspacePage(uri)) {
            // A second top-level navigation would destroy unsaved input and
            // bypass the close handshake. Startup retries run before ready.
            if (bridgeReady) { e.Cancel = true; return; }
            foreach (string entry in spaceScopes.Keys.ToArray()) ClearSpaceScope(entry);
            return;
        }
        // The title bar, editor and close/storage handshake all belong to this
        // document. Cancel before invoking the OS, including links in previews
        // and browser-default actions that bypass frontend click handlers.
        e.Cancel = true;
        OpenExternalLink(e.Uri);
    }

    private void HandleNewWindow(object sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        e.Handled = true;
        OpenExternalLink(e.Uri);
    }

    private void OpenExternalLink(string address)
    {
        try
        {
            Uri uri;
            if (Uri.TryCreate(address, UriKind.Absolute, out uri) &&
                (uri.Scheme == "https" || uri.Scheme == "http" || uri.Scheme == "mailto") &&
                uri.Host != LegacyHost && uri.Host != LocalHost && uri.Host != "moon-file.local")
                Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
        }
        catch (Exception error) { Log("External link could not be opened: " + error.GetType().Name); }
    }

    private void HandleDragEnter(object sender, DragEventArgs e)
    {
        e.Effect = e.Data != null && e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
    }

    private void HandleDrop(object sender, DragEventArgs e)
    {
        if (e.Data == null || !e.Data.GetDataPresent(DataFormats.FileDrop)) return;
        string[] files = e.Data.GetData(DataFormats.FileDrop) as string[];
        if (files != null && bridgeReady) ReceivePaths(files);
    }

    internal void OpenExternalDocuments(IEnumerable<string> args)
    {
        string path = FirstMarkdownPath(args);
        if (path != null)
        {
            QueuePendingDocument(path);
            SendPendingDocument();
            Log("External document received.");
        }
        RestoreVisibility();
    }

    private void QueuePendingDocument(string path)
    {
        if (String.IsNullOrWhiteSpace(path) || nativeOutputClosing || IsDisposed) return;
        if (pendingDocuments.Count >= NativeSourceCatalog.MaxPending) {
            NativeTheme.ShowMessage(this, theme, L("待打开文件过多，请等待当前文件处理后重试。", "Too many files are waiting to open. Wait for the current files and try again.", "待開啟檔案過多，請等待目前檔案處理後重試。"), "Malo", L("关闭", "Close", "關閉")); return;
        }
        var reservation = Sources.Reserve(Path.GetFullPath(path));
        // Observe a reservation rejected before the frontend ever becomes ready;
        // the queue still owns its exact outcome and never fabricates a token.
        reservation.ContinueWith(task => { var ignored = task.Exception; }, System.Threading.Tasks.TaskContinuationOptions.OnlyOnFaulted);
        pendingDocuments.Enqueue(new PendingDocumentOpen { Path = path, Reservation = reservation });
    }
    private async System.Threading.Tasks.Task DrainPendingDocuments()
    {
        while (pendingDocuments.Count > 0) {
            var pending = pendingDocuments.Dequeue();
            try { var ticket = await pending.Reservation; await Sources.RejectFailed(ticket); }
            catch (Exception error) { Log("Pending source reservation ended: " + error.GetType().Name); }
        }
    }
    private async void SendPendingDocument()
    {
        if (!bridgeReady || nativeOutputClosing || pendingDocumentsDispatching) return;
        pendingDocumentsDispatching = true;
        try {
            while (bridgeReady && !nativeOutputClosing && pendingDocuments.Count > 0) {
                var pending = pendingDocuments.Dequeue();
                await SendReservedDocument(pending.Path, true, pending.Reservation);
            }
            // Post the startup barrier on the same queue as the launch documents.
            // Source/adoption replies must keep flowing while file reads await I/O.
            if (startupReadyPending && bridgeReady && !nativeOutputClosing && !IsDisposed && !Disposing && !view.IsDisposed) {
                startupReadyPending = false;
                try {
                    view.CoreWebView2.PostWebMessageAsJson("{\"type\":\"startup-native-ready\"}");
                    StartupMark("native-ready");
                } catch (Exception error) { Log("Startup notification failed: " + error.GetType().Name); }
            }
        } finally { pendingDocumentsDispatching = false; }
    }

    private System.Threading.Tasks.Task<bool> SendDocument(string path, bool report = true)
    { return SendReservedDocument(path, report, null); }

    private async System.Threading.Tasks.Task<bool> SendReservedDocument(string path, bool report, System.Threading.Tasks.Task<NativeSourceTicket> reservation, string importBatchId = null, int importIndex = -1, Action<string> onFailure = null)
    {
        if (!bridgeReady || nativeOutputClosing || !IsMarkdownPath(path)) {
            if (reservation != null) { var abandoned = await reservation; await Sources.RejectFailed(abandoned); }
            return false;
        }
        var finished = new System.Threading.Tasks.TaskCompletionSource<bool>(); nativeOpens.Add(finished.Task);
        NativeSourceTicket ticket = null; bool posted = false, postAttempted = false;
        Exception failure = null;
        try
        {
            ticket = await (reservation ?? Sources.Reserve(Path.GetFullPath(path)));
            // Even an already completed reservation must leave the bridge event
            // before an encoding chooser can enter its modal loop.
            await System.Threading.Tasks.Task.Yield();
            if (nativeOutputClosing || !bridgeReady) throw new DocumentFileError("cancelled", "Document opening was cancelled during close.");
            DocumentFile document = await ReadOpenedDocument(path);
            if (nativeOutputClosing || !bridgeReady) throw new DocumentFileError("cancelled", "Document opening was cancelled during close.");
            GrantFile(document.filePath);
            string json = serializer.Serialize(new
            {
                type = "open-document",
                name = Path.GetFileName(path),
                content = document.content,
                filePath = document.filePath,
                assetRoot = document.assetRoot,
                fileVersion = document.fileVersion,
                encoding = document.encoding,
                lineEnding = document.lineEnding,
                fileKind = document.fileKind,
                importBatchId = importBatchId, importIndex = importIndex,
                sourceToken = ticket.token, sourceEpoch = ticket.epoch, sourceOwner = ticket.ownerId, sourceHostSessionId = Sources.SessionId
            });
            postAttempted = true;
            view.CoreWebView2.PostWebMessageAsJson(json);
            posted = true;
        }
        catch (Exception error)
        {
            failure = error;
        }
        try {
            // A thrown delivery may have an unknown receiver outcome. Retain
            // its pending protection rather than guessing it was not received.
            if (!postAttempted && ticket != null) await Sources.RejectFailed(ticket);
            if (report && !nativeOutputClosing && !IsDisposed && failure != null && !(failure is DocumentFileError && ((DocumentFileError)failure).Code == "cancelled")) NativeTheme.ShowMessage(this, theme, L("无法打开文档。", "Unable to open document.", "無法開啟文件。") + "\r\n\r\n" + failure.Message, "Malo", L("关闭", "Close", "關閉"));
            if (!posted && onFailure != null) onFailure(postAttempted ? "delivery-unconfirmed" : failure is DocumentFileError ? ((DocumentFileError)failure).Code : "read-failed");
            return posted;
        } finally {
            nativeOpens.Remove(finished.Task); finished.TrySetResult(true);
        }
    }

    private static string FirstMarkdownPath(IEnumerable<string> args)
    {
        if (args == null) return null;
        foreach (string value in args)
            if (IsMarkdownPath(value)) return Path.GetFullPath(value);
        return null;
    }

    private static string FirstMarkdownPathFromDrop(IDataObject data)
    {
        if (data == null || !data.GetDataPresent(DataFormats.FileDrop)) return null;
        string[] files = data.GetData(DataFormats.FileDrop) as string[];
        return FirstMarkdownPath(files);
    }

    private static bool IsMarkdownPath(string value)
    {
        if (String.IsNullOrWhiteSpace(value) || !File.Exists(value)) return false;
        return HasTextDocumentExtension(value);
    }

    private static bool HasTextDocumentExtension(string value)
    {
        string extension = Path.GetExtension(value);
        return extension.Equals(".md", StringComparison.OrdinalIgnoreCase)
            || extension.Equals(".markdown", StringComparison.OrdinalIgnoreCase)
            || extension.Equals(".txt", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsImageExtension(string extension)
    {
        return extension == ".png" || extension == ".jpg" || extension == ".jpeg"
            || extension == ".gif" || extension == ".webp" || extension == ".bmp"
            || extension == ".svg";
    }

    private static string ImageContentType(string extension)
    {
        if (extension == ".jpg" || extension == ".jpeg") return "image/jpeg";
        if (extension == ".gif") return "image/gif";
        if (extension == ".webp") return "image/webp";
        if (extension == ".bmp") return "image/bmp";
        if (extension == ".svg") return "image/svg+xml";
        return "image/png";
    }

    private void Log(string message)
    {
        try
        {
            string folder = dataDirectory;
            Directory.CreateDirectory(folder);
            File.AppendAllText(Path.Combine(folder, "startup.log"), DateTime.Now.ToString("s") + " " + message + Environment.NewLine);
        }
        catch { }
    }
}

// Kept beside ReaderForm so every existing explicit native compile source list
// includes the read-only original service without changing build entry points.
internal sealed class OriginalFile
{
    public string name { get; set; }
    public string filePath { get; set; }
    public string byteVersion { get; set; }
    public long byteLength { get; set; }
    public string mediaType { get; set; }
    public string base64 { get; set; }
}

internal sealed class OriginalFileStat
{
    public string filePath { get; set; }
    public bool exists { get; set; }
    public string byteVersion { get; set; }
    public long? byteLength { get; set; }
}

internal static class OriginalFiles
{
    internal const int MaxBytes = 32 * 1024 * 1024;

    internal static string FullPath(string path)
    {
        if (String.IsNullOrEmpty(path) || path.Length > 32767 ||
            !(path.Length > 2 && Char.IsLetter(path[0]) && path[1] == ':' && (path[2] == '\\' || path[2] == '/')) && !path.StartsWith(@"\\", StringComparison.Ordinal) ||
            path.IndexOfAny(Path.GetInvalidPathChars()) >= 0 || path.IndexOf('*') >= 0 || path.IndexOf('?') >= 0 ||
            (path.Length > 2 && path.Substring(2).IndexOf(':') >= 0) ||
            path.StartsWith(@"\\.\", StringComparison.Ordinal) || path.StartsWith(@"\\?\", StringComparison.Ordinal))
            throw new DocumentFileError("invalid-path", "Use an absolute original file path.");
        string full;
        try { full = Path.GetFullPath(path); }
        catch (ArgumentException) { throw new DocumentFileError("invalid-path", "Use an absolute original file path."); }
        catch (NotSupportedException) { throw new DocumentFileError("invalid-path", "Use an absolute original file path."); }
        catch (PathTooLongException) { throw new DocumentFileError("invalid-path", "Use an absolute original file path."); }
        if ((full.Length > 2 && full.Substring(2).IndexOf(':') >= 0) ||
            !(full.Length > 2 && Char.IsLetter(full[0]) && full[1] == ':' && full[2] == Path.DirectorySeparatorChar) && !full.StartsWith(@"\\", StringComparison.Ordinal))
            throw new DocumentFileError("invalid-path", "Use an absolute original file path.");
        string extension = Path.GetExtension(full).ToLowerInvariant();
        if (extension != ".pdf" && extension != ".png" && extension != ".jpg" && extension != ".jpeg" && extension != ".webp")
            throw new DocumentFileError("unsupported-format", "Use a PDF, PNG, JPEG or WebP original.");
        return full;
    }

    internal static OriginalFileStat Stat(string path, System.Threading.CancellationToken cancellation = default(System.Threading.CancellationToken))
    {
        string full = FullPath(path);
        cancellation.ThrowIfCancellationRequested();
        try {
            using (FileStream stream = new FileStream(full, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (System.Security.Cryptography.SHA256 hash = System.Security.Cryptography.SHA256.Create()) {
                byte[] buffer = new byte[64 * 1024];
                long length = 0;
                while (true) {
                    cancellation.ThrowIfCancellationRequested();
                    int read = stream.Read(buffer, 0, buffer.Length);
                    if (read == 0) break;
                    hash.TransformBlock(buffer, 0, read, buffer, 0); length += read;
                }
                cancellation.ThrowIfCancellationRequested();
                hash.TransformFinalBlock(buffer, 0, 0);
                return new OriginalFileStat { filePath = full, exists = true, byteVersion = Hex(hash.Hash), byteLength = length };
            }
        } catch (FileNotFoundException) { return new OriginalFileStat { filePath = full, exists = false, byteVersion = null, byteLength = null }; }
          catch (DirectoryNotFoundException) { return new OriginalFileStat { filePath = full, exists = false, byteVersion = null, byteLength = null }; }
    }

    internal static OriginalFile Read(string path, string expectedVersion = null, System.Threading.CancellationToken cancellation = default(System.Threading.CancellationToken))
    {
        string full = FullPath(path);
        if (expectedVersion != null && !IsVersion(expectedVersion))
            throw new DocumentFileError("invalid-request", "Expected original version must be a lowercase SHA-256 digest.");
        cancellation.ThrowIfCancellationRequested();
        byte[] bytes; string version;
        using (FileStream stream = new FileStream(full, FileMode.Open, FileAccess.Read, FileShare.Read))
            bytes = ReadBytes(stream, cancellation, out version);
        if (expectedVersion != null && !String.Equals(expectedVersion, version, StringComparison.Ordinal))
            throw new DocumentFileError("changed", "The original changed before it was read.");
        string mediaType = MediaType(bytes);
        string extension = Path.GetExtension(full).ToLowerInvariant();
        if ((extension == ".pdf" && mediaType != "application/pdf") || (extension == ".png" && mediaType != "image/png") ||
            ((extension == ".jpg" || extension == ".jpeg") && mediaType != "image/jpeg") || (extension == ".webp" && mediaType != "image/webp"))
            throw new DocumentFileError("invalid-original", "The original signature does not match its extension.");
        cancellation.ThrowIfCancellationRequested();
        string base64 = Convert.ToBase64String(bytes);
        cancellation.ThrowIfCancellationRequested();
        return new OriginalFile { name = Path.GetFileName(full), filePath = full, byteVersion = version, byteLength = bytes.Length, mediaType = mediaType, base64 = base64 };
    }

    internal static byte[] ReadBytes(Stream stream, System.Threading.CancellationToken cancellation, out string version)
    {
        cancellation.ThrowIfCancellationRequested();
        long length = stream.Length;
        if (length > MaxBytes) throw new DocumentFileError("original-too-large", "Originals must be at most 32 MiB.");
        if (length <= 0) throw new DocumentFileError("invalid-original", "The original is empty.");
        byte[] bytes = new byte[(int)length];
        using (System.Security.Cryptography.SHA256 hash = System.Security.Cryptography.SHA256.Create()) {
            int offset = 0;
            while (offset < bytes.Length) {
                cancellation.ThrowIfCancellationRequested();
                int read = stream.Read(bytes, offset, Math.Min(64 * 1024, bytes.Length - offset));
                if (read == 0) throw new DocumentFileError("changed", "The original changed while reading.");
                hash.TransformBlock(bytes, offset, read, bytes, offset); offset += read;
            }
            cancellation.ThrowIfCancellationRequested();
            if (stream.Length != length || stream.ReadByte() != -1) throw new DocumentFileError("changed", "The original changed while reading.");
            hash.TransformFinalBlock(bytes, 0, 0); version = Hex(hash.Hash);
        }
        return bytes;
    }

    private static string Hex(byte[] hash) { return BitConverter.ToString(hash).Replace("-", "").ToLowerInvariant(); }
    private static bool IsVersion(string value)
    {
        if (value.Length != 64) return false;
        foreach (char c in value) if (!(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f')) return false;
        return true;
    }
    private static string MediaType(byte[] bytes)
    {
        if (bytes.Length >= 5 && System.Text.Encoding.ASCII.GetString(bytes, 0, 5) == "%PDF-") return "application/pdf";
        if (bytes.Length >= 8 && bytes[0] == 137 && bytes[1] == 80 && bytes[2] == 78 && bytes[3] == 71 && bytes[4] == 13 && bytes[5] == 10 && bytes[6] == 26 && bytes[7] == 10) return "image/png";
        if (bytes.Length >= 3 && bytes[0] == 255 && bytes[1] == 216 && bytes[2] == 255) return "image/jpeg";
        if (bytes.Length >= 12 && System.Text.Encoding.ASCII.GetString(bytes, 0, 4) == "RIFF" && System.Text.Encoding.ASCII.GetString(bytes, 8, 4) == "WEBP") return "image/webp";
        throw new DocumentFileError("invalid-original", "Use a PDF, PNG, JPEG or WebP original with a valid signature.");
    }
}

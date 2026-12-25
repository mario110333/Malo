using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal sealed partial class ReaderForm {
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] private static extern int SetWindowLong(IntPtr window, int index, int value);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    private void ApplySnapFrame() {
        if (!IsHandleCreated) return;
        // Advertise native frame capabilities after creation: WinForms must keep
        // calculating client/restore sizes using the actual borderless layout.
        int style = GetWindowLong(Handle, -16);
        int next = fullscreen ? style & ~(0x00C00000 | 0x00040000 | 0x00010000) : style | 0x00C00000 | 0x00040000 | 0x00010000;
        if (next == style) return;
        SetWindowLong(Handle, -16, next);
        SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x37);
    }
    [StructLayout(LayoutKind.Sequential)] private struct WindowStyle { public int OldStyle; public int NewStyle; }
    [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr window);
    [StructLayout(LayoutKind.Sequential)] private struct NativeRect { public int Left; public int Top; public int Right; public int Bottom; }
    private bool captionPressed;
    private bool nativeSizeMove;
    private bool resizeBlocked;
    private const int ResizeBorder = 6;
    private Rectangle snapCaption;
    private Color captionBackground, captionForeground, captionHover, captionDown, captionFocus;
    private byte[] captionSurface;
    private float captionScale = 1;
    private bool captionHovered, captionFocused;
    private string lastWindowState;
    private sealed class CaptionRegion {
        public bool visible { get; set; }
        public double x { get; set; } public double y { get; set; }
        public double width { get; set; } public double height { get; set; }
        public double scale { get; set; }
        public string background { get; set; } public string foreground { get; set; }
        public string hover { get; set; } public string focusColor { get; set; }
        public string pressed { get; set; } public string surface { get; set; }
        public bool focus { get; set; }
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct TrackMouse { public int Size; public int Flags; public IntPtr Window; public int HoverTime; }
    [DllImport("user32.dll")] private static extern bool TrackMouseEvent(ref TrackMouse tracking);
    [DllImport("user32.dll")] private static extern bool ReleaseCapture();
    [DllImport("dwmapi.dll")] private static extern bool DwmDefWindowProc(IntPtr window, int message, IntPtr wParam, IntPtr lParam, out IntPtr result);

    private void ToggleMaximize() { if (fullscreen) SetFullscreen(false); else WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized; }
    private int ResizeHit(Point p) {
        bool left = p.X < ResizeBorder, right = p.X >= ClientSize.Width - ResizeBorder;
        bool top = p.Y < ResizeBorder, bottom = p.Y >= ClientSize.Height - ResizeBorder;
        return top ? (left ? 13 : right ? 14 : 12) : bottom ? (left ? 16 : right ? 17 : 15) : left ? 10 : right ? 11 : 1;
    }
    // WebView2 covers the whole client. Only a physical press on a sizing
    // edge may enter the OS modal sizing loop, never a scripted DOM click.
    private void BeginEdgeResize(string request, string source) {
        int hit;
        if (!bridgeReady || nativeSizeMove || resizeBlocked || fullscreen || WindowState != FormWindowState.Normal ||
            !Enabled || !Visible || startupFeedback.Visible || !String.Equals(source, WorkspaceUrl, StringComparison.Ordinal) ||
            !Int32.TryParse(request, out hit) || hit < 10 || hit > 17 || (Control.MouseButtons & MouseButtons.Left) == 0) return;
        Point screen = Control.MousePosition, point = PointToClient(screen);
        if (!ClientRectangle.Contains(point) || ResizeHit(point) != hit) return;
        ReleaseCapture();
        var down = Message.Create(Handle, 0xA1, new IntPtr(hit), new IntPtr((screen.Y << 16) | (screen.X & 0xffff)));
        DefWndProc(ref down); // WM_NCLBUTTONDOWN, after the WebView2 callback has returned.
    }
    private void SendWindowState(bool force = false) {
        if (!bridgeReady || view == null || view.CoreWebView2 == null || IsDisposed) return;
        string state = serializer.Serialize(new { type = "window-state", maximized = WindowState == FormWindowState.Maximized,
            fullscreen, sizing = nativeSizeMove, resizeBorder = ResizeBorder });
        if (!force && state == lastWindowState) return;
        lastWindowState = state; view.CoreWebView2.PostWebMessageAsJson(state);
    }
    private void ClearSnapCaption() {
        if (view == null || snapCaption.IsEmpty && view.Region == null) return;
        Rectangle old = snapCaption; snapCaption = Rectangle.Empty; captionHovered = false; captionSurface = null;
        if (captionPressed) { captionPressed = false; Capture = false; }
        Region previous = view.Region; view.Region = null;
        if (previous != null) previous.Dispose();
        if (!old.IsEmpty) Invalidate(old);
    }
    private void UpdateSnapCaption(string json) {
        if (nativeSizeMove) return;
        CaptionRegion data = serializer.Deserialize<CaptionRegion>(json);
        resizeBlocked = data == null || !data.visible;
        if (resizeBlocked || fullscreen || WindowState == FormWindowState.Minimized) { ClearSnapCaption(); return; }
        if (!(data.scale >= 0.5 && data.scale <= 8 && data.width >= 1 && data.width <= 128 && data.height >= 1 && data.height <= 128 && data.x >= 0 && data.y >= 0 && data.y <= 160)) { ClearSnapCaption(); return; }
        var cutout = Rectangle.FromLTRB((int)Math.Floor(data.x * data.scale), (int)Math.Floor(data.y * data.scale), (int)Math.Ceiling((data.x + data.width) * data.scale), (int)Math.Ceiling((data.y + data.height) * data.scale));
        if (!view.ClientRectangle.Contains(cutout)) { ClearSnapCaption(); return; }
        Color background = ColorTranslator.FromHtml(data.background), foreground = ColorTranslator.FromHtml(data.foreground), hover = ColorTranslator.FromHtml(data.hover), focus = ColorTranslator.FromHtml(data.focusColor);
        Rectangle next = cutout; next.Offset(view.Location);
        bool geometryChanged = snapCaption != next || view.Region == null;
        if (geometryChanged || captionBackground != background) captionSurface = null;
        if (!String.IsNullOrEmpty(data.surface) && next.Width <= 512 && next.Height <= 512) {
            int expected = next.Width * next.Height * 4;
            if (data.surface.Length == ((expected + 2) / 3) * 4) {
                try {
                    byte[] bytes = Convert.FromBase64String(data.surface);
                    if (bytes.Length == expected) captionSurface = bytes;
                } catch (FormatException) { captionSurface = null; }
            }
        }
        captionDown = String.IsNullOrEmpty(data.pressed) ? hover : ColorTranslator.FromHtml(data.pressed);
        Rectangle old = snapCaption; snapCaption = next; captionScale = (float)data.scale;
        captionBackground = background; captionForeground = foreground; captionHover = hover; captionFocus = focus; captionFocused = data.focus;
        if (geometryChanged) {
            // Clip only the WebView child. The top-level HWND retains its normal
            // rectangular region so Windows can own snap groups and hit testing.
            var region = new Region(view.ClientRectangle); region.Exclude(cutout);
            Region previous = view.Region; view.Region = region; if (previous != null) previous.Dispose();
        }
        if (old != snapCaption && !old.IsEmpty) Invalidate(old);
        Invalidate(snapCaption);
    }
    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        if (snapCaption.IsEmpty) return;
        if (captionSurface == null) {
            using (var background = new SolidBrush(captionBackground)) e.Graphics.FillRectangle(background, snapCaption);
        } else {
            var pinned = GCHandle.Alloc(captionSurface, GCHandleType.Pinned);
            try {
                using (var tile = new Bitmap(snapCaption.Width, snapCaption.Height, snapCaption.Width * 4,
                    System.Drawing.Imaging.PixelFormat.Format32bppRgb, pinned.AddrOfPinnedObject()))
                    e.Graphics.DrawImageUnscaled(tile, snapCaption.Location);
            } finally { pinned.Free(); }
        }
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        if (captionHovered) using (var brush = new SolidBrush(captionPressed ? captionDown : captionHover))
            e.Graphics.FillRectangle(brush, snapCaption);
        // Icon 06, 10 and 11. Their 24-unit viewBox occupies 16 CSS pixels.
        float unit = captionScale * 16f / 24f;
        float left = snapCaption.Left + snapCaption.Width / 2f - 12 * unit;
        // The resize edge crops the hit rectangle, not the icon's centre.
        float top = snapCaption.Bottom / 2f - 12 * unit;
        e.Graphics.PixelOffsetMode = PixelOffsetMode.Half;
        using (var pen = new Pen(captionForeground, 1.55f * unit)) {
            pen.StartCap = pen.EndCap = LineCap.Round;
            pen.LineJoin = LineJoin.Round;
            if (WindowState == FormWindowState.Maximized) {
                e.Graphics.DrawRectangle(pen, left + 4 * unit, top + 8 * unit, 12 * unit, 12 * unit);
                e.Graphics.DrawLines(pen, new[] {
                    new PointF(left + 8 * unit, top + 8 * unit), new PointF(left + 8 * unit, top + 4 * unit),
                    new PointF(left + 20 * unit, top + 4 * unit), new PointF(left + 20 * unit, top + 16 * unit),
                    new PointF(left + 16 * unit, top + 16 * unit)
                });
            } else e.Graphics.DrawRectangle(pen, left + 4.5f * unit, top + 4.5f * unit, 15 * unit, 15 * unit);
        }
        if (captionFocused) using (var pen = new Pen(captionFocus, 2 * captionScale)) {
            Rectangle inset = snapCaption; inset.Inflate(-(int)Math.Ceiling(2 * captionScale), -(int)Math.Ceiling(2 * captionScale));
            using (var shape = CaptionShape(inset, 4 * captionScale)) e.Graphics.DrawPath(pen, shape);
        }
    }
    private static GraphicsPath CaptionShape(Rectangle bounds, float radius) {
        var path = new GraphicsPath(); float diameter = Math.Min(radius * 2, Math.Min(bounds.Width, bounds.Height));
        path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90); path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
        path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90); path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90); path.CloseFigure(); return path;
    }
    private bool HandleSnapMessage(ref Message message) {
        // Preserve Windows activation and snap-group negotiation. While sizing,
        // use the existing HTML caption instead of rebuilding an HWND region
        // for every intermediate browser frame; restore the cutout on exit.
        if (message.Msg == 0x231) { nativeSizeMove = true; ClearSnapCaption(); SendWindowState(true); }
        else if (message.Msg == 0x232) { nativeSizeMove = false; SendWindowState(true); }
        if (message.Msg == 0x7C && message.WParam.ToInt64() == -16) { // WM_STYLECHANGING / GWL_STYLE
            WindowStyle style = (WindowStyle)Marshal.PtrToStructure(message.LParam, typeof(WindowStyle));
            style.NewStyle = fullscreen ? style.NewStyle & ~(0x00C00000 | 0x00040000 | 0x00010000) : style.NewStyle | 0x00C00000 | 0x00040000 | 0x00010000;
            Marshal.StructureToPtr(style, message.LParam, false);
        }
        // Keep system caption/thick-frame capabilities but use our existing
        // client-drawn title bar and explicit working-area maximization bounds.
        if (message.Msg == 0x83) { // WM_NCCALCSIZE: keep the invisible sizing frame outside the maximized client.
            if (!fullscreen && IsZoomed(Handle)) {
                NativeRect rect = (NativeRect)Marshal.PtrToStructure(message.LParam, typeof(NativeRect));
                Rectangle proposed = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
                Rectangle work = Screen.FromRectangle(proposed).WorkingArea;
                rect.Left = Math.Max(rect.Left, work.Left); rect.Top = Math.Max(rect.Top, work.Top);
                rect.Right = Math.Min(rect.Right, work.Right); rect.Bottom = Math.Min(rect.Bottom, work.Bottom);
                Marshal.StructureToPtr(rect, message.LParam, false);
            }
            message.Result = IntPtr.Zero; return true;
        }
        if (message.Msg == 0xA1 && message.WParam.ToInt64() == 9 && !fullscreen) {
            captionHovered = captionPressed = true; Capture = true; Invalidate(snapCaption); message.Result = IntPtr.Zero; return true;
        }
        if (message.Msg == 0x200 && captionPressed) { // WM_MOUSEMOVE during capture uses client coordinates.
            Point point = new Point(unchecked((short)message.LParam.ToInt64()), unchecked((short)(message.LParam.ToInt64() >> 16)));
            bool inside = snapCaption.Contains(point);
            if (inside != captionHovered) { captionHovered = inside; Invalidate(snapCaption); }
        }
        if (message.Msg == 0x202 && captionPressed) {
            Point point = new Point(unchecked((short)message.LParam.ToInt64()), unchecked((short)(message.LParam.ToInt64() >> 16)));
            bool activate = snapCaption.Contains(point);
            captionPressed = false; captionHovered = activate; Capture = false;
            Invalidate(snapCaption);
            if (activate) ToggleMaximize();
            message.Result = IntPtr.Zero; return true;
        }
        if (message.Msg == 0x215 && captionPressed) { captionHovered = captionPressed = false; Invalidate(snapCaption); } // lost capture
        if (message.Msg == 0x84 && !fullscreen && !snapCaption.IsEmpty) {
            Point point = PointToClient(new Point(unchecked((short)message.LParam.ToInt64()), unchecked((short)(message.LParam.ToInt64() >> 16))));
            if (snapCaption.Contains(point)) { message.Result = new IntPtr(9); return true; } // HTMAXBUTTON
        }
        if (message.Msg == 0xA0) { // WM_NCMOUSEMOVE
            bool hovered = message.WParam.ToInt64() == 9;
            if (captionHovered != hovered) {
                captionHovered = hovered;
                Invalidate(snapCaption);
                if (hovered) { var tracking = new TrackMouse { Size = Marshal.SizeOf(typeof(TrackMouse)), Flags = 0x12, Window = Handle }; TrackMouseEvent(ref tracking); }
            }
        } else if (message.Msg == 0x2A2 && captionHovered && !captionPressed) { captionHovered = false; Invalidate(snapCaption); } // WM_NCMOUSELEAVE
        if (message.Msg == 0xA0 || message.Msg == 0xA1 || message.Msg == 0xA2 || message.Msg == 0x2A2) {
            IntPtr result;
            if (DwmDefWindowProc(Handle, message.Msg, message.WParam, message.LParam, out result)) { message.Result = result; return true; }
        }
        return false;
    }
}

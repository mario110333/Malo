using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

// Theme IDs are shared with the frontend; compatibility profile paths stay unchanged.
internal static class NativeTheme
{
    private static readonly Icon ApplicationIcon = LoadApplicationIcon();
    private static Icon LoadApplicationIcon()
    {
        try {
            string path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Malo.ico");
            return File.Exists(path) ? new Icon(path) : null;
        } catch { return null; }
    }
    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    internal static string Normalize(string theme)
    {
        return IsDark(theme) ? "dark" : "light";
    }
    internal static bool IsDark(string theme) { return theme == "dark" || theme == "ink"; }
    internal static Color Background(string theme)
    {
        return IsDark(theme) ? Color.FromArgb(28, 28, 29) : Color.FromArgb(255, 255, 255);
    }
    internal static Color Foreground(string theme)
    {
        return IsDark(theme) ? Color.FromArgb(212, 209, 203) : Color.FromArgb(44, 51, 50);
    }
    internal static Color Surface(string theme)
    {
        return IsDark(theme) ? Color.FromArgb(48, 48, 49) : Color.FromArgb(236, 241, 239);
    }
    internal static Color Border(string theme)
    {
        return IsDark(theme) ? Color.FromArgb(61, 61, 62) : Color.FromArgb(225, 231, 230);
    }
    internal static void Apply(Form form, string theme)
    {
        form.BackColor = Background(theme); form.ForeColor = Foreground(theme);
        if (ApplicationIcon != null) form.Icon = ApplicationIcon;
        if (form.IsHandleCreated) ApplyCaption(form.Handle, theme);
    }
    internal static void ApplyCaption(IntPtr window, string theme)
    {
        int dark = IsDark(theme) ? 1 : 0;
        try { DwmSetWindowAttribute(window, 20, ref dark, sizeof(int)); } catch { }
    }
    internal static void ShowMessage(Form owner, string theme, string message, string title, string closeLabel)
    {
        Confirm(owner, theme, message, title, closeLabel, null);
    }
    internal static bool Confirm(Form owner, string theme, string message, string title, string closeLabel, string actionLabel)
    {
        using (var dialog = new Form()) {
            dialog.Text = title; dialog.StartPosition = FormStartPosition.CenterParent;
            dialog.MinimumSize = new Size(480, 240); dialog.ClientSize = new Size(600, 300);
            dialog.MaximizeBox = false; dialog.MinimizeBox = false; dialog.ShowInTaskbar = false;
            dialog.AutoScaleMode = AutoScaleMode.Dpi; dialog.Font = new Font("Microsoft YaHei UI", 9.5f);
            Apply(dialog, theme); dialog.HandleCreated += (sender, args) => ApplyCaption(dialog.Handle, theme);
            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(24), RowCount = 2, ColumnCount = 1 };
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            var body = new TextBox { Multiline = true, ReadOnly = true, BorderStyle = BorderStyle.None, Dock = DockStyle.Fill,
                BackColor = dialog.BackColor, ForeColor = dialog.ForeColor, ScrollBars = ScrollBars.Vertical, Text = message, TabStop = false };
            var actions = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, FlowDirection = FlowDirection.RightToLeft };
            var close = new Button { Text = closeLabel, AutoSize = true, MinimumSize = new Size(84, 34), FlatStyle = FlatStyle.Flat,
                BackColor = dialog.BackColor, ForeColor = dialog.ForeColor, DialogResult = DialogResult.Cancel };
            close.FlatAppearance.BorderColor = Border(theme); actions.Controls.Add(close);
            if (!String.IsNullOrEmpty(actionLabel)) {
                var accept = new Button { Text = actionLabel, AutoSize = true, MinimumSize = new Size(84, 34), FlatStyle = FlatStyle.Flat,
                    BackColor = dialog.BackColor, ForeColor = dialog.ForeColor, DialogResult = DialogResult.OK };
                accept.FlatAppearance.BorderColor = Border(theme); actions.Controls.Add(accept);
            }
            layout.Controls.Add(body, 0, 0); layout.Controls.Add(actions, 0, 1); dialog.Controls.Add(layout);
            dialog.AcceptButton = close; dialog.CancelButton = close; dialog.Shown += (sender, args) => close.Focus();
            return dialog.ShowDialog(owner) == DialogResult.OK;
        }
    }
}

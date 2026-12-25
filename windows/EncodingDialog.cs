using System;
using System.Drawing;
using System.Windows.Forms;

internal sealed class EncodingDialog : Form
{
    internal DocumentFile SelectedDocument { get; private set; }
    private readonly string path;
    private readonly Func<string, string, string, string> translate;
    private readonly ComboBox choices = new ComboBox();
    private readonly TextBox preview = new TextBox();
    private readonly Label status = new Label();
    private readonly Button confirm = new Button();
    private readonly string[] codecs = { "gb18030", "utf-8", "utf-16le-no-bom", "utf-16be-no-bom" };

    internal EncodingDialog(string filePath, Func<string, string, string, string> localize, bool dark)
        : this(filePath, localize, dark ? "dark" : "light") { }

    internal EncodingDialog(string filePath, Func<string, string, string, string> localize, string theme = "light")
    {
        path = filePath; translate = localize;
        Text = "Malo · " + translate("选择文本编码", "Choose text encoding", "選擇文字編碼");
        StartPosition = FormStartPosition.CenterParent;
        MinimumSize = new Size(480, 360); ClientSize = new Size(680, 460);
        NativeTheme.Apply(this, theme);
        HandleCreated += (sender, args) => NativeTheme.ApplyCaption(Handle, theme);
        Font = new Font("Microsoft YaHei UI", 9.5f);
        MinimizeBox = false; MaximizeBox = false; ShowInTaskbar = false;
        AutoScaleMode = AutoScaleMode.Dpi;
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(24), RowCount = 5, ColumnCount = 1, AutoScroll = true };
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.Controls.Add(new Label { AutoSize = true, MaximumSize = new Size(630, 0), Text =
            translate("无法自动识别编码。请选择编码并核对预览；打开不会修改原文件。", "Select an encoding and check the preview. Opening does not modify the source file.", "無法自動識別編碼。請選擇編碼並核對預覽；開啟不會修改原檔。") }, 0, 0);
        choices.Name = "encoding-choice"; choices.DropDownStyle = ComboBoxStyle.DropDownList;
        // Windows visual styles paint DropDownList white unless its item is drawn
        // explicitly, which would otherwise make light ink-theme text unreadable.
        choices.DrawMode = DrawMode.OwnerDrawFixed;
        choices.DrawItem += (sender, args) => {
            if (args.Index < 0) return;
            using (var background = new SolidBrush(NativeTheme.Surface(theme))) args.Graphics.FillRectangle(background, args.Bounds);
            using (var foreground = new SolidBrush(ForeColor)) args.Graphics.DrawString(Convert.ToString(choices.Items[args.Index]), choices.Font, foreground,
                args.Bounds.X + 4, args.Bounds.Y + Math.Max(0, (args.Bounds.Height - choices.Font.Height) / 2));
            args.DrawFocusRectangle();
        };
        choices.Dock = DockStyle.Top;
        choices.Items.AddRange(new object[] { "GB18030", "UTF-8", "UTF-16 LE (no BOM)", "UTF-16 BE (no BOM)" });
        layout.Controls.Add(choices, 0, 1);
        preview.Name = "encoding-preview"; preview.Multiline = true; preview.ReadOnly = true;
        preview.BackColor = choices.BackColor = NativeTheme.Surface(theme);
        preview.ForeColor = choices.ForeColor = ForeColor;
        preview.Dock = DockStyle.Fill; preview.ScrollBars = ScrollBars.Both; preview.WordWrap = false;
        preview.Font = new Font("Microsoft YaHei", 10); layout.Controls.Add(preview, 0, 2);
        status.AutoSize = true; status.MaximumSize = new Size(630, 0); layout.Controls.Add(status, 0, 3);
        var buttons = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft };
        var cancel = new Button { AutoSize = true, Text = translate("取消", "Cancel", "取消"), DialogResult = DialogResult.Cancel };
        confirm.Name = "encoding-confirm"; confirm.AutoSize = true; confirm.Text = translate("按此编码打开", "Open with this encoding", "以此編碼開啟");
        confirm.DialogResult = DialogResult.OK;
        foreach (Button button in new[] { cancel, confirm }) {
            button.FlatStyle = FlatStyle.Flat; button.MinimumSize = new Size(84, 34);
            button.FlatAppearance.BorderColor = NativeTheme.Border(theme);
            button.BackColor = BackColor; button.ForeColor = ForeColor;
        }
        buttons.Controls.Add(cancel); buttons.Controls.Add(confirm); layout.Controls.Add(buttons, 0, 4);
        Controls.Add(layout); AcceptButton = confirm; CancelButton = cancel;
        choices.SelectedIndexChanged += delegate { UpdatePreview(); };
        choices.SelectedIndex = 0;
    }

    private void UpdatePreview()
    {
        SelectedDocument = null; confirm.Enabled = false;
        try
        {
            DocumentFile document = DocumentFiles.Read(path, codecs[choices.SelectedIndex]);
            preview.Text = document.content.Substring(0, Math.Min(document.content.Length, 8000));
            status.Text = translate("请确认中文、标点和换行是否正确。预览最多显示 8000 个字符。", "Check the text and punctuation. Preview shows up to 8,000 characters.", "請確認中文、標點和換行是否正確。預覽最多顯示 8000 個字元。");
            SelectedDocument = document; confirm.Enabled = true;
        }
        catch (Exception)
        {
            preview.Text = "";
            status.Text = translate("无法使用此编码读取，请选择其他编码或取消。", "Cannot read using this encoding. Choose another or cancel.", "無法使用此編碼讀取，請選擇其他編碼或取消。");
        }
    }
}

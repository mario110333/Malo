using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;

internal static class EncodingDialogTests
{
    static void Check(bool value, string name) { if (!value) throw new Exception(name); Console.WriteLine("PASS: " + name); }
    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            Application.EnableVisualStyles();
            Directory.CreateDirectory(args[0]);
            string path = Path.Combine(args[0], "gb18030.md");
            var original = DocumentFiles.Save(path, "# 编码预览\r\n\r\n请检查中文和标点：你好，月读。\r\nOpening does not modify this file.", "gb18030", null);
            using (var dialog = new EncodingDialog(path, (cn, en, tw) => cn))
            {
                var choices = (ComboBox)dialog.Controls.Find("encoding-choice", true)[0];
                var button = (Button)dialog.Controls.Find("encoding-confirm", true)[0];
                Check(button.Enabled && dialog.SelectedDocument.content.Contains("你好，月读"), "GB18030 preview");
                choices.SelectedIndex = 1;
                Check(!button.Enabled && dialog.SelectedDocument == null, "invalid encoding cannot confirm");
                choices.SelectedIndex = 0;
                Check(button.Enabled, "valid selection can recover");
                Check(((Button)dialog.CancelButton).DialogResult == DialogResult.Cancel, "cancel does not accept preview");
                dialog.Opacity = 0; dialog.StartPosition = FormStartPosition.Manual;
                dialog.Location = new Point(-20000, -20000); dialog.Show();
                Application.DoEvents(); dialog.PerformLayout();
                using (Bitmap bitmap = new Bitmap(dialog.Width, dialog.Height))
                { dialog.DrawToBitmap(bitmap, new Rectangle(0, 0, bitmap.Width, bitmap.Height)); bitmap.Save(Path.Combine(args[0], "encoding-dialog.png")); }
                dialog.Hide();
            }
            Check(DocumentFiles.Read(path, "gb18030").fileVersion == original.fileVersion, "preview and dismissal leave source unchanged");
            using (var dialog = new EncodingDialog(path, (cn, en, tw) => cn, true))
            {
                dialog.Size = new Size(480, 360);
                dialog.Opacity = 0; dialog.StartPosition = FormStartPosition.Manual;
                dialog.Location = new Point(-20000, -20000); dialog.Show();
                Application.DoEvents(); dialog.PerformLayout();
                using (Bitmap bitmap = new Bitmap(dialog.Width, dialog.Height))
                { dialog.DrawToBitmap(bitmap, new Rectangle(0, 0, bitmap.Width, bitmap.Height)); bitmap.Save(Path.Combine(args[0], "encoding-dialog-dark-narrow.png")); }
                dialog.Hide();
            }
            string utf16 = Path.Combine(args[0], "utf16.md");
            DocumentFiles.Save(utf16, "# No BOM\r\n中文", "utf-16le-no-bom", null);
            using (var dialog = new EncodingDialog(utf16, (cn, en, tw) => en))
            {
                ((ComboBox)dialog.Controls.Find("encoding-choice", true)[0]).SelectedIndex = 2;
                Check(dialog.SelectedDocument.encoding == "utf-16le-no-bom" && dialog.SelectedDocument.content.Contains("中文"), "UTF16 no-BOM choice");
            }
            Console.WriteLine("ALL PASS: 6 dialog checks; " + args[0]); return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}

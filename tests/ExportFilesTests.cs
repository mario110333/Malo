using System;
using System.IO;
using System.Text;

internal static class ExportFilesTests
{
    static int checks;
    static readonly byte[] Product = new byte[] { 80, 75, 3, 4, 0, 255, 128, 10, 13, 239, 187, 191 };
    static void Check(bool ok, string label) { if (!ok) throw new Exception(label); checks++; Console.WriteLine("PASS: " + label); }
    static bool Same(string path, byte[] expected) { return File.Exists(path) && DocumentFiles.Version(File.ReadAllBytes(path)) == DocumentFiles.Version(expected); }
    static string Prepared(string root, string name) { string path = Path.Combine(root, ".prepared-" + name); File.WriteAllBytes(path, Product); return path; }
    static DocumentFileError Reject(string code, Action action) {
        try { action(); } catch (DocumentFileError failure) { if (failure.Code != code) throw; return failure; }
        throw new Exception("Expected " + code);
    }
    static int Main(string[] args) {
        try {
            string root = args[0]; Directory.CreateDirectory(root);
            string target = Path.Combine(root, "new.docx"), prepared = Prepared(root, "new");
            DocumentExports.CommitPreparedFile(prepared, DocumentExports.CaptureTargetVersion(target), null);
            Check(Same(target, Product) && !File.Exists(prepared), "new binary output preserves exact non-text bytes");

            byte[] before = Encoding.UTF8.GetBytes("old output \u4eba\u5de5\u4fee\u6539");
            prepared = Prepared(root, "replace"); File.WriteAllBytes(target, before);
            string backup = DocumentExports.CommitPreparedFile(prepared, DocumentExports.CaptureTargetVersion(target), null);
            Check(Same(target, Product) && Same(backup, before) && !File.Exists(prepared), "existing output replaced with byte-exact old version recovery");

            foreach (string change in new[] { "changed", "deleted", "created" }) {
                target = Path.Combine(root, change + ".docx");
                if (change != "created") File.WriteAllBytes(target, before);
                ExportTargetVersion selected = DocumentExports.CaptureTargetVersion(target);
                byte[] external = Encoding.UTF8.GetBytes("external " + change);
                if (change == "deleted") File.Delete(target); else File.WriteAllBytes(target, external);
                prepared = Prepared(root, change);
                DocumentFileError conflict = Reject("export-conflict", () => DocumentExports.CommitPreparedFile(prepared, selected, null));
                Check((change == "deleted" ? !File.Exists(target) : Same(target, external)) && Same(prepared, Product) && conflict.RecoveryPath == prepared && conflict.OutputOutcome == "not-committed", "selected target " + change + " preserves external state and prepared output");
            }

            target = Path.Combine(root, "late-created.docx"); prepared = Prepared(root, "late-created");
            var absent = DocumentExports.CaptureTargetVersion(target);
            byte[] competing = Encoding.UTF8.GetBytes("created after final check");
            DocumentFileError late = Reject("export-conflict", () => DocumentExports.CommitPreparedFile(prepared, absent, () => File.WriteAllBytes(target, competing)));
            Check(Same(target, competing) && Same(prepared, Product) && late.OutputOutcome == "not-committed", "real Move refuses target created in final race window");

            target = Path.Combine(root, "late-replaced.docx"); File.WriteAllBytes(target, before); prepared = Prepared(root, "late-replaced");
            var present = DocumentExports.CaptureTargetVersion(target);
            late = Reject("export-conflict-recovery", () => DocumentExports.CommitPreparedFile(prepared, present, () => File.WriteAllBytes(target, competing)));
            Check(Same(target, Product) && Same(late.RecoveryPath, competing) && late.OutputPath == target && late.OutputOutcome == "committed-with-recovery", "real Replace detects final race and preserves competing bytes with truthful committed outcome");

            target = Path.Combine(root, "late-deleted.docx"); File.WriteAllBytes(target, before); prepared = Prepared(root, "late-deleted");
            present = DocumentExports.CaptureTargetVersion(target);
            late = Reject("export-commit-unknown", () => DocumentExports.CommitPreparedFile(prepared, present, () => File.Delete(target)));
            Check(!File.Exists(target) && Same(prepared, Product) && late.OutputOutcome == "unknown", "selected existing target never switches to creating a missing file");

            target = Path.Combine(root, "verify-failure.docx"); File.WriteAllBytes(target, before); prepared = Prepared(root, "verify-failure");
            present = DocumentExports.CaptureTargetVersion(target);
            late = Reject("export-committed-unverified", () => DocumentExports.CommitPreparedFile(prepared, present, null, path => { throw new IOException("injected backup read failure after actual Replace"); }));
            Check(Same(target, Product) && Same(late.RecoveryPath, before) && late.OutputOutcome == "committed-unverified", "backup verification failure after actual Replace cannot report unwritten failure");

            target = Path.Combine(root, "protected.md"); File.WriteAllBytes(target, before); prepared = Prepared(root, "protected"); present = DocumentExports.CaptureTargetVersion(target);
            Reject("export-source", () => DocumentExports.CommitPreparedFile(prepared, present, () => { throw new DocumentFileError("export-source", "Source is protected."); }));
            Check(Same(target, before) && Same(prepared, Product), "live protection rejection leaves source and prepared bytes intact");

            target = Path.Combine(root, "locked.docx"); File.WriteAllBytes(target, before); prepared = Prepared(root, "locked"); present = DocumentExports.CaptureTargetVersion(target);
            using (var held = new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                late = Reject("export-commit-unknown", () => DocumentExports.CommitPreparedFile(prepared, present, null));
                Check(Same(target, before) && Same(prepared, Product) && late.OutputOutcome == "unknown", "locked target failure retains old and prepared bytes without false success");
            }
            target = Path.Combine(root, "legacy.md");
            var original = DocumentFiles.Save(target, "old text", "utf-8", null);
            var saved = DocumentFiles.Save(target, "new text", "utf-8", original.fileVersion);
            Check(DocumentFiles.Read(target).content == "new text" && File.ReadAllText(saved.recoveryPath) == "old text", "ordinary text save and recovery remain compatible");
            Console.WriteLine("ALL PASS: " + checks); return 0;
        } catch (Exception failure) { Console.Error.WriteLine(failure); return 1; }
    }
}

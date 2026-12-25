using System;
using System.IO;
using System.Text;
internal static class DocumentFilesTests
{
    static int checks;
    static void Check(bool ok, string label) { if (!ok) throw new Exception(label); checks++; Console.WriteLine("PASS: " + label); }
    static void Reject(string code, Action action) {
        try { action(); } catch (DocumentFileError e) { Check(e.Code == code, code); return; }
        throw new Exception("Expected " + code);
    }
    static void CheckEncodingBoundaries(string root) {
        const string leading = "\uFEFFA\r\nB\n末";
        foreach (string codec in new[] { "utf-8", "utf-16le-no-bom", "utf-16be-no-bom" }) {
            string path = Path.Combine(root, "boundary-" + codec + ".txt");
            bool committed = false;
            Reject("encoding-error", () => DocumentFiles.Save(path, leading, codec, null, () => committed = true));
            Check(!committed && !File.Exists(path), codec + " rejects an ambiguous prefix before creating TXT");
            var first = DocumentFiles.Save(path, "A\uFEFFB\r\n", codec, null);
            DateTime stamp = File.GetLastWriteTimeUtc(path);
            Reject("encoding-error", () => DocumentFiles.Save(path, leading, codec, first.fileVersion, () => committed = true));
            Reject("encoding-error", () => DocumentFiles.Save(path, "\ud800", codec, first.fileVersion));
            if (codec.StartsWith("utf-16"))
                Reject("encoding-error", () => DocumentFiles.Save(path, "\uFFFEA", codec, first.fileVersion));
            Check(!committed && File.GetLastWriteTimeUtc(path) == stamp && DocumentFiles.FileVersion(path) == first.fileVersion &&
                DocumentFiles.Read(path, codec).content == "A\uFEFFB\r\n", codec + " keeps interior marker and unchanged original");
        }
        foreach (string codec in new[] { "utf-8-bom", "utf-16le", "utf-16be", "gb18030" }) {
            string path = Path.Combine(root, "marker-" + codec + ".md");
            var saved = DocumentFiles.Save(path, leading, codec, null);
            Check(saved.content == leading && DocumentFiles.Read(path, codec).content == leading && saved.lineEnding == "mixed",
                codec + " retains leading content and mixed line endings");
        }
    }
    static void CheckLongName(string root) {
        const string suffix = ".moonreader-backup";
        string path = Path.Combine(root, new string('a', Math.Max(1, 224 - root.Length)) + ".md");
        var first = DocumentFiles.Save(path, "one", "utf-8", null);
        var next = DocumentFiles.Save(path, "two", "utf-8", first.fileVersion);
        Check(DocumentFiles.Read(path).content == "two" && Path.GetDirectoryName(next.recoveryPath) == root &&
            next.recoveryPath.Length <= 259 && next.recoveryPath.EndsWith(suffix) &&
            DocumentFiles.FileVersion(next.recoveryPath) == first.fileVersion, "long filename preserves original bytes beside the target");
        string copy = Path.Combine(root, "long-recovered.txt");
        DocumentFiles.ExportRecovery(next.recoveryPath, copy);
        Check(DocumentFiles.Read(copy).content == "one", "long document recovery remains usable");
    }
    static int Main(string[] args) {
        try {
            string root = args[0]; Directory.CreateDirectory(root);
            CheckEncodingBoundaries(root);
            CheckLongName(root);
            string text = "# 中文 Reading\r\nemoji \ud83c\udf19\n混合换行\r尾段";
            foreach (string codec in new[] { "utf-8", "utf-8-bom", "utf-16le", "utf-16be", "utf-16le-no-bom", "utf-16be-no-bom", "gb18030" }) {
                string path = Path.Combine(root, codec + ".md");
                DocumentFile first = DocumentFiles.Save(path, text, codec, null);
                DocumentFile read = DocumentFiles.Read(path, codec == "gb18030" || codec.EndsWith("no-bom") ? codec : null);
                Check(read.content == text && read.encoding == codec && read.lineEnding == "mixed", codec + " roundtrip");
                DocumentFile next = DocumentFiles.Save(path, read.content, read.encoding, read.fileVersion);
                Check(DocumentFiles.Version(File.ReadAllBytes(path)) == first.fileVersion, codec + " exact bytes");
                Check(DocumentFiles.FileVersion(path) == first.fileVersion, codec + " streaming monitor version");
                Check(DocumentFiles.Version(File.ReadAllBytes(next.recoveryPath)) == first.fileVersion, codec + " backup");
                string exported = Path.Combine(root, codec + "-recovered.md");
                DocumentFiles.ExportRecovery(next.recoveryPath, exported);
                Check(DocumentFiles.Version(File.ReadAllBytes(exported)) == first.fileVersion && File.Exists(next.recoveryPath), codec + " recovery export preserves bytes and source");
                Reject("conflict", () => DocumentFiles.ExportRecovery(next.recoveryPath, exported));
            }
            string backgroundPath = Path.Combine(root, "chunked-read.md");
            string backgroundContent = "# Chunked\n" + new string('x', 150000);
            File.WriteAllText(backgroundPath, backgroundContent, new UTF8Encoding(false));
            using (var cancellation = new System.Threading.CancellationTokenSource()) {
                DocumentFile background = DocumentFiles.Read(backgroundPath, null, cancellation.Token);
                Check(background.content == backgroundContent && background.fileVersion == DocumentFiles.FileVersion(backgroundPath, cancellation.Token), "cancellable read and stat preserve full multi-block bytes");
                cancellation.Cancel();
                bool readStopped = false, statStopped = false;
                try { DocumentFiles.Read(backgroundPath, null, cancellation.Token); } catch (OperationCanceledException) { readStopped = true; }
                try { DocumentFiles.FileVersion(backgroundPath, cancellation.Token); } catch (OperationCanceledException) { statStopped = true; }
                Check(readStopped && statStopped, "cancelled read and stat stop before opening or allocating the file");
            }
            string conflict = Path.Combine(root, "conflict.md");
            DocumentFile initial = DocumentFiles.Save(conflict, "initial", "utf-8", null);
            File.WriteAllText(conflict, "external", new UTF8Encoding(false));
            Reject("conflict", () => DocumentFiles.Save(conflict, "mine", "utf-8", initial.fileVersion));
            Check(File.ReadAllText(conflict) == "external", "external content retained");
            Reject("conflict", () => DocumentFiles.Save(conflict, "mine", "utf-8", null));
            string missing = Path.Combine(root, "missing.md");
            Reject("conflict", () => DocumentFiles.Save(missing, "mine", "utf-8", initial.fileVersion));
            Check(!File.Exists(missing), "missing file not recreated");
            string version = DocumentFiles.Read(conflict).fileVersion;
            Reject("encoding-required", () => DocumentFiles.Save(conflict, "mine", null, version));
            File.SetAttributes(conflict, FileAttributes.ReadOnly);
            try {
                bool denied = false;
                try { DocumentFiles.Save(conflict, "mine", "utf-8", version); } catch (UnauthorizedAccessException) { denied = true; }
                Check(denied && File.ReadAllText(conflict) == "external", "read only preserved");
            } finally { File.SetAttributes(conflict, FileAttributes.Normal); }
            using (FileStream locked = new FileStream(conflict, FileMode.Open, FileAccess.Read, FileShare.None)) {
                bool denied = false;
                try { DocumentFiles.Save(conflict, "mine", "utf-8", version); } catch (IOException) { denied = true; }
                Check(denied, "locked file rejected");
            }
            Check(File.ReadAllText(conflict) == "external", "locked file unchanged");
            string bad = Path.Combine(root, "invalid.md"); File.WriteAllBytes(bad, new byte[] { 255, 255, 128 });
            Reject("encoding-required", () => DocumentFiles.Read(bad));
            Check(File.ReadAllBytes(bad).Length == 3, "invalid source preserved");
            string utf32 = Path.Combine(root, "utf32.md"); File.WriteAllBytes(utf32, new byte[] { 255, 254, 0, 0, 65, 0, 0, 0 });
            Reject("unsupported-encoding", () => DocumentFiles.Read(utf32));
            Reject("encoding-required", () => DocumentFiles.Save(missing, "a\0b", "utf-8", null));
            Check(!File.Exists(missing), "NUL text never written");
            Reject("unsupported-format", () => DocumentFiles.Save(Path.Combine(root, "bad.exe"), "x", "utf-8", null));
            Check(Directory.GetFiles(root, "*.tmp").Length == 0, "temporary files cleaned");
            byte[] png = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=");
            DocumentAsset asset = DocumentAssets.Import(conflict, png);
            Check(DocumentFiles.Version(File.ReadAllBytes(asset.filePath)) == DocumentFiles.Version(png), "image bytes retained");
            Check(asset.relativePath.StartsWith("conflict.assets/") && asset.relativePath.EndsWith(".png"), "relative resource path");
            DocumentAsset second = DocumentAssets.Import(conflict, png);
            Check(second.filePath == asset.filePath && Directory.GetFiles(Path.GetDirectoryName(asset.filePath)).Length == 1, "identical images reuse the same verified bytes");
            Check(File.ReadAllText(conflict) == "external", "image import does not write Markdown");
            Reject("invalid-image", () => DocumentAssets.Import(conflict, Encoding.UTF8.GetBytes("<svg onload='x'/>")));
            Reject("image-too-large", () => DocumentAssets.Import(conflict, new byte[DocumentAssets.MaxBytes + 1]));
            Reject("not-found", () => DocumentAssets.Import(missing, png));
            string exportRoot = Path.Combine(root, "export"); Directory.CreateDirectory(exportRoot);
            string exportDoc = Path.Combine(exportRoot, "renamed.md");
            Action<string, string[]> saveExport = (target, images) =>
                DocumentAssets.SaveAs(conflict, null, target, images, true, path => path == conflict, "copy", "utf-8", null, loadedSourceVersion: version);
            string absentRoot = Path.Combine(root, "disconnected");
            Reject("save-folder-unavailable", () => saveExport(Path.Combine(absentRoot, "copy.md"), new[] {asset.relativePath}));
            Check(!Directory.Exists(absentRoot), "asset staging must not recreate a disconnected destination");
            Reject("not-opened", () => DocumentAssets.SaveAs(conflict, null, exportDoc, new[] {asset.relativePath}, true, path => false, "copy", "utf-8", null, loadedSourceVersion: version));
            Reject("asset-source-unavailable", () => DocumentAssets.SaveAs(conflict, null, exportDoc, new[] {asset.relativePath}, true, path => true, "copy", "utf-8", null));
            Reject("asset-source-changed", () => DocumentAssets.SaveAs(conflict, null, exportDoc, new[] {asset.relativePath}, true, path => true, "copy", "utf-8", null, loadedSourceVersion: initial.fileVersion));
            Reject("asset-target-exists", () => DocumentAssets.SaveAs(conflict, null, exportDoc, new[] {asset.relativePath}, true, path => true, "copy", "utf-8", version, loadedSourceVersion: version));
            using (FileStream lockedImage = new FileStream(asset.filePath, FileMode.Open, FileAccess.Read, FileShare.None))
                Reject("asset-source-unavailable", () => saveExport(exportDoc, new[] {asset.relativePath}));
            File.WriteAllText(Path.Combine(root, "fake.png"), "not a picture");
            Reject("asset-format", () => saveExport(exportDoc, new[] {"fake.png"}));
            string shown = Path.Combine(root, "shown.png");
            File.WriteAllBytes(shown, png);
            DocumentAssets.RememberImage(shown, png);
            DocumentAssets.ConfirmImage(conflict, "shown.png");
            File.WriteAllText(shown, "changed by another process");
            Reject("asset-source-changed", () => saveExport(exportDoc, new[] {asset.relativePath, "shown.png"}));
            Check(!File.Exists(exportDoc) && !File.Exists(Path.Combine(exportRoot, asset.relativePath)) && File.ReadAllText(shown) == "changed by another process",
                "changed image rolls back earlier new image only");
            saveExport(exportDoc, new[] { asset.relativePath, "./" + asset.relativePath });
            string exportedAsset = Path.Combine(exportRoot, asset.relativePath.Replace('/', Path.DirectorySeparatorChar));
            Check(DocumentFiles.FileVersion(exportedAsset) == DocumentFiles.Version(png) && DocumentFiles.Read(exportDoc).content == "copy" &&
                DocumentFiles.FileVersion(conflict) == version, "save-as reopens the copy with exact image bytes and preserves the original");
            Reject("asset-target-exists", () => saveExport(exportDoc, new[] {asset.relativePath}));
            string secondExport = Path.Combine(exportRoot, "second.md");
            saveExport(secondExport, new[] { asset.relativePath });
            Check(File.Exists(asset.filePath), "save-as retains original image");
            File.WriteAllText(exportedAsset, "existing user image");
            string failedExport = Path.Combine(exportRoot, "failed.md");
            Reject("asset-conflict", () => saveExport(failedExport, new[] { asset.relativePath }));
            Check(File.ReadAllText(exportedAsset) == "existing user image", "save-as never overwrites a different image");
            Reject("asset-path", () => saveExport(failedExport, new[] { "../outside.png" }));
            Reject("asset-missing", () => saveExport(failedExport, new[] { "missing.png" }));
            Check(!File.Exists(failedExport), "resource preparation failure never creates Markdown");
            Reject("asset-path", () => saveExport(failedExport, new[] { "D:/absolute.png" }));
            Reject("asset-path", () => saveExport(failedExport, new[] { "%2e%2e/outside.png" }));
            File.WriteAllBytes(Path.Combine(root, "already-new.png"), png);
            Reject("encoding-error", () => DocumentAssets.SaveAs(conflict, null, failedExport, new[] {"already-new.png"}, true,
                path => path == conflict, "\uFEFFbody", "utf-8", null, loadedSourceVersion: version));
            Check(!File.Exists(failedExport) && !File.Exists(Path.Combine(exportRoot, "already-new.png")) &&
                DocumentFiles.FileVersion(conflict) == version, "ambiguous encoding rolls back only the newly copied image");
            Reject("encoding-required", () => DocumentAssets.SaveAs(conflict, null, failedExport, new[] {"already-new.png"}, true,
                path => path == conflict, "bad\0body", "utf-8", null, loadedSourceVersion: version));
            Check(!File.Exists(failedExport) && !File.Exists(Path.Combine(exportRoot, "already-new.png")) &&
                File.ReadAllText(exportedAsset) == "existing user image" && DocumentFiles.FileVersion(conflict) == version,
                "a failed associated document commit removes only the new image and keeps the original and unrelated target bytes");
            string original = Path.Combine(root, "paper.md");
            string current = "current\r\n![figure](" + asset.relativePath + ")";
            string recovered = "earlier\r\n![figure](" + asset.relativePath + ")";
            var originalFile = DocumentFiles.Save(original, current, "utf-8", null);
            string recoveryDir = Path.Combine(root, "recovered");
            Directory.CreateDirectory(recoveryDir);
            string copy = Path.Combine(recoveryDir, "copy.md");
            Predicate<string> granted = path => path == original;
            // Restored copies have no writable association, but must still verify
            // images against their content-addressed name or last displayed bytes.
            Action<string[]> saveRecovered = images =>
                DocumentAssets.SaveAs(null, original, copy, images, true, granted, recovered, "utf-8", null);
            byte[] differentPng = (byte[])png.Clone();
            differentPng[differentPng.Length - 1] ^= 1;
            File.WriteAllBytes(asset.filePath, differentPng);
            Reject("asset-source-changed", () => saveRecovered(new[] { asset.relativePath }));
            Check(!File.Exists(copy) && !File.Exists(Path.Combine(recoveryDir, asset.relativePath))
                && DocumentFiles.FileVersion(asset.filePath) == DocumentFiles.Version(differentPng),
                "recovered copy refuses a replaced hash-named image without changing its source");
            File.WriteAllBytes(asset.filePath, png);
            File.WriteAllBytes(shown, differentPng);
            Reject("asset-source-changed", () => saveRecovered(new[] { asset.relativePath, "shown.png" }));
            Reject("asset-format", () => saveRecovered(new[] { "fake.png" }));
            Check(!File.Exists(copy) && !File.Exists(Path.Combine(recoveryDir, asset.relativePath))
                && !File.Exists(Path.Combine(recoveryDir, "shown.png")),
                "recovered image verification failure rolls back only this transaction's files");
            // A destination inside the source directory must not make a missing
            // second reference look valid by copying the first image into it.
            string nested = "recovered/" + asset.relativePath;
            Reject("asset-missing", () => saveRecovered(new[] { asset.relativePath, nested }));
            Check(!File.Exists(copy) && !File.Exists(Path.Combine(root, nested))
                && !File.Exists(Path.Combine(recoveryDir, nested)),
                "an earlier staged image never supplies a missing source image");
            foreach (bool detached in new[] { false, true }) {
                string local = Path.Combine(root, detached ? "independent.md" : "associated.md");
                string writable = detached ? null : original;
                string readOnly = detached ? original : null;
                DocumentAssets.SaveAs(writable, readOnly, local, new[] {asset.relativePath}, false, granted, recovered, "utf-8", null);
                var reopened = DocumentFiles.Read(local);
                Check(reopened.content == recovered && DocumentFiles.FileVersion(Path.Combine(reopened.assetRoot, asset.relativePath)) == DocumentFiles.Version(png),
                    "same-folder save keeps the original image with retained history, detached=" + detached);
                Reject("association-resources-unverified", () => DocumentAssets.SaveAs(writable, readOnly, copy, new[] {asset.relativePath}, false, granted, recovered, "utf-8", null));
                Check(!File.Exists(copy) && !File.Exists(Path.Combine(recoveryDir, asset.relativePath)) && DocumentFiles.FileVersion(original) == originalFile.fileVersion,
                    "a blocked root change leaves both destination and original untouched, detached=" + detached);
            }
            Reject("target-open", () => DocumentAssets.SaveAs(null, original, original, null, true, granted, recovered, "utf-8", null));
            Reject("not-opened", () => DocumentAssets.SaveAs(null, original, copy, new[] {asset.relativePath}, true, path => false, recovered, "utf-8", null));
            Reject("association-resources-unverified", () => DocumentAssets.SaveAs(original, null, copy, new string[0], false, granted, "image removed", "utf-8", null));
            string copiedFigure = Path.Combine(recoveryDir, asset.relativePath);
            string sharedFigure = Path.Combine(recoveryDir, "already.png");
            File.WriteAllBytes(Path.Combine(root, "already.png"), png);
            File.WriteAllBytes(sharedFigure, png);
            string[] figures = { "already.png", asset.relativePath };
            Reject("asset-missing", () => DocumentAssets.SaveAs(null, original, copy, new[] { "already.png", asset.relativePath, "absent.png" }, true, granted, recovered, "utf-8", null));
            Check(!File.Exists(copiedFigure) && File.ReadAllBytes(sharedFigure).Length == png.Length, "a later image failure rolls back only images created by this save");
            Check(!File.Exists(copy), "recovered copy cannot write before its images are ready");
            File.WriteAllText(copy, "another writer");
            Reject("conflict", () => DocumentAssets.SaveAs(null, original, copy, figures, true, granted, recovered, "utf-8", null));
            Check(!File.Exists(copiedFigure) && File.ReadAllText(copy) == "another writer" && File.Exists(sharedFigure), "a Markdown conflict rolls back new images and preserves existing targets");
            File.Delete(copy);
            Directory.CreateDirectory(copy);
            bool finalCommitFailed = false;
            try { DocumentAssets.SaveAs(null, original, copy, figures, true, granted, recovered, "utf-8", null); }
            catch (IOException) { finalCommitFailed = true; }
            Check(finalCommitFailed && !File.Exists(copiedFigure) && Directory.Exists(copy) && File.Exists(sharedFigure), "a failed final Markdown move rolls back new images");
            Directory.Delete(copy);
            DocumentAssets.SaveAs(null, original, copy, figures, true, granted, recovered, "utf-8", null);
            var reopenedCopy = DocumentFiles.Read(copy);
            var reopenedOriginal = DocumentFiles.Read(original);
            Check(reopenedCopy.content == recovered && reopenedOriginal.content == current && reopenedOriginal.fileVersion == originalFile.fileVersion, "original and recovered Markdown reopen independently");
            Check(DocumentFiles.FileVersion(Path.Combine(reopenedCopy.assetRoot, asset.relativePath)) == DocumentFiles.Version(png)
                && DocumentFiles.FileVersion(Path.Combine(reopenedOriginal.assetRoot, asset.relativePath)) == DocumentFiles.Version(png), "both reopened Markdown roots resolve the identical image bytes");
            string oldFigure = Path.Combine(root,"legacy.png");
            File.WriteAllBytes(oldFigure,png);
            DocumentAssets.RememberImage(oldFigure,png);
            DocumentAssets.ConfirmImage(original,"legacy.png");
            DocumentAssets.RememberImage(oldFigure,Encoding.UTF8.GetBytes("corrupt image never decoded"));
            string movedFolder = Path.Combine(root,"moved.assets");
            Directory.CreateDirectory(movedFolder);
            string moved = Path.Combine(movedFolder,"renamed.png");
            File.Move(oldFigure,moved);
            var legacyFound = DocumentAssets.Locate(original,"legacy.png");
            Check(legacyFound != null && DocumentFiles.FileVersion(legacyFound.filePath)==DocumentFiles.Version(png),"a previously displayed legacy reference is recovered by its bytes after movement");
            Check(DocumentAssets.Locate(original,"unknown.png")==null && DocumentAssets.Locate(original,"../legacy.png")==null,"unwitnessed filenames and outside paths never repair by guess");
            File.Move(asset.filePath,Path.Combine(movedFolder,"renamed-again.png"));
            Check(DocumentAssets.Locate(original,asset.relativePath)!=null,"content-addressed references can be recovered without session memory");
            Check(File.ReadAllText(original)==current && File.ReadAllText(copy)==recovered,"locating moved images never changes either Markdown file");
            string legacyAsset=Path.Combine(Path.GetDirectoryName(asset.filePath),Guid.NewGuid().ToString("N")+".png");
            File.WriteAllBytes(legacyAsset,png);
            Check(DocumentAssets.Import(conflict,png).filePath==legacyAsset && !File.Exists(asset.filePath),"legacy GUID-named assets are reused after byte verification");
            Console.WriteLine("ALL PASS: " + checks + " checks; fixtures: " + root); return 0;
        } catch (Exception e) { Console.Error.WriteLine(e); return 1; }
    }
}

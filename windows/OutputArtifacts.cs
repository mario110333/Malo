using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;

// These public properties are the JavaScriptSerializer wire DTOs. The store
// never returns its internal copy of a context or artifact descriptor.
internal sealed class OutputUploadSpec
{
    public string taskId { get; set; }
    public string snapshotKey { get; set; }
    public string documentId { get; set; }
    public string side { get; set; }
    public string format { get; set; }
    public string byteVersion { get; set; }
    public int epoch { get; set; }
    public long byteLength { get; set; }
}

internal sealed class OutputUploadInfo
{
    public string uploadToken { get; set; }
    public long nextOffset { get; set; }
    public OutputUploadSpec context { get; set; }
}

internal sealed class OutputArtifactInfo
{
    public string artifactId { get; set; }
    public OutputUploadSpec context { get; set; }
    public long byteLength { get; set; }
    public string byteVersion { get; set; }
    public string format { get; set; }
}

internal sealed class OutputArtifactLease : IDisposable
{
    internal readonly OutputArtifactInfo Info;
    internal readonly string FilePath;
    private Action release;
    internal OutputArtifactLease(OutputArtifactInfo info, string path, Action release)
    { Info = info; FilePath = path; this.release = release; }
    public void Dispose()
    {
        Action callback = System.Threading.Interlocked.Exchange(ref release, null);
        if (callback != null) callback();
    }
}

// An in-memory, single-host-session registry, not a persistent task service.
// Only files created by this instance are ever deleted. Target/backup paths
// are intentionally absent from this API.
internal sealed class OutputArtifactStore : IDisposable
{
    internal readonly string SessionId;
    internal const int MaxChunkBytes = 256 * 1024;
    internal const int MaxArtifactBytes = 32 * 1024 * 1024;
    internal const int MaxTotalBytes = 64 * 1024 * 1024;
    internal const int MaxItems = 4;
    internal const int MaxTasks = 64;
    private readonly object gate = new object();
    private readonly Dictionary<string, TaskState> tasks = new Dictionary<string, TaskState>(StringComparer.Ordinal);
    private readonly Dictionary<string, Upload> uploads = new Dictionary<string, Upload>(StringComparer.Ordinal);
    private readonly Dictionary<string, Upload> artifacts = new Dictionary<string, Upload>(StringComparer.Ordinal);
    private readonly string directory, markerPath;
    private FileStream marker;
    private long reservedBytes;
    private bool disposed, directoryCleaned;

    private sealed class TaskState
    {
        internal int Epoch;
        internal bool Closed;
        internal string DocumentId, Side;
        internal Upload Current;
    }
    private sealed class Upload
    {
        internal string Token, ArtifactId, Path;
        internal OutputUploadSpec Spec;
        internal FileStream Stream;
        internal long Offset;
        internal int Pins;
        internal bool Revoked;
    }

    internal OutputArtifactStore(string dataDirectory, string sessionId)
    {
        if (String.IsNullOrEmpty(sessionId) || !Regex.IsMatch(sessionId, "\\A[a-zA-Z0-9_-]{1,80}\\z"))
            throw Error("output-invalid-session", "Invalid native output session identity.");
        SessionId = sessionId;
        string data = Path.GetFullPath(dataDirectory);
        CheckDirectoryChain(data);
        Directory.CreateDirectory(data);
        string root = Path.Combine(data, "OutputArtifacts");
        CheckDirectoryChain(root);
        Directory.CreateDirectory(root);
        CheckDirectoryChain(root);
        directory = Path.Combine(root, SessionId);
        if (Directory.Exists(directory) || File.Exists(directory))
            throw Error("output-session-exists", "The native output session directory already exists; it will not be reused.");
        Directory.CreateDirectory(directory);
        CheckDirectoryChain(directory);
        markerPath = Path.Combine(directory, ".owner");
        marker = new FileStream(markerPath, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None);
    }

    internal OutputUploadInfo Begin(OutputUploadSpec spec)
    {
        lock (gate) {
            EnsureOpen(); ValidateSpec(spec);
            TaskState task;
            if (tasks.TryGetValue(spec.taskId, out task)) {
                if (task.DocumentId != null && (task.DocumentId != spec.documentId || task.Side != spec.side))
                    throw Error("output-context-conflict", "A task cannot change its document or side.");
                if (spec.epoch < task.Epoch || (spec.epoch == task.Epoch && task.Closed))
                    throw Error("output-stale-epoch", "This output epoch is closed.");
                if (spec.epoch == task.Epoch) {
                    if (!SameSpec(task.Current.Spec, spec))
                        throw Error("output-context-conflict", "An output epoch cannot change its specification.");
                    return UploadInfo(task.Current);
                }
            } else if (tasks.Count >= MaxTasks) {
                throw Error("output-capacity", "The output task registry is full for this host session.");
            }
            // Accepting a newer generation closes the previous one even when
            // the new allocation later fails. It can never regain eligibility.
            if (task != null && task.Current != null) {
                task.Closed = true;
                Revoke(task.Current);
            }
            if (task == null) {
                task = new TaskState(); tasks.Add(spec.taskId, task);
            }
            task.Epoch = spec.epoch; task.Closed = true;
            task.DocumentId = spec.documentId; task.Side = spec.side; task.Current = null;
            if (uploads.Count >= MaxItems || reservedBytes > MaxTotalBytes - spec.byteLength)
                throw Error("output-capacity", "The retained output byte or item budget is full.");
            CheckDirectoryChain(directory);
            Upload upload = new Upload { Token = Guid.NewGuid().ToString("N"), Spec = Copy(spec) };
            upload.Path = Path.Combine(directory, upload.Token + ".upload");
            // The upload handle denies any other writer/deleter. Seal changes
            // it to a read-only guard before verifying the actual bytes.
            upload.Stream = new FileStream(upload.Path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.Read);
            uploads.Add(upload.Token, upload); reservedBytes += spec.byteLength;
            task.Current = upload; task.Closed = false;
            return UploadInfo(upload);
        }
    }

    internal long Write(string uploadToken, long offset, string base64)
    {
        lock (gate) {
            EnsureOpen(); Upload upload = LiveUpload(uploadToken);
            if (upload.ArtifactId != null) throw Error("output-sealed", "A sealed artifact cannot be written.");
            if (offset < 0 || offset > upload.Offset) throw Error("output-offset", "Chunks must be sequential without gaps.");
            if (String.IsNullOrEmpty(base64) || base64.Length > ((MaxChunkBytes + 2) / 3) * 4 || base64.Length % 4 != 0)
                throw Error("output-invalid-chunk", "The Base64 chunk is empty, malformed, or too large.");
            byte[] bytes;
            try { bytes = Convert.FromBase64String(base64); }
            catch (FormatException) { throw Error("output-invalid-chunk", "The output chunk is not canonical Base64."); }
            if (bytes.Length == 0 || bytes.Length > MaxChunkBytes || Convert.ToBase64String(bytes) != base64)
                throw Error("output-invalid-chunk", "The output chunk is not canonical Base64 within the byte budget.");
            if (offset > upload.Spec.byteLength - bytes.Length)
                throw Error("output-length", "The output chunk exceeds the declared artifact length.");
            try {
                CheckOwnedFile(upload);
                if (offset < upload.Offset) {
                    if (offset + bytes.Length > upload.Offset)
                        throw Error("output-offset", "A retransmission must be completely inside the acknowledged range.");
                    byte[] original = new byte[bytes.Length]; upload.Stream.Position = offset;
                    ReadExactly(upload.Stream, original);
                    for (int i = 0; i < bytes.Length; i++) {
                        if (bytes[i] != original[i]) {
                            Fail(upload);
                            throw Error("output-chunk-conflict", "Conflicting retransmission closed this output epoch.");
                        }
                    }
                    return upload.Offset;
                }
                upload.Stream.Position = offset; upload.Stream.Write(bytes, 0, bytes.Length);
                upload.Offset += bytes.Length;
                return upload.Offset;
            } catch (DocumentFileError) { throw; }
              catch (Exception ex) {
                Fail(upload);
                throw Error("output-write-failed", "Native output staging failed: " + ex.Message);
            }
        }
    }

    internal OutputArtifactInfo Seal(string uploadToken)
    {
        lock (gate) {
            EnsureOpen(); Upload upload = LiveUpload(uploadToken);
            if (upload.ArtifactId != null) return ArtifactInfo(upload);
            try {
                CheckOwnedFile(upload); upload.Stream.Flush(true);
                if (upload.Offset != upload.Spec.byteLength || upload.Stream.Length != upload.Spec.byteLength)
                    throw Error("output-length", "The staged artifact does not have the exact declared length.");
                upload.Stream.Dispose(); upload.Stream = null;
                CheckOwnedFile(upload);
                upload.Stream = new FileStream(upload.Path, FileMode.Open, FileAccess.Read, FileShare.Read);
                if (upload.Stream.Length != upload.Spec.byteLength)
                    throw Error("output-length", "The sealed file length changed before verification.");
                upload.Stream.Position = 0;
                string actual;
                using (SHA256 hash = SHA256.Create())
                    actual = BitConverter.ToString(hash.ComputeHash(upload.Stream)).Replace("-", "").ToLowerInvariant();
                if (actual != upload.Spec.byteVersion)
                    throw Error("output-hash", "The staged artifact SHA-256 does not match its specification.");
                upload.Stream.Position = 0;
                if (upload.Spec.format == "csv") ValidateCsv(upload.Stream);
                else ValidatePackage(upload.Stream, upload.Spec.format);
                upload.ArtifactId = Guid.NewGuid().ToString("N"); artifacts.Add(upload.ArtifactId, upload);
                return ArtifactInfo(upload);
            } catch (Exception ex) {
                Fail(upload);
                DocumentFileError known = ex as DocumentFileError;
                if (known != null) throw;
                throw Error("output-invalid-" + upload.Spec.format, "The staged output could not be validated: " + ex.Message);
            }
        }
    }

    internal OutputArtifactLease Acquire(string artifactId, string snapshotKey)
    {
        lock (gate) {
            EnsureOpen(); Upload upload;
            if (artifactId == null || !artifacts.TryGetValue(artifactId, out upload) || upload.Revoked)
                throw Error("output-artifact-unavailable", "This native output artifact is no longer available.");
            TaskState task = tasks[upload.Spec.taskId];
            if (task.Closed || task.Epoch != upload.Spec.epoch || task.Current != upload)
                throw Error("output-stale-epoch", "This output artifact belongs to a closed epoch.");
            if (snapshotKey != upload.Spec.snapshotKey)
                throw Error("output-context-conflict", "The artifact does not belong to the requested snapshot.");
            CheckOwnedFile(upload); upload.Pins++;
            return new OutputArtifactLease(ArtifactInfo(upload), upload.Path, delegate { ReturnLease(upload); });
        }
    }

    internal void Cancel(string taskId, int epoch)
    {
        lock (gate) {
            EnsureOpen(); ValidateId(taskId); if (epoch < 0) throw Error("output-invalid-context", "Invalid output epoch.");
            TaskState task;
            if (!tasks.TryGetValue(taskId, out task)) {
                if (tasks.Count >= MaxTasks) throw Error("output-capacity", "The output task registry is full.");
                tasks.Add(taskId, new TaskState { Epoch = epoch, Closed = true }); return;
            }
            if (epoch < task.Epoch) return;
            task.Epoch = epoch; task.Closed = true;
            if (task.Current != null) Revoke(task.Current);
            task.Current = null;
        }
    }

    internal void Release(string artifactId)
    {
        lock (gate) {
            EnsureOpen(); Upload upload;
            if (artifactId == null || !artifacts.TryGetValue(artifactId, out upload)) return;
            TaskState task = tasks[upload.Spec.taskId];
            if (task.Current == upload) { task.Closed = true; task.Current = null; }
            Revoke(upload);
        }
    }

    public void Dispose()
    {
        lock (gate) {
            disposed = true;
            foreach (TaskState task in tasks.Values) { task.Closed = true; task.Current = null; }
            DocumentFileError first = null;
            foreach (Upload upload in new List<Upload>(uploads.Values)) {
                try { Revoke(upload); }
                catch (DocumentFileError ex) { if (first == null) first = ex; }
            }
            try { FinishDirectory(); }
            catch (DocumentFileError ex) { if (first == null) first = ex; }
            if (first != null) throw first;
        }
    }

    private void ReturnLease(Upload upload)
    {
        lock (gate) {
            upload.Pins--;
            if (upload.Revoked && upload.Pins == 0) Cleanup(upload);
            FinishDirectory();
        }
    }
    private void Fail(Upload upload)
    {
        TaskState task = tasks[upload.Spec.taskId];
        if (task.Current == upload) { task.Closed = true; task.Current = null; }
        Revoke(upload);
    }
    private void Revoke(Upload upload) { upload.Revoked = true; if (upload.Pins == 0) Cleanup(upload); }
    private void Cleanup(Upload upload)
    {
        try {
            CheckOwnedFile(upload);
            if (upload.Stream != null) { upload.Stream.Dispose(); upload.Stream = null; }
            File.Delete(upload.Path);
            if (upload.ArtifactId != null) artifacts.Remove(upload.ArtifactId);
            if (uploads.Remove(upload.Token)) reservedBytes -= upload.Spec.byteLength;
        } catch (Exception ex) {
            throw Error("output-cleanup-failed", "The registered output temporary file was retained for cleanup: " + upload.Path + ". " + ex.Message);
        }
    }
    private void FinishDirectory()
    {
        if (!disposed || uploads.Count != 0 || directoryCleaned) return;
        try {
            CheckDirectoryChain(directory);
            if (marker != null) { marker.Dispose(); marker = null; }
            File.Delete(markerPath);
            // Nonrecursive: an unowned sentinel blocks removal and survives.
            Directory.Delete(directory, false); directoryCleaned = true;
        } catch (Exception ex) { throw Error("output-cleanup-failed", "The output session directory was retained: " + directory + ". " + ex.Message); }
    }
    private Upload LiveUpload(string token)
    {
        Upload upload;
        if (token == null || !uploads.TryGetValue(token, out upload) || upload.Revoked)
            throw Error("output-upload-unavailable", "This native upload is no longer available.");
        TaskState task = tasks[upload.Spec.taskId];
        if (task.Closed || task.Epoch != upload.Spec.epoch || task.Current != upload)
            throw Error("output-stale-epoch", "This native upload belongs to a closed epoch.");
        return upload;
    }
    private void EnsureOpen() { if (disposed) throw Error("output-closed", "Native output staging is closed."); }
    private static DocumentFileError Error(string code, string message) { return new DocumentFileError(code, message); }
    private static void ValidateId(string value)
    {
        if (String.IsNullOrWhiteSpace(value) || value.Length > 128 || value.IndexOf('\0') >= 0)
            throw Error("output-invalid-context", "Output identities must be nonempty and at most 128 characters.");
    }
    private static void ValidateSpec(OutputUploadSpec spec)
    {
        if (spec == null) throw Error("output-invalid-context", "An output specification is required.");
        ValidateId(spec.taskId); ValidateId(spec.snapshotKey); ValidateId(spec.documentId); ValidateId(spec.side);
        if (spec.epoch < 0) throw Error("output-invalid-context", "Invalid output epoch.");
        ExtensionFor(spec.format);
        if (spec.byteLength <= 0 || spec.byteLength > MaxArtifactBytes)
            throw Error("output-length", "The declared output length is outside the output byte budget.");
        if (spec.byteVersion == null || !Regex.IsMatch(spec.byteVersion, "\\A[0-9a-f]{64}\\z"))
            throw Error("output-invalid-context", "Output byteVersion must be lowercase SHA-256.");
    }
    internal static string ExtensionFor(string format)
    {
        if (format == "docx" || format == "epub" || format == "csv") return "." + format;
        throw Error("output-unsupported-format", "Unsupported exact-byte output format.");
    }
    private static void ValidateCsv(Stream stream)
    {
        // Validate without normalizing BOM, quoted newlines, line endings or
        // cells. The producer owns CSV semantics and formula escaping.
        UTF8Encoding encoding = new UTF8Encoding(false, true);
        Decoder decoder = encoding.GetDecoder();
        byte[] bytes = new byte[4096]; char[] characters = new char[encoding.GetMaxCharCount(bytes.Length)];
        while (true) {
            int count = stream.Read(bytes, 0, bytes.Length);
            // Explicit flush rejects a truncated final multibyte sequence on
            // the Framework runtime as well as malformed interior bytes.
            int decoded = decoder.GetChars(bytes, 0, count, characters, 0, count == 0);
            for (int index = 0; index < decoded; index++)
                if (characters[index] == '\0') throw Error("output-invalid-csv", "CSV output cannot contain NUL characters.");
            if (count == 0) break;
        }
    }
    private static bool SameSpec(OutputUploadSpec a, OutputUploadSpec b)
    {
        return a.taskId == b.taskId && a.epoch == b.epoch && a.snapshotKey == b.snapshotKey && a.documentId == b.documentId &&
            a.side == b.side && a.format == b.format && a.byteLength == b.byteLength && a.byteVersion == b.byteVersion;
    }
    private static OutputUploadSpec Copy(OutputUploadSpec s)
    {
        return new OutputUploadSpec { taskId = s.taskId, epoch = s.epoch, snapshotKey = s.snapshotKey, documentId = s.documentId,
            side = s.side, format = s.format, byteLength = s.byteLength, byteVersion = s.byteVersion };
    }
    private static OutputUploadInfo UploadInfo(Upload u) { return new OutputUploadInfo { uploadToken = u.Token, nextOffset = u.Offset, context = Copy(u.Spec) }; }
    private static OutputArtifactInfo ArtifactInfo(Upload u)
    { return new OutputArtifactInfo { artifactId = u.ArtifactId, context = Copy(u.Spec), byteLength = u.Spec.byteLength, byteVersion = u.Spec.byteVersion, format = u.Spec.format }; }
    private static void CheckDirectoryChain(string path)
    {
        DirectoryInfo current = new DirectoryInfo(Path.GetFullPath(path));
        while (current != null) {
            try {
                FileAttributes attributes = File.GetAttributes(current.FullName);
                if ((attributes & FileAttributes.ReparsePoint) != 0 || (attributes & FileAttributes.Directory) == 0)
                    throw Error("output-unsafe-directory", "Output staging does not accept directory links or file ancestors.");
            } catch (DirectoryNotFoundException) { }
              catch (FileNotFoundException) { }
            current = current.Parent;
        }
    }
    private void CheckOwnedFile(Upload upload)
    {
        CheckDirectoryChain(directory);
        FileAttributes attributes = File.GetAttributes(upload.Path);
        if ((attributes & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
            throw Error("output-unsafe-directory", "The registered output temporary file is not a plain file.");
    }
    private static void ReadExactly(Stream stream, byte[] buffer)
    {
        int position = 0, read;
        while (position < buffer.Length && (read = stream.Read(buffer, position, buffer.Length - position)) != 0) position += read;
        if (position != buffer.Length) throw Error("output-length", "The staged output file was truncated.");
    }

    private const int MaxZipEntries = 1024, MaxExpandedPartBytes = 32 * 1024 * 1024, MaxExpandedBytes = 64 * 1024 * 1024;
    private const string TypesNs = "http://schemas.openxmlformats.org/package/2006/content-types";
    private const string RelsNs = "http://schemas.openxmlformats.org/package/2006/relationships";
    private const string OfficeRelationship = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
    private const string MainType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
    private const string WordNs = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

    private static void ValidatePackage(Stream stream, string format)
    {
        string invalid = "output-invalid-" + format, budget = "output-" + format + "-budget";
        List<ZipIntegrity> integrity = ReadZipIntegrity(stream, format);
        stream.Position = 0;
        using (ZipArchive zip = new ZipArchive(stream, ZipArchiveMode.Read, true)) {
            if (zip.Entries.Count == 0 || zip.Entries.Count > MaxZipEntries || zip.Entries.Count != integrity.Count)
                throw Error(invalid, "Output has too many ZIP entries or no parts.");
            Dictionary<string, ZipArchiveEntry> parts = new Dictionary<string, ZipArchiveEntry>(StringComparer.Ordinal);
            HashSet<string> names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long expanded = 0;
            foreach (ZipArchiveEntry entry in zip.Entries) {
                string name = entry.FullName;
                if (!SafePartName(name, true) || !names.Add(name))
                    throw Error(invalid, "Output contains a duplicate or unsafe ZIP part path.");
                if (entry.Length < 0 || entry.Length > MaxExpandedPartBytes || expanded > MaxExpandedBytes - entry.Length)
                    throw Error(budget, "Output ZIP expansion exceeds the supported budget.");
                expanded += entry.Length; parts.Add(name, entry);
                if (format == "docx" && name.IndexOf("vbaProject", StringComparison.OrdinalIgnoreCase) >= 0)
                    throw Error("output-invalid-docx", "Macro-enabled Word packages are not supported.");
            }
            // Consume every part under an actual-byte bound, including opaque
            // media, before parsing the required XML. No entry is extracted.
            byte[] buffer = new byte[64 * 1024]; long actualTotal = 0;
            int entryIndex = 0;
            foreach (ZipArchiveEntry entry in zip.Entries) {
                ZipIntegrity expected = integrity[entryIndex++];
                if (entry.Length != expected.Length || entry.CompressedLength != expected.CompressedLength)
                    throw Error(invalid, "ZIP central directory interpretation is inconsistent.");
                long actual = 0; int read; uint crc = UInt32.MaxValue;
                using (Stream input = entry.Open()) {
                    while ((read = input.Read(buffer, 0, buffer.Length)) != 0) {
                        actual += read; actualTotal += read;
                        if (actual > MaxExpandedPartBytes || actualTotal > MaxExpandedBytes)
                            throw Error(budget, "Actual ZIP expansion exceeds the supported budget.");
                        for (int i = 0; i < read; i++) crc = (crc >> 8) ^ CrcTable[(byte)(crc ^ buffer[i])];
                    }
                }
                if (actual != entry.Length) throw Error(invalid, "ZIP part length is inconsistent.");
                if ((crc ^ UInt32.MaxValue) != expected.Crc)
                    throw Error(invalid, "ZIP part CRC-32 is invalid.");
                if (entry.FullName.EndsWith(".xml", StringComparison.OrdinalIgnoreCase) || entry.FullName.EndsWith(".rels", StringComparison.OrdinalIgnoreCase))
                    ReadXml(entry, format); // Applies DTD/entity prohibition to all XML parts.
                else if (format == "epub" && (entry.FullName.EndsWith(".opf", StringComparison.OrdinalIgnoreCase) || entry.FullName.EndsWith(".xhtml", StringComparison.OrdinalIgnoreCase) || entry.FullName.EndsWith(".svg", StringComparison.OrdinalIgnoreCase) || entry.FullName.EndsWith(".ncx", StringComparison.OrdinalIgnoreCase)))
                    ReadXml(entry, format);
            }
            if (format == "epub") { ValidateEpub(zip, parts, integrity); return; }
            ZipArchiveEntry typesEntry, relsEntry;
            if (!parts.TryGetValue("[Content_Types].xml", out typesEntry) || !parts.TryGetValue("_rels/.rels", out relsEntry))
                throw Error("output-invalid-docx", "DOCX is missing required OPC package parts.");
            XmlDocument types = ReadXml(typesEntry), rels = ReadXml(relsEntry);
            RequireRoot(types, "Types", TypesNs); RequireRoot(rels, "Relationships", RelsNs);
            string mainPart = null; HashSet<string> relationshipIds = new HashSet<string>(StringComparer.Ordinal);
            foreach (XmlNode child in rels.DocumentElement.ChildNodes) {
                XmlElement relation = child as XmlElement; if (relation == null) continue;
                if (relation.LocalName != "Relationship" || relation.NamespaceURI != RelsNs)
                    throw Error("output-invalid-docx", "Invalid root OPC relationship.");
                string id = relation.GetAttribute("Id");
                if (id.Length == 0 || !relationshipIds.Add(id)) throw Error("output-invalid-docx", "Invalid or duplicate OPC relationship identity.");
                if (relation.GetAttribute("Type") == OfficeRelationship) {
                    if (mainPart != null || relation.GetAttribute("TargetMode").Length != 0)
                        throw Error("output-invalid-docx", "DOCX must have one internal root officeDocument relationship.");
                    mainPart = relation.GetAttribute("Target");
                    if (mainPart.StartsWith("/", StringComparison.Ordinal)) mainPart = mainPart.Substring(1);
                    if (!SafePartName(mainPart, false)) throw Error("output-invalid-docx", "Invalid Word main document target.");
                }
            }
            ZipArchiveEntry main;
            if (mainPart == null || !parts.TryGetValue(mainPart, out main)) throw Error("output-invalid-docx", "DOCX main Word document part is missing.");
            bool correctType = false; HashSet<string> overrides = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            HashSet<string> defaults = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (XmlNode child in types.DocumentElement.ChildNodes) {
                XmlElement type = child as XmlElement; if (type == null) continue;
                string value = type.GetAttribute("ContentType");
                if (type.NamespaceURI != TypesNs || value.Length == 0 || value.IndexOf("macroEnabled", StringComparison.OrdinalIgnoreCase) >= 0 || value.IndexOf("vbaProject", StringComparison.OrdinalIgnoreCase) >= 0)
                    throw Error("output-invalid-docx", "Invalid or macro-enabled DOCX content type.");
                if (type.LocalName == "Override") {
                    string part = type.GetAttribute("PartName");
                    if (!part.StartsWith("/", StringComparison.Ordinal) || !SafePartName(part.Substring(1), false) || !overrides.Add(part))
                        throw Error("output-invalid-docx", "Invalid or duplicate OPC content type override.");
                    if (part.Substring(1) == mainPart) correctType = value == MainType;
                } else if (type.LocalName == "Default") {
                    string extension = type.GetAttribute("Extension");
                    if (extension.Length == 0 || !defaults.Add(extension)) throw Error("output-invalid-docx", "Invalid or duplicate OPC default content type.");
                } else throw Error("output-invalid-docx", "Unknown OPC content type declaration.");
            }
            if (!correctType) throw Error("output-invalid-docx", "The Word main part is not a plain DOCX document.");
            RequireRoot(ReadXml(main), "document", WordNs);
        }
    }
    private const string ContainerNs = "urn:oasis:names:tc:opendocument:xmlns:container", OpfNs = "http://www.idpf.org/2007/opf";
    private static void ValidateEpub(ZipArchive zip, Dictionary<string, ZipArchiveEntry> parts, List<ZipIntegrity> integrity)
    {
        ZipArchiveEntry mime, container;
        if (!parts.TryGetValue("mimetype", out mime) || !parts.TryGetValue("META-INF/container.xml", out container))
            throw Error("output-invalid-epub", "EPUB mimetype or container.xml is missing.");
        ZipIntegrity mimeHeader = integrity[zip.Entries.IndexOf(mime)];
        if (mimeHeader.Start != 0 || mimeHeader.Method != 0 || mimeHeader.LocalExtraLength != 0 || mimeHeader.ExtraLength != 0 || mime.Length != 20)
            throw Error("output-invalid-epub", "EPUB mimetype must be the first stored entry without extra fields.");
        byte[] expectedMime = Encoding.ASCII.GetBytes("application/epub+zip"), actualMime = new byte[20];
        using (Stream input = mime.Open()) ReadExactly(input, actualMime);
        for (int index = 0; index < expectedMime.Length; index++)
            if (actualMime[index] != expectedMime[index]) throw Error("output-invalid-epub", "EPUB mimetype must match exactly without BOM or whitespace.");
        if (parts.ContainsKey("META-INF/encryption.xml"))
            throw Error("output-invalid-epub", "Encrypted or obfuscated EPUB resources are unsupported.");
        XmlDocument document = ReadXml(container, "epub"); RequireRoot(document, "container", ContainerNs, "epub");
        XmlElement rootfiles = EpubChild(document.DocumentElement, "rootfiles", ContainerNs);
        // Unique rootfiles consume distinct ZIP parts, so their total OPF
        // parsing stays bounded by the already verified expanded-byte budget.
        HashSet<string> packagePaths = new HashSet<string>(StringComparer.Ordinal);
        int packages = 0;
        foreach (XmlNode child in rootfiles.ChildNodes) {
            XmlElement rootfile = child as XmlElement; if (rootfile == null) continue;
            ZipArchiveEntry package;
            string path = rootfile.GetAttribute("full-path");
            if (rootfile.LocalName != "rootfile" || rootfile.NamespaceURI != ContainerNs || rootfile.GetAttribute("media-type") != "application/oebps-package+xml" ||
                !SafePartName(path, false) || path.StartsWith("META-INF/", StringComparison.OrdinalIgnoreCase) || !packagePaths.Add(path) || !parts.TryGetValue(path, out package))
                throw Error("output-invalid-epub", "EPUB rootfile must identify a unique internal OPF package.");
            XmlDocument opf = ReadXml(package, "epub"); RequireRoot(opf, "package", OpfNs, "epub");
            string version = opf.DocumentElement.GetAttribute("version");
            if (version != "2.0" && !Regex.IsMatch(version, "\\A3\\.[0-9]+\\z")) throw Error("output-invalid-epub", "Only EPUB 2 and 3 packages are supported.");
            EpubChild(opf.DocumentElement, "metadata", OpfNs);
            XmlElement manifest = EpubChild(opf.DocumentElement, "manifest", OpfNs), spine = EpubChild(opf.DocumentElement, "spine", OpfNs);
            Dictionary<string, string> resources = new Dictionary<string, string>(StringComparer.Ordinal);
            HashSet<string> resourcePaths = new HashSet<string>(StringComparer.Ordinal);
            foreach (XmlNode itemNode in manifest.ChildNodes) {
                XmlElement item = itemNode as XmlElement; if (item == null) continue;
                string id = item.GetAttribute("id"), media = item.GetAttribute("media-type");
                string resourcePath = ResolveEpubPart(path, item.GetAttribute("href"));
                ZipArchiveEntry resource;
                if (item.LocalName != "item" || item.NamespaceURI != OpfNs || id.Length == 0 || resources.ContainsKey(id) || !resourcePaths.Add(resourcePath) || media.Length == 0 ||
                    resourcePath == "mimetype" || resourcePath.StartsWith("META-INF/", StringComparison.OrdinalIgnoreCase) || !parts.TryGetValue(resourcePath, out resource) || resource.FullName.EndsWith("/", StringComparison.Ordinal))
                    throw Error("output-invalid-epub", "EPUB manifest contains an invalid, duplicate or missing resource.");
                resources.Add(id, media);
            }
            bool linear = false;
            foreach (XmlNode itemNode in spine.ChildNodes) {
                XmlElement item = itemNode as XmlElement; if (item == null) continue;
                string media;
                if (item.LocalName != "itemref" || item.NamespaceURI != OpfNs || !resources.TryGetValue(item.GetAttribute("idref"), out media) || media != "application/xhtml+xml")
                    throw Error("output-invalid-epub", "EPUB reading order must reference existing XHTML resources.");
                if (item.GetAttribute("linear") != "no") linear = true;
            }
            if (!linear) throw Error("output-invalid-epub", "EPUB has no linear reading order.");
            packages++;
        }
        if (packages == 0) throw Error("output-invalid-epub", "EPUB has no package rootfile.");
    }
    private static XmlElement EpubChild(XmlElement parent, string name, string ns)
    {
        XmlElement result = null;
        foreach (XmlNode node in parent.ChildNodes) {
            XmlElement element = node as XmlElement;
            if (element == null || element.LocalName != name || element.NamespaceURI != ns) continue;
            if (result != null) throw Error("output-invalid-epub", "EPUB has duplicate " + name + " elements.");
            result = element;
        }
        if (result == null) throw Error("output-invalid-epub", "EPUB is missing " + name + ".");
        return result;
    }
    private static string ResolveEpubPart(string package, string reference)
    {
        if (String.IsNullOrEmpty(reference) || reference.Length > 2048 || reference[0] == '/' || reference.IndexOfAny(new[] { '\\', ':', '?', '#', '\0' }) >= 0 ||
            Regex.IsMatch(reference, "%(?![0-9a-fA-F]{2})|%2f|%5c|%00", RegexOptions.IgnoreCase))
            throw Error("output-invalid-epub", "EPUB resource reference is not a safe container-relative path.");
        string decoded = Uri.UnescapeDataString(reference);
        List<string> segments = new List<string>(package.Split('/')); segments.RemoveAt(segments.Count - 1);
        foreach (string segment in decoded.Split('/')) {
            if (segment == ".") continue;
            if (segment == "..") {
                if (segments.Count == 0) throw Error("output-invalid-epub", "EPUB resource reference leaves its container.");
                segments.RemoveAt(segments.Count - 1);
            } else segments.Add(segment);
        }
        string path = String.Join("/", segments.ToArray());
        if (decoded.StartsWith("/", StringComparison.Ordinal) || !SafePartName(path, false)) throw Error("output-invalid-epub", "EPUB resource path is unsafe.");
        return path;
    }
    private sealed class ZipIntegrity
    {
        internal uint Crc;
        internal long Length, CompressedLength, Start, End;
        internal int Method, LocalExtraLength, ExtraLength;
    }
    // Framework ZipArchive does not verify CRC-32 or require the local filename
    // to match the central directory. This small reader only checks ordinary
    // single-disk stored/deflated ZIP metadata; system ZipArchive still performs
    // decompression. ZIP64/encryption/multi-disk containers are unsupported.
    private static List<ZipIntegrity> ReadZipIntegrity(Stream stream, string format)
    {
        int tailLength = (int)Math.Min(stream.Length, 65557); byte[] tail = new byte[tailLength];
        stream.Position = stream.Length - tailLength; ReadExactly(stream, tail); int end = -1;
        for (int i = tail.Length - 22; i >= 0; i--) {
            if (BitConverter.ToUInt32(tail, i) == 0x06054b50 && i + 22 + BitConverter.ToUInt16(tail, i + 20) == tail.Length) { end = i; break; }
        }
        if (end < 0) throw Error("output-invalid-" + format, "Output has no ordinary ZIP end directory.");
        int count = BitConverter.ToUInt16(tail, end + 10);
        long centralSize = BitConverter.ToUInt32(tail, end + 12), centralOffset = BitConverter.ToUInt32(tail, end + 16);
        long centralEnd = stream.Length - tailLength + end;
        if (BitConverter.ToUInt16(tail, end + 4) != 0 || BitConverter.ToUInt16(tail, end + 6) != 0 ||
            BitConverter.ToUInt16(tail, end + 8) != count || count == 0 || count > MaxZipEntries ||
            centralOffset + centralSize != centralEnd)
            throw Error("output-invalid-" + format, "ZIP64, multi-disk, or inconsistent Output directories are unsupported.");
        List<ZipIntegrity> result = new List<ZipIntegrity>(); long cursor = centralOffset;
        for (int index = 0; index < count; index++) {
            if (cursor + 46 > centralEnd) throw Error("output-invalid-" + format, "Truncated ZIP central directory.");
            stream.Position = cursor; byte[] header = new byte[46]; ReadExactly(stream, header);
            ushort flags = BitConverter.ToUInt16(header, 8), method = BitConverter.ToUInt16(header, 10);
            int nameLength = BitConverter.ToUInt16(header, 28), extraLength = BitConverter.ToUInt16(header, 30), commentLength = BitConverter.ToUInt16(header, 32);
            long next = cursor + 46 + nameLength + extraLength + commentLength;
            if (BitConverter.ToUInt32(header, 0) != 0x02014b50 || BitConverter.ToUInt16(header, 6) > 20 ||
                (flags & ~0x080e) != 0 || (method != 0 && method != 8) || BitConverter.ToUInt16(header, 34) != 0 ||
                nameLength == 0 || next > centralEnd)
                throw Error("output-invalid-" + format, "Unsupported or malformed ordinary Output ZIP entry.");
            byte[] name = new byte[nameLength]; ReadExactly(stream, name);
            ZipIntegrity part = new ZipIntegrity { Crc = BitConverter.ToUInt32(header, 16), CompressedLength = BitConverter.ToUInt32(header, 20),
                Length = BitConverter.ToUInt32(header, 24), Start = BitConverter.ToUInt32(header, 42) };
            if (part.Start + 30 > centralOffset) throw Error("output-invalid-" + format, "Invalid ZIP local header offset.");
            stream.Position = part.Start; byte[] local = new byte[30]; ReadExactly(stream, local);
            int localNameLength = BitConverter.ToUInt16(local, 26), localExtraLength = BitConverter.ToUInt16(local, 28);
            part.Method = method; part.LocalExtraLength = localExtraLength; part.ExtraLength = extraLength;
            part.End = part.Start + 30 + localNameLength + localExtraLength + part.CompressedLength;
            if (BitConverter.ToUInt32(local, 0) != 0x04034b50 || BitConverter.ToUInt16(local, 6) != flags || BitConverter.ToUInt16(local, 8) != method ||
                localNameLength != nameLength || part.End > centralOffset)
                throw Error("output-invalid-" + format, "Output local ZIP header differs from its central directory.");
            byte[] localName = new byte[localNameLength]; ReadExactly(stream, localName);
            for (int i = 0; i < name.Length; i++) if (name[i] != localName[i]) throw Error("output-invalid-" + format, "Output local and central ZIP filenames differ.");
            if ((flags & 8) == 0) {
                if (BitConverter.ToUInt32(local, 14) != part.Crc || BitConverter.ToUInt32(local, 18) != part.CompressedLength || BitConverter.ToUInt32(local, 22) != part.Length)
                    throw Error("output-invalid-" + format, "Output local and central ZIP lengths or CRC differ.");
            } else {
                stream.Position = part.End; byte[] descriptor = new byte[12];
                if (part.End + 12 > centralOffset) throw Error("output-invalid-" + format, "Output ZIP data descriptor is missing.");
                ReadExactly(stream, descriptor);
                if (BitConverter.ToUInt32(descriptor, 0) == 0x08074b50) {
                    if (part.End + 16 > centralOffset) throw Error("output-invalid-" + format, "Output ZIP data descriptor is truncated.");
                    stream.Position = part.End + 4; ReadExactly(stream, descriptor); part.End += 4;
                }
                part.End += 12;
                if (BitConverter.ToUInt32(descriptor, 0) != part.Crc || BitConverter.ToUInt32(descriptor, 4) != part.CompressedLength || BitConverter.ToUInt32(descriptor, 8) != part.Length)
                    throw Error("output-invalid-" + format, "Output ZIP data descriptor differs from its central directory.");
            }
            result.Add(part); cursor = next;
        }
        if (cursor != centralEnd) throw Error("output-invalid-" + format, "Output ZIP central directory has unexplained data.");
        List<ZipIntegrity> ordered = new List<ZipIntegrity>(result); ordered.Sort(delegate(ZipIntegrity a, ZipIntegrity b) { return a.Start.CompareTo(b.Start); });
        long previousEnd = 0;
        foreach (ZipIntegrity part in ordered) {
            if (part.Start != previousEnd) throw Error("output-invalid-" + format, "Output ZIP local parts overlap or contain unexplained data.");
            previousEnd = part.End;
        }
        if (previousEnd != centralOffset) throw Error("output-invalid-" + format, "Output ZIP has unaccounted local data.");
        return result;
    }
    private static readonly uint[] CrcTable = CreateCrcTable();
    private static uint[] CreateCrcTable()
    {
        uint[] table = new uint[256];
        for (uint i = 0; i < table.Length; i++) { uint value = i; for (int bit = 0; bit < 8; bit++) value = (value & 1) == 0 ? value >> 1 : (value >> 1) ^ 0xedb88320u; table[i] = value; }
        return table;
    }
    private static bool SafePartName(string path, bool allowDirectory)
    {
        if (String.IsNullOrEmpty(path) || path.Length > 512 || path[0] == '/' || path.IndexOfAny(new char[] { '\\', ':', '%', '?', '#', '\0' }) >= 0) return false;
        string check = path;
        if (allowDirectory && check.EndsWith("/", StringComparison.Ordinal)) check = check.Substring(0, check.Length - 1);
        foreach (string segment in check.Split('/')) {
            if (segment.Length == 0 || segment == "." || segment == ".." || segment.EndsWith(".", StringComparison.Ordinal) || segment.EndsWith(" ", StringComparison.Ordinal)) return false;
            foreach (char c in segment) if (Char.IsControl(c)) return false;
        }
        return true;
    }
    private static XmlDocument ReadXml(ZipArchiveEntry entry, string format = "docx")
    {
        if (entry.Length > 16 * 1024 * 1024) throw Error("output-" + format + "-budget", "An output XML part exceeds the supported XML budget.");
        XmlReaderSettings settings = new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 16 * 1024 * 1024 };
        using (Stream input = entry.Open())
        using (XmlReader reader = XmlReader.Create(input, settings)) {
            XmlDocument document = new XmlDocument { XmlResolver = null }; document.Load(reader); return document;
        }
    }
    private static void RequireRoot(XmlDocument document, string name, string ns, string format = "docx")
    {
        if (document.DocumentElement == null || document.DocumentElement.LocalName != name || document.DocumentElement.NamespaceURI != ns)
            throw Error("output-invalid-" + format, "An output package XML root is invalid.");
    }
}

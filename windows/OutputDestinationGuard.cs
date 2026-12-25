using System;
using System.Collections.Generic;
using System.IO;

// Safe interim policy while full library/pending-source registration is not
// available: create a new file only. This is not a complete source registry.
// The directory lease pins the selected namespace through staging and commit.
internal sealed class OutputDestinationGuard : IDisposable
{
    private readonly List<OutputFileIdentity> directories = new List<OutputFileIdentity>();
    internal readonly string Destination;
    private bool disposed;
    private OutputDestinationGuard(string path) { Destination = path; }

    internal static OutputDestinationGuard Open(string path, string[] reservedRoots)
    {
        string full;
        try { full = OutputFileIdentity.ValidatePath(path); }
        catch (Exception) { throw LocationError(); }
        var lease = new OutputDestinationGuard(full);
        try {
            // Lexical exclusions remain conservative even if an internal root
            // is temporarily absent or moved by another application.
            foreach (string root in reservedRoots) {
                string normalized = Path.GetFullPath(root).TrimEnd('\\', '/');
                if (Inside(full, normalized)) throw LocationError();
            }
            var parents = new List<string>();
            for (string current = Path.GetDirectoryName(full); current != null; current = Path.GetDirectoryName(current)) parents.Add(current);
            parents.Reverse();
            foreach (string parent in parents) {
                if ((File.GetAttributes(parent) & FileAttributes.ReparsePoint) != 0) throw LocationError();
                var directory = OutputFileIdentity.Open(parent, true, true);
                lease.directories.Add(directory);
                if (lease.directories.Count > 1) {
                    string expected = lease.directories[lease.directories.Count - 2].FinalPath.TrimEnd('\\', '/') + "\\" + Path.GetFileName(parent);
                    if (!String.Equals(directory.FinalPath.TrimEnd('\\', '/'), expected, StringComparison.OrdinalIgnoreCase)) throw LocationError();
                }
                if ((File.GetAttributes(parent) & FileAttributes.ReparsePoint) != 0) throw LocationError();
            }
            if (lease.directories.Count == 0) throw LocationError();
            string physicalParent = lease.directories[lease.directories.Count - 1].FinalPath.TrimEnd('\\', '/');
            foreach (string root in reservedRoots) {
                using (var reserved = OutputFileIdentity.Open(root, true, false))
                    if (Inside(physicalParent, reserved.FinalPath.TrimEnd('\\', '/'))) throw LocationError();
            }
            lease.ValidateNewTarget();
            return lease;
        } catch (DocumentFileError) { lease.Dispose(); throw; }
          catch (Exception) { lease.Dispose(); throw LocationError(); }
    }
    private static bool Inside(string path, string root)
    { return String.Equals(path, root, StringComparison.OrdinalIgnoreCase) || path.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase); }
    private static DocumentFileError LocationError()
    { return new DocumentFileError("export-location-unsupported", "Choose a normal local folder outside Malo's data and application folders.", null, null, "not-committed"); }
    internal void ValidateNewTarget()
    {
        if (disposed) throw new ObjectDisposedException("OutputDestinationGuard");
        try { File.GetAttributes(Destination); }
        catch (FileNotFoundException) { return; }
        catch (Exception) { throw LocationError(); }
        throw new DocumentFileError("export-new-name", "Not all physical sources can be verified yet. Choose a new file name; existing files will not be replaced.", null, Destination, "not-committed");
    }
    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        for (int i = directories.Count - 1; i >= 0; i--) directories[i].Dispose();
        directories.Clear();
    }
}

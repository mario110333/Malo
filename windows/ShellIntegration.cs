using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Security.Principal;
using System.ComponentModel;
using Microsoft.Win32;

internal sealed class IntegrationFileType {
    public string extension { get; set; }
    public string expectedProgId { get; set; }
    public string currentProgId { get; set; }
    public string state { get; set; }
    public string command { get; set; }
    public string documentIcon { get; set; }
}
internal sealed class IntegrationStatus {
    public bool registered { get; set; }
    public bool userRegistered { get; set; }
    public bool machineRegistered { get; set; }
    public bool requiresElevation { get; set; }
    public bool needsRepair { get; set; }
    public bool canRepair { get; set; }
    public bool conflict { get; set; }
    public string repairStatus { get; set; }
    public string[] issues { get; set; }
    public IntegrationFileType[] fileTypes { get; set; }
}

// Candidate registration only. Default choices belong to Windows UI.
internal static class ShellIntegration {
    private const string AppPaths = @"Software\Microsoft\Windows\CurrentVersion\App Paths\Malo.exe";
    private const string Uninstall = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\{E74411A5-5A7B-4966-AF32-8EF915881E60}_is1";
    private sealed class Definition {
        public int schemaVersion { get; set; }
        public string product { get; set; }
        public string executable { get; set; }
        public string registeredName { get; set; }
        public Format[] fileTypes { get; set; }
        public Entry[] entries { get; set; }
    }
    private sealed class Format { public string extension { get; set; } public string progId { get; set; } }
    private sealed class Entry {
        public string Path { get; set; }
        public string Name { get; set; }
        public string Kind { get; set; }
        public string Value { get; set; }
        public bool Remove { get; set; }
        public bool Machine { get; set; }
    }
    private sealed class Snapshot {
        public string Path { get; set; }
        public string Name { get; set; }
        public bool Existed { get; set; }
        public string Kind { get; set; }
        public object Value { get; set; }
    }
    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int AssocQueryStringW(uint flags, uint query, string association, string extra, StringBuilder output, ref uint length);
    [DllImport("shell32.dll")]
    private static extern void SHChangeNotify(int eventId, uint flags, IntPtr first, IntPtr second);

    private static Definition LoadDefinition() {
        using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Malo.ShellIntegration.json")) {
            if (stream == null || stream.Length > 65536) throw new InvalidDataException("invalid-definition");
            Definition result;
            using (var reader = new StreamReader(stream, Encoding.UTF8)) result = new JavaScriptSerializer().Deserialize<Definition>(reader.ReadToEnd());
            if (result == null || result.schemaVersion != 1 || result.product != "Malo" || result.executable != "Malo.exe" || result.registeredName != "MaloPreview" || result.entries == null || result.entries.Length > 100 || result.fileTypes == null || result.fileTypes.Length != 3) throw new InvalidDataException("invalid-definition");
            var allowed = new Regex(@"^Software\\(Classes\\(MaloPreview\.(Markdown|Text)(\\(DefaultIcon|Application|shell\\open\\command))?|Applications\\Malo\.exe(\\(DefaultIcon|shell\\open\\command|SupportedTypes))?|\.(md|markdown|txt)\\OpenWithProgids)|MaloPreview\\Capabilities(\\FileAssociations)?|RegisteredApplications|Microsoft\\Windows\\CurrentVersion\\App Paths\\Malo\.exe)$", RegexOptions.IgnoreCase);
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            int machineEntries = 0;
            foreach (Entry item in result.entries) {
                if (item == null || item.Path == null || item.Name == null || !allowed.IsMatch(item.Path) || !seen.Add(item.Path + "|" + item.Name)) throw new InvalidDataException("invalid-definition");
                if (item.Path == @"Software\RegisteredApplications" && item.Name != "MaloPreview") throw new InvalidDataException("invalid-definition");
                if (item.Path.EndsWith(@"\OpenWithProgids", StringComparison.OrdinalIgnoreCase) && item.Name != "MaloPreview.Markdown" && item.Name != "MaloPreview.Text") throw new InvalidDataException("invalid-definition");
                if (item.Remove ? item.Path != @"Software\Classes\Applications\Malo.exe" || item.Name != "NoOpenWith" : item.Kind != "String" && item.Kind != "None") throw new InvalidDataException("invalid-definition");
                bool machine = !item.Remove && (item.Path.StartsWith(@"Software\Classes\MaloPreview.", StringComparison.OrdinalIgnoreCase) || item.Path.EndsWith(@"\OpenWithProgids", StringComparison.OrdinalIgnoreCase) || item.Path.StartsWith(@"Software\MaloPreview\Capabilities", StringComparison.OrdinalIgnoreCase) || item.Path == @"Software\RegisteredApplications");
                if (item.Machine != machine) throw new InvalidDataException("invalid-machine-scope");
                if (item.Machine) machineEntries++;
            }
            if (machineEntries != 22) throw new InvalidDataException("invalid-machine-scope");
            foreach (Format format in result.fileTypes)
                if (format == null || (format.extension != ".md" && format.extension != ".markdown" && format.extension != ".txt") || format.progId != (format.extension == ".txt" ? "MaloPreview.Text" : "MaloPreview.Markdown")) throw new InvalidDataException("invalid-definition");
            return result;
        }
    }
    private static string Executable() { return Path.GetFullPath(Assembly.GetExecutingAssembly().Location); }
    private static object ExpectedValue(Entry item, string executable) {
        if (item.Kind == "None") return new byte[0];
        return (item.Value ?? "").Replace("@EXE@", executable).Replace("@APP@", Path.GetDirectoryName(executable));
    }
    private static Snapshot Read(RegistryKey root, Entry item) {
        var saved = new Snapshot { Path = item.Path, Name = item.Name };
        using (RegistryKey key = root.OpenSubKey(item.Path)) {
            if (key == null || Array.IndexOf(key.GetValueNames(), item.Name) < 0) return saved;
            saved.Existed = true; saved.Kind = key.GetValueKind(item.Name).ToString();
            saved.Value = key.GetValue(item.Name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
        }
        return saved;
    }
    private static bool Matches(Snapshot saved, Entry item, string executable) {
        if (item.Remove) return !saved.Existed;
        if (!saved.Existed || saved.Kind != item.Kind) return false;
        if (item.Kind == "None") return saved.Value is byte[] && ((byte[])saved.Value).Length == 0;
        return String.Equals(saved.Value as string, ExpectedValue(item, executable) as string, StringComparison.Ordinal);
    }
    private static bool IsConflict(RegistryKey root, string executable, bool machine) {
        string expected = "\"" + executable + "\" \"%1\"";
        foreach (string id in machine ? new[] { "MaloPreview.Markdown", "MaloPreview.Text" } : new[] { "MaloPreview.Markdown", "MaloPreview.Text", @"Applications\Malo.exe" })
            using (RegistryKey key = root.OpenSubKey(@"Software\Classes\" + id + @"\shell\open\command")) {
                string value = key == null ? null : key.GetValue("") as string;
                if (!String.IsNullOrEmpty(value) && !String.Equals(value, expected, StringComparison.OrdinalIgnoreCase)) return true;
            }
        if (!machine) using (RegistryKey key = root.OpenSubKey(AppPaths)) {
            string value = key == null ? null : key.GetValue("") as string;
            if (!String.IsNullOrEmpty(value) && !String.Equals(value, executable, StringComparison.OrdinalIgnoreCase)) return true;
        }
        using (RegistryKey key = root.OpenSubKey(@"Software\RegisteredApplications")) {
            string value = key == null ? null : key.GetValue("MaloPreview") as string;
            if (!String.IsNullOrEmpty(value) && !String.Equals(value, @"Software\MaloPreview\Capabilities", StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }
    private static bool ResourcesPresent(string executable) {
        string directory = Path.GetDirectoryName(executable);
        foreach (string name in new[] { "Malo.ico", @"icons\md.ico", @"icons\txt.ico" })
            if (!File.Exists(Path.Combine(directory, name))) return false;
        return File.Exists(executable) && String.Equals(Path.GetFileName(executable), "Malo.exe", StringComparison.OrdinalIgnoreCase);
    }
    private static bool IsInstalled(RegistryKey root, string executable) {
        using (RegistryKey key = root.OpenSubKey(Uninstall)) {
            string location = key == null ? null : key.GetValue("InstallLocation") as string;
            if (String.IsNullOrWhiteSpace(location)) return false;
            try { return String.Equals(Path.GetFullPath(location).TrimEnd('\\'), Path.GetDirectoryName(executable).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase); }
            catch (ArgumentException) { return false; }
        }
    }
    internal static string QueryAssociation(string extension, uint query) {
        uint length = 0;
        AssocQueryStringW(0, query, extension, null, null, ref length);
        if (length == 0 || length > 32768) return null;
        var output = new StringBuilder((int)length);
        return AssocQueryStringW(0, query, extension, null, output, ref length) == 0 ? output.ToString() : null;
    }
    internal static IntegrationStatus Check() {
        string executable = Executable();
        using (RegistryKey machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            return CheckCombinedAt(Registry.CurrentUser, machine, executable, IsInstalled(machine, executable));
    }
    internal static IntegrationStatus CheckAt(RegistryKey root, string executable, bool installed) {
        return CheckScopeAt(root, executable, installed, false);
    }
    internal static IntegrationStatus CheckMachineAt(RegistryKey root, string executable, bool installed) {
        return CheckScopeAt(root, executable, installed, true);
    }
    private static bool HasUserRegistration(RegistryKey root) {
        foreach (string path in new[] { @"Software\Classes\MaloPreview.Markdown", @"Software\Classes\MaloPreview.Text", @"Software\MaloPreview\Capabilities" })
            using (RegistryKey key = root.OpenSubKey(path)) if (key != null) return true;
        return false;
    }
    internal static IntegrationStatus CheckCombinedAt(RegistryKey user, RegistryKey machine, string executable, bool installed) {
        IntegrationStatus userStatus = CheckScopeAt(user, executable, installed, false);
        IntegrationStatus machineStatus = CheckScopeAt(machine, executable, installed, true);
        bool hasUser = HasUserRegistration(user);
        bool userComplete = !hasUser || userStatus.registered;
        var issues = new List<string>();
        if (hasUser) foreach (string issue in userStatus.issues) issues.Add("user: " + issue);
        foreach (string issue in machineStatus.issues) issues.Add("machine: " + issue);
        bool conflict = machineStatus.conflict || (hasUser && userStatus.conflict);
        if (!installed) issues.Add("portable");
        if (!ResourcesPresent(executable)) issues.Add("resources-missing");
        return new IntegrationStatus { registered = userComplete && machineStatus.registered,
            userRegistered = userStatus.registered, machineRegistered = machineStatus.registered,
            needsRepair = !userComplete || machineStatus.needsRepair, requiresElevation = machineStatus.needsRepair && !IsAdministrator(),
            canRepair = installed && ResourcesPresent(executable) && !conflict, conflict = conflict,
            issues = issues.ToArray(), fileTypes = userStatus.fileTypes };
    }
    private static IntegrationStatus CheckScopeAt(RegistryKey root, string executable, bool installed, bool machine) {
        Definition definition = LoadDefinition();
        var issues = new List<string>();
        foreach (Entry item in definition.entries)
            if (!machine || item.Machine)
            if (!Matches(Read(root, item), item, executable)) issues.Add(item.Path + " / " + item.Name);
        int missing = issues.Count;
        bool conflict = IsConflict(root, executable, machine);
        bool resources = ResourcesPresent(executable);
        var formats = new List<IntegrationFileType>();
        foreach (Format format in definition.fileTypes) {
            string current = QueryAssociation(format.extension, 20); // ASSOCSTR_PROGID: effective association, not candidate display name.
            formats.Add(new IntegrationFileType { extension = format.extension, expectedProgId = format.progId, currentProgId = current,
                state = String.IsNullOrEmpty(current) || String.Equals(current, "Unknown", StringComparison.OrdinalIgnoreCase) ? "unknown" : String.Equals(current, format.progId, StringComparison.OrdinalIgnoreCase) ? "dedicated" : String.Equals(current, @"Applications\Malo.exe", StringComparison.OrdinalIgnoreCase) ? "generic" : "other",
                command = QueryAssociation(format.extension, 1), documentIcon = QueryAssociation(format.extension, 15) });
        }
        if (!installed) issues.Add("portable");
        if (!resources) issues.Add("resources-missing");
        return new IntegrationStatus { registered = missing == 0, needsRepair = missing != 0,
            userRegistered = !machine && missing == 0, machineRegistered = machine && missing == 0,
            requiresElevation = machine && missing != 0 && !IsAdministrator(),
            canRepair = installed && resources && !conflict, conflict = conflict, issues = issues.ToArray(), fileTypes = formats.ToArray() };
    }
    private static bool IsAdministrator() { return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator); }
    internal static IntegrationStatus Repair() {
        using (var mutex = new Mutex(false, @"Local\Malo.ShellIntegration")) {
            bool acquired;
            try { acquired = mutex.WaitOne(3000); } catch (AbandonedMutexException) { acquired = true; }
            if (!acquired) throw new InvalidOperationException("busy");
            try {
                string executable = Executable();
                string backupDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MaloPreview", "ShellIntegrationBackups");
                IntegrationStatus before = Check();
                if (before.conflict) throw new InvalidOperationException("conflict");
                if (!before.canRepair) throw new InvalidOperationException(ResourcesPresent(executable) ? "portable" : "resources-missing");
                if (!before.needsRepair) { before.repairStatus = "unchanged"; return before; }
                if (!before.machineRegistered) {
                    if (IsAdministrator()) RepairMachine();
                    else RequestMachineRepair(executable, backupDirectory);
                }
                IntegrationStatus result = Check();
                if (result.needsRepair) throw new IOException("registration-verification-failed");
                result.repairStatus = "repaired";
                SHChangeNotify(0x08000000, 0x1000, IntPtr.Zero, IntPtr.Zero);
                return result;
            } finally { mutex.ReleaseMutex(); }
        }
    }
    private sealed class CommandReport { public IntegrationStatus result { get; set; } public string error { get; set; } }
    private static void RequestMachineRepair(string executable, string backupDirectory) {
        EnsureUnlinkedPath(backupDirectory); Directory.CreateDirectory(backupDirectory);
        string report = Path.Combine(backupDirectory, "elevation-" + Guid.NewGuid().ToString("N") + ".json");
        try {
            using (Process child = Process.Start(new ProcessStartInfo(executable, "--repair-machine-integration \"" + report + "\"") { UseShellExecute = true, Verb = "runas", WorkingDirectory = Path.GetDirectoryName(executable), WindowStyle = ProcessWindowStyle.Hidden })) {
                if (child == null || !child.WaitForExit(90000)) throw new InvalidOperationException("elevation-timeout");
                if (!File.Exists(report) || new FileInfo(report).Length > 1048576) throw new IOException("integration-failed");
                CommandReport response = new JavaScriptSerializer().Deserialize<CommandReport>(File.ReadAllText(report));
                if (response == null || response.result == null || !response.result.machineRegistered || !String.IsNullOrEmpty(response.error) || child.ExitCode != 0)
                    throw new InvalidOperationException(response != null && response.error == "conflict" ? "conflict" : "integration-failed");
            }
        } catch (Win32Exception error) { if (error.NativeErrorCode == 1223) throw new InvalidOperationException("elevation-cancelled"); throw; }
    }
    private static IntegrationStatus WithMachineLock(Func<IntegrationStatus> action) {
        using (var mutex = new Mutex(false, @"Global\Malo.ShellIntegrationMachine")) {
            bool acquired;
            try { acquired = mutex.WaitOne(3000); } catch (AbandonedMutexException) { acquired = true; }
            if (!acquired) throw new InvalidOperationException("busy");
            try { return action(); } finally { mutex.ReleaseMutex(); }
        }
    }
    private static IntegrationStatus RepairMachine() {
        if (!IsAdministrator()) throw new InvalidOperationException("administrator-required");
        return WithMachineLock(delegate {
            string executable = Executable();
            using (RegistryKey machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64)) {
                bool installed = IsInstalled(machine, executable);
                string backups = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "MaloPreview", "ShellIntegrationBackups");
                IntegrationStatus result = RepairMachineAt(machine, executable, installed, backups, null);
                if (result.repairStatus == "repaired") SHChangeNotify(0x08000000, 0x1000, IntPtr.Zero, IntPtr.Zero);
                return result;
            }
        });
    }
    // Injectable root/path and write hook allow failure tests under an isolated registry fixture.
    internal static IntegrationStatus RepairAt(RegistryKey root, string executable, bool installed, string backupDirectory, Action<int> beforeWrite) {
        return RepairScopeAt(root, executable, installed, backupDirectory, beforeWrite, false);
    }
    internal static IntegrationStatus RepairMachineAt(RegistryKey root, string executable, bool installed, string backupDirectory, Action<int> beforeWrite) {
        return RepairScopeAt(root, executable, installed, backupDirectory, beforeWrite, true);
    }
    private static IntegrationStatus RepairScopeAt(RegistryKey root, string executable, bool installed, string backupDirectory, Action<int> beforeWrite, bool machine) {
        IntegrationStatus status = CheckScopeAt(root, executable, installed, machine);
        if (status.conflict) throw new InvalidOperationException("conflict");
        if (!installed) throw new InvalidOperationException("portable");
        if (!ResourcesPresent(executable)) throw new InvalidOperationException("resources-missing");
        if (!status.needsRepair) { status.repairStatus = "unchanged"; return status; }
        var changes = new List<Entry>(); var snapshots = new List<Snapshot>();
        var absentKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (Entry item in LoadDefinition().entries) {
            if (machine && !item.Machine) continue;
            Snapshot saved = Read(root, item);
            if (Matches(saved, item, executable)) continue;
            changes.Add(item); snapshots.Add(saved);
            string path = item.Path;
            while (!String.IsNullOrEmpty(path)) {
                using (RegistryKey key = root.OpenSubKey(path)) if (key == null) absentKeys.Add(path);
                int slash = path.LastIndexOf('\\'); path = slash < 0 ? null : path.Substring(0, slash);
            }
        }
        EnsureUnlinkedPath(backupDirectory);
        Directory.CreateDirectory(backupDirectory);
        string backup = Path.Combine(backupDirectory, DateTime.UtcNow.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N") + ".json");
        WriteNewReport(backup, new { createdAt = DateTime.UtcNow.ToString("o"), executable = executable, registryRoot = root.Name, values = snapshots });
        int applied = 0;
        try {
            for (int index = 0; index < changes.Count; index++) {
                if (beforeWrite != null) beforeWrite(index);
                Entry item = changes[index];
                using (RegistryKey key = root.CreateSubKey(item.Path)) {
                    applied = index + 1;
                    if (item.Remove) key.DeleteValue(item.Name, false);
                    else key.SetValue(item.Name, ExpectedValue(item, executable), (RegistryValueKind)Enum.Parse(typeof(RegistryValueKind), item.Kind));
                }
            }
            foreach (Entry item in changes)
                if (!Matches(Read(root, item), item, executable)) throw new IOException("registration-verification-failed");
        } catch (Exception original) {
            var rollbackFailures = new List<string>();
            for (int index = applied - 1; index >= 0; index--) {
                Snapshot saved = snapshots[index];
                try {
                    using (RegistryKey key = root.OpenSubKey(saved.Path, true)) {
                        if (key == null) continue;
                        if (saved.Existed) key.SetValue(saved.Name, saved.Value, (RegistryValueKind)Enum.Parse(typeof(RegistryValueKind), saved.Kind));
                        else key.DeleteValue(saved.Name, false);
                    }
                } catch { rollbackFailures.Add(saved.Path); }
            }
            var paths = new List<string>(absentKeys); paths.Sort(delegate(string left, string right) { return right.Length.CompareTo(left.Length); });
            foreach (string path in paths) try {
                bool empty;
                using (RegistryKey key = root.OpenSubKey(path)) empty = key != null && key.ValueCount == 0 && key.SubKeyCount == 0;
                if (empty) root.DeleteSubKey(path, false);
            } catch { rollbackFailures.Add(path); }
            if (rollbackFailures.Count != 0) throw new IOException("rollback-incomplete", original);
            throw;
        }
        status = CheckScopeAt(root, executable, installed, machine);
        status.repairStatus = "repaired";
        return status;
    }
    private static IntegrationStatus UnregisterMachine() {
        if (!IsAdministrator()) throw new InvalidOperationException("administrator-required");
        return WithMachineLock(delegate {
            string executable = Executable();
            using (RegistryKey machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64)) {
                if (!IsInstalled(machine, executable)) throw new InvalidOperationException("portable");
                if (IsConflict(machine, executable, true)) return new IntegrationStatus { conflict = true, repairStatus = "preserved" };
                IntegrationStatus result = UnregisterMachineAt(machine, executable, Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "MaloPreview", "ShellIntegrationBackups"), null);
                SHChangeNotify(0x08000000, 0x1000, IntPtr.Zero, IntPtr.Zero);
                return result;
            }
        });
    }
    internal static IntegrationStatus UnregisterMachineAt(RegistryKey root, string executable, string backupDirectory, Action<int> beforeWrite) {
        if (IsConflict(root, executable, true)) throw new InvalidOperationException("conflict");
        var items = new List<Entry>(); var saved = new List<Snapshot>();
        foreach (Entry item in LoadDefinition().entries) if (item.Machine) {
            Snapshot snapshot = Read(root, item);
            if (Matches(snapshot, item, executable)) { items.Add(item); saved.Add(snapshot); }
        }
        if (items.Count == 0) { IntegrationStatus empty = CheckMachineAt(root, executable, true); empty.repairStatus = "unchanged"; return empty; }
        EnsureUnlinkedPath(backupDirectory); Directory.CreateDirectory(backupDirectory);
        WriteNewReport(Path.Combine(backupDirectory, "unregister-machine-" + Guid.NewGuid().ToString("N") + ".json"), new { createdAt = DateTime.UtcNow.ToString("o"), executable = executable, registryRoot = root.Name, values = saved });
        int applied = 0;
        try {
            for (int index = 0; index < items.Count; index++) {
                if (beforeWrite != null) beforeWrite(index);
                Entry item = items[index];
                if (!Matches(Read(root, item), item, executable)) throw new InvalidOperationException("conflict");
                using (RegistryKey key = root.OpenSubKey(item.Path, true)) { key.DeleteValue(item.Name, false); applied = index + 1; }
            }
        } catch (Exception original) {
            bool failed = false;
            for (int index = applied - 1; index >= 0; index--) try {
                Snapshot snapshot = saved[index];
                using (RegistryKey key = root.CreateSubKey(snapshot.Path)) key.SetValue(snapshot.Name, snapshot.Value, (RegistryValueKind)Enum.Parse(typeof(RegistryValueKind), snapshot.Kind));
            } catch { failed = true; }
            if (failed) throw new IOException("rollback-incomplete", original);
            throw;
        }
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (Entry item in items) {
            string part = item.Path;
            while (!String.IsNullOrEmpty(part)) { paths.Add(part); int slash = part.LastIndexOf('\\'); part = slash < 0 ? null : part.Substring(0, slash); }
        }
        var ordered = new List<string>(paths); ordered.Sort(delegate(string a, string b) { return b.Length.CompareTo(a.Length); });
        foreach (string path in ordered) {
            bool empty;
            using (RegistryKey key = root.OpenSubKey(path)) empty = key != null && key.ValueCount == 0 && key.SubKeyCount == 0;
            if (empty) root.DeleteSubKey(path, false);
        }
        IntegrationStatus result = CheckMachineAt(root, executable, true); result.repairStatus = "removed"; return result;
    }
    private static void EnsureUnlinkedPath(string path) {
        string current = Path.GetFullPath(path);
        while (!String.IsNullOrEmpty(current)) {
            if ((Directory.Exists(current) || File.Exists(current)) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) throw new IOException("linked-report-path");
            current = Path.GetDirectoryName(current);
        }
    }
    private static void WriteNewReport(string path, object report) {
        string full = Path.GetFullPath(path);
        EnsureUnlinkedPath(full);
        string parent = Path.GetDirectoryName(full);
        if (!Directory.Exists(parent)) throw new DirectoryNotFoundException("report-directory-missing");
        using (var stream = new FileStream(full, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        using (var writer = new StreamWriter(stream, new UTF8Encoding(false))) writer.Write(new JavaScriptSerializer().Serialize(report));
    }
    internal static string SettingsUri(bool machineRegistered) {
        return machineRegistered ? "ms-settings:defaultapps?registeredAppMachine=MaloPreview" : "ms-settings:defaultapps";
    }
    internal static void OpenSettings() {
        Process.Start(new ProcessStartInfo(SettingsUri(Check().machineRegistered)) { UseShellExecute = true });
    }
    internal static bool HandleCommandLine(string[] args) {
        if (args == null || args.Length == 0 || (args[0] != "--check-integration" && args[0] != "--repair-integration" && args[0] != "--repair-machine-integration" && args[0] != "--unregister-machine-integration")) return false;
        if (args.Length != 2) { Environment.ExitCode = 2; return true; }
        try {
            // Reserve the report first: refuse an existing file before a repair can mutate anything.
            string path = Path.GetFullPath(args[1]); EnsureUnlinkedPath(path);
            using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                object report;
                try { report = new { result = args[0] == "--repair-integration" ? Repair() : args[0] == "--repair-machine-integration" ? RepairMachine() : args[0] == "--unregister-machine-integration" ? UnregisterMachine() : Check(), error = (string)null }; }
                catch (Exception error) { Environment.ExitCode = 1; report = new { result = (IntegrationStatus)null, error = SafeError(error) }; }
                using (var writer = new StreamWriter(stream, new UTF8Encoding(false))) writer.Write(new JavaScriptSerializer().Serialize(report));
            }
        } catch { Environment.ExitCode = 2; }
        return true;
    }
    internal static string SafeError(Exception error) {
        if (error is UnauthorizedAccessException) return "access-denied";
        foreach (string code in new[] { "conflict", "portable", "resources-missing", "busy", "rollback-incomplete", "administrator-required", "elevation-cancelled", "elevation-timeout" }) if (error.Message == code) return code;
        return "integration-failed";
    }
}

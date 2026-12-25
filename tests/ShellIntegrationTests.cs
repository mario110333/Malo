using System;
using System.Collections.Generic;
using System.IO;
using Microsoft.Win32;

internal static class ShellIntegrationTests {
    private static void Assert(bool value, string message) { if (!value) throw new Exception(message); }
    private static void Put(RegistryKey root, string path, string name, string value) {
        using (RegistryKey key = root.CreateSubKey(path)) key.SetValue(name, value);
    }
    private static string Inventory(RegistryKey root) {
        var records = new List<string>(); Collect(root, "", records); records.Sort(StringComparer.Ordinal);
        return String.Join("\n", records.ToArray());
    }
    private static void Collect(RegistryKey key, string path, List<string> records) {
        records.Add("KEY " + path);
        foreach (string name in key.GetValueNames()) {
            object value = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
            string text = value is byte[] ? BitConverter.ToString((byte[])value) : value is string[] ? String.Join("|", (string[])value) : Convert.ToString(value);
            records.Add(path + "|" + name + "|" + key.GetValueKind(name) + "|" + text);
        }
        foreach (string child in key.GetSubKeyNames()) using (RegistryKey next = key.OpenSubKey(child)) Collect(next, path + "\\" + child, records);
    }
    public static void Main(string[] args) {
        Assert(ShellIntegration.SettingsUri(true) == "ms-settings:defaultapps?registeredAppMachine=MaloPreview", "machine registration opened the user application page");
        Assert(ShellIntegration.SettingsUri(false) == "ms-settings:defaultapps", "missing machine registration opened an unavailable application page");
        string name = @"Software\MaloShellIntegrationTest-" + Guid.NewGuid().ToString("N");
        string directory = args[0]; string exe = Path.Combine(directory, "Malo.exe");
        Directory.CreateDirectory(Path.Combine(directory, "icons"));
        foreach (string file in new[] { "Malo.exe", "Malo.ico", @"icons\md.ico", @"icons\txt.ico" }) File.WriteAllText(Path.Combine(directory, file), "fixture");
        using (RegistryKey root = Registry.CurrentUser.CreateSubKey(name)) {
            try {
                Put(root, @"Software\Classes\.md", "", "Other.Markdown");
                Put(root, @"Software\Classes\.md\OpenWithProgids", "Other.Markdown", "");
                Put(root, @"Software\RegisteredApplications", "Other", @"Software\Other\Capabilities");
                Put(root, @"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoice", "ProgId", "Other.Markdown");
                Put(root, @"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoice", "Hash", "keep-choice");
                Put(root, @"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoiceLatest\ProgId", "", "Other.Markdown");
                Put(root, @"Software\Classes\Applications\Malo.exe", "NoOpenWith", "old-hidden");
                string before = Inventory(root);
                IntegrationStatus check = ShellIntegration.CheckAt(root, exe, true);
                Assert(!check.registered && check.needsRepair && check.canRepair, "missing registration diagnosis");
                foreach (IntegrationFileType format in check.fileTypes) if (String.Equals(format.currentProgId, "Unknown", StringComparison.OrdinalIgnoreCase)) Assert(format.state == "unknown", "Windows unknown-file fallback reported as an application");
                Assert(before == Inventory(root), "check mutated registry");
                bool failed = false;
                try { ShellIntegration.RepairAt(root, exe, true, Path.Combine(directory, "backups"), delegate(int index) { if (index == 20) throw new IOException("injected-write-failure"); }); } catch (IOException error) { failed = error.Message == "injected-write-failure"; }
                Assert(failed && before == Inventory(root), "partial repair did not restore complete fixture including removed flag and created keys");
                IntegrationStatus repaired = ShellIntegration.RepairAt(root, exe, true, Path.Combine(directory, "backups"), null);
                Assert(repaired.registered && !repaired.needsRepair && repaired.repairStatus == "repaired", "repair did not register shared definition");
                using (RegistryKey key = root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\App Paths\Malo.exe")) Assert((string)key.GetValue("") == exe, "App Paths missing");
                using (RegistryKey key = root.OpenSubKey(@"Software\Classes\.md")) Assert((string)key.GetValue("") == "Other.Markdown", "extension default changed");
                using (RegistryKey key = root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoice")) Assert((string)key.GetValue("Hash") == "keep-choice", "UserChoice changed");
                using (RegistryKey key = root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoiceLatest\ProgId")) Assert((string)key.GetValue("") == "Other.Markdown", "UserChoiceLatest changed");
                using (RegistryKey key = root.OpenSubKey(@"Software\RegisteredApplications")) Assert((string)key.GetValue("Other") == @"Software\Other\Capabilities", "other app changed");
                using (RegistryKey key = root.OpenSubKey(@"Software\Classes\.md\OpenWithProgids")) Assert((string)key.GetValue("Other.Markdown") == "", "other handler removed");
                string registered = Inventory(root); int backups = Directory.GetFiles(Path.Combine(directory, "backups")).Length;
                Assert(ShellIntegration.RepairAt(root, exe, true, Path.Combine(directory, "backups"), null).repairStatus == "unchanged", "repeat repair was not a no-op");
                Assert(registered == Inventory(root) && backups == Directory.GetFiles(Path.Combine(directory, "backups")).Length, "no-op created writes/backups");
                string machineName = name + "-machine";
                using (RegistryKey machine = Registry.CurrentUser.CreateSubKey(machineName)) {
                    try {
                        Put(machine, @"Software\Classes\.md", "", "Other.Markdown");
                        Put(machine, @"Software\Classes\.md\OpenWithProgids", "Other.Markdown", "");
                        Put(machine, @"Software\RegisteredApplications", "Other", @"Software\Other\Capabilities");
                        string machineBefore = Inventory(machine);
                        IntegrationStatus combined = ShellIntegration.CheckCombinedAt(root, machine, exe, true);
                        Assert(!combined.registered && combined.userRegistered && !combined.machineRegistered && combined.needsRepair, "user-only registration falsely reported complete");
                        failed = false;
                        try { ShellIntegration.RepairMachineAt(machine, exe, true, Path.Combine(directory, "machine-backups"), delegate(int index) { if (index == 20) throw new IOException("machine-write-failure"); }); } catch (IOException error) { failed = error.Message == "machine-write-failure"; }
                        Assert(failed && machineBefore == Inventory(machine), "machine partial repair did not restore complete tree");
                        IntegrationStatus machineResult = ShellIntegration.RepairMachineAt(machine, exe, true, Path.Combine(directory, "machine-backups"), null);
                        Assert(machineResult.machineRegistered && !machineResult.needsRepair, "machine registration did not complete");
                        Assert(registered == Inventory(root), "machine repair touched user defaults or registration");
                        using (RegistryKey key = machine.OpenSubKey(@"Software\Classes\Applications\Malo.exe")) Assert(key == null, "machine repair added generic application entries");
                        using (RegistryKey key = machine.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\App Paths\Malo.exe")) Assert(key == null, "machine repair expanded scope to App Paths");
                        combined = ShellIntegration.CheckCombinedAt(root, machine, exe, true);
                        Assert(combined.registered && combined.machineRegistered && !combined.needsRepair, "combined check ignored complete machine registration");
                        string machineRegistered = Inventory(machine);
                        Assert(ShellIntegration.RepairMachineAt(machine, exe, true, Path.Combine(directory, "machine-backups"), null).repairStatus == "unchanged" && machineRegistered == Inventory(machine), "repeat machine repair wrote values");
                        Put(machine, @"Software\Classes\MaloPreview.Markdown\shell\open\command", "", "\"C:\\Other\\Malo.exe\" \"%1\"");
                        string foreign = Inventory(machine);
                        try { ShellIntegration.UnregisterMachineAt(machine, exe, Path.Combine(directory, "machine-backups"), null); throw new Exception("foreign unregister accepted"); } catch (InvalidOperationException error) { Assert(error.Message == "conflict", "wrong machine owner rejection"); }
                        Assert(foreign == Inventory(machine), "unregister removed foreign installation");
                        Put(machine, @"Software\Classes\MaloPreview.Markdown\shell\open\command", "", "\"" + exe + "\" \"%1\"");
                        failed = false;
                        try { ShellIntegration.UnregisterMachineAt(machine, exe, Path.Combine(directory, "machine-backups"), delegate(int index) { if (index == 8) throw new IOException("unregister-failure"); }); } catch (IOException error) { failed = error.Message == "unregister-failure"; }
                        Assert(failed && machineRegistered == Inventory(machine), "partial uninstall removal lost values or value types");
                        Put(machine, @"Software\MaloPreview\Capabilities", "ApplicationDescription", "foreign metadata retained");
                        ShellIntegration.UnregisterMachineAt(machine, exe, Path.Combine(directory, "machine-backups"), null);
                        using (RegistryKey key = machine.OpenSubKey(@"Software\MaloPreview\Capabilities")) Assert((string)key.GetValue("ApplicationDescription") == "foreign metadata retained", "uninstall deleted modified foreign value");
                        using (RegistryKey key = machine.OpenSubKey(@"Software\Classes\.md")) Assert((string)key.GetValue("") == "Other.Markdown", "machine uninstall changed extension default");
                        using (RegistryKey key = machine.OpenSubKey(@"Software\Classes\.md\OpenWithProgids")) Assert((string)key.GetValue("Other.Markdown") == "", "machine uninstall removed another handler");
                        Assert(registered == Inventory(root), "machine uninstall touched user choice");
                    } finally { Registry.CurrentUser.DeleteSubKeyTree(machineName, false); }
                }
                Put(root, @"Software\Microsoft\Windows\CurrentVersion\App Paths\Malo.exe", "", @"C:\Other\Malo.exe");
                string conflict = Inventory(root);
                Assert(ShellIntegration.CheckAt(root, exe, true).conflict, "foreign lookup not detected");
                try { ShellIntegration.RepairAt(root, exe, true, Path.Combine(directory, "backups"), null); throw new Exception("conflict accepted"); } catch (InvalidOperationException error) { Assert(error.Message == "conflict", "incorrect conflict rejection"); }
                Assert(conflict == Inventory(root), "conflict mutated registry");
                Put(root, @"Software\Microsoft\Windows\CurrentVersion\App Paths\Malo.exe", "", exe);
                try { ShellIntegration.RepairAt(root, exe, false, Path.Combine(directory, "backups"), null); throw new Exception("portable accepted"); } catch (InvalidOperationException error) { Assert(error.Message == "portable", "incorrect portable rejection"); }
                File.Delete(Path.Combine(directory, @"icons\txt.ico"));
                try { ShellIntegration.RepairAt(root, exe, true, Path.Combine(directory, "backups"), null); throw new Exception("missing icons accepted"); } catch (InvalidOperationException error) { Assert(error.Message == "resources-missing", "missing resource rejection"); }
                Console.WriteLine("PASS: read-only user/machine diagnosis; scoped registration; machine and user partial-write rollback; defaults/UserChoiceLatest/other apps retained; no-op; owned uninstall and removal rollback; foreign-install, portable and missing-resource rejection.");
            } finally { Registry.CurrentUser.DeleteSubKeyTree(name, false); }
        }
    }
}

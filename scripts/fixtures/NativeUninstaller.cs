using System;
using System.IO;

// Disposable integration fixture. Only two fixed files inside its own marked case directory can be removed.
internal static class NativeUninstaller {
    [STAThread]
    private static int Main(string[] args) {
        try {
            string root = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd(Path.DirectorySeparatorChar);
            string parent = Path.GetFileName(Path.GetDirectoryName(root));
            if (!parent.StartsWith("trashvoid-native-uninstall-", StringComparison.Ordinal) || args.Length != 3) return 87;
            if (File.ReadAllText(Path.Combine(root, ".fixture-token")) != args[1]) return 87;
            string mode = args[0];
            if (Array.IndexOf(new string[] { "success", "cancel", "failure", "reboot-kept", "reboot-removed", "cancel-removed", "failure-removed", "reboot-initiated" }, mode) < 0) return 87;
            File.WriteAllLines(Path.Combine(root, "arguments.txt"), args);
            if (mode == "success" || mode == "reboot-removed" || mode == "reboot-initiated") File.Delete(Path.Combine(root, "app.exe"));
            if (mode == "success" || mode.EndsWith("-removed", StringComparison.Ordinal) || mode == "reboot-initiated") File.Delete(Path.Combine(root, "registration.marker"));
            if (mode.StartsWith("cancel", StringComparison.Ordinal)) return 1602;
            if (mode.StartsWith("failure", StringComparison.Ordinal)) return 1603;
            if (mode == "reboot-initiated") return 1641; // Return-code simulation only: never calls a reboot API.
            if (mode.StartsWith("reboot", StringComparison.Ordinal)) return 3010;
            return 0;
        } catch { return 1603; }
    }
}

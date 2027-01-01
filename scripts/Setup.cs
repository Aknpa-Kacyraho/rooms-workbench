using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;

internal static class Setup {
    static void Move(string from, string to) {
        if (Directory.Exists(from)) Directory.Move(from, to);
        else File.Move(from, to);
    }

    // Stage on the same volume. Only replace entries from the embedded distribution.
    static void Install(string root) {
        Directory.CreateDirectory(root);
        string stage = Directory.CreateDirectory(Path.Combine(root, ".setup-" + Guid.NewGuid().ToString("N"))).FullName;
        string backup = Directory.CreateDirectory(Path.Combine(stage, "backup")).FullName;
        bool cleanup = true;
        try {
            using (Stream data = Assembly.GetExecutingAssembly().GetManifestResourceStream("Rooms.zip"))
            using (var archive = new ZipArchive(data, ZipArchiveMode.Read)) {
                archive.ExtractToDirectory(stage);
            }
            string source = Path.Combine(stage, "Rooms");
            if (!File.Exists(Path.Combine(source, "Rooms.exe"))) throw new InvalidDataException();
            var restore = new Stack<Action>();
            try {
                foreach (string entry in Directory.GetFileSystemEntries(source)) {
                    string name = Path.GetFileName(entry);
                    if (!Array.Exists(new[] {"src","web","runtime","Rooms.exe","LICENSE","WebView2-LICENSE.txt","package.json","使用说明.txt"}, s => s == name))
                        throw new InvalidDataException();
                    string dest = Path.Combine(root, name);
                    string old = Path.Combine(backup, name);
                    if (Directory.Exists(dest) || File.Exists(dest)) {
                        Move(dest, old);
                        restore.Push(delegate { Move(old, dest); });
                    }
                    string original = entry;
                    Move(entry, dest);
                    restore.Push(delegate { Move(dest, original); });
                }
            } catch {
                cleanup = false;
                while (restore.Count > 0) restore.Pop()();
                cleanup = true;
                throw;
            }
        } finally {
            if (cleanup) try { Directory.Delete(stage, true); } catch (IOException) {}
        }
    }

    static void WaitForExit(string id) {
        try {
            using (var process = System.Diagnostics.Process.GetProcessById(int.Parse(id))) {
                if (!process.WaitForExit(45000)) throw new IOException("Rooms 仍在运行，更新已取消。");
            }
        } catch (ArgumentException) { /* Already exited. */ }
    }

    static void Update(string[] args, string folder, bool restart) {
        var dir = new DirectoryInfo(folder);
        if (!dir.Name.StartsWith("rooms-update-") || dir.Parent == null || dir.Parent.Name != ".tmp")
            throw new InvalidDataException();
        string root = dir.Parent.Parent.FullName;
        string exe = Path.Combine(root, "Rooms.exe");
        if (!File.Exists(exe) || !File.Exists(Path.Combine(root, "src", "server.ts"))) throw new InvalidDataException();
        WaitForExit(args[1]);
        WaitForExit(args[2]);
        Install(root);
        if (!restart) return;
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(exe) {
            WorkingDirectory = root, UseShellExecute = true
        });
    }

    [STAThread]
    static int Main(string[] args) {
        bool verify = args.Length == 1 && args[0] == "--verify";
        try {
            if (args.Length == 3 && args[0] == "--update") { Update(args, AppDomain.CurrentDomain.BaseDirectory, true); return 0; }
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Rooms");
            if (verify) {
                string temp = Path.Combine(Path.GetTempPath(), "Rooms-check-" + Guid.NewGuid().ToString("N"));
                try {
                    Install(temp);
                    Directory.CreateDirectory(Path.Combine(temp, "data"));
                    string marker = Path.Combine(temp, "data", "check");
                    File.WriteAllText(marker, "ok");
                    string staging = Directory.CreateDirectory(Path.Combine(temp, ".tmp", "rooms-update-verify")).FullName;
                    File.Delete(Path.Combine(temp,"src","game-skills.ts"));
                    Update(new[] {"--update", "2147483646", "2147483645"}, staging + Path.DirectorySeparatorChar, false);
                    return File.ReadAllText(marker) == "ok" && File.Exists(Path.Combine(temp,"src","game-skills.ts")) ? 0 : 1;
                } finally { if (Directory.Exists(temp)) Directory.Delete(temp, true); }
            }
            Application.EnableVisualStyles();
            if (MessageBox.Show("请先退出 Rooms。安装或更新到当前用户目录？\n\n" + root +
                "\n\n保留本目录的 data 和 projects。其他目录的免安装版数据不会自动迁移。",
                "Rooms · Windows x64", MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK) return 0;
            Install(root);
            string exe = Path.Combine(root, "Rooms.exe");
            try {
                dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
                dynamic link = shell.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Rooms.lnk"));
                link.TargetPath = exe;
                link.WorkingDirectory = root;
                link.Save();
            } catch {
                MessageBox.Show("程序已安装，无法创建快捷方式。请直接打开\n" + exe, "Rooms");
                return 0;
            }
            MessageBox.Show("安装完成。请从开始菜单打开 Rooms。\n" + exe, "Rooms");
            return 0;
        } catch (Exception err) {
            if (!verify) MessageBox.Show("安装失败，请确认已退出 Rooms 并检查目录权限。\n" + err.Message, "Rooms");
            return 1;
        }
    }
}

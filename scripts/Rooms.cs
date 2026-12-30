using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

internal static class Rooms {
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;

    static ProcessStartInfo Hidden(string path, string args) {
        return new ProcessStartInfo(path, args) {
            WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8,
            RedirectStandardOutput = true
        };
    }

    static void LocateCodex() {
        if (!String.IsNullOrEmpty(Environment.GetEnvironmentVariable("ROOMS_CODEX"))) return;
        foreach (string dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')) {
            if (Path.IsPathRooted(dir) && File.Exists(Path.Combine(dir, "codex.exe"))) return;
        }
        var shell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
        var args = "-NoProfile -NonInteractive -Command \"[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-AppxPackage OpenAI.Codex | Select-Object -First 1).InstallLocation\"";
        var info = Hidden(shell, args);
        info.StandardOutputEncoding = Encoding.UTF8;
        using (var probe = Process.Start(info)) {
            var location = probe.StandardOutput.ReadToEndAsync();
            probe.BeginErrorReadLine();
            if (!probe.WaitForExit(5000)) { probe.Kill(); return; }
            var dir = location.Result.Trim();
            if (!Path.IsPathRooted(dir)) return;
            string path = Path.Combine(dir, @"app\resources\codex.exe");
            if (File.Exists(path)) Environment.SetEnvironmentVariable("ROOMS_CODEX", path);
        }
    }

    static int Fail(string message) {
        MessageBox.Show(message, "Rooms", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        return 1;
    }

    [STAThread]
    static int Main() {
        try {
            var runtime = Path.Combine(Root, "runtime");
            var node = Path.Combine(runtime, "node.exe");
            foreach (string file in new [] { node, Path.Combine(Root, "src", "server.ts"), Path.Combine(Root, "web", "index.html") })
                if (!File.Exists(file)) return Fail("程序文件不完整。请完整解压 Rooms 文件夹，再双击其中的 Rooms.exe。\n\nExtract the complete Rooms folder before opening Rooms.exe.");
            var temp = Directory.CreateDirectory(Path.Combine(Root, ".tmp")).FullName;
            Environment.SetEnvironmentVariable("TEMP", temp);
            Environment.SetEnvironmentVariable("TMP", temp);
            try { LocateCodex(); } catch (Exception) {}
            var info = Hidden(node, "src/server.ts --desktop");
            info.EnvironmentVariables["ROOMS_UI_CULTURE"] = System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName;
            info.EnvironmentVariables["PATH"] = Environment.GetEnvironmentVariable("PATH") + ";" + runtime;
            using (var service = Process.Start(info)) {
                service.BeginOutputReadLine();
                string message = "工作台意外停止。请检查解压目录的写入权限和剩余磁盘空间，再重新启动。\n\nRooms stopped unexpectedly. Check write permissions and free disk space.";
                string line;
                while ((line = service.StandardError.ReadLine()) != null) {
                    if (line.Contains("43721")) message = "本地端口 43721 已被占用。请切换到已打开的 Rooms，或退出网页版后重试。\n\nPort 43721 is in use. Switch to the existing window or close the web server.";
                    else if (line.Contains("Edge")) message = "无法打开桌面窗口。请确认 Microsoft Edge 已安装并可正常运行。\n\nCould not open the desktop window. Check your Microsoft Edge installation.";
                }
                service.WaitForExit();
                return service.ExitCode == 0 ? 0 : Fail(message);
            }
        } catch (Exception) {
            return Fail("无法启动 Rooms。请将完整文件夹解压到可写的本地目录，检查应用运行权限后重试。\n\nCould not start Rooms. Extract the entire folder to a writable location and check permissions.");
        }
    }
}

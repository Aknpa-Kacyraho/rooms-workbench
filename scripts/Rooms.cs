using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Drawing;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class Rooms {
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static Process service;
    static Form activeForm;
    static volatile bool shuttingDown;
    static volatile bool nodeExited;
    static volatile bool suppressNodeExit;
    static volatile bool nodeExitNoticeShown;
    static int nodeExitCode;
    static Mutex instanceMutex;
    static bool instanceOwned;
    static EventWaitHandle activationEvent;
    static readonly object stateLock = new object();
    static readonly StringBuilder lastErrors = new StringBuilder();

    static string InstanceKey() {
        string full = Path.GetFullPath(Root).TrimEnd('\\', '/').ToLowerInvariant();
        ulong hash = 14695981039346656037UL;
        unchecked {
            foreach (char c in full) {
                hash ^= (byte)(c & 0xff);
                hash *= 1099511628211UL;
                hash ^= (byte)(c >> 8);
                hash *= 1099511628211UL;
            }
        }
        return hash.ToString("x16");
    }

    static bool AcquireInstance() {
        string key = InstanceKey();
        activationEvent = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\Rooms-Activate-" + key);
        bool created;
        instanceMutex = new Mutex(true, "Local\\Rooms-Instance-" + key, out created);
        instanceOwned = created;
        if (!created) {
            try { activationEvent.Set(); } catch (Exception) {}
            return false;
        }
        return true;
    }

    static void ReleaseInstance() {
        try { if (instanceOwned && instanceMutex != null) instanceMutex.ReleaseMutex(); } catch (Exception) {}
        instanceOwned = false;
        try { if (instanceMutex != null) instanceMutex.Dispose(); } catch (Exception) {}
        instanceMutex = null;
        try { if (activationEvent != null) activationEvent.Dispose(); } catch (Exception) {}
        activationEvent = null;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr LoadLibrary(string path);

    static Assembly ResolveAssembly(object sender, ResolveEventArgs args) {
        string name = new AssemblyName(args.Name).Name;
        string resource = null;
        if (name == "Microsoft.Web.WebView2.Core") resource = "Rooms.WebView2.Core.dll";
        else if (name == "Microsoft.Web.WebView2.WinForms") resource = "Rooms.WebView2.WinForms.dll";
        if (resource == null) return null;
        byte[] bytes = ReadResource(resource);
        return bytes == null ? null : Assembly.Load(bytes);
    }

    static byte[] ReadResource(string resource) {
        using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource)) {
            if (stream == null) return null;
            byte[] bytes = new byte[stream.Length];
            int read = 0;
            while (read < bytes.Length) {
                int n = stream.Read(bytes, read, bytes.Length - read);
                if (n <= 0) break;
                read += n;
            }
            return bytes;
        }
    }

    static ProcessStartInfo Hidden(string path, string args) {
        return new ProcessStartInfo(path, args) {
            WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8,
            RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8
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

    static void Log(string message) {
        try {
            string dir = Path.Combine(Root, ".tmp");
            Directory.CreateDirectory(dir);
            string file = Path.Combine(dir, "host.log");
            try {
                var info = new FileInfo(file);
                if (info.Exists && info.Length > 65536) File.Delete(file);
            } catch (Exception) {}
            File.AppendAllText(file, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + message + "\n");
        } catch (Exception) {}
    }

    static void CleanupOldProfiles() {
        try {
            foreach (string dir in Directory.GetDirectories(Path.Combine(Root, ".tmp"), "webview-*")) {
                string name = Path.GetFileName(dir);
                int pid = 0;
                if (name.StartsWith("webview-", StringComparison.OrdinalIgnoreCase)) int.TryParse(name.Substring(8), out pid);
                if (pid > 0) {
                    try {
                        using (var running = Process.GetProcessById(pid)) {
                            if (running != null && String.Equals(running.ProcessName, "Rooms", StringComparison.OrdinalIgnoreCase)) continue;
                        }
                    } catch (Exception) {}
                }
                try { Directory.Delete(dir, true); } catch (Exception) {}
            }
        } catch (Exception) {}
    }

    static void StopService() {
        Process current = service;
        service = null;
        suppressNodeExit = true;
        if (current == null) return;
        try {
            if (!current.HasExited) {
                try { current.StandardInput.Close(); } catch (Exception) {}
                if (!current.WaitForExit(5000)) {
                    try { current.Kill(); } catch (Exception) {}
                    try { current.WaitForExit(1500); } catch (Exception) {}
                }
            }
        } catch (Exception) {}
        try { current.Dispose(); } catch (Exception) {}
    }

    static void ApplyEnv(ProcessStartInfo info, string runtime) {
        info.EnvironmentVariables["ROOMS_LAUNCHER_PID"] = Process.GetCurrentProcess().Id.ToString();
        info.EnvironmentVariables["ROOMS_UI_CULTURE"] = System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName;
        info.EnvironmentVariables["PATH"] = Environment.GetEnvironmentVariable("PATH") + ";" + runtime;
    }

    static void ShowNodeExitNotice() {
        if (shuttingDown || suppressNodeExit) return;
        Form form = activeForm;
        if (form == null || form.IsDisposed) return;
        bool exited;
        lock (stateLock) exited = nodeExited;
        if (!exited) return;
        if (nodeExitCode == 42) { shuttingDown = true; form.Close(); return; }
        nodeExitNoticeShown = true;
        shuttingDown = true;
        try {
            MessageBox.Show(form, "工作台服务已意外停止（可能端口被占用或运行环境异常）。请查看 .tmp\\host.log 后重新打开 Rooms。", "Rooms", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        } catch (Exception) {}
        try { form.Close(); } catch (Exception) {}
    }

    static Process StartService(string node, string runtime, string args, string webviewProfile, string bootstrap) {
        var info = Hidden(node, args);
        ApplyEnv(info, runtime);
        if (!String.IsNullOrEmpty(webviewProfile)) {
            info.EnvironmentVariables["ROOMS_WEBVIEW_PROFILE"] = webviewProfile;
            info.EnvironmentVariables["ROOMS_WEBVIEW_PARENT_PID"] = Process.GetCurrentProcess().Id.ToString();
            info.EnvironmentVariables["ROOMS_WEBVIEW_BOOTSTRAP"] = bootstrap ?? "";
        }
        lastErrors.Length = 0;
        suppressNodeExit = false;
        nodeExitNoticeShown = false;
        lock (stateLock) {
            nodeExited = false;
            nodeExitCode = 0;
        }
        var process = new Process { StartInfo = info, EnableRaisingEvents = true };
        process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) {
            if (e.Data == null) return;
            lock (lastErrors) {
                lastErrors.AppendLine(e.Data);
                if (lastErrors.Length > 6000) lastErrors.Remove(0, lastErrors.Length - 4000);
            }
        };
        process.Exited += delegate(object sender, EventArgs e) {
            lock (stateLock) {
                nodeExited = true;
                try { nodeExitCode = process.ExitCode; } catch (Exception) {}
            }
            if (suppressNodeExit) return;
            Form form = activeForm;
            if (form == null || form.IsDisposed) return;
            try {
                if (form.IsHandleCreated) form.BeginInvoke(new Action(ShowNodeExitNotice));
            } catch (Exception) {}
        };
        process.Start();
        process.BeginErrorReadLine();
        return process;
    }

    static string ErrorSummary() {
        string text;
        lock (lastErrors) text = lastErrors.ToString();
        if (text.Contains("43721")) return "本地端口 43721 已被占用。请切换到已打开的 Rooms，或退出网页版后重试。\n\nPort 43721 is in use. Switch to the existing window or close the web server.";
        return text;
    }

    static bool HasWebView2Runtime() {
        string[] keys = new string[] {
            @"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
            @"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
        };
        foreach (string key in keys) {
            try {
                using (var k = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(key)) {
                    if (k != null && !String.IsNullOrEmpty(Convert.ToString(k.GetValue("pv")))) return true;
                }
            } catch (Exception) {}
            try {
                using (var k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(key)) {
                    if (k != null && !String.IsNullOrEmpty(Convert.ToString(k.GetValue("pv")))) return true;
                }
            } catch (Exception) {}
        }
        return false;
    }

    static bool PrepareLoader() {
        try {
            byte[] bytes = ReadResource("Rooms.WebView2Loader.dll");
            if (bytes == null || bytes.Length == 0) return false;
            string dir = Path.Combine(Root, ".tmp");
            Directory.CreateDirectory(dir);
            string path = Path.Combine(dir, "WebView2Loader.dll");
            File.WriteAllBytes(path, bytes);
            return LoadLibrary(path) != IntPtr.Zero;
        } catch (Exception) {
            return false;
        }
    }

    static bool IsHttpUrl(string line) {
        return line != null && line.StartsWith("http://127.0.0.1:", StringComparison.Ordinal);
    }

    // 0 = normal exit, 1 = failed (message already shown, do not fallback), 2 = fallback to Edge allowed
    static int RunWebView2(string node, string runtime) {
        string url = null;
        shuttingDown = false;
        string userData = Path.Combine(Root, ".tmp", "webview");
        string bootstrap = Guid.NewGuid().ToString("N") + Guid.NewGuid().ToString("N");
        try {
            service = StartService(node, runtime, "src/server.ts --webview", userData, bootstrap);
            Task<string> first = service.StandardOutput.ReadLineAsync();
            if (!first.Wait(20000)) {
                StopService();
                Fail("工作台启动超时，请检查解压目录的写入权限和磁盘空间后重试。");
                return 1;
            }
            url = first.Result;
            if (!IsHttpUrl(url) || !url.EndsWith("/#" + bootstrap, StringComparison.OrdinalIgnoreCase)) {
                string detail = ErrorSummary();
                StopService();
                Fail("工作台未能启动。" + (detail.Length > 0 ? "\n\n" + detail : "") + "\n\n请检查解压目录的写入权限和剩余磁盘空间，再重新启动。");
                return 1;
            }
            var drain = Task.Run(async delegate {
                try {
                    Process child = service;
                    if (child != null) while (await child.StandardOutput.ReadLineAsync() != null) {}
                } catch (Exception) {}
            });
        } catch (Exception) {
            StopService();
            Fail("无法启动工作台服务。请将完整文件夹解压到可写的本地目录后重试。");
            return 1;
        }

        bool ready = false;
        bool initFailedFromWebview = false;
        string initError = null;
        Form form = null;
        WebView2 view = null;
        int reloadAttempts = 0;
        bool allowClose = false;
        bool trayReady = false;
        bool trayHintShown = false;
        try {
            Directory.CreateDirectory(userData);
            form = new Form();
            form.Text = "Rooms · 本地 AI 编程协作工作台";
            form.Width = 1440;
            form.Height = 940;
            form.MinimumSize = new Size(900, 620);
            form.StartPosition = FormStartPosition.CenterScreen;
            form.BackColor = Color.White;
            try { form.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) {}
            view = new WebView2();
            view.Dock = DockStyle.Fill;
            view.DefaultBackgroundColor = Color.White;
            form.Controls.Add(view);
            activeForm = form;

            NotifyIcon tray = new NotifyIcon();
            try {
                tray.Icon = form.Icon ?? SystemIcons.Application;
                tray.Text = "Rooms · 协作工作台";
                ContextMenuStrip trayMenu = new ContextMenuStrip();
                ToolStripMenuItem openItem = new ToolStripMenuItem("打开 Rooms");
                openItem.Click += delegate(object s4, EventArgs e4) {
                    try {
                        if (!form.Visible) form.Show();
                        if (form.WindowState == FormWindowState.Minimized) form.WindowState = FormWindowState.Normal;
                        form.Activate();
                    } catch (Exception) {}
                };
                ToolStripMenuItem exitItem = new ToolStripMenuItem("退出 Rooms");
                exitItem.Click += delegate(object s4, EventArgs e4) {
                    allowClose = true;
                    shuttingDown = true;
                    try { tray.Visible = false; } catch (Exception) {}
                    try { form.Close(); } catch (Exception) {}
                };
                trayMenu.Items.Add(openItem);
                trayMenu.Items.Add(exitItem);
                tray.ContextMenuStrip = trayMenu;
                tray.DoubleClick += delegate(object s4, EventArgs e4) {
                    try {
                        if (!form.Visible) form.Show();
                        if (form.WindowState == FormWindowState.Minimized) form.WindowState = FormWindowState.Normal;
                        form.Activate();
                    } catch (Exception) {}
                };
                tray.Visible = true;
                trayReady = true;
            } catch (Exception ex) {
                Log("托盘初始化失败：" + ex.Message);
                try { tray.Visible = false; tray.Dispose(); } catch (Exception) {}
            }

            form.FormClosing += delegate(object sender, FormClosingEventArgs e) {
                if (shuttingDown) return;
                if (!allowClose && trayReady && ready && e.CloseReason == CloseReason.UserClosing) {
                    e.Cancel = true;
                    form.Hide();
                    if (!trayHintShown) {
                        trayHintShown = true;
                        try {
                            tray.ShowBalloonTip(3500, "Rooms 仍在后台运行", "任务会继续运行。右键托盘图标可退出 Rooms。", ToolTipIcon.Info);
                        } catch (Exception) {}
                    }
                    return;
                }
                shuttingDown = true;
            };
            form.FormClosed += delegate(object sender, FormClosedEventArgs e) {
                shuttingDown = true;
                try { tray.Visible = false; tray.Dispose(); } catch (Exception) {}
                if (Object.ReferenceEquals(activeForm, form)) activeForm = null;
                try { if (view != null) view.Dispose(); } catch (Exception) {}
                suppressNodeExit = true;
                StopService();
            };

            form.Shown += async delegate(object sender, EventArgs e) {
                System.Windows.Forms.Timer watchdog = new System.Windows.Forms.Timer();
                watchdog.Interval = 30000;
                watchdog.Tick += delegate(object s3, EventArgs e3) {
                    watchdog.Stop();
                    if (ready || shuttingDown) return;
                    initFailedFromWebview = true;
                    initError = "独立窗口初始化或加载超时（30 秒）。";
                    try { form.Close(); } catch (Exception) {}
                };
                try {
                    bool exited;
                    lock (stateLock) exited = nodeExited;
                    if (exited) {
                        ShowNodeExitNotice();
                        return;
                    }
                    watchdog.Start();
                    Task<CoreWebView2Environment> envTask = CoreWebView2Environment.CreateAsync(null, userData);
                    if (await Task.WhenAny(envTask, Task.Delay(30000)) != envTask) {
                        initFailedFromWebview = true;
                        initError = "创建 WebView2 环境超时（30 秒）。";
                        try { form.Close(); } catch (Exception) {}
                        return;
                    }
                    CoreWebView2Environment environment = await envTask;
                    Task ensureTask = view.EnsureCoreWebView2Async(environment);
                    if (await Task.WhenAny(ensureTask, Task.Delay(30000)) != ensureTask) {
                        initFailedFromWebview = true;
                        initError = "初始化 WebView2 控件超时（30 秒）。";
                        try { form.Close(); } catch (Exception) {}
                        return;
                    }
                    await ensureTask;
                    CoreWebView2 core = view.CoreWebView2;
                    core.Settings.IsStatusBarEnabled = false;
                    core.Settings.AreDefaultContextMenusEnabled = true;
                    core.Settings.IsZoomControlEnabled = false;
                    core.Settings.IsPasswordAutosaveEnabled = false;
                    core.Settings.IsGeneralAutofillEnabled = false;
                    core.NewWindowRequested += delegate(object s2, CoreWebView2NewWindowRequestedEventArgs e2) {
                        e2.Handled = true;
                        try { Process.Start(new ProcessStartInfo(e2.Uri) { UseShellExecute = true }); } catch (Exception) {}
                    };
                    core.PermissionRequested += delegate(object s2, CoreWebView2PermissionRequestedEventArgs e2) {
                        bool notifications = false;
                        try {
                            Uri source;
                            notifications = e2.PermissionKind == CoreWebView2PermissionKind.Notifications &&
                                Uri.TryCreate(e2.Uri ?? "", UriKind.Absolute, out source) &&
                                source.Scheme == Uri.UriSchemeHttp && source.Host == "127.0.0.1" && source.Port == 43721 &&
                                string.IsNullOrEmpty(source.UserInfo);
                        } catch (Exception) {}
                        e2.State = notifications ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
                    };
                    core.ProcessFailed += delegate(object s2, CoreWebView2ProcessFailedEventArgs e2) {
                        try {
                            form.BeginInvoke(new Action(delegate {
                                if (form.IsDisposed || shuttingDown) return;
                                if (e2.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) {
                                    shuttingDown = true;
                                    try {
                                        MessageBox.Show(form, "界面内核进程已退出。工作台数据已保存，请重新打开 Rooms。", "Rooms", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                                    } catch (Exception) {}
                                    try { form.Close(); } catch (Exception) {}
                                    return;
                                }
                                reloadAttempts++;
                                if (reloadAttempts <= 3) {
                                    try { core.Reload(); } catch (Exception) { try { form.Close(); } catch (Exception) {} }
                                } else {
                                    shuttingDown = true;
                                    try {
                                        MessageBox.Show(form, "界面多次异常退出，请重新打开 Rooms。", "Rooms", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                                    } catch (Exception) {}
                                    try { form.Close(); } catch (Exception) {}
                                }
                            }));
                        } catch (Exception) {}
                    };
                    core.NavigationCompleted += delegate(object s2, CoreWebView2NavigationCompletedEventArgs e2) {
                        if (ready) return;
                        if (!e2.IsSuccess) {
                            initFailedFromWebview = true;
                            initError = "独立窗口无法载入工作台界面（" + e2.WebErrorStatus + "）。";
                            try { form.Close(); } catch (Exception) {}
                        }
                    };
                    core.WebMessageReceived += delegate(object s2, CoreWebView2WebMessageReceivedEventArgs e2) {
                        try {
                            if (ready) return;
                            string msg = e2.TryGetWebMessageAsString();
                            string source = e2.Source ?? "";
                            if (msg == "rooms-ready" && source.StartsWith("http://127.0.0.1:", StringComparison.OrdinalIgnoreCase)) {
                                ready = true;
                                watchdog.Stop();
                            }
                        } catch (Exception) {}
                    };
                    core.Navigate(url);
                } catch (Exception ex) {
                    initFailedFromWebview = true;
                    initError = ex.Message;
                    try { form.Close(); } catch (Exception) {}
                }
            };
            Thread activationThread = new Thread(delegate() {
                while (!shuttingDown) {
                    try {
                        EventWaitHandle wait = activationEvent;
                        if (wait == null) return;
                        if (!wait.WaitOne(500)) continue;
                        if (shuttingDown) return;
                        Form target = activeForm;
                        if (target == null || target.IsDisposed) continue;
                        try {
                            target.BeginInvoke(new Action(delegate() {
                                try {
                                    if (!target.Visible) target.Show();
                                    if (target.WindowState == FormWindowState.Minimized) target.WindowState = FormWindowState.Normal;
                                    target.Activate();
                                    target.BringToFront();
                                } catch (Exception) {}
                            }));
                        } catch (Exception) {}
                    } catch (Exception) {
                        return;
                    }
                }
            });
            activationThread.IsBackground = true;
            activationThread.Start();
            Application.Run(form);
        } catch (Exception ex) {
            initFailedFromWebview = true;
            initError = ex.Message;
            try { if (form != null) form.Close(); } catch (Exception) {}
        } finally {
            if (Object.ReferenceEquals(activeForm, form)) activeForm = null;
            try { if (form != null) form.Dispose(); } catch (Exception) {}
            suppressNodeExit = true;
            StopService();
        }
        if (initFailedFromWebview) {
            Log("WebView2 初始化或加载失败：" + (initError ?? ""));
            return 2;
        }
        if (nodeExitNoticeShown) return 1;
        if (initError != null) {
            Fail(initError);
            return 2;
        }
        return 0;
    }

    static int RunLegacy(string node, string runtime) {
        try {
            var info = Hidden(node, "src/server.ts --desktop");
            ApplyEnv(info, runtime);
            using (var legacy = Process.Start(info)) {
                legacy.BeginOutputReadLine();
                string message = "工作台意外停止。请检查解压目录的写入权限和剩余磁盘空间，再重新启动。\n\nRooms stopped unexpectedly. Check write permissions and free disk space.";
                string line;
                while ((line = legacy.StandardError.ReadLine()) != null) {
                    if (line.Contains("43721")) message = "本地端口 43721 已被占用。请切换到已打开的 Rooms，或退出网页版后重试。\n\nPort 43721 is in use. Switch to the existing window or close the web server.";
                    else if (line.Contains("Edge")) message = "无法打开桌面窗口。请确认 Microsoft Edge 已安装并可正常运行。\n\nCould not open the desktop window. Check your Microsoft Edge installation.";
                }
                legacy.WaitForExit();
                return legacy.ExitCode == 0 || legacy.ExitCode == 42 ? 0 : Fail(message);
            }
        } catch (Exception) {
            return Fail("无法启动 Rooms。请将完整文件夹解压到可写的本地目录，检查应用运行权限后重试。\n\nCould not start Rooms. Extract the entire folder to a writable location and check permissions.");
        }
    }

    [STAThread]
    static int Main() {
        AppDomain.CurrentDomain.AssemblyResolve += ResolveAssembly;
        try {
            var runtime = Path.Combine(Root, "runtime");
            var node = Path.Combine(runtime, "node.exe");
            foreach (string file in new [] { node, Path.Combine(Root, "src", "server.ts"), Path.Combine(Root, "web", "index.html") })
                if (!File.Exists(file)) return Fail("程序文件不完整。请完整解压 Rooms 文件夹，再双击其中的 Rooms.exe。\n\nExtract the complete Rooms folder before opening Rooms.exe.");
            var temp = Directory.CreateDirectory(Path.Combine(Root, ".tmp")).FullName;
            Environment.SetEnvironmentVariable("TEMP", temp);
            Environment.SetEnvironmentVariable("TMP", temp);
            Log("启动 Rooms，WebView2=" + HasWebView2Runtime());
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += delegate(object sender, ThreadExceptionEventArgs e) {
                Log("界面线程异常：" + e.Exception);
            };
            AppDomain.CurrentDomain.UnhandledException += delegate(object sender, UnhandledExceptionEventArgs e) {
                Log("未处理异常：" + e.ExceptionObject);
            };
            TaskScheduler.UnobservedTaskException += delegate(object sender, UnobservedTaskExceptionEventArgs e) {
                Log("后台任务异常：" + e.Exception);
                e.SetObserved();
            };
            try { LocateCodex(); } catch (Exception) {}
            bool webviewAvailable = HasWebView2Runtime();
            if (webviewAvailable && !AcquireInstance()) return 0;
            CleanupOldProfiles();
            if (webviewAvailable && PrepareLoader()) {
                int result = RunWebView2(node, runtime);
                ReleaseInstance();
                if (result == 0) return 0;
                if (result == 1) return 1;
            } else {
                ReleaseInstance();
            }
            return RunLegacy(node, runtime);
        } catch (Exception) {
            return Fail("无法启动 Rooms。请将完整文件夹解压到可写的本地目录，检查应用运行权限后重试。\n\nCould not start Rooms. Extract the entire folder to a writable location and check permissions.");
        }
    }
}

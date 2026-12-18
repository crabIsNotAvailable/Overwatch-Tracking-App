# Tray.ps1
#
# A notification-area ("system tray") icon for the tracker, dot-sourced by
# Track-Match.ps1. It shows the tracker is running, says what the last match
# was on hover, pops a notification when a match is saved, and has a menu to
# show / hide the console window, open the dashboard and stop the tracker.
#
# The icon lives on its own small STA thread with a Windows message loop, so
# the tracker's main loop (blocked waiting for screenshots) is untouched. Cost
# is a megabyte or two of memory and no CPU while idle.

Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public static class TrackerTray {
    static NotifyIcon icon;
    static SynchronizationContext ui;
    static IntPtr console;
    static bool hidden;

    delegate bool CtrlHandler(int ctrlType);
    static CtrlHandler ctrlHandler;   // kept in a field so it isn't garbage collected

    [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(CtrlHandler handler, bool add);

    public static void Start(string iconPath, string tooltip, string dashboardUrl) {
        console = GetConsoleWindow();
        // Closing the console window kills the process; take the icon down
        // first so no dead icon lingers in the tray.
        ctrlHandler = type => { Remove(); return false; };
        SetConsoleCtrlHandler(ctrlHandler, true);

        var ready = new ManualResetEvent(false);
        var thread = new Thread(() => {
            ui = new WindowsFormsSynchronizationContext();
            SynchronizationContext.SetSynchronizationContext(ui);
            icon = new NotifyIcon();
            icon.Icon = File.Exists(iconPath) ? new Icon(iconPath, SystemInformation.SmallIconSize) : SystemIcons.Application;
            icon.Text = Clip(tooltip);
            var menu = new ContextMenuStrip();
            menu.Items.Add("Show / hide window", null, (s, e) => Toggle());
            if (!string.IsNullOrEmpty(dashboardUrl)) {
                menu.Items.Add("Open dashboard", null, (s, e) => { try { Process.Start(dashboardUrl); } catch { } });
            }
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Stop tracker", null, (s, e) => { Remove(); Environment.Exit(0); });
            icon.ContextMenuStrip = menu;
            icon.DoubleClick += (s, e) => Toggle();
            icon.Visible = true;
            ready.Set();
            Application.Run();
        });
        thread.IsBackground = true;
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        ready.WaitOne(5000);
    }

    public static void Toggle() {
        if (console == IntPtr.Zero) return;
        hidden = !hidden;
        ShowWindow(console, hidden ? 0 : 5);   // SW_HIDE / SW_SHOW
    }

    // Brings the console back - used when the tracker stops, so a hidden
    // window with an error in it doesn't stay invisible.
    public static void ShowConsole() {
        if (console != IntPtr.Zero && hidden) { ShowWindow(console, 5); hidden = false; }
    }

    public static void SetStatus(string text) { Post(() => icon.Text = Clip(text)); }

    public static void Notify(string title, string text) {
        Post(() => icon.ShowBalloonTip(5000, title, text, ToolTipIcon.None));
    }

    public static void Remove() {
        try { if (icon != null) { icon.Visible = false; icon.Dispose(); icon = null; } } catch { }
    }

    static void Post(Action action) {
        if (ui == null || icon == null) return;
        ui.Post(_ => { try { if (icon != null) action(); } catch { } }, null);
    }

    // The tray tooltip is capped at 63 characters.
    static string Clip(string s) { return string.IsNullOrEmpty(s) ? "" : (s.Length > 63 ? s.Substring(0, 62) + "…" : s); }
}
'@

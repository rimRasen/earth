// Earth: a desktop window around the web globe in ..\web, rendered by WebView2 (Edge).
using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

static class Program
{
    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new EarthForm());
    }
}

class EarthForm : Form
{
    readonly string baseDir = AppDomain.CurrentDomain.BaseDirectory;
    readonly string stateFile;
    readonly WebView2 web = new WebView2();
    bool fullscreen;
    Rectangle savedBounds;
    FormWindowState savedState;

    public EarthForm()
    {
        Text = "Earth";
        BackColor = Color.Black;
        StartPosition = FormStartPosition.Manual;
        MinimumSize = new Size(480, 360);
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        stateFile = Path.Combine(baseDir, "window.txt");
        RestoreWindow();

        web.Dock = DockStyle.Fill;
        web.DefaultBackgroundColor = Color.Black;     // no white flash while loading
        Controls.Add(web);

        Load += async delegate
        {
            CoreWebView2Environment env;
            try
            {
                env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(baseDir, "WebView2Data"), null);
                await web.EnsureCoreWebView2Async(env);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                MessageBox.Show(this, "This app needs the Microsoft Edge WebView2 Runtime, which is part of Windows 11.\nInstall it from Microsoft and try again.", "Earth");
                Close(); return;
            }
            var core = web.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.SetVirtualHostNameToFolderMapping("earth.app", Path.Combine(baseDir, "web"), CoreWebView2HostResourceAccessKind.Allow);
            core.WebMessageReceived += delegate(object s, CoreWebView2WebMessageReceivedEventArgs e)
            {
                string msg = null;
                try { msg = e.TryGetWebMessageAsString(); } catch { }
                if (msg == "fullscreen") SetFullscreen(!fullscreen);
                else if (msg == "exit-fullscreen") SetFullscreen(false);
                else if (msg != null && (msg.StartsWith("ready:") || msg.StartsWith("error:"))) Log(msg);
            };
            core.NavigationCompleted += delegate(object s, CoreWebView2NavigationCompletedEventArgs e)
            {
                if (!e.IsSuccess) Log("navigation failed: " + e.WebErrorStatus);
            };
            Log("start, WebView2 " + env.BrowserVersionString);
            // The page lives on this PC and changes when the app is updated: never serve a stale cached copy.
            try { await core.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache); } catch { }
            core.Navigate("https://earth.app/index.html");
        };

        // Hide the page while minimized so it stops drawing and leaves the graphics card alone.
        Resize += delegate { web.Visible = WindowState != FormWindowState.Minimized; };
        FormClosing += delegate { SaveWindow(); };
    }

    // A short log next to the app: last start, the graphics card in use, any page errors.
    void Log(string line)
    {
        try
        {
            string f = Path.Combine(baseDir, "earth.log");
            if (File.Exists(f) && new FileInfo(f).Length > 100000) File.Delete(f);
            File.AppendAllText(f, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + line + Environment.NewLine);
        }
        catch { }
    }

    void SetFullscreen(bool on)
    {
        if (on == fullscreen) return;
        fullscreen = on;
        if (on)
        {
            savedState = WindowState;
            savedBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            WindowState = FormWindowState.Normal;
            FormBorderStyle = FormBorderStyle.None;
            Bounds = Screen.FromControl(this).Bounds;
        }
        else
        {
            FormBorderStyle = FormBorderStyle.Sizable;
            Bounds = savedBounds;
            WindowState = savedState;
        }
    }

    void RestoreWindow()
    {
        Rectangle wa = Screen.PrimaryScreen.WorkingArea;
        Rectangle r = new Rectangle(wa.X + wa.Width / 8, wa.Y + wa.Height / 10, wa.Width * 3 / 4, wa.Height * 4 / 5);
        bool max = false;
        try
        {
            string[] p = File.ReadAllText(stateFile).Trim().Split(',');
            Rectangle saved = new Rectangle(int.Parse(p[0]), int.Parse(p[1]), int.Parse(p[2]), int.Parse(p[3]));
            max = p.Length > 4 && p[4] == "1";
            foreach (Screen sc in Screen.AllScreens)      // only reuse it if it is still on a connected screen
                if (sc.WorkingArea.IntersectsWith(saved) && saved.Width >= 480 && saved.Height >= 360) { r = saved; break; }
        }
        catch { }
        Bounds = r;
        if (max) WindowState = FormWindowState.Maximized;
    }

    void SaveWindow()
    {
        try
        {
            Rectangle r = fullscreen ? savedBounds : (WindowState == FormWindowState.Normal ? Bounds : RestoreBounds);
            bool max = fullscreen ? savedState == FormWindowState.Maximized : WindowState == FormWindowState.Maximized;
            File.WriteAllText(stateFile, string.Format("{0},{1},{2},{3},{4}", r.X, r.Y, r.Width, r.Height, max ? 1 : 0));
        }
        catch { }
    }
}

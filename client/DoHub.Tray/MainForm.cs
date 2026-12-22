using System.Diagnostics;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DoHub.Tray;

/// <summary>
/// doHub's web page in a window of its own. Every request to do.foapps.com carries the app's device token, so the
/// page is signed in without the browser login. Links elsewhere open in the normal browser.
/// </summary>
internal sealed class MainForm : Form
{
    private readonly WebView2 _web = new() { Dock = DockStyle.Fill };
    private readonly Func<string?> _token;
    private readonly Action _signedOut;
    private readonly Settings _settings;
    private readonly Label _status = new() { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, Text = "Opening doHub…" };
    private readonly string _host = new Uri(Settings.DoHubUrl).Host;
    private bool _ready;

    public MainForm(Settings settings, Func<string?> token, Action signedOut)
    {
        _settings = settings;
        _token = token;
        _signedOut = signedOut;
        Text = "doHub";
        Icon = AppIcon.Icon;
        MinimumSize = new Size(480, 400);
        StartPosition = FormStartPosition.Manual;
        var r = settings.Window;
        var area = Screen.FromPoint(r != null ? new Point(r.X + 40, r.Y + 20) : Cursor.Position).WorkingArea;
        Bounds = r != null && area.IntersectsWith(new Rectangle(r.X, r.Y, r.W, r.H))
            ? new Rectangle(r.X, r.Y, Math.Max(r.W, 480), Math.Max(r.H, 400))
            : new Rectangle(area.X + area.Width / 8, area.Y + area.Height / 10, area.Width * 3 / 4, area.Height * 4 / 5);
        if (r?.Max == true) WindowState = FormWindowState.Maximized;
        Controls.Add(_status);
        Controls.Add(_web);
        _web.Visible = false;
        Load += async (_, _) => await StartAsync();
        // Closing the window keeps the app (and the Jira import) running next to the clock.
        FormClosing += (_, e) =>
        {
            RememberBounds();
            if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); }
        };
    }

    private void RememberBounds()
    {
        var b = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        _settings.Window = new Settings.Rect { X = b.X, Y = b.Y, W = b.Width, H = b.Height, Max = WindowState == FormWindowState.Maximized };
        _settings.Save();
    }

    private async Task StartAsync()
    {
        try
        {
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Log.Folder, "WebView2"));
            await _web.EnsureCoreWebView2Async(env);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            _status.Text = "doHub needs the Microsoft Edge WebView2 Runtime (part of Windows 10 and 11). Install it from Microsoft and start doHub again.";
            return;
        }
        catch (Exception ex)
        {
            Log.Write($"WebView2 failed: {ex.Message}");
            _status.Text = $"Could not open doHub: {ex.Message}";
            return;
        }
        var core = _web.CoreWebView2;
        core.Settings.AreDevToolsEnabled = Debugger.IsAttached;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.UserAgent += $" doHubApp/{Core.DoHubClient.Version}";
        core.AddWebResourceRequestedFilter($"https://{_host}/*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += (_, e) =>
        {
            var token = _token();
            if (!string.IsNullOrEmpty(token)) e.Request.Headers.SetHeader("Authorization", $"Bearer {token}");
        };
        core.NavigationStarting += (_, e) =>
        {
            if (IsOurs(e.Uri)) return;
            // foapps.com/login means the token stopped working: sign in again in the app instead.
            if (Uri.TryCreate(e.Uri, UriKind.Absolute, out var u) && u.Host.EndsWith("foapps.com", StringComparison.OrdinalIgnoreCase) && u.AbsolutePath.StartsWith("/login"))
            {
                e.Cancel = true;
                BeginInvoke(_signedOut);
                return;
            }
            e.Cancel = true;
            OpenOutside(e.Uri);
        };
        core.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            if (IsOurs(e.Uri)) core.Navigate(e.Uri); else OpenOutside(e.Uri);
        };
        core.NavigationCompleted += (_, _) =>
        {
            if (_ready) return;
            _ready = true;
            _status.Visible = false;
            _web.Visible = true;
        };
        core.DocumentTitleChanged += (_, _) => Text = string.IsNullOrWhiteSpace(core.DocumentTitle) ? "doHub" : core.DocumentTitle;
        core.Navigate(_pending ?? $"{Settings.DoHubUrl}/inbox");
        _pending = null;
    }

    private string? _pending;

    /// <summary>Shows a page of doHub (e.g. /i/123), opening the window if needed.</summary>
    public void Go(string path)
    {
        var url = $"{Settings.DoHubUrl}{path}";
        if (_web.CoreWebView2 != null) _web.CoreWebView2.Navigate(url); else _pending = url;
    }

    /// <summary>After signing in again: load the page with the new token.</summary>
    public void Reload()
    {
        if (_web.CoreWebView2 != null) _web.CoreWebView2.Navigate($"{Settings.DoHubUrl}/inbox");
    }

    private bool IsOurs(string uri)
        => uri.StartsWith("about:", StringComparison.OrdinalIgnoreCase) || uri.StartsWith("data:", StringComparison.OrdinalIgnoreCase) || uri.StartsWith("blob:", StringComparison.OrdinalIgnoreCase)
           || (Uri.TryCreate(uri, UriKind.Absolute, out var u) && u.Host.Equals(_host, StringComparison.OrdinalIgnoreCase));

    private static void OpenOutside(string uri)
    {
        if (!Uri.TryCreate(uri, UriKind.Absolute, out var u) || (u.Scheme != "https" && u.Scheme != "http" && u.Scheme != "mailto")) return;
        try { Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true }); } catch { /* no browser */ }
    }

    public void ShowAndActivate()
    {
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        BringToFront();
    }
}

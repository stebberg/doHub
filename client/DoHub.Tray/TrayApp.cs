using System.Diagnostics;
using DoHub.Core;

namespace DoHub.Tray;

/// <summary>
/// doHub next to the clock: opens the doHub window, and brings new Jira tickets into doHub every few minutes
/// (the Jira server is usually only reachable from this computer's network, which is why the app does it).
/// </summary>
internal sealed class TrayApp : ApplicationContext
{
    private readonly Settings _settings = Settings.Load();
    private readonly NotifyIcon _icon = new() { Icon = AppIcon.Icon, Text = "doHub", Visible = true };
    private readonly ContextMenuStrip _menu = new();
    private readonly System.Windows.Forms.Timer _timer = new();
    private readonly DoHubClient _dohub;
    private MainForm? _window;
    private bool _importing;
    private bool _signingIn;
    private string? _balloonPath;

    private readonly ToolStripMenuItem _open = new("Open doHub") { Font = null };
    private readonly ToolStripMenuItem _importNow = new("Bring in Jira tickets now");
    private readonly ToolStripMenuItem _jira = new("Jira settings…");
    private readonly ToolStripMenuItem _lastRun = new("") { Enabled = false };
    private readonly ToolStripMenuItem _autostart = new("Start with Windows") { CheckOnClick = true };
    private readonly ToolStripMenuItem _account = new("") { Enabled = false };
    private readonly ToolStripMenuItem _signIn = new("Sign in…");
    private readonly ToolStripMenuItem _signOut = new("Sign out");
    private readonly ToolStripMenuItem _log = new("Show the log");
    private readonly ToolStripMenuItem _exit = new("Exit");

    public TrayApp(bool showWindow)
    {
        _dohub = new DoHubClient(Settings.DoHubUrl, token: _settings.Token);
        _open.Font = new Font(_menu.Font, FontStyle.Bold);
        _menu.Items.AddRange([_open, new ToolStripSeparator(), _importNow, _jira, _lastRun, new ToolStripSeparator(), _autostart, _account, _signIn, _signOut, _log, new ToolStripSeparator(), _exit]);
        _icon.ContextMenuStrip = _menu;
        _menu.Opening += (_, _) => UpdateMenu();
        _icon.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) ShowWindow(); };
        _icon.BalloonTipClicked += (_, _) => { ShowWindow(); if (_balloonPath != null) _window?.Go(_balloonPath); };
        _open.Click += (_, _) => ShowWindow();
        _importNow.Click += async (_, _) => await ImportAsync(manual: true);
        _jira.Click += async (_, _) => await JiraSettingsAsync();
        _autostart.Click += (_, _) => Settings.StartWithWindows = _autostart.Checked;
        _signIn.Click += async (_, _) => await SignInAsync();
        _signOut.Click += async (_, _) => await SignOutAsync();
        _log.Click += (_, _) => { try { Process.Start(new ProcessStartInfo(Log.File) { UseShellExecute = true }); } catch { /* none yet */ } };
        _exit.Click += (_, _) => ExitThread();
        _timer.Tick += async (_, _) => await ImportAsync(manual: false);
        SingleInstance.Listen(ShowWindow);

        // The first time: start with Windows (it can be turned off in the menu).
        if (_settings.Token == null && _settings.Account == "") Settings.StartWithWindows = true;
        StartTimer(first: TimeSpan.FromSeconds(20));
        if (_settings.Token == null) _ = SignInAsync();
        else if (showWindow) ShowWindow();
    }

    private bool SignedIn => !string.IsNullOrEmpty(_settings.Token);

    private void UpdateMenu()
    {
        _open.Enabled = SignedIn;
        _importNow.Enabled = SignedIn && _settings.Jira.Ready && !_importing;
        _jira.Enabled = SignedIn;
        _lastRun.Visible = _settings.LastImport != null;
        _lastRun.Text = _settings.LastImport is { } t ? $"Jira: {t.LocalDateTime:HH:mm} – {Shorten(_settings.LastImportResult, 60)}" : "";
        _autostart.Checked = Settings.StartWithWindows;
        _account.Visible = SignedIn;
        _account.Text = $"Signed in as {_settings.Account}";
        _signIn.Visible = !SignedIn;
        _signOut.Visible = SignedIn;
    }

    private static string Shorten(string s, int n) => s.Length <= n ? s : s[..(n - 1)] + "…";

    private void ShowWindow()
    {
        if (!SignedIn) { _ = SignInAsync(); return; }
        _window ??= new MainForm(_settings, () => _settings.Token, () => _ = SignedOutAsync());
        _window.ShowAndActivate();
    }

    private async Task SignInAsync()
    {
        if (_signingIn) return;
        _signingIn = true;
        try
        {
            using var form = new SignInForm();
            if (form.ShowDialog() != DialogResult.OK || form.Token == null) return;
            _settings.Token = form.Token;
            _settings.Account = form.AccountLabel;
            _settings.Save();
            _dohub.Token = form.Token;
            Log.Write($"Signed in as {form.AccountLabel}");
            if (_window != null) { _window.Reload(); _window.ShowAndActivate(); }
            else ShowWindow();
            if (!_settings.Jira.Ready)
                _icon.ShowBalloonTip(8000, "doHub", "Signed in. To bring in Jira tickets, right-click doHub next to the clock and choose Jira settings.", ToolTipIcon.Info);
            await Task.CompletedTask;
        }
        finally { _signingIn = false; }
    }

    /// <summary>The token stopped working (signed out on the web page): forget it and offer to sign in again.</summary>
    private async Task SignedOutAsync()
    {
        if (!SignedIn) return;
        Log.Write("The device token no longer works");
        _settings.Token = null;
        _settings.Save();
        _dohub.Token = null;
        _window?.Hide();
        _icon.ShowBalloonTip(8000, "doHub", "This computer was signed out of doHub. Click here to sign in again.", ToolTipIcon.Warning);
        _balloonPath = null;
        await Task.CompletedTask;
    }

    private async Task SignOutAsync()
    {
        if (MessageBox.Show("Sign this computer out of doHub? The Jira settings are kept.", "doHub", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
        await _dohub.SignOutAsync();
        _settings.Token = null;
        _settings.Save();
        _dohub.Token = null;
        _window?.Close();
        _window?.Dispose();
        _window = null;
        Log.Write("Signed out");
    }

    private async Task JiraSettingsAsync()
    {
        using var form = new JiraForm(_settings.Jira, _dohub);
        if (form.ShowDialog() != DialogResult.OK) return;
        _settings.Jira = form.Result;
        _settings.Save();
        Log.Write($"Jira settings saved: {form.Result.Feeds.Count} feed(s), every {form.Result.IntervalMinutes} min");
        StartTimer(first: TimeSpan.FromSeconds(1));
        await Task.CompletedTask;
    }

    private void StartTimer(TimeSpan first)
    {
        _timer.Stop();
        _timer.Interval = (int)first.TotalMilliseconds;
        _timer.Start();
    }

    private async Task ImportAsync(bool manual)
    {
        _timer.Stop();
        _timer.Interval = Math.Clamp(_settings.Jira.IntervalMinutes, 1, 240) * 60_000;
        try
        {
            if (_importing || !SignedIn || !_settings.Jira.Ready) return;
            _importing = true;
            var j = _settings.Jira;
            using var jira = new JiraClient(j.Server, j.Token, j.Email);
            var run = await new JiraImporter(_dohub, jira).RunAsync(j.Feeds);
            var text = run.Created > 0 ? $"{run.Created} new ticket(s)" : $"nothing new ({run.Found} open)";
            if (run.Errors.Count > 0) text += $", {run.Errors.Count} problem(s): {run.Errors[0]}";
            _settings.LastImport = DateTimeOffset.Now;
            _settings.LastImportResult = text;
            _settings.Save();
            if (run.Created > 0 || run.Errors.Count > 0) Log.Write($"Jira: {text}");
            foreach (var e in run.Errors.Skip(1)) Log.Write($"Jira: {e}");
            if (run.Created > 0)
            {
                var feed = j.Feeds.Count == 1 ? j.Feeds[0] : null;
                _balloonPath = feed?.CategoryId is { } id ? $"/c/{id}" : feed != null ? "/inbox" : null;
                var body = run.Created == 1 ? run.NewTitles[0] : $"{string.Join("\n", run.NewTitles.Take(3))}{(run.Created > 3 ? "\n…" : "")}";
                _icon.ShowBalloonTip(10000, run.Created == 1 ? "New Jira ticket in doHub" : $"{run.Created} new Jira tickets in doHub", body, ToolTipIcon.Info);
            }
            else if (manual)
                _icon.ShowBalloonTip(5000, "doHub", run.Errors.Count > 0 ? run.Errors[0] : $"No new Jira tickets ({run.Found} open).", run.Errors.Count > 0 ? ToolTipIcon.Warning : ToolTipIcon.Info);
        }
        catch (SignedOutException) { await SignedOutAsync(); }
        catch (NoAccessException ex) { Log.Write(ex.Message); if (manual) _icon.ShowBalloonTip(8000, "doHub", ex.Message, ToolTipIcon.Warning); }
        catch (Exception ex)
        {
            Log.Write($"Jira import failed: {ex.Message}");
            _settings.LastImport = DateTimeOffset.Now;
            _settings.LastImportResult = $"failed: {ex.Message}";
            _settings.Save();
            if (manual) _icon.ShowBalloonTip(8000, "doHub", $"Could not bring in Jira tickets: {ex.Message}", ToolTipIcon.Warning);
        }
        finally
        {
            _importing = false;
            _timer.Start();
        }
    }

    protected override void ExitThreadCore()
    {
        _timer.Stop();
        _icon.Visible = false;
        _icon.Dispose();
        _window?.Dispose();
        _dohub.Dispose();
        base.ExitThreadCore();
    }
}

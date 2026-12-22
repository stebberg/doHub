using System.Diagnostics;
using DoHub.Core;

namespace DoHub.Tray;

/// <summary>
/// Sign-in with the foapps account: shows a code, opens do.foapps.com/pair in the browser and waits (asking every
/// few seconds) until it is approved there. Nothing to type in the app.
/// </summary>
internal sealed class SignInForm : Form
{
    private readonly Label _code = new() { AutoSize = false, Height = 52, Dock = DockStyle.Top, TextAlign = ContentAlignment.MiddleCenter, Font = new Font(FontFamily.GenericMonospace, 22, FontStyle.Bold) };
    private readonly Label _info = new() { AutoSize = false, Height = 74, Dock = DockStyle.Top, Padding = new Padding(4) };
    private readonly LinkLabel _link = new() { AutoSize = false, Height = 24, Dock = DockStyle.Top, Text = "Open the page again", TextAlign = ContentAlignment.MiddleCenter };
    private readonly CancellationTokenSource _cts = new();
    private string? _url;

    public string? Token { get; private set; }
    public string AccountLabel { get; private set; } = "";

    public SignInForm()
    {
        Text = "Sign in to doHub";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(390, 214);
        Padding = new Padding(14);
        Icon = AppIcon.Icon;
        TopMost = true;
        var cancel = new Button { Text = "Cancel", Dock = DockStyle.Bottom, Height = 30, DialogResult = DialogResult.Cancel };
        CancelButton = cancel;
        Controls.Add(cancel);
        Controls.Add(_link);
        Controls.Add(_info);
        Controls.Add(_code);
        _info.Text = "Starting…";
        _link.Visible = false;
        _link.LinkClicked += (_, _) => Open();
        Shown += async (_, _) => await RunAsync();
        FormClosed += (_, _) => _cts.Cancel();
    }

    private void Open()
    {
        if (_url == null) return;
        try { Process.Start(new ProcessStartInfo(_url) { UseShellExecute = true }); } catch { /* no browser */ }
    }

    private async Task RunAsync()
    {
        try
        {
            using var api = new DoHubClient(Settings.DoHubUrl);
            var start = await api.PairStartAsync(Environment.MachineName, _cts.Token);
            _url = start.Url;
            _code.Text = start.Code;
            _info.Text = "A browser window opens on doHub (log in to foapps if asked). Check that it shows this code and choose Sign in.\n\n" +
                         $"Or open {new Uri(start.Url).Host}/pair and type the code.";
            _link.Visible = true;
            Open();
            var until = DateTime.UtcNow.AddSeconds(start.ExpiresInSeconds);
            while (DateTime.UtcNow < until && !_cts.IsCancellationRequested)
            {
                await Task.Delay(3000, _cts.Token);
                PairFinish fin;
                try { fin = await api.PairFinishAsync(start.PairingId, _cts.Token); }
                catch (HttpRequestException) { continue; } // a network hiccup: ask again
                if (fin.Status == "approved" && fin.Token != null)
                {
                    Token = fin.Token;
                    AccountLabel = fin.Account?.Label ?? "";
                    DialogResult = DialogResult.OK;
                    Close();
                    return;
                }
                if (fin.Status == "expired") break;
            }
            if (!_cts.IsCancellationRequested)
            {
                _code.Text = "—";
                _info.Text = "The code ran out (10 minutes). Close this and choose “Sign in…” again.";
                _link.Visible = false;
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            Log.Write($"Sign-in failed: {ex.Message}");
            _code.Text = "—";
            _info.Text = $"Could not reach doHub: {ex.Message}";
        }
    }
}

internal static class AppIcon
{
    public static Icon Icon { get; } = Load();
    private static Icon Load()
    {
        using var s = typeof(AppIcon).Assembly.GetManifestResourceStream("dohub.ico");
        return s != null ? new Icon(s) : SystemIcons.Application;
    }
}

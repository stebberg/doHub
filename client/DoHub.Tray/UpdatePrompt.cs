// Asks before updating (WinForms apps). Copied into each app together with SelfUpdate.cs; keep the copies identical.
using System.Diagnostics;

namespace FoApps.Updates;

public static class UpdatePrompt
{
    private static bool _open;

    /// <summary>
    /// Starts the daily check and asks when a newer version is ready. Call on the UI thread.
    /// <paramref name="exitApp"/> closes the app the normal way (its own "save changes?" questions still apply);
    /// the update is installed once the app has exited.
    /// </summary>
    public static SelfUpdate Start(string appName, string latestUrl, string filesBase, string downloadPage, Action exitApp)
    {
        var ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();
        var updater = new SelfUpdate(appName, latestUrl, filesBase, downloadPage);
        updater.Ready += offer => ui.Post(_ => Ask(updater, offer, exitApp), null);
        updater.Start();
        return updater;
    }

    private static void Ask(SelfUpdate updater, UpdateOffer offer, Action exitApp)
    {
        if (_open) return;
        _open = true;
        try
        {
            // A topmost owner so the question isn't hidden behind other windows (tray apps have none of their own).
            using var owner = new Form { TopMost = true, ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, Size = new Size(1, 1), StartPosition = FormStartPosition.CenterScreen, Opacity = 0 };
            owner.Show();
            if (!offer.CanInstall)
            {
                if (MessageBox.Show(owner,
                        $"{offer.AppName} {offer.Version} is available (you have {offer.CurrentVersion}).\n\n" +
                        $"{offer.AppName} can't update itself in the folder it runs from. Open the download page?",
                        $"{offer.AppName} update", MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                {
                    try { Process.Start(new ProcessStartInfo(offer.DownloadPage) { UseShellExecute = true }); } catch { /* no browser */ }
                }
                return;
            }
            var answer = MessageBox.Show(owner,
                $"{offer.AppName} {offer.Version} is available (you have {offer.CurrentVersion}).\n\n" +
                $"Update now? {offer.AppName} closes, updates and starts again.",
                $"{offer.AppName} update", MessageBoxButtons.YesNo, MessageBoxIcon.Information);
            if (answer != DialogResult.Yes) return; // asked again tomorrow or at the next start
            updater.InstallOnExit(offer);
            exitApp();
        }
        finally { _open = false; }
    }
}

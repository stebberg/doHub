using FoApps.Updates;

namespace DoHub.Tray;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        // Only one doHub per user session: a second start shows the window of the first.
        using var mutex = new Mutex(true, @"Local\doHub-app", out var isFirst);
        if (!isFirst) { SingleInstance.SignalFirst(); return; }

        ApplicationConfiguration.Initialize();
        SynchronizationContext.SetSynchronizationContext(new WindowsFormsSynchronizationContext());
        // Started with Windows: stay next to the clock; started by hand: open the window.
        var app = new TrayApp(showWindow: !args.Contains("--background"));
        using var updates = UpdatePrompt.Start("doHub", "https://foapps.com/api/downloads/dohub", "https://foapps.com/downloads/dohub/", "https://foapps.com/dohub", () => app.ExitThread());
        Application.Run(app);
    }
}

/// <summary>Lets a second start tell the running app to show its window.</summary>
internal static class SingleInstance
{
    private const string EventName = @"Local\doHub-app-show";

    public static void SignalFirst()
    {
        try { using var e = EventWaitHandle.OpenExisting(EventName); e.Set(); } catch { /* the first one is just ending */ }
    }

    public static void Listen(Action show)
    {
        var e = new EventWaitHandle(false, EventResetMode.AutoReset, EventName);
        var ui = SynchronizationContext.Current!;
        new Thread(() => { while (e.WaitOne()) ui.Post(_ => show(), null); }) { IsBackground = true, Name = "show-signal" }.Start();
    }
}

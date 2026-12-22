namespace DoHub.Tray;

/// <summary>A small log in %LOCALAPPDATA%\doHub\doHub.log (kept short).</summary>
internal static class Log
{
    private static readonly object Gate = new();
    public static string Folder { get; } = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "doHub");
    public static string File => Path.Combine(Folder, "doHub.log");

    public static void Write(string message)
    {
        lock (Gate)
        {
            try
            {
                Directory.CreateDirectory(Folder);
                var info = new FileInfo(File);
                if (info.Exists && info.Length > 512 * 1024) System.IO.File.Move(File, File + ".old", overwrite: true);
                System.IO.File.AppendAllText(File, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {message}{Environment.NewLine}");
            }
            catch { /* ignore */ }
        }
    }
}

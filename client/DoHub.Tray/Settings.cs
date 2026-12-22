using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using DoHub.Core;
using Microsoft.Win32;

namespace DoHub.Tray;

/// <summary>
/// The app's settings in %APPDATA%\doHub\settings.json. The doHub device token and the Jira token are encrypted
/// for this Windows user (DPAPI), so the file is no use on another computer or account.
/// </summary>
internal sealed class Settings
{
    public const string DoHubUrl = "https://do.foapps.com";
    private const string RunPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private static readonly string Folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "doHub");
    private static readonly string FilePath = Path.Combine(Folder, "settings.json");
    private static readonly JsonSerializerOptions Json = new() { WriteIndented = true };

    public string? Token { get; set; }
    public string Account { get; set; } = "";
    public JiraSettings Jira { get; set; } = new();
    public DateTimeOffset? LastImport { get; set; }
    public string LastImportResult { get; set; } = "";

    private sealed class Stored
    {
        public string? Token { get; set; }
        public string Account { get; set; } = "";
        public JiraSettings Jira { get; set; } = new();
        public string? JiraToken { get; set; }
        public DateTimeOffset? LastImport { get; set; }
        public string LastImportResult { get; set; } = "";
        public Rect? Window { get; set; }
    }

    public sealed class Rect { public int X { get; set; } public int Y { get; set; } public int W { get; set; } public int H { get; set; } public bool Max { get; set; } }
    public Rect? Window { get; set; }

    public static Settings Load()
    {
        try
        {
            if (!File.Exists(FilePath)) return new Settings();
            var s = JsonSerializer.Deserialize<Stored>(File.ReadAllText(FilePath)) ?? new Stored();
            var settings = new Settings { Token = Open(s.Token), Account = s.Account, Jira = s.Jira ?? new(), LastImport = s.LastImport, LastImportResult = s.LastImportResult, Window = s.Window };
            settings.Jira.Token = Open(s.JiraToken) ?? "";
            return settings;
        }
        catch (Exception ex)
        {
            Log.Write($"Could not read the settings: {ex.Message}");
            return new Settings();
        }
    }

    public void Save()
    {
        try
        {
            Directory.CreateDirectory(Folder);
            var s = new Stored { Token = Seal(Token), Account = Account, Jira = Jira, JiraToken = Seal(Jira.Token), LastImport = LastImport, LastImportResult = LastImportResult, Window = Window };
            var tmp = FilePath + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(s, Json));
            File.Move(tmp, FilePath, overwrite: true);
        }
        catch (Exception ex) { Log.Write($"Could not save the settings: {ex.Message}"); }
    }

    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("doHub-app");

    private static string? Seal(string? plain)
        => string.IsNullOrEmpty(plain) ? null : Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(plain), Entropy, DataProtectionScope.CurrentUser));

    private static string? Open(string? sealedText)
    {
        if (string.IsNullOrEmpty(sealedText)) return null;
        try { return Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(sealedText), Entropy, DataProtectionScope.CurrentUser)); }
        catch { return null; } // another user or computer: sign in again
    }

    /// <summary>Start doHub (next to the clock) when Windows starts.</summary>
    public static bool StartWithWindows
    {
        get
        {
            using var k = Registry.CurrentUser.OpenSubKey(RunPath);
            return k?.GetValue("doHub") is string;
        }
        set
        {
            using var k = Registry.CurrentUser.CreateSubKey(RunPath);
            if (value) k.SetValue("doHub", $"\"{Environment.ProcessPath}\" --background");
            else k.DeleteValue("doHub", false);
        }
    }
}

// Self-update for the foapps Windows apps. The same file is copied into each app; keep the copies identical.
// At start and once a day the app reads the published latest.json, downloads a newer zip in the background,
// checks its SHA-256 and unpacks it to a staging folder. The app then asks the person (Ready event). When they
// agree and the app exits, a hidden PowerShell script waits for the app to end, copies the new files over the
// app's folder and starts the app again.
using System.Diagnostics;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace FoApps.Updates;

/// <summary>A newer version, downloaded and unpacked, ready to install.</summary>
public sealed class UpdateOffer
{
    public required string AppName { get; init; }
    public required string Version { get; init; }
    public required string CurrentVersion { get; init; }
    internal string StagingDir { get; init; } = "";
    /// <summary>False when the app's folder can't be written (e.g. under Program Files): offer the download page instead.</summary>
    public bool CanInstall { get; init; }
    public required string DownloadPage { get; init; }
}

public sealed class SelfUpdate : IDisposable
{
    private static readonly TimeSpan FirstCheck = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan Interval = TimeSpan.FromHours(24);

    private readonly string _appName;
    private readonly Uri _latest;
    private readonly Uri _filesBase;
    private readonly string _downloadPage;
    private readonly string _appDir = AppContext.BaseDirectory;
    private readonly string _exe = Environment.ProcessPath ?? "";
    private readonly System.Threading.Timer _timer;
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromMinutes(10) };
    private int _checking;
    private UpdateOffer? _pending;

    /// <summary>A newer version is ready (raised on a background thread; once per check).</summary>
    public event Action<UpdateOffer>? Ready;

    public string CurrentVersion { get; } =
        (Assembly.GetEntryAssembly()?.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "0.0.0").Split('+')[0];

    /// <param name="latestUrl">The latest.json ({ version, files: [{ name, sha256 }] }).</param>
    /// <param name="filesBase">Where the zips named in it are (ends with /).</param>
    public SelfUpdate(string appName, string latestUrl, string filesBase, string downloadPage)
    {
        _appName = appName;
        _latest = new Uri(latestUrl);
        _filesBase = new Uri(filesBase.EndsWith('/') ? filesBase : filesBase + "/");
        _downloadPage = downloadPage;
        _http.DefaultRequestHeaders.UserAgent.ParseAdd($"{appName}/{CurrentVersion} (update check)");
        _timer = new System.Threading.Timer(_ => _ = CheckNowAsync(), null, Timeout.Infinite, Timeout.Infinite);
        AppDomain.CurrentDomain.ProcessExit += (_, _) => InstallPending();
    }

    /// <summary>Checks shortly after start and then once a day. Not when run from a build folder (bin\…).</summary>
    public void Start()
    {
        if (Debugger.IsAttached || _appDir.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}", StringComparison.OrdinalIgnoreCase)) return;
        _timer.Change(FirstCheck, Interval);
    }

    /// <summary>The person said yes: installs when the app exits (the app should exit now).</summary>
    public void InstallOnExit(UpdateOffer offer) => _pending = offer;

    public async Task CheckNowAsync()
    {
        if (Interlocked.Exchange(ref _checking, 1) == 1 || _pending != null) return;
        try
        {
            var offer = await PrepareAsync().ConfigureAwait(false);
            if (offer != null) Ready?.Invoke(offer);
        }
        catch (Exception ex) { Log($"update check failed: {ex.Message}"); }
        finally { Volatile.Write(ref _checking, 0); }
    }

    private async Task<UpdateOffer?> PrepareAsync()
    {
        using var res = await _http.GetAsync(_latest).ConfigureAwait(false);
        if (!res.IsSuccessStatusCode) return null; // e.g. a tool shown only to logged-in visitors
        using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync().ConfigureAwait(false));
        var root = doc.RootElement;
        var remote = root.TryGetProperty("version", out var v) ? v.GetString() : null;
        if (!System.Version.TryParse(remote, out var rv) || !System.Version.TryParse(CurrentVersion, out var lv) || rv <= lv) return null;

        // The zip for this computer: win-arm64 on ARM, otherwise win-x64.
        var want = RuntimeInformation.ProcessArchitecture == Architecture.Arm64 ? "win-arm64" : "win-x64";
        string? name = null, sha = null;
        if (root.TryGetProperty("files", out var files) && files.ValueKind == JsonValueKind.Array)
            foreach (var f in files.EnumerateArray())
            {
                var n = f.TryGetProperty("name", out var nn) ? nn.GetString() : null;
                if (n == null || !n.EndsWith(".zip", StringComparison.OrdinalIgnoreCase) || !n.Contains(want, StringComparison.OrdinalIgnoreCase)) continue;
                name = n;
                sha = f.TryGetProperty("sha256", out var s) ? s.GetString() : null;
                break;
            }
        if (name == null || sha == null || name.Contains('/') || name.Contains('\\')) return null;

        var work = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "foapps-updates", _appName);
        Directory.CreateDirectory(work);
        var staging = Path.Combine(work, remote!);
        var exeName = Path.GetFileName(_exe);
        // Earlier versions and unfinished downloads go; this version, already unpacked (asked before), is reused.
        foreach (var old in Directory.EnumerateFileSystemEntries(work))
            if (!string.Equals(old, staging, StringComparison.OrdinalIgnoreCase) && !old.EndsWith(".log", StringComparison.OrdinalIgnoreCase)) TryDelete(old);
        if (File.Exists(Path.Combine(staging, exeName))) return Offer(remote!, staging);
        TryDelete(staging);
        var zip = Path.Combine(work, name);
        using (var dl = await _http.GetAsync(new Uri(_filesBase, Uri.EscapeDataString(name)), HttpCompletionOption.ResponseHeadersRead).ConfigureAwait(false))
        {
            dl.EnsureSuccessStatusCode();
            await using var file = File.Create(zip);
            await dl.Content.CopyToAsync(file).ConfigureAwait(false);
        }
        string got;
        await using (var check = File.OpenRead(zip)) got = Convert.ToHexString(await SHA256.HashDataAsync(check).ConfigureAwait(false));
        if (!got.Equals(sha, StringComparison.OrdinalIgnoreCase)) { TryDelete(zip); throw new InvalidDataException("the download's checksum does not match"); }

        ZipFile.ExtractToDirectory(zip, staging, overwriteFiles: true); // refuses entries outside the folder
        TryDelete(zip);
        // The zip must hold this app (same exe name), or it is not an update for it.
        if (!File.Exists(Path.Combine(staging, exeName))) { TryDelete(staging); throw new InvalidDataException("the update does not contain " + exeName); }
        return Offer(remote!, staging);
    }

    private UpdateOffer Offer(string version, string staging) => new()
    {
        AppName = _appName, Version = version, CurrentVersion = CurrentVersion, StagingDir = staging,
        CanInstall = CanWrite(_appDir), DownloadPage = _downloadPage,
    };

    /// <summary>Starts the installer script when the app exits after the person said yes.</summary>
    private void InstallPending()
    {
        var offer = Interlocked.Exchange(ref _pending, null);
        if (offer == null || !offer.CanInstall || !Directory.Exists(offer.StagingDir)) return;
        try
        {
            static string Q(string s) => "'" + s.Replace("'", "''") + "'";
            var script = Path.Combine(Path.GetDirectoryName(offer.StagingDir)!, "install.ps1");
            var log = Path.Combine(Path.GetDirectoryName(offer.StagingDir)!, "install.log");
            File.WriteAllText(script, $$"""
                $src = {{Q(offer.StagingDir)}}; $dst = {{Q(_appDir.TrimEnd('\\'))}}; $exe = {{Q(_exe)}}; $log = {{Q(log)}}
                # Wait for the app to end (at most 10 minutes).
                try { Wait-Process -Id {{Environment.ProcessId}} -Timeout 600 -ErrorAction Stop } catch { }
                if (Get-Process -Id {{Environment.ProcessId}} -ErrorAction SilentlyContinue) { "app still running" | Out-File $log; exit 1 }
                $ok = $false
                for ($i = 0; $i -lt 30 -and -not $ok; $i++) {
                  try { Copy-Item -Path (Join-Path $src '*') -Destination $dst -Recurse -Force -ErrorAction Stop; $ok = $true }
                  catch { $_ | Out-File $log -Append; Start-Sleep -Seconds 1 }
                }
                Start-Process -FilePath $exe -WorkingDirectory $dst
                if ($ok) { Remove-Item -LiteralPath $src -Recurse -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue }
                Remove-Item -LiteralPath $PSCommandPath -ErrorAction SilentlyContinue
                """, new UTF8Encoding(true));
            Process.Start(new ProcessStartInfo
            {
                FileName = "powershell.exe",
                Arguments = $"-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File \"{script}\"",
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetTempPath(),
            });
        }
        catch (Exception ex) { Log($"could not start the installer: {ex.Message}"); }
    }

    private static bool CanWrite(string dir)
    {
        try
        {
            var probe = Path.Combine(dir, $".update-probe-{Environment.ProcessId}");
            File.WriteAllText(probe, "");
            File.Delete(probe);
            return true;
        }
        catch { return false; }
    }

    private static void TryDelete(string path)
    {
        try { if (Directory.Exists(path)) Directory.Delete(path, true); else File.Delete(path); } catch { /* in use: next time */ }
    }

    private void Log(string message)
    {
        try
        {
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "foapps-updates", _appName);
            Directory.CreateDirectory(dir);
            File.AppendAllText(Path.Combine(dir, "update.log"), $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {message}{Environment.NewLine}");
        }
        catch { /* ignore */ }
    }

    public void Dispose()
    {
        _timer.Dispose();
        _http.Dispose();
    }
}

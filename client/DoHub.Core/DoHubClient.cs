using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace DoHub.Core;

/// <summary>The device token no longer works (the computer was signed out on the web page): sign in again.</summary>
public sealed class SignedOutException : Exception
{
    public SignedOutException() : base("This computer is no longer signed in to doHub.") { }
}

/// <summary>Signed in, but the foapps account may not use doHub (foapps.com/admin gives the right).</summary>
public sealed class NoAccessException : Exception
{
    public NoAccessException() : base("Your foapps account may not use doHub.") { }
}

public sealed class DoHubException : Exception { public DoHubException(string m) : base(m) { } }

public sealed class PairStart
{
    [JsonPropertyName("pairingId")] public string PairingId { get; set; } = "";
    [JsonPropertyName("code")] public string Code { get; set; } = "";
    [JsonPropertyName("url")] public string Url { get; set; } = "";
    [JsonPropertyName("expiresInSeconds")] public int ExpiresInSeconds { get; set; } = 600;
}

public sealed class AccountName
{
    [JsonPropertyName("nickname")] public string Nickname { get; set; } = "";
    [JsonPropertyName("email")] public string Email { get; set; } = "";
    public string Label => string.IsNullOrWhiteSpace(Nickname) ? Email : Nickname;
}

public sealed class PairFinish
{
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("token")] public string? Token { get; set; }
    [JsonPropertyName("account")] public AccountName? Account { get; set; }
}

public sealed class Category
{
    [JsonPropertyName("id")] public int Id { get; set; }
    [JsonPropertyName("parentId")] public int? ParentId { get; set; }
    [JsonPropertyName("name")] public string Name { get; set; } = "";
    [JsonPropertyName("position")] public int Position { get; set; }
}

/// <summary>One thing to bring in (a Jira ticket): it becomes an item on top of a list, once per key.</summary>
public sealed class ImportRequest
{
    [JsonPropertyName("key")] public string Key { get; set; } = "";
    [JsonPropertyName("title")] public string Title { get; set; } = "";
    [JsonPropertyName("description")] public string? Description { get; set; }
    [JsonPropertyName("categoryId")] public int? CategoryId { get; set; }
    [JsonPropertyName("comments")] public List<string> Comments { get; set; } = [];
}

public sealed class ImportResult
{
    [JsonPropertyName("status")] public string Status { get; set; } = "";
    [JsonPropertyName("itemId")] public int? ItemId { get; set; }
    public bool Created => Status == "created";
}

/// <summary>Talks to doHub (https://do.foapps.com) for the Windows app. Signed in with a device token (dod_…).</summary>
public sealed class DoHubClient : IDisposable
{
    private readonly HttpClient _http;
    public Uri BaseUrl { get; }
    public string? Token { get; set; }

    public DoHubClient(string baseUrl, HttpMessageHandler? handler = null, string? token = null)
    {
        BaseUrl = new Uri(baseUrl.TrimEnd('/') + "/");
        _http = handler == null ? new HttpClient() : new HttpClient(handler, disposeHandler: false);
        _http.BaseAddress = BaseUrl;
        _http.Timeout = TimeSpan.FromSeconds(60);
        _http.DefaultRequestHeaders.UserAgent.ParseAdd($"doHubApp/{Version}");
        _http.DefaultRequestHeaders.Add("X-DoHub-App", Version);
        Token = token;
    }

    public static string Version => typeof(DoHubClient).Assembly.GetName().Version?.ToString(3) ?? "0.0.0";

    public async Task<PairStart> PairStartAsync(string name, CancellationToken ct = default)
        => await Send<PairStart>(HttpMethod.Post, "api/device/pair/start", new { name }, auth: false, ct);

    public async Task<PairFinish> PairFinishAsync(string pairingId, CancellationToken ct = default)
        => await Send<PairFinish>(HttpMethod.Post, "api/device/pair/finish", new { pairingId }, auth: false, ct);

    /// <summary>Who is signed in; throws SignedOutException when the token no longer works.</summary>
    public async Task<AccountName> MeAsync(CancellationToken ct = default)
    {
        var res = await Send<JsonElement>(HttpMethod.Get, "api/me", null, auth: true, ct);
        if (!res.TryGetProperty("me", out var me) || me.ValueKind != JsonValueKind.Object) throw new SignedOutException();
        return me.Deserialize<AccountName>()!;
    }

    public async Task<List<Category>> CategoriesAsync(CancellationToken ct = default)
    {
        var res = await Send<JsonElement>(HttpMethod.Get, "api/categories", null, auth: true, ct);
        return res.GetProperty("categories").Deserialize<List<Category>>() ?? [];
    }

    /// <summary>Which of these keys doHub already brought in.</summary>
    public async Task<HashSet<string>> KnownAsync(IEnumerable<string> keys, CancellationToken ct = default)
    {
        var known = new HashSet<string>(StringComparer.Ordinal);
        foreach (var chunk in keys.Distinct().Chunk(400))
        {
            var res = await Send<JsonElement>(HttpMethod.Post, "api/import/known", new { keys = chunk }, auth: true, ct);
            foreach (var k in res.GetProperty("known").EnumerateArray()) known.Add(k.GetString()!);
        }
        return known;
    }

    public Task<ImportResult> ImportAsync(ImportRequest request, CancellationToken ct = default)
        => Send<ImportResult>(HttpMethod.Post, "api/import", request, auth: true, ct);

    /// <summary>Signs this computer out (best effort: the token is forgotten locally anyway).</summary>
    public async Task SignOutAsync(CancellationToken ct = default)
    {
        try { await Send<JsonElement>(HttpMethod.Delete, "api/device", null, auth: true, ct); } catch { /* already gone */ }
    }

    private async Task<T> Send<T>(HttpMethod method, string path, object? body, bool auth, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(method, path);
        if (body != null) req.Content = JsonContent.Create(body);
        if (auth)
        {
            if (string.IsNullOrEmpty(Token)) throw new SignedOutException();
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", Token);
        }
        using var res = await _http.SendAsync(req, ct).ConfigureAwait(false);
        var text = await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        var json = (res.Content.Headers.ContentType?.MediaType ?? "").Contains("json");
        if (res.StatusCode == HttpStatusCode.Unauthorized) throw new SignedOutException();
        if (res.StatusCode == HttpStatusCode.Forbidden && text.Contains("no_access")) throw new NoAccessException();
        if (!res.IsSuccessStatusCode || !json)
        {
            var error = json ? TryError(text) : null;
            throw new DoHubException($"doHub answered {(int)res.StatusCode}{(error != null ? $" ({error})" : "")}" +
                (json ? "" : $": {(text.Length > 150 ? text[..150] : text).ReplaceLineEndings(" ")}"));
        }
        return JsonSerializer.Deserialize<T>(text)!;
    }

    private static string? TryError(string text)
    {
        try { using var d = JsonDocument.Parse(text); return d.RootElement.TryGetProperty("error", out var e) ? e.GetString() : null; } catch { return null; }
    }

    public void Dispose() => _http.Dispose();
}

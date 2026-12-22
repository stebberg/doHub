using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Web;

namespace DoHub.Core;

public sealed class JiraException : Exception { public JiraException(string m) : base(m) { } }

/// <summary>A Jira user as the API shows it.</summary>
public sealed record JiraPerson(string Name)
{
    public static JiraPerson? From(JsonElement e)
    {
        if (e.ValueKind != JsonValueKind.Object) return null;
        var n = Str(e, "displayName") ?? Str(e, "name") ?? Str(e, "emailAddress");
        return n == null ? null : new JiraPerson(n);
    }
    internal static string? Str(JsonElement e, string p) => e.TryGetProperty(p, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
}

public sealed class JiraIssue
{
    public string Key { get; init; } = "";
    public string Summary { get; init; } = "";
    public string? Description { get; init; }
    public string? Status { get; init; }
    public string? Priority { get; init; }
    public string? IssueType { get; init; }
    public JiraPerson? Assignee { get; init; }
    public JiraPerson? Reporter { get; init; }
    public DateTimeOffset? Created { get; init; }
    public DateTimeOffset? Updated { get; init; }
}

public sealed record JiraComment(string Author, DateTimeOffset? Created, string Body);

/// <summary>A column on a board, or a status in a project: what the person picks in the settings.</summary>
public sealed record JiraColumn(string Name, string Jql)
{
    public override string ToString() => Name;
}

/// <summary>What a pasted Jira link (or text) points at.</summary>
public sealed class JiraLink
{
    /// <summary>The server's base URL, e.g. https://jira.example.com or https://example.atlassian.net.</summary>
    public string? Server { get; init; }
    public string? Jql { get; init; }
    public string? Project { get; init; }
    public int? Board { get; init; }
    public int? Filter { get; init; }

    private static readonly Regex IssueKey = new(@"^([A-Z][A-Z0-9_]+)-\d+$", RegexOptions.Compiled);
    private static readonly Regex ProjectKey = new(@"^[A-Z][A-Z0-9_]+$", RegexOptions.Compiled);

    /// <summary>
    /// Reads a Jira link: a search or filter (…?jql=…, …?filter=12), a board (RapidBoard.jspa?rapidView=12,
    /// …/boards/12), a project (…/projects/ABC, …/browse/ABC) or an issue (…/browse/ABC-1). Plain text that isn't
    /// a link is a project key (ABC) or JQL.
    /// </summary>
    public static JiraLink Parse(string input)
    {
        input = input.Trim();
        if (!Uri.TryCreate(input, UriKind.Absolute, out var uri) || (uri.Scheme != "https" && uri.Scheme != "http"))
        {
            if (ProjectKey.IsMatch(input)) return new JiraLink { Project = input };
            if (IssueKey.Match(input) is { Success: true } m) return new JiraLink { Project = m.Groups[1].Value };
            return new JiraLink { Jql = input.Length > 0 ? input : null };
        }
        var q = HttpUtility.ParseQueryString(uri.Query);
        var path = uri.AbsolutePath;
        // Jira can live under a path (https://host/jira/…): everything before the first known part.
        var markers = new[] { "/browse/", "/projects/", "/issues/", "/issues", "/secure/", "/jira/software/", "/jira/servicedesk/", "/jira/core/", "/jira/projects/", "/jira/your-work", "/rest/", "/plugins/", "/servicedesk/" };
        var cut = markers.Select(mk => path.IndexOf(mk, StringComparison.OrdinalIgnoreCase)).Where(i => i >= 0).DefaultIfEmpty(-1).Min();
        var basePath = cut > 0 ? path[..cut] : cut == 0 ? "" : path.TrimEnd('/');
        var server = $"{uri.Scheme}://{uri.Authority}{basePath}".TrimEnd('/');

        int? Int(string? s) => int.TryParse(s, out var n) ? n : null;
        var jql = q["jql"];
        var filter = Int(q["filter"]);
        var board = Int(q["rapidView"]);
        string? project = q["projectKey"];
        var parts = path.Split('/', StringSplitOptions.RemoveEmptyEntries);
        for (var i = 0; i < parts.Length - 1; i++)
        {
            var (k, v) = (parts[i].ToLowerInvariant(), Uri.UnescapeDataString(parts[i + 1]));
            if (k == "boards" && Int(v) is { } b) board ??= b;
            else if (k == "projects" && ProjectKey.IsMatch(v)) project ??= v;
            else if (k == "browse" && IssueKey.Match(v) is { Success: true } m) project ??= m.Groups[1].Value;
            else if (k == "browse" && ProjectKey.IsMatch(v)) project ??= v;
            else if (k == "filters" && Int(v) is { } f) filter ??= f;
        }
        if (string.IsNullOrWhiteSpace(jql) && filter != null) jql = $"filter = {filter}";
        return new JiraLink { Server = server, Jql = string.IsNullOrWhiteSpace(jql) ? null : jql, Project = project, Board = board, Filter = filter };
    }
}

/// <summary>Jira's REST API: Data Center/Server (a personal access token) and Cloud (email and API token).</summary>
public sealed class JiraClient : IDisposable
{
    private static readonly string[] Fields = ["summary", "description", "status", "priority", "issuetype", "assignee", "reporter", "created", "updated"];
    private readonly HttpClient _http;
    private bool? _cloudSearch;

    public string Server { get; }

    /// <param name="email">Only for Jira Cloud (Basic with email and API token); empty = Bearer personal access token.</param>
    public JiraClient(string server, string token, string? email = null, HttpMessageHandler? handler = null)
    {
        Server = server.Trim().TrimEnd('/');
        _http = handler == null ? new HttpClient() : new HttpClient(handler, disposeHandler: false);
        _http.BaseAddress = new Uri(Server + "/");
        _http.Timeout = TimeSpan.FromSeconds(60);
        _http.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        _http.DefaultRequestHeaders.UserAgent.ParseAdd($"doHubApp/{DoHubClient.Version}");
        _http.DefaultRequestHeaders.Authorization = string.IsNullOrWhiteSpace(email)
            ? new AuthenticationHeaderValue("Bearer", token.Trim())
            : new AuthenticationHeaderValue("Basic", Convert.ToBase64String(Encoding.UTF8.GetBytes($"{email.Trim()}:{token.Trim()}")));
    }

    public string IssueUrl(string key) => $"{Server}/browse/{key}";

    /// <summary>Open tickets for a JQL query (at most <paramref name="max"/>).</summary>
    public async Task<List<JiraIssue>> SearchAsync(string jql, int max = 100, CancellationToken ct = default)
    {
        var fields = string.Join(',', Fields);
        var q = $"jql={Uri.EscapeDataString(jql)}&maxResults={max}&fields={fields}";
        if (_cloudSearch != true)
        {
            var (status, json) = await GetAsync($"rest/api/2/search?{q}", ct, allowMissing: true);
            // Jira Cloud has retired /search; it answers 410 Gone (or 404) there.
            if (status is HttpStatusCode.Gone or HttpStatusCode.NotFound) _cloudSearch = true;
            else { _cloudSearch = false; return Issues(json); }
        }
        var (_, cloud) = await GetAsync($"rest/api/3/search/jql?{q}", ct);
        return Issues(cloud);
    }

    public async Task<List<JiraComment>> CommentsAsync(string key, CancellationToken ct = default)
    {
        var (_, doc) = await GetAsync($"rest/api/2/issue/{Uri.EscapeDataString(key)}/comment?maxResults=200", ct);
        var list = new List<JiraComment>();
        if (doc.TryGetProperty("comments", out var arr))
            foreach (var c in arr.EnumerateArray())
            {
                var body = Text(c.TryGetProperty("body", out var b) ? b : default);
                if (string.IsNullOrWhiteSpace(body)) continue;
                var author = c.TryGetProperty("author", out var a) ? JiraPerson.From(a)?.Name : null;
                list.Add(new JiraComment(author ?? "?", Date(c, "created"), body));
            }
        return list;
    }

    /// <summary>A board's columns, each as JQL (the board's filter and the column's statuses).</summary>
    public async Task<(string Name, List<JiraColumn> Columns)> BoardColumnsAsync(int board, CancellationToken ct = default)
    {
        var (_, conf) = await GetAsync($"rest/agile/1.0/board/{board}/configuration", ct);
        var name = JiraPerson.Str(conf, "name") ?? $"Board {board}";
        var filter = conf.TryGetProperty("filter", out var f) && f.TryGetProperty("id", out var fid) ? fid.ToString() : null;
        var columns = new List<JiraColumn>();
        if (conf.TryGetProperty("columnConfig", out var cc) && cc.TryGetProperty("columns", out var cols))
            foreach (var col in cols.EnumerateArray())
            {
                var ids = col.TryGetProperty("statuses", out var st) ? st.EnumerateArray().Select(s => s.GetProperty("id").ToString()).ToList() : [];
                if (ids.Count == 0) continue;
                var status = $"status in ({string.Join(", ", ids)})";
                columns.Add(new JiraColumn(JiraPerson.Str(col, "name") ?? "?", filter != null ? $"filter = {filter} AND {status}" : status));
            }
        return (name, columns);
    }

    /// <summary>A project's statuses (as columns), for a project link.</summary>
    public async Task<List<JiraColumn>> ProjectStatusesAsync(string project, CancellationToken ct = default)
    {
        var (_, doc) = await GetAsync($"rest/api/2/project/{Uri.EscapeDataString(project)}/statuses", ct);
        var names = new List<string>();
        foreach (var type in doc.EnumerateArray())
            if (type.TryGetProperty("statuses", out var st))
                foreach (var s in st.EnumerateArray())
                    if (JiraPerson.Str(s, "name") is { } n && !names.Contains(n)) names.Add(n);
        return names.Select(n => new JiraColumn(n, $"project = {project} AND status = \"{n.Replace("\"", "\\\"")}\"")).ToList();
    }

    private async Task<(HttpStatusCode, JsonElement)> GetAsync(string path, CancellationToken ct, bool allowMissing = false)
    {
        using var res = await _http.GetAsync(path, ct).ConfigureAwait(false);
        var text = await res.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        if (allowMissing && res.StatusCode is HttpStatusCode.Gone or HttpStatusCode.NotFound) return (res.StatusCode, default);
        if (res.StatusCode is HttpStatusCode.Unauthorized) throw new JiraException("Jira refused the token (401). Check the token, and for Jira Cloud the email.");
        if (res.StatusCode is HttpStatusCode.Forbidden) throw new JiraException("Jira says the token may not do this (403).");
        if (!res.IsSuccessStatusCode) throw new JiraException($"Jira answered {(int)res.StatusCode}: {JiraError(text)}");
        try { return (res.StatusCode, JsonDocument.Parse(text).RootElement.Clone()); }
        catch (JsonException) { throw new JiraException("Jira didn't answer with JSON – is the server address right (and not a login page)?"); }
    }

    private static string JiraError(string text)
    {
        try
        {
            using var d = JsonDocument.Parse(text);
            if (d.RootElement.TryGetProperty("errorMessages", out var em) && em.GetArrayLength() > 0) return string.Join(" ", em.EnumerateArray().Select(e => e.GetString()));
        }
        catch { /* not JSON */ }
        return text.Length > 200 ? text[..200] : text;
    }

    private static List<JiraIssue> Issues(JsonElement doc)
    {
        var list = new List<JiraIssue>();
        if (!doc.TryGetProperty("issues", out var arr)) return list;
        foreach (var i in arr.EnumerateArray())
        {
            var f = i.TryGetProperty("fields", out var ff) ? ff : default;
            string? Named(string p) => f.ValueKind == JsonValueKind.Object && f.TryGetProperty(p, out var o) && o.ValueKind == JsonValueKind.Object ? JiraPerson.Str(o, "name") : null;
            JiraPerson? Person(string p) => f.ValueKind == JsonValueKind.Object && f.TryGetProperty(p, out var o) ? JiraPerson.From(o) : null;
            list.Add(new JiraIssue
            {
                Key = JiraPerson.Str(i, "key") ?? "",
                Summary = f.ValueKind == JsonValueKind.Object ? JiraPerson.Str(f, "summary") ?? "" : "",
                Description = f.ValueKind == JsonValueKind.Object && f.TryGetProperty("description", out var d) ? Text(d) : null,
                Status = Named("status"), Priority = Named("priority"), IssueType = Named("issuetype"),
                Assignee = Person("assignee"), Reporter = Person("reporter"),
                Created = f.ValueKind == JsonValueKind.Object ? Date(f, "created") : null,
                Updated = f.ValueKind == JsonValueKind.Object ? Date(f, "updated") : null,
            });
        }
        return list.Where(i => i.Key.Length > 0).ToList();
    }

    private static DateTimeOffset? Date(JsonElement e, string p)
        => JiraPerson.Str(e, p) is { } s && DateTimeOffset.TryParse(s, out var d) ? d : null;

    /// <summary>A text field: plain text (Data Center, wiki markup) or Atlassian Document Format (Cloud) as text.</summary>
    internal static string? Text(JsonElement e)
    {
        if (e.ValueKind == JsonValueKind.String) return e.GetString();
        if (e.ValueKind != JsonValueKind.Object) return null;
        var sb = new StringBuilder();
        void Walk(JsonElement n)
        {
            var type = JiraPerson.Str(n, "type");
            if (type == "text") sb.Append(JiraPerson.Str(n, "text"));
            else if (type == "hardBreak") sb.Append('\n');
            else if (type == "mention") sb.Append(n.TryGetProperty("attrs", out var at) ? JiraPerson.Str(at, "text") : "@?");
            if (n.TryGetProperty("content", out var c) && c.ValueKind == JsonValueKind.Array)
            {
                var bullet = type is "bulletList" or "orderedList";
                foreach (var child in c.EnumerateArray())
                {
                    if (bullet) sb.Append("- ");
                    Walk(child);
                }
            }
            if (type is "paragraph" or "heading" or "listItem" or "codeBlock" or "blockquote") sb.Append('\n');
        }
        Walk(e);
        return sb.ToString().Trim();
    }

    public void Dispose() => _http.Dispose();
}

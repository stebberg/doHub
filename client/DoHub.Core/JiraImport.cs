using System.Text;
using System.Text.Json.Serialization;

namespace DoHub.Core;

/// <summary>Which tickets to bring in and where they go in doHub.</summary>
public sealed class JiraFeed
{
    public string Name { get; set; } = "";
    /// <summary>The search, e.g. project = ABC AND status = "To Do".</summary>
    public string Jql { get; set; } = "";
    /// <summary>The doHub list (category); null = Inbox.</summary>
    public int? CategoryId { get; set; }
    public string CategoryName { get; set; } = "Inbox";
    /// <summary>Put in front of the title, e.g. "🔥 ".</summary>
    public string TitlePrefix { get; set; } = "";
    public bool Comments { get; set; } = true;
    public bool Enabled { get; set; } = true;
}

/// <summary>The Jira connection (the token is kept encrypted by the app, see Settings).</summary>
public sealed class JiraSettings
{
    public string Server { get; set; } = "";
    /// <summary>Only for Jira Cloud.</summary>
    public string Email { get; set; } = "";
    [JsonIgnore] public string Token { get; set; } = "";
    public int IntervalMinutes { get; set; } = 5;
    public List<JiraFeed> Feeds { get; set; } = [];
    public bool Ready => !string.IsNullOrWhiteSpace(Server) && !string.IsNullOrWhiteSpace(Token) && Feeds.Any(f => f.Enabled && !string.IsNullOrWhiteSpace(f.Jql));
}

public sealed record ImportRun(int Found, int Created, int Failed, List<string> NewTitles, List<string> Errors)
{
    public static ImportRun Empty => new(0, 0, 0, [], []);
}

/// <summary>Brings new Jira tickets into doHub: each ticket once (doHub remembers the keys, even for deleted items).</summary>
public sealed class JiraImporter
{
    private readonly DoHubClient _dohub;
    private readonly JiraClient _jira;

    public JiraImporter(DoHubClient dohub, JiraClient jira) { _dohub = dohub; _jira = jira; }

    /// <summary>The key doHub remembers a ticket by (the server too, so two Jiras can't mix).</summary>
    public string KeyFor(string issueKey) => $"jira:{new Uri(_jira.Server).Host}:{issueKey}";

    public async Task<ImportRun> RunAsync(IEnumerable<JiraFeed> feeds, CancellationToken ct = default)
    {
        int found = 0, created = 0, failed = 0;
        var titles = new List<string>();
        var errors = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var feed in feeds.Where(f => f.Enabled && !string.IsNullOrWhiteSpace(f.Jql)))
        {
            ct.ThrowIfCancellationRequested();
            List<JiraIssue> issues;
            try { issues = await _jira.SearchAsync(feed.Jql, 100, ct); }
            catch (Exception ex) when (ex is JiraException or HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
            {
                errors.Add($"{Label(feed)}: {ex.Message}");
                continue;
            }
            issues = issues.Where(i => seen.Add(i.Key)).ToList();
            found += issues.Count;
            if (issues.Count == 0) continue;
            var known = await _dohub.KnownAsync(issues.Select(i => KeyFor(i.Key)), ct);
            // Oldest first, so the newest ends up on top of the list.
            foreach (var issue in issues.Where(i => !known.Contains(KeyFor(i.Key))).OrderBy(i => i.Created ?? DateTimeOffset.MinValue))
            {
                try
                {
                    var comments = feed.Comments ? await _jira.CommentsAsync(issue.Key, ct) : [];
                    var res = await _dohub.ImportAsync(ToRequest(feed, issue, comments), ct);
                    if (res.Created) { created++; titles.Add($"{issue.Key} {issue.Summary}"); }
                }
                catch (Exception ex) when (ex is JiraException or DoHubException or HttpRequestException)
                {
                    failed++;
                    errors.Add($"{issue.Key}: {ex.Message}");
                }
            }
        }
        return new ImportRun(found, created, failed, titles, errors);
    }

    private static string Label(JiraFeed f) => string.IsNullOrWhiteSpace(f.Name) ? f.Jql : f.Name;

    public ImportRequest ToRequest(JiraFeed feed, JiraIssue issue, List<JiraComment> comments)
    {
        var title = $"{feed.TitlePrefix}{issue.Key} {issue.Summary}".Trim();
        if (title.Length > 500) title = title[..500];
        return new ImportRequest
        {
            Key = KeyFor(issue.Key), Title = title, Description = Describe(issue), CategoryId = feed.CategoryId,
            Comments = comments.Select(c => $"**{c.Author}** ({c.Created?.LocalDateTime:yyyy-MM-dd HH:mm}):\n{c.Body}").ToList(),
        };
    }

    public string Describe(JiraIssue i)
    {
        var sb = new StringBuilder();
        sb.AppendLine($"[{i.Key}]({_jira.IssueUrl(i.Key)}) in Jira");
        sb.AppendLine();
        void Line(string label, string? value) { if (!string.IsNullOrWhiteSpace(value)) sb.AppendLine($"- {label}: **{value}**"); }
        Line("Type", i.IssueType);
        Line("Status", i.Status);
        Line("Priority", i.Priority);
        Line("Assignee", i.Assignee?.Name ?? "(nobody)");
        Line("Reporter", i.Reporter?.Name);
        Line("Created", i.Created?.LocalDateTime.ToString("yyyy-MM-dd HH:mm"));
        Line("Updated", i.Updated?.LocalDateTime.ToString("yyyy-MM-dd HH:mm"));
        if (!string.IsNullOrWhiteSpace(i.Description))
        {
            sb.AppendLine();
            sb.AppendLine("## Description");
            sb.AppendLine(i.Description.Trim());
        }
        return sb.ToString().TrimEnd();
    }
}

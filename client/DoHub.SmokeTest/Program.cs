// Checks the doHub Windows app's core without Windows: reading Jira links, Jira's API (a fake Jira server here),
// and, given a doHub address and device token, bringing tickets in (twice: the second time nothing is new).
//   dotnet run --project client/DoHub.SmokeTest                       (links and Jira only)
//   dotnet run --project client/DoHub.SmokeTest -- http://localhost:3000 dod_…   (also the import into doHub)
using System.Net;
using System.Text;
using DoHub.Core;

var failures = 0;
void Check(bool ok, string what) { Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {what}"); if (!ok) failures++; }

// ---- Links ----
var l = JiraLink.Parse("https://jira-general.example.se/secure/RapidBoard.jspa?rapidView=9085&view=planning");
Check(l.Server == "https://jira-general.example.se" && l.Board == 9085, "board link (RapidBoard)");
l = JiraLink.Parse("https://acme.atlassian.net/jira/software/c/projects/OPS/boards/12?selectedIssue=OPS-3");
Check(l.Server == "https://acme.atlassian.net" && l.Board == 12 && l.Project == "OPS", "Cloud board link");
l = JiraLink.Parse("https://jira.example.com/jira/browse/STEPMS-123");
Check(l.Server == "https://jira.example.com/jira" && l.Project == "STEPMS", "issue link under a path");
l = JiraLink.Parse("https://jira.example.com/issues/?jql=project%20%3D%20ABC%20AND%20status%20%3D%20%22To%20Do%22");
Check(l.Jql == "project = ABC AND status = \"To Do\"", "search link with JQL");
l = JiraLink.Parse("https://jira.example.com/issues/?filter=4711");
Check(l.Jql == "filter = 4711", "filter link");
Check(JiraLink.Parse("ABC").Project == "ABC" && JiraLink.Parse("project = X").Jql == "project = X", "plain project key and JQL");

// ---- A fake Jira ----
const string Token = "secret-pat";
var port = 18000 + Random.Shared.Next(1000);
var jiraUrl = $"http://localhost:{port}";
using var listener = new HttpListener();
listener.Prefixes.Add(jiraUrl + "/");
listener.Start();
var issues = new List<string> { Issue("ABC-1", "Printer on fire", "2026-12-20T09:00:00.000+0100"), Issue("ABC-2", "Coffee machine empty", "2026-12-21T10:00:00.000+0100") };
_ = Task.Run(async () =>
{
    while (listener.IsListening)
    {
        HttpListenerContext ctx;
        try { ctx = await listener.GetContextAsync(); } catch { break; }
        var path = ctx.Request.Url!.AbsolutePath;
        string body; var status = 200;
        if (ctx.Request.Headers["Authorization"] != $"Bearer {Token}") { status = 401; body = "{\"errorMessages\":[\"no\"]}"; }
        else if (path == "/rest/api/2/search") body = $"{{\"total\":{issues.Count},\"issues\":[{string.Join(",", issues)}]}}";
        else if (path.StartsWith("/rest/api/2/issue/") && path.EndsWith("/comment"))
            body = "{\"comments\":[{\"author\":{\"displayName\":\"Bo Ek\"},\"created\":\"2026-12-21T11:00:00.000+0100\",\"body\":\"Still burning\"}]}";
        else if (path == "/rest/agile/1.0/board/7/configuration")
            body = "{\"name\":\"Ops\",\"filter\":{\"id\":\"555\"},\"columnConfig\":{\"columns\":[{\"name\":\"To Do\",\"statuses\":[{\"id\":\"1\"},{\"id\":\"4\"}]},{\"name\":\"Done\",\"statuses\":[{\"id\":\"6\"}]}]}}";
        else if (path == "/rest/api/2/project/ABC/statuses")
            body = "[{\"name\":\"Task\",\"statuses\":[{\"name\":\"To Do\"},{\"name\":\"In Progress\"}]},{\"name\":\"Bug\",\"statuses\":[{\"name\":\"To Do\"}]}]";
        else { status = 404; body = "{\"errorMessages\":[\"not here\"]}"; }
        var bytes = Encoding.UTF8.GetBytes(body);
        ctx.Response.StatusCode = status;
        ctx.Response.ContentType = "application/json";
        await ctx.Response.OutputStream.WriteAsync(bytes);
        ctx.Response.Close();
    }
});

static string Issue(string key, string summary, string created) =>
    $"{{\"key\":\"{key}\",\"fields\":{{\"summary\":\"{summary}\",\"description\":\"h2. Details\\nIt is bad\",\"status\":{{\"name\":\"To Do\"}},\"priority\":{{\"name\":\"High\"}},\"issuetype\":{{\"name\":\"Incident\"}},\"assignee\":null,\"reporter\":{{\"displayName\":\"Ann Al\"}},\"created\":\"{created}\",\"updated\":\"{created}\"}}}}";

using var jira = new JiraClient(jiraUrl, Token);
var found = await jira.SearchAsync("project = ABC");
Check(found.Count == 2 && found[0].Key == "ABC-1" && found[0].Reporter?.Name == "Ann Al" && found[0].Assignee == null && found[0].Priority == "High", "search reads the tickets");
var board = await jira.BoardColumnsAsync(7);
Check(board.Name == "Ops" && board.Columns.Count == 2 && board.Columns[0].Jql == "filter = 555 AND status in (1, 4)", "board columns become JQL");
var statuses = await jira.ProjectStatusesAsync("ABC");
Check(statuses.Select(s => s.Name).SequenceEqual(["To Do", "In Progress"]) && statuses[0].Jql == "project = ABC AND status = \"To Do\"", "project statuses become JQL");
var comments = await jira.CommentsAsync("ABC-1");
Check(comments.Count == 1 && comments[0].Author == "Bo Ek", "comments");
try { using var bad = new JiraClient(jiraUrl, "wrong"); await bad.SearchAsync("x"); Check(false, "a wrong token is refused"); }
catch (JiraException ex) { Check(ex.Message.Contains("401"), "a wrong token is refused"); }
var adf = System.Text.Json.JsonDocument.Parse("{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"Hello\"},{\"type\":\"hardBreak\"},{\"type\":\"text\",\"text\":\"world\"}]}]}").RootElement;
Check(JiraClient_Text(adf) == "Hello\nworld", "Cloud's document format as text");

// ---- Into doHub ----
if (args.Length >= 2)
{
    using var dohub = new DoHubClient(args[0], token: args[1]);
    var me = await dohub.MeAsync();
    Check(me.Nickname.Length > 0, $"signed in to doHub as {me.Nickname}");
    var feed = new JiraFeed { Name = "Test", Jql = "project = ABC", TitlePrefix = "🔥 " };
    var importer = new JiraImporter(dohub, jira);
    var run1 = await importer.RunAsync([feed]);
    Check(run1.Found == 2 && run1.Created == 2 && run1.Errors.Count == 0, $"first run brings in 2 ({run1.Created}, errors: {string.Join("; ", run1.Errors)})");
    var run2 = await importer.RunAsync([feed]);
    Check(run2.Found == 2 && run2.Created == 0, "second run brings in nothing");
    issues.Add(Issue("ABC-3", "New one", "2026-12-22T08:00:00.000+0100"));
    var run3 = await importer.RunAsync([feed]);
    Check(run3.Created == 1 && run3.NewTitles[0] == "ABC-3 New one", "a new ticket comes in");
    try { await new DoHubClient(args[0], token: "dod_wrong").MeAsync(); Check(false, "a wrong doHub token"); }
    catch (SignedOutException) { Check(true, "a wrong doHub token means signed out"); }
}

listener.Stop();
Console.WriteLine(failures == 0 ? "All good." : $"{failures} failure(s).");
return failures == 0 ? 0 : 1;

static string? JiraClient_Text(System.Text.Json.JsonElement e) => typeof(JiraClient).GetMethod("Text", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static)!.Invoke(null, [e]) as string;

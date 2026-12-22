using DoHub.Core;

namespace DoHub.Tray;

/// <summary>
/// The Jira settings: the server and token, and one or more searches ("feeds"), each with the doHub list its tickets
/// go to. A pasted Jira link (board, project, filter or search) fills in the search; for a board or project the
/// columns can be picked from a list.
/// </summary>
internal sealed class JiraForm : Form
{
    private readonly TextBox _server = new() { Dock = DockStyle.Fill, PlaceholderText = "https://jira.example.com" };
    private readonly TextBox _email = new() { Dock = DockStyle.Fill, PlaceholderText = "Only for Jira Cloud (…atlassian.net)" };
    private readonly TextBox _token = new() { Dock = DockStyle.Fill, UseSystemPasswordChar = true, PlaceholderText = "Personal access token" };
    private readonly NumericUpDown _interval = new() { Minimum = 1, Maximum = 240, Width = 70 };

    private readonly ListBox _feeds = new() { Dock = DockStyle.Fill, IntegralHeight = false };
    private readonly TextBox _name = new() { Dock = DockStyle.Fill, PlaceholderText = "e.g. New incidents" };
    private readonly TextBox _link = new() { Dock = DockStyle.Fill, PlaceholderText = "Paste a Jira link: a board, project, filter or search" };
    private readonly ComboBox _columns = new() { Dock = DockStyle.Fill, DropDownStyle = ComboBoxStyle.DropDownList, Enabled = false };
    private readonly TextBox _jql = new() { Dock = DockStyle.Fill, Multiline = true, Height = 52, ScrollBars = ScrollBars.Vertical, PlaceholderText = "project = ABC AND status = \"To Do\"" };
    private readonly ComboBox _list = new() { Dock = DockStyle.Fill, DropDownStyle = ComboBoxStyle.DropDownList };
    private readonly TextBox _prefix = new() { Width = 80, PlaceholderText = "🔥 " };
    private readonly CheckBox _comments = new() { Text = "Bring the comments too", AutoSize = true, Checked = true };
    private readonly CheckBox _enabled = new() { Text = "On", AutoSize = true, Checked = true };
    private readonly Label _result = new() { Dock = DockStyle.Fill, AutoSize = false, Height = 70, ForeColor = SystemColors.GrayText };
    private readonly Panel _editor = new() { Dock = DockStyle.Fill };

    private readonly List<JiraFeed> _working;
    private readonly JiraSettings _original;
    private readonly DoHubClient _dohub;
    private List<(int? Id, string Path)> _lists = [(null, "Inbox")];
    private bool _loading;

    public JiraSettings Result { get; private set; }

    public JiraForm(JiraSettings settings, DoHubClient dohub)
    {
        _original = settings;
        _dohub = dohub;
        Result = settings;
        _working = settings.Feeds.Select(Clone).ToList();
        Text = "Jira tickets in doHub";
        Icon = AppIcon.Icon;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(760, 560);
        MinimumSize = new Size(640, 520);
        Padding = new Padding(12);
        Font = SystemFonts.MessageBoxFont ?? Font;

        _server.Text = settings.Server;
        _email.Text = settings.Email;
        _token.Text = settings.Token;
        _interval.Value = Math.Clamp(settings.IntervalMinutes, 1, 240);

        // ---- Server ----
        var server = new GroupBox { Text = "Jira", Dock = DockStyle.Top, Height = 150, Padding = new Padding(8) };
        var st = Grid();
        Row(st, "Server", _server);
        Row(st, "Token", _token);
        Row(st, "Email", _email);
        var every = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(0) };
        every.Controls.Add(_interval);
        every.Controls.Add(new Label { Text = "minutes (while doHub runs)", AutoSize = true, Padding = new Padding(4, 6, 0, 0) });
        Row(st, "Look every", every);
        server.Controls.Add(st);
        var tokenHelp = new ToolTip();
        tokenHelp.SetToolTip(_token, "Jira Data Center: your profile → Personal Access Tokens → Create token.\nJira Cloud: id.atlassian.com → Security → API tokens, and fill in your email.");

        // ---- Feeds ----
        var feeds = new GroupBox { Text = "Tickets to bring in", Dock = DockStyle.Fill, Padding = new Padding(8) };
        var split = new SplitContainer { Dock = DockStyle.Fill, FixedPanel = FixedPanel.Panel1, SplitterDistance = 190 };
        var add = new Button { Text = "Add", AutoSize = true };
        var remove = new Button { Text = "Remove", AutoSize = true };
        var feedButtons = new FlowLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true };
        feedButtons.Controls.AddRange([add, remove]);
        split.Panel1.Controls.Add(_feeds);
        split.Panel1.Controls.Add(feedButtons);

        var et = Grid();
        Row(et, "Name", _name);
        var linkRow = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, AutoSize = true, Margin = new Padding(0) };
        linkRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        linkRow.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        var read = new Button { Text = "Read link", AutoSize = true };
        linkRow.Controls.Add(_link, 0, 0);
        linkRow.Controls.Add(read, 1, 0);
        Row(et, "Jira link", linkRow);
        Row(et, "Column", _columns);
        Row(et, "Search (JQL)", _jql);
        Row(et, "doHub list", _list);
        var opts = new FlowLayoutPanel { AutoSize = true, WrapContents = true, Margin = new Padding(0) };
        opts.Controls.Add(new Label { Text = "Title starts with", AutoSize = true, Padding = new Padding(0, 6, 0, 0) });
        opts.Controls.Add(_prefix);
        opts.Controls.Add(_comments);
        opts.Controls.Add(_enabled);
        Row(et, "", opts);
        var test = new Button { Text = "Test the search", AutoSize = true };
        Row(et, "", test);
        Row(et, "", _result);
        _editor.Controls.Add(et);
        split.Panel2.Controls.Add(_editor);
        feeds.Controls.Add(split);

        // ---- Bottom ----
        var save = new Button { Text = "Save", AutoSize = true, DialogResult = DialogResult.None };
        var cancel = new Button { Text = "Cancel", AutoSize = true, DialogResult = DialogResult.Cancel };
        var bottom = new FlowLayoutPanel { Dock = DockStyle.Bottom, FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Padding = new Padding(0, 8, 0, 0) };
        bottom.Controls.AddRange([cancel, save]);
        AcceptButton = save;
        CancelButton = cancel;

        Controls.Add(feeds);
        Controls.Add(server);
        Controls.Add(bottom);

        add.Click += (_, _) =>
        {
            var f = new JiraFeed { Name = $"Feed {_working.Count + 1}" };
            _working.Add(f);
            RefreshFeeds(_working.Count - 1);
        };
        remove.Click += (_, _) =>
        {
            if (_feeds.SelectedIndex < 0) return;
            _working.RemoveAt(_feeds.SelectedIndex);
            RefreshFeeds(Math.Min(_feeds.SelectedIndex, _working.Count - 1));
        };
        _feeds.SelectedIndexChanged += (_, _) => ShowFeed();
        foreach (var c in new Control[] { _name, _jql, _prefix }) c.TextChanged += (_, _) => StoreFeed();
        _list.SelectedIndexChanged += (_, _) => StoreFeed();
        _comments.CheckedChanged += (_, _) => StoreFeed();
        _enabled.CheckedChanged += (_, _) => StoreFeed();
        _columns.SelectedIndexChanged += (_, _) => { if (!_loading && _columns.SelectedItem is JiraColumn c) _jql.Text = c.Jql; };
        read.Click += async (_, _) => await ReadLinkAsync();
        test.Click += async (_, _) => await TestAsync();
        save.Click += (_, _) => Save();
        Load += async (_, _) => await LoadListsAsync();

        if (_working.Count == 0) _working.Add(new JiraFeed { Name = "New tickets" });
        RefreshFeeds(0);
    }

    private static JiraFeed Clone(JiraFeed f) => new()
    {
        Name = f.Name, Jql = f.Jql, CategoryId = f.CategoryId, CategoryName = f.CategoryName, TitlePrefix = f.TitlePrefix, Comments = f.Comments, Enabled = f.Enabled,
    };

    private static TableLayoutPanel Grid()
    {
        var t = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, AutoScroll = true };
        t.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 96));
        t.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        return t;
    }

    private static void Row(TableLayoutPanel t, string label, Control c)
    {
        var r = t.RowCount++;
        t.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        t.Controls.Add(new Label { Text = label, AutoSize = true, Padding = new Padding(0, 6, 0, 0) }, 0, r);
        t.Controls.Add(c, 1, r);
    }

    private JiraFeed? Current => _feeds.SelectedIndex >= 0 && _feeds.SelectedIndex < _working.Count ? _working[_feeds.SelectedIndex] : null;

    private void RefreshFeeds(int select)
    {
        _loading = true;
        _feeds.Items.Clear();
        foreach (var f in _working) _feeds.Items.Add(Label(f));
        _loading = false;
        _editor.Enabled = _working.Count > 0;
        if (_working.Count > 0) _feeds.SelectedIndex = Math.Max(0, select);
        else ShowFeed();
    }

    private static string Label(JiraFeed f) => (f.Enabled ? "" : "(off) ") + (string.IsNullOrWhiteSpace(f.Name) ? "(no name)" : f.Name);

    private void ShowFeed()
    {
        if (_loading) return;
        _loading = true;
        var f = Current;
        _name.Text = f?.Name ?? "";
        _jql.Text = f?.Jql ?? "";
        _prefix.Text = f?.TitlePrefix ?? "";
        _comments.Checked = f?.Comments ?? true;
        _enabled.Checked = f?.Enabled ?? true;
        _link.Text = "";
        _columns.Items.Clear();
        _columns.Enabled = false;
        _result.Text = "";
        SelectList(f?.CategoryId);
        _loading = false;
    }

    private void StoreFeed()
    {
        if (_loading || Current is not { } f) return;
        f.Name = _name.Text.Trim();
        f.Jql = _jql.Text.Trim();
        f.TitlePrefix = _prefix.Text;
        f.Comments = _comments.Checked;
        f.Enabled = _enabled.Checked;
        if (_list.SelectedIndex >= 0 && _list.SelectedIndex < _lists.Count) (f.CategoryId, f.CategoryName) = _lists[_list.SelectedIndex];
        _loading = true;
        _feeds.Items[_feeds.SelectedIndex] = Label(f);
        _loading = false;
    }

    private void SelectList(int? id)
    {
        var i = _lists.FindIndex(l => l.Id == id);
        _list.SelectedIndex = i >= 0 ? i : 0;
    }

    /// <summary>The doHub lists as "Work › Jira" paths.</summary>
    private async Task LoadListsAsync()
    {
        try
        {
            var cats = await _dohub.CategoriesAsync();
            var byId = cats.ToDictionary(c => c.Id);
            string PathOf(Category c) => c.ParentId is { } p && byId.TryGetValue(p, out var parent) ? $"{PathOf(parent)} › {c.Name}" : c.Name;
            var ordered = new List<Category>();
            void Add(int? parent) { foreach (var c in cats.Where(c => c.ParentId == parent).OrderBy(c => c.Position)) { ordered.Add(c); Add(c.Id); } }
            Add(null);
            _lists = [(null, "Inbox"), .. ordered.Select(c => ((int?)c.Id, PathOf(c)))];
        }
        catch (Exception ex) { _result.Text = $"Could not read the doHub lists: {ex.Message}"; }
        _loading = true;
        _list.Items.Clear();
        foreach (var l in _lists) _list.Items.Add(l.Path);
        SelectList(Current?.CategoryId);
        _loading = false;
    }

    private JiraClient? NewJira()
    {
        if (string.IsNullOrWhiteSpace(_server.Text) || string.IsNullOrWhiteSpace(_token.Text))
        {
            _result.Text = "Fill in the Jira server and token first.";
            return null;
        }
        if (!Uri.TryCreate(_server.Text.Trim(), UriKind.Absolute, out var u) || u.Scheme != "https" && u.Scheme != "http")
        {
            _result.Text = "The server should be an address like https://jira.example.com.";
            return null;
        }
        return new JiraClient(_server.Text, _token.Text, _email.Text);
    }

    private async Task ReadLinkAsync()
    {
        var link = JiraLink.Parse(_link.Text);
        if (link.Server != null && (string.IsNullOrWhiteSpace(_server.Text) || !link.Server.StartsWith(_server.Text.Trim().TrimEnd('/'), StringComparison.OrdinalIgnoreCase)))
            _server.Text = link.Server;
        if (link.Jql != null) { _jql.Text = link.Jql; _result.Text = "The search is filled in from the link."; }
        if (link.Board == null && link.Project == null) { if (link.Jql == null) _result.Text = "That doesn't look like a Jira board, project, filter or search."; return; }
        using var jira = NewJira();
        if (jira == null) return;
        _result.Text = "Reading the columns…";
        try
        {
            List<JiraColumn> cols;
            string what;
            if (link.Board is { } board) { var b = await jira.BoardColumnsAsync(board); cols = b.Columns; what = $"board “{b.Name}”"; }
            else { cols = await jira.ProjectStatusesAsync(link.Project!); what = $"project {link.Project}"; }
            _columns.Items.Clear();
            foreach (var c in cols) _columns.Items.Add(c);
            _columns.Enabled = cols.Count > 0;
            if (string.IsNullOrWhiteSpace(_name.Text) || _name.Text.StartsWith("Feed ") || _name.Text == "New tickets") _name.Text = link.Project ?? what;
            _result.Text = cols.Count > 0 ? $"Pick a column of the {what} (for example To Do)." : $"The {what} has no columns.";
            if (cols.Count > 0) _columns.DroppedDown = true;
        }
        catch (Exception ex) { _result.Text = ex.Message; }
    }

    private async Task TestAsync()
    {
        StoreFeed();
        if (string.IsNullOrWhiteSpace(_jql.Text)) { _result.Text = "Fill in a search first (or paste a link)."; return; }
        using var jira = NewJira();
        if (jira == null) return;
        _result.Text = "Searching…";
        try
        {
            var issues = await jira.SearchAsync(_jql.Text.Trim(), 100);
            _result.Text = issues.Count == 0 ? "No tickets right now – new ones will come in when they appear."
                : $"{issues.Count}{(issues.Count == 100 ? "+" : "")} ticket(s), e.g.:\n" + string.Join("\n", issues.Take(3).Select(i => $"{i.Key} {i.Summary}"));
        }
        catch (Exception ex) { _result.Text = ex.Message; }
    }

    private void Save()
    {
        StoreFeed();
        var server = _server.Text.Trim().TrimEnd('/');
        if (server.Length > 0 && !Uri.TryCreate(server, UriKind.Absolute, out _)) { _result.Text = "The server should be an address like https://jira.example.com."; return; }
        Result = new JiraSettings
        {
            Server = server, Email = _email.Text.Trim(), Token = _token.Text.Trim(), IntervalMinutes = (int)_interval.Value,
            Feeds = _working.Where(f => !string.IsNullOrWhiteSpace(f.Jql)).ToList(),
        };
        DialogResult = DialogResult.OK;
        Close();
    }
}

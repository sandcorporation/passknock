// 비밀번호 칸이 든 문서의 주소를 앱의 도움 없이 UIA 로 읽을 수 있는지 잰다.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Interop.UIAutomationClient;

/// <summary>비밀번호 칸 하나에서 위로 올라가며 본 것.</summary>
internal sealed class Reading
{
    public string Field { get; set; } = "";
    /// <summary>읽는 방법: 가장 가까운 문서(ControlType=Document) 요소의 ValuePattern.Value.</summary>
    public string? Url { get; set; }
    public List<Dictionary<string, string>> Ancestors { get; set; } = new();
    /// <summary>읽은 뒤에 대조한 앱의 기록.</summary>
    public string? Href { get; set; }
}

internal sealed class UrlTrial
{
    public string App { get; set; } = "";
    public string Case { get; set; } = "";
    public int Rep { get; set; }
    public bool Measured { get; set; }
    public string Reason { get; set; } = "";
    public long Ms { get; set; }
    public int Attempts { get; set; }
    public List<Reading> Readings { get; set; } = new();
    public List<Dictionary<string, object?>> Timeline { get; set; } = new();
    public string? OldUrl { get; set; }
    public string? NewUrl { get; set; }
    public long? NewMs { get; set; }

    public void Fail(string reason) => Reason = reason;
}

internal static partial class Program
{
    private const int UrlReps = 5, DocumentType = 50030;

    private static readonly (string Name, int Id)[] Properties =
    {
        ("ControlType", 30003), ("LocalizedControlType", 30004), ("Name", 30005), ("IsKeyboardFocusable", 30009),
        ("AutomationId", 30011), ("ClassName", 30012), ("HelpText", 30013), ("NativeWindowHandle", 30020),
        ("ItemType", 30021), ("FrameworkId", 30024), ("ItemStatus", 30026), ("IsTextPatternAvailable", 30040),
        ("IsValuePatternAvailable", 30043), ("Value", 30045), ("ValueIsReadOnly", 30046),
        ("LegacyName", 30092), ("LegacyValue", 30093), ("LegacyDescription", 30094), ("LegacyRole", 30095),
        ("LegacyState", 30096), ("AriaRole", 30101), ("AriaProperties", 30102), ("ProviderDescription", 30107),
        ("LandmarkType", 30157), ("FullDescription", 30159),
    };

    private static readonly List<UrlTrial> UrlTrials = new();

    private static int RunUrl(AppSpec spec)
    {
        const int port = 18321;
        using var server = Serve(port);
        var file = new Uri(Path.Combine(root, "url", "page.html")).AbsoluteUri;
        var outer = new Uri(Path.Combine(root, "url", "outer.html")).AbsoluteUri;
        var local = $"http://localhost:{port}/page.html";

        var runs = new List<(string Case, int Rep, string Url, int Fields)>();
        for (var rep = 1; rep <= UrlReps; rep++)
        {
            runs.Add(("가", rep, $"{file}?case=a#part", 1));
            runs.Add(("나", rep, $"{local}?case=b#part", 1));
            runs.Add(("다", rep, $"{outer}?inner={Uri.EscapeDataString($"{local}?case=c#part")}#part", 2));
        }
        runs.Add(("속이기 1", 1, $"{local}?spoof=1", 1));
        runs.Add(("속이기 2 (id=RootWebArea)", 1, $"{local}?spoof=2", 1));
        runs.Add(("옮겨 간 직후", 1, $"{file}?go={Uri.EscapeDataString($"{local}?case=moved")}", 1));
        // 첫 실행 뒤에 더한 것. 앞의 것은 다시 재지 않고 이것만 돈다.
        if (part == "URL2")
        {
            runs.Clear();
            runs.Add(("속이기 3 (contenteditable)", 1, $"{local}?spoof=3", 1));
            runs.Add(("속이기 4 (contenteditable+aria-readonly)", 1, $"{local}?spoof=4", 1));
        }

        foreach (var (name, rep, url, count) in runs)
        {
            var trial = new UrlTrial { App = spec.Name, Case = name, Rep = rep };
            var run = new Trial();
            var launched = spec with { Environment = new() { ["FILL_URL"] = url } };
            Attempt(launched, run, app =>
            {
                if (name == "옮겨 간 직후") Navigate(app, trial);
                else ReadUrls(app, trial, count);
            });
            if (!trial.Measured && trial.Reason == "") trial.Reason = run.Reason;
            UrlTrials.Add(trial);
            Console.WriteLine($"{trial.App} {trial.Case} #{trial.Rep}: "
                + (trial.Measured
                    ? string.Join(" ", trial.Readings.Select(r => $"{r.Field}: '{r.Url}' (앱 '{r.Href}')")) + $" {trial.Ms}ms"
                    : "판정 못 함 " + trial.Reason));
            File.WriteAllText(Path.Combine(output, "results.json"),
                JsonSerializer.Serialize(new { environment = Environment_, part, runtime, url = UrlTrials }, Json));
        }
        return UrlTrials.Count(t => t.Measured) * 2 >= UrlTrials.Count ? 0 : 1;
    }

    private static HttpListener Serve(int port)
    {
        var listener = new HttpListener();
        listener.Prefixes.Add($"http://localhost:{port}/");
        listener.Start();
        _ = Task.Run(async () =>
        {
            while (listener.IsListening)
            {
                HttpListenerContext context;
                try { context = await listener.GetContextAsync(); }
                catch (Exception) { return; }
                var page = File.ReadAllBytes(Path.Combine(root, "url", "page.html"));
                var found = context.Request.Url!.AbsolutePath == "/page.html";
                context.Response.StatusCode = found ? 200 : 404;
                context.Response.ContentType = "text/html; charset=utf-8";
                context.Response.Close(found ? page : Array.Empty<byte>(), false);
            }
        });
        return listener;
    }

    private static List<IUIAutomationElement> Passwords(IntPtr window)
    {
        var condition = Uia.Automation.CreatePropertyCondition(30019 /* IsPassword */, true);
        var found = Uia.Automation.ElementFromHandle(window).FindAll(TreeScope.TreeScope_Descendants, condition);
        return Enumerable.Range(0, found.Length).Select(found.GetElement).ToList();
    }

    private static IUIAutomationElement? NearestDocument(IUIAutomationElement element)
    {
        var walker = Uia.Automation.RawViewWalker;
        for (var at = walker.GetParentElement(element); at != null; at = walker.GetParentElement(at))
            if (at.CurrentControlType == DocumentType)
                return at;
        return null;
    }

    private static string? DocumentValue(IUIAutomationElement? document) => document == null ? null : Uia.Value(document);

    private static List<Dictionary<string, string>> Ancestors(IUIAutomationElement element, IntPtr window)
    {
        var walker = Uia.Automation.RawViewWalker;
        var chain = new List<Dictionary<string, string>>();
        for (var at = walker.GetParentElement(element); at != null; at = walker.GetParentElement(at))
        {
            var seen = new Dictionary<string, string>();
            foreach (var (name, id) in Properties)
            {
                try
                {
                    var value = at.GetCurrentPropertyValue(id);
                    var text = value as string ?? (value is bool or int or double ? value.ToString()! : "");
                    if (text != "") seen[name] = text;
                }
                catch (Exception e) { seen[name] = "오류 " + Uia.Error(e); }
            }
            chain.Add(seen);
            if (at.CurrentNativeWindowHandle == window) break;
        }
        return chain;
    }

    private static void ReadUrls(TestApp app, UrlTrial trial, int count)
    {
        var watch = Stopwatch.StartNew();
        List<(IUIAutomationElement Field, IUIAutomationElement? Document, string? Url)> read = new();
        Wait.Until(() =>
        {
            trial.Attempts++;
            try
            {
                read = Passwords(app.Window).Select(field =>
                {
                    var document = NearestDocument(field);
                    return (field, document, DocumentValue(document));
                }).ToList();
            }
            catch (Exception e)
            {
                trial.Reason = "읽기 " + Uia.Error(e);
                return false;
            }
            return read.Count >= count && read.All(r => !string.IsNullOrEmpty(r.Url));
        }, 10000);
        trial.Ms = watch.ElapsedMilliseconds;
        if (read.Count < count)
        {
            trial.Fail($"10초 안에 비밀번호 칸 {count}개를 못 찾음 ({read.Count}개) {trial.Reason}");
            return;
        }
        trial.Readings = read.Select(r => new Reading
        {
            Field = r.Field.CurrentName,
            Url = r.Url,
            Ancestors = Ancestors(r.Field, app.Window),
        }).ToList();
        // 여기부터 앱의 기록과 대조한다.
        var main = (string?)app.Last("ready")?["href"];
        var frame = (string?)app.Last("frame")?["href"];
        foreach (var reading in trial.Readings)
            reading.Href = trial.Case == "다" && reading.Field != "Outer password" ? frame : main;
        trial.Reason = "";
        trial.Measured = true;
    }

    private static void Navigate(TestApp app, UrlTrial trial)
    {
        IUIAutomationElement? held = null;
        Wait.Until(() =>
        {
            var field = Passwords(app.Window).FirstOrDefault();
            held = field == null ? null : NearestDocument(field);
            return !string.IsNullOrEmpty(DocumentValue(held)) && Uia.Button(app.Window, "Go") != null;
        }, 10000);
        var button = Uia.Button(app.Window, "Go");
        trial.OldUrl = DocumentValue(held);
        if (button == null || string.IsNullOrEmpty(trial.OldUrl))
        {
            trial.Fail("옮기기 전의 주소나 단추를 못 읽음");
            return;
        }

        static string? Try(Func<string?> read)
        {
            try { return read(); }
            catch (Exception e) { return "오류 " + Uia.Error(e); }
        }

        var readies = app.All("ready").Count;
        var watch = Stopwatch.StartNew();
        Uia.Invoke(button);
        var invoked = watch.ElapsedMilliseconds;
        (string?, string?) last = ("처음", null);
        // 옮겨 간 직후부터 쉬지 않고 읽는다. 새 문서의 주소가 나오고 앱도 새 주소를 적으면 끝.
        while (watch.ElapsedMilliseconds < 5000)
        {
            var at = watch.ElapsedMilliseconds;
            var fresh = Try(() => Passwords(app.Window).FirstOrDefault() is { } field ? DocumentValue(NearestDocument(field)) : null);
            var kept = Try(() => DocumentValue(held));
            if ((fresh, kept) != last)
            {
                trial.Timeline.Add(new() { ["ms"] = at, ["fresh"] = fresh, ["held"] = kept });
                last = (fresh, kept);
            }
            if (trial.NewMs == null && fresh != null && fresh != trial.OldUrl && fresh.StartsWith("http")) trial.NewMs = at;
            if (trial.NewMs != null && app.All("ready").Count > readies) break;
            Thread.Sleep(5); // 다시 읽는 간격
        }
        trial.NewUrl = app.All("ready").Count > readies ? (string?)app.Last("ready")!["href"] : null;
        trial.Timeline.Add(new() { ["ms"] = invoked, ["fresh"] = "(Invoke 돌아옴)", ["held"] = null });
        if (trial.NewUrl == null) trial.Fail("5초 안에 새 페이지가 뜨지 않음");
        else trial.Measured = true;
    }
}

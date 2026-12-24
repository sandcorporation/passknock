// PC 앱의 로그인 창에 값이 들어가는지 재는 버리는 도구. 인자: <이 폴더> <결과 폴더> <시험 앱 exe>
// 종료 코드는 시험 자체가 돌지 못했을 때만 1. 앱이 값을 거부한 것은 결과다.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Interop.UIAutomationClient;
using Drawing = System.Drawing;
using Forms = System.Windows.Forms;

internal enum Outcome { Ok, App, Runner, Unknown }

internal sealed class Trial
{
    public string App { get; set; } = "";
    public string Method { get; set; } = "";
    public int Rep { get; set; }
    public Outcome Outcome { get; set; } = Outcome.Unknown;
    public string Reason { get; set; } = "";
    public string Runtime { get; set; } = "";
    public string Privilege { get; set; } = "";
    public string KeyboardLayout { get; set; } = "";
    public long? FoundMs { get; set; }
    public int FindAttempts { get; set; }
    public string Submit { get; set; } = "";
    /// <summary>방법 A 에서 시험 앱이 앞 창이 된 첫 단계. 끝까지 안 나왔으면 "".</summary>
    public string? FrontAt { get; set; }
    public Dictionary<string, string>? ReadBack { get; set; }
    public Dictionary<string, string> Expected { get; set; } = new();
    public JsonNode? Received { get; set; }
    public List<string> Notes { get; set; } = new();

    public Trial Fail(Outcome outcome, string reason)
    {
        Outcome = outcome;
        Reason = reason;
        return this;
    }
}

internal static class Program
{
    private const int Reps = 3;
    private const string Flag = "--force-renderer-accessibility";
    private static readonly List<Trial> Trials = new();
    private static readonly JsonSerializerOptions Json = new()
    {
        WriteIndented = true,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() },
    };

    private static string root = "";
    private static string output = "";
    private static TestApp cover = null!;
    private static string appsExe = "";

    [STAThread]
    private static int Main(string[] args)
    {
        root = Path.GetFullPath(args[0]);
        output = Directory.CreateDirectory(args[1]).FullName;
        var apps = Path.GetFullPath(args[2]);
        Win32.SetProcessDpiAwarenessContext(new IntPtr(-4));
        // UIA 는 MTA 스레드에서 부른다.
        return Task.Run(() => Run(apps)).Result;
    }

    private static AppSpec Electron(string name, string package, params string[] extra) => new(
        name,
        Path.Combine(root, "node_modules", package, "dist", "electron.exe"),
        extra.Append(Path.Combine(root, "electron")).ToArray());

    private static int Run(string apps)
    {
        var screen = Forms.Screen.PrimaryScreen!.Bounds;
        var environment = new List<string>
        {
            $"OS: {RuntimeInformation.OSDescription}, 이미지 {Environment.GetEnvironmentVariable("ImageOS")} "
                + Environment.GetEnvironmentVariable("ImageVersion"),
            $"도구 권한: {Win32.Privilege(Environment.ProcessId)}",
            $"세션 {Process.GetCurrentProcess().SessionId}, 대화형 {Environment.UserInteractive}, "
                + $"화면 {screen.Width}x{screen.Height}, 화면 낭독기 표시 {Win32.ScreenReaderFlag()}",
        };
        // 러너는 아무 프로그램이나 앞으로 나올 수 있게 돼 있을 수 있다. 사용자 PC 의 윈도우 기본값으로 맞춘다.
        var before = Win32.ForegroundLockTimeout();
        var changed = Win32.SetForegroundLockTimeout(200000);
        environment.Add($"전경 잠금 시간: 러너 값 {before}ms → 시험 값 {Win32.ForegroundLockTimeout()}ms (설정 {changed})");

        appsExe = apps;
        using var coverApp = new TestApp(new AppSpec("cover", apps, new[] { "cover" }), root);
        if (!coverApp.WaitReady(30000)) throw new InvalidOperationException("가림 창이 뜨지 않음 " + coverApp.Errors);
        cover = coverApp;

        var electron = Electron("Electron", "electron");
        var webview = new AppSpec("WebView2", apps, new[] { "webview2" });
        Measure(new AppSpec("WinForms", apps, new[] { "winforms" }), environment);
        Measure(electron, environment);
        Measure(webview, environment);
        Measure(new AppSpec("WPF", apps, new[] { "wpf" }), environment);
        Measure(new AppSpec("Qt", "python", new[] { Path.Combine(root, "qt", "app.py") }), environment);

        // 되면 더 오래된 메이저 하나를 참고로, 안 되면 접근성을 억지로 켠 것을 참고로 잰다.
        if (Succeeded("Electron", "A") > 0 || Succeeded("Electron", "B") > 0)
            Measure(Electron("Electron 33 (참고)", "electron-old"), environment);
        if (Succeeded("Electron", "A") < Reps || Succeeded("Electron", "B") < Reps)
            Measure(Electron($"Electron {Flag} (참고)", "electron", Flag), environment);
        if (Succeeded("WebView2", "A") < Reps || Succeeded("WebView2", "B") < Reps)
            Measure(webview with
            {
                Name = $"WebView2 {Flag} (참고)",
                Environment = new() { ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = Flag },
            }, environment);

        Measure(new AppSpec("WinForms", apps, new[] { "winforms" }), environment, Hangul);
        Measure(electron, environment, Hangul);
        Measure(webview, environment, Hangul);

        // 한 번씩 빠지는 입력을 보려고 방법 B 를 더 돌린다.
        Measure(electron, environment, Repeat);
        Measure(webview, environment, Repeat);

        var controls = Trials.Any(t => t.App is "WinForms" or "WPF" && t.Method != "빈 제출" && t.Outcome == Outcome.Ok);
        var targetsRan = new[] { "Electron", "WebView2" }.All(name =>
            Trials.Any(t => t.App == name && t.Outcome is Outcome.Ok or Outcome.App));
        if (!controls) Console.Error.WriteLine("대조 앱이 한 번도 안 됐다: 도구나 러너를 의심한다");
        if (!targetsRan) Console.Error.WriteLine("Electron 이나 WebView2 를 한 번도 재지 못했다");
        return controls && targetsRan ? 0 : 1;
    }

    private static int Succeeded(string app, string method) =>
        Trials.Count(t => t.App == app && t.Method == method && t.Outcome == Outcome.Ok);

    private const string Hangul = "B(한글 상태)";
    private const string Repeat = "B(더 10번)";

    private static void Measure(AppSpec spec, List<string> environment, string? only = null)
    {
        var runs = new List<(string Method, int Rep)>();
        if (only == null) runs.Add(("빈 제출", 1));
        foreach (var method in only == null ? new[] { "A", "B" } : new[] { only })
            for (var rep = 1; rep <= (method == Repeat ? 10 : Reps); rep++)
                runs.Add((method, rep));

        var launchFailures = 0;
        foreach (var (method, rep) in runs)
        {
            var trial = new Trial { App = spec.Name, Method = method, Rep = rep };
            if (launchFailures >= 2) trial.Fail(Outcome.Runner, "앞의 두 번이 뜨지 않아 건너뜀");
            else Attempt(spec, trial);
            if (trial.Reason.StartsWith("앱이 뜨지 않음")) launchFailures++;
            Trials.Add(trial);
            Console.WriteLine($"{trial.App} {trial.Method} #{trial.Rep}: {trial.Outcome} {trial.Reason}");
            Write(environment);
        }
    }

    private static void Attempt(AppSpec spec, Trial trial)
    {
        TestApp? app = null;
        try
        {
            app = new TestApp(spec, root);
            var running = app;
            var work = Task.Run(() => Try(running, trial));
            if (!work.Wait(60000)) trial.Fail(Outcome.Unknown, "60초 안에 끝나지 않음");
        }
        catch (Exception e)
        {
            var inner = e is AggregateException a ? a.InnerException! : e;
            trial.Fail(Outcome.Unknown, $"도구 오류 {Uia.Error(inner)} {inner.Message}");
        }
        finally
        {
            app?.Dispose();
        }
    }

    private static void Try(TestApp app, Trial trial)
    {
        if (!app.WaitReady(30000))
        {
            trial.Fail(Outcome.Runner, $"앱이 뜨지 않음 ({app.Exit}) {app.Errors.Trim()}");
            return;
        }
        trial.Runtime = app.Runtime;
        trial.Privilege = Win32.Privilege(app.Pid);
        trial.KeyboardLayout = Win32.KeyboardLayoutOf(app.Window);

        var front = trial.Method == "A" ? cover.Window : app.Window;
        var attempt = Win32.BringToFront(front);
        if (attempt > 0 && trial.Method != "A") trial.Notes.Add($"앱 창 앞으로 꺼내기 {attempt}번째 시도에 됨");
        if (attempt < 0)
        {
            trial.Fail(Outcome.Runner, $"창을 앞으로 꺼내지 못함 (앞 창 class={Win32.ClassOf(Win32.GetForegroundWindow())})");
            Screenshot(trial);
            return;
        }

        if (trial.Method == "A")
        {
            // 사용자가 다른 창에서 막 글자를 친 상태를 만든다.
            var typed = (int?)cover.Last("live")?["id"] ?? 0;
            using (var typing = Process.Start(new ProcessStartInfo(appsExe, "type") { UseShellExecute = false })!)
                typing.WaitForExit(5000);
            if (!cover.WaitLive("id", typed + 1, 2000))
            {
                trial.Fail(Outcome.Runner, "가림 창에 글자가 안 들어감");
                return;
            }
            trial.FrontAt = "";
            CheckFront(app, trial, "넣기 전");
        }

        var fields = FindFields(app, trial);
        if (fields == null)
        {
            trial.Fail(Outcome.App, "15초 안에 비밀번호 칸(IsPassword)과 아이디 칸을 못 찾음");
            File.WriteAllText(Path.Combine(output, $"tree-{Slug(trial)}.txt"), Uia.Dump(app.Window));
            Screenshot(trial);
            return;
        }
        if (trial.Rep == 1 && trial.Method == "A")
            File.WriteAllText(Path.Combine(output, $"tree-{Slug(trial)}.txt"), Uia.Dump(app.Window));

        if (trial.Method == "A") CheckFront(app, trial, "칸 찾기");
        var id = trial.Method == "빈 제출" ? "" : Secret(12);
        var password = trial.Method == "빈 제출" ? "" : Secret(16);
        trial.Expected = new() { ["id"] = id, ["pw"] = password };

        if (trial.Method == "A") SetValues(app, trial, fields, id, password);
        else if (trial.Method == Hangul && !SwitchToHangul(app, trial, fields)) { Screenshot(trial); return; }
        if (trial.Method is "B" or Hangul or Repeat && !TypeValues(app, trial, fields, id, password)) { Screenshot(trial); return; }

        if (password.Length > 0) trial.ReadBack = Uia.ReadBack(fields.Password, password);
        if (trial.Method == "A") CheckFront(app, trial, "되읽기");
        if (trial.Rep == 1) Screenshot(trial);
        SubmitForm(app, trial, fields);
        Judge(app, trial, id, password);
        if (trial.Outcome != Outcome.Ok) Screenshot(trial);
    }

    private static Uia.Fields? FindFields(TestApp app, Trial trial)
    {
        Uia.Fields? fields = null;
        var watch = Stopwatch.StartNew();
        Wait.Until(() =>
        {
            trial.FindAttempts++;
            try { fields = Uia.Find(app.Window); }
            catch (COMException e) { trial.Notes.Add("조회 " + Uia.Error(e)); }
            return fields != null;
        }, 15000);
        if (fields != null) trial.FoundMs = watch.ElapsedMilliseconds;
        return fields;
    }

    private static void SetValues(TestApp app, Trial trial, Uia.Fields fields, string id, string password)
    {
        foreach (var (name, element, value) in new[] { ("id", fields.Id, id), ("pw", fields.Password, password) })
        {
            try { Uia.SetValue(element, value); }
            catch (Exception e) { trial.Notes.Add($"SetValue({name}) {Uia.Error(e)} {e.Message}"); }
            // 앱이 알리는 글자 수로 다음 동작의 때만 잡는다. 안 와도 제출해서 무엇을 받았는지 본다.
            if (!app.WaitLive(name, value.Length, 2000))
                trial.Notes.Add($"SetValue({name}) 뒤 2초 안에 앱 상태의 글자 수가 맞지 않음");
            CheckFront(app, trial, $"SetValue({name})");
        }
    }

    private static void CheckFront(TestApp app, Trial trial, string step)
    {
        if (trial.FrontAt == "" && Win32.GetForegroundWindow() == app.Window) trial.FrontAt = step;
    }

    /// <summary>한국어 입력기를 한글 상태로 만들고, 두벌식 r·k 가 한글이 되는지 확인한 뒤 칸을 비운다.</summary>
    private static bool SwitchToHangul(TestApp app, Trial trial, Uia.Fields fields)
    {
        if (!Focus(trial, fields.Id) || Win32.GetForegroundWindow() != app.Window)
        {
            trial.Fail(Outcome.Unknown, "아이디 칸에 포커스를 못 줌");
            return false;
        }
        Win32.RequestKorean(app.Window);
        if (!Wait.Until(() => Win32.KeyboardLayoutOf(app.Window).EndsWith("0412"), 3000))
        {
            trial.Fail(Outcome.Runner, "한국어 자판으로 바뀌지 않음 " + Win32.KeyboardLayoutOf(app.Window));
            return false;
        }
        trial.KeyboardLayout = Win32.KeyboardLayoutOf(app.Window);
        bool Probe()
        {
            Win32.Press(0x52);
            Win32.Press(0x4B);
            var hangul = Wait.Until(() => Uia.Value(fields.Id).Any(c => c is >= '\u1100' and <= '\uD7A3'), 1000);
            var seen = Uia.Value(fields.Id);
            Win32.Chord(0x11, 0x41);
            Win32.Press(0x08);
            var cleared = Wait.Until(() => Uia.Value(fields.Id) == "", 1000);
            trial.Notes.Add($"r·k 를 눌러 '{seen}'" + (cleared ? "" : ", 칸이 안 비워짐"));
            return hangul && cleared;
        }
        if (Probe()) return true;
        Win32.Press(0x15); // 한/영
        if (Probe()) return true;
        trial.Notes.Add(Win32.ForceHangul(app.Window));
        if (Probe()) return true;
        trial.Fail(Outcome.Runner, "한글 상태를 만들지 못함");
        return false;
    }

    private static bool Focus(Trial trial, IUIAutomationElement element)
    {
        try { element.SetFocus(); }
        catch (Exception e) { trial.Notes.Add("SetFocus " + Uia.Error(e)); }
        if (Wait.Until(() => Uia.HasFocus(element), 2000)) return true;
        var (x, y) = Uia.Center(element);
        trial.Notes.Add($"SetFocus 로 포커스가 안 가 칸을 눌렀음 (그때 포커스: {Uia.Focused()})");
        Win32.Click(x, y);
        return Wait.Until(() => Uia.HasFocus(element), 2000);
    }

    private static bool TypeValues(TestApp app, Trial trial, Uia.Fields fields, string id, string password)
    {
        foreach (var (name, element, value) in new[] { ("id", fields.Id, id), ("pw", fields.Password, password) })
        {
            if (!Focus(trial, element))
            {
                trial.Fail(Outcome.Unknown, $"{name} 칸에 포커스를 못 줌 (포커스: {Uia.Focused()}), 보내지 않음");
                return false;
            }
            if (Win32.GetForegroundWindow() != app.Window)
            {
                trial.Fail(Outcome.Runner, "보내기 직전 앞 창이 앱이 아니어서 보내지 않음");
                return false;
            }
            Win32.Type(value);
            if (!app.WaitLive(name, value.Length, 3000))
                trial.Notes.Add($"{name} 입력 뒤 3초 안에 앱 상태의 글자 수가 맞지 않음");
            if (Win32.GetForegroundWindow() != app.Window)
            {
                trial.Fail(Outcome.Unknown, "입력하는 동안 앞 창이 바뀜");
                return false;
            }
        }
        return true;
    }

    private static void SubmitForm(TestApp app, Trial trial, Uia.Fields fields)
    {
        bool Submitted() => Wait.Until(() => app.Last("submit") != null, 3000);

        if (fields.Button == null) trial.Notes.Add("단추를 못 찾음");
        else
        {
            try
            {
                if (!Uia.Invoke(fields.Button)) trial.Notes.Add("단추에 InvokePattern 없음");
                else if (Submitted()) trial.Submit = "Invoke";
            }
            catch (Exception e) { trial.Notes.Add("Invoke " + Uia.Error(e)); }
        }
        if (trial.Method == "A") CheckFront(app, trial, "Invoke");
        if (trial.Submit != "") return;

        if (Win32.BringToFront(app.Window) < 0 || !Focus(trial, fields.Password) || Win32.GetForegroundWindow() != app.Window)
        {
            trial.Submit = "Enter 못 보냄";
            return;
        }
        Win32.Press(0x0D);
        trial.Submit = Submitted() ? "Enter" : "제출 안 됨";
    }

    private static void Judge(TestApp app, Trial trial, string id, string password)
    {
        var received = app.Last("submit");
        if (received == null)
        {
            trial.Fail(trial.Submit == "Enter 못 보냄" ? Outcome.Runner : Outcome.App, "앱이 제출을 받지 못함 " + trial.Submit);
            return;
        }
        trial.Received = received;
        string Compare(string source, string key, string expected)
        {
            var value = (string)received[source]![key]!;
            return value == expected ? "일치" : value.Length == 0 ? "빈 값" : $"다름(길이 {value.Length}/{expected.Length})";
        }
        var state = (Id: Compare("state", "id", id), Pw: Compare("state", "pw", password));
        var dom = (Id: Compare("dom", "id", id), Pw: Compare("dom", "pw", password));
        if (state is ("일치", "일치")) trial.Outcome = Outcome.Ok;
        else if (received["keys"] is { } keys)
            trial.Fail(Outcome.App, $"받은 값이 다름: 상태 id={state.Id} pw={state.Pw}, DOM id={dom.Id} pw={dom.Pw}, "
                + $"화면이 받은 keydown id={keys["id"]}/{id.Length} pw={keys["pw"]}/{password.Length} 그 밖={keys["other"]}");
        else trial.Fail(Outcome.App, $"받은 값이 다름: 상태 id={state.Id} pw={state.Pw}, DOM id={dom.Id} pw={dom.Pw}");
    }

    private static string Secret(int length)
    {
        const string upper = "ABCDEFGHJKLMNPQRSTUVWXYZ", lower = "abcdefghijkmnpqrstuvwxyz", digits = "23456789";
        const string symbols = "!@#$%&\"\\^*()_+-={}[]|;:'<>,.?/~`";
        var all = upper + lower + digits + symbols;
        // 과제의 기호는 반드시 넣고 나머지를 섞는다.
        var chars = new List<char>();
        foreach (var set in new[] { upper, lower, digits }) chars.Add(set[RandomNumberGenerator.GetInt32(set.Length)]);
        chars.AddRange("\"\\%&");
        chars.Add("!@#$"[RandomNumberGenerator.GetInt32(4)]);
        while (chars.Count < length) chars.Add(all[RandomNumberGenerator.GetInt32(all.Length)]);
        var array = chars.ToArray();
        RandomNumberGenerator.Shuffle<char>(array);
        return new string(array);
    }

    private static string Slug(Trial trial) =>
        new string($"{trial.App}-{trial.Method}-{trial.Rep}".Select(c => char.IsAsciiLetterOrDigit(c) ? c : '-').ToArray());

    private static void Screenshot(Trial trial)
    {
        try
        {
            var bounds = Forms.Screen.PrimaryScreen!.Bounds;
            using var image = new Drawing.Bitmap(bounds.Width, bounds.Height);
            using (var graphics = Drawing.Graphics.FromImage(image))
                graphics.CopyFromScreen(bounds.Location, Drawing.Point.Empty, bounds.Size);
            image.Save(Path.Combine(output, $"screen-{Slug(trial)}.png"), Drawing.Imaging.ImageFormat.Png);
        }
        catch (Exception e)
        {
            trial.Notes.Add("화면 사진 " + Uia.Error(e));
        }
    }

    private static void Write(List<string> environment)
    {
        File.WriteAllText(Path.Combine(output, "results.json"), JsonSerializer.Serialize(new { environment, trials = Trials }, Json));

        var text = new StringBuilder("## 환경\n\n");
        foreach (var line in environment) text.AppendLine("- " + line);
        foreach (var group in Trials.GroupBy(t => t.App))
        {
            var first = group.FirstOrDefault(t => t.Runtime != "");
            text.AppendLine($"- {group.Key}: {first?.Runtime ?? "뜨지 않음"}, 앱 권한 {first?.Privilege}, 자판 {first?.KeyboardLayout}");
        }

        text.AppendLine("\n## 결과\n");
        text.AppendLine("| 앱 | 방법 | 성공 | 앱 거부 / 러너 / 판정 못 함 | 비밀번호 칸을 찾기까지 ms (조회 수) | 제출 | 비밀번호 되읽기 | 앞으로 나옴 | 까닭·비고 |");
        text.AppendLine("|---|---|---|---|---|---|---|---|---|");
        foreach (var group in Trials.GroupBy(t => (t.App, t.Method)))
        {
            var t = group.ToList();
            string Join(IEnumerable<string> values) => Cell(string.Join("<br>", values.Where(v => v != "").Distinct()));
            var readBack = t.Where(x => x.ReadBack != null && x.Outcome == Outcome.Ok)
                .Select(x => string.Join(", ", x.ReadBack!.Select(p => $"{p.Key}: {p.Value}")));
            text.AppendLine($"| {group.Key.App} | {group.Key.Method} | {t.Count(x => x.Outcome == Outcome.Ok)}/{t.Count} "
                + $"| {t.Count(x => x.Outcome == Outcome.App)} / {t.Count(x => x.Outcome == Outcome.Runner)} / {t.Count(x => x.Outcome == Outcome.Unknown)} "
                + $"| {string.Join(", ", t.Select(x => x.FoundMs is { } ms ? $"{ms} ({x.FindAttempts})" : "-"))} "
                + $"| {Join(t.Select(x => x.Submit))} | {Join(readBack)} "
                + $"| {(group.Key.Method == "A" ? $"{t.Count(x => !string.IsNullOrEmpty(x.FrontAt))}/{t.Count} {Join(t.Select(x => x.FrontAt ?? ""))}" : "")} "
                + $"| {Join(t.Select(x => x.Reason).Concat(t.SelectMany(x => x.Notes)))} |");
        }
        File.WriteAllText(Path.Combine(output, "summary.md"), text.ToString());
    }

    private static string Cell(string value) => value.Replace("|", "\\|").Replace("\r", "").Replace("\n", " ");
}

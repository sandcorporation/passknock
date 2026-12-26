// PC 앱 로그인 칸에 값이 제대로 들어갔는지 바깥에서 알 수 있는지 재는 버리는 도구.
// 인자: <이 폴더> <결과 폴더> <시험 앱 exe> <앱> <몫: A|B|URL>
// 종료 코드는 시험 자체가 돌지 못했을 때만 1. 잘못 가린 것은 결과다.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.Tasks;

internal sealed class FieldResult
{
    public string Field { get; set; } = "";
    public string Step { get; set; } = "넣기";
    /// <summary>판단하는 코드에 준 기대값.</summary>
    public string Expected { get; set; } = "";
    /// <summary>넣으려던 값.</summary>
    public string Intended { get; set; } = "";
    /// <summary>제출로 확인한 앱의 실제 값(Electron·WebView2 는 React 상태). 확인 못 하면 null.</summary>
    public string? Actual { get; set; }
    /// <summary>실제 값을 UTF-16 단위, 코드 포인트, 보이는 글자로 센 수.</summary>
    public int[]? Counts { get; set; }
    public bool AppInFront { get; set; }
    public Judgement Judgement { get; set; } = new();
}

internal sealed class Restore
{
    public bool AppCameForward { get; set; }
    /// <summary>0 은 이미 앞, -1 은 실패.</summary>
    public int Attempt { get; set; }
    public string How { get; set; } = "";
    public bool Returned { get; set; }
    public bool TypedIntoSecond { get; set; }
    public bool TypedIntoFirst { get; set; }
}

internal sealed class Trial
{
    public string App { get; set; } = "";
    public string Part { get; set; } = "";
    /// <summary>check | special | same | restore | clear</summary>
    public string Kind { get; set; } = "";
    public string Method { get; set; } = "";
    public string Case { get; set; } = "";
    public int Rep { get; set; }
    /// <summary>끝까지 잰 시행. 아니면 「판정 못 함」.</summary>
    public bool Measured { get; set; }
    public string Reason { get; set; } = "";
    public List<string> Notes { get; set; } = new();
    public List<FieldResult> Fields { get; set; } = new();
    public Restore? Restore { get; set; }
    /// <summary>길이가 같은 다른 값: 어느 길로든 원문이 읽히는지.</summary>
    public Dictionary<string, string>? ReadBack { get; set; }

    public Trial Fail(string reason)
    {
        Measured = false;
        Reason = reason;
        return this;
    }
}

internal static partial class Program
{
    private const int CheckReps = 10, SameReps = 3, RestoreReps = 10, ClearReps = 10;
    private const ushort Tab = 0x09, Backspace = 0x08, Control = 0x11, KeyA = 0x41, Enter = 0x0D;

    private static readonly string[] Cases = { "바르게", "빈칸", "한 글자 빠짐", "한 글자 더함" };
    private static readonly (string Name, string Value)[] Specials =
    {
        ("한글 완성형", "비밀번호"),
        ("한글 NFD", "비밀번호".Normalize(NormalizationForm.FormD)),
        ("이모지 하나", "\U0001F600"),
        ("ZWJ 이모지", "\U0001F468\u200D\U0001F469\u200D\U0001F467\u200D\U0001F466"),
        ("결합 문자", "e\u0301a\u0308o\u0302"),
    };

    private static readonly JsonSerializerOptions Json = new()
    {
        WriteIndented = true,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        Converters = { new JsonStringEnumConverter() },
    };

    private static readonly List<Trial> Trials = new();
    private static readonly List<string> Environment_ = new();
    private static string root = "";
    private static string output = "";
    private static string appsExe = "";
    private static string part = "";
    private static string runtime = "";

    [STAThread]
    private static int Main(string[] args)
    {
        Win32.SetProcessDpiAwarenessContext(new IntPtr(-4));
        // 앞 창을 꾸밀 때 쓰는 도우미. 재는 프로세스가 직접 키를 보내 전경 권한을 얻지 않게 따로 띄운다.
        if (args[0] == "front") return Win32.BringToFront(new IntPtr(long.Parse(args[1]))) < 0 ? 1 : 0;

        root = Path.GetFullPath(args[0]);
        output = Directory.CreateDirectory(args[1]).FullName;
        appsExe = Path.GetFullPath(args[2]);
        part = args[4];
        var spec = Spec(args[3]);
        // UIA 는 MTA 스레드에서 부른다.
        return Task.Run(() => Run(spec)).Result;
    }

    private static AppSpec Spec(string key)
    {
        AppSpec Electron(string name, string package) => new(
            name,
            Path.Combine(root, "node_modules", package, "dist", "electron.exe"),
            new[] { Path.Combine(root, "electron") });
        return key switch
        {
            "electron" => Electron("Electron", "electron"),
            "electron33" => Electron("Electron 33 (참고)", "electron-old"),
            "webview2" => new AppSpec("WebView2", appsExe, new[] { "webview2" }),
            "winforms" => new AppSpec("WinForms", appsExe, new[] { "winforms" }),
            "wpf" => new AppSpec("WPF", appsExe, new[] { "wpf" }),
            "qt" => new AppSpec("Qt", "python", new[] { Path.Combine(root, "qt", "app.py") }),
            _ => throw new ArgumentException(key),
        };
    }

    private static int Run(AppSpec spec)
    {
        Environment_.Add($"OS: {RuntimeInformation.OSDescription}, 이미지 {Environment.GetEnvironmentVariable("ImageOS")} "
            + Environment.GetEnvironmentVariable("ImageVersion"));
        Environment_.Add($"도구 권한: {Win32.Privilege(Environment.ProcessId)}");
        // 러너는 아무 프로그램이나 앞으로 나올 수 있게 돼 있을 수 있다. 사용자 PC 의 윈도우 기본값으로 맞춘다.
        var before = Win32.ForegroundLockTimeout();
        var changed = Win32.SetForegroundLockTimeout(200000);
        Environment_.Add($"전경 잠금 시간: 러너 값 {before}ms → 시험 값 {Win32.ForegroundLockTimeout()}ms (설정 {changed})");
        Environment_.Add($"판단: {Verifier.QuietMs}ms 조용하면 멎음, 한도 {Verifier.LimitMs}ms, Tab 울타리 한도 {Verifier.BarrierLimitMs}ms");

        if (part.StartsWith("URL")) return RunUrl(spec);

        var runs = new List<(string Kind, string Case, int Rep)>();
        if (part == "A")
            runs.AddRange(Enumerable.Range(1, RestoreReps).Select(rep => ("restore", "바르게", rep)));
        var checks = Cases.SelectMany(c => Enumerable.Range(1, CheckReps).Select(rep => ("check", c, rep))).ToArray();
        RandomNumberGenerator.Shuffle<(string, string, int)>(checks);
        runs.AddRange(checks);
        runs.AddRange(Specials.Select(s => ("special", s.Name, 1)));
        runs.AddRange(Enumerable.Range(1, SameReps).Select(rep => ("same", "길이 같고 한 글자 다름", rep)));
        runs.AddRange(Enumerable.Range(1, ClearReps).Select(rep => ("clear", "비우기", rep)));

        using var cover = part == "A" ? new TestApp(new AppSpec("cover", appsExe, new[] { "cover" }), root) : null;
        if (cover != null && !cover.WaitReady(30000)) throw new InvalidOperationException("앞 창이 뜨지 않음 " + cover.Errors);

        var launchFailures = 0;
        foreach (var (kind, name, rep) in runs)
        {
            var trial = new Trial { App = spec.Name, Part = part, Kind = kind, Method = part, Case = name, Rep = rep };
            if (launchFailures >= 3) trial.Fail("앱이 세 번 뜨지 않아 건너뜀");
            else
                Attempt(spec, trial, app =>
                {
                    switch (trial.Kind)
                    {
                        case "restore": RestoreTrial(app, cover!, trial); break;
                        case "clear": ClearTrial(app, trial); break;
                        default: InsertTrial(app, trial); break;
                    }
                });
            if (trial.Reason.StartsWith("앱이 뜨지 않음")) launchFailures++;
            Trials.Add(trial);
            Console.WriteLine($"{trial.App} {trial.Method} {trial.Kind} {trial.Case} #{trial.Rep}: "
                + (trial.Measured
                    ? string.Join(" ", trial.Fields.Select(f => $"{f.Step}.{f.Field}={f.Judgement.Verdict}/{f.Judgement.Ms}ms"))
                    : "판정 못 함 " + trial.Reason));
            Write();
        }
        return Trials.Count(t => t.Measured) * 2 >= Trials.Count ? 0 : 1;
    }

    private static void Attempt(AppSpec spec, Trial trial, Action<TestApp> body)
    {
        TestApp? app = null;
        try
        {
            app = new TestApp(spec, root);
            var running = app;
            var work = Task.Run(() =>
            {
                if (!running.WaitReady(30000))
                {
                    trial.Fail($"앱이 뜨지 않음 ({running.Exit}) {running.Errors.Trim()}");
                    return;
                }
                if (running.Runtime != "") runtime = running.Runtime;
                body(running);
            });
            if (!work.Wait(60000)) trial.Fail("60초 안에 끝나지 않음");
        }
        catch (Exception e)
        {
            var inner = e is AggregateException a ? a.InnerException! : e;
            trial.Fail($"도구 오류 {Uia.Error(inner)} {inner.Message}");
        }
        finally
        {
            app?.Dispose();
        }
    }

    private static Uia.Fields? FindFields(TestApp app, Trial trial)
    {
        Uia.Fields? fields = null;
        Wait.Until(() =>
        {
            try { fields = Uia.Find(app.Window); }
            catch (COMException e) { trial.Notes.Add("조회 " + Uia.Error(e)); }
            return fields?.Button != null;
        }, 15000);
        if (fields?.Button == null) trial.Fail("15초 안에 아이디·비밀번호 칸과 단추를 못 찾음");
        return fields?.Button == null ? null : fields;
    }

    /// <summary>방법 B 는 앱이 앞 창이어야 키를 보낸다.</summary>
    private static bool Ready(TestApp app, Trial trial)
    {
        if (trial.Method != "B") return true;
        var attempt = Win32.BringToFront(app.Window);
        if (attempt > 0) trial.Notes.Add($"앱 창 앞으로 꺼내기 {attempt}번째 시도에 됨");
        if (attempt >= 0) return true;
        trial.Fail($"창을 앞으로 꺼내지 못함 (앞 창 class={Win32.ClassOf(Win32.GetForegroundWindow())})");
        return false;
    }

    private static bool Focus(Trial trial, Interop.UIAutomationClient.IUIAutomationElement element)
    {
        try { element.SetFocus(); }
        catch (Exception e) { trial.Notes.Add("SetFocus " + Uia.Error(e)); }
        if (Wait.Until(() => Uia.HasFocus(element), 2000)) return true;
        var (x, y) = Uia.Center(element);
        trial.Notes.Add($"SetFocus 로 포커스가 안 가 칸을 눌렀음 (그때 포커스: {Uia.Focused()})");
        Win32.Click(x, y);
        return Wait.Until(() => Uia.HasFocus(element), 2000);
    }

    /// <summary>한 칸에 넣고(비우고) 판단한다. 판단에는 기대값과 UIA 만 간다.</summary>
    private static bool Fill(TestApp app, Trial trial, Uia.Fields fields, string field, string value, string expected, string step)
    {
        var password = field == "pw";
        var element = password ? fields.Password : fields.Id;
        var next = password ? fields.Button! : fields.Password;
        var clear = step == "비우기";
        Func<bool>? barrier = null;

        if (trial.Method == "B")
        {
            if (!Focus(trial, element))
            {
                trial.Fail($"{field} 칸에 포커스를 못 줌 (포커스: {Uia.Focused()}), 보내지 않음");
                return false;
            }
            if (Win32.GetForegroundWindow() != app.Window)
            {
                trial.Fail("보내기 직전 앞 창이 앱이 아니어서 보내지 않음");
                return false;
            }
        }

        using var watch = new Watcher(element, password);
        if (watch.SubscribeError != "") trial.Notes.Add($"{field} 이벤트 등록 실패 {watch.SubscribeError}");

        if (trial.Method == "A")
        {
            try { Uia.SetValue(element, value); }
            catch (Exception e) { trial.Notes.Add($"SetValue({field}) {Uia.Error(e)} {e.Message}"); }
        }
        else
        {
            if (clear)
            {
                Win32.Chord(Control, KeyA);
                Win32.Press(Backspace);
            }
            else Win32.Type(value);
            // Tab 은 넣은 글자 뒤에 같은 입력 줄로 간다. 포커스가 다음 칸에 가면 앱이 앞의 키를 다 처리한 것이다.
            Win32.Press(Tab);
            barrier = () => Uia.HasFocus(next);
        }

        var judgement = Verifier.Judge(watch, expected, barrier);
        trial.Fields.Add(new FieldResult
        {
            Field = field,
            Step = step,
            Expected = expected,
            Intended = value,
            AppInFront = Win32.GetForegroundWindow() == app.Window,
            Judgement = judgement,
        });
        return true;
    }

    /// <summary>제출해서 앱의 실제 값을 받아 적는다. 판단을 적은 뒤에만 부른다.</summary>
    private static bool Confirm(TestApp app, Trial trial, Uia.Fields fields, string step)
    {
        var count = app.All("submit").Count;
        bool Submitted() => Wait.Until(() => app.All("submit").Count > count, 3000);
        var sent = false;
        try { sent = Uia.Invoke(fields.Button!) && Submitted(); }
        catch (Exception e) { trial.Notes.Add("Invoke " + Uia.Error(e)); }
        if (!sent && Win32.BringToFront(app.Window) >= 0 && Focus(trial, fields.Password))
        {
            Win32.Press(Enter);
            sent = Submitted();
            trial.Notes.Add(sent ? "Enter 로 제출" : "Enter 도 안 됨");
        }
        if (!sent)
        {
            trial.Fail("제출이 안 돼 앱의 실제 값을 확인 못 함");
            return false;
        }
        var state = app.Last("submit")!["state"]!;
        foreach (var result in trial.Fields.Where(f => f.Step == step))
        {
            var actual = (string)state[result.Field]!;
            result.Actual = actual;
            result.Counts = new[] { actual.Length, actual.EnumerateRunes().Count(), new StringInfo(actual).LengthInTextElements };
        }
        return true;
    }

    private static string Without(string value)
    {
        var at = RandomNumberGenerator.GetInt32(value.Length);
        return value.Remove(at, 1);
    }

    private static string With(string value) =>
        value.Insert(RandomNumberGenerator.GetInt32(value.Length + 1), Secret(8)[..1]);

    private static string Changed(string value)
    {
        var at = RandomNumberGenerator.GetInt32(value.Length);
        char other;
        do other = Secret(8)[0];
        while (other == value[at]);
        return value[..at] + other + value[(at + 1)..];
    }

    private static string Alter(string name, string value) => name switch
    {
        "빈칸" => "",
        "한 글자 빠짐" => Without(value),
        "한 글자 더함" => With(value),
        "길이 같고 한 글자 다름" => Changed(value),
        _ => value,
    };

    private static void InsertTrial(TestApp app, Trial trial)
    {
        var fields = FindFields(app, trial);
        if (fields == null || !Ready(app, trial)) return;

        var id = Secret(RandomNumberGenerator.GetInt32(8, 21));
        var password = trial.Kind == "special"
            ? Specials.First(s => s.Name == trial.Case).Value
            : Secret(RandomNumberGenerator.GetInt32(8, 33));
        // 길이 같고 다른 값과 글자 종류 시험은 아이디를 바르게 넣는다.
        var idValue = trial.Kind == "check" ? Alter(trial.Case, id) : id;
        var passwordValue = trial.Kind == "special" ? password : Alter(trial.Case, password);

        if (!Fill(app, trial, fields, "id", idValue, id, "넣기")) return;
        if (!Fill(app, trial, fields, "pw", passwordValue, password, "넣기")) return;
        if (trial.Kind == "same") trial.ReadBack = Uia.ReadBack(fields.Password, passwordValue);
        if (Confirm(app, trial, fields, "넣기")) trial.Measured = true;
    }

    private static void ClearTrial(TestApp app, Trial trial)
    {
        var fields = FindFields(app, trial);
        if (fields == null || !Ready(app, trial)) return;

        var id = Secret(RandomNumberGenerator.GetInt32(8, 21));
        var password = Secret(RandomNumberGenerator.GetInt32(8, 33));
        if (!Fill(app, trial, fields, "id", id, id, "넣기")) return;
        if (!Fill(app, trial, fields, "pw", password, password, "넣기")) return;
        if (!Confirm(app, trial, fields, "넣기")) return;
        if (!Fill(app, trial, fields, "id", "", "", "비우기")) return;
        if (!Fill(app, trial, fields, "pw", "", "", "비우기")) return;
        if (Confirm(app, trial, fields, "비우기")) trial.Measured = true;
    }

    private static int CoverLength(TestApp cover, string box) => (int?)cover.Last("live")?[box] ?? 0;

    private static void Run(string file, string arguments)
    {
        using var process = Process.Start(new ProcessStartInfo(file, arguments) { UseShellExecute = false })!;
        process.WaitForExit(10000);
    }

    private static void RestoreTrial(TestApp app, TestApp cover, Trial trial)
    {
        var fields = FindFields(app, trial);
        if (fields == null) return;

        // 사용자가 다른 창의 둘째 칸에 글을 치던 상태를 만든다.
        Run(Environment.ProcessPath!, $"front {cover.Window.ToInt64()}");
        var typed = CoverLength(cover, "second");
        Run(appsExe, "type");
        if (Win32.GetForegroundWindow() != cover.Window || !cover.WaitLive("second", typed + 1, 2000))
        {
            trial.Fail("앞 창의 둘째 칸에 커서를 두지 못함");
            return;
        }

        var previous = Win32.GetForegroundWindow();
        var id = Secret(RandomNumberGenerator.GetInt32(8, 21));
        var password = Secret(RandomNumberGenerator.GetInt32(8, 33));
        if (!Fill(app, trial, fields, "id", id, id, "넣기")) return;
        if (!Fill(app, trial, fields, "pw", password, password, "넣기")) return;
        if (!Confirm(app, trial, fields, "넣기")) return;

        var restore = new Restore { AppCameForward = Win32.GetForegroundWindow() == app.Window };
        restore.Attempt = Win32.BringToFront(previous);
        restore.How = restore.Attempt switch
        {
            0 => "이미 앞",
            1 or 2 => "SetForegroundWindow",
            3 or 4 => "ALT 누름 + SetForegroundWindow",
            5 or 6 => "ALT + AttachThreadInput + SetForegroundWindow",
            _ => "실패",
        };
        restore.Returned = Win32.GetForegroundWindow() == previous;
        var (first, second) = (CoverLength(cover, "first"), CoverLength(cover, "second"));
        Run(appsExe, "type");
        restore.TypedIntoSecond = cover.WaitLive("second", second + 1, 2000);
        restore.TypedIntoFirst = CoverLength(cover, "first") != first;
        trial.Restore = restore;
        trial.Measured = true;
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

    private static void Write() =>
        File.WriteAllText(Path.Combine(output, "results.json"),
            JsonSerializer.Serialize(new { environment = Environment_, part, runtime, trials = Trials }, Json));
}

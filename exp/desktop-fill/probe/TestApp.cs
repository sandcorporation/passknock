using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text.Json.Nodes;

internal sealed record AppSpec(string Name, string File, string[] Arguments, Dictionary<string, string>? Environment = null);

/// <summary>새로 띄운 시험 앱 하나와 그 앱이 적는 기록.</summary>
internal sealed class TestApp : IDisposable
{
    private readonly Process process;
    private readonly string log;
    private readonly string profile;
    private readonly System.Text.StringBuilder errors = new();

    public IntPtr Window { get; private set; }
    public int Pid { get; private set; }
    public string Runtime { get; private set; } = "";

    public string Errors
    {
        get { lock (errors) return errors.ToString(); }
    }

    public string Exit => process.HasExited ? $"종료 코드 {process.ExitCode}" : "실행 중";

    public TestApp(AppSpec spec, string root)
    {
        var work = Directory.CreateTempSubdirectory("fill-").FullName;
        log = Path.Combine(work, "log.jsonl");
        profile = Path.Combine(work, "profile");
        var start = new ProcessStartInfo(spec.File) { UseShellExecute = false, RedirectStandardError = true };
        foreach (var argument in spec.Arguments) start.ArgumentList.Add(argument);
        start.Environment["FILL_LOG"] = log;
        start.Environment["FILL_PROFILE"] = profile;
        start.Environment["FILL_PAGE"] = Path.Combine(root, "web", "index.html");
        foreach (var (key, value) in spec.Environment ?? new()) start.Environment[key] = value;
        process = Process.Start(start)!;
        process.ErrorDataReceived += (_, e) =>
        {
            if (e.Data != null) lock (errors) if (errors.Length < 2000) errors.AppendLine(e.Data);
        };
        process.BeginErrorReadLine();
    }

    public bool WaitReady(int timeoutMs)
    {
        JsonObject? ready = null;
        if (!Wait.Until(() => (ready = Last("ready")) != null || process.HasExited, timeoutMs) || ready == null)
            return false;
        Window = new IntPtr((long)ready["hwnd"]!);
        Pid = (int)ready["pid"]!;
        Runtime = (string?)ready["runtime"] ?? "";
        return true;
    }

    public JsonObject? Last(string type)
    {
        var all = All(type);
        return all.Count == 0 ? null : all[^1];
    }

    public List<JsonObject> All(string type)
    {
        var found = new List<JsonObject>();
        if (!File.Exists(log)) return found;
        string text;
        using (var stream = new FileStream(log, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        using (var reader = new StreamReader(stream))
            text = reader.ReadToEnd();
        var lines = text.Split('\n');
        // 마지막 조각은 아직 쓰는 중일 수 있어 뺀다.
        for (var i = 0; i < lines.Length - 1; i++)
            if (JsonNode.Parse(lines[i]) is JsonObject message && (string?)message["type"] == type)
                found.Add(message);
        return found;
    }

    public bool WaitLive(string field, int length, int timeoutMs) =>
        Wait.Until(() => Last("live") is { } live && (int)live[field]! == length, timeoutMs);

    public void Dispose()
    {
        try
        {
            process.Kill(entireProcessTree: true);
            process.WaitForExit(5000);
        }
        catch (InvalidOperationException) { }
        process.Dispose();
        try { Directory.Delete(Path.GetDirectoryName(log)!, true); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}

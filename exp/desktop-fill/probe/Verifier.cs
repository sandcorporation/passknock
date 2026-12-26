// 칸에 값이 제대로 들어갔는지 UI 자동화로만 판단한다. 받는 것은 기대값과 UIA 로 본 것뿐이다.
// 어느 경우를 넣었는지, 시험 앱의 기록이 무엇인지는 여기에 오지 않는다.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using Interop.UIAutomationClient;

internal enum Verdict { Match, Mismatch, Unknown }

/// <summary>칸을 한 번 읽은 것. 비밀번호 칸은 Text(TextPattern)의 가림 글자 수, 아이디 칸은 Value.</summary>
internal sealed record Sample(long Ms, int Mask, int Other, string? Text, string? Value, string? Name, string? Error);

internal sealed record Seen(long Ms, string Event);

internal sealed class Judgement
{
    public Verdict Verdict { get; set; } = Verdict.Unknown;
    public string Reason { get; set; } = "";
    /// <summary>입력 호출이 돌아온 뒤 판단까지.</summary>
    public long Ms { get; set; }
    public long? BarrierMs { get; set; }
    /// <summary>견줌용: 멎기를 기다리지 않고 처음 읽은 것으로 정했을 때.</summary>
    public Verdict? FirstRead { get; set; }
    /// <summary>견줌용: 0.3초 조용한 것으로 정했을 때.</summary>
    public Verdict? Quick { get; set; }
    public int Mask { get; set; }
    public List<Sample> Changes { get; set; } = new();
    public List<Seen> Events { get; set; } = new();
}

/// <summary>칸 하나의 값·글 바뀜 이벤트를 모은다. 입력하기 전에 만든다.</summary>
internal sealed class Watcher : IDisposable, IUIAutomationEventHandler, IUIAutomationPropertyChangedEventHandler
{
    private const int TextChangedEvent = 20015, ValueProperty = 30045;

    private readonly List<(long Stamp, string Name)> events = new();
    public IUIAutomationElement Element { get; }
    public bool Password { get; }
    public string SubscribeError { get; private set; } = "";

    public Watcher(IUIAutomationElement element, bool password)
    {
        Element = element;
        Password = password;
        try
        {
            Uia.Automation.AddAutomationEventHandler(TextChangedEvent, element, TreeScope.TreeScope_Element, null, this);
            Uia.Automation.AddPropertyChangedEventHandler(element, TreeScope.TreeScope_Element, null, this, new[] { ValueProperty });
        }
        catch (Exception e)
        {
            SubscribeError = Uia.Error(e);
        }
    }

    public void HandleAutomationEvent(IUIAutomationElement sender, int eventId) => Add("TextChanged");

    public void HandlePropertyChangedEvent(IUIAutomationElement sender, int propertyId, object newValue) => Add("ValueChanged");

    private void Add(string name)
    {
        lock (events) events.Add((Stopwatch.GetTimestamp(), name));
    }

    public List<(long Stamp, string Name)> Events
    {
        get { lock (events) return events.ToList(); }
    }

    public void Dispose()
    {
        try
        {
            Uia.Automation.RemoveAutomationEventHandler(TextChangedEvent, Element, this);
            Uia.Automation.RemovePropertyChangedEventHandler(Element, this);
        }
        catch (Exception) { }
    }
}

internal static class Verifier
{
    /// <summary>읽은 것이 이만큼 그대로이고 이벤트도 없으면 멎은 것으로 본다.</summary>
    public const int QuietMs = 1000;
    public const int QuickMs = 300;
    public const int LimitMs = 6000;
    public const int BarrierLimitMs = 3000;
    private const int PollMs = 30;

    private static bool IsMask(char c) => c is '\u2022' or '\u25CF';

    private static Sample Read(Watcher watch, long ms)
    {
        try
        {
            if (!watch.Password)
                return new Sample(ms, 0, 0, null, Uia.Value(watch.Element), null, null);
            var text = Uia.Text(watch.Element) ?? throw new InvalidOperationException("TextPattern 없음");
            var mask = text.Count(IsMask);
            var other = text.Length - mask;
            // ValuePattern 은 앱마다 비거나 거절돼 판단에 쓰지 않고, 바뀌면 아직 안 멎은 것으로만 본다.
            string? value;
            try { value = Uia.Value(watch.Element); }
            catch (Exception e) { value = Uia.Error(e); }
            return new Sample(ms, mask, other, other == 0 ? null : text, value, watch.Element.CurrentName, null);
        }
        catch (Exception e)
        {
            return new Sample(ms, 0, 0, null, null, null, Uia.Error(e));
        }
    }

    private static (Verdict, string) Decide(Watcher watch, Sample sample, string expected)
    {
        if (sample.Error != null) return (Verdict.Unknown, "읽기 실패 " + sample.Error);
        if (!watch.Password)
            return (sample.Value == expected ? Verdict.Match : Verdict.Mismatch, "");
        // 가림 글자가 아닌 글은 빈 칸에 칸 이름이 나오는 것만 받아들인다.
        if (sample.Other > 0 && (sample.Mask > 0 || sample.Text != sample.Name))
            return (Verdict.Unknown, $"가림 글자가 아닌 글 {sample.Other}자");
        return (sample.Mask == expected.Length ? Verdict.Match : Verdict.Mismatch, "");
    }

    /// <summary>입력 호출이 돌아온 바로 뒤에 부른다. barrier 는 앱이 보낸 키를 다 처리했음을 UIA 로 아는 조건이다.</summary>
    public static Judgement Judge(Watcher watch, string expected, Func<bool>? barrier)
    {
        var start = Stopwatch.GetTimestamp();
        long Now() => (long)Stopwatch.GetElapsedTime(start).TotalMilliseconds;
        long Relative(long stamp) => (long)((stamp - start) * 1000.0 / Stopwatch.Frequency);

        var result = new Judgement();
        var barrierPassed = true;
        if (barrier != null)
        {
            barrierPassed = Wait.Until(barrier, BarrierLimitMs);
            result.BarrierMs = Now();
        }

        Sample? last = null;
        long changed = Now();
        while (true)
        {
            var sample = Read(watch, Now());
            if (last == null || sample with { Ms = 0 } != last with { Ms = 0 })
            {
                if (last != null) changed = sample.Ms;
                result.Changes.Add(sample);
                last = sample;
            }
            result.FirstRead ??= Decide(watch, sample, expected).Item1;
            var events = watch.Events;
            var quietSince = events.Count == 0 ? changed : Math.Max(changed, Relative(events[^1].Stamp));
            var quiet = sample.Ms - quietSince;
            if (result.Quick == null && quiet >= QuickMs) result.Quick = Decide(watch, sample, expected).Item1;
            if (quiet >= QuietMs)
            {
                (result.Verdict, result.Reason) = Decide(watch, sample, expected);
                break;
            }
            if (Now() >= LimitMs)
            {
                result.Reason = $"{LimitMs}ms 안에 멎지 않음";
                break;
            }
            Thread.Sleep(PollMs); // 다시 읽는 간격. 끝은 위의 조용한 구간이 정한다.
        }
        if (!barrierPassed)
        {
            result.Verdict = Verdict.Unknown;
            result.Reason = $"Tab 을 보냈는데 {BarrierLimitMs}ms 안에 다음 칸으로 포커스가 안 감";
        }
        result.Ms = Now();
        result.Mask = last!.Mask;
        result.Events = watch.Events.Select(e => new Seen(Relative(e.Stamp), e.Name)).ToList();
        return result;
    }
}

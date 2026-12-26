using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using Interop.UIAutomationClient;

/// <summary>UIAutomationCore(COM) 호출.</summary>
internal static class Uia
{
    private const int InvokePattern = 10000, ValuePattern = 10002, TextPattern = 10014, LegacyPattern = 10018;
    private const int ControlTypeProperty = 30003, ButtonType = 50000, EditType = 50004;

    public static readonly IUIAutomation Automation = new CUIAutomation8();

    public sealed record Fields(IUIAutomationElement Id, IUIAutomationElement Password, IUIAutomationElement? Button);

    private static List<IUIAutomationElement> All(IntPtr window, IUIAutomationCondition condition)
    {
        var found = Automation.ElementFromHandle(window).FindAll(TreeScope.TreeScope_Descendants, condition);
        var list = new List<IUIAutomationElement>();
        for (var i = 0; i < found.Length; i++) list.Add(found.GetElement(i));
        return list;
    }

    private static List<IUIAutomationElement> OfType(IntPtr window, int type) =>
        All(window, Automation.CreatePropertyCondition(ControlTypeProperty, type));

    public static IUIAutomationElement? Button(IntPtr window, string name = "Sign in") =>
        OfType(window, ButtonType).Find(b => b.CurrentName == name);

    public static Fields? Find(IntPtr window)
    {
        var edits = OfType(window, EditType);
        var password = edits.Find(e => e.CurrentIsPassword != 0);
        var id = edits.Find(e => e.CurrentIsPassword == 0);
        return password == null || id == null ? null : new Fields(id, password, Button(window));
    }

    public static void SetValue(IUIAutomationElement element, string value)
    {
        if (element.GetCurrentPattern(ValuePattern) is not IUIAutomationValuePattern pattern)
            throw new InvalidOperationException("ValuePattern 없음");
        pattern.SetValue(value);
    }

    public static bool Invoke(IUIAutomationElement element)
    {
        if (element.GetCurrentPattern(InvokePattern) is not IUIAutomationInvokePattern pattern) return false;
        pattern.Invoke();
        return true;
    }

    public static bool HasFocus(IUIAutomationElement element)
    {
        try
        {
            return Automation.CompareElements(Automation.GetFocusedElement(), element) != 0;
        }
        catch (COMException)
        {
            return false;
        }
    }

    public static string Focused()
    {
        try
        {
            var focused = Automation.GetFocusedElement();
            return $"{focused.CurrentLocalizedControlType} '{focused.CurrentName}'";
        }
        catch (COMException e)
        {
            return Error(e);
        }
    }

    public static (int X, int Y) Center(IUIAutomationElement element)
    {
        var r = element.CurrentBoundingRectangle;
        return ((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    }

    public static string Error(Exception e) => $"{e.GetType().Name} 0x{e.HResult:X8}";

    /// <summary>비밀번호 칸을 다른 프로세스에서 읽는 길마다 무엇이 나오는지 적는다.</summary>
    public static Dictionary<string, string> ReadBack(IUIAutomationElement element, string secret)
    {
        string Describe(Func<string?> read)
        {
            try
            {
                var value = read();
                if (value == null) return "패턴 없음";
                if (value.Length == 0) return "빈 값";
                if (value == secret) return "원문";
                if (value.Trim(value[0]).Length == 0) return $"가림 글자 U+{(int)value[0]:X4} ×{value.Length}";
                if (value.Contains(secret)) return "원문 포함";
                return $"'{value}'";
            }
            catch (Exception e)
            {
                return "오류 " + Error(e);
            }
        }

        var results = new Dictionary<string, string>
        {
            ["ValuePattern"] = Describe(() => (element.GetCurrentPattern(ValuePattern) as IUIAutomationValuePattern)?.CurrentValue),
            ["TextPattern"] = Describe(() => (element.GetCurrentPattern(TextPattern) as IUIAutomationTextPattern)?.DocumentRange.GetText(-1)),
            ["LegacyIAccessible"] = Describe(() => (element.GetCurrentPattern(LegacyPattern) as IUIAutomationLegacyIAccessiblePattern)?.CurrentValue),
            ["Name"] = Describe(() => element.CurrentName),
        };
        var hwnd = element.CurrentNativeWindowHandle;
        if (hwnd != IntPtr.Zero) results["WM_GETTEXT"] = Describe(() => Win32.WindowText(hwnd) ?? throw new TimeoutException());
        return results;
    }

    public static string Value(IUIAutomationElement element) =>
        (element.GetCurrentPattern(ValuePattern) as IUIAutomationValuePattern)?.CurrentValue ?? "";

    /// <summary>TextPattern 의 글 전체. 패턴이 없으면 null.</summary>
    public static string? Text(IUIAutomationElement element) =>
        (element.GetCurrentPattern(TextPattern) as IUIAutomationTextPattern)?.DocumentRange.GetText(-1);

    public static string Dump(IntPtr window)
    {
        var text = new StringBuilder();
        try
        {
            foreach (var element in All(window, Automation.CreateTrueCondition()))
                text.AppendLine($"type={element.CurrentControlType} name='{element.CurrentName}' "
                    + $"class='{element.CurrentClassName}' password={element.CurrentIsPassword} "
                    + $"framework='{element.CurrentFrameworkId}'");
        }
        catch (COMException e)
        {
            text.AppendLine(Error(e));
        }
        return text.ToString();
    }
}

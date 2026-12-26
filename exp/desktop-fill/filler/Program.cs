// exe 크기를 재려고 값 넣기와 확인만 묶은 도구. 인자: <창 핸들> <A|B> <아이디> <비밀번호> | --self-check
using System;

internal static class Program
{
    private static int Main(string[] args)
    {
        if (args is ["--self-check"])
        {
            Console.WriteLine(Uia.Automation.GetRootElement().CurrentControlType);
            return 0;
        }
        if (args.Length != 4) return 2;
        var window = new IntPtr(long.Parse(args[0]));
        if (Uia.Find(window) is not { Button: not null } fields) return 3;
        if (args[1] == "B" && Win32.BringToFront(window) < 0) return 4;

        bool Fill(Interop.UIAutomationClient.IUIAutomationElement element,
            Interop.UIAutomationClient.IUIAutomationElement next, string value, bool password)
        {
            if (args[1] == "B") element.SetFocus();
            using var watch = new Watcher(element, password);
            Func<bool>? barrier = null;
            if (args[1] == "A") Uia.SetValue(element, value);
            else
            {
                Win32.Type(value);
                Win32.Press(0x09);
                barrier = () => Uia.HasFocus(next);
            }
            return Verifier.Judge(watch, value, barrier).Verdict == Verdict.Match;
        }

        if (!Fill(fields.Id, fields.Password, args[2], false)) return 1;
        if (!Fill(fields.Password, fields.Button, args[3], true)) return 1;
        return Uia.Invoke(fields.Button) ? 0 : 1;
    }
}

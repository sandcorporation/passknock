using System;
using System.Diagnostics;
using System.Threading;

internal static class Wait
{
    /// <summary>조건이 참이 되면 바로 돌아온다. 한도까지 안 되면 false.</summary>
    public static bool Until(Func<bool> condition, int timeoutMs)
    {
        var watch = Stopwatch.StartNew();
        while (true)
        {
            if (condition()) return true;
            if (watch.ElapsedMilliseconds >= timeoutMs) return false;
            Thread.Sleep(30); // 상태를 다시 보는 간격
        }
    }
}

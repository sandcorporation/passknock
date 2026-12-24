using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

internal static class Win32
{
    [StructLayout(LayoutKind.Sequential)]
    private struct KeyboardInput
    {
        public ushort Vk;
        public ushort Scan;
        public uint Flags;
        public uint Time;
        public IntPtr Extra;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MouseInput
    {
        public int X;
        public int Y;
        public uint Data;
        public uint Flags;
        public uint Time;
        public IntPtr Extra;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)] public KeyboardInput Key;
        [FieldOffset(0)] public MouseInput Mouse;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Input
    {
        public uint Type;
        public InputUnion Data;
    }

    private const uint KeyUp = 0x0002;
    private const uint Unicode = 0x0004;

    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("user32.dll")] private static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern bool SystemParametersInfo(uint action, uint param, out bool value, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr wParam, StringBuilder lParam,
        uint flags, uint timeout, out IntPtr result);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll", SetLastError = true)] private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, int length, out int needed);
    [DllImport("advapi32.dll")] private static extern IntPtr GetSidSubAuthority(IntPtr sid, int index);
    [DllImport("advapi32.dll")] private static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);

    private static Input Key(ushort vk, ushort scan, uint flags) =>
        new() { Type = 1, Data = new InputUnion { Key = new KeyboardInput { Vk = vk, Scan = scan, Flags = flags } } };

    private static void Send(Input[] inputs)
    {
        var sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<Input>());
        if (sent != inputs.Length) throw new Win32Exception(Marshal.GetLastWin32Error(), $"SendInput {sent}/{inputs.Length}");
    }

    public static void Type(string text)
    {
        var inputs = new Input[text.Length * 2];
        for (var i = 0; i < text.Length; i++)
        {
            inputs[2 * i] = Key(0, text[i], Unicode);
            inputs[2 * i + 1] = Key(0, text[i], Unicode | KeyUp);
        }
        Send(inputs);
    }

    public static void Press(ushort vk) => Send(new[] { Key(vk, 0, 0), Key(vk, 0, KeyUp) });

    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);

    public static void Click(int x, int y)
    {
        SetCursorPos(x, y);
        Send(new[]
        {
            new Input { Type = 0, Data = new InputUnion { Mouse = new MouseInput { Flags = 0x0002 } } },
            new Input { Type = 0, Data = new InputUnion { Mouse = new MouseInput { Flags = 0x0004 } } },
        });
    }

    public static string ClassOf(IntPtr hwnd)
    {
        var name = new StringBuilder(256);
        GetClassName(hwnd, name, name.Capacity);
        return name.ToString();
    }

    public static string KeyboardLayoutOf(IntPtr hwnd) =>
        $"0x{GetKeyboardLayout(GetWindowThreadProcessId(hwnd, out _)).ToInt64() & 0xFFFFFFFF:X8}";

    public static bool ScreenReaderFlag()
    {
        SystemParametersInfo(0x0046, 0, out var on, 0);
        return on;
    }

    /// <summary>창을 앞으로 꺼낸다. 거절되면 ALT, 그다음 입력 큐 붙이기를 쓴다. 끝내 안 되면 false.</summary>
    public static bool BringToFront(IntPtr hwnd)
    {
        for (var attempt = 0; attempt < 6; attempt++)
        {
            if (GetForegroundWindow() == hwnd) return true;
            var front = GetWindowThreadProcessId(GetForegroundWindow(), out _);
            var mine = GetCurrentThreadId();
            if (attempt >= 2) Press(0x12);
            if (attempt >= 4) AttachThreadInput(mine, front, true);
            ShowWindow(hwnd, 5);
            BringWindowToTop(hwnd);
            SetForegroundWindow(hwnd);
            if (attempt >= 4) AttachThreadInput(mine, front, false);
            if (Wait.Until(() => GetForegroundWindow() == hwnd, 500)) return true;
        }
        return false;
    }

    /// <summary>다른 프로세스의 WM_GETTEXT.</summary>
    public static string? WindowText(IntPtr hwnd)
    {
        var text = new StringBuilder(512);
        return SendMessageTimeout(hwnd, 0x000D, text.Capacity, text, 0x0002, 1000, out _) == IntPtr.Zero
            ? null
            : text.ToString();
    }

    /// <summary>프로세스의 관리자 승격 여부와 무결성 수준.</summary>
    public static string Privilege(int pid)
    {
        var process = OpenProcess(0x1000, false, pid);
        if (process == IntPtr.Zero) return "알 수 없음";
        var buffer = Marshal.AllocHGlobal(256);
        try
        {
            if (!OpenProcessToken(process, 0x0008, out var token)) return "알 수 없음";
            GetTokenInformation(token, 20, buffer, 4, out _);
            var elevated = Marshal.ReadInt32(buffer) != 0;
            GetTokenInformation(token, 25, buffer, 256, out _);
            var sid = Marshal.ReadIntPtr(buffer);
            var last = Marshal.ReadByte(GetSidSubAuthorityCount(sid)) - 1;
            var level = Marshal.ReadInt32(GetSidSubAuthority(sid, last));
            CloseHandle(token);
            return $"elevated={elevated}, integrity=0x{level:X4}";
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
            CloseHandle(process);
        }
    }
}

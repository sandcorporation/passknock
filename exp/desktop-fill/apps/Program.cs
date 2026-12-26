// 시험용 로그인 창: winforms | wpf | webview2 | cover(다른 앞 창) | type(글자 하나 치기)
using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Forms = System.Windows.Forms;
using Drawing = System.Drawing;
using Wpf = System.Windows;
using Controls = System.Windows.Controls;

internal static class Program
{
    private static void Report(object message) =>
        File.AppendAllText(Environment.GetEnvironmentVariable("FILL_LOG")!, JsonSerializer.Serialize(message) + "\n");

    private static void Ready(IntPtr hwnd, string runtime) =>
        Report(new { type = "ready", hwnd = hwnd.ToInt64(), pid = Environment.ProcessId, runtime });

    private static void Live(string id, string pw) => Report(new { type = "live", id = id.Length, pw = pw.Length });

    private static void Submit(string id, string pw)
    {
        var values = new { id, pw };
        Report(new { type = "submit", state = values, dom = values });
    }

    [STAThread]
    private static void Main(string[] args)
    {
        Forms.Application.EnableVisualStyles();
        switch (args[0])
        {
            case "winforms": Forms.Application.Run(WinForms()); break;
            case "wpf": new Wpf.Application().Run(WpfWindow()); break;
            case "webview2": Forms.Application.Run(WebView()); break;
            case "cover": Forms.Application.Run(Cover()); break;
            // 앞 창에 글자 하나를 친다. 도구가 직접 치면 도구가 전경 권한을 얻어 실제 조건과 달라진다.
            case "type": Forms.SendKeys.SendWait("x"); break;
            default: throw new ArgumentException(args[0]);
        }
    }

    private static Forms.Form Window(string title, int x, int y, int width, int height) => new()
    {
        Text = title,
        StartPosition = Forms.FormStartPosition.Manual,
        Location = new Drawing.Point(x, y),
        Size = new Drawing.Size(width, height),
    };

    private static Forms.Form WinForms()
    {
        var form = Window("Login", 20, 20, 480, 360);
        var user = new Forms.TextBox { AccessibleName = "User ID", Location = new Drawing.Point(24, 24), Width = 320 };
        var password = new Forms.TextBox
        {
            AccessibleName = "Password",
            UseSystemPasswordChar = true,
            Location = new Drawing.Point(24, 64),
            Width = 320,
        };
        var button = new Forms.Button { Text = "Sign in", Location = new Drawing.Point(24, 104), Width = 120 };
        user.TextChanged += (_, _) => Live(user.Text, password.Text);
        password.TextChanged += (_, _) => Live(user.Text, password.Text);
        button.Click += (_, _) => Submit(user.Text, password.Text);
        form.AcceptButton = button;
        form.Controls.AddRange(new Forms.Control[] { user, password, button });
        form.Shown += (_, _) => Ready(form.Handle, $".NET {Environment.Version} WinForms");
        return form;
    }

    private static Wpf.Window WpfWindow()
    {
        var window = new Wpf.Window { Title = "Login", Left = 20, Top = 20, Width = 480, Height = 360 };
        var user = new Controls.TextBox { Margin = new Wpf.Thickness(0, 0, 0, 12) };
        var password = new Controls.PasswordBox { Margin = new Wpf.Thickness(0, 0, 0, 12) };
        var button = new Controls.Button { Content = "Sign in", IsDefault = true };
        System.Windows.Automation.AutomationProperties.SetName(user, "User ID");
        System.Windows.Automation.AutomationProperties.SetName(password, "Password");
        user.TextChanged += (_, _) => Live(user.Text, password.Password);
        password.PasswordChanged += (_, _) => Live(user.Text, password.Password);
        button.Click += (_, _) => Submit(user.Text, password.Password);
        var panel = new Controls.StackPanel { Margin = new Wpf.Thickness(24) };
        panel.Children.Add(user);
        panel.Children.Add(password);
        panel.Children.Add(button);
        window.Content = panel;
        window.ContentRendered += (_, _) =>
            Ready(new System.Windows.Interop.WindowInteropHelper(window).Handle, $".NET {Environment.Version} WPF");
        return window;
    }

    private static Forms.Form WebView()
    {
        var form = Window("Login", 20, 20, 480, 360);
        var view = new WebView2 { Dock = Forms.DockStyle.Fill };
        form.Controls.Add(view);
        form.Load += async (_, _) =>
        {
            var environment = await CoreWebView2Environment.CreateAsync(
                null, Environment.GetEnvironmentVariable("FILL_PROFILE"));
            await view.EnsureCoreWebView2Async(environment);
            view.CoreWebView2.WebMessageReceived += (_, e) =>
            {
                var message = JsonNode.Parse(e.TryGetWebMessageAsString())!.AsObject();
                if ((string?)message["type"] == "ready")
                {
                    message["hwnd"] = form.Handle.ToInt64();
                    message["pid"] = Environment.ProcessId;
                    message["runtime"] = $"WebView2 Runtime {environment.BrowserVersionString}, "
                        + $"SDK {typeof(CoreWebView2).Assembly.GetName().Version}";
                }
                Report(message);
            };
            view.CoreWebView2.Navigate(Environment.GetEnvironmentVariable("FILL_URL")
                ?? new Uri(Environment.GetEnvironmentVariable("FILL_PAGE")!).AbsoluteUri);
        };
        return form;
    }

    // 앞 창 역할. 글 칸이 둘이고 커서는 둘째 칸에 있다.
    private static Forms.Form Cover()
    {
        var form = Window("Cover", 560, 40, 380, 260);
        var first = new Forms.TextBox { Location = new Drawing.Point(24, 24), Width = 280 };
        var second = new Forms.TextBox { Location = new Drawing.Point(24, 64), Width = 280 };
        void Report2() => Report(new { type = "live", first = first.Text.Length, second = second.Text.Length });
        first.TextChanged += (_, _) => Report2();
        second.TextChanged += (_, _) => Report2();
        form.Controls.AddRange(new Forms.Control[] { first, second });
        form.Shown += (_, _) =>
        {
            second.Focus();
            Report2();
            Ready(form.Handle, "cover");
        };
        return form;
    }
}

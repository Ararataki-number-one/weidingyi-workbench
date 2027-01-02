# Undef Desktop Floating Lyrics Overlay (BetterLyrics / LX Music style) — GPL-3.0-only
# Native Windows WPF per-pixel transparent overlay with crisp vector text stroke,
# dual-line karaoke stage layout, auto-hiding Carbon Dark hover bar, free drag,
# and Win32 WS_EX_TRANSPARENT click-through lock (Ctrl+Alt+L).

param(
  [string]$HubUrl = 'http://127.0.0.1:4318/api/media/video-lyrics',
  [string]$StateFile = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Xaml, System.Web.Extensions

if (-not $StateFile) {
  $dir = Join-Path $env:LOCALAPPDATA 'SymHub'
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $StateFile = Join-Path $dir 'lyrics-overlay.json'
}

Add-Type -ReferencedAssemblies PresentationFramework, PresentationCore, WindowsBase, System.Xaml, System.Xml -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;

public static class OverlayBridge {
  public static readonly ConcurrentQueue<string> CmdQueue = new ConcurrentQueue<string>();
  public static volatile string LatestJson = null;
  private static volatile bool _running = true;

  public static void StartBackground(string hubUrl) {
    var tIn = new Thread(() => {
      try {
        string ln;
        while ((ln = Console.In.ReadLine()) != null) {
          ln = ln.Trim();
          if (ln.Length > 0) CmdQueue.Enqueue(ln);
        }
      } catch {}
      CmdQueue.Enqueue("{\"cmd\":\"quit\"}");
    });
    tIn.IsBackground = true;
    tIn.Start();

    var tPoll = new Thread(() => {
      while (_running) {
        try {
          using (var wc = new WebClient()) {
            wc.Proxy = null;
            wc.Encoding = Encoding.UTF8;
            LatestJson = wc.DownloadString(hubUrl);
          }
        } catch {
          LatestJson = null;
        }
        Thread.Sleep(160);
      }
    });
    tPoll.IsBackground = true;
    tPoll.Start();
  }

  public static void Stop() { _running = false; }

  public static void PostAsync(string url, string jsonBody) {
    var t = new Thread(() => {
      try {
        var req = (HttpWebRequest)WebRequest.Create(url);
        req.Proxy = null;
        req.Method = "POST";
        req.ContentType = "application/json; charset=utf-8";
        req.Timeout = 4000;
        var bytes = Encoding.UTF8.GetBytes(jsonBody);
        req.ContentLength = bytes.Length;
        using (var s = req.GetRequestStream()) s.Write(bytes, 0, bytes.Length);
        using (var r = req.GetResponse()) {}
      } catch {}
    });
    t.IsBackground = true;
    t.Start();
  }
}

public static class OverlayWin32 {
  public const int GWL_EXSTYLE = -20;
  public const int WS_EX_TOOLWINDOW = 0x00000080;
  public const int WS_EX_TRANSPARENT = 0x00000020;
  public const int WS_EX_NOACTIVATE = 0x08000000;
  public const int WM_HOTKEY = 0x0312;
  public const uint MOD_ALT = 0x0001;
  public const uint MOD_CONTROL = 0x0002;
  public const uint VK_L = 0x4C;
  public const int HOTKEY_LOCK_ID = 0x554C;

  [DllImport("user32.dll", SetLastError = true)]
  public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool UnregisterHotKey(IntPtr hWnd, int id);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

  public static void EnsureShown(IntPtr hwnd) {
    ShowWindow(hwnd, 8); // SW_SHOWNOACTIVATE — guarantees visibility even if parent used STARTF_USESHOWWINDOW
  }

  public static void ConfigureWindow(IntPtr hwnd, bool clickThrough) {
    int ex = GetWindowLong(hwnd, GWL_EXSTYLE);
    ex |= WS_EX_TOOLWINDOW;
    if (clickThrough) ex |= WS_EX_TRANSPARENT | WS_EX_NOACTIVATE;
    else ex &= ~(WS_EX_TRANSPARENT | WS_EX_NOACTIVATE);
    SetWindowLong(hwnd, GWL_EXSTYLE, ex);
  }
}

public class OutlinedLyricText : FrameworkElement {
  public static readonly DependencyProperty TextProperty = DependencyProperty.Register(
    "Text", typeof(string), typeof(OutlinedLyricText),
    new FrameworkPropertyMetadata("", FrameworkPropertyMetadataOptions.AffectsMeasure | FrameworkPropertyMetadataOptions.AffectsRender));

  public static readonly DependencyProperty FontSizeProperty = DependencyProperty.Register(
    "FontSize", typeof(double), typeof(OutlinedLyricText),
    new FrameworkPropertyMetadata(28.0, FrameworkPropertyMetadataOptions.AffectsMeasure | FrameworkPropertyMetadataOptions.AffectsRender));

  public static readonly DependencyProperty FontWeightProperty = DependencyProperty.Register(
    "FontWeight", typeof(FontWeight), typeof(OutlinedLyricText),
    new FrameworkPropertyMetadata(FontWeights.Bold, FrameworkPropertyMetadataOptions.AffectsMeasure | FrameworkPropertyMetadataOptions.AffectsRender));

  public static readonly DependencyProperty FillProperty = DependencyProperty.Register(
    "Fill", typeof(Brush), typeof(OutlinedLyricText),
    new FrameworkPropertyMetadata(Brushes.White, FrameworkPropertyMetadataOptions.AffectsRender));

  public static readonly DependencyProperty StrokeProperty = DependencyProperty.Register(
    "Stroke", typeof(Brush), typeof(OutlinedLyricText),
    new FrameworkPropertyMetadata(new SolidColorBrush(Color.FromArgb(220, 10, 12, 18)), FrameworkPropertyMetadataOptions.AffectsRender));

  public static readonly DependencyProperty StrokeThicknessProperty = DependencyProperty.Register(
    "StrokeThickness", typeof(double), typeof(OutlinedLyricText),
    new FrameworkPropertyMetadata(4.2, FrameworkPropertyMetadataOptions.AffectsMeasure | FrameworkPropertyMetadataOptions.AffectsRender));

  public string Text { get { return (string)GetValue(TextProperty); } set { SetValue(TextProperty, value); } }
  public double FontSize { get { return (double)GetValue(FontSizeProperty); } set { SetValue(FontSizeProperty, value); } }
  public FontWeight FontWeight { get { return (FontWeight)GetValue(FontWeightProperty); } set { SetValue(FontWeightProperty, value); } }
  public Brush Fill { get { return (Brush)GetValue(FillProperty); } set { SetValue(FillProperty, value); } }
  public Brush Stroke { get { return (Brush)GetValue(StrokeProperty); } set { SetValue(StrokeProperty, value); } }
  public double StrokeThickness { get { return (double)GetValue(StrokeThicknessProperty); } set { SetValue(StrokeThicknessProperty, value); } }

  private FormattedText BuildFormatted(double maxWidth) {
    var tf = new Typeface(new FontFamily("Microsoft YaHei UI, Segoe UI"), FontStyles.Normal, FontWeight, FontStretches.Normal);
    double ppd = 1.0;
    try { ppd = VisualTreeHelper.GetDpi(this).PixelsPerDip; } catch {}
    var ft = new FormattedText(Text ?? "", CultureInfo.CurrentUICulture, FlowDirection.LeftToRight, tf, FontSize, Fill, ppd);
    ft.TextAlignment = TextAlignment.Center;
    ft.Trimming = TextTrimming.CharacterEllipsis;
    ft.MaxLineCount = 1;
    if (maxWidth > 40 && !double.IsInfinity(maxWidth)) ft.MaxTextWidth = maxWidth;
    return ft;
  }

  protected override Size MeasureOverride(Size availableSize) {
    if (string.IsNullOrEmpty(Text)) return new Size(0, 0);
    double mw = double.IsInfinity(availableSize.Width) ? 920 : Math.Max(100, availableSize.Width);
    var ft = BuildFormatted(mw);
    return new Size(Math.Min(mw, Math.Ceiling(ft.WidthIncludingTrailingWhitespace) + StrokeThickness * 2 + 8), Math.Ceiling(ft.Height) + StrokeThickness * 2 + 4);
  }

  protected override void OnRender(DrawingContext dc) {
    if (string.IsNullOrEmpty(Text)) return;
    double w = ActualWidth > 40 ? ActualWidth : 920;
    var ft = BuildFormatted(w - 8);
    var geo = ft.BuildGeometry(new Point(4, StrokeThickness * 0.5 + 1));
    var pen = new Pen(Stroke, StrokeThickness) { LineJoin = PenLineJoin.Round, StartLineCap = PenLineCap.Round, EndLineCap = PenLineCap.Round };
    dc.DrawGeometry(null, pen, geo);
    dc.DrawGeometry(Fill, null, geo);
  }
}
"@

# Load saved layout preferences
$prefs = [ordered]@{
  preset = 'bottom'
  left = $null
  top = $null
  fontSize = 29
  locked = $false
}
if (Test-Path $StateFile) {
  try {
    $loaded = Get-Content $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($loaded.preset) { $prefs.preset = [string]$loaded.preset }
    if ($null -ne $loaded.left) { $prefs.left = [double]$loaded.left }
    if ($null -ne $loaded.top) { $prefs.top = [double]$loaded.top }
    if ($loaded.fontSize -ge 20 -and $loaded.fontSize -le 42) { $prefs.fontSize = [double]$loaded.fontSize }
    if ($null -ne $loaded.locked) { $prefs.locked = [bool]$loaded.locked }
  } catch {}
}

function Save-Prefs {
  try {
    $prefs | ConvertTo-Json -Compress | Set-Content -Path $StateFile -Encoding UTF8
  } catch {}
}

# Build borderless per-pixel transparent WPF window
$win = New-Object System.Windows.Window
$win.Title = 'Undef 桌面歌词'
$win.WindowStyle = [System.Windows.WindowStyle]::None
$win.AllowsTransparency = $true
$win.Background = [System.Windows.Media.Brushes]::Transparent
$win.Topmost = $true
$win.ShowInTaskbar = $false
$win.ResizeMode = [System.Windows.ResizeMode]::NoResize
$win.Width = 960
$win.Height = 148

$work = [System.Windows.SystemParameters]::WorkArea
function Apply-Preset([string]$preset) {
  $prefs.preset = $preset
  $win.Left = [Math]::Round($work.Left + ($work.Width - $win.Width) / 2)
  if ($preset -eq 'top') {
    $win.Top = [Math]::Round($work.Top + 18)
  } else {
    $win.Top = [Math]::Round($work.Bottom - $win.Height - 10)
  }
  $prefs.left = $win.Left
  $prefs.top = $win.Top
  Save-Prefs
}

if ($null -ne $prefs.left -and $null -ne $prefs.top -and $prefs.left -ge $work.Left - 300 -and $prefs.left -le $work.Right - 100 -and $prefs.top -ge $work.Top - 20 -and $prefs.top -le $work.Bottom - 40) {
  $win.Left = $prefs.left
  $win.Top = $prefs.top
} else {
  Apply-Preset $prefs.preset
}

# Visual tree: outer transparent hit-test container + auto-hiding Carbon Dark hover toolbar + dual outlined lines
$root = New-Object System.Windows.Controls.Grid
$root.Background = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromArgb(1, 0, 0, 0))
$root.Margin = [System.Windows.Thickness]::new(6)

$stack = New-Object System.Windows.Controls.StackPanel
$stack.Orientation = [System.Windows.Controls.Orientation]::Vertical
$stack.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
$stack.VerticalAlignment = [System.Windows.VerticalAlignment]::Center

# Hover control bar (invisible unless mouse hovers!)
$toolbar = New-Object System.Windows.Controls.Border
$toolbar.CornerRadius = [System.Windows.CornerRadius]::new(14)
$toolbar.Background = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromArgb(218, 17, 20, 28))
$toolbar.BorderBrush = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromArgb(65, 255, 255, 255))
$toolbar.BorderThickness = [System.Windows.Thickness]::new(1)
$toolbar.Padding = [System.Windows.Thickness]::new(12, 4, 12, 4)
$toolbar.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
$toolbar.Margin = [System.Windows.Thickness]::new(0, 0, 0, 6)
$toolbar.Opacity = 0.0
$toolbar.IsHitTestVisible = $true

$barPanel = New-Object System.Windows.Controls.StackPanel
$barPanel.Orientation = [System.Windows.Controls.Orientation]::Horizontal
$barPanel.VerticalAlignment = [System.Windows.VerticalAlignment]::Center

$songLabel = New-Object System.Windows.Controls.TextBlock
$songLabel.Text = '♪ Undef 桌面歌词'
$songLabel.Foreground = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromRgb(255, 140, 184))
$songLabel.FontFamily = [System.Windows.Media.FontFamily]::new('Microsoft YaHei UI')
$songLabel.FontSize = 12
$songLabel.FontWeight = [System.Windows.FontWeights]::SemiBold
$songLabel.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$songLabel.Margin = [System.Windows.Thickness]::new(0, 0, 10, 0)
$songLabel.MaxWidth = 240
$songLabel.TextTrimming = [System.Windows.TextTrimming]::CharacterEllipsis
[void]$barPanel.Children.Add($songLabel)

function New-PillBtn([string]$label, [string]$tip) {
  $b = New-Object System.Windows.Controls.Button
  $b.Content = $label
  $b.ToolTip = $tip
  $b.FontFamily = [System.Windows.Media.FontFamily]::new('Microsoft YaHei UI')
  $b.FontSize = 11.5
  $b.Foreground = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromRgb(235, 238, 245))
  $b.Background = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromArgb(40, 255, 255, 255))
  $b.BorderThickness = [System.Windows.Thickness]::new(0)
  $b.Padding = [System.Windows.Thickness]::new(8, 2, 8, 2)
  $b.Margin = [System.Windows.Thickness]::new(3, 0, 3, 0)
  $b.Cursor = [System.Windows.Input.Cursors]::Hand
  return $b
}

$btnMinus = New-PillBtn '-0.5s' '歌词提前 0.5 秒'
$btnPlus  = New-PillBtn '+0.5s' '歌词延后 0.5 秒'
$btnRec   = New-PillBtn '↻ 识曲' '立即触发全引擎识曲'
$btnPos   = New-PillBtn '⇅ 顶/底' '快速切换顶部/底部居中'
$btnSm    = New-PillBtn 'A-' '缩小字号'
$btnLg    = New-PillBtn 'A+' '放大字号'
$btnLock  = New-PillBtn '🔒 穿透' '锁定鼠标穿透 (快捷键 Ctrl+Alt+L 随时解锁)'
$btnHide  = New-PillBtn '✕' '隐藏桌面歌词'

foreach ($btn in @($btnMinus, $btnPlus, $btnRec, $btnPos, $btnSm, $btnLg, $btnLock, $btnHide)) {
  [void]$barPanel.Children.Add($btn)
}
$toolbar.Child = $barPanel
[void]$stack.Children.Add($toolbar)

# Active lyric line (crisp white -> soft rose gradient + dark vector stroke + ambient shadow)
$mainGrad = New-Object System.Windows.Media.LinearGradientBrush
$mainGrad.StartPoint = [System.Windows.Point]::new(0, 0)
$mainGrad.EndPoint = [System.Windows.Point]::new(0, 1)
$mainGrad.GradientStops.Add([System.Windows.Media.GradientStop]::new([System.Windows.Media.Color]::FromRgb(255, 255, 255), 0.0))
$mainGrad.GradientStops.Add([System.Windows.Media.GradientStop]::new([System.Windows.Media.Color]::FromRgb(255, 214, 232), 1.0))

$shadow1 = New-Object System.Windows.Media.Effects.DropShadowEffect
$shadow1.Color = [System.Windows.Media.Colors]::Black
$shadow1.BlurRadius = 12
$shadow1.ShadowDepth = 2
$shadow1.Opacity = 0.85

$mainLine = New-Object OutlinedLyricText
$mainLine.FontSize = $prefs.fontSize
$mainLine.FontWeight = [System.Windows.FontWeights]::Bold
$mainLine.Fill = $mainGrad
$mainLine.Stroke = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromArgb(230, 10, 12, 20))
$mainLine.StrokeThickness = 4.6
$mainLine.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
$mainLine.Effect = $shadow1
[void]$stack.Children.Add($mainLine)

# Second line: upcoming lyric preview OR bilingual translation
$shadow2 = New-Object System.Windows.Media.Effects.DropShadowEffect
$shadow2.Color = [System.Windows.Media.Colors]::Black
$shadow2.BlurRadius = 8
$shadow2.ShadowDepth = 1.5
$shadow2.Opacity = 0.75

$subLine = New-Object OutlinedLyricText
$subLine.FontSize = [Math]::Max(14, [Math]::Round($prefs.fontSize * 0.56))
$subLine.FontWeight = [System.Windows.FontWeights]::SemiBold
$subLine.Fill = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromArgb(228, 226, 232, 244))
$subLine.Stroke = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromArgb(205, 10, 12, 20))
$subLine.StrokeThickness = 2.8
$subLine.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
$subLine.Margin = [System.Windows.Thickness]::new(0, 4, 0, 0)
$subLine.Effect = $shadow2
[void]$stack.Children.Add($subLine)

[void]$root.Children.Add($stack)
$win.Content = $root

$script:hwnd = [IntPtr]::Zero
$script:locked = [bool]$prefs.locked
$script:userHidden = $false
$script:shown = $false

function Set-OverlayVisible([bool]$visible) {
  if ($visible -eq $script:shown -and (($visible -and $win.Opacity -ge 0.99) -or (-not $visible -and $win.Opacity -le 0.01))) { return }
  $script:shown = $visible
  if ($visible) {
    if ($script:hwnd -ne [IntPtr]::Zero) {
      [OverlayWin32]::EnsureShown($script:hwnd)
      [OverlayWin32]::ConfigureWindow($script:hwnd, $script:locked)
    }
    $win.Opacity = 1.0
    $root.Background = if ($script:locked) {
      [System.Windows.Media.Brushes]::Transparent
    } else {
      [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromArgb(1, 0, 0, 0))
    }
  } else {
    $win.Opacity = 0.0
    $toolbar.Opacity = 0.0
    $root.Background = [System.Windows.Media.Brushes]::Transparent
    # Always click-through when hidden so zero ghost clicks ever block apps below!
    if ($script:hwnd -ne [IntPtr]::Zero) {
      [OverlayWin32]::ConfigureWindow($script:hwnd, $true)
    }
  }
}

function Set-ClickThrough([bool]$on) {
  $script:locked = $on
  $prefs.locked = $on
  Save-Prefs
  if ($script:hwnd -ne [IntPtr]::Zero) {
    [OverlayWin32]::ConfigureWindow($script:hwnd, ($on -or (-not $script:shown)))
  }
  $root.Background = if ($on -or (-not $script:shown)) {
    [System.Windows.Media.Brushes]::Transparent
  } else {
    [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromArgb(1, 0, 0, 0))
  }
  if ($on) { $toolbar.Opacity = 0.0 }
  $btnLock.Content = if ($on) { '🔓 解锁' } else { '🔒 穿透' }
}

function Send-HubPost([string]$subpath, [string]$jsonBody) {
  [OverlayBridge]::PostAsync(($HubUrl + $subpath), $jsonBody)
}

# Hover fade for toolbar + free drag when unlocked
$root.Add_MouseEnter({
  if (-not $script:locked) { $toolbar.Opacity = 1.0 }
})
$root.Add_MouseLeave({
  $toolbar.Opacity = 0.0
})
$root.Add_MouseLeftButtonDown({
  param($s, $e)
  if (-not $script:locked -and $e.OriginalSource -isnot [System.Windows.Controls.Button]) {
    try {
      $win.DragMove()
      $prefs.left = $win.Left
      $prefs.top = $win.Top
      $prefs.preset = 'custom'
      Save-Prefs
    } catch {}
  }
})

$btnMinus.Add_Click({ Send-HubPost '/config' '{"nudgeSec":-0.5}' })
$btnPlus.Add_Click({ Send-HubPost '/config' '{"nudgeSec":0.5}' })
$btnRec.Add_Click({ Send-HubPost '/recognize' '{}' })
$btnPos.Add_Click({ Apply-Preset ($(if ($prefs.preset -eq 'top') { 'bottom' } else { 'top' })) })
$btnSm.Add_Click({
  $prefs.fontSize = [Math]::Max(20, $prefs.fontSize - 2)
  $mainLine.FontSize = $prefs.fontSize
  $subLine.FontSize = [Math]::Max(13, [Math]::Round($prefs.fontSize * 0.56))
  Save-Prefs
})
$btnLg.Add_Click({
  $prefs.fontSize = [Math]::Min(40, $prefs.fontSize + 2)
  $mainLine.FontSize = $prefs.fontSize
  $subLine.FontSize = [Math]::Max(13, [Math]::Round($prefs.fontSize * 0.56))
  Save-Prefs
})
$btnLock.Add_Click({ Set-ClickThrough (-not $script:locked) })
$btnHide.Add_Click({
  $script:userHidden = $true
  Set-OverlayVisible $false
  Send-HubPost '/config' '{"desktopOverlay":false}'
})

# Register Win32 WS_EX_TOOLWINDOW + Ctrl+Alt+L click-through toggle hotkey
$win.Add_SourceInitialized({
  $helper = New-Object System.Windows.Interop.WindowInteropHelper($win)
  $script:hwnd = $helper.Handle
  Set-ClickThrough $script:locked
  [OverlayWin32]::RegisterHotKey($script:hwnd, [OverlayWin32]::HOTKEY_LOCK_ID, ([OverlayWin32]::MOD_CONTROL -bor [OverlayWin32]::MOD_ALT), [OverlayWin32]::VK_L) | Out-Null
  $src = [System.Windows.Interop.HwndSource]::FromHwnd($script:hwnd)
  $src.AddHook([System.Windows.Interop.HwndSourceHook]{
    param([IntPtr]$h, [int]$msg, [IntPtr]$wParam, [IntPtr]$lParam, [ref]$handled)
    if ($msg -eq [OverlayWin32]::WM_HOTKEY -and $wParam.ToInt32() -eq [OverlayWin32]::HOTKEY_LOCK_ID) {
      Set-ClickThrough (-not $script:locked)
      $toolbar.Opacity = if ($script:locked) { 0.0 } else { 1.0 }
      $handled.Value = $true
    }
    return [IntPtr]::Zero
  })
})

$win.Add_Closed({
  [OverlayBridge]::Stop()
  if ($script:hwnd -ne [IntPtr]::Zero) {
    [OverlayWin32]::UnregisterHotKey($script:hwnd, [OverlayWin32]::HOTKEY_LOCK_ID) | Out-Null
  }
})

[OverlayBridge]::StartBackground($HubUrl)

$serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$serializer.MaxJsonLength = 262144
$script:lastRaw = ''

$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(140)
$timer.Add_Tick({
  # Drain stdin commands from Hub
  $cmdLine = ''
  while ([OverlayBridge]::CmdQueue.TryDequeue([ref]$cmdLine)) {
    try {
      $c = $serializer.DeserializeObject($cmdLine)
      switch ($c['cmd']) {
        'quit' { $timer.Stop(); $win.Close(); return }
        'show' { $script:userHidden = $false; $script:lastRaw = '' }
        'hide' { $script:userHidden = $true; Set-OverlayVisible $false }
        'lock' { Set-ClickThrough $true }
        'unlock' { Set-ClickThrough $false; if ($script:shown) { $toolbar.Opacity = 1.0 } }
        'toggle_lock' { Set-ClickThrough (-not $script:locked); if (-not $script:locked -and $script:shown) { $toolbar.Opacity = 1.0 } }
        'position' { if ($c['position']) { Apply-Preset ([string]$c['position']) } }
      }
    } catch {}
  }

  $raw = [OverlayBridge]::LatestJson
  if ($null -eq $raw -or $script:userHidden) {
    Set-OverlayVisible $false
    return
  }
  if ($raw -eq $script:lastRaw) { return }
  $script:lastRaw = $raw
  try { $st = $serializer.DeserializeObject($raw) } catch { return }

  if ($null -ne $st -and $st['desktopOverlay'] -ne $false) {
    $active = [bool]$st['active']
    $mode = [string]$st['mode']
    $cur = [string]$st['currentLine']
    $next = [string]$st['nextLine']
    $trans = [string]$st['currentTranslation']
    $cap = [string]$st['caption']
    $track = $st['track']
    $title = if ($track -and $track['title']) { [string]$track['title'] } else { '' }
    $artist = if ($track -and $track['artist']) { [string]$track['artist'] } else { '' }

    $primary = ''
    $secondary = ''
    if ($active) {
      if ($mode -eq 'lyrics') {
        if ($cur) {
          $primary = $cur
          $secondary = if ($trans) { $trans } elseif ($next) { $next } else { '' }
        } elseif ($title) {
          $primary = "♪ $title" + $(if ($artist) { " · $artist" } else { '' })
          $secondary = '正在实时听唱定位歌词…'
        }
      } elseif ($mode -eq 'asr' -and $cur) {
        $primary = $cur
        $secondary = if ($title) { "♪ $title" + $(if ($artist) { " · $artist" } else { '' }) } else { '实时人声听写' }
      } elseif ($mode -eq 'captions' -and $cap) {
        $primary = $cap
        $secondary = ''
      } elseif ($mode -eq 'listening') {
        $primary = if ($title) { "♪ $title" } else { '正在听歌识曲…' }
        $secondary = '网易云 + Shazam + 实时人声同步识别中'
      }
    }

    if ($primary) {
      if ($mainLine.Text -ne $primary) { $mainLine.Text = $primary }
      if ($subLine.Text -ne $secondary) { $subLine.Text = $secondary }
      $tag = if ($title) { "♪ $title" + $(if ($artist) { " · $artist" } else { '' }) } else { '♪ Undef 桌面歌词' }
      if ($songLabel.Text -ne $tag) { $songLabel.Text = $tag }
      Set-OverlayVisible $true
    } else {
      Set-OverlayVisible $false
    }
  } else {
    Set-OverlayVisible $false
  }
})

$win.Opacity = 0.0
$timer.Start()
[Console]::Out.WriteLine('{"overlayReady":true}')
[Console]::Out.Flush()
[void]$win.ShowDialog()

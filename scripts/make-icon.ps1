param([string]$Out)

Add-Type -AssemblyName System.Drawing

$bmp = New-Object System.Drawing.Bitmap 512,512
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

function C($r,$g,$b,$a) { return [System.Drawing.Color]::FromArgb($a,$r,$g,$b) }
function Brush($r,$g,$b,$a) { return (New-Object System.Drawing.SolidBrush -ArgumentList (C $r $g $b $a)) }
function Pen($r,$g,$b,$a,$w) { return (New-Object System.Drawing.Pen -ArgumentList (C $r $g $b $a), $w) }

# Dark background with warm ember glow
$bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush -ArgumentList `
  (New-Object System.Drawing.Point 0,0), (New-Object System.Drawing.Point 512,512), (C 34 20 12 255), (C 9 7 6 255)
$g.FillRectangle($bg,0,0,512,512)

$halo = New-Object System.Drawing.Bitmap 512,512
$hg = [System.Drawing.Graphics]::FromImage($halo)
$hg.Clear([System.Drawing.Color]::Transparent)
for ($r = 220; $r -ge 20; $r -= 4) {
  $a = [int](18 * (1 - $r / 220))
  $br = Brush 255 140 40 $a
  $hg.FillEllipse($br, 256-$r, 256-$r, 2*$r, 2*$r)
  $br.Dispose()
}
$g.DrawImage($halo,0,0)
$hg.Dispose(); $halo.Dispose()

# Golden rune circle
$outer = Pen 224 166 72 255 12
$g.DrawEllipse($outer, 30,30,452,452)
$inner = Pen 224 166 72 140 3
$g.DrawEllipse($inner, 54,54,404,404)
for ($i=0; $i -lt 16; $i++) {
  $a = $i * [Math]::PI / 8
  $x1 = [int](256 + 196*[Math]::Cos($a)); $y1 = [int](256 + 196*[Math]::Sin($a))
  $x2 = [int](256 + 216*[Math]::Cos($a)); $y2 = [int](256 + 216*[Math]::Sin($a))
  $g.DrawLine($outer, $x1,$y1,$x2,$y2)
}

# Flame wings (mirrored)
$flame = Brush 255 122 32 225
$flameInner = Brush 255 205 96 235
$left = @(
  (New-Object System.Drawing.Point 256,418),
  (New-Object System.Drawing.Point 150,370),
  (New-Object System.Drawing.Point 112,244),
  (New-Object System.Drawing.Point 176,300),
  (New-Object System.Drawing.Point 160,150),
  (New-Object System.Drawing.Point 244,306)
)
$left2 = @(
  (New-Object System.Drawing.Point 256,400),
  (New-Object System.Drawing.Point 172,352),
  (New-Object System.Drawing.Point 156,262),
  (New-Object System.Drawing.Point 196,310),
  (New-Object System.Drawing.Point 190,206),
  (New-Object System.Drawing.Point 248,320)
)
function Mirror($pts) {
  $res = @()
  foreach ($p in $pts) { $mx = 512 - $p.X; $res += (New-Object System.Drawing.Point $mx,$p.Y) }
  return $res
}
$right = Mirror $left
$right2 = Mirror $left2
$g.FillPolygon($flame, $left)
$g.FillPolygon($flame, $right)
$g.FillPolygon($flameInner, $left2)
$g.FillPolygon($flameInner, $right2)

# Sword
$steel = Brush 206 220 232 255
$steelDark = Brush 120 142 160 255
$gold = Brush 232 181 88 255
$blade = @(
  (New-Object System.Drawing.Point 246,96),
  (New-Object System.Drawing.Point 266,96),
  (New-Object System.Drawing.Point 272,322),
  (New-Object System.Drawing.Point 256,356),
  (New-Object System.Drawing.Point 240,322)
)
$g.FillPolygon($steel, $blade)
$g.FillPolygon($steelDark, @(
  (New-Object System.Drawing.Point 256,96),
  (New-Object System.Drawing.Point 266,96),
  (New-Object System.Drawing.Point 272,322),
  (New-Object System.Drawing.Point 256,356)
))
$g.FillRectangle($gold, 208,322,96,18)
$g.FillRectangle((Brush 74 52 38 255), 248,340,16,74)
$g.FillPolygon($gold, @(
  (New-Object System.Drawing.Point 256,432),
  (New-Object System.Drawing.Point 272,414),
  (New-Object System.Drawing.Point 256,396),
  (New-Object System.Drawing.Point 240,414)
))

# Ember crystal
$g.FillEllipse((Brush 255 180 60 90), 226,220,60,60)
$g.FillPolygon((Brush 255 236 176 255), @(
  (New-Object System.Drawing.Point 256,222),
  (New-Object System.Drawing.Point 274,250),
  (New-Object System.Drawing.Point 256,278),
  (New-Object System.Drawing.Point 238,250)
))

$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
$rootIcon = Join-Path (Split-Path $Out -Parent) '..\icon.png'
Copy-Item $Out $rootIcon -Force
Write-Output "icon saved: $Out"
param([string]$Out)

Add-Type -AssemblyName System.Drawing

$W = 1200; $H = 630
$bmp = New-Object System.Drawing.Bitmap $W,$H
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

function C($r,$g,$b,$a) { return [System.Drawing.Color]::FromArgb($a,$r,$g,$b) }
function Brush($r,$g,$b,$a) { return (New-Object System.Drawing.SolidBrush -ArgumentList (C $r $g $b $a)) }

# Background gradient
$bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush -ArgumentList `
  (New-Object System.Drawing.Point 0,0), (New-Object System.Drawing.Point $W,$H), (C 28 16 10 255), (C 9 7 6 255)
$g.FillRectangle($bg,0,0,$W,$H)

# Ember halo on the left
for ($r = 300; $r -ge 20; $r -= 6) {
  $a = [int](12 * (1 - $r / 300))
  $br = Brush 255 140 40 $a
  $g.FillEllipse($br, 190-$r, 315-$r, 2*$r, 2*$r)
  $br.Dispose()
}

# Rune circle with emblem (reuse icon motif)
$outer = New-Object System.Drawing.Pen -ArgumentList (C 224 166 72 220), 8
$g.DrawEllipse($outer, 60,120,390,390)
for ($i=0; $i -lt 16; $i++) {
  $a = $i * [Math]::PI / 8
  $x1 = [int](255 + 170*[Math]::Cos($a)); $y1 = [int](315 + 170*[Math]::Sin($a))
  $x2 = [int](255 + 190*[Math]::Cos($a)); $y2 = [int](315 + 190*[Math]::Sin($a))
  $g.DrawLine($outer, $x1,$y1,$x2,$y2)
}
$flame = Brush 255 122 32 230
$flameInner = Brush 255 205 96 235
$left = @(
  (New-Object System.Drawing.Point 255,470), (New-Object System.Drawing.Point 165,430),
  (New-Object System.Drawing.Point 135,330), (New-Object System.Drawing.Point 190,380),
  (New-Object System.Drawing.Point 175,250), (New-Object System.Drawing.Point 245,370)
)
$right = @()
foreach ($p in $left) { $mx = 510 - $p.X; $right += (New-Object System.Drawing.Point $mx,$p.Y) }
$g.FillPolygon($flame, $left); $g.FillPolygon($flame, $right)
$g.FillRectangle((Brush 232 181 88 255), 215,380,80,14)
$g.FillRectangle((Brush 206 220 232 255), 247,180,16,210)
$g.FillPolygon((Brush 255 236 176 255), @(
  (New-Object System.Drawing.Point 255,285), (New-Object System.Drawing.Point 270,310),
  (New-Object System.Drawing.Point 255,335), (New-Object System.Drawing.Point 240,310)
))

# Title text
$fontBig = [System.Drawing.Font]::new('Georgia',72,[System.Drawing.FontStyle]::Bold)
$fontSmall = [System.Drawing.Font]::new('Georgia',24,[System.Drawing.FontStyle]::Italic)
$fontTiny = [System.Drawing.Font]::new('Georgia',18,[System.Drawing.FontStyle]::Regular)
$g.DrawString('EMBERFALL', $fontBig, (Brush 240 195 106 255), 500, 230)
$g.DrawString('Browser 3D RPG', $fontSmall, (Brush 214 195 165 255), 508, 320)
$g.DrawString('Quests - Bosses - Dungeons - Clans', $fontTiny, (Brush 180 160 135 255), 510, 370)

$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output "cover saved: $Out"
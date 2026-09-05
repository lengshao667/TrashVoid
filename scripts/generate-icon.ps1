param(
  [string]$Source = (Join-Path $PSScriptRoot '..\src\assets\trashvoid-mascot-pearl.jpg'),
  [string]$Output = (Join-Path $PSScriptRoot '..\build\trashvoid.ico'),
  [string]$Preview = ''
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$sizes = @(16, 24, 32, 48, 64, 128, 256)
$sourcePath = [IO.Path]::GetFullPath($Source)
$outputPath = [IO.Path]::GetFullPath($Output)
$outputDirectory = [IO.Path]::GetDirectoryName($outputPath)
[IO.Directory]::CreateDirectory($outputDirectory) | Out-Null

$sourceImage = [Drawing.Bitmap]::FromFile($sourcePath)
$pngImages = [Collections.Generic.List[byte[]]]::new()

function New-RoundedPath {
  param(
    [Drawing.RectangleF]$Rectangle,
    [single]$Radius
  )

  $path = [Drawing.Drawing2D.GraphicsPath]::new()
  $diameter = $Radius * 2
  $path.AddArc($Rectangle.X, $Rectangle.Y, $diameter, $diameter, 180, 90)
  $path.AddArc($Rectangle.Right - $diameter, $Rectangle.Y, $diameter, $diameter, 270, 90)
  $path.AddArc($Rectangle.Right - $diameter, $Rectangle.Bottom - $diameter, $diameter, $diameter, 0, 90)
  $path.AddArc($Rectangle.X, $Rectangle.Bottom - $diameter, $diameter, $diameter, 90, 90)
  $path.CloseFigure()
  return $path
}

function New-IconBitmap {
  param(
    [int]$Size,
    [Drawing.Image]$Image
  )

  $canvas = [Drawing.Bitmap]::new($Size, $Size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [Drawing.Graphics]::FromImage($canvas)
  try {
    $graphics.Clear([Drawing.Color]::Transparent)
    $graphics.CompositingMode = [Drawing.Drawing2D.CompositingMode]::SourceOver
    $graphics.CompositingQuality = [Drawing.Drawing2D.CompositingQuality]::HighQuality
    $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::HighQuality

    $tileInset = [Math]::Max(1, [int][Math]::Round($Size * 0.035))
    $tileRect = [Drawing.RectangleF]::new($tileInset, $tileInset, $Size - 2 * $tileInset, $Size - 2 * $tileInset)
    $tilePath = New-RoundedPath -Rectangle $tileRect -Radius ([single]($Size * 0.19))
    $tileBrush = [Drawing.Drawing2D.LinearGradientBrush]::new(
      $tileRect,
      [Drawing.Color]::FromArgb(255, 11, 23, 51),
      [Drawing.Color]::FromArgb(255, 57, 120, 246),
      42
    )
    $glowBrush = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(82, 34, 211, 238))
    $tilePen = [Drawing.Pen]::new([Drawing.Color]::FromArgb(220, 88, 226, 255), [Math]::Max(1, $Size * 0.018))
    try {
      $graphics.FillPath($tileBrush, $tilePath)
      $graphics.SetClip($tilePath)
      $graphics.FillEllipse($glowBrush, $Size * 0.34, -$Size * 0.1, $Size * 0.82, $Size * 0.82)
      $graphics.ResetClip()
      $graphics.DrawPath($tilePen, $tilePath)
    } finally {
      $tilePen.Dispose()
      $glowBrush.Dispose()
      $tileBrush.Dispose()
      $tilePath.Dispose()
    }

    $plateInset = [Math]::Max(2, [int][Math]::Round($Size * 0.105))
    $plateSize = $Size - 2 * $plateInset
    $plateRect = [Drawing.Rectangle]::new($plateInset, $plateInset, $plateSize, $plateSize)
    $shadowOffset = [Math]::Max(1, [int][Math]::Round($Size * 0.018))
    $shadowRect = [Drawing.Rectangle]::new($plateRect.X, $plateRect.Y + $shadowOffset, $plateRect.Width, $plateRect.Height)
    $shadowBrush = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(48, 3, 13, 35))
    $platePath = [Drawing.Drawing2D.GraphicsPath]::new()
    $platePen = [Drawing.Pen]::new([Drawing.Color]::FromArgb(235, 89, 222, 252), [Math]::Max(1, $Size * 0.014))
    try {
      $graphics.FillEllipse($shadowBrush, $shadowRect)
      $platePath.AddEllipse($plateRect)
      $graphics.SetClip($platePath)
      $graphics.DrawImage($Image, $plateRect)
      $graphics.ResetClip()
      $graphics.DrawEllipse($platePen, $plateRect)
    } finally {
      $platePen.Dispose()
      $platePath.Dispose()
      $shadowBrush.Dispose()
    }

    return $canvas
  } finally {
    $graphics.Dispose()
  }
}

try {
  foreach ($size in $sizes) {
    $canvas = New-IconBitmap -Size $size -Image $sourceImage
    $stream = [IO.MemoryStream]::new()
    try {
      $canvas.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
      $pngImages.Add($stream.ToArray())
    } finally {
      $stream.Dispose()
      $canvas.Dispose()
    }
  }

  if ($Preview) {
    $previewPath = [IO.Path]::GetFullPath($Preview)
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($previewPath)) | Out-Null
    $previewImage = New-IconBitmap -Size 1024 -Image $sourceImage
    try {
      $previewImage.Save($previewPath, [Drawing.Imaging.ImageFormat]::Png)
    } finally {
      $previewImage.Dispose()
    }
  }
} finally {
  $sourceImage.Dispose()
}

$fileStream = [IO.File]::Open($outputPath, [IO.FileMode]::Create, [IO.FileAccess]::Write)
$writer = [IO.BinaryWriter]::new($fileStream)
try {
  $writer.Write([UInt16]0)
  $writer.Write([UInt16]1)
  $writer.Write([UInt16]$sizes.Count)

  $offset = 6 + (16 * $sizes.Count)
  for ($index = 0; $index -lt $sizes.Count; $index += 1) {
    $size = $sizes[$index]
    $imageBytes = $pngImages[$index]
    $writer.Write([byte]$(if ($size -eq 256) { 0 } else { $size }))
    $writer.Write([byte]$(if ($size -eq 256) { 0 } else { $size }))
    $writer.Write([byte]0)
    $writer.Write([byte]0)
    $writer.Write([UInt16]1)
    $writer.Write([UInt16]32)
    $writer.Write([UInt32]$imageBytes.Length)
    $writer.Write([UInt32]$offset)
    $offset += $imageBytes.Length
  }

  foreach ($imageBytes in $pngImages) {
    $writer.Write($imageBytes)
  }
} finally {
  $writer.Dispose()
  $fileStream.Dispose()
}

Write-Output $outputPath

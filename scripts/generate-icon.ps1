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
    $tileBrush = [Drawing.SolidBrush]::new([Drawing.Color]::White)
    $tilePen = [Drawing.Pen]::new([Drawing.Color]::FromArgb(210, 41, 190, 229), [Math]::Max(1, $Size * 0.012))
    $subjectInset = [Math]::Max(1, [int][Math]::Round($Size * 0.055))
    $subjectRect = [Drawing.Rectangle]::new($subjectInset, $subjectInset, $Size - 2 * $subjectInset, $Size - 2 * $subjectInset)
    try {
      $graphics.FillPath($tileBrush, $tilePath)
      $graphics.SetClip($tilePath)
      $graphics.DrawImage($Image, $subjectRect)
      $graphics.ResetClip()
      $graphics.DrawPath($tilePen, $tilePath)
    } finally {
      $tilePen.Dispose()
      $tileBrush.Dispose()
      $tilePath.Dispose()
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

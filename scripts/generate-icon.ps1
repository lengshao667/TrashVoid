param(
  [string]$Source = (Join-Path $PSScriptRoot '..\src\assets\trashvoid-mascot.png'),
  [string]$Output = (Join-Path $PSScriptRoot '..\build\trashvoid.ico')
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

try {
  foreach ($size in $sizes) {
    $canvas = [Drawing.Bitmap]::new($size, $size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [Drawing.Graphics]::FromImage($canvas)
    $stream = [IO.MemoryStream]::new()
    try {
      $graphics.Clear([Drawing.Color]::Black)
      $graphics.CompositingMode = [Drawing.Drawing2D.CompositingMode]::SourceOver
      $graphics.CompositingQuality = [Drawing.Drawing2D.CompositingQuality]::HighQuality
      $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::HighQuality

      $scale = [Math]::Min($size / $sourceImage.Width, $size / $sourceImage.Height) * 1.16
      $width = [Math]::Max(1, [int][Math]::Round($sourceImage.Width * $scale))
      $height = [Math]::Max(1, [int][Math]::Round($sourceImage.Height * $scale))
      $x = [int](($size - $width) / 2)
      $y = [int](($size - $height) / 2)
      $graphics.DrawImage($sourceImage, $x, $y, $width, $height)
      $canvas.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
      $pngImages.Add($stream.ToArray())
    } finally {
      $stream.Dispose()
      $graphics.Dispose()
      $canvas.Dispose()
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

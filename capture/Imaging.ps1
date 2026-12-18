# Imaging.ps1
#
# Pixel-level helpers for cropping, upscaling, de-italicizing and thresholding
# scoreboard regions, plus the thumbprint maths behind hero portrait matching.
#
# The heavy per-pixel work lives in an inline C# class rather than PowerShell
# loops: one thresholded name crop is ~400k pixels, and GetPixel/SetPixel
# would take seconds per region. Add-Type uses the compiler that ships with
# .NET, so this still needs nothing installed.

Add-Type -AssemblyName System.Drawing

if (-not ("OwImaging" -as [type])) {
    Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class OwImaging
{
    // Crop rect out of src and return it scaled up, optionally sheared to undo
    // the scoreboard font's italic slant and/or hard-thresholded to
    // black-on-white. Upscaling matters because Windows' OCR engine is tuned
    // for document-sized text and drops glyphs much below ~40px tall.
    public static Bitmap Prepare(Bitmap src, Rectangle rect, int scale, float shear, int threshold)
    {
        int w = rect.Width * scale;
        int h = rect.Height * scale;
        // Shear slides the bottom of the crop sideways, so pad to avoid
        // clipping, plus a quiet margin the OCR engine likes around text.
        int padX = (int)(Math.Abs(shear) * h) + 16;
        int padY = 12;

        Bitmap dst = new Bitmap(w + padX * 2, h + padY * 2, PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(dst))
        {
            g.Clear(threshold > 0 ? Color.White : Color.Black);
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            if (shear != 0f) g.Transform = new Matrix(1f, 0f, shear, 1f, 0f, 0f);
            g.DrawImage(src, new Rectangle(padX, padY, w, h), rect, GraphicsUnit.Pixel);
        }

        if (threshold > 0) ThresholdInPlace(dst, threshold);
        return dst;
    }

    // Scoreboard text is near-white over saturated team colour. Collapsing to
    // pure black-on-white drops the colour entirely, which helps a lot on the
    // stylised name font. It hurts the stat columns, so callers pass 0 there.
    private static void ThresholdInPlace(Bitmap bmp, int threshold)
    {
        Rectangle r = new Rectangle(0, 0, bmp.Width, bmp.Height);
        BitmapData d = bmp.LockBits(r, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
        try
        {
            int bytes = Math.Abs(d.Stride) * bmp.Height;
            byte[] buf = new byte[bytes];
            Marshal.Copy(d.Scan0, buf, 0, bytes);
            for (int i = 0; i < bytes; i += 4)
            {
                int lum = (buf[i + 2] * 299 + buf[i + 1] * 587 + buf[i] * 114) / 1000;
                byte v = lum > threshold ? (byte)0 : (byte)255;
                buf[i] = v; buf[i + 1] = v; buf[i + 2] = v; buf[i + 3] = 255;
            }
            Marshal.Copy(buf, 0, d.Scan0, bytes);
        }
        finally { bmp.UnlockBits(d); }
    }

    private static byte[] GetPixels(Bitmap bmp, out int stride)
    {
        Rectangle r = new Rectangle(0, 0, bmp.Width, bmp.Height);
        BitmapData d = bmp.LockBits(r, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            stride = d.Stride;
            int bytes = Math.Abs(d.Stride) * bmp.Height;
            byte[] buf = new byte[bytes];
            Marshal.Copy(d.Scan0, buf, 0, bytes);
            return buf;
        }
        finally { bmp.UnlockBits(d); }
    }

    // --- Hero portrait matching ------------------------------------------
    //
    // Reference art is transparent-background PNG; scoreboard crops sit on a
    // solid blue/red team colour. Comparing raw RGB therefore mostly compares
    // backgrounds, which is why matching used to return whichever hero shared
    // an overall tint. Two things fix it: only opaque reference pixels take
    // part, and each thumbprint is normalised to zero mean / unit variance so
    // brightness and tint cancel and only structure is compared.

    // Downscale rect to size x size and return interleaved R,G,B floats.
    // When alphaMask is supplied it receives the source alpha per pixel.
    public static float[] Thumbprint(Bitmap src, Rectangle rect, int size, byte[] alphaMask)
    {
        using (Bitmap small = new Bitmap(size, size, PixelFormat.Format32bppArgb))
        {
            using (Graphics g = Graphics.FromImage(small))
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.CompositingMode = CompositingMode.SourceCopy;
                g.DrawImage(src, new Rectangle(0, 0, size, size), rect, GraphicsUnit.Pixel);
            }
            int stride;
            byte[] buf = GetPixels(small, out stride);
            float[] outp = new float[size * size * 3];
            int k = 0;
            for (int y = 0; y < size; y++)
            {
                int row = y * stride;
                for (int x = 0; x < size; x++)
                {
                    int i = row + x * 4;
                    if (alphaMask != null) alphaMask[y * size + x] = buf[i + 3];
                    outp[k++] = buf[i + 2];
                    outp[k++] = buf[i + 1];
                    outp[k++] = buf[i];
                }
            }
            return outp;
        }
    }

    // Mean/stddev normalise each channel independently over masked-in pixels.
    public static void Normalise(float[] t, byte[] mask, int size)
    {
        for (int c = 0; c < 3; c++)
        {
            double sum = 0, sumSq = 0; int n = 0;
            for (int p = 0; p < size * size; p++)
            {
                if (mask != null && mask[p] < 128) continue;
                float v = t[p * 3 + c];
                sum += v; sumSq += v * v; n++;
            }
            if (n == 0) continue;
            double mean = sum / n;
            double sd = Math.Sqrt(Math.Max(1e-6, sumSq / n - mean * mean));
            for (int p = 0; p < size * size; p++)
                t[p * 3 + c] = (float)((t[p * 3 + c] - mean) / sd);
        }
    }

    // Mean squared difference over masked pixels. Lower is better; because
    // both sides are normalised the value is comparable across heroes.
    public static double Distance(float[] a, float[] b, byte[] mask, int size)
    {
        double sum = 0; int n = 0;
        for (int p = 0; p < size * size; p++)
        {
            if (mask != null && mask[p] < 128) continue;
            for (int c = 0; c < 3; c++)
            {
                double d = a[p * 3 + c] - b[p * 3 + c];
                sum += d * d;
            }
            n += 3;
        }
        return n == 0 ? double.MaxValue : sum / n;
    }

    // How many pixels in a region are brighter than cutoff.
    //
    // Used to tell a stat cell holding a real value from one holding nothing.
    // Overwatch draws a zero in dim grey and a real value in near-white, so a
    // count of bright pixels separates the two - which both lets genuine
    // zeroes be recorded as zero with confidence, and lets an unreadable cell
    // be flagged instead of silently becoming a zero.
    public static int CountBright(Bitmap src, Rectangle rect, int cutoff)
    {
        int count = 0;
        using (Bitmap crop = new Bitmap(rect.Width, rect.Height, PixelFormat.Format32bppArgb))
        {
            using (Graphics g = Graphics.FromImage(crop))
                g.DrawImage(src, new Rectangle(0, 0, rect.Width, rect.Height), rect, GraphicsUnit.Pixel);
            int stride;
            byte[] buf = GetPixels(crop, out stride);
            for (int y = 0; y < rect.Height; y++)
                for (int x = 0; x < rect.Width; x++)
                {
                    int i = y * stride + x * 4;
                    int lum = (buf[i + 2] * 299 + buf[i + 1] * 587 + buf[i] * 114) / 1000;
                    if (lum > cutoff) count++;
                }
        }
        return count;
    }

    // --- Role icon --------------------------------------------------------
    //
    // The white glyph at the far left of each row is a shield (Tank), three
    // vertical bars (DPS) or a cross (Support). How many separate vertical
    // runs of white the glyph has separates them without template images.
    public static int[] WhiteColumnProfile(Bitmap src, Rectangle rect, int cutoff)
    {
        int[] profile = new int[rect.Width];
        using (Bitmap crop = new Bitmap(rect.Width, rect.Height, PixelFormat.Format32bppArgb))
        {
            using (Graphics g = Graphics.FromImage(crop))
                g.DrawImage(src, new Rectangle(0, 0, rect.Width, rect.Height), rect, GraphicsUnit.Pixel);
            int stride;
            byte[] buf = GetPixels(crop, out stride);
            for (int x = 0; x < rect.Width; x++)
                for (int y = 0; y < rect.Height; y++)
                {
                    int i = y * stride + x * 4;
                    if (buf[i] > cutoff && buf[i + 1] > cutoff && buf[i + 2] > cutoff) profile[x]++;
                }
        }
        return profile;
    }

    // Isolate text by colour rather than brightness.
    //
    // The VICTORY!/DEFEAT! banner fades in *behind* the scoreboard as dark
    // gold or dark red on a near-black background. Its luminance barely
    // differs from the background, so plain thresholding finds nothing - but
    // its colour does differ strongly, so scoring each pixel on how gold or
    // how red it is separates the letters cleanly.
    public static Bitmap ColourIsolate(Bitmap src, Rectangle rect, int scale, string mode, int cutoff)
    {
        Bitmap dst = new Bitmap(rect.Width * scale + 32, rect.Height * scale + 24, PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(dst))
        {
            g.Clear(Color.White);
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.DrawImage(src, new Rectangle(16, 12, rect.Width * scale, rect.Height * scale), rect, GraphicsUnit.Pixel);
        }

        Rectangle full = new Rectangle(0, 0, dst.Width, dst.Height);
        BitmapData d = dst.LockBits(full, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
        try
        {
            int bytes = Math.Abs(d.Stride) * dst.Height;
            byte[] buf = new byte[bytes];
            Marshal.Copy(d.Scan0, buf, 0, bytes);
            for (int i = 0; i < bytes; i += 4)
            {
                int b = buf[i], gg = buf[i + 1], r = buf[i + 2];
                int score;
                if (mode == "Gold")     score = (r + gg) / 2 - b;              // gold letters
                else if (mode == "Red") score = r - (gg + b) / 2;              // red letters
                else                    score = Math.Max(Math.Max(r, gg), b)   // any saturated colour
                                              - Math.Min(Math.Min(r, gg), b);
                byte v = score > cutoff ? (byte)0 : (byte)255;
                buf[i] = v; buf[i + 1] = v; buf[i + 2] = v; buf[i + 3] = 255;
            }
            Marshal.Copy(buf, 0, d.Scan0, bytes);
        }
        finally { dst.UnlockBits(d); }
        return dst;
    }

    // Count how many pixels in a region read as the gold of a VICTORY banner
    // versus the red of a DEFEAT one.
    //
    // The banner text itself is too mangled for OCR to spell reliably, but
    // the two banners are strongly and oppositely coloured, so counting
    // pixels by hue tells them apart without reading a single letter.
    // Returns { goldCount, redCount, litCount }.
    public static int[] BannerColourCounts(Bitmap src, Rectangle rect)
    {
        int gold = 0, red = 0, lit = 0;
        using (Bitmap crop = new Bitmap(rect.Width, rect.Height, PixelFormat.Format32bppArgb))
        {
            using (Graphics g = Graphics.FromImage(crop))
                g.DrawImage(src, new Rectangle(0, 0, rect.Width, rect.Height), rect, GraphicsUnit.Pixel);
            int stride;
            byte[] buf = GetPixels(crop, out stride);
            for (int y = 0; y < rect.Height; y++)
                for (int x = 0; x < rect.Width; x++)
                {
                    int i = y * stride + x * 4;
                    int b = buf[i], gg = buf[i + 1], r = buf[i + 2];
                    int max = Math.Max(r, Math.Max(gg, b));
                    int min = Math.Min(r, Math.Min(gg, b));
                    // Ignore near-black and near-grey pixels: only actual
                    // colour carries the signal.
                    if (max < 45 || max - min < 22) continue;
                    lit++;
                    if (r < max) continue;                 // both banners are red-dominant
                    double greenRatio = gg / (double)r;
                    if (greenRatio >= 0.50 && b < gg) gold++;   // gold / amber
                    else if (greenRatio < 0.45) red++;          // crimson
                }
        }
        return new int[] { gold, red, lit };
    }

    // --- Reference portrait preparation -----------------------------------

    // Doctrine's initial source is a scoreboard-style PNG with an opaque
    // background rather than the transparent art used by the other matcher
    // references. Remove the background connected to the crop's outer edge,
    // preserving the hero in the middle as an ARGB PNG. This is intentionally
    // conservative: it is better to leave a little background than carve into
    // the hero's silhouette.
    public static void SaveEdgeBackgroundCutout(string inputPath, string outputPath)
    {
        using (Bitmap src = new Bitmap(inputPath))
        using (Bitmap dst = new Bitmap(src.Width, src.Height, PixelFormat.Format32bppArgb))
        {
            int w = src.Width, h = src.Height;
            bool[] background = new bool[w * h];
            Queue<int> pending = new Queue<int>();

            Action<int, int> seed = (x, y) => {
                int n = y * w + x;
                if (!background[n]) { background[n] = true; pending.Enqueue(n); }
            };
            for (int x = 0; x < w; x++) { seed(x, 0); seed(x, h - 1); }
            for (int y = 1; y < h - 1; y++) { seed(0, y); seed(w - 1, y); }

            int[] dx = { -1, 1, 0, 0 }, dy = { 0, 0, -1, 1 };
            while (pending.Count > 0)
            {
                int n = pending.Dequeue(), x = n % w, y = n / w;
                Color from = src.GetPixel(x, y);
                for (int d = 0; d < 4; d++)
                {
                    int nx = x + dx[d], ny = y + dy[d];
                    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
                    int nn = ny * w + nx;
                    if (background[nn]) continue;
                    Color to = src.GetPixel(nx, ny);
                    int distance = Math.Abs(from.R - to.R) + Math.Abs(from.G - to.G) + Math.Abs(from.B - to.B);
                    if (distance <= 55) { background[nn] = true; pending.Enqueue(nn); }
                }
            }

            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++)
                {
                    Color c = src.GetPixel(x, y);
                    dst.SetPixel(x, y, background[y * w + x] ? Color.FromArgb(0, c.R, c.G, c.B) : c);
                }
            dst.Save(outputPath, ImageFormat.Png);
        }
    }

    // Conservative fallback for a screenshot-style hero crop. It removes the
    // outer frame completely while retaining the full central portrait, so an
    // uncertain background segmentation can never erase the actual hero.
    public static void SaveCentreEllipseCutout(string inputPath, string outputPath)
    {
        using (Bitmap src = new Bitmap(inputPath))
        using (Bitmap dst = new Bitmap(src.Width, src.Height, PixelFormat.Format32bppArgb))
        {
            double rx = src.Width * 0.49, ry = src.Height * 0.49;
            double cx = (src.Width - 1) / 2.0, cy = (src.Height - 1) / 2.0;
            for (int y = 0; y < src.Height; y++)
                for (int x = 0; x < src.Width; x++)
                {
                    double d = Math.Sqrt(((x - cx) * (x - cx)) / (rx * rx) + ((y - cy) * (y - cy)) / (ry * ry));
                    Color c = src.GetPixel(x, y);
                    int alpha = d >= 1.0 ? 0 : d <= 0.94 ? 255 : (int)((1.0 - d) / 0.06 * 255.0);
                    dst.SetPixel(x, y, Color.FromArgb(alpha, c.R, c.G, c.B));
                }
            dst.Save(outputPath, ImageFormat.Png);
        }
    }

    // --- Layout detection -------------------------------------------------

    // Longest horizontal run of bright pixels on one scanline, used to locate
    // the scoreboard's white header bar. Returns { startX, length }.
    public static int[] LongestBrightRun(Bitmap src, int y, int fromX, int toX, int cutoff)
    {
        Rectangle r = new Rectangle(fromX, y, toX - fromX, 1);
        using (Bitmap strip = new Bitmap(r.Width, 1, PixelFormat.Format32bppArgb))
        {
            using (Graphics g = Graphics.FromImage(strip))
                g.DrawImage(src, new Rectangle(0, 0, r.Width, 1), r, GraphicsUnit.Pixel);
            int stride;
            byte[] buf = GetPixels(strip, out stride);
            int best = 0, bestStart = -1, run = -1;
            for (int x = 0; x < r.Width; x++)
            {
                int i = x * 4;
                bool bright = buf[i] > cutoff && buf[i + 1] > cutoff && buf[i + 2] > cutoff;
                if (bright) { if (run < 0) run = x; }
                else if (run >= 0) { if (x - run > best) { best = x - run; bestStart = run; } run = -1; }
            }
            if (run >= 0 && r.Width - run > best) { best = r.Width - run; bestStart = run; }
            return new int[] { bestStart < 0 ? -1 : bestStart + fromX, best };
        }
    }

    // Classify each scanline of the table as belonging to the ally block
    // (blue, +1), the enemy block (red, -1) or neither (0).
    //
    // Sampling many columns and taking the majority, rather than reading one
    // column, matters: any single column runs through something opaque on
    // some rows - the white role glyph, a portrait, a stat number - and those
    // gaps used to break one team block into several short runs.
    public static int[] TeamRowProfile(Bitmap src, int fromX, int toX, int fromY, int toY)
    {
        Rectangle r = new Rectangle(fromX, fromY, toX - fromX, toY - fromY);
        int[] outp = new int[r.Height];
        using (Bitmap band = new Bitmap(r.Width, r.Height, PixelFormat.Format32bppArgb))
        {
            using (Graphics g = Graphics.FromImage(band))
                g.DrawImage(src, new Rectangle(0, 0, r.Width, r.Height), r, GraphicsUnit.Pixel);
            int stride;
            byte[] buf = GetPixels(band, out stride);
            int step = Math.Max(1, r.Width / 48);
            for (int y = 0; y < r.Height; y++)
            {
                int row = y * stride, blue = 0, red = 0, n = 0;
                for (int x = 0; x < r.Width; x += step)
                {
                    int i = row + x * 4;
                    int b = buf[i], rr = buf[i + 2];
                    if (b > rr + 25 && b > 60) blue++;
                    else if (rr > b + 25 && rr > 60) red++;
                    n++;
                }
                if (blue * 2 > n) outp[y] = 1;
                else if (red * 2 > n) outp[y] = -1;
                else outp[y] = 0;
            }
        }
        return outp;
    }
}
'@
}

function Get-BitmapFromFile {
    # Read via a MemoryStream rather than Bitmap.FromFile, which would hold a
    # lock on the source file for the bitmap's whole lifetime.
    param([string]$Path)
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    New-Object System.Drawing.Bitmap((New-Object System.IO.MemoryStream(, $bytes)))
}

function New-Rect([int]$X, [int]$Y, [int]$W, [int]$H) {
    New-Object System.Drawing.Rectangle($X, $Y, $W, $H)
}

function New-CenteredRect([double]$CenterX, [double]$CenterY, [double]$W, [double]$H) {
    New-Object System.Drawing.Rectangle([int]($CenterX - $W / 2), [int]($CenterY - $H / 2), [int]$W, [int]$H)
}

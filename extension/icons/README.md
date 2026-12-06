# Zero Trust Bridge icon

The cyan shield represents the approval boundary; the ivory bridge represents the connection to a local workspace. The navy interior preserves contrast on light and dark toolbars. The exterior is transparent.

`source.png` is the selected generated master. `icon-16.png`, `icon-32.png`, `icon-48.png`, and `icon-128.png` are Lanczos downscales used by both the extension manifest and toolbar action. ImageMagick is only needed to regenerate sizes, not to run the extension.

Generated with the built-in ImageGen tool, then refined with this final edit prompt:

> Edit this extension icon for production use. Preserve the centered cyan shield and ivory bridge silhouette, proportions, square composition and transparent exterior. Fill the entire shield interior with solid deep navy #0f172a so the ivory bridge stays legible on both white and dark browser toolbars. Clean up all scattered speckles/fragments and rough alpha edges. Use completely flat solid colors: cyan shield edge #38bdf8, navy interior #0f172a, ivory bridge #f1f5f9. Bold smooth geometric edges. No gradients, glow, texture, shadows, text, or new symbols. Exterior of shield genuinely transparent. One single icon, no mockup.

To regenerate the installed sizes:

```bash
for size in 16 32 48 128; do
  magick extension/icons/source.png -filter Lanczos -resize "${size}x${size}" "extension/icons/icon-${size}.png"
done
```

# Recto identity

**Write in Recto. Publish with Quarto.**

In a book read from left to right, the recto is the right-hand page. That page forms the **R** in Recto. The orange page on the left lifts at the spine and settles back down. The remaining letters use outlines from Source Serif 4, the typeface used in the paper view.

## Motion in the app

- The welcome screen opens the book once and reveals the name. The first page lift starts after 2.35 seconds and repeats every four seconds. The toolbar stays still while this logo is visible.
- In the editor and detached viewer, only the orange page moves. On narrow screens the toolbar shows just the open-book R.
- The final frame is the default SVG. The animation runs only when the system allows motion. Dark mode replaces teal (`#006f62`) with ivory (`#fffdf6`) and keeps the orange page (`#ef9163`).

[BrandMark.tsx](../apps/web/src/components/BrandMark.tsx) contains the inline artwork. [brand.css](../apps/web/src/components/brand.css) controls the page turn, lettering and lift. Open the app to preview the animation, then select **Try an example** to see it at toolbar size.

## Static icons

- [Open-book R](../apps/web/public/brand/recto-mark.svg) and [monochrome pinned tab](../apps/web/public/brand/recto-mask.svg)
- [Favicon](../apps/web/public/favicon.svg) with simplified shapes on a 16-unit grid and a dark variant
- [Browser](../apps/web/public/brand/recto-32.png), [Apple touch](../apps/web/public/brand/recto-180.png) and [install icons](../apps/web/public/manifest.webmanifest)

To rebuild the PNGs with librsvg, run the following from the repository root. The touch icon has an opaque ivory background and padding for rounded corners.

```sh
cd apps/web/public
rsvg-convert -w 32 favicon.svg -o brand/recto-32.png
rsvg-convert -w 144 --page-width 180 --page-height 180 --top 18 --left 18 -b '#fffdf6' brand/recto-mark.svg -o brand/recto-180.png
for size in 192 512; do
  rsvg-convert -w "$size" brand/recto-mark.svg -o "brand/recto-$size.png"
done
```

The [After Effects files](./after-effects/) archive the earlier rooted pilcrow and its previews. The app uses no animation runtime or external assets for its logo.

# Third-party notices

Recto can be distributed with the following independently maintained components:

- Pandoc and `pandoc-wasm`, GPL-2.0-or-later.
- isomorphic-git, MIT.
- fflate, MIT.
- CodeMirror, MIT.
- Yjs, y-protocols, y-codemirror.next and lib0, MIT.
- KaTeX, MIT.
- ProseMirror, MIT.
- React, MIT.
- DOMPurify, MPL-2.0 OR Apache-2.0.
- PDF.js, Apache-2.0.
- typst.ts, Apache-2.0.
- Source Serif 4 by Adobe, SIL Open Font License 1.1. The bundled regular TrueType font is from the upstream `release` branch. Its SHA-256 is `e5a4ee6a3d87bb9024796be390c6771e2a0eb1883dae25effaf57ca01668e24b`.
- The [17 unmodified PDF fallback fonts](./packages/export/src/assets/typst/) come from [Typst assets v0.13.1](https://github.com/typst/typst-assets/tree/v0.13.1/files/fonts). DejaVu Sans Mono uses the Bitstream Vera and Arev font terms, Libertinus Serif uses the SIL Open Font License 1.1, and New Computer Modern uses the GUST Font License 1.0.

The [PDF font licenses and copyright notices](./apps/web/public/pdf-font-licenses.txt) ship with the web app.

The production dependency lockfile is authoritative for exact versions. Distributions must include all license texts required by those versions.

# Third-party DjVu decoder

Folio loads DjVu files with **DjVu.js 0.5.4**, by RussCoder, inside a separate
Web Worker. The release script is unmodified, fetched from the upstream
GitHub Pages branch at blob `c3f211e0edc4ea1bc8fb4986f045b7fbd281175e`;
the matching release is [L.0.5.4_V.0.10.1](https://github.com/RussCoder/djvujs/releases/tag/L.0.5.4_V.0.10.1).

- Upstream source revision: [b41bd0557bd5b0376b56c8bd0bd0ffde6104405f](https://github.com/RussCoder/djvujs/tree/b41bd0557bd5b0376b56c8bd0bd0ffde6104405f/library)
- Source and build files: `source/library/` (run `npm ci` and `npm run build` there; the upstream build emits `dist/djvu.js`).
- Upstream license and notices: `source/LICENSE.md`, `source/GNU_GPL_v2` (GPL 2.0 or later for the library).
- The worker interface in `../../js/djvu-worker.js` runs the decoder locally and
  provides open, page dimensions, bitmap, OCR text and outline operations over
  messages. No external URLs or remote DjVu parts are accepted.

The DjVu.js bundle includes pngjs 5.0.0 (MIT). Its source and license are in
`source/pngjs/` and the published package is
[available here](https://registry.npmjs.org/pngjs/-/pngjs-5.0.0.tgz).
Source revision: [c3a2ba2cc5e0e95c0f2dd8d31a4a4c7f9dc09dd1](https://github.com/pngjs/pngjs/tree/c3a2ba2cc5e0e95c0f2dd8d31a4a4c7f9dc09dd1).
The DjVu.js npm lockfile pins the build tooling and package.

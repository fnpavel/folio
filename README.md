# Folio — PDF, EPUB and DjVu

This branch expands the existing page-based 3D reader without changing its
bookshelf or PDF engine.

## Open books

Serve the repo with a static web server (e.g. VS Code Live Server at localhost,
or HTTPS). Use **Add books**, drag files onto the shelf, or add a folder. The
picker, folders and supported web-app file handlers now accept:

- PDF (`.pdf`), as before.
- EPUB 2/3 (`.epub`): metadata, cover, XHTML spine, chapter navigation (EPUB 3
  nav or EPUB 2 NCX), pagination, inline images and basic typographic styling.
- Bundled DjVu (`.djvu`, `.djv`): scanned pages, rotated pages, embedded table
  of contents and searchable/selectable text when the file contains OCR.

All opening and rendering happens on the device. After the app has been
cached, the additional decoders are available offline. No conversion service,
CDN or file upload is used.

Reading position, bookmarks and Folio's page-based marks are available for all
three formats. Backups keep the original files, not converted PDFs, and retain
the metadata and marks. Existing PDF-only backups remain valid.

## Format-specific limits

EPUB is typeset into consistent 600×840 logical pages so the physical Folio
leaves and marks have stable page coordinates as you zoom or resize. It is not
a full browser EPUB layout engine: publisher CSS, embedded fonts, complex
tables, interactive content, fixed-layout positioning, and some advanced
scripts/RTL layouts are not reproduced exactly. DRM-encrypted content is not
supported. Pagination can vary slightly across devices for characters requiring
system fallback fonts. Backups retain original EPUB contents.

DjVu must be a self-contained, bundled file; an indirect DjVu index that points
to separate component files is rejected. There is no built-in OCR for image-only
scans. Embedded text geometry is approximate. Very large individual scan pages
may be rejected to avoid excessive pixel allocations.

The existing annotated-PDF export remains unchanged. For EPUB and DjVu the
export button downloads the original file, with marks kept in Folio and in
library backups (not embedded into the source file).

DjVu.js is vendored for offline use. See
[vendor/djvu/README.md](vendor/djvu/README.md) for source, GPL and MIT notices.

## Verification

Serve the folder and open `tests/formats.html` to run the synthetic EPUB smoke
checks and render your own files without changing the library.

- Import a PDF, EPUB and bundled DjVu together; open each and turn pages.
- Verify EPUB chapter navigation and searchable text; verify DjVu OCR and
  outlines using a file containing them.
- Import the same files again: no duplicate books should appear.
- Mark a page, add a bookmark, close/reopen, make a backup, restore it into
  another browser profile and compare reading position, marks and original
  file bytes.
- Try an old PDF-only backup.
- After the service worker reports that the app is cached, disconnect from
  the network, reload the app and open each format.

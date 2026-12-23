# Folio — folder-based desktop library

Read PDF, EPUB and DjVu in the existing 3D bookshelf, while keeping every original book exactly where it is on disk.
This branch is a local Windows edition and leaves the PDF-only main branch unchanged.

## Start on Windows

1. Install **Node.js 18 or newer** if it is not already installed. No npm install or package downloads are needed.
2. Extract or clone the entire branch to a writable application folder.
3. Double-click **Start-Folio.cmd**. Folio opens at **http://127.0.0.1:8765**. Keep the command window open while reading.

You can also run `node folio-local.cjs` in the application folder. Use `--no-browser` to prevent automatic browser opening, or `--port 8766` to select a different port.

Do not open `index.html` directly or use VS Code Live Server for this branch; the local file service is required to read original files, create shortcuts, and save application data. The service only listens on the loopback interface, requires an app session token for library operations, rejects foreign origins, and does not expose the data folder as static web content. No book uploads or internet connection are required.

## Add and organize books

Use **Add books** or **Add a folder**. The Windows picker returns the true original paths. A folder becomes a shelf, with nested folders as sections. Supported extensions: `.pdf`, `.epub`, `.djvu`, `.djv`.

Folio reads the original file when it needs a page. It does not move, rename, modify, or duplicate the original. Each book gets a real Windows `.lnk` pointing to the selected original, not a copy of the book. In book details, **Show original** reveals the source in Explorer; **Relink original** reconnects a moved or renamed file. Settings also has a **Relink missing books from a folder** action, which matches the original content by SHA-256 even if filenames change. The file must match exactly to protect page-relative annotations. If the contents are intentionally revised, import the revised file as a new book instead.

Browser file drag-and-drop does not expose an absolute filesystem path. Dropping books opens the native picker; select those originals there. ZIP backup files can be dropped directly.

## Application data

The service creates this folder next to `index.html` automatically:

```
Folio/
  Start-Folio.cmd
  folio-local.cjs
  index.html
  library-data/
    metadata/
      <book-id>.json
    annotations/
      <book-id>/
        <page>.json
    covers/
      <book-id>.jpg
    shortcuts/
      Book Name [book-id].pdf.lnk
      Other Book [book-id].epub.lnk
    settings.json
```

The metadata JSON holds the source path and file hash, title, author, reading position, bookmarks, shelf and appearance settings. Annotations are separate page JSON files. Only a small JPEG cover preview is saved for the bookshelf. Rendered page and search caches exist **only in memory**, not on disk or in IndexedDB. Settings are saved in the application folder too.

**Remove from Folio** deletes only the entry's metadata, annotations, cover, and shortcut, never the original file. If a source disappears, its metadata and marks stay available for relinking. The `library-data/` folder is git-ignored to prevent accidental publication of personal paths and data. Settings → **Open application library folder** opens it directly in Explorer.

## Backup and migration

- **Settings → Metadata backup** exports a ZIP containing metadata, annotations, shelves, settings and cover previews, **not original books**.
- Restoring that ZIP reconnects original paths whose files still match their stored hash. On another computer or after reorganizing folders, use the folder relink action.
- Existing Folio v1 backups (including PDF-only and mixed-format backups) can be imported. Folio restores the metadata and marks without extracting books inside the app. Use **Relink missing books from a folder** to match your original collection. If you no longer have the originals, extract the old backup's book folder to a location you choose and relink it.
- Back up the original book folders independently. The metadata backup is intentionally not a replacement for them.

## Format-specific limits

The original PDF backend and annotated PDF export are retained. EPUB is paginated into consistent page geometry and supports text, basic formatting, images and chapter navigation; publisher CSS, advanced scripts, embedded fonts and fixed-layout positioning may not be reproduced. DRM-encrypted EPUB is unsupported. DjVu must be bundled; searchable text requires embedded OCR. For EPUB and DjVu, the export button exports the original and marks remain in Folio.

The vendored offline DjVu decoder is [DjVu.js 0.5.4](vendor/djvu/README.md), with its sources and license notices included.

## Tests

Run `node --test tests/local-library.test.cjs` from the application folder. Uses disposable files and checks native shortcut targets, original-file preservation, marks/settings persistence, recursive mixed-format selection, exact-content relinking, backup restoration and the local HTTP handler. The tests exercise requests in-process so they can run without network sockets.

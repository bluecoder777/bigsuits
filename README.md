# bigsuits

Add, delete and rearrange PDF pages, and turn images into PDFs, in the browser. Files are never uploaded.

```
npm install
npm run dev      # work on it locally
npm test         # tests for page ordering and the PDFs it writes
npm run check    # type check
npm run build    # static site in dist/, ready for any web host
```

## How it works

- `src/lib/pdf-view.ts` opens PDFs and draws page thumbnails with pdf.js.
- `src/lib/compress.ts` scales pictures down and re-encodes them as JPEG when compression is on. It uses WebAssembly (`@jsquash/jpeg`), not a canvas, because LibreWolf scrambles what a canvas gives back.
- `src/lib/worker-url.ts` starts the workers so that they follow the same content security policy as the page.
- `src/lib/image-view.ts` opens images. JPEG and PNG go into the PDF at full quality, minus photo metadata such as location. Other formats are converted first.
- `src/lib/editor.svelte.ts` holds the page list, selection and undo history. Edits only change this list.
- `src/lib/build-pdf.ts` writes the final PDF with pdf-lib, in a web worker. The first PDF is edited in place to keep its bookmarks, form fields and links. Pages from other PDFs are copied in. Deleted pages are removed from the file, not just hidden.
- `vite.config.ts` adds a content security policy to the built page, so the browser blocks any request to another site.

## Known limits

- Compression only shrinks pictures. Print-colour (CMYK) images, JPEG 2000 and fax-style scans are kept as they are, so PDFs made of those barely shrink.
- Bookmarks and fillable form fields from the second PDF onwards are not carried over; the pages keep their look.
- HEIC photos (the iPhone default) only open in browsers that support them, mainly Safari.
- Editing a digitally signed PDF invalidates its signature.
- Password-protected PDFs are saved without a password.

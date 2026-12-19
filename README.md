# Lock Codes

A tiny offline PWA for tracking which 4-digit codes (0000-9999) you have tried on a lock.

- **Tracker**: Next marks the code tried and moves on; Prev goes back. Type any code to jump to it or log it.
- **It worked**: saves the winning code with a small celebration.
- **History**: progress, a map of all 10,000 codes, recent attempts, and "was this code tried?".
- **Backup**: data stays on the device (IndexedDB). Export/Import a JSON file.

No build step. Serve the folder (e.g. GitHub Pages) and on iPhone open it in Safari, then Share > Add to Home Screen.
Bump `VERSION` in `sw.js` when you change files so installed copies update.

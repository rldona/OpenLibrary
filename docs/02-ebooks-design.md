# Ebooks — design

> Status (2026-12-24): **E0 (trial, §14; `apps/server/scripts/ebooks-trial.mjs`), E1 (list on the web, §15), E2 (data, covers and corrections, §16), E3 (sync and Android, §17) and the owner's marks (favorites, notes and hiding, §18) and "Also on paper" (§19) are done.** The sections below describe the whole feature. The open decisions are in §12. Claims about Google come from its documentation (§13) or from that trial.

## 1. Goal

A section with the owner's electronic books (EPUB, PDF, audiobooks, comics…). The files live in the owner's Google Drive, and the list follows what is there: adding a file to Drive adds the book, deleting it removes the book.

**In the first version**: list, search, filter, details, cover, opening the book in Drive, correcting its data, offline browsing on Android.

**Not in the first version**: reading or playing books inside the app, uploading, renaming or moving files, converting formats, reading status (§12), other clouds.

**Rules**

- ER1. Drive is the reference for *which* books exist. The app never writes to the ebooks folder.
- ER2. The owner is the reference for *what a book is called*. A field the owner corrected is never overwritten by a scan.
- ER3. An incomplete or failed scan never removes anything.
- ER4. Ebooks are not copies: they have no shelf, condition or price, and do not count in the collection's figures.

## 2. Access to Drive

The backups use the `drive.file` permission, which only covers files the app created or the owner picked one by one. It cannot follow a folder: developers report that picking a folder does not give access to the files already inside it. Something else is needed.

| Option | What the server can read | What the owner sees | Drawbacks |
|---|---|---|---|
| **A. Service account + shared folder (recommended)** | Only the folder shared with it | Shares the folder with an e-mail address, as Viewer | A key to keep in the server; Google blocks these keys by default in organisations created since May 2024 |
| B. OAuth with `drive.readonly`, separate project in *Personal mode* | The **whole** Drive, read-only | Google's consent screen, without the "unverified app" warning | A leaked token exposes everything; needs a new Google Cloud project, because an existing one cannot be switched |
| C. OAuth with `drive.readonly`, current project | The whole Drive, read-only | The "unverified app" warning | As B, and it mixes with the backups' project |
| D. `drive.file` + picking files | The files picked | Picks every new book by hand | The list does not update itself: fails the goal |

**A** is the only one that is both automatic and limited to one folder. A service account is a Google identity that belongs to the app: it sees nothing until something is shared with it, and access ends when the owner stops sharing. It is free and involves no consent screen or expiring authorisation. Google's documentation does not describe this exact use; on its developer forum it is described as the standard way to read one existing folder, with nothing to submit for verification because no consent screen is involved.

Details of A:

- Setup, once: create a service account in a Google Cloud project with the Drive API enabled, create a JSON key, store it as the service variable `GOOGLE_SERVICE_ACCOUNT_KEY` (through `--stdin`, like the OAuth secret), and share the folder with its address as **Viewer**. No role in the project is needed.
- The server signs a short JWT with `node:crypto` (RS256), exchanges it for a one-hour token with the `drive.readonly` scope, and keeps that token in memory only. No new dependency.
- The key is never logged, returned by the API, or written to the database or `DATA_DIR`, so it does not travel in backups.
- The owner pastes the folder's link, or picks it from the folders shared with that address. A folder just shared takes a couple of minutes to appear in that list, but its link works at once. Its id and name are stored in `meta`.
- Shortcuts to files outside the folder, and subfolders with "limited access", cannot be read. They are counted as skipped, not treated as errors.
- If the key cannot be created, **B** is the fallback. Everything from §3 on stays the same: only the source of the token changes.

`DriveClient` today mixes tokens and REST calls. It is split into `DriveRest` (token cache and REST calls) and one subclass per source of the token: the backups' OAuth and the service account. The backups keep their own permission, token and folder.

## 3. Scanning

1. List the folder and its subfolders, breadth first, with `files.list` (1,000 per page), asking for several parents per query. A Calibre library has a folder per author and per book, so one request per folder would be far too many.
2. Ask only for the fields needed: id, name, type, size, `md5Checksum`, `modifiedTime`, parents, `webViewLink`, `thumbnailLink`.
3. Keep the known extensions (§4) and count the rest as ignored.
4. Group the files into books (§4) and compare with the database in **one transaction**, recording only real changes in the change log.
5. Queue the new and modified files for their metadata (§5).

**When**: every 6 hours, on **Refresh**, and on opening the section when the last scan is more than 15 minutes old. Only one scan at a time. The existing list is shown at once and updates when the scan ends.

**Removals** (ER3)

- Only a scan that listed every page of every folder can mark a book as missing, and only if the **next scan, at least 10 minutes later, does not find it either**. Google can answer with a partial list and no error: in the trial, 289 files right after sharing and 389 a minute later. When files are missing, that second scan is scheduled at once.
- For the first 10 minutes after choosing a folder the page says that the list may still be growing, and a second scan runs by itself.
- A missing book then leaves the list but keeps its corrections for 30 days. If the file returns, so does the book; after that it is deleted (tombstone).
- If more than 10 books *and* more than half of the list disappear in one scan, nothing is removed. The page says so and offers "Remove them" or "Keep the list". That is what an unshared folder or a moved subfolder looks like.
- If the folder itself cannot be reached, the list stays and the page explains what to do.

**Errors**: rate limits (403/429) and 5xx are retried with increasing waits; then the scan is abandoned, the error is shown and the next one starts from scratch.

**Quota**: a scan of a few thousand files takes tens of requests, against limits of hundreds of thousands of units per minute. From April 2027 Google charges for Drive API use only in projects enrolled in its *Scaled Tier*. The default tier never produces charges, so the project must stay there.

`changes.list` is not used. In the trial it reported nothing for the 100 files that became visible after sharing, and listing everything takes one request.

## 4. From files to books

| Kind | Extensions |
|---|---|
| Ebook | `epub`, `mobi`, `azw`, `azw3`, `kfx`, `fb2` |
| PDF | `pdf`, `djvu` |
| Audiobook | `m4b`, `mp3`, `m4a`, `ogg`, `opus`, `flac` |
| Comic | `cbz`, `cbr` |

Grouping, first rule that applies:

1. **Calibre folder** (it has a `metadata.opf`): one book with every format inside.
2. **Audio folder**: two or more audio files become one audiobook named after the folder. Subfolders such as `CD 1` or `Part 2` join their parent. Exception: `.m4b` files without a number in the name, which normally hold a whole book each.
3. **Same folder, same author and same title**: one book with several formats. The author's words are compared in any order, without accents, so `Orwell, George - 1984.m4b` and `George Orwell - 1984.epub` are one book, readable and listenable. Two files with the same format stay as two books: they are usually different editions.
4. Otherwise, one file is one book.

**Identity**: a book keeps its id through renames and moves inside the folder, because Drive keeps the file's id. When regrouping, a group takes the existing book that shares most files with it. A file deleted and uploaded again is recognised by its MD5.

PDFs that are not books can be **hidden** from their menu, and a "Hidden" filter brings them back.

## 5. Titles, authors and covers

The best available source fills each field:

| Source | Used for | Cost |
|---|---|---|
| `metadata.opf` | Calibre folders: title, authors, series, language, publisher, ISBN, genres | One small download |
| Inside the EPUB | Same data, and the cover | About four partial downloads, not the whole file |
| File or folder name | Everything else | None |
| `cover.jpg` / `folder.jpg` alongside | Calibre and audiobooks | One small download |
| Drive's thumbnail | PDF covers (first page) | One small download |

- **EPUB without downloading it**: an EPUB is a zip, whose index is at the end. With `Range` requests the server reads the index, then `container.xml`, the OPF and the cover. `fflate` (already used) inflates each piece; the reader of the zip index is ours.
- **Names**: the owner's files are all `Author - Title`, so the first ` - ` separates them. `Surname, Name` is turned round, and `;` or `,` between full names means several authors. A name without ` - ` becomes the title and the author stays empty: better missing than wrong.
- **Untrusted files**: limits on compressed and inflated sizes, XML parsed without DTDs or external entities (one small new dependency), images re-encoded by `sharp` like every other cover. A broken file keeps the data from its name and is not retried until it changes.
- Files are processed one at a time in the background. The queue survives a restart.
- Covers become ordinary assets. For a missing or poor one, the existing cover search (`GET /lookup/covers`) is reused as is.

This departs from BR05 (external data are proposals): with hundreds of files, reviewing each one is not realistic. It is acceptable because the data comes from the owner's own files and ER2 protects every correction.

## 6. Data model

`ebooks` is a new synced entity, separate from work/edition/copy (ER4). Stretching `copies` would force exceptions on locations, codes, retirement, statistics and import.

```
Ebook  (synced: id, version, created_at, updated_at, deleted_at)
  title, subtitle?, authors[], series?, series_index?, language?, publisher?,
  published_year?, isbn13?, subjects[], cover_asset_id?
  formats[]      { format, kind, size, files, link }   what Drive has; kind: ebook|pdf|audiobook|comic
  folder_path                                      "Novels / Le Guin"
  favorite, hidden, notes                          the owner's
  owner_fields[]                                   fields a scan must not touch (ER2)
  missing_since?                                   not found in the last complete scan (§3)

EbookFile  (server only, not synced)
  id = Drive file id, ebook_id, folder_id, name, extension, size, md5, modified_time,
  metadata_state (pending|done|failed), last_scan
```

- An edit from web or Android adds the fields to `owner_fields`. "Use the file's data" removes them.
- **Also on paper**: a badge on both sides when the ISBN matches, or the normalised title and the first author do. It is calculated, not stored.
- Scans write with no session, like server changes today, so edits still merge field by field.
- A migration adds the two tables. No existing table changes.

## 7. API

| Method | Path | Purpose |
|---|---|---|
| GET | `/ebooks?q=&kind=&author=&favorite=&hidden=&sort=&page=` | List with facets, like `/library` |
| GET / PATCH | `/ebooks/{id}` | Details; edit with `baseVersion` |
| GET | `/ebooks/source` | Address to share with, folder, last scan, counts, error |
| GET | `/ebooks/source/folders` | Folders shared with the app |
| PUT / DELETE | `/ebooks/source` | Choose the folder; disconnect |
| POST | `/ebooks/source/scan` | Refresh now (202) |
| POST | `/ebooks/source/confirm` | Answer to a large removal (§3) |

- Disconnecting asks whether to keep the list or delete it.
- `/ebooks` and `/ebooks/{id}` go into `openapi.yaml` with fixtures. `/ebooks/source*` is for the web only, like `/backups/drive*`.
- Sync gains `ebooks` in the snapshot and pull, and the op `ebook.update`. There is no create or delete: that is Drive's job.
- Errors are `HttpError` with keys in both languages.

## 8. Web

- **Ebooks** in the menu and the rail, under Library. The phone's bottom bar is already full (six entries), so there it is a **Paper | Digital** switch at the top of the Library, under the search.
- Same tools as the Library: covers/table, search, sort, chips for kind, author and favorites. Each cover carries its format (`EPUB`, `PDF`, `Audio`).
- Side panel: cover, title, authors, series, one **Open in Drive** button per format with its size, folder, notes, "Also on paper", edit, change cover, hide. An audiobook with several files opens its folder.
- Header: "312 books · updated 5 min ago" and Refresh.
- Without a folder: a three-step empty state (copy the address, share the folder, choose it).

## 9. Android

- The **Paper | Digital** switch at the top of the Library tab, under the search bar; the five tabs stay.
- List, search and details work offline from Room. "Open in Drive" launches the link, so the Drive app opens when it is installed.
- Editing, favorite and hide go through the outbox (`ebook.update`).
- `SYNC_FORMAT` goes from 4 to 5 and Room gets a migration. Older apps already skip entity types they do not know. The server is deployed before the APK.
- Choosing the folder stays on the web.

## 10. Rest of the system

- **Backups**: the tables are in the database, so the snapshot and the Drive copy include them. The book files are not copied: they are already in Drive.
- **Export/import**: `library.json` gains `ebooks`. Current importers ignore unknown sections, so the format version stays at 1. On import, ebooks are matched by Drive file id, which brings the corrections back.
- **Restore**: the next scan brings the list up to date.
- **Statistics**: one separate line ("312 digital books"); nothing is added to the existing figures (ER4).
- **Demo data**: a few ebooks, without Drive.
- **Self-hosting**: without the key the section explains how to set it up; nothing else changes.

## 11. Phases and tests

| Phase | Content | Done when |
|---|---|---|
| **E0 · Trial ✔** | The owner creates the service account and shares a folder; a script lists it, tries the partial EPUB read and a PDF thumbnail | Done 2026-12-24 (§14) |
| **E1 · List ✔** | Token source, scan, grouping, tables, API, web section, names from the files | Adding, renaming, moving and deleting in Drive show up after Refresh; an unshared folder removes nothing |
| **E2 · Data and covers ✔** | OPF, EPUB, thumbnails, corrections, cover search | A correction survives a scan; an EPUB is read without downloading it whole |
| **E3 · Android** | Sync, switch, list, details, edits | The list works in airplane mode; an offline edit reaches the server once |

Each phase is its own pull request. E1 is already useful alone.

Tests never touch the network: a fake Drive behind the injected `fetch`, with pages, folders, rate limits and cuts halfway. The main cases:

- Grouping rules as a table of folders and the books expected from them.
- Scan: unchanged scan writes nothing; cut halfway removes nothing; large removal stops; rename, move and re-upload keep the book and its corrections.
- EPUB reader: valid, no cover, truncated, wrong index, zip bomb, XML with entities.
- The key never appears in responses, logs or backups.
- Contract fixtures and sync on Android, including the upgrade from format 4.

**Risks**

| Risk | Mitigation |
|---|---|
| The key leaks | It only reads the shared folder; stop sharing or delete the key |
| Messy file names give poor titles | The EPUB's own data comes first; leave the author empty, quick editing, "without author" filter |
| Wrong grouping of audio | Rules covered by tests and tuned with the real folder in E0; manual merge/split later if needed |

## 12. Decisions for the owner

| # | Question | Recommendation |
|---|---|---|
| D1 | Access: only a shared folder (A) or the whole Drive read-only (B)? | **A: decided and working** (2026-12-24) |
| D2 | How are the files organised? | **Answered by the trial**: one folder without subfolders, `Author - Title`, one `.m4b` per audiobook. Rules 1 and 2 of §4 (Calibre, audio folders) can wait until there is a case |
| D3 | Reading status and rating for ebooks? | Later. Reading sessions belong to a physical copy today, so it needs its own design; favorite and notes are in from the start |
| D4 | Do PDFs that are not books live in the same folder? | Keep them out of it; "hide" covers the exceptions |

## 13. Sources

- [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), [quotas and tiers](https://developers.google.com/workspace/drive/api/guides/limits), [partial downloads](https://developers.google.com/workspace/drive/api/guides/manage-downloads), [file fields](https://developers.google.com/workspace/drive/api/reference/rest/v3/files), [inherited permissions](https://developers.google.com/workspace/drive/api/guides/manage-sharing)
- [When verification is not needed, and Personal mode](https://support.google.com/cloud/answer/13464323)
- [Service accounts](https://developers.google.com/identity/protocols/oauth2/service-account) and [their keys](https://docs.cloud.google.com/iam/docs/keys-create-delete)
- Forum answers, not official documentation: [a picked folder does not include its files](https://discuss.ai.google.dev/t/remote-agents-attached-google-drive-folders-appear-empty-no-access-to-files-inside/200194), [a service account reading a shared folder](https://discuss.google.dev/t/does-a-service-account-reading-a-drive-folder-that-a-customer-shared-with-it-require-restricted-scope-verification-casa/415026)

## 14. Results of the trial (2026-12-24)

With the owner's folder, a service account without roles and the folder shared as Viewer:

| What | Result |
|---|---|
| Listing | 389 files in one folder, 1 request, under 1 s; every file has an MD5 |
| Permission | The account cannot edit any file |
| Right after sharing | Partial list without an error (289 of 389) for about a minute; the folder took about two to appear under `sharedWithMe` |
| Types | 356 EPUB, 27 PDF, 6 M4B; no Calibre folders |
| Names | All with ` - `; 133 as `Surname, Name`; 12 with a second ` - ` in the title |
| Repeated | 9 books with the same author and title, 8 of them in several formats; 1 file uploaded twice |
| EPUB, partial reads | 40 sampled: all with title, author, language and a declared cover; 38 with an ISBN; about 83 KB each, without the cover image |
| Names against the EPUB | The author matches in the 40 |
| PDF thumbnails | Work; one PDF had none |

## 15. What E1 does

Server: `apps/server/src/ebooks/` (`drive.ts` reads the folder, `names.ts` and `group.ts` turn files into books, `service.ts` keeps the list, `routes.ts`). Web: `pages/Ebooks.tsx` and `pages/EbookFolder.tsx`.

**Different from the sections above when E1 was finished** (§16 and §17 have what changed since)

- Ebooks are not in the change log, the sync, `openapi.yaml` or the export: that arrives with E3, when something consumes them. They are in the database, so the snapshots include them, but a change in the list alone does not trigger a Drive backup: the list can be rebuilt from the folder.
- No editing, metadata from inside the files or real covers (E2); no favorites, notes or hiding (§18). The covers are the generated ones.
- Grouping rules 1 and 2 (Calibre, audio folders) are not there: the owner's folder has no such case (D2). Each audio file is a book.
- `GET /ebooks/facets` gives the kinds and authors with their counts, like `/library/facets`.
- The list is filtered and sorted in memory: a few thousand short rows.

**Details decided while building it**

- A removal needs two looks per *file*, so a format that disappears from a book follows the same rule. The second look is scheduled ten minutes after the first absence.
- A file uploaded again is recognised by its MD5, or else by the same name in the same folder.
- After "Keep the list" the page does not ask again, unless the books come back and vanish another time.
- Names: `X- Y` becomes `X: Y` and a final `-` after `¿` becomes `?` (Drive tools replace those characters); names all in capitals are written normally; a company (`RM Verlag, S.L.`) is not turned round. `García Márquez, Gabriel José`, with two words on each side, cannot be told from two people and is read as two; the EPUB's own data will correct it in E2.
- `GOOGLE_SERVICE_ACCOUNT_KEY` also accepts the path of the key file. The server refuses to start with an invalid key, without quoting it.

**With the owner's folder**: 389 files became 381 books (8 in two formats) from 147 authors, in under two seconds; 3 have no author in their name.

## 16. What E2 does

Server: `epub.ts` (reads an EPUB in pieces), `reader.ts` (one file: data and cover), `describe.ts` (a book out of its files). `service.ts` reads the pending files after each look. Web: `pages/EbookEdit.tsx`.

**Different from §4 to §8**

- **The file name comes before the title inside the EPUB.** In a sample of 72 of the owner's EPUBs the titles differed in 5, and the name was better in all of them: the inside loses accents, marks and subtitles. The inside gives the title only when the name does not follow `Author - Title`, and completes the authors: none in the name, a surname alone (`Dickens`), or a compound surname that looked like two people.
- **No genres.** Few files have them and they are loose keywords.
- **The language is left empty when it cannot be right.** About 50 of the owner's 356 EPUBs declare a wrong one (*Crimen y castigo* in English, *El idiota* in Arabic). A language from outside the Iberian Peninsula is dropped when the ISBN is Spanish or the title has Spanish words. A few wrong ones remain.
- PDFs give only their first page as a cover, and not when it is blank. Audiobooks and the other formats have no cover of their own: the cover search is there for them.
- Corrections are sent without `baseVersion`: `PATCH /ebooks/{id}` takes `fields` (corrections, field by field; the last one wins) and `useFile` (fields that go back to the files). Conflicts between devices came with the change log, in E3 (§17).
- Not there yet: "Also on paper" (§19), Calibre folders and covers next to the files.

**Details**

- Three files are read at the same time. A file is read again only when its content changes, not when it is renamed, moved or uploaded again unchanged.
- A broken file keeps the data of its name and is not tried again. When Google fails, the files stay pending and the server goes on half an hour later, or after the next look.
- Limits: 8 MB for the zip index, 4 MB for each XML file and 15 MB for a cover, also once inflated. XML goes through `saxes`, which does not expand entities or load anything; a cover must be a JPEG, PNG, GIF or WebP, never an SVG.
- Covers are ordinary assets, so the Drive backup copies them too. The export does not include them, as it does not include the ebooks.

**With the owner's folder**: 383 files read in about eleven minutes, none failed. 369 of the 381 books have a cover (53 MB with their thumbnails), 327 an ISBN and none is left without an author. Of the 12 without a cover, 4 are EPUBs of 5 to 52 KB without their pictures (the two that were opened have no text either), 4 are PDFs with a blank first page or no thumbnail, and 4 are only audiobooks.

## 17. What E3 does

Server: ebooks are in the change log, `/sync/snapshot`, `/sync/pull` and `openapi.yaml`, and `/sync/push` takes `ebook.update`. Android: `core/Ebooks.kt` (search, filters and order), `ui/ebooks/` (list, details, form), `LocalWrites.editEbook` / `useFileData`; `SYNC_FORMAT` 5, Room schema 8.

**Different from §6, §7 and §9**

- **Only corrections can conflict.** `baseVersion` (optional on the web) is compared with the corrections other sessions made since, never with what a look at the files changed: a correction always wins over a file.
- A book that is missing from the last complete look (§3) is sent as a tombstone, so it leaves the phones as it leaves the web, and it comes back if the file does.
- Migration `0014_log_ebooks` puts the ebooks already listed in the change log, so phones receive them.
- "Use the file's data" works offline too, but the phone does not know what the file says: the value changes with the next sync.
- What the ebooks take from their files does not trigger a Drive backup; the owner's corrections do.
- `/ebooks` and `/ebooks/{id}` are not in `openapi.yaml`: Android only uses the sync.

**Android**

- "Paper | Digital" is always under the search bar of the Library tab, except in a location's books or a "to fix" list. Without ebooks, the digital side says that the folder is chosen on the web.
- Search, format, author, order (remembered apart from the library's) and covers/list, all from Room. An author in the details opens their ebooks.
- The form sends only the fields that changed, because each one sent becomes a correction. A cover can be a photo or come from the gallery; looking for one online stays on the web.
- A cover that finishes downloading is drawn at once on every screen (`CoverStore.has`): before, it appeared only when the screen was opened again.

Not there yet: "Also on paper" (§19), the digital line in the statistics (§20), the export (§21) and the demo data (§22).

## 18. Favorites, notes and hiding

Three marks per ebook: `favorite`, `hidden` and `notes` (up to 5,000 characters). They travel like a correction, in the `fields` of `PATCH /ebooks/{id}` and of `ebook.update`, and conflict like one, but they are not corrections: no file says anything about them, so they are never listed in `ownerFields` and `useFile` does not accept them. Migration `0015_ebook_marks`, Room schema 9, `SYNC_FORMAT` 6.

- **Hiding only takes a book out of the lists.** The file stays in Drive, and the book stays in the sync and in the details. `GET /ebooks` leaves hidden books out; `hidden=true` lists only them. A search does not find them, and the count of the section does not include them.
- The "Hidden" filter appears once there is a hidden book. It is another list, with its own formats and authors, so the other filters start again.
- Hiding, and showing again, can be undone from the message that confirms it.
- Favorites are a filter of this section; the "Favorites" page of the web is still only for books on paper.
- On the covers, the web shows the heart always, as a button; Android shows it only on favorites, as in the library. The list rows and the details toggle it on both.
- A book missing from Drive keeps its marks and gets them back if the file returns within 30 days. After that it is deleted (§3), and its marks with it.

**Covers after a power cut (Android).** `CoverStore` renamed a downloaded cover before its bytes were on disk, so losing power at that moment left an empty file, and the cover stayed blank for good. Now the file is synced to disk first, and an empty one counts as missing, so the next sync downloads it again.

## 19. Also on paper

Tells which ebooks are also a book of the library, and goes from one to the other. As §6 says, it is calculated each time and never stored, so it follows every correction and every copy.

An ebook is also a work of the library when the work has a copy that has not been retired and either:

- one of its editions has the ebook's **ISBN**, or
- the **title and an author** are the same. Accents, case and punctuation do not count. The subtitle may be inside the title or missing on one side, but two different subtitles are two books. For the author, the first one of either has to be among the other's, whatever the order of the words and without initials.

It prefers missing a match to inventing one: "Los enemigos del comercio II" is not "Los enemigos del comercio", and a title without an author is not enough. A match that is missing is fixed by correcting the title, the author or the ISBN of either book. A wrong one cannot be dismissed.

- **Server** (`ebooks/paper.ts`): `paper` in every ebook (the work's id, or null; the ISBN's work first if there are several) and `GET /ebooks?work={id}`, the ebooks of a work without the hidden ones. `paper` is not in the sync.
- **Android** (`core/Paper.kt`) calculates the same from its own copy, offline. Both are checked with the same cases, `packages/contracts/fixtures/paper-match.json`: change the rules in both, and add the case there.
- The ebook lists say "Paper" next to the formats, and the details have "Also on paper". A book on paper says "Also digital" in its details only: the library's covers already carry the heart, the rating and the copies.

## 20. The digital line in the statistics

"381 digital books", with how many there are of each kind and how many are also on paper (§19), and a way into the ebooks. It is apart: no figure of the books on paper changes (ER4).

- `GET /stats` has `digital`: `books`, `kinds` and `alsoPaper`. Hidden ebooks, and those missing from Drive, do not count, so the total is the one of the section. A book with an EPUB and an audiobook is one book, and counts in both kinds.
- Android calculates it offline from its own copy (`computeStats`); `StatsParityTest` checks it against the server's, on a library with a hidden ebook, a missing one and one whose paper copy was given away.
- The web shows it inside the "Collection" card; Android, as a card of its own under the number of books, and tapping it opens all the ebooks, without the filters left on before. Without ebooks nothing is shown.

## 21. Export and import

`library.json` has an `ebooks` section and the zip carries their covers; the format version is still 1, because older servers ignore the section. The CSV does not have them: it is one row per copy.

- **What is exported**: the books on the list and the hidden ones, not those missing from Drive. Each has its marks, its `corrections` (only the fields the owner corrected) and its `files`: Drive id, name, folder, size, MD5, link, dates and what was read inside. The other data (title, authors…) is there for whoever reads the file; the import works it out again from the files. Neither the key nor the chosen folder is exported, and the books themselves stay in Drive.
- **Into an empty installation** the list comes back as it was, with the same ids, without a key and without reading Drive. Connecting the folder afterwards recognises every file, so nothing is downloaded again.
- **Into a list that was made again** (other ids), a book is recognised by the Drive id of its files, or by their MD5 if they were uploaded again. It gets the corrections and marks it does not have; what the owner corrected since stays. The report counts these as "Completed" (`updated`).
- **With the same id** it is already there and nothing changes, like any other record. So importing an old export does not undo what was changed later in the same list.
- Two files with the same content may be two books. A book already matched or created in an import is not matched again by content.
- A list that was deleted comes back under new ids, because phones have already been told that the old ones are gone.
- Without its image (`library.json` on its own), a cover is left out with a warning and read again once the folder is connected.
- Importing books that are not in the connected folder brings them in, and the next looks take them away as usual, asking first if they are many (§3).

The covers of the wishes were missing from the zip; they are in it now.

## 22. Demo data

`demo-data en|es` also loads 12 ebooks (`src/demo.ts`), made to show what the section does: several formats of one book, the four kinds, a series, two favorites, notes, a file with a poor name corrected by hand, a hidden one, and two that are also on paper. They go in through `restore`, as if they came from an export.

- Their files are not in any Drive, so they have no "Open in Drive" and no covers, and the section says that no folder is connected.
- The command stops if there are ebooks already or a folder is connected, even with no books on paper: made-up ebooks never go into the owner's list. It loads everything or nothing.
- Connecting a real folder afterwards takes them away like any other missing file; as they are more than ten, it asks first (§3).

## 23. The covers chosen in OpenReader

The owner reads these books with OpenReader (iPad and Android) and changes covers there. OpenReader never writes into the books: a chosen cover is kept in its own folder in Drive, so the ebooks here went on showing the one inside the file. Now that folder is read too.

- **What has to be shared**: only `OpenReader/Común`, with the same address as the books folder, as Viewer. It has what is common to all OpenReader's users: covers, book data and the list of users. The server uses the covers alone; nothing else is stored or logged. The folders of each user, with what they read, are not needed.
- **How it is found**: by OpenReader's public mark (`properties.openreader = comun`), not by its name, so there is nothing to choose in the web. It is not offered as a books folder.
- **How a book is matched**: by the SHA-256 of its file, which is OpenReader's own identifier and which Drive gives (`sha256Checksum`). Never by title. An audiobook made of a folder with several files has no such value, so its cover does not come.
- **Which cover shows**: the one corrected here (`ownerFields`), then OpenReader's, then the file's. "Use the file's cover" removes the correction made here, so it goes back to OpenReader's if there is one.
- **When**: every 10 minutes the server asks whether OpenReader's index changed, one or two short requests; only new covers are downloaded. Also after every complete look. The change goes into the sync like any other, so phones get it with theirs.
- **Going back** to the book's own cover in OpenReader does the same here. A folder, a book or a cover that cannot be seen changes nothing, and a failure never shows as an error of the list.
- It is one way: a cover changed here does not go to OpenReader.
- The export has the picture on show, but not where it came from: after importing, OpenReader's covers come back once the folders are read.

Migration `0016_openreader_covers` (`sha256`, `reader_cover_id` and `reader_cover_mark` in `ebook_files`). No change in the sync format and no new APK. The web's "Folder" dialog says how to share it, and then how many books show one of these covers.

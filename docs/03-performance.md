# Performance review (web and server)

December 2026. Android is out of this review, except that it benefits from the faster server.

## How it was measured

A separate library of 5,000 books, 1,667 readings, 100 shelves and 400 covers, the version before and the one after side by side, and a headless Chrome with a CPU 4 times slower, 120 ms of latency and HTTP/2. The machine was busy with other work, so small differences mean nothing. 173 answers of the API (every order with every filter, two pages of each) were compared: all of them are the same as before.

| What the reader waits for                | Before | After |
| ---------------------------------------- | -----: | ----: |
| Locations: first spines                  | 3.7 s  | 0.7 s |
| Locations: walking through all of it     | 34 s   | 3.9 s |
| Opening a book: title and cover          | 0.20 s | 0.11 s |
| Opening a book: its shelf                | 1.0 s  | 0.17 s |
| Marking a favorite                       | 0.31 s | 0.07 s |
| Second visit: books on screen            | 0.89 s | 0.65 s |
| Second visit: page movement (CLS)        | 0.063  | 0     |
| Laying out a long list again             | 74 ms (600 cards) | 36 ms (1,620 cards) |

| Server, best of 7                        | Before | After |
| ---------------------------------------- | -----: | ----: |
| The books of a shelf                     | 91 ms  | 4 ms  |
| Statistics                               | 91 ms  | 2 ms  |
| Library by location                      | 72 ms  | 19 ms |
| "Is it also digital?" (every book page)  | 22 ms  | 1 ms  |
| Library by title                         | 22 ms  | 10 ms |

The first download went from 155 KB of JavaScript (gzip) to 121 KB. The very first visit takes the same as before.

## Problems found and what was done, by impact

1. **A shelf read the whole library.** The query walked every edition looking for its copies. It now starts at the copies of the place. The server answers one request at a time, so 100 shelves waited in a line.
2. **Status and rating were worked out for every book, not for the page.** The listing now chooses the books of the page first and then reads their data.
3. **Whole-table answers on each request** (statistics, facets, "also on paper"): kept in memory until something is written (`db/memo.ts`).
4. **Files with a hash in the name were asked for again on every visit** (`max-age=0`). They are now kept for good; `index.html` never is.
5. **One request after another at the start.** A browser that was signed in draws the app and asks for the books while the session is checked (`ol.signed-in` in `App.tsx`).
6. **Everything in a single file.** Each page is its own (`pages/index.ts`, `lib/lazy.tsx`), downloaded in the background once the first one has its data, or on pointing at a link.
7. **Opening a book waited for the server.** Pointing at it asks for it (`lib/prefetch.ts`), and the page starts with what the list already knows.
8. **A favorite waited, and then asked for every list again.** The heart changes at once and goes back if the server refuses (`lib/favorite.ts`).
9. **Long lists**: the next page comes before the end is reached, pages grow (60, 120, 180), cards are drawn again only if their book changes, and what is far from the window is not laid out (`content-visibility`).
10. **The page moved** when "Now" arrived: its height is remembered.
11. **The font was discovered late** and a chosen theme could flash in the other one: font preload in `vite.config.ts`, `public/theme.js`.
12. **Covers counted against the general limit** of 600 requests a minute, which fast scrolling could reach: they have their own.
13. **Searches nobody waits for** are given up, and typing waits 150 ms instead of 250.

Animations only used opacity, transforms and colours, and already respected "reduce motion": nothing to fix. Moving between views now has a 100 ms fade.

## Looked at and left out

- Splitting the two languages: about 9 KB less, for one more request before drawing anything.
- WebP covers: they weigh 20 KB on average, and Android would need them too.
- A service worker: with the files kept for good, it would only add offline reading, which Android has.

## Rules to keep it this way

- `test/performance.test.ts` (server) has a limit for the queries a page repeats.
- In `CatalogService.library`, anything calculated per book goes in the second query, not in the one that filters and orders.
- A page only used by the first download must not import from another page: put what they share in `components/` or `lib/`.
- What `memoByData` returns is shared: never modify it.

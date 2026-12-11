# Register Counter

A cash drawer counter for a register. You count coins (with rolls) and bills up to $100, and the page works out the deposit: how much cash to take to the bank, which pulls to make, and what the drawer should hold as float. It can also compare the counted total against the POS total and tell you whether the drawer is balanced, over, or short.

## Running it

The app is one file, `index.html`, with no build step and no dependencies. Open it directly in a browser (double-click it or use File > Open). It does not need a server.

## Running the tests

Requires Node.js 20 or newer. No install step is needed.

```sh
npm test
```

This runs `node --test test/`. The tests load `index.html`, run its counting model and UI, and check the results.

The browser checks are separate and opt-in. They use `playwright-core` and a loopback static server:

```sh
npm install
npx playwright-core install chromium
npx playwright-core install webkit
npm run test:browser
```

`npm test` itself stays dependency-free and never needs a browser.

## Where data is saved

Everything is stored in the browser's `localStorage` for this file's origin, so it stays on that computer and browser profile:

- `register-counter:state`: the current count, float, and POS mode, saved as one snapshot.
- `register-counter:state:damaged`: a copy of unreadable saved data, kept so it is not silently lost.
- `register-counter:history`: the shift history, bounded to the most recent 20 entries.

Clearing the browser's site data for the file removes all of it. Nothing is sent anywhere.

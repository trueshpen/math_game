# Tests

The game in a real headless Chromium, served from this repository on `127.0.0.1`:

```bash
cd tests
npm ci
npx playwright install --only-shell chromium
npm test
```

- every kind of problem at every level, thousands of each: the result is right and is among the four different answers
- every Czech word has one blank, its letter among the buttons and an explanation in both languages
- all 12 games played through by tapping, plus a wrong answer, time mode, the number pad, a reload and the language switch
- `APP_VERSION` matches the `?v=` values in `index.html`, and every text exists in both languages

The page's clock is driven by the tests, requests to other hosts are refused and any error in the page is a failure.
Sound, speech and the look of the animations are not tested.

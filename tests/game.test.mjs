// The game in a real browser (headless Chromium), served from this folder. See tests/README.md.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const ROOT = new URL('../', import.meta.url);
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };
let server, browser, home;

before(async () => {
    server = createServer(async (req, res) => {
        const file = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
        try {
            const body = await readFile(new URL(file, ROOT));
            res.writeHead(200, { 'content-type': TYPES[file.split('.').pop()] || 'application/octet-stream' }).end(body);
        } catch {
            res.writeHead(404).end();
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    home = `http://127.0.0.1:${server.address().port}/`;
    browser = await chromium.launch();
});
after(async () => {
    await browser?.close();
    server?.close();
});

// A fresh visitor on a phone. The page's clock moves only when a test says so, any request to
// another host is refused, and an error in the page fails the test.
async function open(t, { address = '', settings = {}, locale = 'cs-CZ' } = {}) {
    const context = await browser.newContext({ locale, viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(10000);
    const errors = [];
    await context.route(url => url.origin !== new URL(home).origin, route => {
        errors.push('request to ' + route.request().url());
        return route.abort();
    });
    await context.addInitScript(stored => {
        for (const [key, value] of Object.entries(stored)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
    }, settings);
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.clock.install({ time: new Date('2026-03-10T10:00:00') });
    await page.goto(home + address);
    t.after(async () => {
        await context.close();
        assert.deepEqual(errors, []);
    });
    return page;
}
const visible = (page, id) => page.locator('#' + id).waitFor({ state: 'visible', timeout: 5000 });
const text = (page, id) => page.locator('#' + id).textContent();

test('the page asks for the current script and styles', async () => {
    const html = await readFile(new URL('index.html', ROOT), 'utf8');
    const script = await readFile(new URL('script.js', ROOT), 'utf8');
    const version = script.match(/^const APP_VERSION = '([^']+)'/m)[1];
    assert.deepEqual([...html.matchAll(/(?:styles\.css|script\.js)\?v=([^"]+)/g)].map(m => m[1]), [version, version],
        'APP_VERSION and both ?v= values in index.html must be the same, or nobody can open the game');
});

test('every text exists in both languages', async t => {
    const page = await open(t);
    const { onlyEn, onlyCs, unknown } = await page.evaluate(() => {
        // Plural forms differ by language: one/other in English, one/few/many in Czech
        const keys = lang => new Set(Object.keys(translations[lang]).map(k => k.replace(/\.(one|few|many|other)$/, '')));
        const en = keys('en'), cs = keys('cs');
        const used = [...document.querySelectorAll('[data-i18n]')].map(el => el.dataset.i18n)
            .concat([...document.querySelectorAll('[data-i18n-attr]')].flatMap(el => el.dataset.i18nAttr.split(',').map(p => p.split(':')[1].trim())));
        return {
            onlyEn: [...en].filter(k => !cs.has(k)),
            onlyCs: [...cs].filter(k => !en.has(k)),
            unknown: used.filter(k => translations.en[k] === undefined || translations.cs[k] === undefined),
        };
    });
    assert.deepEqual({ onlyEn, onlyCs, unknown }, { onlyEn: [], onlyCs: [], unknown: [] });
});

test('every generated problem is right and can be answered', async t => {
    const page = await open(t);
    const wrong = await page.evaluate(() => {
        const found = [];
        const RESULT = { '+': (a, b) => a + b, '-': (a, b) => a - b, '×': (a, b) => a * b, '÷': (a, b) => a / b };
        const between = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
        const check = (name, ok, detail) => { if (!ok && found.length < 10) found.push(`${name}: ${detail}`); };
        const ask = (game, level, times, chosen) => {
            selectedGame = game;
            if (chosen) savePracticeNumbers(game, chosen);
            configureDifficulty(level);
            for (let i = 0; i < times; i++) {
                createQuestion();
                const name = `${game} ${level}${chosen ? ' ' + chosen : ''}`;
                if (game === 'compare') {
                    const sign = compareLeftCount > compareRightCount ? '>' : compareLeftCount < compareRightCount ? '<' : '=';
                    check(name, correctAnswer === sign, `${compareLeftCount} ${correctAnswer} ${compareRightCount}`);
                    continue;
                }
                if (game === 'match') {
                    const counts = matchGroups.map(g => g.count);
                    check(name, new Set(matchNumbers).size === 4 && [...counts].sort().join() === [...matchNumbers].sort().join(),
                        `${matchNumbers} and ${counts}`);
                    continue;
                }
                const sum = game === 'count' ? `${correctAnswer}`
                    : game === 'add' ? `${addendA}+${addendB}=${correctAnswer}`
                    : `${addSubNum1}${addSubOperator}${addSubNum2}=${correctAnswer}`;
                if (game === 'add') check(name, addendA >= 1 && addendB >= 1 && addendA + addendB === correctAnswer, sum);
                else if (game !== 'count') {
                    check(name, addSubNum1 >= 1 && addSubNum2 >= 1 && RESULT[addSubOperator](addSubNum1, addSubNum2) === correctAnswer, sum);
                }
                if (chosen) check(name, chosen.includes(addSubNum2) || (game === 'multiply' && chosen.includes(addSubNum1)), sum);
                check(name, between(correctAnswer, answerMin, answerMax), `${sum} is outside ${answerMin} to ${answerMax}`);
                check(name, options.length === 4 && new Set(options).size === 4 && options.includes(correctAnswer)
                    && options.every(o => between(o, 1, Infinity)), `${sum} offers ${options}`);
            }
        };
        for (const game of ['count', 'add', 'compare', 'match', 'addsub', 'multiply', 'divide']) {
            for (const level of ['easy', 'medium', 'hard']) ask(game, level, 3000);
        }
        for (const game of ['multiply', 'divide']) {
            for (const numbers of [[1], [7], [2, 9]]) ask(game, 'medium', 1000, numbers);
        }
        return found;
    });
    assert.deepEqual(wrong, []);
});

test('every Czech word has one blank, its letter among the buttons and an explanation', async t => {
    const page = await open(t);
    const { count, wrong } = await page.evaluate(() => {
        const found = [];
        for (const lang of ['en', 'cs']) {
            currentLang = lang;
            for (const item of CZ_ITEMS) {
                const letters = czOptions(item) || [];
                const reason = czReasonNodes(item, letters.find(l => l !== item.answer)).map(n => n.textContent ?? n).join('');
                if (item.text.split('_').length !== 2) found.push(`${item.id}: not one blank`);
                if (!letters.includes(item.answer) || new Set(letters).size !== letters.length) found.push(`${item.id}: offers ${letters}`);
                if (!reason || /[{}]|undefined/.test(reason) || reason.startsWith('cz.')) found.push(`${item.id} (${lang}): ${reason}`);
            }
        }
        if (CZ_BY_ID.size !== CZ_ITEMS.length) found.push('two words share an id');
        return { count: CZ_ITEMS.length, wrong: found };
    });
    assert.deepEqual(wrong, []);
    assert.ok(count > 300, `only ${count} words`);
});

test('a Czech round never repeats a word and the test mixes all kinds', async t => {
    const page = await open(t);
    const wrong = await page.evaluate(() => {
        const found = [];
        for (let i = 0; i < 40; i++) {
            for (const cat of [...CZ_KINDS, 'test']) {
                const round = czPracticeRound(cat);
                const kinds = new Set(round.map(id => CZ_BY_ID.get(id).cat));
                if (round.length !== (cat === 'test' ? CZ_TEST_SIZE : CZ_ROUND) || new Set(round).size !== round.length) found.push(`${cat}: ${round}`);
                if (cat === 'test' ? kinds.size !== CZ_KINDS.length : [...kinds].join() !== cat) found.push(`${cat}: has ${[...kinds]}`);
                round.forEach(id => czNoteAnswer(CZ_BY_ID.get(id), Math.random() < 0.7));
            }
        }
        return found.slice(0, 10);
    });
    assert.deepEqual(wrong, []);
});

// Opens a game from the start page by tapping, as a child does.
const GROUPS = { count: 'littleKidsBtn', add: 'littleKidsBtn', compare: 'littleKidsBtn', match: 'littleKidsBtn',
    addSub: 'biggerKidsBtn', multiply: 'biggerKidsBtn', divide: 'biggerKidsBtn',
    czIy: 'czechBtn', czUu: 'czechBtn', czPairs: 'czechBtn', czBpvm: 'czechBtn', czTest: 'czechBtn' };
const BUTTONS = { count: 'countFruitsBtn', add: 'addFruitsBtn', compare: 'compareFruitsBtn', match: 'matchFruitsBtn' };
async function choose(page, game, mode = 'questionsModeBtn') {
    await page.click('#' + GROUPS[game]);
    await page.clock.runFor(3000); // the part's opening animation
    await page.click('#' + (BUTTONS[game] || game + 'Btn'));
    if (!game.startsWith('cz')) await page.click('#' + mode);
    await visible(page, 'gameScreen');
    await page.clock.runFor(400); // a tap right after a new question is ignored on purpose
}
// Taps an answer to the question on screen; the right one is computed by the page's own rules, checked above.
async function answer(page, right = true) {
    if (await page.evaluate(() => selectedGame === 'match')) {
        for (const { id, group } of await page.evaluate(() => matchGroups.map(g => ({ id: g.count, group: g.count })))) {
            await page.click(`.match-number[data-value="${id}"]`);
            await page.click(`.match-group[data-count="${group}"]`);
        }
    } else {
        const wanted = await page.evaluate(ok => {
            const button = answerButtons().find(b => (b.dataset.answer === String(correctAnswer)) === ok);
            return button.dataset.answer;
        }, right);
        const place = await page.evaluate(() => (selectedGame === 'compare' ? '.compare-operator' : '#optionsContainer .option-btn'));
        await page.click(`${place}[data-answer="${wanted}"]`);
    }
    await page.clock.runFor(2500); // until the next question can be answered
}

for (const game of Object.keys(GROUPS)) {
    test(`${game}: a round without a mistake ends with three stars`, async t => {
        const page = await open(t);
        await choose(page, game);
        const questions = await page.evaluate(() => questionTarget);
        assert.equal(questions, game === 'czTest' ? 20 : 10);
        for (let i = 0; i < questions; i++) {
            assert.equal(await text(page, 'progressText'), `${i + 1}/${questions}`);
            await answer(page);
        }
        await visible(page, 'resultScreen');
        assert.match(await page.locator('#resultStars').getAttribute('aria-label'), /^3 ze 3/);
        assert.equal(await page.evaluate(() => score), questions);
    });
}

test('a wrong answer earns nothing and shows the right one', async t => {
    const page = await open(t);
    await choose(page, 'multiply');
    const right = await page.evaluate(() => String(correctAnswer));
    const wrong = await page.evaluate(() => answerButtons().find(b => b.dataset.answer !== String(correctAnswer)).dataset.answer);
    await page.click(`#optionsContainer .option-btn[data-answer="${wrong}"]`);
    assert.equal(await page.locator('#optionsContainer .is-correct').getAttribute('data-answer'), right);
    assert.match(await text(page, 'answerFeedback'), new RegExp(`\\b${right}\\b`));
    assert.equal(await text(page, 'score'), '0');
});

test('a wrong Czech letter is explained, and listed again at the end', async t => {
    const page = await open(t);
    await choose(page, 'czIy');
    const word = await page.evaluate(() => czFilled(czItem));
    await answer(page, false);
    await visible(page, 'czExplain');
    assert.equal(await text(page, 'czExplainWord'), word);
    assert.ok((await text(page, 'czExplainRule')).length > 10);
    await page.click('#czNextBtn');
    await page.clock.runFor(1000);
    for (let i = 1; i < 10; i++) await answer(page);
    await visible(page, 'resultScreen');
    assert.equal(await page.evaluate(() => score), 9);
    assert.equal(await page.locator('#czReviewList > li').count(), 1);
});

test('in time mode the round ends when the time is up', async t => {
    const page = await open(t);
    await choose(page, 'addSub', 'timeModeBtn');
    await answer(page);
    await page.clock.runFor(60000);
    await visible(page, 'resultScreen');
    assert.equal(await page.evaluate(() => score), 1);
});

test('an answer can be typed on the number pad', async t => {
    const page = await open(t, { settings: { km_inputMode: 'keyboard' } });
    await choose(page, 'multiply');
    for (const digit of await page.evaluate(() => String(correctAnswer))) await page.click(`#numPad [data-digit="${digit}"]`);
    await page.click('#submitBtn');
    assert.equal(await text(page, 'score'), '1');
});

test('stars and the day played are still there after a reload', async t => {
    const page = await open(t);
    await choose(page, 'add');
    for (let i = 0; i < 10; i++) await answer(page);
    await visible(page, 'resultScreen');
    await page.reload();
    await visible(page, 'homeScreen'); // the last part, not the start page
    assert.notEqual(await text(page, 'totalStarsDisplay'), '0');
    assert.equal(await text(page, 'totalCorrectDisplay'), '10');
});

test('the language follows the browser and can be switched', async t => {
    const page = await open(t, { locale: 'en-US' });
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    await page.click('.lang-btn[data-lang="cs"]');
    await page.clock.runFor(2000);
    assert.equal(await page.locator('html').getAttribute('lang'), 'cs');
    await page.reload();
    assert.equal(await page.locator('html').getAttribute('lang'), 'cs');
});

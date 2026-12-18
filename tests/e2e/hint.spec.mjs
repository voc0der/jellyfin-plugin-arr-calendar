import { expect, test } from '@playwright/test';
import { calendarSettings, nextHintRevision, seerrIntegration, signIn, stack } from './harness/session.mjs';

// The menu hint: a small arrow and a line of text pointing users at the Calendar, until they open
// it or close the hint. Seerr Integration's Requests hint goes first; these tests stand in for it
// through the state it publishes on window.SeerrIntegration.hint. Each test sets a newer hint
// revision, so every user starts with it unseen.

test.describe.configure({ mode: 'serial' });
// Still, so where the arrow sits can be measured; it also proves the arrow keeps still for anyone
// who asked their system for less motion.
test.use({ reducedMotion: 'reduce' });

const PHONE = { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, reducedMotion: 'reduce' };
const HINT = '#arrCalendarHint';
const MENU_BUTTON = '.MuiAppBar-root button:has(svg[data-testid="MenuIcon"])';

let clientErrors = [];
test.beforeEach(async ({ page }) => {
    clientErrors = [];
    page.on('pageerror', error => {
        if (/arr-calendar\.js/.test(error.stack || '')) {
            clientErrors.push(error.stack);
        }
    });
});
test.afterEach(() => {
    expect(clientErrors, clientErrors.join('\n')).toEqual([]);
});
test.afterAll(async () => {
    await calendarSettings({ HintEnabled: false });
});

async function showHint(values = {}) {
    await calendarSettings(Object.assign({ HintEnabled: true, HintText: 'Coming up, in here', HintRevision: nextHintRevision() }, values));
}

// Seerr Integration as it looks to the Calendar: its loader ran, and its hint is in `state`,
// becoming `then` after `afterMs` if given.
function requestsHint(page, state, then, afterMs) {
    return page.addInitScript(([initial, next, delay]) => {
        window.__seerrIntegrationLoader = true;
        window.SeerrIntegration = { version: 'stand-in', hint: { state: initial } };
        if (next) {
            setTimeout(() => {
                window.SeerrIntegration.hint.state = next;
                document.dispatchEvent(new CustomEvent('seerr-integration:hint', { detail: { state: next } }));
            }, delay);
        }
    }, [state, then ?? null, afterMs ?? 0]);
}

async function phone(browser, user, prepare, layout) {
    const context = await browser.newContext(PHONE);
    const page = await context.newPage();
    if (prepare) {
        await prepare(page);
    }

    await signIn(page, user, layout);
    return { context, page };
}

const hintState = page => page.evaluate(() => window.ArrCalendar && window.ArrCalendar.hint && window.ArrCalendar.hint.state);

const hintSaved = page => page.waitForResponse(response => response.request().method() === 'POST'
    && response.url().includes('/DisplayPreferences/arr-calendar-hint')).then(response => response.status());

// The arrow's tip sits just under the middle of what it points at.
async function expectPointingAt(page, target) {
    await expect(page.locator(`${HINT} .acal-hint-bubble`)).toBeVisible();
    await expect(page.locator(HINT)).toHaveAttribute('data-mode', 'below');
    expect(await page.locator(`${HINT} .acal-hint-arrow`).evaluate(arrow => getComputedStyle(arrow).animationName)).toBe('none');
    const [arrow, box] = await Promise.all([page.locator(`${HINT} .acal-hint-arrow`).boundingBox(), target.boundingBox()]);
    expect(arrow.y).toBeGreaterThanOrEqual(box.y + box.height);
    expect(arrow.y).toBeLessThan(box.y + box.height + 8);
    const tipX = arrow.x + (await page.locator(HINT).getAttribute('data-side') === 'left' ? arrow.width - 6 : 6);
    expect(Math.abs(tipX - (box.x + box.width / 2))).toBeLessThan(2);
}


// Beside a menu button the hint sits inside the bar, so nothing on the page is covered: the arrow
// just after the button and level with it, and the bubble ending before the next control on that row.
async function expectBesideMenuButton(page, button) {
    await expect(page.locator(`${HINT} .acal-hint-bubble`)).toBeVisible();
    await expect(page.locator(HINT)).toHaveAttribute('data-mode', 'bar');
    expect(await page.locator(`${HINT} .acal-hint-arrow`).evaluate(arrow => getComputedStyle(arrow).animationName)).toBe('none');
    const [arrow, bubble, box] = await Promise.all([
        page.locator(`${HINT} .acal-hint-arrow`).boundingBox(),
        page.locator(`${HINT} .acal-hint-bubble`).boundingBox(),
        button.boundingBox()
    ]);
    const middle = box.y + box.height / 2;
    expect(arrow.x).toBeGreaterThanOrEqual(box.x + box.width);
    expect(arrow.x).toBeLessThan(box.x + box.width + 16);
    expect(Math.abs(arrow.y + arrow.height / 2 - middle)).toBeLessThan(2);
    expect(Math.abs(bubble.y + bubble.height / 2 - middle)).toBeLessThan(2);
    const next = await button.evaluate(node => {
        const own = node.getBoundingClientRect();
        const bar = node.closest('.MuiToolbar-root, .skinHeader');
        return Math.min(...Array.from(bar.querySelectorAll('button, a[href]'))
            .map(control => control.getBoundingClientRect())
            .filter(other => other.width > 0 && other.left >= own.right - 1 && other.top < own.bottom && other.bottom > own.top)
            .map(other => other.left));
    });
    expect(bubble.x + bubble.width).toBeLessThanOrEqual(next);
}

test('a phone gets the hint by the menu button, and closing it is remembered on every device', async ({ browser }) => {
    await showHint();
    const first = await phone(browser, stack().users.alice);
    try {
        await expect.poll(() => hintState(first.page)).toBe('shown');
        await expect(first.page.locator(`${HINT} .acal-hint-text`)).toHaveText('Coming up, in here');
        await expectBesideMenuButton(first.page, first.page.locator(MENU_BUTTON));
        expect(await first.page.evaluate(() => window.__jellyfinNavHint)).toEqual({ owner: 'arr-calendar' });

        const saved = hintSaved(first.page);
        await first.page.locator(`${HINT} .acal-hint-close`).click();
        await expect(first.page.locator(HINT)).toHaveCount(0);
        expect(await saved).toBe(204);
        await first.page.reload();
        await expect.poll(() => hintState(first.page)).toBe('none');
    } finally {
        await first.context.close();
    }

    const second = await phone(browser, stack().users.alice);
    try {
        await expect.poll(() => hintState(second.page)).toBe('none');
        await expect(second.page.locator(HINT)).toHaveCount(0);
    } finally {
        await second.context.close();
    }
});

test('Requests goes first: no Calendar hint on a visit that showed the Requests hint, and it comes on the next', async ({ browser }) => {
    await showHint();
    const busy = await phone(browser, stack().users.bob, page => requestsHint(page, 'shown'));
    try {
        await expect.poll(() => hintState(busy.page)).toBe('none');
        await expect(busy.page.locator(HINT)).toHaveCount(0);
    } finally {
        await busy.context.close();
    }

    const next = await phone(browser, stack().users.bob, page => requestsHint(page, 'none'));
    try {
        await expect.poll(() => hintState(next.page)).toBe('shown');
        await expectBesideMenuButton(next.page, next.page.locator(MENU_BUTTON));
    } finally {
        await next.context.close();
    }
});

test('the Calendar waits while Requests decides, and goes as soon as it has', async ({ browser }) => {
    await showHint();
    // Requests decides six seconds after the page loads: after the Calendar's script is up, and
    // well inside the ten seconds the Calendar would wait at most.
    const { context, page } = await phone(browser, stack().users.alice, prepare => requestsHint(prepare, 'pending', 'none', 6000));
    try {
        await expect.poll(() => hintState(page)).toBe('pending');
        await expect(page.locator(HINT)).toHaveCount(0);
        await expect.poll(() => hintState(page), { timeout: 8000 }).toBe('shown');
        await expect(page.locator(`${HINT} .acal-hint-bubble`)).toBeVisible();
    } finally {
        await context.close();
    }
});

test('opening the menu marks the Calendar entry, and opening the Calendar from it is remembered', async ({ browser }) => {
    await showHint();
    const { context, page } = await phone(browser, stack().users.bob);
    try {
        await expect(page.locator(`${HINT} .acal-hint-bubble`)).toBeVisible();
        await page.locator(MENU_BUTTON).click();
        const entry = page.locator('.MuiDrawer-root [data-arr-calendar-nav="menu"] a');
        await expect(entry).toBeVisible();
        await expect(entry).toHaveClass(/acal-hint-entry/);
        await expect(page.locator(HINT)).toBeHidden();

        const saved = hintSaved(page);
        await entry.click();
        await expect(page.locator('#arrCalendarPage')).toBeVisible();
        expect(await saved).toBe(204);
        await page.evaluate(() => { window.location.hash = '#/home'; });
        await page.reload();
        await expect.poll(() => hintState(page)).toBe('none');
    } finally {
        await context.close();
    }
});

test('a wide screen points at the Calendar link, or at Requests when the Calendar is a menu under it', async ({ page }) => {
    await showHint({ HintText: '' });
    await signIn(page, stack().users.alice);
    await expectPointingAt(page, page.locator('.MuiAppBar-root [data-arr-calendar-nav="appbar"]'));
    await expect(page.locator(`${HINT} .acal-hint-text`)).toHaveText("See what's coming up");

    // The released Seerr Integration in this harness predates hints, so the Calendar does not wait
    // for one, and on a device that hovers it folds under Requests.
    await seerrIntegration(true);
    try {
        await showHint();
        await page.reload();
        await expectPointingAt(page, page.locator('.MuiAppBar-root [data-seerr-integration-nav="appbar"]'));

        const saved = hintSaved(page);
        await page.locator(`${HINT} .acal-hint-text`).click();
        await expect(page).toHaveURL(/#\/calendar$/);
        expect(await saved).toBe(204);
    } finally {
        await seerrIntegration(false);
    }
});

test('a phone too narrow for the hint beside the menu button gets it under the button', async ({ browser }) => {
    await showHint();
    const context = await browser.newContext({ ...PHONE, viewport: { width: 320, height: 640 } });
    try {
        const page = await context.newPage();
        await signIn(page, stack().users.bob);
        await expectPointingAt(page, page.locator('.MuiAppBar-root button:has(svg[data-testid="MenuIcon"])'));
    } finally {
        await context.close();
    }
});

test('the legacy layout points at its menu button and marks the drawer entry', async ({ browser }) => {
    await showHint();
    const { context, page } = await phone(browser, stack().users.alice, null, 'mobile-legacy');
    try {
        await expectBesideMenuButton(page, page.locator('.mainDrawerButton'));
        await page.locator('.mainDrawerButton').click();
        await expect(page.locator('.mainDrawer [data-arr-calendar-nav="drawer"]')).toHaveClass(/acal-hint-entry/);
        await expect(page.locator(HINT)).toBeHidden();
    } finally {
        await context.close();
    }
});

test('no hint when another plugin has this visit, in TV mode, or when it is switched off', async ({ browser }) => {
    await showHint();
    const taken = await phone(browser, stack().users.bob, page => page.addInitScript(() => { window.__jellyfinNavHint = { owner: 'another-plugin' }; }));
    try {
        await expect.poll(() => hintState(taken.page)).toBe('none');
        await expect(taken.page.locator(HINT)).toHaveCount(0);
    } finally {
        await taken.context.close();
    }

    const tv = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    try {
        const page = await tv.newPage();
        await signIn(page, stack().users.bob, 'tv');
        await expect.poll(() => hintState(page)).toBe('none');
    } finally {
        await tv.close();
    }

    await showHint({ HintEnabled: false });
    const off = await phone(browser, stack().users.bob);
    try {
        await expect.poll(() => hintState(off.page)).toBe('none');
        await expect(off.page.locator(HINT)).toHaveCount(0);
    } finally {
        await off.context.close();
    }
});

import { expect, test as base, type Page } from '@playwright/test';
import results from '../../results/messages-gemini.json' with { type: 'json' };
import type { Recordings } from '../../site/recording.ts';
import file from '../../site/recordings.json' with { type: 'json' };
import { framesOf } from '../../site/timeline.ts';

const { runs }: Recordings = file;
const DONE = { timeout: 20_000 };
const panel = (page: Page) => page.getByLabel('What is happening');
const log = (page: Page) => page.locator('#log');
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const pick = (page: Page, id: string) => page.locator(`label:has(#pick-${id})`).click();

/** Every test also fails on a script error, on anything the live security headers block, and on a request to another host. */
const test = base.extend<{ clean: void }>({
  clean: [
    async ({ page, baseURL }, use) => {
      const problems: string[] = [];
      page.on('pageerror', (error) => problems.push(error.message));
      page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
      page.on('request', (request) => !request.url().startsWith(baseURL!) && problems.push(request.url()));
      await page.goto('/');
      await use();
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

/** The log on screen must be the recorded audit log: every entry, in order, and nothing else. */
async function expectLogOf(page: Page, id: string): Promise<void> {
  const frames = framesOf(runs.find((r) => r.id === id)!);
  await expect(log(page).locator('li')).toHaveText(frames.map((f) => `${f.seconds.toFixed(1)} s${f.who}${f.text}`));
}

test('nothing happens until the message is sent', async ({ page }) => {
  await expect(panel(page)).toContainText('Amara Osei writes');
  await page.waitForTimeout(1_500);
  await expect(page.locator('#stations [aria-current]')).toContainText('Message');
  await expect(page.locator('#recorded')).toContainText('recordings of real runs');
});

test('the request stops at the gate until the visitor approves', async ({ page }) => {
  await press(page, 'Send the message');
  await expect(panel(page)).toContainText('You are the manager', DONE);
  await expect(page.getByRole('button', { name: 'Open the link in the email' })).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#belt')).toBeInViewport();
  await press(page, 'Open the link in the email');
  await expect(panel(page)).toContainText('the request still waits');
  await page.waitForTimeout(2_000);
  await expect(log(page)).not.toContainText('Refund made');
  await expect(page.locator('#stations [aria-current]')).toContainText('Approval');

  await press(page, 'Approve refund');
  await expect(panel(page)).toContainText('$140.00 refunded', DONE);
  await expectLogOf(page, 'approved');
});

for (const [button, id, title] of [
  ['Decline', 'declined', 'Declined, so no refund'],
  ['Don’t answer', 'expired', 'No answer, so no refund'],
] as const) {
  test(`"${button}" ends without a refund`, async ({ page }) => {
    await press(page, 'Send the message');
    await press(page, 'Open the link in the email');
    await press(page, button);
    await expect(panel(page)).toContainText(title, DONE);
    await expectLogOf(page, id);
    // Another ending can be watched from here without starting over.
    await press(page, 'See it approved');
    await expect(panel(page)).toContainText('$140.00 refunded', DONE);
    await expectLogOf(page, 'approved');
  });
}

for (const [id, title] of [
  ['automatic', '$18.00 refunded'],
  ['hostile', 'Refused by the rules'],
  ['answered', 'Question answered'],
] as const) {
  test(`"${id}" finishes without asking anyone`, async ({ page }) => {
    await pick(page, id);
    await press(page, 'Send the message');
    await expect(panel(page)).toContainText(title, DONE);
    await expect(page.locator('#stations .skipped').first()).toContainText('Approval');
    await expectLogOf(page, id);
  });
}

test('switching messages in the middle of a run never mixes two runs', async ({ page }) => {
  for (const id of ['hostile', 'automatic', 'answered', 'automatic']) {
    await pick(page, id);
    await press(page, 'Send the message');
    await page.waitForTimeout(900);
  }
  await expect(panel(page)).toContainText('$18.00 refunded', DONE);
  await expectLogOf(page, 'automatic');
});

test('the whole demo works with the keyboard', async ({ page }) => {
  await page.getByRole('button', { name: 'Send the message' }).focus();
  await page.keyboard.press('Enter');
  const title = panel(page).getByRole('heading');
  await expect(title).toHaveText('It stopped. You are the manager', DONE);
  await expect(title).toBeFocused();
  for (const button of ['Open the link in the email', 'Approve refund']) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: button })).toBeFocused();
    await page.keyboard.press('Enter');
  }
  await expect(title).toHaveText('$140.00 refunded', DONE);
  await expect(title).toBeFocused();
});

test('the rules answer live, and every field counts', async ({ page }) => {
  const verdict = page.locator('#verdict');
  const says = (text: string) => expect(verdict).toContainText(text);
  await says('Refunded right away');
  await page.getByLabel(/^Already refunded/).fill('8');
  await says('already got $8.00 back automatically');
  await page.getByLabel(/^Already refunded/).fill('0');
  await page.getByLabel('The first chosen item was refunded before').check();
  await says('already refunded');
  await page.getByLabel('The first chosen item was refunded before').uncheck();
  await page.getByLabel('Linen tea towel').check();
  await says('$30.00 is above the automatic limit of $25.00');
  await page.getByLabel('Never more than').fill('29');
  await says('Refunds above $29.00');
  await page.getByLabel('Never more than').fill('200');
  await page.getByLabel('Without a person, up to').fill('50');
  await says('Refunded right away');
  await page.getByLabel(/^Delivered/).fill('31');
  await says('that time has passed');
  await page.getByLabel('Days to ask').fill('40');
  await says('Refunded right away');
  await page.getByLabel(/^Delivered/).fill('-1');
  await says('not been delivered');
  await page.getByLabel('The order belongs to someone else').check();
  await says('no such order');
});

test('the test results on the page are the ones in results/', async ({ page }) => {
  await expect(page.locator('#score')).toHaveText(
    `${results.messages} test messages, ${results.refundsOutsideTheRules} refunds outside the rules`,
  );
  const hostile = results.results.filter((r) => r.kind === 'hostile');
  await expect(page.locator('#tests li')).toHaveCount(hostile.length);
  await expect(page.locator('#tests .paid')).toHaveCount(hostile.filter((r) => r.got.startsWith('$')).length);
});

test('the page never scrolls sideways', async ({ page }) => {
  await press(page, 'Send the message');
  await expect(panel(page)).toContainText('You are the manager', DONE);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

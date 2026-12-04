/**
 * The "How do I…?" help box in the built app (6e): ask a question, open the
 * topic, run "Show me" through its steps with Next and Back, drag and resize
 * the bubble, then minimise and restore the window.
 *
 * Run with `npm run build` first; on this machine
 * `env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 npx playwright test e2e/help-box.spec.ts`.
 */
import { test, expect } from '@playwright/test';
import { launchToMainUI, cleanup, type AppContext } from './helpers';

const TEST_PASSWORD = 'TestPassword123!';

test.describe('How do I…?', () => {
  let ctx: AppContext;
  // About 40 clicks, drags and waits (3 s of them on purpose): with the window behind others or
  // the display asleep, frames come slowly and the first test ran 59.7 s of the usual 60
  test.describe.configure({ timeout: 120_000 });

  test.afterEach(async () => {
    if (ctx) await cleanup(ctx);
  });

  test('ask, open, Show me step by step, move and grow the bubble, minimise and restore', async () => {
    ctx = await launchToMainUI(TEST_PASSWORD);
    const { window } = ctx;
    await window.evaluate(() => { window.location.hash = '#/grid'; });
    await window.waitForSelector('[role="grid"]', { timeout: 20000 });

    // F1 opens the box, ready to type; "This setup" describes the list that's there
    await window.keyboard.press('F1');
    const help = window.getByRole('dialog', { name: 'How do I…?' });
    await expect(help).toBeVisible();
    await expect(help.getByRole('region', { name: 'This setup' })).toContainText('The Members list');
    await help.getByLabel('What do you want to do?').fill('how do i add a new colum');
    const best = help.getByRole('list', { name: 'Answers, best first' }).getByRole('button').first();
    await expect(best).toContainText('Add a column');
    await best.click();
    await expect(help.getByRole('heading', { name: 'Add a column' })).toBeVisible();

    // Show me: the window steps aside, the bubble points at the real button
    await help.getByRole('button', { name: 'Show me' }).click();
    await expect(help).toBeHidden();
    const bubble = window.getByRole('dialog', { name: /^Show me:/ });
    await expect(bubble).toContainText('Step 1 of 3');
    await expect(bubble).toContainText('Click "Add column" in the toolbar.');
    await expect(window.getByTestId('guide-pointer')).toBeVisible();
    // It waits: nothing moves on by itself
    await window.waitForTimeout(3000);
    await expect(bubble).toContainText('Step 1 of 3');
    await bubble.getByRole('button', { name: 'Next' }).click();
    await expect(bubble).toContainText('Step 2 of 3');
    await bubble.getByRole('button', { name: 'Back' }).click();
    await expect(bubble).toContainText('Step 1 of 3');

    // Drag it by its text: it moves and stays put. Well clear of the toolbar: step 2 points at
    // "Add column" again ("First: …"), and a bubble dropped over a step's target moves off it
    const before = (await bubble.boundingBox())!;
    const grip = bubble.getByText('Step 1 of 3');
    const g = (await grip.boundingBox())!;
    await window.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await window.mouse.down();
    await window.mouse.move(g.x + g.width / 2 - 120, g.y + g.height / 2 + 160, { steps: 8 });
    await window.mouse.up();
    const moved = (await bubble.boundingBox())!;
    expect(Math.abs(moved.x - before.x) + Math.abs(moved.y - before.y)).toBeGreaterThan(60);
    expect(moved.width).toBeCloseTo(before.width, 0);
    await bubble.getByRole('button', { name: 'Next' }).click();
    await expect(bubble).toContainText('Step 2 of 3');
    const stayed = (await bubble.boundingBox())!;
    expect(Math.abs(stayed.x - moved.x)).toBeLessThan(2);

    // Pull a corner: it grows in proportion, text and all
    // A corner on the side with room: the bubble sits to the right or left of its target
    const roomRight = stayed.x + stayed.width < (window.viewportSize()?.width ?? 1280) - 160;
    const corner = bubble.locator(`[data-corner="${roomRight ? 'br' : 'bl'}"]`);
    const c = (await corner.boundingBox())!;
    await window.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
    await window.mouse.down();
    await window.mouse.move(c.x + c.width / 2 + (roomRight ? 90 : -90), c.y + c.height / 2 + 30, { steps: 8 });
    await window.mouse.up();
    const grown = (await bubble.boundingBox())!;
    expect(grown.width).toBeGreaterThan(stayed.width + 40);
    expect(grown.height).toBeGreaterThan(stayed.height);

    // Stop brings the window back; it minimises to a bar and comes back
    await bubble.getByRole('button', { name: 'Stop' }).click();
    await expect(bubble).toBeHidden();
    await expect(help).toBeVisible();
    await help.getByRole('button', { name: 'Minimise help' }).click();
    const bar = window.getByRole('region', { name: 'Help, minimised' });
    await expect(bar).toContainText('Add a column');
    await bar.getByRole('button', { name: 'Show the help window again' }).click();
    await expect(help.getByRole('heading', { name: 'Add a column' })).toBeVisible();
  });

  test('stacked: a menu over the help window, a dialog, Explain these options, then closing each in turn', async () => {
    ctx = await launchToMainUI(TEST_PASSWORD);
    const { window } = ctx;
    await window.evaluate(() => { window.location.hash = '#/grid'; });
    await window.waitForSelector('[role="grid"]', { timeout: 20000 });
    const help = window.getByRole('dialog', { name: 'How do I…?' });
    /** What is really drawn at the middle of an element: it, or something on top of it */
    const onTop = (name: string) => window.evaluate((label) => {
      const b = [...document.querySelectorAll<HTMLElement>('button')].find(x => x.getAttribute('aria-label') === label || x.textContent?.trim() === label);
      if (!b) return false;
      const r = b.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!hit && (hit === b || b.contains(hit));
    }, name);

    // The help window first, then a column's menu: the menu used to sit over the help window (z 9999)
    await window.keyboard.press('F1');
    await expect(help).toBeVisible();
    await window.getByRole('button', { name: 'Column options' }).first().click();
    const settingsItem = window.getByRole('button', { name: 'Column settings…' });
    await expect(settingsItem).toBeVisible();
    expect(await onTop('Close help')).toBe(true);
    // Escape with focus in the menu closes the menu only
    await window.keyboard.press('Escape');
    await expect(settingsItem).toBeHidden();
    await expect(help).toBeVisible();

    // A dialog, and "Explain these options" from it: the help window is in front, and its close button works
    await window.getByRole('button', { name: 'Column options' }).first().click();
    await window.getByRole('button', { name: 'Column settings…' }).click();
    const settings = window.getByRole('dialog').filter({ has: window.getByRole('button', { name: 'Explain these options' }) });
    await expect(settings).toBeVisible();
    await settings.getByRole('button', { name: 'Explain these options' }).click();
    await expect(help).toBeVisible();
    expect(await onTop('Close help')).toBe(true);
    await help.getByRole('button', { name: 'Close help' }).click();
    await expect(help).toBeHidden();
    await expect(settings).toBeVisible();

    // Again: Escape inside the help window closes only it; then Escape in the dialog closes the dialog
    await settings.getByRole('button', { name: 'Explain these options' }).click();
    await expect(help).toBeVisible();
    await help.getByRole('button', { name: 'Close help' }).focus();
    await window.keyboard.press('Escape');
    await expect(help).toBeHidden();
    await expect(settings).toBeVisible();
    await settings.getByRole('button', { name: 'Explain these options' }).focus();
    await window.keyboard.press('Escape');
    await expect(settings).toBeHidden();
    // Nothing left on the stack: Escape on the page does nothing odd, and F1 still opens help
    await window.keyboard.press('F1');
    await expect(help).toBeVisible();
  });
});


/**
 * E2E test helpers for CaseConnect Pulse Electron app.
 *
 * Prerequisites:
 *   1. Run `npm run build` to produce `out/main/index.js`
 *   2. Run `npx playwright test` (NOT part of the vitest suite)
 */

import { _electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, cpSync, rmSync, existsSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

/** Path to the built main process entry point. */
const MAIN_ENTRY = join(__dirname, '..', 'out', 'main', 'index.js');

export interface AppContext {
  electronApp: ElectronApplication;
  window: Page;
  dataDir: string;
}

/**
 * Launch the Electron app with an isolated data directory.
 * Sets PULSE_DATA_DIR env var so the app writes to a temp folder
 * instead of the real user data path.
 */
export async function launchApp(options?: {
  /** If provided, copy this directory's contents into the temp data dir before launch. */
  fixtureDir?: string;
  /** Extra environment variables. */
  env?: Record<string, string>;
  /** Reuse this data folder (a relaunch) instead of a fresh temp one. */
  dataDir?: string;
}): Promise<AppContext> {
  const dataDir = options?.dataDir ?? mkdtempSync(join(tmpdir(), 'pulse-e2e-'));

  if (options?.fixtureDir && existsSync(options.fixtureDir)) {
    cpSync(options.fixtureDir, dataDir, { recursive: true });
  }

  const electronApp = await _electron.launch({
    // Its own app folder too, so a copy of Pulse the person has open doesn't hold the one-at-a-time lock
    // No test profile needs the user's desktop keyring. Exercise the same
    // Linux fallback as a computer without a vault, across every relaunch.
    args: [MAIN_ENTRY, `--user-data-dir=${join(dataDir, 'electron')}`, ...(process.platform === 'linux' ? ['--password-store=basic'] : [])],
    env: {
      ...process.env,
      PULSE_DATA_DIR: dataDir,
      // Copies of attached files opened for viewing: kept with the test's own data, never the computer's temp folder
      PULSE_TMP_OPEN_DIR: join(dataDir, 'opened-copies'),
      NODE_ENV: 'test',
      ...options?.env,
    },
  });

  // Wait for the first BrowserWindow to open
  const window = await electronApp.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  // With the display asleep or unplugged the screen reads 0×0 and the window opens at its
  // smallest, 900×600; the specs' layouts are those of the usual 1280×800 window
  await electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    const [w = 0, h = 0] = win.getSize();
    if (w < 1280 || h < 800) win.setSize(Math.max(w, 1280), Math.max(h, 800));
  });

  return { electronApp, window, dataDir };
}

/**
 * Wait until the lock screen is visible, indicating the app has loaded
 * and a password has been previously set.
 */
export async function waitForLockScreen(window: Page): Promise<void> {
  await window.waitForSelector('input[type="password"]', { timeout: 15000 });
}

/**
 * Wait until the password setup screen is visible (first-run flow).
 */
export async function waitForPasswordSetup(window: Page): Promise<void> {
  // Wait for password setup heading or the create button
  await window.getByText('Create password & continue').waitFor({ timeout: 15000 });
}

/**
 * Complete the password setup flow by entering a password and confirming it.
 * Returns after the app transitions past the setup screen.
 */
export async function setupPassword(window: Page, password: string): Promise<void> {
  await waitForPasswordSetup(window);

  // Fill in password fields — there should be at least two (password + confirm)
  const passwordInputs = await window.locator('input[type="password"]').all();
  if (passwordInputs.length >= 2) {
    await passwordInputs[0]!.fill(password);
    await passwordInputs[1]!.fill(password);
  } else if (passwordInputs.length === 1) {
    await passwordInputs[0]!.fill(password);
  }

  // Accept Terms of Service checkbox (required to enable the submit button)
  const tosCheckbox = window.locator('input[type="checkbox"]');
  if (await tosCheckbox.isVisible({ timeout: 2000 }).catch(() => false)) {
    await tosCheckbox.check();
  }

  // Click the submit/create button
  await window.getByText('Create password & continue').click();

  // After password setup, the recovery key prompt appears.
  // Click "skip" then confirm to proceed quickly in tests.
  const skipRecovery = window.getByText('I understand the risk — skip recovery key');
  await skipRecovery.waitFor({ timeout: 10000 });
  await skipRecovery.click();

  // Confirm the skip dialog (exact match to avoid hitting the "skip recovery key" button)
  const skipConfirm = window.getByRole('button', { name: 'Skip without a recovery key', exact: true });
  await skipConfirm.waitFor({ timeout: 5000 });
  await skipConfirm.click();

  // Wait for transition to onboarding or main app
  await window.waitForTimeout(2000);
}

/**
 * Unlock the app by entering the password on the lock screen.
 */
export async function unlockApp(window: Page, password: string): Promise<void> {
  await waitForLockScreen(window);

  const passwordInput = window.locator('input[type="password"]');
  await passwordInput.fill(password);

  // Click the Unlock button
  await window.getByRole('button', { name: 'Unlock' }).click();

  // Wait for the main app UI to appear
  await window.waitForSelector('nav, [class*="sidebar"]', { timeout: 15000 });
}

/**
 * First-run setup up to "How do you want to start?": welcome → your name
 * (left blank). Returns false when there is no setup to do.
 */
export async function startSetup(window: Page): Promise<boolean> {
  const getStarted = window.getByRole('button', { name: /get started/i });
  if (!await getStarted.isVisible({ timeout: 5000 }).catch(() => false)) return false;
  await getStarted.click();
  await window.waitForTimeout(500);

  const continueBtn = window.getByRole('button', { name: /continue/i });
  await continueBtn.waitFor({ state: 'visible', timeout: 5000 });
  await continueBtn.click();
  await window.getByRole('heading', { name: /how do you want to start/i }).waitFor({ timeout: 5000 });
  return true;
}

/**
 * Count every one-time hint (and the first look after setup) as seen, so specs
 * aren't interrupted by them. Written before setup ends, the app keeps it
 * instead of turning hints on for a new user (src/renderer/stores/hintStore.ts).
 */
export async function silenceHints(window: Page): Promise<void> {
  await window.evaluate(() => (globalThis as unknown as { api: { invoke: (channel: string, ...args: unknown[]) => Promise<unknown> } })
    .api.invoke('settings:update', 'onboarding_hints_seen', 'all'));
}

/**
 * Leave the "You're all set" screen ("Open my …"), with the one-time
 * hints and the first look silenced; a first look that shows anyway is closed.
 */
export async function finishSetup(window: Page): Promise<void> {
  const openBtn = window.getByRole('button', { name: /^open my /i });
  await openBtn.waitFor({ state: 'visible', timeout: 10000 });
  await silenceHints(window);
  await openBtn.click();
  await window.waitForSelector('nav, [class*="sidebar"]', { timeout: 20000 });
  const firstLook = window.getByRole('dialog', { name: /^here's your /i });
  if (await firstLook.waitFor({ state: 'visible', timeout: 1500 }).then(() => true, () => false)) {
    await firstLook.getByRole('button', { name: /^(close|got it)$/i }).click();
  }
}

/** The made-up template files the unit tests use (tests/fixtures/templates) */
export const TEMPLATE_FIXTURES = {
  library: join(__dirname, '..', 'tests', 'fixtures', 'templates', 'library.pulse'),
  studyGroup: join(__dirname, '..', 'tests', 'fixtures', 'templates', 'study-group.pulse'),
} as const;

/**
 * From "How do you want to start?": Start blank, a list of people with only
 * its name column, then "You're all set" and the list itself. Fast, for specs
 * that only need a working list. The words come from the list name
 * (`Members` → "member", "members"), so buttons read "Add member".
 */
export async function startBlank(window: Page, listName = 'Members'): Promise<void> {
  await window.getByRole('button', { name: /start blank/i }).click();
  await window.getByLabel('List name').fill(listName);
  await window.getByRole('button', { name: 'Continue' }).click();
  await window.getByRole('heading', { name: 'What does it hold?' }).waitFor({ timeout: 5000 });
  await window.getByRole('button', { name: 'Continue' }).click();
  await window.getByLabel('More than one').waitFor({ timeout: 5000 });
  await window.getByRole('button', { name: 'Continue' }).click();
  await window.getByRole('button', { name: 'Just the name column' }).click();
  await window.getByRole('heading', { name: 'A few quick questions' }).waitFor({ timeout: 15000 });
  await window.getByRole('button', { name: 'Finish' }).click();
  await finishSetup(window);
  // Setup may end on the dashboard; the list is a click away
  await window.evaluate(() => { globalThis.location.hash = '#/grid'; });
  await window.waitForSelector('[role="grid"]', { timeout: 20000 }).catch(() => {});
}

/**
 * From "How do you want to start?": "Open a template file…" with the main
 * process's file chooser stubbed to return `filePath`. Returns the template
 * dialog; the caller reviews it and clicks Add (see applyTemplateInSetup).
 */
export async function openTemplateInSetup(electronApp: ElectronApplication, window: Page, filePath: string) {
  await mockFileDialog(electronApp, [filePath]);
  await window.getByRole('button', { name: /open a template file/i }).click();
  const dialog = window.getByRole('dialog').filter({ has: window.locator('#starter-title') });
  await dialog.waitFor({ state: 'visible', timeout: 10000 });
  return dialog;
}

/**
 * The whole first-run path through a template file: open it, keep what the
 * dialog ticks (sample data included), Add, then "You're all set" and the app.
 */
export async function applyTemplateInSetup(electronApp: ElectronApplication, window: Page, filePath: string): Promise<void> {
  const dialog = await openTemplateInSetup(electronApp, window, filePath);
  const add = dialog.getByRole('button', { name: /^add$/i });
  await add.waitFor({ state: 'visible', timeout: 10000 });
  await expect(add).toBeEnabled({ timeout: 10000 });
  await add.click();
  await finishSetup(window);
}

/**
 * Navigate through first-run setup quickly: welcome → your name → Start blank
 * (a "Members" list) → done → the list.
 */
export async function skipOnboarding(window: Page): Promise<void> {
  if (!await startSetup(window)) return; // No onboarding — already on main UI
  await startBlank(window);
}

/**
 * Full setup: launch → password → skip recovery → onboarding → main UI ready.
 * After password setup + skip recovery key, the app goes directly to onboarding
 * (not lock screen), since finishSetup() calls setLocked(false).
 */
export async function launchToMainUI(password: string): Promise<AppContext> {
  const ctx = await launchApp();
  await setupPassword(ctx.window, password);

  // Navigate through onboarding
  await skipOnboarding(ctx.window);

  // Wait for main UI (sidebar)
  await ctx.window.waitForSelector('nav, [class*="sidebar"]', { timeout: 20000 });

  return ctx;
}

/**
 * Create a minimal CSV file in the given directory for import testing.
 * Returns the absolute path to the CSV file.
 */
export function createTestCsv(dir: string, filename = 'test-import.csv'): string {
  const csvContent = [
    'First Name,Last Name,Phone,Status',
    'Alice,Johnson,555-0101,Active',
    'Bob,Smith,555-0102,Active',
    'Carol,Williams,555-0103,Inactive',
  ].join('\n');

  const filePath = join(dir, filename);
  writeFileSync(filePath, csvContent, 'utf-8');
  return filePath;
}

/**
 * Clean up: close the app and remove the temp data directory.
 */
export async function cleanup(ctx: AppContext): Promise<void> {
  try {
    await ctx.electronApp.close();
  } catch {
    // App may have already closed
  }

  try {
    if (existsSync(ctx.dataDir)) {
      rmSync(ctx.dataDir, { recursive: true, force: true });
    }
  } catch {
    // Best-effort cleanup
  }
}

/**
 * Mock Electron's dialog.showOpenDialog to return a specific file path.
 * Useful for import/backup tests that trigger native file dialogs.
 */
export async function mockFileDialog(
  electronApp: ElectronApplication,
  filePaths: string[]
): Promise<void> {
  await electronApp.evaluate(
    async ({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: paths,
      });
    },
    filePaths
  );
}

/**
 * Mock Electron's dialog.showSaveDialog to return a specific file path.
 */
export async function mockSaveDialog(
  electronApp: ElectronApplication,
  filePath: string
): Promise<void> {
  await electronApp.evaluate(
    async ({ dialog }, savePath) => {
      dialog.showSaveDialog = async () => ({
        canceled: false,
        filePath: savePath,
      });
    },
    filePath
  );
}

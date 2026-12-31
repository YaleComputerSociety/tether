// Clicks through a fresh demo in Chromium. Run with `bun run test:browser`.
// First time only: bunx playwright install --only-shell chromium
import { chromium } from 'playwright';

const base = 20000 + Math.floor(Math.random() * 20000);
const demo = Bun.spawn(['bun', import.meta.dir + '/../examples/demo.ts'], {
  env: { ...process.env, DEMO_PORT: String(base) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
// The demo prints one line once every service is listening.
await demo.stdout.getReader().read();

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  page.on('pageerror', (e) => console.error(e.message));
  await page.goto(`http://localhost:${base}`);
  for (const width of [375, 1080])
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme });
      await page.waitForTimeout(200);
      if (
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        )
      )
        throw Error('Horizontal overflow');
      if (process.env.SCREENSHOTS)
        await page.screenshot({
          path:
            process.env.SCREENSHOTS + '/tether-' + width + colorScheme + '.png',
          fullPage: true,
        });
    }
  const save = page.locator('.primary');
  const label = async (text: string) => {
    if ((await save.innerText()) !== text) throw Error('Expected ' + text);
  };
  const all = page.getByRole('checkbox', { name: 'Select all' });
  await label('Connect all');
  if (!(await all.isChecked())) throw Error('Select all starts checked');
  const course = page.getByRole('checkbox', { name: 'CourseTable' });
  const friends = page.getByRole('checkbox', { name: 'Friends' });
  const expand = page.getByRole('button', { name: 'CourseTable' });
  await friends.waitFor({ state: 'hidden' });
  await expand.click();
  await course.uncheck();
  if (await friends.isEnabled()) throw Error('Disabled product still shares');
  await label('Connect selected');
  if (!(await all.evaluate((el: HTMLInputElement) => el.indeterminate)))
    throw Error('Select all should be mixed');
  await course.check();
  if (!(await friends.isChecked())) throw Error('Permission choice was lost');
  await label('Connect all');
  const scopes = page.locator('#options-coursetable input');
  for (const scope of await scopes.all()) await scope.uncheck();
  if (!(await course.isChecked())) throw Error('Receive-only must be allowed');
  await course.uncheck();
  await course.check();
  for (const scope of await scopes.all())
    if (!(await scope.isChecked()))
      throw Error('Rechecking an empty product should select everything');
  await friends.uncheck();
  await course.uncheck();
  await course.check();
  if (await friends.isChecked()) throw Error('Partial choice was overwritten');
  await all.check();
  if (!(await friends.isChecked())) throw Error('Select all missed a box');
  await all.uncheck();
  if (await page.locator('[name=product]:checked').count())
    throw Error('Select all did not clear');
  await all.check();
  await friends.uncheck();
  let resume!: () => void;
  const gate = new Promise<void>((r) => (resume = r));
  await page.route(
    '**/api/grants',
    async (route) => {
      await gate;
      await route.fulfill({ status: 409, body: '{}' });
    },
    { times: 1 },
  );
  await save.click();
  await page.getByText('Saving changes…').waitFor();
  resume();
  await page.getByText(/Your permissions changed/).waitFor();
  await save.click();
  const done = page.getByRole('heading', { name: /all set/ });
  const edit = page.getByRole('link', { name: 'Edit connections' });
  await done.waitFor();
  if (process.env.SCREENSHOTS)
    await page.screenshot({
      path: process.env.SCREENSHOTS + '/tether-connected.png',
    });
  await edit.click();
  await save.waitFor();
  await label('Save connections');
  await expand.click();
  if (await friends.isChecked()) throw Error('Disabled scope restored');
  await friends.check();
  await save.click();
  await done.waitFor();
  const signOut = page.getByRole('button', { name: 'Sign out' });
  const account = page.getByRole('button', { name: 'Account menu' });
  await signOut.waitFor({ state: 'hidden' });
  await account.click();
  await signOut.waitFor();
  for (const el of await page.locator('.initials').all())
    if ((await el.innerText()) !== 'JC') throw Error('Expected initials');
  await page.getByRole('link', { name: 'Make your Yalemoji' }).waitFor();
  if (await page.locator('.edit').isVisible())
    throw Error('Nothing to edit without a Yalemoji');
  if (process.env.SCREENSHOTS)
    await page.screenshot({
      path: process.env.SCREENSHOTS + '/tether-account.png',
    });
  await page.keyboard.press('Escape');
  await signOut.waitFor({ state: 'hidden' });
  await account.click();
  await page.getByRole('heading').click();
  await signOut.waitFor({ state: 'hidden' });
  await account.click();
  await signOut.click();
  await page.getByText('Signed out', { exact: true }).waitFor();
  await page.goto(`http://localhost:${base + 2}`);
  await page.getByText('Your CourseTable friends').waitFor();
  console.log('Browser checks passed');
} finally {
  await browser.close();
  demo.kill();
}

/** Windows Electron smoke test. Use an isolated profile, generated pixels and
 * simulated shortcut callbacks. No provider calls. Optional --sample compares
 * a solid test background in local screen captures in memory, never saved. */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';
import { isolatedEnvironment } from './smoke-verdict.mjs';

const profile = mkdtempSync(join(tmpdir(), 'mc-region-test-'));
const env = isolatedEnvironment(process.env);
delete env.ELECTRON_RENDERER_URL;
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 2, onboarding: { schemaVersion: 1, completed: true },
  asr: { backend: 'cloud' },
  ui: { lang: 'en', stealth: true, hotkeyToggle: '', hotkeyShot: '' },
}));
let app;
try {
  app = await _electron.launch({ executablePath: process.argv[2], args: [resolve('.')],
    env: { ...env, MC_USERDATA: profile }, timeout: 20000 });
  const page = await app.firstWindow({ timeout: 12000 });
  page.setDefaultTimeout(6000);
  await page.locator('.titlebar.move-on-release').waitFor();
  await page.locator('select.session-select').waitFor();
  await page.waitForTimeout(750);
  const before = await app.evaluate(({ BrowserWindow, screen, desktopCapturer, nativeImage, globalShortcut, ipcMain }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const initial = { visible: win.isVisible(), protected: win.isContentProtected(), version: process.versions.electron };
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
    win.setBounds({ x: x + 10, y: y + 10, width: Math.min(850, width - 100), height: Math.min(500, height - 100) });
    const state = globalThis.regionTest = { callbacks: {}, shots: [], captures: 0, windows: 0 };
    state.localCapture = desktopCapturer.getSources.bind(desktopCapturer);
    globalShortcut.register = (key, fn) => { state.callbacks[key] = fn; return true; };
    globalShortcut.unregister = key => { delete state.callbacks[key]; };
    screen.getCursorScreenPoint = () => state.point;
    desktopCapturer.getSources = async () => {
      state.captures++;
      const display = screen.getPrimaryDisplay();
      const size = display.size;
      const thumbnail = nativeImage.createFromBitmap(Buffer.alloc(size.width * size.height * 4, 255), size);
      return [{ display_id: String(display.id), thumbnail }];
    };
    ipcMain.removeAllListeners('shot:ask');
    ipcMain.on('shot:ask', (_, payload) => state.shots.push(nativeImage.createFromDataURL(payload.imageDataUrl).getSize()));
    return { initial, protected: win.isContentProtected(), pos: win.getPosition(), size: win.getContentSize() };
  });
  console.log('Startup', before, await page.evaluate(async () => (await window.mc.getSettings()).contentProtection));
  assert.equal(before.protected, true);
  assert.equal(await page.evaluate(async () => (await window.mc.getSettings()).contentProtection.ok), true);
  await page.evaluate(() => window.mc.setSettings({ ui: { hotkeyShot: 'Control+Shift+S' } }));
  const position = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getPosition());
  await page.waitForFunction(([w,h]) => Math.abs(innerWidth - w) <= 1 && Math.abs(innerHeight - h) <= 1, before.size);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const brand = await page.locator('.brand').boundingBox();
  await page.mouse.move(brand.x + 8, brand.y + 5);
  await page.mouse.down();
  await page.mouse.move(brand.x + 53, brand.y + 32, { steps: 6 });
  assert.deepEqual(await position(), before.pos);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const after = await position();
  assert.ok(Math.abs(after[0] - before.pos[0] - 45) <= 1 && Math.abs(after[1] - before.pos[1] - 27) <= 1,
    JSON.stringify({ before, after }));
  console.log('PASS protected titlebar stays still until release', before.pos, after);

  await app.evaluate(({ app }) => { app.on('browser-window-created', () => globalThis.regionTest.windows++); });
  const press = (x, y) => app.evaluate((_, point) => {
    globalThis.regionTest.point = point;
    globalThis.regionTest.callbacks['Control+Shift+S']();
  }, { x, y });
  const hint = page.getByRole('button', { name: 'Cancel screenshot' });
  await press(30, 40);
  await hint.waitFor();
  await hint.click();
  await hint.waitFor({ state: 'hidden' });
  assert.equal(await app.evaluate(() => globalThis.regionTest.captures), 0);
  await press(30, 40);
  await hint.waitFor();
  await press(150, 110);
  await hint.waitFor({ state: 'hidden' });
  await page.waitForTimeout(300);
  const result = await app.evaluate(() => {
    const { shots, captures, windows } = globalThis.regionTest;
    return { shots, captures, windows };
  });
  assert.deepEqual(result, { shots: [{ width: 120, height: 70 }], captures: 1, windows: 0 });
  console.log('PASS cancel and two-corner crop without additional windows', result);
  const opened = app.waitForEvent('window', { timeout: 8000 });
  const drag = page.evaluate(() => window.mc.pickRegion({ drag: true })).catch(error => { console.error(error); return null; });
  const overlay = await opened;
  await overlay.locator('#tip').waitFor({ timeout: 6000 });
  await overlay.mouse.move(55, 50);
  await overlay.mouse.down();
  await overlay.mouse.move(175, 110);
  await overlay.mouse.up();
  assert.ok((await drag)?.startsWith('data:image/png'));
  console.log('PASS optional drag picker');
  if (process.argv.includes('--sample')) {
    await app.evaluate(async ({ BrowserWindow, screen }) => {
      const state = globalThis.regionTest;
      const main = BrowserWindow.getAllWindows()[0];
      const b = main.getBounds();
      const background = state.background = new BrowserWindow({
        ...b, x: b.x - 40, y: b.y - 28, width: b.width + 65, height: b.height + 50,
        frame: false, skipTaskbar: true, focusable: false, show: false, hasShadow: false,
        backgroundColor: '#238879', alwaysOnTop: true,
      });
      await background.loadURL('data:text/html,<body style="background:rgb(35,136,121)">');
      background.showInactive();
      main.moveTop();
      state.sample = async () => {
        const display = screen.getPrimaryDisplay();
        const sources = await state.localCapture({ types: ['screen'], thumbnailSize: display.size });
        const match = sources.find(s => s.display_id === String(display.id));
        if (!match && !state.reported) {
          state.reported = true;
          console.log('Display mapping', display.id, sources.map(s => s.display_id));
        }
        const source = match ?? (screen.getAllDisplays().length === 1 && sources.length === 1 ? sources[0] : undefined);
        if (!source) throw new Error(JSON.stringify({ primary: display.id, displays: screen.getAllDisplays().map(d => d.id), sources: sources.map(s => s.display_id) }));
        const image = source.thumbnail;
        const size = image.getSize();
        const bytes = image.toBitmap();
        let changed = 0;
        let total = 0;
        for (let y = b.y - 21; y < b.y + b.height + 6; y += 2) {
          for (let x = b.x - 32; x < b.x + b.width + 6; x += 2) {
            const px = Math.round((x - display.bounds.x) * size.width / display.bounds.width);
            const py = Math.round((y - display.bounds.y) * size.height / display.bounds.height);
            const i = (py * size.width + px) * 4;
            if (Math.abs(bytes[i] - 121) > 4 || Math.abs(bytes[i + 1] - 136) > 4 || Math.abs(bytes[i + 2] - 35) > 4) changed++;
            total++;
          }
        }
        return { changed, total, protected: main.isContentProtected() };
      };
    });
    await page.waitForTimeout(400);
    const sample = () => app.evaluate(() => globalThis.regionTest.sample());
    const frames = [await sample()];
    const point = await page.locator('.brand').boundingBox();
    await page.mouse.move(point.x + 40, point.y + 8);
    await page.mouse.down();
    for (let n = 1; n <= 4; n++) {
      await page.mouse.move(point.x + 40 - n * 6, point.y + 8 - n * 4);
      frames.push(await sample());
    }
    await page.mouse.up();
    for (let n = 0; n < 4; n++) frames.push(await sample());
    await app.evaluate(() => globalThis.regionTest.background.destroy());
    console.log('Local screen capture samples over test background', frames);
    assert.ok(frames.every(frame => frame.protected && frame.changed === 0));
  }
} finally {
  if (app) await app.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}

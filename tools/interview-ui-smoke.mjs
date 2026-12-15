/** Built React/preload, isolated profile, synthetic audio, ASR and model events. */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';
import { isolatedEnvironment } from './smoke-verdict.mjs';

const profile = mkdtempSync(join(tmpdir(), 'mc-interview-ui-'));
const env = isolatedEnvironment(process.env);
delete env.ELECTRON_RENDERER_URL;
const output = resolve('release/smoke/interview');
mkdirSync(output, { recursive: true });
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  version: 2, onboarding: { schemaVersion: 1, completed: true }, asr: { backend: 'cloud' },
  ui: { lang: 'zh', hotkeyToggle: '', hotkeyShot: 'Control+Alt+Shift+F8', opacity: 1 },
}));
let app;
try {
  app = await _electron.launch({ executablePath: process.argv[2], args: [resolve('.')],
    env: { ...env, MC_USERDATA: profile }, timeout: 20000 });
  const page = await app.firstWindow({ timeout: 12000 });
  page.setDefaultTimeout(7000);
  await page.locator('.session-select').first().waitFor();
  const settings = await page.evaluate(() => window.mc.setSettings({
    llm: { baseUrl: 'https://ws-fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
      model: 'deepseek-v4.1-flash-1017', apiKey: 'local-fixture', answerWithVision: true },
    vision: { baseUrl: 'https://fixture.invalid/v1', model: 'qwen3.8-omni-flash', apiKey: 'local-fixture' },
  }));
  await app.evaluate(({ BrowserWindow, ipcMain }, s) => {
    const win = BrowserWindow.getAllWindows()[0];
    const state = globalThis.interview = { requests: [], frames: 0, index: 0 };
    s.llm.apiKeySet = true;
    const handle = (channel, fn) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, fn); };
    const on = (channel, fn) => { ipcMain.removeAllListeners(channel); ipcMain.on(channel, fn); };
    handle('settings:get', () => s);
    handle('asr:replay', () => ({ ready: { kind: 'ready', ep: 'cloud' }, status: { kind: 'status', state: 'listening' } }));
    on('capture:pcm', () => state.frames++);
    on('llm:prewarm', () => {});
    // Keep production IPC, request construction, SSE parsing and metrics. Stub only the network.
    state.bodies = [];
    ipcMain.on('llm:ask', (_, p) => state.requests.push(p));
    globalThis.fetch = async (_url, init) => {
      state.bodies.push(JSON.parse(init.body));
      const encode = content => new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(encode('我会先核对业务结果。'));
        setTimeout(() => {
          controller.enqueue(encode('\n并发重放 · 唯一索引 · 流水核验\n我会重放同一笔请求，再核对订单和下游流水。'));
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
          controller.close();
        }, 450);
      } }), { headers: { 'content-type': 'text/event-stream' } });
    };
    const send = win.webContents.send.bind(win.webContents);
    win.webContents.send = (ch, ...args) => { if (ch !== 'asr:event') send(ch, ...args); };
    state.speak = (speaker, text) => {
      const now = Date.now();
      send('asr:event', { kind: 'segment', id: ++state.index, text, speaker,
        timings: { speechStartTs: now - 250, speechEndTs: now - 100, inferStartTs: now - 90, inferEndTs: now - 30 } });
    };
  }, settings);
  await page.reload();
  const btn = name => page.getByRole('button', { name, exact: true });
  const speak = (text, speaker = 'them') => app.evaluate((_, args) => globalThis.interview.speak(...args), [speaker, text]);
  const state = () => app.evaluate(() => ({ frames: globalThis.interview.frames, requests: globalThis.interview.requests, bodies: globalThis.interview.bodies }));
  await btn('▶ 开始').waitFor();
  await page.evaluate(() => {
    const fixtures = window.testSources = [];
    const acquire = async () => {
      const ctx = new AudioContext();
      const out = ctx.createMediaStreamDestination();
      const tone = ctx.createOscillator();
      tone.connect(out); tone.start(); await ctx.resume();
      fixtures.push({ ctx, tone, stream: out.stream });
      return out.stream;
    };
    navigator.mediaDevices.getDisplayMedia = acquire;
    navigator.mediaDevices.getUserMedia = acquire;
  });
  await btn('面试设置').click();
  await page.locator('.profile-row select').first().selectOption('testing');
  await btn('＋ 新增项目').click();
  const card = page.locator('.project-card');
  await card.locator('textarea').first().fill('支付项目');
  await card.locator('textarea').nth(1).fill('核对支付流水，验证重复回调');
  await card.locator('textarea').last().fill('不负责网关');
  await page.screenshot({ path: join(output, 'profile.png') });
  await btn('保存并确认事实').click();
  await btn('音频自检').click();
  await btn('检测 10 秒').click();
  await page.locator('dialog meter').waitFor();
  await page.locator('dialog').getByText(/已检测到声音/).waitFor({ timeout: 14000 });
  await page.locator('dialog').getByRole('button', { name: '麦克风', exact: true }).click();
  await btn('检测 10 秒').click();
  await page.locator('dialog meter').waitFor();
  await btn('结束检测').click();
  await btn('关闭').click();
  assert.equal((await state()).frames, 0);
  assert.ok(await page.evaluate(() => window.testSources.every(s => s.stream.getTracks().every(t => t.readyState === 'ended'))));
  console.log('PASS isolated 10s check and microphone cancellation');
  await btn('词典').click();
  await page.locator('dialog textarea').fill('派框架=Pytest');
  await btn('保存').click();
  await btn('持续答').click();
  await btn('▶ 开始').click();
  await btn('● 停止').waitFor();
  await page.locator('.live-strip meter').waitFor();
  assert.equal(await page.locator('.transcript .pane-empty').count(), 0);
  await speak('咱们今天主要聊一下你做过的支付项目，我会先简单介绍一下业务背景，然后再请你结合自己的工作经历来回答。');
  await page.waitForTimeout(1850);
  assert.equal((await state()).requests.length, 0);
  await speak('你会怎么用派框架验证重复回调？');
  await page.waitForTimeout(510);
  await speak('先只考虑服务端超时重试这个场景。');
  await speak('我用的是数据库唯一索引。', 'me');
  await page.locator('.turn-body').filter({ hasText: '我会先核对业务结果' }).locator('.cursor').waitFor();
  assert.equal(await page.locator('.answer-detail').count(), 0);
  await page.locator('.answer-timing summary').first().waitFor();
  await page.locator('.answer-detail summary').first().waitFor();
  const first = await state();
  assert.ok(first.frames > 0);
  assert.equal(first.bodies.length, 1);
  assert.equal(first.bodies[0].model, 'deepseek-v4.1-flash-1017');
  assert.equal(first.bodies[0].stream, true);
  assert.equal(first.bodies[0].enable_thinking, false);
  assert.match(JSON.stringify(first.bodies[0].messages), /核对支付流水/);
  assert.match(JSON.stringify(first.bodies[0].messages), /测试开发岗位/);
  assert.ok(first.requests[0].mergeMs >= 1000);
  await page.locator('.answer-timing summary').first().click();
  assert.match(await page.locator('.answer-timing').first().innerText(), /识别.*合并等待/);
  console.log('PASS text route, early first delta, profile, provider options and detailed latency');
  assert.equal(first.requests.length, 1);
  assert.equal(first.requests[0].question, '你会怎么用Pytest验证重复回调？先只考虑服务端超时重试这个场景。');
  assert.equal(first.requests[0].memo, '我用的是数据库唯一索引。');
  assert.ok(first.requests[0].recentTranscript.at(-1).startsWith('【本人实述】'));
  await page.locator('.answer-detail summary').first().click();
  await page.getByText('我会重放同一笔请求，再核对订单和下游流水。').waitFor();
  await page.screenshot({ path: join(output, 'main.png') });
  console.log('PASS live start, opening, condition merge, user speech, glossary and expandable answer');
  await speak('为什么');
  await page.locator('.turn').nth(1).locator('.answer-timing').waitFor();
  await speak('举个例子。');
  await page.locator('.turn').nth(2).locator('.answer-timing').waitFor();
  assert.equal((await state()).requests.length, 3);
  assert.match((await state()).requests[2].history[1].content, /未确认采用/);
  await btn('● 停止').click();
  await btn('▶ 开始').waitFor();
  await btn('持续答').click(); await btn('持续答').click();
  await page.waitForTimeout(1500);
  assert.equal((await state()).requests.length, 3);
  await page.locator('.answer-length').selectOption('deep');
  await btn('纠错').last().click();
  await page.locator('dialog textarea').fill('如何核对下游消息？');
  await btn('保存并回答').click();
  await page.locator('.turn').nth(3).waitFor();
  const next = (await state()).requests[3];
  await page.locator('.turn').nth(3).locator('.answer-timing').waitFor();
  assert.equal((await state()).bodies[3].enable_thinking, true);
  assert.equal(next.answerLength, 'deep');
  assert.equal(next.question, '如何核对下游消息？');
  assert.ok(next.recentTranscript.at(-1).endsWith(next.question));
  console.log('PASS short follow-ups, no replay after stop, edit-and-ask, answer length');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(640, 380));
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(output, 'small.png') });
  await page.reload();
  await page.locator('.turn').nth(3).waitFor();
  assert.equal(await page.locator('.answer-length').inputValue(), 'deep');
  await btn('面试设置').click();
  assert.equal(await page.locator('.profile-row select').first().inputValue(), 'testing');
  assert.equal(await page.locator('.project-card textarea').first().inputValue(), '支付项目');
  await btn('取消').click();
  await btn('词典').click();
  assert.equal(await page.locator('dialog textarea').inputValue(), '派框架=Pytest');
  console.log('PASS per-session preferences persist across reload');
} finally {
  if (app) await app.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}

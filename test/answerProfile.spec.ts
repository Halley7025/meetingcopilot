import { describe, expect, it, vi, afterEach } from 'vitest';
import { bailianOptions, isBailian, visionOptions } from '../shared/bailian';
import { compactHistory, compactTranscript, emptyProject, inferJob, questionType, projectBlock, type AnswerProfile } from '../shared/answerProfile';
import { mergeDelay, QuestionBuffer } from '../shared/interview';
import { buildAnswerMessages } from '../electron/llm/prompts';
import { PreparedRetrieval } from '../electron/ragAnswer';
import { chatStream } from '../electron/llm/adapter';

const base = 'https://ws-fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';
const model = 'deepseek-v4.1-flash-1017';
const profile: AnswerProfile = { job: 'testing', thinking: 'auto', projects: [
  { ...emptyProject(), name: '支付系统', responsibility: '完成回调测试', excluded: '没有写支付网关' },
  { ...emptyProject(), name: '温度计', stack: 'STM32' },
] };
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Bailian request policy', () => {
  it.each(['https://dashscope.aliyuncs.com/compatible-mode/v1', 'https://dashscope-intl.aliyuncs.com', base])('recognizes %s', url => {
    expect(isBailian(url)).toBe(true);
    expect(bailianOptions(url, model, 'standard')).toEqual({ enable_thinking: false, max_tokens: 640 });
  });
  it.each(['https://api.deepseek.com', 'https://dashscope.aliyuncs.com.other.invalid', 'http://dashscope.aliyuncs.com', 'https://example.com/maas.aliyuncs.com', 'invalid'])('keeps %s unchanged', url => {
    expect(bailianOptions(url, model, 'quick')).toEqual({});
  });
  it('does not use the deep text setting for screenshots on auto', () => {
    expect(visionOptions(base, 'qwen3.8-omni-flash')).toMatchObject({ enable_thinking: false });
    expect(visionOptions(base, 'qwen3.8-omni-flash', 'on')).toMatchObject({ enable_thinking: true });
    expect(visionOptions(base, 'qwen3.8-omni-flash', 'provider')).toEqual({});
  });
  it('respects overrides and unsupported models', () => {
    expect(bailianOptions(base, model, 'deep')).toMatchObject({ enable_thinking: true });
    expect(bailianOptions(base, model, 'deep', 'off')).toMatchObject({ enable_thinking: false });
    expect(bailianOptions(base, 'qwen-flash', 'quick', 'on')).toMatchObject({ enable_thinking: true });
    expect(bailianOptions(base, 'qwen3.8-omni-flash', 'deep', 'off')).toMatchObject({ enable_thinking: false });
    expect(bailianOptions(base, model, 'quick', 'provider')).toEqual({});
    expect(bailianOptions(base, 'unknown', 'standard')).toEqual({});
  });
  it('streams content with top-level provider options, skips reasoning, and makes one request', async () => {
    const mock = vi.fn(async (_url: string, _init: RequestInit) => new Response(
      'data: {"choices":[{"delta":{"reasoning_content":"hidden"}}]}\n\ndata: {"choices":[{"delta":{"content":"答案"}}]}\n\ndata: [DONE]\n\n'));
    vi.stubGlobal('fetch', mock);
    const onDelta = vi.fn();
    await chatStream({ baseUrl: base, apiKey: 'fixture', model, bailian: bailianOptions(base, model, 'quick') }, [], { onDelta });
    expect(onDelta).toHaveBeenCalledExactlyOnceWith('答案');
    expect(mock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(mock.mock.calls[0][1].body));
    expect(body).toMatchObject({ stream: true, enable_thinking: false, max_tokens: 320 });
    expect(body).not.toHaveProperty('thinking');
  });
});

describe('adaptive wait and retrieval overlap', () => {
  it('waits longer for incomplete and conditional questions', () => {
    expect(mergeDelay('为什么？', 1)).toBe(320);
    expect(mergeDelay('什么是指针？', 1)).toBe(450);
    expect(mergeDelay('如果掉电怎么办？', 1)).toBeGreaterThan(500);
    expect(mergeDelay('如果掉电，', 1)).toBeGreaterThan(1000);
  });
  it('starts early, replaces lookup on conditions, and clears on manual answer', () => {
    vi.useFakeTimers();
    const submit = vi.fn(), pending = vi.fn();
    const buffer = new QuestionBuffer(submit, pending);
    buffer.push('如何测试？');
    expect(pending).toHaveBeenLastCalledWith('如何测试？');
    vi.advanceTimersByTime(250);
    buffer.partial();
    vi.advanceTimersByTime(560);
    expect(submit).not.toHaveBeenCalled();
    buffer.push('考虑异常重试。');
    expect(pending).toHaveBeenLastCalledWith('如何测试？考虑异常重试。');
    buffer.manual('如何测试？');
    expect(pending).toHaveBeenLastCalledWith();
    vi.advanceTimersByTime(3000);
    expect(submit).not.toHaveBeenCalled();
  });
  it('never reuses a different scope or stale request and consumes a match once', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const cache = new PreparedRetrieval(cancel);
    const lookup = vi.fn(async () => ({ context: 'fixture', sources: [], durationMs: 5 }));
    cache.start('one', 'scope1', lookup);
    expect(cache.take('one', 'scope2')).toBeUndefined();
    expect(cancel).toHaveBeenCalledWith('one');
    cache.start('two', 'scope1', lookup);
    cache.start('three', 'scope1', lookup);
    expect(cancel).toHaveBeenCalledWith('two');
    expect(cache.take('two', 'scope1')).toBeUndefined();
    expect((await cache.take('three', 'scope1'))?.context).toBe('fixture');
    expect(cache.take('three', 'scope1')).toBeUndefined();
    cache.start('four', 'scope', lookup);
    vi.advanceTimersByTime(5100);
    expect(cancel).toHaveBeenCalledWith('four');
  });
});

describe('facts, context and role', () => {
  it.each([['为什么？','followup'],['如何排查卡死？','diagnosis'],['如何设计测试用例？','scenario'],
    ['数据库选型的取舍？','choice'],['介绍你的项目','behavioral'],['讲讲 Redis 的持久化原理','technical']])('routes %s', (q, kind) => {
    expect(questionType(q)).toBe(kind);
  });
  it('resolves job from the JD before glossary', () => {
    expect(inferJob('嵌入式固件', 'testing')).toBe('embedded');
    expect(inferJob('测试开发工程师')).toBe('testing');
    expect(inferJob('', 'embedded')).toBe('embedded');
    expect(inferJob()).toBe('general');
  });
  it('uses named project evidence and responsibility boundaries without mixing cards', () => {
    const question = '支付系统怎么测试？';
    const block = projectBlock(profile, question, []);
    expect(block).toContain('没有写支付网关');
    expect(block).not.toContain('STM32');
    const messages = buildAnswerMessages({ mode: 'continuous', recentTranscript: [], profile, question });
    expect(JSON.stringify(messages)).toContain('完成回调测试');
    expect(messages.at(-1)?.content).toContain('测试开发岗位');
    expect(messages.at(-1)?.content).toContain('测试场景');
    for (const mode of ['free', 'translate'] as const) {
      expect(JSON.stringify(buildAnswerMessages({ mode, profile, question, recentTranscript: [] }))).not.toContain('完成回调测试');
    }
  });
  it('keeps unrelated facts out and avoids repeating microphone speech', () => {
    const messages = buildAnswerMessages({ mode: 'continuous', question: '什么是TCP？', profile,
      recentTranscript: ['【本人实述】提过的背景'], memo: '提过的背景' });
    const text = JSON.stringify(messages);
    expect(text).not.toContain('支付系统');
    expect(text.match(/提过的背景/g)).toHaveLength(1);
  });
  it('removes duplicated transcript and limits history without treating suggestions as speech', () => {
    expect(compactTranscript(['【对方】问题','【本人实述】例子','【本人实述】例子'], '问题')).toEqual(['【本人实述】例子']);
    const turns = Array.from({ length: 20 }, (_, i) => ({ id: '' + i, label: '项目' + i, kind: 'segment' as const,
      text: 'a'.repeat(1000), status: 'done' as const }));
    const history = compactHistory(turns, '项目有哪些？');
    expect(history).toHaveLength(6);
    expect(history.at(-1)?.content).toContain('未确认采用');
    expect(history.at(-1)?.content.length).toBeLessThan(350);
  });
});

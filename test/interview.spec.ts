import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QuestionBuffer, answerSections, spokenContext } from '../shared/interview';
import { isLikelyQuestion } from '../shared/textHeuristics';
import { buildAnswerMessages } from '../electron/llm/prompts';
import { makeCorrector } from '../shared/terms';
import { AudioLevel } from '../src/audio/levels';
import { appendSegment } from '../shared/transcript';

describe('interview turn boundaries', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const q = '如果同一笔订单收到了两次支付成功回调，你会怎么测试？';
  const limit = '先只考虑服务端超时重试这个场景。';
  const opening = '咱们今天主要聊一下你做过的支付项目，我会先简单介绍一下业务背景，然后再请你结合自己的工作经历来回答。';
  it('drops the opening, merges a delayed qualifier and submits once', () => {
    const submit = vi.fn();
    const buffer = new QuestionBuffer(submit);
    buffer.push(opening);
    vi.advanceTimersByTime(1900);
    buffer.push(q);
    vi.advanceTimersByTime(510);
    buffer.push(limit);
    vi.advanceTimersByTime(1099);
    expect(submit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(submit).toHaveBeenCalledExactlyOnceWith(q + limit);
  });
  it('groups speech fragments and waits for an in-progress condition', () => {
    const submit = vi.fn();
    const buffer = new QuestionBuffer(submit);
    buffer.push('如果回调重复，');
    buffer.push('怎么办？');
    vi.advanceTimersByTime(850);
    buffer.partial();
    vi.advanceTimersByTime(1000);
    expect(submit).not.toHaveBeenCalled();
    buffer.push(limit);
    vi.advanceTimersByTime(1200);
    expect(submit).toHaveBeenCalledExactlyOnceWith('如果回调重复，怎么办？' + limit);
  });
  it('suppresses repeated finals, accepts a later repeat and cancels pending work on reset', () => {
    const submit = vi.fn();
    const buffer = new QuestionBuffer(submit);
    buffer.push(q); buffer.push(q);
    vi.advanceTimersByTime(1500);
    buffer.push(q.slice(0, -1));
    vi.advanceTimersByTime(11000);
    expect(submit).toHaveBeenCalledTimes(1);
    buffer.push(q); vi.advanceTimersByTime(1200);
    expect(submit).toHaveBeenCalledTimes(2);
    buffer.push('为什么'); buffer.reset();
    vi.advanceTimersByTime(5000);
    expect(submit).toHaveBeenCalledTimes(2);
  });
  it('manual answers cancel only the matching pending question', () => {
    const submit = vi.fn();
    const buffer = new QuestionBuffer(submit);
    buffer.push(q); buffer.push(limit); buffer.manual(q);
    vi.advanceTimersByTime(2000);
    expect(submit).not.toHaveBeenCalled();
    buffer.push('举个例子。'); buffer.manual('过去的问题');
    vi.advanceTimersByTime(2000);
    expect(submit).toHaveBeenCalledExactlyOnceWith('举个例子。');
  });
  it.each(['为什么','为什么？','举个例子。','具体点','然后呢','还有别的吗','有什么依据','如果失败了呢','Why','How so?'])('accepts %s', line => {
    expect(isLikelyQuestion(line)).toBe(true);
  });
  it.each([opening, '我先介绍一下业务背景', '好的。', '谢谢', '嗯'])('ignores %s', line => {
    expect(isLikelyQuestion(line)).toBe(false);
  });
});

describe('attribution and length', () => {
  it('attributes both channels and derives the memo from actual speech only', () => {
    const data = spokenContext([{ id: 1, startTs: 1, endTs: 2, text: '用了 Redis 吗？' },
      { id: 2, startTs: 3, endTs: 4, text: '用了唯一索引。', speaker: 'me' }]);
    expect(data.recentTranscript).toEqual(['【对方】用了 Redis 吗？', '【本人实述】用了唯一索引。']);
    expect(data.memo).toBe('用了唯一索引。');
    expect(spokenContext([]).memo).toBeUndefined();
  });
  it.each([['quick', '介绍项目', '40-80'], ['standard', '为什么', '40-80'],
    ['standard', '介绍项目', '100-180'], ['deep', '为什么', '200-350']] as const)('uses %s for %s', (answerLength, question, size) => {
    const msgs = buildAnswerMessages({ mode: 'continuous', recentTranscript: [], answerLength, question });
    expect(msgs.at(-1)?.content).toContain(size);
  });
  it('parses layered replies and preserves plain responses', () => {
    expect(answerSections('结论\n\n重放 · 核对\n完整回答')).toEqual({ conclusion: '结论', points: ['重放','核对'], body: '完整回答' });
    expect(answerSections('直接回答。')).toBeNull();
  });
});

describe('terminology', () => {
  it('normalizes terms across scripts and honors custom entries without cascading', () => {
    const fix = makeCorrector({ preset: 'auto', custom: '派测试=内部框架\n内部框架=禁止重写' }, '项目名 CloudBridge');
    expect(fix('派测试、py test、密等性、free rtos、i2c 和 cloudbridge')).toBe('内部框架、Pytest、幂等性、FreeRTOS、I²C 和 CloudBridge');
    expect(fix('I can use mysqlclient and pytest2')).toBe('I can use mysqlclient and pytest2');
  });
  it('supports per-role dictionaries and off mode', () => {
    const fix = makeCorrector({ preset: 'testing', custom: '' });
    expect(fix('py test free rtos')).toBe('Pytest free rtos');
    expect(makeCorrector({ preset: 'off', custom: 'foo=bar' })('foo py test')).toBe('foo py test');
  });
  it('retains original words on merge and never overwrites an edited bubble', () => {
    const a = { id: 1, text: 'Pytest', originalText: 'py test', startTs: 0, endTs: 10 };
    const b = { id: 2, text: '的用法', startTs: 20, endTs: 40 };
    expect(appendSegment([a], b)[0].originalText).toBe('py test的用法');
    expect(appendSegment([{ ...a, edited: true }], b)).toHaveLength(2);
    expect(appendSegment([{ ...a, text: '你好。' }], b)).toHaveLength(2);
  });
});

describe('local audio levels', () => {
  it('distinguishes missing frames, quiet frames, short spikes, speech and interruption', () => {
    const meter = new AudioLevel();
    meter.reset(0);
    expect(meter.read(3200).result).toBe('noAudio');
    meter.push(new Float32Array(1600).buffer, 16000);
    expect(meter.read(16000)).toMatchObject({ status: 'quiet', result: 'silence', value: 0 });
    const sound = new Float32Array(1600).fill(0.05).buffer;
    meter.push(sound, 16100);
    expect(meter.read(16110).result).toBe('silence');
    meter.push(sound, 16200); meter.push(sound, 16300);
    expect(meter.read(16400)).toMatchObject({ status: 'received', result: 'signal' });
    expect(meter.read(20000).status).toBe('noFrames');
    meter.reset(21000);
    expect(meter.read(21000)).toMatchObject({ status: 'waiting', value: 0 });
  });
});

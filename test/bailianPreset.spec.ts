import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SettingsStore, plainCipher } from '../electron/settings';
import { BAILIAN_TEXT, BAILIAN_RT, BAILIAN_MODELS } from '../shared/bailianPreset';
import { findPresetByEndpoint } from '../shared/providerCatalog';

describe('Bailian provider and key links', () => {
  let dir: string, file: string, s: SettingsStore;
  const text = { baseUrl: BAILIAN_TEXT, model: 'qwen-plus' };
  const rt = { baseUrl: BAILIAN_RT, model: 'fun-asr-realtime' };
  const test = { ...text, providerId: 'aliyun-dashscope-cn', capability: 'text-llm' } as const;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mc-bailian-'));
    file = join(dir, 'settings.json');
    s = new SettingsStore(file, plainCipher);
    s.applyPatch({ llm: text, asr: { realtime: rt } });
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  it.each(BAILIAN_MODELS)('recognizes %s without changing ASR', model => {
    expect(findPresetByEndpoint(BAILIAN_TEXT, model, 'text-llm')?.providerId).toBe('aliyun-dashscope-cn');
    expect(findPresetByEndpoint(BAILIAN_TEXT, model, 'asr-realtime')).toBeUndefined();
  });
  it('only uses a speech key with explicit selection; reload, rotate and remove', () => {
    s.applyPatch({ asr: { realtime: { apiKey: 'fixture-speech-only' } } });
    expect(s.testKey('llm', test)).toBeUndefined();
    expect(s.testKey('llm', { ...test, keyFrom: 'asr-realtime' })).toBe('fixture-speech-only');
    s.applyPatch({ bailianKeySource: 'asr-realtime' });
    s = new SettingsStore(file, plainCipher);
    expect(s.getLlmApiKey()).toBe('fixture-speech-only');
    expect(s.data.llm.apiKeyEnc).toBeFalsy();
    expect(JSON.stringify(s.getPublic())).not.toContain('fixture-speech-only');
    s.applyPatch({ asr: { realtime: { apiKey: 'next-speech' } } });
    expect(s.getLlmApiKey()).toBe('next-speech');
    s.applyPatch({ asr: { realtime: { apiKey: '' } } });
    expect(s.getPublic().llm.apiKeySet).toBe(false);
    expect(s.getLlmApiKey()).toBeUndefined();
  });
  it('AI key feeds streaming speech and unlink restores separate keys', () => {
    s.applyPatch({ llm: { apiKey: 'fixture-ai' }, asr: { realtime: { apiKey: 'fixture-rt' } }, bailianKeySource: 'llm' });
    s = new SettingsStore(file, plainCipher);
    expect(s.getRealtimeAsrApiKey()).toBe('fixture-ai');
    expect(s.testKey('asr-realtime', { ...rt, capability: 'asr-realtime', providerId: 'aliyun-dashscope-cn' })).toBe('fixture-ai');
    s.applyPatch({ bailianKeySource: 'separate' });
    expect(s.getRealtimeAsrApiKey()).toBe('fixture-rt');
    expect(s.getLlmApiKey()).toBe('fixture-ai');
  });
  it.each(['https://dashscope.aliyuncs.com.example.org/compatible-mode/v1',
    'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'https://example.org/'])('rejects mismatched destination: %s', baseUrl => {
    s.applyPatch({ llm: { apiKey: 'fixture-text' }, asr: { realtime: { apiKey: 'fixture-rt' } } });
    expect(s.testKey('llm', { ...test, baseUrl, keyFrom: 'asr-realtime' })).toBeUndefined();
    expect(s.testKey('llm', { ...test, baseUrl })).toBeUndefined();
    expect(() => s.applyPatch({ llm: { baseUrl }, bailianKeySource: 'asr-realtime' })).toThrow();
    s.applyPatch({ bailianKeySource: 'llm' });
    s.applyPatch({ llm: { baseUrl } });
    expect(s.getLlmApiKey()).toBeUndefined();
    expect(s.getRealtimeAsrApiKey()).toBe('fixture-rt');
    expect(s.getPublic().bailianKeySource).toBeUndefined();
  });
  it('leaves the old state intact on failed save', () => {
    vi.spyOn(s, 'save').mockImplementationOnce(() => { throw new Error('disk'); });
    expect(() => s.applyPatch({ bailianKeySource: 'llm', llm: { apiKey: 'not-written' } })).toThrow('disk');
    expect(s.getRealtimeAsrApiKey()).toBeUndefined();
    expect(s.data.bailianKeySource).toBeUndefined();
  });
});

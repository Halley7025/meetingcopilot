import type { Thinking } from './answerProfile';
import type { AnswerLength } from './interview';

// Do not send provider extensions on arbitrary OpenAI-compatible relays.
export function isBailian(baseUrl: string) {
  try {
    const u = new URL(baseUrl);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
      /^(?:dashscope(?:-intl|-us)?|(?:[a-z0-9-]+\.){1,2}maas)\.aliyuncs\.com$/.test(u.hostname);
  } catch { return false; }
}

export function supportsBailianThinking(model: string) {
  return /^(?:deepseek-v4(?:\.1)?-(?:flash|pro)|qwen-(?:flash|plus)|qwen3\.(?:5|6|7|8)-(?:flash|plus|omni-flash))(?:-\d{4}(?:-\d\d-\d\d)?|-latest)?$/i.test(model);
}

export function visionOptions(baseUrl: string, model: string, thinking: Thinking = 'auto') {
  return bailianOptions(baseUrl, model, 'deep', thinking === 'auto' ? 'off' : thinking);
}

export function bailianOptions(baseUrl: string, model: string, length: AnswerLength, thinking: Thinking = 'auto') {
  if (!isBailian(baseUrl) || !supportsBailianThinking(model) || thinking === 'provider') return {};
  const enabled = thinking === 'on' || (thinking === 'auto' && length === 'deep');
  return { enable_thinking: enabled, max_tokens: enabled ? 8192 : { quick: 320, standard: 640, deep: 1280 }[length] };
}

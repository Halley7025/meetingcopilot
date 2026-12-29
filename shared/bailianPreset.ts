// A credential link is local to one regional API pair. No hostname suffix matching.
export const BAILIAN_TEXT = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
export const BAILIAN_RT = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference';
export const BAILIAN_MODELS = [
  'qwen-plus', 'qwen-flash', 'qwen-max', 'qwen3.6-plus',
  'deepseek-v4.1-flash', 'deepseek-v4.1-flash-1214', 'deepseek-v4-pro',
] as const;
export type LinkSource = 'llm'|'asr-realtime'|'separate';
export function endpoint(url?:string) {
  return (url ?? '').trim().replace(/\/+$/,'');
}
export function isBeijingPair(text?:string,rt?:string) {
  return endpoint(text)===BAILIAN_TEXT && endpoint(rt)===BAILIAN_RT;
}
export function activeLink(source:unknown,text?:string,rt?:string):LinkSource {
  return (source==='llm'||source==='asr-realtime') && isBeijingPair(text,rt) ? source : 'separate';
}
export function changedHost(a?:string,b?:string) {
  if(endpoint(a)===endpoint(b))return false;
  try {
    const x=new URL(a??''),y=new URL(b??'');
    return x.origin!==y.origin || !!y.username || !!y.password;
  } catch { return true; }
}

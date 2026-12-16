import { isLikelyQuestion, isShortFollowUp } from './textHeuristics';
import { joinTexts, type TranscriptSegment } from './transcript';

export type AnswerLength = 'quick' | 'standard' | 'deep';
export function answerLength(value: AnswerLength | undefined, question: string): AnswerLength {
  if (value === 'deep' || value === 'quick') return value;
  return isShortFollowUp(question) ? 'quick' : 'standard';
}

const normalized = (text: string) => text.toLowerCase().replace(/[\s，。？！,.?!、；;]/g, '');

export function mergeDelay(question: string, parts: number) {
  if (/[，、,：:…]$/.test(question)) return 1600;
  if (isShortFollowUp(question) && parts === 1) return 320;
  // Conditional scenarios often have a second clause even after ASR inserted "?".
  if (parts > 1 || /如果|假如|假设|场景|回调|前提|条件|假定|suppose|what if/i.test(question)) return 1100;
  if (/[?？]$/.test(question) || /(?:是什么|怎么做|怎么办|吗|呢|的区别|原理)[。.]?$/.test(question)) return 450;
  return 850;
}

/** Feed finalized ASR events, never restored bubbles or rerenders. */
export class QuestionBuffer {
  private parts: string[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private lastAt = 0;
  private sent = new Map<string, number>();

  constructor(private readonly submit: (question: string) => void,
    private readonly pending?: (question?: string) => void) {}

  reset() {
    this.clearPending();
    this.sent.clear();
  }

  private clearPending(consume = false) {
    if (!consume) this.pending?.();
    clearTimeout(this.timer);
    this.parts = [];
    this.lastAt = 0;
  }

  private remember(text: string) {
    const now = Date.now();
    for (const [key, time] of this.sent) if (now - time >= 8000) this.sent.delete(key);
    this.sent.set(normalized(text), now);
  }

  manual(text: string) {
    const key = normalized(text);
    const pending = normalized(this.parts.join(''));
    if (key && pending && (pending.includes(key) || key.includes(pending))) this.clearPending();
    this.remember(text);
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const question = this.parts.reduce(joinTexts, '');
      this.clearPending(true);
      if (!isLikelyQuestion(question)) return this.pending?.();
      const last = this.sent.get(normalized(question));
      if (last !== undefined && Date.now() - last < (isShortFollowUp(question) ? 2200 : 8000)) return this.pending?.();
      this.remember(question);
      this.submit(question);
    }, ms);
  }

  partial() {
    if (this.parts.length) this.schedule(2100);
  }

  push(text: string) {
    const line = text.trim();
    if (!line || !normalized(line)) return;
    if (!isLikelyQuestion(line) && /^(咱们今天|今天主要|我们先|我先|接下来我|接下来我们).{0,24}(介绍|聊一下|说明|讲一下)/.test(line)) return;
    const now = Date.now();
    const previous = this.parts.at(-1);
    if (previous && normalized(previous) === normalized(line)) return;
    if (now - this.lastAt > 3200 && !this.parts.some(isLikelyQuestion)) this.clearPending();
    this.lastAt = now;
    if (/^(嗯+|好的?|对|行|明白了)[。！.]*$/.test(line)) return;
    // Some engines finalize progressively longer versions of one sentence.
    if (this.parts.length && previous && normalized(previous).length >= 5 &&
        normalized(line).startsWith(normalized(previous))) this.parts.pop();
    this.parts.push(line);
    if (this.parts.length > 8) {
      const extra = this.parts.findIndex(part => !isLikelyQuestion(part));
      this.parts.splice(extra >= 0 ? extra : 0, 1);
    }
    const question = this.parts.reduce(joinTexts, '');
    const ask = isLikelyQuestion(question);
    this.pending?.(ask ? question : undefined);
    this.schedule(ask ? mergeDelay(question, this.parts.length) : 3000);
  }
}

export function spokenContext(segments: TranscriptSegment[]) {
  const recentTranscript = segments.slice(-30).map(s =>
    (s.speaker === 'me' ? '【本人实述】' : '【对方】') + s.text);
  // Derived on demand so a manual correction or transcript clear takes effect
  // immediately. No model-generated answer can enter the speaker's record.
  const spoken = segments.filter(s => s.speaker === 'me' && s.text.trim())
    .map(s => s.text).join('\n').slice(-1000);
  return { recentTranscript, memo: spoken || undefined };
}

export function answerSections(text: string) {
  const lines = text.trim().split(/\n+/).map(s => s.trim()).filter(Boolean);
  if (lines.length < 3 || !/[·•｜|]/.test(lines[1])) return null;
  return { conclusion: lines[0], points: lines[1].split(/\s*[·•｜|]\s*/).filter(Boolean), body: lines.slice(2).join('\n') };
}

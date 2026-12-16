import type { LlmAskPayload } from '../shared/protocol';
import type { RagQueryInput, RagQueryResult, RagScope } from '../shared/rag';

const EMPTY_RESULT: RagQueryResult = {
  context: '',
  sources: [],
  durationMs: 0,
  fallback: 'unavailable',
};

/** A single local lookup can overlap the merge window. Results are single-use. */
export class PreparedRetrieval {
  private entry?: { id: string; key: string; result: Promise<RagQueryResult>; timeout: ReturnType<typeof setTimeout> };
  constructor(private readonly cancel: (id: string) => void) {}
  clear(id?: string) {
    const e = this.entry;
    if (!e || (id && id !== e.id)) return;
    clearTimeout(e.timeout);
    this.entry = undefined;
    this.cancel(e.id);
  }
  start(id: string, key: string, run: () => Promise<RagQueryResult>) {
    this.clear();
    this.entry = { id, key, result: run(), timeout: setTimeout(() => this.clear(id), 5000) };
  }
  take(id: string | undefined, key: string) {
    const e = this.entry;
    if (!e || !id || id !== e.id) return;
    if (key !== e.key) { this.clear(); return; }
    clearTimeout(e.timeout);
    this.entry = undefined;
    return e.result;
  }
}

export async function retrieveForAnswer(input: {
  host: { query(request: RagQueryInput): Promise<RagQueryResult> };
  requestId?: string;
  enabled: boolean;
  scope?: RagScope;
  mode: LlmAskPayload['mode'];
  question: string;
  recentTranscript: string[];
}): Promise<RagQueryResult> {
  const question = input.question.trim();
  if (!input.enabled || input.mode === 'translate' || !question || !input.scope?.enabled) {
    return { ...EMPTY_RESULT, sources: [] };
  }

  const transcript = input.recentTranscript
    .slice(-3)
    .map((line) => line.trim())
    .filter(Boolean);
  try {
    return await input.host.query({
      requestId: input.requestId,
      query: [question, ...transcript].join('\n'),
      scope: input.scope,
    });
  } catch {
    return { context: '', sources: [], durationMs: 0, fallback: 'error' };
  }
}


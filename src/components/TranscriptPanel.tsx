import { readTranscriptSelection, popupViewportCorrection } from '../transcriptSelection';
import { hintProps } from '../surfaceHints';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TranscriptSegment } from '../../shared/transcript';
import { useT } from '../i18n';
import { defaultTerms, type TermSettings } from '../../shared/terms';
import type { AudioLevel } from '../audio/levels';
import { LiveLevel } from './AudioCheck';

interface SelPopup {
  x: number;
  y: number;
}

/**
 * Scrollable, persistent transcript (R3). Dual-channel: 对方 (system audio,
 * left) vs 我 (mic, right). Each bubble is one VAD sentence; a long question
 * may span several bubbles, so besides per-bubble ⚡答, the user can drag-SELECT
 * exact text across bubbles → a popup answers precisely that selection.
 * Translation is INLINE (原文/译文 对照) and off-session, so it never pollutes
 * the answer context / wastes tokens.
 */
export function TranscriptPanel({
  segments,
  partials,
  answersReady,
  answersHint,
  onAsk,
  onTranslate,
  onClear,
  terms, onTerms, onEdit, level, micLevel, recognizing, onCheck,
}: {
  terms?: TermSettings;
  onTerms?: (value: TermSettings) => void;
  onEdit?: (seg: TranscriptSegment, text: string, ask: boolean) => void;
  level?: AudioLevel;
  micLevel?: AudioLevel;
  recognizing?: boolean;
  onCheck?: () => void;
  segments: TranscriptSegment[];
  partials?: { them?: string; me?: string };
  /** false = no LLM configured; transcription keeps working, ⚡答 does not */
  answersReady: boolean;
  answersHint: string;
  onAsk: (text: string) => void;
  onTranslate: (seg: TranscriptSegment) => void;
  onClear: () => void;
}) {
  const t = useT();
  const boxRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [stick, setStick] = useState(true);
  const [sel, setSel] = useState<SelPopup | null>(null);
  const [dict, setDict] = useState<TermSettings | null>(null);
  const [edit, setEdit] = useState<{ seg: TranscriptSegment; text: string } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const open = !!(dict || edit);
  useEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    el.showModal();
    return () => el.close();
  }, [open]);
  const close = () => { setEdit(null); setDict(null); };
  const invalid = dict?.custom.split(/\r?\n/).some(line => {
    const fields = line.split('=');
    return line.trim() && (fields.length !== 2 || fields.some(f => !f.trim() || f.trim().length > 60));
  });
  const saveEdit = (ask: boolean) => {
    if (!edit?.text.trim() || !onEdit) return;
    const latest = segments.find(s => s.id === edit.seg.id);
    // ASR can append a fragment while the editor is open. Keep its suffix.
    if (latest) onEdit(latest, edit.text.trim() + latest.text.slice(edit.seg.text.length), ask);
    close();
  };

  useEffect(() => {
    if (stick && boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [segments, partials, stick]);

  const onScroll = () => {
    const el = boxRef.current;
    if (!el) return;
    setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 48);
    setSel(null);
  };

  useEffect(() => {
    const clearInvalidSelection = () => {
      if (!readTranscriptSelection(boxRef.current, window.getSelection())) setSel(null);
    };
    document.addEventListener('selectionchange', clearInvalidSelection);
    return () => document.removeEventListener('selectionchange', clearInvalidSelection);
  }, []);

  // Measure the rendered, localized toolbar; centering on a tiny selection can
  // otherwise put half of it outside the window. Correct before paint.
  useLayoutEffect(() => {
    if (!sel || !popupRef.current) return;
    const delta = popupViewportCorrection(popupRef.current.getBoundingClientRect(), window.innerWidth, window.innerHeight);
    if (Math.abs(delta.x) > 0.5 || Math.abs(delta.y) > 0.5) setSel({ x: sel.x + delta.x, y: sel.y + delta.y });
  }, [sel]);

  const captureSelection = () => {
    const current = readTranscriptSelection(boxRef.current, window.getSelection());
    if (!current) { setSel(null); return; }
    const rect = current.range.getBoundingClientRect();
    setSel({ x: rect.left + rect.width / 2, y: rect.top });
  };

  const answerSel = () => {
    const current = readTranscriptSelection(boxRef.current, window.getSelection());
    if (answersReady && current) onAsk(current.text);
    window.getSelection()?.removeAllRanges();
    setSel(null);
  };

  return (
    <section className="pane pane-transcript">
      <header className="pane-head">
        <span className="pane-title">{t.transcript.title}</span>
        <span className="pane-hint">{level || micLevel ? '' : t.transcript.hint}</span>
        <button className="btn btn-sm" onClick={() => {
          setSel(null);
          if (readTranscriptSelection(boxRef.current, window.getSelection())) window.getSelection()?.removeAllRanges();
          onClear();
        }} {...hintProps(t.transcript.clearTitle)}>
          {t.transcript.clear}
        </button>
        {onTerms && <button className="btn btn-sm" onClick={() => setDict(terms ?? defaultTerms)}>{t.interview.terms}</button>}
        {onCheck && !level && !micLevel && <button className="btn btn-sm" onClick={onCheck}>{t.interview.check}</button>}
      </header>
      {(level || micLevel) && <div className="live-strip">
        {level && <LiveLevel level={level} recognizing={recognizing} />}
        {micLevel && <LiveLevel level={micLevel} mic />}
      </div>}
      {open && <dialog ref={dialog} className="interview-dialog" onCancel={close}>
        {dict && <>
          <strong>{t.interview.terms}</strong>
          <select aria-label={t.interview.preset} className="terms-preset"
            value={dict.preset} onChange={e => setDict({ ...dict, preset: e.target.value as TermSettings['preset'] })}>
            {(['auto', 'testing', 'embedded', 'off'] as const).map(k => <option key={k} value={k}>{t.interview[k]}</option>)}
          </select>
          <p>{t.interview.custom}</p>
          <textarea value={dict.custom} aria-label={t.interview.custom} maxLength={4000} placeholder="派测试=Pytest"
            onChange={e => setDict({ ...dict, custom: e.target.value })} />
          {invalid && <p role="alert">{t.interview.invalid}</p>}
        </>}
        {edit && <>
          <strong>{t.interview.edited}</strong>
          {edit.seg.originalText && <p>{t.interview.original} · {edit.seg.originalText}</p>}
          <textarea aria-label={t.interview.edited} value={edit.text} onChange={e => setEdit({ ...edit, text: e.target.value })} />
        </>}
        <div className="interview-actions">
          <button className="btn" onClick={close}>{t.settings.cancel}</button>
          {dict && <button className="btn btn-primary" disabled={invalid} onClick={() => { onTerms?.(dict); close(); }}>{t.settings.save}</button>}
          {edit && <button className="btn" disabled={!edit.text.trim()} onClick={() => saveEdit(false)}>{t.settings.save}</button>}
          {edit && edit.seg.speaker !== 'me' && answersReady && <button className="btn btn-primary" disabled={!edit.text.trim()}
            onClick={() => saveEdit(true)}>{t.interview.ask}</button>}
        </div>
      </dialog>}
      <div className="transcript" ref={boxRef} onScroll={onScroll} onMouseUp={captureSelection}>
        {segments.length === 0 && !level && !micLevel && !partials?.them && !partials?.me ? (
          <div className="pane-empty">{t.transcript.empty}</div>
        ) : (
          segments.map((s) => {
            const me = s.speaker === 'me';
            return (
              <div
                key={s.id}
                className={`bubble ${me ? 'bubble-me' : 'bubble-them'}`}
                {...hintProps(t.transcript.bubbleTitle)}
                onClick={() => {
                  if (!window.getSelection()?.toString().trim()) {
                    void navigator.clipboard.writeText(s.text);
                  }
                }}
              >
                <div className="bubble-role">{me ? t.transcript.me : t.transcript.them}</div>
                <div className="bubble-text">{s.text}</div>
                {(s.translation || s.translating) && (
                  <div className="bubble-trans">{s.translating ? t.transcript.translating : s.translation}</div>
                )}
                <div className="bubble-meta">
                  {s.originalText && <span {...hintProps(t.interview.original + ' · ' + s.originalText)}>{t.interview.corrected} · </span>}
                  {new Date(s.endTs).toLocaleTimeString(t.locale, { hour12: false })}
                  {s.lang
                    ? ` · ${s.lang === 'chinese' ? t.transcript.langZh : s.lang === 'english' ? t.transcript.langEn : s.lang}`
                    : ''}
                  {s.e2eMs !== undefined ? ` · ${(s.e2eMs / 1000).toFixed(2)}s` : ''}
                </div>
                <div className="bubble-btns">
                  {onEdit && <button className="bubble-ask" disabled={s.translating}
                    onClick={e => { e.stopPropagation(); setEdit({ seg: s, text: s.text }); }}>{t.interview.edit}</button>}
                  <button
                    className="bubble-ask"
                    {...hintProps(t.transcript.translateTitle)}
                    onClick={(e) => {
                      e.stopPropagation();
                      onTranslate(s);
                    }}
                  >
                    {t.transcript.translateBtn}
                  </button>
                  {!me && (
                    <button
                      className="bubble-ask"
                      disabled={!answersReady}
                      {...hintProps(answersReady ? t.transcript.answerTitle : answersHint)}
                      onClick={(e) => {
                        e.stopPropagation();
                        onAsk(s.text);
                      }}
                    >
                      {t.transcript.answerBtn}
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
        {partials?.them && (
          <div className="bubble bubble-them bubble-live">
            <div className="bubble-role">{`${t.transcript.them} · ${t.transcript.live}`}</div>
            <div className="bubble-text">{partials.them}</div>
          </div>
        )}
        {partials?.me && (
          <div className="bubble bubble-me bubble-live">
            <div className="bubble-role">{`${t.transcript.me} · ${t.transcript.live}`}</div>
            <div className="bubble-text">{partials.me}</div>
          </div>
        )}
        {!stick && (
          <button
            className="jump-bottom"
            onClick={() => {
              setStick(true);
              if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
            }}
          >
            {t.transcript.jumpLatest}
          </button>
        )}
      </div>
      {sel && (
        <div
          className="sel-popup"
          ref={popupRef}
          style={{ left: sel.x, top: sel.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            className="btn btn-sm btn-primary"
            disabled={!answersReady}
            {...hintProps(answersReady ? undefined : answersHint)}
            onClick={answerSel}
          >
            {t.transcript.answerSelection}
          </button>
        </div>
      )}
    </section>
  );
}

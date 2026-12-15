import { ProtectionPreference } from './components/ProtectionPreference';
import { SurfaceHints } from './components/SurfaceHints';
import { hintProps } from './surfaceHints';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnswerLang,
  AsrEvent,
  KbSlot,
  LlmAskPayload,
  PublicSettings,
  RegionStep,
  ShotPoint,
  StoredSession,
} from '../shared/protocol';
import {
  appendSegment,
  nextSegmentId,
  percentile,
  reindexSegments,
  type TranscriptSegment,
} from '../shared/transcript';
import { compactHistory, inferJob } from '../shared/answerProfile';
import { ProfileDialog } from './components/ProfileDialog';
import { QuestionBuffer, spokenContext } from '../shared/interview';
import { makeCorrector } from '../shared/terms';
import { AudioLevel } from './audio/levels';
import { AudioCheck } from './components/AudioCheck';
import { captureKindForPlatform } from '../shared/platform';
import { deriveServiceHealth } from '../shared/healthState';
import { LoopbackCapture } from './audio/loopbackCapture';
import { MicCapture, listMics } from './audio/micCapture';
import { TranscriptPanel } from './components/TranscriptPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { ServiceHealthPanel } from './components/ServiceHealthPanel';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
import { HelpPanel } from './components/HelpPanel';
import { StatusBar } from './components/StatusBar';
import { AnswerSession, type AnswerTurn } from './components/AnswerSession';
import { I18nProvider, getDict, type Dict } from './i18n';
import type { RagDocumentStatus, RagScope } from '../shared/rag';
import { KnowledgeScopeDialog } from './components/KnowledgeScopeDialog';
import { restoreSession } from '../shared/sessionActions';
import { applyPanelOpacity } from './panelOpacity';
import { clearError, setError, updateAsrUiState, type AsrUiState } from '../shared/asrUiState';

export type { AsrUiState } from '../shared/asrUiState';

export interface HudStats {
  lastE2eMs?: number;
  lastInferMs?: number;
  p50?: number;
  p95?: number;
  count: number;
}

const MAX_TURNS = 200;
let seq = 0;
const uid = (p: string) => `${p}-${++seq}-${Date.now()}`;

function newSession(name: string): StoredSession {
  return { id: uid('s'), name, createdAt: Date.now(), turns: [], segments: [] };
}

/** legacy single-slot KB → resume slot (dual-slot material, P0-2) */
function migrateKbSlots(s: StoredSession, fallbackName: string): StoredSession {
  if (!s.kbText || s.resumeText) return s;
  const { kbName, kbText, ...rest } = s;
  return { ...rest, resumeName: kbName ?? fallbackName, resumeText: kbText };
}

/** first-question topic → a short session title */
function deriveName(text: string, fallback: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return fallback;
  return t.length > 14 ? t.slice(0, 14) + '…' : t;
}

export function App() {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [protectionBusy, setProtectionBusy] = useState(false);
  const [protectionError, setProtectionError] = useState(false);
  const [protectionSaveError, setProtectionSaveError] = useState(false);
  const [protectionUnknown, setProtectionUnknown] = useState(true);
  const [asr, setAsr] = useState<AsrUiState>({ phase: 'loading', workerState: 'loading' });
  const [capturing, setCapturing] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showHealth, setShowHealth] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const pendingInfo = useRef<{ id?: string; finalAt: number; asrMs?: number } | null>(null);
  const lastRecognition = useRef<{ finalAt: number; asrMs?: number }>({ finalAt: 0 });
  const [showHelp, setShowHelp] = useState(false);
  const [showHud, setShowHud] = useState(true);
  const [hud, setHud] = useState<HudStats>({ count: 0 });
  const [continuous, setContinuous] = useState(false);
  const [mics, setMics] = useState<{ deviceId: string; label: string }[]>([]);
  const [micActive, setMicActive] = useState(false);
  const [checkingAudio, setCheckingAudio] = useState(false);
  const [audioIssue, setAudioIssue] = useState<'quiet' | 'noFrames'>();
  const audioLevels = useMemo(() => ({ them: new AudioLevel(), me: new AudioLevel() }), []);
  const streamPcm = useCallback((source: 'me' | 'them') => {
    audioLevels[source].reset();
    return (buf: ArrayBuffer, ts: number) => {
      audioLevels[source].push(buf, ts);
      window.mc.sendPcm(buf, ts, source);
    };
  }, [audioLevels]);
  const [partials, setPartials] = useState<{ them?: string; me?: string }>({});
  const [sessions, setSessions] = useState<StoredSession[]>([]);
  const [currentId, setCurrentId] = useState<string>('');
  const [ragScopeSessionId, setRagScopeSessionId] = useState<string | null>(null);
  const [ragDocuments, setRagDocuments] = useState<RagDocumentStatus[]>([]);
  const [deletedSession, setDeletedSession] = useState<{ session: StoredSession; index: number } | null>(null);
  const [kbNotice, setKbNotice] = useState<string | null>(null);
  const [regionStep, setRegionStep] = useState<RegionStep>(null);
  const dragStart = useRef<(ShotPoint & { id: number }) | null>(null);

  const loopbackRef = useRef<LoopbackCapture | null>(null);
  const themInputRef = useRef<MicCapture | null>(null);
  const micRef = useRef<MicCapture | null>(null);
  const settingsRef = useRef<PublicSettings | null>(null);
  const e2eSamples = useRef<number[]>([]);
  const sessionsRef = useRef<StoredSession[]>([]);
  const currentIdRef = useRef<string>('');
  const answerLangRef = useRef<AnswerLang>('chinese');
  const loaded = useRef(false);
  const ragScopeRequest = useRef(0);

  // UI language: settings-driven; ref mirror so stable callbacks stay fresh
  const t = getDict(settings?.ui.lang);
  const tRef = useRef<Dict>(t);
  tRef.current = t;

  if (!loopbackRef.current) loopbackRef.current = new LoopbackCapture();
  if (!themInputRef.current) themInputRef.current = new MicCapture();
  if (!micRef.current) micRef.current = new MicCapture();
  settingsRef.current = settings;
  sessionsRef.current = sessions;
  currentIdRef.current = currentId;

  const current = useMemo(
    () => sessions.find((s) => s.id === currentId) ?? null,
    [sessions, currentId],
  );
  const segments = current?.segments ?? [];
  const correct = useMemo(() => makeCorrector(current?.terms,
    [current?.resumeText, current?.jdText].filter(Boolean).join('\n')),
    [current?.terms, current?.resumeText, current?.jdText]);
  const correctRef = useRef(correct);
  correctRef.current = correct;

  const patchSession = useCallback((id: string, fn: (s: StoredSession) => StoredSession) => {
    setSessions((list) => list.map((s) => (s.id === id ? fn(s) : s)));
  }, []);

  const appendTurn = useCallback(
    (sessionId: string, turn: AnswerTurn) => {
      patchSession(sessionId, (s) => {
        const turns = [...s.turns, turn];
        return { ...s, turns: turns.length > MAX_TURNS ? turns.slice(turns.length - MAX_TURNS) : turns };
      });
    },
    [patchSession],
  );

  /** Session-specific materials. Older generated memos are not speaker evidence. */
  const currentMaterial = useCallback((): { resume?: string; jd?: string } => {
    const s = sessionsRef.current.find((x) => x.id === currentIdRef.current);
    return {
      resume: s?.resumeText || undefined,
      jd: s?.jdText || undefined,
    };
  }, []);

  /** P1-6: ask main to warm the DeepSeek prefix cache for the current material */
  const prewarm = useCallback(
    (immediate: boolean) => {
      const m = currentMaterial();
      window.mc.prewarm({ resume: m.resume, jd: m.jd, immediate });
    },
    [currentMaterial],
  );

  /** auto-name a session from its first real question (once) */
  const maybeTitle = useCallback(
    (sid: string, text?: string) => {
      if (!text?.trim()) return;
      patchSession(sid, (s) =>
        s.titled ? s : { ...s, name: deriveName(text, tRef.current.app.newSession), titled: true },
      );
    },
    [patchSession],
  );

  const askLlm = useCallback(
    (mode: 'segment' | 'continuous' | 'free' | 'translate', text?: string, edit?: { id: number; text: string }) => {
      const sid = currentIdRef.current;
      if (!sid) return;
      const requestId = uid('req');
      const session = sessionsRef.current.find((x) => x.id === sid);
      if (!session) return;
      const segs = (session.segments ?? []).map(s => edit?.id === s.id ? { ...s, text: edit.text } : s);
      // continuous: resolve the actual question NOW — the other party's latest
      // line — so the turn label (and thus session history) carries the real
      // question instead of a constant '对方最新发言' (v1 history-label bug)
      let question = text;
      if (mode === 'continuous' && !question) {
        for (let i = segs.length - 1; i >= 0; i--) {
          if ((segs[i].speaker ?? 'them') === 'them') {
            question = segs[i].text;
            break;
          }
        }
      }
      const label = question ?? (mode === 'continuous' ? tRef.current.app.latestRemark : '');
      appendTurn(sid, { id: requestId, kind: mode, label, text: '', status: 'streaming' });
      if (mode === 'segment' || mode === 'free') maybeTitle(sid, text);
      const material = mode === 'translate' ? {} : currentMaterial();
      const timing = mode === 'continuous' ? pendingInfo.current : null;
      if (timing) pendingInfo.current = null;
      const profile = session.profile ?? { job: 'auto', thinking: 'auto', projects: [] };
      const payload: LlmAskPayload = {
        preparedId: timing?.id, mergeMs: timing ? Math.max(0, Date.now() - timing.finalAt) : undefined,
        asrMs: timing?.asrMs,
        profile: { ...profile, job: profile.job === 'auto' ? inferJob(session.jdText, session.terms?.preset) : profile.job },
        requestId,
        mode,
        question: mode === 'free' ? undefined : question,
        freeQuestion: mode === 'free' ? text : undefined,
        ...spokenContext(segs),
        answerLength: session.answerLength,
        answerLang: answerLangRef.current,
        history: mode === 'translate' ? undefined : compactHistory(session.turns, label),
        ...material,
        ragScope: mode === 'translate' ? undefined : sessionsRef.current.find((s) => s.id === sid)?.ragScope,
      };
      window.mc.llmAsk(payload);
    },
    [appendTurn, currentMaterial, maybeTitle],
  );

  useEffect(() => {
    setAudioIssue(undefined);
    if (!capturing) return;
    const timer = setInterval(() => {
      const { status } = audioLevels.them.read();
      setAudioIssue(status === 'quiet' || status === 'noFrames' ? status : undefined);
    }, 500);
    return () => clearInterval(timer);
  }, [capturing, audioLevels]);
  const health = useMemo(
    () => (settings ? deriveServiceHealth({ settings, asr, capturing, audioIssue }) : null),
    [settings, asr, capturing, audioIssue],
  );
  const listening = useRef(false);
  const autoEnabled = continuous && capturing && !!currentId && !!health?.answersAvailable;
  listening.current = autoEnabled;
  const questions = useMemo(() => new QuestionBuffer(text => {
    if (listening.current) askLlm('continuous', text);
  }, question => {
    if (pendingInfo.current?.id) window.mc.llmCancel(pendingInfo.current.id);
    pendingInfo.current = question ? { ...lastRecognition.current } : null;
    const session = sessionsRef.current.find(s => s.id === currentIdRef.current);
    if (!question || !pendingInfo.current || !session?.ragScope?.enabled || !settingsRef.current?.rag.enabled) return;
    const id = uid('prep');
    pendingInfo.current.id = id;
    window.mc.prepareRag({ requestId: id, question, ragScope: session.ragScope,
      recentTranscript: spokenContext(session.segments ?? []).recentTranscript.slice(-3) });
  }), [askLlm]);
  useEffect(() => {
    questions.reset();
    setPartials({});
    return () => questions.reset();
  }, [currentId, questions]);
  useEffect(() => {
    if (!autoEnabled) questions.reset();
  }, [autoEnabled, questions]);

  const askShot = useCallback(
    (question: string, imageDataUrl?: string, sid = currentIdRef.current) => {
      const session = sessionsRef.current.find((s) => s.id === sid);
      if (!session) return;
      const requestId = uid('shot');
      appendTurn(sid, {
        id: requestId,
        kind: 'vision',
        label: question || tRef.current.app.readShot,
        text: '',
        status: 'streaming',
      });
      maybeTitle(sid, question || tRef.current.app.shotQuestion);
      const background = [session.resumeText, session.jdText].filter(Boolean).join('\n\n') || undefined;
      window.mc.shotAsk({ requestId, question, thinking: session.profile?.thinking, background, imageDataUrl, ragScope: sessionsRef.current.find((s) => s.id === sid)?.ragScope });
    },
    [appendTurn, currentMaterial, maybeTitle],
  );

  const doRegionShot = useCallback(async (first: ShotPoint) => {
    const sid = currentIdRef.current;
    try {
      const img = await window.mc.pickRegion({ first });
      if (img) askShot('', img, sid);
    } catch {
      setKbNotice(tRef.current.answer.shotFail);
    }
  }, [askShot]);

  // ---- boot: load settings + sessions ----
  useEffect(() => {
    void window.mc.getSettings().then((s) => {
      setSettings(s);
      setProtectionUnknown(typeof s.contentProtection?.actual !== 'boolean');
      setProtectionError(s.contentProtection?.ok !== true);
      answerLangRef.current = s.llm.answerLang;
    }).catch(() => { setProtectionUnknown(true); setProtectionError(true); });
    void window.mc.loadSessions().then((f) => {
      if (f.sessions.length) {
        // heal legacy duplicate segment ids (worker counter used to reset per
        // engine rebuild — translations then landed on multiple bubbles)
        setSessions(
          f.sessions.map((s) =>
            migrateKbSlots(
              { ...s, segments: reindexSegments(s.segments ?? []) },
              tRef.current.app.legacyKbName,
            ),
          ),
        );
        setCurrentId(f.currentId && f.sessions.some((s) => s.id === f.currentId) ? f.currentId : f.sessions[0].id);
      } else {
        const s = newSession(tRef.current.app.sessionN(1));
        setSessions([s]);
        setCurrentId(s.id);
      }
      loaded.current = true;
    });

    const handleAsrEvent = (ev: AsrEvent) => {
      setAsr((s) => updateAsrUiState(s, ev));
      if (ev.kind === 'partial') {
        if (listening.current && ev.speaker === 'them' && ev.text.trim()) questions.partial();
        setPartials((p) => ({ ...p, [ev.speaker]: ev.text }));
      } else if (ev.kind === 'segment') {
        setPartials((p) => ({ ...p, [ev.speaker]: undefined })); // final replaces the live partial
        const e2eMs = Date.now() - ev.timings.speechEndTs;
        const inferMs = ev.timings.inferEndTs - ev.timings.inferStartTs;
        e2eSamples.current.push(e2eMs);
        if (e2eSamples.current.length > 200) e2eSamples.current.shift();
        setHud({
          lastE2eMs: e2eMs,
          lastInferMs: inferMs,
          p50: percentile(e2eSamples.current, 50),
          p95: percentile(e2eSamples.current, 95),
          count: e2eSamples.current.length,
        });
        const sid = currentIdRef.current;
        const corrected = correctRef.current(ev.text);
        if (listening.current && ev.speaker === 'them') {
          lastRecognition.current = { finalAt: Date.now(), asrMs: e2eMs >= 0 && e2eMs < 120000 ? e2eMs : undefined };
          questions.push(corrected);
        }
        setSessions((list) =>
          list.map((s) =>
            s.id === sid
              ? {
                  ...s,
                  segments: appendSegment(s.segments ?? [], {
                    // NOT ev.id: the worker counter resets per engine rebuild,
                    // duplicating ids inside a persisted session
                    id: nextSegmentId(s.segments ?? []),
                    text: corrected,
                    originalText: corrected !== ev.text ? ev.text : undefined,
                    lang: ev.lang,
                    speaker: ev.speaker,
                    startTs: ev.timings.speechStartTs,
                    endTs: ev.timings.speechEndTs,
                    e2eMs,
                    inferMs,
                  }),
                }
              : s,
          ),
        );
      }
    };
    const off = window.mc.onAsrEvent(handleAsrEvent);
    // instant-ready cloud engines emit ready/status BEFORE this subscription
    // exists — pull the last ones so the UI never sticks at "模型加载中"
    void window.mc.asrReplay().then(({ ready, status }) => {
      if (ready) handleAsrEvent(ready);
      if (status) handleAsrEvent(status);
    });

    const offLlm = window.mc.onLlmEvent((ev) => {
      setSessions((list) =>
        list.map((s) => ({
          ...s,
          turns: s.turns.map((t) => {
            if (t.id !== ev.requestId) return t;
            if (ev.kind === 'delta') return { ...t, text: t.text + ev.text };
            if (ev.kind === 'done') return { ...t, text: ev.text || t.text, status: 'done', metrics: ev.metrics, sources: ev.sources };
            return { ...t, status: 'error', error: ev.message };
          }),
        })),
      );
    });

    const offShot = window.mc.onShotHotkey(first => void doRegionShot(first));
    const offStep = window.mc.onRegionStep(setRegionStep);

    window.__mcAutoStart = () => void startCapture();
    // visual-QA hooks (MC_MAIN_SHOT in electron/main.ts): open a panel from the
    // main process so it can be screenshotted
    window.__mcOpenSettings = () => setShowSettings(true);
    window.__mcOpenHelp = () => setShowHelp(true);
    return () => {
      off();
      offLlm();
      offShot();
      offStep();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- persist sessions (debounced) ----
  useEffect(() => {
    if (!loaded.current) return;
    const t = setTimeout(() => window.mc.saveSessions({ sessions, currentId }), 400);
    return () => clearTimeout(t);
  }, [sessions, currentId]);

  // ---- apply UI theme + answer font scale + panel opacity to the document root ----
  useEffect(() => {
    const ui = settings?.ui;
    if (!ui) return;
    document.documentElement.dataset.fontScale = ui.fontScale ?? 'medium';
    applyPanelOpacity(ui.opacity);
    const apply = () => {
      const mode = ui.theme ?? 'dark';
      const dark =
        mode === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : mode === 'dark';
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    if ((ui.theme ?? 'dark') !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings]);

  // auto-dismiss the KB parse notice
  useEffect(() => {
    if (!kbNotice) return;
    const t = setTimeout(() => setKbNotice(null), 8000);
    return () => clearTimeout(t);
  }, [kbNotice]);

  // switching sessions swaps the material → prefix dirty (reheats if capturing)
  useEffect(() => {
    if (!loaded.current || !currentId) return;
    prewarm(false);
  }, [currentId, prewarm]);

  // Windows: Electron system loopback. macOS/Linux: selected ordinary input
  // (typically a virtual audio device for meeting/system audio).
  const startCapture = useCallback(async () => {
    const inputMode = captureKindForPlatform(window.mc.platform) === 'input';
    const cap = inputMode ? themInputRef.current! : loopbackRef.current!;
    if (cap.running) return;
    try {
      if (inputMode) {
        await themInputRef.current!.start(
          settingsRef.current?.audio.themDeviceId,
          streamPcm('them'),
          { audioProcessing: false },
        );
        void listMics().then(setMics).catch(() => undefined);
      } else {
        await loopbackRef.current!.start(streamPcm('them'));
      }
      window.mc.captureStarted();
      setCapturing(true);
      setAsr((s) => clearError(s, 'capture'));
      prewarm(true); // ▶ = the meeting starts — build the KV prefix cache now
    } catch (e) {
      setAsr((s) => setError(s, 'capture', tRef.current.app.captureStartFail((e as Error).message)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopCapture = useCallback(async () => {
    listening.current = false;
    questions.reset();
    const cap =
      captureKindForPlatform(window.mc.platform) === 'input'
        ? themInputRef.current!
        : loopbackRef.current!;
    await cap.stop();
    window.mc.captureStopped();
    setCapturing(false);
    setPartials(p => ({ me: p.me }));
  }, [questions]);

  // 🎤 独立麦克风采集：只转麦克风(我)，与系统声音互不影响，按钮直接控制起停
  const toggleMicCapture = useCallback(async () => {
    const mic = micRef.current!;
    if (mic.running) {
      await mic.stop();
      setMicActive(false);
      setPartials(p => ({ them: p.them }));
      return;
    }
    try {
      await mic.start(settings?.audio.micDeviceId, streamPcm('me'));
      setMicActive(true);
      setAsr((s) => clearError(s, 'mic'));
      if (mics.length === 0) void listMics().then(setMics).catch(() => undefined);
    } catch (e) {
      setAsr((s) => setError(s, 'mic', tRef.current.app.micStartFail((e as Error).message)));
    }
  }, [settings, mics]);

  const setSeg = useCallback(
    (sid: string, segId: number, patch: Partial<TranscriptSegment>) => {
      setSessions((list) =>
        list.map((s) =>
          s.id === sid
            ? { ...s, segments: (s.segments ?? []).map((g) => (g.id === segId ? { ...g, ...patch } : g)) }
            : s,
        ),
      );
    },
    [],
  );

  const translateSegment = useCallback(
    (seg: TranscriptSegment) => {
      if (seg.translating) return; // re-translating an already-translated bubble is allowed
      const sid = currentIdRef.current;
      setSeg(sid, seg.id, { translating: true });
      window.mc
        .translate(seg.text)
        .then((zh) => setSeg(sid, seg.id, { translation: zh, translating: false }))
        .catch(() => setSeg(sid, seg.id, { translation: tRef.current.app.translateFail, translating: false }));
    },
    [setSeg],
  );

  const toggleStealth = useCallback(async () => {
    if (!settings || protectionBusy) return;
    setProtectionBusy(true);
    try {
      const result = await window.mc.setStealth(!settings.ui.stealth);
      setSettings(result);
      setProtectionUnknown(typeof result.contentProtection?.actual !== 'boolean');
      setProtectionError(result.contentProtection?.ok !== true);
      setProtectionSaveError(false);
    } catch {
      // Saving a future preference does not change current runtime protection.
      setProtectionSaveError(true);
    } finally { setProtectionBusy(false); }
  }, [settings, protectionBusy]);

  const toggleAnswerLang = useCallback(async () => {
    if (!settings) return;
    const next: AnswerLang = settings.llm.answerLang === 'chinese' ? 'english' : 'chinese';
    answerLangRef.current = next;
    const updated = await window.mc.setSettings({ llm: { answerLang: next } });
    setSettings(updated);
    answerLangRef.current = updated.llm.answerLang;
    prewarm(false); // lang is part of the stable prefix → mark dirty / reheat
  }, [settings, prewarm]);

  const selectMic = useCallback(
    async (deviceId: string) => {
      const updated = await window.mc.setSettings({ audio: { micDeviceId: deviceId || undefined } });
      setSettings(updated);
      // if the mic is currently on, restart it on the newly chosen device
      const mic = micRef.current!;
      if (mic.running) {
        await mic.stop();
        await mic
          .start(deviceId || undefined, streamPcm('me'))
          .then(() => { setMicActive(true); setAsr((s) => clearError(s, 'mic')); })
          .catch((e) => {
            setMicActive(false);
            setAsr((s) => setError(s, 'mic', tRef.current.app.micStartFail((e as Error).message)));
          });
      }
    },
    [],
  );

  const selectThemInput = useCallback(async (deviceId: string) => {
    const updated = await window.mc.setSettings({ audio: { themDeviceId: deviceId || undefined } });
    setSettings(updated);
    settingsRef.current = updated;
    const input = themInputRef.current!;
    if (input.running) {
      await input.stop();
      await input
        .start(
          deviceId || undefined,
          streamPcm('them'),
          { audioProcessing: false },
        )
        .then(() => setAsr((s) => clearError(s, 'capture')))
        .catch((e) => {
          window.mc.captureStopped();
          setCapturing(false);
          setAsr((s) => setError(s, 'capture', tRef.current.app.themInputSwitchFail((e as Error).message)));
        });
    }
  }, []);

  const clearTranscript = useCallback(() => {
    questions.reset();
    patchSession(currentIdRef.current, (s) => ({ ...s, segments: [], memo: undefined }));
  }, [patchSession, questions]);

  const cancelTurn = useCallback(
    (id: string) => {
      window.mc.llmCancel(id);
      patchSession(currentIdRef.current, (s) => ({
        ...s,
        turns: s.turns.map((t) => (t.id === id ? { ...t, status: 'done' } : t)),
      }));
    },
    [patchSession],
  );

  const createSession = useCallback(() => {
    const s = newSession(tRef.current.app.sessionN(sessionsRef.current.length + 1));
    setSessions((list) => [...list, s]);
    setCurrentId(s.id);
  }, []);

  const deleteSession = useCallback((id: string) => {
    const index = sessionsRef.current.findIndex((s) => s.id === id);
    if (index < 0) return;
    const session = sessionsRef.current[index];
    for (const turn of session.turns) {
      if (turn.status === 'streaming') window.mc.llmCancel(turn.id);
    }
    setDeletedSession({ session: { ...session, turns: session.turns.map((t) => t.status === 'streaming' ? { ...t, status: 'done' } : t) }, index });
    setSessions((list) => {
      const next = list.filter((s) => s.id !== id);
      if (next.length === 0) {
        const s = newSession(tRef.current.app.sessionN(1));
        setCurrentId(s.id);
        return [s];
      }
      setCurrentId((cur) => (cur === id ? next[0].id : cur));
      return next;
    });
  }, []);

  const undoDeleteSession = useCallback(() => {
    if (!deletedSession) return;
    setSessions((list) => restoreSession(list, deletedSession.session, deletedSession.index));
    setCurrentId(deletedSession.session.id);
    setDeletedSession(null);
  }, [deletedSession]);

  const renameSession = useCallback(
    (id: string, name: string) => {
      patchSession(id, (s) => ({ ...s, name: name.trim() || s.name, titled: true }));
    },
    [patchSession],
  );

  /** the overlays are mutually exclusive: one panel at a time, never stacked */
  const closePanels = useCallback(() => {
    setShowSettings(false);
    setShowHealth(false);
    setShowDiagnostics(false);
    setShowHelp(false);
  }, []);

  /**
   * Tray menu -> renderer (Phase 4 §A). Main only forwards what it cannot do
   * itself, and it has already made the window visible. 开始/停止转写
   * deliberately runs the SAME code path as the title-bar button, readiness
   * gate included, so the two can never disagree. Re-subscribed whenever that
   * state changes — cheaper and less error-prone than a fistful of refs.
   */
  useEffect(() => {
    return window.mc.onTrayCommand(({ command }) => {
      switch (command) {
        case 'toggle-capture':
          if (checkingAudio) return;
          if (capturing) void stopCapture();
          else if (asr.phase === 'ready') void startCapture();
          return;
        case 'new-session':
          createSession();
          return;
        case 'open-settings':
          closePanels();
          setShowSettings(true);
          return;
        case 'open-health':
          closePanels();
          setShowHealth(true);
          return;
        case 'open-help':
          closePanels();
          setShowHelp(true);
          return;
      }
    });
  }, [capturing, checkingAudio, asr.phase, startCapture, stopCapture, createSession, closePanels]);

  const pickKb = useCallback(
    async (slot: KbSlot) => {
      const sid = currentIdRef.current;
      const r = await window.mc.pickKnowledge(slot);
      if (!r) return;
      if (!r.text.trim()) {
        // deterministic parsers return '' for scanned/image-only PDFs
        setKbNotice(tRef.current.app.kbNoText(r.name));
        return;
      }
      setKbNotice(null);
      patchSession(sid, (s) =>
        slot === 'resume'
          ? { ...s, resumeName: r.name, resumeText: r.text }
          : { ...s, jdName: r.name, jdText: r.text },
      );
      if (sid !== currentIdRef.current) return;
      // material changed → reheat the prefix cache with the fresh bytes;
      // patchSession is async (React state), so pass the new slots directly
      window.mc.prewarm({
        resume: slot === 'resume' ? r.text : currentMaterial().resume,
        jd: slot === 'jd' ? r.text : currentMaterial().jd,
        immediate: true,
      });
    },
    [patchSession, currentMaterial],
  );

  const clearKb = useCallback(
    (slot: KbSlot) => {
      patchSession(currentIdRef.current, (s) =>
        slot === 'resume'
          ? { ...s, resumeName: undefined, resumeText: undefined }
          : { ...s, jdName: undefined, jdText: undefined },
      );
      // prefix went stale; reheats now if capturing, else at the next ▶
      window.mc.prewarm({
        resume: slot === 'resume' ? undefined : currentMaterial().resume,
        jd: slot === 'jd' ? undefined : currentMaterial().jd,
      });
    },
    [patchSession, currentMaterial],
  );

  /** the v1 -> v2 migration marks hand-configured profiles; show the notice
   * once until the user dismisses it (persisted in onboarding state) */
  const showUpgradeNotice =
    !!settings &&
    settings.version === 2 &&
    settings.onboarding.completed &&
    !!settings.onboarding.migratedFromV1 &&
    !settings.onboarding.dismissedUpgradePrompt;

  const dismissUpgradeNotice = async () => {
    const onboarding = await window.mc.saveOnboardingProgress({ dismissedUpgradePrompt: true });
    setSettings((s) => (s ? { ...s, onboarding } : s));
  };

  const visionReady =
    !!settings?.vision.baseUrl &&
    !!settings?.vision.model &&
    !!settings?.vision.apiKeySet;

  /**
   * One derivation for the status chips, the health panel and the answer
   * gating (shared/healthState.ts). A missing LLM key disables the answer
   * buttons with an explanation instead of letting every click produce the
   * same main-process error turn — but it never blocks transcription.
   */
  const answersReady = health?.answersAvailable ?? true;
  const moveOnRelease = window.mc.platform === 'win32' && settings?.contentProtection?.requested;

  return (
    <I18nProvider lang={settings?.ui.lang}>
      <SurfaceHints />
    <div className="app">
      <header
        className={moveOnRelease ? 'titlebar move-on-release' : 'titlebar'}
        onPointerDown={e => {
          if (!moveOnRelease || !e.isPrimary || e.button !== 0 ||
              (e.target as Element).closest('.titlebar-actions')) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          dragStart.current = { id: e.pointerId, x: e.screenX, y: e.screenY };
        }}
        onLostPointerCapture={e => {
          if (dragStart.current?.id === e.pointerId) dragStart.current = null;
        }}
        onPointerUp={e => {
          const start = dragStart.current;
          if (!start || start.id !== e.pointerId || e.button !== 0) return;
          dragStart.current = null;
          window.mc.moveBy(Math.round(e.screenX - start.x), Math.round(e.screenY - start.y));
        }}
      >
        <span className="brand">MeetingCopilot</span>
        <div className="titlebar-actions">
          <button
            className={capturing ? 'btn btn-live' : 'btn btn-primary'}
            onClick={() => (capturing ? void stopCapture() : void startCapture())}
            disabled={!capturing && asr.phase !== 'ready'}
            {...hintProps(captureKindForPlatform(window.mc.platform) === 'loopback'
                ? capturing
                  ? t.titlebar.stopTitle
                  : t.titlebar.startTitle
                : capturing
                  ? t.titlebar.stopInputTitle
                  : t.titlebar.startInputTitle)}
          >
            {capturing ? t.titlebar.stop : t.titlebar.start}
          </button>
          {captureKindForPlatform(window.mc.platform) === 'input' && mics.length > 0 && (
            <select
              className="mic-select"
              value={settings?.audio.themDeviceId ?? ''}
              onChange={(e) => void selectThemInput(e.target.value)}
              {...hintProps(t.titlebar.themDeviceTitle)} aria-label={t.titlebar.themDeviceTitle}
            >
              <option value="">{t.titlebar.themDeviceDefault}</option>
              {mics.map((m) => (
                <option key={m.deviceId} value={m.deviceId}>
                  {(m.label || t.titlebar.themDeviceDefault).slice(0, 14)}
                </option>
              ))}
            </select>
          )}
          <button
            className={continuous ? 'btn btn-on' : 'btn'}
            onClick={() => { questions.reset(); setContinuous((v) => !v); }}
            disabled={!answersReady && !continuous}
            {...hintProps(t.titlebar.continuousTitle)} aria-pressed={continuous}
          >
            {t.titlebar.continuous}
          </button>
          <button className="btn" disabled={!current} onClick={() => setProfileOpen(true)}
            {...hintProps(t.titlebar.modelTitle)}>{t.profile.button}</button>
          <button className="btn" onClick={() => void toggleAnswerLang()} {...hintProps(t.titlebar.answerLangTitle)}>
            {t.titlebar.answerLang(settings?.llm.answerLang === 'english')}
          </button>
          <button
            className={micActive ? 'btn btn-live' : 'btn'}
            onClick={() => void toggleMicCapture()}
            {...hintProps(t.titlebar.micTitle)} aria-pressed={micActive}
          >
            {micActive ? t.titlebar.micOn : t.titlebar.micOff}
          </button>
          {micActive && mics.length > 0 && (
            <select
              className="mic-select"
              value={settings?.audio.micDeviceId ?? ''}
              onChange={(e) => void selectMic(e.target.value)}
              {...hintProps(t.titlebar.micDeviceTitle)} aria-label={t.titlebar.micDeviceTitle}
            >
              <option value="">{t.titlebar.micDefault}</option>
              {mics.map((m) => (
                <option key={m.deviceId} value={m.deviceId}>
                  {(m.label || t.titlebar.micDefault).slice(0, 10)}
                </option>
              ))}
            </select>
          )}
          <ProtectionPreference actual={protectionUnknown ? null : settings?.contentProtection?.actual ?? null}
            nextLaunch={settings?.ui.stealth ?? true} busy={!settings || protectionBusy} onToggle={() => void toggleStealth()} />
          <button className="btn" onClick={() => setShowHud((v) => !v)} {...hintProps(t.titlebar.hudTitle)} aria-pressed={showHud}>
            HUD
          </button>
          <button className="btn" onClick={() => setShowSettings((v) => !v)} {...hintProps(t.titlebar.settingsTitle)} aria-label={t.titlebar.settingsTitle}>
            ⚙
          </button>
          <button className="btn" onClick={() => window.mc.hide()} {...hintProps(t.titlebar.hideTitle)} aria-label={t.titlebar.hideTitle}>
            —
          </button>
          <button className="btn btn-close" onClick={() => window.mc.quit()} {...hintProps(t.titlebar.quitTitle)} aria-label={t.titlebar.quitTitle}>
            ✕
          </button>
        </div>
      </header>
      <div className="upgrade-banner protection-update" role="status">
        {regionStep ? <>
          <span>{t.titlebar.cornerHint(regionStep, settings?.ui.hotkeyShot ?? '')}</span>
          <button className="btn btn-sm" onClick={() => window.mc.regionCancel()}>{t.titlebar.cancelShot}</button>
        </> : moveOnRelease && settings?.shotHotkeyAvailable === false ? t.titlebar.shortcutUnavailable
          : moveOnRelease ? t.titlebar.protectedControls : t.titlebar.protectionUpdate}
      </div>
      {protectionSaveError && <div className="upgrade-banner" role="alert">{t.titlebar.protectionSaveFailed}</div>}
      {protectionError && <div className="upgrade-banner" role="alert">{t.titlebar.protectionFailed}</div>}

      {/* grandfathered users (settings.json predates the wizard) get one
          dismissible pointer at the new wizard; wizard-created profiles never
          carry onboarding.migratedFromV1, so they never see it */}
      {showUpgradeNotice && (
        <div className="upgrade-banner">
          <span>{t.app.upgradeNotice}</span>
          <button className="btn btn-sm btn-primary" onClick={() => void window.mc.rerunOnboarding()}>
            {t.app.upgradeCheck}
          </button>
          <button className="btn btn-sm" onClick={() => void dismissUpgradeNotice()}>
            {t.app.upgradeSkip}
          </button>
        </div>
      )}

      {showHealth && settings && health && (
        <ServiceHealthPanel
          settings={settings}
          health={health}
          onClose={() => setShowHealth(false)}
          onOpenSettings={() => {
            setShowHealth(false);
            setShowSettings(true);
          }}
          onOpenDiagnostics={() => {
            setShowHealth(false);
            setShowDiagnostics(true);
          }}
          onSettingsRefreshed={setSettings}
        />
      )}

      {showDiagnostics && <DiagnosticsPanel onClose={() => setShowDiagnostics(false)} />}

      {showHelp && (
        <HelpPanel
          onClose={() => setShowHelp(false)}
          onOpenSettings={() => {
            setShowHelp(false);
            setShowSettings(true);
          }}
          onOpenDiagnostics={() => {
            setShowHelp(false);
            setShowDiagnostics(true);
          }}
        />
      )}

      {showSettings && settings && (
        <SettingsPanel
          onSettingsChanged={setSettings}
          settings={settings}
          onSaved={(s) => {
            setSettings(s);
            answerLangRef.current = s.llm.answerLang;
            setShowSettings(false);
          }}
          onClose={() => setShowSettings(false)}
          onRerunWizard={() => {
            setShowSettings(false);
            void window.mc.rerunOnboarding();
          }}
          onOpenDiagnostics={() => {
            setShowSettings(false);
            setShowDiagnostics(true);
          }}
          onOpenHelp={() => {
            setShowSettings(false);
            setShowHelp(true);
          }}
        />
      )}

      {ragScopeSessionId && <KnowledgeScopeDialog
        key={ragScopeSessionId}
        scope={sessions.find((session) => session.id === ragScopeSessionId)?.ragScope ?? { enabled: false }}
        documents={ragDocuments}
        onSave={(ragScope: RagScope) => {
          patchSession(ragScopeSessionId, (session) => ({ ...session, ragScope }));
          setRagScopeSessionId(null);
        }}
        onClose={() => setRagScopeSessionId(null)}
      />}

      {profileOpen && current && <ProfileDialog key={current.id} session={current} settings={settings}
        onClose={() => setProfileOpen(false)}
        onSave={profile => {
          patchSession(current.id, s => ({ ...s, profile }));
          setProfileOpen(false);
        }} />}
      {checkingAudio && <AudioCheck micId={settings?.audio.micDeviceId} themId={settings?.audio.themDeviceId}
        onClose={() => setCheckingAudio(false)} />}
      <div className="panes">
        <TranscriptPanel
          key={currentId}
          segments={segments}
          partials={partials}
          level={capturing ? audioLevels.them : undefined}
          micLevel={micActive ? audioLevels.me : undefined}
          recognizing={asr.workerState === 'transcribing' || !!partials.them}
          onCheck={() => setCheckingAudio(true)}
          answersReady={answersReady}
          answersHint={t.health.answersDisabled}
          onAsk={(text) => { questions.manual(text); askLlm('segment', text); }}
          terms={current?.terms}
          onTerms={terms => patchSession(currentId, s => ({ ...s, terms }))}
          onEdit={(seg, text, ask) => {
            questions.manual(seg.text);
            setSeg(currentId, seg.id, {
              text, originalText: seg.originalText ?? seg.text, edited: true,
              translation: undefined, translating: false,
            });
            if (ask) askLlm('segment', text, { id: seg.id, text });
          }}
          onTranslate={translateSegment}
          onClear={clearTranscript}
        />
        <AnswerSession
          sessions={sessions}
          currentId={currentId}
          answerLength={current?.answerLength ?? 'standard'}
          onLength={answerLength => patchSession(currentId, s => ({ ...s, answerLength }))}
          turns={current?.turns ?? []}
          resumeName={current?.resumeName}
          resumeChars={current?.resumeText?.length ?? 0}
          jdName={current?.jdName}
          jdChars={current?.jdText?.length ?? 0}
          notice={kbNotice}
          visionReady={visionReady}
          answersReady={answersReady}
          answersHint={t.health.answersDisabled}
          onSwitch={setCurrentId}
          onNew={createSession}
          onDelete={deleteSession}
          onUndoDelete={deletedSession ? undoDeleteSession : undefined}
          onOpenRagScope={settings?.rag.enabled ? () => {
            const sid = currentIdRef.current;
            const request = ++ragScopeRequest.current;
            void window.mc.getRagDocuments().then((documents) => {
              if (request !== ragScopeRequest.current || currentIdRef.current !== sid || !sessionsRef.current.some((s) => s.id === sid)) return;
              setRagDocuments(documents);
              setRagScopeSessionId(sid);
            }).catch(() => setKbNotice('Knowledge library unavailable / 资料库暂不可用'));
          } : undefined}
          onRename={renameSession}
          onPickKb={(slot) => void pickKb(slot)}
          onClearKb={clearKb}
          onCancel={cancelTurn}
          onRetry={(turn) => { if (turn.kind !== 'vision') askLlm(turn.kind, turn.label); }}
          onClear={() => patchSession(currentIdRef.current, (s) => ({ ...s, turns: [] }))}
          onFreeAsk={(q) => askLlm('free', q)}
          onShotAsk={askShot}
        />
      </div>

      <StatusBar
        backend={settings?.asr.backend}
        asr={asr}
        capturing={capturing}
        hud={showHud ? hud : undefined}
        health={health ?? undefined}
        onOpenHealth={() => setShowHealth((v) => !v)}
      />
    </div>
    </I18nProvider>
  );
}

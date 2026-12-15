import { useEffect, useRef, useState } from 'react';
import { captureKindForPlatform } from '../../shared/platform';
import { LoopbackCapture } from '../audio/loopbackCapture';
import { MicCapture } from '../audio/micCapture';
import { AudioLevel } from '../audio/levels';
import { useT } from '../i18n';

export function LiveLevel({ level, mic = false, recognizing = false }: {
  level: AudioLevel; mic?: boolean; recognizing?: boolean;
}) {
  const t = useT().interview;
  const [sample, setSample] = useState(() => level.read());
  useEffect(() => {
    const timer = setInterval(() => setSample(level.read()), 250);
    return () => clearInterval(timer);
  }, [level]);
  const warning = sample.status === 'noFrames' || sample.status === 'quiet';
  return <span className={warning ? 'live-level level-warn' : 'live-level'}>
    <meter aria-label={mic ? t.mic : t.system} min="0" max="100" value={sample.value} />
    {mic ? t.mic : ''} {warning ? t[sample.status] : recognizing ? t.transcribing : mic ? '' : t[sample.status]}
  </span>;
}

type Result = 'signal' | 'silence' | 'noAudio' | 'failed';
type Run = { cap: MicCapture | LoopbackCapture; timer?: number };
export function AudioCheck({ micId, themId, onClose }: {
  micId?: string; themId?: string; onClose: () => void;
}) {
  const t = useT().interview;
  const [mic, setMic] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const [results, setResults] = useState<{ mic?: Result; system?: Result }>({});
  const check = useRef<Run | null>(null);
  const level = useRef(new AudioLevel());
  const dialog = useRef<HTMLDialogElement>(null);
  function stop() {
    const run = check.current;
    check.current = null;
    if (!run) return;
    window.clearInterval(run.timer);
    void run.cap.stop().catch(() => {});
  }
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => { stop(); el.close(); };
  }, []);
  async function start() {
    if (check.current) return;
    const cap = mic || captureKindForPlatform(window.mc.platform) === 'input' ? new MicCapture() : new LoopbackCapture();
    const run: Run = { cap };
    check.current = run;
    const key = mic ? 'mic' : 'system';
    setResults(prev => ({ ...prev, [key]: undefined }));
    setLeft(-1);
    level.current.reset();
    const sample = (buf: ArrayBuffer) => level.current.push(buf);
    try {
      if (cap instanceof LoopbackCapture) await cap.start(sample);
      else await cap.start(mic ? micId : themId, sample, { audioProcessing: mic });
      if (check.current !== run) return;
      const deadline = Date.now() + 10000;
      setLeft(10);
      run.timer = window.setInterval(() => {
        if (check.current !== run) return;
        const seconds = Math.ceil((deadline - Date.now()) / 1000);
        if (seconds > 0) { setLeft(seconds); return; }
        const result = level.current.read().result;
        stop();
        setResults(prev => ({ ...prev, [key]: result }));
        setLeft(null);
      }, 200);
    } catch {
      if (check.current !== run) return;
      stop();
      setResults(prev => ({ ...prev, [key]: 'failed' }));
      setLeft(null);
    }
  }
  return <dialog className="interview-dialog" ref={dialog} onCancel={onClose}>
    <strong>{t.check}</strong>
    <p>{t.checkNote}</p>
    <div className="interview-actions">
      <button className="btn" aria-pressed={!mic} disabled={left !== null} onClick={() => setMic(false)}>{t.system}</button>
      <button className="btn" aria-pressed={mic} disabled={left !== null} onClick={() => setMic(true)}>{t.mic}</button>
    </div>
    <div role="status" className="check-results">
      {left !== null && (left < 0 ? t.starting : <>{left}s <LiveLevel level={level.current} mic={mic} /></>)}
      {results.system && <div>{t.system} · {t[results.system]}</div>}
      {results.mic && <div>{t.mic} · {t[results.mic]}</div>}
    </div>
    <div className="interview-actions">
      {left === null ? <button className="btn btn-primary" onClick={() => void start()}>{t.test}</button>
        : <button className="btn" onClick={() => { stop(); setLeft(null); }}>{t.stopTest}</button>}
      <button className="btn" onClick={onClose}>{t.close}</button>
    </div>
  </dialog>;
}

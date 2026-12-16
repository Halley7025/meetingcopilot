import { useEffect, useRef, useState } from 'react';
import { emptyProject, fields, inferJob, type AnswerProfile, type Job, type Thinking } from '../../shared/answerProfile';
import { isBailian, supportsBailianThinking } from '../../shared/bailian';
import type { PublicSettings, StoredSession } from '../../shared/protocol';
import { useT } from '../i18n';

export function ProfileDialog({ session, settings, onSave, onClose }: {
  session: StoredSession;
  settings: PublicSettings | null;
  onSave(profile: AnswerProfile): void;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, set] = useState<AnswerProfile>(session.profile ?? { job: 'auto', thinking: 'auto', projects: [] });
  const [expanded, expand] = useState<number | null>(null);
  const t = useT();
  const l = t.profile;
  const inferred = inferJob(session.jdText, session.terms?.preset);
  const roles = { general: l.general, testing: t.interview.testing, embedded: t.interview.embedded, auto: l.auto };
  const supported = settings && isBailian(settings.llm.baseUrl) && supportsBailianThinking(settings.llm.model);
  const valid = draft.projects.every(p => p.name.trim());
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog className="interview-dialog profile-dialog" ref={dialog} onCancel={onClose} aria-label={l.title}>
    <strong>{l.title}</strong>
    <p>{l.routes}<br/>{settings?.llm.model} · 📷 {settings?.vision.model || '—'}</p>
    <div className="profile-row">
      <label>{l.role}
        <select className="terms-preset" value={draft.job} onChange={e => set({ ...draft, job: e.target.value as Job })}>
          <option value="auto">{l.auto} · {roles[inferred]}</option>
          {(['testing', 'embedded', 'general'] as const).map(key => <option key={key} value={key}>{roles[key]}</option>)}
        </select>
      </label>
      <label>{l.thinking}
        <select className="terms-preset" value={draft.thinking} onChange={e => set({ ...draft, thinking: e.target.value as Thinking })}>
          <option value="auto">{l.adaptive}</option>
          {(['off', 'on', 'provider'] as const).map(key => <option key={key} value={key}>{l[key]}</option>)}
        </select>
      </label>
    </div>
    {!supported && <p>{l.unsupported}</p>}
    <div className="profile-head"><strong>{l.projects} · {draft.projects.length}</strong>
      <button className="btn btn-sm" disabled={draft.projects.length >= 12}
        onClick={() => { expand(draft.projects.length); set({ ...draft, projects: [...draft.projects, emptyProject()] }); }}>＋ {l.add}</button>
    </div>
    <p>{l.note}</p>
    {session.resumeText && <details><summary>{l.reference}</summary><div className="profile-resume">{session.resumeText}</div></details>}
    {draft.projects.map((project, i) => <details className="project-card" key={i} open={expanded === i}>
      <summary onClick={e => { e.preventDefault(); expand(expanded === i ? null : i); }}>{project.name || l.projects + ' ' + (i + 1)}</summary>
      {fields.map((field, j) => <label className="profile-field" key={field}>{l.fields[j]}
        <textarea rows={field === 'name' ? 1 : 2} maxLength={field === 'name' ? 60 : 240} value={project[field]}
          onChange={e => set({ ...draft, projects: draft.projects.map((p, n) => n === i ? { ...p, [field]: e.target.value } : p) })} />
      </label>)}
      <button className="btn btn-sm" onClick={() => { expand(null); set({ ...draft, projects: draft.projects.filter((_, n) => n !== i) }); }}>{l.remove}</button>
    </details>)}
    {!valid && <p role="alert">{l.missing}</p>}
    <div className="interview-actions">
      <button className="btn" onClick={onClose}>{t.rag.cancel}</button>
      <button className="btn btn-primary" disabled={!valid} onClick={() => onSave(draft)}>{l.confirm}</button>
    </div>
  </dialog>;
}

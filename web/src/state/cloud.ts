import { create } from 'zustand';
import { parseProject, usedMedia } from '../model/project.ts';
import type { Project } from '../model/types.ts';
import { db } from '../storage/db.ts';
import { setRemoteMedia } from '../storage/media.ts';
import { t } from '../i18n/index.ts';
import { S, openProject, saveNow, useStudio } from './studio.ts';

export type Role = 'OWNER' | 'PRODUCER' | 'EDITOR' | 'RECORDING_ARTIST' | 'REVIEWER' | 'VIEWER';
export const ROLES: Role[] = ['PRODUCER', 'EDITOR', 'RECORDING_ARTIST', 'REVIEWER', 'VIEWER'];
export interface User { id: string; email: string; display_name: string }
export interface CloudProject { id: string; name: string; role: Role; status: string; revision: number; updated_at: string; tempo: number | null; owner: string }
export interface Comment { id: string; author: string; author_id: string; body: string; kind: 'comment' | 'review_request'; track_id: string | null; time_sec: number | null; parent_id: string | null; resolved: boolean; created_at: string }
export interface Member { user_id: string; email: string; display_name: string; role: Role }
export interface Invitation { id: string; email: string; role: Role; project_id: string; project_name: string; token?: string; expires_at: string }
export interface VersionInfo { revision: number; label: string; created_at: string; author: string }
export interface Suggestion { title: string; reason: string; track_id: string | null; effect: string; parameters: { id: string; value: number }[]; confidence: 'low' | 'medium' | 'high' }
export interface AiReply { run_id: string; provider: string; model: string; answer: string; suggestions: Suggestion[]; usage: { input_tokens: number; output_tokens: number } }

export class ApiError extends Error { constructor(readonly status: number, message: string, readonly data?: any) { super(message); } }
const BASE = '/api/v1';
export async function api<T>(method: string, path: string, body?: unknown, raw = false): Promise<T> {
  let r: Response;
  const form = body instanceof FormData;
  try {
    // The custom header cannot be sent cross-site without CORS approval, which blocks CSRF.
    r = await fetch(BASE + path, { method, credentials: 'same-origin', headers: { 'X-Wanger-Client': 'web', ...(body && !form ? { 'Content-Type': 'application/json' } : {}) }, body: form ? body : body ? JSON.stringify(body) : undefined });
  } catch { throw new ApiError(0, t('The server cannot be reached. Local editing keeps working.')); }
  if (!r.ok) {
    const d = await r.json().catch(() => null), m = typeof d?.detail === 'string' ? d.detail : (d?.detail?.message ?? (Array.isArray(d?.detail) ? d.detail[0]?.msg : null));
    if (r.status === 401 && path !== '/auth/login') useCloud.setState({ user: null });
    throw new ApiError(r.status, m ?? (r.status >= 500 ? t('The server cannot be reached. Local editing keeps working.') : `HTTP ${r.status}`), d?.detail);
  }
  return raw ? (r as never) : r.status === 204 ? (undefined as T) : r.json();
}

export const useCloud = create<{ user: User | null; online: boolean; checked: boolean; busy: string; role: Role | null }>(() => ({ user: null, online: false, checked: false, busy: '', role: null }));
export async function checkSession() {
  try { const user = await api<User>('GET', '/auth/me'); useCloud.setState({ user, online: true, checked: true }); }
  catch (e) { useCloud.setState({ user: null, online: e instanceof ApiError && e.status === 401, checked: true }); }
}
export const login = async (email: string, password: string) => useCloud.setState({ user: await api<User>('POST', '/auth/login', { email, password }), online: true });
export const register = async (email: string, password: string, display_name: string) => useCloud.setState({ user: await api<User>('POST', '/auth/register', { email, password, display_name }), online: true });
export const logout = async () => { await api('POST', '/auth/logout'); useCloud.setState({ user: null, role: null }); };

const canWrite = (r: Role) => ['OWNER', 'PRODUCER', 'EDITOR', 'RECORDING_ARTIST'].includes(r);
/** Upload missing audio, then the document. The server refuses the write if someone saved in between. */
export async function uploadProject(label = ''): Promise<void> {
  await saveNow();
  const p = S().project;
  if (!p) return;
  try {
    let cloud = p.cloud;
    if (!cloud) { useCloud.setState({ busy: t('Creating cloud project…') }); const r = await api<{ id: string; revision: number }>('POST', '/projects', { document: { ...p, tracks: [], media: {} }, label: 'Created' }); cloud = { projectId: r.id, revision: r.revision }; setLink(p.id, cloud); }
    const have = new Set((await api<{ client_id: string }[]>('GET', `/projects/${cloud.projectId}/media`)).map((m) => m.client_id));
    const need = [...usedMedia(p)].filter((id) => !have.has(id));
    let i = 0;
    for (const id of need) {
      useCloud.setState({ busy: t('Uploading audio {a} of {b}…', { a: ++i, b: need.length }) });
      const m = await db.media(id);
      if (!m) throw new Error(t('“{name}” is missing on this device, so the project cannot be uploaded completely.', { name: p.media[id]?.name ?? id }));
      const f = new FormData();
      f.set('client_id', id); f.set('name', m.name); f.set('source', m.source); f.set('file', m.blob, 'audio');
      await api('POST', `/projects/${cloud.projectId}/media`, f);
    }
    useCloud.setState({ busy: t('Saving project…') });
    const { cloud: _c, ...document } = p;
    const r = await api<{ revision: number }>('PUT', `/projects/${cloud.projectId}`, { document, base_revision: cloud.revision, label });
    setLink(p.id, { projectId: cloud.projectId, revision: r.revision });
    await saveNow();
  } finally { useCloud.setState({ busy: '' }); }
}
function setLink(id: string, cloud: Project['cloud']) { const p = S().project; if (p?.id === id) S().set({ project: { ...p, cloud }, save: 'unsaved' }); }

export async function openCloud(id: string) {
  useCloud.setState({ busy: t('Opening project…') });
  try {
    const r = await api<{ document: Project; revision: number; role: Role }>('GET', `/projects/${id}`);
    const doc = parseProject(r.document), local = (await db.projects()).find((q) => q.cloud?.projectId === id);
    if (local && local.cloud!.revision !== r.revision) await db.putVersion({ id: crypto.randomUUID(), projectId: local.id, at: new Date().toISOString(), label: t('Local copy before opening cloud version'), auto: false, doc: local });
    if (local && local.cloud!.revision === r.revision) await openProject(local);
    else { const p = { ...doc, id: local?.id ?? doc.id, revision: (local?.revision ?? 0) + 1, cloud: { projectId: id, revision: r.revision } }; await db.putProject(p); await openProject(p); }
    useCloud.setState({ role: r.role });
  } finally { useCloud.setState({ busy: '' }); }
}
export const mayEdit = () => { const r = useCloud.getState().role; return !r || canWrite(r); };

setRemoteMedia(async (id) => {
  const c = useStudio.getState().project?.cloud;
  if (!c || !useCloud.getState().user) return null;
  try {
    const r = await api<Response>('GET', `/projects/${c.projectId}/media/${encodeURIComponent(id)}/content`, undefined, true), blob = await r.blob(), m = useStudio.getState().project?.media[id];
    if (m) await db.putMedia({ ...m, blob });
    return blob;
  } catch { return null; }
});

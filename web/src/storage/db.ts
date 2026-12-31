import type { Pcm } from '../dsp/wav.ts';
import type { FxInstance, MediaRef, Project } from '../model/types.ts';

export interface StoredMedia extends MediaRef { blob: Blob }
export interface StoredVersion { id: string; projectId: string; at: string; label: string; auto: boolean; doc: Project }
export interface RecSession { id: string; projectId: string; trackId: string; startedAt: string; sampleRate: number; stereo: boolean; latency: number }
export interface RecPart { session: string; seq: number; take: number; pos: number; L: Float32Array; R: Float32Array | null }
export interface UserPreset { id: string; name: string; kind: 'chain' | 'fx'; type?: string; fx: FxInstance[] }
export interface LibraryItem { id: string; name: string; category: string; tags: string[]; mediaId: string; license: string }

let dbp: Promise<IDBDatabase> | null = null;
export function openDb(): Promise<IDBDatabase> {
  return (dbp ??= new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open('wanger-studio', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('projects', { keyPath: 'id' });
      d.createObjectStore('versions', { keyPath: 'id' }).createIndex('projectId', 'projectId');
      d.createObjectStore('media', { keyPath: 'id' });
      d.createObjectStore('recSessions', { keyPath: 'id' });
      d.createObjectStore('recParts', { keyPath: ['session', 'seq'] });
      d.createObjectStore('presets', { keyPath: 'id' });
      d.createObjectStore('library', { keyPath: 'id' });
    };
    r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); res(r.result); };
    r.onerror = () => { dbp = null; rej(r.error); };
  }));
}
type Store = 'projects' | 'versions' | 'media' | 'recSessions' | 'recParts' | 'presets' | 'library';
async function tx<T>(s: Store | Store[], mode: IDBTransactionMode, f: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
  const d = await openDb();
  return new Promise((res, rej) => {
    const t = d.transaction(s, mode);
    const q = f(t);
    t.oncomplete = () => res(q ? q.result : (undefined as T));
    t.onerror = t.onabort = () => rej(t.error ?? new Error('Storage transaction failed'));
  });
}
const all = <T>(s: Store) => tx<T[]>(s, 'readonly', (t) => t.objectStore(s).getAll());
const get = <T>(s: Store, k: IDBValidKey) => tx<T | undefined>(s, 'readonly', (t) => t.objectStore(s).get(k));
const put = (s: Store, v: unknown) => tx<IDBValidKey>(s, 'readwrite', (t) => t.objectStore(s).put(v));
const del = (s: Store, k: IDBValidKey | IDBKeyRange) => tx(s, 'readwrite', (t) => t.objectStore(s).delete(k));

export const db = {
  projects: () => all<Project>('projects'), project: (id: string) => get<Project>('projects', id), putProject: (p: Project) => put('projects', p),
  versions: async (projectId: string) => (await tx<StoredVersion[]>('versions', 'readonly', (t) => t.objectStore('versions').index('projectId').getAll(projectId))).sort((a, b) => b.at.localeCompare(a.at)),
  putVersion: (v: StoredVersion) => put('versions', v), delVersion: (id: string) => del('versions', id),
  media: (id: string) => get<StoredMedia>('media', id), allMedia: () => all<StoredMedia>('media'), putMedia: (m: StoredMedia) => put('media', m),
  mediaIds: () => tx<IDBValidKey[]>('media', 'readonly', (t) => t.objectStore('media').getAllKeys()) as Promise<string[]>, delMedia: (id: string) => del('media', id),
  recSessions: () => all<RecSession>('recSessions'), putRecSession: (s: RecSession) => put('recSessions', s), putRecPart: (p: RecPart) => put('recParts', p),
  recParts: (s: string) => tx<RecPart[]>('recParts', 'readonly', (t) => t.objectStore('recParts').getAll(IDBKeyRange.bound([s, 0], [s, Infinity]))),
  clearRec: async (s: string) => { await del('recParts', IDBKeyRange.bound([s, 0], [s, Infinity])); await del('recSessions', s); },
  presets: () => all<UserPreset>('presets'), putPreset: (p: UserPreset) => put('presets', p), delPreset: (id: string) => del('presets', id),
  library: () => all<LibraryItem>('library'), putLibrary: (l: LibraryItem) => put('library', l), delLibrary: (id: string) => del('library', id),
};
export type { Pcm };

import { strFromU8, strToU8, unzip, zip } from 'fflate';
import { parseProject, uid, usedMedia } from '../model/project.ts';
import type { MediaRef, Project } from '../model/types.ts';
import { db } from './db.ts';
import { sha256 } from './media.ts';

/** .wanger = ZIP with project.json plus the original media files, byte for byte. */
export async function packProject(p: Project): Promise<{ data: Uint8Array; missing: string[] }> {
  const files: Record<string, [Uint8Array, { level: 0 | 6 }]> = {}, missing: string[] = [], media: Record<string, MediaRef> = {};
  for (const id of usedMedia(p)) {
    const m = await db.media(id);
    if (!m) { missing.push(p.media[id]?.name ?? id); if (p.media[id]) media[id] = p.media[id]; continue; }
    const { blob, ...ref } = m;
    media[id] = ref;
    files[`media/${id}`] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }];
  }
  const { cloud: _c, ...doc } = p;
  files['project.json'] = [strToU8(JSON.stringify({ ...doc, media })), { level: 6 }];
  return { data: await new Promise((res, rej) => zip(files, (e, d) => (e ? rej(e) : res(d)))), missing };
}
export async function unpackProject(buf: Uint8Array): Promise<{ project: Project; damaged: string[] }> {
  let total = 0;
  const f = await new Promise<Record<string, Uint8Array>>((res, rej) => unzip(buf, { filter: (x) => { total += x.originalSize; return (x.name === 'project.json' || /^media\/[\w-]+$/.test(x.name)) && total < 4e9; } }, (e, d) => (e ? rej(new Error('This is not a Wanger Studio backup')) : res(d))));
  if (!f['project.json']) throw new Error('This is not a Wanger Studio backup');
  const project = parseProject(JSON.parse(strFromU8(f['project.json']))), damaged: string[] = [];
  for (const id of usedMedia(project)) {
    const d = f[`media/${id}`], ref = project.media[id];
    if (!d || !ref) { damaged.push(ref?.name ?? id); continue; }
    const b = d.slice().buffer as ArrayBuffer, h = await sha256(b);
    if (ref.hash && h && h !== ref.hash) { damaged.push(ref.name); continue; }
    if (!(await db.media(id))) await db.putMedia({ ...ref, id, blob: new Blob([b]) });
  }
  // Restoring never overwrites an existing project.
  const taken = await db.project(project.id);
  const out = { ...project, id: taken ? uid() : project.id, name: taken ? `${project.name} (restored)` : project.name, cloud: undefined };
  await db.putProject(out);
  return { project: out, damaged };
}
export async function exportBackup(p: Project) {
  const { data, missing } = await packProject(p), { download } = await import('../state/transport.ts'), { toast } = await import('../state/studio.ts');
  download(new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), `${p.name.replace(/[\\/:*?"<>|]/g, '_')}.wanger`);
  if (missing.length) toast(`Missing audio was left out: ${missing.join(', ')}`, 'error', { sticky: true });
}

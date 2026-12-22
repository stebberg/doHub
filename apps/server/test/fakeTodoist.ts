import { SYNC_URL } from '../src/lib/todoist.js';

/**
 * A small in-memory Todoist (Sync API v1) for tests: resources with versions, sync tokens,
 * and the commands doHub sends. Also answers Pushover, recording the messages.
 */
type Obj = Record<string, any> & { id: string; v: number };

export class FakeTodoist {
  token = 'good-token-123456';
  counter = 1;
  n = 100;
  projects = new Map<string, Obj>();
  sections = new Map<string, Obj>();
  items = new Map<string, Obj>();
  notes = new Map<string, Obj>();
  commandsSeen: { type: string; args: any }[] = [];
  pushover: { title: string; message: string; url?: string }[] = [];
  /** Asked of foapps.com for the foapps iPhone app. */
  app: { accountId: number; hub: string; title: string; body: string; path: string; collapseId?: string }[] = [];
  fail: 'none' | 'down' = 'none';

  constructor() {
    this.put(this.projects, { id: 'inbox', name: 'Inbox', inbox_project: true, parent_id: null, child_order: 0 });
  }

  put(map: Map<string, Obj>, o: Record<string, any>) {
    const prev = map.get(o.id) ?? {};
    const obj = { ...prev, ...o, v: ++this.counter, updated_at: new Date(Date.now() + 1000).toISOString() } as unknown as Obj;
    map.set(obj.id, obj);
    return obj;
  }
  newId(prefix: string) { return `${prefix}${++this.n}`; }

  // Changes "made in Todoist" by tests.
  project(name: string, extra: Record<string, any> = {}) { return this.put(this.projects, { id: this.newId('p'), name, parent_id: null, child_order: this.projects.size, ...extra }); }
  section(project_id: string, name: string) { return this.put(this.sections, { id: this.newId('s'), name, project_id, section_order: this.sections.size }); }
  item(content: string, extra: Record<string, any> = {}) {
    return this.put(this.items, {
      id: this.newId('i'), content, description: '', project_id: 'inbox', section_id: null, parent_id: null,
      child_order: this.items.size, checked: false, due: null, ...extra,
    });
  }
  note(item_id: string, content: string) { return this.put(this.notes, { id: this.newId('n'), item_id, content, posted_at: new Date().toISOString() }); }
  byContent(content: string) { return [...this.items.values()].find((i) => i.content === content && !i.is_deleted); }
  projectByName(name: string) { return [...this.projects.values()].find((p) => p.name === name && !p.is_deleted); }

  fetch = async (url: string, init: RequestInit): Promise<Response> => {
    if (this.fail === 'down') throw new Error('network down');
    const form = new URLSearchParams(String(init.body ?? ''));
    if (url.endsWith('/api/hub/push')) {
      this.app.push(JSON.parse(String(init.body)));
      return Response.json({ sent: 1 });
    }
    if (url.startsWith('https://api.pushover.net/')) {
      if (url.endsWith('/messages.json')) this.pushover.push({ title: form.get('title')!, message: form.get('message')!, url: form.get('url') ?? undefined });
      return Response.json({ status: 1 });
    }
    if (url !== SYNC_URL) return new Response('not found', { status: 404 });
    if ((init.headers as Record<string, string>).authorization !== `Bearer ${this.token}`) return new Response('no', { status: 401 });
    if (form.has('commands')) return Response.json(this.run(JSON.parse(form.get('commands')!)));
    const since = form.get('sync_token') === '*' ? 0 : Number(form.get('sync_token'));
    const full = since === 0;
    const pick = (m: Map<string, Obj>, live: (o: Obj) => boolean) =>
      [...m.values()].filter((o) => (full ? live(o) : o.v > since)).map(({ v, ...o }) => o);
    return Response.json({
      full_sync: full, sync_token: String(this.counter),
      user: { inbox_project_id: 'inbox', tz_info: { timezone: 'Europe/Stockholm' } },
      projects: pick(this.projects, (o) => !o.is_deleted && !o.is_archived),
      sections: pick(this.sections, (o) => !o.is_deleted),
      items: pick(this.items, (o) => !o.is_deleted && !o.checked),
      notes: pick(this.notes, (o) => !o.is_deleted),
    });
  };

  run(cmds: { type: string; uuid: string; temp_id?: string; args: any }[]) {
    const status: Record<string, any> = {};
    const temp: Record<string, string> = {};
    const real = (id: unknown) => (typeof id === 'string' ? temp[id] ?? id : id);
    const notFound = { error_code: 20, error: 'Not found', http_code: 404 };
    for (const c of cmds) {
      const a: any = Object.fromEntries(Object.entries(c.args).map(([k, v]) => [k, k.endsWith('id') ? real(v) : v]));
      this.commandsSeen.push({ type: c.type, args: a });
      const ok = () => { status[c.uuid] = 'ok'; };
      const need = (m: Map<string, Obj>) => { const o = m.get(a.id); if (!o || o.is_deleted) { status[c.uuid] = notFound; return null; } return o; };
      switch (c.type) {
        case 'project_add': { const p = this.project(a.name, { parent_id: a.parent_id ?? null, child_order: a.child_order ?? 0 }); temp[c.temp_id!] = p.id; ok(); break; }
        case 'project_update': if (need(this.projects)) { this.put(this.projects, { id: a.id, name: a.name }); ok(); } break;
        case 'project_move': if (need(this.projects)) { this.put(this.projects, { id: a.id, parent_id: a.parent_id }); ok(); } break;
        case 'project_delete': if (need(this.projects)) {
          this.put(this.projects, { id: a.id, is_deleted: true });
          for (const i of this.items.values()) if (i.project_id === a.id) this.put(this.items, { id: i.id, is_deleted: true });
          ok();
        } break;
        case 'project_reorder': for (const p of a.projects) this.put(this.projects, { id: real(p.id), child_order: p.child_order }); ok(); break;
        case 'section_add': { const s = this.section(a.project_id, a.name); temp[c.temp_id!] = s.id; ok(); break; }
        case 'section_update': if (need(this.sections)) { this.put(this.sections, { id: a.id, name: a.name }); ok(); } break;
        case 'section_move': if (need(this.sections)) { this.put(this.sections, { id: a.id, project_id: a.project_id }); ok(); } break;
        case 'section_delete': if (need(this.sections)) { this.put(this.sections, { id: a.id, is_deleted: true }); ok(); } break;
        case 'section_reorder': for (const s of a.sections) this.put(this.sections, { id: real(s.id), section_order: s.section_order }); ok(); break;
        case 'item_add': {
          const parent = a.parent_id ? this.items.get(a.parent_id) : undefined;
          const section = a.section_id ? this.sections.get(a.section_id) : undefined;
          const i = this.item(a.content, {
            description: a.description ?? '', parent_id: a.parent_id ?? null, section_id: parent ? parent.section_id : a.section_id ?? null,
            project_id: parent?.project_id ?? section?.project_id ?? a.project_id ?? 'inbox', due: a.due ?? null, child_order: a.child_order ?? 0,
          });
          temp[c.temp_id!] = i.id;
          ok();
          break;
        }
        case 'item_update': if (need(this.items)) {
          const { id, ...rest } = a;
          this.put(this.items, { id, ...rest });
          ok();
        } break;
        case 'item_move': { const i = need(this.items); if (!i) break;
          if (a.parent_id) { const p = this.items.get(a.parent_id)!; this.put(this.items, { id: i.id, parent_id: p.id, project_id: p.project_id, section_id: p.section_id }); }
          else if (a.section_id) { const s = this.sections.get(a.section_id)!; this.put(this.items, { id: i.id, parent_id: null, section_id: s.id, project_id: s.project_id }); }
          else this.put(this.items, { id: i.id, parent_id: null, section_id: null, project_id: a.project_id });
          ok();
          break;
        }
        case 'item_close': { const i = need(this.items); if (!i) break;
          if (i.due?.is_recurring) {
            const d = new Date(`${i.due.date.slice(0, 10)}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 7);
            this.put(this.items, { id: i.id, due: { ...i.due, date: d.toISOString().slice(0, 10) + i.due.date.slice(10) } });
          } else {
            this.put(this.items, { id: i.id, checked: true, completed_at: new Date().toISOString() });
            for (const s of this.items.values()) if (s.parent_id === i.id) this.put(this.items, { id: s.id, checked: true });
          }
          ok();
          break;
        }
        case 'item_uncomplete': if (need(this.items)) { this.put(this.items, { id: a.id, checked: false, completed_at: null }); ok(); } break;
        case 'item_delete': if (need(this.items)) {
          const gone = [a.id];
          for (let k = 0; k < gone.length; k++) for (const s of this.items.values()) if (s.parent_id === gone[k]) gone.push(s.id);
          for (const g of gone) this.put(this.items, { id: g, is_deleted: true });
          ok();
        } break;
        case 'item_reorder': for (const x of a.items) this.put(this.items, { id: real(x.id), child_order: x.child_order }); ok(); break;
        case 'note_add': { const n = this.note(a.item_id, a.content); temp[c.temp_id!] = n.id; ok(); break; }
        case 'note_update': if (need(this.notes)) { this.put(this.notes, { id: a.id, content: a.content }); ok(); } break;
        case 'note_delete': if (need(this.notes)) { this.put(this.notes, { id: a.id, is_deleted: true }); ok(); } break;
        default: status[c.uuid] = { error_code: 1, error: `Unknown ${c.type}`, http_code: 400 };
      }
    }
    return { sync_status: status, temp_id_mapping: temp, sync_token: String(this.counter) };
  }
}

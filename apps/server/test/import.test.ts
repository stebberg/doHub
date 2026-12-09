import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, loggedIn } from './helpers.js';

const calls: { url: string; auth?: string }[] = [];
const SYNC = {
  projects: [
    { id: 'p0', name: 'Inbox', parent_id: null, child_order: 0, inbox_project: true },
    { id: 'p2', name: 'Child project', parent_id: 'p1', child_order: 0 },
    { id: 'p1', name: 'STEP', parent_id: null, child_order: 1 },
    { id: 'px', name: 'Old', parent_id: null, child_order: 2, is_archived: true },
  ],
  sections: [{ id: 's1', name: 'Rugbrødsarbejde', project_id: 'p1', section_order: 1 }],
  items: [
    { id: 't2', content: 'Sub task', project_id: 'p1', section_id: 's1', parent_id: 't1', child_order: 1 },
    { id: 't1', content: 'Kolla API', description: 'See [docs](https://example.com)', project_id: 'p1', section_id: 's1', parent_id: null, child_order: 3, due: { date: '2026-12-24' } },
    { id: 't3', content: 'Inbox task', project_id: 'p0', section_id: null, parent_id: null, child_order: 7 },
    { id: 't4', content: 'Gone', project_id: 'p0', section_id: null, parent_id: null, child_order: 1, is_deleted: true },
  ],
  notes: [
    { id: 'n1', item_id: 't1', content: 'A comment', posted_at: '2026-11-01T10:00:00Z' },
    { id: 'n2', item_id: 't1', content: 'With file', file_attachment: { file_name: 'shot.png', file_type: 'image/png', file_url: 'https://files.todoist.com/x/shot.png', file_size: 4 } },
  ],
};

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  ctx = await setup({
    todoistFetch: async (url, init) => {
      calls.push({ url, auth: (init.headers as Record<string, string>)?.authorization });
      if (url.includes('/sync')) {
        if ((init.headers as Record<string, string>).authorization !== 'Bearer good-token-123') return new Response('{}', { status: 401 });
        return Response.json(SYNC);
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    },
  });
});
afterAll(async () => { await ctx.close(); });

describe('Todoist import', () => {
  it('turns projects and sections into categories, tasks into items, notes into comments with files', async () => {
    const a = await loggedIn(ctx.app, 'anna@example.com', 'anna');
    expect((await a.post('/api/import/todoist', { token: 'bad-token-123' })).body).toEqual({ error: 'todoist_token' });
    const res = await a.post('/api/import/todoist', { token: 'good-token-123' });
    expect(res.body).toEqual({ categories: 3, items: 3, comments: 2, files: 1, skippedFiles: 0 });
    expect(calls.find((c) => c.url.includes('files.todoist.com'))?.auth).toBe('Bearer good-token-123');

    const { categories } = (await a.get('/api/categories')).body;
    const step = categories.find((c: any) => c.name === 'STEP');
    expect(categories.find((c: any) => c.name === 'Child project').parentId).toBe(step.id);
    const section = categories.find((c: any) => c.name === 'Rugbrødsarbejde');
    expect(section.parentId).toBe(step.id);

    const list = (await a.get(`/api/items?category=${section.id}`)).body.items;
    expect(list).toEqual([expect.objectContaining({ title: 'Kolla API', dueDate: '2026-12-24', subTotal: 1, commentCount: 2, position: 0 })]);
    const d = (await a.get(`/api/items/${list[0].id}`)).body.item;
    expect(d.description).toBe('See [docs](https://example.com)');
    expect(d.children[0]).toMatchObject({ title: 'Sub task', categoryId: section.id });
    expect(d.comments[1].files[0]).toMatchObject({ name: 'shot.png', size: 4 });
    expect((await a.get('/api/items?category=inbox')).body.items.map((i: any) => i.title)).toEqual(['Inbox task']);

    // Running it again adds nothing twice.
    expect((await a.post('/api/import/todoist', { token: 'good-token-123' })).body).toEqual({ categories: 0, items: 0, comments: 0, files: 0, skippedFiles: 0 });
  });
});

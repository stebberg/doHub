import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { ItemHit } from '@dohub/shared';
import { api } from '../lib/api';
import { useLoad } from '../lib/data';
import { HitList } from '../components/ItemList';
import { Icon } from '../components/Icon';

export default function SearchPage() {
  const [params] = useSearchParams();
  const q = params.get('q') ?? '';
  const [withDone, setWithDone] = useState(false);
  const { data } = useLoad(() => api.get<{ items: ItemHit[] }>(`/items/search?q=${encodeURIComponent(q)}${withDone ? '&done=1' : ''}`), [q, withDone]);
  useEffect(() => { document.title = `Search · doHub`; }, []);
  return (
    <main className="main">
      <header className="list-head"><h1><Icon name="search" size={22} />“{q}”</h1></header>
      <label className="row small muted"><input type="checkbox" checked={withDone} onChange={(e) => setWithDone(e.target.checked)} />Include done items</label>
      {data && !data.items.length && <p className="empty-note muted">Nothing found.</p>}
      {data && <HitList items={data.items} />}
    </main>
  );
}

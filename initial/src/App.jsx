// Initial (unoptimized) React list — performance problems on purpose:
//  1. Renders ALL 5,000 rows into the DOM (no virtualization).
//  2. Row is not memoized; inline onClick creates a new function per row per render.
//  3. Filter/sort recomputed on every render (no useMemo).
//  4. Typing in the search box re-renders every row.
import React, { useEffect, useState } from 'react';

function Row({ user, onSelect }) {
  // Expensive-ish render, runs for every row on every parent render
  return (
    <div className="row" onClick={() => onSelect(user.id)}>
      <span>{user.name}</span>
      <span>{user.city}</span>
      <span>{user.orderCount} orders</span>
      <span>¥{user.totalAmount}</span>
    </div>
  );
}

export default function App() {
  const [users, setUsers] = useState([]);
  const [keyword, setKeyword] = useState('');
  const [selected, setSelected] = useState(null);

  useEffect(() => {
    fetch('/api/users').then((r) => r.json()).then((j) => {
      // Expand to a 5,000-row list to expose the rendering problem
      const big = [];
      for (let i = 0; i < 25; i++) for (const u of j.data) big.push({ ...u, id: u.id + i * 1000 });
      setUsers(big);
    });
  }, []);

  // Recomputed every render, even when only `selected` changed
  const visible = users
    .filter((u) => u.name.toLowerCase().includes(keyword.toLowerCase()))
    .sort((a, b) => b.totalAmount - a.totalAmount);

  return (
    <div>
      <input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="Search…" />
      <p>{visible.length} rows, selected: {selected ?? 'none'}</p>
      <div className="list">
        {visible.map((u) => (
          <Row key={u.id} user={u} onSelect={(id) => setSelected(id)} />
        ))}
      </div>
    </div>
  );
}

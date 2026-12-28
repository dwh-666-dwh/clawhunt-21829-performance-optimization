// Optimized React list — same UI and behavior, four fixes:
//  1. Virtualized list (windowing): only ~visible rows exist in the DOM,
//     regardless of total row count. Hand-rolled, zero extra dependencies
//     (react-window / @tanstack/react-virtual are drop-in alternatives).
//  2. React.memo on Row + stable useCallback handler: selecting a row or
//     typing does not re-render unchanged rows.
//  3. useMemo for filter/sort: recomputed only when users/keyword change.
//  4. Row height is fixed, so scroll math is O(1).
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

const ROW_HEIGHT = 36;
const VIEWPORT_HEIGHT = 540; // 15 rows visible
const OVERSCAN = 5;

const Row = memo(function Row({ user, onSelect }) {
  return (
    <div
      className="row"
      style={{ height: ROW_HEIGHT }}
      onClick={() => onSelect(user.id)}
    >
      <span>{user.name}</span>
      <span>{user.city}</span>
      <span>{user.orderCount} orders</span>
      <span>¥{user.totalAmount}</span>
    </div>
  );
});

export default function App() {
  const [users, setUsers] = useState([]);
  const [keyword, setKeyword] = useState('');
  const [selected, setSelected] = useState(null);
  const [scrollTop, setScrollTop] = useState(0);
  const listRef = useRef(null);

  useEffect(() => {
    fetch('/api/users').then((r) => r.json()).then((j) => {
      const big = [];
      for (let i = 0; i < 25; i++) for (const u of j.data) big.push({ ...u, id: u.id + i * 1000 });
      setUsers(big);
    });
  }, []);

  const visible = useMemo(
    () =>
      users
        .filter((u) => u.name.toLowerCase().includes(keyword.toLowerCase()))
        .sort((a, b) => b.totalAmount - a.totalAmount),
    [users, keyword]
  );

  const onSelect = useCallback((id) => setSelected(id), []);

  // Windowing math: render only [start, end) rows, spacer keeps scrollbar honest
  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(
    visible.length,
    Math.ceil((scrollTop + VIEWPORT_HEIGHT) / ROW_HEIGHT) + OVERSCAN
  );
  const windowRows = visible.slice(start, end);

  return (
    <div>
      <input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="Search…" />
      <p>{visible.length} rows, selected: {selected ?? 'none'}</p>
      <div
        ref={listRef}
        className="list"
        style={{ height: VIEWPORT_HEIGHT, overflowY: 'auto' }}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <div style={{ height: visible.length * ROW_HEIGHT, position: 'relative' }}>
          <div style={{ position: 'absolute', top: start * ROW_HEIGHT, left: 0, right: 0 }}>
            {windowRows.map((u) => (
              <Row key={u.id} user={u} onSelect={onSelect} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

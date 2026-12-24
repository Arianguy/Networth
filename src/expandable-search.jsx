import React, { useEffect, useRef, useState } from 'react';

export function ExpandableSearch({ query, setQuery, label, placeholder }) {
  const [open, setOpen] = useState(Boolean(query));
  const trigger = useRef(null);
  const input = useRef(null);
  useEffect(() => { if (open) input.current.focus(); }, [open]);
  function close() {
    setQuery('');
    setOpen(false);
    trigger.current.focus();
  }
  return <div className="deposit-search" onKeyDown={event => {
    if (event.key === 'Escape' && open) close();
  }}>
    <button className="quiet deposit-search-button" type="button" ref={trigger}
      aria-label={open ? 'Close ' + label.toLowerCase() : label} aria-expanded={open}
      onClick={() => { if (open) close(); else setOpen(true); }}>
      <span className="deposit-search-icon" aria-hidden="true" />
    </button>
    <input ref={input} hidden={!open} type="search" aria-label={label} placeholder={placeholder}
      value={query} onChange={event => setQuery(event.target.value)} />
  </div>;
}

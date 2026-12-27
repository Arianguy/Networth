import React, { useEffect, useRef, useState } from 'react';

export function FloatingAddButton({ label, onClick, disabled = false }) {
  const headerButton = useRef(null);
  const [showFloatingAdd, setShowFloatingAdd] = useState(false);
  useEffect(() => {
    const button = headerButton.current;
    const mobile = window.matchMedia('(max-width: 575px)');
    let observer;
    function observe() {
      observer?.disconnect();
      const navHeight = getComputedStyle(button).getPropertyValue('--mobile-nav-height').trim() || '0px';
      observer = new IntersectionObserver(([entry]) => {
        setShowFloatingAdd(!entry.isIntersecting && entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0));
      }, { rootMargin: `-${parseFloat(navHeight)}px 0px 0px` });
      observer.observe(button);
    }
    observe();
    mobile.addEventListener('change', observe);
    return () => {
      observer.disconnect();
      mobile.removeEventListener('change', observe);
    };
  }, []);

  return <>
    <button type="button" className="primary" ref={headerButton} disabled={disabled} onClick={onClick}>＋ {label}</button>
    {showFloatingAdd && <button type="button" className="primary floating-add"
      aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <span aria-hidden="true">＋</span>
    </button>}
  </>;
}

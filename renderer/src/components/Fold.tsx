import React, { useEffect, useState } from 'react';

/** 2.0.0 打磨 P4：折叠 / 展开统一动效——高度（grid 0fr ↔ 1fr）+ 透明度，--dur-advance。收起时等动画放完再卸载内容。 */
export const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export function Fold({ open, children, className = '', id }: { open: boolean; children: React.ReactNode; className?: string; id?: string }) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      if (reduceMotion()) { setShown(true); return; }
      let r2 = 0; const r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(() => setShown(true)); });
      return () => { cancelAnimationFrame(r1); cancelAnimationFrame(r2); };
    }
    setShown(false);
    if (reduceMotion()) { setMounted(false); return; }
    const tm = setTimeout(() => setMounted(false), 240);
    return () => clearTimeout(tm);
  }, [open]);
  if (!mounted) return null;
  return <div className={`fold${shown ? ' open' : ''} ${className}`} id={id}><div className="fold-in">{children}</div></div>;
}

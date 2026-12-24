import { useEffect, useRef } from "react";

export function FloatingScrollbar() {
  const barRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let activeWrap: HTMLElement | null = null;
    let syncing = false;

    const onWrapScroll = () => {
      if (syncing || !activeWrap || !barRef.current) return;
      syncing = true;
      barRef.current.scrollLeft = activeWrap.scrollLeft;
      syncing = false;
    };

    const syncBar = () => {
      const bar = barRef.current;
      const inner = innerRef.current;
      if (!bar || !inner) return;
      const wraps = Array.from(document.querySelectorAll<HTMLElement>(".sg-table-wrap"));
      let target: HTMLElement | null = null;
      for (const w of wraps) {
        const rect = w.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (w.scrollWidth <= w.clientWidth + 4) continue;
        if (rect.top < window.innerHeight - 24 && rect.bottom > window.innerHeight + 2) {
          target = w;
          break;
        }
      }
      if (!target) {
        bar.style.display = "none";
        if (activeWrap) {
          activeWrap.removeEventListener("scroll", onWrapScroll);
          activeWrap = null;
        }
        return;
      }
      const rect = target.getBoundingClientRect();
      if (activeWrap !== target) {
        if (activeWrap) activeWrap.removeEventListener("scroll", onWrapScroll);
        activeWrap = target;
        activeWrap.addEventListener("scroll", onWrapScroll, { passive: true });
      }
      bar.style.left = `${Math.max(0, rect.left)}px`;
      bar.style.width = `${rect.width}px`;
      inner.style.width = `${target.scrollWidth}px`;
      bar.scrollLeft = target.scrollLeft;
      bar.style.display = "block";
    };

    const barEl = barRef.current;
    const onBarScroll = () => {
      if (syncing || !activeWrap || !barEl) return;
      syncing = true;
      activeWrap.scrollLeft = barEl.scrollLeft;
      syncing = false;
    };

    barEl?.addEventListener("scroll", onBarScroll, { passive: true });
    window.addEventListener("scroll", syncBar, { passive: true });
    window.addEventListener("resize", syncBar, { passive: true });
    const id = window.setInterval(syncBar, 400);

    return () => {
      barEl?.removeEventListener("scroll", onBarScroll);
      window.removeEventListener("scroll", syncBar);
      window.removeEventListener("resize", syncBar);
      window.clearInterval(id);
      if (activeWrap) activeWrap.removeEventListener("scroll", onWrapScroll);
    };
  }, []);

  return (
    <div
      ref={barRef}
      style={{ display: "none" }}
      className="no-print fixed bottom-0 z-50 h-4 overflow-x-auto overflow-y-hidden border-t border-slate-700 bg-slate-900/95 backdrop-blur"
    >
      <div ref={innerRef} className="h-px" />
    </div>
  );
}

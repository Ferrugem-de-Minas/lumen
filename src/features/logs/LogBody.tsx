import { useEffect, useRef, useState, type ReactNode } from "react";
import { level } from "../../lib/logs";

const LINE_H = 18;

export interface BodyLine {
  text: string;
  /** Shown before the text, in `color`. */
  tag?: string;
  color?: string;
}

/** The lines of a log. Without wrapping, only the visible ones are drawn. */
export function LogBody({ lines, query, wrap, follow, visible, children }: { lines: BodyLine[]; query: string; wrap: boolean; follow: boolean; visible: boolean; children?: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(300);
  const stick = useRef(true);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (follow) stick.current = true;
  }, [follow]);
  useEffect(() => {
    const el = scroller.current;
    if (el && follow && stick.current && visible) el.scrollTop = el.scrollHeight;
  }, [lines, follow, visible]);

  const onScroll = () => {
    const el = scroller.current!;
    setScrollTop(el.scrollTop);
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < LINE_H * 2;
  };
  const start = wrap ? 0 : Math.max(0, Math.floor(scrollTop / LINE_H) - 20);
  const end = Math.min(lines.length, start + Math.ceil(height / LINE_H) + 40);
  const slice = wrap ? lines.slice(-5000) : lines.slice(start, end);

  const hl = (l: string) => {
    const i = query ? l.toLowerCase().indexOf(query.toLowerCase()) : -1;
    if (i < 0) return l;
    return <>{l.slice(0, i)}<mark>{l.slice(i, i + query.length)}</mark>{l.slice(i + query.length)}</>;
  };
  const rows = slice.map((l, i) => (
    <div key={start + i} className={`ll ${level(l.text)}`} style={wrap ? undefined : { height: LINE_H }}>
      {l.tag && <span className="ll-tag" style={{ color: l.color }}>{l.tag} </span>}{hl(l.text)}
    </div>
  ));
  return (
    <div className={`logs-body ${wrap ? "wrap" : ""}`} ref={scroller} onScroll={onScroll}>
      {children}
      {wrap ? rows : (
        <div style={{ height: lines.length * LINE_H, position: "relative" }}>
          <div style={{ position: "absolute", top: start * LINE_H, left: 0, right: 0 }}>{rows}</div>
        </div>
      )}
    </div>
  );
}

import { useEffect, useState, type RefObject } from "react";

/** Content size of an element in CSS pixels, kept up to date with a ResizeObserver. */
export function useElementSize(ref: RefObject<HTMLElement | null>, initial = { width: 720, height: 300 }) {
  const [size, setSize] = useState(initial);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const apply = (width: number, height: number) =>
      setSize((current) => {
        const next = { width: Math.round(width) || current.width, height: Math.round(height) || current.height };
        return next.width === current.width && next.height === current.height ? current : next;
      });
    apply(element.clientWidth, element.clientHeight);
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (box) apply(box.width, box.height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

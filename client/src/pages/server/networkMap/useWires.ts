import { useLayoutEffect, useState, type RefObject } from "react";

export interface Wire { key: string; branch: string; link: string; path: string; length: number }
export interface Wires { trunks: { direct: string; nginx: string }; gate: string; list: Wire[] }

const NONE: Wires = { trunks: { direct: "", nginx: "" }, gate: "", list: [] };
const BEND = 8;

/**
 * Measures the map and works out its wires. Two trunks run down the left edge, one from the internet and one from nginx; each way
 * in branches off the trunk it hangs from and leads on to its container. Measured again whenever anything changes size.
 */
export function useWires(root: RefObject<HTMLElement | null>, signature: string): Wires {
  const [wires, setWires] = useState<Wires>(NONE);
  useLayoutEffect(() => {
    const map = root.current;
    if (!map) return;
    const draw = () => {
      const origin = map.getBoundingClientRect();
      const at = (element: Element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left - origin.left, right: box.right - origin.left, bottom: box.bottom - origin.top, middle: box.top - origin.top + box.height / 2 };
      };
      const internet = map.querySelector("[data-internet]");
      const nginx = map.querySelector("[data-nginx]");
      if (!internet || !nginx) return;
      const from = at(internet);
      const proxy = at(nginx);
      const inset = Math.min(16, (proxy.left - from.left) / 2);
      const trunk = { direct: { x: from.left + inset, y: from.bottom }, nginx: { x: proxy.left + inset, y: proxy.bottom } };
      const end = { direct: proxy.middle - BEND, nginx: 0 };
      const turn = (x: number, y: number, to: number) => `M${x} ${y - BEND}Q${x} ${y} ${x + BEND} ${y}H${to}`;
      const list = [...map.querySelectorAll<HTMLElement>("[data-way]")].map((element): Wire => {
        const way = at(element);
        const side = element.dataset["via"] === "nginx" ? "nginx" as const : "direct" as const;
        const { x, y } = trunk[side];
        end[side] = Math.max(end[side], way.middle - BEND);
        const row = element.dataset["to"] ? map.querySelector(`[data-container="${element.dataset["to"]}"]`) : null;
        const target = row ? at(row) : null;
        // Stacked, as on a phone, the box is under its ways in and says where each leads.
        const beside = target && target.left > way.right;
        const half = beside ? (target.left - way.right) / 2 : 0;
        const curve = beside ? `C${way.right + half} ${way.middle} ${target.left - half} ${target.middle} ${target.left} ${target.middle}` : "";
        const branch = turn(x, way.middle, way.left);
        return {
          key: element.dataset["way"]!, branch, link: curve && `M${way.right} ${way.middle}${curve}`,
          path: `M${x} ${y}V${way.middle - BEND}Q${x} ${way.middle} ${x + BEND} ${way.middle}H${curve ? way.right + curve : way.left}`,
          length: way.middle - y + (beside ? target.left : way.left) - x,
        };
      });
      const next: Wires = {
        gate: `M${trunk.direct.x} ${trunk.direct.y}V${proxy.middle - BEND}Q${trunk.direct.x} ${proxy.middle} ${trunk.direct.x + BEND} ${proxy.middle}H${proxy.left}`,
        trunks: { direct: `M${trunk.direct.x} ${trunk.direct.y}V${end.direct}`, nginx: end.nginx ? `M${trunk.nginx.x} ${trunk.nginx.y}V${end.nginx}` : "" }, list,
      };
      setWires((before) => JSON.stringify(before) === JSON.stringify(next) ? before : next);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(map);
    for (const element of map.querySelectorAll("[data-measure]")) observer.observe(element);
    return () => observer.disconnect();
  }, [root, signature]);
  return wires;
}

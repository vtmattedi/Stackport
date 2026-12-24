import { BaseEdge, EdgeLabelRenderer, type Edge, type EdgeProps } from "@xyflow/react";

export interface WireData extends Record<string, unknown> {
  /** Where the wire turns sideways, in the clear band above the boxes. */
  lane: number;
  /** For a box below the first row: down the empty left margin, then across just above the box. */
  detour: { x: number; y: number } | null;
  labelY: number;
}

export type WireEdge = Edge<WireData, "wire">;

/** A right-angled connection, so wires run between boxes and each label sits above the box it belongs to. */
export function Wire({ sourceX, sourceY, targetX, targetY, data, label, style, markerEnd }: EdgeProps<WireEdge>) {
  const { lane, detour, labelY } = data!;
  const path = detour
    ? `M ${sourceX} ${sourceY} V ${lane} H ${detour.x} V ${detour.y} H ${targetX} V ${targetY}`
    : `M ${sourceX} ${sourceY} V ${lane} H ${targetX} V ${targetY}`;
  return (
    <>
      <BaseEdge path={path} style={style} markerEnd={markerEnd} />
      {label && (
        <EdgeLabelRenderer>
          <span className="map-wire-label" style={{ transform: `translate(-50%, -50%) translate(${targetX}px, ${labelY}px)` }}>{label}</span>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const edgeTypes = { wire: Wire };

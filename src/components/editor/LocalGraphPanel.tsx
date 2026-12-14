import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Network } from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import { getWorkspaceGraph, isTauriRuntime } from "../../lib/tauri";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { GraphNode, WorkspaceGraph } from "../../types/ipc";
import { Collapse } from "../ui/Collapse";

interface LocalGraphPanelProps {
  relPath: string;
  refreshToken: string;
  onOpenNote?: (relPath: string, title?: string) => void;
}

const VIEW_W = 360;
const VIEW_H = 190;

export function LocalGraphPanel({
  relPath,
  refreshToken,
  onOpenNote,
}: LocalGraphPanelProps) {
  const language = useWorkspaceStore((s) => s.language);
  const openSidePeek = useWorkspaceStore((s) => s.openSidePeek);
  const openNoteTab = useWorkspaceStore((s) => s.openNoteTab);
  const openGraphTab = useWorkspaceStore((s) => s.openGraphTab);
  const copy = language === "id" ? id : en;

  const [expanded, setExpanded] = useState(false);
  const [graph, setGraph] = useState<WorkspaceGraph>({ nodes: [], edges: [] });

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }
    let cancelled = false;
    void getWorkspaceGraph()
      .then((res) => {
        if (!cancelled) {
          setGraph(res);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [relPath, refreshToken]);

  const { centerNode, neighbors, localEdges } = useMemo(() => {
    const nodeById = new Map<string, GraphNode>();
    for (const n of graph.nodes) {
      nodeById.set(n.id, n);
    }
    const center =
      nodeById.get(relPath) ??
      graph.nodes.find((n) => n.relPath === relPath) ??
      null;
    if (!center) {
      return {
        centerNode: null,
        neighbors: [] as GraphNode[],
        localEdges: [] as Array<{ targetId: string; kind: string }>,
      };
    }

    const neighborMap = new Map<string, string>();
    for (const e of graph.edges) {
      if (e.source === center.id && e.target !== center.id) {
        if (!neighborMap.has(e.target) || e.kind === "wikilink") {
          neighborMap.set(e.target, e.kind);
        }
      } else if (e.target === center.id && e.source !== center.id) {
        if (!neighborMap.has(e.source) || e.kind === "wikilink") {
          neighborMap.set(e.source, e.kind);
        }
      }
    }

    const neighborNodes: GraphNode[] = [];
    const edgesOut: Array<{ targetId: string; kind: string }> = [];
    for (const [nid, kind] of neighborMap.entries()) {
      const node = nodeById.get(nid);
      if (node) {
        neighborNodes.push(node);
        edgesOut.push({ targetId: nid, kind });
      }
    }

    return {
      centerNode: center,
      neighbors: neighborNodes,
      localEdges: edgesOut,
    };
  }, [graph.edges, graph.nodes, relPath]);

  const positionedNeighbors = useMemo(() => {
    const cx = VIEW_W / 2;
    const cy = VIEW_H / 2;
    const rx = 122;
    const ry = 66;
    return neighbors.map((node, i) => {
      const angle =
        (2 * Math.PI * i) / Math.max(neighbors.length, 1) - Math.PI / 2;
      return {
        node,
        x: cx + Math.cos(angle) * rx,
        y: cy + Math.sin(angle) * ry,
      };
    });
  }, [neighbors]);

  return (
    <section
      aria-label={copy.editor.localGraph}
      data-testid="local-graph-panel"
      className="rounded-lg border text-xs"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-sidebar)",
      }}
    >
      <div className="flex min-h-8 items-center justify-between px-2.5 py-1">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="nyatat-btn inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 font-medium hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <ChevronRight
            className={`nyatat-chevron h-3.5 w-3.5 ${expanded ? "rotate-90" : ""}`}
            aria-hidden="true"
          />
          <Network className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{copy.editor.localGraph}</span>
          <span
            className="tabular-nums rounded-full px-1.5 py-0.2 text-[11px]"
            style={{
              backgroundColor: "var(--bg-card)",
              color: "var(--text-primary)",
            }}
          >
            {neighbors.length}
          </span>
        </button>

        <button
          type="button"
          onClick={openGraphTab}
          className="rounded px-2 py-0.5 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--accent)" }}
        >
          {copy.editor.openFullGraph}
        </button>
      </div>

      <Collapse open={expanded}>
        <div
          className="border-t px-3 py-2"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {!centerNode || neighbors.length === 0 ? (
            <p className="py-2 text-xs" style={{ color: "var(--text-secondary)" }}>
              {copy.editor.noLocalLinks}
            </p>
          ) : (
            <svg
              viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
              className="h-[190px] w-full rounded-md"
              style={{ backgroundColor: "var(--bg-card)" }}
            >
              {positionedNeighbors.map(({ node, x, y }) => {
                const edge = localEdges.find((e) => e.targetId === node.id);
                return (
                  <line
                    key={node.id}
                    x1={VIEW_W / 2}
                    y1={VIEW_H / 2}
                    x2={x}
                    y2={y}
                    stroke={
                      edge?.kind === "tag"
                        ? "var(--border-strong)"
                        : "var(--accent)"
                    }
                    strokeWidth={1.4}
                    strokeDasharray={edge?.kind === "tag" ? "4 3" : undefined}
                    strokeOpacity={0.6}
                  />
                );
              })}

              <g transform={`translate(${VIEW_W / 2}, ${VIEW_H / 2})`}>
                <circle
                  r={9}
                  fill="var(--accent)"
                  stroke="var(--bg-card)"
                  strokeWidth={2}
                />
                <text
                  y={21}
                  textAnchor="middle"
                  fontSize="10.5"
                  fontWeight={600}
                  fill="var(--text-primary)"
                >
                  {centerNode.title.length > 20
                    ? `${centerNode.title.slice(0, 19)}…`
                    : centerNode.title}
                </text>
              </g>

              {positionedNeighbors.map(({ node, x, y }) => (
                <g
                  key={node.id}
                  data-testid="local-graph-neighbor"
                  transform={`translate(${x}, ${y})`}
                  style={{ cursor: "pointer" }}
                  onClick={() => openSidePeek(node.relPath)}
                  onDoubleClick={() => {
                    if (onOpenNote) {
                      onOpenNote(node.relPath, node.title);
                    } else {
                      void openNoteTab(node.relPath, node.title);
                    }
                  }}
                >
                  <circle
                    r={6.5}
                    fill="var(--bg-sidebar)"
                    stroke="var(--accent)"
                    strokeWidth={1.6}
                  />
                  <text
                    y={17}
                    textAnchor="middle"
                    fontSize="10"
                    fill="var(--text-primary)"
                  >
                    {node.title.length > 18
                      ? `${node.title.slice(0, 17)}…`
                      : node.title}
                  </text>
                </g>
              ))}
            </svg>
          )}
        </div>
      </Collapse>
    </section>
  );
}

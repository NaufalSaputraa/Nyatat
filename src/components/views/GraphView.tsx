import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Maximize2,
  Network,
  RefreshCw,
  Search,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { en } from "../../i18n/en";
import { id } from "../../i18n/id";
import {
  formatAppError,
  getWorkspaceGraph,
  isTauriRuntime,
} from "../../lib/tauri";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { GraphNode, WorkspaceGraph } from "../../types/ipc";
import { ToggleSwitch } from "../ui/ToggleSwitch";

interface NodePosition {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

const CANVAS_W = 860;
const CANVAS_H = 560;

function computeInitialLayout(graph: WorkspaceGraph): Record<string, NodePosition> {
  const nodes = graph.nodes;
  const n = nodes.length;
  const positions: Record<string, NodePosition> = {};
  if (n === 0) return positions;

  const cx = CANVAS_W / 2;
  const cy = CANVAS_H / 2;
  const radius = Math.min(CANVAS_W, CANVAS_H) * 0.34;

  nodes.forEach((node, i) => {
    const angle = (2 * Math.PI * i) / Math.max(n, 1) - Math.PI / 2;
    const ring = n > 12 && i % 2 === 1 ? radius * 0.62 : radius;
    positions[node.id] = {
      x: cx + Math.cos(angle) * ring,
      y: cy + Math.sin(angle) * ring,
      vx: 0,
      vy: 0,
    };
  });

  if (n <= 1) return positions;

  const iterations = Math.min(120, Math.max(40, n * 4));
  const repulsion = 7600;
  const springLen = 165;
  const springK = 0.035;
  const centerGravity = 0.012;
  const damping = 0.82;

  for (let iter = 0; iter < iterations; iter += 1) {
    for (let i = 0; i < n; i += 1) {
      const a = positions[nodes[i].id];
      for (let j = i + 1; j < n; j += 1) {
        const b = positions[nodes[j].id];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const distSq = dx * dx + dy * dy + 16;
        const dist = Math.sqrt(distSq);
        const force = repulsion / distSq;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }
    }

    for (const edge of graph.edges) {
      const a = positions[edge.source];
      const b = positions[edge.target];
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const force = (dist - springLen) * springK;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    }

    for (const node of nodes) {
      const p = positions[node.id];
      p.vx = (p.vx + (cx - p.x) * centerGravity) * damping;
      p.vy = (p.vy + (cy - p.y) * centerGravity) * damping;
      p.x = Math.max(56, Math.min(CANVAS_W - 56, p.x + p.vx));
      p.y = Math.max(44, Math.min(CANVAS_H - 52, p.y + p.vy));
    }
  }

  // Label collision relaxation so adjacent node titles do not overlap horizontally.
  for (let pass = 0; pass < 14; pass += 1) {
    for (let i = 0; i < n; i += 1) {
      const a = positions[nodes[i].id];
      for (let j = i + 1; j < n; j += 1) {
        const b = positions[nodes[j].id];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        if (Math.abs(dx) < 136 && Math.abs(dy) < 30) {
          const pushY = (30 - Math.abs(dy)) * 0.35 * (dy >= 0 ? 1 : -1);
          const pushX = (136 - Math.abs(dx)) * 0.14 * (dx >= 0 ? 1 : -1);
          a.y = Math.max(44, Math.min(CANVAS_H - 52, a.y + pushY));
          b.y = Math.max(44, Math.min(CANVAS_H - 52, b.y - pushY));
          a.x = Math.max(56, Math.min(CANVAS_W - 56, a.x + pushX));
          b.x = Math.max(56, Math.min(CANVAS_W - 56, b.x - pushX));
        }
      }
    }
  }

  return positions;
}

export function GraphView() {
  const language = useWorkspaceStore((s) => s.language);
  const openSidePeek = useWorkspaceStore((s) => s.openSidePeek);
  const openNoteTab = useWorkspaceStore((s) => s.openNoteTab);
  const copy = language === "id" ? id : en;

  const [graph, setGraph] = useState<WorkspaceGraph>({ nodes: [], edges: [] });
  const [positions, setPositions] = useState<Record<string, NodePosition>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [showUnlinked, setShowUnlinked] = useState(true);
  const [showTagLinks, setShowTagLinks] = useState(true);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  const svgRef = useRef<SVGSVGElement>(null);
  const draggingNodeRef = useRef<{
    id: string;
    moved: boolean;
    startX: number;
    startY: number;
  } | null>(null);
  const panningRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const loadGraph = useCallback(async () => {
    if (!isTauriRuntime()) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await getWorkspaceGraph();
      setGraph(data);
      setPositions(computeInitialLayout(data));
    } catch (err) {
      setError(formatAppError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  const visibleEdges = useMemo(() => {
    return graph.edges.filter((e) => showTagLinks || e.kind !== "tag");
  }, [graph.edges, showTagLinks]);

  const degreeMap = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of visibleEdges) {
      counts.set(e.source, (counts.get(e.source) ?? 0) + 1);
      counts.set(e.target, (counts.get(e.target) ?? 0) + 1);
    }
    return counts;
  }, [visibleEdges]);

  const visibleNodes = useMemo(() => {
    if (showUnlinked) return graph.nodes;
    return graph.nodes.filter((n) => (degreeMap.get(n.id) ?? 0) > 0);
  }, [degreeMap, graph.nodes, showUnlinked]);

  const visibleNodeIdSet = useMemo(
    () => new Set(visibleNodes.map((n) => n.id)),
    [visibleNodes]
  );

  const renderedEdges = useMemo(
    () =>
      visibleEdges.filter(
        (e) => visibleNodeIdSet.has(e.source) && visibleNodeIdSet.has(e.target)
      ),
    [visibleEdges, visibleNodeIdSet]
  );

  const focusId = hoveredNodeId ?? selectedNodeId;
  const focusNeighbors = useMemo(() => {
    const set = new Set<string>();
    if (!focusId) return set;
    set.add(focusId);
    for (const e of renderedEdges) {
      if (e.source === focusId) set.add(e.target);
      if (e.target === focusId) set.add(e.source);
    }
    return set;
  }, [focusId, renderedEdges]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const matchedNodeIds = useMemo(() => {
    const set = new Set<string>();
    if (!normalizedQuery) return set;
    for (const n of visibleNodes) {
      if (
        n.title.toLowerCase().includes(normalizedQuery) ||
        n.relPath.toLowerCase().includes(normalizedQuery) ||
        n.tags.some((t) => t.toLowerCase().includes(normalizedQuery))
      ) {
        set.add(n.id);
      }
    }
    return set;
  }, [normalizedQuery, visibleNodes]);

  const toSvgCoords = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: CANVAS_W / 2, y: CANVAS_H / 2 };
    const rect = svg.getBoundingClientRect();
    const scaleX = CANVAS_W / Math.max(rect.width, 1);
    const scaleY = CANVAS_H / Math.max(rect.height, 1);
    return {
      x: ((clientX - rect.left) * scaleX - pan.x) / zoom,
      y: ((clientY - rect.top) * scaleY - pan.y) / zoom,
    };
  };

  const handleNodeClick = (node: GraphNode) => {
    if (draggingNodeRef.current?.moved) return;
    setSelectedNodeId(node.id);
    openSidePeek(node.relPath);
  };

  const handleResetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  return (
    <div
      data-testid="graph-view"
      className="flex h-full min-h-0 flex-1 flex-col gap-3 p-4"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Network
            className="h-4 w-4 shrink-0"
            style={{ color: "var(--accent)" }}
            aria-hidden="true"
          />
          <h2
            className="text-base font-semibold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            {copy.graph.title}
          </h2>
          <span
            data-testid="graph-stats"
            className="tabular-nums rounded-full px-2 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: "var(--text-secondary)",
            }}
          >
            {visibleNodes.length} {copy.graph.nodesCount} ·{" "}
            {renderedEdges.length} {copy.graph.linksCount}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-48">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2"
              style={{ color: "var(--text-secondary)" }}
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={copy.graph.searchPlaceholder}
              aria-label={copy.graph.searchPlaceholder}
              className="h-7 w-full rounded-lg border pr-2.5 pl-8 text-xs outline-none focus:border-[var(--accent)]"
              style={{
                borderColor: "var(--border-subtle)",
                backgroundColor: "var(--bg-card)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          <label
            htmlFor="graph-show-unlinked"
            className="flex cursor-pointer items-center gap-1.5 text-xs"
            style={{ color: "var(--text-secondary)" }}
          >
            <ToggleSwitch
              id="graph-show-unlinked"
              checked={showUnlinked}
              onChange={setShowUnlinked}
            />
            <span>{copy.graph.showOrphans}</span>
          </label>

          <label
            htmlFor="graph-show-tags"
            className="flex cursor-pointer items-center gap-1.5 text-xs"
            style={{ color: "var(--text-secondary)" }}
          >
            <ToggleSwitch
              id="graph-show-tags"
              checked={showTagLinks}
              onChange={setShowTagLinks}
            />
            <span>{copy.graph.showTagLinks}</span>
          </label>

          <div
            className="flex items-center gap-0.5 rounded-lg border p-0.5"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "var(--bg-card)",
            }}
          >
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.45, +(z - 0.15).toFixed(2)))}
              aria-label="Zoom out"
              className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={handleResetView}
              aria-label={copy.graph.fitView}
              title={copy.graph.fitView}
              className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <Maximize2 className="h-3 w-3" aria-hidden="true" />
              <span className="tabular-nums">{Math.round(zoom * 100)}%</span>
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.4, +(z + 0.15).toFixed(2)))}
              aria-label="Zoom in"
              className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--bg-hover)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadGraph()}
            disabled={loading}
            aria-label={copy.graph.title}
            className="inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium hover:bg-[var(--bg-hover)]"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "var(--bg-card)",
              color: "var(--text-secondary)",
            }}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </button>
        </div>
      </header>

      {error && (
        <p className="text-xs" style={{ color: "var(--danger)" }}>
          {error}
        </p>
      )}

      {visibleNodes.length === 0 ? (
        <div
          className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-8 text-center"
          style={{
            borderColor: "var(--border-strong)",
            backgroundColor: "var(--bg-card)",
            color: "var(--text-secondary)",
          }}
        >
          <Network className="h-7 w-7 opacity-40" aria-hidden="true" />
          <p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>
            {copy.graph.title}
          </p>
          <p className="max-w-md text-xs">{copy.graph.empty}</p>
        </div>
      ) : (
        <div
          className="relative min-h-0 flex-1 overflow-hidden rounded-xl border"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-card)",
          }}
        >
          <svg
            ref={svgRef}
            viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
            className="h-full w-full select-none"
            onWheel={(e) => {
              e.preventDefault();
              const delta = e.deltaY < 0 ? 0.1 : -0.1;
              setZoom((z) => Math.max(0.45, Math.min(2.4, +(z + delta).toFixed(2))));
            }}
            onMouseDown={(e) => {
              if (e.target === svgRef.current) {
                panningRef.current = {
                  startX: e.clientX,
                  startY: e.clientY,
                  originX: pan.x,
                  originY: pan.y,
                };
              }
            }}
            onMouseMove={(e) => {
              if (draggingNodeRef.current) {
                const dx = e.clientX - draggingNodeRef.current.startX;
                const dy = e.clientY - draggingNodeRef.current.startY;
                if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                  draggingNodeRef.current.moved = true;
                }
                const pt = toSvgCoords(e.clientX, e.clientY);
                const nodeId = draggingNodeRef.current.id;
                setPositions((prev) => ({
                  ...prev,
                  [nodeId]: {
                    ...(prev[nodeId] ?? { vx: 0, vy: 0, x: pt.x, y: pt.y }),
                    x: pt.x,
                    y: pt.y,
                  },
                }));
              } else if (panningRef.current) {
                const dx = e.clientX - panningRef.current.startX;
                const dy = e.clientY - panningRef.current.startY;
                setPan({
                  x: panningRef.current.originX + dx,
                  y: panningRef.current.originY + dy,
                });
              }
            }}
            onMouseUp={() => {
              setTimeout(() => {
                draggingNodeRef.current = null;
              }, 0);
              panningRef.current = null;
            }}
          >
            <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
              {renderedEdges.map((edge) => {
                const a = positions[edge.source];
                const b = positions[edge.target];
                if (!a || !b) return null;
                const isFocusedEdge =
                  !focusId ||
                  edge.source === focusId ||
                  edge.target === focusId;
                return (
                  <line
                    key={`${edge.source}->${edge.target}:${edge.kind}`}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke={
                      edge.kind === "tag"
                        ? "var(--border-strong)"
                        : "var(--accent)"
                    }
                    strokeWidth={isFocusedEdge ? 1.5 : 1}
                    strokeDasharray={edge.kind === "tag" ? "4 3" : undefined}
                    strokeOpacity={isFocusedEdge ? 0.55 : 0.14}
                  />
                );
              })}

              {visibleNodes.map((node) => {
                const pos = positions[node.id];
                if (!pos) return null;
                const degree = degreeMap.get(node.id) ?? 0;
                const radius = Math.min(14, 6 + Math.sqrt(degree) * 2.2);
                const isSelected = selectedNodeId === node.id;
                const isMatched =
                  normalizedQuery.length > 0 && matchedNodeIds.has(node.id);
                const dimmedBySearch =
                  normalizedQuery.length > 0 && !isMatched;
                const dimmedByFocus =
                  Boolean(focusId) && !focusNeighbors.has(node.id);
                const opacity = dimmedBySearch || dimmedByFocus ? 0.24 : 1;

                return (
                  <g
                    key={node.id}
                    data-testid="graph-node"
                    transform={`translate(${pos.x}, ${pos.y})`}
                    style={{ cursor: "pointer", opacity }}
                    onMouseEnter={() => setHoveredNodeId(node.id)}
                    onMouseLeave={() =>
                      setHoveredNodeId((prev) =>
                        prev === node.id ? null : prev
                      )
                    }
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      draggingNodeRef.current = {
                        id: node.id,
                        moved: false,
                        startX: e.clientX,
                        startY: e.clientY,
                      };
                    }}
                    onClick={() => handleNodeClick(node)}
                    onDoubleClick={() => void openNoteTab(node.relPath, node.title)}
                  >
                    <circle
                      r={radius}
                      fill={
                        isSelected || isMatched
                          ? "var(--accent)"
                          : "var(--bg-sidebar)"
                      }
                      stroke="var(--accent)"
                      strokeWidth={isSelected || isMatched ? 2.5 : 1.6}
                    />
                    <text
                      y={radius + 13}
                      textAnchor="middle"
                      fontSize="11"
                      fontWeight={isSelected || isMatched ? 600 : 500}
                      fill="var(--text-primary)"
                    >
                      {node.title.length > 22
                        ? `${node.title.slice(0, 21)}…`
                        : node.title}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>

          <p
            className="pointer-events-none absolute bottom-2.5 left-3 rounded-md px-2 py-1 text-[11px]"
            style={{
              backgroundColor: "var(--bg-sidebar)",
              color: "var(--text-secondary)",
            }}
          >
            {copy.graph.hintClick}
          </p>
        </div>
      )}
    </div>
  );
}

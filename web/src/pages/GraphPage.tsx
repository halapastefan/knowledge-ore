import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import ForceGraph3D, { type ForceGraphMethods, type LinkObject, type NodeObject } from "react-force-graph-3d";
import * as THREE from "three";
import { forceX, forceY, forceZ } from "d3-force-3d";
import SpriteText from "three-spritetext";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { api, type ConceptDetail, type GraphData, type Mastery } from "../api";
import { MASTERY_LABEL } from "../components/ui";

const COLORS: Record<Mastery | "source", string> = {
  unknown: "#64748b",
  familiar: "#fbbf24",
  understood: "#38bdf8",
  mastered: "#34d399",
  source: "#a78bfa",
};
const MASTERIES: Mastery[] = ["unknown", "familiar", "understood", "mastered"];

type GNode = GraphData["nodes"][number] & { degree: number; x?: number; y?: number; z?: number };
type GLink = { source: string | GNode; target: string | GNode; type: GraphData["links"][number]["type"] };
type NodeVisual = { group: THREE.Group; materials: THREE.Material[]; label: SpriteText };

const idOf = (end: string | GNode) => (typeof end === "string" ? end : end.id);

export default function GraphPage() {
  const [data, setData] = useState<GraphData | null>(null);
  const [showSources, setShowSources] = useState(true);
  const [rotate, setRotate] = useState(true);
  const [hover, setHover] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [size, setSize] = useState({ w: 800, h: 600 });
  const box = useRef<HTMLDivElement>(null);
  const fg = useRef<ForceGraphMethods<NodeObject<GNode>, LinkObject<GNode, GLink>> | undefined>(undefined);
  const visuals = useRef(new Map<string, NodeVisual>());
  const fitted = useRef(false);
  const [ready, setReady] = useState(false);
  // The graph instance appears on the ref a little after the first render: wait for it.
  useEffect(() => {
    if (!data?.nodes.length) return;
    let raf = 0;
    const check = () => (fg.current ? setReady(true) : (raf = requestAnimationFrame(check)));
    check();
    return () => cancelAnimationFrame(raf);
  }, [data]);
  const navigate = useNavigate();

  useEffect(() => {
    api.graph().then(setData);
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---------- Graph data, degree and neighbours ----------

  const graph = useMemo(() => {
    if (!data) return { nodes: [] as GNode[], links: [] as GLink[] };
    const nodes = data.nodes.filter((n) => showSources || n.kind === "concept");
    const ids = new Set(nodes.map((n) => n.id));
    const links = data.links.filter((l) => ids.has(l.source) && ids.has(l.target));
    const degree = new Map<string, number>();
    links.forEach((l) => {
      degree.set(l.source, (degree.get(l.source) ?? 0) + 1);
      degree.set(l.target, (degree.get(l.target) ?? 0) + 1);
    });
    return {
      nodes: nodes.map((n) => ({ ...n, degree: degree.get(n.id) ?? 0 })) as GNode[],
      links: links.map((l) => ({ ...l })) as GLink[],
    };
  }, [data, showSources]);

  const neighbours = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const l of graph.links) {
      const s = idOf(l.source);
      const t = idOf(l.target);
      if (!m.has(s)) m.set(s, new Set());
      if (!m.has(t)) m.set(t, new Set());
      m.get(s)!.add(t);
      m.get(t)!.add(s);
    }
    return m;
  }, [graph]);

  const focus = selected ?? hover;
  const highlight = useMemo(() => {
    if (!focus) return null;
    return new Set([focus, ...(neighbours.get(focus) ?? [])]);
  }, [focus, neighbours]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    data?.nodes.forEach((n) => n.kind === "concept" && (c[n.mastery!] = (c[n.mastery!] ?? 0) + 1));
    return c;
  }, [data]);

  // ---------- Scene setup: bloom, stars, forces, rotation ----------

  useEffect(() => {
    const g = fg.current;
    if (!ready || !g || !graph.nodes.length) return;
    const scene = g.scene();
    if (!scene.userData.koSetup) {
      scene.userData.koSetup = true;
      g.postProcessingComposer().addPass(new UnrealBloomPass(new THREE.Vector2(size.w, size.h), 0.9, 0.5, 0.28));
      scene.add(starfield());
    }
    g.d3Force("charge")?.strength(-90);
    g.d3Force("link")?.distance((l: GLink) => (l.type === "uses" ? 60 : 32));
    // A weak pull to the centre keeps concepts without links from drifting far away.
    g.d3Force("x", forceX(0).strength(0.05) as never);
    g.d3Force("y", forceY(0).strength(0.05) as never);
    g.d3Force("z", forceZ(0).strength(0.05) as never);
    g.d3ReheatSimulation();
  }, [ready, graph, size.w, size.h]);

  useEffect(() => {
    const controls = fg.current?.controls() as { autoRotate?: boolean; autoRotateSpeed?: number } | undefined;
    if (!controls) return;
    controls.autoRotate = rotate && !selected;
    controls.autoRotateSpeed = 0.35;
  }, [ready, rotate, selected, graph]);

  // ---------- Node visuals ----------

  const nodeObject = useCallback((n: GNode) => {
    const isSource = n.kind === "source";
    const color = new THREE.Color(COLORS[isSource ? "source" : (n.mastery ?? "unknown")]);
    const group = new THREE.Group();
    const materials: THREE.Material[] = [];

    const r = isSource ? 6 : 2.2 + Math.sqrt(n.degree) * 0.9;
    const core = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      // Learned concepts glow; new ones stay dim, so progress is visible at a glance.
      emissiveIntensity: isSource ? 0.9 : n.mastery === "unknown" ? 0.12 : 0.8,
      roughness: 0.35,
      metalness: 0.2,
      transparent: true,
    });
    materials.push(core);
    group.add(new THREE.Mesh(isSource ? new THREE.OctahedronGeometry(r) : new THREE.SphereGeometry(r, 32, 32), core));

    if (isSource) {
      const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55 });
      materials.push(ringMat);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 1.7, 0.25, 12, 64), ringMat);
      ring.rotation.x = Math.PI / 2.4;
      group.add(ring);
    }

    const label = new SpriteText(isSource && n.name.length > 42 ? n.name.slice(0, 42) + "…" : n.name);
    label.color = isSource ? "#ede9fe" : "#cbd5e1";
    label.textHeight = isSource ? 4.6 : 3.2;
    label.fontFace = "ui-sans-serif, system-ui, -apple-system, sans-serif";
    label.fontWeight = isSource ? "600" : "500";
    label.position.set(0, -(r + 4), 0);
    label.material.depthWrite = false;
    group.add(label);

    visuals.current.set(n.id, { group, materials, label });
    return group;
  }, []);

  // Dim everything outside the focused neighbourhood; enlarge the selected node.
  useEffect(() => {
    for (const [id, v] of visuals.current) {
      const on = !highlight || highlight.has(id);
      v.materials.forEach((m) => (m.opacity = on ? (m instanceof THREE.MeshBasicMaterial ? 0.55 : 1) : 0.08));
      v.label.material.opacity = on ? 1 : 0.06;
      const s = id === selected ? 1.5 : id === hover ? 1.25 : 1;
      v.group.scale.set(s, s, s);
    }
  }, [highlight, selected, hover]);

  // ---------- Camera ----------

  // Fly so that the node and all its neighbours fit in view.
  const flyTo = useCallback(
    (n: GNode | undefined) => {
      const g = fg.current;
      if (!g || !n || n.x === undefined) return;
      const p = { x: n.x, y: n.y ?? 0, z: n.z ?? 0 };
      let radius = 30;
      for (const id of neighbours.get(n.id) ?? []) {
        const m = graph.nodes.find((x) => x.id === id);
        if (m?.x !== undefined) radius = Math.max(radius, Math.hypot(m.x - p.x, (m.y ?? 0) - p.y, (m.z ?? 0) - p.z));
      }
      const dist = Math.min(420, radius * 2.2 + 40);
      const cam = g.camera().position;
      const dir = new THREE.Vector3(cam.x - p.x, cam.y - p.y, cam.z - p.z).normalize();
      g.cameraPosition({ x: p.x + dir.x * dist, y: p.y + dir.y * dist, z: p.z + dir.z * dist }, p, 1200);
    },
    [graph, neighbours],
  );

  const select = useCallback(
    (id: string) => {
      setSelected(id);
      flyTo(graph.nodes.find((n) => n.id === id));
    },
    [graph, flyTo],
  );

  const isLinkOn = (l: GLink) => !highlight || (highlight.has(idOf(l.source)) && highlight.has(idOf(l.target)) && (idOf(l.source) === focus || idOf(l.target) === focus));

  const matches = query.trim()
    ? graph.nodes.filter((n) => n.name.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8)
    : [];

  return (
    <div className="graph3d" ref={box}>
      {data && graph.nodes.length > 0 && (
        <ForceGraph3D
          ref={fg}
          width={size.w}
          height={size.h}
          graphData={graph}
          backgroundColor="#05060d"
          showNavInfo={false}
          controlType="orbit"
          nodeThreeObject={nodeObject}
          nodeLabel={() => ""}
          linkColor={(l: GLink) =>
            isLinkOn(l)
              ? l.type === "uses"
                ? "#a78bfa"
                : l.type === "prerequisite"
                  ? highlight ? "#7dd3fc" : "#94a3b8"
                  : "#64748b"
              : "#1e293b"
          }
          linkOpacity={0.45}
          linkWidth={(l: GLink) => (highlight && isLinkOn(l) ? 0.45 : l.type === "prerequisite" ? 0.25 : 0.1)}
          linkDirectionalArrowLength={(l: GLink) => (l.type === "prerequisite" ? 2.5 : 0)}
          linkDirectionalArrowRelPos={1}
          linkDirectionalArrowColor={() => "#94a3b8"}
          linkDirectionalParticles={(l: GLink) => (l.type === "prerequisite" && isLinkOn(l) ? (highlight ? 4 : 1) : 0)}
          linkDirectionalParticleSpeed={0.005}
          linkDirectionalParticleWidth={(l: GLink) => (highlight && isLinkOn(l) ? 1.2 : 0.8)}
          linkDirectionalParticleColor={() => "#7dd3fc"}
          onNodeHover={(n: GNode | null) => {
            setHover(n?.id ?? null);
            if (box.current) box.current.style.cursor = n ? "pointer" : "grab";
          }}
          onNodeClick={(n: GNode) => select(n.id)}
          onBackgroundClick={() => setSelected(null)}
          cooldownTicks={150}
          onEngineStop={() => {
            if (!fitted.current) {
              fitted.current = true;
              fg.current?.zoomToFit(900, 40);
            }
          }}
        />
      )}
      {data && data.nodes.length === 0 && <p className="graph-empty">Your graph is empty. Add a paper first.</p>}

      {/* Search */}
      <div className="glass graph-search">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a concept or paper…" />
        {matches.length > 0 && (
          <div className="search-results">
            {matches.map((n) => (
              <button
                key={n.id}
                onClick={() => {
                  select(n.id);
                  setQuery("");
                }}
              >
                <i style={{ background: COLORS[n.kind === "source" ? "source" : (n.mastery ?? "unknown")] }} />
                {n.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Legend and controls */}
      <div className="glass graph-legend3d">
        {MASTERIES.map((m) => (
          <span key={m}>
            <i style={{ background: COLORS[m], boxShadow: `0 0 8px ${COLORS[m]}` }} /> {MASTERY_LABEL[m]}
            <b>{counts[m] ?? 0}</b>
          </span>
        ))}
        <span>
          <i className="diamond" style={{ background: COLORS.source }} /> Paper
        </span>
        <div className="legend-actions">
          <button className={showSources ? "on" : ""} onClick={() => setShowSources(!showSources)}>
            Papers
          </button>
          <button className={rotate ? "on" : ""} onClick={() => setRotate(!rotate)}>
            Rotate
          </button>
          <button
            onClick={() => {
              setSelected(null);
              fg.current?.zoomToFit(800, 40);
            }}
          >
            Fit
          </button>
        </div>
        <div className="hint">Drag to orbit · scroll to zoom · particles flow from prerequisite to concept</div>
      </div>

      {selected && (
        <InfoPanel
          node={graph.nodes.find((n) => n.id === selected)}
          onClose={() => setSelected(null)}
          onSelect={select}
          onOpen={(path) => navigate(path)}
        />
      )}
    </div>
  );
}

// ---------- Side panel ----------

function InfoPanel({
  node,
  onClose,
  onSelect,
  onOpen,
}: {
  node: GNode | undefined;
  onClose: () => void;
  onSelect: (id: string) => void;
  onOpen: (path: string) => void;
}) {
  const [detail, setDetail] = useState<ConceptDetail | null>(null);
  useEffect(() => {
    setDetail(null);
    if (node?.kind === "concept") api.concept(node.id).then(setDetail).catch(() => {});
  }, [node?.id, node?.kind]);
  if (!node) return null;

  const isSource = node.kind === "source";
  const isLecture = isSource && node.id.startsWith("lecture:");
  const color = COLORS[isSource ? "source" : (node.mastery ?? "unknown")];
  return (
    <div className="glass graph-panel">
      <button className="close" onClick={onClose} aria-label="Close">
        ×
      </button>
      <div className="kicker" style={{ color }}>
        {isSource ? (isLecture ? "Lecture" : "Paper") : MASTERY_LABEL[node.mastery ?? "unknown"]}
      </div>
      <h2>{node.name}</h2>
      {isSource ? (
        <>
          <p className="muted">
            {node.degree} core concepts are linked to this {isLecture ? "lecture" : "paper"}.
          </p>
          <button
            className="primary"
            onClick={() => onOpen(isLecture ? `/lecture/${node.id.slice("lecture:".length)}` : `/source/${node.id}`)}
          >
            {isLecture ? "Open lecture" : "Open paper"}
          </button>
        </>
      ) : (
        <>
          <p>{detail?.concept.definition ?? "…"}</p>
          {detail && (
            <>
              <Chips title="Builds on" items={detail.prerequisites} onSelect={onSelect} />
              <Chips title="Leads to" items={detail.dependents} onSelect={onSelect} />
              <Chips title="Related" items={detail.related} onSelect={onSelect} />
              {detail.sources.length > 0 && (
                <div className="panel-block">
                  <h4>Appears in</h4>
                  {detail.sources.map((s) => (
                    <div key={s.id}>
                      <Link to={`/source/${s.id}`}>{s.title}</Link>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          <button className="primary" onClick={() => onOpen(`/concept/${encodeURIComponent(node.id)}`)}>
            Study this concept
          </button>
        </>
      )}
    </div>
  );
}

function Chips({
  title,
  items,
  onSelect,
}: {
  title: string;
  items: ConceptDetail["prerequisites"];
  onSelect: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="panel-block">
      <h4>{title}</h4>
      <div className="chips">
        {items.map((c) => (
          <button key={c.key} className="glow-chip" onClick={() => onSelect(c.key)}>
            <i style={{ background: COLORS[c.mastery] }} />
            {c.name}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------- Background ----------

function starfield() {
  const count = 1800;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const r = 900 + Math.random() * 1600;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    positions.set([r * Math.sin(phi) * Math.cos(theta), r * Math.sin(phi) * Math.sin(theta), r * Math.cos(phi)], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({ color: 0x8b9cc4, size: 1.6, sizeAttenuation: true, transparent: true, opacity: 0.55 });
  return new THREE.Points(geo, mat);
}

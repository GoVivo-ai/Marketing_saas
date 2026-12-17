"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  getSmoothStepPath,
  useNodesState,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ArrowDown, ArrowUp, Filter, Plus, Timer, Trash2 } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { ACTION_INFO, ACTION_TYPES, DAILY_TEXTS_PER_DRIVER, TRIGGER_INFO, flowProblems, type ActionType, type FlowAction } from "@/lib/dispatch/messaging/flows";
import { ModeSwitch } from "./controls";
import {
  ACTION_ICON,
  ActionEditor,
  ConditionsEditor,
  FlowTryIt,
  TRIGGER_ICON,
  TriggerDetails,
  TriggerPicker,
  Warn,
  conditionSummary,
  defaultAction,
  defaultTrigger,
  triggerSentence,
  type FlowDraft,
} from "./flow-editor";

/**
 * Canvas view of a custom flow: the trigger, the "only for" filter and each step as connected
 * cards. It edits the same FlowDraft as the form (one trigger → conditions → ordered steps), so
 * the engine and what gets saved don't change. Click a card to edit it on the right; drag a step
 * up or down to reorder; "+" on a line inserts a step there.
 */

const MAX_STEPS = 8;
const NODE_W = 300;
const GAP = 64;

type Selected = { kind: "trigger" } | { kind: "filter" } | { kind: "action"; index: number } | { kind: "flow" };

type CanvasApi = {
  canManage: boolean;
  full: boolean;
  insertAt: (index: number, type: ActionType) => void;
};
const Api = createContext<CanvasApi | null>(null);
const useApi = () => useContext(Api)!;

// ─── Cards ──────────────────────────────────────────────────────────────

function Card({ selected, tone, children }: { selected: boolean; tone?: "trigger" | "filter"; children: React.ReactNode }) {
  return (
    <div
      style={{ width: NODE_W }}
      className={cn(
        "rounded-xl border bg-card px-3.5 py-3 text-left shadow-sm transition-[box-shadow,border-color]",
        tone === "trigger" && "border-primary/40",
        tone === "filter" && "border-dashed",
        selected ? "border-foreground ring-2 ring-foreground/15" : "hover:border-foreground/40",
      )}
    >
      {children}
    </div>
  );
}

const handle = "!h-2 !w-2 !min-h-0 !min-w-0 !border-0 !bg-muted-foreground/50";

type TriggerData = { draft: FlowDraft };
function TriggerNode({ data, selected }: NodeProps<Node<TriggerData>>) {
  const t = data.draft.trigger;
  const Icon = TRIGGER_ICON[t.type];
  return (
    <Card selected={selected} tone="trigger">
      <div className="flex items-center gap-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        <span className="size-1.5 rounded-full bg-primary" /> When
      </div>
      <div className="mt-1.5 flex items-start gap-2.5">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <div className="min-w-0">
          <div className="text-sm font-semibold">{TRIGGER_INFO[t.type].label}</div>
          <div className="line-clamp-2 text-xs text-muted-foreground">{triggerSentence(t)}</div>
        </div>
      </div>
      <Handle type="source" position={Position.Bottom} className={handle} isConnectable={false} />
    </Card>
  );
}

function FilterNode({ data, selected }: NodeProps<Node<TriggerData>>) {
  const d = data.draft;
  const summary = conditionSummary(d.conditions, d.cooldownMinutes);
  return (
    <Card selected={selected} tone="filter">
      <Handle type="target" position={Position.Top} className={handle} isConnectable={false} />
      <div className="flex items-start gap-2.5">
        <Filter className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <div className="text-sm font-medium">Only for</div>
          <div className="line-clamp-2 text-xs text-muted-foreground">{summary || "Every driver, any day, any time"}</div>
        </div>
      </div>
      <Handle type="source" position={Position.Bottom} className={handle} isConnectable={false} />
    </Card>
  );
}

function actionPreview(a: FlowAction): string {
  if (a.type === "text_driver") return a.message.en || a.message.es || a.message.pt || "";
  if (a.type === "text_phones") return [a.phones.length ? `${a.phones.length} phone${a.phones.length === 1 ? "" : "s"}` : "", a.message].filter(Boolean).join(" · ");
  return a.message;
}
function actionMissing(a: FlowAction): string | null {
  if (a.type === "text_driver") return !a.message.en.trim() && !a.message.es.trim() ? "Write the text" : null;
  if (a.type === "text_phones" && !a.phones.length) return "Add a phone";
  return !a.message.trim() ? "Write the message" : null;
}

type ActionData = { action: FlowAction; index: number };
function ActionNode({ data, selected }: NodeProps<Node<ActionData>>) {
  const a = data.action;
  const Icon = ACTION_ICON[a.type];
  const text = actionPreview(a);
  const missing = actionMissing(a);
  return (
    <Card selected={selected}>
      <Handle type="target" position={Position.Top} className={handle} isConnectable={false} />
      <div className="flex items-start gap-2.5">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-medium tabular-nums">{data.index + 1}</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            {ACTION_INFO[a.type].label}
          </div>
          {text ? (
            <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{text}</div>
          ) : null}
          <div className="mt-1.5 flex flex-wrap gap-1.5 empty:hidden">
            {a.type === "text_driver" && a.delayMinutes > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                <Timer className="h-3 w-3" /> waits {a.delayMinutes} min
              </span>
            )}
            {a.type === "text_driver" && a.message.pt.trim() && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">EN · ES · PT</span>
            )}
            {missing && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] text-amber-900 dark:bg-amber-500/15 dark:text-amber-300">{missing}</span>
            )}
          </div>
        </div>
      </div>
      <Handle type="source" position={Position.Bottom} className={handle} isConnectable={false} />
    </Card>
  );
}

function StepMenu({ onPick, children, align = "center" }: { onPick: (t: ActionType) => void; children: React.ReactElement; align?: "start" | "center" }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={children} />
      <DropdownMenuContent align={align} className="min-w-60">
        {ACTION_TYPES.map((k) => {
          const Icon = ACTION_ICON[k];
          return (
            <DropdownMenuItem key={k} onClick={() => onPick(k)}>
              <Icon className="h-4 w-4" />
              <span>
                <span className="block">{ACTION_INFO[k].label}</span>
                <span className="block text-xs text-muted-foreground">{ACTION_INFO[k].hint}</span>
              </span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type AddData = { index: number };
function AddNode({ data }: NodeProps<Node<AddData>>) {
  const api = useApi();
  return (
    <div style={{ width: NODE_W }} className="flex justify-center">
      <Handle type="target" position={Position.Top} className="!opacity-0" isConnectable={false} />
      {api.full ? (
        <span className="text-xs text-muted-foreground">{MAX_STEPS} steps is the most a flow can have.</span>
      ) : (
        <StepMenu onPick={(t) => api.insertAt(data.index, t)}>
          <button
            type="button"
            className="nodrag inline-flex items-center gap-1.5 rounded-full border border-dashed bg-card px-3.5 py-1.5 text-xs font-medium text-muted-foreground shadow-sm transition-colors hover:border-foreground/40 hover:text-foreground"
          >
            <Plus className="h-3.5 w-3.5" /> Add a step
          </button>
        </StepMenu>
      )}
    </div>
  );
}

const nodeTypes = { trigger: TriggerNode, filter: FilterNode, action: ActionNode, add: AddNode };

// ─── Lines ──────────────────────────────────────────────────────────────

type InsertData = { index: number | null };
function InsertEdge({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd, style }: EdgeProps<Edge<InsertData>>) {
  const api = useApi();
  const [path, labelX, labelY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const index = data?.index ?? null;
  return (
    <>
      <BaseEdge path={path} markerEnd={markerEnd} style={style} />
      {index !== null && api.canManage && !api.full && (
        <EdgeLabelRenderer>
          <div className="nodrag nopan absolute" style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: "all" }}>
            <StepMenu onPick={(t) => api.insertAt(index, t)}>
              <button
                type="button"
                aria-label="Insert a step here"
                className="flex size-6 items-center justify-center rounded-full border bg-card text-muted-foreground shadow-sm transition-colors hover:border-foreground/40 hover:text-foreground"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </StepMenu>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
const edgeTypes = { insert: InsertEdge };

// ─── Layout ─────────────────────────────────────────────────────────────

const ROW = { trigger: 96, filter: 72, action: 104 };

function layout(draft: FlowDraft, selected: Selected, canManage: boolean): { nodes: Node[]; edges: Edge[] } {
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  let y = 0;
  const x = -NODE_W / 2;
  nodes.push({ id: "trigger", type: "trigger", position: { x, y }, data: { draft }, draggable: false, selected: selected.kind === "trigger" });
  y += ROW.trigger + GAP;
  nodes.push({ id: "filter", type: "filter", position: { x, y }, data: { draft }, draggable: false, selected: selected.kind === "filter" });
  y += ROW.filter + GAP;
  edges.push({ id: "e-trigger", source: "trigger", target: "filter", type: "insert", data: { index: null } });
  let prev = "filter";
  draft.actions.forEach((action, index) => {
    const id = `a${index}`;
    nodes.push({
      id,
      type: "action",
      position: { x, y },
      data: { action, index },
      draggable: canManage,
      selected: selected.kind === "action" && selected.index === index,
    });
    edges.push({ id: `e-${id}`, source: prev, target: id, type: "insert", data: { index } });
    prev = id;
    y += ROW.action + GAP;
  });
  nodes.push({ id: "add", type: "add", position: { x, y: y - (draft.actions.length ? 16 : 0) }, data: { index: draft.actions.length }, draggable: false, selectable: false });
  if (canManage) edges.push({ id: "e-add", source: prev, target: "add", type: "insert", data: { index: null }, style: { strokeDasharray: "4 4" } });
  return { nodes, edges };
}

// ─── The canvas ─────────────────────────────────────────────────────────

function Canvas(props: CanvasProps) {
  const { draft, onChange, canManage, areas, inboxOn, hasTeamChat, lastFiredAt } = props;
  const [selected, setSelected] = useState<Selected>({ kind: draft.id ? "flow" : "trigger" });
  const [picking, setPicking] = useState(!draft.id);
  const { resolvedTheme } = useTheme();
  const rf = useReactFlow();

  const edit = useCallback((patch: Partial<FlowDraft>) => onChange({ ...draft, ...patch }), [draft, onChange]);
  const insertAt = useCallback(
    (index: number, type: ActionType) => {
      if (draft.actions.length >= MAX_STEPS) return;
      const actions = [...draft.actions];
      actions.splice(index, 0, defaultAction(type));
      edit({ actions });
      setSelected({ kind: "action", index });
    },
    [draft.actions, edit],
  );

  const base = useMemo(() => layout(draft, selected, canManage), [draft, selected, canManage]);
  const [nodes, setNodes, onNodesChange] = useNodesState(base.nodes);
  useEffect(() => setNodes(base.nodes), [base.nodes, setNodes]);

  // Keep the whole flow in view when steps are added or removed.
  const count = draft.actions.length;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const id = setTimeout(() => rf.fitView({ padding: 0.2, maxZoom: 1, duration: 250 }), 30);
    return () => clearTimeout(id);
  }, [count, rf]);

  // Dropping a step reorders the steps by height; the layout then snaps everything back in line.
  const onNodeDragStop = useCallback(
    (_: unknown, node: Node) => {
      if (node.type !== "action") return;
      const from = (node.data as ActionData).index;
      const ys = nodes.filter((n) => n.type === "action").map((n) => ({ i: (n.data as ActionData).index, y: n.id === node.id ? node.position.y : n.position.y }));
      const order = ys.sort((a, b) => a.y - b.y).map((v) => v.i);
      if (order.every((v, k) => v === k)) return void setNodes(base.nodes);
      edit({ actions: order.map((i) => draft.actions[i]) });
      setSelected({ kind: "action", index: order.indexOf(from) });
    },
    [nodes, base.nodes, setNodes, edit, draft.actions],
  );

  const api = useMemo<CanvasApi>(() => ({ canManage, full: draft.actions.length >= MAX_STEPS, insertAt }), [canManage, draft.actions.length, insertAt]);
  const problems = flowProblems(draft);
  const t = draft.trigger;
  const eventTrigger = t.type === "text_received" || t.type === "missed_call";

  const moveAction = (i: number, to: number) => {
    const next = [...draft.actions];
    [next[i], next[to]] = [next[to], next[i]];
    edit({ actions: next });
    setSelected({ kind: "action", index: to });
  };
  const removeAction = (i: number) => {
    edit({ actions: draft.actions.filter((_, k) => k !== i) });
    setSelected({ kind: "flow" });
  };

  return (
    <Api.Provider value={api}>
      <div className="grid h-full min-h-0 grid-rows-[minmax(360px,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_400px] lg:grid-rows-1">
        <div className="relative min-h-0 border-b bg-muted/40 lg:border-r lg:border-b-0">
          <ReactFlow
            nodes={nodes}
            edges={base.edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onNodeDragStop={onNodeDragStop}
            onNodeClick={(_, n) => {
              if (n.type === "trigger") setSelected({ kind: "trigger" });
              else if (n.type === "filter") setSelected({ kind: "filter" });
              else if (n.type === "action") setSelected({ kind: "action", index: (n.data as ActionData).index });
            }}
            onPaneClick={() => setSelected({ kind: "flow" })}
            nodesConnectable={false}
            edgesFocusable={false}
            deleteKeyCode={null}
            fitView
            fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
            minZoom={0.4}
            maxZoom={1.5}
            proOptions={{ hideAttribution: true }}
            colorMode={resolvedTheme === "dark" ? "dark" : "light"}
            className="!bg-transparent"
            style={{ ["--xy-background-color" as string]: "transparent" }}
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
            <Controls showInteractive={false} position="bottom-left" />
          </ReactFlow>
          <p className="pointer-events-none absolute top-3 left-3 rounded-md bg-background/80 px-2 py-1 text-[11px] text-muted-foreground backdrop-blur">
            Click a card to edit it · drag a step to reorder · + on a line inserts a step
          </p>
        </div>

        <aside className="min-h-0 overflow-y-auto">
          <fieldset disabled={!canManage} className="min-w-0 space-y-3 border-b p-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">Name</span>
              <Input value={draft.name} onChange={(e) => edit({ name: e.target.value })} placeholder="e.g. Declined run → team" className="h-9 text-base font-medium" />
            </label>
            <ModeSwitch label="Mode" value={draft.mode} onChange={(mode) => edit({ mode })} disabled={!canManage} />
          </fieldset>
          <fieldset disabled={!canManage} className="min-w-0 space-y-5 p-4">
            {selected.kind === "flow" && (
              <p className="text-sm text-muted-foreground">
                Click a card on the left to edit it. Drivers who texted STOP are never texted, and no driver gets more than{" "}
                {DAILY_TEXTS_PER_DRIVER} automation texts a day.
              </p>
            )}

            {selected.kind === "trigger" && (
              <>
                <InspectorTitle title="When this happens" onBack={() => setSelected({ kind: "flow" })} />
                {picking ? (
                  <TriggerPicker
                    value={t.type}
                    onChange={(type) => {
                      edit({ trigger: defaultTrigger(type) });
                      setPicking(false);
                    }}
                  />
                ) : (
                  <div className="flex items-center gap-2.5 rounded-lg border px-3 py-2">
                    {(() => {
                      const Icon = TRIGGER_ICON[t.type];
                      return <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />;
                    })()}
                    <span className="flex-1 text-sm font-medium">{TRIGGER_INFO[t.type].label}</span>
                    {canManage && (
                      <Button type="button" size="xs" variant="ghost" onClick={() => setPicking(true)}>
                        Change
                      </Button>
                    )}
                  </div>
                )}
                <div className="rounded-lg bg-muted/50 p-3">
                  <TriggerDetails t={t} onChange={(trigger) => edit({ trigger })} />
                </div>
                {eventTrigger && !inboxOn && <Warn>Reading texts and calls is off, so this can&apos;t run. Turn it on at the top of Automations.</Warn>}
              </>
            )}

            {selected.kind === "filter" && (
              <>
                <InspectorTitle title="Only for some drivers or times" onBack={() => setSelected({ kind: "flow" })} />
                <ConditionsEditor
                  c={draft.conditions}
                  cooldown={draft.cooldownMinutes}
                  areas={areas}
                  onChange={(conditions) => edit({ conditions })}
                  onCooldown={(cooldownMinutes) => edit({ cooldownMinutes })}
                />
              </>
            )}

            {selected.kind === "action" && draft.actions[selected.index] && (
              <ActionInspector
                a={draft.actions[selected.index]}
                i={selected.index}
                count={draft.actions.length}
                canManage={canManage}
                tripStatus={t.type === "trip_status"}
                hasTeamChat={hasTeamChat}
                onBack={() => setSelected({ kind: "flow" })}
                onChange={(na) => edit({ actions: draft.actions.map((x, k) => (k === selected.index ? na : x)) })}
                onMove={(to) => moveAction(selected.index, to)}
                onRemove={() => removeAction(selected.index)}
              />
            )}

            {draft.mode !== "off" && problems.length > 0 && <Warn>Before it can run: {problems.join(" ")}</Warn>}
          </fieldset>
          <div className="border-t p-4">
            <FlowTryIt draft={draft} lastFiredAt={lastFiredAt} />
          </div>
        </aside>
      </div>
    </Api.Provider>
  );
}

function InspectorTitle({ title, onBack }: { title: string; onBack?: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {onBack && (
        <button type="button" onClick={onBack} className="text-xs text-muted-foreground hover:text-foreground">
          Done
        </button>
      )}
    </div>
  );
}

function ActionInspector({
  a,
  i,
  count,
  canManage,
  tripStatus,
  hasTeamChat,
  onBack,
  onChange,
  onMove,
  onRemove,
}: {
  a: FlowAction;
  i: number;
  count: number;
  canManage: boolean;
  tripStatus: boolean;
  hasTeamChat: boolean;
  onBack: () => void;
  onChange: (a: FlowAction) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const Icon = ACTION_ICON[a.type];
  return (
    <>
      <InspectorTitle title={`Step ${i + 1}`} onBack={onBack} />
      <div className="flex items-center gap-2.5 rounded-lg border px-3 py-2">
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="flex-1 text-sm font-medium">{ACTION_INFO[a.type].label}</span>
        {canManage && (
          <>
            <Button type="button" size="icon-sm" variant="ghost" disabled={i === 0} aria-label="Move up" onClick={() => onMove(i - 1)}>
              <ArrowUp className="h-3.5 w-3.5" />
            </Button>
            <Button type="button" size="icon-sm" variant="ghost" disabled={i === count - 1} aria-label="Move down" onClick={() => onMove(i + 1)}>
              <ArrowDown className="h-3.5 w-3.5" />
            </Button>
            <Button type="button" size="icon-sm" variant="ghost" aria-label="Remove step" onClick={onRemove}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </>
        )}
      </div>
      {a.type === "notify_team" && !hasTeamChat && <Warn>No team chat is set (Automations → Settings), so this step is skipped.</Warn>}
      {(a.type === "text_driver" || a.type === "add_note") && tripStatus && (
        <p className="text-xs text-muted-foreground">Uses the run&apos;s driver; runs without one skip this step.</p>
      )}
      <ActionEditor a={a} onChange={onChange} />
    </>
  );
}

type CanvasProps = {
  draft: FlowDraft;
  onChange: (d: FlowDraft) => void;
  canManage: boolean;
  areas: string[];
  inboxOn: boolean;
  hasTeamChat: boolean;
  lastFiredAt: Date | null;
};

export function FlowCanvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

import { applyMountProps, applyRef, childIsSvg, createDomElement, patchProps } from './props.js';
import {
  enterComponent,
  nextUniqueId,
  readContext,
  setScheduler,
  type ContextProviderCell,
  type EffectRecord,
  type MountedComponent,
  type MountedNode,
} from './runtime.js';
import {
  normalizeChildren,
  type Child,
  type ComponentContext,
  type ComponentVNode,
  type Key,
  type RenderFn,
  type VNode,
} from './vnode.js';

const dirtyQueue = new Set<MountedComponent>();
const pendingLayout = new Set<MountedComponent>();
const pendingPassive = new Set<MountedComponent>();
let flushScheduled = false;
let flushing = false;

function scheduleInvalidation(instance: MountedComponent): void {
  if (instance.disposed) return;
  instance.dirty = true;
  dirtyQueue.add(instance);
  if (!flushing && !flushScheduled) {
    flushScheduled = true;
    queueMicrotask(flush);
  }
}

setScheduler(scheduleInvalidation);

function drainEffectSet(
  queue: Set<MountedComponent>,
  bucket: 'layoutEffects' | 'passiveEffects',
): void {
  if (queue.size === 0) return;
  const batch = [...queue];
  queue.clear();
  for (const instance of batch) {
    if (instance.disposed) continue;
    for (const record of instance[bucket] as EffectRecord[]) {
      if (!record.pending) continue;
      record.pending = false;
      if (typeof record.cleanup === 'function') record.cleanup();
      record.cleanup = record.create();
    }
  }
}

/** Flushes pending renders (parent-before-child by depth), layout effects, and passive effects. */
export function flush(): void {
  flushScheduled = false;
  if (flushing) return;
  flushing = true;
  try {
    let settled = false;
    for (let pass = 0; pass < 50; pass += 1) {
      while (dirtyQueue.size > 0) {
        const batch = [...dirtyQueue].sort((a, b) => a.depth - b.depth);
        dirtyQueue.clear();
        for (const instance of batch) {
          if (!instance.disposed && instance.dirty) rerenderComponent(instance);
        }
        drainEffectSet(pendingLayout, 'layoutEffects');
      }
      drainEffectSet(pendingLayout, 'layoutEffects');
      if (dirtyQueue.size > 0) continue;
      drainEffectSet(pendingPassive, 'passiveEffects');
      if (dirtyQueue.size === 0 && pendingLayout.size === 0 && pendingPassive.size === 0) {
        settled = true;
        break;
      }
    }
    if (!settled) {
      dirtyQueue.clear();
      pendingLayout.clear();
      pendingPassive.clear();
      throw new Error('Maximum update depth exceeded in DOM reconciler.');
    }
  } finally {
    flushing = false;
  }
}

function collectDomNodes(mounted: MountedNode | null, out: Node[]): void {
  if (!mounted || mounted.kind === 'empty') return;
  if (mounted.kind === 'text' || mounted.kind === 'element') {
    out.push(mounted.dom);
    return;
  }
  if (mounted.kind === 'fragment') {
    for (const child of mounted.children) collectDomNodes(child, out);
    return;
  }
  collectDomNodes(mounted.child, out);
}

function firstDomNode(mounted: MountedNode | null): Node | null {
  if (!mounted || mounted.kind === 'empty') return null;
  if (mounted.kind === 'text' || mounted.kind === 'element') return mounted.dom;
  if (mounted.kind === 'fragment') {
    for (const child of mounted.children) {
      const hit = firstDomNode(child);
      if (hit) return hit;
    }
    return null;
  }
  return firstDomNode(mounted.child);
}

function nextAnchorAfter(
  children: readonly (MountedNode | null)[],
  index: number,
  tailAnchor: Node | null,
): Node | null {
  for (let i = index + 1; i < children.length; i += 1) {
    const dom = firstDomNode(children[i] ?? null);
    if (dom) return dom;
  }
  return tailAnchor;
}

function moveMounted(mounted: MountedNode, parent: Node, beforeNode: Node | null): void {
  const nodes: Node[] = [];
  collectDomNodes(mounted, nodes);
  for (const node of nodes) {
    parent.insertBefore(node, beforeNode);
  }
}

function canPatch(mounted: MountedNode, vnode: VNode): boolean {
  if (mounted.kind !== vnode.kind || mounted.key !== vnode.key) return false;
  if (mounted.kind === 'element' && vnode.kind === 'element') return mounted.tag === vnode.tag;
  if (mounted.kind === 'component' && vnode.kind === 'component')
    return mounted.type === vnode.type;
  return true;
}

function runRender(instance: MountedComponent): VNode {
  const prev = enterComponent(instance);
  let raw: Child = null;
  try {
    if (instance.render) {
      raw = instance.render(instance.props as never, instance.childrenSpec);
    }
  } finally {
    enterComponent(prev);
  }
  for (const effect of instance.layoutEffects) {
    if (effect.everyRender) effect.pending = true;
  }
  if (instance.layoutEffects.some((effect) => effect.pending)) pendingLayout.add(instance);
  if (instance.passiveEffects.some((effect) => effect.pending)) pendingPassive.add(instance);
  const rendered = normalizeChildren(raw);
  if (rendered.length === 0) return { kind: 'empty', key: null };
  return rendered.length === 1 && rendered[0]
    ? rendered[0]
    : { kind: 'fragment', key: null, children: rendered };
}

function mergeContexts(
  parentContexts: ReadonlyMap<symbol, ContextProviderCell>,
  ownProvides: ReadonlyMap<symbol, ContextProviderCell> | null,
  providerId?: symbol,
  providerCell?: ContextProviderCell | null,
): ReadonlyMap<symbol, ContextProviderCell> {
  if (!ownProvides?.size && (!providerId || !providerCell)) return parentContexts;
  const next = new Map(parentContexts);
  if (ownProvides) {
    for (const [id, cell] of ownProvides) next.set(id, cell);
  }
  if (providerId && providerCell) next.set(providerId, providerCell);
  return next;
}

function buildComponentContext(instance: MountedComponent): ComponentContext {
  return {
    onCleanup: (fn) => instance.cleanups.push(fn),
    subscribe: (sub) => {
      const unsub = sub(() => scheduleInvalidation(instance));
      instance.cleanups.push(unsub);
    },
    invalidate: () => scheduleInvalidation(instance),
    id: () => nextUniqueId(),
    afterRender: (fn) => {
      instance.layoutEffects.push({
        deps: undefined,
        everyRender: true,
        pending: true,
        create: fn,
        cleanup: undefined,
      });
    },
    provide: (context, initial) => {
      const cell: ContextProviderCell = { value: initial, subscribers: new Set() };
      if (!instance.ownProvides) instance.ownProvides = new Map();
      instance.ownProvides.set(context._id, cell);
      instance.contexts = mergeContexts(instance.contexts, instance.ownProvides);
      instance.cleanups.push(() => cell.subscribers.clear());
      return (nextValue) => {
        if (Object.is(cell.value, nextValue)) return;
        cell.value = nextValue;
        for (const sub of cell.subscribers) scheduleInvalidation(sub);
      };
    },
    inject: (context) => readContext(instance, context),
  };
}

function createComponentInstance(
  vnode: ComponentVNode,
  parent: Node,
  anchor: Node | null,
  isSvg: boolean,
  contexts: ReadonlyMap<symbol, ContextProviderCell>,
  depth: number,
): MountedComponent {
  const providerCell: ContextProviderCell | null = vnode.type.__contextId
    ? { value: vnode.props.value, subscribers: new Set() }
    : null;
  const instance: MountedComponent = {
    kind: 'component',
    key: vnode.key,
    type: vnode.type,
    depth,
    props: vnode.props,
    childrenSpec: vnode.children,
    render: null,
    hooks: [],
    hookCursor: 0,
    layoutEffects: [],
    passiveEffects: [],
    cleanups: [],
    contexts: mergeContexts(contexts, null, vnode.type.__contextId, providerCell),
    providerCell,
    ownProvides: null,
    parent,
    anchor,
    isSvg,
    disposed: false,
    dirty: false,
    child: null,
  };
  const ctx = buildComponentContext(instance);
  try {
    instance.render = vnode.type.__setup
      ? (vnode.type.__setup(ctx) as RenderFn)
      : (vnode.type.__wrapped ?? vnode.type);
  } catch (error) {
    disposeComponent(instance);
    throw error;
  }
  return instance;
}

function mountComponent(
  vnode: ComponentVNode,
  parent: Node,
  anchor: Node | null,
  isSvg: boolean,
  contexts: ReadonlyMap<symbol, ContextProviderCell>,
  depth: number,
): MountedComponent {
  const instance = createComponentInstance(vnode, parent, anchor, isSvg, contexts, depth);
  try {
    const rootVNode = runRender(instance);
    instance.child = mountNode(rootVNode, parent, anchor, isSvg, instance.contexts, depth + 1);
    return instance;
  } catch (error) {
    disposeComponent(instance);
    throw error;
  }
}

function rerenderComponent(instance: MountedComponent): void {
  instance.dirty = false;
  const nextRoot = runRender(instance);
  const childDepth = instance.depth + 1;
  if (instance.child && canPatch(instance.child, nextRoot)) {
    patchNode(
      instance.child,
      nextRoot,
      instance.parent,
      instance.anchor,
      instance.isSvg,
      instance.contexts,
      childDepth,
    );
    return;
  }
  const nextAnchor = firstDomNode(instance.child)?.nextSibling ?? instance.anchor;
  if (instance.child) unmountNode(instance.child);
  instance.child = mountNode(
    nextRoot,
    instance.parent,
    nextAnchor,
    instance.isSvg,
    instance.contexts,
    childDepth,
  );
}

function mountNode(
  vnode: VNode,
  parent: Node,
  anchor: Node | null,
  isSvg: boolean,
  contexts: ReadonlyMap<symbol, ContextProviderCell>,
  depth: number,
): MountedNode {
  if (vnode.kind === 'empty') return { kind: 'empty', key: null };
  if (vnode.kind === 'text') {
    const dom = document.createTextNode(vnode.text);
    parent.insertBefore(dom, anchor);
    return { kind: 'text', key: vnode.key, text: vnode.text, dom };
  }
  if (vnode.kind === 'element') {
    const elSvg = vnode.tag === 'svg' || isSvg;
    const dom = createDomElement(vnode.tag, isSvg);
    patchProps(dom, {}, vnode.props, elSvg);
    applyMountProps(dom, vnode.props);
    const nextSvg = childIsSvg(vnode.tag, elSvg);
    const children = vnode.children.map((child) =>
      mountNode(child, dom, null, nextSvg, contexts, depth),
    );
    parent.insertBefore(dom, anchor);
    return {
      kind: 'element',
      key: vnode.key,
      tag: vnode.tag,
      isSvg: elSvg,
      dom,
      props: vnode.props,
      children,
    };
  }
  if (vnode.kind === 'fragment') {
    const children = vnode.children.map((child) =>
      mountNode(child, parent, anchor, isSvg, contexts, depth),
    );
    return { kind: 'fragment', key: vnode.key, children };
  }
  return mountComponent(vnode, parent, anchor, isSvg, contexts, depth);
}

function disposeEffects(effects: EffectRecord[]): void {
  for (const record of effects) {
    if (typeof record.cleanup === 'function') record.cleanup();
    record.cleanup = undefined;
  }
}

function disposeComponent(mounted: MountedComponent): void {
  mounted.disposed = true;
  dirtyQueue.delete(mounted);
  pendingLayout.delete(mounted);
  pendingPassive.delete(mounted);
  if (mounted.child) unmountNode(mounted.child);
  disposeEffects(mounted.layoutEffects);
  disposeEffects(mounted.passiveEffects);
  for (const fn of mounted.cleanups) fn();
  mounted.cleanups.length = 0;
  mounted.providerCell?.subscribers.clear();
}

function unmountNode(mounted: MountedNode): void {
  if (mounted.kind === 'empty') return;
  if (mounted.kind === 'text') {
    mounted.dom.parentNode?.removeChild(mounted.dom);
    return;
  }
  if (mounted.kind === 'element') {
    applyRef(mounted.props.ref, null);
    for (const child of mounted.children) unmountNode(child);
    mounted.dom.parentNode?.removeChild(mounted.dom);
    return;
  }
  if (mounted.kind === 'fragment') {
    for (const child of mounted.children) unmountNode(child);
    return;
  }
  disposeComponent(mounted);
}

function computeLis(seq: readonly number[]): number[] {
  const tails: number[] = [];
  const prev = new Array<number>(seq.length).fill(-1);
  for (let i = 0; i < seq.length; i += 1) {
    const val = seq[i] ?? -1;
    if (val < 0) continue;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((seq[tails[mid] ?? 0] ?? -1) < val) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1] ?? -1;
    tails[lo] = i;
  }
  const out = new Array<number>(tails.length);
  let k = tails.length ? (tails[tails.length - 1] ?? -1) : -1;
  for (let idx = tails.length - 1; idx >= 0; idx -= 1) {
    out[idx] = k;
    k = prev[k] ?? -1;
  }
  return out;
}

function indexKeys(nodes: readonly VNode[], start: number, end: number): Map<Key, number> {
  const map = new Map<Key, number>();
  for (let i = start; i <= end; i += 1) {
    const key = nodes[i]?.key;
    if (key !== null && key !== undefined) map.set(key, i);
  }
  return map;
}

function findMatchIndex(
  prevNode: MountedNode,
  keyMap: ReadonlyMap<Key, number>,
  nextVNodes: readonly VNode[],
  nextEnd: number,
  cursor: { pos: number },
): number {
  if (prevNode.key !== null) return keyMap.get(prevNode.key) ?? -1;
  while (cursor.pos <= nextEnd && nextVNodes[cursor.pos]?.key !== null) cursor.pos += 1;
  return cursor.pos <= nextEnd ? cursor.pos++ : -1;
}

function placeNewOrder(
  parent: Node,
  nextVNodes: readonly VNode[],
  start: number,
  newToOld: readonly number[],
  tailAnchor: Node | null,
  isSvg: boolean,
  contexts: ReadonlyMap<symbol, ContextProviderCell>,
  depth: number,
  out: Array<MountedNode | null>,
): void {
  const lis = new Set(computeLis(newToOld));
  let anchor: Node | null = tailAnchor;
  for (let offset = newToOld.length - 1; offset >= 0; offset -= 1) {
    const nextIdx = start + offset;
    const nextVNode = nextVNodes[nextIdx];
    if (!nextVNode) continue;
    let node = out[nextIdx];
    if (!node) {
      node = mountNode(nextVNode, parent, anchor, isSvg, contexts, depth);
      out[nextIdx] = node;
    } else if (!lis.has(offset)) {
      moveMounted(node, parent, anchor);
    }
    anchor = firstDomNode(node) ?? anchor;
  }
}

function patchKeyedRange(
  parent: Node,
  prevChildren: MountedNode[],
  nextVNodes: readonly VNode[],
  start: number,
  prevEnd: number,
  nextEnd: number,
  tailAnchor: Node | null,
  isSvg: boolean,
  contexts: ReadonlyMap<symbol, ContextProviderCell>,
  depth: number,
  out: Array<MountedNode | null>,
): void {
  const keyMap = indexKeys(nextVNodes, start, nextEnd);
  const newToOld = new Array<number>(nextEnd - start + 1).fill(-1);
  const cursor = { pos: start };
  for (let oldIdx = start; oldIdx <= prevEnd; oldIdx += 1) {
    const prevNode = prevChildren[oldIdx];
    if (!prevNode) continue;
    const matchIdx = findMatchIndex(prevNode, keyMap, nextVNodes, nextEnd, cursor);
    const targetVNode = matchIdx >= 0 ? nextVNodes[matchIdx] : undefined;
    if (!targetVNode || !canPatch(prevNode, targetVNode)) {
      unmountNode(prevNode);
    } else {
      newToOld[matchIdx - start] = oldIdx;
      out[matchIdx] = prevNode;
      patchNode(prevNode, targetVNode, parent, tailAnchor, isSvg, contexts, depth);
    }
  }
  placeNewOrder(parent, nextVNodes, start, newToOld, tailAnchor, isSvg, contexts, depth, out);
}

function syncPrefix(
  parent: Node,
  prevChildren: MountedNode[],
  nextVNodes: readonly VNode[],
  tailAnchor: Node | null,
  isSvg: boolean,
  contexts: ReadonlyMap<symbol, ContextProviderCell>,
  depth: number,
  out: Array<MountedNode | null>,
): number {
  let start = 0;
  while (start < prevChildren.length && start < nextVNodes.length) {
    const prev = prevChildren[start];
    const next = nextVNodes[start];
    if (!prev || !next || !canPatch(prev, next)) break;
    const headAnchor = nextAnchorAfter(prevChildren, start, tailAnchor);
    patchNode(prev, next, parent, headAnchor, isSvg, contexts, depth);
    out[start] = prev;
    start += 1;
  }
  return start;
}

function syncSuffix(
  parent: Node,
  prevChildren: MountedNode[],
  nextVNodes: readonly VNode[],
  start: number,
  tailAnchor: Node | null,
  isSvg: boolean,
  contexts: ReadonlyMap<symbol, ContextProviderCell>,
  depth: number,
  out: Array<MountedNode | null>,
): { readonly prevEnd: number; readonly nextEnd: number; readonly anchor: Node | null } {
  let prevEnd = prevChildren.length - 1;
  let nextEnd = nextVNodes.length - 1;
  let anchor = tailAnchor;
  while (prevEnd >= start && nextEnd >= start) {
    const prev = prevChildren[prevEnd];
    const next = nextVNodes[nextEnd];
    if (!prev || !next || !canPatch(prev, next)) break;
    patchNode(prev, next, parent, anchor, isSvg, contexts, depth);
    out[nextEnd] = prev;
    anchor = firstDomNode(prev) ?? anchor;
    prevEnd -= 1;
    nextEnd -= 1;
  }
  return { prevEnd, nextEnd, anchor };
}

function patchChildren(
  parent: Node,
  prevChildren: MountedNode[],
  nextVNodes: readonly VNode[],
  tailAnchor: Node | null,
  isSvg: boolean,
  contexts: ReadonlyMap<symbol, ContextProviderCell>,
  depth: number,
): MountedNode[] {
  const out = new Array<MountedNode | null>(nextVNodes.length).fill(null);
  const start = syncPrefix(
    parent,
    prevChildren,
    nextVNodes,
    tailAnchor,
    isSvg,
    contexts,
    depth,
    out,
  );
  const { prevEnd, nextEnd, anchor } = syncSuffix(
    parent,
    prevChildren,
    nextVNodes,
    start,
    tailAnchor,
    isSvg,
    contexts,
    depth,
    out,
  );
  if (start <= prevEnd || start <= nextEnd) {
    patchKeyedRange(
      parent,
      prevChildren,
      nextVNodes,
      start,
      prevEnd,
      nextEnd,
      anchor,
      isSvg,
      contexts,
      depth,
      out,
    );
  }
  return out.filter((item): item is MountedNode => item !== null);
}

function patchComponent(
  mounted: MountedComponent,
  vnode: ComponentVNode,
  parent: Node,
  anchor: Node | null,
  isSvg: boolean,
  contexts: ReadonlyMap<symbol, ContextProviderCell>,
): void {
  mounted.parent = parent;
  mounted.anchor = anchor;
  mounted.isSvg = isSvg;
  if (mounted.providerCell) {
    const prevVal = mounted.providerCell.value;
    const nextVal = vnode.props.value;
    if (!Object.is(prevVal, nextVal)) {
      mounted.providerCell.value = nextVal;
      for (const sub of mounted.providerCell.subscribers) scheduleInvalidation(sub);
    }
  }
  mounted.contexts = mergeContexts(
    contexts,
    mounted.ownProvides,
    vnode.type.__contextId,
    mounted.providerCell,
  );
  const memoFn = vnode.type.__memo;
  if (!mounted.dirty && memoFn && memoFn(mounted.props, vnode.props)) {
    return;
  }
  mounted.props = vnode.props;
  mounted.childrenSpec = vnode.children;
  rerenderComponent(mounted);
}

function patchNode(
  mounted: MountedNode,
  vnode: VNode,
  parent: Node,
  anchor: Node | null,
  isSvg: boolean,
  contexts: ReadonlyMap<symbol, ContextProviderCell>,
  depth: number,
): void {
  if (mounted.kind === 'empty' && vnode.kind === 'empty') return;
  if (mounted.kind === 'text' && vnode.kind === 'text') {
    if (mounted.text !== vnode.text) {
      mounted.text = vnode.text;
      mounted.dom.nodeValue = vnode.text;
    }
    return;
  }
  if (mounted.kind === 'element' && vnode.kind === 'element') {
    patchProps(mounted.dom, mounted.props, vnode.props, mounted.isSvg);
    mounted.props = vnode.props;
    mounted.children = patchChildren(
      mounted.dom,
      mounted.children,
      vnode.children,
      null,
      childIsSvg(mounted.tag, mounted.isSvg),
      contexts,
      depth,
    );
    return;
  }
  if (mounted.kind === 'fragment' && vnode.kind === 'fragment') {
    mounted.children = patchChildren(
      parent,
      mounted.children,
      vnode.children,
      anchor,
      isSvg,
      contexts,
      depth,
    );
    return;
  }
  if (mounted.kind === 'component' && vnode.kind === 'component') {
    patchComponent(mounted, vnode, parent, anchor, isSvg, contexts);
  }
}

export type MountHandle = {
  readonly update: (next: Child) => void;
  readonly unmount: () => void;
};

const EMPTY_CONTEXTS: ReadonlyMap<symbol, ContextProviderCell> = new Map();

/** Mounts a virtual tree into `container` and runs initial layout and passive effects. */
export function mount(container: Element, root: Child): MountHandle {
  const wrapRoot = (child: Child): VNode => {
    const normalized = normalizeChildren(child);
    if (normalized.length === 0) return { kind: 'empty', key: null };
    return normalized.length === 1 && normalized[0]
      ? normalized[0]
      : { kind: 'fragment', key: null, children: normalized };
  };
  let mounted = mountNode(wrapRoot(root), container, null, false, EMPTY_CONTEXTS, 0);
  flush();
  return {
    update(next) {
      flush();
      const nextVNode = wrapRoot(next);
      if (canPatch(mounted, nextVNode)) {
        patchNode(mounted, nextVNode, container, null, false, EMPTY_CONTEXTS, 0);
      } else {
        unmountNode(mounted);
        mounted = mountNode(nextVNode, container, null, false, EMPTY_CONTEXTS, 0);
      }
      flush();
    },
    unmount() {
      flush();
      unmountNode(mounted);
    },
  };
}

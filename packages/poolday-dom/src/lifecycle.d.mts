/**
 * Deterministic lifecycle scopes, minimal reactive signals with cycle-guarded drain, and root mounting.
 * Cleanup is explicit and hierarchical: disposing a parent scope disposes every child scope,
 * store subscription, timer, animation frame, abort signal, and DOM listener owned inside it, while
 * disposing a child detaches it from its parent immediately so dynamic UI never leaks dead closures.
 */
export type Disposer = () => void;
/** Anything with a current value and change notifications: a `Signal`, or an app's own store. */
export type Readable<S> = {
    get(): S;
    subscribe(listener: () => void): Disposer;
};
/** True when two arrays, or two plain objects, hold the same entries (`Object.is` per entry). */
export declare function shallowEqual(a: unknown, b: unknown): boolean;
export type Scope = {
    readonly disposed: boolean;
    /** Lazily created AbortSignal aborted immediately when this scope begins disposing. */
    readonly signal: AbortSignal;
    /** Registers a cleanup callback that runs in LIFO order when the scope disposes. */
    onCleanup(fn: Disposer): Disposer;
    /** Attaches a DOM listener and removes it automatically when the scope disposes. */
    listen<K extends keyof HTMLElementEventMap>(target: EventTarget, type: K, listener: (event: HTMLElementEventMap[K]) => void, options?: boolean | AddEventListenerOptions): Disposer;
    listen(target: EventTarget, type: string, listener: EventListener, options?: boolean | AddEventListenerOptions): Disposer;
    /**
     * Subscribes to an external source (`(listener) => unsubscribe`) and unsubscribes on dispose.
     * The listener receives whatever the source passes: nothing, a value, or a typed change event.
     */
    subscribe<A extends unknown[]>(register: (listener: (...args: A) => void) => Disposer, listener: (...args: A) => void): Disposer;
    /**
     * Keeps existing DOM in step with one slice of a store. Calls `apply` once now with the selected
     * value, then again only when the selection changes, and stops when the scope disposes. Several
     * views can each bind the slice they show, so no central function has to remember them all.
     * `previous` is `undefined` on the first call. Pass `shallowEqual` when `select` builds a new
     * array or object each time.
     */
    bind<S, V>(source: Readable<S>, select: (state: S) => V, apply: (value: V, previous: V | undefined) => void, equals?: (a: V, b: V) => boolean): Disposer;
    /** Schedules a one-shot timeout cancelled on dispose and detached once it fires. */
    timeout(fn: () => void, ms: number): Disposer;
    /** Schedules a repeating interval cancelled automatically on dispose. */
    interval(fn: () => void, ms: number): Disposer;
    /** Schedules a one-shot animation frame cancelled on dispose and detached once it fires. */
    raf(fn: (timestamp: number) => void): Disposer;
    /** Creates a nested child scope that disposes on parent disposal and detaches on its own disposal. */
    child(): Scope;
    /** Disposes this scope and all its children. Safe to call more than once. */
    dispose(): void;
};
/** Creates a standalone cleanup scope. */
export declare function createScope(): Scope;
/** Coalesces signal notifications inside `fn` so subscribers run once per signal at the outermost exit. */
export declare function batch(fn: () => void): void;
export type Signal<T> = {
    get(): T;
    set(next: T | ((prev: T) => T)): void;
    subscribe(listener: (value: T) => void): Disposer;
};
/** Minimal observable value cell. Notifies subscribers on `Object.is` change via guarded drain. */
export declare function createSignal<T>(initial: T): Signal<T>;
export type Emitter<T> = {
    emit(event: T): void;
    subscribe(listener: (event: T) => void): Disposer;
};
/**
 * Typed event channel for changes that are not a single value: "row 7 changed", "message ended".
 * Every listener registered when `emit` starts is called, even if an earlier one throws; the first
 * error is rethrown afterwards.
 */
export declare function createEmitter<T = void>(): Emitter<T>;
export type MountHandle = {
    readonly unmount: () => void;
};
/**
 * Mounts an imperative view into `container`. Disposing the returned handle tears down the root
 * scope (and all nested scopes, listeners, and subscriptions) and clears `container` even if a disposer throws.
 */
export declare function mount(container: Element, build: (scope: Scope) => Node): MountHandle;

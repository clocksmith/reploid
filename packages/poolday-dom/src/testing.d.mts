import { type Scope } from './lifecycle.mjs';
export type RenderResult = {
    readonly container: HTMLElement;
    readonly unmount: () => void;
};
/** Mounts an imperative view into a detached div attached to `document.body` for DOM tests. */
export declare function render(build: (scope: Scope) => Node): RenderResult;
/** Unmounts every view rendered during a test. Call in `afterEach`. */
export declare function cleanup(): void;

export type EngineCapability = 'split' | 'signed' | 'memory' | 'pieces' | 'device' | 'teardown' | 'storage' | 'gpuNeeds'
  | 'modelStore' | 'modelCache' | 'modelFiles' | 'modelDirectory' | 'fileReaders' | 'modelSizes' | 'training';

export declare const ENGINE_CAPABILITIES: Readonly<Record<EngineCapability, readonly string[]>>;

export interface EngineDefinition {
  name: string;
  /** Loaders return engine modules. Views expose the baseline names and optional partition ownership for split and pieces. */
  capabilities: Partial<Record<EngineCapability, () => Promise<object>>>;
  wholeModel?: () => object;
  packageEntry?: () => string;
}

export interface Engine {
  readonly name: string;
  readonly capabilities: readonly (EngineCapability | 'whole-model')[];
  supports(id: EngineCapability | 'whole-model'): boolean;
  /** Rejects with code ENGINE_CAPABILITY_MISSING when the capability or a needed function is absent. */
  load(id: EngineCapability, needs?: readonly string[]): Promise<Readonly<Record<string, any>>>;
  wholeModel(): any;
  packageEntry(): string;
}

export declare function defineEngine(definition: EngineDefinition): Engine;

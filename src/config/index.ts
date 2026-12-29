import type {
  AssetContainerConfig,
  CollectionConfig,
  ComponentConfig,
  EntryTemplate,
  Schema,
  SingletonConfig,
  VestryConfig,
} from "./types.js";

export * from "./types.js";
export { fields } from "./fields.js";
export { applyTemplate, entryTemplate } from "./templates.js";

/** Refuses the keys of `T` that `Shape` does not have, as a literal's would be. */
type NoUnknownKeys<T, Shape> = {
  [K in keyof T]: { [P in Exclude<keyof T[K], keyof Shape>]: never };
};

/** `defineConfig` returns the collections it was given, not maybe some. */
type Given<Key extends string, T> = keyof T extends never
  ? unknown
  : Record<Key, T>;

/**
 * Identity helper that gives you editor completions for the config shape. It
 * keeps the type of each collection and singleton, for `vestrycms/astro`.
 */
export function defineConfig<
  C extends Record<string, CollectionConfig> = Record<never, never>,
  S extends Record<string, SingletonConfig> = Record<never, never>,
>(
  config: VestryConfig<
    C & NoUnknownKeys<C, CollectionConfig>,
    S & NoUnknownKeys<S, SingletonConfig>
  >,
): VestryConfig<C, S> & Given<"collections", C> & Given<"singletons", S> {
  return config as VestryConfig<C, S> &
    Given<"collections", C> &
    Given<"singletons", S>;
}

export function collection<
  S extends Schema,
  T extends Record<string, EntryTemplate> = Record<never, never>,
  K extends string = "template",
  D extends string = never,
>(config: CollectionConfig<S, T, K, D>): NoInfer<CollectionConfig<S, T, K, D>> {
  return config;
}

export function singleton<S extends Schema>(
  config: SingletonConfig<S>,
): NoInfer<SingletonConfig<S>> {
  return config;
}

export function component(config: ComponentConfig = {}): ComponentConfig {
  return config;
}

export function assetContainer(
  config: AssetContainerConfig,
): AssetContainerConfig {
  return config;
}

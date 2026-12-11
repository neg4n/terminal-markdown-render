// A value, such as a module, that is loaded the first time `load` is called. `loaded` gives it once that load has
// resolved, and undefined before. A load that fails is tried again on the next call.
export interface Lazy<Value> {
  load(): Promise<Value>;
  loaded(): Value | undefined;
}

export function lazy<Value>(start: () => Promise<Value>): Lazy<Value> {
  let value: Value | undefined;
  let loading: Promise<Value> | undefined;
  return {
    load() {
      loading ??= start().then(
        (result) => {
          value = result;
          return result;
        },
        (error: unknown) => {
          loading = undefined;
          throw error;
        },
      );
      return loading;
    },
    loaded: () => value,
  };
}

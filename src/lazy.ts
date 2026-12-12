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

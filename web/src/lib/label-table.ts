// Keys come from query parameters, log fields and server responses, including unknown values.
// A missing label must not resolve to an inherited property such as "constructor".
export function labelTable<T extends object>(entries: T): T {
  return Object.assign(Object.create(null), entries);
}

export function labelLookup(labels: Record<string, string>, empty = "—") {
  return (key: string | null | undefined) => key ? labels[key] ?? key : empty;
}

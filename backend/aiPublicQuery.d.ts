export const CLOUD_PROVIDERS: ReadonlySet<string>;
export const CLOUD_TASKS: ReadonlySet<string>;
export function selectPublicQuery(query: unknown, consent: unknown, privateNames?: readonly string[]): string;
export function selectLoopbackOrigin(value: string): string | null;

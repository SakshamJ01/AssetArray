export const productionApiOrigin: string;
export const productionWebOrigins: readonly string[];
export type StagingGateway = Readonly<{ webOrigin: string; apiOrigin: string }>;
export function readStagingGateway(web?: string, api?: string): StagingGateway | null;
export function googleOrigins(value?: string): readonly string[];

export const TAX_AVAILABILITY: {
  readonly status: "UNAVAILABLE";
  readonly code: "TAX_RULESET_REVIEW_REQUIRED";
  readonly message: string;
  readonly archivedMethodology: {
    readonly version: string;
    readonly financialYear: string;
    readonly effectiveFrom: string;
    readonly effectiveTo: string;
  };
};

export function isTaxAnalysis(task: unknown, query: unknown): boolean;

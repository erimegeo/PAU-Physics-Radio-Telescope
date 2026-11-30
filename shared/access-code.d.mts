/** Type declarations for `access-code.mjs`, imported by the TypeScript front end. */

export const MIN_CODE_LENGTH: number;
export function normalizeCode(text: string): string;
export function codeProblem(text: string): string | null;
export function credentialsFor(text: string): Promise<{ email: string; password: string }>;

export declare function normalizeColor(input: string): string | null;
/** Like `normalizeColor`, keeping `fallback` for colors that cannot be parsed. */
export declare const toHex: (input: string | undefined, fallback: string) => string;

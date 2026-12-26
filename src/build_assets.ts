// The standalone build replaces this module with Bun file-loader imports.
export const nativeFiles: Record<string, string> | null = null;
export const nativeHash = "source";
export const testBuild = true;
// Only the JS bundle flattens worker URLs relative to the main entrypoint.
// AOT and source runs preserve the original TypeScript module paths.
export const bundled = false;

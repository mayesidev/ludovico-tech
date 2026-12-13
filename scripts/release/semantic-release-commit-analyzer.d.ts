declare module "@semantic-release/commit-analyzer" {
  type ReleaseType = "major" | "minor" | "patch" | null;

  interface AnalyzeContext {
    commits: { message: string }[];
    cwd?: string;
    logger: { log: (...arguments_: unknown[]) => void };
  }

  interface AnalyzeOptions {
    config?: string;
    preset?: string;
    releaseRules?: Record<string, unknown>[];
  }

  export const analyzeCommits: (
    options: AnalyzeOptions,
    context: AnalyzeContext,
  ) => Promise<ReleaseType>;
}

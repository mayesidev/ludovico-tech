declare module "@semantic-release/release-notes-generator" {
  interface GenerateNotesContext {
    commits: { hash: string; message: string }[];
    cwd?: string;
    lastRelease: { gitHead: string; gitTag?: string };
    nextRelease: { gitHead: string; gitTag?: string; version: string };
    options: { repositoryUrl: string };
  }

  interface GenerateNotesOptions {
    config?: string;
    preset?: string;
  }

  export const generateNotes: (
    options: GenerateNotesOptions,
    context: GenerateNotesContext,
  ) => Promise<string>;
}

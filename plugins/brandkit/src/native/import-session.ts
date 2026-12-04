/**
 * Owns the draft of an import (an unattached catalog file holding the ZIP) across source
 * changes, modal closure and late responses: a replaced or abandoned draft is deleted, so
 * previews never leave files behind. Ported from Zoer's frontend/src/plugins/brandkit/import-session.ts.
 */
export class ImportSession {
  private generation = 0;
  private active = false;
  private fileId: string | null = null;
  constructor(private readonly discard: (fileId: string) => Promise<unknown>) {}
  async begin() {
    const token = ++this.generation;
    this.active = true;
    const previous = this.fileId; this.fileId = null;
    if (previous) await this.discard(previous);
    return token;
  }
  get token() { return this.generation; }
  get draft() { return this.fileId; }
  /** Adopts a draft for `token`, or discards it when the session moved on meanwhile. */
  async accept(token: number, fileId: string) {
    if (!this.active || token !== this.generation) { await this.discard(fileId); return false; }
    const previous = this.fileId;
    if (previous && previous !== fileId) await this.discard(previous);
    // Closing may have happened while releasing the previous draft.
    if (!this.active || token !== this.generation) { await this.discard(fileId); return false; }
    this.fileId = fileId;
    return true;
  }
  async close() {
    this.active = false; ++this.generation;
    const previous = this.fileId; this.fileId = null;
    if (previous) await this.discard(previous);
  }
  /** After a successful import: the draft is deleted too, since its brands now have their own files. */
  async finish() {
    const previous = this.fileId;
    this.fileId = null; this.active = false; ++this.generation;
    if (previous) await this.discard(previous);
  }
}

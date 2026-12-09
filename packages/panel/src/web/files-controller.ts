import type { FilesAnswer } from "./contract.js";
import type { UploadOutcome } from "./api.js";
import { bytes } from "./format.js";
import { format as fmt, type Strings } from "./i18n.js";

/**
 * What the Files pane does when somebody acts, apart from the DOM.
 *
 * Which message an upload's outcome earns, whether a file is worth sending at
 * all, and the rule that an old answer never overwrites a newer one are
 * decisions; they live here so each branch is a test and `main.ts` only wires.
 */

/** The part of the page's state this reads and writes. */
export interface FilesState {
  files: FilesAnswer | null;
  filesFailed: boolean;
  filesArea: string;
  filesUploading: boolean;
  token: string | null;
}

/** What to do with the file somebody picked, before anything is sent. */
export type UploadPlan =
  | { readonly action: "pick_first" }
  | { readonly action: "too_large"; readonly max: number }
  | { readonly action: "send" };

/**
 * Whether to send: nothing chosen is a reminder, a file over the cap is refused
 * here (the server enforces it too, but a large upload that would only be
 * refused after it was sent is a waste), anything else goes. The cap is unknown
 * until the listing has been read, and then the server is left to say.
 */
export function planUpload(area: string, file: { readonly size: number } | undefined, maxBytes: number | undefined): UploadPlan {
  if (area === "" || file === undefined) return { action: "pick_first" };
  if (maxBytes !== undefined && file.size > maxBytes) return { action: "too_large", max: maxBytes };
  return { action: "send" };
}

type RefusalKey = "filesStoreFull" | "filesEmptyFile" | "filesUnknownArea" | "filesUploadFailed" | "filesTooLarge" | "filesUploadUnclear";

/** The dictionary key for each reason the server (or the page) gives for an upload that did not go through; anything else is a plain failure. */
export function refusalKey(error: string): RefusalKey {
  switch (error) {
    case "store_full":
      return "filesStoreFull";
    case "empty_file":
      return "filesEmptyFile";
    case "unknown_area":
      return "filesUnknownArea";
    case "file_too_large":
      return "filesTooLarge";
    case "bad_response":
      return "filesUploadUnclear";
    default:
      return "filesUploadFailed";
  }
}

/** The words for an upload's outcome, in the reader's language. */
export function uploadMessage(t: Strings, outcome: UploadOutcome, maxBytes: number | undefined): string {
  if (outcome.ok) return fmt(t.filesUploaded, { a: outcome.file.name });
  return fmt(t[refusalKey(outcome.error)], { max: bytes(maxBytes ?? 0) });
}

export interface FilesDeps {
  readonly state: FilesState;
  readonly t: () => Strings;
  readonly load: () => Promise<FilesAnswer | null>;
  readonly upload: (area: string, file: File, token: string | null) => Promise<UploadOutcome>;
  readonly remove: (area: string, kind: "stored" | "upload", ref: string, token: string | null) => Promise<boolean>;
  readonly confirm: (question: string) => boolean;
  readonly toast: (message: string) => void;
  /** Redraws what the state shows: the pane if it is open, and the sidebar's count. */
  readonly redraw: () => void;
}

export interface FilesController {
  /** Reads the listing again. A late or superseded answer is dropped. */
  refresh(): Promise<void>;
  /** Forgets everything, as on sign-out, and drops any answer still on its way. */
  reset(): void;
  upload(area: string, file: File | undefined): Promise<void>;
  remove(area: string, kind: "stored" | "upload", ref: string, name: string): Promise<void>;
}

export function createFilesController(deps: FilesDeps): FilesController {
  const { state } = deps;
  // Each refresh takes a number; only the newest still counts when its answer
  // arrives, and a reset takes one too so nothing read before it can land after.
  let generation = 0;
  // Bumped by reset: an action begun in an earlier session must not report or refresh in the next.
  let session = 0;

  const refresh = async (): Promise<void> => {
    const mine = ++generation;
    const answer = await deps.load();
    if (mine !== generation) return;
    state.files = answer;
    state.filesFailed = answer === null;
    deps.redraw();
  };

  return {
    refresh,

    reset() {
      generation += 1;
      session += 1;
      state.files = null;
      state.filesFailed = false;
      state.filesUploading = false;
    },

    async upload(area, file) {
      const t = deps.t();
      const plan = planUpload(area, file, state.files?.maxBytes);
      if (plan.action === "pick_first") {
        deps.toast(t.filesPickFirst);
        return;
      }
      if (plan.action === "too_large") {
        deps.toast(fmt(t.filesTooLarge, { max: bytes(plan.max) }));
        return;
      }
      const began = session;
      state.filesArea = area;
      state.filesUploading = true;
      deps.redraw();
      let outcome: UploadOutcome;
      try {
        outcome = await deps.upload(area, file as File, state.token);
      } catch {
        outcome = { ok: false, error: "network" };
      } finally {
        // Whatever happened, the form is usable again (unless a sign-out already reset it).
        if (began === session) state.filesUploading = false;
      }
      if (began !== session) return;
      deps.toast(uploadMessage(t, outcome, state.files?.maxBytes));
      await refresh();
    },

    async remove(area, kind, ref, name) {
      const t = deps.t();
      if (!deps.confirm(fmt(t.filesDeleteConfirm, { a: name }))) return;
      const began = session;
      const removed = await deps.remove(area, kind, ref, state.token);
      if (began !== session) return;
      deps.toast(removed ? t.filesDeleted : t.filesDeleteFailed);
      await refresh();
    },
  };
}

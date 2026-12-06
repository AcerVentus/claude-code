// Shared handles to the long-lived parts of the interface.
export const app = {
  viewer: null,
  viewerEl: null,
  linkService: null,
  /** Resolves when the viewer has finished (re)loading the current bytes. */
  ready: Promise.resolve(),
  /** The proxy of the document as last opened/saved, for signature checks. */
  signatures: [],
};

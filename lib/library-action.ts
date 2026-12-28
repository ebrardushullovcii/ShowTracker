export type LibraryAction = "loading" | "add" | "tracked";

/**
 * What the library button of a title offers. Until the server has said whether
 * the title is tracked it offers nothing: "add" would be a guess, and a wrong
 * one for every title in the library. A change just made here counts at once.
 */
export function libraryAction(state: {
  trackingLoaded: boolean;
  inLibrary: boolean;
  optimisticInLibrary: boolean | null;
}): LibraryAction {
  if (state.optimisticInLibrary === null && !state.trackingLoaded) return "loading";
  return (state.optimisticInLibrary ?? state.inLibrary) ? "tracked" : "add";
}

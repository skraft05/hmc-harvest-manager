/** Pieces of the main Harvest Manager bundle handed over at install time. */
export const D = {
  useStore: null,
  PageHeader: null,
  DocViewer: null,
  printHtml: null,
  newGrower: null,
}

export function setDeps(deps) {
  Object.assign(D, deps)
}

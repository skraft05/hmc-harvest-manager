/** Pieces of the main Harvest Manager bundle handed over at install time. */
export const D = {
  useStore: null,
  PageHeader: null,
  DocViewer: null,
  printHtml: null,
  newGrower: null,
  /** HMC load math from the main window (the Load audit's calculateLoad). */
  calculateLoad: null,
  tranchePrice: null,
}

export function setDeps(deps) {
  Object.assign(D, deps)
}

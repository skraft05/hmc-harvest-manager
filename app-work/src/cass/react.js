export let R = null
export let h = null
export let Fragment = null

export function setReact(react) {
  R = react
  h = react.createElement
  Fragment = react.Fragment
}

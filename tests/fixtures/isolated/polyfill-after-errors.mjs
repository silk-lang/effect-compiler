// A module that only makes error classes runs before one that patches a global. Effect itself loads later.
import { NotFound } from "./_not-found.mjs"
import "./_polyfill.mjs"
import { Array as Arr } from "effect"
console.log(new NotFound({ id: 1 }).id, "effect saw the patched global:", Arr.Array === globalThis.Array)

// Errors without stack traces are the same in every other way, and nothing else loses its trace.
import { Cause, Data, Effect, Equal, Schema } from "effect"
import { inspect } from "node:util"
import { Decoded, Extended, Plain, Tagged } from "./_errors.mjs"
const compiled = import.meta.url.includes(".silk-cache")
const isTraced = (error) => error.stack.includes("\n    at ")
class Child extends Tagged { constructor(id) { super({ id, cause: "why" }); this.target = new.target.name } }
const makers = [() => new Tagged({ message: "two\nlines", id: 1 }), () => new Plain({ code: 2 }), () => new Child(3), () => new Decoded({ id: 4 }), () => new Extended({ id: 5, more: "" }), () => Schema.decodeUnknownSync(Decoded)({ _tag: "Decoded", id: 6 })]
for (const make of makers) {
  const error = make(), levels = []
  for (let at = error; at; at = Object.getPrototypeOf(at)) if (Object.hasOwn(at, "constructor")) levels.push(at.constructor.name)
  console.log(levels, Reflect.ownKeys(error), error.stack.split("\n    at ")[0], JSON.stringify(error), Equal.equals(error, make()), structuredClone(error).message)
  console.log(isTraced(error) !== compiled, Data.Error.isPrototypeOf(error.constructor), error.constructor.length)
  console.log(Effect.runSync(Effect.gen(function*() { return yield* error }).pipe(Effect.catchTag("Tagged", () => Effect.succeed("caught")), Effect.catch((e) => Effect.succeed(e === error)))))
}
console.log(inspect(new Extended({ id: 5, more: "" })).replace(/\n    at .*/g, "").replace(/\s+/g, " ").replace(/[[\]]/g, ""), Cause.pretty(Cause.fail(new Plain({ code: 7 }))).split("\n")[0])
const limits = []
const thrown = (make) => { try { return make() } catch (error) { return error } }
const failing = { get message() { limits.push(Error.stackTraceLimit, isTraced(new Error())); throw new Error("getter") } }
const text = { message: { toString() { limits.push(Error.stackTraceLimit); return "text" } } }
console.log(isTraced(thrown(() => new Tagged(failing))), isTraced(thrown(() => new Decoded({ id: 0 }))), new Tagged(text).message.toString(), limits, isTraced(new Data.Error()), isTraced(new Cause.NoSuchElementError("")))
for (const limit of [0, 3, undefined]) {
  Error.stackTraceLimit = limit
  console.log(new Tagged({ id: 8 }).id, Error.stackTraceLimit)
}
delete Error.stackTraceLimit
console.log(new Tagged({ id: 9 }).id, "stackTraceLimit" in Error)
Object.defineProperty(Error, "stackTraceLimit", { value: 10, configurable: true })
console.log(new Tagged({ id: 10 }).id, Error.stackTraceLimit)

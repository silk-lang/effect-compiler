// The value of a pipeline may come from anywhere. It is evaluated, asked for its `pipe` and piped in the same order.
import { Effect, Option, pipe } from "effect"
const log = []
const l = (s, v) => { log.push(s); return v }
function by(self) { log.push(typeof this); return self }
const run = (x, pipe$1 = 1) => {
  const Effect$ = Effect.succeed, self = 5
  return x.pipe(Effect.map(l("map", (n) => n + self + pipe$1)), by, Effect.andThen(l("then", Effect$(self))), Effect.withSpan("a"))
}
const show = (f) => {
  try {
    const v = f()
    log.push(Effect.isEffect(v) ? JSON.stringify(Effect.runSyncExit(v)) : v)
  } catch (e) { log.push(e.constructor.name) }
  console.log(log.splice(0).join(" "))
}
const real = Effect.succeed(1)
const own = { pipe(...fs) { return [this === own, fs.length].join() } }
const getter = { get pipe() { log.push("get"); return own.pipe } }
const proxy = new Proxy(real, { get(o, k) { if (k === "pipe") log.push("get"); return Reflect.get(o, k) } })
for (const x of [real, Effect.fail("no"), Option.some(1), own, getter, proxy, null, undefined, {}]) show(() => run(x))
// `catchTags` asks whether its first argument is an effect. These have the same `pipe` without being one.
const caught = (x) => x.pipe(Effect.catchTags({ A: () => Effect.succeed("caught") }))
for (const x of [Effect.fail({ _tag: "A" }), Option.some(1), { pipe: real.pipe }]) show(() => typeof caught(x))
// The value and the arguments run the same pipeline.
const nest = (n, x) => n === 0 ? x : nest(n - 1, x).pipe(Effect.map((m) => m + n), Effect.zip(nest(n - 1, x)))
show(() => nest(3, real))
show(() => ((o) => o.pipe(Option.map((n) => n + 1), Option.getOrNull))(Option.some(1)))
class Late { field = this.make().pipe(Effect.map((n) => n * 2), Effect.asVoid); make() { return l("make", real) } }
show(() => new Late().field)
// A step function evaluates the stages before the yield once.
show(() => Effect.gen(function*() {
  return yield* pipe(real, Effect.map(l("once", (n) => n + 1)), l("kept", (self) => self), Effect.as(yield* Effect.succeed(7)))
}))

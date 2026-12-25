// Generators that read names too early: the constant their own expression initialises, one of a `switch` clause
// that did not run, one further down in the module.
import { Effect, Fiber } from "effect"
const start = () => {
  const fiber = Effect.runFork(Effect.gen(function*() {
    yield* Effect.sleep(1)
    return typeof fiber.id
  }))
  return fiber
}
console.log(JSON.stringify(await Effect.runPromiseExit(Fiber.join(start()))))
const i = 5
console.log(String(Effect.runSyncExit(Effect.gen(function*() {
  switch (6) { default: let i; break; case (yield* Effect.succeed(1)) + i: return "the outer i" }
}))))
const save = Effect.sync(() => { console.log("must not run"); return 1 })
console.log(String(Effect.runSyncExit(Effect.gen(function*() { return [Effect.succeed(LATER), yield* save] }))))
console.log(String(Effect.runSyncExit(Effect.gen(function*() { total += yield* save; let total = 0; return total }))))
const LATER = 5

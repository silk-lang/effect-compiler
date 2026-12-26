# Effect compiler design

An ahead-of-time optimiser for programs that use the [`effect`](https://effect.website) library,
written in Silk. It reads JavaScript and TypeScript modules and writes JavaScript that behaves the
same and does less work at run time. Code it cannot prove safe to change is copied unchanged.

## Pipeline

```
source -> syntax.parser -> sema.scope -> sema.api -> passes.* -> emit.printer -> JavaScript + source map
```

| Layer | Modules | Role |
| --- | --- | --- |
| `base` | `util` | Allocation wrappers that abort on out-of-memory |
| `syntax` | `lexer`, `trivia`, `ident`, `ast`, `parser` | Lossless, immutable tree. Erasable TypeScript is one `Erase` leaf |
| `sema` | `scope`, `members`, `api`, `values`, `build_time` | Name resolution, captures, facts about effect's API, what an expression can do or be, which conditions bundlers decide |
| `emit` | `rewrite`, `printer`, `sourcemap` | Fragments and where they go. Copies source verbatim, applying them |
| `passes` | `cx`, `gen/*`, `inline`, `match_`, `option`, `hoist`, `fuse*`, `pipe`, `pipe_shared`, `untraced`, `strip`, `ts/*` | Register fragments in `Rewrites`; never edit the tree |
| `runtime` | `helper` | Text of the JavaScript modules that output imports: `$fx`, and `untraced` for error classes |
| | `specifiers`, `opt_out`, `compile` | File names and import paths, the opt-out comment, one file from source to output |
| `driver` | `paths`, `failure`, `discover`, `output`, `cache`, `project`, `report`, `unit`, `pool`, `session` | Files, threads, caching. `project` decides version, options and place of the helper for each directory |
| | `main`, `e2e` | Command line, end-to-end tests |

Imports point only upwards in this table: a layer uses those above it. Silk rejects cycles.

## Rewrites

- A pass claims a node with `cx.rw.replace(node, prec, frag)`. The first claim wins.
- A fragment refers to original nodes with `frag.expr(id, minPrec)`. Rewrites inside them still apply,
  so passes compose without ordering their output. Never copy source text of an expression by hand.
- `prec` is the binding strength of the text produced. Parentheses follow from it and from the position, so an argument
  or the condition of an `if` gets none.
- Module-level declarations go to `cx.rw.tail` and are only `function` declarations or `var x`.
  Both exist before the module body runs, which import cycles depend on. The one statement added elsewhere is
  described under F8.
- Source maps mark a declaration at the end that holds no source, such as a shared pipe function, as text without an
  origin. Coverage tools would report any place given to it as code that no test runs.
- Names come from `cx.fresh(base)`. Generated code refers to the helper as `$fx` in text written with `frag.code`, and
  sets `cx.rw.needsHelper`. Text from the source goes through `frag.str`. A file that uses the name `$fx` itself gets
  another name for the import.
- Generated code uses a global name only where the file does not bind or assign it (`isGlobalFree`). Otherwise the
  rewrite is skipped, or `void 0` stands for `undefined`.
- A named class has two bindings. Inside the class its name means the inner one, which exists before static fields
  and blocks run; the outer one exists after the declaration. At module level both count as one when nothing assigns to
  either and the class runs no static code.

## What "behaves the same" means

Preserved: results, failures and full causes, order of user code and side effects, finalizers,
interruption, services and references, spans, re-running and sharing effect values, module
initialisation order, and with default options the exact places where fibers yield to each other.

May change: text of JavaScript stack frames, see F8, `toString`/`inspect` output of
an effect, how often a custom `Scheduler.shouldYield` or `Tracer.context` hook is called, code whose
property getters interrupt the fiber evaluating them, and when a library call throws that is given values its
types forbid, or in a pipeline whether it does.

Rewrites that move yield points are correct in every other respect and run only with `--relaxed-scheduling`,
see "Fusion".

## Generators

`Effect.gen`, `Effect.fnUntraced` and `Effect.fn` bodies become, in order of preference:

1. **Frame** (`passes.gen.frame`): a static step function `switch`ing over `this.pc`, locals in slots of a
   shared frame class. All generators share one hidden class, so the run loop stays monomorphic.
2. **Lifted generator** (`passes.gen.lift`): the generator moves to module level with its captures as
   parameters, run by the same driver, `yield*` becoming `yield`. Used when a yield sits inside `try` or
   another construct a frame does not support.
3. Unchanged.

A generator that breaks L1, L2 or L6, uses a `#private` name or stands in a TypeScript namespace is compiled where it is. Its
step is a closure created with the frame, or once per definition for `Effect.fn` and `Effect.fnUntraced`, and nothing
captured goes into slots. If no frame is possible there, an `Effect.gen` without parameters runs on the driver in place
and the others stay unchanged.

Rules for moving a body to module level (L) and building a frame (F):

- **L1** a captured binding is never assigned after its declaration.
- **L2** its declaration ends before the generator starts. A `const` that is being initialised by the
  expression containing the generator does not qualify.
- **L3** no `#private`. A body with `super`, `new.target`, `arguments`, a reference to the generator by its own name or a
  parameter default that may run code is not compiled at all, nor is any file with a direct `eval`.
- **L4** module-level names are referenced directly, never passed: imports are live.
- **L5** `this` is `undefined` in `Effect.gen`, read from the options object at run time in its `self` form,
  and the receiver of the call for `fn` and `fnUntraced`.
- **L6** code with an `import()` or `require()` does not leave a branch that a bundler may drop, as with `process.env.DEV`
  defined to a constant. esbuild and Bun look for the module before they remove unused functions, so one that is only
  there in development would break the build. Neither does a body with such a branch inside if it captures a constant
  that bundlers may inline, as `const isDev = process.env.DEV === "1"`, which would become a parameter.
  `sema.build_time` decides which conditions those are: environment variables, `import.meta`, undeclared globals,
  `feature()` of `bun:bundle`, imported names, and constants made from them. Values that no bundler replaces are not, such
  as `process.argv` or the result of `performance.now()`.
- **F1** no yield inside `try` or in the scope of `using`.
- **F2** `for...of` closes its iterator on `break`, `return`, an outer `continue` and a throw in the body, but
  never when a yielded effect fails or is interrupted.
- **F3** destructured and default parameters are evaluated in the first step. The library does it one operation
  earlier, before a point where the fiber can yield, which the README lists.
- **F4** locals are initialised before use.
- **F5** a local used by a nested function is reloaded into a `const` of its original name in the block that
  creates the function, so nested code, including nested sites, always reads the original name. If such a
  local is assigned after its declaration, use a lifted generator.
- **F6** operands and assignment targets evaluated before a yield are saved before it. Saved methods are called with
  `$fx.apply`, since `method.call` reads a property that a proxy can notice, and saved computed keys go through `$fx.key`.
  A slot that held a saved operand or the state of a loop is emptied at the first yield after its last use.
- **F7** the step's `this` is the frame, so user `this` is read from a slot.
- **F8** steps and lifted generators are named after the user's function, for stack traces. The function is `load$1`, as
  `load` is mostly taken, and `var steps$2 = /* @__PURE__ */ $fx.named(load$1)` after the import of the helper takes the
  suffix off its `name`. Nothing depends on that statement: steps that an import cycle calls earlier only lack the
  name, and as nobody reads the variable, bundlers can still drop unused steps. Source maps list the same names,
  for bundles that rename functions. Engines ignore `name` for the `next` frame of a generator, and Bun for the
  generator's own frame.

  The step of a generator compiled in place has the user's name directly, unless the body uses it or it is a reserved
  word. Then traces show `load$1`.

  Measured and left out: creating each step on first use as a method `{ load(v) { ... } }.load`. It also names generator
  frames on Bun, but creating an effect takes 8% longer there. Also left out: the statement at the end of the module.
  Rollup would then see the value of a `const` above it in more places, but effects that run while the module loads
  would have no names.

- **F9** an operand or result that ends in a call is stored in the step's argument before it is returned, as in
  `v = f(x); this.pc = 2; return v`. Bun would make it a tail call and lose the user's line from the trace.
- **F10** no yield depends on a condition as in L6, nor follows a `return` that does. The branch would become a `case`,
  which esbuild and Bun keep. If a branch without a yield does, the body has no constant that bundlers may inline, since
  they could not see it in a slot. This is only about branches that use a module, by `import()`, `require()` or a name
  from another module than the library. A lifted generator has the branches of the source.

An operand not proven to be an effect goes through `$fx.y(x)`, which handles every iterable.

## Runtime helper

- `$fx.f4`, `$fx.f12` and `$fx.gen` return effects that are never written. Every run makes a frame of its own from the
  initial values, so an effect can be frozen, run again or run twice at once, and what a run stored can be collected when
  it ends. Slots with initial values may be written by a step. The array that holds more than four initial values is
  shared by the runs and must not be.
- In an import cycle the exports can be used before the module has run. They are function declarations, or `var`s that
  are only used after one of those ran, and the first call makes all state inside `load()`.
- The import of the helper follows the first import of `effect` or `effect/Effect` that is left after types are erased.
  Anywhere earlier it could load effect before a polyfill.
- Frame classes are called `Object`, because V8 then prints `at loadUser` and not `at Frame.loadUser`.

## Errors without stack traces

With `--untraced-errors`, `passes.untraced` puts `untraced(...)` around every call that makes an error class, and
around `Data.Error` behind `extends`. It changes the call and not the class, so classes in other files, mixins and
`.extend` need no rule of their own.

`super()` looks up the constructor to call as the prototype of the running one. Every error class of the library
is a new class whose prototype is `Data.Error`, and the helper replaces that by `UntracedError`, a copy of its
constructor that sets `Error.stackTraceLimit` to 0 around the native constructor. The obvious alternative,
a subclass around `super()`, costs the same but adds a prototype level to all instances and runs schema checks,
defaults and getters with the limit at 0, so what they throw would have no trace.

- **E1** nothing but the native constructor runs while the limit is 0. The message is converted to a string before. So no
  other error loses its trace, and neither nested nor asynchronous code can see the 0.
- **E2** as in effect, a limit that is frozen, or becomes so later, is left alone. So is one that is missing or no number.
- **E3** `Data.Error` itself is shared with the library and never changed. A class that extends it directly extends
  `UntracedError`, whose own prototype object is the one additional level. Anywhere but behind `extends` the name
  stays, since code could compare it.
- **E4** the copy is compared with `Data.Error` once, when the first class is made. If they differ, `Data.Error` is used.
- **E5** `UntracedError` calls `Reflect.construct` and returns the result. With `super()` to the native constructor
  creating an error took 1.6 times as long on node, and with a plain function instead of a class 4 times.
- **E6** without frames Bun gives an error no `stack` at all. The helper then defines an accessor that makes the first
  line when it is read, as node does.
- **E7** `untraced` is a module of its own and not part of `$fx`. Files that only make error classes often import nothing
  but `effect/Data`. With `$fx` they would load `effect/Effect`, possibly before a polyfill that another module imports
  later, and put it into bundles. The module imports only `effect/Data`, has no statement to run and is imported after
  all other imports of the file, one of which has loaded `effect/Data` by then.
- **E8** bundlers drop at least the unused classes that they dropped before. The call around the name `Data.Error`, which
  was no call, is marked `/* @__PURE__ */`. Around a call that the source marks, the comment then covers only
  `untraced`, so it is repeated for the inner call.

## Schemas

A schema built from constants inside a function is built once, but only where it goes straight to a parser of the
library, as in `Schema.decodeUnknownEffect(Schema.Struct({ ... }))(input)`. The library tells schemas apart by
identity, for example to name the definitions of a JSON Schema, so one that is returned or stored stays as it is.

## Callbacks

A function passed by reference is read once where the original expression read it and called with one argument
and the receiver the library gives it.

- `flow`, `Option` and `Result` call their functions without a receiver, so one read from a value is printed as
  `(0, x.f)(v)`, never `x.f(v)`.
- `pipe` calls each stage with its array of arguments as `this`. A stage is applied directly only if it is a library
  function or a function of the file that does not use `this`. Every other stage stays in the pipe. A file that assigns to
  a property named `pipe`, `check`, `annotate` or `annotateKey` keeps all its method pipelines.
- A destructured parameter is replaced by property reads only if each property is read once, in the order of the
  pattern, in any case and before anything noticeable. Otherwise the arrow function stays and is called on the spot.
- Handlers and fallbacks that read a property are evaluated before the first test.

## Pipelines

`passes.pipe` turns `x.pipe(Effect.map(f), Effect.as(1))` into `Effect.as(Effect.map(x, f), 1)`. That moves arguments past
the stages before them, and is only right if `x` is known to come from the library. Where one of the two fails, a
function at the end of the module does the same (`pipe_shared`). Pipelines with the same stages share one:

```js
pipe$1(self$2 = find(id), self$2.pipe, f, Db, db)

var self$2
function pipe$1(self, pipe, a, b, c) { self$2 = void 0; return pipe === Effect.void.pipe
  ? Effect.provideService(Effect.map(self, a), b, c)
  : Reflect.apply(pipe, self, [Effect.map(a), Effect.provideService(b, c)]) }
```

- **P1** the value, its `pipe` and all arguments are evaluated once, where they were and in the same order. So `null`,
  getters, proxies and arguments that throw behave as before. The holder is read right after it is written, so
  arguments and getters that run other pipelines cannot disturb it. If the value is known, there is no holder and no check.
- **P2** `pipe` is compared with that of a value every supported version exports: `Effect.void`, `Option.void`, `Result.void`
  or `Stream.empty`. All of these only apply the stages in turn. The first stage that calls the library says which to
  use, by the kind of value it takes. If that is another than its module's, as for `Stream.unwrap` and `Effect.fromOption`,
  the pipeline stays as it is (`takesOther`). So does one on a function or class written in place, which the holder would
  give a name. Any other `pipe` gets the closures it would have got. If other code replaces `pipe` on the library's
  prototype, both sides of the comparison are the replacement, and it is not called. The public API has no way to tell.
- **P3** a function such as `catchTag` asks whether its first argument is an effect to tell its two forms apart. If it
  is the first stage, the function asks the same first, with `isEffect` or `isStream`. After another stage the kind of
  the value is known. Functions that look at a later argument are passed as they are written.
- **P4** functions of the user are passed and stay in a `pipe`, since they can use `this`. So do the calls that record where
  they are written, such as `withSpan`, which are evaluated there and applied by the function. The `pipe` for a stage that
  stays is looked up on the value before it. So the stage before stays too if it can return what a callback or an argument
  gave it, which may have a `pipe` of its own: `Option.flatMap`, `Effect.flatMapEager` and others (`returnsGiven`).
- **P5** only names that are imports are written into a function, since it is outside of all others. Its parameters avoid
  those names.
- **P6** code that runs once stays as it is, and so does a pipeline whose first stage would stay, or with nothing to gain but
  one stage without arguments. `Layer`, `Schema`, `Config`, `HttpClientRequest` and other modules have no check.
- **P7** a pipeline with a `yield*` of a compiled generator in its arguments belongs to the frame, which has split it. A
  stage that a frame has stored is applied as it is.

Measured and left out:

- a check for a single `Effect.asVoid` and for pipelines whose first stage stays, which were no faster on one of the
  engines;
- `Reflect.apply(pipe, value, [f])` for the stages that stay, which would allow any stage before them. On Bun it was
  slower than the original.

Fusing the stages of a checked pipeline is left out too: the closures for the other case would need the callbacks as they
were, so both forms would have to be printed at each place.

## Fusion

`passes.fuse` does the work of several operations of the run loop in one:

- Adjacent `map`, `as`, `asVoid`, and `tap`, `flatMap` or `andThen` with an `Effect.sync` or `Effect.succeed`
  written in place share one callback (`fuse_step`, `fuse_chain`). So does an `Effect.sync` or `Effect.succeed` they start from.
  Of single stages only `tap` is changed.
- `Effect.all` of one to four effects in an array or object literal, without options, runs from a step function
  on a frame (`fuse_all`).
- Adjacent `provideService` become one `$fx.provide`.

Rules for sharing a callback:

- **S1** the run loop looks for an interrupt between two stages, and a callback can interrupt its own fiber. So at
  most one of the callbacks contains a call of unknown code, `new`, an assignment or the like.
- **S2** the value of `as` and `succeed` is evaluated once, when the effect is made, in the order written.
- **S3** a callback is taken apart only if it is an arrow function whose parameter is a plain name. It gets a block
  of its own, so callbacks do not see each other's names. Blocks that `return` can only come last, and
  those with a `var` or a function declaration are left alone. So are those that return a function or class written in
  place, which a variable would give a name.
- **S4** a function given by name is called only if it is a function of this file or of the library.
- **S5** an effect that was no `Exit` does not become one, since the library starts fibers only for the others.
- **S6** an expression that contains a `yield*` of the generator around it is left alone, because it was split.

The stages of a run go into one of them, the host. The others are erased, or for data-first calls replaced by their
first argument, and the pipe pass prints what remains.

Measured and left out, because the gain was within the noise: a single `flatMap` or `andThen` to `map`. `Effect.when` to
a conditional was slower with many call sites. Not sound: `provide(Layer.succeed(K, v))` to `provideService`, as
other modules can read `Layer.CurrentMemoMap` from the context.

## Never done

Hoisting or merging Layers (memoised by identity), replacing `Effect.fn` with `fnUntraced`, evaluating
`succeed(x).map(f)` early, fusing `map` into `matchCause` or `catch` over `mapError`, collapsing `forEach`
into one loop, dropping or adding parameters of callbacks whose `length` effect reads.

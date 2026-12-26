# effect-compiler

An ahead-of-time compiler for projects that use version 4 of the npm library
[`effect`](https://effect.website). It reads the JavaScript and TypeScript modules of a directory and
writes JavaScript modules that behave the same with less work at run time. It is written in
[Silk](https://github.com/silk-lang/silk), and building it needs a `silk` compiler on the `PATH`.

It does three things:

- Compiles the generators given to `Effect.gen`, `Effect.fn` and `Effect.fnUntraced` to step functions,
  and simplifies other uses of the library (`pipe`, `Match`, `Option`, constant schemas) where that is safe.
- Removes TypeScript types, so no other compiler is needed to run the output.
- Copies everything else byte for byte, comments and formatting included.

`DESIGN.md` describes how it works and the rules each rewrite follows.

## Use

```sh
silk build -O2
.silk-cache/out/effect-compiler src --out-dir dist
```

Every `.ts`, `.mts`, `.cts`, `.tsx`, `.js`, `.mjs` and `.jsx` file below `src` is written to the same place
below `dist`. Dot files, `node_modules`, the output directory and symbolic links are skipped, and
declaration files are not compiled. The output directory may be inside the source directory, but may not
be or contain it.

| Source | Output | |
| --- | --- | --- |
| `.ts`, `.mts`, `.cts` | `.js`, `.mjs`, `.cjs` | |
| `.tsx` | `.jsx` | JSX is kept, as with `"jsx": "preserve"` |
| `.js`, `.mjs`, `.jsx` | unchanged | |

Relative imports of TypeScript files are renamed to match, with the rules of TypeScript's
`rewriteRelativeImportExtensions`: `./a.ts` becomes `./a.js`, while `./a` and `./a.js` stay. Computed `import()`
specifiers in TypeScript files are renamed when they run.

Output that needs it imports `_effect-runtime.mjs`. It is written at the top of the output directory, or, for a
package below the source directory that has its own `effect` in `node_modules`, at the top of that package's output.
With `--untraced-errors`, files that make error classes import a second small module, `_effect-untraced.mjs`, from the
same place. Packages that share one copy of effect share one helper, and their files refer to each other, so ship the
output directory as a whole. Compile a package on its own to publish it.

| Option | |
| --- | --- |
| `-o`, `--out-dir DIR` | Output directory, `dist` by default |
| `--source-map` | Write a version 3 source map beside each output, the helper included |
| `--copy` | Also copy files that are not compiled |
| `--copy-unparsed` | Copy JavaScript files with syntax errors instead of failing. TypeScript always fails |
| `--relaxed-scheduling` | Also combine operations, which moves the points where long-running fibers yield to each other |
| `--untraced-errors` | Create typed errors without stack traces, see [below](#errors-without-stack-traces) |
| `--explain` | Print each rewrite, each rejected one with the reason, and totals |
| `-c`, `--check` | Compile without writing anything |
| `-j`, `--jobs N` | Worker threads, one per core by default |
| `--verbatim-imports` | Keep every import not marked `type`, as `verbatimModuleSyntax` does |
| `--effect-version V` | Version of the effect that the source directory imports, instead of looking in `node_modules`. Packages with their own copy are still looked up |
| `--cache-dir DIR`, `--no-cache` | Where to cache results, or not at all |

The map of the helper marks it as library code, so debuggers and test runners skip its frames.

A file with the comment `// @effect-compiler off` before its first statement only loses its types. A reason may
follow, as in `// @effect-compiler off: relies on toString`, and the line may be part of a longer comment. A comment
that starts with `@effect-compiler` and says something else, or comes later in the file, prints a warning.

Exit status: 0 when every file was written, 1 when some file failed (the others are still written), 2 when
the request itself is wrong, for example two sources with the same output path. Errors are printed as
`path:line:column: message`. A bug in the compiler itself stops it with `path: internal compiler error`; the comment
above keeps most of them away from that file until it is fixed.

### Cache

Results are kept in `node_modules/.cache/effect-compiler`, beside the `effect` of the source directory, or else of
the first package that has one. An entry is used only
if the compiler, the options, the path and the content of the source are the same. Deleting the
directory is always safe.

## Guarantees

With default options a program keeps its results, failures and causes, order of side effects,
finalizers, interruption, services, spans, module initialisation order, and the exact places where fibers
yield to each other. Code that cannot be proven safe to change is left as it is.

These may differ:

- the text of stack frames, and `toString` or `inspect` output of an effect. Frames in a compiled generator show
  the name of your generator, or else of the variable, property or method it belongs to, where an anonymous generator
  has no name. The `next` frame of a generator that was moved but not compiled can show a suffix, as in
  `loadUser$1.next`. On Bun its own frame does too. With `--source-map`, maps carry the original names for bundles
- the `name` of a function that the library leaves empty. A matcher compiled to a function, a function returned from a
  matcher that has only a fallback and, on Bun, one made by `Effect.fnUntraced` take the name of their variable
- the message of the `TypeError` for a value that is not iterable, in `yield*` or in a `for...of` with a `yield*` in its
  body, for calling something that is not a function with a `yield*` in its arguments, and for a pipeline on a value
  that has no `pipe`. On Bun messages of engine errors quote source text, which differs in compiled code
- on Bun, when and how often an object used as computed key next to a `yield*` is converted to a string. Compiled
  code does it as node does
- when destructured and default parameters of `Effect.fn` and `Effect.fnUntraced` are read, if the fiber lets others
  run between the call and the first statement of the body: after that instead of before it. If reading them throws,
  later points where the fiber yields can move by one operation
- on Bun, recursion that would overflow the stack can run without end instead when it passes through a compiled
  matcher or `Option` pipeline, since Bun turns the last call of a function into a jump
- how long memory is held: a parameter that a generator reassigns keeps its first value for as long as the effect is
  referenced, and if an argument of a pipeline throws, its value is kept until the file runs another one
- a `pipe` that other code puts on the prototype of the library's values, for example to trace calls. It is not called, or
  only with some of the stages. One on a single value is called as before
- how often a proxy around an effect is asked for the key that marks effects, when it is the value of a pipeline
- how often `_tag`, or the field given to `Match.discriminator`, is read when a stage names several tags. This shows
  only if it is a getter with side effects
- `this` in a function that stays in a `pipe`: the array of the remaining stages, which can be shorter
- how often a custom `Scheduler.shouldYield` or `Tracer.context` hook is called
- code whose property getters interrupt the fiber that evaluates them
- when a call of the library throws that is given values its types forbid, and in a pipeline also whether it does

With `--relaxed-scheduling`, stages such as `Effect.map`, `Effect.tap` with an `Effect.sync`, and `Effect.as` that
follow each other become one function, `Effect.all` of up to four effects in a literal runs without a loop, and
neighbouring `Effect.provideService` change the context once. A fiber lets others run after 2048 operations, so with
fewer operations it does so at another point of the program. Fibers that never run that long without waiting behave
as before. Besides that, two more things can be told apart. `Effect.exit(Effect.as(x, value))` may give a new
`Exit` object with the same value for each run. And a fiber is not interrupted between callbacks that became one, so if
one of them interrupts its own fiber through a property getter, the next still runs.

### Errors without stack traces

Most of the time spent on `new NotAllowed({ id })` goes into recording a stack trace. With `--untraced-errors`, which is
off by default and named after `Effect.fnUntraced`, errors of these classes record none:

- classes made with `Data.TaggedError`, `Schema.TaggedError` or `Schema.Error` in the compiled files, and classes there
  with `extends Data.Error`
- classes that extend one of those in any file, with `extends` or `.extend`

What you lose is the place where such an error was created. `error.stack` holds only the first line, the name and
message, and so do logs, `Cause.pretty`, error reporters and the output for an uncaught error. The span and
`Effect.fn` frames that effect adds to a cause stay. If you debug typed errors by their traces, leave the option off.

Everything else keeps its trace: defects, plain `Error`s, the library's own errors, and whatever is thrown while a typed
error is created, such as the rejection of invalid fields. Getters, checks and defaults run with the usual
`Error.stackTraceLimit`. Two details differ besides `stack`:

- a class that extends `Data.Error` directly has one more, empty object in the prototype chain of its instances
- on Bun the first line starts with the name of the error, where Bun writes `Error`, and `line`, `column` and
  `sourceURL` are missing

Files that make such classes import `_effect-untraced.mjs`, which is 3.5 kB, or 1.5 kB minified. It loads nothing but
`effect/Data`, which these files load anyway, so no module runs earlier than before. Bundlers still drop the unused
classes they dropped before, for example those with `/*#__PURE__*/` before the base.

The option was only verified with effect 4.2.2 and does nothing for 4.0.0 to 4.2.1. An error keeps its trace if its
class comes from a package, a `.cts` file or a file with `@effect-compiler off` or gets `Data.Error` in another way,
as in `mixin(Data.Error)`, if its argument has an own property `__proto__`, or if `Error.stackTraceLimit` cannot be
changed.

CPU time against the same compiled code without the option, as the median of 7 runs in alternation on a busy machine:

| | Node.js | Bun |
| --- | --- | --- |
| Create an error of `Data.TaggedError` | 7.2x faster | 1.3x |
| Create an error of `Schema.TaggedError` | 7.9x | 1.3x |
| Create one, fail with it and catch it by its tag | 6.2x | within the noise |
| Small shop, about 6 typed errors per run | 1.3x, from 0.9x to 2.0x | within the noise |

Three other programs with at most 3 typed errors per run showed no difference beyond the noise. The short traces that
`Effect.fn` and `Effect.withSpan` record for their spans are not affected. In one of these programs they were 400 of
460 traces.

## Limits

- Everything described here applies to effect 4.2.2. The version is looked up for each directory the way Node resolves
  packages. For 4.0.0 to 4.2.1 only rewrites that use effect's public API are applied, and before 4.1.6 `Match.type`
  matchers stay as they are. With any other version, newer releases included, or when effect is not found, files only
  lose their types. If a project uses several versions, only the parts that import 4.2.2 are optimised. A warning names
  each copy that is not fully supported.
- Modules are compiled one at a time. Types are not checked, and nothing is known about values imported from other files.
- TypeScript is handled as with `isolatedModules`. `tsconfig.json` is not read: path aliases stay as they are.
- An import is removed when none of its names is used as a value, as `tsc` does without `verbatimModuleSyntax`, so the
  module it names is not run. Write `import "./x.ts"` for its side effects, or pass `--verbatim-imports`, which keeps
  every import and export not marked `type`.
- Output for `.cts` files starts with `"use strict"`, as TypeScript writes it.
- `.cts` files with `import` or `export` declarations are errors, since converting them to CommonJS is not
  supported. `.cjs` files are not compiled; use `--copy`.
- Source maps of the input are not followed. With `--source-map`, maps lead to the files the compiler read. Without
  it, a changed file loses the comment that names its old map.
- Parameter decorators are errors. Other decorators are kept as written, so the runtime or a later build step has to
  support them.
- Bundlers drop branches on constants such as `process.env.NODE_ENV` from the output as they do from the source, so a
  module that only development needs may be missing. One exception is a condition with a member of an `enum`, which
  esbuild and Bun only know in TypeScript source. Members of a `const enum` are written as their values, but only in the
  file that declares it. The other is Rollup, which can keep the chunk of an `import()` that nothing runs.
- Relative paths outside imports, such as `new URL("./worker.ts", import.meta.url)`, are not renamed.
- Code nested more than 1000 levels deep, or a chain of more than 50000 operators, calls, casts or `else if` branches, is
  refused with "Nested too deeply". Chains of tens of thousands that are accepted can take up to half a minute.

## Benchmarks

Measured with effect 4.2.2, Node.js 22.24.0 and Bun 1.4.5 on a shared virtual machine with 4 cores (Intel Xeon, 2.1 GHz).
"Before" is the same source with its types erased by TypeScript 6.0. Each figure is CPU time per operation, garbage
collection and JIT threads included, as the median of 7 rounds. A round runs every variant once in a fresh process, in
random order, with 4 s of CPU time as warm-up. The factor is the median of the factors of the single rounds, so it can
differ from the quotient of the two times.

The original measured against a copy of itself gave factors between 0.86 and 1.10. **Read anything below about 1.2 as no
measurable difference.**

| Workload | Node.js before | after | factor | relaxed | Bun before | after | factor | relaxed |
| --- | --: | --: | --: | --: | --: | --: | --: | --: |
| Synchronous service handler, one call site | 4.7 µs | 1.1 µs | 4.3 | 4.4 | 2.9 µs | 1.3 µs | 2.2 | 2.4 |
| The same handler in a process that also runs the shop below | 4.7 µs | 1.2 µs | 3.8 | 3.8 | 4.0 µs | 2.0 µs | 2.0 | 2.1 |
| Small shop: 42 generators and 31 pipelines, 44 requests | 249 µs | 126 µs | 1.9 | 2.1 | 318 µs | 143 µs | 2.0 | 2.3 |
| Interpreter for a small language, recursive `fnUntraced` | 2.0 ms | 1.1 ms | 1.8 | 1.8 | 2.1 ms | 1.1 ms | 2.1 | 1.9 |
| Stack machine, about 180,000 steps in one generator | 102 ms | 60 ms | 1.9 | 1.7 | 95 ms | 71 ms | 1.3 | 1.3 |
| Order service with layers and errors, built on each run | 130 µs | 109 µs | 1.2 | 1.3 | 92 µs | 81 µs | 1.2 | 1.2 |
| `Match` and `Option` in plain functions | 7.0 µs | 1.9 µs | 3.6 | 3.4 | 7.3 µs | 2.5 µs | 3.0 | 2.9 |
| Pipelines only, no generators | 24 µs | 19 µs | 1.2 | 1.4 | 22 µs | 14 µs | 1.4 | 1.4 |
| The handler behind `HttpRouter`, no socket | 19 µs | 13 µs | 1.5 | 1.4 | 9.4 µs | 7.3 µs | 1.2 | 1.3 |
| `HttpApi` with auth, schemas and a repository, no socket | 36 µs | 35 µs | 1.1 | 1.1 | 24 µs | 24 µs | 1.0 | 1.0 |
| Three file reads in sequence (elapsed) | 0.41 ms | 0.42 ms | 1.0 | 1.0 | 0.14 ms | 0.13 ms | 1.0 | 1.0 |
| Eight jobs that read files and sleep (elapsed) | 13.5 ms | 13.5 ms | 1.0 | 1.0 | 9.8 ms | 9.8 ms | 1.0 | 1.0 |

"Relaxed" is the factor with `--relaxed-scheduling`. The last two rows are elapsed time, 11 rounds with a shorter warm-up.

Where little or nothing is gained:

- Programs that wait for timers, files or the network. The savings are microseconds per request.
- Time spent inside the library: streams, `HttpApi`, schema decoding, building layers.
- `Effect.fn("name")`, about 1.1 to 1.2, because the span and the captured stack cost more than the body.
- Generators that mostly compute between yields.
- Generators with a branch on something like `process.env.NODE_ENV` that uses another module than effect. The branch has
  to stay one for bundlers, so most of these are not compiled to step functions.
- Running pipelines with default options, as combining stages would move yield points. Only building them gets faster.
- Pipelines on a value that turns out not to be the library's. The check makes them up to 0.1 µs slower.
- Start-up. Loading a program and running it once took the same time before and after, bundled or not.

One case was found that is reliably slower, among the workloads above and 63 small shapes of code timed on both engines:
building a pipeline of a single stage such as `Effect.catchTag("A", f)`, on Node.js, minified, at a place that sees eight
kinds of effects. It took about 85 ns instead of 67, and with one kind of effect 60 instead of 70. Including a run of the
effect no difference was measured. Effects that differ by less than about 15% would have gone unnoticed.

| Heap per effect that is kept, in bytes | Node.js before | after | Bun before | after |
| --- | --: | --: | --: | --: |
| `Effect.gen` with one captured value, not run yet | 280 | 64 | 272 | 64 |
| the same after its first run | 530 | 64 | 560 | 64 |
| Call of an `Effect.fnUntraced` function | 192 | 64 | 224 | 64 |
| The service handler, not run yet | 632 | 312 | 576 | 288 |
| `succeed` with three `map` stages | 344 | 344 | 352 | 352 |
| the same with `--relaxed-scheduling` | 344 | 128 | 352 | 144 |
| Fiber that waits three generators deep | 2663 | 1054 | 2347 | 921 |

Output is larger than the source. The helper adds 19.7 kB, or 7.7 kB minified and 2.8 kB with gzip, once per project.
Minified with esbuild:

| Minified size | Own code before | after, without helper | Bundle with effect before | after |
| --- | --: | --: | --: | --: |
| Service handler | 1.5 kB | 2.6 kB | 376.9 kB | 384.7 kB |
| Small shop | 9.8 kB | 17.3 kB | 435.3 kB | 442.9 kB |
| `Match` and `Option` (needs no helper) | 1.3 kB | 1.2 kB | 26.6 kB | 21.1 kB |

Compiling effect's own source, 914 files with 30 MB, takes 0.15 s on 4 threads and 0.50 s on one. Little is optimised
there, so this is mostly parsing and removing types. A project of 1600 files and 105,000 lines, 1360 of them files with
something to optimise, takes 0.20 s, or 0.05 s when all results are cached.

## Testing

```sh
silk test --target unit_tests
silk test --target e2e_tests
```

The unit tests need nothing but Silk. The end-to-end tests compile the programs in `tests/fixtures` and compare
what each prints before and after under node. They need Node.js 22.18 or later and npm, and install `effect`
in `tests` on the first run.

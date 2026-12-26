import { Data, Schema } from "effect"
export class Tagged extends Data.TaggedError("Tagged") {}
export class Plain extends Data.Error { get message() { return `code ${this.code}` } }
export class Decoded extends Schema.TaggedError()("Decoded", { id: Schema.Number.check(Schema.isGreaterThan(0)) }) {}
export class Extended extends Decoded.extend("Extended")({ more: Schema.String }) {}

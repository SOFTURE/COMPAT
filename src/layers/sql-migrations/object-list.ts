import type { ObjectRef } from "./rules.js";

/** Objects by key and signature. A reference without a signature names the only object of its key, whichever it is. */
export class ObjectList {
  readonly #signatures = new Map<string, Set<string | null>>();

  add({ key, signature }: ObjectRef): void {
    this.#signatures.set(key, (this.#signatures.get(key) ?? new Set()).add(signature));
  }

  has({ key, signature }: ObjectRef): boolean {
    const signatures = this.#signatures.get(key);
    return signatures !== undefined && (signature === null || signatures.has(signature));
  }

  /** Whether the list had the object. */
  delete(object: ObjectRef): boolean {
    if (!this.has(object)) return false;
    if (object.signature === null) this.#signatures.delete(object.key);
    else {
      const signatures = this.#signatures.get(object.key);
      signatures?.delete(object.signature);
      if (signatures?.size === 0) this.#signatures.delete(object.key);
    }
    return true;
  }
}

import { analyzeRequest, briefFor } from '../ai/architect'
import { parseSelections } from '../selection'
import type { GenerateWire } from '../ai/wire'

/**
 * Server side of the architect pipeline: what the generate route does with a request BEFORE the model is called.
 *
 *  - the person's selection (what they pointed at in the preview) is validated here, whatever the browser sent; an invalid
 *    one is dropped, never an error and never passed on as raw text
 *  - the browser normally sends the brief it built from the live workspace (`variable.architect`); when it did not (another
 *    client, an old build) the server derives a workspace-free brief from the request text and the selection with the same
 *    deterministic pipeline (normalise -> industry library -> decisions -> plan -> master prompt)
 *  - the result goes into the user part of the prompt as a delimited block (see `userMessage`); the static system message,
 *    and therefore the cached prefix, never changes with it
 *
 * Pure: no environment, no network, so it is unit-testable and runs identically in the Worker.
 */
export const BRIEF_KINDS: ReadonlySet<GenerateWire['kind']> = new Set(['blueprint', 'patch'])

export function prepareVariable(wire: Pick<GenerateWire, 'kind' | 'mode' | 'variable'>): GenerateWire['variable'] {
  const { selection: rawSelection, selections: rawSelections, architect: clientBrief, currentDesign, ...base } = wire.variable
  // the design being refined only rides along with a design request; the selections themselves are validated and never forwarded raw
  const rest = BRIEF_KINDS.has(wire.kind) && currentDesign ? { ...base, currentDesign } : base
  // answers, fragments and the like have their own prompts and never carry a brief
  if (!BRIEF_KINDS.has(wire.kind)) return rest
  const selections = parseSelections(rawSelections ?? rawSelection)
  if (clientBrief?.trim()) return { ...rest, architect: clientBrief }
  // a repair always comes from a run that already built its brief; deriving a new one here would lose the fix instructions
  if (wire.mode === 'repair') return rest
  try {
    const analysis = analyzeRequest({ text: rest.request, selection: selections[0], selections })
    return { ...rest, architect: briefFor(analysis, { selection: selections[0], selections }).user }
  } catch {
    // the brief is an aid: if deriving it ever fails, the request still goes through exactly as before
    return rest
  }
}

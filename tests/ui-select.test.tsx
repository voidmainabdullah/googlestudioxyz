import { isValidElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MultiSelect, SingleSelect, filterItems, itemsFromChildren, stepActive, typeAhead, type PickerItem } from '#/components/ui/Select'
import { Input, Select, acceptsFile, changeEvent, parseTypedNumber, stepNumber } from '#/components/ui/controls'
import { useUiStore } from '#/stores/uiStore'
import { alertDialog, promptDialog } from '#/utils/toast'

const items: PickerItem[] = [
  { value: 'a', label: 'Apple' },
  { value: 'b', label: 'Banana', disabled: true },
  { value: 'c', label: 'Cherry' },
  { value: 'd', label: 'Éclair', group: 'Pastry' },
  { value: 'e', label: 'Elderberry' },
]

describe('Select helpers', () => {
  it('filters without caring about case or accents', () => {
    expect(filterItems(items, 'ECLAIR').map((i) => i.value)).toEqual(['d'])
    expect(filterItems(items, 'pastry').map((i) => i.value)).toEqual(['d'])
    expect(filterItems(items, '  ').length).toBe(items.length)
    expect(filterItems(items, 'zzz')).toEqual([])
  })

  it('moves the active item over disabled ones and wraps', () => {
    expect(stepActive(items, 0, 1)).toBe(2)
    expect(stepActive(items, 2, -1)).toBe(0)
    expect(stepActive(items, 4, 1)).toBe(0)
    expect(stepActive(items, 0, -1)).toBe(4)
    expect(stepActive([{ value: 'x', label: 'X', disabled: true }], 0, 1)).toBe(-1)
  })

  it('type-ahead finds the next enabled label that starts with the typed text', () => {
    expect(typeAhead(items, 'c', 0)).toBe(2)
    expect(typeAhead(items, 'e', 0)).toBe(3) // É counts as E
    expect(typeAhead(items, 'e', 3)).toBe(4) // pressing e again moves on
    expect(typeAhead(items, 'ban', 0)).toBe(-1) // disabled
    expect(typeAhead(items, '', 0)).toBe(-1)
  })

  it('reads <option> and <optgroup> children into items', () => {
    const read = itemsFromChildren(
      <>
        <option value="">None</option>
        <option value={1}>One</option>
        <optgroup label="More">
          <option value="two" disabled>Two</option>
          <option>Three</option>
        </optgroup>
        <option value="gone" hidden>Hidden</option>
      </>,
    )
    expect(read).toEqual([
      { value: '', label: 'None', disabled: undefined, group: undefined },
      { value: '1', label: 'One', disabled: undefined, group: undefined },
      { value: 'two', label: 'Two', disabled: true, group: 'More' },
      { value: 'Three', label: 'Three', disabled: undefined, group: 'More' },
    ])
  })
})

describe('Select values', () => {
  it('SingleSelect hands the picked value straight back', () => {
    const picked: string[] = []
    const el = SingleSelect({ items, value: 'a', onValueChange: (v) => picked.push(v) }) as ReactElement<{ onToggle: (v: string) => void; selected: string[]; multiple: boolean }>
    expect(isValidElement(el)).toBe(true)
    expect(el.props.multiple).toBe(false)
    expect(el.props.selected).toEqual(['a'])
    el.props.onToggle('c')
    expect(picked).toEqual(['c'])
  })

  it("SingleSelect treats '' as nothing selected unless there is an empty-value item", () => {
    const none = SingleSelect({ items, value: '', onValueChange: () => {} }) as ReactElement<{ selected: string[] }>
    expect(none.props.selected).toEqual([])
    const withEmpty = SingleSelect({ items: [{ value: '', label: 'Any' }, ...items], value: '', onValueChange: () => {} }) as ReactElement<{ selected: string[] }>
    expect(withEmpty.props.selected).toEqual([''])
  })

  it('MultiSelect toggles values on and off and keeps the list order', () => {
    let current: string[] = ['e']
    const render = () => MultiSelect({ items, value: current, onValueChange: (v) => { current = v } }) as ReactElement<{ onToggle: (v: string) => void }>
    render().props.onToggle('a')
    expect(current).toEqual(['a', 'e'])
    render().props.onToggle('d')
    expect(current).toEqual(['a', 'd', 'e'])
    render().props.onToggle('e')
    expect(current).toEqual(['a', 'd'])
    render().props.onToggle('a')
    render().props.onToggle('d')
    expect(current).toEqual([])
  })

  it('the compatible <Select> shows the chosen option label and the placeholder, and renders no native <select>', () => {
    const html = renderToStaticMarkup(
      <Select value="two" onChange={() => {}} aria-label="Pick">
        <option value="one">One</option>
        <option value="two">Number two</option>
      </Select>,
    )
    expect(html).toContain('Number two')
    expect(html).toContain('role="combobox"')
    expect(html).not.toContain('<select')
    const empty = renderToStaticMarkup(
      <Select value="" onChange={() => {}} placeholder="Choose…">
        <option value="one">One</option>
      </Select>,
    )
    expect(empty).toContain('Choose…')
  })

  it('the compatible onChange gets a native-shaped event', () => {
    const e = changeEvent<HTMLSelectElement>('x', 'status')
    expect(e.target.value).toBe('x')
    expect(e.currentTarget.value).toBe('x')
    expect(e.target.name).toBe('status')
    expect(changeEvent('y').target.name).toBe('')
  })
})

describe('Number stepper', () => {
  it('steps, clamps and avoids float drift', () => {
    expect(stepNumber(1, 1, 1)).toBe(2)
    expect(stepNumber(0.1, 0.1, 2)).toBe(0.3)
    expect(stepNumber(9, 5, 1, 0, 10)).toBe(10)
    expect(stepNumber(1, 5, -1, 0, 10)).toBe(0)
    expect(stepNumber('', 1, 1)).toBe(1)
  })

  it('reads what was typed', () => {
    expect(parseTypedNumber('12')).toBe(12)
    expect(parseTypedNumber('1,5')).toBe(1.5)
    expect(parseTypedNumber('-')).toBe('')
    expect(parseTypedNumber('')).toBe('')
  })

  it('<Input type="number"> draws the stepper, not a native number box', () => {
    const html = renderToStaticMarkup(<Input type="number" value="7" min={0} onChange={() => {}} aria-label="Count" />)
    expect(html).toContain('role="spinbutton"')
    expect(html).toContain('value="7"')
    expect(html).not.toContain('type="number"')
  })
})

describe('Dropzone file filter and dialogs', () => {
  it('accepts by extension, mime type and wildcard', () => {
    expect(acceptsFile({ name: 'data.CSV', type: '' }, '.csv,.xlsx')).toBe(true)
    expect(acceptsFile({ name: 'a.png', type: 'image/png' }, 'image/*')).toBe(true)
    expect(acceptsFile({ name: 'a.txt', type: 'text/plain' }, 'image/*')).toBe(false)
    expect(acceptsFile({ name: 'a.json', type: 'application/json' }, 'application/json,.json')).toBe(true)
    expect(acceptsFile({ name: 'anything', type: '' }, undefined)).toBe(true)
  })

  it('prompt and alert dialogs resolve through the store', async () => {
    const asked = promptDialog({ title: 'Name it' })
    expect(useUiStore.getState().promptState?.title).toBe('Name it')
    useUiStore.getState().closePrompt('Acme')
    await expect(asked).resolves.toBe('Acme')
    expect(useUiStore.getState().promptState).toBeNull()

    const cancelled = promptDialog({ title: 'Again' })
    useUiStore.getState().closePrompt(null)
    await expect(cancelled).resolves.toBeNull()

    const alerted = alertDialog({ title: 'Heads up', message: 'Saved' })
    expect(useUiStore.getState().confirmState?.hideCancel).toBe(true)
    useUiStore.getState().closeConfirm(true)
    await expect(alerted).resolves.toBe(true)
  })
})

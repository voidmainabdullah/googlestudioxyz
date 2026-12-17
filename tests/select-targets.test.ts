// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { chainAt, displayOf, locateTarget } from '#/components/preview/domTargets'

const page = () => {
  document.body.innerHTML = `
    <div data-geni-kind="module" data-geni-module="mod_0cd6c0_students" data-geni-label="Module: Students">
      <h1 id="title">Students</h1><button id="btn">Add student</button>
      <table><thead><tr><th id="th" data-geni-kind="field" data-geni-atomic data-geni-field="email" data-geni-label="Field: Email">Email</th></tr></thead>
      <tbody><tr><td id="td" data-geni-kind="data" data-geni-atomic data-geni-module="mod_0cd6c0_students" data-geni-record="rec_1" data-geni-field="email" data-geni-label="Data: Ada · Email"><span id="val">ada@example.com</span></td></tr></tbody></table>
    </div>
    <p id="outside">Some words outside any module</p>`
}

describe('what can be selected in the preview', () => {
  it('only a module, form, field or data value: text, headings and buttons select their module, never themselves', () => {
    page()
    const heading = chainAt(document.getElementById('title'))
    expect(heading.map((i) => i.target.kind)).toEqual(['module'])
    expect(chainAt(document.getElementById('btn')).map((i) => i.target.kind)).toEqual(['module'])
    expect(chainAt(document.getElementById('outside'))).toEqual([])
  })

  it('a table header is a field and a table value is data, with the module around it to step out to', () => {
    page()
    expect(chainAt(document.getElementById('th')).map((i) => i.target.kind)).toEqual(['field', 'module'])
    const cell = chainAt(document.getElementById('val'))
    expect(cell.map((i) => i.target.kind)).toEqual(['data', 'module'])
    expect(cell[0].target).toMatchObject({ kind: 'data', moduleId: 'mod_0cd6c0_students', recordId: 'rec_1', fieldId: 'email', text: 'ada@example.com' })
  })

  it('shows the name of the module, never its id', () => {
    page()
    const [m] = chainAt(document.getElementById('title'))
    expect(m.display).toBe('Module: Students')
    expect(displayOf(m.target)).toBe('Module: Students')
    expect(m.display).not.toMatch(/mod_/)
    expect(chainAt(document.getElementById('val'))[0].display).toBe('Data: Ada · Email')
  })

  it('finds a selected data value again after the page redraws', () => {
    page()
    const [d] = chainAt(document.getElementById('val'))
    document.getElementById('td')!.getBoundingClientRect = () => ({ width: 10, height: 10, top: 0, left: 0, right: 10, bottom: 10, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    expect(locateTarget(d.target)?.id).toBe('td')
  })
})

import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useMiniKeys } from './useMiniKeys'

const keys = { toggle: vi.fn(), seek: vi.fn(), volume: vi.fn(), lyrics: vi.fn(), queue: vi.fn(), back: vi.fn() }

function Window({ open = false }: { open?: boolean }) {
  useMiniKeys(keys)
  return (
    <>
      <button type="button" aria-expanded={open}>버튼</button>
      <input type="range" aria-label="위치" />
      <select aria-label="버킷">
<option>1</option>
<option>2</option>
      </select>
      <input type="checkbox" aria-label="수록곡" />
      <div className="mini-list"><button type="button">손잡이</button></div>
    </>
  )
}
const press = (code: string, on: Element = document.body, init = {}) => fireEvent.keyDown(on, { code, ...init })

describe('window keys', () => {
  beforeEach(() => Object.values(keys).forEach(f => f.mockClear()))

  it('works by key position, so the Korean layout does not matter', () => {
    render(<Window />)
    press('Space')
    press('ArrowRight')
    press('ArrowLeft')
    press('ArrowUp')
    press('KeyL', document.body, { key: 'ㅣ' })
    press('KeyQ', document.body, { key: 'ㅂ' })
    press('Escape')
    expect(keys.toggle).toHaveBeenCalledTimes(1)
    expect(keys.seek.mock.calls).toEqual([[5], [-5]])
    expect(keys.volume.mock.calls).toEqual([[5]])
    expect(keys.lyrics).toHaveBeenCalledTimes(1)
    expect(keys.queue).toHaveBeenCalledTimes(1)
    expect(keys.back).toHaveBeenCalledTimes(1)
  })

  it('leaves a control its own keys', () => {
    render(<Window />)
    press('Space', screen.getByText('버튼'))
    press('ArrowRight', screen.getByLabelText('위치'))
    press('ArrowDown', screen.getByText('손잡이'))
    press('KeyL', screen.getByLabelText('버킷'))
    press('KeyL', document.body, { ctrlKey: true })
    press('Space', document.body, { repeat: true })
    Object.values(keys).forEach(f => expect(f).not.toHaveBeenCalled())
  })

  it('stays out while a popover is open', () => {
    render(<Window open />)
    press('Escape')
    press('Space')
    expect(keys.back).not.toHaveBeenCalled()
    expect(keys.toggle).not.toHaveBeenCalled()
  })

  it('goes on working on a focused checkbox, which keeps only Space', () => {
    render(<Window />)
    const box = screen.getByLabelText('수록곡')
    for (const code of ['Escape', 'KeyL', 'KeyQ', 'Space'])
      press(code, box)
    expect(keys.back).toHaveBeenCalledTimes(1)
    expect(keys.lyrics).toHaveBeenCalledTimes(1)
    expect(keys.queue).toHaveBeenCalledTimes(1)
    expect(keys.toggle).not.toHaveBeenCalled()
  })

  it.each(['버킷', '수록곡'])('takes the focus back from %s used with the mouse, not with Tab', (name) => {
    render(<Window />)
    const control = screen.getByLabelText(name)
    const use = () => control instanceof HTMLSelectElement ? fireEvent.change(control, { target: { value: control.value === '1' ? '2' : '1' } }) : fireEvent.click(control)
    press('Tab')
    control.focus()
    use()
    expect(document.activeElement).toBe(control)
    fireEvent.pointerDown(control)
    use()
    expect(document.activeElement).toBe(document.body)
  })

  it('takes the focus back from a button pressed with the mouse only', () => {
    render(<Window />)
    const button = screen.getByText('버튼')
    button.focus()
    fireEvent.click(button, { detail: 0 })
    expect(document.activeElement).toBe(button)
    fireEvent.click(button, { detail: 1 })
    expect(document.activeElement).toBe(document.body)
  })
})

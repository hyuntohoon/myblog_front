// The desktop window (myblog-workspace desktop shell, Tauri) injects its bridge
// into the page. A plain browser has none, and every call here is then a no-op.
interface TauriInternals { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> }

function internals(): TauriInternals | null {
  if (typeof window === 'undefined')
    return null
  return (window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__ ?? null
}

export function isDesktopShell(): boolean {
  return internals() != null
}

export type WindowCommand = 'minimize' | 'close' | 'set_always_on_top' | 'set_decorations' | 'set_size' | 'set_position'

export interface LogicalSize { Logical: { width: number, height: number } }
export interface LogicalPosition { Logical: { x: number, y: number } }

/** A shell build without the permission rejects: the native title bar then simply stays. */
export async function windowCommand(command: WindowCommand, value?: boolean | LogicalSize | LogicalPosition): Promise<boolean> {
  const bridge = internals()
  if (!bridge)
    return false
  try {
    await bridge.invoke(`plugin:window|${command}`, value === undefined ? { label: 'main' } : { label: 'main', value })
    return true
  }
  catch {
    return false
  }
}

// The mini player's own icon set (owner-picked in the 4th mockup).
function Line({ children, className }: { children: React.ReactNode, className?: string }) {
  return (
    <svg className={className} width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

function Solid({ children, size = 22 }: { children: React.ReactNode, size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">{children}</svg>
}

export function NoteIcon() {
  return (
<Line>
<circle cx="7" cy="18" r="3" />
<path d="M10 18V5l10-2v12" />
<circle cx="17" cy="15" r="3" />
</Line>
)
}
export function PailIcon() {
  return (
<Line>
<ellipse cx="12" cy="9.5" rx="8" ry="2.5" />
<path d="M4 9.5l2 9.7c0 1.1 2.7 1.9 6 1.9s6-.8 6-1.9l2-9.7" />
<path d="M4.5 8.6C6 1.8 18 1.8 19.5 8.6" />
</Line>
)
}
export function PinIcon() {
  return (
<Line className="mini-pin">
<g transform="rotate(45 12 12)">
<path d="M9 3h6l-1 7 3 3v2H7v-2l3-3-1-7z" />
<path d="M12 15v7" />
</g>
</Line>
)
}
export function VolumeIcon() {
  return (
<Line>
<path d="M4 9v6h4l5 4V5L8 9H4z" />
<path d="M17 9a4 4 0 0 1 0 6" />
</Line>
)
}

export function DevicesIcon() {
  return (
<Line>
<path d="M13 17H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h13a1 1 0 0 1 1 1v3" />
<path d="M7 21h6" />
<rect x="16" y="11" width="6" height="10" rx="1" />
</Line>
)
}
export const MinimizeIcon = () => <Line><path d="M5 12h14" /></Line>
export const CloseIcon = () => <Line><path d="M6 6l12 12M18 6L6 18" /></Line>

export function PrevIcon() {
  return (
<Solid>
<path d="M18 5v14L8 12z" />
<rect x="5" y="5" width="2.6" height="14" rx="1" />
</Solid>
)
}
export function NextIcon() {
  return (
<Solid>
<path d="M6 5v14l10-7z" />
<rect x="16.4" y="5" width="2.6" height="14" rx="1" />
</Solid>
)
}
export const PlayIcon = () => <Solid><path d="M8 5v14l11-7z" /></Solid>
export function PauseIcon() {
  return (
<Solid>
<rect x="6" y="5" width="4" height="14" rx="1" />
<rect x="14" y="5" width="4" height="14" rx="1" />
</Solid>
)
}
